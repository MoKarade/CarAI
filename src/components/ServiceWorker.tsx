// src/components/ServiceWorker.tsx — Enregistrement PWA /sw.js.

import { useEffect } from "react";

export function ServiceWorker() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch((err: unknown) => {
      console.warn(
        "Service worker non enregistré — CarAI reste utilisable, mais pas installable.",
        err,
      );
    });
  }, []);

  return null;
}
