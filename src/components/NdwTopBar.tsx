import React, { useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Clock,
  Code2,
  Compass,
  ExternalLink,
  Layers,
  Lock,
  LogOut,
  Radio,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { UseOslAuthReturn } from '../hooks/useOslAuth';
import {
  NdwBridgeProperties,
  NdwDripProperties,
  NdwGeoJsonCollection,
  NdwScope,
  NdwSituationProperties,
  NdwSpeedProperties,
  NdwStatusResponse,
  NdwTravelTimeProperties,
  NdwViewMode,
  SITUATION_CATEGORY_MAP,
  SelectedNdwItem,
} from '../types/ndw';

interface NdwTopBarProps {
  scope: NdwScope;
  onChangeScope: (scope: NdwScope) => void;
  viewMode: NdwViewMode;
  onChangeViewMode: (mode: NdwViewMode) => void;
  isPanelOpen: boolean;
  onTogglePanel: () => void;
  onFocusGm1708: () => void;
  onOpenStatusModal: () => void;
  onOpenStatsModal: () => void;
  onOpenEmbedModal?: () => void;
  onManualRefresh: () => void;
  isSyncing: boolean;
  status: NdwStatusResponse | null;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  situations: NdwGeoJsonCollection<NdwSituationProperties>;
  bridges: NdwGeoJsonCollection<NdwBridgeProperties>;
  drips: NdwGeoJsonCollection<NdwDripProperties>;
  traveltimes: NdwGeoJsonCollection<NdwTravelTimeProperties>;
  speeds: NdwGeoJsonCollection<NdwSpeedProperties>;
  onSelectSearchItem: (item: SelectedNdwItem) => void;
  oslAuth: UseOslAuthReturn;
  isEmbed?: boolean;
}

interface SearchHit {
  key: string;
  label: string;
  sublabel: string;
  accentColor: string;
  inGm1708: boolean;
  item: SelectedNdwItem;
}

function getFeatureCenter(
  geom: { type: 'Point'; coordinates: [number, number] } | { type: 'LineString'; coordinates: Array<[number, number]> }
): [number, number] {
  if (geom.type === 'Point') return geom.coordinates;
  const coords = geom.coordinates;
  return coords[Math.floor(coords.length / 2)] || coords[0];
}

function formatPubClock(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('nl-NL', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Amsterdam',
  });
}

