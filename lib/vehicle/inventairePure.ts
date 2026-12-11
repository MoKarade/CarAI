// lib/vehicle/inventairePure.ts — bilan de couverture PUR (navigateur + serveur).

import { SIGNAUX_CONFIRMES_BZ } from "@/lib/smartcar/signals";

export interface LigneInventaire {
  source: string;
  metricType: string;
  signalCode: string | null;
  nbMesures: number;
  nbValeurs: number;
  premiere: Date;
  derniere: Date;
}

export interface LigneLivraison {
  eventId: string;
  eventType: string;
  receivedAt: Date;
  snapshotsWritten: number;
}

export interface BilanCouverture {
  recus: string[];
  manquants: string[];
  horsListe: string[];
}

export function bilanCouverture(inventaire: LigneInventaire[]): BilanCouverture {
  const codesEnBase = new Set(
    inventaire
      .filter((l) => l.source === "smartcar" && l.signalCode)
      .map((l) => l.signalCode as string),
  );

  const attendus = new Set(SIGNAUX_CONFIRMES_BZ);
  return {
    recus: SIGNAUX_CONFIRMES_BZ.filter((code) => codesEnBase.has(code)),
    manquants: SIGNAUX_CONFIRMES_BZ.filter((code) => !codesEnBase.has(code)),
    horsListe: [...codesEnBase].filter((code) => !attendus.has(code)).sort(),
  };
}
