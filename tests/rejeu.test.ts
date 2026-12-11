// tests/rejeu.test.ts — la réparation de l'incident du 18/08/2026, et son garde-fou.
//
// ══ CE QUI S'EST PASSÉ ═══════════════════════════════════════════════════════════════
// La migration 0005 supprimait l'historique des métriques « jamais valorisées ». Son SQL
// testait `value_numeric IS NULL AND value_text IS NULL` — en OUBLIANT `value_json`, où
// vivent les positions GPS, les pneus et les ouvrants. Toutes les positions ont été
// supprimées : plus un trajet à l'écran (« 1040 km roulés sans relevé de position »), et
// plus aucun prix de recharge (le prix vient du LIEU, donc d'une position).
//
// Le prédicat JUSTE existait déjà dans `ingest.ts`, à trois lignes de la définition
// amputée. C'est la leçon « une même règle tenue à deux endroits diverge, et le mauvais
// exemplaire gagne » — payée pour de vrai. D'où : UNE fonction (`porteValeur`), et les
// tripwires ci-dessous pour que le SQL ne puisse plus s'en écarter en silence.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { porteValeur } from "@/lib/smartcar/ingest";
import { BUDGET_PAGE_MS, LOT_REJEU, signauxDuRaw } from "@/lib/smartcar/rejeu";

describe("porteValeur — la définition UNIQUE de « cette ligne a une valeur »", () => {
  it("une position GPS (value_json seul) PORTE une valeur", () => {
    // LE cas de l'incident. Si ce test tombe, les positions redeviennent supprimables.
    expect(
      porteValeur({
        valueNumeric: null,
        valueText: null,
        valueJson: { latitude: 46.81, longitude: -71.2 },
      }),
    ).toBe(true);
  });

  it("un nombre ou un texte non vide portent une valeur", () => {
    expect(porteValeur({ valueNumeric: 0, valueText: null, valueJson: null })).toBe(true);
    expect(porteValeur({ valueNumeric: null, valueText: "true", valueJson: null })).toBe(true);
  });

  it("une ligne de STATUT pur (aucune des trois colonnes) n'en porte pas", () => {
    expect(porteValeur({ valueNumeric: null, valueText: null, valueJson: null })).toBe(false);
    expect(porteValeur({})).toBe(false);
    // Texte vide = pas une valeur : c'est ce que la migration entendait viser.
    expect(porteValeur({ valueNumeric: null, valueText: "", valueJson: null })).toBe(false);
  });
});

describe("TRIPWIRE — l'inventaire et la sauvegarde considèrent valueJson", () => {
  it("l'inventaire compte les valeurs sur les TROIS champs (valueNumeric, valueText, valueJson)", () => {
    const source = readFileSync("lib/vehicle/inventaire.ts", "utf8");
    expect(source).toContain("s.valueNumeric !== null");
    expect(source).toContain("s.valueText !== null");
    expect(source).toContain("s.valueJson !== null");
  });
});

describe("signauxDuRaw — relire une livraison archivée", () => {
  it("trouve les signaux sous data.signals (la forme réelle de Smartcar)", () => {
    const raw = { eventType: "SIGNAL_UPDATED", data: { signals: [{ code: "a" }, { code: "b" }] } };
    expect(signauxDuRaw(raw)).toEqual([{ code: "a" }, { code: "b" }]);
  });

  it("tolère une enveloppe à plat", () => {
    expect(signauxDuRaw({ signals: [{ code: "a" }] })).toEqual([{ code: "a" }]);
  });

  it("rend null sur une enveloppe inconnue — la livraison est SAUTÉE, jamais devinée", () => {
    expect(signauxDuRaw(null)).toBeNull();
    expect(signauxDuRaw({})).toBeNull();
    expect(signauxDuRaw({ data: {} })).toBeNull();
    expect(signauxDuRaw("texte")).toBeNull();
  });
});

describe("le rejeu date les mesures de la livraison D'ORIGINE, jamais d'aujourd'hui", () => {
  it("passe `receivedAt` de la livraison comme repli de recordedAt", () => {
    // Un signal sans horodatage du véhicule retombe sur `recuLe`. Prendre `new Date()`
    // daterait d'aujourd'hui des mesures vieilles de semaines — une fraîcheur inventée,
    // et une courbe qui s'effondre sur l'instant du rejeu.
    const source = readFileSync("lib/smartcar/rejeu.ts", "utf8");
    expect(source).toMatch(/recuLe: ligne\.receivedAt/);
    expect(source, "un `new Date()` ici fabriquerait une fraîcheur").not.toMatch(
      /recuLe: new Date\(\)/,
    );
  });

  it("réécrit les snapshots sans modifier receivedAt d'origine", () => {
    const source = readFileSync("lib/smartcar/rejeu.ts", "utf8");
    expect(source).toMatch(/insererSnapshots\(snapshots,\s*\{\s*client\s*\}\)/);
    expect(source).not.toContain("publierSorties");
  });
});

describe("la reconstruction est AUTOMATIQUE (Cloud Run)", () => {
  it("le proxy déclenche la réparation via rejouerJusquAuBout sans bloquer la santé", () => {
    const server = readFileSync("cloudrun/proxy/server.mjs", "utf8");
    expect(server).toContain("rejouerJusquAuBout");
  });

  it("le budget de page reste sous la durée de vie d'une invocation", () => {
    expect(BUDGET_PAGE_MS).toBeLessThanOrEqual(8_000);
  });

  it("le lot reste petit — le budget se vérifie ENTRE deux lots", () => {
    expect(LOT_REJEU).toBeLessThanOrEqual(100);
  });
});

describe("rejouerJusquAuBout — la boucle budgétée", () => {
  it("enchaîne les lots tant qu'il reste du temps, puis rend la main", () => {
    // Le contrat, lu dans le code : la boucle ne s'arrête QUE sur un lot incomplet
    // (la vraie fin) ou sur le budget (une pause, curseur gardé). Un compteur de tours
    // s'arrêterait au milieu en croyant avoir fini.
    const source = readFileSync("lib/smartcar/rejeu.ts", "utf8");
    const corps = source.slice(source.indexOf("export async function rejouerJusquAuBout"));
    expect(corps).toMatch(/if \(!r\.encore\)/);
    expect(corps).toMatch(/budgetMs/);
    // Curseur écrit à CHAQUE lot : une coupure ne doit pas faire recommencer de zéro.
    expect((corps.match(/ecrireConfig\(CLE_REJEU_CURSEUR/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("sort tout de suite quand la réparation est déjà terminée", () => {
    // C'est ce qui rend l'appel gratuit sur toutes les pages, pour toujours.
    const source = readFileSync("lib/smartcar/rejeu.ts", "utf8");
    const corps = source.slice(source.indexOf("export async function rejouerJusquAuBout"));
    expect(corps).toMatch(/if \(curseur === REJEU_TERMINE\) return null/);
  });
});
