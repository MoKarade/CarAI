// src/components/panels/FormulaireReglages.tsx

import { useState, type ReactNode } from "react";

export interface EtatFormulaire {
  statut: "vierge" | "ok" | "erreur";
  messages: string[];
}

const ETAT_INITIAL: EtatFormulaire = { statut: "vierge", messages: [] };

export function RetourEnregistrement({ etat }: { etat: EtatFormulaire }) {
  if (etat.statut === "vierge") return null;
  return (
    <div className={`cl-message ${etat.statut}`} role="status">
      {etat.messages.map((m) => (
        <p key={m}>{m}</p>
      ))}
    </div>
  );
}

export function FormulaireReglages({
  onSubmitForm,
  className,
  children,
}: {
  className?: string;
  onSubmitForm: (form: FormData) => Promise<EtatFormulaire>;
  children?: ReactNode;
}) {
  const [etat, setEtat] = useState<EtatFormulaire>(ETAT_INITIAL);
  const [enCours, setEnCours] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setEnCours(true);
    try {
      setEtat(await onSubmitForm(new FormData(e.currentTarget)));
    } finally {
      setEnCours(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className={className}>
      {children}
      <button type="submit" disabled={enCours}>
        {enCours ? "Enregistrement…" : "Enregistrer"}
      </button>
      <RetourEnregistrement etat={etat} />
    </form>
  );
}
