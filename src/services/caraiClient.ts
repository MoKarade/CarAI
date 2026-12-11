// src/services/caraiClient.ts — Client Firestore `carai` + Appels authentifiés vers `carai-proxy`.

import {
  collection,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
} from "firebase/firestore";
import { getFirebaseServices, getOwnerIdToken } from "./firebaseClient";
import type {
  CommandLogEntry,
  LatestStateDoc,
  PollRunRecord,
  SerializedSnapshot,
  ServiceRecord,
  Source,
  VehicleSnapshot,
  WebhookDeliveryRecord,
} from "@/lib/db/types";
import type { Bail, Lieu, SanteToyota } from "@/lib/vehicle/configPure";
import type { CandidatePurge, InventairePurge } from "@/lib/vehicle/purgeSimuleePure";
import type { EtatVehicule, MesureQualifiee } from "@/lib/vehicle/statePure";
import type { EtatSignal } from "@/lib/vehicle/analysePure";
import type { Verdict } from "@/lib/smartcar/webhookEtat";
import type { LigneInventaire, LigneLivraison } from "@/lib/vehicle/inventairePure";
import type { RetourCommande } from "@/src/components/ui/SchemaInteractif";
import type { RetourRafraichir } from "@/src/components/ui/BoutonRafraichir";

export interface LeaseFinanceAIData {
  statut: "ok" | "non-configure" | "injoignable" | "absent";
  bail?: {
    nom: string;
    devise: "CAD";
    solde: number;
    mensualite: number | null;
    tauxAnnuelPourcent: number;
    montantOrigine: number | null;
    debut: string | null;
    finTerme: string | null;
    champsAbsents: string[];
    dataAsOf: string | null;
  };
}

function toJsDate(v: unknown): Date {
  if (v instanceof Date) return v;
  if (v instanceof Timestamp) return v.toDate();
  if (v && typeof v === "object" && "toDate" in v && typeof (v as { toDate: () => Date }).toDate === "function") {
    return (v as { toDate: () => Date }).toDate();
  }
  return new Date(String(v));
}

async function unpackSnapshotsBrowser(data: Record<string, unknown> | undefined): Promise<SerializedSnapshot[]> {
  if (!data) return [];
  if (data.encoding === "gzip-base64-v1" && typeof data.packedSnapshots === "string" && data.packedSnapshots) {
    const bin = atob(data.packedSnapshots);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const ds = new DecompressionStream("gzip");
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    const text = await new Response(stream).text();
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? (parsed as SerializedSnapshot[]) : [];
  }
  return Array.isArray(data.snapshots) ? (data.snapshots as SerializedSnapshot[]) : [];
}

function toSnapshot(s: SerializedSnapshot): VehicleSnapshot {
  return {
    id: s.id || `${s.source}|${s.metricType}|${s.recordedAt}`,
    recordedAt: new Date(s.recordedAt),
    receivedAt: new Date(s.receivedAt),
    source: s.source,
    metricType: s.metricType,
    signalCode: s.signalCode ?? null,
    signalStatus: s.signalStatus ?? null,
    valueNumeric: typeof s.valueNumeric === "number" ? s.valueNumeric : null,
    valueText: typeof s.valueText === "string" ? s.valueText : null,
    valueJson: s.valueJson ?? null,
    unit: typeof s.unit === "string" ? s.unit : null,
    locationType: (s.locationType as VehicleSnapshot["locationType"]) ?? null,
  };
}

function monthsBetween(start?: Date | null, end?: Date | null): string[] {
  const s = start ?? new Date(Date.UTC(2026, 0, 1));
  const e = end ?? new Date();
  const out: string[] = [];
  const cur = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), 1));
  const last = new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth(), 1));
  while (cur <= last && out.length < 120) {
    out.push(cur.toISOString().slice(0, 7));
    cur.setUTCMonth(cur.getUTCMonth() + 1);
  }
  return out;
}

export async function authedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await getOwnerIdToken();
  const headers = new Headers(init.headers ?? {});
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return fetch(path, { ...init, headers });
}

