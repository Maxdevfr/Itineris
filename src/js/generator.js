// Génération de boucles autour d'un point de départ.
// `routeFn(points, routeOpts)` renvoie le GeoJSON BRouter pour un itinéraire passant par `points`.

import { parseBrouter, trimSpurs, pathLength, haversine, analyze, similarity } from "./analysis.js";

const R_EARTH = 6371000;
/** Une boucle réelle est environ 30 % plus longue que le cercle idéal qui la guide. */
const DETOUR = 1.3;
const TOLERANCE = 0.07;
const MAX_ITER = 3;
const CONCURRENCY = 3;

/** Point à `dist` mètres de `p` dans la direction `bearingDeg` (0 = nord). */
export function offset(p, dist, bearingDeg) {
  const br = (bearingDeg * Math.PI) / 180;
  const lat1 = (p.lat * Math.PI) / 180;
  const lng1 = (p.lng * Math.PI) / 180;
  const d = dist / R_EARTH;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(br));
  const lng2 = lng1 + Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: (lat2 * 180) / Math.PI, lng: (lng2 * 180) / Math.PI };
}

/** Cap (degrés) de `a` vers `b`. */
export function bearing(a, b) {
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const y = Math.sin(dLng) * Math.cos(la2);
  const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Sort un point des zones à éviter (sinon le calcul échoue). */
function avoidZones(p, nogos) {
  let q = p;
  for (const z of nogos) {
    const dist = haversine(q, z);
    if (dist < z.radius + 25) q = offset(z, z.radius + 50, bearing(z, q));
  }
  return q;
}

/** `n` points de passage sur un cercle de rayon `r` passant par le départ, orienté vers `bearingDeg`. */
export function circleVias(start, r, bearingDeg, n, nogos = []) {
  const center = offset(start, r, bearingDeg);
  const back = bearingDeg + 180; // direction centre -> départ
  const vias = [];
  for (let i = 1; i <= n; i++) vias.push(avoidZones(offset(center, r, back + (i * 360) / (n + 1)), nogos));
  return vias;
}

/** Calcule le tracé départ -> points de passage -> départ, sans les impasses en aller-retour. */
export async function computeRoute(routeFn, start, vias, routeOpts) {
  const raw = parseBrouter(await routeFn([start, ...vias, start], routeOpts));
  return trimSpurs(raw);
}

async function buildLoop(routeFn, { start, targetM, bearingDeg, n, routeOpts }) {
  let r = targetM / (2 * Math.PI * DETOUR);
  let best = null;
  for (let iter = 0; iter < MAX_ITER; iter++) {
    const vias = circleVias(start, r, bearingDeg, n, routeOpts.nogos ?? []);
    const points = await computeRoute(routeFn, start, vias, routeOpts);
    const length = pathLength(points);
    if (!best || Math.abs(length - targetM) < Math.abs(best.length - targetM)) best = { vias, points, length };
    if (Math.abs(length - targetM) / targetM <= TOLERANCE) break;
    r *= Math.min(1.8, Math.max(0.55, targetM / length));
  }
  return best;
}

/** Note d'une boucle (plus bas = mieux) : écart de distance, de dénivelé, et part d'aller-retour. */
export function scoreLoop(stats, targetM, targetAscent) {
  return (
    Math.abs(stats.length - targetM) / targetM +
    (0.5 * Math.abs(stats.ascent - targetAscent)) / Math.max(targetAscent, 40) +
    stats.overlap
  );
}

/**
 * Génère jusqu'à `count` boucles différentes.
 * `direction` : cap souhaité en degrés, ou null pour explorer toutes les directions.
 * Renvoie les boucles triées de la meilleure à la moins bonne.
 */
export async function generateLoops(
  routeFn,
  { start, targetM, targetAscent, direction = null, paceSec, count = 5, routeOpts = {}, onProgress },
) {
  const base = Math.random() * 360;
  const bearings = Array.from({ length: count }, (_, i) =>
    direction == null ? base + (i * 360) / count : direction + (i - (count - 1) / 2) * 22 + (Math.random() - 0.5) * 10,
  );

  // Au plus CONCURRENCY boucles calculées en même temps : le serveur public est partagé.
  let done = 0;
  let next = 0;
  const settled = [];
  const worker = async () => {
    while (next < bearings.length) {
      const i = next++;
      try {
        const res = await buildLoop(routeFn, { start, targetM, bearingDeg: bearings[i], n: i % 2 ? 4 : 3, routeOpts });
        settled[i] = { status: "fulfilled", value: res };
        onProgress?.(++done, count, res);
      } catch (err) {
        settled[i] = { status: "rejected", reason: err };
        onProgress?.(++done, count, null);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, count) }, worker));

  const loops = settled
    .filter((s) => s.status === "fulfilled" && s.value?.points.length > 1)
    .map((s) => {
      const stats = analyze(s.value.points, paceSec);
      return { vias: s.value.vias, points: s.value.points, stats, score: scoreLoop(stats, targetM, targetAscent) };
    })
    .sort((a, b) => a.score - b.score);

  if (!loops.length) {
    const reason = settled.find((s) => s.status === "rejected")?.reason;
    throw reason ?? new Error("Aucune boucle trouvée");
  }

  // Écarte les boucles trop loin de la distance visée (si d'autres conviennent)…
  const close = loops.filter((l) => Math.abs(l.stats.length - targetM) / targetM <= 0.2);
  const pool = close.length >= 2 ? close : loops;
  // …et celles presque identiques à une meilleure.
  const unique = [];
  for (const loop of pool) {
    if (!unique.some((u) => similarity(u.points, loop.points) > 0.75)) unique.push(loop);
  }
  return unique;
}
