// cloudrun/proxy/server.mjs — Relais Cloud Run HTTP <-> Web Request/Response pour CarAI (`carai-proxy`).
// Zéro dépendance npm runtime : utilise uniquement `./mcp-core/index.mjs` et `./engines.bundle.mjs`.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  createEcosystemBridge,
  errorResponse,
  firestoreClient,
  isSameOriginRequest,
  jsonResponse,
  startMcpHttpServer,
  verifyFirebaseOwnerJwt,
} from "./mcp-core/index.mjs";
import {
  BUDGET_CRON_MS,
  CLE_SMARTCAR_USER,
  CLE_SMARTCAR_VEHICLE,
  ENTETE_JETON,
  HEADER_SIGNATURE,
  abonnerVehicule,
  autoriserCommande,
  carAiBaseConfiguree,
  challengeBienForme,
  cleGeocodage,
  clientIdConnect,
  codesDesSignaux,
  commitServi,
  construireUrlConnect,
  contexteSmartcar,
  corpsCommande,
  credentialsSmartcar,
  creerCacheSante,
  decider,
  depuisPourPeriode,
  documentCsv,
  ecrireConfig,
  envoyerCommande,
  estSimulee,
  etatWebhook,
  executerCycleToyota,
  expediteurToyota,
  extraireCodeOtp,
  getCarAiClient,
  ingererLivraison,
  inscrirePassage,
  insertOtpCode,
  inventaireSimulees,
  ligneCsv,
  lireConfigTexte,
  lireEvenement,
  lireLotFirestore,
  lireRetourConnect,
  listerMesures,
  listerVehicules,
  livraisonAuthentique,
  nombreDeSignaux,
  nommerPoints,
  normaliserLimiteCharge,
  periodeValide,
  pointDeLAdresse,
  pollerSignaux,
  purgerParIds,
  rejouerJusquAuBout,
  reponseChallenge,
  reserverRafraichissement,
  resumerErreursVehicule,
  resumerStatutsSignaux,
  secretValide,
  setCarAiFirestoreClient,
  synchroniserEntretiens,
  tracerLivraisonErreur,
} from "./engines.bundle.mjs";
import { createCarAiMcpHandler, readCrossAppLeaseContext } from "./carai-mcp.mjs";

const COOKIE_STATE = "carai_connect_state";

