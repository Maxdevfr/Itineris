// Mise en forme des nombres, distances et durées (français).

const nf1 = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });

export const km = (m) => nf1.format(m / 1000);
export const kmLabel = (m) => `${km(m)} km`;
export const meters = (m) => nf0.format(Math.round(m));
export const int = (n) => nf0.format(Math.round(n));
export const percent = (r) => `${nf0.format(Math.round(r * 100))} %`;

/** 3725 s -> "1 h 02" ; 540 s -> "9 min" */
export function duration(sec) {
  const total = Math.round(sec / 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  return `${h} h ${String(m).padStart(2, "0")}`;
}

/** 330 -> "5:30" */
export function pace(secPerKm) {
  const s = Math.round(secPerKm);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "5:30", "5'30", "5.5", "5" -> secondes par km (ou null si invalide) */
export function parsePace(text) {
  const t = String(text).trim().replace(",", ".");
  let sec = null;
  const m = t.match(/^(\d{1,2})\s*[:'’hm ]\s*(\d{1,2})"?$/);
  if (m) sec = Number(m[1]) * 60 + Number(m[2]);
  else if (/^\d{1,2}(\.\d+)?$/.test(t)) sec = Math.round(Number(t) * 60);
  if (sec == null || sec < 150 || sec > 1200) return null; // entre 2:30 et 20:00 /km
  return sec;
}

export function escapeHtml(t) {
  return String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
