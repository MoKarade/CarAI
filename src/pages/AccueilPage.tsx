// src/pages/AccueilPage.tsx — Accueil dense « style constructeur ».

import { useCallback, useEffect, useState } from "react";
import { Onglets } from "@/src/components/ui/Onglets";
import { InfoTap, Pastille, Pastilles } from "@/src/components/ui/Pastille";
import { Jauge } from "@/src/components/ui/Jauge";
import { BoutonRafraichir } from "@/src/components/ui/BoutonRafraichir";
import { Carte } from "@/src/components/ui/Carte";
import { CarteGoogle, cleMapsEmbed } from "@/src/components/ui/CarteGoogle";
import { GraphiqueBail, GraphiqueDouble } from "@/src/components/ui/Graphique";
import { SchemaVehicule } from "@/src/components/ui/SchemaVehicule";
import { SchemaInteractif } from "@/src/components/ui/SchemaInteractif";
import { VueVoiture3D } from "@/src/components/ui/VueVoiture3D";
import { MontantPrix } from "@/src/components/ui/Montant";
import {
  IcoCalendrier,
  IcoHorloge,
  IcoPiece,
} from "@/src/components/ui/Icones";
import {
  lireBailFinanceAiApi,
  readBailWeb,
  readLatestStateWeb,
  readLieuxWeb,
  readSnapshotsWeb,
  readWebhookDeliveriesWeb,
  type LeaseFinanceAIData,
} from "@/src/services/caraiClient";
import { navigateTo } from "@/src/services/navigation";
import {
  selectHistoriqueOdometre,
  selectPositions,
  selectSerieNumerique,
  selectSeriesPneus,
} from "@/src/services/vehicleSelectors";
import {
  construireAlertes,
  estVrai,
  referencesDepuisSeries,
  type Alerte,
} from "@/lib/vehicle/alertes";
import { classerPanne, messagePanne, type TypePanne } from "@/lib/panne";
import { recommander, type Recommandation } from "@/lib/vehicle/recommandation";
import {
  sousEchantillonner,
  traceBail,
  traceDouble,
} from "@/lib/vehicle/analysePure";
import {
  calculerBilan,
  debutDuMoisLocal,
  FENETRE_KM_JOURS,
  kmSurFenetre,
} from "@/lib/vehicle/bilan";
import { composerVue } from "@/lib/vehicle/carte";
import { capaciteBatterieKwh } from "@/lib/vehicle/capacite";
import {
  estimerBorne,
  etatBandeauCharge,
  reconstituerCharges,
  statutDeCharge,
  type PointCharge,
  type PointSoc,
} from "@/lib/vehicle/charges";
import { construireEtatSchema } from "@/lib/vehicle/etatSchemaPure";
import {
  MESSAGE_BAIL_NON_RENSEIGNE,
  calculerEtatBail,
  libelleDepassementProjete,
  resumerBail,
} from "@/lib/vehicle/lease";
import { messageBail } from "@/lib/vehicle/messageBail";
import { paiementsBail } from "@/lib/vehicle/paiementsBail";
import { construirePointsVoiture } from "@/lib/vehicle/pointsAccueil";
import { lienCarte } from "@/lib/vehicle/positionPure";
import {
  formaterAge,
  mesuresPour,
  tonFraicheur,
  type EtatVehicule,
} from "@/lib/vehicle/statePure";
import {
  lieuDeLaPosition,
  positionPendant,
  prixSession,
  totaliserPrix,
} from "@/lib/vehicle/tarifsBornes";
import type { Bail, Lieu } from "@/lib/vehicle/configPure";
import type { VehicleSnapshot } from "@/lib/db/types";

const FUSEAU = "America/Toronto";
const FENETRE_CHARGE_JOURS = 14;
const ZOOM_CARTE = 15;

