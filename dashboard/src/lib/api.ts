// Typed fetch helpers for the Axon backend (same-origin in prod, proxied in dev).

import type { TraceDetail, TraceSummary } from '../types';

async function getJSON<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json() as Promise<T>;
}

export interface TraceQuery {
  project?: string;
  status?: 'running' | 'complete' | 'error';
  /** Only traces started at/after this epoch-ms timestamp. */
  since?: number;
  limit?: number;
  offset?: number;
}

export interface TracePage {
  traces: TraceSummary[];
  total: number;
  limit: number;
  offset: number;
}

export function fetchTraces(query: TraceQuery = {}): Promise<TracePage> {
  const params = new URLSearchParams();
  if (query.project) params.set('project', query.project);
  if (query.status) params.set('status', query.status);
  if (query.since !== undefined) params.set('since', String(query.since));
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  const qs = params.toString();
  return getJSON(`/api/traces${qs ? `?${qs}` : ''}`);
}

export function fetchTrace(id: string): Promise<TraceDetail> {
  return getJSON(`/api/traces/${encodeURIComponent(id)}`);
}
