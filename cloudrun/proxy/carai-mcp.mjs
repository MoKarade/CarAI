// cloudrun/proxy/carai-mcp.mjs — 6 outils MCP composites pour CarAI (MCP 2025-11-25 + OAuth 2.1).
//
// Garde-fous :
//   • Anonymisation GPS ~1 km hors lieux nommés (nommerEndroit / nommerEndroitSiConnu).
//   • `assertNoSecretsOrPii` sur les réponses sortantes (aucun GPS >=4 décimales ni secret).
//   • `carai_manage_config` & `carai_manage_command` préfixés `[CarAI] ÉCRIT.`.
//   • `carai_manage_command` exige : MCP_ENABLE_COMMANDS==='true' + scope `carai:command` + confirmToken 120s.

import {
  assertNoSecretsOrPii,
  createEcosystemBridge,
  createMcpHandler,
  firestoreClient,
  issueConfirmToken,
  verifyAndConsumeConfirmToken,
  verifyMcpToken,
} from "./mcp-core/index.mjs";
import {
  CLE_BAIL,
  CLE_SMARTCAR_USER,
  CLE_SMARTCAR_VEHICLE,
  LIMITE_HISTORIQUE_COMPLET,
  MESSAGE_BAIL_NON_RENSEIGNE,
  SchemaBail,
  SchemaLieu,
  SchemaLieux,
  analyserCadence,
  calculerEtatBail,
  capaciteBatterieKwh,
  consequenceCadence,
  contexteSmartcar,
  corpsCommande,
  decouperTrajets,
  depuisPourPeriode,
  derniereLivraison,
  ecrireConfig,
  ecrireLieux,
  envoyerCommande,
  estVrai,
  estimerBorne,
  getCarAiClient,
  graviteCadence,
  historiqueOdometre,
  historiquePositions,
  inventaireMesures,
  libelle,
  libelleDepassementProjete,
  lieuDeLaPosition,
  lireBail,
  lireConfigTexte,
  lireEntretiens,
  lireEtatVehicule,
  lireLieux,
  lireSanteToyota,
  listCommandsLog,
  normaliserLimiteCharge,
  noteCompletude,
  passagesRecents,
  positionPendant,
  prixSession,
  reconstituerCharges,
  resumerBail,
  serieEtat,
  serieNumerique,
  statutDeCharge,
  totaliserPrix,
  trajetsDansLaFenetre,
} from "./engines.bundle.mjs";

const PERIODES_MCP = ["24h", "7j", "30j", "tout"];
const MARGE_ANCRAGE_JOURS = 2;
const COMMANDES_AUTORISEES = ["lock", "unlock", "start_charge", "stop_charge", "set_charge_limit"];
const CONFIRM_TTL_SEC = 120;

export function nommerEndroit(point, lieux) {
  const lieu = lieuDeLaPosition(point, lieux);
  if (lieu) return lieu.nom;
  return `~${point.lat.toFixed(2)}, ${point.lng.toFixed(2)}`;
}

export function nommerEndroitSiConnu(point, lieux) {
  return point ? nommerEndroit(point, lieux) : null;
}

const iso = (d) => (d === null || d === undefined ? null : new Date(d).toISOString());

function periodeDe(args) {
  return typeof args?.periode === "string" && PERIODES_MCP.includes(args.periode)
    ? args.periode
    : "7j";
}

function parseScopes(raw) {
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim()).filter(Boolean);
  if (typeof raw === "string") return raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  return [];
}

function hasCommandScope(toolCtx, opts) {
  const auth = toolCtx?.request?.headers?.get?.("authorization") ?? "";
  const bearer = auth.toLowerCase().startsWith("bearer ")
    ? auth.slice(7).trim()
    : toolCtx?.request?.headers?.get?.("x-mcp-token")?.trim() ?? "";

  const mcpToken = String(opts.mcpToken ?? "").trim();
  if (bearer && mcpToken && bearer !== mcpToken) {
    const verified = verifyMcpToken(mcpToken, bearer, "access", (opts.now ?? Date.now)(), {
      appId: "carai",
      tokenPrefix: "ca",
    });
    if (!verified) return false;
    const tokenScopes = parseScopes(verified.scopes ?? verified.scope);
    return tokenScopes.includes("carai:command");
  }

  // Jeton statique MCP_TOKEN : scope explicite côté serveur uniquement (jamais d'en-tête client non signé).
  const serverScopes = parseScopes(opts.mcpTokenScopes ?? opts.commandScopes);
  return serverScopes.includes("carai:command");
}

