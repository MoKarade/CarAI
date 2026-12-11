// src/components/panels/ConnecteurMcp.tsx — connecteur MCP OAuth 2.1 (Cloud Run carai-proxy).

import { useState } from "react";

function Copiable({ valeur, libelle }: { valeur: string; libelle: string }) {
  const [etat, setEtat] = useState<"repos" | "copie" | "refuse">("repos");

  async function copier() {
    try {
      await navigator.clipboard.writeText(valeur);
      setEtat("copie");
      window.setTimeout(() => setEtat("repos"), 2000);
    } catch {
      setEtat("refuse");
    }
  }

  const libelleBouton = etat === "copie" ? "Copié" : etat === "refuse" ? "Refusé" : "Copier";

  return (
    <div className="copiable">
      <code>{valeur}</code>
      <button type="button" onClick={copier} aria-label={`Copier : ${libelle}`}>
        {libelleBouton}
      </button>
      <span role="status" aria-live="polite" className="sr-only">
        {etat === "copie" ? `${libelle} copié` : ""}
        {etat === "refuse" ? `Copie refusée : sélectionne ${libelle} à la main` : ""}
      </span>
      {etat === "refuse" && (
        <p className="hint">
          Ton navigateur a refusé l’accès au presse-papiers. Sélectionne la valeur
          ci-dessus et copie-la à la main.
        </p>
      )}
    </div>
  );
}

export function ConnecteurMcp({ origine }: { origine: string }) {
  return (
    <>
      <h2>Connecteur MCP (OAuth 2.1)</h2>
      <p className="hint">
        Le serveur MCP unifié expose 6 outils composites (`carai_overview`, `carai_activity`,
        `carai_lease_and_service`, `carai_diagnostics`, `carai_manage_config`,
        `carai_manage_command`) sur l’endpoint ci-dessous, avec anonymisation GPS (~1 km hors
        lieux nommés) et double garde pour les commandes véhicule.
      </p>
      <Copiable valeur={`${origine}/api/mcp`} libelle="URL du connecteur MCP" />
    </>
  );
}
