// lib/vehicle/historyPure.ts — types & filtre monotone PURS (navigateur + serveur).

export const GRANULARITES = ["brut", "heure", "jour", "semaine"] as const;
export type Granularite = (typeof GRANULARITES)[number];
export const LIMITE_SERIE_BRUTE = 50_000;

export interface PointSerie {
  instant: Date;
  valeur: number | null;
  source: string;
  echantillons: number;
}

export interface Serie {
  metricType: string;
  unite: string | null;
  granularite: Granularite;
  points: PointSerie[];
  vide: boolean;
  tronquee: boolean;
}

export function filtrerOdometreMonotone<T extends { km: number; mesureLe: Date }>(
  points: T[],
): T[] {
  const tries = [...points].sort((a, b) => a.mesureLe.getTime() - b.mesureLe.getTime());
  const garde: T[] = [];
  let minFutur = Number.POSITIVE_INFINITY;
  for (let i = tries.length - 1; i >= 0; i--) {
    const p = tries[i]!;
    if (p.km > minFutur) continue;
    minFutur = p.km;
    garde.push(p);
  }
  return garde.reverse();
}
