// src/components/ui/VueVoiture3D.tsx — porte d'entrée paresseuse de la vue 3D (React.lazy).

import { Suspense, lazy, useEffect, useState } from "react";
import type { PointVoiture } from "@/lib/vehicle/pointsVoiture";
import { COTE_VERIFIE } from "@/lib/vehicle/ancresVoiture";

const Voiture3D = lazy(() => import("./Voiture3D"));

export function VueVoiture3D({ points }: { points: readonly PointVoiture[] }) {
  const [ouverte, setOuverte] = useState(false);

  useEffect(() => {
    if (!ouverte) return;
    const surTouche = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOuverte(false);
    };
    document.addEventListener("keydown", surTouche);
    const defilementInitial = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", surTouche);
      document.body.style.overflow = defilementInitial;
    };
  }, [ouverte]);

  return (
    <>
      <button type="button" className="v3d-ouvrir" onClick={() => setOuverte(true)}>
        Voir en 3D
        <span className="v3d-poids">6 Mo</span>
      </button>

      {ouverte && (
        <div className="v3d-plein" role="dialog" aria-modal="true" aria-label="La voiture en 3D">
          <div className="v3d-barre">
            <p className="v3d-aide">Fais glisser pour tourner autour. Pince pour approcher.</p>
            <button type="button" className="v3d-fermer" onClick={() => setOuverte(false)}>
              Fermer
            </button>
          </div>

          <Suspense
            fallback={
              <p className="v3d-attente" role="status">
                Préparation de la vue 3D…
              </p>
            }
          >
            <Voiture3D points={points} />
          </Suspense>

          {!COTE_VERIFIE && (
            <p className="v3d-reserve">
              Gauche et droite ne sont pas encore confirmées sur ce modèle : une pression est
              la bonne, son côté reste à vérifier.
            </p>
          )}
        </div>
      )}
    </>
  );
}
