// tests/lireBail.test.ts — sans bail en base, `lireBail()` rend null (aucun repli dans le code)
// et l'outil MCP `carai_lease_and_service` le dit au lieu de chiffrer (Firestore `carai`).

import { describe, expect, it, vi } from "vitest";
import { writeConfigEntry } from "@/lib/db/firestoreAdapter";
import { lireBail } from "@/lib/config";
import { MESSAGE_BAIL_NON_RENSEIGNE } from "@/lib/vehicle/lease";
import { createCarAiMcpHandler } from "../cloudrun/proxy/carai-mcp.mjs";
import { baseFirestoreTest } from "./aides/baseFirestore";

const fx = baseFirestoreTest();

const BAIL_FICTIF = {
  debut: "2027-03-02",
  dureeMois: 36,
  kilometrageAutorise: 36_000,
  coutParKmExcedentaire: null,
  devise: "CAD",
  kilometrageInitial: 30,
  tarifKwh: null,
};

describe("lireBail sans repli", () => {
  it("rend null quand rien n'est enregistré", async () => {
    expect(await lireBail(fx.client())).toBeNull();
  });

  it("rend null (et le dit dans les journaux) quand la valeur en base est hors schéma", async () => {
    const erreur = vi.spyOn(console, "error").mockImplementation(() => {});
    await fx.client().patch("config/bail", { key: "bail", value: { debut: 12 }, updatedAt: new Date().toISOString() }, { exists: false });
    expect(await lireBail(fx.client())).toBeNull();
    expect(erreur).toHaveBeenCalled();
    erreur.mockRestore();
  });

  it("rend les termes enregistrés, tels quels", async () => {
    await writeConfigEntry("bail", BAIL_FICTIF, { client: fx.client() });
    expect(await lireBail(fx.client())).toEqual(BAIL_FICTIF);
  });
});

describe("outil MCP carai_lease_and_service", () => {
  const appelMcp = async () => {
    const handler = createCarAiMcpHandler({
      firestore: fx.client(),
      mcpToken: "test-token",
    });
    const res = await handler(
      new Request("https://carai.example.test/api/mcp", {
        method: "POST",
        headers: {
          authorization: "Bearer test-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "carai_lease_and_service", arguments: {} },
        }),
      }),
    );
    const json = (await res.json()) as { result: { content: Array<{ text: string }> } };
    return JSON.parse(json.result.content[0]!.text) as {
      bail: { renseigne: boolean; resume: string; allocationTotale?: number };
    };
  };

  it("dit « bail non renseigné » sans bail en base, sans aucun chiffre", async () => {
    const r = await appelMcp();
    expect(r.bail.renseigne).toBe(false);
    expect(r.bail.resume).toBe(MESSAGE_BAIL_NON_RENSEIGNE);
  });

  it("chiffre normalement avec un bail en base", async () => {
    await writeConfigEntry("bail", BAIL_FICTIF, { client: fx.client() });
    const r = await appelMcp();
    expect(r.bail.renseigne).toBe(true);
    expect(r.bail.allocationTotale).toBe(36_000);
  });
});
