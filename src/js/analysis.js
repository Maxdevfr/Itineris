// Analyse d'un tracé : lecture de la réponse BRouter, suppression des allers-retours
// en cul-de-sac, distance, dénivelé, revêtements, circulation, temps estimé.
// Module sans dépendance au navigateur (testable avec Node).

const R_EARTH = 6371000;

/** Revêtement : 0 revêtu, 1 stabilisé, 2 naturel, 3 inconnu (ordre = du plus dur au plus naturel). */
export const SURFACE_KEYS = ["paved", "compact", "natural", "unknown"];
export const SURFACE_LABELS = ["Revêtu", "Stabilisé", "Naturel", "Inconnu"];
/** Circulation : 0 sans voitures, 1 rue calme, 2 route passante. */
export const ROAD_LABELS = ["Sans voitures", "Rues calmes", "Routes passantes"];

const PAVED = new Set([
  "asphalt", "concrete", "concrete:plates", "concrete:lanes", "paved", "paving_stones", "sett",
  "cobblestone", "unhewn_cobblestone", "metal", "wood", "bricks", "rubber", "tartan", "acrylic", "chipseal",
]);
const COMPACT = new Set(["compacted", "fine_gravel", "gravel", "pebblestone", "unpaved", "grass_paver", "shells"]);
const NATURAL = new Set(["dirt", "earth", "ground", "grass", "mud", "sand", "soil", "woodchips", "rock", "clay", "snow", "ice"]);

const ROADS_BUSY = /^(motorway|trunk|primary|secondary|tertiary)(_link)?$/;
const ROADS_QUIET = /^(unclassified|residential|service|living_street|road)$/;
const ROADS_PAVED = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|service|living_street|road|pedestrian|cycleway|steps)(_link)?$/;

function parseTags(text) {
  const tags = {};
  for (const pair of String(text ?? "").split(" ")) {
    const i = pair.indexOf("=");
    if (i > 0) tags[pair.slice(0, i)] = pair.slice(i + 1);
  }
  return tags;
}

/** Classe un tronçon d'après ses tags OSM : { s: revêtement, r: circulation }. */
export function classify(tags) {
  const hw = tags.highway ?? "";
  const surface = (tags.surface ?? "").split(";")[0];
  let s = 3;
  if (PAVED.has(surface)) s = 0;
  else if (COMPACT.has(surface)) s = 1;
  else if (NATURAL.has(surface)) s = 2;
  else if (hw === "track") s = tags.tracktype === "grade1" ? 0 : /grade[345]/.test(tags.tracktype ?? "") ? 2 : 1;
  else if (hw === "path" || hw === "bridleway") s = 2;
  else if (ROADS_PAVED.test(hw)) s = 0;
  const r = ROADS_BUSY.test(hw) ? 2 : ROADS_QUIET.test(hw) ? 1 : 0;
  return { s, r };
}

/**
 * GeoJSON BRouter -> liste de points { lat, lng, ele, s, r }.
 * `s` et `r` décrivent le tronçon qui arrive sur le point (depuis le point précédent).
 */
export function parseBrouter(geojson) {
  const f = geojson?.features?.[0];
  if (!f) throw new Error("Réponse vide du calculateur d'itinéraires");
  const msgs = f.properties?.messages ?? [];
  const header = msgs[0] ?? [];
  const iLon = header.indexOf("Longitude");
  const iLat = header.indexOf("Latitude");
  const iTags = header.indexOf("WayTags");
  const rows = msgs.slice(1).map((row) => ({
    lon: Number(row[iLon]),
    lat: Number(row[iLat]),
    cls: classify(parseTags(row[iTags])),
  }));

  // Chaque ligne de `messages` se termine sur un point du tracé et décrit les tronçons qui y mènent.
  const points = [];
  let k = 0;
  for (const [lng, lat, ele] of f.geometry.coordinates) {
    const row = rows[Math.min(k, rows.length - 1)];
    const cls = row?.cls ?? { s: 3, r: 0 };
    points.push({ lat, lng, ele: Number.isFinite(ele) ? ele : null, s: cls.s, r: cls.r });
    if (row && Math.round(lng * 1e6) === row.lon && Math.round(lat * 1e6) === row.lat) k++;
  }
  return points;
}

