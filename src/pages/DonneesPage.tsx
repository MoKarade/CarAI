// src/pages/DonneesPage.tsx — Diagnostic webhook/poll, couverture des signaux, table brute & export CSV.

import { useCallback, useEffect, useState } from "react";
import { Onglets } from "@/src/components/ui/Onglets";
import {
  BoutonRafraichirDonnees,
  RafraichissementAuto,
} from "@/src/components/panels/RafraichissementAuto";
import {
  MESSAGES_ABONNEMENT,
  PanneauWebhook,
} from "@/src/components/panels/PanneauWebhook";
import {
  abonnerWebhookApi,
  buildInventoryFromSnapshots,
  lireEtatWebhookApi,
  readPollRunsWeb,
  readSnapshotsWeb,
  readWebhookDeliveriesWeb,
  telechargerExportCsvApi,
} from "@/src/services/caraiClient";
import {
  analyserCadence,
  consequenceCadence,
  graviteCadence,
} from "@/lib/vehicle/cadence";
import { bilanCouverture, type LigneInventaire, type LigneLivraison } from "@/lib/vehicle/inventairePure";
import {
  PERIODES,
  depuisPourPeriode,
  pageEffective,
  periodeValide,
  valeurAffichable,
  type Periode,
} from "@/lib/vehicle/mesuresPure";
import { formaterAge, libelle, nomSource } from "@/lib/vehicle/statePure";
import { metriquePourSignal } from "@/lib/smartcar/signals";
import type { Verdict } from "@/lib/smartcar/webhookEtat";
import type { VehicleSnapshot } from "@/lib/db/types";

const TAILLE_PAGE = 100;

