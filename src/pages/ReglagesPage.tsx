// src/pages/ReglagesPage.tsx — Bail, lieux de recharge, Smartcar Connect, MCP, commandes & purge.

import { useCallback, useEffect, useState } from "react";
import { Onglets } from "@/src/components/ui/Onglets";
import { Indicateur, Indicateurs } from "@/src/components/ui/IndicateursVoiture";
import { IcoBase, IcoEclair, IcoHorloge } from "@/src/components/ui/Icones";
import { FormulaireReglages, type EtatFormulaire } from "@/src/components/panels/FormulaireReglages";
import { FormulaireLieu, type EtatAjout } from "@/src/components/panels/FormulaireLieu";
import { BoutonRetirerLieu } from "@/src/components/panels/BoutonRetirerLieu";
import { ConnecteurMcp } from "@/src/components/panels/ConnecteurMcp";
import { PurgeSimulee } from "@/src/components/panels/PurgeSimulee";
import {
  chercherAdresseApi,
  demarrerSmartcarConnectApi,
  readBailWeb,
  readCommandsLogWeb,
  readLieuxWeb,
  readPollRunsWeb,
  readSanteToyotaWeb,
  readSnapshotsWeb,
  readWebhookDeliveriesWeb,
  saveBailWeb,
  saveLieuxWeb,
} from "@/src/services/caraiClient";
import { signOutUser } from "@/src/services/firebaseClient";
import { navigateTo } from "@/src/services/navigation";
import { selectPositions } from "@/src/services/vehicleSelectors";
import { analyserCadence, graviteCadence } from "@/lib/vehicle/cadence";
import { TON_PAR_STATUT, libelleStatut } from "@/lib/vehicle/commandes";
import { lireReglages, valeursFormulaireBail } from "@/lib/vehicle/reglages";
import { formaterAge } from "@/lib/vehicle/statePure";
import { SchemaLieux, type Bail, type Lieu, type SanteToyota } from "@/lib/vehicle/configPure";
import { MESSAGE_BAIL_NON_RENSEIGNE } from "@/lib/vehicle/lease";
import type { CommandLogEntry } from "@/lib/db/types";
import type { ReponseAdresse } from "@/src/components/ui/ChoixLieu";

function LieuxDeRecharge({
  lieux,
  centreCarte,
  ajouterLieu,
  retirerLieu,
  chercherAdresse,
}: {
  lieux: Lieu[];
  centreCarte: { lat: number; lng: number };
  ajouterLieu: (form: FormData) => Promise<EtatAjout>;
  retirerLieu: (nom: string) => Promise<void>;
  chercherAdresse: (adresse: string) => Promise<ReponseAdresse>;
}) {
  return (
    <section>
      <h2>Lieux de recharge</h2>
      {lieux.length === 0 ? (
        <p className="hint">Aucun lieu enregistré.</p>
      ) : (
        <ul className="alertes">
          {lieux.map((l) => (
            <li key={l.nom}>
              <span className="titre">{l.nom}</span>
              <span className="meta">
                Rayon {l.rayonM} m ·{" "}
                {l.mode && l.tarif !== undefined
                  ? `${l.tarif} $/${l.mode === "kwh" ? "kWh" : "h"}`
                  : "Sans tarif"}
              </span>
              <BoutonRetirerLieu onRetirer={() => retirerLieu(l.nom)} />
            </li>
          ))}
        </ul>
      )}
      <FormulaireLieu
        centre={centreCarte}
        onAjouter={ajouterLieu}
        chercherAdresse={chercherAdresse}
      />
    </section>
  );
}