export const NdwTopBar: React.FC<NdwTopBarProps> = ({
  scope,
  onChangeScope,
  viewMode,
  onChangeViewMode,
  isPanelOpen,
  onTogglePanel,
  onFocusGm1708,
  onOpenStatusModal,
  onOpenStatsModal,
  onOpenEmbedModal,
  onManualRefresh,
  isSyncing,
  status,
  searchQuery,
  onSearchChange,
  situations,
  bridges,
  drips,
  traveltimes,
  speeds,
  onSelectSearchItem,
  oslAuth,
  isEmbed = false,
}) => {
  const [isSearchOpen, setIsSearchOpen] = useState(false);

  const pubTimeText = useMemo(() => {
    const pub =
      status?.layers.situations.meta?.publication_time ||
      status?.layers.traveltimes.meta?.publication_time ||
      status?.layers.drips.meta?.publication_time ||
      status?.layers.situations.updated;
    return formatPubClock(pub);
  }, [status]);

  const searchHits = useMemo<SearchHit[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q.length < 2) return [];

    const hits: SearchHit[] = [];

    for (const f of situations.features) {
      if (scope === 'gm1708' && !f.properties.in_gm1708) continue;
      const hay = `${f.properties.road} ${f.properties.title} ${f.properties.description} ${f.properties.source}`.toLowerCase();
      if (hay.includes(q)) {
        const meta = SITUATION_CATEGORY_MAP[f.properties.category];
        hits.push({
          key: `sit-${f.properties.id}`,
          label: f.properties.title,
          sublabel: `${meta.label} · ${f.properties.description}`,
          accentColor: meta.color,
          inGm1708: f.properties.in_gm1708,
          item: { properties: f.properties, lngLat: getFeatureCenter(f.geometry) },
        });
      }
      if (hits.length >= 24) break;
    }

    for (const f of bridges.features) {
      if (scope === 'gm1708' && !f.properties.in_gm1708) continue;
      const hay = `${f.properties.title} ${f.properties.road} ${f.properties.authority} ${f.properties.ris_code} brug`.toLowerCase();
      if (hay.includes(q)) {
        const stateText =
          f.properties.state === 'active'
            ? 'Brug open · weg dicht'
            : f.properties.state === 'upcoming'
            ? 'Opening gepland (<3u)'
            : 'Brug dicht · weg vrij';
        const stat24 = f.properties.ndw_connected
          ? ` · 24u: ${f.properties.stats.h24.count}×`
          : '';
        hits.push({
          key: `br-${f.properties.id}`,
          label: f.properties.title,
          sublabel: `${stateText}${stat24}${f.properties.authority ? ` · ${f.properties.authority}` : ''}`,
          accentColor:
            f.properties.state === 'active'
              ? '#38bdf8'
              : f.properties.state === 'upcoming'
              ? '#fbbf24'
              : '#10b981',
          inGm1708: f.properties.in_gm1708,
          item: { properties: f.properties, lngLat: f.geometry.coordinates as [number, number] },
        });
      }
    }

    for (const f of drips.features) {
      if (scope === 'gm1708' && !f.properties.in_gm1708) continue;
      const hay = `${f.properties.name} ${f.properties.id} ${f.properties.text_preview} drip`.toLowerCase();
      if (hay.includes(q)) {
        hits.push({
          key: `dr-${f.properties.id}`,
          label: f.properties.name,
          sublabel: f.properties.has_text
            ? `DRIP: ${f.properties.text_preview}`
            : f.properties.has_image
            ? 'DRIP: actief grafisch paneel'
            : 'DRIP (geen actieve weergave)',
          accentColor: '#f59e0b',
          inGm1708: f.properties.in_gm1708,
          item: { properties: f.properties, lngLat: f.geometry.coordinates as [number, number] },
        });
      }
    }

    for (const f of traveltimes.features) {
      if (scope === 'gm1708' && !f.properties.in_gm1708) continue;
      if (!f.properties.delayed && !f.properties.in_gm1708) continue;
      const hay = `${f.properties.name} ${f.properties.id}`.toLowerCase();
      if (hay.includes(q)) {
        hits.push({
          key: `tt-${f.properties.id}`,
          label: f.properties.name.replace(/_/g, ' '),
          sublabel: `Reistijd ${f.properties.ratio.toFixed(1).replace('.', ',')}× normaal`,
          accentColor: f.properties.ratio >= 2 ? '#e34a33' : '#fdae61',
          inGm1708: f.properties.in_gm1708,
          item: { properties: f.properties, lngLat: getFeatureCenter(f.geometry) },
        });
      }
      if (hits.length >= 40) break;
    }

    for (const f of speeds.features) {
      if (scope === 'gm1708' && !f.properties.in_gm1708) continue;
      const hay = `${f.properties.name} ${f.properties.id}`.toLowerCase();
      if (hay.includes(q)) {
        const spTxt =
          f.properties.speed_kmh !== null ? `${f.properties.speed_kmh} km/u` : 'Geen passage';
        hits.push({
          key: `sp-${f.properties.id}`,
          label: f.properties.name,
          sublabel: `${spTxt}${f.properties.flow_vph !== null ? ` · ${f.properties.flow_vph} vtg/u` : ''}`,
          accentColor: '#10b981',
          inGm1708: f.properties.in_gm1708,
          item: { properties: f.properties, lngLat: f.geometry.coordinates as [number, number] },
        });
      }
      if (hits.length >= 48) break;
    }

    // Prioritize GM1708 matches first
    hits.sort((a, b) => Number(b.inGm1708) - Number(a.inGm1708));
    return hits.slice(0, 10);
  }, [searchQuery, scope, situations, bridges, drips, traveltimes, speeds]);

  return (
    <header className="h-12 px-3 md:px-4 bg-[var(--bg-card)] border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 z-30 shrink-0 select-none">
      {/* Zone 1: Brand & OSL Dataproduct */}
      <div className="flex items-center gap-2.5 min-w-0 shrink-0">
        <button
          type="button"
          onClick={onTogglePanel}
          className={`p-1.5 rounded-[4px] border transition-colors cursor-pointer shrink-0 ${
            isPanelOpen
              ? 'bg-[var(--accent-gold)] text-[#060e0a] border-[var(--accent-gold-bright)]'
              : 'bg-[var(--bg-main)] text-[var(--text-muted)] hover:text-[var(--text-main)] border-[var(--border-subtle)] hover:border-[var(--border-focus)]'
          }`}
          title={isPanelOpen ? 'Verberg kaartlagenpaneel' : 'Toon kaartlagenpaneel'}
          aria-label="Wissel kaartlagenpaneel"
        >
          <Layers className="w-4 h-4" />
        </button>

        <a
          href="/"
          target={isEmbed ? '_blank' : undefined}
          rel={isEmbed ? 'noopener noreferrer' : undefined}
          className="flex items-center gap-2.5 text-[var(--text-main)] min-w-0"
        >
          <img
            src="/logo-osl.webp"
            alt="Onafhankelijk Steenwijkerland"
            className="h-8 w-8 rounded-[4px] bg-[#f5f6f4] p-0.5 object-contain border border-[var(--border-subtle)] shrink-0"
          />
          <div className="flex flex-col leading-tight min-w-0">
            <div className="flex items-baseline gap-1.5">
              <span className="text-xs sm:text-sm font-bold tracking-tight text-[var(--text-main)] whitespace-nowrap">
                Verkeersintensiteit Steenwijkerland
              </span>
              <span className="text-[11px] font-mono font-semibold text-[var(--accent-gold)] hidden sm:inline whitespace-nowrap">
                GM1708
              </span>
            </div>
            <span className="text-[11px] text-[var(--text-muted)] hidden lg:inline truncate">
              Actuele NDW-wegdata (DATEX II v3) · Onafhankelijk Steenwijkerland
            </span>
          </div>
        </a>
      </div>

      {/* Zone 2: Zoekbalk & Gebiedsfilter */}
      <div className="flex items-center gap-2 min-w-0">
        <div className="relative hidden sm:block">
          <div className="flex items-center bg-[var(--bg-main)] border border-[var(--border-subtle)] focus-within:border-[var(--border-focus)] rounded-[4px] px-2.5 py-1.5 w-44 md:w-64 transition-colors">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] mr-1.5 shrink-0" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                onSearchChange(e.target.value);
                setIsSearchOpen(true);
              }}
              onFocus={() => setIsSearchOpen(true)}
              onBlur={() => setTimeout(() => setIsSearchOpen(false), 180)}
              placeholder="Zoek weg (A32, N331), DRIP, brug..."
              className="bg-transparent text-xs text-[var(--text-main)] placeholder:text-[var(--text-dim)] focus:outline-none w-full"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                className="text-[var(--text-dim)] hover:text-[var(--text-main)] cursor-pointer ml-1"
                aria-label="Wis zoekopdracht"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {isSearchOpen && searchQuery.trim().length >= 2 && (
            <div className="absolute top-full left-0 right-0 mt-1 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-[5px] shadow-2xl py-1 z-50 max-h-72 overflow-y-auto">
              {searchHits.length === 0 ? (
                <div className="px-3 py-2.5 text-xs text-[var(--text-dim)]">
                  Geen resultaten voor &ldquo;{searchQuery.trim()}&rdquo;
                </div>
              ) : (
                searchHits.map((hit) => (
                  <button
                    key={hit.key}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onSelectSearchItem(hit.item);
                      setIsSearchOpen(false);
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-[var(--bg-card-hover)] transition-colors border-b border-[var(--border-subtle)]/70 last:border-b-0 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: hit.accentColor }}
                        />
                        <span className="text-xs font-semibold text-[var(--text-main)] truncate">
                          {hit.label}
                        </span>
                      </span>
                      {hit.inGm1708 && (
                        <span className="text-[10px] font-mono font-semibold text-[var(--status-blue)] shrink-0">
                          GM1708
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] truncate mt-0.5 pl-4">
                      {hit.sublabel}
                    </div>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* Live / Tijdlijn mode toggle */}
        <div
          className="flex items-center bg-[var(--bg-main)] border border-[var(--border-subtle)] rounded-[4px] p-0.5 text-[11px] font-semibold shrink-0"
          role="group"
          aria-label="Weergavemodus"
        >
          <button
            type="button"
            onClick={() => onChangeViewMode('live')}
            className={`px-2 py-1 rounded-[3px] transition-colors whitespace-nowrap inline-flex items-center gap-1 cursor-pointer ${
              viewMode === 'live'
                ? 'bg-[var(--status-emerald)]/20 text-[var(--status-emerald)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
            }`}
          >
            <Radio className="w-3 h-3" />
            <span>Live</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeViewMode('history')}
            className={`px-2 py-1 rounded-[3px] transition-colors whitespace-nowrap inline-flex items-center gap-1 cursor-pointer ${
              viewMode === 'history'
                ? 'bg-[var(--accent-gold)] text-[#060e0a]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
            }`}
          >
            <Clock className="w-3 h-3" />
            <span>Tijdlijn</span>
          </button>
        </div>

        {/* Scope segmented toggle */}
        <div
          className="hidden lg:flex items-center bg-[var(--bg-main)] border border-[var(--border-subtle)] rounded-[4px] p-0.5 text-[11px] font-semibold shrink-0"
          role="group"
          aria-label="Geografisch bereik"
        >
          <button
            type="button"
            onClick={() => onChangeScope('gm1708')}
            className={`px-2.5 py-1 rounded-[3px] transition-colors whitespace-nowrap cursor-pointer ${
              scope === 'gm1708'
                ? 'bg-[var(--accent-gold)] text-[#060e0a]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
            }`}
          >
            Alleen GM1708
          </button>
          <button
            type="button"
            onClick={() => onChangeScope('all')}
            disabled={viewMode === 'history' || oslAuth.isAuthenticating}
            title={
              viewMode === 'history'
                ? 'Historie & logging zijn exclusief voor Steenwijkerland (GM1708)'
                : oslAuth.isAuthenticated
                ? 'Toon verkeersdata van heel Nederland'
                : 'OSL SSO-login vereist om Heel NL weer te geven — klik om in te loggen'
            }
            className={`px-2.5 py-1 rounded-[3px] transition-colors whitespace-nowrap inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              scope === 'all' && viewMode === 'live'
                ? 'bg-[var(--bg-elevated)] text-[var(--accent-gold-bright)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
            }`}
          >
            {!oslAuth.isAuthenticated && <Lock className="w-3 h-3 text-[var(--accent-gold)]" />}
            <span>Heel NL</span>
          </button>
        </div>
      </div>

      {/* Zone 3: Acties */}
      <div className="flex items-center gap-1.5 shrink-0">
        {oslAuth.isAuthenticated ? (
          <div className="hidden xl:flex items-center gap-1 bg-[var(--bg-main)] border border-[var(--status-emerald)]/40 rounded-[4px] px-2 py-1 text-[11px]">
            <ShieldCheck className="w-3.5 h-3.5 text-[var(--status-emerald)] shrink-0" />
            <span className="text-[var(--text-main)] font-semibold max-w-[110px] truncate">
              {oslAuth.user?.name || oslAuth.user?.username || oslAuth.user?.email || 'OSL Lid'}
            </span>
            <button
              type="button"
              onClick={() => oslAuth.logout()}
              className="ml-1 text-[var(--text-dim)] hover:text-[var(--status-crimson)] cursor-pointer"
              title="Uitloggen bij OSL SSO"
              aria-label="Uitloggen bij OSL SSO"
            >
              <LogOut className="w-3 h-3" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => oslAuth.startLogin(null)}
            disabled={oslAuth.isAuthenticating}
            className="hidden xl:flex items-center gap-1.5 px-2.5 py-1.5 rounded-[4px] bg-[var(--bg-main)] hover:bg-[var(--bg-card-hover)] text-[var(--status-emerald)] border border-[var(--border-subtle)] hover:border-[var(--status-emerald)]/50 text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
            title="Inloggen met OSL SSO voor Heel NL en CSV/JSON dataset-export"
          >
            <Lock className="w-3 h-3" />
            <span>{oslAuth.isAuthenticating ? 'Inloggen…' : 'OSL SSO'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenStatsModal}
          className="px-2.5 py-1.5 rounded-[4px] bg-[var(--bg-main)] hover:bg-[var(--bg-card-hover)] text-[var(--accent-gold-bright)] border border-[var(--border-focus)] text-[11px] font-bold transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          title="Bekijk GM1708 verkeershistorie, meetpunten-logboek, afwijkingen en CSV/JSON dataset export"
        >
          <BarChart3 className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Stats &amp; Export</span>
        </button>

        <button
          type="button"
          onClick={onFocusGm1708}
          className="p-1.5 xl:px-2.5 xl:py-1.5 rounded-[4px] bg-[var(--bg-main)] hover:bg-[var(--bg-card-hover)] text-[var(--status-blue)] border border-[var(--border-subtle)] hover:border-[var(--border-focus)] text-[11px] font-semibold transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          title="Zoom en centreer op gemeentepolygoon Steenwijkerland (GM1708)"
        >
          <Compass className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">Steenwijkerland</span>
        </button>

        <button
          type="button"
          onClick={onOpenStatusModal}
          className="hidden md:flex items-center gap-1.5 px-2 py-1.5 rounded-[4px] bg-[var(--bg-main)] hover:bg-[var(--bg-card-hover)] text-[var(--text-muted)] hover:text-[var(--text-main)] border border-[var(--border-subtle)] hover:border-[var(--border-focus)] text-[11px] font-mono transition-colors cursor-pointer whitespace-nowrap"
          title="Bekijk actuele NDW-publicatiestatus en bronfeeds"
        >
          <Activity className="w-3.5 h-3.5 text-[var(--status-emerald)]" />
          <span>NDW {pubTimeText}</span>
        </button>

        <button
          type="button"
          onClick={onManualRefresh}
          disabled={isSyncing}
          className="p-1.5 rounded-[4px] bg-[var(--bg-main)] hover:bg-[var(--bg-card-hover)] text-[var(--text-muted)] hover:text-[var(--text-main)] border border-[var(--border-subtle)] hover:border-[var(--border-focus)] transition-colors cursor-pointer"
          title="Ververs actuele NDW-wegdata"
          aria-label="Ververs NDW-wegdata"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin text-[var(--accent-gold)]' : ''}`}
          />
        </button>

        {onOpenEmbedModal && !isEmbed && (
          <button
            type="button"
            onClick={onOpenEmbedModal}
            className="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-[4px] bg-[var(--accent-gold)] hover:bg-[var(--accent-gold-bright)] text-[#060e0a] text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap"
            title="Insluiten als interactief dataproduct"
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>Insluiten</span>
          </button>
        )}

        {isEmbed && (
          <a
            href="/"
            target="_blank"
            rel="noopener noreferrer"
            className="px-2.5 py-1.5 rounded-[4px] bg-[var(--bg-main)] hover:bg-[var(--bg-card-hover)] text-[var(--accent-gold-bright)] border border-[var(--border-subtle)] text-[11px] font-semibold flex items-center gap-1 whitespace-nowrap"
          >
            <ExternalLink className="w-3 h-3" />
            <span>Openen</span>
          </a>
        )}
      </div>
    </header>
  );
};
