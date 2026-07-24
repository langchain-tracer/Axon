import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchTraces, type TraceQuery } from '../lib/api';
import type { TraceSummary } from '../types';

const PAGE_SIZE = 50;

export type StatusFilter = 'all' | 'complete' | 'running' | 'error';
export type TimeRange = 'all' | '1h' | '24h' | '7d' | '30d';

const RANGE_MS: Record<Exclude<TimeRange, 'all'>, number> = {
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

export function useTraces() {
  const [traces, setTraces] = useState<TraceSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [status, setStatus] = useState<StatusFilter>('all');
  const [timeRange, setTimeRange] = useState<TimeRange>('all');

  // Read by callbacks that must see the latest list without re-subscribing.
  const tracesRef = useRef(traces);
  tracesRef.current = traces;

  const buildQuery = useCallback(
    (offset: number): TraceQuery => {
      const q: TraceQuery = { limit: PAGE_SIZE, offset };
      if (status !== 'all') q.status = status;
      if (timeRange !== 'all') q.since = Date.now() - RANGE_MS[timeRange];
      return q;
    },
    [status, timeRange],
  );

  // SSE-triggered refresh: refetch the newest page and merge it over what is
  // already loaded, so "load more" results survive live updates.
  const refresh = useCallback(async () => {
    try {
      const page = await fetchTraces(buildQuery(0));
      setTotal(page.total);
      setTraces(prev => {
        const freshIds = new Set(page.traces.map(t => t.id));
        const kept = prev.filter(t => !freshIds.has(t.id));
        return [...page.traces, ...kept];
      });
    } catch {
      // keep last good list on transient errors
    } finally {
      setLoading(false);
    }
  }, [buildQuery]);

  const loadMore = useCallback(async () => {
    setLoadingMore(true);
    try {
      const page = await fetchTraces(buildQuery(tracesRef.current.length));
      setTotal(page.total);
      setTraces(prev => {
        const known = new Set(prev.map(t => t.id));
        return [...prev, ...page.traces.filter(t => !known.has(t.id))];
      });
    } catch {
      // keep last good list on transient errors
    } finally {
      setLoadingMore(false);
    }
  }, [buildQuery]);

  // Initial load, and a clean reset whenever a filter changes.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const page = await fetchTraces(buildQuery(0));
        if (cancelled) return;
        setTraces(page.traces);
        setTotal(page.total);
      } catch {
        // keep last good list on transient errors
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [buildQuery]);

  return {
    traces,
    total,
    loading,
    loadingMore,
    hasMore: traces.length < total,
    refresh,
    loadMore,
    status,
    setStatus,
    timeRange,
    setTimeRange,
  };
}