export async function readLatestStateWeb(): Promise<{
  etat: EtatVehicule;
  signals: EtatSignal[];
}> {
  const svc = getFirebaseServices();
  if (!svc) {
    return { etat: { mesures: [], fraicheurMax: null, sources: [], vide: true }, signals: [] };
  }
  const snap = await getDoc(doc(svc.db, "latestState", "current"));
  if (!snap.exists()) {
    return { etat: { mesures: [], fraicheurMax: null, sources: [], vide: true }, signals: [] };
  }
  const data = snap.data() as Partial<LatestStateDoc>;
  const now = Date.now();
  const entries = Object.values(data.entries ?? {});
  const mesures: MesureQualifiee[] = entries.map((e) => {
    const recordedAt = new Date(e.recordedAt);
    const receivedAt = new Date(e.receivedAt);
    const isPct = e.metricType === "battery_soc" || e.metricType === "charge_limit";
    const pctOk =
      !isPct ||
      e.valueNumeric === null ||
      e.unit === "%" ||
      e.unit?.toLowerCase().includes("percent") ||
      e.valueNumeric > 1;
    return {
      metricType: e.metricType,
      source: e.source,
      recordedAt,
      receivedAt,
      valueNumeric: typeof e.valueNumeric === "number" ? e.valueNumeric : null,
      valueText: typeof e.valueText === "string" ? e.valueText : null,
      valueJson: e.valueJson ?? null,
      unit: e.unit ?? null,
      locationType: e.locationType ?? null,
      signalCode: e.signalCode ?? null,
      ageMinutes: (now - recordedAt.getTime()) / 60_000,
      interpretationFiable: pctOk,
      raisonInterpretation: pctOk ? null : "unité non déclarée",
    };
  });

  // Marquer les métriques de session hors charge comme non interprétables
  const chargeStatut = mesures
    .filter((m) => m.metricType === "charging_status")
    .sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime())[0];
  const enCharge = chargeStatut
    ? chargeStatut.valueNumeric !== null
      ? chargeStatut.valueNumeric !== 0
      : chargeStatut.valueText?.toLowerCase() === "true"
    : null;
  if (enCharge === false) {
    const sessionMetrics = new Set([
      "charge_time_remaining",
      "charge_rate",
      "charge_wattage",
      "charge_voltage",
      "charge_amperage",
      "charge_amperage_requested",
      "charge_energy_added",
    ]);
    for (const m of mesures) {
      if (sessionMetrics.has(m.metricType) && (m.valueNumeric !== null || m.valueText !== null)) {
        m.interpretationFiable = false;
        m.raisonInterpretation = "aucune charge en cours au dernier relevé";
      }
    }
  }

  const fraicheurMax = mesures.reduce<Date | null>(
    (max, m) => (max === null || m.recordedAt > max ? m.recordedAt : max),
    null,
  );
  const signals: EtatSignal[] = Object.values(data.signals ?? {}).map((s) => ({
    signalCode: s.signalCode,
    metricType: s.metricType,
    source: s.source,
    dernierStatut: s.dernierStatut,
    derniereMesure: new Date(s.derniereMesure),
    porteValeur: Boolean(s.porteValeur),
    nbMesures: Number(s.nbMesures),
  }));

  return {
    etat: {
      mesures,
      fraicheurMax,
      sources: [...new Set(mesures.map((m) => m.source))].sort(),
      vide: mesures.length === 0,
    },
    signals,
  };
}

export async function readSnapshotsWeb(opts: {
  debut?: Date | null;
  fin?: Date | null;
} = {}): Promise<VehicleSnapshot[]> {
  const svc = getFirebaseServices();
  if (!svc) return [];
  const docs: Array<Record<string, unknown>> = [];

  if (opts.debut) {
    const months = monthsBetween(opts.debut, opts.fin ?? new Date());
    const snaps = await Promise.all(months.map((m) => getDoc(doc(svc.db, "snapshotMonths", m))));
    for (const s of snaps) {
      if (s.exists()) docs.push(s.data());
    }
  } else {
    const qs = await getDocs(collection(svc.db, "snapshotMonths"));
    for (const d of qs.docs) docs.push(d.data());
  }

  const startMs = opts.debut ? opts.debut.getTime() : -Infinity;
  const endMs = opts.fin ? opts.fin.getTime() : Infinity;
  const out: VehicleSnapshot[] = [];
  for (const d of docs) {
    const items = await unpackSnapshotsBrowser(d);
    for (const item of items) {
      const snap = toSnapshot(item);
      const t = snap.recordedAt.getTime();
      if (t >= startMs && t <= endMs) out.push(snap);
    }
  }
  return out.sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
}

