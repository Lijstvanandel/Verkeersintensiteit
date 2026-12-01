import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Calendar,
  Cloud,
  CloudOff,
  Clock,
  Database,
  Download,
  FileJson,
  Gauge,
  HardDrive,
  Loader2,
  Lock,
  LogOut,
  MapPin,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  NdwAnomalyEventSummary,
  NdwAnomalyKind,
  NdwBridgeProperties,
  NdwExportDataset,
  NdwGeoJsonCollection,
  NdwHistoryStatsResponse,
  NdwScope,
  NdwStatsPeriod,
} from '../types/ndw';
import type { NdwHistorySyncState } from '../hooks/useNdwHistorySync';
import type { UseOslAuthReturn } from '../hooks/useOslAuth';
import { buildOslLogoutUiUrl, type PendingNdwExportAction } from '../lib/oslAuth';

interface NdwStatsExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  historySync: NdwHistorySyncState;
  oslAuth: UseOslAuthReturn;
  scope: NdwScope;
  bridges: NdwGeoJsonCollection<NdwBridgeProperties>;
  onJumpToAnomaly: (anomaly: NdwAnomalyEventSummary) => void;
  onFocusLocation: (lngLat: [number, number]) => void;
}

type ModalTab = 'anomalies' | 'meetpunten' | 'bruggen' | 'trend';
type AnomalyFilter = 'all' | 'meetpunten' | 'traveltime_delay' | 'situation' | 'bridge';
type BridgeFilter = 'all' | 'ndw_only' | 'open_now';

const PERIOD_TABS: Array<{ id: NdwStatsPeriod; label: string }> = [
  { id: 'day', label: 'Per dag (24u)' },
  { id: 'week', label: 'Per week (7d)' },
  { id: 'month', label: 'Per maand (30d)' },
  { id: 'weeknum', label: 'Weeknummer' },
  { id: 'monthnum', label: 'Kalendermaand' },
  { id: 'all', label: 'Alle historie' },
];

function formatDateTimeNl(ts: number | null): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('nl-NL', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Amsterdam',
  });
}

function anomalyKindLabel(kind: NdwAnomalyKind): string {
  switch (kind) {
    case 'speed_drop':
      return 'Meetpunt snelheidsdaling';
    case 'high_flow':
      return 'Meetpunt hoge drukte';
    case 'traveltime_delay':
      return 'Reistijdvertraging';
    case 'situation':
      return 'Verkeerssituatie';
    case 'bridge':
      return 'Brugopening';
  }
}

function severityStyle(sev: 'medium' | 'high' | 'critical'): string {
  if (sev === 'critical') return 'bg-[#f43f5e]/20 text-[#fb7185] border-[#f43f5e]/50';
  if (sev === 'high') return 'bg-[#f59e0b]/20 text-[#fbbf24] border-[#f59e0b]/50';
  return 'bg-[#38bdf8]/15 text-[#7dd3fc] border-[#38bdf8]/40';
}

function severityLabel(sev: 'medium' | 'high' | 'critical'): string {
  if (sev === 'critical') return 'Ernstig';
  if (sev === 'high') return 'Hoog';
  return 'Matig';
}

