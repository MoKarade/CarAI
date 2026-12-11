// src/pages/ActivitePage.tsx — Fil mixte trajets + recharges + carte + coûts mensuels.

import { useCallback, useEffect, useState } from "react";
import { Onglets } from "@/src/components/ui/Onglets";
import { SelecteurFenetre } from "@/src/components/ui/SelecteurFenetre";
import { MontantPrix } from "@/src/components/ui/Montant";
import { CarteGoogleVivante } from "@/src/components/ui/CarteGoogleVivante";
import { cleMapsEmbed } from "@/src/components/ui/CarteGoogle";
import { CarteInteractive } from "@/src/components/ui/CarteInteractive";
import { InfoTap, Pastille } from "@/src/components/ui/Pastille";
import { FormulaireNommerLieu, type EtatNommage } from "@/src/components/panels/FormulaireNommerLieu";
import { BoutonRafraichirDonnees } from "@/src/components/panels/RafraichissementAuto";
import {
  nommerPointsApi,
  readBailWeb,
  readLatestStateWeb,
  readLieuxWeb,
  readSnapshotsWeb,
  saveLieuxWeb,
} from "@/src/services/caraiClient";
import { navigateTo } from "@/src/services/navigation";
import {
  selectHistoriqueOdometre,
  selectPositions,
} from "@/src/services/vehicleSelectors";
import { estVrai } from "@/lib/vehicle/alertes";
import { kmEntre } from "@/lib/vehicle/bilan";
import { capaciteBatterieKwh } from "@/lib/vehicle/capacite";
import {
  estimerBorne,
  libelleEstimationBorne,
  reconstituerCharges,
  type PointCharge,
  type PointSoc,
} from "@/lib/vehicle/charges";
import {
  consommationReference,
  coutParCentKm,
} from "@/lib/vehicle/coutParKm";
import {
  FUSEAU_MARC,
  RACCOURCIS_ACTIVITE,
  RACCOURCI_AUJOURDHUI,
  analyserFenetre,
  instantDansLaFenetre,
} from "@/lib/vehicle/fenetre";
import { construireFil } from "@/lib/vehicle/fil";
import { ajouterLieuNomme } from "@/lib/vehicle/nommerLieu";
import { cleGeo, formaterCoordonnee } from "@/lib/vehicle/positionPure";
import {
  lieuDeLaPosition,
  positionPendant,
  prixSession,
  rechargesParMois,
  totaliserPrix,
} from "@/lib/vehicle/tarifsBornes";
import {
  decouperTrajets,
  formaterDuree,
  jugerConcordance,
  lienItineraire,
  reconcilier,
  type VerdictConcordance,
} from "@/lib/vehicle/trajets";
import type { Bail, Lieu } from "@/lib/vehicle/configPure";
import type { VehicleSnapshot } from "@/lib/db/types";
import type { EtatVehicule } from "@/lib/vehicle/statePure";

const heureFmt = new Intl.DateTimeFormat("fr-CA", {
  timeZone: FUSEAU_MARC,
  hour: "2-digit",
  minute: "2-digit",
});

function resumeConcordance(v: VerdictConcordance): string {
  switch (v.genre) {
    case "sans-compteur":
      return v.nbReleves === 0
        ? "Concordance : aucun relevé odomètre sur la période"
        : `Concordance : ${v.nbReleves} seul relevé odomètre (minimum 2)`;
    case "concorde":
      return `Concordance : compteur ${Math.round(v.kmCompteur)} km ≈ trajets ${Math.round(v.kmTrajets)} km`;
    case "manque":
      return `Concordance : ${Math.round(v.ecartKm)} km roulés sans position publiée`;
    case "surplus":
      return `Concordance : +${Math.round(v.ecartKm)} km sur les trajets vs compteur`;
  }
}