export const CARAI_MCP_TOOLS = [
  {
    name: "carai_overview",
    description:
      "Vue d'ensemble en direct de la Toyota bZ de Marc : état de charge, autonomie, odomètre, verrouillage, ouvrants, pneus, fraîcheur et santé du canal. Aucune position exacte exposée.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "carai_activity",
    description:
      "Trajets et sessions de recharge sur une période (24h, 7j, 30j, tout). Les lieux sont nommés si enregistrés, sinon arrondis à ~1 km. Coûts mesurés et estimés séparés.",
    inputSchema: {
      type: "object",
      properties: {
        periode: { type: "string", enum: PERIODES_MCP },
        type: { type: "string", enum: ["all", "trips", "charges"] },
      },
    },
  },
  {
    name: "carai_lease_and_service",
    description:
      "État complet du bail (kilométrage, allocation, projection, limites), historique d'entretien CarAI, et lecture croisée des bases FinanceAI et DriveAI.",
    inputSchema: {
      type: "object",
      properties: {
        includeServiceHistory: { type: "boolean" },
      },
    },
  },
  {
    name: "carai_diagnostics",
    description:
      "Diagnostic complet : dernière livraison webhook, cadence du poll, santé Toyota, inventaire des signaux reçus vs muets, et dernières commandes.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "carai_manage_config",
    description:
      "[CarAI] ÉCRIT. Met à jour la configuration non secrète dans Firestore (`config/bail` ou `config/lieux`) via OCC.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["update_lease", "upsert_place", "delete_place"] },
        bail: { type: "object" },
        place: { type: "object" },
        placeName: { type: "string" },
      },
      required: ["action"],
    },
  },
  {
    name: "carai_manage_command",
    description:
      "[CarAI] ÉCRIT. Pilote le véhicule via Smartcar (lock, unlock, start_charge, stop_charge, set_charge_limit). Exige MCP_ENABLE_COMMANDS=true, scope carai:command et confirmToken 120s.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", enum: COMMANDES_AUTORISEES },
        limitPercent: { type: "number" },
        dryRun: { type: "boolean" },
        confirmToken: { type: "string" },
      },
      required: ["command"],
    },
  },
];

function resolveBridge(opts, client) {
  if (opts.bridge) return opts.bridge;
  const projectId = opts.projectId || client.projectId || "ecosystem-hubperso";
  if (opts.busFirestore) {
    return createEcosystemBridge({
      projectId,
      selfAppId: "carai",
      firestore: client,
      busFirestore: opts.busFirestore,
      fetchImpl: opts.fetchImpl,
      now: opts.now,
    });
  }
  const busClient =
    typeof client.sibling === "function"
      ? client.sibling("ecosystem-bus")
      : firestoreClient(projectId, "ecosystem-bus", { fetchImpl: opts.fetchImpl, now: opts.now });
  return createEcosystemBridge({
    projectId,
    selfAppId: "carai",
    firestore: client,
    busFirestore: busClient,
    fetchImpl: opts.fetchImpl,
    now: opts.now,
  });
}

