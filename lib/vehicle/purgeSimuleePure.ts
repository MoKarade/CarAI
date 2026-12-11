// lib/vehicle/purgeSimuleePure.ts — motifs PURS de détection de données simulées.

export const LONDRES = { lat: 51.5014, lng: -0.1419 };
export const RAYON_LONDRES_KM = 100;
export { pressionImpossible, PRESSION_PLANCHER_KPA } from "./analysePure";

function distanceKmApprox(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dLat = (a.lat - b.lat) * 111;
  const dLng = (a.lng - b.lng) * 111 * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.hypot(dLat, dLng);
}

export type MotifPurge =
  | "position-nulle"
  | "position-londres"
  | "odometre-impossible"
  | "carburant-sur-electrique"
  | "pression-impossible";

export const LIBELLES_MOTIFS: Readonly<Record<MotifPurge, string>> = {
  "position-nulle": "Position à 0°, 0° — aucun véhicule ne s’y trouve",
  "position-londres": "Position à Londres — la voiture n’a jamais quitté le Québec",
  "odometre-impossible": "Odomètre supérieur au compteur actuel — un odomètre ne recule pas",
  "carburant-sur-electrique": "Niveau de carburant sur un véhicule électrique",
  "pression-impossible": "Les QUATRE pneus sous 50 kPa — la voiture ne roulerait pas",
};

export function motifPosition(coord: { lat: number; lng: number } | null): MotifPurge | null {
  if (!coord) return null;
  if (Math.abs(coord.lat) < 0.001 && Math.abs(coord.lng) < 0.001) return "position-nulle";
  if (distanceKmApprox(coord, LONDRES) <= RAYON_LONDRES_KM) return "position-londres";
  return null;
}

export interface CandidatePurge {
  id: string;
  metricType: string;
  recordedAt: Date;
  motif: MotifPurge;
  apercu: string;
}

export interface InventairePurge {
  candidates: CandidatePurge[];
  parMotif: Array<{ motif: MotifPurge; nb: number }>;
  odometreActuelKm: number | null;
}

export const MESSAGE_ECHEC_SUPPRESSION = "La suppression n’a pas abouti, réessaie.";
export const MESSAGE_ECHEC_INVENTAIRE = "L’inventaire n’a pas pu être lu, réessaie.";
