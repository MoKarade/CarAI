// src/components/panels/PanneauWebhook.tsx — le panneau « le webhook est-il vivant ? ».

import type { Verdict } from "@/lib/smartcar/webhookEtat";

export const MESSAGES_ABONNEMENT: Readonly<Record<string, string>> = {
  accepte:
    "Smartcar a ACCEPTÉ la demande (202, création en cours). Ce n’est pas encore un abonnement actif — l’état ci-dessous le dira dans une minute.",
  rien: "Rien à abonner : ce n’est pas ce qui bloque.",
  session: "Session expirée — reconnecte-toi.",
  deconnecte: "Véhicule non connecté à Smartcar : lance le Connect d’abord.",
  refus_401:
    "Smartcar a refusé l’abonnement (401) : le jeton de management est invalide ou n’a pas le droit d’écrire.",
  refus_409:
    "Smartcar a répondu 409 : un abonnement existe déjà pour ce couple véhicule/webhook. Si l’état ci-dessous dit encore « non abonné », c’est que l’abonnement pointe ailleurs.",
  refus_autre: "Smartcar a refusé l’abonnement. L’état relu ci-dessous montre la situation réelle.",
};

const CLASSE_GRAVITE: Readonly<Record<Verdict["gravite"], string>> = {
  panne: "alerte",
  attention: "avertissement",
  ok: "ok",
};

const LIBELLE_TYPE: Readonly<Record<Verdict["type"], string>> = {
  programme: "programmé (déduit : aucun déclencheur déclaré)",
  evenementiel: "événementiel (déduit : des signaux déclencheurs sont déclarés)",
  inconnu: "indéterminé",
};

function dateCourte(d: Date | null): string {
  if (!d) return "—";
  return d.toLocaleString("fr-CA", { dateStyle: "medium", timeStyle: "short" });
}

export function PanneauWebhook({
  verdict,
  message,
  onAbonner,
  busy = false,
}: {
  verdict: Verdict;
  message: string | null;
  onAbonner: () => void;
  busy?: boolean;
}) {
  const { webhook, souscription } = verdict;

  return (
    <section className="webhook-etat">
      <h2>Canal principal — le webhook Smartcar</h2>

      {message && (
        <p className="lead" role="status">
          {message}
        </p>
      )}

      <p className={`verdict ${verdict.gravite === "ok" ? "ok" : verdict.gravite === "panne" ? "alerte" : "neutre"}`}>
        {verdict.titre}
      </p>
      <p className="webhook-explication">{verdict.explication}</p>

      {verdict.action && (
        <p className="webhook-action" role={verdict.gravite === "panne" ? "alert" : "status"}>
          <strong>À faire :</strong> {verdict.action}
        </p>
      )}

      {verdict.corrigibleIci && (
        <div className="webhook-form">
          <button type="button" disabled={busy} onClick={onAbonner}>
            {busy ? "Abonnement…" : "Abonner le véhicule à ce webhook"}
          </button>
          <span className="meta">
            Seule écriture que l’API expose ici. La création d’un webhook et son horaire se
            font dans le tableau de bord Smartcar.
          </span>
        </div>
      )}

      {webhook && (
        <ul className="alertes webhook-faits">
          <li className={CLASSE_GRAVITE[verdict.gravite] === "ok" ? "" : CLASSE_GRAVITE[verdict.gravite]}>
            <span className="titre">{webhook.nom}</span>
            <span className="meta">
              Livre à <code>{webhook.callbackUri}</code> · {webhook.actif ? "actif" : "DÉSACTIVÉ"} ·
              type {LIBELLE_TYPE[verdict.type]}
            </span>
            <span className="meta">
              {webhook.donnees.length} signal{webhook.donnees.length > 1 ? "aux" : ""} dans la charge
              utile
              {webhook.declencheurs.length > 0
                ? ` · ${webhook.declencheurs.length} déclencheur${webhook.declencheurs.length > 1 ? "s" : ""}`
                : " · aucun déclencheur"}
              {webhook.autoAbonnement ? " · abonnement automatique des nouveaux véhicules" : ""}
            </span>
            <span className="meta">
              Abonnement de ce véhicule :{" "}
              {souscription ? `oui, depuis le ${dateCourte(souscription.creeLe)}` : "non"}
            </span>
          </li>
        </ul>
      )}

      <p className="meta webhook-note">
        La FRÉQUENCE d’un webhook programmé n’est lisible nulle part par l’API — le schéma
        Smartcar ne porte aucun champ d’horaire. CarAI constate seulement qu’il livre, ou qu’il
        s’est tu.
      </p>
    </section>
  );
}
