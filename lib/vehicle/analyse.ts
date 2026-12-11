// lib/vehicle/analyse.ts — moteur d'analyse Firestore + ré-exports PURS.

import {
  getCarAiClient,
  readLatestState,
  readSnapshotsInRange,
  type FirestoreDocClient,
} from "@/lib/db/firestoreAdapter";
import { lireSerie } from "./history";
import {
  aplatirJson,
  estMetriquePosition,
  filtrerPlausible,
  formeDeMetrique,
  granulariteCourbe,
  pressionImpossible,
  rouesDuJson,
  type ChangementEtat,
  type EtatSignal,
  type FeuilleJson,
  type GranulariteCourbe,
  type MetriqueDisponible,
  type PointSerie,
} from "./analysePure";

export * from "./analysePure";

export async function etatDesSignaux(
  client: FirestoreDocClient = getCarAiClient(),
): Promise<EtatSignal[]> {
  const state = await readLatestState(client);
  if (!state) return [];
  return Object.values(state.signals)
    .map((s) => ({
      signalCode: s.signalCode,
      metricType: s.metricType,
      source: s.source,
      dernierStatut: s.dernierStatut,
      derniereMesure: new Date(s.derniereMesure),
      porteValeur: Boolean(s.porteValeur),
      nbMesures: Number(s.nbMesures),
    }))
    .sort((a, b) => b.nbMesures - a.nbMesures || a.signalCode.localeCompare(b.signalCode));
}

export async function serieNumerique(
  metricType: string,
  options: {
    depuis?: Date | null;
    source?: string | null;
    limite?: number;
    client?: FirestoreDocClient;
  } = {},
): Promise<{ points: PointSerie[]; unite: string | null; tronquee: boolean }> {
  const { depuis = null, source = null, limite = 4_000, client = getCarAiClient() } = options;

  if (metricType === "location" || metricType.toLowerCase().startsWith("location")) {
    return { points: [], unite: null, tronquee: false };
  }

  const all = await readSnapshotsInRange({ debut: depuis, client });
  const filtrees = all
    .filter(
      (s) =>
        s.metricType === metricType &&
        s.valueNumeric !== null &&
        (!source || s.source === source),
    )
    .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime() || a.id.localeCompare(b.id));

  const tronquee = filtrees.length > limite;
  const lignes = tronquee ? filtrees.slice(filtrees.length - limite) : filtrees;

  const bruts: PointSerie[] = lignes.map((l) => ({
    t: l.recordedAt,
    valeur: l.valueNumeric as number,
  }));

  return {
    points: filtrerPlausible(metricType, bruts),
    unite: [...lignes].reverse().find((l) => l.unit)?.unit ?? null,
    tronquee,
  };
}

export async function serieCourbe(
  metricType: string,
  options: {
    depuis: Date | null;
    jusqu?: Date | null;
    maintenant: Date;
    client?: FirestoreDocClient;
  },
): Promise<{
  points: PointSerie[];
  unite: string | null;
  tronquee: boolean;
  granularite: GranulariteCourbe;
}> {
  const { depuis, jusqu = null, maintenant, client = getCarAiClient() } = options;
  const granularite = granulariteCourbe(depuis, jusqu, maintenant);

  if (granularite === "brut") {
    return { ...(await serieNumerique(metricType, { depuis, client })), granularite };
  }
  if (estMetriquePosition(metricType)) {
    return { points: [], unite: null, tronquee: false, granularite };
  }

  const serie = await lireSerie({
    metricType,
    debut: depuis ?? undefined,
    fin: jusqu ? new Date(jusqu.getTime() - 1) : undefined,
    granularite,
    client,
  });
  const bruts: PointSerie[] = [];
  for (const p of serie.points) {
    if (p.valeur !== null && Number.isFinite(p.valeur)) bruts.push({ t: p.instant, valeur: p.valeur });
  }
  return {
    points: filtrerPlausible(metricType, bruts),
    unite: serie.unite,
    tronquee: serie.tronquee,
    granularite,
  };
}

export async function metriquesDisponibles(
  options: { depuis?: Date | null; client?: FirestoreDocClient } = {},
): Promise<MetriqueDisponible[]> {
  const { depuis = null, client = getCarAiClient() } = options;
  const all = await readSnapshotsInRange({ debut: depuis, client });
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

  for (const s of all) {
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

export async function serieEtat(
  metricType: string,
  options: { depuis?: Date | null; limite?: number; client?: FirestoreDocClient } = {},
): Promise<{ changements: ChangementEtat[]; nbReleves: number }> {
  const { depuis = null, limite = 4_000, client = getCarAiClient() } = options;
  if (estMetriquePosition(metricType)) return { changements: [], nbReleves: 0 };

  const all = await readSnapshotsInRange({ debut: depuis, client });
  const filtrees = all
    .filter((s) => s.metricType === metricType && s.valueText !== null)
    .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime() || a.id.localeCompare(b.id));

  const lignes = filtrees.length > limite ? filtrees.slice(filtrees.length - limite) : filtrees;

  const changements: ChangementEtat[] = [];
  let precedent: string | null = null;
  for (const ligne of lignes) {
    const valeur = ligne.valueText ?? "";
    if (valeur === precedent) continue;
    changements.push({ t: ligne.recordedAt, valeur });
    precedent = valeur;
  }

  return { changements, nbReleves: lignes.length };
}

export async function dernierEtatStructure(
  metricType: string,
  options: { client?: FirestoreDocClient } = {},
): Promise<{ feuilles: FeuilleJson[]; mesureLe: Date } | null> {
  const { client = getCarAiClient() } = options;
  if (estMetriquePosition(metricType)) return null;

  const state = await readLatestState(client);
  if (!state) return null;
  const matches = Object.values(state.entries)
    .filter((e) => e.metricType === metricType && e.valueJson !== null && e.valueJson !== undefined)
    .sort((a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime());
  const top = matches[0];
  if (!top) return null;
  return {
    feuilles: aplatirJson(top.valueJson),
    mesureLe: new Date(top.recordedAt),
  };
}

export async function seriesPneus(
  options: { depuis?: Date | null; limite?: number; client?: FirestoreDocClient } = {},
): Promise<{ series: Array<{ libelle: string; points: PointSerie[] }>; unite: string | null }> {
  const { depuis = null, limite = 2_000, client = getCarAiClient() } = options;

  const all = await readSnapshotsInRange({ debut: depuis, client });
  const filtrees = all
    .filter((s) => s.metricType === "tire_pressure" && s.valueJson !== null && s.valueJson !== undefined)
    .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime() || a.id.localeCompare(b.id));
  const lignes = filtrees.length > limite ? filtrees.slice(filtrees.length - limite) : filtrees;

  const parRoue = new Map<string, PointSerie[]>();
  let unite: string | null = null;

  for (const ligne of lignes) {
    const t = ligne.recordedAt;
    if (pressionImpossible(ligne.valueJson)) continue;
    for (const roue of rouesDuJson(ligne.valueJson)) {
      const liste = parRoue.get(roue.libelle) ?? [];
      liste.push({ t, valeur: roue.pression });
      parRoue.set(roue.libelle, liste);
    }
    unite = unite ?? ligne.unit ?? null;
  }

  return {
    series: [...parRoue.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([libelle, points]) => ({ libelle, points })),
    unite,
  };
}
