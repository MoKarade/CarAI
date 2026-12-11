// tests/mcpOauth.test.ts — OAuth 2.1 DCR + PKCE S256 + anti-replay du serveur MCP (`carai-proxy`).

import { describe, expect, it, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import { resetOauthTestState, verifyMcpToken } from "../cloudrun/proxy/mcp-core/index.mjs";
import { createCarAiProxyHandler } from "../cloudrun/proxy/server.mjs";
import { createMemoryCarAiClient } from "@/lib/db/firestoreAdapter";

const MCP_SECRET = "x".repeat(48);
const ISSUER = "https://carai.hubperso.com";
const REDIRECT = "https://oauth-redirect.googleusercontent.com/r/carai-test";

function pkce(verifieur = "verifieur-pkce-de-test-suffisamment-long-123456") {
  const challenge = createHash("sha256").update(verifieur, "utf8").digest().toString("base64url");
  return { verifieur, challenge };
}

function makeProxy(nowMs = 1_780_000_000_000) {
  const fs = createMemoryCarAiClient();
  const handler = createCarAiProxyHandler({
    env: { GOOGLE_CLOUD_PROJECT: "test-proj", MCP_TOKEN: MCP_SECRET },
    firestore: fs,
    busFirestore: fs.sibling("ecosystem-bus"),
    now: () => nowMs,
  });
  return { handler };
}

describe("OAuth 2.1 MCP (`carai-proxy` + `mcp-core`)", () => {
  beforeEach(() => {
    resetOauthTestState();
  });

  it("publie les métadonnées .well-known", async () => {
    const { handler } = makeProxy();
    const pr = await handler(new Request(`${ISSUER}/.well-known/oauth-protected-resource`));
    expect(pr.status).toBe(200);
    const prJson = (await pr.json()) as { resource: string; authorization_servers: string[] };
    expect(prJson.resource).toBe(`${ISSUER}/api/mcp`);

    const as = await handler(new Request(`${ISSUER}/.well-known/oauth-authorization-server`));
    expect(as.status).toBe(200);
    const asJson = (await as.json()) as { token_endpoint: string; code_challenge_methods_supported: string[] };
    expect(asJson.token_endpoint).toBe(`${ISSUER}/api/mcp/oauth/token`);
    expect(asJson.code_challenge_methods_supported).toContain("S256");
  });

  it("refuse /api/mcp sans jeton avec 401 + WWW-Authenticate", async () => {
    const { handler } = makeProxy();
    const res = await handler(
      new Request(`${ISSUER}/api/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      }),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata");
  });

  it("flux complet register → authorize (PKCE S256) → token → /api/mcp → refresh rotation anti-replay", async () => {
    const now = 1_780_000_000_000;
    const { handler } = makeProxy(now);
    const { verifieur, challenge } = pkce();

    const reg = await handler(
      new Request(`${ISSUER}/api/mcp/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: "Claude" }),
      }),
    );
    expect(reg.status).toBe(201);
    const client = (await reg.json()) as { client_id: string; client_secret: string };

    const authRes = await handler(
      new Request(`${ISSUER}/api/mcp/oauth/authorize`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: client.client_id,
          redirect_uri: REDIRECT,
          code_challenge: challenge,
          code_challenge_method: "S256",
          state: "st-1",
          cle: MCP_SECRET,
        }),
      }),
    );
    expect(authRes.status).toBe(302);
    const location = new URL(authRes.headers.get("location")!);
    const code = location.searchParams.get("code")!;
    expect(location.searchParams.get("state")).toBe("st-1");

    const tokRes = await handler(
      new Request(`${ISSUER}/api/mcp/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT,
          client_id: client.client_id,
          client_secret: client.client_secret,
          code_verifier: verifieur,
        }),
      }),
    );
    expect(tokRes.status).toBe(200);
    const tokens = (await tokRes.json()) as { access_token: string; refresh_token: string; token_type: string };
    expect(tokens.token_type).toBe("Bearer");
    expect(verifyMcpToken(MCP_SECRET, tokens.access_token, "access", now, { appId: "carai", tokenPrefix: "ca" })).not.toBeNull();

    // Appel MCP authentifié avec le jeton OAuth
    const mcpRes = await handler(
      new Request(`${ISSUER}/api/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokens.access_token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(mcpRes.status).toBe(200);

    // Rejouer le authorization_code échoue (anti-replay JTI via Firestore OCC / mémoire)
    const codeReplay = await handler(
      new Request(`${ISSUER}/api/mcp/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT,
          client_id: client.client_id,
          client_secret: client.client_secret,
          code_verifier: verifieur,
        }),
      }),
    );
    expect(codeReplay.status).toBe(400);

    // Rotation du refresh token : un nouvel access_token + refresh_token sont émis
    const ref1 = await handler(
      new Request(`${ISSUER}/api/mcp/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          client_id: client.client_id,
          client_secret: client.client_secret,
        }),
      }),
    );
    expect(ref1.status).toBe(200);
    const refBody = (await ref1.json()) as { access_token: string; refresh_token: string };
    expect(refBody.refresh_token).not.toBe(tokens.refresh_token);
  });

  it("refuse une clé d'accès invalide sur /authorize avec 401", async () => {
    const { handler } = makeProxy();
    const { challenge } = pkce();
    const authRes = await handler(
      new Request(`${ISSUER}/api/mcp/oauth/authorize`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: "c-1",
          redirect_uri: REDIRECT,
          code_challenge: challenge,
          code_challenge_method: "S256",
          cle: "mauvaise-cle",
        }),
      }),
    );
    expect(authRes.status).toBe(401);
  });

  it("refuse les redirect_uri non approuvés lors de l'enregistrement DCR", async () => {
    const { handler } = makeProxy();
    const reg = await handler(
      new Request(`${ISSUER}/api/mcp/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: ["https://evil.example/cb"] }),
      }),
    );
    expect(reg.status).toBe(400);
  });
});