export function ReglagesPage() {
  const [bail, setBail] = useState<Bail | null>(null);
  const [lieux, setLieux] = useState<Lieu[]>([]);
  const [commandes, setCommandes] = useState<CommandLogEntry[]>([]);
  const [santeToyota, setSanteToyota] = useState<SanteToyota | null>(null);
  const [derniereLivraison, setDerniereLivraison] = useState<Date | null>(null);
  const [cadenceGravite, setCadenceGravite] = useState<"ok" | "attention" | "danger">("ok");
  const [nbPassagesPoll, setNbPassagesPoll] = useState(0);
  const [centreCarte, setCentreCarte] = useState<{ lat: number; lng: number }>({
    lat: 46.81,
    lng: -71.21,
  });
  const [connectErr, setConnectErr] = useState<string | null>(null);
  const [maintenantMs, setMaintenantMs] = useState(() => Date.now());
  const [chargement, setChargement] = useState(true);

  const charger = useCallback(async () => {
    try {
      const [b, lx, cmds, toyota, deliveries, runs, snaps] = await Promise.all([
        readBailWeb(),
        readLieuxWeb(),
        readCommandsLogWeb(15),
        readSanteToyotaWeb(),
        readWebhookDeliveriesWeb(),
        readPollRunsWeb(24),
        readSnapshotsWeb({ debut: new Date(Date.now() - 14 * 86_400_000) }),
      ]);
      setBail(b);
      setLieux(lx);
      setCommandes(cmds);
      setSanteToyota(toyota);
      setDerniereLivraison(deliveries[0]?.receivedAt ?? null);
      setNbPassagesPoll(runs.length);
      const nowMs = Date.now();
      setMaintenantMs(nowMs);
      const cadence = analyserCadence({
        passages: runs.map((r) => ({ t: r.ranAt, ok: r.ok })),
        maintenant: new Date(nowMs),
      });
      const g = graviteCadence(cadence);
      setCadenceGravite(g === "rompue" ? "danger" : g === "degradee" ? "attention" : "ok");
      const pos = selectPositions(snaps);
      const dernierePos = pos[pos.length - 1];
      if (dernierePos) setCentreCarte({ lat: dernierePos.lat, lng: dernierePos.lng });
    } finally {
      setChargement(false);
    }
  }, []);

  useEffect(() => {
    void charger();
  }, [charger]);

  const depart = valeursFormulaireBail(bail);

  async function enregistrerBail(form: FormData): Promise<EtatFormulaire> {
    const res = lireReglages(form);
    if (!res.ok || !res.bail) {
      return { statut: "erreur", messages: res.erreurs };
    }
    try {
      await saveBailWeb(res.bail);
      setBail(res.bail);
      return { statut: "ok", messages: ["Réglages enregistrés."] };
    } catch {
      return { statut: "erreur", messages: ["Écriture Firestore impossible."] };
    }
  }

  async function ajouterLieu(form: FormData): Promise<EtatAjout> {
    const candidat = {
      nom: String(form.get("nom") ?? "").trim(),
      lat: Number(form.get("lat")),
      lng: Number(form.get("lng")),
      rayonM: Number(form.get("rayonM") || 120),
      mode: String(form.get("mode") ?? "horaire"),
      tarif: Number(form.get("tarif")),
    };
    if (!Number.isFinite(candidat.lat) || !Number.isFinite(candidat.lng)) {
      return { erreur: "Pose d’abord le lieu sur la carte, ou cherche son adresse." };
    }
    const valide = SchemaLieux.safeParse([...lieux, candidat]);
    if (!valide.success) {
      return { erreur: valide.error.issues[0]?.message ?? "Saisie refusée." };
    }
    try {
      await saveLieuxWeb(valide.data);
      setLieux(valide.data);
      return { ok: `« ${candidat.nom} » enregistré.` };
    } catch {
      return { erreur: "Enregistrement impossible." };
    }
  }

  async function retirerLieu(nom: string) {
    const restants = lieux.filter((l) => l.nom !== nom);
    await saveLieuxWeb(restants);
    setLieux(restants);
  }

  async function lancerConnect() {
    setConnectErr(null);
    try {
      const url = await demarrerSmartcarConnectApi();
      window.location.href = url;
    } catch (err) {
      setConnectErr(err instanceof Error ? err.message : "Connect impossible.");
    }
  }

  const origine = typeof window !== "undefined" ? window.location.origin : "https://carai.hubperso.com";

  return (
    <main className="shell">
      <div className="carte carte-large">
        <header className="entete">
          <h1>Réglages</h1>
          <button
            type="button"
            className="lien-bouton"
            onClick={() => void signOutUser()}
          >
            Déconnexion
          </button>
        </header>
        <Onglets actif="/reglages" />

        <Indicateurs>
          <Indicateur
            ton={derniereLivraison ? "ok" : "inconnu"}
            libelle={
              derniereLivraison === null
                ? "Réception des données : rien reçu pour l’instant"
                : `Réception des données : dernière fois ${formaterAge((maintenantMs - derniereLivraison.getTime()) / 60_000)}`
            }
            icone={<IcoEclair taille={15} />}
          >
            <p>
              {derniereLivraison
                ? `Dernière livraison reçue il y a ${formaterAge((maintenantMs - derniereLivraison.getTime()) / 60_000)}.`
                : "Aucune livraison enregistrée pour le moment."}
            </p>
          </Indicateur>
          <Indicateur
            ton={cadenceGravite === "danger" ? "danger" : cadenceGravite === "attention" ? "attention" : "ok"}
            libelle={
              nbPassagesPoll === 0
                ? "Relevé de secours : pas encore d’historique"
                : cadenceGravite === "ok"
                  ? "Relevé de secours : régulier"
                  : "Relevé de secours : des passages sautés"
            }
            icone={<IcoHorloge taille={15} />}
          >
            <p>
              {nbPassagesPoll === 0
                ? "Pas encore d’historique de relevés automatiques."
                : cadenceGravite === "ok"
                  ? "Cadence régulière."
                  : "Quelques passages sautés observés."}
            </p>
          </Indicateur>
          <Indicateur
            ton={santeToyota?.desactiveLe ? "attention" : "ok"}
            libelle={santeToyota?.desactiveLe ? "Source Toyota : en pause" : "Source Toyota : active"}
            icone={<IcoBase taille={15} />}
          >
            <p>{santeToyota?.desactiveLe ? "Source désactivée suite à des échecs." : "Actif / veille."}</p>
          </Indicateur>
        </Indicateurs>

        <section>
          <h2>Smartcar Connect</h2>
          <p className="hint">
            Autorise ton véhicule chez Smartcar pour activer la réception des données et les commandes.
          </p>
          <button type="button" className="bouton-rafraichir touch-target" onClick={() => void lancerConnect()}>
            Connecter / re-autoriser Smartcar
          </button>
          {connectErr && <p className="cl-message erreur" role="alert">{connectErr}</p>}
        </section>

        <section>
          <h2>Termes du bail & tarif kWh</h2>
          {bail === null && !chargement && <p className="hint">{MESSAGE_BAIL_NON_RENSEIGNE}</p>}
          {depart.tarifKwh === undefined && (
            <div className="bandeau-manque" role="note">
              Tarif électrique maison non renseigné — renseigne le prix du kWh pour chiffrer tes recharges à domicile.
            </div>
          )}
          {chargement && !bail ? (
            <p className="hint">Chargement…</p>
          ) : (
            <FormulaireReglages onSubmitForm={enregistrerBail} className="reglages">
              <div className="filtres">
                <label>
                  Date de signature
                  <input type="date" name="debut" defaultValue={depart.debut} required />
                </label>
                <label>
                  Durée (mois)
                  <input type="number" name="dureeMois" min={1} defaultValue={depart.dureeMois} required />
                </label>
                <label>
                  Km autorisés
                  <input
                    type="number"
                    name="kilometrageAutorise"
                    min={1}
                    defaultValue={depart.kilometrageAutorise}
                    required
                  />
                </label>
                <label>
                  Odomètre signature (km)
                  <input
                    type="number"
                    name="kilometrageInitial"
                    min={0}
                    defaultValue={depart.kilometrageInitial}
                  />
                </label>
                <label>
                  Coût / km excédentaire ($)
                  <input
                    type="number"
                    name="coutParKmExcedentaire"
                    step="0.01"
                    min={0}
                    defaultValue={depart.coutParKmExcedentaire}
                  />
                </label>
                <label>
                  Tarif kWh maison ($/kWh)
                  <input
                    type="number"
                    name="tarifKwh"
                    step="0.001"
                    min={0}
                    defaultValue={depart.tarifKwh}
                  />
                </label>
              </div>
            </FormulaireReglages>
          )}
        </section>

        <LieuxDeRecharge
          lieux={lieux}
          centreCarte={centreCarte}
          ajouterLieu={ajouterLieu}
          retirerLieu={retirerLieu}
          chercherAdresse={chercherAdresseApi}
        />

        <details className="replie">
          <summary>Purge du véhicule de test</summary>
          <PurgeSimulee />
        </details>

        <details className="replie">
          <summary>Connecteur MCP</summary>
          <ConnecteurMcp origine={origine} />
        </details>

        <details className="replie">
          <summary>Dernières commandes</summary>
          {commandes.length === 0 ? (
            <p className="hint">Aucune commande enregistrée.</p>
          ) : (
            <ul className="alertes">
              {commandes.map((c) => (
                <li key={c.id} className={TON_PAR_STATUT[c.status] === "danger" ? "alerte" : ""}>
                  <span className="titre">
                    {c.commandType} — {libelleStatut(c.status)}
                  </span>
                  <span className="meta">
                    {c.issuedAt.toLocaleString("fr-CA")} · par {c.issuedBy ?? "inconnu"}
                    {c.message ? ` · ${c.message}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </details>

        <footer className="pied">
          <a
            href="/donnees"
            onClick={(e) => {
              e.preventDefault();
              navigateTo("/donnees");
            }}
          >
            Voir l’état du flux et la base (/donnees)
          </a>
        </footer>
      </div>
    </main>
  );
}
