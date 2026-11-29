// Réglages et parcours enregistrés (stockage local de l'application).

const SETTINGS_KEY = "itineris.settings.v1";
const SAVED_KEY = "itineris.saved.v1";

export const DEFAULT_SETTINGS = {
  goal: "distance", // "distance" | "duration"
  distKm: 10,
  durMin: 45,
  paceSec: 330,
  relief: "rolling", // "flat" | "rolling" | "hilly"
  prefs: { forest: false, river: false, quiet: false, trails: false, nosteps: false },
  direction: null, // null ou cap en degrés
  basemap: "plan",
  theme: null, // null = suit le système
  start: null, // { lat, lng, label }
  nogos: [],
};

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // stockage plein ou indisponible
  }
}

export function loadSettings() {
  const s = read(SETTINGS_KEY, {});
  return { ...DEFAULT_SETTINGS, ...s, prefs: { ...DEFAULT_SETTINGS.prefs, ...(s.prefs ?? {}) } };
}

export function saveSettings(settings) {
  write(SETTINGS_KEY, settings);
}

// ---------------------------------------------------------------- parcours enregistrés

const round = (v, n) => Math.round(v * 10 ** n) / 10 ** n;

/** Version compacte d'une boucle pour le stockage. */
export function serializeLoop(loop, name) {
  return {
    id: loop.savedId ?? `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name,
    createdAt: new Date().toISOString(),
    start: loop.start,
    vias: loop.vias.map((v) => ({ lat: round(v.lat, 6), lng: round(v.lng, 6) })),
    routeOpts: loop.routeOpts,
    points: loop.points.map((p) => [round(p.lat, 6), round(p.lng, 6), p.ele == null ? null : round(p.ele, 1), p.s, p.r]),
  };
}

export function deserializePoints(rows) {
  return rows.map(([lat, lng, ele, s, r]) => ({ lat, lng, ele, s, r }));
}

export function listSaved() {
  return read(SAVED_KEY, []);
}

/** Ajoute ou met à jour un parcours ; renvoie false si le stockage est plein. */
export function putSaved(entry) {
  const all = listSaved();
  const i = all.findIndex((e) => e.id === entry.id);
  if (i >= 0) all[i] = { ...entry, createdAt: all[i].createdAt, updatedAt: new Date().toISOString() };
  else all.unshift(entry);
  return write(SAVED_KEY, all);
}

export function removeSaved(id) {
  write(
    SAVED_KEY,
    listSaved().filter((e) => e.id !== id),
  );
}