export async function readBailWeb(): Promise<Bail | null> {
  const svc = getFirebaseServices();
  if (!svc) return null;
  const snap = await getDoc(doc(svc.db, "config", "bail"));
  if (!snap.exists()) return null;
  const v = snap.data().value;
  return v && typeof v === "object" ? (v as Bail) : null;
}

export async function saveBailWeb(bail: Bail): Promise<void> {
  const svc = getFirebaseServices();
  const uid = svc?.auth.currentUser?.uid;
  if (!svc || !uid) throw new Error("Non authentifié");
  await setDoc(doc(svc.db, "config", "bail"), {
    ownerUid: uid,
    key: "bail",
    value: bail,
    updatedAt: serverTimestamp(),
  });
}

export async function readLieuxWeb(): Promise<Lieu[]> {
  const svc = getFirebaseServices();
  if (!svc) return [];
  const snap = await getDoc(doc(svc.db, "config", "lieux"));
  if (!snap.exists()) return [];
  const val = snap.data().value;
  if (Array.isArray(val)) return val as Lieu[];
  if (val && typeof val === "object" && Array.isArray((val as { items?: unknown }).items)) {
    return (val as { items: Lieu[] }).items;
  }
  return [];
}

export async function saveLieuxWeb(lieux: Lieu[]): Promise<void> {
  const svc = getFirebaseServices();
  const uid = svc?.auth.currentUser?.uid;
  if (!svc || !uid) throw new Error("Non authentifié");
  await setDoc(doc(svc.db, "config", "lieux"), {
    ownerUid: uid,
    key: "lieux",
    value: { items: lieux },
    updatedAt: serverTimestamp(),
  });
}

export async function readSanteToyotaWeb(): Promise<SanteToyota | null> {
  const svc = getFirebaseServices();
  if (!svc) return null;
  try {
    const snap = await getDoc(doc(svc.db, "config", "toyota.sante"));
    if (!snap.exists()) return null;
    return (snap.data().value as SanteToyota) ?? null;
  } catch {
    return null;
  }
}

export async function readServiceHistoryWeb(): Promise<ServiceRecord[]> {
  const svc = getFirebaseServices();
  if (!svc) return [];
  const qs = await getDocs(collection(svc.db, "serviceHistory"));
  return qs.docs
    .map((d): ServiceRecord => {
      const v = d.data();
      return {
        id: d.id,
        source: (v.source as Source) ?? "smartcar",
        serviceDate: toJsDate(v.serviceDate),
        odometerAtService: typeof v.odometerAtService === "number" ? v.odometerAtService : null,
        odometerUnit: typeof v.odometerUnit === "string" ? v.odometerUnit : null,
        tasks: v.tasks ?? null,
        serviceType: typeof v.serviceType === "string" ? v.serviceType : null,
        totalCost: typeof v.totalCost === "number" ? v.totalCost : null,
        currency: typeof v.currency === "string" ? v.currency : null,
        raw: v.raw ?? null,
        receivedAt: v.receivedAt ? toJsDate(v.receivedAt) : new Date(),
        dedupeKey: typeof v.dedupeKey === "string" ? v.dedupeKey : d.id,
      };
    })
    .sort((a, b) => a.serviceDate.getTime() - b.serviceDate.getTime());
}

export async function readCommandsLogWeb(limite = 20): Promise<CommandLogEntry[]> {
  const svc = getFirebaseServices();
  if (!svc) return [];
  const qs = await getDocs(collection(svc.db, "commandsLog"));
  return qs.docs
    .map((d): CommandLogEntry => {
      const v = d.data();
      return {
        id: d.id,
        issuedAt: toJsDate(v.issuedAt),
        completedAt: v.completedAt ? toJsDate(v.completedAt) : null,
        commandType: String(v.commandType ?? ""),
        source: (v.source as Source) ?? "smartcar",
        status: (v.status as CommandLogEntry["status"]) ?? "unknown",
        issuedBy: typeof v.issuedBy === "string" ? v.issuedBy : null,
        params: v.params ?? null,
        message: typeof v.message === "string" ? v.message : null,
        rawResponse: v.rawResponse ?? null,
      };
    })
    .sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime())
    .slice(0, limite);
}

