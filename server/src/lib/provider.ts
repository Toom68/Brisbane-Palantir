import type { FastifyInstance } from 'fastify';
import type { LayerEntry } from '../../../shared/types.ts';

export interface Provider {
  name: string;
  // Called once at startup. Must not throw for transient network failures (log and continue).
  init?(): Promise<void>;
  // Layers this provider contributes to GET /api/catalog. Called per catalog request; should be cheap (cache internally).
  catalog(): LayerEntry[] | Promise<LayerEntry[]>;
  // Register HTTP routes. Each provider owns the URL prefix /api/<name>/...
  routes(app: FastifyInstance): void | Promise<void>;
}
