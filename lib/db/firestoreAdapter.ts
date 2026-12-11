// lib/db/firestoreAdapter.ts — Adaptateur Firestore REST v1 pour CarAI (`databases/carai`).
//
// Collections gérées :
//   • config/{key}
//   • snapshotMonths/{AAAA-MM}   (dédoublonné par `${source}|${metricType}|${recordedAt}`)
//   • latestState/current
//   • serviceHistory/{dedupeKey}
//   • commandsLog/{id}
//   • webhookDeliveries/{eventId} (TTL 90 j sur `raw` quand `snapshotsWritten > 0`)
//   • pollRuns/{AAAA-MM}
//   • geocodeCache/{lat4_lng4}
//   • otpCodes/{id}
//
// Règle absolue : OCC obligatoire (`updateTime` ou `exists: false`) sur toute mutation,
// avec boucle de réessai bornée. Zéro donnée fabriquée (`null` reste `null`).

import { createHash, randomUUID } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import type {
  CommandLogEntry,
  ConfigEntry,
  LatestStateDoc,
  NouveauServiceRecord,
  NouveauSnapshot,
  NouvelleCommande,
  PollRunRecord,
  SerializedSnapshot,
  ServiceRecord,
  SignalLatestEntry,
  Source,
  VehicleSnapshot,
  WebhookDeliveryRecord,
} from "./types";

export const DEFAULT_PROJECT_ID = "ecosystem-hubperso";
export const DEFAULT_FIRESTORE_DB_ID = "carai";
const METADATA_TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_OCC_RETRIES = 6;
const PLAIN_MONTH_MAX_BYTES = 700_000;
export const RETENTION_RAW_JOURS_DEFAUT = 90;

export interface FirestoreDecodedDoc {
  id: string;
  name: string;
  path: string;
  createTime: string | null;
  updateTime: string | null;
  data: Record<string, unknown>;
}

export interface FirestoreDocClient {
  readonly projectId: string;
  readonly dbId: string;
  get(docPath: string): Promise<FirestoreDecodedDoc | null>;
  list(
    collectionPath: string,
    opts?: { pageSize?: number; pageToken?: string },
  ): Promise<{ documents: FirestoreDecodedDoc[]; nextPageToken: string | null }>;
  query?: (structuredQuery: Record<string, unknown>) => Promise<FirestoreDecodedDoc[]>;
  patch(
    docPath: string,
    data: Record<string, unknown>,
    opts: { updateTime?: string; exists?: false; updateMask?: string[] },
  ): Promise<FirestoreDecodedDoc>;
  delete(docPath: string, opts: { updateTime: string }): Promise<{ deleted: true; path: string }>;
  sibling(peerDbId: string): FirestoreDocClient;
}

// ── Codec Firestore REST v1 ──────────────────────────────────────────────────────────

export function encodeFirestoreValue(val: unknown): Record<string, unknown> {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return { nullValue: null };
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (typeof val === "string") return { stringValue: val };
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => encodeFirestoreValue(item)) } };
  }
  if (typeof val === "object") {
    return { mapValue: { fields: encodeFirestoreFields(val as Record<string, unknown>) } };
  }
  return { stringValue: String(val) };
}

export function encodeFirestoreFields(obj: Record<string, unknown>): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    fields[k] = encodeFirestoreValue(v);
  }
  return fields;
}

export function decodeFirestoreValue(field: unknown): unknown {
  if (!field || typeof field !== "object") return null;
  const f = field as Record<string, unknown>;
  if ("nullValue" in f) return null;
  if ("booleanValue" in f) return Boolean(f.booleanValue);
  if ("integerValue" in f) return Number(f.integerValue);
  if ("doubleValue" in f) return Number(f.doubleValue);
  if ("stringValue" in f) return String(f.stringValue);
  if ("timestampValue" in f) return String(f.timestampValue);
  if ("bytesValue" in f) return String(f.bytesValue);
  if ("referenceValue" in f) return String(f.referenceValue);
  if ("geoPointValue" in f) return f.geoPointValue;
  if ("arrayValue" in f) {
    const arr = (f.arrayValue as { values?: unknown[] } | undefined)?.values;
    return Array.isArray(arr) ? arr.map((v) => decodeFirestoreValue(v)) : [];
  }
  if ("mapValue" in f) {
    const mapFields = (f.mapValue as { fields?: Record<string, unknown> } | undefined)?.fields;
    return decodeFirestoreFields(mapFields);
  }
  return null;
}

export function decodeFirestoreFields(fields: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!fields || typeof fields !== "object") return out;
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
}

function decodeFirestoreDoc(raw: unknown): FirestoreDecodedDoc | null {
  if (!raw || typeof raw !== "object") return null;
  const doc = raw as Record<string, unknown>;
  const name = typeof doc.name === "string" ? doc.name : "";
  const marker = "/documents/";
  const idx = name.indexOf(marker);
  const path = idx >= 0 ? name.slice(idx + marker.length) : name;
  const id = path ? path.split("/").pop() ?? "" : "";
  return {
    id,
    name,
    path,
    createTime: typeof doc.createTime === "string" ? doc.createTime : null,
    updateTime: typeof doc.updateTime === "string" ? doc.updateTime : null,
    data: decodeFirestoreFields(doc.fields as Record<string, unknown> | undefined),
  };
}

function sanitizeDocPath(rawPath: string): string {
  const clean = String(rawPath ?? "").replace(/^\/+|\/+$/g, "");
  if (!clean || clean.split("/").some((seg) => !seg || seg === "." || seg === "..")) {
    throw new Error(`Invalid Firestore path: ${rawPath}`);
  }
  return clean.split("/").map((seg) => encodeURIComponent(seg)).join("/");
}

/** Assure un identifiant valide `^[a-zA-Z0-9_-]{1,128}$` pour les clés Firestore. */
export function sanitizeFirestoreId(raw: string): string {
  const trimmed = String(raw ?? "").trim();
  if (/^[a-zA-Z0-9_-]{1,128}$/.test(trimmed)) return trimmed;
  return `id_${createHash("sha256").update(trimmed).digest("hex").slice(0, 40)}`;
}

// ── Client REST ADC ──────────────────────────────────────────────────────────────────

let globalAdcCache: { token: string; expiresAt: number } | null = null;

