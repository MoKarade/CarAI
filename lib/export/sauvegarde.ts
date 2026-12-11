// lib/export/sauvegarde.ts — la SAUVEGARDE EXTERNE chiffrée AES-256-GCM (Firestore + DriveAI).

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  getCarAiClient,
  listAllPollRuns,
  listCommandsLog,
  readServiceHistory,
  readSnapshotsInRange,
  type FirestoreDocClient,
} from "@/lib/db/firestoreAdapter";
import { CLE_BAIL, CLE_LIEUX, CLE_SMARTCAR_VEHICLE, CLE_TOYOTA_SANTE } from "@/lib/config";

export const TABLES_PAGINEES = [
  "vehicle_snapshots",
  "service_history",
  "vehicle_commands_log",
  "poll_runs",
] as const;
type TablePaginee = (typeof TABLES_PAGINEES)[number];

const TABLE_CONFIG = "app_config";
const LIGNES_MAX_PAR_LOT = 10_000;
const OCTETS_MAX_PAR_LOT = 4_000_000;

const MAGIE = Buffer.from("CARAIX", "ascii");
const VERSION = 1;
const ENTETE = Buffer.concat([MAGIE, Buffer.from([VERSION])]);
const LONGUEUR_IV = 12;
const LONGUEUR_ETIQUETTE = 16;

export type Curseur = Record<TablePaginee, number>;

export function curseurInitial(): Curseur {
  return { vehicle_snapshots: 0, service_history: 0, vehicle_commands_log: 0, poll_runs: 0 };
}

export function encoderCurseur(c: Curseur): string {
  return Buffer.from(JSON.stringify(c), "utf8").toString("base64url");
}

export function decoderCurseur(brut: string | null): Curseur | null {
  if (brut === null || brut === "") return curseurInitial();
  try {
    const obj: unknown = JSON.parse(Buffer.from(brut, "base64url").toString("utf8"));
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) return null;
    const cles = Object.keys(obj);
    if (cles.length !== TABLES_PAGINEES.length) return null;
    const c = curseurInitial();
    for (const t of TABLES_PAGINEES) {
      const v = (obj as Record<string, unknown>)[t];
      if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) return null;
      c[t] = v;
    }
    return c;
  } catch {
    return null;
  }
}

export function cleDepuisEnv(valeur: string | undefined): Buffer | null {
  const v = valeur?.trim();
  if (!v) return null;
  const cle = Buffer.from(v, "base64");
  return cle.length === 32 ? cle : null;
}

export function chiffrer(clair: Buffer, cle: Buffer): Buffer {
  const iv = randomBytes(LONGUEUR_IV);
  const chiffre = createCipheriv("aes-256-gcm", cle, iv, { authTagLength: LONGUEUR_ETIQUETTE });
  chiffre.setAAD(ENTETE);
  const corps = Buffer.concat([chiffre.update(clair), chiffre.final()]);
  return Buffer.concat([ENTETE, iv, corps, chiffre.getAuthTag()]);
}

export function dechiffrer(fichier: Buffer, cle: Buffer): Buffer {
  const minimum = ENTETE.length + LONGUEUR_IV + LONGUEUR_ETIQUETTE;
  if (fichier.length < minimum || !fichier.subarray(0, MAGIE.length).equals(MAGIE)) {
    throw new Error("Ce fichier n'est pas un lot d'export CarAI.");
  }
  if (fichier[MAGIE.length] !== VERSION) {
    throw new Error(`Version de lot inconnue (${fichier[MAGIE.length]}) : seule la version ${VERSION} est lue.`);
  }
  const iv = fichier.subarray(ENTETE.length, ENTETE.length + LONGUEUR_IV);
  const etiquette = fichier.subarray(fichier.length - LONGUEUR_ETIQUETTE);
  const corps = fichier.subarray(ENTETE.length + LONGUEUR_IV, fichier.length - LONGUEUR_ETIQUETTE);
  const dechiffre = createDecipheriv("aes-256-gcm", cle, iv, { authTagLength: LONGUEUR_ETIQUETTE });
  dechiffre.setAAD(ENTETE);
  dechiffre.setAuthTag(etiquette);
  try {
    return Buffer.concat([dechiffre.update(corps), dechiffre.final()]);
  } catch {
    throw new Error("Déchiffrement impossible : mauvaise clé, ou fichier altéré.");
  }
}

export interface Lot {
  fichier: Buffer;
  curseur: string;
  termine: boolean;
  lignes: number;
  table: string;
}

function emballer(
  table: string,
  rangees: unknown[],
  genereLe: Date,
  cle: Buffer,
  curseur: Curseur,
  termine: boolean,
): Lot {
  const entete = JSON.stringify({
    type: "entete",
    version: VERSION,
    table,
    genere: genereLe.toISOString(),
    lignes: rangees.length,
    complet: table === TABLE_CONFIG,
  });
  const lignes = rangees.map((r) => JSON.stringify({ table, row: r }));
  const clair = Buffer.from([entete, ...lignes].join("\n") + "\n", "utf8");
  return {
    fichier: chiffrer(gzipSync(clair), cle),
    curseur: encoderCurseur(curseur),
    termine,
    lignes: rangees.length,
    table,
  };
}

/** Lit le prochain lot chiffré depuis Firestore `carai`. */
export async function lireLotFirestore(params: {
  client?: FirestoreDocClient;
  curseur: Curseur;
  cle: Buffer;
  maintenant?: Date;
  lignesMax?: number;
  octetsMax?: number;
}): Promise<Lot> {
  const {
    client = getCarAiClient(),
    cle,
    maintenant = new Date(),
    lignesMax = LIGNES_MAX_PAR_LOT,
    octetsMax = OCTETS_MAX_PAR_LOT,
  } = params;
  const curseur: Curseur = { ...params.curseur };

  const tableReaders: Record<TablePaginee, () => Promise<unknown[]>> = {
    vehicle_snapshots: () => readSnapshotsInRange({ client }),
    service_history: () => readServiceHistory({ client }),
    vehicle_commands_log: () => listCommandsLog(10_000, client),
    poll_runs: () => listAllPollRuns(client),
  };

  for (const table of TABLES_PAGINEES) {
    const all = await tableReaders[table]();
    const offset = curseur[table];
    if (offset >= all.length) continue;

    const slice = all.slice(offset, offset + lignesMax);
    const retenues: unknown[] = [];
    let octets = 0;
    for (const r of slice) {
      const taille = JSON.stringify(r).length;
      if (retenues.length > 0 && octets + taille > octetsMax) break;
      retenues.push(r);
      octets += taille;
      curseur[table] += 1;
    }
    if (retenues.length > 0) {
      return emballer(table, retenues, maintenant, cle, curseur, false);
    }
  }

  const configKeys = [CLE_BAIL, CLE_LIEUX, CLE_SMARTCAR_VEHICLE, CLE_TOYOTA_SANTE];
  const configRows = (await Promise.all(configKeys.map((k) => client.get(`config/${k}`))))
    .filter((d): d is NonNullable<typeof d> => d !== null)
    .map((d) => d.data);
  return emballer(TABLE_CONFIG, configRows, maintenant, cle, curseur, true);
}

export function lireFichier(fichier: Buffer, cle: Buffer): string {
  return gunzipSync(dechiffrer(fichier, cle)).toString("utf8");
}
