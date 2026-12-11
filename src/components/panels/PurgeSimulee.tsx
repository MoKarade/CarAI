// src/components/panels/PurgeSimulee.tsx

import { useState } from "react";
import { BoutonMaintenir } from "@/src/components/ui/BoutonMaintenir";
import { dateHeureQuebec } from "@/lib/vehicle/dateQuebec";
import type {
  CandidatePurge,
  InventairePurge,
  MotifPurge,
} from "@/lib/vehicle/purgeSimuleePure";
import {
  LIBELLES_MOTIFS,
  MESSAGE_ECHEC_INVENTAIRE,
  MESSAGE_ECHEC_SUPPRESSION,
} from "@/lib/vehicle/purgeSimuleePure";
import { chargerInventairePurgeApi, purgerMesuresApi } from "@/src/services/caraiClient";

export function PurgeSimulee({ onPurged }: { onPurged?: () => void }) {
  const [inventaire, setInventaire] = useState<InventairePurge | null>(null);
  const [occupe, setOccupe] = useState(false);
  const [echec, setEchec] = useState(false);

  async function charger() {
    setOccupe(true);
    setEchec(false);
    try {
      setInventaire(await chargerInventairePurgeApi());
    } catch {
      setEchec(true);
    } finally {
      setOccupe(false);
    }
  }

  if (inventaire) {
    return (
      <InventaireAPurger
        candidates={inventaire.candidates}
        parMotif={inventaire.parMotif}
        onPurged={onPurged}
      />
    );
  }

  return (
    <>
      <h2>Données du véhicule de test</h2>
      <p className="hint">
        La recherche des mesures impossibles parcourt l’historique : elle ne se lance que sur
        ta demande. Elle ne supprime rien.
      </p>
      <button
        type="button"
        className="bouton-rafraichir touch-target"
        disabled={occupe}
        aria-busy={occupe}
        onClick={charger}
      >
        {occupe ? "Recherche…" : "Chercher les mesures impossibles"}
      </button>
      {echec && (
        <p className="hint statut-attention" role="status">
          {MESSAGE_ECHEC_INVENTAIRE}
        </p>
      )}
    </>
  );
}

function InventaireAPurger({
  candidates,
  parMotif,
  onPurged,
}: {
  candidates: CandidatePurge[];
  parMotif: Array<{ motif: MotifPurge; nb: number }>;
  onPurged?: () => void;
}) {
  const [resultat, setResultat] = useState<string | null>(null);
  const [occupe, setOccupe] = useState(false);
  const [fait, setFait] = useState(false);

  if (candidates.length === 0 && !fait) {
    return (
      <>
        <h2>Données du véhicule de test</h2>
        <p className="hint">
          Aucune mesure impossible en base. Rien à purger — la recherche a bien tourné.
        </p>
      </>
    );
  }

  async function confirmer() {
    setOccupe(true);
    try {
      const n = await purgerMesuresApi(candidates.map((c) => c.id));
      setResultat(
        n === candidates.length
          ? `${n} mesure${n > 1 ? "s" : ""} supprimée${n > 1 ? "s" : ""} définitivement.`
          : `${n} mesure(s) supprimée(s) sur ${candidates.length} proposée(s).`,
      );
      setFait(true);
      onPurged?.();
    } catch {
      setResultat(MESSAGE_ECHEC_SUPPRESSION);
    } finally {
      setOccupe(false);
    }
  }

  return (
    <>
      <h2>Données du véhicule de test</h2>
      {!fait && (
        <>
          <p className="hint">
            {candidates.length} mesure{candidates.length > 1 ? "s" : ""} impossible
            {candidates.length > 1 ? "s" : ""} trouvée{candidates.length > 1 ? "s" : ""} :{" "}
            {parMotif.map((p) => `${p.nb}× ${p.motif}`).join(" · ")}.
          </p>

          <details>
            <summary>Voir les {candidates.length} lignes avant de supprimer</summary>
            <div className="tableau">
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Valeur trouvée</th>
                    <th>Pourquoi c’est impossible</th>
                  </tr>
                </thead>
                <tbody>
                  {candidates.map((c) => (
                    <tr key={c.id}>
                      <td>{dateHeureQuebec(c.recordedAt)}</td>
                      <td>{c.apercu}</td>
                      <td>{LIBELLES_MOTIFS[c.motif]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>

          <div className="purge-actions">
            <BoutonMaintenir
              libelle="Maintenir pour supprimer ces lignes"
              occupe={occupe}
              danger
              onConfirme={confirmer}
            />
          </div>
        </>
      )}

      {resultat && (
        <p className="hint" role="status">
          {resultat}
        </p>
      )}
    </>
  );
}
