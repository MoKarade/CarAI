// lib/vehicle/service.ts — lecture de l'historique d'entretien (`serviceHistory/{dedupeKey}`).

import {
  getCarAiClient,
  readServiceHistory,
  type FirestoreDocClient,
} from "@/lib/db/firestoreAdapter";
import type { ServiceRecord } from "@/lib/db/types";

export async function lireEntretiens(params: {
  debut?: Date;
  fin?: Date;
  client?: FirestoreDocClient;
} = {}): Promise<ServiceRecord[]> {
  return readServiceHistory({
    debut: params.debut,
    fin: params.fin,
    client: params.client ?? getCarAiClient(),
  });
}

export function noteCompletude(entretiens: ServiceRecord[]): string | undefined {
  if (entretiens.length === 0) return undefined;
  const sansCout = entretiens.filter((e) => e.totalCost === null).length;
  if (sansCout === 0) return undefined;
  return `${sansCout} entretien(s) sur ${entretiens.length} sans coût fourni par la source. Tout total calculé sur ces données serait partiel.`;
}
