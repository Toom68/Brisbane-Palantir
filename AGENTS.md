# Brisbane Sentinel

Map-based ops console aggregating every Brisbane open dataset we can find, plus live feeds (TransLink vehicles, traffic, flights, weather, hazards).

## Layout
- `shared/types.ts` — contracts (`LayerEntry`, `VehicleProps`, `RecordsResponse`). Server and web both import it.
- `server/` — Fastify API on port 8787 (`npm run dev:server`). `src/index.ts` mounts providers from `src/providers/<name>/index.ts`.
  Each provider implements `Provider` (`src/lib/provider.ts`): `catalog()` returns `LayerEntry[]`, `routes(app)` registers routes under `/api/<name>/...`, optional `init()`.
  Helpers: `src/lib/http.ts` (`fetchJson`, `fetchWithTimeout`, `TtlCache`), `src/lib/paths.ts` (`dataPath()` -> `data/`).
  Providers: `transit` (TransLink GTFS + GTFS-RT), `feeds` (live feeds), `bcc` (BCC ODS + ArcGIS Hub), `qld` (QLD Gov, ABS,
  Digital Atlas, data.gov.au, OSM), `intel` (SEQ councils, QPS crime, ACMA, Wikidata, OSM POIs, iNaturalist),
  `fusion` (entity/ontology layer: dossiers, links, event stream, SITREP, search, place/AOI analysis — built on the others via in-process requests).
- `web/` — Vite + React + MapLibre GL client on port 5173 (`npm run dev:web`), proxies `/api` to 8787 (override with `API_TARGET`).
  Entity-centric shell: apps BRIEF/MAP/EVENTS/GRAPH/CASES/DATA (`src/apps`), omnibox + banner (`src/shell`), dossiers (`src/dossier`).
  Dev-only fusion mock (`src/dev/fusionMock.ts`) kicks in only under `npm run dev` when fusion is unreachable; `?nomock` disables it.
- `scripts/<source>/` — offline harvesters that write into `data/` (gitignored).
- `data/` — generated data. NOT committed.

## Commands
- Install: `npm install`
- Dev (both): `npm run dev`
- Typecheck: `npm run typecheck`
- Build web: `npm run build`; production: `npm run build && npm start` (server serves `web/dist`).
- Local/Wi-Fi launcher (macOS): `scripts/sentinel.sh [start|stop|restart|status|logs|open]` (also `npm run local`); runs detached, log in `data/run/server.log`.
- Harvest data: `npm run harvest` (or `harvest:gtfs`, `harvest:bcc`, `harvest:qld`).

## Conventions
- TypeScript everywhere, ESM, run with `tsx`. Relative imports include the `.ts` extension.
- Adding deps: `npm install --before=<date 7+ days ago> -w <server|web> <pkg>`.
- Storage policy: API-first, then hybrid. Layers are served live from upstream APIs; recently used payloads are persisted
  via `DiskCache` (`server/src/lib/diskcache.ts`: gzipped, LRU byte budget, re-downloaded daily) and sent with `sendGz`.
  Bulk pre-downloading is avoided — `data/` should stay well under ~400 MB total. Never extract the full GTFS zip to disk.
  `GET /api/cache/status`, `POST /api/cache/refresh` (forces re-download of all cached entries).
- BCC Opendatasoft API (data.brisbane.qld.gov.au) is rate-limited to 5,000 calls/day per IP: prefer BCC's ArcGIS
  FeatureServers (services2.arcgis.com/dEKgZETqwmDAh1rP, no quota, CORS *) for geometry; use ODS for catalog + tables, cached.
- Layer ids are namespaced: `bcc:<dataset_id>`, `bcc:hub:*`, `transit:*`, `live:*`, `qld:*`, `intel:*`, `fusion:*`.
- Verification: `npm run typecheck && npm run build`, then `npm start` and check `/api/health`, `/api/catalog`, `/api/fusion/brief`.
- Restart the server after `npm run build` if it was started before (static assets are registered at boot).
