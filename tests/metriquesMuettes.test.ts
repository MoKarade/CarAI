// tests/metriquesMuettes.test.ts — « supprime celles qui n'ont pas de data » (Marc, 19/08).
//
// La règle est simple et le piège est toujours le même : `value_json`. Une métrique dont les
// valeurs vivent UNIQUEMENT en JSON — position, pression des pneus, état des ouvrants —
// passe pour muette dès qu'on ne regarde que les colonnes numérique et texte. C'est
// exactement ce qu'a fait la migration 0005, et ce que 0006 ne doit pas refaire.

import { describe, expect, it } from "vitest";
import { estMuette } from "@/lib/vehicle/analyse";

const compte = (nbNumerique = 0, nbTexte = 0, nbJson = 0) => ({ nbNumerique, nbTexte, nbJson });

describe("estMuette", () => {
  it("désigne une métrique qui n'a JAMAIS rien livré", () => {
    expect(estMuette(compte())).toBe(true);
  });

  it("ne touche PAS une métrique qui ne vit qu'en JSON", () => {
    // Le cœur du test. Position, pneus, ouvrants : leurs valeurs sont dans value_json et
    // nulle part ailleurs. Les classer muettes les ferait disparaître de l'app.
    expect(estMuette(compte(0, 0, 120)), "les positions ne sont pas muettes").toBe(false);
  });

  it("ne touche pas une métrique numérique ni une métrique texte", () => {
    expect(estMuette(compte(42, 0, 0))).toBe(false);
    expect(estMuette(compte(0, 42, 0))).toBe(false);
  });

  it("une SEULE valeur suffit à sauver toute l'histoire de la métrique", () => {
    expect(estMuette(compte(1, 0, 0))).toBe(false);
    expect(estMuette(compte(0, 0, 1))).toBe(false);
  });
});

describe("selectMetriquesDisponibles — préserve les métriques JSON côté client", () => {
  it("conserve les métriques uniquement JSON (positions exclues par filtre dédié)", async () => {
    const { selectMetriquesDisponibles } = await import("@/src/services/vehicleSelectors");
    const list = selectMetriquesDisponibles([
      {
        id: "1",
        recordedAt: new Date("2026-08-01T10:00:00Z"),
        receivedAt: new Date("2026-08-01T10:00:00Z"),
        source: "smartcar",
        metricType: "tire_pressure",
        signalCode: "wheel-tires",
        signalStatus: "SUCCESS",
        valueNumeric: null,
        valueText: null,
        valueJson: { values: [] },
        unit: "kpa",
        locationType: null,
      },
    ]);
    expect(list).toHaveLength(1);
    expect(estMuette(list[0]!)).toBe(false);
  });
});
