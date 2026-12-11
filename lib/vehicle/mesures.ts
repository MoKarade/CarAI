// lib/vehicle/mesures.ts — requête FILTRÉE des mesures : tableau et export CSV.

import {
  getCarAiClient,
  readSnapshotsInRange,
  type FirestoreDocClient,
} from "@/lib/db/firestoreAdapter";
import type { VehicleSnapshot } from "@/lib/db/types";

export * from "./mesuresPure";

export interface FiltresMesures {
  metricType?: string | null;
  source?: string | null;
  depuis?: Date | null;
  avecValeurSeulement?: boolean;
}

export interface CurseurMesures {
  recordedAt: Date;
  id: string;
}

function aUneValeur(m: VehicleSnapshot): boolean {
  return m.valueNumeric !== null || m.valueText !== null || (m.valueJson !== null && m.valueJson !== undefined);
}

export async function listerMesures(
  options: {
    filtres?: FiltresMesures;
    limite?: number;
    offset?: number;
    curseur?: CurseurMesures | null;
    avecTotal?: boolean;
    client?: FirestoreDocClient;
  } = {},
): Promise<{ lignes: VehicleSnapshot[]; total: number | null }> {
  const {
    filtres = {},
    limite = 100,
    offset = 0,
    curseur = null,
    avecTotal = true,
    client = getCarAiClient(),
  } = options;

  const tous = await readSnapshotsInRange({
    debut: filtres.depuis ?? null,
    client,
  });

  const filtresAppliques = tous
    .filter((m) => {
      if (filtres.metricType && m.metricType !== filtres.metricType) return false;
      if (filtres.source && m.source !== filtres.source) return false;
      if (filtres.depuis && m.recordedAt.getTime() < filtres.depuis.getTime()) return false;
      if (filtres.avecValeurSeulement && !aUneValeur(m)) return false;
      return true;
    })
    .sort((a, b) => {
      const dt = b.recordedAt.getTime() - a.recordedAt.getTime();
      return dt !== 0 ? dt : b.id.localeCompare(a.id);
    });

  const total = avecTotal ? filtresAppliques.length : null;

  const apresCurseur = curseur
    ? filtresAppliques.filter((m) => {
        const mt = m.recordedAt.getTime();
        const ct = curseur.recordedAt.getTime();
        if (mt < ct) return true;
        if (mt === ct) return m.id.localeCompare(curseur.id) < 0;
        return false;
      })
    : filtresAppliques.slice(offset);

  return {
    lignes: apresCurseur.slice(0, limite),
    total,
  };
}
