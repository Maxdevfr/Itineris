// Rendu de l'interface : cartes de boucles, panneau de détail, notifications.

import { SURFACE_LABELS, splits } from "./analysis.js";
import { km, meters, duration, percent, pace, int } from "./format.js";
import { icon } from "./icons.js";

export const $ = (id) => document.getElementById(id);

function h(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "style") n.style.cssText = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "html") n.innerHTML = v;
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) n.append(c);
  return n;
}

const seriesVars = (slot) => `--c: var(--series-${slot + 1}); --ink: var(--series-ink-${slot + 1})`;

// ---------------------------------------------------------------- mini-profil

function sparkline(points) {
  const W = 300;
  const H = 34;
  const eles = points.map((p) => p.ele).filter((v) => v != null);
  if (eles.length < 2) return "";
  let lo = Math.min(...eles);
  let hi = Math.max(...eles);
  if (hi - lo < 40) {
    const mid = (hi + lo) / 2;
    lo = mid - 20;
    hi = mid + 20;
  }
  const total = points.at(-1).d || 1;
  const step = Math.max(1, Math.floor(points.length / 120));
  const pts = [];
  for (let i = 0; i < points.length; i += step) {
    const p = points[i];
    if (p.ele == null) continue;
    pts.push([(p.d / total) * W, H - 2 - ((p.ele - lo) / (hi - lo)) * (H - 4)]);
  }
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><path class="s-area" d="${line}L${W},${H}L0,${H}Z"/><path class="s-line" vector-effect="non-scaling-stroke" d="${line}"/></svg>`;
}

// ---------------------------------------------------------------- badges

/** Attribue les badges en comparant les boucles entre elles. */
export function computeBadges(loops) {
  for (const l of loops) l.badges = [];
  if (!loops.length) return;
  loops[0].badges.push({ text: "Recommandée", cls: "best" });
  if (loops.length < 2) return;
  const best = (fn) => loops.reduce((a, b) => (fn(b) > fn(a) ? b : a));
  const flattest = best((l) => -l.stats.ascent);
  const ascents = loops.map((l) => l.stats.ascent);
  if (Math.max(...ascents) - flattest.stats.ascent >= 20) flattest.badges.push({ text: "Plus plate" });
  const natural = (l) => (l.stats.surfaces[1] + l.stats.surfaces[2]) / l.stats.length;
  const greenest = best(natural);
  if (natural(greenest) >= 0.15) greenest.badges.push({ text: "Plus nature" });
  const calm = (l) => l.stats.roads[0] / l.stats.length;
  const calmest = best(calm);
  if (calm(calmest) >= 0.5) calmest.badges.push({ text: "Plus calme" });
  for (const l of loops) {
    if (l.stats.roads[2] / l.stats.length > 0.15) l.badges.push({ text: "Routes passantes", cls: "warn" });
    if (l.stats.overlap > 0.12) l.badges.push({ text: "Aller-retour", cls: "warn" });
  }
}

function badgeList(badges = []) {
  return h("div", { class: "badges" }, badges.map((b) => h("span", { class: `badge ${b.cls ?? ""}` }, b.text)));
}

// ---------------------------------------------------------------- cartes

export function renderSkeletons(list, n) {
  list.replaceChildren(...Array.from({ length: n }, () => h("li", { class: "card skeleton", "aria-hidden": "true" })));
}

/**
 * Affiche une liste de boucles.
 * opts : { selected, onSelect(loop), onHover(loop|null), onDelete(loop), saved }
 */
export function renderCards(list, loops, opts) {
  list.classList.toggle("saved", Boolean(opts.saved));
  list.replaceChildren(
    ...loops.map((loop) => {
      const s = loop.stats;
      const card = h(
        "li",
        {
          class: "card",
          style: seriesVars(loop.slot),
          tabindex: 0,
          role: "option",
          "aria-selected": String(loop === opts.selected),
          "aria-label": `${opts.saved ? loop.name : `Boucle ${loop.letter}`}, ${km(s.length)} kilomètres, ${meters(s.ascent)} mètres de dénivelé positif`,
          onclick: () => opts.onSelect(loop),
          onkeydown: (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              opts.onSelect(loop);
            }
          },
          onmouseenter: () => opts.onHover?.(loop),
          onmouseleave: () => opts.onHover?.(null),
        },
        opts.saved ? h("span", { class: "letter", html: icon("star") }) : h("span", { class: "letter" }, loop.letter),
        h(
          "div",
          { class: "card-main" },
          h("span", { class: "card-dist", html: `${km(s.length)}<span>km</span>` }),
          opts.saved ? h("span", { class: "card-name" }, loop.name) : null,
        ),
        h("span", { class: "card-time", title: "Temps estimé", html: icon("clock") }, duration(s.timeSec)),
        h(
          "div",
          { class: "card-meta" },
          h("span", { html: `D+ <b>${meters(s.ascent)} m</b>` }),
          h("span", { html: `Piéton <b>${percent(s.roads[0] / s.length)}</b>` }),
          opts.saved && loop.createdAt
            ? h("span", { class: "card-date" }, new Date(loop.createdAt).toLocaleDateString("fr-FR", { day: "numeric", month: "short" }))
            : null,
        ),
        h("div", { class: "card-spark", html: sparkline(loop.points) }),
        loop.badges?.length ? badgeList(loop.badges) : null,
        opts.saved
          ? h(
              "div",
              { class: "card-actions" },
              h(
                "button",
                {
                  class: "icon-btn",
                  title: "Supprimer",
                  "aria-label": `Supprimer ${loop.name}`,
                  onclick: (e) => {
                    e.stopPropagation();
                    opts.onDelete?.(loop);
                  },
                  html: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
                },
              ),
            )
          : null,
      );
      if (opts.saved) {
        // le nom remplace la lettre : on le garde lisible même s'il est long
        card.querySelector(".card-name").style.cssText =
          "font-weight:650;color:var(--text-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:150px";
      }
      return card;
    }),
  );
}

// ---------------------------------------------------------------- panneau de détail

function stat(label, value, sub, hero = false) {
  return h(
    "div",
    { class: `stat ${hero ? "stat-hero" : ""}` },
    h("div", { class: "s-label" }, label),
    h("div", { class: "s-value", html: value }),
    sub ? h("div", { class: "s-sub" }, sub) : null,
  );
}

export function renderStats(el, loop, paceSec) {
  const s = loop.stats;
  el.replaceChildren(
    stat("Distance", `${km(s.length)}<small>km</small>`, null, true),
    stat("Dénivelé +", `${meters(s.ascent)}<small>m</small>`, `D− ${meters(s.descent)} m`),
    stat("Temps estimé", duration(s.timeSec), `allure ${pace(paceSec)} /km`),
    stat("Altitude max", s.maxEle != null ? `${int(s.maxEle)}<small>m</small>` : "—", s.minEle != null ? `min ${int(s.minEle)} m` : null),
    stat(
      "Voies piétonnes",
      `${int((s.roads[0] / s.length) * 100)}<small>%</small>`,
      s.overlap > 0.03 ? `${percent(s.overlap)} en aller-retour` : "Sans aller-retour",
    ),
  );
}

/** Barre segmentée des revêtements + légende + circulation. */
export function renderTerrain(el, loop, tip) {
  const s = loop.stats;
  const total = s.length;
  const bar = h("div", { class: "seg-bar", role: "img", "aria-label": "Répartition des revêtements" });
  const visible = (m) => m / total >= 0.005; // les parts < 0,5 % ne sont pas lisibles
  s.surfaces.forEach((m, i) => {
    if (!visible(m)) return;
    const share = m / total;
    const label = percent(share);
    const seg = h("div", {
      class: "seg",
      tabindex: 0,
      style: `flex:${m} 1 0;background:var(--surf-${i});color:var(--surf-ink-${i})`,
      "aria-label": `${SURFACE_LABELS[i]} : ${km(m)} km, ${label}`,
    });
    bar.append(seg);
    const show = () => tip.show(seg, label, `${SURFACE_LABELS[i]} · ${km(m)} km`);
    seg.addEventListener("pointerenter", show);
    seg.addEventListener("focus", show);
    seg.addEventListener("pointerleave", () => tip.hide());
    seg.addEventListener("blur", () => tip.hide());
    // le pourcentage n'est écrit dans le bloc que s'il y tient
    requestAnimationFrame(() => {
      if (seg.clientWidth >= 46) seg.textContent = label;
    });
  });

  const legend = h(
    "ul",
    { class: "legend" },
    s.surfaces.map((m, i) =>
      visible(m)
        ? h(
            "li",
            {},
            h("span", { class: "sw", style: `background:var(--surf-${i})` }),
            h("span", {}, SURFACE_LABELS[i]),
            h("span", { class: "lv" }, `${km(m)} km`),
          )
        : null,
    ),
  );

  const roads = [
    ["Voies piétonnes et chemins", s.roads[0]],
    ["Rues calmes", s.roads[1]],
    ["Routes passantes", s.roads[2]],
  ];
  el.replaceChildren(
    h("div", { class: "section-title" }, "Revêtement"),
    bar,
    legend,
    h("div", { class: "section-title" }, "Circulation"),
    h(
      "div",
      { class: "traffic" },
      roads.map(([label, m]) => h("div", { class: "row" }, h("span", {}, label), h("b", {}, `${km(m)} km · ${percent(m / total)}`))),
    ),
  );
}

const grade1 = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function renderSplits(el, loop, paceSec) {
  const rows = splits(loop.points, paceSec);
  el.replaceChildren(
    h(
      "table",
      { class: "splits" },
      h("thead", {}, h("tr", {}, ["Km", "D+", "D−", "Pente", "Temps"].map((t) => h("th", { scope: "col" }, t)))),
      h(
        "tbody",
        {},
        rows.map((r) =>
          h(
            "tr",
            {},
            h("td", {}, r.length < 995 ? `${r.km} (${int(r.length)} m)` : String(r.km)),
            h("td", {}, `${int(r.up)} m`),
            h("td", {}, `${int(r.down)} m`),
            h("td", {}, `${r.grade >= 0 ? "+" : "−"}${grade1.format(Math.abs(r.grade) * 100)} %`),
            h("td", {}, pace(r.timeSec)),
          ),
        ),
      ),
    ),
  );
}

export function renderWater(el, pois, onPick) {
  if (!pois?.length) {
    el.replaceChildren(h("p", { class: "hint" }, "Aucun point d'eau ni toilettes répertoriés à moins de 60 m du parcours."));
    return;
  }
  el.replaceChildren(
    h(
      "ul",
      { class: "water-list" },
      pois.map((p) =>
        h(
          "li",
          { onclick: () => onPick(p), tabindex: 0 },
          p.kind === "toilets" ? h("span", { class: "poi-tag wc" }, "WC") : h("span", { class: "poi-tag", html: icon("droplet") }),
          h("span", {}, p.kind === "toilets" ? "Toilettes" : "Eau potable"),
          p.name ? h("span", { style: "color:var(--text-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" }, p.name) : null,
          h("span", { class: "wk" }, `km ${km(p.d)}`),
        ),
      ),
    ),
  );
}

// ---------------------------------------------------------------- info-bulle des graphiques

export function createVizTip() {
  const el = $("viz-tip");
  return {
    show(target, value, label) {
      const strong = document.createElement("strong");
      strong.textContent = value;
      const span = document.createElement("span");
      span.textContent = label;
      el.replaceChildren(strong, span);
      el.hidden = false;
      const r = target.getBoundingClientRect();
      const w = el.offsetWidth;
      el.style.left = `${Math.min(Math.max(r.left + r.width / 2 - w / 2, 8), innerWidth - w - 8)}px`;
      el.style.top = `${r.top - el.offsetHeight - 8}px`;
    },
    hide() {
      el.hidden = true;
    },
  };
}

// ---------------------------------------------------------------- notifications

export function toast(message, type = "info", ms = 4500, action = null) {
  const t = h("div", { class: `toast ${type}`, role: type === "error" ? "alert" : "status" }, h("span", {}, message));
  const close = () => {
    t.classList.add("out");
    setTimeout(() => t.remove(), 260);
  };
  if (action) {
    t.append(
      h("button", {
        class: "toast-action",
        onclick: () => {
          action.fn();
          close();
        },
      }, action.label),
    );
  }
  $("toasts").append(t);
  setTimeout(close, ms);
}

export { h };
