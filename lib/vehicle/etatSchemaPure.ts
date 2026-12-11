// lib/vehicle/etatSchemaPure.ts — construction PURE de l'état du schéma du véhicule.

import { rouesDuJson, type PointSerie } from "@/lib/vehicle/analysePure";
import { referencesDepuisSeries } from "@/lib/vehicle/alertes";
import {
  diagnostiquerPneus,
  ouvrantsDuJson,
  resumerOuvrants,
  type PneuDiagnostique,
  type Position,
} from "@/lib/vehicle/schemaVehicule";
import type { EtatVehicule } from "@/lib/vehicle/statePure";

export interface EtatSchema {
  pneus: PneuDiagnostique[];
  unitePression: string | null;
  portieresOuvertes: Position[];
  vitresOuvertes: Position[];
  ouvrantsSansPosition: number;
  verrouillee: boolean | null;
  mesureLe: Date | null;
}

export const FENETRE_REFERENCE_JOURS = 30;
export const EXCLUSION_RECENTE_HEURES = 24;

const VRAI = new Set(["true", "locked", "1", "yes", "oui"]);
const FAUX = new Set(["false", "unlocked", "0", "no", "non"]);

export function lireVerrouillage(texte: string | null | undefined): boolean | null {
  if (texte === null || texte === undefined) return null;
  const t = texte.trim().toLowerCase();
  if (VRAI.has(t)) return true;
  if (FAUX.has(t)) return false;
  return null;
}

export function construireEtatSchema(params: {
  etat: EtatVehicule;
  seriesRoues: Array<{ libelle: string; points: PointSerie[] }>;
  uniteRoues: string | null;
  maintenant: Date;
}): EtatSchema {
  const { etat, seriesRoues, uniteRoues, maintenant } = params;
  const derniere = (metrique: string) => etat.mesures.find((m) => m.metricType === metrique);

  const mesurePneus = derniere("tire_pressure");
  const avant = new Date(maintenant.getTime() - EXCLUSION_RECENTE_HEURES * 3_600_000);
  const pneus = mesurePneus
    ? diagnostiquerPneus(
        rouesDuJson(mesurePneus.valueJson),
        referencesDepuisSeries(seriesRoues, avant),
      )
    : [];

  const portieres = resumerOuvrants(ouvrantsDuJson(derniere("door_status")?.valueJson));
  const vitres = resumerOuvrants(ouvrantsDuJson(derniere("window_status")?.valueJson));

  return {
    pneus,
    unitePression: mesurePneus?.unit ?? uniteRoues,
    portieresOuvertes: portieres.ouvertes,
    vitresOuvertes: vitres.ouvertes,
    ouvrantsSansPosition: portieres.nbOuvertsSansPosition + vitres.nbOuvertsSansPosition,
    verrouillee: lireVerrouillage(derniere("lock_status")?.valueText),
    mesureLe: mesurePneus?.recordedAt ?? etat.fraicheurMax ?? null,
  };
}
