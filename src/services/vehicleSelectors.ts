// src/services/vehicleSelectors.ts — Sélecteurs PURS sur les snapshots en mémoire (pour le navigateur SPA).
// Zéro calcul dupliqué : tout délègue aux fonctions pures de `lib/vehicle/*`.

import type { VehicleSnapshot } from "@/lib/db/types";
import type { PointOdometre } from "@/lib/vehicle/lease";
import { filtrerOdometreMonotone, type Granularite } from "@/lib/vehicle/historyPure";
import type { PointPosition } from "@/lib/vehicle/positionPure";
import { coordonneesDuJson } from "@/lib/vehicle/positionPure";
import {
  aplatirJson,
  estMetriquePosition,
  filtrerPlausible,
  formeDeMetrique,
  granulariteCourbe,
  pressionImpossible,
  rouesDuJson,
  type ChangementEtat,
  type FeuilleJson,
  type GranulariteCourbe,
  type MetriqueDisponible,
  type PointSerie,
} from "@/lib/vehicle/analysePure";

function debutTranche(d: Date, g: Granularite): number {
  if (g === "heure") {
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours());
  }
  if (g === "jour") {
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  if (g === "semaine") {
    const day = d.getUTCDay();
    const diff = (day + 6) % 7;
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diff);
  }
  return d.getTime();
}

export function selectHistoriqueOdometre(
  snapshots: VehicleSnapshot[],
  options: { debut?: Date | null; granularite?: Granularite } = {},
): PointOdometre[] {
  const { debut = null, granularite = "jour" } = options;
  const startMs = debut ? debut.getTime() : -Infinity;
  const odoSnaps = snapshots.filter(
    (s) => s.metricType === "odometer" && s.valueNumeric !== null && s.recordedAt.getTime() >= startMs,
  );

  if (granularite === "brut") {
    return filtrerOdometreMonotone(
      odoSnaps.map((s) => ({ km: s.valueNumeric as number, mesureLe: s.recordedAt })),
    );
  }

  const buckets = new Map<string, { tMs: number; maxKm: number }>();
  for (const s of odoSnaps) {
    const tMs = debutTranche(s.recordedAt, granularite);
    const key = `${tMs}|${s.source}`;
    const cur = buckets.get(key);
    const val = s.valueNumeric as number;
    if (!cur || val > cur.maxKm) {
      buckets.set(key, { tMs, maxKm: val });
    }
  }
  return filtrerOdometreMonotone(
    [...buckets.values()].map((b) => ({ km: b.maxKm, mesureLe: new Date(b.tMs) })),
  );
}

export function selectPositions(
  snapshots: VehicleSnapshot[],
  options: { depuis?: Date | null; limite?: number } = {},
): PointPosition[] {
  const { depuis = null, limite = 3_000 } = options;
  const startMs = depuis ? depuis.getTime() : -Infinity;
  const filtered = snapshots
    .filter(
      (s) =>
        (s.metricType === "location" || s.locationType !== null) &&
        s.valueJson !== null &&
        s.valueJson !== undefined &&
        s.recordedAt.getTime() >= startMs,
    )
    .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
  const sliced = filtered.length > limite ? filtered.slice(filtered.length - limite) : filtered;
  const out: PointPosition[] = [];
  for (const s of sliced) {
    const coord = coordonneesDuJson(s.valueJson);
    if (!coord) continue;
    out.push({ t: s.recordedAt, lat: coord.lat, lng: coord.lng, type: s.locationType ?? null });
  }
  return out;
}

export function selectSerieNumerique(
  snapshots: VehicleSnapshot[],
  metricType: string,
  options: { depuis?: Date | null; jusqu?: Date | null; source?: string | null; limite?: number } = {},
): { points: PointSerie[]; unite: string | null; tronquee: boolean } {
  const { depuis = null, jusqu = null, source = null, limite = 4_000 } = options;
  if (estMetriquePosition(metricType)) return { points: [], unite: null, tronquee: false };
  const startMs = depuis ? depuis.getTime() : -Infinity;
  const endMs = jusqu ? jusqu.getTime() : Infinity;

  const filtered = snapshots
    .filter(
      (s) =>
        s.metricType === metricType &&
        s.valueNumeric !== null &&
        s.recordedAt.getTime() >= startMs &&
        s.recordedAt.getTime() <= endMs &&
        (!source || s.source === source),
    )
    .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());

  const tronquee = filtered.length > limite;
  const sliced = tronquee ? filtered.slice(filtered.length - limite) : filtered;
  const points = filtrerPlausible(
    metricType,
    sliced.map((s) => ({ t: s.recordedAt, valeur: s.valueNumeric as number })),
  );
  const unite = [...sliced].reverse().find((s) => s.unit)?.unit ?? null;
  return { points, unite, tronquee };
}

