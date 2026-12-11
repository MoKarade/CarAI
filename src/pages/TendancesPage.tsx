// src/pages/TendancesPage.tsx — Schéma, pneus, bail, consommation, courbes liées, carte GPS.

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Onglets } from "@/src/components/ui/Onglets";
import { SelecteurFenetre } from "@/src/components/ui/SelecteurFenetre";
import {
  GraphiqueBail,
  GraphiqueMulti,
  formatDate,
  formatDateHeure,
} from "@/src/components/ui/Graphique";
import { GraphiquesLies, type SerieGraphique } from "@/src/components/ui/GraphiquesLies";
import { SchemaVehicule } from "@/src/components/ui/SchemaVehicule";
import { CarteGoogleVivante } from "@/src/components/ui/CarteGoogleVivante";
import { cleMapsEmbed } from "@/src/components/ui/CarteGoogle";
import { CarteInteractive } from "@/src/components/ui/CarteInteractive";
import { BoutonRafraichirDonnees } from "@/src/components/panels/RafraichissementAuto";
import {
  readBailWeb,
  readLatestStateWeb,
  readSnapshotsWeb,
} from "@/src/services/caraiClient";
import {
  selectDernierEtatStructure,
  selectHistoriqueOdometre,
  selectMetriquesDisponibles,
  selectPositions,
  selectSerieCourbe,
  selectSerieEtat,
  selectSerieNumerique,
  selectSeriesPneus,
} from "@/src/services/vehicleSelectors";
import { mediane } from "@/lib/vehicle/alertes";
import {
  decimalesPour,
  estMuette,
  sousEchantillonner,
  traceBail,
  traceMulti,
} from "@/lib/vehicle/analysePure";
import { capaciteBatterieKwh } from "@/lib/vehicle/capacite";
import { calculerConsommation, serieConsommation } from "@/lib/vehicle/consommation";
import {
  comparerAutonomie,
  kmParJourDeSemaine,
  projeterPneu,
} from "@/lib/vehicle/deductions";
import { construireEtatSchema } from "@/lib/vehicle/etatSchemaPure";
import {
  DEFAUT_TENDANCES,
  RACCOURCIS_GLISSANTS,
  analyserFenetre,
} from "@/lib/vehicle/fenetre";
import { MESSAGE_BAIL_NON_RENSEIGNE, calculerEtatBail, resumerBail } from "@/lib/vehicle/lease";
import { FENETRE_PREVISION_JOURS, previsionFinDeMois, type PrevisionFinDeMois } from "@/lib/vehicle/prevision";
import { libelle } from "@/lib/vehicle/statePure";
import type { Bail } from "@/lib/vehicle/configPure";
import type { VehicleSnapshot } from "@/lib/db/types";
import type { EtatVehicule } from "@/lib/vehicle/statePure";

function ConsommationReelle({ conso }: { conso: ReturnType<typeof calculerConsommation> }) {
  return (
    <div>
      {conso.kwhPar100km !== null ? (
        <p className="lead">
          Consommation mesurée : <strong>{conso.kwhPar100km.toFixed(1)} kWh/100 km</strong>{" "}
          ({Math.round(conso.kmTotal)} km sur {conso.nbSegments} trajet{conso.nbSegments > 1 ? "s" : ""}).
        </p>
      ) : (
        <p className="hint">Pas assez de trajets exploitables sur cette période.</p>
      )}
    </div>
  );
}

function PrevisionDuMois({ prevision }: { prevision: PrevisionFinDeMois }) {
  return (
    <div className="prevision-mois">
      {prevision.disponible ? (
        <>
          <p className="lead">
            Fin de mois estimée : {Math.round(prevision.kmMin)}–{Math.round(prevision.kmMax)} km (
            {Math.round(prevision.kwhCentral)} kWh à {prevision.kwhPar100km.toFixed(1)} kWh/100 km).
          </p>
          <p className="hint">
            Projection en énergie et kilomètres uniquement : aucun prix du kWh n’est mesuré par la voiture.
          </p>
        </>
      ) : (
        <>
          <p className="hint">{prevision.raison}</p>
          <p className="hint">
            Cette projection reste exprimée en kWh et km (aucun prix du kWh n’est mesuré par la voiture).
          </p>
        </>
      )}
    </div>
  );
}

