// src/components/panels/BoutonRetirerLieu.tsx

import { useState } from "react";

export function BoutonRetirerLieu({ onRetirer }: { onRetirer: () => Promise<void> | void }) {
  const [confirmer, setConfirmer] = useState(false);
  const [pending, setPending] = useState(false);

  if (pending) {
    return (
      <button type="button" className="lien-bouton" disabled aria-busy="true">
        Retrait…
      </button>
    );
  }

  if (!confirmer) {
    return (
      <button type="button" className="lien-bouton" onClick={() => setConfirmer(true)}>
        Retirer
      </button>
    );
  }

  return (
    <>
      <span className="meta">Retirer ce lieu ?</span>
      <button
        type="button"
        className="lien-bouton"
        onClick={async () => {
          setPending(true);
          try {
            await onRetirer();
          } finally {
            setPending(false);
            setConfirmer(false);
          }
        }}
      >
        Oui, retirer
      </button>
      <button type="button" className="lien-bouton" onClick={() => setConfirmer(false)}>
        Annuler
      </button>
    </>
  );
}