export function selectSerieCourbe(
  snapshots: VehicleSnapshot[],
  metricType: string,
  options: { depuis: Date | null; jusqu?: Date | null; maintenant: Date },
): {
  points: PointSerie[];
  unite: string | null;
  tronquee: boolean;
  granularite: GranulariteCourbe;
} {
  const { depuis, jusqu = null, maintenant } = options;
  const granularite = granulariteCourbe(depuis, jusqu, maintenant);
  if (granularite === "brut") {
    return { ...selectSerieNumerique(snapshots, metricType, { depuis, jusqu }), granularite };
  }
  if (estMetriquePosition(metricType)) {
    return { points: [], unite: null, tronquee: false, granularite };
  }

  const startMs = depuis ? depuis.getTime() : -Infinity;
  const endMs = jusqu ? jusqu.getTime() - 1 : Infinity;
  const filtered = snapshots.filter(
    (s) =>
      s.metricType === metricType &&
      s.valueNumeric !== null &&
      s.recordedAt.getTime() >= startMs &&
      s.recordedAt.getTime() <= endMs,
  );
  const isMax = metricType === "odometer";
  const buckets = new Map<string, { tMs: number; vals: number[]; unite: string | null }>();
  for (const s of filtered) {
    const tMs = debutTranche(s.recordedAt, granularite);
    const key = `${tMs}|${s.source}`;
    const b = buckets.get(key) ?? { tMs, vals: [], unite: s.unit ?? null };
    b.vals.push(s.valueNumeric as number);
    if (!b.unite && s.unit) b.unite = s.unit;
    buckets.set(key, b);
  }
  const bruts: PointSerie[] = [...buckets.values()]
    .sort((a, b) => a.tMs - b.tMs)
    .map((b) => ({
      t: new Date(b.tMs),
      valeur: isMax ? Math.max(...b.vals) : b.vals.reduce((acc, v) => acc + v, 0) / b.vals.length,
    }));
  return {
    points: filtrerPlausible(metricType, bruts),
    unite: filtered.find((s) => s.unit)?.unit ?? null,
    tronquee: false,
    granularite,
  };
}

export function selectSerieEtat(
  snapshots: VehicleSnapshot[],
  metricType: string,
  options: { depuis?: Date | null; limite?: number } = {},
): { changements: ChangementEtat[]; nbReleves: number } {
  const { depuis = null, limite = 4_000 } = options;
  if (estMetriquePosition(metricType)) return { changements: [], nbReleves: 0 };
  const startMs = depuis ? depuis.getTime() : -Infinity;
  const filtered = snapshots
    .filter(
      (s) =>
        s.metricType === metricType &&
        s.valueText !== null &&
        s.recordedAt.getTime() >= startMs,
    )
    .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
  const sliced = filtered.length > limite ? filtered.slice(filtered.length - limite) : filtered;
  const changements: ChangementEtat[] = [];
  let prec: string | null = null;
  for (const s of sliced) {
    const val = s.valueText ?? "";
    if (val === prec) continue;
    changements.push({ t: s.recordedAt, valeur: val });
    prec = val;
  }
  return { changements, nbReleves: sliced.length };
}

export function selectSeriesPneus(
  snapshots: VehicleSnapshot[],
  options: { depuis?: Date | null; limite?: number } = {},
): { series: Array<{ libelle: string; points: PointSerie[] }>; unite: string | null } {
  const { depuis = null, limite = 2_000 } = options;
  const startMs = depuis ? depuis.getTime() : -Infinity;
  const filtered = snapshots
    .filter(
      (s) =>
        s.metricType === "tire_pressure" &&
        s.valueJson !== null &&
        s.valueJson !== undefined &&
        s.recordedAt.getTime() >= startMs,
    )
    .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
  const sliced = filtered.length > limite ? filtered.slice(filtered.length - limite) : filtered;
  const parRoue = new Map<string, PointSerie[]>();
  let unite: string | null = null;
  for (const s of sliced) {
    if (pressionImpossible(s.valueJson)) continue;
    for (const r of rouesDuJson(s.valueJson)) {
      const arr = parRoue.get(r.libelle) ?? [];
      arr.push({ t: s.recordedAt, valeur: r.pression });
      parRoue.set(r.libelle, arr);
    }
    unite = unite ?? s.unit ?? null;
  }
  return {
    series: [...parRoue.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([libelle, points]) => ({ libelle, points })),
    unite,
  };
}

export function selectMetriquesDisponibles(
  snapshots: VehicleSnapshot[],
  options: { depuis?: Date | null } = {},
): MetriqueDisponible[] {
  const startMs = options.depuis ? options.depuis.getTime() : -Infinity;
  const map = new Map<
    string,
    {
      nbTotal: number;
      nbNumerique: number;
      nbTexte: number;
      nbJson: number;
      derniere: Date;
      unite: string | null;
    }
  >();
  for (const s of snapshots) {
    if (s.recordedAt.getTime() < startMs) continue;
    if (estMetriquePosition(s.metricType)) continue;
    const cur = map.get(s.metricType) ?? {
      nbTotal: 0,
      nbNumerique: 0,
      nbTexte: 0,
      nbJson: 0,
      derniere: s.recordedAt,
      unite: null,
    };
    cur.nbTotal += 1;
    if (s.valueNumeric !== null) cur.nbNumerique += 1;
    if (s.valueText !== null) cur.nbTexte += 1;
    if (s.valueJson !== null && s.valueJson !== undefined) cur.nbJson += 1;
    if (s.recordedAt >= cur.derniere) {
      cur.derniere = s.recordedAt;
      if (s.unit) cur.unite = s.unit;
    } else if (!cur.unite && s.unit) {
      cur.unite = s.unit;
    }
    map.set(s.metricType, cur);
  }
  return [...map.entries()]
    .map(([metricType, c]) => ({
      metricType,
      ...c,
      forme: formeDeMetrique(c),
    }))
    .sort((a, b) => b.nbTotal - a.nbTotal || a.metricType.localeCompare(b.metricType));
}

export function selectDernierEtatStructure(
  snapshots: VehicleSnapshot[],
  metricType: string,
): { feuilles: FeuilleJson[]; mesureLe: Date } | null {
  if (estMetriquePosition(metricType)) return null;
  const matches = snapshots
    .filter((s) => s.metricType === metricType && s.valueJson !== null && s.valueJson !== undefined)
    .sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime());
  const top = matches[0];
  if (!top) return null;
  return { feuilles: aplatirJson(top.valueJson), mesureLe: top.recordedAt };
}