export async function readPollRunsWeb(heures = 24): Promise<PollRunRecord[]> {
  const svc = getFirebaseServices();
  if (!svc) return [];
  const now = new Date();
  const depuis = new Date(now.getTime() - heures * 3_600_000);
  const months = monthsBetween(depuis, now);
  const snaps = await Promise.all(months.map((m) => getDoc(doc(svc.db, "pollRuns", m))));
  const out: PollRunRecord[] = [];
  for (const s of snaps) {
    if (!s.exists()) continue;
    const runs = Array.isArray(s.data().runs) ? s.data().runs : [];
    for (const r of runs) {
      if (!r || typeof r !== "object") continue;
      const item = r as Record<string, unknown>;
      const ranAt = toJsDate(item.ranAt);
      if (ranAt >= depuis) {
        out.push({
          id: String(item.id ?? ""),
          ranAt,
          ok: Boolean(item.ok),
          raison: typeof item.raison === "string" ? item.raison : null,
          recus: Number(item.recus ?? 0),
          ecrits: Number(item.ecrits ?? 0),
        });
      }
    }
  }
  return out.sort((a, b) => a.ranAt.getTime() - b.ranAt.getTime());
}

export async function readWebhookDeliveriesWeb(): Promise<WebhookDeliveryRecord[]> {
  const svc = getFirebaseServices();
  if (!svc) return [];
  const qs = await getDocs(collection(svc.db, "webhookDeliveries"));
  return qs.docs
    .map((d): WebhookDeliveryRecord => {
      const v = d.data();
      return {
        eventId: d.id,
        eventType: String(v.eventType ?? ""),
        receivedAt: toJsDate(v.receivedAt),
        snapshotsWritten: Number(v.snapshotsWritten ?? 0),
        raw: v.raw ?? null,
        rawExpiresAt: v.rawExpiresAt ? toJsDate(v.rawExpiresAt) : null,
      };
    })
    .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime());
}

export function buildInventoryFromSnapshots(
  snapshots: VehicleSnapshot[],
  deliveries: WebhookDeliveryRecord[],
): {
  inventaire: LigneInventaire[];
  livraisons: LigneLivraison[];
  derniereEcriture: Date | null;
} {
  const groupes = new Map<string, LigneInventaire>();
  for (const s of snapshots) {
    const sig = s.signalCode ?? null;
    const key = `${s.source}|${s.metricType}|${sig ?? ""}`;
    const hasVal =
      s.valueNumeric !== null ||
      (s.valueText !== null && s.valueText !== "") ||
      (s.valueJson !== null && s.valueJson !== undefined);
    const cur = groupes.get(key);
    if (!cur) {
      groupes.set(key, {
        source: s.source,
        metricType: s.metricType,
        signalCode: sig,
        nbMesures: 1,
        nbValeurs: hasVal ? 1 : 0,
        premiere: s.recordedAt,
        derniere: s.recordedAt,
      });
    } else {
      cur.nbMesures += 1;
      if (hasVal) cur.nbValeurs += 1;
      if (s.recordedAt < cur.premiere) cur.premiere = s.recordedAt;
      if (s.recordedAt > cur.derniere) cur.derniere = s.recordedAt;
    }
  }
  const derniereEcriture = deliveries.find((d) => d.snapshotsWritten > 0)?.receivedAt ?? null;
  return {
    inventaire: [...groupes.values()].sort(
      (a, b) =>
        a.source.localeCompare(b.source) ||
        a.metricType.localeCompare(b.metricType) ||
        (a.signalCode ?? "").localeCompare(b.signalCode ?? ""),
    ),
    livraisons: deliveries.slice(0, 30).map((d) => ({
      eventId: d.eventId,
      eventType: d.eventType,
      receivedAt: d.receivedAt,
      snapshotsWritten: d.snapshotsWritten,
    })),
    derniereEcriture,
  };
}

