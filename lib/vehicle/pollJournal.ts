// lib/vehicle/pollJournal.ts — lecture/écriture du journal des passages du poll (`pollRuns/{AAAA-MM}`).

import {
  carAiBaseConfiguree,
  getCarAiClient,
  insertPollRun,
  readPollRunsInRange,
  type FirestoreDocClient,
} from "@/lib/db/firestoreAdapter";
import type { PassagePoll } from "./cadence";

export async function inscrirePassage(
  entree: {
    ok: boolean;
    raison?: string | null;
    recus: number;
    ecrits: number;
  },
  client?: FirestoreDocClient,
): Promise<void> {
  if (!client && !carAiBaseConfiguree()) return;
  try {
    await insertPollRun(entree, client ?? getCarAiClient());
  } catch (err) {
    console.error("[poll] trace du passage impossible", err);
  }
}

export async function passagesRecents(
  heures = 24,
  client?: FirestoreDocClient,
  maintenant = new Date(),
): Promise<PassagePoll[]> {
  if (!client && !carAiBaseConfiguree()) return [];
  try {
    const depuis = new Date(maintenant.getTime() - heures * 3_600_000);
    const lignes = await readPollRunsInRange(depuis, maintenant, client ?? getCarAiClient());
    return lignes.map((l) => ({ t: l.ranAt, ok: l.ok }));
  } catch (err) {
    console.error("[poll] lecture du journal impossible", err);
    return [];
  }
}
