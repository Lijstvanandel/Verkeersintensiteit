import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_NDW_VISIBILITY,
  NdwAnomalyEventSummary,
  NdwBridgeProperties,
  NdwGeoJsonCollection,
  NdwLayerVisibility,
  NdwScope,
  NdwSituationProperties,
  NdwSpeedProperties,
  NdwTravelTimeProperties,
  NdwViewMode,
  SelectedNdwItem,
} from './types/ndw';
import { useMunicipalityBoundary } from './hooks/useMunicipalityBoundary';
import { useNdwData } from './hooks/useNdwData';
import { useNdwHistorySync } from './hooks/useNdwHistorySync';
import { useNdwTimelineReplay } from './hooks/useNdwTimelineReplay';
import { useOslAuth } from './hooks/useOslAuth';
import { NdwTopBar } from './components/NdwTopBar';
import { NdwLayerPanel } from './components/NdwLayerPanel';
import { NdwMap } from './components/NdwMap';
import { NdwDetailDrawer } from './components/NdwDetailDrawer';
import { NdwStatusModal } from './components/NdwStatusModal';
import { NdwTimeScrubberBar } from './components/NdwTimeScrubberBar';
import { NdwStatsExportModal } from './components/NdwStatsExportModal';
import { AttributionFooter } from './components/AttributionFooter';
import { EmbedDataproductModal } from './components/EmbedDataproductModal';

const EMPTY_DRIPS = { type: 'FeatureCollection' as const, features: [] };

