// tests/inventaire.test.ts — inventaire et rétention, sur le VRAI schéma.
//
// PGlite (Postgres compilé en WASM) + les migrations RÉELLES du dossier drizzle/ : ce que
// ces tests exercent est le schéma que la production applique, index uniques compris. Pas
// de mock — c'est l'exigence « au moins un test d'intégration par feature » de l'écosystème.
//
// Deux propriétés s'y verrouillent :
//   1. L'inventaire agrège fidèlement ce que la base contient (comptes, bornes de dates).
//   2. La purge du raw VIDE le payload de transport hors fenêtre SANS toucher ni aux
//      lignes de livraison (surveillance du silence) ni aux mesures (conservées à vie).

import { describe, expect, it } from "vitest";
import { insertWebhookDelivery, listWebhookDeliveries, readSnapshotsInRange } from "@/lib/db/firestoreAdapter";
import {
  bilanCouverture,
  inventaireMesures,
  journalLivraisons,
  type LigneInventaire,
} from "@/lib/vehicle/inventaire";
import {
  derniereEcritureReussie,
  purgerRawWebhooks,
  retentionRawJours,
} from "@/lib/smartcar/ingest";
import { SIGNAUX_CONFIRMES_BZ } from "@/lib/smartcar/signals";
import { baseFirestoreTest, semerSnapshots } from "./aides/baseFirestore";

const fx = baseFirestoreTest();

const T0 = new Date("2026-08-01T10:00:00.000Z");
const T1 = new Date("2026-08-02T10:00:00.000Z");
const T2 = new Date("2026-08-03T10:00:00.000Z");

describe("inventaireMesures — agrégat par (source, métrique, code)", () => {
  it("compte les mesures et borne première/dernière", async () => {
    await semerSnapshots(
      [
        { recordedAt: T0, source: "smartcar", metricType: "battery_soc", signalCode: "tractionbattery-stateofcharge", valueNumeric: 70 },
        { recordedAt: T1, source: "smartcar", metricType: "battery_soc", signalCode: "tractionbattery-stateofcharge", valueNumeric: 72 },
        { recordedAt: T2, source: "smartcar", metricType: "battery_soc", signalCode: "tractionbattery-stateofcharge", valueNumeric: 74 },
        { recordedAt: T1, source: "smartcar", metricType: "odometer", signalCode: "odometer-traveleddistance", valueNumeric: 1200 },
      ],
      fx.client(),
    );

    const inventaire = await inventaireMesures(fx.client());
    expect(inventaire).toHaveLength(2);

    const soc = inventaire.find((l) => l.metricType === "battery_soc");
    expect(soc).toMatchObject({ source: "smartcar", nbMesures: 3 });
    expect(soc!.premiere.toISOString()).toBe(T0.toISOString());
    expect(soc!.derniere.toISOString()).toBe(T2.toISOString());

    const odo = inventaire.find((l) => l.metricType === "odometer");
    expect(odo!.nbMesures).toBe(1);
  });

  it("sépare deux SOURCES d'une même métrique (jamais fusionnées, Doc 4 §3.1)", async () => {
    await semerSnapshots(
      [
        { recordedAt: T0, source: "smartcar", metricType: "battery_soc", signalCode: "tractionbattery-stateofcharge", valueNumeric: 70 },
        { recordedAt: T0, source: "toyota_na", metricType: "battery_soc", signalCode: null, valueNumeric: 71 },
      ],
      fx.client(),
    );

    const inventaire = await inventaireMesures(fx.client());
    expect(inventaire.map((l) => l.source).sort()).toEqual(["smartcar", "toyota_na"]);
  });

  it("ordre DÉTERMINISTE quand deux codes partagent une métrique", async () => {
    await semerSnapshots(
      [
        { recordedAt: T0, source: "smartcar", metricType: "battery_capacity", signalCode: "zzz-code", valueNumeric: 71 },
        { recordedAt: T1, source: "smartcar", metricType: "battery_capacity", signalCode: "aaa-code", valueNumeric: 70 },
      ],
      fx.client(),
    );

    const inventaire = await inventaireMesures(fx.client());
    expect(inventaire.map((l) => l.signalCode)).toEqual(["aaa-code", "zzz-code"]);
  });
});