// ── Appels API Proxy Cloud Run (`carai-proxy`) ────────────────────────────────────────

export async function commanderInlineApi(params: {
  type: string;
  confirme: boolean;
  limite?: number;
}): Promise<RetourCommande> {
  const rep = await authedFetch("/api/commands", {
    method: "POST",
    body: JSON.stringify(params),
  });
  return (await rep.json()) as RetourCommande;
}

export async function rafraichirMaintenantApi(): Promise<RetourRafraichir> {
  const rep = await authedFetch("/api/refresh", { method: "POST" });
  return (await rep.json()) as RetourRafraichir;
}

export async function chercherAdresseApi(
  adresse: string,
): Promise<{ ok: true; lat: number; lng: number; libelle: string } | { ok: false; message: string }> {
  const rep = await authedFetch("/api/geocode", {
    method: "POST",
    body: JSON.stringify({ mode: "direct", adresse }),
  });
  return rep.json();
}

export async function nommerPointsApi(
  points: Array<{ lat: number; lng: number }>,
): Promise<Map<string, string>> {
  if (points.length === 0) return new Map();
  try {
    const rep = await authedFetch("/api/geocode", {
      method: "POST",
      body: JSON.stringify({ mode: "reverse", points }),
    });
    if (!rep.ok) return new Map();
    const body = (await rep.json()) as { labels?: Record<string, string> };
    return new Map(Object.entries(body.labels ?? {}));
  } catch {
    return new Map();
  }
}

export async function lireBailFinanceAiApi(): Promise<LeaseFinanceAIData> {
  try {
    const rep = await authedFetch("/api/lease-financeai");
    if (!rep.ok) return { statut: "injoignable" };
    return (await rep.json()) as LeaseFinanceAIData;
  } catch {
    return { statut: "injoignable" };
  }
}

export async function lireEtatWebhookApi(): Promise<Verdict | null> {
  try {
    const rep = await authedFetch("/api/webhook-status");
    if (!rep.ok) return null;
    return (await rep.json()) as Verdict;
  } catch {
    return null;
  }
}

export async function abonnerWebhookApi(): Promise<{ ok: boolean; code: string }> {
  const rep = await authedFetch("/api/webhook-subscribe", { method: "POST" });
  return rep.json();
}

export async function chargerInventairePurgeApi(): Promise<InventairePurge> {
  const rep = await authedFetch("/api/purge-simulated", {
    method: "POST",
    body: JSON.stringify({ action: "inventory" }),
  });
  if (!rep.ok) throw new Error("inventory failed");
  const raw = (await rep.json()) as {
    candidates: Array<Omit<CandidatePurge, "recordedAt"> & { recordedAt: string }>;
    parMotif: InventairePurge["parMotif"];
    odometreActuelKm: number | null;
  };
  return {
    candidates: raw.candidates.map((c) => ({ ...c, recordedAt: new Date(c.recordedAt) })),
    parMotif: raw.parMotif,
    odometreActuelKm: raw.odometreActuelKm,
  };
}

export async function purgerMesuresApi(ids: string[]): Promise<number> {
  const rep = await authedFetch("/api/purge-simulated", {
    method: "POST",
    body: JSON.stringify({ action: "delete", ids }),
  });
  if (!rep.ok) throw new Error("purge failed");
  const body = (await rep.json()) as { deleted: number };
  return body.deleted;
}

export async function demarrerSmartcarConnectApi(): Promise<string> {
  const rep = await authedFetch("/api/connect?format=json");
  if (!rep.ok) throw new Error("Smartcar Connect indisponible");
  const data = (await rep.json()) as { url: string };
  return data.url;
}

export async function telechargerExportCsvApi(filtres: {
  metrique?: string;
  source?: string;
  periode?: string;
}): Promise<void> {
  const params = new URLSearchParams();
  if (filtres.metrique) params.set("metrique", filtres.metrique);
  if (filtres.source) params.set("source", filtres.source);
  if (filtres.periode) params.set("periode", filtres.periode);
  const qs = params.toString();
  const rep = await authedFetch(`/api/donnees/export${qs ? `?${qs}` : ""}`);
  if (!rep.ok) throw new Error("Export CSV impossible");
  const blob = await rep.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `carai-mesures-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
