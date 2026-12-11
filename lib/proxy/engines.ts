// lib/proxy/engines.ts — Point d'entrée unique bundlé par esbuild vers cloudrun/proxy/engines.bundle.mjs.

export * from "@/lib/db/types";
export * from "@/lib/db/firestoreAdapter";
export * from "@/lib/config";
export * from "@/lib/geocodage";
export * from "@/lib/csv";
export * from "@/lib/secretPartage";
export * from "@/lib/sante";
export * from "@/lib/panne";
export * from "@/lib/export/acces";
export * from "@/lib/export/sauvegarde";

export * from "@/lib/smartcar/auth";
export {
  BASE_VEHICLE,
  BASE_COMPATIBILITY,
  HEADER_DATA_AGE,
  HEADER_FETCHED_AT,
  contexteSmartcar,
  appelSmartcar,
  lireSignaux,
  listerVehicules,
  lireHistoriqueEntretien,
  lireCompatibilite,
  type ReponseSmartcar,
  type ContexteSmartcar,
} from "@/lib/smartcar/client";
export * from "@/lib/smartcar/commands";
export * from "@/lib/smartcar/connect";
export * from "@/lib/smartcar/entretiens";
export * from "@/lib/smartcar/errors";
export * from "@/lib/smartcar/ingest";
export * from "@/lib/smartcar/management";
export * from "@/lib/smartcar/poll";
export * from "@/lib/smartcar/rejeu";
export * from "@/lib/smartcar/signals";
export * from "@/lib/smartcar/webhook";
export * from "@/lib/smartcar/webhookDiagnostic";
export {
  SEUIL_MUET_MINUTES,
  SEUIL_MUET_EVENEMENTIEL_MINUTES,
  CHEMIN_CALLBACK,
  callbackAttendu,
  comparerCallback,
  deduireType,
  diagnostiquerWebhooks,
  type CodeDiagnostic,
  type EnvCallback,
  type EntreeDiagnostic,
  type Gravite as GraviteWebhook,
  type WebhookSmartcar,
  type SouscriptionSmartcar,
  type TypeWebhook,
  type Verdict,
} from "@/lib/smartcar/webhookEtat";

export * from "@/lib/toyota/client";
export * from "@/lib/toyota/cycle";
export * from "@/lib/toyota/health";
export * from "@/lib/toyota/otp";
export * from "@/lib/toyota/poll";

export * from "@/lib/vehicle/alertes";
export * from "@/lib/vehicle/analyse";
export * from "@/lib/vehicle/bilan";
export {
  CADENCE_POLL_MINUTES,
  CADENCE_FILET_GITHUB_MINUTES,
  FACTEUR_OUBLI,
  seuilOubliMinutes,
  analyserCadence,
  graviteCadence,
  consequenceCadence,
  type Cadence,
  type GraviteCadence,
  type PassagePoll,
  type Trou,
} from "@/lib/vehicle/cadence";
export * from "@/lib/vehicle/capacite";
export * from "@/lib/vehicle/charges";
export * from "@/lib/vehicle/commandes";
export * from "@/lib/vehicle/consommation";
export * from "@/lib/vehicle/coutParKm";
export * from "@/lib/vehicle/creneau";
export * from "@/lib/vehicle/dateQuebec";
export * from "@/lib/vehicle/deductions";
export * from "@/lib/vehicle/fenetre";
export * from "@/lib/vehicle/fil";
export {
  LIMITE_SERIE_BRUTE,
  filtrerOdometreMonotone,
  lireSerie,
  historiqueOdometre,
  type Granularite,
  type PointSerie as PointSerieHistory,
  type Serie,
} from "@/lib/vehicle/history";
export * from "@/lib/vehicle/instantane";
export * from "@/lib/vehicle/inventaire";
export * from "@/lib/vehicle/lease";
export * from "@/lib/vehicle/mesures";
export * from "@/lib/vehicle/montants";
export * from "@/lib/vehicle/nommerLieu";
export * from "@/lib/vehicle/paiementsBail";
export * from "@/lib/vehicle/pollJournal";
export * from "@/lib/vehicle/position";
export * from "@/lib/vehicle/prevision";
export * from "@/lib/vehicle/purgeSimulee";
export * from "@/lib/vehicle/rafraichissement";
export * from "@/lib/vehicle/recommandation";
export * from "@/lib/vehicle/reglages";
export * from "@/lib/vehicle/service";
export * from "@/lib/vehicle/state";
export * from "@/lib/vehicle/tarifsBornes";
export * from "@/lib/vehicle/trajets";
