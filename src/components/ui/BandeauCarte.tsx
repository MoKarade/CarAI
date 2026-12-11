// src/components/ui/BandeauCarte.tsx — légende sous une carte Google.

import type { ReactNode } from "react";

export function BandeauCarte({ genre: _genre, children }: { genre: string; children: ReactNode }) {
  return <p className="hint bandeau-carte">{children}</p>;
}