const km0 = (n: number) => Math.round(n).toLocaleString("fr-CA");
const formatHeure = new Intl.DateTimeFormat("fr-CA", {
  timeZone: FUSEAU,
  hour: "2-digit",
  minute: "2-digit",
});
const formatJour = new Intl.DateTimeFormat("fr-CA", {
  timeZone: FUSEAU,
  weekday: "short",
  day: "numeric",
  month: "short",
});

function dureeCourte(minutes: number): string {
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const reste = m % 60;
  return reste === 0 ? `${h} h` : `${h} h ${String(reste).padStart(2, "0")}`;
}

function DerniereMaj({ instant, maintenantMs }: { instant: Date | null; maintenantMs: number }) {
  const minutes = instant === null ? null : (maintenantMs - instant.getTime()) / 60_000;
  return (
    <div className="maj">
      <Pastilles>
        <Pastille ton={tonFraicheur(minutes)} icone={<IcoHorloge taille={13} />}>
          {instant === null || minutes === null
            ? "Aucune donnée reçue du véhicule"
            : `Mis à jour ${formaterAge(minutes)} · ${
                minutes < 24 * 60
                  ? formatHeure.format(instant)
                  : `${formatJour.format(instant)} ${formatHeure.format(instant)}`
              }`}
        </Pastille>
        <InfoTap resume="Ce que veut dire cette heure">
          <p>
            C’est l’instant du relevé le plus récent produit par la voiture — pas l’heure
            où CarAI l’a reçu. Toyota rafraîchit les données aux 30–60 min. Au-delà de 6 h,
            consulte <a href="/donnees" onClick={(e) => { e.preventDefault(); navigateTo("/donnees"); }}>Données</a>.
          </p>
        </InfoTap>
      </Pastilles>
    </div>
  );
}

interface EtatChargeAccueil {
  etat: EtatVehicule;
  snapshots: VehicleSnapshot[];
  bailTermes: Bail | null;
  lieux: Lieu[];
  lectureBail: LeaseFinanceAIData;
  silenceHeures: number | null;
  maintenantMs: number;
}

// QUATRE GROUPES : voiture, alertes, mois, bail.
function Essentiel({
  soc,
  enCharge,
  autonomieKm,
  verseAuBail,
}: {
  soc: number | null;
  enCharge: boolean;
  autonomieKm: number | null;
  verseAuBail: number | null;
}) {
  const chiffres: {
    libelle: string;
    valeur: string;
    ton: "ok" | "neutre" | "inconnu";
  }[] = [
    {
      libelle: enCharge ? "En charge" : "Charge",
      valeur: soc !== null ? `${Math.round(soc)} %` : "—",
      ton: enCharge ? "ok" : soc !== null ? "neutre" : "inconnu",
    },
    {
      libelle: "Autonomie",
      valeur: autonomieKm !== null ? `${Math.round(autonomieKm)} km` : "—",
      ton: autonomieKm !== null ? "neutre" : "inconnu",
    },
    {
      libelle: "Versé au bail",
      valeur: verseAuBail !== null ? `${Math.round(verseAuBail).toLocaleString("fr-CA")} $` : "—",
      ton: verseAuBail !== null ? "neutre" : "inconnu",
    },
  ];
  return (
    <div className="essentiel" aria-label="L’essentiel">
      {chiffres.map((c) => (
        <div key={c.libelle} className={`ess-item ess-${c.ton}`}>
          <span className="ess-etiquette">{c.libelle}</span>
          <strong className="ess-valeur">{c.valeur}</strong>
        </div>
      ))}
    </div>
  );
}