describe("bilanCouverture — les absences sont NOMMÉES", () => {
  const ligne = (signalCode: string, source = "smartcar"): LigneInventaire => ({
    source,
    metricType: "x",
    signalCode,
    nbMesures: 1,
    nbValeurs: 1,
    premiere: T0,
    derniere: T0,
  });

  it("classe reçus / manquants / hors liste", () => {
    const bilan = bilanCouverture([
      ligne("tractionbattery-stateofcharge"),
      ligne("odometer-traveleddistance"),
      ligne("code-inconnu-du-rapport"),
    ]);

    expect(bilan.recus).toEqual(["tractionbattery-stateofcharge", "odometer-traveleddistance"]);
    expect(bilan.manquants).toHaveLength(SIGNAUX_CONFIRMES_BZ.length - 2);
    expect(bilan.manquants).toContain("closure-islocked");
    expect(bilan.horsListe).toEqual(["code-inconnu-du-rapport"]);
  });

  it("une mesure toyota_na ne prouve RIEN sur la souscription Smartcar", () => {
    const bilan = bilanCouverture([ligne("tractionbattery-stateofcharge", "toyota_na")]);
    expect(bilan.recus).toEqual([]);
    expect(bilan.manquants).toContain("tractionbattery-stateofcharge");
  });

  it("base pleine ⇒ zéro manquant", () => {
    const bilan = bilanCouverture(SIGNAUX_CONFIRMES_BZ.map((c) => ligne(c)));
    expect(bilan.manquants).toEqual([]);
    expect(bilan.recus).toHaveLength(SIGNAUX_CONFIRMES_BZ.length);
  });
});

describe("journalLivraisons — plus récentes d'abord, borné", () => {
  it("ordonne et respecte la limite", async () => {
    await insertWebhookDelivery({ eventId: "e1", eventType: "VEHICLE_STATE", receivedAt: T0, snapshotsWritten: 11, raw: {} }, fx.client());
    await insertWebhookDelivery({ eventId: "e2", eventType: "VEHICLE_STATE", receivedAt: T2, snapshotsWritten: 0, raw: {} }, fx.client());
    await insertWebhookDelivery({ eventId: "e3", eventType: "VEHICLE_STATE_TEST", receivedAt: T1, snapshotsWritten: 0, raw: {} }, fx.client());

    const journal = await journalLivraisons(2, fx.client());
    expect(journal.map((l) => l.eventId)).toEqual(["e2", "e3"]);
  });
});

describe("purgerRawWebhooks — le transport se vide, RIEN d'autre", () => {
  const MAINTENANT = new Date("2026-11-15T00:00:00.000Z");
  const VIEILLE = new Date("2026-08-01T00:00:00.000Z"); // 106 jours avant
  const RECENTE = new Date("2026-11-10T00:00:00.000Z"); // 5 jours avant

  async function inserer() {
    await insertWebhookDelivery({ eventId: "vieille", eventType: "VEHICLE_STATE", receivedAt: VIEILLE, snapshotsWritten: 11, raw: { grosse: "charge" } }, fx.client());
    await insertWebhookDelivery({ eventId: "recente", eventType: "VEHICLE_STATE", receivedAt: RECENTE, snapshotsWritten: 3, raw: { autre: "charge" } }, fx.client());
  }

  it("vide le raw hors fenêtre, garde la LIGNE et le raw récent", async () => {
    await inserer();
    const purgees = await purgerRawWebhooks({
      maintenant: MAINTENANT,
      retentionJours: 90,
      client: fx.client(),
    });
    expect(purgees).toBe(1);

    const lignes = await listWebhookDeliveries(fx.client());
    const vieille = lignes.find((l) => l.eventId === "vieille");
    const recente = lignes.find((l) => l.eventId === "recente");

    expect(vieille).toBeDefined();
    expect(vieille!.raw).toBeNull();
    expect(vieille!.snapshotsWritten).toBe(11);
    expect(recente!.raw).toEqual({ autre: "charge" });
  });

  it("est idempotente : un second passage ne touche plus rien", async () => {
    await inserer();
    await purgerRawWebhooks({ maintenant: MAINTENANT, retentionJours: 90, client: fx.client() });
    const deuxieme = await purgerRawWebhooks({
      maintenant: MAINTENANT,
      retentionJours: 90,
      client: fx.client(),
    });
    expect(deuxieme).toBe(0);
  });

  it("rétention 0 = tout garder, aucune requête destructrice", async () => {
    await inserer();
    const purgees = await purgerRawWebhooks({
      maintenant: MAINTENANT,
      retentionJours: 0,
      client: fx.client(),
    });
    expect(purgees).toBe(0);

    const lignes = await listWebhookDeliveries(fx.client());
    expect(lignes.every((l) => l.raw !== null)).toBe(true);
  });

  it("ne touche JAMAIS aux mesures, même anciennes", async () => {
    await semerSnapshots(
      [{ recordedAt: VIEILLE, source: "smartcar", metricType: "odometer", valueNumeric: 500 }],
      fx.client(),
    );
    await inserer();
    await purgerRawWebhooks({ maintenant: MAINTENANT, retentionJours: 90, client: fx.client() });

    const mesures = await readSnapshotsInRange({ client: fx.client() });
    expect(mesures).toHaveLength(1);
    expect(mesures[0]!.valueNumeric).toBe(500);
  });

  it("GARDE : une base qui n'a JAMAIS rien écrit ne purge rien", async () => {
    await insertWebhookDelivery({ eventId: "cassee-1", eventType: "VEHICLE_STATE", receivedAt: VIEILLE, snapshotsWritten: 0, raw: { seule: "copie" } }, fx.client());
    const purgees = await purgerRawWebhooks({
      maintenant: MAINTENANT,
      retentionJours: 90,
      client: fx.client(),
    });
    expect(purgees).toBe(0);

    const lignes = await listWebhookDeliveries(fx.client());
    expect(lignes[0]!.raw).toEqual({ seule: "copie" });
  });

  it("GARDE : un raw reçu APRÈS la dernière écriture réussie est sanctuarisé, même hors fenêtre", async () => {
    const ECRITURE = new Date("2026-06-01T00:00:00.000Z");
    const CASSEE = new Date("2026-07-01T00:00:00.000Z");
    await insertWebhookDelivery({ eventId: "saine", eventType: "VEHICLE_STATE", receivedAt: ECRITURE, snapshotsWritten: 5, raw: { redondant: true } }, fx.client());
    await insertWebhookDelivery({ eventId: "cassee", eventType: "VEHICLE_STATE", receivedAt: CASSEE, snapshotsWritten: 0, raw: { seule: "copie" } }, fx.client());

    const purgees = await purgerRawWebhooks({
      maintenant: MAINTENANT,
      retentionJours: 90,
      client: fx.client(),
    });

    expect(purgees).toBe(1);
    const lignes = await listWebhookDeliveries(fx.client());
    expect(lignes.find((l) => l.eventId === "saine")!.raw).toBeNull();
    expect(lignes.find((l) => l.eventId === "cassee")!.raw).toEqual({ seule: "copie" });
  });
});

