// Carte Leaflet : fonds de carte, départ, boucles, repères kilométriques,
// poignées d'édition, zones à éviter, points d'eau, menu contextuel.

import { marksEvery } from "./analysis.js";
import { bearing } from "./generator.js";
import { km, escapeHtml } from "./format.js";
import { icon } from "./icons.js";

export const BASEMAPS = {
  plan: {
    label: "Plan",
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    options: { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' },
  },
  topo: {
    label: "Relief",
    url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
    options: {
      maxZoom: 19,
      maxNativeZoom: 17,
      subdomains: "abc",
      attribution: '© OpenStreetMap · <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
    },
  },
  satellite: {
    label: "Satellite",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    options: { maxZoom: 19, attribution: "Imagerie © Esri, Maxar, Earthstar Geographics" },
    dark: true,
  },
};

const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export class MapView {
  /**
   * handlers : onMapClick, onStartMove, onContextMenu(latlng, point), onLoopClick(loop),
   * onRouteHover(index), onRouteLeave(), onViaDrag(i, latlng), onViaRemove(i),
   * onRouteInsert(latlng, index), onZoneClick(zone)
   */
  constructor(el, handlers) {
    this.h = handlers;
    this.map = L.map(el, { zoomControl: false, attributionControl: true, worldCopyJump: true, zoomSnap: 0.5 }).setView([46.6, 2.4], 6);
    this.map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
    L.control.zoom({ position: "bottomright", zoomInTitle: "Zoomer", zoomOutTitle: "Dézoomer" }).addTo(this.map);
    L.control.scale({ position: "bottomright", imperial: false }).addTo(this.map);

    for (const [name, z] of [["loops", 410], ["selected", 420], ["hover", 615]]) {
      this.map.createPane(name).style.zIndex = z;
    }

    this.layers = { loops: L.layerGroup().addTo(this.map), decor: L.layerGroup().addTo(this.map) };
    this.preview = L.layerGroup().addTo(this.map);
    this.zonesLayer = L.layerGroup().addTo(this.map);
    this.poiLayer = L.layerGroup().addTo(this.map);
    this.loopLayers = new Map();
    this.startMarker = null;
    this.basemapName = null;
    this.tileLayer = null;

    this.hoverMarker = L.circleMarker([0, 0], {
      pane: "hover",
      radius: 7,
      weight: 3,
      color: "#ffffff",
      fillOpacity: 1,
      interactive: false,
    });
    this.hoverMarker.bindTooltip("", { direction: "top", offset: [0, -10], className: "hover-tip" });

    this.map.on("click", (e) => this.h.onMapClick?.(e.latlng));
    this.map.on("contextmenu", (e) => {
      e.originalEvent?.preventDefault();
      this.h.onContextMenu?.(e.latlng, e.containerPoint);
    });
  }

  /** Marges visibles (le panneau latéral et le panneau du bas recouvrent la carte). */
  setInsets(insets) {
    this.insets = insets;
  }

  setBasemap(name) {
    const def = BASEMAPS[name] ?? BASEMAPS.plan;
    if (this.tileLayer) this.tileLayer.remove();
    this.tileLayer = L.tileLayer(def.url, def.options).addTo(this.map);
    this.basemapName = name;
    this.map.getContainer().classList.toggle("dark-basemap", Boolean(def.dark));
  }

  get casing() {
    return BASEMAPS[this.basemapName]?.dark ? "rgba(8,8,8,0.9)" : "rgba(255,255,255,0.95)";
  }

  // ------------------------------------------------------------ vue

  visibleCenterOffset() {
    const { left = 0, bottom = 0 } = this.insets ?? {};
    return L.point(left / 2, -bottom / 2);
  }

  /** Centre la vue sur `latlng` dans la partie visible de la carte. */
  focus(latlng, zoom = 15) {
    const z = zoom ?? this.map.getZoom();
    const p = this.map.project(latlng, z).subtract(this.visibleCenterOffset());
    this.map.flyTo(this.map.unproject(p, z), z, { duration: 0.8 });
  }

  fitTo(latlngs) {
    if (!latlngs.length) return;
    const { left = 0, bottom = 0, top = 0, right = 0 } = this.insets ?? {};
    this.map.flyToBounds(L.latLngBounds(latlngs), {
      paddingTopLeft: [left + 28, top + 28],
      paddingBottomRight: [right + 28, bottom + 28],
      duration: 0.7,
      maxZoom: 16,
    });
  }

  // ------------------------------------------------------------ départ

  setStart(latlng) {
    if (!latlng) {
      this.startMarker?.remove();
      this.startMarker = null;
      return;
    }
    if (this.startMarker) {
      this.startMarker.setLatLng(latlng);
      return;
    }
    this.startMarker = L.marker(latlng, {
      draggable: true,
      zIndexOffset: 1000,
      keyboard: false,
      title: "Départ — glisse pour le déplacer",
      icon: L.divIcon({
        className: "start-icon",
        html: '<span class="pin"><svg viewBox="0 0 24 24"><path d="M6 21V4h10l-1.5 3.5L16 11H8v10z"/></svg></span>',
        iconSize: [36, 36],
        iconAnchor: [18, 18],
      }),
    }).addTo(this.map);
    this.startMarker.on("dragend", () => this.h.onStartMove?.(this.startMarker.getLatLng()));
  }

  // ------------------------------------------------------------ aperçu pendant le calcul

  addPreview(points) {
    L.polyline(points, {
      color: cssVar("--text-2"),
      weight: 2.5,
      opacity: 0.55,
      interactive: false,
      className: "preview-line",
    }).addTo(this.preview);
  }

  clearPreview() {
    this.preview.clearLayers();
  }

  // ------------------------------------------------------------ boucles

  /** Dessine toutes les boucles ; `selected` est mise en avant avec ses repères. */
  drawLoops(loops, selected) {
    this.layers.loops.clearLayers();
    this.loopLayers.clear();
    const order = [...loops].sort((a, b) => (a === selected) - (b === selected)); // sélection au-dessus
    for (const loop of order) {
      const isSel = loop === selected;
      const color = cssVar(`--series-${loop.slot + 1}`);
      const pane = isSel ? "selected" : "loops";
      const latlngs = loop.points;
      const casing = L.polyline(latlngs, {
        pane,
        color: this.casing,
        weight: isSel ? 10 : 6,
        opacity: isSel ? 1 : 0.7,
        interactive: false,
        lineJoin: "round",
      });
      const line = L.polyline(latlngs, {
        pane,
        color,
        weight: isSel ? 5 : 3.5,
        opacity: isSel ? 1 : 0.8,
        interactive: false,
        lineJoin: "round",
      });
      const hit = L.polyline(latlngs, {
        pane,
        color: "#000",
        weight: 20,
        opacity: 0,
        bubblingMouseEvents: false,
        className: "route-hit",
      });
      hit.on("click", (e) => {
        if (isSel) this.h.onRouteInsert?.(e.latlng, this.nearestIndex(loop, e.latlng));
        else this.h.onLoopClick?.(loop);
      });
      if (isSel) {
        hit.on("mousemove", (e) => this.h.onRouteHover?.(this.nearestIndex(loop, e.latlng)));
        hit.on("mouseout", () => this.h.onRouteLeave?.());
      } else {
        hit.on("mouseover", () => line.setStyle({ opacity: 1, weight: 5 }));
        hit.on("mouseout", () => line.setStyle({ opacity: 0.8, weight: 3.5 }));
        hit.bindTooltip(`Boucle ${loop.letter} · ${km(loop.stats.length)} km`, { sticky: true, className: "hint-tip" });
      }
      const group = L.layerGroup([casing, line, hit]).addTo(this.layers.loops);
      this.loopLayers.set(loop, { group, line });
    }
    this.drawDecorations(selected);
  }

  /** Repères du parcours sélectionné : kilomètres, sens de course, poignées. */
  drawDecorations(loop) {
    this.layers.decor.clearLayers();
    if (!loop) return;
    const color = cssVar(`--series-${loop.slot + 1}`);
    const total = loop.stats.length;
    const every = total > 30000 ? 5000 : total > 15000 ? 2000 : 1000;

    // Bornes kilométriques…
    for (const m of marksEvery(loop.points, every)) {
      L.marker(m.point, {
        interactive: false,
        keyboard: false,
        icon: L.divIcon({
          className: "km-icon",
          html: `<span style="--c:${color}">${Math.round(m.d / 1000)}</span>`,
          iconSize: [22, 22],
          iconAnchor: [11, 11],
        }),
        zIndexOffset: 100,
      }).addTo(this.layers.decor);
    }
    // …et flèches de sens de course entre deux bornes.
    for (const m of marksEvery(loop.points, every, -every / 2)) {
      const deg = bearing(m.point, m.next);
      L.marker(m.point, {
        interactive: false,
        keyboard: false,
        icon: L.divIcon({
          className: "arrow-icon",
          html: `<span style="transform:rotate(${deg}deg)"><svg viewBox="0 0 16 16"><path d="M8 2 13 11 8 8.6 3 11z"/></svg></span>`,
          iconSize: [16, 16],
          iconAnchor: [8, 8],
        }),
      }).addTo(this.layers.decor);
    }

    loop.vias.forEach((via, i) => {
      const handle = L.marker(via, {
        draggable: true,
        keyboard: false,
        zIndexOffset: 500,
        title: "Glisse pour modifier le parcours · clic droit pour retirer",
        icon: L.divIcon({
          className: "via-icon",
          html: `<span style="--c:${color}"></span>`,
          iconSize: [18, 18],
          iconAnchor: [9, 9],
        }),
      }).addTo(this.layers.decor);
      handle.on("dragend", () => this.h.onViaDrag?.(i, handle.getLatLng()));
      handle.on("contextmenu", (e) => {
        e.originalEvent?.preventDefault();
        L.DomEvent.stop(e);
        this.h.onViaRemove?.(i);
      });
    });
  }

  nearestIndex(loop, latlng) {
    const pts = loop.points;
    const cos = Math.cos((latlng.lat * Math.PI) / 180);
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const dy = pts[i].lat - latlng.lat;
      const dx = (pts[i].lng - latlng.lng) * cos;
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  showHover(loop, i, label) {
    const p = loop.points[i];
    this.hoverMarker.setLatLng(p).setStyle({ fillColor: cssVar(`--series-${loop.slot + 1}`) });
    if (!this.map.hasLayer(this.hoverMarker)) this.hoverMarker.addTo(this.map);
    this.hoverMarker.setTooltipContent(label);
    this.hoverMarker.openTooltip();
  }

  hideHover() {
    this.hoverMarker.remove();
  }

  // ------------------------------------------------------------ zones à éviter

  drawZones(zones) {
    this.zonesLayer.clearLayers();
    for (const z of zones) {
      const c = L.circle(z, {
        radius: z.radius,
        color: cssVar("--danger"),
        weight: 2,
        dashArray: "6 6",
        fillColor: cssVar("--danger"),
        fillOpacity: 0.12,
        bubblingMouseEvents: false,
      }).addTo(this.zonesLayer);
      c.bindTooltip("Zone évitée · clic pour la retirer", { sticky: true, className: "hint-tip" });
      c.on("click", () => this.h.onZoneClick?.(z));
    }
  }

  // ------------------------------------------------------------ points d'eau

  drawPois(pois) {
    this.poiLayer.clearLayers();
    for (const p of pois ?? []) {
      const glyph = p.kind === "toilets" ? "<b>WC</b>" : icon("droplet");
      const title = p.kind === "toilets" ? "Toilettes" : "Point d'eau potable";
      const extra = [p.name, p.fee ? "payant" : null].filter(Boolean).map(escapeHtml).join(" · ");
      L.marker(p, {
        keyboard: false,
        zIndexOffset: 200,
        icon: L.divIcon({ className: `poi-icon ${p.kind}`, html: `<span>${glyph}</span>`, iconSize: [26, 26], iconAnchor: [13, 13] }),
      })
        .bindTooltip(`<strong>${title}</strong>${extra ? `<br>${extra}` : ""}<br>km ${km(p.d)}`, {
          direction: "top",
          offset: [0, -12],
          className: "hint-tip",
        })
        .addTo(this.poiLayer);
    }
  }

  invalidate() {
    this.map.invalidateSize();
  }
}
