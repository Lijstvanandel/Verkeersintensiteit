export type SituationCategory =
  | 'ongeval'
  | 'file'
  | 'hinder'
  | 'afsluiting'
  | 'rijstrook'
  | 'werkzaamheden'
  | 'snelheid'
  | 'omleiding'
  | 'overig';

export type NdwScope = 'all' | 'gm1708';

export interface SituationCategoryMeta {
  id: SituationCategory;
  label: string;
  color: string;
  swatch: 'dot' | 'line';
  defaultEnabled: boolean;
}

export const SITUATION_CATEGORIES: SituationCategoryMeta[] = [
  { id: 'ongeval', label: 'Ongeval', color: '#e31a1c', swatch: 'dot', defaultEnabled: true },
  { id: 'file', label: 'File', color: '#b10026', swatch: 'dot', defaultEnabled: true },
  { id: 'hinder', label: 'Hinder / obstakel', color: '#ff7f00', swatch: 'dot', defaultEnabled: true },
  { id: 'afsluiting', label: 'Afsluiting', color: '#6a3d9a', swatch: 'line', defaultEnabled: true },
  { id: 'rijstrook', label: 'Rijstrookafsluiting', color: '#1f78b4', swatch: 'line', defaultEnabled: true },
  { id: 'werkzaamheden', label: 'Werkzaamheden', color: '#38bdf8', swatch: 'dot', defaultEnabled: true },
  { id: 'snelheid', label: 'Snelheidsbeperking', color: '#33a02c', swatch: 'line', defaultEnabled: true },
  { id: 'omleiding', label: 'Omleiding', color: '#b15928', swatch: 'line', defaultEnabled: true },
  { id: 'overig', label: 'Overig', color: '#7a7a7a', swatch: 'dot', defaultEnabled: false },
];

export const SITUATION_CATEGORY_MAP: Record<SituationCategory, SituationCategoryMeta> =
  SITUATION_CATEGORIES.reduce((acc, item) => {
    acc[item.id] = item;
    return acc;
  }, {} as Record<SituationCategory, SituationCategoryMeta>);

export interface NdwLayerVisibility {
  situations: boolean;
  categories: Record<SituationCategory, boolean>;
  bridges: boolean;
  showClosedBridges: boolean;
  showUpcomingBridges: boolean;
  traveltimes: boolean;
  speeds: boolean;
  drips: boolean;
  showBlankDrips: boolean;
  coverage: boolean;
}

export const DEFAULT_NDW_VISIBILITY: NdwLayerVisibility = {
  situations: true,
  categories: {
    ongeval: true,
    file: true,
    hinder: true,
    afsluiting: true,
    rijstrook: true,
    werkzaamheden: true,
    snelheid: true,
    omleiding: true,
    overig: false,
  },
  bridges: true,
  showClosedBridges: true,
  showUpcomingBridges: true,
  traveltimes: true,
  speeds: true,
  drips: true,
  showBlankDrips: false,
  coverage: false,
};

export interface NdwSituationProperties {
  id: string;
  layer: 'situations';
  category: SituationCategory;
  record_type: string;
  subtype: string;
  title: string;
  description: string;
  road: string;
  severity: string;
  source: string;
  start_time: string | null;
  end_time: string | null;
  overrunning: boolean;
  speed_limit_kmh: number | null;
  in_gm1708: boolean;
  in_region: boolean;
  geom_kind: 'point' | 'line';
}

export interface NdwBridgePeriodStats {
  count: number;
  avg_duration_min: number | null;
  total_duration_min: number;
  max_duration_min: number | null;
}

export interface NdwBridgeStats {
  h24: NdwBridgePeriodStats;
  week: NdwBridgePeriodStats;
  month: NdwBridgePeriodStats;
  observed_days: number;
}

export interface NdwBridgeProperties {
  id: string;
  layer: 'bridges';
  title: string;
  road: string;
  authority: string;
  traffic_type: string;
  ris_code: string;
  source: string;
  catalog_source: 'ndw' | 'pdok_bgt';
  ndw_connected: boolean;
  state: 'active' | 'upcoming' | 'closed';
  start_time: string | null;
  end_time: string | null;
  duration_min: number | null;
  last_opening_at: string | null;
  next_opening_at: string | null;
  stats: NdwBridgeStats;
  in_gm1708: boolean;
  in_region: boolean;
}

export interface NdwCoverageProperties {
  id: string;
  layer: 'coverage';
  kind: 'traveltime_route' | 'speed_sensor';
  name: string;
  road: string;
  has_live_data: boolean;
  has_deviation: boolean;
  length_m: number | null;
  lanes: number | null;
  equipment: string;
  in_gm1708: boolean;
  in_region: boolean;
}

