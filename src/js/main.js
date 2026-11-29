// Itineris — point d'entrée : état de l'application et liaison de l'interface.

import { MapView, BASEMAPS } from "./map.js";
import { ElevationChart } from "./chart.js";
import { generateLoops, computeRoute } from "./generator.js";
import { analyze, sample, estimateTime, haversine, CLIMB_EQUIV } from "./analysis.js";
import {
  brouterRoute,
  searchPlaces,
  reversePlace,
  fetchPois,
  fetchWeather,
  saveTextFile,
  friendlyError,
  inTauri,
} from "./api.js";
import { loadSettings, saveSettings, listSaved, putSaved, removeSaved, serializeLoop, deserializePoints } from "./store.js";
import { toGpx, fileName } from "./gpx.js";
import { icon, iconEl } from "./icons.js";
import * as fmt from "./format.js";
import {
  $,
  h,
  renderCards,
  renderSkeletons,
  renderStats,
  renderTerrain,
  renderSplits,
  renderWater,
  computeBadges,
  createVizTip,
  toast,
} from "./ui.js";

/** Dénivelé positif visé, en mètres par kilomètre. */
const RELIEF = { flat: 4, rolling: 12, hilly: 25 };
const LETTERS = "ABCDE";
const COUNT = 5;
const SIDEBAR_RIGHT = 388;

const settings = loadSettings();
const state = {
  start: settings.start, // { lat, lng, label }
  nogos: settings.nogos ?? [],
  loops: [], // boucles générées
  displayed: [], // boucles visibles sur la carte
  selected: null,
  generating: false,
  editing: false,
  showWater: false,
  pois: new WeakMap(), // boucle -> points d'eau
};

const persist = () => saveSettings({ ...settings, start: state.start, nogos: state.nogos });
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const seriesColor = (loop) => cssVar(`--series-${loop.slot + 1}`);
const vizTip = createVizTip();

// ============================================================ carte et profil

const mapView = new MapView($("map"), {
  onMapClick: (latlng) => {
    closeMenu();
    if (!state.start) setStart(latlng);
  },
  onStartMove: (latlng) => setStart(latlng, null, { keepView: true }),
  onContextMenu: (latlng, point) => openMenu(latlng, point),
  onLoopClick: (loop) => selectLoop(loop),
  onRouteHover: (i) => hoverAt(i, "map"),
  onRouteLeave: () => hoverAt(null),
  onViaDrag: (i, latlng) =>
    rerouteSelected((loop) => loop.vias.map((v, j) => (j === i ? { lat: latlng.lat, lng: latlng.lng } : v))),
  onViaRemove: (i) =>
    rerouteSelected((loop) => {
      if (loop.vias.length <= 1) {
        toast("Une boucle a besoin d'au moins un point de passage.", "error");
        return null;
      }
      return loop.vias.filter((_, j) => j !== i);
    }),
  onRouteInsert: (latlng, index) => insertVia(latlng, index),
  onZoneClick: (zone) => removeZone(zone),
});

const chart = new ElevationChart($("chart"), {
  onHover: (i) => hoverAt(i, "chart"),
  onLeave: () => mapView.hideHover(),
});

function hoverAt(i, source) {
  const loop = state.selected;
  if (i == null || !loop) {
    mapView.hideHover();
    if (source !== "chart") chart.setCursor(null);
    return;
  }
  mapView.showHover(loop, i, chart.describe(i));
  if (source !== "chart") chart.setCursor(i);
}

function updateInsets() {
  const details = $("details");
  const visible = !details.hidden;
  const collapsed = details.classList.contains("collapsed");
  document.body.classList.toggle("has-details", visible);
  document.body.classList.toggle("details-collapsed", visible && collapsed);
  const panelH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--details-h")) || 300;
  mapView.setInsets({ left: SIDEBAR_RIGHT, top: 16, right: 0, bottom: visible ? (collapsed ? 78 : panelH + 16) : 0 });
}

// ============================================================ thème et fond de carte

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  redrawAll();
}

$("theme-toggle").addEventListener("click", () => {
  settings.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  persist();
  applyTheme(settings.theme);
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
  if (!settings.theme) applyTheme(e.matches ? "dark" : "light");
});

