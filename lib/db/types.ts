// lib/db/types.ts — Types du modèle de données CarAI (alignés sur firestore.carai.rules).

export const SOURCES = ["smartcar", "toyota_na", "manual"] as const;
export type Source = (typeof SOURCES)[number];

export const METRIC_TYPES = [
  "battery_soc",
  "battery_range",
  "battery_capacity",
  "battery_capacity_nominal",
  "charging_status",
  "charge_limit",
  "charge_plugged_in",
  "charge_time_remaining",
  "charge_connector_type",
  "odometer",
  "location",
  "lock_status",
  "door_status",
  "window_status",
  "trunk_status",
  "charge_port_status",
  "tire_pressure",
  "speed",
  "key_fob_battery",
  "low_voltage_battery",
] as const;
export type MetricType = (typeof METRIC_TYPES)[number] | (string & {});

export const LOCATION_TYPES = ["real_time", "last_parked"] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];

export const COMMAND_STATUSES = ["pending", "success", "failed", "unknown"] as const;
export type CommandStatus = (typeof COMMAND_STATUSES)[number];

export interface VehicleSnapshot {
  id: string;
  recordedAt: Date;
  receivedAt: Date;
  source: Source;
  metricType: MetricType;
  signalCode: string | null;
  signalStatus: string | null;
  valueNumeric: number | null;
  valueText: string | null;
  valueJson: unknown;
  unit: string | null;
  locationType: LocationType | null;
}

export interface NouveauSnapshot {
  recordedAt: Date;
  receivedAt?: Date;
  source: Source;
  metricType: MetricType;
  signalCode?: string | null;
  signalStatus?: string | null;
  valueNumeric?: number | null;
  valueText?: string | null;
  valueJson?: unknown;
  unit?: string | null;
  locationType?: LocationType | null;
}

export interface ServiceRecord {
  id: string;
  source: Source;
  serviceDate: Date;
  odometerAtService: number | null;
  odometerUnit: string | null;
  tasks: unknown;
  serviceType: string | null;
  totalCost: number | null;
  currency: string | null;
  raw: unknown;
  receivedAt: Date;
  dedupeKey: string;
  ownerUid?: string;
}

export interface NouveauServiceRecord {
  source: Source;
  serviceDate: Date;
  odometerAtService?: number | null;
  odometerUnit?: string | null;
  tasks?: unknown;
  serviceType?: string | null;
  totalCost?: number | null;
  currency?: string | null;
  raw?: unknown;
  receivedAt?: Date;
  dedupeKey: string;
  ownerUid?: string;
}

export interface CommandLogEntry {
  id: string;
  issuedAt: Date;
  completedAt: Date | null;
  commandType: string;
  source: Source;
  status: CommandStatus;
  issuedBy: string | null;
  params: unknown;
  message: string | null;
  rawResponse: unknown;
}

export interface NouvelleCommande {
  issuedAt?: Date;
  completedAt?: Date | null;
  commandType: string;
  source: Source;
  status: CommandStatus;
  issuedBy?: string | null;
  params?: unknown;
  message?: string | null;
  rawResponse?: unknown;
}

export interface WebhookDeliveryRecord {
  eventId: string;
  eventType: string;
  receivedAt: Date;
  snapshotsWritten: number;
  raw: unknown;
  rawExpiresAt: Date | null;
}

export interface PollRunRecord {
  id: string;
  ranAt: Date;
  ok: boolean;
  raison: string | null;
  recus: number;
  ecrits: number;
}

export interface ConfigEntry {
  key: string;
  value: unknown;
  updatedAt: Date;
  ownerUid?: string;
}

export interface SignalLatestEntry {
  signalCode: string;
  metricType: string;
  source: string;
  dernierStatut: string | null;
  derniereMesure: string;
  porteValeur: boolean;
  nbMesures: number;
}

export interface LatestStateDoc {
  updatedAt: string;
  fraicheurMax: string | null;
  sources: string[];
  /** Dernier relevé par `${metricType}|${source}` */
  entries: Record<string, SerializedSnapshot>;
  /** Dernier statut par `${source}|${signalCode}` */
  signals: Record<string, SignalLatestEntry>;
}

export interface SerializedSnapshot {
  id: string;
  recordedAt: string;
  receivedAt: string;
  source: Source;
  metricType: MetricType;
  signalCode: string | null;
  signalStatus: string | null;
  valueNumeric: number | null;
  valueText: string | null;
  valueJson: unknown;
  unit: string | null;
  locationType: LocationType | null;
}
