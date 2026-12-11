// lib/vehicle/configPure.ts — Schémas Zod PURS de configuration (navigateur + serveur).

import { z } from "zod";

export const CLE_SMARTCAR_USER = "smartcar.userId";
export const CLE_SMARTCAR_VEHICLE = "smartcar.vehicleId";
export const CLE_SMARTCAR_COMPAT = "smartcar.compatibilite";
export const CLE_BAIL = "bail";
export const CLE_TOYOTA_SANTE = "toyota.sante";
export const CLE_LIEUX = "lieux";
export const CLE_REJEU_CURSEUR = "reparation.rejeu0005.v2";
export const REJEU_TERMINE = "fini";

export const SchemaBail = z.object({
  debut: z.string().describe("Date de signature, AAAA-MM-JJ"),
  dureeMois: z.number().int().positive(),
  kilometrageAutorise: z.number().positive(),
  coutParKmExcedentaire: z.number().nonnegative().nullable().default(null),
  devise: z.string().default("CAD"),
  kilometrageInitial: z.number().nonnegative().nullable().default(null),
  tarifKwh: z.number().nonnegative().nullable().default(null),
});
export type Bail = z.infer<typeof SchemaBail>;

export const SchemaLieu = z
  .object({
    nom: z.string().min(1).max(40),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    rayonM: z.number().int().min(20).max(2_000).default(120),
    mode: z.enum(["horaire", "kwh"]).optional(),
    tarif: z.number().nonnegative().optional(),
  })
  .refine((l) => (l.mode === undefined) === (l.tarif === undefined), {
    message: "le mode de facturation et le tarif vont ensemble",
    path: ["tarif"],
  });
export type Lieu = z.infer<typeof SchemaLieu>;

export const SchemaLieux = z.array(SchemaLieu).max(50);

export const SchemaSanteToyota = z.object({
  echecsConsecutifs: z.number().int().nonnegative().default(0),
  desactiveLe: z.string().nullable().default(null),
  derniereErreur: z.string().nullable().default(null),
  dernierSucces: z.string().nullable().default(null),
  dernierOdometre: z.number().nullable().default(null),
  dernierReveilForce: z.string().nullable().default(null),
});
export type SanteToyota = z.infer<typeof SchemaSanteToyota>;

export const SANTE_TOYOTA_DEFAUT: SanteToyota = {
  echecsConsecutifs: 0,
  desactiveLe: null,
  derniereErreur: null,
  dernierSucces: null,
  dernierOdometre: null,
  dernierReveilForce: null,
};