// La ZONE PARCOURUE
function Trajet({
  positions,
  cleEmbed,
}: {
  positions: Array<{ lat: number; lng: number; t: Date }>;
  cleEmbed: string | null;
}) {
  if (positions.length === 0) return null;
  return (
    <section>
      <h2>Zone de circulation</h2>
      {cleEmbed ? (
        <CarteGoogleVivante
          points={positions.map((p) => ({ lat: p.lat, lng: p.lng }))}
          cle={cleEmbed}
          legende={<span>Relevés GPS sur la période</span>}
        >
          <CarteInteractive points={positions} sansChemin />
        </CarteGoogleVivante>
      ) : (
        <CarteInteractive points={positions} sansChemin />
      )}
    </section>
  );
}

const TendancesRefreshContext = createContext<() => void>(() => {});

function BoutonRafraichir() {
  const onRefresh = useContext(TendancesRefreshContext);
  return <BoutonRafraichirDonnees onRefresh={onRefresh} />;
}

export function TendancesPage({ search }: { search: string }) {
  const [snapshots, setSnapshots] = useState<VehicleSnapshot[]>([]);
  const [etat, setEtat] = useState<EtatVehicule | null>(null);
  const [bail, setBail] = useState<Bail | null>(null);
  const [maintenantMs, setMaintenantMs] = useState(() => Date.now());
  const [chargement, setChargement] = useState(true);
  const [erreur, setErreur] = useState<string | null>(null);

  const charger = useCallback(async () => {
    try {
      const [{ etat: e }, snaps, b] = await Promise.all([
        readLatestStateWeb(),
        readSnapshotsWeb(),
        readBailWeb(),
      ]);
      setErreur(null);
      setEtat(e);
      setSnapshots(snaps);
      setBail(b);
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

  const maintenant = new Date(maintenantMs);
  const sp = new URLSearchParams(search);
  const fenetre = analyserFenetre(
    {
      periode: sp.get("periode") ?? undefined,
      du: sp.get("du") ?? undefined,
      au: sp.get("au") ?? undefined,
    },
    maintenant,
    { raccourcis: RACCOURCIS_GLISSANTS, defaut: DEFAUT_TENDANCES },
  );

  const pneus = selectSeriesPneus(snapshots, { depuis: fenetre.depuis });
  const etatSchema = etat
    ? construireEtatSchema({
        etat,
        seriesRoues: pneus.series,
        uniteRoues: pneus.unite,
        maintenant,
      })
    : null;
  const tracePneus = traceMulti(
    pneus.series.map((s) => ({ libelle: s.libelle, points: sousEchantillonner(s.points, 200) })),
  );

  const projectionsPneus = pneus.series
    .map((s) => {
      const dernier = s.points[s.points.length - 1];
      if (!dernier) return null;
      const autres = pneus.series
        .filter((o) => o.libelle !== s.libelle)
        .map((o) => o.points[o.points.length - 1]?.valeur)
        .filter((v): v is number => typeof v === "number");
      const med = mediane(autres);
      if (med === null) return null;
      return projeterPneu({
        libelle: s.libelle,
        serie: s.points,
        pressionActuelleKpa: dernier.valeur,
        medianeAutresKpa: med,
        maintenant,
      });
    })
    .filter((p): p is NonNullable<typeof p> => p !== null);

  const odoJour = selectHistoriqueOdometre(snapshots, { granularite: "jour" });
  const bailEtat = bail
    ? calculerEtatBail({ bail, historiqueOdometre: odoJour, maintenant })
    : null;
  const traceDuBail = bailEtat ? traceBail({ etat: bailEtat, historique: odoJour }) : null;

  const odoBrutFenetre = selectHistoriqueOdometre(snapshots, {
    debut: fenetre.depuis,
    granularite: "brut",
  });
  const socFenetre = selectSerieNumerique(snapshots, "battery_soc", {
    depuis: fenetre.depuis,
    jusqu: fenetre.jusqu,
  });
  const capacite = etat ? capaciteBatterieKwh(etat) : null;
  const conso = calculerConsommation({
    odometre: odoBrutFenetre,
    socs: socFenetre.points.map((p) => ({ t: p.t, pourcent: p.valeur })),
    capaciteKwh: capacite,
  });
  const pointsConso = serieConsommation(conso);

  const debutPrevision = new Date(
    maintenant.getTime() - FENETRE_PREVISION_JOURS * 86_400_000,
  );
  const odo30j = selectHistoriqueOdometre(snapshots, { debut: debutPrevision, granularite: "brut" });
  const soc30j = selectSerieNumerique(snapshots, "battery_soc", { depuis: debutPrevision });
  const conso30j = calculerConsommation({
    odometre: odo30j,
    socs: soc30j.points.map((p) => ({ t: p.t, pourcent: p.valeur })),
    capaciteKwh: capacite,
  });
  const prevision = previsionFinDeMois({
    odometre: odo30j,
    kwhParCentKm: conso30j.kwhPar100km,
    maintenant,
  });

  const autMesure = etat?.mesures.find((m) => m.metricType === "battery_range")?.valueNumeric ?? null;
  const socMesure = etat?.mesures.find((m) => m.metricType === "battery_soc")?.valueNumeric ?? null;
  const autonomieComparee =
    socMesure !== null && autMesure !== null && capacite
      ? comparerAutonomie({
          socPourcent: socMesure,
          autonomieAnnonceeKm: autMesure,
          capaciteKwh: capacite,
          consommationKwhPar100km: conso.kwhPar100km,
        })
      : null;

  const joursSemaine = kmParJourDeSemaine(odoBrutFenetre);

  const metriques = selectMetriquesDisponibles(snapshots, { depuis: fenetre.depuis }).filter(
    (m) => !estMuette(m),
  );
  const courbes = metriques
    .filter((m) => m.forme === "numerique")
    .map((m) => ({
      m,
      sc: selectSerieCourbe(snapshots, m.metricType, {
        depuis: fenetre.depuis,
        jusqu: fenetre.jusqu,
        maintenant,
      }),
    }))
    .filter((x) => x.sc.points.length > 0);

  const seriesLiees: SerieGraphique[] = [
    ...(pointsConso.length > 0
      ? [
          {
            id: "consommation",
            titre: "Consommation mesurée",
            unite: "kWh/100 km",
            points: pointsConso,
            decimales: decimalesPour(
              Math.min(...pointsConso.map((p) => p.valeur)),
              Math.max(...pointsConso.map((p) => p.valeur)),
            ),
            teinte: 0,
          },
        ]
      : []),
    ...courbes.map((c, i) => ({
      id: c.m.metricType,
      titre: libelle(c.m.metricType),
      unite: c.sc.unite,
      points: c.sc.points,
      decimales: decimalesPour(
        Math.min(...c.sc.points.map((p) => p.valeur)),
        Math.max(...c.sc.points.map((p) => p.valeur)),
      ),
      teinte: i + 1,
    })),
  ];

  const positions = selectPositions(snapshots, { depuis: fenetre.depuis });
  const cleEmbed = cleMapsEmbed();

  return (
    <TendancesRefreshContext.Provider value={() => void charger()}>
      <main className="shell">
      <div className="carte carte-large">
        <header className="entete">
          <h1>Tendances</h1>
          <BoutonRafraichir />
        </header>
        <Onglets actif="/tendances" />

        {erreur && <p className="alerte" role="alert">{erreur}</p>}

        <SelecteurFenetre
          fenetre={fenetre}
          base="/tendances"
          raccourcis={RACCOURCIS_GLISSANTS}
          defaut={DEFAUT_TENDANCES}
        />

        {chargement && snapshots.length === 0 ? (
          <p className="hint" role="status">Chargement des tendances…</p>
        ) : (
          <>
            <div className="colonnes-pc">
              <section>
                <h2>Consommation réelle</h2>
                <ConsommationReelle conso={conso} />
                <PrevisionDuMois prevision={prevision} />
              </section>

              <section>
                <h2>Le véhicule maintenant</h2>
                {etatSchema ? (
                  <SchemaVehicule etat={etatSchema} />
                ) : (
                  <p className="hint">État du véhicule en attente de mesures.</p>
                )}
              </section>
            </div>

            <div className="colonnes-pc">
              <section>
                <h2>Ce que ça permet de déduire</h2>
                {autonomieComparee ? (
                  <p className="hint">
                    Autonomie annoncée : {Math.round(autonomieComparee.annonceeKm)} km · Estimée selon ta
                    conso : {Math.round(autonomieComparee.reelleKm)} km (écart{" "}
                    {Math.round(autonomieComparee.ecartPourcent)} %)
                  </p>
                ) : (
                  <p className="hint">Comparaison d’autonomie en attente de trajets suffisants.</p>
                )}
                {projectionsPneus.length > 0 && (
                  <ul className="alertes">
                    {projectionsPneus.map((pr) => (
                      <li key={pr.libelle} className="avertissement">
                        <span className="titre">{pr.libelle}</span>
                        <span className="meta">
                          Perte ~{pr.perteParSemaineKpa.toFixed(1)} kPa/semaine (R² {pr.r2.toFixed(2)})
                          {pr.seuilAtteintLe ? ` · seuil vers le ${formatDate.format(pr.seuilAtteintLe)}` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <ul className="tuiles">
                  {joursSemaine.map((j) => (
                    <li key={j.libelle} className="tuile">
                      <span className="tuile-etiquette">{j.libelle}</span>
                      <strong className="tuile-valeur">
                        {j.nbJours > 0 ? `${Math.round(j.moyenneKm)} km` : "—"}
                      </strong>
                      <span className="meta">{j.nbJours} j observés</span>
                    </li>
                  ))}
                </ul>
              </section>

              <section>
                <h2>Trajectoire du bail</h2>
                {bailEtat && traceDuBail ? (
                  <>
                    <p className="lead">{resumerBail(bailEtat)}</p>
                    <GraphiqueBail
                      trace={traceDuBail}
                      resume={resumerBail(bailEtat)}
                      debut={bailEtat.debutBail}
                      fin={bailEtat.finBail}
                      limites={bailEtat.limites}
                    />
                  </>
                ) : (
                  <p className="hint">{MESSAGE_BAIL_NON_RENSEIGNE}</p>
                )}
              </section>
            </div>

            <section>
              <h2>Évolution</h2>
              {pointsConso.length === 0 && (
                <p className="hint">
                  Pas de courbe de consommation sur cette période (trop peu de trajets avec deux relevés de batterie).
                </p>
              )}
              {tracePneus && (
                <>
                  <h3>Pression des quatre pneus ({pneus.unite ?? "kPa"})</h3>
                  <GraphiqueMulti
                    titre={`Pression des quatre pneus (${pneus.unite ?? "kPa"})`}
                    trace={tracePneus}
                    unite={pneus.unite ?? "kPa"}
                  />
                </>
              )}
              {seriesLiees.length > 0 && <GraphiquesLies series={seriesLiees} />}
            </section>

            <Trajet positions={positions} cleEmbed={cleEmbed} />

            {metriques
              .filter((m) => m.forme === "etat")
              .slice(0, 6)
              .map((m) => {
                const se = selectSerieEtat(snapshots, m.metricType, { depuis: fenetre.depuis });
                if (se.changements.length === 0) return null;
                return (
                  <section key={m.metricType}>
                    <h2>{libelle(m.metricType)}</h2>
                    <ul className="alertes">
                      {se.changements.slice(-10).reverse().map((c, idx) => (
                        <li key={idx}>
                          <span className="titre">{c.valeur}</span>
                          <span className="meta">{formatDateHeure.format(c.t)}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}

            {metriques
              .filter((m) => m.forme === "structure" && m.metricType !== "tire_pressure")
              .slice(0, 4)
              .map((m) => {
                const st = selectDernierEtatStructure(snapshots, m.metricType);
                if (!st) return null;
                return (
                  <section key={m.metricType}>
                    <h2>{libelle(m.metricType)}</h2>
                    <ul className="alertes">
                      {st.feuilles.slice(0, 12).map((f) => (
                        <li key={f.chemin}>
                          <span className="titre">{f.chemin}</span>
                          <span className="meta">{f.valeur}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
          </>
        )}
      </div>
    </main>
    </TendancesRefreshContext.Provider>
  );
}
