// lib/vehicle/positionPure.ts — calculs PURS de positions et trajets SVG.

export interface PointPosition {
  t: Date;
  lat: number;
  lng: number;
  type: string | null;
}

export interface TraceTrajet {
  chemin: string;
  derniere: { x: number; y: number };
  largeur: number;
  hauteur: number;
  latMin: number;
  latMax: number;
  lngMin: number;
  lngMax: number;
  etendueKm: number;
  nbPoints: number;
}

export function coordonneesDuJson(valueJson: unknown): { lat: number; lng: number } | null {
  if (!valueJson || typeof valueJson !== "object") return null;

  const brut = valueJson as Record<string, unknown>;
  const source =
    "latitude" in brut || "lat" in brut
      ? brut
      : ((brut.value ?? brut.values) as Record<string, unknown> | undefined) ?? brut;

  const parCle = new Map(
    Object.entries(source).map(([cle, valeur]) => [cle.toLowerCase(), valeur]),
  );

  const lire = (...cles: string[]): number | null => {
    for (const cle of cles) {
      const brute = parCle.get(cle);
      const n = typeof brute === "string" ? Number(brute) : brute;
      if (typeof n === "number" && Number.isFinite(n)) return n;
    }
    return null;
  };

  const lat = lire("latitude", "lat");
  const lng = lire("longitude", "lng", "lon", "long");
  if (lat === null || lng === null) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;

  return { lat, lng };
}

const RAYON_TERRE_KM = 6371;

export function distanceKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * RAYON_TERRE_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function traceTrajet(
  points: PointPosition[],
  options: { largeur?: number; hauteur?: number; marge?: number } = {},
): TraceTrajet | null {
  const { largeur = 600, hauteur = 320, marge = 12 } = options;
  if (points.length === 0) return null;

  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  const latMin = Math.min(...lats);
  const latMax = Math.max(...lats);
  const lngMin = Math.min(...lngs);
  const lngMax = Math.max(...lngs);

  const latMoyenne = (latMin + latMax) / 2;
  const compression = Math.cos((latMoyenne * Math.PI) / 180);

  const etendueX = Math.max((lngMax - lngMin) * compression, 1e-9);
  const etendueY = Math.max(latMax - latMin, 1e-9);

  const utileX = largeur - 2 * marge;
  const utileY = hauteur - 2 * marge;
  const echelle = Math.min(utileX / etendueX, utileY / etendueY);

  const decalageX = (largeur - etendueX * echelle) / 2;
  const decalageY = (hauteur - etendueY * echelle) / 2;

  const projeter = (p: PointPosition) => ({
    x: decalageX + (p.lng - lngMin) * compression * echelle,
    y: decalageY + (latMax - p.lat) * echelle,
  });

  const arrondir = (n: number) => Math.round(n * 10) / 10;
  const chemin = points
    .map((p) => {
      const { x, y } = projeter(p);
      return `${arrondir(x)},${arrondir(y)}`;
    })
    .join(" ");

  const dernier = projeter(points[points.length - 1]!);

  return {
    chemin,
    derniere: { x: arrondir(dernier.x), y: arrondir(dernier.y) },
    largeur,
    hauteur,
    latMin,
    latMax,
    lngMin,
    lngMax,
    etendueKm: distanceKm({ lat: latMin, lng: lngMin }, { lat: latMax, lng: lngMax }),
    nbPoints: points.length,
  };
}

export function lienCarte(p: { lat: number; lng: number }): string {
  return `https://www.google.com/maps?q=${p.lat},${p.lng}`;
}

export function formaterCoordonnee(n: number): string {
  return n.toFixed(5);
}

/** Clé d'affichage : lat,lng arrondis à 4 décimales (~11 m). PURE. */
export function cleGeo(lat: number, lng: number): string {
  return `${lat.toFixed(4)},${lng.toFixed(4)}`;
}

/** Clé de document Firestore `geocodeCache/{lat4_lng4}`. PURE. */
export function cleGeoDocId(lat: number, lng: number): string {
  return `${lat.toFixed(4)}_${lng.toFixed(4)}`;
}
