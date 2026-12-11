// tests/exportSauvegarde.test.ts — la sauvegarde externe chiffrée AES-256-GCM (Firestore + curseur).

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import {
  TABLES_PAGINEES,
  chiffrer,
  cleDepuisEnv,
  curseurInitial,
  decoderCurseur,
  dechiffrer,
  encoderCurseur,
  lireFichier,
  lireLotFirestore,
  type Lot,
} from "@/lib/export/sauvegarde";
import { decider } from "@/lib/export/acces";
import {
  insertCommandLog,
  insertPollRun,
  insertServiceRecords,
  writeConfigEntry,
} from "@/lib/db/firestoreAdapter";
import { baseFirestoreTest, semerSnapshots } from "./aides/baseFirestore";

const fx = baseFirestoreTest();
const CLE = randomBytes(32);

async function peupler(nbSnapshots: number) {
  const client = fx.client();
  await semerSnapshots(
    Array.from({ length: nbSnapshots }, (_, i) => ({
      recordedAt: new Date(Date.UTC(2026, 9, 1, 0, i * 15)),
      source: "smartcar",
      metricType: "battery_soc",
      signalCode: "essai",
      signalStatus: "SUCCESS",
      valueNumeric: 80 - i,
      valueJson: { i, texte: 'é"\\\n' },
      unit: "%",
    })),
    client,
  );
  await insertServiceRecords(
    [
      {
        source: "smartcar",
        serviceDate: new Date("2026-03-01T00:00:00Z"),
        odometerAtService: 1200,
        odometerUnit: "km",
        tasks: [{ nom: "rotation" }],
        serviceType: null,
        totalCost: 99.5,
        currency: "CAD",
        raw: null,
        dedupeKey: "essai-1",
      },
    ],
    client,
  );
  await insertCommandLog({ commandType: "lock", source: "smartcar", status: "success", issuedBy: "essai" }, client);
  await insertCommandLog({ commandType: "charge_limit", source: "smartcar", status: "success", params: { limite: 80 } }, client);
  await insertPollRun({ ok: true, recus: 84, ecrits: 3 }, client);
  await insertPollRun({ ok: false, recus: 0, ecrits: 0 }, client);
  await writeConfigEntry("bail", { debut: "2026-01-01" }, { client });
  await writeConfigEntry("lieux", { items: [{ nom: "Maison", lat: 46.8, lng: -71.2, rayonM: 120 }] }, { client });
}

async function toutLire(depuis = curseurInitial(), lignesMax = 10): Promise<Lot[]> {
  const lots: Lot[] = [];
  let curseur = depuis;
  for (let garde = 0; garde < 100; garde += 1) {
    const lot = await lireLotFirestore({ client: fx.client(), curseur, cle: CLE, lignesMax });
    lots.push(lot);
    if (lot.termine) return lots;
    curseur = decoderCurseur(lot.curseur)!;
  }
  throw new Error("l'export ne se termine pas");
}

describe("chiffrement du lot", () => {
  it("aller-retour : ce qui est chiffré se relit à l'identique", () => {
    const clair = Buffer.from("des mesures, des accents é à ü, des lignes\nencore");
    expect(dechiffrer(chiffrer(clair, CLE), CLE).equals(clair)).toBe(true);
  });

  it("le fichier ne contient pas le clair, et deux chiffrements du même clair diffèrent (IV neuf)", () => {
    const clair = Buffer.from("battery_soc battery_soc battery_soc");
    const a = chiffrer(clair, CLE);
    const b = chiffrer(clair, CLE);
    expect(a.includes(Buffer.from("battery_soc"))).toBe(false);
    expect(a.equals(b)).toBe(false);
  });

  it("une mauvaise clé est refusée, bruyamment", () => {
    const f = chiffrer(Buffer.from("x"), CLE);
    expect(() => dechiffrer(f, randomBytes(32))).toThrow(/mauvaise clé|altéré/);
  });

  it("un octet changé n'importe où est refusé (corps, étiquette, en-tête)", () => {
    const f = chiffrer(Buffer.from("des données importantes"), CLE);
    for (const i of [8 + 12, f.length - 1, 6]) {
      const abime = Buffer.from(f);
      abime[i] = abime[i]! ^ 0xff;
      expect(() => dechiffrer(abime, CLE), `octet ${i}`).toThrow();
    }
  });

  it("un fichier qui n'est pas un lot CarAI est refusé avec un message clair", () => {
    expect(() => dechiffrer(Buffer.from("n'importe quoi de suffisamment long pour passer"), CLE)).toThrow(/pas un lot/);
  });
});

