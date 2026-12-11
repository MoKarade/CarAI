// lib/vehicle/mesuresPure.ts — helpers PURS de filtrage/formatage des mesures.

import type { VehicleSnapshot } from "@/lib/db/types";
import { coordonneesDuJson, formaterCoordonnee } from "@/lib/vehicle/positionPure";

export function estPosition(mesure: VehicleSnapshot): boolean {
  if (mesure.metricType === "location") return true;
  if (mesure.signalCode?.toLowerCase().startsWith("location")) return true;
  if (mesure.locationType !== null) return true;
  if (mesure.valueJson && typeof mesure.valueJson === "object") {
    const cles = new Set(Object.keys(mesure.valueJson as object).map((c) => c.toLowerCase()));
    if (cles.has("latitude") || cles.has("longitude") || cles.has("lat") || cles.has("lng")) {
      return true;
    }
  }
  return false;
}

export function valeurAffichable(mesure: VehicleSnapshot): string {
  if (estPosition(mesure)) {
    const coord = coordonneesDuJson(mesure.valueJson);
    if (coord) {
      return `${formaterCoordonnee(coord.lat)}, ${formaterCoordonnee(coord.lng)}`;
    }
  }
  if (mesure.valueNumeric !== null) {
    return `${mesure.valueNumeric}${mesure.unit ? ` ${mesure.unit}` : ""}`;
  }
  if (mesure.valueText !== null) return mesure.valueText;
  if (mesure.valueJson !== null && mesure.valueJson !== undefined) {
    const texte = JSON.stringify(mesure.valueJson);
    return texte.length > 120 ? `${texte.slice(0, 117)}…` : texte;
  }
  return "non communiqué";
}

export const PERIODES = {
  "24h": 24 * 3_600_000,
  "7j": 7 * 86_400_000,
  "30j": 30 * 86_400_000,
  tout: null,
} as const;
export type Periode = keyof typeof PERIODES;

export function periodeValide(periode: string | null | undefined): Periode {
  return periode && Object.hasOwn(PERIODES, periode) ? (periode as Periode) : "tout";
}

export function depuisPourPeriode(periode: string | undefined, maintenant: Date): Date | null {
  const duree = PERIODES[periodeValide(periode)];
  if (duree === null) return null;
  return new Date(maintenant.getTime() - duree);
}

export function pageEffective(demandee: number, total: number, taillePage: number): number {
  const pages = Math.max(1, Math.ceil(total / taillePage));
  if (!Number.isInteger(demandee) || demandee < 1) return 1;
  return Math.min(demandee, pages);
}
