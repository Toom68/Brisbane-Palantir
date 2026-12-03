# Brisbane Palantir

Map-based ops console aggregating every Brisbane open dataset we can find, plus live feeds (TransLink vehicles, traffic, flights, weather, hazards).

## Layout
- `shared/types.ts` — contracts (`LayerEntry`, `VehicleProps`, `RecordsResponse`). Server and web both import it.
- `server/` — Fastify API on port 8787 (`npm run dev:server`). `src/index.ts` mounts providers from `src/providers/<name>/index.ts`.
  Each provider implements `Provider` (`src/lib/provider.ts`): `catalog()` returns `LayerEntry[]`, `routes(app)` registers routes under `/api/<name>/...`, optional `init()`.
  Helpers: `src/lib/http.ts` (`fetchJson`, `fetchWithTimeout`, `TtlCache`), `src/lib/paths.ts` (`dataPath()` -> `data/`).
- `web/` — Vite + React + MapLibre GL client on port 5173 (`npm run dev:web`), proxies `/api` to 8787.
- `scripts/<source>/` — offline harvesters that write into `data/` (gitignored).
- `data/` — generated data. NOT committed.

## Commands
- Install: `npm install`
- Dev (both): `npm run dev`
- Typecheck: `npm run typecheck`
- Build web: `npm run build`; production: `npm run build && npm start` (server serves `web/dist`).
- Harvest data: `npm run harvest` (or `harvest:gtfs`, `harvest:bcc`, `harvest:qld`).

## Conventions
- TypeScript everywhere, ESM, run with `tsx`. Relative imports include the `.ts` extension.
- Adding deps: `npm install --before=<date 7+ days ago> -w <server|web> <pkg>`.
- Disk is tight on the dev machine: keep `data/` under ~1.5 GB total; store large GeoJSON gzipped; never extract the full GTFS zip to disk.
- Layer ids are namespaced: `bcc:<dataset_id>`, `transit:*`, `live:*`, `qld:*`.
