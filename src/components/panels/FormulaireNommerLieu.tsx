// src/components/panels/FormulaireNommerLieu.tsx

import { useState } from "react";

export interface EtatNommage {
  ok?: string;
  erreur?: string;
}

export function FormulaireNommerLieu({
  position,
  onSave,
}: {
  position: { lat: number; lng: number };
  onSave: (form: FormData) => Promise<EtatNommage>;
}) {
  const [etat, setEtat] = useState<EtatNommage>({});
  const [enCours, setEnCours] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setEnCours(true);
    try {
      const res = await onSave(new FormData(e.currentTarget));
      setEtat(res);
    } finally {
      setEnCours(false);
    }
  }

  return (
    <details className="nommer-lieu">
      <summary>Nommer ce lieu</summary>
      <form onSubmit={onSubmit} className="form-lieu">
        <input type="hidden" name="lat" value={position.lat} />
        <input type="hidden" name="lng" value={position.lng} />
        <label>
          Nom <input name="nom" required maxLength={40} placeholder="Borne du centre" />
        </label>
        <label>
          Tarif (facultatif){" "}
          <input
            name="tarif"
            type="number"
            inputMode="decimal"
            step="0.001"
            min={0}
            placeholder="1.00"
          />
        </label>
        <label>
          Facturation{" "}
          <select name="mode" defaultValue="horaire">
            <option value="horaire">à l’heure ($/h)</option>
            <option value="kwh">au kWh ($/kWh)</option>
          </select>
        </label>
        <button type="submit" disabled={enCours}>
          {enCours ? "Enregistrement…" : "Enregistrer ce lieu"}
        </button>
        <p className="hint">
          Sans tarif, le nom s’affiche et le coût reste une estimation.
        </p>
        {(etat.erreur || etat.ok) && (
          <p className={`cl-message ${etat.erreur ? "erreur" : "ok"}`} aria-live="polite">
            {etat.erreur ?? etat.ok}
          </p>
        )}
      </form>
    </details>
  );
}
