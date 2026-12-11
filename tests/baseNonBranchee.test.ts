// tests/baseNonBranchee.test.ts — les pages disent « la base de données n'est pas branchée »
// en mots simples, sans nommer la variable technique (carte 6 du 15/10).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const PAGES = ["src/pages/ActivitePage.tsx", "src/pages/DonneesPage.tsx", "src/pages/TendancesPage.tsx", "src/pages/ReglagesPage.tsx"];

describe("base non branchée", () => {
  it.each(PAGES)("%s ne cite plus DATABASE_URL", (page) => {
    const source = readFileSync(page, "utf8");
    expect(source).not.toContain("DATABASE_URL");
    expect(source).toMatch(/catch|role="alert"|useState/);
  });
});
