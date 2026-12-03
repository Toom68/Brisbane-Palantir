// Hybrid "hot set" cache: API-first, with recently used payloads persisted to disk (gzipped)
// and re-downloaded once a day. Bounded by a byte budget (LRU by last access).
import fs from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { dataPath } from './paths.ts';

type Meta = { bytes: number; fetchedAt: number; accessedAt: number };
export type Loader = (key: string) => Promise<Buffer | string | object>;

const DAY = 24 * 3600 * 1000;
const registry: DiskCache[] = [];

export class DiskCache {
  private index = new Map<string, Meta>();
  private pending = new Map<string, Promise<Buffer>>();
  private dir: string;
  private ready: Promise<void>;
  private saveTimer?: NodeJS.Timeout;
  private deleted = new Set<string>();

  constructor(
    readonly namespace: string,
    private loader: Loader,
    private opts: { maxBytes: number; maxAgeMs?: number } = { maxBytes: 100 * 1024 * 1024 },
  ) {
    this.dir = dataPath('cache', namespace);
    this.ready = this.load();
    registry.push(this);
  }

  private file = (key: string) => path.join(this.dir, encodeURIComponent(key).slice(0, 200) + '.gz');

  private indexFile = () => path.join(this.dir, 'index.json');

  private async readDiskIndex(): Promise<Record<string, Meta>> {
    try {
      return JSON.parse(await fs.readFile(this.indexFile(), 'utf8'));
    } catch {
      return {};
    }
  }

  private async load() {
    await fs.mkdir(this.dir, { recursive: true });
    for (const [k, v] of Object.entries(await this.readDiskIndex())) this.index.set(k, v);
  }

  // Several processes (dev server, harvesters, smoke tests) may share data/: merge with the on-disk index
  // instead of overwriting it, adopting entries written by others and keeping the newest metadata per key.
  private async save() {
    const disk = await this.readDiskIndex();
    for (const k of this.deleted) delete disk[k];
    this.deleted.clear();
    for (const [k, m] of this.index) {
      const d = disk[k];
      disk[k] = d && d.fetchedAt > m.fetchedAt ? { ...d, accessedAt: Math.max(d.accessedAt, m.accessedAt) } : m;
    }
    for (const [k, m] of Object.entries(disk)) this.index.set(k, m);
    const tmp = `${this.indexFile()}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(disk));
    await fs.rename(tmp, this.indexFile());
  }

  private scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save().catch(() => {}), 2000);
  }

  private async fetchAndStore(key: string): Promise<Buffer> {
    const existing = this.pending.get(key);
    if (existing) return existing;
    const p = (async () => {
      const v = await this.loader(key);
      const gz = gzipSync(Buffer.isBuffer(v) ? v : typeof v === 'string' ? v : JSON.stringify(v));
      const tmp = `${this.file(key)}.${process.pid}.tmp`;
      await fs.writeFile(tmp, gz);
      await fs.rename(tmp, this.file(key));
      const now = Date.now();
      this.index.set(key, { bytes: gz.length, fetchedAt: now, accessedAt: now });
      await this.evict();
      this.scheduleSave();
      return gz;
    })().finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return p;
  }

  // Returns gzipped bytes. Fresh disk copy → served from disk; stale → served from disk and refreshed in
  // background; missing → fetched from the API (and persisted).
  async getGz(key: string): Promise<Buffer> {
    await this.ready;
    const meta = this.index.get(key);
    if (meta) {
      try {
        const buf = await fs.readFile(this.file(key));
        meta.accessedAt = Date.now();
        this.scheduleSave();
        if (Date.now() - meta.fetchedAt > (this.opts.maxAgeMs ?? DAY)) this.fetchAndStore(key).catch(() => {});
        return buf;
      } catch {
        this.index.delete(key);
      }
    }
    try {
      const buf = await fs.readFile(this.file(key));
      const st = await fs.stat(this.file(key));
      this.index.set(key, { bytes: buf.length, fetchedAt: st.mtimeMs, accessedAt: Date.now() });
      this.scheduleSave();
      return buf;
    } catch {}
    return this.fetchAndStore(key);
  }

  has = (key: string) => this.index.has(key);
  whenReady = () => this.ready;
  meta = (key: string): Readonly<Meta> | undefined => this.index.get(key);
  // Force a re-download now (keeps the old copy if the fetch fails).
  refresh = async (key: string) => (await this.ready, this.fetchAndStore(key));

  private async evict() {
    let total = [...this.index.values()].reduce((s, m) => s + m.bytes, 0);
    const lru = [...this.index.entries()].sort((a, b) => a[1].accessedAt - b[1].accessedAt);
    for (const [k, m] of lru) {
      if (total <= this.opts.maxBytes) break;
      await fs.rm(this.file(k), { force: true });
      this.index.delete(k);
      this.deleted.add(k);
      total -= m.bytes;
    }
  }

  // Re-download every cached entry (sequentially per cache to be gentle on upstreams).
  async refreshAll(): Promise<{ ok: number; failed: number }> {
    await this.ready;
    let ok = 0, failed = 0;
    for (const key of [...this.index.keys()]) {
      try {
        await this.fetchAndStore(key);
        ok++;
        await new Promise((r) => setTimeout(r, 250));
      } catch {
        failed++;
      }
    }
    return { ok, failed };
  }

  status() {
    const metas = [...this.index.values()];
    return {
      namespace: this.namespace,
      entries: metas.length,
      bytes: metas.reduce((s, m) => s + m.bytes, 0),
      maxBytes: this.opts.maxBytes,
      oldestFetch: metas.length ? new Date(Math.min(...metas.map((m) => m.fetchedAt))).toISOString() : null,
    };
  }
}

export const cacheStatus = () => registry.map((c) => c.status());

let refreshing: Promise<unknown> | null = null;
export const refreshAllCaches = () =>
  (refreshing ??= Promise.all(registry.map((c) => c.refreshAll().then((r) => ({ namespace: c.namespace, ...r })))).finally(
    () => (refreshing = null),
  ));

// Daily refresh: checks hourly, refreshes any cache whose oldest entry is > 24h old.
export function startDailyRefresh(log: (msg: string) => void) {
  const tick = async () => {
    const stale = registry.filter((c) => {
      const s = c.status();
      return s.oldestFetch && Date.now() - Date.parse(s.oldestFetch) > DAY;
    });
    for (const c of stale) log(`daily refresh ${c.namespace}: ${JSON.stringify(await c.refreshAll())}`);
  };
  setInterval(() => tick().catch(() => {}), 3600 * 1000).unref();
  setTimeout(() => tick().catch(() => {}), 60 * 1000).unref();
}

// Helper to send gzipped GeoJSON/JSON bytes without @fastify/compress re-compressing them.
export function sendGz(reply: any, gz: Buffer, contentType = 'application/geo+json', maxAge = 300) {
  return reply
    .header('content-type', contentType)
    .header('content-encoding', 'gzip')
    .header('cache-control', `public, max-age=${maxAge}`)
    .header('x-no-compression', '1')
    .send(gz);
}