function parseCookies(cookieHeader) {
  const out = {};
  for (const part of String(cookieHeader ?? "").split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function signConnectState(state, secret) {
  return createHmac("sha256", secret).update(`connect:${state}`).digest("base64url");
}

function verifySignedState(cookieVal, queryState, secret) {
  if (!cookieVal || !queryState || !secret) return false;
  const parts = cookieVal.split(".");
  if (parts.length !== 2 || parts[0] !== queryState) return false;
  const expected = signConnectState(queryState, secret);
  const a = Buffer.from(parts[1]);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function firstVehicleId(payload) {
  if (!payload || typeof payload !== "object") return null;
  const list = Array.isArray(payload.vehicles)
    ? payload.vehicles
    : Array.isArray(payload.data)
      ? payload.data
      : null;
  if (!list || list.length === 0) return null;
  const first = list[0];
  if (typeof first === "string") return first;
  if (first && typeof first === "object" && typeof first.id === "string") return first.id;
  return null;
}

function champ(objet, ...cles) {
  for (const cle of cles) {
    const val = objet?.[cle];
    if (typeof val === "string" && val.trim()) return val;
  }
  return "";
}

async function requireOwnerAuth(request, opts) {
  if (!isSameOriginRequest(
    request.headers.get("origin"),
    request.headers.get("host"),
    request.headers.get("sec-fetch-site"),
  )) {
    return { ok: false, response: errorResponse(403, "Cross-origin request blocked.", "forbidden") };
  }
  const res = await verifyFirebaseOwnerJwt(request.headers.get("authorization"), {
    projectId: opts.projectId,
    ownerUid: opts.ownerUid,
    ownerEmail: opts.ownerEmail,
    certsUrl: opts.certsUrl,
    certsStore: opts.certsStore,
    fetchImpl: opts.fetchImpl,
    now: opts.now,
  });
  if (!res.ok) {
    return { ok: false, response: errorResponse(401, `Non autorisé (${res.reason}).`, "unauthorized") };
  }
  return { ok: true, user: res };
}

export function createCarAiProxyHandler(runtimeOpts = {}) {
  const env = runtimeOpts.env ?? process.env;
  const projectId = (runtimeOpts.projectId ?? env.ECOSYSTEM_PROJECT_ID ?? env.GOOGLE_CLOUD_PROJECT ?? "ecosystem-hubperso").trim();
  const dbId = (runtimeOpts.dbId ?? env.FIRESTORE_DB_ID ?? "carai").trim();

  if (runtimeOpts.firestore) {
    setCarAiFirestoreClient(runtimeOpts.firestore);
  }

  const getClient = () => runtimeOpts.firestore ?? getCarAiClient(env);
  const getBusClient = () =>
    runtimeOpts.busFirestore ??
    (typeof getClient().sibling === "function"
      ? getClient().sibling("ecosystem-bus")
      : firestoreClient(projectId, "ecosystem-bus", { fetchImpl: runtimeOpts.fetchImpl }));

  const mcpHandler = createCarAiMcpHandler({
    projectId,
    mcpToken: runtimeOpts.mcpToken ?? env.MCP_TOKEN,
    mcpEnableCommands: runtimeOpts.mcpEnableCommands ?? env.MCP_ENABLE_COMMANDS,
    mcpTokenScopes: runtimeOpts.mcpTokenScopes ?? env.MCP_TOKEN_SCOPES,
    firestore: runtimeOpts.firestore,
    busFirestore: runtimeOpts.busFirestore,
    bridge: runtimeOpts.bridge,
    fetchImpl: runtimeOpts.fetchImpl,
    now: runtimeOpts.now,
    sendCommandImpl: runtimeOpts.sendCommandImpl,
  });

  const sonderBase = creerCacheSante(async () => {
    try {
      await getClient().get("latestState/current");
      return true;
    } catch {
      return false;
    }
  });

  const authOpts = {
    projectId: runtimeOpts.hubProjectId ?? env.HUBPERSO_PROJECT_ID ?? projectId,
    ownerUid: runtimeOpts.hubOwnerUid ?? env.HUBPERSO_OWNER_UID,
    ownerEmail: runtimeOpts.hubOwnerEmail ?? env.HUBPERSO_OWNER_EMAIL,
    certsUrl: runtimeOpts.certsUrl,
    certsStore: runtimeOpts.certsStore,
    fetchImpl: runtimeOpts.fetchImpl,
    now: runtimeOpts.now,
  };

  /**
   * @param {Request} request
   * @returns {Promise<Response>}
   */
  return async function handleRequest(request) {
    const url = new URL(request.url);
    const { pathname, searchParams } = url;

    // ── 1. Santé publique ───────────────────────────────────────────────────────────
    if (pathname === "/api/sante" || pathname === "/health") {
      const commit = commitServi(env.COMMIT_SHA ?? env.GITHUB_SHA ?? env.K_REVISION);
      const servi = commit ? { commit } : {};
      if (!runtimeOpts.firestore && !carAiBaseConfiguree(env)) {
        return jsonResponse({ ok: false, cause: "base", service: "carai-proxy", ...servi }, 503);
      }
      const ok = await sonderBase();
      return jsonResponse({ ok, service: "carai-proxy", dbId, ...servi }, ok ? 200 : 503);
    }

    // ── 2. MCP 2025-11-25 & OAuth 2.1 ──────────────────────────────────────────────
    if (
      pathname.startsWith("/.well-known/oauth-") ||
      pathname === "/api/mcp" ||
      pathname.startsWith("/api/mcp/")
    ) {
      const mcpResp = await mcpHandler(request);
      return mcpResp ?? errorResponse(404, "Route not found.", "not_found");
    }

    // ── 3. Webhook Smartcar ─────────────────────────────────────────────────────────
    if (pathname === "/api/webhooks/smartcar" && request.method === "POST") {
      const managementToken = (runtimeOpts.smartcarManagementToken ?? env.SMARTCAR_MANAGEMENT_TOKEN)?.trim();
      if (!managementToken) {
        return jsonResponse({ error: "webhook désactivé : SMARTCAR_MANAGEMENT_TOKEN non configuré." }, 503);
      }
      const corpsBrut = await request.text();
      let charge;
      try {
        charge = corpsBrut ? JSON.parse(corpsBrut) : null;
      } catch {
        return jsonResponse({ error: "corps illisible" }, 400);
      }
      const evenement = lireEvenement(charge);
      if (evenement.type === "VERIFY") {
        if (!evenement.challenge || !challengeBienForme(evenement.challenge)) {
          return jsonResponse({ error: "challenge absent ou invalide" }, 400);
        }
        return jsonResponse(reponseChallenge(evenement.challenge, managementToken));
      }
      if (!livraisonAuthentique({
        corpsBrut,
        signature: request.headers.get(HEADER_SIGNATURE),
        managementToken,
      })) {
        return jsonResponse({ error: "signature invalide" }, 401);
      }
      const client = getClient();
      if (evenement.type === "VEHICLE_ERROR") {
        for (const l of resumerErreursVehicule(evenement.raw)) console.error(`[smartcar] ${l}`);
        try {
          await tracerLivraisonErreur({ eventId: evenement.eventId, raw: evenement.raw, client });
        } catch (err) {
          console.error("[smartcar] trace VEHICLE_ERROR impossible", err);
        }
        return jsonResponse({ ok: true, note: "erreur véhicule journalisée" });
      }
      const res = await ingererLivraison({
        eventId: evenement.eventId,
        eventType: evenement.eventType,
        signaux: evenement.signaux,
        raw: evenement.raw,
        vehicleId: evenement.vehicleId,
        simulee: estSimulee(evenement),
        client,
      });
      console.log(
        `[smartcar] ${evenement.eventType} (${nombreDeSignaux(evenement.signaux)} signaux, ${codesDesSignaux(evenement.signaux).length} codes) -> ${res.ecrits} écrits`,
      );
      if (!res.dejaTraite && !res.ignoree) {
        resumerStatutsSignaux(evenement.signaux);
      }
      return jsonResponse({ ok: true, ...res });
    }

    // ── 4. Webhook Toyota OTP ───────────────────────────────────────────────────────
    if (pathname === "/api/webhooks/toyota-otp" && request.method === "POST") {
      const secret = (runtimeOpts.toyotaOtpSecret ?? env.TOYOTA_OTP_WEBHOOK_SECRET)?.trim();
      if (!secret) {
        return jsonResponse({ error: "webhook OTP désactivé : TOYOTA_OTP_WEBHOOK_SECRET non configuré." }, 503);
      }
      const entete =
        request.headers.get("x-otp-secret") ??
        request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
        null;
      if (!secretValide(entete, secret)) {
        return jsonResponse({ error: "secret invalide" }, 401);
      }
      let charge;
      try {
        const brut = await request.json();
        charge = brut && typeof brut === "object" ? brut : {};
      } catch {
        return jsonResponse({ error: "corps illisible" }, 400);
      }
      const donnees = charge.data && typeof charge.data === "object" ? charge.data : charge;
      const expediteur = champ(donnees, "from", "sender", "From");
      if (!expediteurToyota(expediteur)) {
        return jsonResponse({ ok: true, ignore: "expéditeur hors Toyota" });
      }
      const corps =
        champ(donnees, "text", "plain", "TextBody") ||
        champ(donnees, "html", "HtmlBody") ||
        champ(donnees, "subject", "Subject");
      const { code, methode } = extraireCodeOtp(corps);
      if (!code) {
        return jsonResponse({ ok: true, extrait: false, methode });
      }
      await insertOtpCode(code, new Date(), getClient());
      return jsonResponse({ ok: true, extrait: true, methode });
    }

    // ── 5. Cron Smartcar Poll ───────────────────────────────────────────────────────
    if (pathname === "/api/cron/smartcar-poll" && (request.method === "GET" || request.method === "POST")) {
      const secret = (runtimeOpts.cronSecret ?? env.CRON_SECRET)?.trim();
      if (!secret) {
        return jsonResponse({ error: "cron désactivé : CRON_SECRET non configuré." }, 503);
      }
      const fourni =
        request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
        request.headers.get("x-cron-secret");
      if (!secretValide(fourni, secret)) {
        return jsonResponse({ error: "non autorisé" }, 401);
      }
      const client = getClient();
      const resultat = await pollerSignaux();
      await inscrirePassage(
        {
          ok: resultat.ok,
          raison: resultat.ok ? null : (resultat.raison ?? null),
          recus: resultat.recus,
          ecrits: resultat.ecrits,
        },
        client,
      );
      try {
        await rejouerJusquAuBout({ budgetMs: BUDGET_CRON_MS });
      } catch (err) {
        console.error("[reparation] lot impossible", err);
      }
      try {
        await synchroniserEntretiens();
      } catch (err) {
        console.error("[entretiens] synchro impossible", err);
      }
      // Publication compacte sans PII vers ecosystem-bus/snapshots/carai
      try {
        const bridge = createEcosystemBridge({
          projectId,
          selfAppId: "carai",
          firestore: client,
          busFirestore: getBusClient(),
        });
        await bridge.publishSnapshot({
          pollOk: resultat.ok,
          lastPollAt: new Date().toISOString(),
        });
      } catch (err) {
        console.warn("[ecosystem-bus] snapshot carai non publié", err);
      }
      return jsonResponse(resultat);
    }

    // ── 6. Cron Toyota Poll ─────────────────────────────────────────────────────────
    if (pathname === "/api/cron/toyota-poll" && (request.method === "GET" || request.method === "POST")) {
      const secret = (runtimeOpts.cronSecret ?? env.CRON_SECRET)?.trim();
      if (!secret) {
        return jsonResponse({ error: "cron désactivé : CRON_SECRET non configuré." }, 503);
      }
      const fourni =
        request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
        request.headers.get("x-cron-secret");
      if (!secretValide(fourni, secret)) {
        return jsonResponse({ error: "non autorisé" }, 401);
      }
      const resultat = await executerCycleToyota();
      return jsonResponse({
        ok: true,
        execute: resultat.execute,
        raison: resultat.raison,
        snapshotsEcrits: resultat.snapshotsEcrits,
        reveilForce: resultat.decision?.reveilForce ?? false,
        erreur: resultat.erreur,
        moduleDesactive: resultat.moduleDesactive,
      });
    }

    // ── 7. Smartcar Connect (/api/connect & /api/connect/callback) ──────────────────
    if (pathname === "/api/connect" && request.method === "GET") {
      const auth = await requireOwnerAuth(request, authOpts);
      if (!auth.ok) return auth.response;

      const credentials = credentialsSmartcar(env);
      const clientId = clientIdConnect(env);
      if (!credentials || !clientId) {
        return jsonResponse({ error: "Smartcar non configuré." }, 503);
      }
      const stateSecret = (env.SMARTCAR_CLIENT_SECRET ?? env.MCP_TOKEN ?? clientId).trim();
      const state = randomBytes(24).toString("base64url");
      const signed = `${state}.${signConnectState(state, stateSecret)}`;
      const origin = env.APP_ORIGIN?.trim() || url.origin;
      const redirectUri = env.SMARTCAR_REDIRECT_URI?.trim() || `${origin}/api/connect/callback`;
      const connectUrl = construireUrlConnect({
        clientId,
        redirectUri,
        state,
        mode: env.SMARTCAR_MODE === "test" ? "test" : "live",
      });
      const cookie = `${COOKIE_STATE}=${encodeURIComponent(signed)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=900`;
      if (searchParams.get("format") === "json") {
        return jsonResponse({ url: connectUrl }, 200, { "set-cookie": cookie });
      }
      return new Response(null, {
        status: 302,
        headers: { location: connectUrl, "set-cookie": cookie, "cache-control": "no-store" },
      });
    }

    if (pathname === "/api/connect/callback" && request.method === "GET") {
      const retour = lireRetourConnect(searchParams);
      const cookies = parseCookies(request.headers.get("cookie"));
      const stateSecret = (env.SMARTCAR_CLIENT_SECRET ?? env.MCP_TOKEN ?? clientIdConnect(env) ?? "").trim();
      const clearCookie = `${COOKIE_STATE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
      if (!verifySignedState(cookies[COOKIE_STATE], retour.state, stateSecret)) {
        return new Response(null, {
          status: 302,
          headers: {
            location: "/?connect=erreur&message=" + encodeURIComponent("State Connect invalide."),
            "set-cookie": clearCookie,
          },
        });
      }
      if (!retour.ok || !retour.userId) {
        return new Response(null, {
          status: 302,
          headers: {
            location: "/?connect=erreur&message=" + encodeURIComponent(retour.message || "UserId manquant."),
            "set-cookie": clearCookie,
          },
        });
      }
      const client = getClient();
      await ecrireConfig(CLE_SMARTCAR_USER, retour.userId, client);
      let vehiculeIdentifie = false;
      try {
        const contexte = await contexteSmartcar(async () => retour.userId, env);
        if (contexte) {
          const rep = await listerVehicules(contexte);
          const vId = firstVehicleId(rep.data);
          if (vId) {
            await ecrireConfig(CLE_SMARTCAR_VEHICLE, vId, client);
            vehiculeIdentifie = true;
          }
        }
      } catch (err) {
        console.error("[connect] identification véhicule impossible", err);
      }
      const msg = vehiculeIdentifie
        ? "Véhicule connecté à Smartcar."
        : "Autorisation réussie. L'identifiant sera capté au premier webhook.";
      return new Response(null, {
        status: 302,
        headers: {
          location: `/?connect=ok&message=${encodeURIComponent(msg)}`,
          "set-cookie": clearCookie,
        },
      });
    }

    // ── 8. Export chiffré sauvegarde (/api/export/sauvegarde) ───────────────────────
    if (pathname === "/api/export/sauvegarde" && request.method === "GET") {
      const decision = decider({
        jeton: request.headers.get(ENTETE_JETON),
        apres: searchParams.get("apres"),
        env,
      });
      if (decision.type === "refus") {
        return jsonResponse({ error: decision.erreur }, decision.statut);
      }
      const lot = await lireLotFirestore({
        client: getClient(),
        curseur: decision.curseur,
        cle: decision.cle,
      });
      const horodatage = new Date().toISOString().replace(/[:.]/g, "-");
      return new Response(new Uint8Array(lot.fichier), {
        status: 200,
        headers: {
          "content-type": "application/octet-stream",
          "content-disposition": `attachment; filename="carai-${horodatage}-${lot.table}.carai"`,
          "x-export-curseur": lot.curseur,
          "x-export-termine": lot.termine ? "oui" : "non",
          "x-export-lignes": String(lot.lignes),
          "x-export-table": lot.table,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }

    // ── 9. Export CSV (/api/donnees/export) ─────────────────────────────────────────
    if (pathname === "/api/donnees/export" && request.method === "GET") {
      const auth = await requireOwnerAuth(request, authOpts);
      if (!auth.ok) return auth.response;

      const maintenant = new Date();
      const filtres = {
        metricType: searchParams.get("metrique") || null,
        source: searchParams.get("source") || null,
        depuis: depuisPourPeriode(periodeValide(searchParams.get("periode")), maintenant),
      };
      const { lignes } = await listerMesures({
        filtres,
        limite: 100_000,
        avecTotal: false,
        client: getClient(),
      });
      const entetes = [
        "id",
        "mesure_le",
        "recu_le",
        "source",
        "metrique",
        "code_signal",
        "statut_signal",
        "valeur_numerique",
        "valeur_texte",
        "valeur_json",
        "unite",
        "type_position",
      ];
      const csv = documentCsv(
        entetes,
        lignes.map((m) => [
          m.id,
          m.recordedAt.toISOString(),
          m.receivedAt.toISOString(),
          m.source,
          m.metricType,
          m.signalCode,
          m.signalStatus,
          m.valueNumeric,
          m.valueText,
          m.valueJson === null || m.valueJson === undefined ? null : JSON.stringify(m.valueJson),
          m.unit,
          m.locationType,
        ]),
      );
      return new Response(csv, {
        status: 200,
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="carai-mesures.csv"`,
          "cache-control": "no-store",
        },
      });
    }

    // ── 10. Endpoints SPA authentifiés par Firebase Owner JWT ───────────────────────
    if (pathname === "/api/commands" && request.method === "POST") {
      const auth = await requireOwnerAuth(request, authOpts);
      if (!auth.ok) return auth.response;
      const body = await request.json().catch(() => ({}));
      const verdict = autoriserCommande({
        type: String(body?.type ?? ""),
        confirme: body?.confirme === true,
      });
      if (!verdict.ok) {
        return jsonResponse({ envoye: false, message: "Commande refusée.", ton: "danger" }, 400);
      }
      let corps;
      if (verdict.commande.champNumerique) {
        const lim = normaliserLimiteCharge(Number(body?.limite));
        if ("erreur" in lim) {
          return jsonResponse({ envoye: false, message: lim.erreur, ton: "danger" }, 400);
        }
        corps = corpsCommande({ percent: lim.percent });
      }
      const client = getClient();
      const contexte = await contexteSmartcar(() => lireConfigTexte(CLE_SMARTCAR_USER, client), env);
      const vehicleId = await lireConfigTexte(CLE_SMARTCAR_VEHICLE, client);
      if (!contexte || !vehicleId) {
        return jsonResponse({ envoye: false, message: "Véhicule non connecté.", ton: "danger" }, 503);
      }
      const res = await envoyerCommande({
        contexte,
        vehicleId,
        commande: verdict.commande.type,
        corps,
        issuedBy: "ui",
      });
      return jsonResponse({ envoye: true, message: res.message, ton: res.statut === "success" ? "ok" : res.statut === "failed" ? "danger" : "attention" });
    }

    if (pathname === "/api/refresh" && request.method === "POST") {
      const auth = await requireOwnerAuth(request, authOpts);
      if (!auth.ok) return auth.response;
      const client = getClient();
      const autorise = await reserverRafraichissement({ client });
      if (!autorise) {
        return jsonResponse({
          ok: false,
          message: "Rafraîchissement déjà lancé il y a moins d'une minute.",
          ton: "attention",
        });
      }
      const res = await pollerSignaux();
      await inscrirePassage(
        { ok: res.ok, raison: res.ok ? null : (res.raison ?? null), recus: res.recus, ecrits: res.ecrits },
        client,
      );
      return jsonResponse({
        ok: res.ok,
        message: res.ok
          ? `${res.ecrits} nouvelle(s) mesure(s) enregistrée(s).`
          : `Échec : ${res.raison ?? "inconnu"}`,
        ton: res.ok ? "ok" : "danger",
      });
    }

    if (pathname === "/api/geocode" && request.method === "POST") {
      const auth = await requireOwnerAuth(request, authOpts);
      if (!auth.ok) return auth.response;
      const body = await request.json().catch(() => ({}));
      const cle = cleGeocodage(env);
      if (body?.mode === "direct") {
        const r = await pointDeLAdresse(String(body?.adresse ?? ""), { cle });
        if (r.ok) return jsonResponse({ ok: true, lat: r.lat, lng: r.lng, libelle: r.libelle });
        const message =
          r.raison === "sans-cle"
            ? "La recherche d’adresse n’est pas disponible, pose le lieu sur la carte."
            : r.raison === "introuvable"
              ? "Adresse introuvable."
              : "La recherche d’adresse a échoué, pose le lieu sur la carte.";
        return jsonResponse({ ok: false, message });
      }
      const points = Array.isArray(body?.points) ? body.points : [];
      const map = await nommerPoints({ points, lieux: [], cle, client: getClient() });
      return jsonResponse({ labels: Object.fromEntries(map.entries()) });
    }

    if (pathname === "/api/lease-financeai" && request.method === "GET") {
      const auth = await requireOwnerAuth(request, authOpts);
      if (!auth.ok) return auth.response;
      const client = getClient();
      const bridge = createEcosystemBridge({
        projectId,
        selfAppId: "carai",
        firestore: client,
        busFirestore: getBusClient(),
      });
      const cross = await readCrossAppLeaseContext(bridge);
      if (!cross.financeai.available) {
        return jsonResponse({ statut: "non-configure" });
      }
      return jsonResponse({
        statut: "ok",
        bail: {
          nom: "Bail véhicule",
          devise: "CAD",
          solde: cross.financeai.leaseBalanceCad ?? 0,
          mensualite: cross.financeai.monthlyVehicleSpendCad,
          tauxAnnuelPourcent: cross.financeai.annualRatePct ?? 0,
          montantOrigine: null,
          debut: null,
          finTerme: null,
          champsAbsents: [],
          dataAsOf: cross.financeai.updatedAt,
        },
      });
    }

    if (pathname === "/api/webhook-status" && request.method === "GET") {
      const auth = await requireOwnerAuth(request, authOpts);
      if (!auth.ok) return auth.response;
      const verdict = await etatWebhook(url.origin);
      return jsonResponse(verdict);
    }

    if (pathname === "/api/webhook-subscribe" && request.method === "POST") {
      const auth = await requireOwnerAuth(request, authOpts);
      if (!auth.ok) return auth.response;
      const code = await abonnerVehicule(url.origin);
      return jsonResponse({ ok: code === "accepte", code });
    }

    if (pathname === "/api/purge-simulated" && request.method === "POST") {
      const auth = await requireOwnerAuth(request, authOpts);
      if (!auth.ok) return auth.response;
      const body = await request.json().catch(() => ({}));
      const client = getClient();
      if (body?.action === "inventory") {
        const inv = await inventaireSimulees(client);
        return jsonResponse(inv);
      }
      if (body?.action === "delete") {
        const ids = Array.isArray(body?.ids) ? body.ids.map(String) : [];
        const deleted = await purgerParIds(ids, client);
        return jsonResponse({ deleted });
      }
      return jsonResponse({ error: "action invalide" }, 400);
    }

    return errorResponse(404, "Route not found.", "not_found");
  };
}

// Empêche tree-shaking / avertissements d'import inutilisé
void ligneCsv;

const isMainModule =
  typeof process !== "undefined" &&
  process.argv[1] &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isMainModule) {
  const handler = createCarAiProxyHandler();
  startMcpHttpServer(handler, {
    onListen: () => {
      console.error(`[carai-proxy] listening on ${process.env.PORT || 8080}`);
    },
  });
}
