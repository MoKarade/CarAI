// src/components/ui/Onglets.tsx — la navigation à QUATRE écrans (SPA).

import { IcoAccueil, IcoActivite, IcoReglages, IcoTendances } from "./Icones";
import { navigateTo } from "@/src/services/navigation";

const ONGLETS = [
  { href: "/", label: "Accueil", icone: IcoAccueil },
  { href: "/activite", label: "Activité", icone: IcoActivite },
  { href: "/tendances", label: "Tendances", icone: IcoTendances },
  { href: "/reglages", label: "Réglages", icone: IcoReglages },
] as const;

export type CibleOnglet = (typeof ONGLETS)[number]["href"] | "/donnees";

export function Onglets({ actif }: { actif: CibleOnglet }) {
  return (
    <nav className="onglets" aria-label="Sections de CarAI">
      {ONGLETS.map((o) => {
        const Icone = o.icone;
        const contenu = (
          <>
            <Icone taille={19} />
            <span className="onglet-libelle">{o.label}</span>
          </>
        );
        return o.href === actif ? (
          <span key={o.href} aria-current="page">
            {contenu}
          </span>
        ) : (
          <a
            key={o.href}
            href={o.href}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              e.preventDefault();
              navigateTo(o.href);
            }}
          >
            {contenu}
          </a>
        );
      })}
    </nav>
  );
}