function bindSegmented(el, value, onChange) {
  const set = (v) =>
    el.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.value === String(v))));
  set(value);
  el.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    set(b.dataset.value);
    onChange(b.dataset.value);
  });
  return set;
}

if (!BASEMAPS[settings.basemap]) settings.basemap = "plan"; // ancien réglage « Nuit »
for (const [key, def] of Object.entries(BASEMAPS)) {
  $("basemaps").append(h("button", { "data-value": key, title: `Fond de carte : ${def.label}` }, def.label));
}
bindSegmented($("basemaps"), settings.basemap, (v) => {
  settings.basemap = v;
  persist();
  mapView.setBasemap(v);
  redrawMap();
});
mapView.setBasemap(settings.basemap);

// ============================================================ réglages

function setRangeFill(input) {
  const pct = ((input.value - input.min) / (input.max - input.min)) * 100;
  input.style.setProperty("--fill", `${pct}%`);
}

function targetMeters() {
  if (settings.goal === "distance") return settings.distKm * 1000;
  const flat = ((settings.durMin * 60) / settings.paceSec) * 1000;
  return flat / (1 + (CLIMB_EQUIV * RELIEF[settings.relief]) / 1000);
}

function updateGoalUI() {
  const isDist = settings.goal === "distance";
  $("goal-distance").hidden = !isDist;
  $("goal-duration").hidden = isDist;
  $("dist").value = settings.distKm;
  $("dur").value = settings.durMin;
  setRangeFill($("dist"));
  setRangeFill($("dur"));
  $("dist-out").innerHTML = `${fmt.int(Math.floor(settings.distKm))}${settings.distKm % 1 ? `,${Math.round((settings.distKm % 1) * 10)}` : ""}<span>km</span>`;
  $("dur-out").innerHTML = `${fmt.duration(settings.durMin * 60).replace(" min", "")}<span>${settings.durMin < 60 ? "min" : ""}</span>`;
  for (const b of $("dist-presets").children) b.setAttribute("aria-pressed", String(Number(b.dataset.v) === settings.distKm));
  for (const b of $("dur-presets").children) b.setAttribute("aria-pressed", String(Number(b.dataset.v) === settings.durMin));
  const tM = targetMeters();
  $("goal-hint").textContent = isDist
    ? `≈ ${fmt.duration(estimateTime(tM, (tM / 1000) * RELIEF[settings.relief], settings.paceSec))}`
    : `≈ ${fmt.km(tM)} km`;
}

bindSegmented($("goal-mode"), settings.goal, (v) => {
  settings.goal = v;
  persist();
  updateGoalUI();
});

$("dist").addEventListener("input", (e) => {
  settings.distKm = Number(e.target.value);
  persist();
  updateGoalUI();
});
$("dur").addEventListener("input", (e) => {
  settings.durMin = Number(e.target.value);
  persist();
  updateGoalUI();
});
$("dist-presets").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  settings.distKm = Number(b.dataset.v);
  persist();
  updateGoalUI();
});
$("dur-presets").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  settings.durMin = Number(b.dataset.v);
  persist();
  updateGoalUI();
});

const paceInput = $("pace");
paceInput.value = fmt.pace(settings.paceSec);
paceInput.addEventListener("input", () => {
  const sec = fmt.parsePace(paceInput.value);
  paceInput.classList.toggle("invalid", sec == null);
  if (sec == null) return;
  settings.paceSec = sec;
  persist();
  updateGoalUI();
  refreshTimes();
});
paceInput.addEventListener("blur", () => {
  paceInput.value = fmt.pace(settings.paceSec);
  paceInput.classList.remove("invalid");
});

bindSegmented($("relief"), settings.relief, (v) => {
  settings.relief = v;
  persist();
  updateGoalUI();
});

for (const b of $("prefs").children) b.setAttribute("aria-pressed", String(Boolean(settings.prefs[b.dataset.pref])));
$("prefs").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  settings.prefs[b.dataset.pref] = !settings.prefs[b.dataset.pref];
  b.setAttribute("aria-pressed", String(settings.prefs[b.dataset.pref]));
  persist();
});

bindSegmented($("direction"), settings.direction ?? "auto", (v) => {
  settings.direction = v === "auto" ? null : Number(v);
  persist();
});

