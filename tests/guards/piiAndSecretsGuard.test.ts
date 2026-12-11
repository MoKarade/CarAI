// tests/guards/piiAndSecretsGuard.test.ts — Vérifie l'absence de secrets (`AIzaSy...`, clés privées) et de PII dans CarAI + sorties MCP.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assertNoSecretsOrPii } from "../../cloudrun/proxy/mcp-core/index.mjs";

const AIZA_PATTERN = /AIzaSy[A-Za-z0-9_-]{33}/;
const PEM_PATTERN = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/;

function fichiersSuivis(): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" });
  return out
    .split("\0")
    .filter(Boolean)
    .filter((p) => existsSync(p))
    .filter((p) => !/\.(png|jpg|jpeg|webp|ico|glb|wasm|bin)$/i.test(p))
    .filter((p) => !p.includes("piiAndSecretsGuard.test.ts"));
}

describe("piiGuard & scan des secrets dans CarAI", () => {
  it("aucun fichier suivi ne contient de clé API Google (AIzaSy...) ni de clé privée PEM", () => {
    const fautifs: string[] = [];
    for (const chemin of fichiersSuivis()) {
      const contenu = readFileSync(chemin, "utf8");
      if (AIZA_PATTERN.test(contenu) || PEM_PATTERN.test(contenu)) {
        fautifs.push(chemin);
      }
    }
    expect(fautifs).toEqual([]);
  });

  it("assertNoSecretsOrPii bloque AIzaSy, clés PEM et coordonnées GPS précises (>=4 décimales)", () => {
    const fakeKey = "AIzaSy" + "A".repeat(33);
    expect(() => assertNoSecretsOrPii({ k: fakeKey }, { allowGps: false })).toThrow();
    expect(() => assertNoSecretsOrPii({ lat: 46.81234, lng: -71.20765 }, { allowGps: false })).toThrow();
    expect(() => assertNoSecretsOrPii({ lieu: "~46.81, -71.21", status: "ok" }, { allowGps: false })).not.toThrow();
  });
});
