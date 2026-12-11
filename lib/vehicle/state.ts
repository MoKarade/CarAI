// lib/vehicle/state.ts — état courant du véhicule + ré-exports PURS.

import type { FirestoreDocClient } from "@/lib/db/firestoreAdapter";
import { dernieresValeurs } from "@/lib/smartcar/ingest";
import { interpreterPourcentage } from "@/lib/smartcar/signals";
import type { EtatVehicule, MesureQualifiee } from "./statePure";

export * from "./statePure";

const METRIQUES_POURCENTAGE = new Set(["battery_soc", "charge_limit"]);
const METRIQUES_DE_SESSION_DE_CHARGE = new Set([
  "charge_time_remaining",
  "charge_rate",
  "charge_wattage",
  "charge_voltage",
  "charge_amperage",
  "charge_amperage_requested",
  "charge_energy_added",
]);

const RAISON_HORS_CHARGE = "aucune charge en cours au dernier relevé";
const RAISON_UNITE = "unité non déclarée";

function enCharge(mesures: MesureQualifiee[]): boolean | null {
  const statut = mesures
    .filter((m) => m.metricType === "charging_status")
    .sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime())[0];
  if (!statut) return null;
  if (statut.valueNumeric !== null) return statut.valueNumeric !== 0;
  if (statut.valueText !== null) return statut.valueText.toLowerCase() === "true";
  return null;
}

export async function lireEtatVehicule(
  maintenant = new Date(),
  client?: FirestoreDocClient,
): Promise<EtatVehicule> {
  const lignes = await dernieresValeurs(client);

  const mesures: MesureQualifiee[] = lignes.map((l) => {
    const recordedAt = l.recordedAt instanceof Date ? l.recordedAt : new Date(l.recordedAt);
    const receivedAt = l.receivedAt instanceof Date ? l.receivedAt : new Date(l.receivedAt);

    const fiable = METRIQUES_POURCENTAGE.has(l.metricType)
      ? interpreterPourcentage(l.valueNumeric, l.unit).fiable
      : true;

    return {
      metricType: l.metricType,
      source: l.source,
      recordedAt,
      receivedAt,
      valueNumeric: l.valueNumeric,
      valueText: l.valueText,
      valueJson: l.valueJson,
      unit: l.unit,
      locationType: l.locationType,
      signalCode: l.signalCode,
      ageMinutes: (maintenant.getTime() - recordedAt.getTime()) / 60_000,
      interpretationFiable: fiable,
      raisonInterpretation: fiable ? null : RAISON_UNITE,
    };
  });

  const charge = enCharge(mesures);
  if (charge === false) {
    for (const m of mesures) {
      if (!METRIQUES_DE_SESSION_DE_CHARGE.has(m.metricType)) continue;
      if (m.valueNumeric === null && m.valueText === null) continue;
      m.interpretationFiable = false;
      m.raisonInterpretation = RAISON_HORS_CHARGE;
    }
  }

  const fraicheurMax = mesures.reduce<Date | null>(
    (max, m) => (max === null || m.recordedAt > max ? m.recordedAt : max),
    null,
  );

  return {
    mesures,
    fraicheurMax,
    sources: [...new Set(mesures.map((m) => m.source))].sort(),
    vide: mesures.length === 0,
  };
}