export default function App() {
  const isEmbed = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return (
      params.get('embed') === 'true' ||
      params.get('widget') === 'true' ||
      window.self !== window.top
    );
  }, []);

  // Standaard op 'Alleen GM1708' — 'Heel NL' is gekoppeld aan OSL SSO
  const [scope, setScope] = useState<NdwScope>('gm1708');
  const [viewMode, setViewMode] = useState<NdwViewMode>('live');
  const [visibility, setVisibility] = useState<NdwLayerVisibility>(DEFAULT_NDW_VISIBILITY);
  const [isPanelOpen, setIsPanelOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return window.innerWidth >= 900 && window.self === window.top;
  });
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedItem, setSelectedItem] = useState<SelectedNdwItem | null>(null);
  const [isDetailDrawerOpen, setIsDetailDrawerOpen] = useState<boolean>(false);
  const [isStatusModalOpen, setIsStatusModalOpen] = useState<boolean>(false);
  const [isStatsModalOpen, setIsStatsModalOpen] = useState<boolean>(false);
  const [isEmbedModalOpen, setIsEmbedModalOpen] = useState<boolean>(false);
  const [focusGm1708Trigger, setFocusGm1708Trigger] = useState<number>(0);
  const [flyToTarget, setFlyToTarget] = useState<{ lngLat: [number, number]; seq: number } | null>(
    null
  );

  const oslAuth = useOslAuth(isEmbed);
  const { boundary, adjacentBoundaries } = useMunicipalityBoundary();

  const handleHeelNlUnauthorized = useCallback(() => {
    oslAuth.invalidateSession();
    setScope('gm1708');
  }, [oslAuth]);

  // Alleen 'all' aanvragen bij de backend als gebruiker via OSL SSO is ingelogd
  const effectiveLiveScope: NdwScope = oslAuth.isAuthenticated ? scope : 'gm1708';

  const ndw = useNdwData(
    visibility.speeds,
    visibility.coverage,
    effectiveLiveScope,
    oslAuth.getValidAccessToken,
    handleHeelNlUnauthorized
  );
  const historySync = useNdwHistorySync();
  const timeline = useNdwTimelineReplay(viewMode === 'history');

  // Automatisch terug naar Alleen GM1708 zodra OSL-sessie wordt uitgelogd of verloopt
  useEffect(() => {
    if (!oslAuth.isAuthenticated && scope === 'all') {
      setScope('gm1708');
    }
  }, [oslAuth.isAuthenticated, scope]);

  // Hervat gevraagde actie direct na succesvolle OSL SSO callback (Heel NL of CSV/JSON export)
  useEffect(() => {
    const action = oslAuth.pendingAction;
    if (!action || !oslAuth.isAuthenticated) return;

    if (action.type === 'enable_heel_nl') {
      setViewMode('live');
      setScope('all');
      oslAuth.clearPendingAction();
    } else if (action.type === 'export') {
      setIsStatsModalOpen(true);
    }
  }, [oslAuth]);

  const handleRequestScopeChange = useCallback(
    (nextScope: NdwScope) => {
      if (nextScope === 'gm1708') {
        setScope('gm1708');
        return;
      }
      // 'Heel NL' vereist geldige OSL SSO-authenticatie
      if (oslAuth.isAuthenticated) {
        setViewMode('live');
        setScope('all');
        return;
      }
      oslAuth.startLogin({ type: 'enable_heel_nl' });
    },
    [oslAuth]
  );

  // Lookup dictionaries of live geometries so historical GM1708 trajectories render full crisp LineStrings
  const liveTravelTimeGeomById = useMemo(() => {
    const map = new Map<string, Array<[number, number]>>();
    for (const f of ndw.traveltimes.features) {
      if (f.geometry.type === 'LineString') {
        map.set(f.properties.id, f.geometry.coordinates);
      }
    }
    return map;
  }, [ndw.traveltimes]);

  const liveSituationGeomById = useMemo(() => {
    const map = new Map<
      string,
      | { type: 'Point'; coordinates: [number, number] }
      | { type: 'LineString'; coordinates: Array<[number, number]> }
    >();
    for (const f of ndw.situations.features) {
      map.set(f.properties.id, f.geometry);
    }
    return map;
  }, [ndw.situations]);

  // Reconstruct GeoJSON layers for the active historical GM1708 snapshot when in Tijdlijn mode
  const historicalLayers = useMemo(() => {
    const snap = timeline.activeSnapshot;
    const emptySpeeds: NdwGeoJsonCollection<NdwSpeedProperties> = {
      type: 'FeatureCollection',
      features: [],
    };
    const emptyTraveltimes: NdwGeoJsonCollection<NdwTravelTimeProperties> = {
      type: 'FeatureCollection',
      features: [],
    };
    const emptySituations: NdwGeoJsonCollection<NdwSituationProperties> = {
      type: 'FeatureCollection',
      features: [],
    };
    const emptyBridges: NdwGeoJsonCollection<NdwBridgeProperties> = {
      type: 'FeatureCollection',
      features: [],
    };

    if (!snap) {
      return {
        speeds: emptySpeeds,
        traveltimes: emptyTraveltimes,
        situations: emptySituations,
        bridges: emptyBridges,
      };
    }

    const speeds: NdwGeoJsonCollection<NdwSpeedProperties> = {
      type: 'FeatureCollection',
      features: snap.speeds.map((sp) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [sp.lon, sp.lat] },
        properties: {
          id: sp.id,
          layer: 'speeds',
          name: sp.name,
          speed_kmh: sp.speed_kmh,
          flow_vph: sp.flow_vph,
          lanes: sp.lanes,
          equipment: 'NDW-log',
          bearing: sp.bearing,
          measured_at: snap.iso,
          in_gm1708: true,
          in_region: true,
        },
      })),
    };

    const traveltimes: NdwGeoJsonCollection<NdwTravelTimeProperties> = {
      type: 'FeatureCollection',
      features: snap.traveltimes.map((tt) => {
        const lineCoords = liveTravelTimeGeomById.get(tt.id) || [
          [tt.lon - 0.002, tt.lat],
          [tt.lon + 0.002, tt.lat],
        ];
        return {
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: lineCoords },
          properties: {
            id: tt.id,
            layer: 'traveltimes',
            name: tt.name,
            duration_s: tt.duration_s,
            normal_s: tt.normal_s,
            delay_s: tt.delay_s,
            ratio: tt.ratio,
            length_m: null,
            speed_kmh: tt.speed_kmh,
            delayed: tt.delayed,
            measured_at: snap.iso,
            in_gm1708: true,
            in_region: true,
          },
        };
      }),
    };

    const situations: NdwGeoJsonCollection<NdwSituationProperties> = {
      type: 'FeatureCollection',
      features: snap.situations.map((sit) => {
        const geom = liveSituationGeomById.get(sit.id) || {
          type: 'Point' as const,
          coordinates: [sit.lon, sit.lat] as [number, number],
        };
        return {
          type: 'Feature',
          geometry: geom,
          properties: {
            id: sit.id,
            layer: 'situations',
            category: sit.category,
            record_type: 'LoggedSituation',
            subtype: sit.category,
            title: sit.title,
            description: sit.description,
            road: sit.road,
            severity: sit.severity,
            source: sit.source,
            start_time: sit.start_time,
            end_time: sit.end_time,
            overrunning: false,
            speed_limit_kmh: null,
            in_gm1708: true,
            in_region: true,
            geom_kind: geom.type === 'LineString' ? 'line' : 'point',
          },
        };
      }),
    };

    const emptyBridgePeriod = {
      count: 0,
      avg_duration_min: null,
      total_duration_min: 0,
      max_duration_min: null,
    };

    const bridges: NdwGeoJsonCollection<NdwBridgeProperties> = {
      type: 'FeatureCollection',
      features: snap.bridges.map((br) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [br.lon, br.lat] },
        properties: {
          id: br.id,
          layer: 'bridges',
          title: br.title,
          road: '',
          authority: 'NDW-log',
          traffic_type: 'wegverkeer',
          ris_code: br.ris_code,
          source: 'NDW-log',
          catalog_source: 'ndw',
          ndw_connected: true,
          state: br.state,
          start_time: br.start_time,
          end_time: br.end_time,
          duration_min: br.duration_min,
          last_opening_at: br.start_time,
          next_opening_at: null,
          stats: {
            h24: emptyBridgePeriod,
            week: emptyBridgePeriod,
            month: emptyBridgePeriod,
            observed_days: 0,
          },
          in_gm1708: true,
          in_region: true,
        },
      })),
    };

    return { speeds, traveltimes, situations, bridges };
  }, [timeline.activeSnapshot, liveTravelTimeGeomById, liveSituationGeomById]);

  const effectiveScope: NdwScope = viewMode === 'history' ? 'gm1708' : effectiveLiveScope;
  const activeSituations = viewMode === 'history' ? historicalLayers.situations : ndw.situations;
  const activeBridges = viewMode === 'history' ? historicalLayers.bridges : ndw.bridges;
  const activeTraveltimes = viewMode === 'history' ? historicalLayers.traveltimes : ndw.traveltimes;
  const activeSpeeds = viewMode === 'history' ? historicalLayers.speeds : ndw.speeds;
  const activeDrips = viewMode === 'history' ? EMPTY_DRIPS : ndw.drips;

  const handleChangeViewMode = useCallback((mode: NdwViewMode) => {
    setViewMode(mode);
    setSelectedItem(null);
    setIsDetailDrawerOpen(false);
    if (mode === 'history') {
      setScope('gm1708');
      setFocusGm1708Trigger((n) => n + 1);
    }
  }, []);

  const handleFocusGm1708 = useCallback(() => {
    setFocusGm1708Trigger((n) => n + 1);
  }, []);

  const handleFocusLocation = useCallback((lngLat: [number, number]) => {
    setFlyToTarget((prev) => ({ lngLat, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const handleJumpToAnomaly = useCallback(
    (anomaly: NdwAnomalyEventSummary) => {
      setScope('gm1708');
      setViewMode('history');
      timeline.jumpToTimestamp(anomaly.peak_ts);
      setFlyToTarget((prev) => ({
        lngLat: [anomaly.lon, anomaly.lat],
        seq: (prev?.seq ?? 0) + 1,
      }));
      setVisibility((prev) => {
        if (anomaly.kind === 'speed_drop' || anomaly.kind === 'high_flow') {
          return { ...prev, speeds: true };
        }
        if (anomaly.kind === 'traveltime_delay') {
          return { ...prev, traveltimes: true };
        }
        if (anomaly.kind === 'bridge') {
          return { ...prev, bridges: true };
        }
        return { ...prev, situations: true };
      });
    },
    [timeline]
  );

  const handleSelectItem = useCallback((item: SelectedNdwItem | null) => {
    setSelectedItem(item);
    if (!item) {
      setIsDetailDrawerOpen(false);
    }
  }, []);

  const handleSelectSearchItem = useCallback((item: SelectedNdwItem) => {
    setSelectedItem(item);
    setFlyToTarget((prev) => ({ lngLat: item.lngLat, seq: (prev?.seq ?? 0) + 1 }));
    setVisibility((prev) => {
      if (item.properties.layer === 'situations') {
        return {
          ...prev,
          situations: true,
          categories: { ...prev.categories, [item.properties.category]: true },
        };
      }
      if (item.properties.layer === 'bridges') {
        return {
          ...prev,
          bridges: true,
          showClosedBridges: prev.showClosedBridges || item.properties.state === 'closed',
          showUpcomingBridges:
            prev.showUpcomingBridges || item.properties.state === 'upcoming',
        };
      }
      if (item.properties.layer === 'traveltimes') {
        return {
          ...prev,
          traveltimes: true,
          coverage: prev.coverage || !item.properties.delayed,
        };
      }
      if (item.properties.layer === 'coverage') {
        return { ...prev, coverage: true };
      }
      if (item.properties.layer === 'speeds') {
        return { ...prev, speeds: true };
      }
      if (item.properties.layer === 'drips') {
        return {
          ...prev,
          drips: true,
          showBlankDrips: prev.showBlankDrips || !item.properties.has_display,
        };
      }
      return prev;
    });
  }, []);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[var(--bg-main)] text-[var(--text-main)]">
      <NdwTopBar
        scope={effectiveScope}
        onChangeScope={handleRequestScopeChange}
        viewMode={viewMode}
        onChangeViewMode={handleChangeViewMode}
        isPanelOpen={isPanelOpen}
        onTogglePanel={() => setIsPanelOpen((o) => !o)}
        onFocusGm1708={handleFocusGm1708}
        onOpenStatusModal={() => setIsStatusModalOpen(true)}
        onOpenStatsModal={() => setIsStatsModalOpen(true)}
        onOpenEmbedModal={() => setIsEmbedModalOpen(true)}
        onManualRefresh={ndw.refreshNow}
        isSyncing={ndw.isSyncing}
        status={ndw.status}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        situations={activeSituations}
        bridges={activeBridges}
        drips={activeDrips}
        traveltimes={activeTraveltimes}
        speeds={activeSpeeds}
        onSelectSearchItem={handleSelectSearchItem}
        oslAuth={oslAuth}
        isEmbed={isEmbed}
      />

      <div className="flex-1 flex min-h-0 relative overflow-hidden">
        <NdwLayerPanel
          isOpen={isPanelOpen}
          onClose={() => setIsPanelOpen(false)}
          scope={effectiveScope}
          onChangeScope={handleRequestScopeChange}
          visibility={visibility}
          onChangeVisibility={setVisibility}
          status={ndw.status}
          situations={activeSituations}
          bridges={activeBridges}
          traveltimes={activeTraveltimes}
          speeds={activeSpeeds}
          drips={activeDrips}
          coverage={ndw.coverage}
          speedsLoaded={viewMode === 'history' ? true : ndw.speedsLoaded}
          coverageLoaded={ndw.coverageLoaded}
          onFocusGm1708={handleFocusGm1708}
          onOpenStatusModal={() => setIsStatusModalOpen(true)}
          onOpenStatsModal={() => setIsStatsModalOpen(true)}
          onOpenTimeline={() => handleChangeViewMode('history')}
          loggedSnapshotsCount={
            timeline.archiveMeta.totalSnapshots || historySync.localCount
          }
          isOslAuthenticated={oslAuth.isAuthenticated}
          isHistoryMode={viewMode === 'history'}
        />

        <main className="flex-1 min-w-0 relative flex flex-col">
          {oslAuth.authError && !isStatsModalOpen && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 max-w-md px-3.5 py-2 rounded-[4px] bg-[var(--bg-elevated)]/95 border border-[var(--status-crimson)]/50 text-[#fb7185] text-xs shadow-xl flex items-center gap-2">
              <span>{oslAuth.authError}</span>
            </div>
          )}

          <div className="flex-1 min-h-0 relative">
            <NdwMap
              boundary={boundary}
              adjacentBoundaries={adjacentBoundaries}
              scope={effectiveScope}
              visibility={visibility}
              situations={activeSituations}
              bridges={activeBridges}
              traveltimes={activeTraveltimes}
              speeds={activeSpeeds}
              drips={activeDrips}
              coverage={ndw.coverage}
              selectedItem={selectedItem}
              onSelectItem={handleSelectItem}
              onOpenDetailDrawer={() => setIsDetailDrawerOpen(true)}
              focusGm1708Trigger={focusGm1708Trigger}
              flyToTarget={flyToTarget}
            />
          </div>

          {viewMode === 'history' && (
            <NdwTimeScrubberBar
              granularity={timeline.granularity}
              onChangeGranularity={timeline.setGranularity}
              startMs={timeline.startMs}
              endMs={timeline.endMs}
              onCustomRange={timeline.setCustomRange}
              playheadMs={timeline.playheadMs}
              onChangePlayhead={timeline.setPlayheadMs}
              isPlaying={timeline.isPlaying}
              onTogglePlay={() => timeline.setIsPlaying((p) => !p)}
              speed={timeline.speed}
              onChangeSpeed={timeline.setSpeed}
              onStepMinutes={timeline.stepMinutes}
              activeSnapshot={timeline.activeSnapshot}
              buckets={timeline.buckets}
              anomalies={timeline.anomalies}
              totalSnapshotsInRange={timeline.snapshots.length}
              archiveTotalSnapshots={timeline.archiveMeta.totalSnapshots}
              isLoading={timeline.isLoading}
              onJumpToAnomaly={handleJumpToAnomaly}
              onReturnToLive={() => handleChangeViewMode('live')}
              onOpenStatsModal={() => setIsStatsModalOpen(true)}
            />
          )}
        </main>

        <NdwDetailDrawer
          item={isDetailDrawerOpen ? selectedItem : null}
          onClose={() => setIsDetailDrawerOpen(false)}
        />
      </div>

      <AttributionFooter
        isEmbed={isEmbed}
        onOpenEmbedModal={() => setIsEmbedModalOpen(true)}
      />

      <NdwStatusModal
        isOpen={isStatusModalOpen}
        onClose={() => setIsStatusModalOpen(false)}
        status={ndw.status}
        isSyncing={ndw.isSyncing}
        onRefresh={ndw.refreshNow}
      />

      <NdwStatsExportModal
        isOpen={isStatsModalOpen}
        onClose={() => setIsStatsModalOpen(false)}
        historySync={historySync}
        oslAuth={oslAuth}
        scope={effectiveLiveScope}
        bridges={ndw.bridges}
        onJumpToAnomaly={handleJumpToAnomaly}
        onFocusLocation={handleFocusLocation}
      />

      <EmbedDataproductModal
        isOpen={isEmbedModalOpen}
        onClose={() => setIsEmbedModalOpen(false)}
      />
    </div>
  );
}