function createAdcProvider(opts: {
  staticToken?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  metadataUrl?: string;
  isolatedCache?: boolean;
}) {
  let localCache: { token: string; expiresAt: number } | null = null;
  return async () => {
    if (opts.staticToken?.trim()) return opts.staticToken.trim();
    const nowMs = (opts.now ?? Date.now)();
    const useGlobal = !opts.fetchImpl && opts.isolatedCache !== true;
    const active = useGlobal ? globalAdcCache : localCache;
    if (active && nowMs < active.expiresAt) return active.token;

    const fetchFn = opts.fetchImpl ?? fetch;
    const rep = await fetchFn(opts.metadataUrl ?? METADATA_TOKEN_URL, {
      method: "GET",
      headers: { "Metadata-Flavor": "Google" },
      signal: AbortSignal.timeout(2500),
    });
    if (!rep.ok) throw new Error(`metadata HTTP ${rep.status}`);
    const data = (await rep.json()) as { access_token?: string; expires_in?: number };
    if (!data?.access_token) throw new Error("metadata missing access_token");
    const ttlSec = Math.max(60, Number(data.expires_in ?? 300) - 60);
    const entry = { token: data.access_token, expiresAt: nowMs + ttlSec * 1000 };
    if (useGlobal) globalAdcCache = entry;
    else localCache = entry;
    return entry.token;
  };
}

