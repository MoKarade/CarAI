// tests/aides/baseFirestore.ts — Fixture Firestore en mémoire pour les tests CarAI.

import { beforeEach } from "vitest";
import {
  createMemoryCarAiClient,
  insertSnapshotsToFirestore,
  resetCarAiFirestoreClient,
  setCarAiFirestoreClient,
  type FirestoreDocClient,
} from "@/lib/db/firestoreAdapter";
import type { NouveauSnapshot } from "@/lib/db/types";

export function baseFirestoreTest(): {
  client: () => FirestoreDocClient;
} {
  let current: FirestoreDocClient = createMemoryCarAiClient();
  setCarAiFirestoreClient(current);

  beforeEach(() => {
    current = createMemoryCarAiClient();
    setCarAiFirestoreClient(current);
  });

  return {
    client: () => current,
  };
}

export async function semerSnapshots(
  rows: Array<
    Partial<NouveauSnapshot> & {
      recordedAt: Date;
      source: string;
      metricType: string;
    }
  >,
  client?: FirestoreDocClient,
): Promise<number> {
  const c = client ?? (await import("@/lib/db/firestoreAdapter")).getCarAiClient();
  const inserted = await insertSnapshotsToFirestore(
    rows.map((r) => ({
      recordedAt: r.recordedAt,
      receivedAt: r.receivedAt ?? r.recordedAt,
      source: r.source,
      metricType: r.metricType,
      signalCode: r.signalCode ?? null,
      signalStatus: r.signalStatus ?? null,
      valueNumeric: r.valueNumeric ?? null,
      valueText: r.valueText ?? null,
      valueJson: r.valueJson ?? null,
      unit: r.unit ?? null,
      locationType: r.locationType ?? null,
    })),
    c,
  );
  return inserted.length;
}

export function nettoyerClientTest(): void {
  resetCarAiFirestoreClient();
}
