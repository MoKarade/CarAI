// src/components/panels/FormulaireLieu.tsx

import { useState } from "react";
import { ChoixLieu, type ReponseAdresse } from "@/src/components/ui/ChoixLieu";
import type { PointGeo } from "@/lib/vehicle/carte";

export interface EtatAjout {
  ok?: string;
  erreur?: string;
}

export function FormulaireLieu({
  centre,
  onAjouter,
  chercherAdresse,
}: {
  centre: PointGeo;
  onAjouter: (form: FormData) => Promise<EtatAjout>;
  chercherAdresse: (adresse: string) => Promise<ReponseAdresse>;
}) {
  const [etat, setEtat] = useState<EtatAjout>({});
  const [enCours, setEnCours] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setEnCours(true);
    try {
      const res = await onAjouter(new FormData(e.currentTarget));
      setEtat(res);
      if (res.ok) e.currentTarget.reset();
    } finally {
      setEnCours(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="form-lieu">
      <ChoixLieu centre={centre} chercherAdresse={chercherAdresse} />

      <div className="filtres">
        <label>
          Nom <input name="nom" required maxLength={40} placeholder="Boulot" />
        </label>
        <label>
          Facturation{" "}
          <select name="mode" defaultValue="horaire">
            <option value="horaire">à l’heure ($/h)</option>
            <option value="kwh">au kWh ($/kWh)</option>
          </select>
        </label>
        <label>
          Tarif{" "}
          <input
            name="tarif"
            type="number"
            inputMode="decimal"
            step="0.001"
            min={0}
            required
            placeholder="1.00"
          />
        </label>
        <button type="submit" disabled={enCours}>
          {enCours ? "Enregistrement…" : "Ajouter ce lieu"}
        </button>
      </div>

      {(etat.erreur || etat.ok) && (
        <p className={`cl-message ${etat.erreur ? "erreur" : "ok"}`} aria-live="polite">
          {etat.erreur ?? etat.ok}
        </p>
      )}
    </form>
  );
}
