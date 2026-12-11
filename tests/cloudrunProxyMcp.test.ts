// tests/cloudrunProxyMcp.test.ts — Intégration complète de `cloudrun/proxy/` :
//   • Les 6 outils MCP composites (carai_overview, carai_activity, carai_lease_and_service,
//     carai_diagnostics, carai_manage_config, carai_manage_command)
//   • Anonymisation GPS ~1 km hors lieux nommés
//   • Lecture croisée FinanceAI + DriveAI dans carai_lease_and_service
//   • Triple verrou de commande (MCP_ENABLE_COMMANDS=true + scope carai:command + confirmToken 120s)
//   • Routes HTTP webhooks Smartcar / OTP / crons

import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createCarAiMcpHandler } from "../cloudrun/proxy/carai-mcp.mjs";
import { createCarAiProxyHandler } from "../cloudrun/proxy/server.mjs";
import { signMcpToken } from "../cloudrun/proxy/mcp-core/index.mjs";
import {
  createMemoryCarAiClient,
  insertCommandLog,
  insertPollRun,
  insertServiceRecords,
  insertWebhookDelivery,
  writeConfigEntry,
} from "@/lib/db/firestoreAdapter";
import { semerSnapshots } from "./aides/baseFirestore";

const MCP_SECRET = "s".repeat(48);
const NOW_MS = new Date("2026-10-15T14:00:00.000Z").getTime();

function createCrossDbClients() {
  const carai = createMemoryCarAiClient("proj-test", "carai");
  const dbs = new Map<string, ReturnType<typeof createMemoryCarAiClient>>([
    ["carai", carai],
    ["financeai", createMemoryCarAiClient("proj-test", "financeai")],
    ["driveai", createMemoryCarAiClient("proj-test", "driveai")],
    ["ecosystem-bus", createMemoryCarAiClient("proj-test", "ecosystem-bus")],
  ]);
  const wrap = (dbId: string): ReturnType<typeof createMemoryCarAiClient> => {
    const base = dbs.get(dbId) ?? createMemoryCarAiClient("proj-test", dbId);
    dbs.set(dbId, base);
    return {
      ...base,
      sibling(otherDbId: string) {
        return wrap(otherDbId);
      },
    };
  };
  return {
    carai: wrap("carai"),
    financeai: wrap("financeai"),
    driveai: wrap("driveai"),
    bus: wrap("ecosystem-bus"),
  };
}

async function callMcpTool(
  handler: (req: Request) => Promise<Response>,
  name: string,
  args: Record<string, unknown> = {},
  token = MCP_SECRET,
) {
  const res = await handler(
    new Request("https://carai.example.test/api/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  const raw = (await res.json()) as {
    result?: { isError?: boolean; content: Array<{ text: string }> };
  };
  let data: Record<string, unknown> | null = null;
  const text = raw.result?.content?.[0]?.text ?? "";
  if (text.startsWith("{")) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = null;
    }
  }
  return {
    status: res.status,
    isError: Boolean(raw.result?.isError),
    text,
    data,
  };
}

