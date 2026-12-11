// lib/vehicle/statePure.ts — types et formatage PURS de l'état véhicule (navigateur + serveur).

import { interpreterPourcentage } from "@/lib/smartcar/signals";

export interface MesureQualifiee {
  metricType: string;
  source: string;
  recordedAt: Date;
  receivedAt: Date;
  valueNumeric: number | null;
  valueText: string | null;
  valueJson: unknown;
  unit: string | null;
  locationType: string | null;
  signalCode: string | null;
  ageMinutes: number;
  interpretationFiable: boolean;
  raisonInterpretation: string | null;
}

export interface EtatVehicule {
  mesures: MesureQualifiee[];
  fraicheurMax: Date | null;
  sources: string[];
  vide: boolean;
}

const METRIQUES_POURCENTAGE = new Set(["battery_soc", "charge_limit"]);
const RAISON_UNITE = "unité non déclarée";

export function mesuresPour(etat: EtatVehicule, metricType: string): MesureQualifiee[] {
  return etat.mesures
    .filter((m) => m.metricType === metricType)
    .sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime());
}

export function sourcesEnDesaccord(mesures: MesureQualifiee[], tolerance = 0): boolean {
  const numeriques = mesures.map((m) => m.valueNumeric).filter((v): v is number => v !== null);
  if (numeriques.length < 2) return false;
  return Math.max(...numeriques) - Math.min(...numeriques) > tolerance;
}

export const LIBELLES: Readonly<Record<string, string>> = {
  battery_soc: "Charge de la batterie",
  battery_range: "Autonomie",
  battery_capacity: "Capacité de la batterie",
  charging_status: "Statut de charge",
  charge_limit: "Limite de charge",
  charge_plugged_in: "Câble branché",
  charge_time_remaining: "Temps de charge restant",
  charge_connector_type: "Type de connecteur",
  odometer: "Odomètre",
  location: "Position",
  lock_status: "Verrouillage",
  door_status: "Portières",
  window_status: "Fenêtres",
  trunk_status: "Coffre",
  charge_port_status: "Trappe de charge",
  tire_pressure: "Pression des pneus",
  speed: "Vitesse",
  key_fob_battery: "Pile de la clé",
  low_voltage_battery: "Batterie 12 V",
  connectivity_online: "Véhicule en ligne",
  vehicle_asleep: "Véhicule en veille",
  digital_key_paired: "Clé numérique appairée",
  firmware_version: "Version du logiciel",
  vehicle_nickname: "Surnom du véhicule",
  account_permissions: "Permissions du compte",
  account_role: "Rôle sur le véhicule",
  charging_status_detail: "Détail de la charge",
  charge_timers: "Minuteries de charge",
  frunk_status: "Coffre avant",
  sunroof_status: "Toit ouvrant",
  vin: "NIV (numéro de série)",
  battery_capacity_nominal: "Capacité nominale",
  outside_temperature: "Température extérieure",
  inside_temperature: "Température intérieure",
  charge_amperage: "Ampérage de charge",
  charge_amperage_max: "Ampérage max",
  charge_amperage_requested: "Ampérage demandé",
  charge_voltage: "Tension de charge",
  charge_wattage: "Puissance de charge",
  charge_rate: "Vitesse de charge",
  charge_energy_added: "Énergie ajoutée",
  charge_limits: "Limites de charge",
  charge_port_color: "Voyant du port de charge",
  charge_records: "Historique de charges",
  charger_phases: "Phases du chargeur",
  fast_charger_type: "Type de chargeur rapide",
  charge_cable_latched: "Câble verrouillé",
  fast_charger_present: "Chargeur rapide branché",
  hvac_target_temperature: "Température demandée (clim)",
  hvac_active: "Climatisation active",
  defroster_front: "Dégivrage avant",
  defroster_rear: "Dégivrage arrière",
  steering_heater: "Volant chauffant",
  at_home: "À la maison",
  low_voltage_battery_status: "État batterie 12 V",
  drive_mode: "Mode de conduite",
  gear_state: "Position de la boîte",
  in_service: "En entretien",
  surveillance_enabled: "Mode surveillance",
  battery_heater: "Chauffe-batterie",
  max_range_charge_counter: "Charges à 100 %",
  front_trunk_status: "Coffre avant (fronttrunk)",
  tailgate_status: "Hayon",
};

export function libelle(metricType: string): string {
  return LIBELLES[metricType] ?? metricType;
}

export const NOMS_SOURCES: Readonly<Record<string, string>> = {
  smartcar: "Smartcar",
  toyota_na: "Toyota (non officiel)",
  manual: "Saisie manuelle",
};

export function nomSource(source: string): string {
  return NOMS_SOURCES[source] ?? source;
}

export function formaterAge(minutes: number): string {
  if (minutes < 1) return "à l'instant";
  if (minutes < 60) return `il y a ${Math.round(minutes)} min`;
  const heures = minutes / 60;
  if (heures < 24) return `il y a ${Math.round(heures)} h`;
  return `il y a ${Math.round(heures / 24)} j`;
}

export const FRAICHEUR_ATTENTION_MINUTES = 90;
export const FRAICHEUR_DANGER_MINUTES = 6 * 60;

export function tonFraicheur(minutes: number | null): "ok" | "attention" | "danger" {
  if (minutes === null) return "danger";
  if (minutes >= FRAICHEUR_DANGER_MINUTES) return "danger";
  if (minutes >= FRAICHEUR_ATTENTION_MINUTES) return "attention";
  return "ok";
}

export function formaterValeur(mesure: MesureQualifiee): string {
  if (mesure.valueNumeric !== null) {
    if (METRIQUES_POURCENTAGE.has(mesure.metricType)) {
      const { pourcent, fiable } = interpreterPourcentage(mesure.valueNumeric, mesure.unit);
      if (!fiable) {
        return `${mesure.valueNumeric} (${mesure.raisonInterpretation ?? RAISON_UNITE})`;
      }
      return `${Math.round(pourcent!)} %`;
    }
    const unite = mesure.unit ? ` ${mesure.unit}` : "";
    const valeur = `${Math.round(mesure.valueNumeric * 10) / 10}${unite}`;
    return mesure.interpretationFiable ? valeur : `${valeur} (${mesure.raisonInterpretation})`;
  }

  if (mesure.valueText !== null) return mesure.valueText;
  if (mesure.valueJson !== null && mesure.valueJson !== undefined) return "détail disponible";
  return "non communiqué";
}
