// tests/mcp.test.ts — le connecteur MCP dans cloudrun/proxy/ (6 outils composites + vie privée GPS + auth).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createCarAiMcpHandler,
  nommerEndroit,
  nommerEndroitSiConnu,
} from "../cloudrun/proxy/carai-mcp.mjs";
import { createCarAiProxyHandler } from "../cloudrun/proxy/server.mjs";
import { createMemoryCarAiClient } from "@/lib/db/firestoreAdapter";
import { sansCommentairesJsx } from "./aides/controles";

const MCP_URL = "https://carai.example.test/api/mcp";

async function appelerMcp(body: unknown, headers: Record<string, string> = {}) {
  const handler = createCarAiMcpHandler({
    firestore: createMemoryCarAiClient(),
    mcpToken: "token-mcp-test",
  });
  return handler(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        authorization: "Bearer token-mcp-test",
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );
}

describe("CATALOGUE — les 6 outils composites CarAI", () => {
  it("tools/list expose exactement les 6 outils attendus avec descriptions et schémas", async () => {
    const res = await appelerMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const json = (await res.json()) as { result: { tools: Array<{ name: string; description: string; inputSchema: { type: string } }> } };
    const noms = json.result.tools.map((t) => t.name).sort();
    expect(noms).toEqual([
      "carai_activity",
      "carai_diagnostics",
      "carai_lease_and_service",
      "carai_manage_command",
      "carai_manage_config",
      "carai_overview",
    ]);
    for (const t of json.result.tools) {
      expect(t.description.length).toBeGreaterThan(25);
      expect(t.inputSchema.type).toBe("object");
    }
  });

  it("carai_manage_command exige la triple garde (env + scope + confirmToken)", async () => {
    const source = readFileSync("cloudrun/proxy/carai-mcp.mjs", "utf8");
    expect(source).toContain("MCP_ENABLE_COMMANDS");
    expect(source).toContain("carai:command");
    expect(source).toContain("verifyAndConsumeConfirmToken");
  });
});

describe("VIE PRIVÉE — la position exacte ne part pas vers un service tiers", () => {
  const LIEUX = [
    { nom: "Maison", lat: 48.2, lng: -78.0, rayonM: 150, mode: "kwh" as const, tarif: 0.1 },
  ];

  it("nomme un lieu connu plutôt que de donner ses coordonnées", () => {
    expect(nommerEndroit({ lat: 48.2001, lng: -78.0001 }, LIEUX)).toBe("Maison");
  });

  it("arrondit un lieu INCONNU à ~1 km — assez pour raisonner, pas pour trouver une porte", () => {
    const rendu = nommerEndroit({ lat: 48.34567, lng: -77.76543 }, LIEUX);
    expect(rendu).toBe("~48.35, -77.77");
    expect(rendu).not.toContain("48.3456");
    expect(rendu).not.toContain("-77.765");
  });
});

describe("le protocole JSON-RPC MCP 2025-11-25", () => {
  it("initialize annonce la version et les capacités", async () => {
    const res = await appelerMcp({ jsonrpc: "2.0", id: 1, method: "initialize" });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { result: { protocolVersion: string; capabilities: Record<string, unknown> } };
    expect(json.result.protocolVersion).toBeTypeOf("string");
    expect(json.result.capabilities).toHaveProperty("tools");
  });

  it("un outil inconnu est refusé", async () => {
    const res = await appelerMcp({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "verrouiller_la_voiture" },
    });
    const json = (await res.json()) as { result?: { isError?: boolean }; error?: unknown };
    expect(Boolean(json.error) || Boolean(json.result?.isError)).toBe(true);
  });
});

describe("authentification et rewrites OAuth / MCP dans cloudrun/proxy/server.mjs", () => {
  it("le jeton ne passe JAMAIS par l'URL", () => {
    const source = readFileSync("cloudrun/proxy/server.mjs", "utf8");
    expect(source).not.toMatch(/searchParams\.get\(["']jeton["']\)/);
  });

  it("GET /api/mcp répond 405 sans divulguer MCP_TOKEN", async () => {
    const handler = createCarAiProxyHandler({
      env: { GOOGLE_CLOUD_PROJECT: "test", MCP_TOKEN: "un-jeton-secret-qui-ne-doit-pas-fuiter" },
      firestore: createMemoryCarAiClient(),
    });
    const res = await handler(new Request("https://carai.example.test/api/mcp"));
    expect(res.status).toBe(405);
    const body = await res.text();
    expect(body).not.toContain("un-jeton-secret-qui-ne-doit-pas-fuiter");
  });
});

describe("une position ABSENTE n'est pas un endroit", () => {
  const LIEUX = [
    { nom: "Maison", lat: 46.8, lng: -71.2, rayonM: 100, mode: "kwh" as const, tarif: 0.06 },
  ];

  it("rend null quand aucune position n'encadre la session", () => {
    expect(nommerEndroitSiConnu(null, LIEUX)).toBeNull();
  });

  it("rend bien le nom quand la position est connue", () => {
    expect(nommerEndroitSiConnu({ lat: 46.8, lng: -71.2 }, LIEUX)).toBe("Maison");
  });

  it("le module MCP ne fabrique plus aucune position de repli (lat: 0, lng: 0)", () => {
    const source = sansCommentairesJsx(readFileSync("cloudrun/proxy/carai-mcp.mjs", "utf8"));
    expect(source).toContain("nommerEndroitSiConnu");
    expect(source).not.toMatch(/lat:\s*0\s*,\s*lng:\s*0/);
  });
});
