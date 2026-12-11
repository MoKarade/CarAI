// lib/vehicle/analysePure.ts — calculs PURS d'analyse, courbes SVG, pneus et découverte.

import type { EtatBail, PointOdometre } from "@/lib/vehicle/lease";
import { filtrerOdometreMonotone } from "./historyPure";

export interface EtatSignal {
  signalCode: string;
  metricType: string;
  source: string;
  dernierStatut: string | null;
  derniereMesure: Date;
  porteValeur: boolean;
  nbMesures: number;
}

export type ClasseSignal = "fonctionne" | "refuse" | "sans_valeur";
export type MotifRefus = "compatibilite" | "permission" | "amont" | "autre";

export function motifDuRefus(etat: EtatSignal): MotifRefus {
  const statut = etat.dernierStatut?.toUpperCase() ?? "";
  if (statut.includes("COMPATIBILITY")) return "compatibilite";
  if (statut.includes("PERMISSION")) return "permission";
  if (statut.includes("UPSTREAM")) return "amont";
  return "autre";
}

export function classerSignal(etat: EtatSignal): ClasseSignal {
  const statut = etat.dernierStatut?.toUpperCase() ?? null;
  if (statut !== null && statut !== "SUCCESS" && statut !== "UNKNOWN") return "refuse";
  return etat.porteValeur ? "fonctionne" : "sans_valeur";
}

export interface PointSerie {
  t: Date;
  valeur: number;
}

export const LIMITE_HISTORIQUE_COMPLET = 50_000;

export function filtrerPlausible(metricType: string, points: PointSerie[]): PointSerie[] {
  if (metricType !== "odometer") return points;
  const filtres = filtrerOdometreMonotone(points.map((p) => ({ km: p.valeur, mesureLe: p.t })));
  return filtres.map((f) => ({ t: f.mesureLe, valeur: f.km }));
}

export const SEUIL_COURBE_BRUTE_MS = 7 * 86_400_000 + 2 * 3_600_000;
export const SEUIL_COURBE_HORAIRE_MS = 45 * 86_400_000;
export type GranulariteCourbe = "brut" | "heure" | "jour";

export function granulariteCourbe(
  depuis: Date | null,
  jusqu: Date | null,
  maintenant: Date,
): GranulariteCourbe {
  if (depuis === null) return "jour";
  const duree = (jusqu ?? maintenant).getTime() - depuis.getTime();
  if (duree <= SEUIL_COURBE_BRUTE_MS) return "brut";
  if (duree <= SEUIL_COURBE_HORAIRE_MS) return "heure";
  return "jour";
}

export function libelleReleves(
  granularite: GranulariteCourbe,
  metricType: string,
  nb: number,
): string {
  if (granularite === "brut") return `${nb} relevés`;
  const agregat = metricType === "odometer" ? "maximum" : "moyenne";
  const tranche = granularite === "heure" ? "de l’heure" : "du jour";
  return `${nb} points — ${agregat} ${tranche}`;
}

export function sousEchantillonner(points: PointSerie[], cible = 300): PointSerie[] {
  if (points.length <= cible || cible < 2) return points;

  const sortie: PointSerie[] = [points[0]!];
  const taille = (points.length - 2) / (cible - 2);
  for (let seau = 0; seau < cible - 2; seau++) {
    const debut = 1 + Math.floor(seau * taille);
    const fin = Math.min(1 + Math.floor((seau + 1) * taille), points.length - 1);
    if (debut >= fin) continue;
    let iMin = debut;
    let iMax = debut;
    for (let i = debut; i < fin; i++) {
      if (points[i]!.valeur < points[iMin]!.valeur) iMin = i;
      if (points[i]!.valeur > points[iMax]!.valeur) iMax = i;
    }
    for (const i of iMin === iMax ? [iMin] : [Math.min(iMin, iMax), Math.max(iMin, iMax)]) {
      sortie.push(points[i]!);
    }
  }
  sortie.push(points[points.length - 1]!);
  return sortie;
}

export interface RepereY {
  y: number;
  valeur: number;
}

export interface BandeSurvol {
  gauchePct: number;
  largeurPct: number;
  xPct: number;
  yPct: number;
  valeur: number;
  t: Date;
}

export interface TraceSvg {
  polyline: string;
  min: number;
  max: number;
  premier: Date;
  dernier: Date;
  largeur: number;
  hauteur: number;
  reperes: RepereY[];
  bandes: BandeSurvol[];
}

