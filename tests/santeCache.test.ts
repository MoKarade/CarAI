// tests/santeCache.test.ts — le verdict de /api/sante est gardé 45 s en mémoire.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { creerCacheSante, DUREE_CACHE_SANTE_MS } from "../lib/sante";
import { createCarAiProxyHandler } from "../cloudrun/proxy/server.mjs";

describe("creerCacheSante — au plus une sonde par fenêtre", () => {
  it("la fenêtre vaut 45 s", () => {
    expect(DUREE_CACHE_SANTE_MS).toBe(45_000);
  });

  it("réutilise le verdict pendant la fenêtre, re-sonde après", async () => {
    let t = 1_000_000;
    const sonde = vi.fn(async () => true);
    const sante = creerCacheSante(sonde, 45_000, () => t);

    expect(await sante()).toBe(true);
    t += 44_999;
    expect(await sante()).toBe(true);
    expect(sonde).toHaveBeenCalledTimes(1);

    t += 1;
    expect(await sante()).toBe(true);
    expect(sonde).toHaveBeenCalledTimes(2);
  });

  it("mémorise aussi un verdict « pas ok »", async () => {
    let t = 0;
    const sonde = vi.fn(async () => false);
    const sante = creerCacheSante(sonde, 45_000, () => t);

    expect(await sante()).toBe(false);
    t += 10_000;
    expect(await sante()).toBe(false);
    expect(sonde).toHaveBeenCalledTimes(1);
  });

  it("des appels simultanés partagent UNE seule sonde", async () => {
    let liberer: (v: boolean) => void = () => {};
    const sonde = vi.fn(() => new Promise<boolean>((r) => (liberer = r)));
    const sante = creerCacheSante(sonde, 45_000, () => 0);

    const a = sante();
    const b = sante();
    liberer(true);
    expect(await Promise.all([a, b])).toEqual([true, true]);
    expect(sonde).toHaveBeenCalledTimes(1);
  });

  it("une sonde qui lève vaut « pas ok » et n'est pas re-tentée dans la fenêtre", async () => {
    const sonde = vi.fn(async () => {
      throw new Error("inattendu");
    });
    const sante = creerCacheSante(sonde, 45_000, () => 0);

    expect(await sante()).toBe(false);
    expect(await sante()).toBe(false);
    expect(sonde).toHaveBeenCalledTimes(1);
  });
});

describe("GET /api/sante — Firestore touché au plus une fois par fenêtre", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-29T23:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("10 appels en rafale : une seule lecture Firestore", async () => {
    let lectures = 0;
    const fakeFirestore = {
      get: async () => {
        lectures += 1;
        return null;
      },
      sibling: () => fakeFirestore,
    };
    const handler = createCarAiProxyHandler({
      env: { GOOGLE_CLOUD_PROJECT: "test-proj" },
      firestore: fakeFirestore,
    });

    for (let i = 0; i < 10; i++) {
      const res = await handler(new Request("https://carai.example.test/api/sante"));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, service: "carai-proxy", dbId: "carai" });
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    expect(lectures).toBe(1);
  });

  it("re-sonde la base une fois la fenêtre de 45 s écoulée", async () => {
    let lectures = 0;
    const fakeFirestore = {
      get: async () => {
        lectures += 1;
        return null;
      },
      sibling: () => fakeFirestore,
    };
    const handler = createCarAiProxyHandler({
      env: { GOOGLE_CLOUD_PROJECT: "test-proj" },
      firestore: fakeFirestore,
    });

    await handler(new Request("https://carai.example.test/api/sante"));
    vi.advanceTimersByTime(45_000);
    await handler(new Request("https://carai.example.test/api/sante"));
    expect(lectures).toBe(2);
  });

  it("base injoignable : 503 mémorisé sans re-frapper Firestore dans la fenêtre", async () => {
    let lectures = 0;
    const fakeFirestore = {
      get: async () => {
        lectures += 1;
        throw new Error("base injoignable");
      },
      sibling: () => fakeFirestore,
    };
    const handler = createCarAiProxyHandler({
      env: { GOOGLE_CLOUD_PROJECT: "test-proj" },
      firestore: fakeFirestore,
    });

    for (let i = 0; i < 5; i++) {
      const res = await handler(new Request("https://carai.example.test/api/sante"));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ ok: false, service: "carai-proxy", dbId: "carai" });
    }
    expect(lectures).toBe(1);
  });
});
