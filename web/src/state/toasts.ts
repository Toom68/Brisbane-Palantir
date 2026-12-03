import { createStore } from '../lib/store.ts';
import type { EntityRef, IntelEvent, Severity } from '../types.ts';

export interface Toast {
  id: number;
  title: string;
  sub?: string;
  severity: Severity;
  event?: IntelEvent;
  entity?: EntityRef;
  time: number;
}

export const toasts = createStore<{ list: Toast[] }>({ list: [] });
let seq = 1;

export function pushToast(t: Omit<Toast, 'id' | 'time'>, ttl = 7000) {
  const toast: Toast = { ...t, id: seq++, time: Date.now() };
  toasts.set((s) => ({ list: [...s.list, toast].slice(-5) }));
  setTimeout(() => dismissToast(toast.id), ttl);
  return toast.id;
}

export function dismissToast(id: number) {
  toasts.set((s) => ({ list: s.list.filter((t) => t.id !== id) }));
}