export function bandesSurvol(
  points: PointSerie[],
  bornes: { t0: number; dureeMs: number; min: number; max: number },
): BandeSurvol[] {
  if (points.length < 2) return [];
  const { t0, dureeMs, min, max } = bornes;
  const etendue = max - min || 1;
  const xs = points.map((p) => ((p.t.getTime() - t0) / dureeMs) * 100);
  const arrondi = (n: number) => Math.round(n * 100) / 100;

  return points.map((p, i) => {
    const gauche = i === 0 ? 0 : (xs[i - 1]! + xs[i]!) / 2;
    const droite = i === points.length - 1 ? 100 : (xs[i]! + xs[i + 1]!) / 2;
    return {
      gauchePct: arrondi(gauche),
      largeurPct: arrondi(Math.max(0, droite - gauche)),
      xPct: arrondi(xs[i]!),
      yPct: arrondi(100 - ((p.valeur - min) / etendue) * 100),
      valeur: p.valeur,
      t: p.t,
    };
  });
}

export function traceSvg(
  points: PointSerie[],
  options: { largeur?: number; hauteur?: number } = {},
): TraceSvg | null {
  if (points.length === 0) return null;
  const { largeur = 600, hauteur = 160 } = options;
  const valeurs = points.map((p) => p.valeur);
  const brutMin = Math.min(...valeurs);
  const brutMax = Math.max(...valeurs);
  const marge = (brutMax - brutMin) * 0.05;
  const min = brutMax === brutMin ? brutMin - 1 : brutMin - marge;
  const max = brutMax === brutMin ? brutMax + 1 : brutMax + marge;

  const t0 = points[0]!.t.getTime();
  const t1 = points[points.length - 1]!.t.getTime();
  const dureeMs = Math.max(1, t1 - t0);

  let polyline = points
    .map((p) => {
      const x = ((p.t.getTime() - t0) / dureeMs) * largeur;
      const y = hauteur - ((p.valeur - min) / (max - min)) * hauteur;
      return `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`;
    })
    .join(" ");

  if (points.length === 1) {
    const y = polyline.split(",")[1]!;
    polyline = `0,${y} ${largeur},${y}`;
  }

  const reperes: RepereY[] = [0, 0.5, 1].map((fraction) => ({
    y: Math.round((hauteur - fraction * hauteur) * 10) / 10,
    valeur: min + fraction * (max - min),
  }));

  return {
    polyline,
    min: brutMin,
    max: brutMax,
    premier: points[0]!.t,
    dernier: points[points.length - 1]!.t,
    largeur,
    hauteur,
    reperes,
    bandes: bandesSurvol(points, { t0, dureeMs, min, max }),
  };
}

export function aireSvg(trace: TraceSvg): string {
  return `${trace.polyline} ${trace.largeur},${trace.hauteur} 0,${trace.hauteur}`;
}

export interface AxeDouble {
  libelle: string;
  unite: string | null;
  min: number;
  max: number;
  polyline: string;
  bandes: BandeSurvol[];
  derniereValeur: number;
  decimales: number;
  reperes: number[];
}

export interface TraceDouble {
  largeur: number;
  hauteur: number;
  gauche: AxeDouble;
  droite: AxeDouble;
  reperesY: number[];
  premier: Date;
  dernier: Date;
}

export function traceDouble(params: {
  gauche: { libelle: string; unite: string | null; points: PointSerie[] };
  droite: { libelle: string; unite: string | null; points: PointSerie[] };
  largeur?: number;
  hauteur?: number;
}): TraceDouble | null {
  const { largeur = 600, hauteur = 180 } = params;
  if (params.gauche.points.length === 0 || params.droite.points.length === 0) return null;

  const instants = [...params.gauche.points, ...params.droite.points].map((p) => p.t.getTime());
  const t0 = Math.min(...instants);
  const t1 = Math.max(...instants);
  const dureeMs = Math.max(1, t1 - t0);

  const FRACTIONS = [0, 0.5, 1];
  const reperesY = FRACTIONS.map((f) => Math.round((hauteur - f * hauteur) * 10) / 10);

  const projeterAxe = (serie: {
    libelle: string;
    unite: string | null;
    points: PointSerie[];
  }): AxeDouble => {
    const valeurs = serie.points.map((p) => p.valeur);
    const brutMin = Math.min(...valeurs);
    const brutMax = Math.max(...valeurs);
    const marge = (brutMax - brutMin) * 0.05;
    const min = brutMax === brutMin ? brutMin - 1 : brutMin - marge;
    const max = brutMax === brutMin ? brutMax + 1 : brutMax + marge;

    const xy = serie.points.map((p) => ({
      x: ((p.t.getTime() - t0) / dureeMs) * largeur,
      y: hauteur - ((p.valeur - min) / (max - min)) * hauteur,
    }));
    let polyline = xy
      .map((p) => `${Math.round(p.x * 10) / 10},${Math.round(p.y * 10) / 10}`)
      .join(" ");
    if (xy.length === 1) polyline = `0,${Math.round(xy[0]!.y * 10) / 10} ${largeur},${Math.round(xy[0]!.y * 10) / 10}`;

    return {
      libelle: serie.libelle,
      unite: serie.unite,
      min: brutMin,
      max: brutMax,
      polyline,
      bandes: bandesSurvol(serie.points, { t0, dureeMs, min, max }),
      derniereValeur: serie.points[serie.points.length - 1]!.valeur,
      decimales: decimalesPour(brutMin, brutMax),
      reperes: FRACTIONS.map((f) => min + f * (max - min)),
    };
  };

  return {
    largeur,
    hauteur,
    gauche: projeterAxe(params.gauche),
    droite: projeterAxe(params.droite),
    reperesY,
    premier: new Date(t0),
    dernier: new Date(t1),
  };
}

