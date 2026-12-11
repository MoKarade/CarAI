// lib/smartcar/ingest.ts — écriture en base Firestore des données Smartcar.

import { createHash } from "node:crypto";
import { CLE_SMARTCAR_VEHICLE, ecrireConfig, lireConfigTexte } from "@/lib/config";
import {
  RETENTION_RAW_JOURS_DEFAUT,
  getCarAiClient,
  getWebhookDelivery,
  insertServiceRecords,
  insertSnapshotsToFirestore,
  insertWebhookDelivery,
  listWebhookDeliveries,
  purgeExpiredWebhookRaw,
  readLatestState,
  type FirestoreDocClient,
} from "@/lib/db/firestoreAdapter";
import type { NouveauServiceRecord, NouveauSnapshot } from "@/lib/db/types";
import { signauxVersSnapshots } from "./signals";
import { etatDesSignaux } from "@/lib/vehicle/analyse";

export { RETENTION_RAW_JOURS_DEFAUT };

/**
 * Insère des snapshots en ignorant les doublons (`${source}|${metricType}|${recordedAt}`).
 */
export async function insererSnapshots(
  lignes: NouveauSnapshot[],
  options: { client?: FirestoreDocClient } = {},
): Promise<number> {
  if (lignes.length === 0) return 0;
  const inserees = await insertSnapshotsToFirestore(lignes, options.client ?? getCarAiClient());
  return inserees.length;
}

/**
 * « Cette ligne porte-t-elle une VALEUR ? » — définition UNIQUE, partagée. PURE.
 */
export function porteValeur(ligne: {
  valueNumeric?: number | null;
  valueText?: string | null;
  valueJson?: unknown;
}): boolean {
  return (
    (ligne.valueNumeric !== null && ligne.valueNumeric !== undefined) ||
    (ligne.valueText !== null && ligne.valueText !== undefined && ligne.valueText !== "") ||
    (ligne.valueJson !== null && ligne.valueJson !== undefined)
  );
}

export function filtrerRepetitions(
  lignes: NouveauSnapshot[],
  statutsConnus: Map<string, string | null>,
): NouveauSnapshot[] {
  return lignes.filter((ligne) => {
    if (porteValeur(ligne) || !ligne.signalCode) return true;
    if (!statutsConnus.has(ligne.signalCode)) return true;
    return statutsConnus.get(ligne.signalCode) !== (ligne.signalStatus ?? null);
  });
}

export async function statutsConnusSmartcar(
  client?: FirestoreDocClient,
): Promise<Map<string, string | null>> {
  return new Map(
    (await etatDesSignaux(client))
      .filter((e) => e.source === "smartcar")
      .map((e) => [e.signalCode, e.dernierStatut] as const),
  );
}

/**
 * Traite une livraison de webhook déjà authentifiée et lue.
 */
export async function ingererLivraison(params: {
  eventId: string | null;
  eventType: string;
  signaux: unknown;
  raw: unknown;
  vehicleId?: string | null;
  simulee?: boolean;
  recuLe?: Date;
  client?: FirestoreDocClient;
}): Promise<{ ecrits: number; dejaTraite: boolean; ignoree: boolean }> {
  const {
    eventId,
    eventType,
    signaux,
    raw,
    vehicleId,
    simulee = false,
    recuLe = new Date(),
    client = getCarAiClient(),
  } = params;

  if (eventId) {
    const deja = await getWebhookDelivery(eventId, client);
    if (deja) return { ecrits: 0, dejaTraite: true, ignoree: false };
  }

  if (simulee) {
    console.warn(
      `[smartcar] livraison de TEST reçue (${eventType}) — tracée, aucun snapshot enregistré.`,
    );
    await insertWebhookDelivery(
      {
        eventId: eventId ?? empreinte(JSON.stringify(raw ?? {})),
        eventType: `${eventType}_TEST`,
        receivedAt: recuLe,
        snapshotsWritten: 0,
        raw,
        retentionJours: retentionRawJours(),
      },
      client,
    );
    return { ecrits: 0, dejaTraite: false, ignoree: true };
  }

  if (vehicleId) await apprendreVehicleId(vehicleId, client);

  const lignes = signauxVersSnapshots(signaux, { source: "smartcar", recuLe });
  const ecrits = await insererSnapshots(
    filtrerRepetitions(lignes, await statutsConnusSmartcar(client)),
    { client },
  );

  await insertWebhookDelivery(
    {
      eventId: eventId ?? empreinte(JSON.stringify(raw ?? {})),
      eventType,
      receivedAt: recuLe,
      snapshotsWritten: ecrits,
      raw,
      retentionJours: retentionRawJours(),
    },
    client,
  );

  try {
    const purgees = await purgerRawWebhooks({ maintenant: recuLe, client });
    if (purgees > 0) {
      console.log(
        `[smartcar] ménage : payload brut vidé sur ${purgees} livraison(s) hors fenêtre de rétention (lignes conservées).`,
      );
    }
  } catch (err) {
    console.error("[smartcar] purge du raw impossible — réessaiera à la prochaine livraison", err);
  }

  return { ecrits, dejaTraite: false, ignoree: false };
}