async function execOverview(client, now) {
  const [etat, livraison, passages] = await Promise.all([
    lireEtatVehicule(now, client),
    derniereLivraison(client),
    passagesRecents(24, client, now),
  ]);
  const cadence = analyserCadence({ passages, maintenant: now });
  if (etat.vide) {
    return assertNoSecretsOrPii(
      {
        statut: "aucune_donnee",
        explication:
          "Aucune mesure du véhicule en base. Le véhicule n'a rien publié ou n'est pas connecté à Smartcar.",
        sante: {
          derniereLivraisonWebhook: iso(livraison),
          pollGravite: graviteCadence(cadence),
        },
      },
      { allowGps: false },
    );
  }

  const statutCharge = statutDeCharge(etat.mesures);
  return assertNoSecretsOrPii(
    {
      statut: "ok",
      fraicheur: {
        derniereMesure: iso(etat.fraicheurMax),
        explication:
          "Instant de la MESURE côté véhicule, jamais de sa réception.",
      },
      sources: etat.sources,
      statutCharge: statutCharge.mode === "inconnu" && statutCharge.ageMinutes === null ? null : statutCharge,
      metriquesSansValeur: etat.mesures.filter(
        (m) => m.valueNumeric === null && m.valueText === null && m.valueJson == null,
      ).length,
      mesures: etat.mesures
        .filter((m) => m.valueNumeric !== null || m.valueText !== null || m.valueJson != null)
        .map((m) => ({
          metrique: m.metricType,
          libelle: libelle(m.metricType),
          source: m.source,
          mesureLe: iso(m.recordedAt),
          ageMinutes: Math.round(m.ageMinutes),
          valeurNumerique: m.valueNumeric,
          valeurTexte: m.valueText,
          unite: m.unit,
          valeurStructuree: m.metricType === "location" ? "position (non communiquée)" : m.valueJson,
          interpretationFiable: m.interpretationFiable,
          raisonInterpretation: m.raisonInterpretation,
        })),
      sante: {
        derniereLivraisonWebhook: iso(livraison),
        pollGravite: graviteCadence(cadence),
      },
    },
    { allowGps: false },
  );
}

async function execActivity(args, client, now) {
  const periode = periodeDe(args);
  const type = typeof args?.type === "string" ? args.type : "all";
  const depuis = depuisPourPeriode(periode, now);
  const depuisLecture = depuis
    ? new Date(depuis.getTime() - MARGE_ANCRAGE_JOURS * 86_400_000)
    : null;

  const [positions, odo, lieux, etatsSerie, socSerie, termes, etat] = await Promise.all([
    historiquePositions({ depuis: depuisLecture, client }),
    historiqueOdometre({ granularite: "brut", client }),
    lireLieux(client),
    serieEtat("charging_status", { depuis: depuisLecture, client }),
    serieNumerique("battery_soc", {
      depuis: depuisLecture,
      limite: depuisLecture === null ? LIMITE_HISTORIQUE_COMPLET : undefined,
      client,
    }),
    lireBail(client),
    lireEtatVehicule(now, client),
  ]);

  const out = { periode, type };

  if (type === "all" || type === "trips") {
    const liste = trajetsDansLaFenetre(
      decouperTrajets(positions, { historiqueOdometre: odo }),
      depuis,
    );
    out.trajets = {
      nbTrajets: liste.length,
      kmTotal: Math.round(liste.reduce((s, t) => s + t.distanceKm, 0)),
      items: liste.map((t) => ({
        debut: iso(t.debut),
        fin: iso(t.fin),
        depart: nommerEndroit(t.depart, lieux),
        arrivee: nommerEndroit(t.arrivee, lieux),
        km: Math.round(t.distanceKm * 10) / 10,
        kmEstime: t.distanceEstimee,
        dureeMinutes: Math.round(t.dureeMinutes),
        dureeEstFenetre: t.dureeEstFenetre,
        nbReleves: t.points.length,
      })),
    };
  }

  if (type === "all" || type === "charges") {
    const capacite = capaciteBatterieKwh(etat);
    const etatsCharge = etatsSerie.changements.map((c) => ({ t: c.t, enCharge: estVrai(c.valeur) }));
    const socs = socSerie.points.map((p) => ({ t: p.t, pourcent: p.valeur }));
    const toutes = reconstituerCharges({
      etatsCharge,
      socs,
      historiqueOdometre: odo,
      capaciteKwh: capacite,
      tarifKwh: termes?.tarifKwh ?? null,
    });
    const dansLaFenetre = depuis ? toutes.filter((s) => s.debut.getTime() >= depuis.getTime()) : toutes;
    const prix = dansLaFenetre.map((s) =>
      prixSession({
        dureeMinutes: s.dureeMinutes,
        energieKwh: s.energieKwh,
        lieu: lieuDeLaPosition(positionPendant(s, positions), lieux),
        tarifKwh: termes?.tarifKwh ?? null,
        puissanceKw: estimerBorne(s)?.puissanceKw ?? null,
        bornesEstimees: s.bornesEstimees,
      }),
    );
    const totaux = totaliserPrix(prix);
    out.recharges = {
      nbSessions: dansLaFenetre.length,
      coutMesureCad: Math.round(totaux.mesure * 100) / 100,
      coutEstimeCad: Math.round(totaux.estime * 100) / 100,
      nbSansPrix: totaux.nbInconnus,
      sessions: dansLaFenetre.map((s, i) => ({
        debut: iso(s.debut),
        fin: iso(s.fin),
        dureeMinutes: Math.round(s.dureeMinutes),
        socDebut: s.socDebut,
        socFin: s.socFin,
        energieKwhEstimee: s.energieKwh === null ? null : Math.round(s.energieKwh * 10) / 10,
        lieu: nommerEndroitSiConnu(positionPendant(s, positions), lieux),
        coutCad: prix[i].montant,
        qualitePrix: prix[i].qualite,
        explicationPrix: prix[i].explication,
      })),
    };
  }

  out.limites = [
    "Les endroits sont nommés si enregistrés, sinon les coordonnées sont arrondies à ~1 km.",
    "Les coûts mesurés et estimés sont séparés et ne doivent jamais être additionnés.",
  ];

  return assertNoSecretsOrPii(out, { allowGps: false });
}