function Alertes({ alertes }: { alertes: Alerte[] }) {
  if (alertes.length === 0) return null;
  return (
    <section className="grp grp-alertes">
      <h2 className="grp-titre">Ce qui cloche</h2>
      <ul className="alertes">
        {alertes.map((a, idx) => (
          <li key={`${a.titre}-${idx}`} className={a.gravite === "alerte" ? "alerte" : "avertissement"}>
            <span className="titre">{a.titre}</span>
            <span className="meta">{a.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RecommandationAccueil({ reco }: { reco: Recommandation | null }) {
  if (reco === null) return null;
  return (
    <p className="recommandation" role="status">
      {reco.texte}
    </p>
  );
}

function Heros({
  pointsVoiture,
  verrouillee,
  etatSchema,
  dernierePos,
  cleEmbed,
  vueCarte,
  finCharge,
  rythmeCharge,
}: {
  pointsVoiture: ReturnType<typeof construirePointsVoiture>;
  verrouillee: boolean | null;
  etatSchema: ReturnType<typeof construireEtatSchema>;
  dernierePos: { lat: number; lng: number } | null;
  cleEmbed: string | null;
  vueCarte: ReturnType<typeof composerVue> | null;
  finCharge: { heure: string; duree: string } | null;
  rythmeCharge: string | null;
}) {
  void finCharge;
  void rythmeCharge;
  return (
    <section className="heros-constructeur">
      <div className="hc-voiture">
        <SchemaInteractif points={pointsVoiture} verrouillee={verrouillee}>
          <SchemaVehicule etat={etatSchema} />
        </SchemaInteractif>
        <div className="actions-3d">
          <VueVoiture3D points={pointsVoiture} />
        </div>
      </div>

      <div className="hc-etat">
        <div className="hc-carte">
          {dernierePos ? (
            <div className="hc-carte-lien">
              {cleEmbed ? (
                <CarteGoogle
                  lat={dernierePos.lat}
                  lng={dernierePos.lng}
                  zoom={ZOOM_CARTE}
                  cle={cleEmbed}
                  titre="Position actuelle de la voiture"
                />
              ) : (
                vueCarte && <Carte vue={vueCarte} />
              )}
              <p className="hint">
                <a href={lienCarte(dernierePos)} target="_blank" rel="noreferrer">
                  Ouvrir dans Google Maps
                </a>
              </p>
            </div>
          ) : (
            <p className="hint">Aucune position GPS enregistrée pour l’instant.</p>
          )}
        </div>
      </div>
    </section>
  );
}

export function AccueilPage() {
  const [data, setData] = useState<EtatChargeAccueil | null>(null);
  const [typePanne, setTypePanne] = useState<TypePanne | null>(null);

  const charger = useCallback(async () => {
    try {
      const maintenant = new Date();
      const debutMois = debutDuMoisLocal(maintenant, FUSEAU);
      const debut14j = new Date(maintenant.getTime() - FENETRE_CHARGE_JOURS * 86_400_000);
      const debutLecture = debutMois < debut14j ? debutMois : debut14j;

      const [{ etat }, snapshots, bailTermes, lieux, lectureBail, deliveries] = await Promise.all([
        readLatestStateWeb(),
        readSnapshotsWeb({ debut: new Date(debutLecture.getTime() - 2 * 86_400_000) }),
        readBailWeb(),
        readLieuxWeb(),
        lireBailFinanceAiApi(),
        readWebhookDeliveriesWeb(),
      ]);

      const derniere = deliveries[0]?.receivedAt ?? null;
      const silenceHeures = derniere
        ? (maintenant.getTime() - derniere.getTime()) / 3_600_000
        : null;

      setTypePanne(null);
      setData({
        etat,
        snapshots,
        bailTermes,
        lieux,
        lectureBail,
        silenceHeures,
        maintenantMs: maintenant.getTime(),
      });
    } catch (err) {
      setTypePanne(classerPanne(err));
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void charger();
    });
  }, [charger]);

  if (typePanne) {
    return (
      <main className="shell">
        <div className="carte carte-large">
          <h1>CarAI</h1>
          <Onglets actif="/" />
          <p className="alerte" role="alert">
            {messagePanne(typePanne)}
          </p>
          <p className="hint">
            Une panne, pas une absence de données : recharge dans quelques instants ou consulte{" "}
            <a href="/donnees" onClick={(e) => { e.preventDefault(); navigateTo("/donnees"); }}>Données</a>.
          </p>
        </div>
      </main>
    );
  }

  if (!data) {
    return (
      <main className="shell">
        <div className="carte carte-large">
          <h1>CarAI</h1>
          <Onglets actif="/" />
          <p className="hint" role="status">
            Chargement de l’état du véhicule…
          </p>
        </div>
      </main>
    );
  }

  const maintenant = new Date(data.maintenantMs);
  const { etat, snapshots, bailTermes, lieux, lectureBail, silenceHeures, maintenantMs } = data;
  const socMesure = mesuresPour(etat, "battery_soc")[0] ?? null;
  const autonomieMesure = mesuresPour(etat, "battery_range")[0] ?? null;
  const odoMesure = mesuresPour(etat, "odometer")[0] ?? null;
  const socPtsAll: PointSoc[] = snapshots
    .filter((s) => s.metricType === "battery_soc" && s.valueNumeric !== null)
    .map((s) => ({ t: s.recordedAt, pourcent: s.valueNumeric as number }));
  const statutCharge = statutDeCharge(etat.mesures);
  const bandeau = etatBandeauCharge({
    soc: socPtsAll,
    maintenant,
  });
  const finCharge = statutCharge.finAnnoncee
    ? {
        heure: formatHeure.format(statutCharge.finAnnoncee.instant),
        duree: dureeCourte(statutCharge.finAnnoncee.minutesRestantes),
      }
    : null;
  const rythmeCharge =
    bandeau?.mode === "estimation"
      ? `~${bandeau.estimation.rythmePointsParHeure.toFixed(1)} %/h, fin estimée ~${formatHeure.format(bandeau.estimation.finEstimee)}`
      : bandeau?.mode === "en-charge"
        ? `En charge (+${Math.round(bandeau.gainPoints)} pts)`
        : bandeau?.mode === "limite"
          ? `Chargée à ${bandeau.ciblePourcent} %`
          : null;

  const odoPointsJour = selectHistoriqueOdometre(snapshots, { granularite: "jour" });
  const odoBrut = selectHistoriqueOdometre(snapshots, { granularite: "brut" });
  const positions = selectPositions(snapshots);
  const dernierePos = positions[positions.length - 1] ?? null;
  const vueCarte = dernierePos ? composerVue({ points: [dernierePos] }) : null;
  const cleEmbed = cleMapsEmbed();

  const capacite = capaciteBatterieKwh(etat);
  const debutMois = debutDuMoisLocal(maintenant, FUSEAU);

  const etatChargePts: PointCharge[] = snapshots
    .filter((s) => s.metricType === "charging_status" && (s.valueText !== null || s.valueNumeric !== null))
    .map((s) => ({ t: s.recordedAt, enCharge: estVrai(s.valueText ?? String(s.valueNumeric ?? "")) }));
  const socPts: PointSoc[] = socPtsAll;

  const toutesCharges = reconstituerCharges({
    etatsCharge: etatChargePts,
    socs: socPts,
    historiqueOdometre: odoBrut,
    capaciteKwh: capacite,
    tarifKwh: bailTermes?.tarifKwh ?? null,
  });
  const chargesMois = toutesCharges.filter((c) => c.debut >= debutMois);
  const derniereCharge = toutesCharges[toutesCharges.length - 1] ?? null;

  const prixMois = totaliserPrix(
    chargesMois.map((c) =>
      prixSession({
        dureeMinutes: c.dureeMinutes,
        energieKwh: c.energieKwh,
        lieu: lieuDeLaPosition(positionPendant(c, positions), lieux),
        tarifKwh: bailTermes?.tarifKwh ?? null,
        puissanceKw: estimerBorne(c)?.puissanceKw ?? null,
        bornesEstimees: c.bornesEstimees,
      }),
    ),
  );

  const bilan = calculerBilan({
    historiqueOdometre: odoBrut,
    allocationKm: bailTermes?.kilometrageAutorise ?? null,
    dureeMois: bailTermes?.dureeMois ?? null,
    maintenant,
    fuseau: FUSEAU,
  });

  const pneusData = selectSeriesPneus(snapshots);
  const refPneus = referencesDepuisSeries(
    pneusData.series,
    new Date(maintenant.getTime() - 24 * 3_600_000),
  );
  const etatSchema = construireEtatSchema({
    etat,
    seriesRoues: pneusData.series,
    uniteRoues: pneusData.unite,
    maintenant,
  });
  const pointsVoiture = construirePointsVoiture({
    schema: etatSchema,
    soc: socMesure?.valueNumeric ?? null,
    autonomieKm: autonomieMesure?.valueNumeric ?? null,
    odometreKm: odoMesure?.valueNumeric ?? null,
    derniereSynchro: etat.fraicheurMax,
    maintenant,
    finCharge,
    rythmeCharge,
  });

  const bailEtat = bailTermes
    ? calculerEtatBail({ bail: bailTermes, historiqueOdometre: odoPointsJour, maintenant })
    : null;
  const kmRecents = kmSurFenetre(odoPointsJour, FENETRE_KM_JOURS, maintenant);
  const paiements =
    bailTermes && lectureBail.statut === "ok" && lectureBail.bail
      ? paiementsBail({
          termes: bailTermes,
          chiffres: {
            mensualite: lectureBail.bail.mensualite,
            solde: lectureBail.bail.solde,
            tauxAnnuelPourcent: lectureBail.bail.tauxAnnuelPourcent,
            montantOrigine: lectureBail.bail.montantOrigine,
            debut: lectureBail.bail.debut,
          },
          maintenant,
        })
      : null;

  const msgBailFinance = messageBail(
    lectureBail.statut === "ok" && lectureBail.bail
      ? { statut: "ok", bail: lectureBail.bail }
      : { statut: lectureBail.statut === "non-configure" ? "non-configure" : "injoignable", detail: "" },
    paiements !== null,
  );

  const alertes = construireAlertes({
    mesures: etat.mesures,
    referencesPneus: refPneus,
  });
  void silenceHeures;

  const debut14j = new Date(maintenant.getTime() - FENETRE_CHARGE_JOURS * 86_400_000);
  const serieSoc = selectSerieNumerique(snapshots, "battery_soc", { depuis: debut14j });
  const serieAut = selectSerieNumerique(snapshots, "battery_range", { depuis: debut14j });
  const courbeDouble = traceDouble({
    gauche: {
      libelle: "Charge",
      unite: serieSoc.unite ?? "%",
      points: sousEchantillonner(serieSoc.points, 200),
    },
    droite: {
      libelle: "Autonomie",
      unite: serieAut.unite ?? "km",
      points: sousEchantillonner(serieAut.points, 200),
    },
  });

  const traceDuBail = bailEtat ? traceBail({ etat: bailEtat, historique: odoPointsJour }) : null;
  const pctSoc = socMesure?.valueNumeric ?? null;

  return (
    <main className="shell">
      <div className="carte carte-large">
        <header className="entete">
          <div>
            <h1>CarAI</h1>
            <DerniereMaj instant={etat.fraicheurMax} maintenantMs={maintenantMs} />
          </div>
          <BoutonRafraichir onApres={() => void charger()} />
        </header>

        <Onglets actif="/" />

        {etat.vide && (
          <p className="hint" role="status">
            En attente de la première mesure du véhicule. Connecte Smartcar dans Réglages si ce
            n’est pas encore fait.
          </p>
        )}

        <Essentiel
          soc={pctSoc}
          enCharge={statutCharge.mode === "en-charge"}
          autonomieKm={autonomieMesure?.valueNumeric ?? null}
          verseAuBail={paiements?.payeContrat ?? null}
        />

        <RecommandationAccueil reco={recommander(alertes)} />

        <section className="grp grp-voiture">
          <h2 className="grp-titre">La voiture</h2>
          <Heros
            pointsVoiture={pointsVoiture}
            verrouillee={etatSchema.verrouillee}
            etatSchema={etatSchema}
            dernierePos={dernierePos}
            cleEmbed={cleEmbed}
            vueCarte={vueCarte}
            finCharge={finCharge}
            rythmeCharge={rythmeCharge}
          />
          {pctSoc !== null && (
            <Jauge
              valeur={pctSoc / 100}
              texte={`${Math.round(pctSoc)} %`}
              libelle="Batterie"
            />
          )}
        </section>

        <Alertes alertes={alertes} />

        <section className="grp grp-mois">
          <h2 className="grp-titre">Ce mois-ci</h2>
          <div className="tuiles">
            <div className="tuile">
              <span className="tuile-etiquette">
                <IcoPiece taille={14} /> Recharges du mois
              </span>
              <MontantPrix mesure={prixMois.mesure} estime={prixMois.estime} />
              <span className="meta">
                {chargesMois.length} session{chargesMois.length > 1 ? "s" : ""} ce mois
              </span>
            </div>

            <div className="tuile">
              <span className="tuile-etiquette">Aujourd’hui</span>
              <strong className="tuile-valeur">
                {bilan.kmAujourdhui !== null ? `${km0(bilan.kmAujourdhui)} km` : "—"}
              </strong>
              <span className="meta">
                {bilan.kmCeMois !== null ? `${km0(bilan.kmCeMois)} km ce mois` : "Ce mois inconnu"}
                {bilan.budgetMensuelKm !== null ? ` / ${km0(bilan.budgetMensuelKm)} km` : ""}
              </span>
            </div>

            <div className="tuile">
              <span className="tuile-etiquette">Dernière recharge</span>
              <strong className="tuile-valeur">
                {derniereCharge
                  ? `${derniereCharge.socDebut ?? "?"}% → ${derniereCharge.socFin ?? "?"}%`
                  : "—"}
              </strong>
              <span className="meta">
                {derniereCharge ? dureeCourte(derniereCharge.dureeMinutes) : "Aucune enregistrée"}
              </span>
            </div>

            <div className="tuile">
              <span className="tuile-etiquette">Rythme récent</span>
              <strong className="tuile-valeur">
                {kmRecents !== null ? `${km0(kmRecents.km)} km` : "—"}
              </strong>
              <span className="meta">sur {FENETRE_KM_JOURS} derniers jours</span>
            </div>
          </div>
        </section>

        <section className="grp grp-bail">
          <h2 className="grp-titre">
            <IcoCalendrier taille={16} /> Bail
          </h2>
          {bailEtat ? (
            <>
              <p className="lead">{resumerBail(bailEtat)}</p>
              {libelleDepassementProjete(bailEtat) && (
                <p className="hint">{libelleDepassementProjete(bailEtat)}</p>
              )}
              {traceDuBail && (
                <GraphiqueBail
                  trace={traceDuBail}
                  resume={resumerBail(bailEtat)}
                  debut={bailEtat.debutBail}
                  fin={bailEtat.finBail}
                  limites={bailEtat.limites}
                />
              )}
              {bailEtat.limites.length > 0 && (
                <InfoTap resume="Limites de la projection">
                  <ul>
                    {bailEtat.limites.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                </InfoTap>
              )}
            </>
          ) : (
            <p className="hint">{MESSAGE_BAIL_NON_RENSEIGNE}</p>
          )}
          {msgBailFinance && <p className="meta">{msgBailFinance.texte}</p>}
        </section>

        {courbeDouble && (
          <section>
            <h2>Charge & autonomie (14 derniers jours)</h2>
            <GraphiqueDouble titre="Charge & autonomie (14 derniers jours)" trace={courbeDouble} />
          </section>
        )}

        <footer className="pied">
          <a
            href="/donnees"
            onClick={(e) => {
              e.preventDefault();
              navigateTo("/donnees");
            }}
          >
            État du flux et données brutes
          </a>
        </footer>
      </div>
    </main>
  );
}
