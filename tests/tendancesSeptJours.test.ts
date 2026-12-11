// tests/tendancesSeptJours.test.ts — CarAI#200 : alléger les lectures de Tendances.
//
// La limite mensuelle de transfert Neon a été dépassée. Deux verrous :
//   1. /tendances s'ouvre sur 7 jours (et plus sur « tout l'historique »).
//   2. la lecture BRUTE d'une série porte un plafond, ancré du côté RÉCENT, et le DIT.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAUT_TENDANCES, RACCOURCIS_GLISSANTS, analyserFenetre } from "@/lib/vehicle/fenetre";
import { LIMITE_SERIE_BRUTE, lireSerie } from "@/lib/vehicle/history";
import { baseFirestoreTest, semerSnapshots } from "./aides/baseFirestore";

const MAINTENANT = new Date("2026-08-13T18:00:00.000Z");

describe("Tendances s'ouvre sur 7 jours", () => {
  it("le défaut de l'écran est 7j", () => {
    expect(DEFAUT_TENDANCES).toBe("7j");
  });

  it("sans paramètre, la fenêtre est « 7 derniers jours » et non « tout »", () => {
    const f = analyserFenetre({}, MAINTENANT, {
      raccourcis: RACCOURCIS_GLISSANTS,
      defaut: DEFAUT_TENDANCES,
    });
    expect(f.periode).toBe("7j");
    expect(f.mode).toBe("raccourci");
    expect(f.libelle).toContain("7 derniers jours");
    expect(f.depuis!.toISOString()).toBe("2026-08-06T18:00:00.000Z");
  });

  it("« tout » reste atteignable explicitement", () => {
    const f = analyserFenetre({ periode: "tout" }, MAINTENANT, {
      raccourcis: RACCOURCIS_GLISSANTS,
      defaut: DEFAUT_TENDANCES,
    });
    expect(f.mode).toBe("tout");
    expect(f.depuis).toBeNull();
  });

  it("un lien périmé ou forgé retombe sur 7j", () => {
    const f = analyserFenetre({ periode: "constructor" }, MAINTENANT, {
      raccourcis: RACCOURCIS_GLISSANTS,
      defaut: DEFAUT_TENDANCES,
    });
    expect(f.periode).toBe("7j");
  });

  it("la page ET le bouton « Effacer » s'appuient sur la MÊME constante", () => {
    const page = readFileSync(resolve(process.cwd(), "src/pages/TendancesPage.tsx"), "utf8");
    expect(page).toMatch(/defaut:\s*DEFAUT_TENDANCES/);
    expect(page).toMatch(/defaut=\{DEFAUT_TENDANCES\}/);
    expect(page).not.toMatch(/defaut="tout"/);
  });
});

describe("lireSerie brut — plafonnée, côté RÉCENT, et elle le dit", () => {
  const fx = baseFirestoreTest();
  const T = (h: number) => new Date(Date.UTC(2026, 7, 6, h, 0, 0));

  beforeEach(async () => {
    await semerSnapshots(
      [10, 11, 12, 13, 14].map((h) => ({
        recordedAt: T(h),
        source: "smartcar" as const,
        metricType: "battery_soc",
        valueNumeric: h,
        unit: "%",
      })),
      fx.client(),
    );
  });

  it("le plafond par défaut existe et est borné", () => {
    expect(Number.isFinite(LIMITE_SERIE_BRUTE)).toBe(true);
    expect(LIMITE_SERIE_BRUTE).toBeGreaterThan(0);
  });

  it("garde les relevés les plus RÉCENTS, remis en ordre chronologique", async () => {
    const s = await lireSerie({ metricType: "battery_soc", limite: 3, client: fx.client() });
    expect(s.points.map((p) => p.valeur)).toEqual([12, 13, 14]);
    expect(s.points.map((p) => p.instant.getTime())).toEqual([T(12), T(13), T(14)].map((d) => d.getTime()));
  });

  it("DIT quand le plafond a mordu, et seulement alors", async () => {
    expect((await lireSerie({ metricType: "battery_soc", limite: 3, client: fx.client() })).tronquee).toBe(true);
    expect((await lireSerie({ metricType: "battery_soc", limite: 5, client: fx.client() })).tronquee).toBe(false);
    const large = await lireSerie({ metricType: "battery_soc", client: fx.client() });
    expect(large.tronquee).toBe(false);
    expect(large.points).toHaveLength(5);
  });

  it("une série vide reste « vide », non tronquée", async () => {
    const s = await lireSerie({ metricType: "inconnue", client: fx.client() });
    expect(s.vide).toBe(true);
    expect(s.tronquee).toBe(false);
  });

  it("l'agrégat journalier n'est jamais tronqué", async () => {
    const s = await lireSerie({ metricType: "battery_soc", granularite: "jour", limite: 1, client: fx.client() });
    expect(s.tronquee).toBe(false);
    expect(s.points).toHaveLength(1);
    expect(s.points[0]!.echantillons).toBe(5);
  });

  it("le code applique un plafond sur la lecture brute", () => {
    const src = readFileSync(resolve(process.cwd(), "lib/vehicle/history.ts"), "utf8");
    expect(src).toContain('granularite === "brut"');
    expect(src).toContain("sorted.slice(sorted.length - limite)");
  });
});