export interface SerieTracee {
  libelle: string;
  polyline: string;
  derniereValeur: number;
  derniereY: number;
  bandes: BandeSurvol[];
}

export interface TraceMulti {
  series: SerieTracee[];
  min: number;
  max: number;
  premier: Date;
  dernier: Date;
  largeur: number;
  hauteur: number;
  reperes: RepereY[];
}

export function traceMulti(
  series: Array<{ libelle: string; points: PointSerie[] }>,
  options: { largeur?: number; hauteur?: number } = {},
): TraceMulti | null {
  const { largeur = 600, hauteur = 200 } = options;
  const nonVides = series.filter((s) => s.points.length > 0);
  if (nonVides.length === 0) return null;

  const toutes = nonVides.flatMap((s) => s.points);
  const valeurs = toutes.map((p) => p.valeur);
  const brutMin = Math.min(...valeurs);
  const brutMax = Math.max(...valeurs);
  const marge = (brutMax - brutMin) * 0.08;
  const min = brutMax === brutMin ? brutMin - 1 : brutMin - marge;
  const max = brutMax === brutMin ? brutMax + 1 : brutMax + marge;

  const instants = toutes.map((p) => p.t.getTime());
  const t0 = Math.min(...instants);
  const t1 = Math.max(...instants);
  const dureeMs = Math.max(1, t1 - t0);

  const y = (valeur: number) => hauteur - ((valeur - min) / (max - min)) * hauteur;
  const arrondi = (n: number) => Math.round(n * 10) / 10;

  const tracees: SerieTracee[] = nonVides.map((s) => {
    const ordonnes = [...s.points].sort((a, b) => a.t.getTime() - b.t.getTime());
    const coords = ordonnes.map((p) => ({
      x: arrondi(((p.t.getTime() - t0) / dureeMs) * largeur),
      y: arrondi(y(p.valeur)),
    }));
    const points =
      coords.length === 1
        ? [
            { x: 0, y: coords[0]!.y },
            { x: largeur, y: coords[0]!.y },
          ]
        : coords;
    const dernier = ordonnes[ordonnes.length - 1]!;
    return {
      libelle: s.libelle,
      polyline: points.map((c) => `${c.x},${c.y}`).join(" "),
      derniereValeur: dernier.valeur,
      derniereY: arrondi(y(dernier.valeur)),
      bandes: bandesSurvol(ordonnes, { t0, dureeMs, min, max }),
    };
  });

  const reperes: RepereY[] = [0, 0.5, 1].map((fraction) => ({
    y: Math.round((hauteur - fraction * hauteur) * 10) / 10,
    valeur: min + fraction * (max - min),
  }));

  return {
    series: tracees,
    min: brutMin,
    max: brutMax,
    premier: new Date(t0),
    dernier: new Date(t1),
    largeur,
    hauteur,
    reperes,
  };
}

export type FormeMetrique = "numerique" | "etat" | "structure";

export interface MetriqueDisponible {
  metricType: string;
  nbTotal: number;
  nbNumerique: number;
  nbTexte: number;
  nbJson: number;
  unite: string | null;
  derniere: Date;
  forme: FormeMetrique;
}

export function estMetriquePosition(metricType: string): boolean {
  const m = metricType.toLowerCase();
  return m === "location" || m.startsWith("location") || m.includes("position");
}

export function formeDeMetrique(m: {
  nbNumerique: number;
  nbTexte: number;
  nbJson: number;
}): FormeMetrique {
  if (m.nbTexte > 0 && m.nbTexte >= m.nbNumerique) return "etat";
  if (m.nbNumerique > 0) return "numerique";
  if (m.nbJson > 0) return "structure";
  return "etat";
}

export function estMuette(m: { nbNumerique: number; nbTexte: number; nbJson: number }): boolean {
  return m.nbNumerique === 0 && m.nbTexte === 0 && m.nbJson === 0;
}

export const PRESSION_PLANCHER_KPA = 50;

