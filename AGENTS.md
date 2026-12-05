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
- `desktop/` — Tauri v2 desktop shell (Rust, `desktop/src-tauri/src/lib.rs`). It runs the bundled server as a sidecar
  (`sentinel-node` = official Node binary + `desktop/resources/server/server.mjs` built by esbuild) with
  DATA_DIR = OS app-data dir, shows `desktop/splash/` until `/api/health` is up, then loads `http://127.0.0.1:<port>/`.
  Tray: Share on Wi-Fi (binds 0.0.0.0), Open in browser, Check for updates, Show server log. Updater = tauri-plugin-updater
  against GitHub Releases `latest.json`; updater private key lives at `~/.tauri/brisbane-sentinel.key` (back it up — losing it
  means installed apps can't verify new updates) and in the repo secret `TAURI_SIGNING_PRIVATE_KEY`.
- `scripts/<source>/` — offline harvesters that write into `data/` (gitignored).
- `data/` — generated data. NOT committed.

## Commands
- Install: `npm install`
- Dev (both): `npm run dev`
- Typecheck: `npm run typecheck`
- Build web: `npm run build`; production: `npm run build && npm start` (server serves `web/dist`).
- Local/Wi-Fi launcher (macOS): `scripts/sentinel.sh [start|stop|restart|status|logs|open]` (also `npm run local`); runs detached, log in `data/run/server.log`.
- Desktop: `npm run desktop:build` (needs Rust; `~/.cargo/bin` on PATH) → `desktop/src-tauri/target/release/bundle/`;
  `npm run desktop:dev` for a dev shell. Release: bump `version` in `desktop/src-tauri/tauri.conf.json` (+ Cargo.toml),
  commit, `git tag vX.Y.Z && git push origin vX.Y.Z` → `.github/workflows/release.yml` builds macOS arm64/x64, Windows, Linux.
  Server env used by the shell: PORT, HOST, DATA_DIR, WEB_DIST, SENTINEL_ROOT, GTFS_BUILD_SCRIPT, SENTINEL_PARENT_WATCH.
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