function empreinte(texte: string): string {
  return createHash("sha256").update(texte).digest("hex").slice(0, 40);
}

export function retentionRawJours(
  env: Record<string, string | undefined> = process.env,
): number {
  const brut = env.WEBHOOK_RAW_RETENTION_JOURS?.trim();
  if (!brut) return RETENTION_RAW_JOURS_DEFAUT;
  const n = Number(brut);
  if (!Number.isInteger(n) || n < 0) return RETENTION_RAW_JOURS_DEFAUT;
  return n;
}

export async function purgerRawWebhooks(
  options: {
    maintenant?: Date;
    retentionJours?: number;
    client?: FirestoreDocClient;
  } = {},
): Promise<number> {
  return purgeExpiredWebhookRaw({
    maintenant: options.maintenant ?? new Date(),
    retentionJours: options.retentionJours ?? retentionRawJours(),
    client: options.client ?? getCarAiClient(),
  });
}

export async function tracerLivraisonErreur(params: {
  eventId: string | null;
  raw: unknown;
  recuLe?: Date;
  client?: FirestoreDocClient;
}): Promise<void> {
  const { eventId, raw, recuLe = new Date(), client = getCarAiClient() } = params;
  await insertWebhookDelivery(
    {
      eventId: eventId ?? empreinte(JSON.stringify(raw ?? {})),
      eventType: "VEHICLE_ERROR",
      receivedAt: recuLe,
      snapshotsWritten: 0,
      raw,
      retentionJours: retentionRawJours(),
    },
    client,
  );
}

export async function derniereEcritureReussie(
  client: FirestoreDocClient = getCarAiClient(),
): Promise<Date | null> {
  const deliveries = await listWebhookDeliveries(client);
  const found = deliveries.find((d) => d.snapshotsWritten > 0);
  return found ? found.receivedAt : null;
}

export async function apprendreVehicleId(
  vehicleId: string,
  client: FirestoreDocClient = getCarAiClient(),
): Promise<void> {
  const propre = vehicleId.trim();
  if (!propre) return;

  try {
    const connu = await lireConfigTexte(CLE_SMARTCAR_VEHICLE, client);
    if (connu) return;
    await ecrireConfig(CLE_SMARTCAR_VEHICLE, propre, client);
    console.warn(`[smartcar] identifiant de véhicule appris d'une livraison : ${propre}`);
  } catch (err) {
    console.error("[smartcar] mémorisation de l'identifiant impossible", err);
  }
}

export async function derniereLivraison(
  client: FirestoreDocClient = getCarAiClient(),
): Promise<Date | null> {
  const deliveries = await listWebhookDeliveries(client);
  return deliveries[0]?.receivedAt ?? null;
}

