// lib/vehicle/creneau.ts — réservation atomique par OCC Firestore (`config/{cle}`).

import {
  getCarAiClient,
  readConfigEntry,
  reserveSlotAtomic,
  type FirestoreDocClient,
} from "@/lib/db/firestoreAdapter";

/**
 * Réserve le créneau `cle`, ou refuse. ATOMIQUE via OCC Firestore.
 */
export async function reserverCreneau(params: {
  cle: string;
  plancherMs: number;
  client?: FirestoreDocClient;
  maintenant?: Date;
}): Promise<boolean> {
  return reserveSlotAtomic({
    cle: params.cle,
    plancherMs: params.plancherMs,
    maintenant: params.maintenant,
    client: params.client ?? getCarAiClient(),
  });
}

/** Quand le créneau a été réservé pour la dernière fois. `null` s'il ne l'a jamais été. */
export async function derniereReservation(
  cle: string,
  client?: FirestoreDocClient,
): Promise<Date | null> {
  const entree = await readConfigEntry(cle, client ?? getCarAiClient());
  return entree ? entree.updatedAt : null;
}
