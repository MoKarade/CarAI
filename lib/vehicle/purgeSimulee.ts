// lib/vehicle/purgeSimulee.ts — détection & suppression de données simulées (Firestore).

import {
  getCarAiClient,
  readSnapshotsInRange,
  removeSnapshotsFromFirestore,
  type FirestoreDocClient,
} from "@/lib/db/firestoreAdapter";
import { coordonneesDuJson } from "./positionPure";
import { pressionImpossible, rouesDuJson } from "./analysePure";
import {
  motifPosition,
  type CandidatePurge,
  type InventairePurge,
  type MotifPurge,
} from "./purgeSimuleePure";

export * from "./purgeSimuleePure";

export async function inventaireSimulees(
  client: FirestoreDocClient = getCarAiClient(),
): Promise<InventairePurge> {
  const candidates: CandidatePurge[] = [];
  const all = await readSnapshotsInRange({ client });

  for (const p of all) {
    if (p.metricType !== "location" || p.valueJson === null || p.valueJson === undefined) continue;
    const coord = coordonneesDuJson(p.valueJson);
    const motif = motifPosition(coord);
    if (!motif || !coord) continue;
    candidates.push({
      id: p.id,
      metricType: "location",
      recordedAt: p.recordedAt,
      motif,
      apercu: `${coord.lat.toFixed(4)}, ${coord.lng.toFixed(4)}`,
    });
  }

  const odos = all.filter((s) => s.metricType === "odometer" && s.valueNumeric !== null);
  const parDate = [...odos].sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime());
  const odometreActuelKm = parDate[0]?.valueNumeric ?? null;

  if (odometreActuelKm !== null) {
    for (const o of odos) {
      if (o.valueNumeric === null || o.valueNumeric <= odometreActuelKm) continue;
      candidates.push({
        id: o.id,
        metricType: "odometer",
        recordedAt: o.recordedAt,
        motif: "odometre-impossible",
        apercu: `${Math.round(o.valueNumeric)} km (compteur actuel : ${Math.round(odometreActuelKm)} km)`,
      });
    }
  }

  for (const c of all) {
    if (!c.metricType.startsWith("internalcombustionengine-")) continue;
    if (c.valueNumeric === null && c.valueText === null) continue;
    candidates.push({
      id: c.id,
      metricType: c.metricType,
      recordedAt: c.recordedAt,
      motif: "carburant-sur-electrique",
      apercu: c.valueNumeric !== null ? String(c.valueNumeric) : String(c.valueText),
    });
  }

  for (const pr of all) {
    if (pr.metricType !== "tire_pressure" || pr.valueJson === null || pr.valueJson === undefined) continue;
    if (!pressionImpossible(pr.valueJson)) continue;
    const roues = rouesDuJson(pr.valueJson);
    candidates.push({
      id: pr.id,
      metricType: "tire_pressure",
      recordedAt: pr.recordedAt,
      motif: "pression-impossible",
      apercu: roues.map((r) => Math.round(r.pression)).join(" / ") + " kPa",
    });
  }

  candidates.sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());

  const compte = new Map<MotifPurge, number>();
  for (const c of candidates) compte.set(c.motif, (compte.get(c.motif) ?? 0) + 1);

  return {
    candidates,
    parMotif: [...compte.entries()].map(([motif, nb]) => ({ motif, nb })),
    odometreActuelKm,
  };
}

export async function purgerParIds(
  ids: string[],
  client: FirestoreDocClient = getCarAiClient(),
): Promise<number> {
  return removeSnapshotsFromFirestore(ids, client);
}