export interface NdwTravelTimeProperties {
  id: string;
  layer: 'traveltimes';
  name: string;
  duration_s: number;
  normal_s: number;
  delay_s: number;
  ratio: number;
  length_m: number | null;
  speed_kmh: number | null;
  delayed: boolean;
  measured_at: string | null;
  in_gm1708: boolean;
  in_region: boolean;
}

export interface NdwSpeedProperties {
  id: string;
  layer: 'speeds';
  name: string;
  speed_kmh: number | null;
  flow_vph: number | null;
  lanes: number | null;
  equipment: string;
  bearing: number | null;
  measured_at: string | null;
  in_gm1708: boolean;
  in_region: boolean;
}

export interface NdwDripProperties {
  id: string;
  layer: 'drips';
  name: string;
  bearing: number | null;
  working_status: string;
  has_text: boolean;
  has_image: boolean;
  has_display: boolean;
  lines: string[];
  text_preview: string;
  pictogram: string | null;
  updated_at: string | null;
  in_gm1708: boolean;
  in_region: boolean;
}

export type NdwFeatureProperties =
  | NdwSituationProperties
  | NdwBridgeProperties
  | NdwTravelTimeProperties
  | NdwSpeedProperties
  | NdwDripProperties
  | NdwCoverageProperties;

export interface NdwGeoJsonFeature<P = NdwFeatureProperties> {
  type: 'Feature';
  geometry:
    | { type: 'Point'; coordinates: [number, number] }
    | { type: 'LineString'; coordinates: Array<[number, number]> };
  properties: P;
}

export interface NdwGeoJsonCollection<P = NdwFeatureProperties> {
  type: 'FeatureCollection';
  features: Array<NdwGeoJsonFeature<P>>;
}

export interface NdwLayerStatus {
  ready: boolean;
  count: number;
  count_gm1708: number;
  updated: string | null;
  meta: Record<string, any>;
}

export interface NdwSourceStatus {
  url: string;
  last_modified: string | null;
  fetched_at: string | null;
  http_status: number | null;
}

export interface NdwStatusResponse {
  layers: {
    situations: NdwLayerStatus;
    bridges: NdwLayerStatus;
    drips: NdwLayerStatus;
    speeds: NdwLayerStatus;
    traveltimes: NdwLayerStatus;
    coverage: NdwLayerStatus;
  };
  sources: {
    situations: NdwSourceStatus;
    bridges: NdwSourceStatus;
    drips: NdwSourceStatus;
    speed_config: NdwSourceStatus;
    speeds: NdwSourceStatus;
    tt_config: NdwSourceStatus;
    traveltimes: NdwSourceStatus;
  };
  errors: Record<string, string>;
  server_time: string;
}

export interface SelectedNdwItem {
  properties: NdwFeatureProperties;
  lngLat: [number, number];
}

export interface NdwBridgeStatsRow extends NdwBridgeProperties {
  lon: number;
  lat: number;
}

export interface NdwBridgeStatsResponse {
  scope: NdwScope;
  generated_at: string;
  totals: {
    total_bridges: number;
    open_now: number;
    upcoming: number;
    closed_now: number;
    ndw_connected: number;
    events_24h: number;
    events_week: number;
    events_month: number;
  };
  bridges: NdwBridgeStatsRow[];
}

// ============================================================================
// GM1708 Historische Logging, Afwijkingen, Tijdlijn & Export Types
// ============================================================================

export type NdwViewMode = 'live' | 'history';

export type NdwTimelineGranularity = 'day' | 'week' | 'month' | 'custom';

export type NdwStatsPeriod = 'day' | 'week' | 'month' | 'weeknum' | 'monthnum' | 'all';

export type NdwExportDataset = 'all' | 'speeds' | 'anomalies';

export type NdwAnomalyKind = 'speed_drop' | 'high_flow' | 'traveltime_delay' | 'situation' | 'bridge';

export type NdwAnomalySeverity = 'medium' | 'high' | 'critical';

export interface NdwSpeedLogPoint {
  id: string;
  name: string;
  road: string;
  speed_kmh: number | null;
  flow_vph: number | null;
  lanes: number | null;
  bearing: number | null;
  lon: number;
  lat: number;
  anomaly: 'none' | 'speed_drop' | 'severe_speed_drop' | 'high_flow';
}

export interface NdwTravelTimeLogPoint {
  id: string;
  name: string;
  duration_s: number;
  normal_s: number;
  delay_s: number;
  ratio: number;
  speed_kmh: number | null;
  delayed: boolean;
  lon: number;
  lat: number;
}