export async function readCrossAppLeaseContext(bridge) {
  const [finSnap, finBailDoc, drvSnap, drvVehicleDoc] = await Promise.allSettled([
    bridge.readSnapshot("financeai"),
    bridge.readPeerDatabase("financeai", "meta/vehicleLease"),
    bridge.readSnapshot("driveai"),
    bridge.readPeerDatabase("driveai", "meta/vehicleDocs"),
  ]);

  const fSnap = finSnap.status === "fulfilled" ? finSnap.value : null;
  const fDoc = finBailDoc.status === "fulfilled" ? finBailDoc.value?.data ?? null : null;
  const dSnap = drvSnap.status === "fulfilled" ? drvSnap.value : null;
  const dDoc = drvVehicleDoc.status === "fulfilled" ? drvVehicleDoc.value?.data ?? null : null;

  return {
    financeai: fDoc || fSnap
      ? {
          available: true,
          monthlyVehicleSpendCad: fSnap?.monthlyVehicleSpendCad ?? fDoc?.mensualite ?? null,
          vehicleBudgetCad: fSnap?.vehicleBudgetCad ?? null,
          leaseBalanceCad: fDoc?.solde ?? null,
          annualRatePct: fDoc?.tauxAnnuelPourcent ?? null,
          updatedAt: fDoc?.updatedAt ?? fSnap?.updatedAt ?? null,
        }
      : { available: false },
    driveai: dDoc || dSnap
      ? {
          available: true,
          vehicleDocSignals: Array.isArray(dDoc?.docs)
            ? dDoc.docs
            : Array.isArray(dSnap?.vehicleDocSignals)
              ? dSnap.vehicleDocSignals
              : [],
          updatedAt: dDoc?.updatedAt ?? dSnap?.updatedAt ?? null,
        }
      : { available: false },
  };
}

async function execLeaseAndService(args, client, bridge, now) {
  const includeService = args?.includeServiceHistory !== false;
  const [termes, odo, entretiens, crossApp] = await Promise.all([
    lireBail(client),
    historiqueOdometre({ client }),
    includeService ? lireEntretiens({ client }) : Promise.resolve([]),
    readCrossAppLeaseContext(bridge),
  ]);

  let bailInfo;
  if (!termes) {
    bailInfo = { renseigne: false, resume: MESSAGE_BAIL_NON_RENSEIGNE };
  } else {
    const etat = calculerEtatBail({ bail: termes, historiqueOdometre: odo, maintenant: now });
    bailInfo = {
      renseigne: true,
      resume: resumerBail(etat),
      kilometrageActuel: etat.kilometrageActuel,
      mesureLe: iso(etat.kilometrageMesureLe),
      allocationTotale: etat.allocationTotale,
      debut: iso(etat.debutBail),
      fin: iso(etat.finBail),
      ...(libelleDepassementProjete(etat) !== null && {
        depassementProjeteKm: etat.depassementProjete,
        coutDepassementProjete: etat.coutDepassementProjete,
        devise: etat.devise,
        coutDepassement: libelleDepassementProjete(etat),
      }),
      limites: etat.limites,
    };
  }

  return assertNoSecretsOrPii(
    {
      bail: bailInfo,
      serviceHistory: includeService
        ? {
            count: entretiens.length,
            noteCompletude: noteCompletude(entretiens) ?? null,
            records: entretiens.map((e) => ({
              dedupeKey: e.dedupeKey,
              source: e.source,
              serviceDate: iso(e.serviceDate),
              odometerAtService: e.odometerAtService,
              odometerUnit: e.odometerUnit,
              serviceType: e.serviceType,
              tasks: e.tasks,
              totalCost: e.totalCost,
              currency: e.currency,
            })),
          }
        : null,
      crossApp,
    },
    { allowGps: false },
  );
}