function currentRouteOpts() {
  const p = {};
  if (settings.relief === "flat") p.consider_elevation = 1;
  if (settings.prefs.forest) p.consider_forest = 1;
  if (settings.prefs.river) p.consider_river = 1;
  if (settings.prefs.quiet) p.consider_noise = 1;
  if (settings.prefs.trails) p.path_preference = 20;
  if (settings.prefs.nosteps) p.allow_steps = 0;
  return { profileParams: p, nogos: state.nogos.map((z) => ({ ...z })) };
}

// ============================================================ départ

let weatherSeq = 0;

function renderStart() {
  const has = Boolean(state.start);
  $("start-card").hidden = !has;
  $("start-hint").textContent = has
    ? "Glisse le drapeau sur la carte pour déplacer le départ."
    : "…ou clique directement sur la carte.";
  $("welcome").hidden = has;
  if (has) {
    $("start-label").textContent =
      state.start.label ?? `${state.start.lat.toFixed(5)}, ${state.start.lng.toFixed(5)}`;
  }
  updateButtons();
}

async function setStart(latlng, label = null, { keepView = false } = {}) {
  const moved = Boolean(state.start);
  state.start = { lat: latlng.lat, lng: latlng.lng, label };
  mapView.setStart(state.start);
  if (!keepView) mapView.focus(state.start, Math.max(mapView.map.getZoom(), 14));
  if (moved && state.loops.length) {
    clearLoops();
    setStatus("Départ déplacé : génère de nouvelles boucles.");
  }
  renderStart();
  persist();
  loadWeather();
  if (!label) {
    const here = state.start;
    try {
      const name = await reversePlace(here.lat, here.lng);
      if (name && state.start === here) {
        here.label = name;
        renderStart();
        persist();
      }
    } catch {
      /* nom facultatif */
    }
  }
}

async function loadWeather() {
  const seq = ++weatherSeq;
  const el = $("weather");
  el.replaceChildren();
  if (!state.start) return;
  try {
    const w = await fetchWeather(state.start.lat, state.start.lng);
    if (seq !== weatherSeq) return;
    el.title = w.label;
    const parts = [
      h("span", { class: "w-item", title: w.label, html: icon(w.icon) }, h("strong", {}, `${Math.round(w.temp)}°`), `ressenti ${Math.round(w.feels)}°`),
      h("span", { class: "w-item", title: "Vent", html: icon("wind") }, `${Math.round(w.wind)} km/h`),
      w.precip > 0
        ? h("span", { class: "w-item", title: "Précipitations", html: icon("droplet") }, `${String(w.precip).replace(".", ",")} mm`)
        : null,
      w.sunset ? h("span", { class: "w-item", title: "Coucher du soleil", html: icon("sunset") }, w.sunset) : null,
    ];
    el.replaceChildren(...parts.filter(Boolean));
  } catch {
    /* la météo est un bonus : on n'affiche rien en cas d'échec */
  }
}

$("locate").addEventListener("click", () => {
  if (!navigator.geolocation) {
    toast("Géolocalisation indisponible sur cet ordinateur.", "error");
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => setStart({ lat: pos.coords.latitude, lng: pos.coords.longitude }, "Ma position"),
    () => toast("Position indisponible. Cherche une adresse ou clique sur la carte.", "error"),
    { timeout: 8000 },
  );
});

// ============================================================ recherche de lieux

const query = $("query");
const sugList = $("suggestions");
let searchTimer = null;
let searchSeq = 0;
let suggestions = [];
let activeSug = -1;

const KIND_ICONS = [
  [/park|garden|forest|wood|nature|meadow/, "tree"],
  [/water|river|lake|canal|beach|stream/, "waves"],
  [/station|halt|tram|subway|bus/, "train"],
  [/stadium|track|pitch|sports/, "stadium"],
  [/city|town|village|hamlet|suburb|municipality|locality/, "building"],
  [/peak|hill|mountain/, "mountain"],
];
const kindIcon = (kind) => KIND_ICONS.find(([re]) => re.test(kind ?? ""))?.[1] ?? "pin";

