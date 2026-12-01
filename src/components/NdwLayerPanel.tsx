import React, { useMemo } from 'react';
import { X, AlertTriangle, ExternalLink, Clock, BarChart3, Lock } from 'lucide-react';
import {
  NdwBridgeProperties,
  NdwCoverageProperties,
  NdwDripProperties,
  NdwGeoJsonCollection,
  NdwLayerVisibility,
  NdwScope,
  NdwSituationProperties,
  NdwSpeedProperties,
  NdwStatusResponse,
  NdwTravelTimeProperties,
  SITUATION_CATEGORIES,
  SituationCategory,
} from '../types/ndw';

interface NdwLayerPanelProps {
  isOpen: boolean;
  onClose: () => void;
  scope: NdwScope;
  onChangeScope: (scope: NdwScope) => void;
  visibility: NdwLayerVisibility;
  onChangeVisibility: (next: NdwLayerVisibility) => void;
  status: NdwStatusResponse | null;
  situations: NdwGeoJsonCollection<NdwSituationProperties>;
  bridges: NdwGeoJsonCollection<NdwBridgeProperties>;
  traveltimes: NdwGeoJsonCollection<NdwTravelTimeProperties>;
  speeds: NdwGeoJsonCollection<NdwSpeedProperties>;
  drips: NdwGeoJsonCollection<NdwDripProperties>;
  coverage: NdwGeoJsonCollection<NdwCoverageProperties>;
  speedsLoaded: boolean;
  coverageLoaded: boolean;
  onFocusGm1708: () => void;
  onOpenStatusModal: () => void;
  onOpenStatsModal?: () => void;
  onOpenTimeline?: () => void;
  loggedSnapshotsCount?: number;
  isOslAuthenticated?: boolean;
  isHistoryMode?: boolean;
}

function fmtCount(n: number): string {
  return n.toLocaleString('nl-NL');
}

function formatPubTime(iso: string | null | undefined): string {
  if (!iso) return 'laden…';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'laden…';
  return d.toLocaleTimeString('nl-NL', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Amsterdam',
  });
}

