// tests/secretPartage.test.ts — garde des routes cron et OTP dans cloudrun/proxy/server.mjs.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { secretValide } from "@/lib/secretPartage";

describe("secretValide", () => {
  it("accepte le bon secret", () => {
    expect(secretValide("s3cret", "s3cret")).toBe(true);
  });

  it("refuse un mauvais secret, y compris de longueur différente", () => {
    expect(secretValide("autre", "s3cret")).toBe(false);
    expect(secretValide("s3cret-et-plus", "s3cret")).toBe(false);
    expect(secretValide("s3", "s3cret")).toBe(false);
  });

  it("refuse l'absence de secret et le secret vide", () => {
    expect(secretValide(null, "s3cret")).toBe(false);
    expect(secretValide("", "s3cret")).toBe(false);
  });
});

describe("garde des routes cron et OTP dans cloudrun/proxy/server.mjs", () => {
  const source = readFileSync("cloudrun/proxy/server.mjs", "utf8");

  it("secretValide n'est défini qu'une fois, dans lib/secretPartage.ts et utilisé via engines.bundle.mjs", () => {
    expect(source).not.toMatch(/function\s+secretValide/);
    expect(source).toContain("secretValide,");
  });

  it("les routes cron et OTP gardent 503 (désactivé) et 401 (refusé)", () => {
    expect(source).toContain("/api/cron/smartcar-poll");
    expect(source).toContain("/api/cron/toyota-poll");
    expect(source).toContain("/api/webhooks/toyota-otp");
    expect(source).toMatch(/503/);
    expect(source).toMatch(/401/);
  });
});