export interface NdwSituationLogPoint {
  id: string;
  category: SituationCategory;
  title: string;
  road: string;
  description: string;
  severity: string;
  source: string;
  start_time: string | null;
  end_time: string | null;
  lon: number;
  lat: number;
  geom_kind: 'point' | 'line';
}

export interface NdwBridgeLogPoint {
  id: string;
  title: string;
  ris_code: string;
  state: 'active' | 'upcoming' | 'closed';
  start_time: string | null;
  end_time: string | null;
  duration_min: number | null;
  lon: number;
  lat: number;
}

export interface NdwTrafficAnomaly {
  id: string;
  ts: number;
  iso: string;
  kind: NdwAnomalyKind;
  severity: NdwAnomalySeverity;
  ref_id: string;
  title: string;
  road: string;
  detail: string;
  metric_value: number | null;
  metric_unit: string;
  lon: number;
  lat: number;
}

export interface NdwSnapshotSummary {
  speed_sites_count: number;
  active_speed_sites: number;
  avg_speed_kmh: number | null;
  min_speed_kmh: number | null;
  max_flow_vph: number | null;
  total_flow_vph: number;
  delayed_traveltimes: number;
  max_delay_ratio: number | null;
  active_situations: number;
  active_bridges: number;
  anomaly_count: number;
}

export interface NdwHistorySnapshot {
  id: string;
  municipality_code: 'GM1708';
  ts: number;
  iso: string;
  date: string;
  yearMonth: string;
  yearWeek: string;
  speeds: NdwSpeedLogPoint[];
  traveltimes: NdwTravelTimeLogPoint[];
  situations: NdwSituationLogPoint[];
  bridges: NdwBridgeLogPoint[];
  anomalies: NdwTrafficAnomaly[];
  summary: NdwSnapshotSummary;
}

export interface NdwTimelineBucket {
  startMs: number;
  endMs: number;
  snapshotCount: number;
  anomalyCount: number;
  severeCount: number;
  avgSpeedKmh: number | null;
  maxFlowVph: number | null;
}

export interface NdwAnomalyEventSummary {
  id: string;
  kind: NdwAnomalyKind;
  severity: NdwAnomalySeverity;
  ref_id: string;
  title: string;
  road: string;
  detail: string;
  first_ts: number;
  last_ts: number;
  peak_ts: number;
  samples: number;
  peak_value: number | null;
  metric_unit: string;
  lon: number;
  lat: number;
}

export interface NdwTimelineResponse {
  range: {
    startMs: number;
    endMs: number;
  };
  snapshots: NdwHistorySnapshot[];
  buckets: NdwTimelineBucket[];
  anomalies: NdwAnomalyEventSummary[];
  archive: {
    totalSnapshots: number;
    earliestTs: number | null;
    latestTs: number | null;
  };
}

export interface NdwMeetpuntLogSummary {
  id: string;
  name: string;
  road: string;
  lanes: number | null;
  lon: number;
  lat: number;
  samples: number;
  activeSamples: number;
  avgSpeedKmh: number | null;
  minSpeedKmh: number | null;
  maxSpeedKmh: number | null;
  avgFlowVph: number | null;
  maxFlowVph: number | null;
  anomalyCount: number;
  lastSpeedKmh: number | null;
  lastFlowVph: number | null;
  lastTs: number;
}

export interface NdwStatsTrendBucket {
  label: string;
  key: string;
  snapshots: number;
  anomalies: number;
  avgSpeedKmh: number | null;
  maxFlowVph: number | null;
}

export interface NdwHistoryStatsResponse {
  period: NdwStatsPeriod;
  periodLabel: string;
  selectedWeek: string | null;
  selectedMonth: string | null;
  availableWeeks: string[];
  availableMonths: string[];
  archive: {
    totalSnapshots: number;
    earliestTs: number | null;
    latestTs: number | null;
  };
  totals: {
    snapshots: number;
    meetpuntSamples: number;
    uniqueMeetpunten: number;
    totalAnomalies: number;
    anomalyEvents: number;
    speedDropEvents: number;
    highFlowEvents: number;
    traveltimeDelayEvents: number;
    situationEvents: number;
    bridgeEvents: number;
    avgSpeedKmh: number | null;
    minSpeedKmh: number | null;
    maxFlowVph: number | null;
    maxDelayRatio: number | null;
  };
  meetpunten: NdwMeetpuntLogSummary[];
  anomalies: NdwAnomalyEventSummary[];
  trend: NdwStatsTrendBucket[];
}