async function execDiagnostics(client, now) {
  const [livraison, passages, toyotaSante, lignes, commandes] = await Promise.all([
    derniereLivraison(client),
    passagesRecents(24, client, now),
    lireSanteToyota(client),
    inventaireMesures(client),
    listCommandsLog(10, client),
  ]);
  const cadence = analyserCadence({ passages, maintenant: now });

  return assertNoSecretsOrPii(
    {
      sante: {
        derniereLivraisonWebhook: iso(livraison),
        poll: {
          gravite: graviteCadence(cadence),
          consequence: consequenceCadence(cadence),
          aucunHistorique: cadence.aucunHistorique,
        },
        toyota: toyotaSante,
      },
      inventaire: {
        totalMetriques: lignes.length,
        metriques: lignes
          .map((l) => ({
            metrique: l.metricType,
            libelle: libelle(l.metricType),
            source: l.source,
            signal: l.signalCode,
            nbMesures: l.nbMesures,
            nbValeurs: l.nbValeurs,
            premiere: l.premiere.toISOString(),
            derniere: l.derniere.toISOString(),
          }))
          .sort((a, b) => a.nbValeurs - b.nbValeurs || a.metrique.localeCompare(b.metrique)),
      },
      recentCommands: commandes.map((c) => ({
        id: c.id,
        commandType: c.commandType,
        status: c.status,
        issuedBy: c.issuedBy,
        issuedAt: iso(c.issuedAt),
        message: c.message,
      })),
    },
    { allowGps: false },
  );
}

async function execManageConfig(args, client) {
  const action = String(args?.action ?? "");
  if (action === "update_lease") {
    const parsed = SchemaBail.safeParse(args?.bail);
    if (!parsed.success) {
      throw new Error(`Bail invalide : ${parsed.error.issues[0]?.message ?? "schéma"}`);
    }
    assertNoSecretsOrPii(parsed.data, { allowGps: false });
    await ecrireConfig(CLE_BAIL, parsed.data, client);
    return { ok: true, message: "[CarAI] ÉCRIT. Termes du bail mis à jour.", bail: parsed.data };
  }

  if (action === "upsert_place") {
    const parsed = SchemaLieu.safeParse(args?.place);
    if (!parsed.success) {
      throw new Error(`Lieu invalide : ${parsed.error.issues[0]?.message ?? "schéma"}`);
    }
    assertNoSecretsOrPii(parsed.data, { allowGps: true });
    const existants = await lireLieux(client);
    const restants = existants.filter((l) => l.nom !== parsed.data.nom);
    const next = SchemaLieux.parse([...restants, parsed.data]);
    await ecrireLieux(next, client);
    return {
      ok: true,
      message: `[CarAI] ÉCRIT. Lieu « ${parsed.data.nom} » enregistré.`,
      count: next.length,
    };
  }

  if (action === "delete_place") {
    const placeName = String(args?.placeName ?? "").trim();
    if (!placeName) throw new Error("placeName est requis pour delete_place.");
    const existants = await lireLieux(client);
    const next = existants.filter((l) => l.nom !== placeName);
    if (next.length === existants.length) {
      return { ok: false, message: `Aucun lieu nommé « ${placeName} ».`, count: existants.length };
    }
    await ecrireLieux(next, client);
    return {
      ok: true,
      message: `[CarAI] ÉCRIT. Lieu « ${placeName} » supprimé.`,
      count: next.length,
    };
  }

  throw new Error(`Action config inconnue : ${action}`);
}

