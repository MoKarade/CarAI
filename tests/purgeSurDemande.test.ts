// tests/purgeSurDemande.test.ts — CarAI#202 : l'inventaire de purge ne se charge que sur clic.
//
// Avant : chaque ouverture de Réglages lançait `inventaireSimulees()`, qui parcourt toutes les
// positions, tous les odomètres et toutes les pressions — une lecture de la base pour une
// section que Marc n'ouvre presque jamais, alors que la limite mensuelle de transfert Neon a
// été dépassée. Après : un bouton déclenche la lecture ; rien n'est lu au rendu.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  chargerInventairePurgeApi: vi.fn(),
  purgerMesuresApi: vi.fn(),
}));

vi.mock("@/src/services/caraiClient", () => ({
  chargerInventairePurgeApi: mocks.chargerInventairePurgeApi,
  purgerMesuresApi: mocks.purgerMesuresApi,
}));

import { PurgeSimulee } from "@/src/components/panels/PurgeSimulee";

describe("Réglages ne lit plus l'inventaire de purge à l'ouverture", () => {
  const page = readFileSync("src/pages/ReglagesPage.tsx", "utf8");

  it("la page n'importe ni n'appelle `inventaireSimulees`", () => {
    expect(page).not.toMatch(/inventaireSimulees/);
    expect(page).not.toMatch(/\bInventairePurge\b/);
  });

  it("la section reste affichée, sans donnée passée en propriété", () => {
    expect(page).toMatch(/<PurgeSimulee\s*\/>/);
    expect(page).toContain("Purge du véhicule de test");
  });
});

describe("PurgeSimulee — rien n'est lu avant le clic", () => {
  beforeEach(() => {
    mocks.chargerInventairePurgeApi.mockReset();
    mocks.purgerMesuresApi.mockReset();
  });

  it("le rendu montre un bouton et n'appelle AUCUNE action", () => {
    const html = renderToStaticMarkup(createElement(PurgeSimulee));
    expect(html).toContain("Chercher les mesures impossibles");
    expect(html).toContain("ne se lance que sur");
    expect(mocks.chargerInventairePurgeApi).not.toHaveBeenCalled();
    expect(mocks.purgerMesuresApi).not.toHaveBeenCalled();
  });

  it("le rendu ne dit pas « rien à purger » : il n'a rien cherché", () => {
    const html = renderToStaticMarkup(createElement(PurgeSimulee));
    expect(html).not.toContain("Aucune mesure impossible");
    expect(html).not.toContain("Supprimer ces");
  });

  it("la lecture ne part que d'un geste : jamais d'effet au montage", () => {
    const source = readFileSync("src/components/panels/PurgeSimulee.tsx", "utf8");
    expect(source).not.toMatch(/useEffect/);
    expect(source.match(/chargerInventairePurgeApi\(/g)).toHaveLength(1);
    expect(source).toMatch(/onClick=\{charger\}/);
  });

  it("un échec de lecture se DIT, et ne ressemble jamais à une base propre", () => {
    const source = readFileSync("src/components/panels/PurgeSimulee.tsx", "utf8");
    expect(source).toContain("MESSAGE_ECHEC_INVENTAIRE");
    expect(source).not.toContain("err.message");
    expect(source).toMatch(/catch\s*\{[^}]*setEchec\(true\)/s);
  });
});

describe("endpoints de purge — authentifiés côté proxy", () => {
  it("protège /api/purge-simulated par requireOwnerAuth", () => {
    const server = readFileSync("cloudrun/proxy/server.mjs", "utf8");
    expect(server).toContain("/api/purge-simulated");
    expect(server).toContain("requireOwnerAuth");
  });
});
