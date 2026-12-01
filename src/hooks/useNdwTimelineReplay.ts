import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  NdwAnomalyEventSummary,
  NdwHistorySnapshot,
  NdwTimelineBucket,
  NdwTimelineGranularity,
  NdwTimelineResponse,
} from '../types/ndw';

export type NdwReplaySpeed = 1 | 5 | 10 | 30 | 60;

export function getPresetWindowMs(granularity: NdwTimelineGranularity): {
  startMs: number;
  endMs: number;
} {
  const endMs = Date.now();
  if (granularity === 'week') {
    return { startMs: endMs - 7 * 86_400_000, endMs };
  }
  if (granularity === 'month') {
    return { startMs: endMs - 30 * 86_400_000, endMs };
  }
  return { startMs: endMs - 24 * 3_600_000, endMs };
}

export function useNdwTimelineReplay(isActive: boolean) {
  const [granularity, setGranularityState] = useState<NdwTimelineGranularity>('day');
  const [startMs, setStartMs] = useState<number>(() => Date.now() - 24 * 3_600_000);
  const [endMs, setEndMs] = useState<number>(() => Date.now());
  const [playheadMs, setPlayheadMs] = useState<number>(() => Date.now());
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [speed, setSpeed] = useState<NdwReplaySpeed>(10);

  const [snapshots, setSnapshots] = useState<NdwHistorySnapshot[]>([]);
  const [buckets, setBuckets] = useState<NdwTimelineBucket[]>([]);
  const [anomalies, setAnomalies] = useState<NdwAnomalyEventSummary[]>([]);
  const [archiveMeta, setArchiveMeta] = useState<{
    totalSnapshots: number;
    earliestTs: number | null;
    latestTs: number | null;
  }>({ totalSnapshots: 0, earliestTs: null, latestTs: null });
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadRange = useCallback(async (sMs: number, eMs: number, preferredPlayhead?: number) => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/ndw/history/timeline?start=${Math.floor(sMs)}&end=${Math.floor(eMs)}`,
        { cache: 'no-store' }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as NdwTimelineResponse;
      setSnapshots(data.snapshots || []);
      setBuckets(data.buckets || []);
      setAnomalies(data.anomalies || []);
      setArchiveMeta(
        data.archive || { totalSnapshots: 0, earliestTs: null, latestTs: null }
      );

      if (preferredPlayhead !== undefined && Number.isFinite(preferredPlayhead)) {
        setPlayheadMs(Math.max(sMs, Math.min(eMs, preferredPlayhead)));
      } else if (data.snapshots && data.snapshots.length > 0) {
        // Default playhead to latest snapshot inside range
        setPlayheadMs(data.snapshots[data.snapshots.length - 1].ts);
      } else {
        setPlayheadMs(eMs);
      }
    } catch (err: any) {
      setError(err?.message || 'Laden van GM1708-tijdlijn mislukt');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isActive) {
      setIsPlaying(false);
      return;
    }
    loadRange(startMs, endMs);
  }, [isActive, startMs, endMs, loadRange]);

  const setGranularity = useCallback((g: NdwTimelineGranularity) => {
    setIsPlaying(false);
    setGranularityState(g);
    if (g !== 'custom') {
      const win = getPresetWindowMs(g);
      setStartMs(win.startMs);
      setEndMs(win.endMs);
    }
  }, []);

  const setCustomRange = useCallback((sMs: number, eMs: number) => {
    setIsPlaying(false);
    setGranularityState('custom');
    const safeStart = Math.min(sMs, eMs);
    const safeEnd = Math.max(sMs, eMs);
    setStartMs(safeStart);
    setEndMs(safeEnd);
  }, []);

  const jumpToTimestamp = useCallback(
    (targetTs: number) => {
      setIsPlaying(false);
      // Ensure targetTs falls inside current range; if not, expand/center window cleanly
      if (targetTs < startMs || targetTs > endMs) {
        const now = Date.now();
        const ageMs = now - targetTs;
        let nextStart: number;
        let nextEnd: number;
        let nextGran: NdwTimelineGranularity = 'day';
        if (ageMs <= 24 * 3_600_000) {
          nextGran = 'day';
          nextStart = now - 24 * 3_600_000;
          nextEnd = now;
        } else if (ageMs <= 7 * 86_400_000) {
          nextGran = 'week';
          nextStart = now - 7 * 86_400_000;
          nextEnd = now;
        } else {
          nextGran = 'month';
          nextStart = Math.min(now - 30 * 86_400_000, targetTs - 12 * 3_600_000);
          nextEnd = now;
        }
        setGranularityState(nextGran);
        setStartMs(nextStart);
        setEndMs(nextEnd);
        loadRange(nextStart, nextEnd, targetTs);
      } else {
        setPlayheadMs(targetTs);
      }
    },
    [startMs, endMs, loadRange]
  );

  // Playback loop: advances playhead smoothly along timeline
  useEffect(() => {
    if (!isActive || !isPlaying) return;
    const stepBaseMs = granularity === 'month' ? 600_000 : granularity === 'week' ? 180_000 : 60_000;
    const interval = setInterval(() => {
      setPlayheadMs((prev) => {
        const next = prev + stepBaseMs * (speed / 10);
        if (next >= endMs) {
          setIsPlaying(false);
          return endMs;
        }
        return next;
      });
    }, 250);
    return () => clearInterval(interval);
  }, [isActive, isPlaying, speed, granularity, endMs]);

  const stepMinutes = useCallback(
    (deltaMin: number) => {
      setIsPlaying(false);
      setPlayheadMs((prev) => Math.max(startMs, Math.min(endMs, prev + deltaMin * 60_000)));
    },
    [startMs, endMs]
  );

  // Find nearest snapshot to playheadMs (binary search)
  const activeSnapshot = useMemo<NdwHistorySnapshot | null>(() => {
    if (!snapshots.length) return null;
    let lo = 0;
    let hi = snapshots.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (snapshots[mid].ts < playheadMs) lo = mid + 1;
      else hi = mid;
    }
    const curr = snapshots[lo];
    const prev = lo > 0 ? snapshots[lo - 1] : null;
    if (prev && Math.abs(playheadMs - prev.ts) < Math.abs(curr.ts - playheadMs)) {
      return prev;
    }
    return curr;
  }, [snapshots, playheadMs]);

  return {
    granularity,
    setGranularity,
    startMs,
    endMs,
    setCustomRange,
    playheadMs,
    setPlayheadMs,
    isPlaying,
    setIsPlaying,
    speed,
    setSpeed,
    stepMinutes,
    jumpToTimestamp,
    snapshots,
    activeSnapshot,
    buckets,
    anomalies,
    archiveMeta,
    isLoading,
    error,
    reload: () => loadRange(startMs, endMs, playheadMs),
  };
}