export const NdwLayerPanel: React.FC<NdwLayerPanelProps> = ({
  isOpen,
  onClose,
  scope,
  onChangeScope,
  visibility,
  onChangeVisibility,
  status,
  situations,
  bridges,
  traveltimes,
  speeds,
  drips,
  coverage,
  speedsLoaded,
  coverageLoaded,
  onFocusGm1708,
  onOpenStatusModal,
  onOpenStatsModal,
  onOpenTimeline,
  loggedSnapshotsCount = 0,
  isOslAuthenticated = false,
  isHistoryMode = false,
}) => {
  const counts = useMemo(() => {
    const inScope = (f: { properties: { in_gm1708: boolean } }) =>
      scope === 'all' || f.properties.in_gm1708;

    const catCounts: Record<SituationCategory, number> = {
      ongeval: 0,
      file: 0,
      hinder: 0,
      afsluiting: 0,
      rijstrook: 0,
      werkzaamheden: 0,
      snelheid: 0,
      omleiding: 0,
      overig: 0,
    };

    let visibleSituationsTotal = 0;
    let gm1708Situations = 0;

    for (const f of situations.features) {
      if (f.properties.in_gm1708 && visibility.categories[f.properties.category]) {
        gm1708Situations++;
      }
      if (!inScope(f)) continue;
      catCounts[f.properties.category] = (catCounts[f.properties.category] || 0) + 1;
      if (visibility.categories[f.properties.category]) {
        visibleSituationsTotal++;
      }
    }

    let bridgesCount = 0;
    let bridgesOpenCount = 0;
    let bridgesClosedCount = 0;
    let gm1708Bridges = 0;
    for (const f of bridges.features) {
      if (f.properties.in_gm1708) gm1708Bridges++;
      if (!inScope(f)) continue;
      if (f.properties.state === 'active') bridgesOpenCount++;
      if (f.properties.state === 'closed') bridgesClosedCount++;
      const okState =
        f.properties.state === 'active' ||
        (f.properties.state === 'upcoming' && visibility.showUpcomingBridges) ||
        (f.properties.state === 'closed' && visibility.showClosedBridges);
      if (okState) bridgesCount++;
    }

    let delayedTraveltimesCount = 0;
    let gm1708Delayed = 0;
    for (const f of traveltimes.features) {
      if (!f.properties.delayed) continue;
      if (f.properties.in_gm1708) gm1708Delayed++;
      if (inScope(f)) delayedTraveltimesCount++;
    }

    let dripsCount = 0;
    let gm1708Drips = 0;
    for (const f of drips.features) {
      const okDrip = visibility.showBlankDrips || f.properties.has_display;
      if (!okDrip) continue;
      if (f.properties.in_gm1708) gm1708Drips++;
      if (inScope(f)) dripsCount++;
    }

    const speedsCount = speedsLoaded
      ? speeds.features.filter(inScope).length
      : status?.layers.speeds.ready
      ? scope === 'gm1708'
        ? status.layers.speeds.count_gm1708
        : status.layers.speeds.count
      : null;

    const coverageCount = coverageLoaded
      ? coverage.features.filter(inScope).length
      : status?.layers.coverage?.ready
      ? scope === 'gm1708'
        ? status.layers.coverage.count_gm1708
        : status.layers.coverage.count
      : null;

    const coverageMeta = status?.layers.coverage?.meta || {};
    const coverageRoutesCount =
      scope === 'gm1708'
        ? coverageMeta.traveltime_routes_gm1708 ?? null
        : coverageMeta.traveltime_routes_total ?? null;
    const coverageSensorsCount =
      scope === 'gm1708'
        ? coverageMeta.speed_sensors_gm1708 ?? null
        : coverageMeta.speed_sensors_total ?? null;

    return {
      catCounts,
      visibleSituationsTotal,
      bridgesCount,
      bridgesOpenCount,
      bridgesClosedCount,
      delayedTraveltimesCount,
      dripsCount,
      speedsCount,
      coverageCount,
      coverageRoutesCount,
      coverageSensorsCount,
      gm1708Situations,
      gm1708Bridges,
      gm1708Delayed,
      gm1708Drips,
      gm1708Speeds: status?.layers.speeds.count_gm1708 ?? 0,
    };
  }, [
    scope,
    situations,
    bridges,
    traveltimes,
    drips,
    speeds,
    coverage,
    speedsLoaded,
    coverageLoaded,
    status,
    visibility,
  ]);

  const pubTime =
    status?.layers.situations.meta?.publication_time ||
    status?.layers.traveltimes.meta?.publication_time ||
    status?.layers.drips.meta?.publication_time ||
    status?.layers.situations.updated;

  const activeErrors = status ? Object.entries(status.errors || {}) : [];

  if (!isOpen) return null;

  const toggleCategory = (cat: SituationCategory) => {
    onChangeVisibility({
      ...visibility,
      categories: {
        ...visibility.categories,
        [cat]: !visibility.categories[cat],
      },
    });
  };

  return (
    <aside className="fixed inset-y-0 left-0 top-12 md:static w-[308px] sm:w-[324px] h-[calc(100vh-3rem)] md:h-full z-30 bg-[var(--bg-card)] border-r border-[var(--border-subtle)] flex flex-col text-[var(--text-main)] shrink-0 tabular-nums shadow-2xl md:shadow-none">
      {/* Paneelheader — waarisdetreinmap structuur in OSL huisstijl */}
      <div className="px-4 py-3 bg-[var(--bg-elevated)] border-b border-[var(--border-subtle)] flex items-start justify-between gap-2 shrink-0">
        <div className="min-w-0">
          <h1 className="text-sm font-bold tracking-tight text-[var(--text-main)]">
            Actuele NDW-wegdata
          </h1>
          <p className="text-[11px] text-[var(--text-muted)] mt-0.5 leading-snug">
            Open data van{' '}
            <a
              href="https://opendata.ndw.nu/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--status-blue)] hover:underline"
            >
              NDW
            </a>{' '}
            (DATEX II v3). Alleen wat nú geldt.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-[4px] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-card-hover)] transition-colors cursor-pointer md:hidden"
          aria-label="Sluit kaartlagen"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Steenwijkerland GM1708 focus-balk & scope schakelaar */}
      <div className="px-4 py-2.5 bg-[var(--bg-main)] border-b border-[var(--border-subtle)] space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-[var(--status-blue)]">
            Steenwijkerland (GM1708)
          </span>
          <div className="flex items-center bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-[4px] p-0.5 text-[10px] font-semibold">
            <button
              type="button"
              onClick={() => onChangeScope('gm1708')}
              className={`px-2 py-0.5 rounded-[3px] transition-colors cursor-pointer ${
                scope === 'gm1708'
                  ? 'bg-[var(--accent-gold)] text-[#060e0a]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
              }`}
            >
              GM1708
            </button>
            <button
              type="button"
              onClick={() => onChangeScope('all')}
              disabled={isHistoryMode}
              title={
                isHistoryMode
                  ? 'Historie is exclusief voor Steenwijkerland (GM1708)'
                  : isOslAuthenticated
                  ? 'Toon verkeersdata van heel Nederland'
                  : 'OSL SSO-login vereist voor Heel NL — klik om in te loggen'
              }
              className={`px-2 py-0.5 rounded-[3px] transition-colors inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                scope === 'all' && !isHistoryMode
                  ? 'bg-[var(--bg-elevated)] text-[var(--accent-gold-bright)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
              }`}
            >
              {!isOslAuthenticated && <Lock className="w-2.5 h-2.5 text-[var(--accent-gold)]" />}
              <span>Heel NL</span>
            </button>
          </div>
        </div>

        {/* Unboxed tabular summary van GM1708 (klikbaar om direct te tonen & centreren) */}
        <div className="grid grid-cols-4 gap-1 text-[11px] pt-0.5">
          <button
            type="button"
            onClick={() => {
              if (!visibility.situations) onChangeVisibility({ ...visibility, situations: true });
              onFocusGm1708();
            }}
            className="text-left px-1 py-0.5 rounded-[3px] hover:bg-[var(--bg-card-hover)] transition-colors cursor-pointer"
            title="Toon situaties in Steenwijkerland (GM1708)"
          >
            <div className="font-mono font-bold text-[var(--text-main)]">
              {fmtCount(counts.gm1708Situations)}
            </div>
            <div className="text-[10px] text-[var(--text-dim)]">Situaties</div>
          </button>
          <button
            type="button"
            onClick={() => {
              if (!visibility.bridges) onChangeVisibility({ ...visibility, bridges: true });
              onFocusGm1708();
            }}
            className="text-left px-1 py-0.5 rounded-[3px] hover:bg-[var(--bg-card-hover)] transition-colors cursor-pointer"
            title="Toon brugopeningen in Steenwijkerland (GM1708)"
          >
            <div className="font-mono font-bold text-[var(--status-blue)]">
              {fmtCount(counts.gm1708Bridges)}
            </div>
            <div className="text-[10px] text-[var(--text-dim)]">Bruggen</div>
          </button>
          <button
            type="button"
            onClick={() => {
              if (!visibility.traveltimes) onChangeVisibility({ ...visibility, traveltimes: true });
              onFocusGm1708();
            }}
            className="text-left px-1 py-0.5 rounded-[3px] hover:bg-[var(--bg-card-hover)] transition-colors cursor-pointer"
            title="Toon vertragingen in Steenwijkerland (GM1708)"
          >
            <div className="font-mono font-bold text-[var(--accent-gold-bright)]">
              {fmtCount(counts.gm1708Delayed)}
            </div>
            <div className="text-[10px] text-[var(--text-dim)]">Vertraging</div>
          </button>
          <button
            type="button"
            onClick={() => {
              if (!visibility.speeds) onChangeVisibility({ ...visibility, speeds: true });
              onFocusGm1708();
            }}
            className="text-left px-1 py-0.5 rounded-[3px] hover:bg-[var(--bg-card-hover)] transition-colors cursor-pointer"
            title="Toon snelheids- en intensiteitsmeetpunten in Steenwijkerland (GM1708)"
          >
            <div className="font-mono font-bold text-[var(--status-emerald)]">
              {fmtCount(counts.gm1708Speeds)}
            </div>
            <div className="text-[10px] text-[var(--text-dim)]">Meetptn</div>
          </button>
        </div>
      </div>

      {/* Kaartlagen lijst — exacte structuur van waarisdetreinmap.nl */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3">
        {activeErrors.length > 0 && (
          <div className="px-2.5 py-2 rounded-[4px] bg-[var(--status-crimson)]/10 border border-[var(--status-crimson)]/35 text-[11px] text-[var(--text-main)] flex items-start gap-2">
            <AlertTriangle className="w-3.5 h-3.5 text-[var(--status-crimson)] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="font-semibold text-[var(--status-crimson)]">
                NDW-feed melding
              </div>
              <div className="text-[10px] text-[var(--text-muted)] truncate">
                {activeErrors[0][0]}: {activeErrors[0][1]}
              </div>
            </div>
          </div>
        )}

        {/* 1. SITUATIES + 9 CATEGORIEËN */}
        <section className="space-y-1">
          <label className="flex items-center gap-2 py-1 px-1.5 rounded-[4px] hover:bg-[var(--bg-card-hover)] cursor-pointer transition-colors">
            <input
              type="checkbox"
              checked={visibility.situations}
              onChange={(e) =>
                onChangeVisibility({ ...visibility, situations: e.target.checked })
              }
              className="accent-[#f59e0b] w-3.5 h-3.5 cursor-pointer shrink-0"
            />
            <span className="text-xs font-bold text-[var(--text-main)] flex-1">
              Situaties
            </span>
            <span className="font-mono text-[11px] text-[var(--accent-gold-bright)] font-semibold">
              {status?.layers.situations.ready ? fmtCount(counts.visibleSituationsTotal) : '…'}
            </span>
          </label>

          <div
            className={`pl-5 space-y-0.5 transition-opacity ${
              visibility.situations ? 'opacity-100' : 'opacity-45 pointer-events-none'
            }`}
          >
            {SITUATION_CATEGORIES.map((cat) => {
              const cnt = counts.catCounts[cat.id] || 0;
              const checked = visibility.categories[cat.id];
              return (
                <label
                  key={cat.id}
                  className={`flex items-center gap-2 py-0.5 px-1.5 rounded-[4px] hover:bg-[var(--bg-card-hover)] cursor-pointer transition-colors text-xs ${
                    cnt === 0 ? 'text-[var(--text-dim)]' : 'text-[var(--text-main)]'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleCategory(cat.id)}
                    className="accent-[#f59e0b] w-3 h-3 cursor-pointer shrink-0"
                  />
                  {cat.swatch === 'dot' ? (
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0 border border-[#060e0a]"
                      style={{ backgroundColor: cat.color }}
                    />
                  ) : (
                    <span
                      className="w-3.5 h-1 rounded-[1px] shrink-0"
                      style={{ backgroundColor: cat.color }}
                    />
                  )}
                  <span className="flex-1 truncate text-[11.5px]">{cat.label}</span>
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    {status?.layers.situations.ready ? fmtCount(cnt) : '…'}
                  </span>
                </label>
              );
            })}
          </div>
        </section>

        <div className="border-t border-[var(--border-subtle)]/80" />

        {/* 2. BEWEEGBARE BRUGGEN (OPEN & DICHT) */}
        <section className="space-y-1">
          <label className="flex items-center gap-2 py-1 px-1.5 rounded-[4px] hover:bg-[var(--bg-card-hover)] cursor-pointer transition-colors">
            <input
              type="checkbox"
              checked={visibility.bridges}
              onChange={(e) =>
                onChangeVisibility({ ...visibility, bridges: e.target.checked })
              }
              className="accent-[#f59e0b] w-3.5 h-3.5 cursor-pointer shrink-0"
            />
            <span
              className="w-2.5 h-2.5 rounded-full shrink-0 border border-[#060e0a]"
              style={{ backgroundColor: 'var(--brug)' }}
            />
            <span className="text-xs font-bold text-[var(--text-main)] flex-1">
              Beweegbare bruggen
            </span>
            <span className="font-mono text-[11px] text-[var(--status-blue)] font-semibold">
              {status?.layers.bridges.ready ? fmtCount(counts.bridgesCount) : '…'}
            </span>
          </label>

          {/* Compacte legenda: open (weg dicht), gepland, dicht (weg vrij) */}
          <div className="pl-7 pr-1.5 flex items-center gap-2.5 text-[10px] text-[var(--text-muted)] flex-wrap">
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#38bdf8] shrink-0" />
              <span>Open ({counts.bridgesOpenCount})</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#fbbf24] shrink-0" />
              <span>Gepland</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#0d2118] border-[1.5px] border-[#10b981] shrink-0" />
              <span>Dicht ({counts.bridgesClosedCount})</span>
            </span>
          </div>

          <label className="flex items-center gap-2 pl-7 pr-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-main)] cursor-pointer">
            <input
              type="checkbox"
              checked={visibility.showClosedBridges}
              onChange={(e) =>
                onChangeVisibility({ ...visibility, showClosedBridges: e.target.checked })
              }
              className="accent-[#10b981] w-3 h-3 cursor-pointer shrink-0"
            />
            <span>ook dichte bruggen (weg vrij)</span>
          </label>
          <label className="flex items-center gap-2 pl-7 pr-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-main)] cursor-pointer">
            <input
              type="checkbox"
              checked={visibility.showUpcomingBridges}
              onChange={(e) =>
                onChangeVisibility({ ...visibility, showUpcomingBridges: e.target.checked })
              }
              className="accent-[#38bdf8] w-3 h-3 cursor-pointer shrink-0"
            />
            <span>ook geplande openingen (&lt;3 uur)</span>
          </label>
        </section>

        <div className="border-t border-[var(--border-subtle)]/80" />

        {/* 3. VERTRAGING (REISTIJDEN) */}
        <section className="space-y-1.5">
          <label className="flex items-center gap-2 py-1 px-1.5 rounded-[4px] hover:bg-[var(--bg-card-hover)] cursor-pointer transition-colors">
            <input
              type="checkbox"
              checked={visibility.traveltimes}
              onChange={(e) =>
                onChangeVisibility({ ...visibility, traveltimes: e.target.checked })
              }
              className="accent-[#f59e0b] w-3.5 h-3.5 cursor-pointer shrink-0"
            />
            <span
              className="w-3.5 h-1 rounded-[1px] shrink-0"
              style={{ backgroundColor: '#e34a33' }}
            />
            <span className="text-xs font-bold text-[var(--text-main)] flex-1">
              Vertraging (reistijden)
            </span>
            <span className="font-mono text-[11px] text-[#fdae61] font-semibold">
              {status?.layers.traveltimes.ready ? fmtCount(counts.delayedTraveltimesCount) : '…'}
            </span>
          </label>

          {/* Exacte legenda-ramp van waarisdetreinmap */}
          <div className="pl-7 pr-1.5 flex items-center gap-1 text-[10px] font-mono">
            <span className="px-1.5 py-0.5 rounded-[2px] bg-[#fdae61] text-[#060e0a] font-bold">
              ≥1,5×
            </span>
            <span className="px-1.5 py-0.5 rounded-[2px] bg-[#e34a33] text-white font-bold">
              ≥2×
            </span>
            <span className="px-1.5 py-0.5 rounded-[2px] bg-[#7f0000] text-white font-bold">
              ≥3×
            </span>
            <span className="text-[var(--text-dim)] font-sans ml-1">t.o.v. normaal</span>
          </div>
        </section>

        <div className="border-t border-[var(--border-subtle)]/80" />

        {/* 4. SNELHEDEN (MEETPUNTEN) */}
        <section className="space-y-1.5">
          <label className="flex items-center gap-2 py-1 px-1.5 rounded-[4px] hover:bg-[var(--bg-card-hover)] cursor-pointer transition-colors">
            <input
              type="checkbox"
              checked={visibility.speeds}
              onChange={(e) =>
                onChangeVisibility({ ...visibility, speeds: e.target.checked })
              }
              className="accent-[#f59e0b] w-3.5 h-3.5 cursor-pointer shrink-0"
            />
            <span
              className="w-2.5 h-2.5 rounded-full shrink-0 border border-[#060e0a]"
              style={{ backgroundColor: '#1a9850' }}
            />
            <span className="text-xs font-bold text-[var(--text-main)] flex-1">
              Snelheden (meetpunten)
            </span>
            <span className="font-mono text-[11px] text-[var(--status-emerald)] font-semibold">
              {counts.speedsCount !== null ? fmtCount(counts.speedsCount) : '…'}
            </span>
          </label>

          {/* Exacte snelheids-ramp van waarisdetreinmap */}
          <div className="pl-7 pr-1.5 flex items-center gap-0.5 text-[10px] font-mono flex-wrap">
            <span className="px-1.5 py-0.5 rounded-[2px] bg-[#d73027] text-white font-bold">
              &lt;30
            </span>
            <span className="px-1.5 py-0.5 rounded-[2px] bg-[#fc8d59] text-[#060e0a] font-bold">
              &lt;50
            </span>
            <span className="px-1.5 py-0.5 rounded-[2px] bg-[#fee08b] text-[#060e0a] font-bold">
              &lt;70
            </span>
            <span className="px-1.5 py-0.5 rounded-[2px] bg-[#91cf60] text-[#060e0a] font-bold">
              &lt;90
            </span>
            <span className="px-1.5 py-0.5 rounded-[2px] bg-[#1a9850] text-white font-bold">
              90+
            </span>
            <span className="text-[var(--text-dim)] font-sans ml-1">km/u</span>
          </div>
        </section>

        <div className="border-t border-[var(--border-subtle)]/80" />

        {/* 5. DRIP'S MET TEKST */}
        <section className="space-y-1">
          <label className="flex items-center gap-2 py-1 px-1.5 rounded-[4px] hover:bg-[var(--bg-card-hover)] cursor-pointer transition-colors">
            <input
              type="checkbox"
              checked={visibility.drips}
              onChange={(e) =>
                onChangeVisibility({ ...visibility, drips: e.target.checked })
              }
              className="accent-[#f59e0b] w-3.5 h-3.5 cursor-pointer shrink-0"
            />
            <span className="w-2.5 h-2.5 rounded-[2px] bg-[#0b1a13] border border-[#f59e0b] shrink-0" />
            <span className="text-xs font-bold text-[var(--text-main)] flex-1">
              DRIP&apos;s met tekst / beeld
            </span>
            <span className="font-mono text-[11px] text-[var(--accent-gold-bright)] font-semibold">
              {status?.layers.drips.ready ? fmtCount(counts.dripsCount) : '…'}
            </span>
          </label>
          <label className="flex items-center gap-2 pl-7 pr-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-main)] cursor-pointer">
            <input
              type="checkbox"
              checked={visibility.showBlankDrips}
              onChange={(e) =>
                onChangeVisibility({ ...visibility, showBlankDrips: e.target.checked })
              }
              className="accent-[#f59e0b] w-3 h-3 cursor-pointer shrink-0"
            />
            <span>ook lege/uitgeschakelde DRIP&apos;s</span>
          </label>
        </section>

        <div className="border-t border-[var(--border-subtle)]/80" />

        {/* 6. GEMETEN WEGEN (MEETDEKKING — LOSSE KAARTLAAG, STANDAARD UIT) */}
        <section className="space-y-1">
          <label className="flex items-center gap-2 py-1 px-1.5 rounded-[4px] hover:bg-[var(--bg-card-hover)] cursor-pointer transition-colors">
            <input
              type="checkbox"
              checked={visibility.coverage}
              onChange={(e) =>
                onChangeVisibility({ ...visibility, coverage: e.target.checked })
              }
              className="accent-[#2dd4bf] w-3.5 h-3.5 cursor-pointer shrink-0"
            />
            <span
              className="w-3.5 h-1 rounded-[1px] shrink-0"
              style={{ backgroundColor: '#2dd4bf' }}
            />
            <span className="text-xs font-bold text-[var(--text-main)] flex-1">
              Gemeten wegen (meetdekking)
            </span>
            <span className="font-mono text-[11px] text-[#2dd4bf] font-semibold">
              {counts.coverageCount !== null ? fmtCount(counts.coverageCount) : '…'}
            </span>
          </label>
          <div className="pl-7 pr-1.5 space-y-0.5 text-[10.5px] text-[var(--text-dim)] leading-snug">
            <p>Toont alle gemeten NDW-trajecten en meetpunten, ook zonder afwijking.</p>
            {counts.coverageRoutesCount !== null && counts.coverageSensorsCount !== null && (
              <div className="font-mono text-[10px] text-[var(--text-muted)]">
                {fmtCount(counts.coverageRoutesCount)} trajecten · {fmtCount(counts.coverageSensorsCount)} meetpunten
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Paneelvoet — analoog aan waarisdetreinmap footer + GM1708 logging & export */}
      <div className="px-4 py-2.5 bg-[var(--bg-main)] border-t border-[var(--border-subtle)] text-[11px] shrink-0 space-y-2">
        {(onOpenTimeline || onOpenStatsModal) && (
          <div className="grid grid-cols-2 gap-1.5">
            {onOpenTimeline && (
              <button
                type="button"
                onClick={onOpenTimeline}
                className="px-2 py-1.5 rounded-[4px] bg-[var(--bg-card)] hover:bg-[var(--bg-card-hover)] border border-[var(--border-subtle)] hover:border-[var(--border-focus)] text-[var(--text-main)] text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Clock className="w-3.5 h-3.5 text-[var(--accent-gold)]" />
                <span>Tijdlijn</span>
              </button>
            )}
            {onOpenStatsModal && (
              <button
                type="button"
                onClick={onOpenStatsModal}
                className="px-2 py-1.5 rounded-[4px] bg-[var(--bg-card)] hover:bg-[var(--bg-card-hover)] border border-[var(--border-focus)] text-[var(--accent-gold-bright)] text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>Export &amp; Logs</span>
              </button>
            )}
          </div>
        )}
        <div className="space-y-0.5">
          <div className="flex items-center justify-between">
            <span className="font-mono font-semibold text-[var(--text-main)]">
              NDW-publicatie {formatPubTime(pubTime)}
            </span>
            <button
              type="button"
              onClick={onOpenStatusModal}
              className="text-[var(--accent-gold)] hover:text-[var(--accent-gold-bright)] hover:underline font-semibold cursor-pointer inline-flex items-center gap-1"
            >
              <span>status</span>
              <ExternalLink className="w-3 h-3" />
            </button>
          </div>
          <div className="text-[10px] text-[var(--text-dim)] flex items-center justify-between gap-2">
            <span>GM1708 logging actief (alleen polygoon)</span>
            <span className="font-mono text-[var(--status-emerald)]">
              {loggedSnapshotsCount} logs
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
};