describe("derniereEcritureReussie — le signal qui distingue dédup et pipeline cassé", () => {
  it("rend la date de la dernière livraison qui a ÉCRIT, ignore les 0", async () => {
    await insertWebhookDelivery({ eventId: "w1", eventType: "VEHICLE_STATE", receivedAt: T0, snapshotsWritten: 11, raw: {} }, fx.client());
    await insertWebhookDelivery({ eventId: "w2", eventType: "VEHICLE_STATE", receivedAt: T2, snapshotsWritten: 0, raw: {} }, fx.client());
    const date = await derniereEcritureReussie(fx.client());
    expect(date?.toISOString()).toBe(T0.toISOString());
  });

  it("null quand rien n'a jamais été écrit — distinct de « pas de livraison »", async () => {
    await insertWebhookDelivery({ eventId: "w3", eventType: "VEHICLE_STATE", receivedAt: T0, snapshotsWritten: 0, raw: {} }, fx.client());
    expect(await derniereEcritureReussie(fx.client())).toBeNull();
  });
});

describe("retentionRawJours — une variable mal tapée ne change pas la politique", () => {
  it("défaut 90, `0` désactive, invalide/négatif retombe au défaut", () => {
    expect(retentionRawJours({})).toBe(90);
    expect(retentionRawJours({ WEBHOOK_RAW_RETENTION_JOURS: "30" })).toBe(30);
    expect(retentionRawJours({ WEBHOOK_RAW_RETENTION_JOURS: "0" })).toBe(0);
    expect(retentionRawJours({ WEBHOOK_RAW_RETENTION_JOURS: "abc" })).toBe(90);
    expect(retentionRawJours({ WEBHOOK_RAW_RETENTION_JOURS: "-5" })).toBe(90);
    expect(retentionRawJours({ WEBHOOK_RAW_RETENTION_JOURS: " " })).toBe(90);
  });

  it("une valeur FRACTIONNAIRE retombe au défaut — jamais arrondie vers 0 = « tout garder »", () => {
    // `Math.floor("0.5")` donnait 0, le sentinel « conserver pour toujours » : demander
    // une rétention PLUS courte désactivait la purge, en silence (revue du 06/08/2026).
    expect(retentionRawJours({ WEBHOOK_RAW_RETENTION_JOURS: "0.5" })).toBe(90);
    expect(retentionRawJours({ WEBHOOK_RAW_RETENTION_JOURS: "7.5" })).toBe(90);
  });
});
