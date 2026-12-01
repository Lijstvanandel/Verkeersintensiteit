import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Clock,
  Pause,
  Play,
  Radio,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import {
  NdwAnomalyEventSummary,
  NdwHistorySnapshot,
  NdwTimelineBucket,
  NdwTimelineGranularity,
} from '../types/ndw';
import type { NdwReplaySpeed } from '../hooks/useNdwTimelineReplay';

interface NdwTimeScrubberBarProps {
  granularity: NdwTimelineGranularity;
  onChangeGranularity: (g: NdwTimelineGranularity) => void;
  startMs: number;
  endMs: number;
  onCustomRange: (startMs: number, endMs: number) => void;
  playheadMs: number;
  onChangePlayhead: (ms: number) => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  speed: NdwReplaySpeed;
  onChangeSpeed: (s: NdwReplaySpeed) => void;
  onStepMinutes: (deltaMin: number) => void;
  activeSnapshot: NdwHistorySnapshot | null;
  buckets: NdwTimelineBucket[];
  anomalies: NdwAnomalyEventSummary[];
  totalSnapshotsInRange: number;
  archiveTotalSnapshots: number;
  isLoading: boolean;
  onJumpToAnomaly: (anomaly: NdwAnomalyEventSummary) => void;
  onReturnToLive: () => void;
  onOpenStatsModal: () => void;
}

const SPEEDS: NdwReplaySpeed[] = [1, 5, 10, 30, 60];

function formatNlTimestamp(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('nl-NL', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Amsterdam',
  });
}

function formatShortEdge(ms: number, includeDate: boolean): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  if (includeDate) {
    return d.toLocaleDateString('nl-NL', {
      day: '2-digit',
      month: 'short',
      timeZone: 'Europe/Amsterdam',
    });
  }
  return d.toLocaleTimeString('nl-NL', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Amsterdam',
  });
}

function toLocalDateTimeInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const NdwTimeScrubberBar: React.FC<NdwTimeScrubberBarProps> = ({
  granularity,
  onChangeGranularity,
  startMs,
  endMs,
  onCustomRange,
  playheadMs,
  onChangePlayhead,
  isPlaying,
  onTogglePlay,
  speed,
  onChangeSpeed,
  onStepMinutes,
  activeSnapshot,
  buckets,
  anomalies,
  totalSnapshotsInRange,
  archiveTotalSnapshots,
  isLoading,
  onJumpToAnomaly,
  onReturnToLive,
  onOpenStatsModal,
}) => {
  const [customStartStr, setCustomStartStr] = useState<string>(() => toLocalDateTimeInput(startMs));
  const [customEndStr, setCustomEndStr] = useState<string>(() => toLocalDateTimeInput(endMs));

  const maxBucketActivity = useMemo(() => {
    let m = 1;
    for (const b of buckets) {
      const score = b.anomalyCount > 0 ? b.anomalyCount * 2 : b.snapshotCount;
      if (score > m) m = score;
    }
    return m;
  }, [buckets]);

  const sortedAnomaliesAsc = useMemo(
    () => [...anomalies].sort((a, b) => a.peak_ts - b.peak_ts),
    [anomalies]
  );

  const handleStepAnomaly = (dir: -1 | 1) => {
    if (!sortedAnomaliesAsc.length) return;
    if (dir === -1) {
      for (let i = sortedAnomaliesAsc.length - 1; i >= 0; i--) {
        if (sortedAnomaliesAsc[i].peak_ts < playheadMs - 30_000) {
          onJumpToAnomaly(sortedAnomaliesAsc[i]);
          return;
        }
      }
      onJumpToAnomaly(sortedAnomaliesAsc[sortedAnomaliesAsc.length - 1]);
    } else {
      for (let i = 0; i < sortedAnomaliesAsc.length; i++) {
        if (sortedAnomaliesAsc[i].peak_ts > playheadMs + 30_000) {
          onJumpToAnomaly(sortedAnomaliesAsc[i]);
          return;
        }
      }
      onJumpToAnomaly(sortedAnomaliesAsc[0]);
    }
  };

  const applyCustomRange = () => {
    const s = Date.parse(customStartStr);
    const e = Date.parse(customEndStr);
    if (Number.isFinite(s) && Number.isFinite(e) && e > s) {
      onCustomRange(s, e);
    }
  };

  const spanMs = Math.max(60_000, endMs - startMs);
  const progressPct = Math.max(0, Math.min(100, ((playheadMs - startMs) / spanMs) * 100));
  const includeDateOnEdges = spanMs > 30 * 3_600_000;

  return (
    <div className="bg-[var(--bg-card)]/96 backdrop-blur-md border-t border-[var(--border-subtle)] px-3 md:px-4 py-2.5 z-20 shrink-0 select-none">
      {/* Row 1: Mode, Period Presets, Active Snapshot Telemetry & Live Return */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[3px] bg-[var(--accent-gold)]/15 border border-[var(--accent-gold)]/40 text-[var(--accent-gold-bright)] text-[11px] font-bold tracking-wide uppercase">
            <Clock className="w-3 h-3" />
            Tijdlijn GM1708
          </span>

          {/* Granularity presets */}
          <div className="flex items-center bg-[var(--bg-main)] border border-[var(--border-subtle)] rounded-[4px] p-0.5 text-[11px] font-semibold">
            {(
              [
                { id: 'day', label: 'Per dag (24u)' },
                { id: 'week', label: 'Per week (7d)' },
                { id: 'month', label: 'Per maand (30d)' },
                { id: 'custom', label: 'Aangepast' },
              ] as Array<{ id: NdwTimelineGranularity; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  if (opt.id === 'custom') {
                    setCustomStartStr(toLocalDateTimeInput(startMs));
                    setCustomEndStr(toLocalDateTimeInput(endMs));
                  }
                  onChangeGranularity(opt.id);
                }}
                className={`px-2 py-0.5 rounded-[3px] transition-colors cursor-pointer whitespace-nowrap ${
                  granularity === opt.id
                    ? 'bg-[var(--accent-gold)] text-[#060e0a]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {granularity === 'custom' && (
            <div className="flex items-center gap-1.5 text-[11px]">
              <input
                type="datetime-local"
                value={customStartStr}
                onChange={(e) => setCustomStartStr(e.target.value)}
                className="bg-[var(--bg-main)] border border-[var(--border-subtle)] rounded-[4px] px-2 py-0.5 text-[var(--text-main)] font-mono text-[11px]"
              />
              <span className="text-[var(--text-dim)]">t/m</span>
              <input
                type="datetime-local"
                value={customEndStr}
                onChange={(e) => setCustomEndStr(e.target.value)}
                className="bg-[var(--bg-main)] border border-[var(--border-subtle)] rounded-[4px] px-2 py-0.5 text-[var(--text-main)] font-mono text-[11px]"
              />
              <button
                type="button"
                onClick={applyCustomRange}
                className="px-2 py-0.5 rounded-[4px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-card-hover)] border border-[var(--border-focus)] text-[var(--accent-gold-bright)] font-semibold cursor-pointer"
              >
                Toepassen
              </button>
            </div>
          )}
        </div>

        {/* Active Playhead Metrics & Actions */}
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-2.5 bg-[var(--bg-main)] border border-[var(--border-subtle)] rounded-[4px] px-2.5 py-1 text-[11px] font-mono">
            <span className="text-[var(--accent-gold-bright)] font-bold">
              {formatNlTimestamp(activeSnapshot ? activeSnapshot.ts : playheadMs)}
            </span>
            <span className="text-[var(--border-focus)]">|</span>
            {activeSnapshot ? (
              <>
                <span className="text-[var(--text-muted)]">
                  Meetpunten:{' '}
                  <strong className="text-[var(--status-emerald)]">
                    {activeSnapshot.summary.speed_sites_count}
                  </strong>
                  {activeSnapshot.summary.avg_speed_kmh !== null && (
                    <span className="text-[var(--text-main)]">
                      {' '}
                      (gem {activeSnapshot.summary.avg_speed_kmh} km/u)
                    </span>
                  )}
                </span>
                <span className="hidden md:inline text-[var(--text-muted)]">
                  Piek:{' '}
                  <strong className="text-[var(--text-main)]">
                    {activeSnapshot.summary.max_flow_vph !== null
                      ? `${activeSnapshot.summary.max_flow_vph} vtg/u`
                      : '—'}
                  </strong>
                </span>
                <span
                  className={`font-semibold ${
                    activeSnapshot.summary.anomaly_count > 0
                      ? 'text-[var(--status-crimson)]'
                      : 'text-[var(--text-dim)]'
                  }`}
                >
                  Afwijkingen: {activeSnapshot.summary.anomaly_count}
                </span>
              </>
            ) : (
              <span className="text-[var(--text-dim)]">
                {isLoading ? 'Historie laden…' : 'Geen gelogde metingen in dit venster'}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onOpenStatsModal}
            className="px-2.5 py-1 rounded-[4px] bg-[var(--bg-main)] hover:bg-[var(--bg-card-hover)] border border-[var(--border-subtle)] hover:border-[var(--border-focus)] text-[var(--text-main)] text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <BarChart3 className="w-3.5 h-3.5 text-[var(--accent-gold)]" />
            <span>Afwijkingen &amp; Export</span>
          </button>

          <button
            type="button"
            onClick={onReturnToLive}
            className="px-2.5 py-1 rounded-[4px] bg-[var(--status-emerald)]/15 hover:bg-[var(--status-emerald)]/25 border border-[var(--status-emerald)]/50 text-[var(--status-emerald)] text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Radio className="w-3.5 h-3.5" />
            <span>Naar Live</span>
          </button>
        </div>
      </div>

      {/* Row 2: Interactive 48-bucket Anomaly & Activity Histogram */}
      <div className="relative mb-1">
        <div
          className="h-9 flex items-end gap-[2px] bg-[var(--bg-main)] border border-[var(--border-subtle)] rounded-[4px] px-1 pt-1 pb-0.5 overflow-hidden relative"
          title="Klik op een tijdsvak om direct naar dat moment te springen (rood/amber = afwijkingen in GM1708)"
        >
          {buckets.map((b, idx) => {
            const score = b.anomalyCount > 0 ? b.anomalyCount * 2 : b.snapshotCount;
            const heightPct =
              b.snapshotCount === 0
                ? 4
                : Math.max(18, Math.min(100, Math.round((score / maxBucketActivity) * 100)));
            const isCurrent = playheadMs >= b.startMs && playheadMs <= b.endMs;
            let barClass = 'bg-[var(--border-subtle)]/40';
            if (b.severeCount > 0) barClass = 'bg-[#f43f5e]';
            else if (b.anomalyCount > 0) barClass = 'bg-[#f59e0b]';
            else if (b.snapshotCount > 0) barClass = 'bg-[#10b981]/65';

            return (
              <button
                key={idx}
                type="button"
                onClick={() => onChangePlayhead(Math.round((b.startMs + b.endMs) / 2))}
                className={`flex-1 h-full flex items-end cursor-pointer group relative`}
                title={`${formatNlTimestamp(b.startMs)} · ${b.snapshotCount} metingen · ${b.anomalyCount} afwijkingen${
                  b.avgSpeedKmh !== null ? ` · gem ${b.avgSpeedKmh} km/u` : ''
                }`}
              >
                <div
                  className={`w-full rounded-t-[1px] transition-all ${barClass} ${
                    isCurrent ? 'ring-1 ring-white brightness-125' : 'group-hover:brightness-125'
                  }`}
                  style={{ height: `${heightPct}%` }}
                />
              </button>
            );
          })}

          {/* Playhead vertical indicator */}
          <div
            className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-white shadow-[0_0_6px_rgba(255,255,255,0.85)]"
            style={{ left: `${progressPct}%` }}
          />
        </div>

        {/* Precision range scrubber */}
        <input
          type="range"
          min={startMs}
          max={endMs}
          step={60_000}
          value={Math.max(startMs, Math.min(endMs, playheadMs))}
          onChange={(e) => onChangePlayhead(Number(e.target.value))}
          aria-label="Tijdlijn scrubber GM1708"
          className="w-full accent-[#f59e0b] h-1.5 mt-1 cursor-pointer"
        />

        <div className="flex items-center justify-between text-[10px] font-mono text-[var(--text-dim)] -mt-0.5">
          <span>{formatShortEdge(startMs, includeDateOnEdges)}</span>
          <span className="text-[var(--text-muted)]">
            {totalSnapshotsInRange} GM1708-metingen in venster · {anomalies.length} afwijkingen
            {archiveTotalSnapshots > totalSnapshotsInRange
              ? ` · ${archiveTotalSnapshots} totaal in archief`
              : ''}
          </span>
          <span>{formatShortEdge(endMs, includeDateOnEdges)}</span>
        </div>
      </div>

      {/* Row 3: Transport Controls, Speed & Anomaly Stepper */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--border-subtle)]/70">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onStepMinutes(-15)}
            className="px-2 py-1 rounded-[4px] bg-[var(--bg-main)] hover:bg-[var(--bg-card-hover)] border border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-muted)] hover:text-[var(--text-main)] inline-flex items-center gap-1 cursor-pointer"
            title="15 minuten terug"
          >
            <SkipBack className="w-3 h-3" />
            <span>-15m</span>
          </button>
          <button
            type="button"
            onClick={() => onStepMinutes(-1)}
            className="px-2 py-1 rounded-[4px] bg-[var(--bg-main)] hover:bg-[var(--bg-card-hover)] border border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-muted)] hover:text-[var(--text-main)] cursor-pointer"
            title="1 minuut terug"
          >
            -1m
          </button>
          <button
            type="button"
            onClick={onTogglePlay}
            disabled={totalSnapshotsInRange === 0}
            className="px-3 py-1 rounded-[4px] bg-[var(--accent-gold)] hover:bg-[var(--accent-gold-bright)] disabled:opacity-45 text-[#060e0a] text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{isPlaying ? 'Pauze' : 'Afspelen'}</span>
          </button>
          <button
            type="button"
            onClick={() => onStepMinutes(1)}
            className="px-2 py-1 rounded-[4px] bg-[var(--bg-main)] hover:bg-[var(--bg-card-hover)] border border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-muted)] hover:text-[var(--text-main)] cursor-pointer"
            title="1 minuut vooruit"
          >
            +1m
          </button>
          <button
            type="button"
            onClick={() => onStepMinutes(15)}
            className="px-2 py-1 rounded-[4px] bg-[var(--bg-main)] hover:bg-[var(--bg-card-hover)] border border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-muted)] hover:text-[var(--text-main)] inline-flex items-center gap-1 cursor-pointer"
            title="15 minuten vooruit"
          >
            <span>+15m</span>
            <SkipForward className="w-3 h-3" />
          </button>

          {/* Speed selector */}
          <div className="hidden sm:flex items-center bg-[var(--bg-main)] border border-[var(--border-subtle)] rounded-[4px] p-0.5 ml-1.5 text-[10px] font-mono">
            {SPEEDS.map((sp) => (
              <button
                key={sp}
                type="button"
                onClick={() => onChangeSpeed(sp)}
                className={`px-1.5 py-0.5 rounded-[2px] cursor-pointer ${
                  speed === sp
                    ? 'bg-[var(--bg-elevated)] text-[var(--accent-gold-bright)] font-bold'
                    : 'text-[var(--text-dim)] hover:text-[var(--text-main)]'
                }`}
              >
                {sp}x
              </button>
            ))}
          </div>
        </div>

        {/* Anomaly navigation + Legend */}
        <div className="flex items-center gap-2 text-[11px]">
          <div className="hidden lg:flex items-center gap-2 text-[10px] text-[var(--text-dim)] mr-1">
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-[1px] bg-[#10b981]" /> Normaal
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-[1px] bg-[#f59e0b]" /> Afwijking
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-[1px] bg-[#f43f5e]" /> Ernstig
            </span>
          </div>

          {sortedAnomaliesAsc.length > 0 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => handleStepAnomaly(-1)}
                className="px-2 py-1 rounded-[4px] bg-[var(--bg-main)] hover:bg-[var(--bg-card-hover)] border border-[var(--status-crimson)]/40 text-[var(--status-crimson)] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <ChevronLeft className="w-3 h-3" />
                <span>Vorige afwijking</span>
              </button>
              <button
                type="button"
                onClick={() => handleStepAnomaly(1)}
                className="px-2 py-1 rounded-[4px] bg-[var(--bg-main)] hover:bg-[var(--bg-card-hover)] border border-[var(--status-crimson)]/40 text-[var(--status-crimson)] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <AlertTriangle className="w-3 h-3" />
                <span>Volgende afwijking</span>
                <ChevronRight className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
