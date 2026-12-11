// tests/depassementEnDollars.test.ts — le dépassement du forfait en dollars (CarAI#7).
//
// Le tarif du km excédentaire est saisi par Marc dans Réglages ; AUCUNE valeur réelle n'entre
// ici : tout est fictif. Ce que ces tests gardent : le montant n'apparaît QUE quand le tarif est
// connu ET qu'un dépassement est projeté, il est dit « estimation », et un coût inconnu ne
// devient jamais « 0 $ ». La base et l'odomètre sont des doublures.

import { describe, expect, it } from "vitest";
import { writeConfigEntry } from "@/lib/db/firestoreAdapter";
import { calculerEtatBail, libelleDepassementProjete } from "@/lib/vehicle/lease";
import { createCarAiMcpHandler } from "../cloudrun/proxy/carai-mcp.mjs";
import { baseFirestoreTest, semerSnapshots } from "./aides/baseFirestore";

const fx = baseFirestoreTest();

const maintenant = new Date("2027-08-05T12:00:00.000Z");

const BAIL = {
  debut: "2027-07-14",
  dureeMois: 36,
  kilometrageAutorise: 36_000,
  coutParKmExcedentaire: null as number | null,
  devise: "CAD",
};

const ROULE_BEAUCOUP = [
  { km: 0, mesureLe: new Date("2027-07-14T12:00:00.000Z") },
  { km: 2200, mesureLe: maintenant },
];
const ROULE_PEU = [
  { km: 0, mesureLe: new Date("2027-07-14T12:00:00.000Z") },
  { km: 500, mesureLe: maintenant },
];

function etat(tarif: number | null, odometre = ROULE_BEAUCOUP) {
  return calculerEtatBail({
    bail: { ...BAIL, coutParKmExcedentaire: tarif },
    historiqueOdometre: odometre,
    maintenant,
  });
}

describe("libelleDepassementProjete", () => {
  it("dépassement positif et tarif connu : kilomètres ET dollars, dit « estimation »", () => {
    const texte = libelleDepassementProjete(etat(0.15))!;
    expect(texte).toMatch(/^Dépassement projeté : [\d\s  ]+ km, ~ [\d\s  ]+\s?\$/);
    expect(texte).toContain("(estimation)");
    // Le montant affiché est bien celui du calcul, arrondi au dollar.
    const attendu = Math.round(etat(0.15).coutDepassementProjete!);
    const montant = Number(texte.split("~ ")[1]!.replace(/[^\d]/g, ""));
    expect(montant).toBe(attendu);
  });

  it("tarif absent : rien (jamais « 0 $ »), la limite « tarif inconnu » reste", () => {
    const e = etat(null);
    expect(e.depassementProjete).toBeGreaterThan(0);
    expect(libelleDepassementProjete(e)).toBeNull();
    expect(e.limites.some((l) => l.includes("Tarif au kilomètre"))).toBe(true);
  });

  it("aucun dépassement projeté, même avec un tarif : rien", () => {
    const e = etat(0.15, ROULE_PEU);
    expect(e.depassementProjete).toBeLessThan(0);
    expect(libelleDepassementProjete(e)).toBeNull();
  });

  it("rythme pas encore mesurable : rien", () => {
    expect(libelleDepassementProjete(etat(0.15, []))).toBeNull();
  });

  it("une devise que Intl refuse reste lisible au lieu de planter", () => {
    const texte = libelleDepassementProjete({
      depassementProjete: 1000,
      coutDepassementProjete: 100,
      devise: "pas-une-devise",
    });
    expect(texte).toContain("pas-une-devise");
    expect(texte).toContain("(estimation)");
  });
});

describe("outil MCP carai_lease_and_service (dépassement en dollars)", () => {
  async function bailMcp() {
    const handler = createCarAiMcpHandler({
      firestore: fx.client(),
      mcpToken: "tok",
      now: () => maintenant.getTime(),
    });
    const res = await handler(
      new Request("https://carai.example.test/api/mcp", {
        method: "POST",
        headers: { authorization: "Bearer tok", "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "carai_lease_and_service", arguments: {} },
        }),
      }),
    );
    const json = (await res.json()) as { result: { content: Array<{ text: string }> } };
    return JSON.parse(json.result.content[0]!.text).bail as Record<string, unknown>;
  }

  it("avec tarif et dépassement : donne le coût estimé en plus des kilomètres", async () => {
    await writeConfigEntry("bail", { ...BAIL, coutParKmExcedentaire: 0.15 }, { client: fx.client() });
    await semerSnapshots(
      ROULE_BEAUCOUP.map((o) => ({ recordedAt: o.mesureLe, source: "smartcar", metricType: "odometer", valueNumeric: o.km })),
      fx.client(),
    );
    const r = await bailMcp();
    expect(r.coutDepassementProjete).toBeCloseTo(etat(0.15).coutDepassementProjete!, 5);
    expect(r.depassementProjeteKm).toBeCloseTo(etat(0.15).depassementProjete!, 5);
    expect(r.devise).toBe("CAD");
    expect(String(r.coutDepassement)).toContain("(estimation)");
    expect(r.limites).toEqual([]);
  });

  it("sans tarif : aucun champ en dollars, la limite le dit", async () => {
    await writeConfigEntry("bail", BAIL, { client: fx.client() });
    await semerSnapshots(
      ROULE_BEAUCOUP.map((o) => ({ recordedAt: o.mesureLe, source: "smartcar", metricType: "odometer", valueNumeric: o.km })),
      fx.client(),
    );
    const r = await bailMcp();
    expect(r).not.toHaveProperty("coutDepassementProjete");
    expect(r).not.toHaveProperty("coutDepassement");
    expect((r.limites as string[]).some((l) => l.includes("Tarif au kilomètre"))).toBe(true);
  });

  it("avec tarif mais sans dépassement : aucun champ en dollars", async () => {
    await writeConfigEntry("bail", { ...BAIL, coutParKmExcedentaire: 0.15 }, { client: fx.client() });
    await semerSnapshots(
      ROULE_PEU.map((o) => ({ recordedAt: o.mesureLe, source: "smartcar", metricType: "odometer", valueNumeric: o.km })),
      fx.client(),
    );
    const r = await bailMcp();
    expect(r).not.toHaveProperty("coutDepassementProjete");
  });
});

