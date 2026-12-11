// lib/vehicle/history.ts — séries temporelles pour graphiques et tendances (Firestore).

import {
  getCarAiClient,
  readSnapshotsInRange,
  type FirestoreDocClient,
} from "@/lib/db/firestoreAdapter";
import {
  LIMITE_SERIE_BRUTE,
  filtrerOdometreMonotone,
  type Granularite,
  type PointSerie,
  type Serie,
} from "./historyPure";

export * from "./historyPure";

const AGREGATS_MAX = new Set(["odometer"]);

function debutTranche(d: Date, granularite: Granularite): number {
  const t = d.getTime();
  if (granularite === "heure") {
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours());
  }
  if (granularite === "jour") {
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  if (granularite === "semaine") {
    const day = d.getUTCDay();
    const diff = (day + 6) % 7;
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diff);
  }
  return t;
}

export async function lireSerie(params: {
  metricType: string;
  debut?: Date;
  fin?: Date;
  granularite?: Granularite;
  source?: string;
  limite?: number;
  client?: FirestoreDocClient;
}): Promise<Serie> {
  const {
    metricType,
    debut,
    fin,
    granularite = "brut",
    source,
    limite = LIMITE_SERIE_BRUTE,
    client = getCarAiClient(),
  } = params;

  const all = await readSnapshotsInRange({ debut: debut ?? null, fin: fin ?? null, client });
  const filtrees = all.filter(
    (s) => s.metricType === metricType && (!source || s.source === source),
  );

  if (granularite === "brut") {
    const sorted = [...filtrees].sort(
      (a, b) => a.recordedAt.getTime() - b.recordedAt.getTime() || a.id.localeCompare(b.id),
    );
    const tronquee = sorted.length > limite;
    const lignes = tronquee ? sorted.slice(sorted.length - limite) : sorted;

    return {
      metricType,
      unite: lignes.find((l) => l.unit)?.unit ?? null,
      granularite,
      points: lignes.map((l) => ({
        instant: l.recordedAt,
        valeur: l.valueNumeric,
        source: l.source,
        echantillons: 1,
      })),
      vide: lignes.length === 0,
      tronquee,
    };
  }

  const estMax = AGREGATS_MAX.has(metricType);
  const buckets = new Map<
    string,
    { instantMs: number; source: string; values: number[]; unite: string | null }
  >();

  for (const s of filtrees) {
    if (s.valueNumeric === null) continue;
    const tMs = debutTranche(s.recordedAt, granularite);
    const key = `${tMs}|${s.source}`;
    const b = buckets.get(key) ?? {
      instantMs: tMs,
      source: s.source,
      values: [],
      unite: s.unit ?? null,
    };
    b.values.push(s.valueNumeric);
    if (!b.unite && s.unit) b.unite = s.unit;
    buckets.set(key, b);
  }

  const points: PointSerie[] = [...buckets.values()]
    .sort((a, b) => a.instantMs - b.instantMs || a.source.localeCompare(b.source))
    .map((b) => ({
      instant: new Date(b.instantMs),
      valeur: estMax
        ? Math.max(...b.values)
        : b.values.reduce((acc, v) => acc + v, 0) / b.values.length,
      source: b.source,
      echantillons: b.values.length,
    }));

  return {
    metricType,
    unite: points.length > 0 ? (filtrees.find((l) => l.unit)?.unit ?? null) : null,
    granularite,
    points,
    vide: points.length === 0,
    tronquee: false,
  };
}

export async function historiqueOdometre(
  params: { debut?: Date; granularite?: Granularite; client?: FirestoreDocClient } = {},
): Promise<Array<{ km: number; mesureLe: Date }>> {
  const serie = await lireSerie({
    metricType: "odometer",
    debut: params.debut,
    granularite: params.granularite ?? "jour",
    client: params.client,
  });

  return filtrerOdometreMonotone(
    serie.points
      .filter((p): p is PointSerie & { valeur: number } => p.valeur !== null)
      .map((p) => ({ km: p.valeur, mesureLe: p.instant })),
  );
}
