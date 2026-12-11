// tests/fraicheur.test.ts — le ton du badge « dernière mise à jour » de l'accueil.
//
// Demande Marc (17/08) : « je veux que ce soit indiqué clairement c'est quand la
// dernière update ». Les cas se dérivent des CONSTANTES, jamais de leurs valeurs du
// jour (leçon DriveAI : un test codé « 90 min ≥ 90 » ment au premier rajustement).

import { describe, expect, it } from "vitest";
import {
  FRAICHEUR_ATTENTION_MINUTES,
  FRAICHEUR_DANGER_MINUTES,
  tonFraicheur,
} from "@/lib/vehicle/statePure";
import { SEUIL_MUET_MINUTES } from "@/lib/smartcar/webhookEtat";

describe("tonFraicheur", () => {
  it("dans le rythme normal du véhicule (30–60 min) : ok", () => {
    expect(tonFraicheur(0)).toBe("ok");
    expect(tonFraicheur(FRAICHEUR_ATTENTION_MINUTES - 1)).toBe("ok");
  });

  it("au seuil d'attention et au-delà : attention", () => {
    expect(tonFraicheur(FRAICHEUR_ATTENTION_MINUTES)).toBe("attention");
    expect(tonFraicheur(FRAICHEUR_DANGER_MINUTES - 1)).toBe("attention");
  });

  it("au seuil de danger, ou sans aucune donnée : danger", () => {
    expect(tonFraicheur(FRAICHEUR_DANGER_MINUTES)).toBe("danger");
    expect(tonFraicheur(null)).toBe("danger");
  });

  it("le seuil de danger raconte la MÊME histoire que le seuil de webhook muet", () => {
    expect(FRAICHEUR_DANGER_MINUTES).toBe(SEUIL_MUET_MINUTES);
  });
});
