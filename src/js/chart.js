// Profil altimétrique interactif (SVG) : réticule, info-bulle, navigation au clavier.

import { indexAtDistance, gradeAt } from "./analysis.js";
import { km, int } from "./format.js";

const NS = "http://www.w3.org/2000/svg";
const M = { top: 14, right: 14, bottom: 24, left: 46 };
const MIN_SPAN = 40; // m : un parcours plat doit avoir l'air plat

function el(name, attrs = {}, parent) {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  parent?.appendChild(n);
  return n;
}

function niceStep(span, maxTicks) {
  for (const s of [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000]) if (span / s <= maxTicks) return s;
  return 2000;
}

export class ElevationChart {
  constructor(container, { onHover, onLeave } = {}) {
    this.c = container;
    this.onHover = onHover;
    this.onLeave = onLeave;
    this.points = null;
    this.cursor = null;
    container.classList.add("elev-chart");
    container.tabIndex = 0;
    container.setAttribute("role", "img");

    this.svg = el("svg", { class: "elev-svg" }, container);
    this.tip = document.createElement("div");
    this.tip.className = "chart-tip";
    this.tip.hidden = true;
    this.tipValue = document.createElement("strong");
    this.tipLabel = document.createElement("span");
    this.tip.append(this.tipValue, this.tipLabel);
    container.appendChild(this.tip);

    container.addEventListener("pointermove", (e) => this.handlePointer(e));
    container.addEventListener("pointerleave", () => {
      this.setCursor(null);
      this.onLeave?.();
    });
    container.addEventListener("keydown", (e) => this.handleKey(e));
    container.addEventListener("blur", () => {
      this.setCursor(null);
      this.onLeave?.();
    });

    new ResizeObserver(() => this.render()).observe(container);
  }

  setData(points, color) {
    this.points = points;
    this.color = color;
    this.cursor = null;
    const total = points.at(-1).d;
    const eles = points.map((p) => p.ele).filter((v) => v != null);
    this.c.setAttribute(
      "aria-label",
      eles.length
        ? `Profil altimétrique sur ${km(total)} km, altitude de ${int(Math.min(...eles))} à ${int(Math.max(...eles))} m. Flèches gauche et droite pour parcourir.`
        : "Profil altimétrique indisponible",
    );
    this.render();
  }

  render() {
    const pts = this.points;
    this.svg.replaceChildren();
    if (!pts) return;
    const W = this.c.clientWidth;
    const H = this.c.clientHeight;
    if (W < 50 || H < 50) return;
    this.svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    this.svg.setAttribute("width", W);
    this.svg.setAttribute("height", H);

    const eles = pts.map((p) => p.ele).filter((v) => v != null);
    if (!eles.length) return;
    const total = pts.at(-1).d;
    let lo = Math.min(...eles);
    let hi = Math.max(...eles);
    if (hi - lo < MIN_SPAN) {
      const mid = (hi + lo) / 2;
      lo = mid - MIN_SPAN / 2;
      hi = mid + MIN_SPAN / 2;
    }
    const step = niceStep(hi - lo, 4);
    const y0 = Math.floor(lo / step) * step;
    const y1 = Math.ceil(hi / step) * step;

    const pw = W - M.left - M.right;
    const ph = H - M.top - M.bottom;
    const x = (d) => M.left + (d / total) * pw;
    const y = (e) => M.top + (1 - (e - y0) / (y1 - y0)) * ph;
    this.scale = { x, y, total, pw };

    // Grille horizontale + graduations d'altitude
    const grid = el("g", { class: "grid" }, this.svg);
    for (let v = y0; v <= y1 + 0.001; v += step) {
      el("line", { x1: M.left, x2: W - M.right, y1: y(v), y2: y(v) }, grid);
      const t = el("text", { x: M.left - 8, y: y(v), class: "tick tick-y" }, grid);
      t.textContent = `${int(v)}${v === y1 ? " m" : ""}`;
    }

    // Graduations kilométriques
    const ks = [1, 2, 5, 10, 20].find((s) => total / 1000 / s <= 10) ?? 50;
    const axis = el("g", { class: "axis" }, this.svg);
    el("line", { x1: M.left, x2: W - M.right, y1: H - M.bottom, y2: H - M.bottom, class: "baseline" }, axis);
    for (let k = 0; k * 1000 <= total; k += ks) {
      const t = el("text", { x: x(k * 1000), y: H - M.bottom + 16, class: "tick tick-x" }, axis);
      t.textContent = k === 0 ? "0 km" : int(k);
    }

    // Échantillonnage : environ un point par pixel
    const sampled = [];
    let lastX = -Infinity;
    for (const p of pts) {
      if (p.ele == null) continue;
      const px = x(p.d);
      if (px - lastX >= 1 || p === pts.at(-1)) {
        sampled.push([px, y(p.ele)]);
        lastX = px;
      }
    }
    const line = sampled.map(([a, b], i) => `${i ? "L" : "M"}${a.toFixed(1)},${b.toFixed(1)}`).join("");
    const base = H - M.bottom;
    el("path", { d: `${line}L${sampled.at(-1)[0].toFixed(1)},${base}L${sampled[0][0].toFixed(1)},${base}Z`, class: "area", fill: this.color }, this.svg);
    el("path", { d: line, class: "line", stroke: this.color }, this.svg);

    // Étiquette du point culminant (une seule étiquette directe)
    let top = 0;
    for (let i = 1; i < pts.length; i++) if ((pts[i].ele ?? -Infinity) > (pts[top].ele ?? -Infinity)) top = i;
    const tx = Math.min(Math.max(x(pts[top].d), M.left + 30), W - M.right - 30);
    const label = el("text", { x: tx, y: y(pts[top].ele) - 8, class: "peak" }, this.svg);
    label.textContent = `▲ ${int(pts[top].ele)} m`;

    // Calque du réticule
    this.cross = el("g", { class: "cross", visibility: "hidden" }, this.svg);
    this.crossLine = el("line", { y1: M.top, y2: base }, this.cross);
    this.crossDot = el("circle", { r: 5, fill: this.color }, this.cross);
    if (this.cursor != null) this.setCursor(this.cursor);
  }