function hideSuggestions() {
  sugList.hidden = true;
  query.setAttribute("aria-expanded", "false");
  activeSug = -1;
}

function renderSuggestions(empty = false) {
  sugList.replaceChildren(
    ...(empty
      ? [h("li", { class: "s-empty" }, "Aucun lieu trouvé.")]
      : suggestions.map((p, i) =>
          h(
            "li",
            {
              role: "option",
              id: `sug-${i}`,
              "aria-selected": String(i === activeSug),
              onmousedown: (e) => {
                e.preventDefault();
                pickPlace(p);
              },
            },
            h("span", { class: "s-icon", html: icon(kindIcon(p.kind)) }),
            h("span", { class: "s-text" }, h("div", { class: "s-name" }, p.name), p.detail ? h("div", { class: "s-detail" }, p.detail) : null),
          ),
        )),
  );
  sugList.hidden = false;
  query.setAttribute("aria-expanded", "true");
  if (activeSug >= 0) query.setAttribute("aria-activedescendant", `sug-${activeSug}`);
}

async function runSearch(text, pickFirst = false) {
  const seq = ++searchSeq;
  try {
    const res = await searchPlaces(text, mapView.map.getCenter());
    if (seq !== searchSeq) return;
    suggestions = res;
    activeSug = res.length ? 0 : -1;
    if (pickFirst && res.length) pickPlace(res[0]);
    else renderSuggestions(!res.length);
  } catch (err) {
    if (seq === searchSeq) toast(friendlyError(err), "error");
  }
}

function pickPlace(p) {
  query.value = p.name;
  hideSuggestions();
  setStart({ lat: p.lat, lng: p.lng }, p.city && p.city !== p.name ? `${p.name}, ${p.city}` : p.name);
}

query.addEventListener("input", () => {
  clearTimeout(searchTimer);
  const text = query.value.trim();
  if (text.length < 3) {
    hideSuggestions();
    return;
  }
  searchTimer = setTimeout(() => runSearch(text), 300);
});
query.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    if (!suggestions.length) return;
    e.preventDefault();
    activeSug = (activeSug + (e.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length;
    renderSuggestions();
  } else if (e.key === "Enter") {
    e.preventDefault();
    clearTimeout(searchTimer);
    if (!sugList.hidden && suggestions[activeSug]) pickPlace(suggestions[activeSug]);
    else if (query.value.trim().length >= 2) runSearch(query.value.trim(), true);
  } else if (e.key === "Escape") {
    hideSuggestions();
  }
});
query.addEventListener("blur", () => setTimeout(hideSuggestions, 120));

// ============================================================ génération

function setStatus(text, error = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", error);
}

function updateButtons() {
  $("generate").disabled = !state.start || state.generating;
  $("reroll").disabled = !state.start || state.generating || !state.loops.length;
  $("generate").querySelector("span").textContent = state.generating
    ? "Calcul en cours…"
    : state.loops.length
      ? "Régénérer les boucles"
      : "Générer les boucles";
}

function setProgress(done, total) {
  $("progress").hidden = done >= total;
  $("progress").querySelector(".bar").style.width = `${Math.max(8, (done / total) * 100)}%`;
}

function defaultName(stats) {
  const where = state.start?.label?.split(",")[0];
  return `Boucle ${fmt.km(stats.length)} km${where ? ` – ${where}` : ""}`;
}

function clearLoops() {
  state.loops = [];
  if (!state.displayed.some((l) => l.savedId && !l.letter)) {
    state.displayed = [];
    state.selected = null;
  }
  $("results").replaceChildren();
  mapView.drawLoops(state.displayed, state.selected);
  showDetails(state.selected);
  updateButtons();
}

