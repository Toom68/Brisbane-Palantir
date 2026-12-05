import path from 'node:path';
import { fileURLToPath } from 'node:url';

// SENTINEL_ROOT is set by the desktop app (bundled server lives outside the repo layout).
export const ROOT = process.env.SENTINEL_ROOT ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const DATA_DIR = process.env.DATA_DIR ?? path.join(ROOT, 'data');
export const dataPath = (...p: string[]) => path.join(DATA_DIR, ...p);
