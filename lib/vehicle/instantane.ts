// lib/vehicle/instantane.ts — collecte l'état de CarAI pour le tableau de bord et le MCP.

import {
  carAiBaseConfiguree,
  getCarAiClient,
  type FirestoreDocClient,
} from "@/lib/db/firestoreAdapter";
import { lireBail, lireSanteToyota } from "@/lib/config";
import { classerPanne, resumePanne, type TypePanne } from "@/lib/panne";
import { derniereLivraison } from "@/lib/smartcar/ingest";
import { statutDeCharge, type StatutCharge } from "./charges";
import { calculerEtatBail, type EtatBail } from "./lease";
import { historiqueOdometre } from "./history";
import { FENETRE_KM_JOURS, kmSurFenetre } from "./bilan";
import { lireEtatVehicule, mesuresPour, type EtatVehicule } from "./state";

export interface InstantaneCarAI {
  batterieSoc: { valeur: number; unite: string | null } | null;
  autonomieKm: number | null;
  odometreKm: number | null;
  statutCharge: StatutCharge | null;
  fraicheur: Date | null;
  bail: EtatBail | null;
  kmRecents: number | null;
  silenceWebhookHeures: number | null;
  toyotaDesactive: boolean;
  panne: string | null;
  generatedAt: Date;
}

function plusFraiche(etat: EtatVehicule, metricType: string) {
  return mesuresPour(etat, metricType)[0] ?? null;
}

const ETAT_VIDE: EtatVehicule = { mesures: [], fraicheurMax: null, sources: [], vide: true };

export interface Collecte {
  instantane: InstantaneCarAI;
  etat: EtatVehicule;
  typePanne: TypePanne | null;
  messagePanne: string | null;
}

/**
 * Lit tout ce dont l'affichage a besoin, en UN passage.
 * Ne lève jamais.
 */
export async function collecter(
  maintenant = new Date(),
  client?: FirestoreDocClient,
): Promise<Collecte> {
  const vide: InstantaneCarAI = {
    batterieSoc: null,
    autonomieKm: null,
    odometreKm: null,
    statutCharge: null,
    fraicheur: null,
    bail: null,
    kmRecents: null,
    silenceWebhookHeures: null,
    toyotaDesactive: false,
    panne: null,
    generatedAt: maintenant,
  };

  if (!client && !carAiBaseConfiguree()) {
    return {
      instantane: { ...vide, panne: "base Firestore non configurée" },
      etat: ETAT_VIDE,
      typePanne: "base_injoignable",
      messagePanne: "La base Firestore CarAI n'est pas configurée.",
    };
  }

  const dbClient = client ?? getCarAiClient();

  try {
    const [etat, bailTermes, sante, derniere, points] = await Promise.all([
      lireEtatVehicule(maintenant, dbClient),
      lireBail(dbClient),
      lireSanteToyota(dbClient),
      derniereLivraison(dbClient),
      historiqueOdometre({ client: dbClient }),
    ]);

    const odometre = plusFraiche(etat, "odometer");
    const soc = plusFraiche(etat, "battery_soc");
    const autonomie = plusFraiche(etat, "battery_range");
    const statut = statutDeCharge(etat.mesures);

    const bail = bailTermes
      ? calculerEtatBail({ bail: bailTermes, historiqueOdometre: points, maintenant })
      : null;

    const kmRecents = kmSurFenetre(points, FENETRE_KM_JOURS, maintenant);

    return {
      instantane: {
        batterieSoc:
          soc?.valueNumeric !== null && soc?.valueNumeric !== undefined
            ? { valeur: soc.valueNumeric, unite: soc.unit }
            : null,
        autonomieKm: autonomie?.valueNumeric ?? null,
        odometreKm: odometre?.valueNumeric ?? null,
        statutCharge: statut.mode === "inconnu" && statut.ageMinutes === null ? null : statut,
        fraicheur: etat.fraicheurMax,
        bail,
        kmRecents: kmRecents?.km ?? null,
        silenceWebhookHeures: derniere
          ? (maintenant.getTime() - derniere.getTime()) / 3_600_000
          : null,
        toyotaDesactive: Boolean(sante.desactiveLe),
        panne: null,
        generatedAt: maintenant,
      },
      etat,
      typePanne: null,
      messagePanne: null,
    };
  } catch (err) {
    const type = classerPanne(err);
    const detail = err instanceof Error ? err.message : String(err);
    console.error(`[instantané] lecture impossible (${type})`, err);

    return {
      instantane: { ...vide, panne: resumePanne(type) },
      etat: ETAT_VIDE,
      typePanne: type,
      messagePanne: detail,
    };
  }
}

export async function collecterInstantane(
  maintenant = new Date(),
  client?: FirestoreDocClient,
): Promise<InstantaneCarAI> {
  return (await collecter(maintenant, client)).instantane;
}