async function generate() {
  if (!state.start || state.generating) return;
  state.generating = true;
  switchTab("create");
  clearLoops();
  state.displayed = [];
  state.selected = null;
  mapView.drawLoops([], null);
  showDetails(null);
  updateButtons();
  setStatus("Exploration des alentours…");
  renderSkeletons($("results"), COUNT);
  setProgress(0, COUNT);
  mapView.focus(state.start, Math.min(mapView.map.getZoom(), 14));

  const routeOpts = currentRouteOpts();
  const targetM = targetMeters();
  try {
    const found = await generateLoops(brouterRoute, {
      start: state.start,
      targetM,
      targetAscent: (targetM / 1000) * RELIEF[settings.relief],
      direction: settings.direction,
      paceSec: settings.paceSec,
      count: COUNT,
      routeOpts,
      onProgress: (done, total, res) => {
        setProgress(done, total);
        setStatus(`Calcul des boucles… ${done}/${total}`);
        if (res) mapView.addPreview(res.points);
      },
    });
    state.loops = found.map((l, i) => ({
      ...l,
      letter: LETTERS[i],
      slot: i,
      start: { ...state.start },
      routeOpts,
      history: [],
      name: defaultName(l.stats),
      autoName: true,
    }));
    computeBadges(state.loops);
    state.displayed = state.loops;
    selectLoop(state.loops[0]);
    mapView.fitTo(state.loops.flatMap((l) => l.points)); // vue d'ensemble des propositions
    setStatus(
      `${state.loops.length} boucle${state.loops.length > 1 ? "s" : ""} prête${state.loops.length > 1 ? "s" : ""}. ` +
        "Glisse les points blancs pour ajuster le tracé.",
    );
  } catch (err) {
    $("results").replaceChildren();
    setStatus(friendlyError(err), true);
    toast(friendlyError(err), "error", 6000);
  } finally {
    mapView.clearPreview();
    $("progress").hidden = true;
    state.generating = false;
    updateButtons();
  }
}

$("generate").addEventListener("click", generate);
$("reroll").addEventListener("click", generate);

// ============================================================ sélection et affichage

function renderLoopList() {
  renderCards($("results"), state.loops, {
    selected: state.selected,
    onSelect: (loop) => selectLoop(loop, { fit: true }),
    onHover: (loop) => highlight(loop),
  });
}

function highlight(loop) {
  for (const [l, { line }] of mapView.loopLayers) {
    if (l === state.selected) continue;
    line.setStyle(l === loop ? { opacity: 1, weight: 5 } : { opacity: 0.8, weight: 3.5 });
  }
}

function selectLoop(loop, { fit = false } = {}) {
  state.selected = loop;
  if (state.loops.includes(loop)) renderLoopList();
  renderSavedList();
  redrawMap();
  showDetails(loop);
  if (fit && loop) mapView.fitTo(loop.points);
  loadPois(loop);
}

function redrawMap() {
  mapView.drawLoops(state.displayed, state.selected);
  const pois = state.showWater && state.selected ? state.pois.get(state.selected) : null;
  mapView.drawPois(pois ?? []);
  mapView.drawZones(state.nogos);
}

function redrawAll() {
  redrawMap();
  if (state.selected) showDetails(state.selected);
}

let sideTab = "terrain";

function setSideTab(name) {
  sideTab = name;
  for (const [tab, view] of [
    ["st-terrain", "terrain-view"],
    ["st-splits", "splits-view"],
    ["st-water", "water-view"],
  ]) {
    const on = tab === `st-${name}`;
    $(tab).setAttribute("aria-selected", String(on));
    $(view).hidden = !on;
  }
}
$("st-terrain").addEventListener("click", () => setSideTab("terrain"));
$("st-splits").addEventListener("click", () => setSideTab("splits"));
$("st-water").addEventListener("click", () => setSideTab("water"));

function showDetails(loop) {
  const panel = $("details");
  panel.hidden = !loop;
  updateInsets();
  if (!loop) return;

  const key = $("d-key");
  if (loop.letter) key.textContent = loop.letter;
  else key.innerHTML = icon("star");
  key.style.cssText = `--c: var(--series-${loop.slot + 1}); --ink: var(--series-ink-${loop.slot + 1})`;
  if (document.activeElement !== $("d-name")) $("d-name").value = loop.name;
  $("d-badges").replaceChildren(...(loop.badges ?? []).map((b) => h("span", { class: `badge ${b.cls ?? ""}` }, b.text)));
  $("d-undo").hidden = !loop.history?.length;
  $("d-save").querySelector(".btn-label").textContent = loop.savedId ? "Mettre à jour" : "Enregistrer";
  $("d-water").setAttribute("aria-pressed", String(state.showWater));
  $("st-water").hidden = !state.showWater;
  if (!state.showWater && sideTab === "water") setSideTab("terrain");

  renderStats($("d-stats"), loop, settings.paceSec);
  chart.setData(loop.points, seriesColor(loop));
  renderTerrain($("terrain-view"), loop, vizTip);
  renderSplits($("splits-view"), loop, settings.paceSec);
  if (state.showWater) {
    const pois = state.pois.get(loop);
    if (pois) renderWater($("water-view"), pois, (p) => mapView.focus(p, 17));
  }
}