async function execManageCommand(args, toolCtx, opts, client, bridge) {
  const enabled = String(opts.mcpEnableCommands ?? "false").trim().toLowerCase() === "true";
  if (!enabled) {
    throw new Error("Commandes véhicule désactivées (MCP_ENABLE_COMMANDS !== 'true').");
  }
  if (!hasCommandScope(toolCtx, opts)) {
    throw new Error("Scope requis manquant : carai:command.");
  }

  const command = String(args?.command ?? "").trim();
  if (!COMMANDES_AUTORISEES.includes(command)) {
    throw new Error(`Commande inconnue : ${command}`);
  }

  let corps;
  let normalizedArgs = { command };
  if (command === "set_charge_limit") {
    const lim = normaliserLimiteCharge(Number(args?.limitPercent));
    if ("erreur" in lim) throw new Error(lim.erreur);
    corps = corpsCommande({ percent: lim.percent });
    normalizedArgs = { command, limitPercent: lim.percent };
  }

  const busClient =
    opts.busFirestore ??
    (typeof client.sibling === "function" ? client.sibling("ecosystem-bus") : bridge);
  const confirmToken = typeof args?.confirmToken === "string" ? args.confirmToken.trim() : "";

  if (!confirmToken || args?.dryRun === true) {
    const issued = await issueConfirmToken({
      busFirestore: busClient,
      action: "carai_manage_command",
      args: normalizedArgs,
      appId: "carai",
      ttlSeconds: CONFIRM_TTL_SEC,
      now: opts.now,
    });
    return {
      ok: true,
      requiresConfirmation: true,
      confirmToken: issued.confirmToken,
      ttlSeconds: issued.ttlSeconds,
      expiresAtIso: issued.expiresAtIso,
      preview: normalizedArgs,
      message:
        "Confirmation requise (120 s). Rappelle carai_manage_command avec confirmToken pour exécuter.",
    };
  }

  const verified = await verifyAndConsumeConfirmToken({
    busFirestore: busClient,
    confirmToken,
    action: "carai_manage_command",
    args: normalizedArgs,
    appId: "carai",
    now: opts.now,
  });
  if (!verified.ok) {
    throw new Error(`Confirmation refusée : ${verified.reason}`);
  }

  if (typeof opts.sendCommandImpl === "function") {
    const res = await opts.sendCommandImpl({ command, corps, client });
    return { ok: true, ...res, message: `[CarAI] ÉCRIT. ${res.message}` };
  }

  const vehicleId = await lireConfigTexte(CLE_SMARTCAR_VEHICLE, client);
  const contexte = await contexteSmartcar(() => lireConfigTexte(CLE_SMARTCAR_USER, client));
  if (!contexte || !vehicleId) {
    throw new Error("Véhicule non connecté à Smartcar.");
  }

  const resultat = await envoyerCommande({
    contexte,
    vehicleId,
    commande: command,
    corps,
    issuedBy: "mcp",
  });
  return {
    ok: resultat.statut === "success" || resultat.statut === "pending",
    message: `[CarAI] ÉCRIT. ${resultat.message}`,
    statut: resultat.statut,
    journalId: resultat.journalId,
  };
}

export function createCarAiMcpHandler(opts = {}) {
  return createMcpHandler({
    appId: "carai",
    appName: "CarAI",
    version: "2.0.0",
    tokenPrefix: "ca",
    defaultHost: "carai.hubperso.com",
    tools: CARAI_MCP_TOOLS,
    ...opts,
    async callTool(toolName, args, toolCtx) {
      const client = opts.firestore ?? getCarAiClient();
      const bridge = resolveBridge(opts, client);
      const now = new Date((opts.now ?? Date.now)());

      switch (toolName) {
        case "carai_overview":
          return execOverview(client, now);
        case "carai_activity":
          return execActivity(args, client, now);
        case "carai_lease_and_service":
          return execLeaseAndService(args, client, bridge, now);
        case "carai_diagnostics":
          return execDiagnostics(client, now);
        case "carai_manage_config":
          return execManageConfig(args, client);
        case "carai_manage_command":
          return execManageCommand(args, toolCtx, opts, client, bridge);
        default:
          return null;
      }
    },
  });
}
