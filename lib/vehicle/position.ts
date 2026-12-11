// lib/vehicle/position.ts — les positions du véhicule (Firestore + ré-exports PURS).

import {
  getCarAiClient,
  readSnapshotsInRange,
  type FirestoreDocClient,
} from "@/lib/db/firestoreAdapter";
import { coordonneesDuJson, type PointPosition } from "./positionPure";

export * from "./positionPure";

export async function historiquePositions(
  options: { depuis?: Date | null; limite?: number; client?: FirestoreDocClient } = {},
): Promise<PointPosition[]> {
  const { depuis = null, limite = 3_000, client = getCarAiClient() } = options;

  const all = await readSnapshotsInRange({ debut: depuis, client });
  const filtrees = all.filter(
    (s) =>
      (s.metricType === "location" || s.locationType !== null) &&
      s.valueJson !== null &&
      s.valueJson !== undefined,
  );
  const recent = filtrees.length > limite ? filtrees.slice(filtrees.length - limite) : filtrees;

  const points: PointPosition[] = [];
  for (const ligne of recent) {
    const coord = coordonneesDuJson(ligne.valueJson);
    if (!coord) continue;
    points.push({
      t: ligne.recordedAt,
      lat: coord.lat,
      lng: coord.lng,
      type: ligne.locationType ?? null,
    });
  }
  return points;
}