function Journee({
  jour,
  trajetsFenetre,
  positions,
  lieux,
  bail,
  nomPoint,
  onVoirTrajet,
  nommerLieu,
}: {
  jour: ReturnType<typeof construireFil>[number];
  trajetsFenetre: ReturnType<typeof decouperTrajets>;
  positions: ReturnType<typeof selectPositions>;
  lieux: Lieu[];
  bail: Bail | null;
  nomPoint: (p: { lat: number; lng: number }) => string;
  onVoirTrajet: (idx: number) => void;
  nommerLieu: (form: FormData) => Promise<EtatNommage>;
}) {
  return (
    <section className="jour-fil">
      <h2>{jour.cle}</h2>
      <ul className="alertes">
        {jour.evenements.map((ev, i) => {
          if (ev.genre === "trajet") {
            const t = ev.trajet;
            const idx = trajetsFenetre.indexOf(t);
            return (
              <li key={`t-${i}`}>
                <span className="titre">
                  {heureFmt.format(t.debut)} · {nomPoint(t.depart)} → {nomPoint(t.arrivee)}
                </span>
                <span className="meta">
                  {t.distanceEstimee ? "~" : ""}
                  {Math.round(t.distanceKm * 10) / 10} km · {formaterDuree(t.dureeMinutes)}
                  {t.dureeEstFenetre ? " (fenêtre)" : ""}
                </span>
                <button
                  type="button"
                  className="lien-bouton"
                  onClick={() => idx >= 0 && onVoirTrajet(idx)}
                >
                  Voir sur la carte
                </button>
              </li>
            );
          }
          const c = ev.session;
          const position = positionPendant(c, positions);
          const lieu = lieuDeLaPosition(position, lieux);
          const nomLieu = lieu?.nom ?? null;
          const borne = estimerBorne(c);
          const prix = prixSession({
            dureeMinutes: c.dureeMinutes,
            energieKwh: c.energieKwh,
            lieu,
            tarifKwh: bail?.tarifKwh ?? null,
            puissanceKw: borne?.puissanceKw ?? null,
            bornesEstimees: c.bornesEstimees,
          });
          return (
            <li key={`c-${i}`}>
              <span className="titre">
                {heureFmt.format(c.debut)} · Recharge {c.socDebut ?? "?"}% → {c.socFin ?? "?"}%
                {nomLieu ? ` · ${nomLieu}` : ""}
              </span>
              <span className="meta">
                {formaterDuree(c.dureeMinutes)}
                {c.energieKwh !== null && (
                  <span> · ~{c.energieKwh.toFixed(1)} kWh déduite du % de batterie</span>
                )}
                {borne ? ` · ${libelleEstimationBorne(c)}` : ""}
              </span>
              <Pastille
                ton={prix.qualite === "mesure" ? "ok" : prix.qualite === "estime" ? "estime" : "neutre"}
              >
                {prix.montant !== null
                  ? `${prix.qualite === "estime" ? "~" : ""}${prix.montant.toFixed(2)} $`
                  : "Coût inconnu"}
              </Pastille>
              {prix.explication && (
                <InfoTap resume="Détail du tarif">
                  <p>{prix.explication} (énergie déduite du % de batterie et de la capacité nominale).</p>
                </InfoTap>
              )}
              {nomLieu === null && position !== null && (
                <FormulaireNommerLieu position={position} onSave={nommerLieu} />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function ActivitePage({ search }: { search: string }) {
  const [snapshots, setSnapshots] = useState<VehicleSnapshot[]>([]);
  const [etat, setEtat] = useState<EtatVehicule | null>(null);
  const [bail, setBail] = useState<Bail | null>(null);
  const [lieux, setLieux] = useState<Lieu[]>([]);
  const [nomsGeo, setNomsGeo] = useState<Map<string, string>>(new Map());
  const [selectedTrajetIdx, setSelectedTrajetIdx] = useState(0);
  const [maintenantMs, setMaintenantMs] = useState(() => Date.now());
  const [chargement, setChargement] = useState(true);
  const [erreur, setErreur] = useState<string | null>(null);

  const charger = useCallback(async () => {
    try {
      const [{ etat: e }, snaps, b, lx] = await Promise.all([
        readLatestStateWeb(),
        readSnapshotsWeb(),
        readBailWeb(),
        readLieuxWeb(),
      ]);
      setErreur(null);
      setEtat(e);
      setSnapshots(snaps);
      setBail(b);
      setLieux(lx);
      setMaintenantMs(Date.now());
    } catch (err) {
      setErreur(err instanceof Error ? err.message : "Lecture impossible.");
    } finally {
      setChargement(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void charger();
    });
  }, [charger]);

  const sp = new URLSearchParams(search);
  const fenetre = analyserFenetre(
    {
      periode: sp.get("periode") ?? undefined,
      du: sp.get("du") ?? undefined,
      au: sp.get("au") ?? undefined,
    },
    new Date(maintenantMs),
    { raccourcis: RACCOURCIS_ACTIVITE, defaut: RACCOURCI_AUJOURDHUI },
  );

  const positions = selectPositions(snapshots);
  const odo = selectHistoriqueOdometre(snapshots, { granularite: "brut" });
  const tousTrajets = decouperTrajets(positions, { historiqueOdometre: odo });
  const trajetsFenetre = tousTrajets.filter((t) => instantDansLaFenetre(t.debut, fenetre));

  useEffect(() => {
    const extremites = trajetsFenetre.flatMap((t) => [t.depart, t.arrivee]);
    if (extremites.length === 0) return;
    void nommerPointsApi(extremites).then((map) => setNomsGeo(map));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshots, search]);

  const capacite = etat ? capaciteBatterieKwh(etat) : null;
  const etatChargePts: PointCharge[] = snapshots
    .filter((s) => s.metricType === "charging_status" && (s.valueText !== null || s.valueNumeric !== null))
    .map((s) => ({ t: s.recordedAt, enCharge: estVrai(s.valueText ?? String(s.valueNumeric ?? "")) }));
  const socPts: PointSoc[] = snapshots
    .filter((s) => s.metricType === "battery_soc" && s.valueNumeric !== null)
    .map((s) => ({ t: s.recordedAt, pourcent: s.valueNumeric as number }));

  const toutesCharges = reconstituerCharges({
    etatsCharge: etatChargePts,
    socs: socPts,
    historiqueOdometre: odo,
    capaciteKwh: capacite,
    tarifKwh: bail?.tarifKwh ?? null,
  });

  const chargesFenetre = toutesCharges.filter((c) => instantDansLaFenetre(c.debut, fenetre));

  const prixParSession = chargesFenetre.map((c) =>
    prixSession({
      dureeMinutes: c.dureeMinutes,
      energieKwh: c.energieKwh,
      lieu: lieuDeLaPosition(positionPendant(c, positions), lieux),
      tarifKwh: bail?.tarifKwh ?? null,
      puissanceKw: estimerBorne(c)?.puissanceKw ?? null,
      bornesEstimees: c.bornesEstimees,
    }),
  );

  const prixToutes = toutesCharges.map((c) => ({
    debut: c.debut,
    energieKwh: c.energieKwh,
    prix: prixSession({
      dureeMinutes: c.dureeMinutes,
      energieKwh: c.energieKwh,
      lieu: lieuDeLaPosition(positionPendant(c, positions), lieux),
      tarifKwh: bail?.tarifKwh ?? null,
      puissanceKw: estimerBorne(c)?.puissanceKw ?? null,
      bornesEstimees: c.bornesEstimees,
    }),
  }));
  const moisCharges = rechargesParMois(prixToutes, FUSEAU_MARC);
  const fil = construireFil({ trajets: trajetsFenetre, sessions: chargesFenetre, fuseau: FUSEAU_MARC });

  const maintenant = new Date(maintenantMs);
  const debutKm = fenetre.depuis ?? odo[0]?.mesureLe ?? maintenant;
  const finKm = fenetre.jusqu ?? maintenant;
  const kmCompteurFenetre = kmEntre(odo, debutKm, finKm);
  const kmTotal = kmCompteurFenetre ?? trajetsFenetre.reduce((s, t) => s + t.distanceKm, 0);
  const bilan = reconcilier(trajetsFenetre, odo, fenetre.depuis ?? null);
  const v = jugerConcordance(bilan);
  const energieTotale = chargesFenetre.reduce((s, c) => s + (c.energieKwh ?? 0), 0);
  const derniereNumerique = (metrique: string): number | null =>
    etat?.mesures.find((m) => m.metricType === metrique)?.valueNumeric ?? null;
  const coutCentKm = coutParCentKm({
    totaux: totaliserPrix(prixParSession),
    kmParcourus: kmTotal,
    kwhObserve: energieTotale,
    consoReferenceKwhParCentKm: consommationReference({
      capaciteKwh: capacite,
      autonomieKm: derniereNumerique("battery_range"),
      socPourcent: derniereNumerique("battery_soc"),
    }),
  });

  const cleEmbed = cleMapsEmbed();
  const trajetActif = trajetsFenetre[selectedTrajetIdx] ?? trajetsFenetre[trajetsFenetre.length - 1] ?? null;

  const nomPoint = (p: { lat: number; lng: number }): string => {
    const lieu = lieuDeLaPosition(p, lieux);
    if (lieu) return lieu.nom;
    const geo = nomsGeo.get(cleGeo(p.lat, p.lng));
    if (geo) return geo;
    return `${formaterCoordonnee(p.lat)}, ${formaterCoordonnee(p.lng)}`;
  };

  async function nommerLieu(form: FormData): Promise<EtatNommage> {
    const res = ajouterLieuNomme(lieux, {
      nom: String(form.get("nom") ?? ""),
      lat: Number(form.get("lat")),
      lng: Number(form.get("lng")),
      mode: String(form.get("mode") ?? "") || null,
      tarif: form.get("tarif") ? Number(form.get("tarif")) : null,
    });
    if (!res.ok) return { erreur: res.erreur };
    try {
      await saveLieuxWeb(res.lieux);
      setLieux(res.lieux);
      return { ok: res.message };
    } catch {
      return { erreur: "Impossible d'enregistrer ce lieu dans Firestore." };
    }
  }

  return (
    <main className="shell">
      <div className="carte carte-large">
        <header className="entete">
          <h1>Activité</h1>
          <BoutonRafraichirDonnees onRefresh={charger} />
        </header>
        <Onglets actif="/activite" />

        {erreur && <p className="alerte" role="alert">{erreur}</p>}

        <SelecteurFenetre
          fenetre={fenetre}
          base="/activite"
          raccourcis={RACCOURCIS_ACTIVITE}
          defaut={RACCOURCI_AUJOURDHUI}
        />

        {moisCharges.length > 0 && (
          <section className="tuiles">
            {moisCharges.slice(0, 3).map((m) => (
              <div key={m.cle} className="tuile">
                <span className="tuile-etiquette">{m.cle}</span>
                <MontantPrix mesure={m.mesure} estime={m.estime} />
                <span className="meta">{m.nbSessions} session{m.nbSessions > 1 ? "s" : ""}</span>
              </div>
            ))}
            {coutCentKm && (
              <div className="tuile">
                <span className="tuile-etiquette">Coût / 100 km</span>
                <strong className="tuile-valeur">
                  {`~${coutCentKm.totalParCentKm.toFixed(2)} $`}
                </strong>
                <span className="meta">
                  {coutCentKm.couverture !== null
                    ? `Couverture ~${Math.round(coutCentKm.couverture * 100)} %`
                    : `${Math.round(coutCentKm.kmParcourus)} km observés`}
                </span>
              </div>
            )}
          </section>
        )}

        {trajetActif && (
          <section>
            <h2>
              Carte du trajet ({nomPoint(trajetActif.depart)} → {nomPoint(trajetActif.arrivee)})
            </h2>
            {cleEmbed ? (
              <CarteGoogleVivante
                points={trajetActif.points}
                cle={cleEmbed}
                legende={<span>Trajet sélectionné</span>}
              >
                <CarteInteractive points={trajetActif.points} cheminInconnu />
              </CarteGoogleVivante>
            ) : (
              <CarteInteractive points={trajetActif.points} cheminInconnu />
            )}
            <p className="hint">
              <a href={lienItineraire(trajetActif)} target="_blank" rel="noreferrer">
                Ouvrir l’itinéraire dans Google Maps
              </a>
            </p>
          </section>
        )}

        {chargement && snapshots.length === 0 ? (
          <p className="hint" role="status">Chargement de l’activité…</p>
        ) : fil.length === 0 ? (
          <p className="hint">
            Aucun trajet ni recharge sur cette période.{" "}
            <a className="lien-action" href="/activite?periode=tout" onClick={(e) => { e.preventDefault(); navigateTo("/activite?periode=tout"); }}>
              Voir tout l’historique
            </a>{" "}
            ou{" "}
            <a className="lien-action" href="/activite?periode=7j" onClick={(e) => { e.preventDefault(); navigateTo("/activite?periode=7j"); }}>
              les 7 derniers jours
            </a>
            .
          </p>
        ) : (
          <div className="colonnes-pc">
            {fil.map((jour) => (
              <Journee
                key={jour.cle}
                jour={jour}
                trajetsFenetre={trajetsFenetre}
                positions={positions}
                lieux={lieux}
                bail={bail}
                nomPoint={nomPoint}
                onVoirTrajet={setSelectedTrajetIdx}
                nommerLieu={nommerLieu}
              />
            ))}
          </div>
        )}

        <details className="replie concordance">
          <summary>{resumeConcordance(v)}</summary>
          <p className="hint">
            {v.genre === "sans-compteur"
              ? `Il faut au moins deux relevés d’odomètre pour comparer au GPS (${v.nbReleves} relevé trouvé).`
              : v.genre === "concorde"
                ? `Le compteur (${Math.round(v.kmCompteur)} km) et les trajets reconstitués (${Math.round(v.kmTrajets)} km) concordent.`
                : v.genre === "manque"
                  ? `Le compteur indique ${Math.round(v.kmCompteur)} km contre ${Math.round(v.kmTrajets)} km sur les trajets (écart de ${Math.round(v.ecartKm)} km).`
                  : `Les trajets totalisent ${Math.round(v.kmTrajets)} km contre ${Math.round(v.kmCompteur)} km au compteur (surplus de ${Math.round(v.ecartKm)} km).`}
          </p>
        </details>
      </div>
    </main>
  );
}