$("d-name").addEventListener("input", (e) => {
  if (!state.selected) return;
  state.selected.name = e.target.value.trim() || state.selected.name;
  state.selected.autoName = false;
});
$("d-name").addEventListener("change", () => {
  const loop = state.selected;
  if (loop?.savedId) {
    putSaved(serializeLoop(loop, loop.name));
    renderSavedList();
  }
});
$("d-name").addEventListener("keydown", (e) => {
  if (e.key === "Enter") e.target.blur();
});

$("d-collapse").addEventListener("click", () => {
  const collapsed = $("details").classList.toggle("collapsed");
  $("d-collapse").setAttribute("aria-expanded", String(!collapsed));
  updateInsets();
});

function refreshTimes() {
  for (const loop of [...state.loops, ...state.displayed]) {
    loop.stats.timeSec = estimateTime(loop.stats.length, loop.stats.ascent, settings.paceSec);
  }
  if (state.loops.length) renderLoopList();
  if (state.selected) showDetails(state.selected);
}

// ============================================================ modification du tracé

const snapshot = (loop) => ({ vias: loop.vias, points: loop.points, stats: loop.stats });

function afterLoopChange(loop) {
  loop.stats.timeSec = estimateTime(loop.stats.length, loop.stats.ascent, settings.paceSec);
  if (loop.autoName) loop.name = defaultName(loop.stats);
  if (state.loops.includes(loop)) {
    computeBadges(state.loops);
    renderLoopList();
  }
  redrawMap();
  showDetails(loop);
  loadPois(loop);
}

async function rerouteSelected(makeVias) {
  const loop = state.selected;
  if (!loop || state.editing) return;
  const vias = makeVias(loop);
  if (!vias) {
    mapView.drawDecorations(loop);
    return;
  }
  state.editing = true;
  document.body.classList.add("busy");
  try {
    const points = await computeRoute(brouterRoute, loop.start, vias, loop.routeOpts);
    loop.history.push(snapshot(loop));
    loop.vias = vias;
    loop.points = points;
    loop.stats = analyze(points, settings.paceSec);
    state.pois.delete(loop);
    afterLoopChange(loop);
  } catch (err) {
    toast(friendlyError(err), "error");
    mapView.drawDecorations(loop); // remet les poignées en place
  } finally {
    state.editing = false;
    document.body.classList.remove("busy");
  }
}

function insertVia(latlng, index) {
  const loop = state.selected;
  if (!loop) return;
  const viaIdx = loop.vias.map((v) => mapView.nearestIndex(loop, v));
  let k = viaIdx.findIndex((vi) => vi > index);
  if (k === -1) k = loop.vias.length;
  loop.history.push(snapshot(loop));
  loop.vias = [...loop.vias.slice(0, k), { lat: latlng.lat, lng: latlng.lng }, ...loop.vias.slice(k)];
  afterLoopChange(loop);
  toast("Point ajouté : glisse-le pour modifier le parcours.");
}

function undo() {
  const loop = state.selected;
  const prev = loop?.history?.pop();
  if (!prev) return;
  Object.assign(loop, prev);
  state.pois.delete(loop);
  afterLoopChange(loop);
}
$("d-undo").addEventListener("click", undo);

// ============================================================ points d'eau

