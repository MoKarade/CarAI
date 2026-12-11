// lib/vehicle/etatSchema.ts — l'état courant du véhicule tel que le schéma le peint.

import { seriesPneus } from "@/lib/vehicle/analyse";
import type { EtatVehicule } from "@/lib/vehicle/statePure";
import {
  FENETRE_REFERENCE_JOURS,
  construireEtatSchema,
  type EtatSchema,
} from "@/lib/vehicle/etatSchemaPure";

export * from "@/lib/vehicle/etatSchemaPure";

/** La lecture qui va avec — une page n'a pas à connaître la fenêtre de référence. */
export async function chargerEtatSchema(
  etat: EtatVehicule,
  maintenant: Date,
): Promise<EtatSchema> {
  const roues = await seriesPneus({
    depuis: new Date(maintenant.getTime() - FENETRE_REFERENCE_JOURS * 86_400_000),
  });
  return construireEtatSchema({
    etat,
    seriesRoues: roues.series,
    uniteRoues: roues.unite,
    maintenant,
  });
}
