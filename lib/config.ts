// lib/config.ts — configuration PERSISTÉE (collection Firestore `config/{key}`), par opposition aux secrets.

export * from "@/lib/vehicle/configPure";
import {
  CLE_BAIL,
  CLE_LIEUX,
  CLE_TOYOTA_SANTE,
  SANTE_TOYOTA_DEFAUT,
  SchemaBail,
  SchemaLieux,
  SchemaSanteToyota,
  type Bail,
  type Lieu,
  type SanteToyota,
} from "@/lib/vehicle/configPure";
import {
  readConfigEntry,
  writeConfigEntry,
  getCarAiClient,
  type FirestoreDocClient,
} from "@/lib/db/firestoreAdapter";

/** Les lieux enregistrés, ou une liste vide. Jamais de lieu par défaut. */
export async function lireLieux(client?: FirestoreDocClient): Promise<Lieu[]> {
  const entree = await readConfigEntry(CLE_LIEUX, client ?? getCarAiClient());
  if (!entree || entree.value === undefined || entree.value === null) return [];
  const raw =
    !Array.isArray(entree.value) &&
    typeof entree.value === "object" &&
    "items" in (entree.value as Record<string, unknown>)
      ? (entree.value as { items: unknown }).items
      : entree.value;
  const parsed = SchemaLieux.safeParse(raw);
  if (!parsed.success) {
    console.error(`[config] valeur invalide pour ${CLE_LIEUX}`, parsed.error.issues);
    return [];
  }
  return parsed.data;
}

/** Écrit la liste des lieux sous forme de map `{ items }` conforme aux règles Firestore. */
export async function ecrireLieux(lieux: Lieu[], client?: FirestoreDocClient): Promise<void> {
  const valide = SchemaLieux.parse(lieux);
  await writeConfigEntry(CLE_LIEUX, { items: valide }, { client });
}

import { z } from "zod";

/**
 * Lit une valeur de config. `null` si absente — jamais une valeur inventée.
 */
export async function lireConfig<S extends z.ZodTypeAny>(
  cle: string,
  schema: S,
  client?: FirestoreDocClient,
): Promise<z.infer<S> | null> {
  const entree = await readConfigEntry(cle, client ?? getCarAiClient());
  const brute = entree?.value;
  if (brute === undefined || brute === null) return null;

  const resultat = schema.safeParse(brute);
  if (!resultat.success) {
    console.error(`[config] valeur invalide pour ${cle}`, resultat.error.issues);
    return null;
  }
  return resultat.data;
}

/** Écrit une valeur de config (OCC upsert). */
export async function ecrireConfig(
  cle: string,
  valeur: unknown,
  client?: FirestoreDocClient,
): Promise<void> {
  if (cle === CLE_LIEUX && Array.isArray(valeur)) {
    await writeConfigEntry(cle, { items: valeur }, { client });
    return;
  }
  await writeConfigEntry(cle, valeur, { client });
}

/** Lit une chaîne simple (userId, vehicleId). */
export async function lireConfigTexte(
  cle: string,
  client?: FirestoreDocClient,
): Promise<string | null> {
  return lireConfig(cle, z.string().min(1), client);
}

/**
 * Termes du bail, lus en base SEULEMENT (saisis dans Réglages). Aucun repli dans le code :
 * `null` = bail non renseigné.
 */
export async function lireBail(client?: FirestoreDocClient): Promise<Bail | null> {
  return lireConfig(CLE_BAIL, SchemaBail, client);
}

/** Santé du module Toyota, avec repli sur un état neuf. */
export async function lireSanteToyota(client?: FirestoreDocClient): Promise<SanteToyota> {
  return (await lireConfig(CLE_TOYOTA_SANTE, SchemaSanteToyota, client)) ?? SANTE_TOYOTA_DEFAUT;
}

export async function ecrireSanteToyota(
  sante: SanteToyota,
  client?: FirestoreDocClient,
): Promise<void> {
  await ecrireConfig(CLE_TOYOTA_SANTE, sante, client);
}