export function haversine(a, b) {
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const dLat = la2 - la1;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function pathLength(points) {
  let d = 0;
  for (let i = 1; i < points.length; i++) d += haversine(points[i - 1], points[i]);
  return d;
}

const ptKey = (p) => `${p.lat},${p.lng}`;

/**
 * Supprime les impasses parcourues en aller-retour (A → B → A) : quand un point de passage
 * tombe au bout d'un cul-de-sac, l'itinéraire y va puis revient par le même chemin.
 */
export function trimSpurs(points) {
  const out = [];
  for (const p of points) {
    const n = out.length;
    if (n >= 1 && ptKey(out[n - 1]) === ptKey(p)) continue; // point en double
    if (n >= 2 && ptKey(out[n - 2]) === ptKey(p)) {
      out.pop(); // demi-tour : on retire le bout de l'impasse
      continue;
    }
    out.push(p);
  }
  // Un vrai aller-retour (boucle impossible) ne doit pas être détruit.
  return pathLength(out) >= 0.5 * pathLength(points) ? out : points.slice();
}

/** Seuil du filtre d'altitude (m) : ignore le bruit du modèle de terrain. */
const ELE_THRESHOLD = 4;
/** Coût d'un mètre de montée en mètres de plat (course à pied). */
export const CLIMB_EQUIV = 6;

/**
 * Calcule les statistiques d'un tracé et complète chaque point avec :
 * `d` (distance cumulée, m) et `fe` (altitude filtrée, m).
 */
export function analyze(points, paceSec = 330) {
  let length = 0;
  let ascent = 0;
  let descent = 0;
  let overlap = 0;
  let minEle = Infinity;
  let maxEle = -Infinity;
  const surfaces = [0, 0, 0, 0];
  const roads = [0, 0, 0];
  const seen = new Set();

  let ref = points.find((p) => p.ele != null)?.ele ?? null;
  points[0].d = 0;
  points[0].fe = ref;

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (i > 0) {
      const prev = points[i - 1];
      const seg = haversine(prev, p);
      length += seg;
      p.d = length;
      surfaces[p.s] += seg;
      roads[p.r] += seg;
      const a = ptKey(prev);
      const b = ptKey(p);
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (seen.has(key)) overlap += seg;
      else seen.add(key);
    }
    if (p.ele != null) {
      minEle = Math.min(minEle, p.ele);
      maxEle = Math.max(maxEle, p.ele);
      if (ref == null) ref = p.ele;
      if (p.ele - ref >= ELE_THRESHOLD) {
        ascent += p.ele - ref;
        ref = p.ele;
      } else if (ref - p.ele >= ELE_THRESHOLD) {
        descent += ref - p.ele;
        ref = p.ele;
      }
    }
    p.fe = ref;
  }

  return {
    length,
    ascent,
    descent,
    minEle: Number.isFinite(minEle) ? minEle : null,
    maxEle: Number.isFinite(maxEle) ? maxEle : null,
    surfaces,
    roads,
    overlap: length ? overlap / length : 0,
    timeSec: estimateTime(length, ascent, paceSec),
  };
}

/** Temps estimé : chaque mètre de montée compte comme CLIMB_EQUIV mètres de plat. */
export function estimateTime(lengthM, ascentM, paceSec) {
  return ((lengthM + CLIMB_EQUIV * ascentM) / 1000) * paceSec;
}

/** Détail kilomètre par kilomètre (à appeler après `analyze`). Les tronçons à cheval sur deux
 * kilomètres sont répartis au prorata. */
export function splits(points, paceSec = 330) {
  const out = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const len = b.d - a.d;
    if (len <= 0) continue;
    const hasEle = a.fe != null && b.fe != null;
    const de = hasEle ? b.fe - a.fe : 0;
    let d0 = a.d;
    while (d0 < b.d - 1e-6) {
      const k = Math.floor(d0 / 1000 + 1e-9);
      const d1 = Math.min(b.d, (k + 1) * 1000);
      const f0 = (d0 - a.d) / len;
      const f1 = (d1 - a.d) / len;
      const s = (out[k] ??= { km: k + 1, length: 0, up: 0, down: 0, eleStart: null, eleEnd: null });
      if (hasEle) {
        if (s.eleStart == null) s.eleStart = a.fe + de * f0;
        s.eleEnd = a.fe + de * f1;
        const dd = de * (f1 - f0);
        if (dd > 0) s.up += dd;
        else s.down -= dd;
      }
      s.length += d1 - d0;
      d0 = d1;
    }
  }
  return out.filter(Boolean).map((s) => ({
    ...s,
    grade: s.length > 0 && s.eleStart != null && s.eleEnd != null ? (s.eleEnd - s.eleStart) / s.length : 0,
    timeSec: estimateTime(s.length, s.up, paceSec),
  }));
}

/** Indice du point le plus proche de la distance `d` (recherche dichotomique). */
export function indexAtDistance(points, d) {
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].d < d) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(points[lo - 1].d - d) < Math.abs(points[lo].d - d)) return lo - 1;
  return lo;
}

/** Pente locale (ratio) autour de l'indice i, mesurée sur ±`half` mètres. */
export function gradeAt(points, i, half = 40) {
  const d = points[i].d;
  const a = points[indexAtDistance(points, Math.max(0, d - half))];
  const b = points[indexAtDistance(points, d + half)];
  if (a.ele == null || b.ele == null || b.d - a.d < 1) return 0;
  return (b.ele - a.ele) / (b.d - a.d);
}

/** Échantillonne le tracé tous les `step` mètres environ (au plus `max` points). */
export function sample(points, max = 100) {
  const total = points[points.length - 1].d;
  const step = Math.max(60, total / max);
  const out = [points[0]];
  let next = step;
  for (const p of points) {
    if (p.d >= next) {
      out.push(p);
      next = p.d + step;
    }
  }
  return out;
}

/** Points espacés d'environ `every` mètres (repères kilométriques, flèches). */
export function marksEvery(points, every, offset = 0) {
  const out = [];
  const total = points[points.length - 1].d;
  for (let d = every + offset; d < total - every * 0.25; d += every) {
    const i = indexAtDistance(points, d);
    const j = Math.min(points.length - 1, i + 1);
    out.push({ d, i, point: points[i], next: points[j] });
  }
  return out;
}

/** Similarité entre deux tracés (part des points communs, arrondis à ~10 m). */
export function similarity(a, b) {
  const grid = (pts) => new Set(pts.map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`));
  const A = grid(a);
  const B = grid(b);
  let common = 0;
  for (const k of A) if (B.has(k)) common++;
  return common / Math.min(A.size, B.size);
}
