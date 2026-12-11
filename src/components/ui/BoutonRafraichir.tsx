// src/components/ui/BoutonRafraichir.tsx — le bouton « Rafraîchir maintenant ».

import { useState, useTransition } from "react";
import { rafraichirMaintenantApi } from "@/src/services/caraiClient";

export interface RetourRafraichir {
  ok: boolean;
  message: string;
  ton: "ok" | "attention" | "danger";
}

export function BoutonRafraichir({ onApres }: { onApres?: () => void }) {
  const [enCours, demarrer] = useTransition();
  const [retour, setRetour] = useState<RetourRafraichir | null>(null);

  return (
    <div className="rafraichir">
      <button
        type="button"
        className="bouton-rafraichir touch-target"
        disabled={enCours}
        onClick={() =>
          demarrer(async () => {
            setRetour(null);
            try {
              const r = await rafraichirMaintenantApi();
              setRetour(r);
              if (r.ok && onApres) onApres();
            } catch {
              setRetour({
                ok: false,
                message: "Impossible de joindre le serveur de rafraîchissement.",
                ton: "danger",
              });
            }
          })
        }
      >
        {enCours ? "Lecture de la voiture…" : "Rafraîchir maintenant"}
      </button>
      <p className={`rafraichir-retour${retour ? ` ton-${retour.ton}` : ""}`} role="status">
        {retour?.message ?? ""}
      </p>
    </div>
  );
}