export const NdwStatsExportModal: React.FC<NdwStatsExportModalProps> = ({
  isOpen,
  onClose,
  historySync,
  oslAuth,
  scope,
  bridges,
  onJumpToAnomaly,
  onFocusLocation,
}) => {
  const [period, setPeriod] = useState<NdwStatsPeriod>('day');
  const [selectedWeek, setSelectedWeek] = useState<string>('');
  const [selectedMonth, setSelectedMonth] = useState<string>('');
  const [dataset, setDataset] = useState<NdwExportDataset>('all');
  const [activeTab, setActiveTab] = useState<ModalTab>('anomalies');
  const [anomalyFilter, setAnomalyFilter] = useState<AnomalyFilter>('all');
  const [bridgeFilter, setBridgeFilter] = useState<BridgeFilter>('all');

  const [stats, setStats] = useState<NdwHistoryStatsResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'csv' | 'json' | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const fetchStats = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ period });
      if (period === 'weeknum' && selectedWeek) qs.set('week', selectedWeek);
      if (period === 'monthnum' && selectedMonth) qs.set('month', selectedMonth);
      const res = await fetch(`/api/ndw/history/stats?${qs.toString()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as NdwHistoryStatsResponse;
      setStats(data);
      if (period === 'weeknum' && !selectedWeek && data.selectedWeek) {
        setSelectedWeek(data.selectedWeek);
      }
      if (period === 'monthnum' && !selectedMonth && data.selectedMonth) {
        setSelectedMonth(data.selectedMonth);
      }
    } catch (err: any) {
      setError(err?.message || 'Laden van GM1708-statistieken mislukt');
    } finally {
      setLoading(false);
    }
  }, [period, selectedWeek, selectedMonth]);

  useEffect(() => {
    if (!isOpen) return;
    fetchStats();
  }, [isOpen, fetchStats]);

  const executeProtectedExport = useCallback(
    async (req: PendingNdwExportAction, allowAutoLogin = true) => {
      setExporting(req.format);
      setExportNotice(null);
      setExportError(null);

      try {
        const token = await oslAuth.getValidAccessToken();
        if (!token) {
          setExporting(null);
          if (allowAutoLogin) {
            await oslAuth.startLogin(req);
          } else {
            setExportError('OSL SSO-login vereist om de dataset te exporteren.');
          }
          return;
        }

        const qs = new URLSearchParams({
          period: req.period,
          dataset: req.dataset,
        });
        if (req.period === 'weeknum' && req.weekKey) {
          qs.set('week', req.weekKey);
        }
        if (req.period === 'monthnum' && req.monthKey) {
          qs.set('month', req.monthKey);
        }

        const res = await fetch(`/api/ndw/export.${req.format}?${qs.toString()}`, {
          cache: 'no-store',
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        if (res.status === 401) {
          oslAuth.invalidateSession();
          setExporting(null);
          if (allowAutoLogin) {
            await oslAuth.startLogin(req);
          } else {
            setExportError('OSL sessie verlopen. Log opnieuw in via OSL SSO.');
          }
          return;
        }

        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson?.error || `Export mislukt (HTTP ${res.status})`);
        }

        const blob = await res.blob();
        const disp = res.headers.get('content-disposition') || '';
        const fnMatch = disp.match(/filename="([^"]+)"/i);
        const filename = fnMatch?.[1] || `gm1708-ndw-${req.dataset}-${req.period}.${req.format}`;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setExportNotice(`Dataset gedownload via OSL SSO: ${filename}`);
      } catch (err: any) {
        setExportError(err?.message || 'Dataset exporteren mislukt');
      } finally {
        setExporting(null);
      }
    },
    [oslAuth]
  );

  // Start export automatisch direct nadat de OSL SSO-callback is afgerond
  useEffect(() => {
    if (!isOpen) return;
    const action = oslAuth.pendingAction;
    if (action && action.type === 'export' && oslAuth.isAuthenticated) {
      oslAuth.clearPendingAction();
      setPeriod(action.period);
      setDataset(action.dataset);
      if (action.weekKey) setSelectedWeek(action.weekKey);
      if (action.monthKey) setSelectedMonth(action.monthKey);
      executeProtectedExport(action, false);
    }
  }, [isOpen, oslAuth, executeProtectedExport]);

  const handleDownload = (format: 'csv' | 'json') => {
    executeProtectedExport(
      {
        type: 'export',
        format,
        period,
        weekKey: selectedWeek || stats?.selectedWeek || null,
        monthKey: selectedMonth || stats?.selectedMonth || null,
        dataset,
      },
      true
    );
  };

  const filteredAnomalies = useMemo(() => {
    if (!stats?.anomalies) return [];
    if (anomalyFilter === 'all') return stats.anomalies;
    if (anomalyFilter === 'meetpunten') {
      return stats.anomalies.filter((a) => a.kind === 'speed_drop' || a.kind === 'high_flow');
    }
    return stats.anomalies.filter((a) => a.kind === anomalyFilter);
  }, [stats, anomalyFilter]);

  const maxTrendAnomalies = useMemo(() => {
    if (!stats?.trend?.length) return 1;
    return Math.max(1, ...stats.trend.map((t) => t.anomalies || t.snapshots));
  }, [stats]);

  const bridgeRows = useMemo(() => {
    const list = bridges.features
      .filter((f) => scope === 'all' || f.properties.in_gm1708)
      .map((f) => {
        const [lon, lat] = f.geometry.coordinates as [number, number];
        return { ...f.properties, lon, lat };
      });
    const stateRank = (s: 'active' | 'upcoming' | 'closed') =>
      s === 'active' ? 0 : s === 'upcoming' ? 1 : 2;
    list.sort((a, b) => {
      const sr = stateRank(a.state) - stateRank(b.state);
      if (sr !== 0) return sr;
      if (b.stats.h24.count !== a.stats.h24.count) return b.stats.h24.count - a.stats.h24.count;
      if (b.stats.week.count !== a.stats.week.count) return b.stats.week.count - a.stats.week.count;
      if (b.in_gm1708 !== a.in_gm1708) return Number(b.in_gm1708) - Number(a.in_gm1708);
      return a.title.localeCompare(b.title, 'nl-NL');
    });
    return list;
  }, [bridges, scope]);

  const filteredBridgeRows = useMemo(() => {
    if (bridgeFilter === 'ndw_only') return bridgeRows.filter((b) => b.ndw_connected);
    if (bridgeFilter === 'open_now') return bridgeRows.filter((b) => b.state === 'active');
    return bridgeRows;
  }, [bridgeRows, bridgeFilter]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="GM1708 Verkeershistorie, Afwijkingen en Dataset Export"
      onClick={onClose}
    >
      <div
        className="w-full max-w-6xl max-h-[92vh] bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-[6px] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 bg-[var(--bg-main)] border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-[4px] bg-[var(--accent-gold)]/15 border border-[var(--accent-gold)]/40 text-[var(--accent-gold-bright)] shrink-0">
              <BarChart3 className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-[var(--text-main)] truncate">
                GM1708 Verkeerslogging, Afwijkingen &amp; Dataset Export
              </h2>
              <p className="text-[11px] text-[var(--text-muted)] truncate">
                Alleen gemeten binnen gemeentepolygoon Steenwijkerland (GM1708) · inclusief alle NDW-meetpunten
              </p>
            </div>
          </div>

          {/* Export Controls */}
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={dataset}
              onChange={(e) => setDataset(e.target.value as NdwExportDataset)}
              aria-label="Selecteer dataset-inhoud voor export"
              className="bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-[4px] px-2.5 py-1.5 text-xs text-[var(--text-main)] focus:outline-none focus:border-[var(--border-focus)]"
            >
              <option value="all">Volledige GM1708-dataset</option>
              <option value="speeds">Alleen meetpunten (snelheid/intensiteit)</option>
              <option value="anomalies">Alleen afwijkingen</option>
            </select>

            <button
              type="button"
              onClick={() => handleDownload('csv')}
              disabled={exporting !== null || oslAuth.isAuthenticating}
              className="px-3 py-1.5 rounded-[4px] bg-[var(--accent-gold)] hover:bg-[var(--accent-gold-bright)] disabled:opacity-50 text-[#060e0a] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              title={
                oslAuth.isAuthenticated
                  ? 'Download GM1708-dataset als .CSV (via OSL SSO)'
                  : 'OSL SSO-login vereist — klik om in te loggen en direct .CSV te downloaden'
              }
            >
              {exporting === 'csv' || oslAuth.isAuthenticating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : oslAuth.isAuthenticated ? (
                <Download className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              <span>Download .CSV</span>
            </button>

            <button
              type="button"
              onClick={() => handleDownload('json')}
              disabled={exporting !== null || oslAuth.isAuthenticating}
              className="px-3 py-1.5 rounded-[4px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-card-hover)] disabled:opacity-50 text-[var(--accent-gold-bright)] border border-[var(--border-focus)] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              title={
                oslAuth.isAuthenticated
                  ? 'Download GM1708-dataset als .JSON (via OSL SSO)'
                  : 'OSL SSO-login vereist — klik om in te loggen en direct .JSON te downloaden'
              }
            >
              {exporting === 'json' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : oslAuth.isAuthenticated ? (
                <FileJson className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              <span>Download .JSON</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-[4px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-card-hover)] text-[var(--text-muted)] hover:text-[var(--text-main)] border border-[var(--border-subtle)] cursor-pointer"
              aria-label="Sluit venster"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Period Tabs & Archive/Cloud Backup Bar */}
        <div className="px-4 sm:px-5 py-2.5 bg-[var(--bg-card)] border-b border-[var(--border-subtle)] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 flex-wrap">
              {PERIOD_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setPeriod(tab.id)}
                  className={`px-2.5 py-1 rounded-[4px] text-xs font-semibold transition-colors cursor-pointer ${
                    period === tab.id
                      ? 'bg-[var(--accent-gold)] text-[#060e0a]'
                      : 'bg-[var(--bg-main)] text-[var(--text-muted)] hover:text-[var(--text-main)] border border-[var(--border-subtle)]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}

              {period === 'weeknum' && (stats?.availableWeeks?.length ?? 0) > 0 && (
                <select
                  value={selectedWeek || stats?.selectedWeek || ''}
                  onChange={(e) => setSelectedWeek(e.target.value)}
                  className="ml-1 bg-[var(--bg-main)] border border-[var(--border-focus)] rounded-[4px] px-2 py-1 text-xs font-mono text-[var(--accent-gold-bright)]"
                >
                  {stats!.availableWeeks.map((w) => (
                    <option key={w} value={w}>
                      Week {w}
                    </option>
                  ))}
                </select>
              )}

              {period === 'monthnum' && (stats?.availableMonths?.length ?? 0) > 0 && (
                <select
                  value={selectedMonth || stats?.selectedMonth || ''}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  className="ml-1 bg-[var(--bg-main)] border border-[var(--border-focus)] rounded-[4px] px-2 py-1 text-xs font-mono text-[var(--accent-gold-bright)]"
                >
                  {stats!.availableMonths.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <button
              type="button"
              onClick={fetchStats}
              disabled={loading}
              className="px-2.5 py-1 rounded-[4px] bg-[var(--bg-main)] hover:bg-[var(--bg-card-hover)] border border-[var(--border-subtle)] text-[11px] font-semibold text-[var(--text-muted)] hover:text-[var(--text-main)] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin text-[var(--accent-gold)]' : ''}`} />
              <span>Ververs</span>
            </button>
          </div>

          {/* Persistent Archive & Firebase Cloud-backup bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[11px]">
            <div className="flex items-center gap-3 flex-wrap text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1.5 text-[var(--text-main)] font-semibold">
                <Database className="w-3.5 h-3.5 text-[var(--status-emerald)]" />
                GM1708 Archief:{' '}
                <span className="font-mono text-[var(--accent-gold-bright)]">
                  {stats?.archive.totalSnapshots ?? 0}
                </span>{' '}
                metingen
              </span>
              <span className="inline-flex items-center gap-1 font-mono">
                <HardDrive className="w-3.5 h-3.5 text-[var(--status-blue)]" />
                Browser-opslag: {historySync.localCount}
              </span>
              {stats?.archive.earliestTs && (
                <span className="hidden md:inline text-[var(--text-dim)] font-mono">
                  Sinds {formatDateTimeNl(stats.archive.earliestTs)}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {historySync.cloudUser ? (
                <>
                  <span className="inline-flex items-center gap-1 text-[var(--status-emerald)] font-semibold">
                    <Cloud className="w-3.5 h-3.5" />
                    Cloud-backup ({historySync.cloudCount})
                  </span>
                  <button
                    type="button"
                    onClick={historySync.triggerSyncNow}
                    disabled={historySync.isSyncing}
                    className="px-2 py-0.5 rounded-[3px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-card-hover)] border border-[var(--border-subtle)] text-[var(--text-main)] font-semibold cursor-pointer"
                  >
                    {historySync.isSyncing ? 'Sync…' : 'Nu synchroniseren'}
                  </button>
                  <button
                    type="button"
                    onClick={historySync.disconnectGoogleCloud}
                    className="px-2 py-0.5 rounded-[3px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-card-hover)] border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <LogOut className="w-3 h-3" />
                    <span>Uitloggen</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={historySync.connectGoogleCloud}
                  className="px-2.5 py-1 rounded-[4px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-card-hover)] border border-[var(--border-focus)] text-[var(--status-blue)] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <CloudOff className="w-3.5 h-3.5" />
                  <span>Koppel Google Cloud-backup</span>
                </button>
              )}
            </div>
          </div>

          {/* OSL SSO Status Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[11px]">
            {oslAuth.isAuthenticated ? (
              <>
                <div className="flex items-center gap-2 flex-wrap">
                  <ShieldCheck className="w-4 h-4 text-[var(--status-emerald)] shrink-0" />
                  <span className="font-semibold text-[var(--text-main)]">
                    OSL SSO actief:{' '}
                    <span className="text-[var(--status-emerald)]">
                      {oslAuth.user?.name || oslAuth.user?.username || oslAuth.user?.email || 'Ingelogd lid'}
                    </span>
                  </span>
                  {oslAuth.user?.role && (
                    <span className="px-1.5 py-0.5 rounded-[3px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono text-[10px] text-[var(--text-muted)]">
                      {oslAuth.user.role}
                    </span>
                  )}
                  <span className="hidden md:inline text-[var(--text-dim)]">
                    · CSV/JSON export &amp; Heel NL ontgrendeld
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <a
                    href={buildOslLogoutUiUrl()}
                    className="text-[10px] text-[var(--text-dim)] hover:text-[var(--text-main)] underline"
                  >
                    Centraal uitloggen
                  </a>
                  <button
                    type="button"
                    onClick={() => oslAuth.logout()}
                    className="px-2 py-0.5 rounded-[3px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-card-hover)] border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <LogOut className="w-3 h-3" />
                    <span>Uitloggen</span>
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2 text-[var(--text-muted)]">
                  <Lock className="w-3.5 h-3.5 text-[var(--accent-gold)] shrink-0" />
                  <span>
                    <strong className="text-[var(--text-main)]">OSL SSO vereist</strong> (
                    <span className="font-mono text-[10px]">onafhankelijksteenwijkerland.nl</span>) voor .CSV/.JSON dataset-export en &lsquo;Heel NL&rsquo; weergave.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => oslAuth.startLogin(null)}
                  disabled={oslAuth.isAuthenticating}
                  className="px-2.5 py-1 rounded-[4px] bg-[var(--accent-gold)] hover:bg-[var(--accent-gold-bright)] text-[#060e0a] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {oslAuth.isAuthenticating ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-3.5 h-3.5" />
                  )}
                  <span>{oslAuth.isAuthenticating ? 'Verbinden…' : 'Inloggen met OSL'}</span>
                </button>
              </>
            )}
          </div>

          {exportNotice && (
            <div className="px-3 py-1.5 rounded-[4px] bg-[var(--status-emerald)]/15 border border-[var(--status-emerald)]/40 text-[var(--status-emerald)] text-xs font-medium">
              {exportNotice}
            </div>
          )}
          {(exportError || oslAuth.authError) && (
            <div className="px-3 py-1.5 rounded-[4px] bg-[var(--status-crimson)]/15 border border-[var(--status-crimson)]/40 text-[#fb7185] text-xs">
              {exportError || oslAuth.authError}
            </div>
          )}
          {historySync.syncError && (
            <div className="px-3 py-1.5 rounded-[4px] bg-[var(--status-crimson)]/15 border border-[var(--status-crimson)]/40 text-[#fb7185] text-xs">
              {historySync.syncError}
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {error && (
            <div className="p-3 rounded-[4px] bg-[var(--status-crimson)]/15 border border-[var(--status-crimson)]/40 text-[#fb7185] text-xs">
              {error}
            </div>
          )}

          {loading && !stats ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-[var(--text-muted)]">
              <Loader2 className="w-6 h-6 animate-spin text-[var(--accent-gold)]" />
              <span className="text-xs">GM1708-verkeershistorie berekenen…</span>
            </div>
          ) : stats ? (
            <>
              {/* 4 KPI Cards */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-3 rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] mb-1">
                    <span>Gelogde GM1708 metingen</span>
                    <Activity className="w-3.5 h-3.5 text-[var(--status-emerald)]" />
                  </div>
                  <div className="text-xl font-bold font-mono text-[var(--text-main)]">
                    {stats.totals.snapshots.toLocaleString('nl-NL')}
                  </div>
                  <div className="text-[11px] text-[var(--text-dim)] font-mono mt-0.5">
                    {stats.totals.meetpuntSamples.toLocaleString('nl-NL')} meetpunt-logs ·{' '}
                    {stats.totals.uniqueMeetpunten} meetpunten
                  </div>
                </div>

                <div className="p-3 rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] mb-1">
                    <span>Afwijkingen (GM1708)</span>
                    <AlertTriangle className="w-3.5 h-3.5 text-[var(--status-crimson)]" />
                  </div>
                  <div className="text-xl font-bold font-mono text-[var(--status-crimson)]">
                    {stats.totals.anomalyEvents.toLocaleString('nl-NL')}
                  </div>
                  <div className="text-[11px] text-[var(--text-dim)] font-mono mt-0.5">
                    {stats.totals.speedDropEvents} snelheid · {stats.totals.traveltimeDelayEvents}{' '}
                    vertraging · {stats.totals.situationEvents} situatie
                  </div>
                </div>

                <div className="p-3 rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] mb-1">
                    <span>Gem. snelheid GM1708</span>
                    <Gauge className="w-3.5 h-3.5 text-[var(--accent-gold)]" />
                  </div>
                  <div className="text-xl font-bold font-mono text-[var(--accent-gold-bright)]">
                    {stats.totals.avgSpeedKmh !== null ? `${stats.totals.avgSpeedKmh} km/u` : '—'}
                  </div>
                  <div className="text-[11px] text-[var(--text-dim)] font-mono mt-0.5">
                    Laagste meting:{' '}
                    {stats.totals.minSpeedKmh !== null ? `${stats.totals.minSpeedKmh} km/u` : '—'}
                  </div>
                </div>

                <div className="p-3 rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] mb-1">
                    <span>Piekintensiteit &amp; Vertraging</span>
                    <Calendar className="w-3.5 h-3.5 text-[var(--status-blue)]" />
                  </div>
                  <div className="text-xl font-bold font-mono text-[var(--status-blue)]">
                    {stats.totals.maxFlowVph !== null
                      ? `${stats.totals.maxFlowVph.toLocaleString('nl-NL')} vtg/u`
                      : '—'}
                  </div>
                  <div className="text-[11px] text-[var(--text-dim)] font-mono mt-0.5">
                    Max vertraging:{' '}
                    {stats.totals.maxDelayRatio !== null
                      ? `${stats.totals.maxDelayRatio.toFixed(1).replace('.', ',')}× normaal`
                      : '—'}
                  </div>
                </div>
              </div>

              {/* Sub-Navigation Tabs */}
              <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2 flex-wrap">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setActiveTab('anomalies')}
                    className={`px-3 py-1.5 rounded-[4px] text-xs font-bold cursor-pointer ${
                      activeTab === 'anomalies'
                        ? 'bg-[var(--bg-elevated)] text-[var(--accent-gold-bright)] border border-[var(--border-focus)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    Afwijkingen ({stats.anomalies.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('meetpunten')}
                    className={`px-3 py-1.5 rounded-[4px] text-xs font-bold cursor-pointer ${
                      activeTab === 'meetpunten'
                        ? 'bg-[var(--bg-elevated)] text-[var(--accent-gold-bright)] border border-[var(--border-focus)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    Meetpunten-logboek ({stats.meetpunten.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('bruggen')}
                    className={`px-3 py-1.5 rounded-[4px] text-xs font-bold cursor-pointer ${
                      activeTab === 'bruggen'
                        ? 'bg-[var(--bg-elevated)] text-[var(--accent-gold-bright)] border border-[var(--border-focus)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    Bruggen 24u/wk/mnd ({bridgeRows.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('trend')}
                    className={`px-3 py-1.5 rounded-[4px] text-xs font-bold cursor-pointer ${
                      activeTab === 'trend'
                        ? 'bg-[var(--bg-elevated)] text-[var(--accent-gold-bright)] border border-[var(--border-focus)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    Verloop ({stats.periodLabel})
                  </button>
                </div>

                {activeTab === 'anomalies' && (
                  <div className="flex items-center gap-1 flex-wrap text-[11px]">
                    {(
                      [
                        { id: 'all', label: 'Alle' },
                        { id: 'meetpunten', label: 'Meetpunten' },
                        { id: 'traveltime_delay', label: 'Vertragingen' },
                        { id: 'situation', label: 'Situaties' },
                        { id: 'bridge', label: 'Bruggen' },
                      ] as Array<{ id: AnomalyFilter; label: string }>
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setAnomalyFilter(f.id)}
                        className={`px-2 py-0.5 rounded-[3px] font-semibold cursor-pointer ${
                          anomalyFilter === f.id
                            ? 'bg-[var(--accent-gold)] text-[#060e0a]'
                            : 'bg-[var(--bg-main)] text-[var(--text-muted)] border border-[var(--border-subtle)]'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                )}

                {activeTab === 'bruggen' && (
                  <div className="flex items-center gap-1 flex-wrap text-[11px]">
                    {(
                      [
                        { id: 'all', label: `Alle (${bridgeRows.length})` },
                        {
                          id: 'ndw_only',
                          label: `Met NDW-metingen (${bridgeRows.filter((b) => b.ndw_connected).length})`,
                        },
                        {
                          id: 'open_now',
                          label: `Nu open (${bridgeRows.filter((b) => b.state === 'active').length})`,
                        },
                      ] as Array<{ id: BridgeFilter; label: string }>
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setBridgeFilter(f.id)}
                        className={`px-2 py-0.5 rounded-[3px] font-semibold cursor-pointer ${
                          bridgeFilter === f.id
                            ? 'bg-[var(--accent-gold)] text-[#060e0a]'
                            : 'bg-[var(--bg-main)] text-[var(--text-muted)] border border-[var(--border-subtle)]'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* TAB 1: Afwijkingen */}
              {activeTab === 'anomalies' && (
                <div className="space-y-2">
                  {filteredAnomalies.length === 0 ? (
                    <div className="p-6 rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)] text-center text-xs text-[var(--text-muted)]">
                      Geen afwijkingen geconstateerd binnen Steenwijkerland (GM1708) in deze selectie.
                    </div>
                  ) : (
                    filteredAnomalies.map((ev) => (
                      <div
                        key={ev.id}
                        className="p-3 rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)] hover:border-[var(--border-focus)] transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              className={`px-1.5 py-0.5 rounded-[3px] border text-[10px] font-bold uppercase ${severityStyle(
                                ev.severity
                              )}`}
                            >
                              {severityLabel(ev.severity)}
                            </span>
                            <span className="text-[11px] font-mono font-bold text-[var(--accent-gold-bright)]">
                              {ev.road}
                            </span>
                            <span className="text-xs font-bold text-[var(--text-main)] truncate">
                              {ev.title}
                            </span>
                            <span className="text-[10px] text-[var(--text-dim)] font-mono">
                              · {anomalyKindLabel(ev.kind)}
                            </span>
                          </div>
                          <p className="text-xs text-[var(--text-muted)]">{ev.detail}</p>
                          <div className="text-[10px] font-mono text-[var(--text-dim)] flex items-center gap-2 flex-wrap">
                            <span>Piek: {formatDateTimeNl(ev.peak_ts)}</span>
                            <span>·</span>
                            <span>
                              Venster: {formatDateTimeNl(ev.first_ts)} – {formatDateTimeNl(ev.last_ts)}
                            </span>
                            <span>·</span>
                            <span>{ev.samples}× gelogd</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              onJumpToAnomaly(ev);
                              onClose();
                            }}
                            className="px-2.5 py-1.5 rounded-[4px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-card-hover)] border border-[var(--border-focus)] text-[var(--accent-gold-bright)] text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                          >
                            <Clock className="w-3.5 h-3.5" />
                            <span>Bekijk op tijdlijn</span>
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {/* TAB 2: Meetpunten-logboek (alle GM1708 meetpunten) */}
              {activeTab === 'meetpunten' && (
                <div className="overflow-x-auto rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-main)]">
                  {stats.meetpunten.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[var(--text-muted)]">
                      Nog geen meetpunt-metingen binnen GM1708 gelogd in deze periode.
                    </div>
                  ) : (
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-[var(--border-subtle)] text-[10px] uppercase tracking-wider text-[var(--text-muted)] bg-[var(--bg-card)]">
                          <th className="py-2 px-3">Meetpunt</th>
                          <th className="py-2 px-2">Weg</th>
                          <th className="py-2 px-2 text-right">Laatste</th>
                          <th className="py-2 px-2 text-right">Gem. km/u</th>
                          <th className="py-2 px-2 text-right">Min / Max</th>
                          <th className="py-2 px-2 text-right">Piek vtg/u</th>
                          <th className="py-2 px-2 text-right">Afwijkingen</th>
                          <th className="py-2 px-2 text-right">Logs</th>
                          <th className="py-2 px-2 text-right">Kaart</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]/70 font-mono">
                        {stats.meetpunten.map((mp) => (
                          <tr
                            key={mp.id}
                            className="hover:bg-[var(--bg-card-hover)]/60 transition-colors"
                          >
                            <td className="py-2 px-3 font-sans">
                              <div className="font-semibold text-[var(--text-main)]">{mp.name}</div>
                              <div className="text-[10px] font-mono text-[var(--text-dim)]">
                                {mp.id}
                              </div>
                            </td>
                            <td className="py-2 px-2 text-[var(--accent-gold-bright)] font-bold">
                              {mp.road}
                            </td>
                            <td className="py-2 px-2 text-right text-[var(--text-main)]">
                              {mp.lastSpeedKmh !== null ? `${mp.lastSpeedKmh} km/u` : '—'}
                            </td>
                            <td className="py-2 px-2 text-right text-[var(--status-emerald)] font-semibold">
                              {mp.avgSpeedKmh !== null ? `${mp.avgSpeedKmh}` : '—'}
                            </td>
                            <td className="py-2 px-2 text-right text-[var(--text-muted)]">
                              {mp.minSpeedKmh !== null ? mp.minSpeedKmh : '—'} /{' '}
                              {mp.maxSpeedKmh !== null ? mp.maxSpeedKmh : '—'}
                            </td>
                            <td className="py-2 px-2 text-right text-[var(--status-blue)]">
                              {mp.maxFlowVph !== null ? mp.maxFlowVph.toLocaleString('nl-NL') : '—'}
                            </td>
                            <td className="py-2 px-2 text-right">
                              <span
                                className={
                                  mp.anomalyCount > 0
                                    ? 'text-[var(--status-crimson)] font-bold'
                                    : 'text-[var(--text-dim)]'
                                }
                              >
                                {mp.anomalyCount}
                              </span>
                            </td>
                            <td className="py-2 px-2 text-right text-[var(--text-muted)]">
                              {mp.samples}
                            </td>
                            <td className="py-2 px-2 text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  onFocusLocation([mp.lon, mp.lat]);
                                  onClose();
                                }}
                                className="p-1 rounded-[3px] bg-[var(--bg-elevated)] hover:bg-[var(--accent-gold)] hover:text-[#060e0a] text-[var(--text-muted)] cursor-pointer inline-flex"
                                title={`Zoom naar meetpunt ${mp.name}`}
                              >
                                <MapPin className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}

              {/* TAB 2b: Beweegbare bruggen (open & dicht + 24u / week / maand gemiddelden) */}
              {activeTab === 'bruggen' && (
                <div className="overflow-x-auto rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-main)]">
                  {filteredBridgeRows.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[var(--text-muted)]">
                      Geen bruggen gevonden in deze selectie.
                    </div>
                  ) : (
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-[var(--border-subtle)] text-[10px] uppercase tracking-wider text-[var(--text-muted)] bg-[var(--bg-card)]">
                          <th className="py-2 px-3">Brug &amp; Beheerder</th>
                          <th className="py-2 px-2">Status</th>
                          <th className="py-2 px-2 text-right">24u (aantal · gem.)</th>
                          <th className="py-2 px-2 text-right">Week 7d (aantal · gem.)</th>
                          <th className="py-2 px-2 text-right">Maand 30d (aantal · gem.)</th>
                          <th className="py-2 px-2 text-right">Kaart</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]/70 font-mono">
                        {filteredBridgeRows.map((br) => {
                          const fmtCell = (c: number, avg: number | null) =>
                            br.ndw_connected
                              ? `${c}× · ${avg !== null ? `${avg.toFixed(1).replace('.', ',')}m` : '—'}`
                              : 'geen NDW-feed';
                          return (
                            <tr
                              key={br.id}
                              className="hover:bg-[var(--bg-card-hover)]/60 transition-colors"
                            >
                              <td className="py-2 px-3 font-sans">
                                <div className="font-semibold text-[var(--text-main)] flex items-center gap-1.5">
                                  <span>{br.title}</span>
                                  {br.in_gm1708 && (
                                    <span className="text-[10px] font-mono text-[var(--status-blue)] font-bold">
                                      GM1708
                                    </span>
                                  )}
                                </div>
                                <div className="text-[10px] text-[var(--text-dim)]">
                                  {br.authority || br.source}
                                  {br.road && br.road !== br.title ? ` · ${br.road}` : ''}
                                </div>
                              </td>
                              <td className="py-2 px-2 font-sans font-semibold whitespace-nowrap">
                                <span
                                  className={
                                    br.state === 'active'
                                      ? 'text-[var(--status-blue)]'
                                      : br.state === 'upcoming'
                                      ? 'text-[var(--accent-gold-bright)]'
                                      : 'text-[var(--status-emerald)]'
                                  }
                                >
                                  {br.state === 'active'
                                    ? 'Open (weg dicht)'
                                    : br.state === 'upcoming'
                                    ? 'Gepland (<3u)'
                                    : 'Dicht (weg vrij)'}
                                </span>
                              </td>
                              <td className="py-2 px-2 text-right text-[var(--text-main)] whitespace-nowrap">
                                {fmtCell(br.stats.h24.count, br.stats.h24.avg_duration_min)}
                              </td>
                              <td className="py-2 px-2 text-right text-[var(--accent-gold-bright)] whitespace-nowrap">
                                {fmtCell(br.stats.week.count, br.stats.week.avg_duration_min)}
                              </td>
                              <td className="py-2 px-2 text-right text-[var(--text-muted)] whitespace-nowrap">
                                {fmtCell(br.stats.month.count, br.stats.month.avg_duration_min)}
                              </td>
                              <td className="py-2 px-2 text-right">
                                <button
                                  type="button"
                                  onClick={() => {
                                    onFocusLocation([br.lon, br.lat]);
                                    onClose();
                                  }}
                                  className="p-1 rounded-[3px] bg-[var(--bg-elevated)] hover:bg-[var(--accent-gold)] hover:text-[#060e0a] text-[var(--text-muted)] cursor-pointer inline-flex"
                                  title={`Zoom naar brug ${br.title}`}
                                >
                                  <MapPin className="w-3.5 h-3.5" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              )}

              {/* TAB 3: Trend */}
              {activeTab === 'trend' && (
                <div className="p-4 rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)] space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-[var(--text-main)]">
                      Verloop per tijdsvak — {stats.periodLabel}
                    </span>
                    <span className="text-[11px] text-[var(--text-dim)] font-mono">
                      Amber/rood = gelogde afwijkingen · Groen = normale metingen
                    </span>
                  </div>

                  {stats.trend.length === 0 ? (
                    <div className="py-6 text-center text-xs text-[var(--text-muted)]">
                      Nog geen tijdsreeks beschikbaar voor deze periode.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {stats.trend.map((t) => {
                        const val = t.anomalies > 0 ? t.anomalies : t.snapshots;
                        const pct = Math.max(6, Math.round((val / maxTrendAnomalies) * 100));
                        return (
                          <div key={t.key} className="grid grid-cols-12 items-center gap-2 text-xs">
                            <div className="col-span-2 font-mono text-[var(--text-muted)]">
                              {t.label}
                            </div>
                            <div className="col-span-6 h-4 bg-[var(--bg-card)] rounded-[2px] overflow-hidden border border-[var(--border-subtle)]">
                              <div
                                className={`h-full ${
                                  t.anomalies > 0 ? 'bg-[#f59e0b]' : 'bg-[#10b981]/70'
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <div className="col-span-4 text-right font-mono text-[11px] text-[var(--text-muted)]">
                              <span
                                className={
                                  t.anomalies > 0
                                    ? 'text-[var(--accent-gold-bright)] font-bold'
                                    : ''
                                }
                              >
                                {t.anomalies} afw.
                              </span>{' '}
                              · {t.snapshots} logs
                              {t.avgSpeedKmh !== null ? ` · ${t.avgSpeedKmh} km/u` : ''}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};