async function loadPois(loop) {
  if (!state.showWater || !loop) {
    mapView.drawPois([]);
    return;
  }
  let pois = state.pois.get(loop);
  if (!pois) {
    $("water-view").replaceChildren(h("p", { class: "hint" }, "Recherche des points d'eau et toilettes…"));
    try {
      const raw = await fetchPois(sample(loop.points, 90));
      pois = [];
      for (const p of raw.map((q) => ({ ...q, d: loop.points[mapView.nearestIndex(loop, q)].d })).sort((a, b) => a.d - b.d)) {
        // deux équipements du même type à moins de 40 m : on n'en garde qu'un
        if (!pois.some((q) => q.kind === p.kind && haversine(q, p) < 40)) pois.push(p);
      }
      state.pois.set(loop, pois);
    } catch (err) {
      $("water-view").replaceChildren(h("p", { class: "hint" }, friendlyError(err)));
      return;
    }
  }
  if (state.selected !== loop || !state.showWater) return;
  mapView.drawPois(pois);
  renderWater($("water-view"), pois, (p) => mapView.focus(p, 17));
}

$("d-water").addEventListener("click", () => {
  state.showWater = !state.showWater;
  $("d-water").setAttribute("aria-pressed", String(state.showWater));
  $("st-water").hidden = !state.showWater;
  setSideTab(state.showWater ? "water" : "terrain");
  loadPois(state.selected);
});

// ============================================================ export et parcours enregistrés

async function exportSelected() {
  const loop = state.selected;
  if (!loop) return;
  try {
    const pois = state.showWater ? (state.pois.get(loop) ?? []) : [];
    const path = await saveTextFile(fileName(loop.name), toGpx({ name: loop.name, points: loop.points, pois }));
    if (path) toast(`GPX enregistré : ${String(path).split(/[\\/]/).pop()}`);
  } catch (err) {
    toast(friendlyError(err), "error");
  }
}
$("d-export").addEventListener("click", exportSelected);

function saveSelected() {
  const loop = state.selected;
  if (!loop) return;
  const update = Boolean(loop.savedId);
  const entry = serializeLoop(loop, loop.name);
  if (!putSaved(entry)) {
    toast("Stockage plein : supprime d'anciens parcours.", "error");
    return;
  }
  loop.savedId = entry.id;
  toast(update ? "Parcours mis à jour." : "Parcours enregistré dans « Mes parcours ».");
  renderSavedList();
  showDetails(loop);
}
$("d-save").addEventListener("click", saveSelected);

function savedToLoop(entry) {
  const points = deserializePoints(entry.points);
  return {
    savedId: entry.id,
    name: entry.name,
    createdAt: entry.createdAt,
    slot: 0,
    letter: null,
    start: entry.start,
    vias: entry.vias,
    routeOpts: entry.routeOpts ?? { profileParams: {}, nogos: [] },
    points,
    stats: analyze(points, settings.paceSec),
    history: [],
    badges: [],
  };
}

let savedLoops = [];

function renderSavedList() {
  const entries = listSaved();
  $("saved-count").textContent = entries.length || "";
  $("saved-empty").hidden = entries.length > 0;
  // réutilise les objets déjà ouverts pour garder la sélection
  savedLoops = entries.map((e) => {
    const open = state.displayed.find((l) => l.savedId === e.id && !l.letter);
    if (open) {
      open.name = e.name;
      return open;
    }
    return savedToLoop(e);
  });
  renderCards($("saved-list"), savedLoops, {
    saved: true,
    selected: state.selected,
    onSelect: (loop) => {
      state.displayed = [loop];
      selectLoop(loop, { fit: true });
    },
    onDelete: (loop) => {
      const entry = entries.find((e) => e.id === loop.savedId);
      removeSaved(loop.savedId);
      if (state.selected === loop) {
        state.displayed = state.displayed.filter((l) => l !== loop);
        state.selected = null;
        redrawMap();
        showDetails(null);
      }
      for (const l of state.loops) if (l.savedId === loop.savedId) delete l.savedId;
      renderSavedList();
      toast(`« ${loop.name} » supprimé.`, "info", 6000, {
        label: "Annuler",
        fn: () => {
          putSaved(entry);
          renderSavedList();
        },
      });
    },
  });
}

// ============================================================ onglets

function switchTab(name) {
  const create = name === "create";
  $("tab-create").setAttribute("aria-selected", String(create));
  $("tab-saved").setAttribute("aria-selected", String(!create));
  $("panel-create").hidden = !create;
  $("panel-saved").hidden = create;
  if (create && state.displayed.some((l) => !l.letter)) {
    // retour aux boucles générées
    state.displayed = state.loops;
    state.selected = state.loops[0] ?? null;
    if (state.loops.length) renderLoopList();
    redrawMap();
    showDetails(state.selected);
  }
}
$("tab-create").addEventListener("click", () => switchTab("create"));
$("tab-saved").addEventListener("click", () => switchTab("saved"));

