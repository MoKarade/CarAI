// lib/vehicle/rafraichissement.ts — la contre-pression du bouton « Rafraîchir maintenant ».

import type { FirestoreDocClient } from "@/lib/db/firestoreAdapter";
import { derniereReservation, reserverCreneau } from "@/lib/vehicle/creneau";

export const CLE_RAFRAICHIR = "poll.rafraichirManuel";
export const PLANCHER_RAFRAICHIR_MS = 60_000;

export type DecisionRafraichissement =
  | { autorise: true }
  | { autorise: false; resteSecondes: number };

export function deciderRafraichissement(params: {
  dernier: Date | null;
  maintenant: Date;
  plancherMs?: number;
}): DecisionRafraichissement {
  const { dernier, maintenant, plancherMs = PLANCHER_RAFRAICHIR_MS } = params;
  if (dernier === null) return { autorise: true };

  const ecoule = maintenant.getTime() - dernier.getTime();
  if (!Number.isFinite(ecoule)) return { autorise: false, resteSecondes: plancherMs / 1000 };
  if (ecoule >= plancherMs) return { autorise: true };

  return { autorise: false, resteSecondes: Math.ceil((plancherMs - ecoule) / 1000) };
}

export async function reserverRafraichissement(params?: {
  plancherMs?: number;
  client?: FirestoreDocClient;
  maintenant?: Date;
}): Promise<boolean> {
  return reserverCreneau({
    cle: CLE_RAFRAICHIR,
    plancherMs: params?.plancherMs ?? PLANCHER_RAFRAICHIR_MS,
    client: params?.client,
    maintenant: params?.maintenant,
  });
}

export async function dernierRafraichissement(client?: FirestoreDocClient): Promise<Date | null> {
  return derniereReservation(CLE_RAFRAICHIR, client);
}