export function rouesDuJson(valueJson: unknown): Array<{ libelle: string; pression: number }> {
  const corps = (valueJson ?? {}) as Record<string, unknown>;
  const liste: unknown[] = Array.isArray(valueJson)
    ? valueJson
    : Array.isArray(corps.values)
      ? (corps.values as unknown[])
      : Array.isArray((corps.values as Record<string, unknown> | undefined)?.values)
        ? ((corps.values as Record<string, unknown>).values as unknown[])
        : [];

  const sorties: Array<{ libelle: string; pression: number }> = [];
  for (const entree of liste) {
    const roue = (entree ?? {}) as Record<string, unknown>;
    const brutPression = roue.tirePressure;
    if (typeof brutPression !== "number" && typeof brutPression !== "string") continue;
    const pression = Number(brutPression);
    if (!Number.isFinite(pression) || pression <= 0) continue;
    const rangee = Number(roue.row) === 1 ? "arrière" : "avant";
    const cote = Number(roue.column) === 1 ? "droite" : "gauche";
    sorties.push({ libelle: `${rangee} ${cote}`, pression });
  }
  return sorties;
}

export function pressionImpossible(valueJson: unknown): boolean {
  const roues = rouesDuJson(valueJson);
  if (roues.length === 0) return false;
  return roues.every((r) => r.pression < PRESSION_PLANCHER_KPA);
}

export function decimalesPour(min: number, max: number): number {
  const amplitude = Math.abs(max - min);
  const echelle = Math.max(Math.abs(min), Math.abs(max));
  if (amplitude >= 10 || echelle >= 1000) return 0;
  if (amplitude >= 1 || echelle >= 10) return 1;
  return 2;
}

export interface ChangementEtat {
  t: Date;
  valeur: string;
}

export interface FeuilleJson {
  chemin: string;
  valeur: string;
  nombre: number | null;
}

export function aplatirJson(valeur: unknown, maxFeuilles = 60, maxProfondeur = 4): FeuilleJson[] {
  const sorties: FeuilleJson[] = [];
  const descendre = (v: unknown, chemin: string, profondeur: number): void => {
    if (sorties.length >= maxFeuilles) return;
    if (v === null || v === undefined) {
      sorties.push({ chemin, valeur: "—", nombre: null });
      return;
    }
    if (Array.isArray(v)) {
      if (profondeur >= maxProfondeur) return;
      v.forEach((element, i) => descendre(element, chemin ? `${chemin}.${i}` : String(i), profondeur + 1));
      return;
    }
    if (typeof v === "object") {
      if (profondeur >= maxProfondeur) return;
      for (const [cle, sous] of Object.entries(v as Record<string, unknown>)) {
        descendre(sous, chemin ? `${chemin}.${cle}` : cle, profondeur + 1);
      }
      return;
    }
    const nombre = typeof v === "number" && Number.isFinite(v) ? v : null;
    sorties.push({ chemin, valeur: String(v), nombre });
  };
  descendre(valeur, "", 0);
  return sorties;
}

export interface TraceBail {
  reel: string;
  alloue: string;
  projection: string | null;
  largeur: number;
  hauteur: number;
  maxY: number;
  reperes: RepereY[];
}

export function traceBail(params: {
  etat: EtatBail;
  historique: PointOdometre[];
  largeur?: number;
  hauteur?: number;
}): TraceBail | null {
  const { etat, historique, largeur = 600, hauteur = 200 } = params;
  const t0 = etat.debutBail.getTime();
  const t1 = etat.finBail.getTime();
  const dureeMs = t1 - t0;
  if (dureeMs <= 0) return null;

  const candidats = [etat.allocationTotale, etat.projectionFinBail ?? 0];
  for (const p of historique) candidats.push(p.km);
  const maxY = Math.max(...candidats) * 1.05 || 1;

  const x = (d: Date) => ((d.getTime() - t0) / dureeMs) * largeur;
  const y = (km: number) => hauteur - (km / maxY) * hauteur;
  const pt = (d: Date, km: number) =>
    `${Math.round(x(d) * 10) / 10},${Math.round(y(km) * 10) / 10}`;

  const points = [...historique].sort((a, b) => a.mesureLe.getTime() - b.mesureLe.getTime());
  const reel = points.map((p) => pt(p.mesureLe, p.km)).join(" ");
  const alloue = `${pt(etat.debutBail, 0)} ${pt(etat.finBail, etat.allocationTotale)}`;
  const dernier = points[points.length - 1];
  const projection =
    etat.projectionFinBail !== null && dernier
      ? `${pt(dernier.mesureLe, dernier.km)} ${pt(etat.finBail, etat.projectionFinBail)}`
      : null;

  const reperes: RepereY[] = [0, 0.5, 1].map((fraction) => ({
    y: Math.round((hauteur - fraction * hauteur) * 10) / 10,
    valeur: fraction * maxY,
  }));

  return { reel, alloue, projection, largeur, hauteur, maxY, reperes };
}