export function DonneesPage() {
  const [snapshots, setSnapshots] = useState<VehicleSnapshot[]>([]);
  const [inventaire, setInventaire] = useState<LigneInventaire[]>([]);
  const [livraisons, setLivraisons] = useState<LigneLivraison[]>([]);
  const [verdictWebhook, setVerdictWebhook] = useState<Verdict | null>(null);
  const [msgAbonnement, setMsgAbonnement] = useState<string | null>(null);
  const [abonnementEnCours, setAbonnementEnCours] = useState(false);
  const [cadenceInfo, setCadenceInfo] = useState<{
    gravite: string;
    consequence: string | null;
  } | null>(null);

  const [filtreMetrique, setFiltreMetrique] = useState("");
  const [filtreSource, setFiltreSource] = useState("");
  const [filtrePeriode, setFiltrePeriode] = useState<Periode>("7j");
  const [page, setPage] = useState(1);
  const [maintenantMs, setMaintenantMs] = useState(() => Date.now());
  const [chargement, setChargement] = useState(true);

  const charger = useCallback(async () => {
    try {
      const [snaps, deliveries, runs, wh] = await Promise.all([
        readSnapshotsWeb(),
        readWebhookDeliveriesWeb(),
        readPollRunsWeb(24),
        lireEtatWebhookApi(),
      ]);
      setSnapshots(snaps);
      const inv = buildInventoryFromSnapshots(snaps, deliveries);
      setInventaire(inv.inventaire);
      setLivraisons(inv.livraisons);
      setVerdictWebhook(wh);
      const cad = analyserCadence({
        passages: runs.map((r) => ({ t: r.ranAt, ok: r.ok })),
        maintenant: new Date(),
      });
      setCadenceInfo({
        gravite: graviteCadence(cad),
        consequence: consequenceCadence(cad),
      });
      setMaintenantMs(Date.now());
    } finally {
      setChargement(false);
    }
  }, []);

  useEffect(() => {
    void charger();
  }, [charger]);

  async function onAbonner() {
    setAbonnementEnCours(true);
    try {
      const r = await abonnerWebhookApi();
      setMsgAbonnement(MESSAGES_ABONNEMENT[r.code] ?? MESSAGES_ABONNEMENT.refus_autre!);
      await charger();
    } finally {
      setAbonnementEnCours(false);
    }
  }

  const maintenant = new Date(maintenantMs);
  const depuis = depuisPourPeriode(periodeValide(filtrePeriode), maintenant);
  const filtrees = snapshots
    .filter((s) => {
      if (filtreMetrique && s.metricType !== filtreMetrique) return false;
      if (filtreSource && s.source !== filtreSource) return false;
      if (depuis && s.recordedAt < depuis) return false;
      return (
        s.valueNumeric !== null ||
        s.valueText !== null ||
        (s.valueJson !== null && s.valueJson !== undefined)
      );
    })
    .sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime());

  const pageEff = pageEffective(page, filtrees.length, TAILLE_PAGE);
  const lignesPage = filtrees.slice((pageEff - 1) * TAILLE_PAGE, pageEff * TAILLE_PAGE);
  const nbPages = Math.max(1, Math.ceil(filtrees.length / TAILLE_PAGE));
  const couverture = bilanCouverture(inventaire);
  const metriquesUniques = [...new Set(snapshots.map((s) => s.metricType))].sort();

  return (
    <main className="shell">
      <div className="carte carte-large">
        <header className="entete">
          <h1>Données & diagnostics</h1>
          <BoutonRafraichirDonnees onRefresh={charger} />
        </header>
        <Onglets actif="/donnees" />

        <RafraichissementAuto onRefresh={() => void charger()} />

        {verdictWebhook && (
          <PanneauWebhook
            verdict={verdictWebhook}
            message={msgAbonnement}
            onAbonner={() => void onAbonner()}
            busy={abonnementEnCours}
          />
        )}

        <div className="colonnes-pc">
          {cadenceInfo && (
            <section>
              <h2>Cadence du poll</h2>
              <p className="hint">
                Statut : <strong>{cadenceInfo.gravite}</strong> — {cadenceInfo.consequence}
              </p>
            </section>
          )}

          <section>
            <h2>Dernières livraisons webhook</h2>
            {livraisons.length === 0 ? (
              <p className="hint">Aucune livraison webhook enregistrée.</p>
            ) : (
              <ul className="alertes">
                {livraisons.slice(0, 15).map((l) => (
                  <li key={l.eventId}>
                    <span className="titre">{l.eventType}</span>
                    <span className="meta">
                      {l.receivedAt.toLocaleString("fr-CA")} · {l.snapshotsWritten} snapshot(s) écrit(s)
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <section>
          <h2>Couverture des signaux confirmés</h2>
          <p className="hint">
            Reçus : {couverture.recus.length} · Manquants : {couverture.manquants.length} · Hors
            liste : {couverture.horsListe.length}
          </p>
          {couverture.manquants.length > 0 && (
            <p className="meta">
              Manquants :{" "}
              {couverture.manquants.map((c) => `${c} (${libelle(metriquePourSignal(c))})`).join(", ")}
            </p>
          )}
        </section>

        <section>
          <h2>Inventaire par métrique</h2>
          {chargement && inventaire.length === 0 ? (
            <p className="hint">Chargement…</p>
          ) : (
            <div className="tableau">
              <table>
                <thead>
                  <tr>
                    <th>Métrique</th>
                    <th>Source</th>
                    <th>Mesures (valides)</th>
                    <th>Dernière</th>
                  </tr>
                </thead>
                <tbody>
                  {inventaire.map((l) => (
                    <tr key={`${l.source}-${l.metricType}-${l.signalCode ?? ""}`}>
                      <td>{libelle(l.metricType)}</td>
                      <td>{nomSource(l.source)}</td>
                      <td>
                        {l.nbMesures} ({l.nbValeurs})
                      </td>
                      <td>
                        {formaterAge((maintenantMs - l.derniere.getTime()) / 60_000)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section>
          <h2>Mesures enregistrées ({filtrees.length})</h2>
          <div className="filtres">
            <label>
              Métrique
              <select
                value={filtreMetrique}
                onChange={(e) => {
                  setFiltreMetrique(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">Toutes</option>
                {metriquesUniques.map((m) => (
                  <option key={m} value={m}>
                    {libelle(m)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Source
              <select
                value={filtreSource}
                onChange={(e) => {
                  setFiltreSource(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">Toutes</option>
                <option value="smartcar">Smartcar</option>
                <option value="toyota_na">Toyota</option>
                <option value="manual">Manuel</option>
              </select>
            </label>
            <label>
              Période
              <select
                value={filtrePeriode}
                onChange={(e) => {
                  setFiltrePeriode(periodeValide(e.target.value));
                  setPage(1);
                }}
              >
                {(Object.keys(PERIODES) as Periode[]).map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() =>
                void telechargerExportCsvApi({
                  metrique: filtreMetrique || undefined,
                  source: filtreSource || undefined,
                  periode: filtrePeriode,
                })
              }
            >
              Exporter CSV
            </button>
          </div>

          <div className="tableau">
            <table>
              <thead>
                <tr>
                  <th>Mesuré le</th>
                  <th>Métrique</th>
                  <th>Source</th>
                  <th>Valeur</th>
                </tr>
              </thead>
              <tbody>
                {lignesPage.map((m) => (
                  <tr key={m.id}>
                    <td>{m.recordedAt.toLocaleString("fr-CA")}</td>
                    <td>{libelle(m.metricType)}</td>
                    <td>{nomSource(m.source)}</td>
                    <td>{valeurAffichable(m)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {nbPages > 1 && (
            <div className="filtres">
              <a rel="prev" href={`?page=${Math.max(1, pageEff - 1)}`} aria-disabled={pageEff <= 1} onClick={(e) => { e.preventDefault(); if (pageEff > 1) setPage((p) => Math.max(1, p - 1)); }}>
                Précédent
              </a>
              <span className="meta">
                Page {pageEff} / {nbPages}
              </span>
              <a rel="next" href={`?page=${Math.min(nbPages, pageEff + 1)}`} aria-disabled={pageEff >= nbPages} onClick={(e) => { e.preventDefault(); if (pageEff < nbPages) setPage((p) => Math.min(nbPages, p + 1)); }}>
                Suivant
              </a>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