export function createFirestoreRestClient(
  projectId: string,
  dbId = DEFAULT_FIRESTORE_DB_ID,
  opts: {
    fetchImpl?: typeof fetch;
    now?: () => number;
    staticToken?: string;
    metadataUrl?: string;
    timeoutMs?: number;
  } = {},
): FirestoreDocClient {
  const cleanProject = projectId.trim();
  const cleanDb = dbId.trim();
  const fetchFn = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const getToken = createAdcProvider({
    staticToken: opts.staticToken,
    fetchImpl: opts.fetchImpl,
    now: opts.now,
    metadataUrl: opts.metadataUrl,
    isolatedCache: Boolean(opts.fetchImpl),
  });
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cleanProject)}/databases/${encodeURIComponent(cleanDb)}/documents`;

  async function headers(json = false): Promise<Record<string, string>> {
    const token = await getToken();
    return json
      ? { authorization: `Bearer ${token}`, "content-type": "application/json" }
      : { authorization: `Bearer ${token}` };
  }

  async function get(docPath: string): Promise<FirestoreDecodedDoc | null> {
    const clean = sanitizeDocPath(docPath);
    const rep = await fetchFn(`${baseUrl}/${clean}`, {
      method: "GET",
      headers: await headers(false),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (rep.status === 404) return null;
    if (!rep.ok) {
      const err = new Error(`Firestore GET ${clean} HTTP ${rep.status}`) as Error & { status?: number };
      err.status = rep.status;
      throw err;
    }
    return decodeFirestoreDoc(await rep.json());
  }

  async function list(
    collectionPath: string,
    options: { pageSize?: number; pageToken?: string } = {},
  ): Promise<{ documents: FirestoreDecodedDoc[]; nextPageToken: string | null }> {
    const clean = sanitizeDocPath(collectionPath);
    const params = new URLSearchParams();
    params.set("pageSize", String(Math.max(1, Math.min(300, Number(options.pageSize) || 100))));
    if (options.pageToken) params.set("pageToken", options.pageToken);
    const rep = await fetchFn(`${baseUrl}/${clean}?${params.toString()}`, {
      method: "GET",
      headers: await headers(false),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (rep.status === 404) return { documents: [], nextPageToken: null };
    if (!rep.ok) {
      const err = new Error(`Firestore LIST ${clean} HTTP ${rep.status}`) as Error & { status?: number };
      err.status = rep.status;
      throw err;
    }
    const body = (await rep.json()) as { documents?: unknown[]; nextPageToken?: string };
    const docs = Array.isArray(body?.documents)
      ? body.documents.map(decodeFirestoreDoc).filter((d): d is FirestoreDecodedDoc => d !== null)
      : [];
    return {
      documents: docs,
      nextPageToken: typeof body?.nextPageToken === "string" && body.nextPageToken ? body.nextPageToken : null,
    };
  }

  async function patch(
    docPath: string,
    data: Record<string, unknown>,
    options: { updateTime?: string; exists?: false; updateMask?: string[] },
  ): Promise<FirestoreDecodedDoc> {
    const clean = sanitizeDocPath(docPath);
    const hasUpdateTime = typeof options.updateTime === "string" && options.updateTime.trim().length > 0;
    const createOnly = options.exists === false;
    if (!hasUpdateTime && !createOnly) {
      const err = new Error("Mandatory OCC precondition missing") as Error & { code?: string };
      err.code = "OCC_REQUIRED";
      throw err;
    }
    const params = new URLSearchParams();
    if (hasUpdateTime) params.set("currentDocument.updateTime", options.updateTime!.trim());
    else params.set("currentDocument.exists", "false");
    if (Array.isArray(options.updateMask)) {
      for (const fp of options.updateMask) {
        if (fp) params.append("updateMask.fieldPaths", fp);
      }
    }
    const rep = await fetchFn(`${baseUrl}/${clean}?${params.toString()}`, {
      method: "PATCH",
      headers: await headers(true),
      body: JSON.stringify({ fields: encodeFirestoreFields(data) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (rep.status === 409 || rep.status === 412) {
      const err = new Error(`Firestore OCC conflict on PATCH ${clean}`) as Error & {
        code?: string;
        status?: number;
      };
      err.code = "OCC_CONFLICT";
      err.status = rep.status;
      throw err;
    }
    if (!rep.ok) {
      const err = new Error(`Firestore PATCH ${clean} HTTP ${rep.status}`) as Error & { status?: number };
      err.status = rep.status;
      throw err;
    }
    return decodeFirestoreDoc(await rep.json())!;
  }

  async function del(docPath: string, options: { updateTime: string }): Promise<{ deleted: true; path: string }> {
    const clean = sanitizeDocPath(docPath);
    if (!options.updateTime?.trim()) {
      const err = new Error("Mandatory OCC precondition missing on delete") as Error & { code?: string };
      err.code = "OCC_REQUIRED";
      throw err;
    }
    const params = new URLSearchParams({ "currentDocument.updateTime": options.updateTime.trim() });
    const rep = await fetchFn(`${baseUrl}/${clean}?${params.toString()}`, {
      method: "DELETE",
      headers: await headers(false),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (rep.status === 409 || rep.status === 412) {
      const err = new Error(`Firestore OCC conflict on DELETE ${clean}`) as Error & {
        code?: string;
        status?: number;
      };
      err.code = "OCC_CONFLICT";
      err.status = rep.status;
      throw err;
    }
    if (!rep.ok) {
      const err = new Error(`Firestore DELETE ${clean} HTTP ${rep.status}`) as Error & { status?: number };
      err.status = rep.status;
      throw err;
    }
    return { deleted: true, path: docPath };
  }

  async function query(structuredQuery: Record<string, unknown>): Promise<FirestoreDecodedDoc[]> {
    const rep = await fetchFn(`${baseUrl}:runQuery`, {
      method: "POST",
      headers: await headers(true),
      body: JSON.stringify({ structuredQuery }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!rep.ok) {
      const err = new Error(`Firestore runQuery HTTP ${rep.status}`) as Error & { status?: number };
      err.status = rep.status;
      throw err;
    }
    const rows = (await rep.json()) as Array<{ document?: unknown }>;
    if (!Array.isArray(rows)) return [];
    return rows.map((r) => decodeFirestoreDoc(r?.document)).filter((d): d is FirestoreDecodedDoc => d !== null);
  }

  function sibling(peerDbId: string): FirestoreDocClient {
    return createFirestoreRestClient(cleanProject, peerDbId, opts);
  }

  return { projectId: cleanProject, dbId: cleanDb, get, list, query, patch, delete: del, sibling };
}

// ── Client mémoire OCC pour tests unitaires & parité ─────────────────────────────────

export function createMemoryCarAiClient(
  projectId = DEFAULT_PROJECT_ID,
  dbId = DEFAULT_FIRESTORE_DB_ID,
  sharedDatabases?: Map<string, Map<string, { createTime: string; updateTime: string; data: Record<string, unknown> }>>,
): FirestoreDocClient {
  const dbs = sharedDatabases ?? new Map();
  if (!dbs.has(dbId)) dbs.set(dbId, new Map());
  const store: Map<string, { createTime: string; updateTime: string; data: Record<string, unknown> }> = dbs.get(dbId);
  let seq = 0;
  const nextTs = () => new Date(Date.UTC(2026, 7, 1, 0, 0, 0) + (++seq) * 1000).toISOString();

  function clone<T>(v: T): T {
    return v === undefined ? v : JSON.parse(JSON.stringify(v));
  }

  function makeDoc(docPath: string, entry: { createTime: string; updateTime: string; data: Record<string, unknown> }): FirestoreDecodedDoc {
    const clean = docPath.replace(/^\/+|\/+$/g, "");
    return {
      id: clean.split("/").pop() ?? "",
      name: `projects/${projectId}/databases/${dbId}/documents/${clean}`,
      path: clean,
      createTime: entry.createTime,
      updateTime: entry.updateTime,
      data: clone(entry.data),
    };
  }

  return {
    projectId,
    dbId,
    async get(docPath) {
      const clean = docPath.replace(/^\/+|\/+$/g, "");
      const entry = store.get(clean);
      return entry ? makeDoc(clean, entry) : null;
    },
    async list(collectionPath, opts = {}) {
      const prefix = collectionPath.replace(/^\/+|\/+$/g, "") + "/";
      const matching = [...store.entries()]
        .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"))
        .sort(([a], [b]) => a.localeCompare(b));
      const pageSize = Math.max(1, Math.min(300, Number(opts.pageSize) || 100));
      const start = opts.pageToken ? Number(opts.pageToken) : 0;
      const slice = matching.slice(start, start + pageSize);
      const nextPageToken = start + pageSize < matching.length ? String(start + pageSize) : null;
      return {
        documents: slice.map(([k, v]) => makeDoc(k, v)),
        nextPageToken,
      };
    },
    async patch(docPath, data, opts) {
      const clean = docPath.replace(/^\/+|\/+$/g, "");
      const existing = store.get(clean);
      if (opts.exists === false) {
        if (existing) {
          const err = new Error(`OCC_CONFLICT exists on ${clean}`) as Error & { code?: string };
          err.code = "OCC_CONFLICT";
          throw err;
        }
        const now = nextTs();
        const entry = { createTime: now, updateTime: now, data: clone(data) };
        store.set(clean, entry);
        return makeDoc(clean, entry);
      }
      if (!opts.updateTime) {
        const err = new Error("OCC_REQUIRED") as Error & { code?: string };
        err.code = "OCC_REQUIRED";
        throw err;
      }
      if (!existing || existing.updateTime !== opts.updateTime) {
        const err = new Error(`OCC_CONFLICT updateTime mismatch on ${clean}`) as Error & { code?: string };
        err.code = "OCC_CONFLICT";
        throw err;
      }
      const nextData = clone(existing.data);
      if (Array.isArray(opts.updateMask) && opts.updateMask.length > 0) {
        for (const k of opts.updateMask) {
          if (k in data) nextData[k] = clone(data[k]);
        }
      } else {
        Object.assign(nextData, clone(data));
      }
      const entry = {
        createTime: existing.createTime,
        updateTime: nextTs(),
        data: opts.updateMask ? nextData : clone(data),
      };
      store.set(clean, entry);
      return makeDoc(clean, entry);
    },
    async delete(docPath, opts) {
      const clean = docPath.replace(/^\/+|\/+$/g, "");
      const existing = store.get(clean);
      if (!existing || existing.updateTime !== opts.updateTime) {
        const err = new Error(`OCC_CONFLICT delete on ${clean}`) as Error & { code?: string };
        err.code = "OCC_CONFLICT";
        throw err;
      }
      store.delete(clean);
      return { deleted: true, path: docPath };
    },
    sibling(peerDbId) {
      return createMemoryCarAiClient(projectId, peerDbId, dbs);
    },
  };
}

// ── Singleton injectable pour serveur / tests ────────────────────────────────────────

let overrideClient: FirestoreDocClient | null = null;
let defaultClient: FirestoreDocClient | null = null;

export function setCarAiFirestoreClient(client: FirestoreDocClient | null): void {
  overrideClient = client;
}

export function resetCarAiFirestoreClient(): void {
  overrideClient = null;
  defaultClient = null;
}

export function carAiBaseConfiguree(env: Record<string, string | undefined> = process.env): boolean {
  if (overrideClient) return true;
  if (env.CARAI_DISABLE_DB === "true") return false;
  const projectId = (env.ECOSYSTEM_PROJECT_ID || env.GOOGLE_CLOUD_PROJECT || "").trim();
  // En Cloud Run ou avec FIRESTORE_DB_ID/ECOSYSTEM_PROJECT_ID défini, on est configuré.
  if (projectId || env.K_SERVICE || env.FIRESTORE_EMULATOR_HOST || env.FIRESTORE_DB_ID) return true;
  // Hors test, défaut ecosystem-hubperso si pas explicitement désactivé
  return Boolean(env.CARAI_STATIC_ADC_TOKEN);
}

export function getCarAiClient(env: Record<string, string | undefined> = process.env): FirestoreDocClient {
  if (overrideClient) return overrideClient;
  if (defaultClient) return defaultClient;
  const projectId =
    (env.ECOSYSTEM_PROJECT_ID || env.GOOGLE_CLOUD_PROJECT || DEFAULT_PROJECT_ID).trim();
  const dbId = (env.FIRESTORE_DB_ID || DEFAULT_FIRESTORE_DB_ID).trim();
  defaultClient = createFirestoreRestClient(projectId, dbId, {
    staticToken: env.CARAI_STATIC_ADC_TOKEN,
  });
  return defaultClient;
}

// ── Helpers d'enregistrements & sharding mensuel ─────────────────────────────────────

export function toIso(d: Date | string): string {
  return (d instanceof Date ? d : new Date(d)).toISOString();
}

export function toDate(d: Date | string): Date {
  return d instanceof Date ? d : new Date(d);
}

export function snapshotDedupeKey(s: {
  source: string;
  metricType: string;
  recordedAt: Date | string;
}): string {
  return `${s.source}|${s.metricType}|${toIso(s.recordedAt)}`;
}

export function monthIdFromDate(d: Date | string): string {
  return toIso(d).slice(0, 7);
}

export function monthsInRange(start?: Date | null, end?: Date | null): string[] {
  const s = start ?? new Date(Date.UTC(2026, 0, 1));
  const e = end ?? new Date();
  const months: string[] = [];
  const cur = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), 1));
  const last = new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth(), 1));
  while (cur <= last && months.length < 120) {
    months.push(cur.toISOString().slice(0, 7));
    cur.setUTCMonth(cur.getUTCMonth() + 1);
  }
  return months;
}

export function serializeSnapshot(s: NouveauSnapshot | VehicleSnapshot, now = new Date()): SerializedSnapshot {
  const recIso = toIso(s.recordedAt);
  const rcvIso = toIso(s.receivedAt ?? now);
  const dedupe = `${s.source}|${s.metricType}|${recIso}`;
  return {
    id: "id" in s && typeof s.id === "string" && s.id ? s.id : dedupe,
    recordedAt: recIso,
    receivedAt: rcvIso,
    source: s.source,
    metricType: s.metricType,
    signalCode: s.signalCode ?? null,
    signalStatus: s.signalStatus ?? null,
    valueNumeric: s.valueNumeric ?? null,
    valueText: s.valueText ?? null,
    valueJson: s.valueJson ?? null,
    unit: s.unit ?? null,
    locationType: s.locationType ?? null,
  };
}

export function deserializeSnapshot(s: SerializedSnapshot): VehicleSnapshot {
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

export function unpackMonthSnapshots(data: Record<string, unknown> | null | undefined): SerializedSnapshot[] {
  if (!data) return [];
  if (data.encoding === "gzip-base64-v1" && typeof data.packedSnapshots === "string" && data.packedSnapshots) {
    const rawJson = gunzipSync(Buffer.from(data.packedSnapshots, "base64")).toString("utf8");
    const parsed = JSON.parse(rawJson);
    return Array.isArray(parsed) ? (parsed as SerializedSnapshot[]) : [];
  }
  return Array.isArray(data.snapshots) ? (data.snapshots as SerializedSnapshot[]) : [];
}

function packMonthPayload(
  month: string,
  snapshots: SerializedSnapshot[],
  nowIso: string,
): Record<string, unknown> {
  const sorted = [...snapshots].sort(
    (a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime(),
  );
  let minRecordedAt: string | null = null;
  let maxRecordedAt: string | null = null;
  let odometerSum = 0;
  for (const s of sorted) {
    if (!minRecordedAt || s.recordedAt < minRecordedAt) minRecordedAt = s.recordedAt;
    if (!maxRecordedAt || s.recordedAt > maxRecordedAt) maxRecordedAt = s.recordedAt;
    if (s.metricType === "odometer" && typeof s.valueNumeric === "number") {
      odometerSum += s.valueNumeric;
    }
  }
  const jsonStr = JSON.stringify(sorted);
  if (Buffer.byteLength(jsonStr, "utf8") >= PLAIN_MONTH_MAX_BYTES) {
    return {
      month,
      count: sorted.length,
      minRecordedAt,
      maxRecordedAt,
      odometerSum,
      encoding: "gzip-base64-v1",
      packedSnapshots: gzipSync(Buffer.from(jsonStr, "utf8")).toString("base64"),
      snapshots: [],
      updatedAt: nowIso,
    };
  }
  return {
    month,
    count: sorted.length,
    minRecordedAt,
    maxRecordedAt,
    odometerSum,
    encoding: "plain",
    packedSnapshots: null,
    snapshots: sorted,
    updatedAt: nowIso,
  };
}

async function listAllDocs(
  client: FirestoreDocClient,
  collectionPath: string,
): Promise<FirestoreDecodedDoc[]> {
  const out: FirestoreDecodedDoc[] = [];
  let pageToken: string | undefined;
  do {
    const page = await client.list(collectionPath, { pageSize: 300, pageToken });
    out.push(...page.documents);
    pageToken = page.nextPageToken ?? undefined;
  } while (pageToken);
  return out;
}

// ── Opérations Config ────────────────────────────────────────────────────────────────

export async function readConfigEntry(
  key: string,
  client: FirestoreDocClient = getCarAiClient(),
): Promise<ConfigEntry | null> {
  const doc = await client.get(`config/${key}`);
  if (!doc) return null;
  const d = doc.data;
  return {
    key: typeof d.key === "string" ? d.key : key,
    value: d.value ?? null,
    updatedAt: d.updatedAt ? new Date(String(d.updatedAt)) : new Date(doc.updateTime ?? Date.now()),
    ownerUid: typeof d.ownerUid === "string" ? d.ownerUid : undefined,
  };
}

export async function writeConfigEntry(
  key: string,
  value: unknown,
  opts: { client?: FirestoreDocClient; ownerUid?: string; updatedAt?: Date } = {},
): Promise<void> {
  const client = opts.client ?? getCarAiClient();
  const nowIso = (opts.updatedAt ?? new Date()).toISOString();
  for (let attempt = 0; attempt < MAX_OCC_RETRIES; attempt++) {
    const existing = await client.get(`config/${key}`);
    const payload: Record<string, unknown> = {
      key,
      value,
      updatedAt: nowIso,
    };
    if (opts.ownerUid ?? existing?.data?.ownerUid) {
      payload.ownerUid = opts.ownerUid ?? existing?.data?.ownerUid;
    }
    try {
      await client.patch(
        `config/${key}`,
        payload,
        existing?.updateTime ? { updateTime: existing.updateTime } : { exists: false },
      );
      return;
    } catch (err) {
      if ((err as { code?: string })?.code === "OCC_CONFLICT" && attempt + 1 < MAX_OCC_RETRIES) {
        continue;
      }
      throw err;
    }
  }
  const err = new Error(`OCC conflict writing config/${key}`) as Error & { code?: string };
  err.code = "OCC_CONFLICT";
  throw err;
}

export async function reserveSlotAtomic(params: {
  cle: string;
  plancherMs: number;
  maintenant?: Date;
  client?: FirestoreDocClient;
}): Promise<boolean> {
  const client = params.client ?? getCarAiClient();
  const now = params.maintenant ?? new Date();
  const thresholdMs = now.getTime() - params.plancherMs;
  const existing = await client.get(`config/${params.cle}`);

  if (!existing) {
    try {
      await client.patch(
        `config/${params.cle}`,
        { key: params.cle, value: { reserve: true }, updatedAt: now.toISOString() },
        { exists: false },
      );
      return true;
    } catch (err) {
      if ((err as { code?: string })?.code === "OCC_CONFLICT") return false;
      throw err;
    }
  }

  const lastStr = existing.data?.updatedAt;
  const lastMs = lastStr ? new Date(String(lastStr)).getTime() : 0;
  if (lastMs > thresholdMs) return false;

  try {
    await client.patch(
      `config/${params.cle}`,
      { key: params.cle, value: { reserve: true }, updatedAt: now.toISOString() },
      { updateTime: existing.updateTime! },
    );
    return true;
  } catch (err) {
    if ((err as { code?: string })?.code === "OCC_CONFLICT") return false;
    throw err;
  }
}

// ── Opérations Snapshots & LatestState ───────────────────────────────────────────────

function snapshotHasValue(s: {
  valueNumeric?: number | null;
  valueText?: string | null;
  valueJson?: unknown;
}): boolean {
  return (
    (s.valueNumeric !== null && s.valueNumeric !== undefined) ||
    (s.valueText !== null && s.valueText !== undefined && s.valueText !== "") ||
    (s.valueJson !== null && s.valueJson !== undefined)
  );
}

async function updateLatestStateFromSnapshots(
  inserted: SerializedSnapshot[],
  client: FirestoreDocClient,
): Promise<void> {
  if (inserted.length === 0) return;

  for (let attempt = 0; attempt < MAX_OCC_RETRIES; attempt++) {
    const existing = await client.get("latestState/current");
    const prev = (existing?.data ?? {}) as Partial<LatestStateDoc>;
    const entries: Record<string, SerializedSnapshot> = { ...(prev.entries ?? {}) };
    const signals: Record<string, SignalLatestEntry> = { ...(prev.signals ?? {}) };

    for (const s of inserted) {
      const mKey = `${s.metricType}|${s.source}`;
      const cur = entries[mKey];
      if (!cur || s.recordedAt >= cur.recordedAt) {
        entries[mKey] = s;
      }
      if (s.signalCode) {
        const sKey = `${s.source}|${s.signalCode}`;
        const prevSig = signals[sKey];
        const prevCount = prevSig?.nbMesures ?? 0;
        if (!prevSig || s.recordedAt >= prevSig.derniereMesure) {
          signals[sKey] = {
            signalCode: s.signalCode,
            metricType: s.metricType,
            source: s.source,
            dernierStatut: s.signalStatus ?? null,
            derniereMesure: s.recordedAt,
            porteValeur: snapshotHasValue(s),
            nbMesures: prevCount + 1,
          };
        } else {
          signals[sKey] = { ...prevSig, nbMesures: prevCount + 1 };
        }
      }
    }

    let fraicheurMax: string | null = prev.fraicheurMax ?? null;
    const sourcesSet = new Set<string>(prev.sources ?? []);
    for (const e of Object.values(entries)) {
      sourcesSet.add(e.source);
      if (!fraicheurMax || e.recordedAt > fraicheurMax) fraicheurMax = e.recordedAt;
    }

    const nextDoc: LatestStateDoc = {
      updatedAt: new Date().toISOString(),
      fraicheurMax,
      sources: [...sourcesSet].sort(),
      entries,
      signals,
    };

    try {
      await client.patch(
        "latestState/current",
        nextDoc as unknown as Record<string, unknown>,
        existing?.updateTime ? { updateTime: existing.updateTime } : { exists: false },
      );
      return;
    } catch (err) {
      if ((err as { code?: string })?.code === "OCC_CONFLICT" && attempt + 1 < MAX_OCC_RETRIES) {
        continue;
      }
      throw err;
    }
  }
}

export async function rebuildLatestState(client: FirestoreDocClient = getCarAiClient()): Promise<void> {
  const docs = await listAllDocs(client, "snapshotMonths");
  const all: SerializedSnapshot[] = [];
  for (const d of docs) all.push(...unpackMonthSnapshots(d.data));

  const entries: Record<string, SerializedSnapshot> = {};
  const signals: Record<string, SignalLatestEntry> = {};
  let fraicheurMax: string | null = null;
  const sourcesSet = new Set<string>();

  for (const s of all) {
    sourcesSet.add(s.source);
    if (!fraicheurMax || s.recordedAt > fraicheurMax) fraicheurMax = s.recordedAt;
    const mKey = `${s.metricType}|${s.source}`;
    if (!entries[mKey] || s.recordedAt >= entries[mKey]!.recordedAt) entries[mKey] = s;
    if (s.signalCode) {
      const sKey = `${s.source}|${s.signalCode}`;
      const prevSig = signals[sKey];
      const count = (prevSig?.nbMesures ?? 0) + 1;
      if (!prevSig || s.recordedAt >= prevSig.derniereMesure) {
        signals[sKey] = {
          signalCode: s.signalCode,
          metricType: s.metricType,
          source: s.source,
          dernierStatut: s.signalStatus ?? null,
          derniereMesure: s.recordedAt,
          porteValeur: snapshotHasValue(s),
          nbMesures: count,
        };
      } else {
        signals[sKey] = { ...prevSig, nbMesures: count };
      }
    }
  }

  for (let attempt = 0; attempt < MAX_OCC_RETRIES; attempt++) {
    const existing = await client.get("latestState/current");
    const doc: LatestStateDoc = {
      updatedAt: new Date().toISOString(),
      fraicheurMax,
      sources: [...sourcesSet].sort(),
      entries,
      signals,
    };
    try {
      await client.patch(
        "latestState/current",
        doc as unknown as Record<string, unknown>,
        existing?.updateTime ? { updateTime: existing.updateTime } : { exists: false },
      );
      return;
    } catch (err) {
      if ((err as { code?: string })?.code === "OCC_CONFLICT" && attempt + 1 < MAX_OCC_RETRIES) {
        continue;
      }
      throw err;
    }
  }
}

export async function insertSnapshotsToFirestore(
  lignes: NouveauSnapshot[],
  client: FirestoreDocClient = getCarAiClient(),
): Promise<VehicleSnapshot[]> {
  if (lignes.length === 0) return [];
  const now = new Date();
  const byMonth = new Map<string, SerializedSnapshot[]>();

  for (const l of lignes) {
    const serialized = serializeSnapshot(l, now);
    const month = monthIdFromDate(serialized.recordedAt);
    const bucket = byMonth.get(month) ?? [];
    bucket.push(serialized);
    byMonth.set(month, bucket);
  }

  const writtenAll: SerializedSnapshot[] = [];
  for (const [month, candidates] of byMonth) {
    for (let attempt = 0; attempt < MAX_OCC_RETRIES; attempt++) {
      const existingDoc = await client.get(`snapshotMonths/${month}`);
      const existingItems = unpackMonthSnapshots(existingDoc?.data);
      const seen = new Set(existingItems.map((item) => snapshotDedupeKey(item)));
      const newOnes: SerializedSnapshot[] = [];
      for (const c of candidates) {
        const key = snapshotDedupeKey(c);
        if (seen.has(key)) continue;
        seen.add(key);
        newOnes.push(c);
      }
      if (newOnes.length === 0) break;

      const payload = packMonthPayload(month, [...existingItems, ...newOnes], now.toISOString());
      try {
        await client.patch(
          `snapshotMonths/${month}`,
          payload,
          existingDoc?.updateTime ? { updateTime: existingDoc.updateTime } : { exists: false },
        );
        writtenAll.push(...newOnes);
        break;
      } catch (err) {
        if ((err as { code?: string })?.code === "OCC_CONFLICT" && attempt + 1 < MAX_OCC_RETRIES) {
          continue;
        }
        throw err;
      }
    }
  }

  if (writtenAll.length > 0) {
    await updateLatestStateFromSnapshots(writtenAll, client);
  }
  return writtenAll.map(deserializeSnapshot);
}

export async function removeSnapshotsFromFirestore(
  ids: string[],
  client: FirestoreDocClient = getCarAiClient(),
): Promise<number> {
  if (ids.length === 0) return 0;
  const toDelete = new Set(ids);
  const byMonth = new Map<string, Set<string>>();

  for (const id of toDelete) {
    // Format `${source}|${metricType}|${recordedAt}`
    const parts = id.split("|");
    const rec = parts.length >= 3 ? parts.slice(2).join("|") : "";
    const month = rec && /^\d{4}-\d{2}/.test(rec) ? rec.slice(0, 7) : null;
    if (month) {
      const s = byMonth.get(month) ?? new Set<string>();
      s.add(id);
      byMonth.set(month, s);
    }
  }

  const targetMonths = byMonth.size > 0
    ? [...byMonth.keys()]
    : (await listAllDocs(client, "snapshotMonths")).map((d) => d.id);

  let removedCount = 0;
  const nowIso = new Date().toISOString();
  for (const month of targetMonths) {
    for (let attempt = 0; attempt < MAX_OCC_RETRIES; attempt++) {
      const doc = await client.get(`snapshotMonths/${month}`);
      if (!doc) break;
      const items = unpackMonthSnapshots(doc.data);
      const kept = items.filter((item) => !toDelete.has(item.id) && !toDelete.has(snapshotDedupeKey(item)));
      const diff = items.length - kept.length;
      if (diff === 0) break;
      try {
        await client.patch(
          `snapshotMonths/${month}`,
          packMonthPayload(month, kept, nowIso),
          { updateTime: doc.updateTime! },
        );
        removedCount += diff;
        break;
      } catch (err) {
        if ((err as { code?: string })?.code === "OCC_CONFLICT" && attempt + 1 < MAX_OCC_RETRIES) {
          continue;
        }
        throw err;
      }
    }
  }

  if (removedCount > 0) {
    await rebuildLatestState(client);
  }
  return removedCount;
}

export async function readLatestState(
  client: FirestoreDocClient = getCarAiClient(),
): Promise<LatestStateDoc | null> {
  const doc = await client.get("latestState/current");
  if (!doc) return null;
  const d = doc.data;
  return {
    updatedAt: String(d.updatedAt ?? ""),
    fraicheurMax: typeof d.fraicheurMax === "string" ? d.fraicheurMax : null,
    sources: Array.isArray(d.sources) ? d.sources.map(String) : [],
    entries: (d.entries && typeof d.entries === "object" ? d.entries : {}) as Record<string, SerializedSnapshot>,
    signals: (d.signals && typeof d.signals === "object" ? d.signals : {}) as Record<string, SignalLatestEntry>,
  };
}

export async function readSnapshotsInRange(
  opts: {
    debut?: Date | null;
    fin?: Date | null;
    client?: FirestoreDocClient;
  } = {},
): Promise<VehicleSnapshot[]> {
  const client = opts.client ?? getCarAiClient();
  const docs = opts.debut
    ? (
        await Promise.all(
          monthsInRange(opts.debut, opts.fin ?? new Date()).map((m) =>
            client.get(`snapshotMonths/${m}`),
          ),
        )
      ).filter((d): d is FirestoreDecodedDoc => d !== null)
    : await listAllDocs(client, "snapshotMonths");

  const startMs = opts.debut ? opts.debut.getTime() : -Infinity;
  const endMs = opts.fin ? opts.fin.getTime() : Infinity;

  const out: VehicleSnapshot[] = [];
  for (const doc of docs) {
    for (const raw of unpackMonthSnapshots(doc.data)) {
      const snap = deserializeSnapshot(raw);
      const t = snap.recordedAt.getTime();
      if (t >= startMs && t <= endMs) out.push(snap);
    }
  }
  out.sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
  return out;
}

// ── Opérations Service History ───────────────────────────────────────────────────────

export async function readServiceHistory(
  params: { debut?: Date; fin?: Date; client?: FirestoreDocClient } = {},
): Promise<ServiceRecord[]> {
  const client = params.client ?? getCarAiClient();
  const docs = await listAllDocs(client, "serviceHistory");
  const startMs = params.debut ? params.debut.getTime() : -Infinity;
  const endMs = params.fin ? params.fin.getTime() : Infinity;

  return docs
    .map((doc): ServiceRecord => {
      const d = doc.data;
      return {
        id: doc.id,
        source: (d.source as Source) ?? "smartcar",
        serviceDate: new Date(String(d.serviceDate)),
        odometerAtService: typeof d.odometerAtService === "number" ? d.odometerAtService : null,
        odometerUnit: typeof d.odometerUnit === "string" ? d.odometerUnit : null,
        tasks: d.tasks ?? null,
        serviceType: typeof d.serviceType === "string" ? d.serviceType : null,
        totalCost: typeof d.totalCost === "number" ? d.totalCost : null,
        currency: typeof d.currency === "string" ? d.currency : null,
        raw: d.raw ?? null,
        receivedAt: d.receivedAt ? new Date(String(d.receivedAt)) : new Date(doc.createTime ?? Date.now()),
        dedupeKey: typeof d.dedupeKey === "string" ? d.dedupeKey : doc.id,
        ownerUid: typeof d.ownerUid === "string" ? d.ownerUid : undefined,
      };
    })
    .filter((r) => {
      const t = r.serviceDate.getTime();
      return Number.isFinite(t) && t >= startMs && t <= endMs;
    })
    .sort((a, b) => a.serviceDate.getTime() - b.serviceDate.getTime());
}

export async function insertServiceRecords(
  records: NouveauServiceRecord[],
  client: FirestoreDocClient = getCarAiClient(),
): Promise<number> {
  let inserted = 0;
  const nowIso = new Date().toISOString();
  for (const r of records) {
    const docId = sanitizeFirestoreId(r.dedupeKey);
    const payload: Record<string, unknown> = {
      source: r.source,
      serviceDate: r.serviceDate.toISOString(),
      odometerAtService: r.odometerAtService ?? null,
      odometerUnit: r.odometerUnit ?? null,
      tasks: r.tasks ?? null,
      serviceType: r.serviceType ?? null,
      totalCost: r.totalCost ?? null,
      currency: r.currency ?? null,
      raw: r.raw ?? null,
      receivedAt: (r.receivedAt ?? new Date()).toISOString(),
      dedupeKey: docId,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    if (r.ownerUid) payload.ownerUid = r.ownerUid;
    try {
      await client.patch(`serviceHistory/${docId}`, payload, { exists: false });
      inserted += 1;
    } catch (err) {
      if ((err as { code?: string })?.code === "OCC_CONFLICT") continue;
      throw err;
    }
  }
  return inserted;
}

// ── Opérations Commands Log ──────────────────────────────────────────────────────────

export async function insertCommandLog(
  entree: NouvelleCommande,
  client: FirestoreDocClient = getCarAiClient(),
): Promise<string> {
  const issuedAt = entree.issuedAt ?? new Date();
  const id = `${issuedAt.getTime()}_${randomUUID().slice(0, 8)}`;
  await client.patch(
    `commandsLog/${id}`,
    {
      id,
      issuedAt: issuedAt.toISOString(),
      completedAt: entree.completedAt ? entree.completedAt.toISOString() : null,
      commandType: entree.commandType,
      source: entree.source,
      status: entree.status,
      issuedBy: entree.issuedBy ?? null,
      params: entree.params ?? null,
      message: entree.message ?? null,
      rawResponse: entree.rawResponse ?? null,
    },
    { exists: false },
  );
  return id;
}

export async function listCommandsLog(
  limite = 20,
  client: FirestoreDocClient = getCarAiClient(),
): Promise<CommandLogEntry[]> {
  const docs = await listAllDocs(client, "commandsLog");
  return docs
    .map((doc): CommandLogEntry => {
      const d = doc.data;
      return {
        id: doc.id,
        issuedAt: new Date(String(d.issuedAt)),
        completedAt: d.completedAt ? new Date(String(d.completedAt)) : null,
        commandType: String(d.commandType ?? ""),
        source: (d.source as Source) ?? "smartcar",
        status: (d.status as CommandLogEntry["status"]) ?? "unknown",
        issuedBy: typeof d.issuedBy === "string" ? d.issuedBy : null,
        params: d.params ?? null,
        message: typeof d.message === "string" ? d.message : null,
        rawResponse: d.rawResponse ?? null,
      };
    })
    .sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime())
    .slice(0, limite);
}

// ── Opérations Webhook Deliveries ────────────────────────────────────────────────────

export async function getWebhookDelivery(
  eventId: string,
  client: FirestoreDocClient = getCarAiClient(),
): Promise<WebhookDeliveryRecord | null> {
  const docId = sanitizeFirestoreId(eventId);
  const doc = await client.get(`webhookDeliveries/${docId}`);
  if (!doc) return null;
  const d = doc.data;
  return {
    eventId: String(d.eventId ?? doc.id),
    eventType: String(d.eventType ?? ""),
    receivedAt: new Date(String(d.receivedAt)),
    snapshotsWritten: Number(d.snapshotsWritten ?? 0),
    raw: d.raw ?? null,
    rawExpiresAt: d.rawExpiresAt ? new Date(String(d.rawExpiresAt)) : null,
  };
}

export async function insertWebhookDelivery(
  params: {
    eventId: string;
    eventType: string;
    receivedAt: Date;
    snapshotsWritten: number;
    raw: unknown;
    retentionJours?: number;
  },
  client: FirestoreDocClient = getCarAiClient(),
): Promise<boolean> {
  const docId = sanitizeFirestoreId(params.eventId);
  const retention = params.retentionJours ?? RETENTION_RAW_JOURS_DEFAUT;
  const rawExpiresAt =
    params.snapshotsWritten > 0 && retention > 0
      ? new Date(params.receivedAt.getTime() + retention * 86_400_000).toISOString()
      : null;

  try {
    await client.patch(
      `webhookDeliveries/${docId}`,
      {
        eventId: docId,
        originalEventId: params.eventId,
        eventType: params.eventType,
        receivedAt: params.receivedAt.toISOString(),
        snapshotsWritten: params.snapshotsWritten,
        raw: params.raw ?? null,
        rawExpiresAt,
      },
      { exists: false },
    );
    return true;
  } catch (err) {
    if ((err as { code?: string })?.code === "OCC_CONFLICT") return false;
    throw err;
  }
}

export async function getLatestWebhookDeliveryDate(
  client: FirestoreDocClient = getCarAiClient(),
): Promise<Date | null> {
  if (typeof client.query === "function") {
    try {
      const docs = await client.query({
        from: [{ collectionId: "webhookDeliveries" }],
        select: { fields: [{ fieldPath: "receivedAt" }] },
        orderBy: [{ field: { fieldPath: "receivedAt" }, direction: "DESCENDING" }],
        limit: 1,
      });
      const raw = docs[0]?.data?.receivedAt;
      if (!raw) return null;
      const d = new Date(String(raw));
      return Number.isNaN(d.getTime()) ? null : d;
    } catch {
      // Fallback safely to listWebhookDeliveries if runQuery is unavailable in a mock/env.
    }
  }
  const deliveries = await listWebhookDeliveries(client);
  return deliveries[0]?.receivedAt ?? null;
}

export async function listWebhookDeliveries(
  client: FirestoreDocClient = getCarAiClient(),
): Promise<WebhookDeliveryRecord[]> {
  const docs = await listAllDocs(client, "webhookDeliveries");
  return docs
    .map((doc): WebhookDeliveryRecord => {
      const d = doc.data;
      return {
        eventId: String(d.eventId ?? doc.id),
        eventType: String(d.eventType ?? ""),
        receivedAt: new Date(String(d.receivedAt)),
        snapshotsWritten: Number(d.snapshotsWritten ?? 0),
        raw: d.raw ?? null,
        rawExpiresAt: d.rawExpiresAt ? new Date(String(d.rawExpiresAt)) : null,
      };
    })
    .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime());
}

export async function purgeExpiredWebhookRaw(
  opts: {
    maintenant?: Date;
    retentionJours?: number;
    client?: FirestoreDocClient;
  } = {},
): Promise<number> {
  const retentionJours = opts.retentionJours ?? RETENTION_RAW_JOURS_DEFAUT;
  if (retentionJours <= 0) return 0;
  const client = opts.client ?? getCarAiClient();
  const maintenant = opts.maintenant ?? new Date();
  const limiteMs = maintenant.getTime() - retentionJours * 86_400_000;

  const docs = await listAllDocs(client, "webhookDeliveries");
  // Garde anti-perte : ne jamais purger un raw reçu APRÈS la dernière écriture réussie.
  let maxWrittenMs = -Infinity;
  for (const doc of docs) {
    const written = Number(doc.data.snapshotsWritten ?? 0);
    if (written > 0) {
      const t = new Date(String(doc.data.receivedAt)).getTime();
      if (Number.isFinite(t) && t > maxWrittenMs) maxWrittenMs = t;
    }
  }
  if (!Number.isFinite(maxWrittenMs)) return 0;

  let purged = 0;
  for (const doc of docs) {
    if (doc.data.raw === null || doc.data.raw === undefined) continue;
    const t = new Date(String(doc.data.receivedAt)).getTime();
    if (!Number.isFinite(t) || t >= limiteMs || t > maxWrittenMs) continue;
    try {
      await client.patch(
        `webhookDeliveries/${doc.id}`,
        { raw: null },
        { updateTime: doc.updateTime!, updateMask: ["raw"] },
      );
      purged += 1;
    } catch (err) {
      if ((err as { code?: string })?.code === "OCC_CONFLICT") continue;
      throw err;
    }
  }
  return purged;
}

// ── Opérations Poll Runs (`pollRuns/{AAAA-MM}`) ───────────────────────────────────────

export async function insertPollRun(
  entree: { ranAt?: Date; ok: boolean; raison?: string | null; recus: number; ecrits: number },
  client: FirestoreDocClient = getCarAiClient(),
): Promise<void> {
  const ranAt = entree.ranAt ?? new Date();
  const month = monthIdFromDate(ranAt);
  const runItem = {
    id: `${ranAt.getTime()}_${randomUUID().slice(0, 8)}`,
    ranAt: ranAt.toISOString(),
    ok: entree.ok,
    raison: entree.raison ?? null,
    recus: entree.recus,
    ecrits: entree.ecrits,
  };

  for (let attempt = 0; attempt < MAX_OCC_RETRIES; attempt++) {
    const existing = await client.get(`pollRuns/${month}`);
    const prevRuns = Array.isArray(existing?.data?.runs) ? existing!.data.runs : [];
    const nextRuns = [...prevRuns, runItem];
    try {
      await client.patch(
        `pollRuns/${month}`,
        { month, runs: nextRuns, updatedAt: ranAt.toISOString() },
        existing?.updateTime ? { updateTime: existing.updateTime } : { exists: false },
      );
      return;
    } catch (err) {
      if ((err as { code?: string })?.code === "OCC_CONFLICT" && attempt + 1 < MAX_OCC_RETRIES) {
        continue;
      }
      throw err;
    }
  }
}

export async function readPollRunsInRange(
  depuis: Date,
  fin: Date = new Date(),
  client: FirestoreDocClient = getCarAiClient(),
): Promise<PollRunRecord[]> {
  const months = monthsInRange(depuis, fin);
  const docs = await Promise.all(months.map((m) => client.get(`pollRuns/${m}`)));
  const startMs = depuis.getTime();
  const endMs = fin.getTime();
  const out: PollRunRecord[] = [];
  for (const doc of docs) {
    if (!doc) continue;
    const runs = Array.isArray(doc.data.runs) ? doc.data.runs : [];
    for (const r of runs) {
      if (!r || typeof r !== "object") continue;
      const item = r as Record<string, unknown>;
      const ranAt = new Date(String(item.ranAt));
      const t = ranAt.getTime();
      if (Number.isFinite(t) && t >= startMs && t <= endMs) {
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

export async function listAllPollRuns(
  client: FirestoreDocClient = getCarAiClient(),
): Promise<PollRunRecord[]> {
  const docs = await listAllDocs(client, "pollRuns");
  const out: PollRunRecord[] = [];
  for (const doc of docs) {
    const runs = Array.isArray(doc.data.runs) ? doc.data.runs : [];
    for (const r of runs) {
      if (!r || typeof r !== "object") continue;
      const item = r as Record<string, unknown>;
      out.push({
        id: String(item.id ?? ""),
        ranAt: new Date(String(item.ranAt)),
        ok: Boolean(item.ok),
        raison: typeof item.raison === "string" ? item.raison : null,
        recus: Number(item.recus ?? 0),
        ecrits: Number(item.ecrits ?? 0),
      });
    }
  }
  return out.sort((a, b) => a.ranAt.getTime() - b.ranAt.getTime());
}

// ── Opérations Geocode Cache (`geocodeCache/{lat4_lng4}`) ────────────────────────────

export async function readGeocodeCacheBatch(
  docKeys: string[],
  client: FirestoreDocClient = getCarAiClient(),
): Promise<Map<string, string>> {
  const unique = [...new Set(docKeys)].filter(Boolean);
  const out = new Map<string, string>();
  const docs = await Promise.all(unique.map((k) => client.get(`geocodeCache/${k}`)));
  for (const doc of docs) {
    if (doc && typeof doc.data.libelle === "string" && doc.data.libelle) {
      out.set(doc.id, doc.data.libelle);
    }
  }
  return out;
}

export async function writeGeocodeCacheEntry(
  docKey: string,
  libelle: string,
  client: FirestoreDocClient = getCarAiClient(),
): Promise<void> {
  try {
    await client.patch(
      `geocodeCache/${docKey}`,
      { cle: docKey, libelle, createdAt: new Date().toISOString() },
      { exists: false },
    );
  } catch (err) {
    if ((err as { code?: string })?.code === "OCC_CONFLICT") return;
    throw err;
  }
}

// ── Opérations OTP Codes (`otpCodes/{id}`) ───────────────────────────────────────────

export async function insertOtpCode(
  code: string,
  receivedAt = new Date(),
  client: FirestoreDocClient = getCarAiClient(),
): Promise<string> {
  const id = `${receivedAt.getTime()}_${randomUUID().slice(0, 8)}`;
  await client.patch(
    `otpCodes/${id}`,
    {
      id,
      code,
      receivedAt: receivedAt.toISOString(),
      consumedAt: null,
    },
    { exists: false },
  );
  return id;
}

export async function consumeLatestOtpCode(
  maintenant = new Date(),
  fenetreMinutes = 10,
  client: FirestoreDocClient = getCarAiClient(),
): Promise<string | null> {
  const docs = await listAllDocs(client, "otpCodes");
  const sorted = docs
    .map((d) => ({
      doc: d,
      code: String(d.data.code ?? ""),
      receivedAt: new Date(String(d.data.receivedAt)),
      consumedAt: d.data.consumedAt ? new Date(String(d.data.consumedAt)) : null,
    }))
    .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime());

  for (const item of sorted) {
    if (item.consumedAt) continue;
    const ageMin = (maintenant.getTime() - item.receivedAt.getTime()) / 60_000;
    if (ageMin < 0 || ageMin > fenetreMinutes) continue;
    try {
      await client.patch(
        `otpCodes/${item.doc.id}`,
        { consumedAt: maintenant.toISOString() },
        { updateTime: item.doc.updateTime!, updateMask: ["consumedAt"] },
      );
      return item.code;
    } catch (err) {
      if ((err as { code?: string })?.code === "OCC_CONFLICT") continue;
      throw err;
    }
  }
  return null;
}