describe("Cloud Run Proxy & 6 outils MCP CarAI", () => {
  it("carai_overview + carai_activity anonymisent les coordonnées hors lieux nommés (~1 km)", async () => {
    const clients = createCrossDbClients();
    await writeConfigEntry(
      "lieux",
      { items: [{ nom: "Maison", lat: 46.81, lng: -71.21, rayonM: 120, mode: "kwh", tarif: 0.08 }] },
      { client: clients.carai },
    );
    await semerSnapshots(
      [
        {
          recordedAt: new Date("2026-10-15T10:00:00Z"),
          source: "smartcar",
          metricType: "odometer",
          signalCode: "odometer-traveleddistance",
          signalStatus: "SUCCESS",
          valueNumeric: 4200,
          unit: "km",
        },
        {
          recordedAt: new Date("2026-10-15T11:00:00Z"),
          source: "smartcar",
          metricType: "battery_soc",
          signalCode: "tractionbattery-stateofcharge",
          signalStatus: "SUCCESS",
          valueNumeric: 78,
          unit: "%",
        },
        {
          recordedAt: new Date("2026-10-15T11:30:00Z"),
          source: "smartcar",
          metricType: "location",
          signalCode: "location-preciselocation",
          signalStatus: "SUCCESS",
          valueJson: { latitude: 46.91234, longitude: -71.34567 },
          locationType: "last_parked",
        },
        {
          recordedAt: new Date("2026-10-15T12:30:00Z"),
          source: "smartcar",
          metricType: "location",
          signalCode: "location-preciselocation",
          signalStatus: "SUCCESS",
          valueJson: { latitude: 46.8101, longitude: -71.2101 },
          locationType: "last_parked",
        },
        {
          recordedAt: new Date("2026-10-15T13:00:00Z"),
          source: "smartcar",
          metricType: "odometer",
          signalCode: "odometer-traveleddistance",
          signalStatus: "SUCCESS",
          valueNumeric: 4220,
          unit: "km",
        },
      ],
      clients.carai,
    );

    const handler = createCarAiMcpHandler({
      firestore: clients.carai,
      busFirestore: clients.bus,
      mcpToken: MCP_SECRET,
      now: () => NOW_MS,
    });

    const ov = await callMcpTool(handler, "carai_overview");
    expect(ov.isError).toBe(false);
    expect(ov.text).not.toContain("46.9123");
    expect(ov.text).not.toContain("-71.3456");
    expect(ov.text).toContain("position (non communiquée)");

    const act = await callMcpTool(handler, "carai_activity", { periode: "7j" });
    expect(act.isError).toBe(false);
    expect(act.text).toContain("~46.91, -71.35");
    expect(act.text).toContain("Maison");
    expect(act.text).not.toContain("46.91234");
  });

  it("carai_lease_and_service lit en croisé databases/financeai + databases/driveai", async () => {
    const clients = createCrossDbClients();
    await writeConfigEntry(
      "bail",
      {
        debut: "2026-03-01",
        dureeMois: 36,
        kilometrageAutorise: 48_000,
        coutParKmExcedentaire: 0.15,
        devise: "CAD",
        tarifKwh: 0.08,
      },
      { client: clients.carai },
    );
    await insertServiceRecords(
      [
        {
          source: "smartcar",
          serviceDate: new Date("2026-09-10T00:00:00Z"),
          odometerAtService: 3500,
          odometerUnit: "km",
          tasks: ["Inspection"],
          serviceType: "dealership",
          totalCost: null,
          currency: "CAD",
          raw: null,
          dedupeKey: "srv-1",
        },
      ],
      clients.carai,
    );
    await clients.financeai.patch(
      "meta/vehicleLease",
      {
        solde: 21500,
        mensualite: 540,
        tauxAnnuelPourcent: 4.9,
        updatedAt: "2026-10-15T12:00:00Z",
      },
      { exists: false },
    );
    await clients.bus.patch(
      "snapshots/financeai",
      {
        monthlyVehicleSpendCad: 540,
        vehicleBudgetCad: 600,
        updatedAt: "2026-10-15T12:00:00Z",
      },
      { exists: false },
    );
    await clients.driveai.patch(
      "meta/vehicleDocs",
      {
        docs: ["Assurance 2026"],
        updatedAt: "2026-10-15T12:00:00Z",
      },
      { exists: false },
    );

    const handler = createCarAiMcpHandler({
      firestore: clients.carai,
      busFirestore: clients.bus,
      mcpToken: MCP_SECRET,
      now: () => NOW_MS,
    });

    const res = await callMcpTool(handler, "carai_lease_and_service");
    expect(res.isError).toBe(false);
    const sc = res.data as {
      bail: { renseigne: boolean };
      crossApp: {
        financeai: { available: boolean; leaseBalanceCad: number };
        driveai: { available: boolean; vehicleDocSignals: string[] };
      };
      serviceHistory: { count: number; records: Array<{ dedupeKey: string }> };
    };
    expect(sc.bail.renseigne).toBe(true);
    expect(sc.crossApp.financeai.available).toBe(true);
    expect(sc.crossApp.financeai.leaseBalanceCad).toBe(21500);
    expect(sc.crossApp.driveai.available).toBe(true);
    expect(sc.crossApp.driveai.vehicleDocSignals).toEqual(["Assurance 2026"]);
    expect(sc.serviceHistory.count).toBe(1);
  });

  it("carai_diagnostics expose la santé signaux, livraisons et cadence poll", async () => {
    const clients = createCrossDbClients();
    await insertWebhookDelivery(
      { eventId: "wh-1", eventType: "VEHICLE_STATE", receivedAt: new Date(NOW_MS - 600_000), snapshotsWritten: 5, raw: {} },
      clients.carai,
    );
    await insertPollRun({ ranAt: new Date(NOW_MS - 300_000), ok: true, recus: 10, ecrits: 2 }, clients.carai);

    const handler = createCarAiMcpHandler({
      firestore: clients.carai,
      busFirestore: clients.bus,
      mcpToken: MCP_SECRET,
      now: () => NOW_MS,
    });
    const res = await callMcpTool(handler, "carai_diagnostics");
    expect(res.isError).toBe(false);
    const sc = res.data as { sante: { derniereLivraisonWebhook: string; poll: { aucunHistorique: boolean } } };
    expect(sc.sante.derniereLivraisonWebhook).toBeTruthy();
    expect(sc.sante.poll.aucunHistorique).toBe(false);
  });

  it("carai_manage_config préfixe [CarAI] ÉCRIT. et gère lieux/bail en base", async () => {
    const clients = createCrossDbClients();
    const handler = createCarAiMcpHandler({
      firestore: clients.carai,
      busFirestore: clients.bus,
      mcpToken: MCP_SECRET,
      now: () => NOW_MS,
    });

    const add = await callMcpTool(handler, "carai_manage_config", {
      action: "upsert_place",
      place: { nom: "Travail", lat: 46.82, lng: -71.22, rayonM: 120, mode: "kwh", tarif: 0.12 },
    });
    expect(add.isError).toBe(false);
    expect((add.data as { message: string }).message).toMatch(/^\[CarAI\] ÉCRIT\./);

    const remove = await callMcpTool(handler, "carai_manage_config", {
      action: "delete_place",
      placeName: "Travail",
    });
    expect(remove.isError).toBe(false);
    expect((remove.data as { message: string }).message).toMatch(/^\[CarAI\] ÉCRIT\./);
  });

  it("carai_manage_command exige MCP_ENABLE_COMMANDS=true + scope carai:command + confirmToken 120s non rejouable", async () => {
    const clients = createCrossDbClients();
    await writeConfigEntry("smartcar.userId", "sc-user-1", { client: clients.carai });
    await writeConfigEntry("smartcar.vehicleId", "sc-veh-1", { client: clients.carai });

    let nowMs = NOW_MS;
    const sent: string[] = [];
    const handler = createCarAiMcpHandler({
      firestore: clients.carai,
      busFirestore: clients.bus,
      mcpToken: MCP_SECRET,
      mcpEnableCommands: "true",
      now: () => nowMs,
      sendCommandImpl: async ({ command }: { command: string }) => {
        sent.push(command);
        await insertCommandLog({ commandType: command, source: "smartcar", status: "success", issuedBy: "mcp" }, clients.carai);
        return { statut: "success", message: `OK ${command}` };
      },
    });

    const tokenSansScope = signMcpToken(
      MCP_SECRET,
      { t: "access", cid: "c1", scopes: ["carai:read"], exp: nowMs + 3600_000, jti: "jti-1" },
      { appId: "carai", tokenPrefix: "ca" },
    );
    const sansScope = await callMcpTool(handler, "carai_manage_command", { command: "lock" }, tokenSansScope);
    expect(sansScope.isError).toBe(true);
    expect(sansScope.text).toContain("carai:command");

    const tokenCmd = signMcpToken(
      MCP_SECRET,
      { t: "access", cid: "c1", scopes: ["carai:command"], exp: nowMs + 3600_000, jti: "jti-2" },
      { appId: "carai", tokenPrefix: "ca" },
    );
    const step1 = await callMcpTool(handler, "carai_manage_command", { command: "lock" }, tokenCmd);
    expect(step1.isError).toBe(false);
    const confirmToken = (step1.data as { confirmToken: string }).confirmToken;
    expect(confirmToken).toBeTruthy();
    expect(sent).toEqual([]);

    const mismatch = await callMcpTool(
      handler,
      "carai_manage_command",
      { command: "unlock", confirmToken },
      tokenCmd,
    );
    expect(mismatch.isError).toBe(true);

    const step2 = await callMcpTool(
      handler,
      "carai_manage_command",
      { command: "lock", confirmToken },
      tokenCmd,
    );
    expect(step2.isError).toBe(false);
    expect((step2.data as { message: string }).message).toMatch(/^\[CarAI\] ÉCRIT\./);
    expect(sent).toEqual(["lock"]);

    const replay = await callMcpTool(
      handler,
      "carai_manage_command",
      { command: "lock", confirmToken },
      tokenCmd,
    );
    expect(replay.isError).toBe(true);
    expect(sent).toEqual(["lock"]);

    const stepExp = await callMcpTool(handler, "carai_manage_command", { command: "lock" }, tokenCmd);
    const expToken = (stepExp.data as { confirmToken: string }).confirmToken;
    nowMs += 121_000;
    const expired = await callMcpTool(
      handler,
      "carai_manage_command",
      { command: "lock", confirmToken: expToken },
      tokenCmd,
    );
    expect(expired.isError).toBe(true);
  });

  it("webhook Smartcar HMAC + challenge VERIFY et endpoints cron protégés", async () => {
    const clients = createCrossDbClients();
    const mgmtToken = "mgmt-secret-1234";
    const cronSecret = "cron-secret-5678";
    const handler = createCarAiProxyHandler({
      env: {
        GOOGLE_CLOUD_PROJECT: "test-proj",
        SMARTCAR_MANAGEMENT_TOKEN: mgmtToken,
        CRON_SECRET: cronSecret,
      },
      firestore: clients.carai,
      busFirestore: clients.bus,
    });

    const payloadVerify = JSON.stringify({
      eventType: "VERIFY",
      data: { challenge: "challenge_abc123" },
    });
    const sigVerify = createHmac("sha256", mgmtToken).update(payloadVerify).digest("hex");
    const verifyRes = await handler(
      new Request("https://carai.example.test/api/webhooks/smartcar", {
        method: "POST",
        headers: { "sc-signature": sigVerify, "content-type": "application/json" },
        body: payloadVerify,
      }),
    );
    expect(verifyRes.status).toBe(200);
    const verifyJson = (await verifyRes.json()) as { challenge: string };
    expect(verifyJson.challenge).toBe(createHmac("sha256", mgmtToken).update("challenge_abc123").digest("hex"));

    const unauthCron = await handler(new Request("https://carai.example.test/api/cron/toyota-poll"));
    expect(unauthCron.status).toBe(401);

    const authCron = await handler(
      new Request("https://carai.example.test/api/cron/toyota-poll", {
        headers: { authorization: `Bearer ${cronSecret}` },
      }),
    );
    expect(authCron.status).toBe(200);
  });
});
