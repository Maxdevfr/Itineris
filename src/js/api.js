// Accès aux services web. Dans l'application, tout passe par le backend Rust
// (commande `api_get`) ; dans un navigateur classique (tests), on utilise fetch.

const BASES = {
  brouter: "https://brouter.de/brouter",
  photon: "https://photon.komoot.io/api/",
  photon_reverse: "https://photon.komoot.io/reverse",
  overpass: "https://overpass-api.de/api/interpreter",
  overpass_mirror: "https://overpass.kumi.systems/api/interpreter",
  meteo: "https://api.open-meteo.com/v1/forecast",
};

const tauri = window.__TAURI__;
export const inTauri = Boolean(tauri?.core?.invoke);

async function get(service, params) {
  const pairs = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => [k, String(v)]);
  try {
    if (inTauri) return await tauri.core.invoke("api_get", { service, params: pairs });
    const resp = await fetch(`${BASES[service]}?${new URLSearchParams(pairs)}`);
    const text = await resp.text();
    if (!resp.ok) throw `${service} (${resp.status}) : ${text.slice(0, 300)}`;
    return text;
  } catch (err) {
    throw new Error(typeof err === "string" ? err : err?.message ?? String(err));
  }
}

const SERVICE_NAMES = {
  brouter: "Le calculateur d'itinéraires",
  photon: "Le service de recherche de lieux",
  photon_reverse: "Le service de recherche de lieux",
  overpass: "Le service des points d'eau",
  overpass_mirror: "Le service des points d'eau",
  meteo: "Le service météo",
};

/** Traduit une erreur technique en message compréhensible. */
export function friendlyError(err) {
  const msg = String(err?.message ?? err);
  const [, service, status] = msg.match(/^(\w+) \((\d{3})\)/) ?? [];
  const who = SERVICE_NAMES[service] ?? "Le service";
  if (/not mapped|no track found|datafile/i.test(msg))
    return "Aucun chemin trouvé ici. Choisis un départ plus proche d'une rue ou d'un sentier.";
  if (/island/i.test(msg)) return "Ce point est isolé du réseau de chemins. Déplace un peu le départ.";
  if (status === "403" && service === "brouter")
    return "Le calculateur d'itinéraires limite temporairement les demandes venant de ta connexion. Réessaie un peu plus tard.";
  if (status === "429" || /too many|retry later/i.test(msg))
    return `${who} est très sollicité. Réessaie dans une minute.`;
  if (/^5\d\d$/.test(status ?? "") || /watchdog|trop de temps|timed out/i.test(msg))
    return `${who} est surchargé. Réessaie dans un instant.`;
  if (/Connexion impossible|Failed to fetch|NetworkError|Load failed/i.test(msg))
    return "Connexion impossible. Vérifie ta connexion internet.";
  return msg;
}

