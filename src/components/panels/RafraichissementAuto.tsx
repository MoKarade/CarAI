// src/components/panels/RafraichissementAuto.tsx

import { useEffect, useState, useTransition } from "react";
import {
  demarrerRafraichissement,
  INTERVALLE_DONNEES_MS,
} from "./planificateurRafraichissement";

export function RafraichissementAuto({
  onRefresh,
  intervalleMs = INTERVALLE_DONNEES_MS,
}: {
  onRefresh: () => void;
  intervalleMs?: number;
}) {
  const [derniere, setDerniere] = useState<Date | null>(null);

  useEffect(
    () =>
      demarrerRafraichissement(
        intervalleMs,
        () => {
          onRefresh();
          setDerniere(new Date());
        },
        document,
      ),
    [onRefresh, intervalleMs],
  );

  return (
    <p className="hint" role="status">
      Mise à jour automatique toutes les {Math.round(intervalleMs / 60_000)} min (en pause
      quand l’onglet est caché)
      {derniere
        ? ` — dernier rafraîchissement à ${derniere.toLocaleTimeString("fr-CA")}`
        : ""}
      . La fraîcheur réelle dépend du véhicule (rafraîchi aux 30-60 min par Toyota).
    </p>
  );
}

export function BoutonRafraichirDonnees({ onRefresh }: { onRefresh: () => Promise<void> | void }) {
  const [enCours, demarrer] = useTransition();
  return (
    <p className="hint">
      <button
        type="button"
        disabled={enCours}
        aria-busy={enCours}
        onClick={() => demarrer(async () => { await onRefresh(); })}
      >
        {enCours ? "Lecture…" : "Rafraîchir"}
      </button>
    </p>
  );
}
