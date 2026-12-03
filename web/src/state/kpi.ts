import { api, poll } from '../api.ts';
import { createStore } from '../lib/store.ts';
import type { FeedStatus } from '../types.ts';

export const kpi = createStore<{ feeds: FeedStatus[] | null; feedsError?: string }>({ feeds: null });

let started = false;
export function startKpiPolling() {
  if (started) return;
  started = true;
  poll(async (signal) => {
    try {
      const r = await api.feeds(signal);
      kpi.set({ feeds: Array.isArray(r?.feeds) ? r.feeds : [], feedsError: undefined });
    } catch (e) {
      kpi.set({ feedsError: e instanceof Error ? e.message : String(e) });
    }
  }, 30_000);
}

export function findFeed(feeds: FeedStatus[] | null, re: RegExp) {
  return feeds?.filter((f) => re.test(f.id)) ?? [];
}
