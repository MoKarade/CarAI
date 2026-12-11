// tests/sante.test.ts — GET /api/sante : santé publique de carai-proxy.

import { describe, it, expect } from "vitest";
import { createCarAiProxyHandler } from "../cloudrun/proxy/server.mjs";
import { commitServi } from "../lib/sante";

function appelerSante(env: Record<string, string | undefined> = {}) {
  const handler = createCarAiProxyHandler({ env });
  return handler(new Request("https://carai.example.test/api/sante"));
}

describe("GET /api/sante", () => {
  it('503 { ok: false, cause: "base" } si la base Firestore CarAI n’est pas configurée', async () => {
    const res = await appelerSante({});
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, cause: "base", service: "carai-proxy" });
  });

  it("ne renvoie ni donnée du véhicule ni secret", async () => {
    const corps = await (await appelerSante({})).text();
    expect(corps).not.toMatch(/DATABASE_URL|SMARTCAR_CLIENT_SECRET|MCP_SIGNING_KEY/i);
  });

  it("Cache-Control: no-store", async () => {
    const res = await appelerSante({});
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("le commit servi (COMMIT_SHA)", () => {
  const SHA = "9a1635f4acaafe0cd58d4d82a90d2d893ca324e2";

  it("valide : un SHA hexadécimal donne ses 7 premiers caractères, en minuscules", () => {
    expect(commitServi(SHA)).toBe("9a1635f");
    expect(commitServi(SHA.toUpperCase())).toBe("9a1635f");
    expect(commitServi("9a1635f")).toBe("9a1635f");
  });

  it("rejeté : absent, vide, trop court ou non hexadécimal → pas de champ, rien d'inventé", () => {
    for (const mauvais of [undefined, "", "9a1635", "zzzzzzzzzz", "9a1635f; drop table", " 9a1635f"]) {
      expect(commitServi(mauvais)).toBeUndefined();
    }
  });

  it("la réponse porte le commit quand COMMIT_SHA est posée", async () => {
    const res = await appelerSante({ COMMIT_SHA: SHA });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      cause: "base",
      service: "carai-proxy",
      commit: "9a1635f",
    });
  });

  it("la réponse n'a pas le champ commit quand la variable est absente ou invalide", async () => {
    for (const valeur of [undefined, "pas-un-sha"]) {
      const res = await appelerSante({ COMMIT_SHA: valeur });
      expect(await res.json()).toEqual({ ok: false, cause: "base", service: "carai-proxy" });
    }
  });
});
