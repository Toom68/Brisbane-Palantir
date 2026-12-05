# Brisbane Sentinel

An open-source intelligence console for Brisbane. It brings essentially every public dataset about the city, plus live
feeds, into one entity-centric, map-first workspace: objects, the links between them, events, dossiers and
investigations.

**~8,000 layers** across Brisbane City Council, Queensland Government, ABS, Geoscience Australia, neighbouring SEQ councils,
Queensland Police, ACMA, Wikidata, OpenStreetMap and iNaturalist, plus real-time TransLink vehicle tracking
(~1,000–1,400 buses, trains, ferries and trams), traffic incidents and cameras, aircraft (ADS-B), weather, radar,
bushfires, power outages, air quality, dam levels and ED wait times.

## Features
- **Live transit tracking**: every TransLink vehicle, animated, with route, delay, upcoming stops and live departure boards.
- **Fusion / ontology layer** (`/api/fusion`):
  - Entity dossiers for vehicles, routes, stops, suburbs, incidents, cameras, aircraft, outages, fires, weather stations, crime areas, places and any map feature, with typed links you can pivot along.
  - A fused, severity-ranked event stream.
  - A SITREP brief.
  - Entity search.
  - "What's here?" point analysis and area-of-interest (AOI) reports.
- **Every dataset**:
  - BCC Opendatasoft (448) and the Spatial Brisbane ArcGIS Hub, including ~2,900 superseded City Plan versions.
  - data.qld.gov.au, QSpatial, ABS Census/ASGS, Digital Atlas of Australia and data.gov.au.
  - Moreton Bay, Gold Coast, Sunshine Coast, Logan, Redland, Ipswich and Noosa councils.
  - QPS crime choropleths, ACMA transmitter sites, Wikidata, OSM points of interest.
- **API-first, hybrid storage**:
  - Layers are fetched live from upstream APIs, and the ones in use are kept as gzipped local copies.
  - Each local copy is re-downloaded once a day.
  - Huge layers (parcels, addresses, contours) are queried for the current map view only.

## Desktop app (macOS, Windows, Linux)
Download the installer for your OS from the
[latest release](https://github.com/Toom68/Brisbane-Sentinel/releases/latest). The app bundles its own server,
updates itself, and can share itself to phones on your Wi-Fi from the tray menu (*Share on Wi-Fi*).

First launch: the app isn't signed with paid certificates, so macOS asks you to allow it under
*System Settings → Privacy & Security → Open Anyway*, and Windows SmartScreen needs *More info → Run anyway*.

Build it yourself: install Rust (https://rustup.rs), then `npm install && npm run desktop:build`
(output in `desktop/src-tauri/target/release/bundle/`).

## Quick start (server + browser)
Requires Node 22+ (developed on Node 26).

```bash
npm install
npm run build      # build the web app
npm start          # http://localhost:8787 (API + web)
```

Development (hot reload): `npm run dev` (API on :8787, Vite on :5173).

A fresh clone works from an empty `data/` directory. Catalogs build in the background on first start: some layers are
available within seconds, and the full catalog takes a few minutes. Optional pre-warm: `npm run harvest`.

## Architecture
- `shared/types.ts`: contracts (`LayerEntry`, `VehicleProps`, fusion `EntityRef` / `Dossier` / `IntelEvent` / `SitRep` / `AreaReport`).
- `server/` (Fastify):
  - Pluggable providers in `server/src/providers/`: `transit`, `feeds`, `bcc`, `qld`, `intel`, `fusion`.
  - Each provider contributes catalog entries and its own `/api/<provider>/...` routes.
  - `server/src/lib/diskcache.ts` is the hybrid cache: gzipped LRU, daily refresh, safe with multiple processes.
- `web/` (Vite + React + MapLibre GL): the console UI.

Useful endpoints:

| Endpoint | Returns |
|---|---|
| `GET /api/catalog` | all layers |
| `GET /api/transit/vehicles` | live vehicles |
| `GET /api/fusion/brief` | SITREP |
| `GET /api/fusion/events` | fused event stream |
| `GET /api/fusion/search?q=` | entity search |
| `GET /api/fusion/entity/:type/:id` | entity dossier |
| `GET /api/cache/status` | cache status |
| `POST /api/cache/refresh` | force refresh of cached data |

## Data sources and licences
All data comes from public open-data sources, under their respective licences (mostly CC BY 4.0). OpenStreetMap data is
© OpenStreetMap contributors (ODbL). See each layer's `sourceUrl` in the catalog. The BCC Opendatasoft API is limited to
5,000 calls/day per IP, so the server prefers BCC's ArcGIS services for geometry and caches heavily.

Configuration (optional env vars): `PORT` (default 8787), `DATA_DIR` (default `./data`), `QLDTRAFFIC_API_KEY`
(defaults to QLDTraffic's published public key), `LOG_LEVEL`.
