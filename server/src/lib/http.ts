// Small helpers shared by providers: fetch with timeout + in-memory TTL cache with request coalescing.

export async function fetchWithTimeout(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs = 20000, ...rest } = init;
  const res = await fetch(url, {
    ...rest,
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'user-agent': 'Mozilla/5.0 (BrisbanePalantir/1.0)', ...(rest.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res;
}

export const fetchJson = async <T = any>(url: string, init?: RequestInit & { timeoutMs?: number }): Promise<T> =>
  (await fetchWithTimeout(url, init)).json() as Promise<T>;

type Entry<T> = { value?: T; expires: number; pending?: Promise<T> };

export class TtlCache<T> {
  private map = new Map<string, Entry<T>>();
  constructor(private ttlMs: number, private maxEntries = 500) {}

  // Returns cached value if fresh; otherwise loads. On load failure, serves stale value if present.
  async get(key: string, load: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const e = this.map.get(key);
    if (e?.value !== undefined && e.expires > now) return e.value;
    if (e?.pending) return e.pending;
    const pending = load()
      .then((value) => {
        this.map.set(key, { value, expires: Date.now() + this.ttlMs });
        this.evict();
        return value;
      })
      .catch((err) => {
        if (e?.value !== undefined) {
          this.map.set(key, { value: e.value, expires: Date.now() + Math.min(this.ttlMs, 30000) });
          return e.value;
        }
        this.map.delete(key);
        throw err;
      });
    this.map.set(key, { ...e, expires: e?.expires ?? 0, pending });
    return pending;
  }

  private evict() {
    while (this.map.size > this.maxEntries) this.map.delete(this.map.keys().next().value as string);
  }
}