  handlePointer(e) {
    if (!this.points || !this.scale) return;
    const rect = this.c.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const d = Math.min(Math.max(((px - M.left) / this.scale.pw) * this.scale.total, 0), this.scale.total);
    const i = indexAtDistance(this.points, d);
    this.setCursor(i);
    this.onHover?.(i);
  }

  handleKey(e) {
    if (!this.points) return;
    const stepM = e.shiftKey ? 1000 : 100;
    let d = this.cursor != null ? this.points[this.cursor].d : 0;
    if (e.key === "ArrowRight") d += stepM;
    else if (e.key === "ArrowLeft") d -= stepM;
    else if (e.key === "Home") d = 0;
    else if (e.key === "End") d = this.scale.total;
    else return;
    e.preventDefault();
    const i = indexAtDistance(this.points, Math.min(Math.max(d, 0), this.scale.total));
    this.setCursor(i);
    this.onHover?.(i);
  }

  /** Place le réticule sur le point i (ou le masque si null). */
  setCursor(i) {
    this.cursor = i;
    if (!this.cross) return;
    if (i == null || !this.points?.[i] || this.points[i].ele == null) {
      this.cross.setAttribute("visibility", "hidden");
      this.tip.hidden = true;
      return;
    }
    const p = this.points[i];
    const cx = this.scale.x(p.d);
    const cy = this.scale.y(p.ele);
    this.crossLine.setAttribute("x1", cx);
    this.crossLine.setAttribute("x2", cx);
    this.crossDot.setAttribute("cx", cx);
    this.crossDot.setAttribute("cy", cy);
    this.cross.setAttribute("visibility", "visible");

    const g = gradeAt(this.points, i);
    this.tipValue.textContent = `${int(p.ele)} m`;
    this.tipLabel.textContent = `km ${km(p.d)} · pente ${g >= 0 ? "+" : "−"}${int(Math.abs(g) * 100)} %`;
    this.tip.hidden = false;
    const W = this.c.clientWidth;
    const tw = this.tip.offsetWidth;
    this.tip.style.left = `${Math.min(Math.max(cx - tw / 2, 4), W - tw - 4)}px`;
    this.tip.style.top = `${Math.max(cy - 52, 0)}px`;
  }

  /** Texte de survol pour la carte (même contenu que l'info-bulle). */
  describe(i) {
    const p = this.points?.[i];
    if (!p) return "";
    const g = gradeAt(this.points, i);
    return `km ${km(p.d)} · ${p.ele != null ? `${int(p.ele)} m · ` : ""}pente ${g >= 0 ? "+" : "−"}${int(Math.abs(g) * 100)} %`;
  }
}
