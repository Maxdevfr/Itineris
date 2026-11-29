# Itineris

**Generate running loops around you in one click.**

Itineris is a desktop app for Linux. Pick a starting point and a distance or duration. It suggests several loops that bring you back to where you started. Each loop comes with an elevation profile, surface breakdown, water points and GPX export.
Free, no account, no subscription. Powered by OpenStreetMap data.

---
<img width="1920" height="1040" alt="image" src="https://github.com/user-attachments/assets/52aac925-af64-4666-b92b-3a118e5f0e35" />


## Features

### Create a loop
- **Starting point** from an address or place search (with suggestions), a click on the map, or your location.
- **Target distance** (2 to 42 km) **or duration**, based on your pace.
- **Terrain**: flat, rolling or hilly.
- **Vibe**: nature, waterside, quiet, trails, no stairs.
- **Preferred direction**: north, east, south, west or automatic.
- **Areas to avoid**: right-click on the map.
- **5 suggestions** per run, with duplicates and pointless out-and-back sections removed.

### Analyze
- **Interactive elevation profile**, synced with the map.
- Distance, elevation gain, **estimated time** at your pace, max altitude.
- **Surface** (paved, compacted, natural) and **traffic** (pedestrian paths, quiet streets, busy roads).
- **Kilometer-by-kilometer** breakdown.
- **Water points and toilets** along the route.
- **Weather** at the start and sunset time.

### Edit and export
- Drag the route handles to reshape a loop, with undo.
- Save your favorite routes in **My routes**.
- **GPX export** for your watch, Strava, Komoot…
- 3 map styles (street, topo, satellite), light and dark themes.

### Keyboard shortcuts

| Key | Action |
|---|---|
| `G` | Generate loops |
| `R` | More suggestions |
| `1` to `5` | Select a loop |
| `S` | Save |
| `E` | Export to GPX |
| `Ctrl+Z` | Undo an edit |

> The interface is in French.

---

## Installation

### AppImage

Download the AppImage from [Releases](../../releases), then:

```bash
chmod +x Itineris_*.AppImage
./Itineris_*.AppImage
```

### From source

Requirements (Fedora):

```bash
sudo dnf install cargo webkit2gtk4.1-devel openssl-devel gtk3-devel librsvg2-devel nodejs
```

Requirements (Debian / Ubuntu):

```bash
sudo apt install cargo libwebkit2gtk-4.1-dev libssl-dev libgtk-3-dev librsvg2-dev nodejs npm
```

Then:

```bash
git clone <repository-url> itineris
cd itineris
npm install
npm run tauri dev      # run in development mode
npm run tauri build    # build the AppImage (src-tauri/target/release/bundle/appimage/)
```

---

## How it works

1. Itineris places waypoints on a circle around the start, oriented in the chosen direction.
2. [BRouter](https://brouter.de) computes a walking route through these waypoints and back to the start.
3. The circle size is adjusted until the loop matches the target distance (within ±7%).
4. Dead-end out-and-back sections are trimmed, duplicate loops are dropped, and suggestions are ranked by how close they are to the target distance and elevation gain.

The estimated time counts each meter of climbing as 6 meters of flat ground. It is an estimate, not a measurement.

---

## Tech stack

- [Tauri 2](https://tauri.app) (Rust) for the desktop app
- Plain HTML, CSS and JavaScript, no framework
- [Leaflet](https://leafletjs.com) for the map

### Project structure

```
src/
├── index.html, styles.css   user interface
└── js/
    ├── main.js              app state and UI wiring
    ├── generator.js         loop generation
    ├── analysis.js          route analysis (elevation, surface, splits…)
    ├── map.js               map
    ├── chart.js             elevation profile
    ├── ui.js                UI components
    ├── api.js               web services
    ├── store.js, gpx.js     local storage, GPX export
    └── icons.js             icons
src-tauri/                   Rust app (web requests, file saving)
```

---

## Services

All free and require no API key:

| Service | Used for |
|---|---|
| [BRouter](https://brouter.de) | Routing and elevation |
| [Photon](https://photon.komoot.io) | Place search |
| [Overpass API](https://overpass-api.de) | Water points and toilets |
| [Open-Meteo](https://open-meteo.com) | Weather |

These are shared public services. Please use them fairly: they may temporarily refuse requests if too many are sent.

## Credits

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors
- Map tiles: OpenStreetMap, [OpenTopoMap](https://opentopomap.org) (CC-BY-SA), Esri imagery
- Icons derived from [Lucide](https://lucide.dev) (ISC license)

## License

To be defined.
