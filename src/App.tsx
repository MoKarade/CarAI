// src/App.tsx — Routeur SPA léger CarAI.

import { useEffect, useState } from "react";
import { AuthGate } from "@/src/components/AuthGate";
import { ServiceWorker } from "@/src/components/ServiceWorker";
import { AccueilPage } from "@/src/pages/AccueilPage";
import { ActivitePage } from "@/src/pages/ActivitePage";
import { TendancesPage } from "@/src/pages/TendancesPage";
import { ReglagesPage } from "@/src/pages/ReglagesPage";
import { DonneesPage } from "@/src/pages/DonneesPage";
import { navigateTo } from "@/src/services/navigation";

function normalizeRoute(pathname: string): string {
  if (pathname === "/trajets" || pathname === "/recharges") return "/activite";
  if (pathname === "/analyse") return "/tendances";
  if (pathname === "/commandes") return "/reglages";
  return pathname;
}

export function App() {
  const [loc, setLoc] = useState(() => ({
    pathname: typeof window !== "undefined" ? window.location.pathname : "/",
    search: typeof window !== "undefined" ? window.location.search : "",
  }));

  useEffect(() => {
    const onPop = () => {
      setLoc({
        pathname: window.location.pathname,
        search: window.location.search,
      });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const normalized = normalizeRoute(loc.pathname);
  useEffect(() => {
    if (normalized !== loc.pathname) {
      navigateTo(normalized + loc.search);
    }
  }, [normalized, loc.pathname, loc.search]);

  let content;
  if (normalized === "/activite") content = <ActivitePage search={loc.search} />;
  else if (normalized === "/tendances") content = <TendancesPage search={loc.search} />;
  else if (normalized === "/reglages") content = <ReglagesPage />;
  else if (normalized === "/donnees") content = <DonneesPage />;
  else content = <AccueilPage />;

  return (
    <>
      <AuthGate>{content}</AuthGate>
      <ServiceWorker />
    </>
  );
}