describe("clé et curseur", () => {
  it("la clé est 32 octets en base64, sinon null", () => {
    expect(cleDepuisEnv(CLE.toString("base64"))?.equals(CLE)).toBe(true);
    expect(cleDepuisEnv(undefined)).toBeNull();
    expect(cleDepuisEnv("  ")).toBeNull();
    expect(cleDepuisEnv(randomBytes(16).toString("base64"))).toBeNull();
  });

  it("le curseur fait l'aller-retour, et refuse tout ce qui n'a pas EXACTEMENT sa forme", () => {
    const c = { ...curseurInitial(), vehicle_snapshots: 42 };
    expect(decoderCurseur(encoderCurseur(c))).toEqual(c);
    expect(decoderCurseur(null)).toEqual(curseurInitial());
    expect(decoderCurseur("")).toEqual(curseurInitial());
    for (const mauvais of [
      "pas-du-base64-json",
      Buffer.from("[]").toString("base64url"),
      Buffer.from(JSON.stringify({ ...c, intrus: 1 })).toString("base64url"),
      Buffer.from(JSON.stringify({ ...c, poll_runs: -1 })).toString("base64url"),
      Buffer.from(JSON.stringify({ ...c, poll_runs: "3" })).toString("base64url"),
      Buffer.from(JSON.stringify({ vehicle_snapshots: 1 })).toString("base64url"),
    ]) {
      expect(decoderCurseur(mauvais), mauvais).toBeNull();
    }
  });
});

describe("lots et curseur, sur Firestore en mémoire", () => {
  it("enchaîne les lots sans trou ni doublon, config en dernier, puis rend le curseur final", async () => {
    await peupler(25);
    const lots = await toutLire();

    expect(lots.map((l) => [l.table, l.lignes])).toEqual([
      ["vehicle_snapshots", 10],
      ["vehicle_snapshots", 10],
      ["vehicle_snapshots", 5],
      ["service_history", 1],
      ["vehicle_commands_log", 2],
      ["poll_runs", 2],
      ["app_config", 2],
    ]);
    expect(lots.slice(0, -1).every((l) => !l.termine)).toBe(true);
    expect(lots.at(-1)!.termine).toBe(true);
  });

  it("la borne d'octets coupe un lot, mais au moins UNE rangée sort toujours", async () => {
    await peupler(5);
    const lot = await lireLotFirestore({
      client: fx.client(),
      curseur: curseurInitial(),
      cle: CLE,
      octetsMax: 1,
    });
    expect(lot.lignes).toBe(1);
    expect(decoderCurseur(lot.curseur)!.vehicle_snapshots).toBe(1);
    expect(lireFichier(lot.fichier, CLE)).toContain("battery_soc");
  });

  it("ne sert que les collections prévues : aucun otpCodes, aucun webhookDeliveries, aucun geocodeCache", () => {
    expect([...TABLES_PAGINEES]).toEqual(["vehicle_snapshots", "service_history", "vehicle_commands_log", "poll_runs"]);
    const exportees = readFileSync("lib/export/sauvegarde.ts", "utf8");
    expect(exportees).not.toMatch(/otpCodes|webhookDeliveries|geocodeCache/);
  });
});

describe("décision d'accès de la route (échec fermé)", () => {
  const ok = { EXPORT_TOKEN: "un-jeton-partage-assez-long", EXPORT_KEY: CLE.toString("base64") };

  it("503 sans jeton configuré, sans clé, ou avec une clé de mauvaise taille — même avec le bon jeton", () => {
    for (const env of [
      { EXPORT_KEY: ok.EXPORT_KEY },
      { EXPORT_TOKEN: ok.EXPORT_TOKEN },
      { ...ok, EXPORT_KEY: randomBytes(16).toString("base64") },
      {},
    ]) {
      expect(decider({ jeton: ok.EXPORT_TOKEN, apres: null, env })).toMatchObject({ type: "refus", statut: 503 });
    }
  });

  it("401 sans jeton, avec un mauvais jeton ou un jeton vide", () => {
    for (const jeton of [null, "", "mauvais", ok.EXPORT_TOKEN + "x"]) {
      expect(decider({ jeton, apres: null, env: ok })).toMatchObject({ type: "refus", statut: 401 });
    }
  });

  it("400 sur un curseur invalide, après l'authentification seulement", () => {
    expect(decider({ jeton: ok.EXPORT_TOKEN, apres: "n'importe quoi", env: ok })).toMatchObject({ type: "refus", statut: 400 });
    expect(decider({ jeton: "mauvais", apres: "n'importe quoi", env: ok })).toMatchObject({ statut: 401 });
  });

  it("feu vert : la clé et le curseur sont rendus", () => {
    const d = decider({ jeton: ok.EXPORT_TOKEN, apres: null, env: ok });
    expect(d.type).toBe("ok");
    if (d.type === "ok") {
      expect(d.cle.equals(CLE)).toBe(true);
      expect(d.curseur).toEqual(curseurInitial());
    }
  });

  it("la route Cloud Run passe par `decider` et n'accepte que GET", () => {
    const route = readFileSync("cloudrun/proxy/server.mjs", "utf8");
    expect(route).toContain('pathname === "/api/export/sauvegarde"');
    expect(route).toContain("decider(");
  });
});