/** Réessaie `fn` après une pause quand le serveur est saturé (429 / 5xx). */
async function withRetry(fn, tries = 2, pauseMs = 1500) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt < tries && /retry later|\((429|50[234])\)/i.test(err.message)) {
        await new Promise((r) => setTimeout(r, pauseMs * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
}

// ---------------------------------------------------------------- Itinéraires

export const PROFILE = "hiking-mountain"; // profil piéton : rues, chemins et sentiers

/**
 * Calcule un itinéraire passant par `points` ({lat, lng}) et renvoie le GeoJSON BRouter.
 * `profileParams` : variables du profil (valeurs 0/1 ou nombres).
 * `nogos` : zones à éviter [{lat, lng, radius}].
 */
export async function brouterRoute(points, { profileParams = {}, nogos = [] } = {}) {
  const params = {
    lonlats: points.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join("|"),
    profile: PROFILE,
    alternativeidx: 0,
    format: "geojson",
  };
  for (const [k, v] of Object.entries(profileParams)) params[`profile:${k}`] = v;
  if (nogos.length) {
    params.nogos = nogos.map((z) => `${z.lng.toFixed(6)},${z.lat.toFixed(6)},${Math.round(z.radius)}`).join("|");
  }
  // Serveur public partagé : en cas de surcharge, on patiente puis on réessaie.
  const text = await withRetry(() => get("brouter", params));
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(text.slice(0, 300));
  }
}

// ---------------------------------------------------------------- Recherche de lieux

/** Suggestions de lieux (Photon), favorisant ceux proches de `near`. */
export async function searchPlaces(query, near) {
  const json = JSON.parse(
    await get("photon", { q: query, limit: 6, lang: "fr", lat: near?.lat?.toFixed(4), lon: near?.lng?.toFixed(4) }),
  );
  const seen = new Set();
  const places = [];
  for (const f of json.features ?? []) {
    const p = f.properties ?? {};
    const street = [p.housenumber, p.street].filter(Boolean).join(" ");
    const name = p.name || street || p.city || "Lieu sans nom";
    const city = [p.postcode, p.city ?? p.county].filter(Boolean).join(" ");
    const detail = [p.name && street ? street : null, city !== name ? city : null, p.country]
      .filter(Boolean)
      .join(" · ");
    const [lng, lat] = f.geometry.coordinates;
    const key = `${name}|${detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    places.push({ name, detail, city: p.city ?? p.county ?? null, lat, lng, kind: p.osm_value ?? p.type });
  }
  return places;
}

/** Nom lisible de l'endroit le plus proche (rue, lieu…), ou null. */
export async function reversePlace(lat, lng) {
  const json = JSON.parse(await get("photon_reverse", { lat: lat.toFixed(5), lon: lng.toFixed(5), lang: "fr", limit: 1 }));
  const p = json.features?.[0]?.properties;
  if (!p) return null;
  const street = [p.housenumber, p.street].filter(Boolean).join(" ");
  const main = p.name || street;
  return [main, p.city ?? p.county].filter(Boolean).join(", ") || null;
}

// ---------------------------------------------------------------- Points d'eau et toilettes

/** Points d'eau potable et toilettes à moins de `radius` m de la ligne `latlngs`. */
export async function fetchPois(latlngs, radius = 60) {
  const line = latlngs.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join(",");
  const query =
    `[out:json][timeout:25];` +
    `nwr(around:${radius},${line})[~"^(amenity|man_made)$"~"^(drinking_water|water_point|toilets|water_tap)$"];` +
    `out center tags;`;
  // Serveur principal, puis un miroir s'il est saturé.
  let text;
  try {
    text = await get("overpass", { data: query });
  } catch (err) {
    if (!/\((429|50[234])\)|Connexion impossible/i.test(err.message)) throw err;
    text = await withRetry(() => get("overpass_mirror", { data: query }), 1, 2500);
  }
  const json = JSON.parse(text);
  return (json.elements ?? [])
    .map((e) => {
      const t = e.tags ?? {};
      const kind = t.amenity === "toilets" ? "toilets" : "water";
      if (t.man_made === "water_tap" && t.drinking_water !== "yes") return null;
      if (t.drinking_water === "no" || t.access === "private" || t.access === "no") return null;
      return {
        id: `${e.type}/${e.id}`,
        kind,
        lat: e.lat ?? e.center?.lat,
        lng: e.lon ?? e.center?.lon,
        name: t.name ?? null,
        fee: t.fee === "yes",
      };
    })
    .filter((p) => p && p.lat != null);
}

// ---------------------------------------------------------------- Météo

const WEATHER = [
  [[0], "sun", "moon", "Ciel dégagé"],
  [[1, 2], "cloud-sun", "cloud", "Éclaircies"],
  [[3], "cloud", "cloud", "Couvert"],
  [[45, 48], "fog", "fog", "Brouillard"],
  [[51, 53, 55, 56, 57], "drizzle", "drizzle", "Bruine"],
  [[61, 63, 65, 66, 67], "rain", "rain", "Pluie"],
  [[71, 73, 75, 77, 85, 86], "snow", "snow", "Neige"],
  [[80, 81, 82], "drizzle", "rain", "Averses"],
  [[95, 96, 99], "storm", "storm", "Orage"],
];

export async function fetchWeather(lat, lng) {
  const json = JSON.parse(
    await get("meteo", {
      latitude: lat.toFixed(4),
      longitude: lng.toFixed(4),
      current: "temperature_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,is_day",
      daily: "sunrise,sunset",
      timezone: "auto",
      forecast_days: 1,
    }),
  );
  const c = json.current;
  const entry = WEATHER.find(([codes]) => codes.includes(c.weather_code)) ?? WEATHER[2];
  const hhmm = (iso) => iso?.slice(11, 16).replace(":", " h ");
  return {
    temp: c.temperature_2m,
    feels: c.apparent_temperature,
    wind: c.wind_speed_10m,
    precip: c.precipitation,
    icon: c.is_day ? entry[1] : entry[2],
    label: entry[3],
    sunrise: hhmm(json.daily?.sunrise?.[0]),
    sunset: hhmm(json.daily?.sunset?.[0]),
  };
}

// ---------------------------------------------------------------- Fichiers

/** Enregistre un fichier texte : boîte de dialogue native dans l'appli, téléchargement sinon. */
export async function saveTextFile(defaultName, content) {
  if (inTauri) {
    const path = await tauri.dialog.save({
      defaultPath: defaultName,
      filters: [{ name: "GPX", extensions: ["gpx"] }],
    });
    if (!path) return null;
    await tauri.core.invoke("save_gpx", { path, content });
    return path;
  }
  const url = URL.createObjectURL(new Blob([content], { type: "application/gpx+xml" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: defaultName });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return defaultName;
}