// ============================================================ zones à éviter et menu contextuel

function addZone(latlng) {
  state.nogos.push({ lat: latlng.lat, lng: latlng.lng, radius: 150 });
  persist();
  redrawMap();
  toast("Zone évitée : elle sera contournée à la prochaine génération.");
}

function removeZone(zone) {
  state.nogos = state.nogos.filter((z) => z !== zone);
  persist();
  redrawMap();
}

const menu = $("ctx-menu");

function closeMenu() {
  menu.hidden = true;
}

function openMenu(latlng, point) {
  const item = (iconName, label, fn) =>
    h(
      "button",
      {
        role: "menuitem",
        onclick: () => {
          closeMenu();
          fn();
        },
      },
      iconEl(iconName),
      label,
    );
  const items = [
    item("flag", "Partir d'ici", () => setStart(latlng, null, { keepView: true })),
    item("ban", "Éviter cette zone (150 m)", () => addZone(latlng)),
    state.nogos.length
      ? item("eraser", `Retirer les zones évitées (${state.nogos.length})`, () => {
          state.nogos = [];
          persist();
          redrawMap();
        })
      : null,
  ];
  menu.replaceChildren(...items.filter(Boolean));
  menu.hidden = false;
  const w = menu.offsetWidth;
  const hgt = menu.offsetHeight;
  menu.style.left = `${Math.min(point.x, innerWidth - w - 8)}px`;
  menu.style.top = `${Math.min(point.y, innerHeight - hgt - 8)}px`;
  menu.querySelector("button")?.focus();
}

document.addEventListener("pointerdown", (e) => {
  if (!menu.hidden && !menu.contains(e.target)) closeMenu();
});

// Pas de menu contextuel du navigateur (sauf dans les champs de texte).
document.addEventListener("contextmenu", (e) => {
  if (!e.target.closest("input, textarea")) e.preventDefault();
});

// Les liens (crédits de la carte) s'ouvrent dans le navigateur, pas dans l'appli.
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[href^='http']");
  if (!a) return;
  e.preventDefault();
  if (inTauri) window.__TAURI__.opener?.openUrl(a.href);
  else window.open(a.href, "_blank", "noopener");
});

// ============================================================ raccourcis clavier

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeMenu();
    return;
  }
  const typing = e.target.closest?.("input, textarea, [contenteditable]");
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !typing) {
    e.preventDefault();
    undo();
    return;
  }
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === "g" || k === "r") generate();
  else if (k === "e") exportSelected();
  else if (k === "s") saveSelected();
  else if (/^[1-5]$/.test(k) && state.loops[Number(k) - 1]) selectLoop(state.loops[Number(k) - 1], { fit: true });
  else return;
  e.preventDefault();
});

// ============================================================ démarrage

addEventListener("resize", updateInsets);

updateGoalUI();
renderStart();
renderSavedList();
updateInsets();
redrawMap();
if (state.start) {
  mapView.setStart(state.start);
  mapView.map.setView(state.start, 14);
  mapView.focus(state.start, 14);
  loadWeather();
}

// Mode démonstration (tests) : #demo=lat,lng[,km][&water=1][&hover=0.4][&tab=saved]
const demo = new URLSearchParams(location.hash.slice(1));
if (demo.has("demo")) {
  const [lat, lng, dist] = demo.get("demo").split(",").map(Number);
  if (dist) settings.distKm = dist;
  updateGoalUI();
  await setStart({ lat, lng }, demo.get("label"));
  await generate();
  if (demo.get("water") === "1") $("d-water").click();
  if (demo.has("hover") && state.selected) {
    const pts = state.selected.points;
    const i = pts.findIndex((p) => p.d >= Number(demo.get("hover")) * pts.at(-1).d);
    setTimeout(() => hoverAt(i, "map"), 1200);
  }
  if (demo.get("tab") === "splits") setSideTab("splits");
}
