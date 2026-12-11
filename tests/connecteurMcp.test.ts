// tests/connecteurMcp.test.ts — le générateur de jeton ne doit jamais devenir un canal.
//
// L'écran Réglages propose un jeton MCP pour que Marc n'ait pas à lancer une commande.
// Sa PROPRIÉTÉ de sécurité tient en une phrase : le jeton est tiré dans le navigateur et
// n'en sort pas. C'est exactement le genre d'invariant qu'une session ultérieure casse
// sans y penser — « tant qu'à faire, enregistrons-le pour l'afficher plus tard » — et rien
// dans le typecheck ni dans le rendu ne s'en apercevrait.
//
// Ces tests lisent la SOURCE. C'est assumé : ce qu'on vérifie n'est pas un résultat de
// calcul, c'est l'ABSENCE d'un chemin de fuite. Un test de rendu ne prouverait pas
// l'absence, il prouverait juste que le cas testé ne fuit pas.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const racine = process.cwd();
const composant = readFileSync(join(racine, "src/components/panels/ConnecteurMcp.tsx"), "utf8");
const page = readFileSync(join(racine, "src/pages/ReglagesPage.tsx"), "utf8");

describe("connecteur MCP OAuth 2.1", () => {
  const oauth = readFileSync(join(racine, "cloudrun/proxy/mcp-core/oauth-mcp-core.mjs"), "utf8");

  it("s'appuie sur OAuth 2.1 + PKCE côté proxy sans jeton tiré ni stocké en clair dans le SPA", () => {
    expect(oauth).toContain("code_challenge");
    expect(oauth).toContain("consumeJtiAtomically");
    expect(composant).toContain("${origine}/api/mcp");
    expect(composant).not.toMatch(/Math\.random|MCP_SIGNING_KEY|MCP_ACCESS_KEY/);
  });

  it("n'envoie aucun jeton en clair et ne persiste rien dans le navigateur", () => {
    for (const fuite of ["fetch(", "localStorage", "sessionStorage", "document.cookie"]) {
      expect(composant, `le connecteur ne doit pas passer par ${fuite}`).not.toContain(fuite);
    }
    expect(composant).toContain("useState");
  });
});

describe("page Réglages", () => {
  it("ne lit ni n'expose aucune clé secrète MCP", () => {
    for (const cle of ["MCP_SIGNING_KEY", "MCP_ACCESS_KEY", "MCP_TOKEN"]) {
      expect(page, `${cle} n'a rien à faire dans la page`).not.toContain(cle);
    }
  });

  it("dérive l'origine du navigateur au lieu de coder une URL en dur dans ConnecteurMcp", () => {
    expect(page).toContain("window.location.origin");
    expect(page).toMatch(/const origine = /);
  });
});