export function cleEntretien(entree: Record<string, unknown>): string {
  const id = entree.id ?? entree.serviceId ?? entree.externalId;
  if (typeof id === "string" && id.trim()) return id.trim();

  const parts = [
    String(entree.serviceDate ?? entree.date ?? ""),
    String(entree.odometer ?? entree.odometerDistance ?? ""),
    JSON.stringify(entree.tasks ?? entree.serviceTasks ?? []),
  ];
  return empreinte(parts.join("|"));
}

function nombreOuNull(valeur: unknown): number | null {
  return typeof valeur === "number" && Number.isFinite(valeur) ? valeur : null;
}

function texteOuNull(valeur: unknown): string | null {
  return typeof valeur === "string" && valeur.trim() ? valeur.trim() : null;
}

export function entreeVersService(
  entree: Record<string, unknown>,
): NouveauServiceRecord | null {
  const dateBrute = entree.serviceDate ?? entree.date ?? entree.completedDate;
  const date = typeof dateBrute === "string" ? new Date(dateBrute) : null;
  if (!date || Number.isNaN(date.getTime())) return null;

  const cout =
    entree.totalCost && typeof entree.totalCost === "object"
      ? (entree.totalCost as Record<string, unknown>)
      : null;

  return {
    source: "smartcar",
    serviceDate: date,
    odometerAtService: nombreOuNull(
      entree.odometer ??
        (entree.odometerDistance && typeof entree.odometerDistance === "object"
          ? (entree.odometerDistance as Record<string, unknown>).value
          : undefined),
    ),
    odometerUnit: texteOuNull(
      entree.odometerUnit ??
        (entree.odometerDistance && typeof entree.odometerDistance === "object"
          ? (entree.odometerDistance as Record<string, unknown>).unit
          : undefined),
    ),
    tasks: (entree.tasks ?? entree.serviceTasks ?? null) as object | null,
    serviceType: texteOuNull(entree.type ?? entree.serviceType),
    totalCost: nombreOuNull(cout ? cout.amount : entree.cost),
    currency: texteOuNull(cout ? cout.currency : entree.currency),
    raw: entree as object,
    dedupeKey: cleEntretien(entree),
  };
}

export async function insererEntretiens(
  entrees: Record<string, unknown>[],
  client: FirestoreDocClient = getCarAiClient(),
): Promise<number> {
  const lignes = entrees
    .map(entreeVersService)
    .filter((l): l is NouveauServiceRecord => l !== null);
  if (lignes.length === 0) return 0;
  return insertServiceRecords(lignes, client);
}

export async function dernieresValeurs(
  client: FirestoreDocClient = getCarAiClient(),
): Promise<
  Array<{
    metricType: string;
    source: string;
    recordedAt: Date;
    receivedAt: Date;
    valueNumeric: number | null;
    valueText: string | null;
    valueJson: unknown;
    unit: string | null;
    locationType: string | null;
    signalCode: string | null;
  }>
> {
  const state = await readLatestState(client);
  if (!state) return [];
  return Object.values(state.entries).map((e) => ({
    metricType: e.metricType,
    source: e.source,
    recordedAt: new Date(e.recordedAt),
    receivedAt: new Date(e.receivedAt),
    valueNumeric: e.valueNumeric ?? null,
    valueText: e.valueText ?? null,
    valueJson: e.valueJson ?? null,
    unit: e.unit ?? null,
    locationType: e.locationType ?? null,
    signalCode: e.signalCode ?? null,
  }));
}

export async function derniereValeurNumerique(
  metricType: string,
  client: FirestoreDocClient = getCarAiClient(),
): Promise<{ valeur: number; recordedAt: Date; source: string } | null> {
  const state = await readLatestState(client);
  if (!state) return null;
  const matches = Object.values(state.entries)
    .filter((e) => e.metricType === metricType && typeof e.valueNumeric === "number")
    .sort((a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime());
  const first = matches[0];
  if (!first || typeof first.valueNumeric !== "number") return null;
  return {
    valeur: first.valueNumeric,
    recordedAt: new Date(first.recordedAt),
    source: first.source,
  };
}
