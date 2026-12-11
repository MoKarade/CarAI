// lib/vehicle/inventaire.ts — inventaire de ce que la base Firestore contient RÉELLEMENT.

import {
  getCarAiClient,
  listWebhookDeliveries,
  readSnapshotsInRange,
  type FirestoreDocClient,
} from "@/lib/db/firestoreAdapter";
import type { LigneInventaire, LigneLivraison } from "./inventairePure";

export * from "./inventairePure";

export async function inventaireMesures(
  client: FirestoreDocClient = getCarAiClient(),
): Promise<LigneInventaire[]> {
  const all = await readSnapshotsInRange({ client });
  const groupes = new Map<string, LigneInventaire>();

  for (const s of all) {
    const sig = s.signalCode ?? null;
    const key = `${s.source}|${s.metricType}|${sig ?? ""}`;
    const hasVal =
      s.valueNumeric !== null ||
      (s.valueText !== null && s.valueText !== "") ||
      (s.valueJson !== null && s.valueJson !== undefined);
    const cur = groupes.get(key);
    if (!cur) {
      groupes.set(key, {
        source: s.source,
        metricType: s.metricType,
        signalCode: sig,
        nbMesures: 1,
        nbValeurs: hasVal ? 1 : 0,
        premiere: s.recordedAt,
        derniere: s.recordedAt,
      });
    } else {
      cur.nbMesures += 1;
      if (hasVal) cur.nbValeurs += 1;
      if (s.recordedAt < cur.premiere) cur.premiere = s.recordedAt;
      if (s.recordedAt > cur.derniere) cur.derniere = s.recordedAt;
    }
  }

  return [...groupes.values()].sort(
    (a, b) =>
      a.source.localeCompare(b.source) ||
      a.metricType.localeCompare(b.metricType) ||
      (a.signalCode ?? "").localeCompare(b.signalCode ?? ""),
  );
}

export async function journalLivraisons(
  limite = 30,
  client: FirestoreDocClient = getCarAiClient(),
): Promise<LigneLivraison[]> {
  const list = await listWebhookDeliveries(client);
  return list.slice(0, limite).map((d) => ({
    eventId: d.eventId,
    eventType: d.eventType,
    receivedAt: d.receivedAt,
    snapshotsWritten: d.snapshotsWritten,
  }));
}
