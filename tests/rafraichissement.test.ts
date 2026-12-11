// tests/rafraichissement.test.ts — la contre-pression du bouton « Rafraîchir maintenant ».
//
// Deux moitiés, et la seconde est celle qui compte :
//   1. `deciderRafraichissement` est PURE — elle dit si le bouton peut tirer, et combien de
//      secondes il reste sinon.
//   2. `reserverRafraichissement` est ATOMIQUE, et ça ne se prouve QUE contre un vrai
//      Postgres. PGlite + les migrations réelles, comme `tests/inventaire.test.ts`.
//
// ⚠️ Le test qui vaut est celui de la COURSE : deux réservations lancées ENSEMBLE
// (`Promise.all`). Deux appels en séquence passent avec l'implémentation naïve
// « lire, comparer, écrire » — c'est précisément ce que la leçon JobAI dit de ne pas croire.

import { describe, expect, it } from "vitest";
import { writeConfigEntry } from "@/lib/db/firestoreAdapter";
import {
  CLE_RAFRAICHIR,
  PLANCHER_RAFRAICHIR_MS,
  deciderRafraichissement,
  dernierRafraichissement,
  reserverRafraichissement,
} from "@/lib/vehicle/rafraichissement";
import { baseFirestoreTest } from "./aides/baseFirestore";

const fx = baseFirestoreTest();

const T = (ms: number) => new Date(Date.UTC(2026, 8, 18, 12, 0, 0) + ms);

describe("deciderRafraichissement — PURE", () => {
  it("autorise quand le bouton n'a jamais servi", () => {
    expect(deciderRafraichissement({ dernier: null, maintenant: T(0) })).toEqual({
      autorise: true,
    });
  });

  it("refuse dans le plancher, et DIT combien de secondes il reste", () => {
    const d = deciderRafraichissement({ dernier: T(0), maintenant: T(20_000) });
    expect(d).toEqual({ autorise: false, resteSecondes: 40 });
  });

  it("autorise PILE au plancher — la borne est inclusive du bon côté", () => {
    // Dérivé de la constante, pas de sa valeur du jour : un réglage ne doit pas casser ça.
    expect(
      deciderRafraichissement({ dernier: T(0), maintenant: T(PLANCHER_RAFRAICHIR_MS) }),
    ).toEqual({ autorise: true });
    expect(
      deciderRafraichissement({ dernier: T(0), maintenant: T(PLANCHER_RAFRAICHIR_MS - 1) })
        .autorise,
    ).toBe(false);
  });

  it("une date INVALIDE refuse plutôt que d'ouvrir la porte", () => {
    // Le sens sûr de l'erreur est le refus : une horloge cassée ne doit pas devenir un
    // laissez-passer permanent vers Smartcar.
    const d = deciderRafraichissement({ dernier: new Date(NaN), maintenant: T(0) });
    expect(d.autorise).toBe(false);
  });
});

describe("reserverRafraichissement — l'unicité vit dans l'ÉCRITURE", () => {
  it("la première réservation passe, la seconde est refusée", async () => {
    expect(await reserverRafraichissement({ client: fx.client(), maintenant: T(0) })).toBe(true);
    expect(await reserverRafraichissement({ client: fx.client(), maintenant: T(1_000) })).toBe(false);
  });

  it("⚠️ DEUX réservations SIMULTANÉES : une seule gagne", async () => {
    // LE test. Avec « lire, comparer, écrire », les deux lisent une table vide et gagnent
    // toutes les deux — et le plancher ne protège plus rien.
    const [a, b] = await Promise.all([
      reserverRafraichissement({ client: fx.client(), maintenant: T(0) }),
      reserverRafraichissement({ client: fx.client(), maintenant: T(0) }),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });

  it("rouvre une fois le plancher écoulé", async () => {
    expect(await reserverRafraichissement({ client: fx.client(), maintenant: T(0) })).toBe(true);
    expect(
      await reserverRafraichissement({ client: fx.client(), maintenant: T(PLANCHER_RAFRAICHIR_MS + 1) }),
    ).toBe(true);
  });

  it("inscrit l'horodatage lisible par `dernierRafraichissement`", async () => {
    await reserverRafraichissement({ client: fx.client(), maintenant: T(0) });
    const quand = await dernierRafraichissement(fx.client());
    expect(quand).not.toBeNull();
    expect(quand!.getTime()).toBe(T(0).getTime());
  });

  it("aucune réservation ⇒ `null`, jamais une date inventée", async () => {
    expect(await dernierRafraichissement(fx.client())).toBeNull();
  });

  it("n'écrit que SA clé — la config du véhicule n'est jamais touchée", async () => {
    await writeConfigEntry("smartcar.vehicleId", "abc", { client: fx.client() });
    await reserverRafraichissement({ client: fx.client(), maintenant: T(0) });
    const { documents } = await fx.client().list("config");
    const cles = documents.map((d) => d.id).sort();
    expect(cles).toEqual([CLE_RAFRAICHIR, "smartcar.vehicleId"].sort());
  });
});
