// Export GPX 1.1 : tracé avec altitude + points d'eau / toilettes en waypoints.

const xml = (t) => String(t).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);

export function toGpx({ name, points, pois = [] }) {
  const wpts = pois
    .map((p) => {
      const label = p.kind === "toilets" ? "Toilettes" : "Point d'eau";
      return `  <wpt lat="${p.lat.toFixed(6)}" lon="${p.lng.toFixed(6)}">\n    <name>${xml(p.name ? `${label} – ${p.name}` : label)}</name>\n    <sym>${p.kind === "toilets" ? "Restroom" : "Drinking Water"}</sym>\n  </wpt>`;
    })
    .join("\n");
  const trkpts = points
    .map(
      (p) =>
        `      <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lng.toFixed(6)}">${p.ele != null ? `<ele>${p.ele.toFixed(1)}</ele>` : ""}</trkpt>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Itineris" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${xml(name)}</name>
    <time>${new Date().toISOString()}</time>
  </metadata>
${wpts ? `${wpts}\n` : ""}  <trk>
    <name>${xml(name)}</name>
    <type>running</type>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>
`;
}

export function fileName(name) {
  const slug = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
  return `${slug || "itineris"}.gpx`;
}
