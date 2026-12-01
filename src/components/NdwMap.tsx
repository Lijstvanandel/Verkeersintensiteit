import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  GeoJSONSource,
  GeolocateControl,
  Map as MapLibreMap,
  MapLayerMouseEvent,
  NavigationControl,
  Popup,
  setWorkerUrl,
} from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { Compass, Layers } from 'lucide-react';
import {
  AdjacentBoundariesCollection,
  MunicipalityBoundaryFeature,
} from '../types/radar';
import {
  NdwBridgeProperties,
  NdwCoverageProperties,
  NdwDripProperties,
  NdwFeatureProperties,
  NdwGeoJsonCollection,
  NdwLayerVisibility,
  NdwScope,
  NdwSituationProperties,
  NdwSpeedProperties,
  NdwTravelTimeProperties,
  SITUATION_CATEGORY_MAP,
  SelectedNdwItem,
} from '../types/ndw';

setWorkerUrl(maplibreWorkerUrl);

interface NdwMapProps {
  boundary: MunicipalityBoundaryFeature;
  adjacentBoundaries?: AdjacentBoundariesCollection;
  scope: NdwScope;
  visibility: NdwLayerVisibility;
  situations: NdwGeoJsonCollection<NdwSituationProperties>;
  bridges: NdwGeoJsonCollection<NdwBridgeProperties>;
  traveltimes: NdwGeoJsonCollection<NdwTravelTimeProperties>;
  speeds: NdwGeoJsonCollection<NdwSpeedProperties>;
  drips: NdwGeoJsonCollection<NdwDripProperties>;
  coverage: NdwGeoJsonCollection<NdwCoverageProperties>;
  selectedItem: SelectedNdwItem | null;
  onSelectItem: (item: SelectedNdwItem | null) => void;
  onOpenDetailDrawer: () => void;
  focusGm1708Trigger: number;
  flyToTarget: { lngLat: [number, number]; seq: number } | null;
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function computeBoundaryBounds(
  feature: MunicipalityBoundaryFeature
): [[number, number], [number, number]] {
  let minLon = 180;
  let maxLon = -180;
  let minLat = 90;
  let maxLat = -90;
  for (const poly of feature.geometry.coordinates) {
    for (const ring of poly) {
      for (const pt of ring) {
        const lon = pt[0];
        const lat = pt[1];
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
    }
  }
  if (minLon > maxLon) {
    return [
      [5.79, 52.64],
      [6.21, 52.86],
    ];
  }
  return [
    [minLon, minLat],
    [maxLon, maxLat],
  ];
}

function parseHashView(): { zoom: number; lat: number; lon: number } | null {
  if (typeof window === 'undefined') return null;
  const m = window.location.hash.match(/^#(\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/);
  if (!m) return null;
  const zoom = Number(m[1]);
  const lat = Number(m[2]);
  const lon = Number(m[3]);
  if (
    Number.isFinite(zoom) &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    zoom >= 5 &&
    zoom <= 18 &&
    lat >= 49 &&
    lat <= 55 &&
    lon >= 2 &&
    lon <= 9
  ) {
    return { zoom, lat, lon };
  }
  return null;
}

function createDripIconImage(active: boolean): ImageData {
  const size = 28;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  // Outer frame
  ctx.fillStyle = active ? '#060e0a' : '#101d16';
  ctx.strokeStyle = active ? '#f59e0b' : '#60756a';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(3, 5, 22, 18, 3);
  ctx.fill();
  ctx.stroke();

  // Simulated LED text bars
  ctx.fillStyle = active ? '#fbbf24' : '#4a5f54';
  ctx.fillRect(7, 10, 14, 2.2);
  ctx.fillRect(7, 15, active ? 10 : 7, 2.2);

  return ctx.getImageData(0, 0, size, size);
}

function formatDurationShort(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m <= 0) return `${s}s`;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

function formatTimeHHMM(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('nl-NL', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Amsterdam',
  });
}

function getSpeedColor(sp: number | null): string {
  if (sp === null) return '#9bb0a4';
  if (sp < 30) return '#d73027';
  if (sp < 50) return '#fc8d59';
  if (sp < 70) return '#fee08b';
  if (sp < 90) return '#91cf60';
  return '#1a9850';
}

function buildHoverPopupHtml(props: Record<string, any>): string {
  const layer = props.layer;
  const gmTag =
    props.in_gm1708 === true || props.in_gm1708 === 'true'
      ? `<span style="color:#38bdf8;font-family:'JetBrains Mono',monospace;font-size:10px;font-weight:700;">GM1708</span>`
      : '';

  if (layer === 'situations') {
    const catMeta = SITUATION_CATEGORY_MAP[props.category as keyof typeof SITUATION_CATEGORY_MAP] || {
      label: 'Situatie',
      color: '#7a7a7a',
    };
    return `<div style="padding:7px 9px;max-width:260px;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <span style="display:inline-flex;align-items:center;gap:6px;font-size:10px;font-weight:700;color:#9bb0a4;">
          <span style="width:7px;height:7px;border-radius:999px;background:${escapeHtml(catMeta.color)};display:inline-block;"></span>
          ${escapeHtml(catMeta.label)}
        </span>
        ${gmTag}
      </div>
      <div style="font-size:11.5px;font-weight:700;color:#f5f6f4;margin-top:2px;">${escapeHtml(props.title)}</div>
    </div>`;
  }

  if (layer === 'bridges') {
    const state = props.state;
    const stateColor =
      state === 'active' ? '#38bdf8' : state === 'upcoming' ? '#fbbf24' : '#10b981';
    const stateLabel =
      state === 'active'
        ? 'Brug open · weg dicht'
        : state === 'upcoming'
        ? 'Opening gepland (<3u)'
        : 'Brug dicht · weg vrij';
    const authText = props.authority
      ? `<div style="font-size:10px;color:#9bb0a4;margin-top:2px;">${escapeHtml(props.authority)}</div>`
      : '';
    return `<div style="padding:7px 9px;max-width:265px;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <span style="font-size:10px;font-weight:700;color:${stateColor};">
          ${stateLabel}
        </span>
        ${gmTag}
      </div>
      <div style="font-size:11.5px;font-weight:700;color:#f5f6f4;margin-top:2px;">${escapeHtml(props.title)}</div>
      ${authText}
    </div>`;
  }

  if (layer === 'coverage') {
    const isRoute = props.kind === 'traveltime_route';
    const hasDev = props.has_deviation === true || props.has_deviation === 'true';
    const hasLive = props.has_live_data === true || props.has_live_data === 'true';
    const cleanName = String(props.name || '').replace(/_/g, ' ');
    const statusTxt = hasDev
      ? 'Afwijking actief'
      : hasLive
      ? 'Gemeten · geen afwijking'
      : 'Geconfigureerd NDW-meetpunt';
    return `<div style="padding:7px 9px;max-width:265px;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <span style="font-size:10px;font-weight:700;color:#2dd4bf;">
          ${isRoute ? 'Meetdekking · Traject' : 'Meetdekking · Sensor'}
        </span>
        ${gmTag}
      </div>
      <div style="font-size:11.5px;font-weight:700;color:#f5f6f4;margin-top:2px;">${escapeHtml(cleanName)}</div>
      <div style="font-size:10px;color:#9bb0a4;margin-top:2px;">${escapeHtml(statusTxt)}</div>
    </div>`;
  }

  if (layer === 'traveltimes') {
    const ratio = Number(props.ratio || 1);
    const ratioColor = ratio >= 3 ? '#ef4444' : ratio >= 2 ? '#e34a33' : ratio >= 1.5 ? '#fdae61' : '#10b981';
    const cleanName = String(props.name || '').replace(/_/g, ' ');
    return `<div style="padding:7px 9px;max-width:260px;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <span style="font-size:10.5px;font-weight:700;color:${ratioColor};font-family:'JetBrains Mono',monospace;">
          ${ratio.toFixed(1).replace('.', ',')}× normaal (+${escapeHtml(formatDurationShort(Number(props.delay_s || 0)))})
        </span>
        ${gmTag}
      </div>
      <div style="font-size:11.5px;font-weight:700;color:#f5f6f4;margin-top:2px;">${escapeHtml(cleanName)}</div>
    </div>`;
  }

  if (layer === 'speeds') {
    const hasSpeed = props.speed_kmh !== null && props.speed_kmh !== undefined && props.speed_kmh !== '' && props.speed_kmh !== 'null';
    const spNum = hasSpeed ? Number(props.speed_kmh) : null;
    const spText = spNum !== null && Number.isFinite(spNum) ? `${spNum} km/u` : 'Geen passage';
    const spColor = getSpeedColor(spNum !== null && Number.isFinite(spNum) ? spNum : null);
    const hasFlow = props.flow_vph !== null && props.flow_vph !== undefined && props.flow_vph !== '' && props.flow_vph !== 'null';
    const flowTxt = hasFlow ? ` · ${Number(props.flow_vph).toLocaleString('nl-NL')} vtg/u` : '';
    return `<div style="padding:7px 9px;max-width:260px;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <span style="font-family:'JetBrains Mono',monospace;font-size:11.5px;font-weight:700;color:${spColor};">${escapeHtml(spText)}<span style="color:#fbbf24;font-weight:600;">${escapeHtml(flowTxt)}</span></span>
        ${gmTag}
      </div>
      <div style="font-size:11.5px;font-weight:600;color:#f5f6f4;margin-top:2px;">${escapeHtml(props.name)}</div>
    </div>`;
  }

  if (layer === 'drips') {
    const hasDisplay = props.has_display === true || props.has_display === 'true' || props.has_text === true || props.has_text === 'true';
    return `<div style="padding:7px 9px;max-width:260px;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <span style="font-size:10px;font-weight:700;color:${hasDisplay ? '#f59e0b' : '#9bb0a4'};">DRIP</span>
        ${gmTag}
      </div>
      <div style="font-size:11.5px;font-weight:700;color:#f5f6f4;margin-top:2px;">${escapeHtml(props.name)}</div>
    </div>`;
  }

  return '';
}

function buildClickPopupHtml(props: NdwFeatureProperties): string {
  const gmRow = props.in_gm1708
    ? `<div style="font-family:'JetBrains Mono',monospace;font-size:9.5px;font-weight:700;color:#38bdf8;margin-bottom:3px;">STEENWIJKERLAND · GM1708</div>`
    : '';

  if (props.layer === 'speeds') {
    const spColor = getSpeedColor(props.speed_kmh);
    const spText = props.speed_kmh !== null ? `${props.speed_kmh} km/u` : 'Geen passage';
    const flowText =
      props.flow_vph !== null ? `${props.flow_vph.toLocaleString('nl-NL')} vtg/u` : '—';
    const lanesRow =
      props.lanes !== null ? `<dt>Rijstroken</dt><dd>${escapeHtml(props.lanes)}</dd>` : '';
    const bearingRow =
      props.bearing !== null ? `<dt>Richting</dt><dd>${escapeHtml(props.bearing)}°</dd>` : '';
    return `<div class="ndw-pop">
      ${gmRow}
      <h3>${escapeHtml(props.name)}</h3>
      <dl>
        <dt>Snelheid</dt><dd style="color:${spColor};">${escapeHtml(spText)}</dd>
        <dt>Intensiteit</dt><dd style="color:#fbbf24;">${escapeHtml(flowText)}</dd>
        ${lanesRow}
        ${bearingRow}
        <dt>Gemeten</dt><dd>${escapeHtml(formatTimeHHMM(props.measured_at))}</dd>
      </dl>
      <div class="ndw-pop-footer">
        <div class="id" title="${escapeHtml(props.id)}">${escapeHtml(props.id)}</div>
        <button type="button" class="ndw-detail-btn" data-open-drawer="true">Details</button>
      </div>
    </div>`;
  }

  if (props.layer === 'traveltimes') {
    const ratioColor =
      props.ratio >= 3 ? '#ef4444' : props.ratio >= 2 ? '#e34a33' : props.ratio >= 1.5 ? '#fdae61' : '#10b981';
    const cleanName = props.name.replace(/_/g, ' ');
    const speedRow =
      props.speed_kmh !== null ? `<dt>Snelheid</dt><dd>${escapeHtml(props.speed_kmh)} km/u</dd>` : '';
    return `<div class="ndw-pop">
      ${gmRow}
      <h3>${escapeHtml(cleanName)}</h3>
      <dl>
        <dt>Reistijd</dt><dd>${escapeHtml(formatDurationShort(props.duration_s))}</dd>
        <dt>Normaal</dt><dd>${escapeHtml(formatDurationShort(props.normal_s))}</dd>
        <dt>Vertraging</dt><dd style="color:${ratioColor};">${escapeHtml(props.ratio.toFixed(1).replace('.', ','))}× (+${escapeHtml(formatDurationShort(props.delay_s))})</dd>
        ${speedRow}
        <dt>Gemeten</dt><dd>${escapeHtml(formatTimeHHMM(props.measured_at))}</dd>
      </dl>
      <div class="ndw-pop-footer">
        <div class="id" title="${escapeHtml(props.id)}">${escapeHtml(props.id)}</div>
        <button type="button" class="ndw-detail-btn" data-open-drawer="true">Details</button>
      </div>
    </div>`;
  }

  if (props.layer === 'situations') {
    const catMeta = SITUATION_CATEGORY_MAP[props.category];
    const roadRow = props.road ? `<dt>Weg</dt><dd style="color:#fbbf24;">${escapeHtml(props.road)}</dd>` : '';
    const spRow =
      props.speed_limit_kmh !== null
        ? `<dt>Maximum</dt><dd style="color:#10b981;">${escapeHtml(props.speed_limit_kmh)} km/u</dd>`
        : '';
    return `<div class="ndw-pop">
      ${gmRow}
      <h3>${escapeHtml(props.title)}</h3>
      <dl>
        <dt>Categorie</dt><dd style="color:${escapeHtml(catMeta.color)};">${escapeHtml(catMeta.label)}</dd>
        ${roadRow}
        ${spRow}
        <dt>Sinds</dt><dd>${escapeHtml(formatTimeHHMM(props.start_time))}</dd>
        <dt>Bron</dt><dd>${escapeHtml(props.source)}</dd>
      </dl>
      <div class="ndw-pop-footer">
        <div class="id" title="${escapeHtml(props.id)}">${escapeHtml(props.id)}</div>
        <button type="button" class="ndw-detail-btn" data-open-drawer="true">Details</button>
      </div>
    </div>`;
  }

  if (props.layer === 'bridges') {
    const stateColor =
      props.state === 'active' ? '#38bdf8' : props.state === 'upcoming' ? '#fbbf24' : '#10b981';
    const stateLabel =
      props.state === 'active'
        ? 'Brug open (weg dicht)'
        : props.state === 'upcoming'
        ? 'Geplande opening (<3u)'
        : 'Brug dicht (weg vrij)';
    const fmtAvg = (v: number | null) =>
      v !== null ? `${v.toFixed(1).replace('.', ',')} min` : '—';
    const timeRows =
      props.state !== 'closed'
        ? `<dt>Start</dt><dd>${escapeHtml(formatTimeHHMM(props.start_time))}</dd>
           <dt>Verwacht dicht</dt><dd>${escapeHtml(formatTimeHHMM(props.end_time))}</dd>
           ${props.duration_min !== null ? `<dt>Duur</dt><dd>~${escapeHtml(props.duration_min)} min</dd>` : ''}`
        : '';
    const authRow = props.authority
      ? `<dt>Beheerder</dt><dd>${escapeHtml(props.authority)}</dd>`
      : '';
    const statsBlock = props.ndw_connected
      ? `<table style="width:100%;margin-top:7px;border-collapse:collapse;font-family:'JetBrains Mono',monospace;font-size:10px;border-top:1px solid #1f3b2c;">
          <thead>
            <tr style="color:#9bb0a4;border-bottom:1px solid #1f3b2c;">
              <th style="text-align:left;padding:3px 0;font-weight:600;">Periode</th>
              <th style="text-align:right;padding:3px 4px;font-weight:600;">Weg dicht</th>
              <th style="text-align:right;padding:3px 0;font-weight:600;">Gem. duur</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td style="padding:2px 0;color:#d6e2db;">24 uur</td>
              <td style="padding:2px 4px;text-align:right;color:#fbbf24;font-weight:700;">${props.stats.h24.count}×</td>
              <td style="padding:2px 0;text-align:right;color:#f5f6f4;">${fmtAvg(props.stats.h24.avg_duration_min)}</td>
            </tr>
            <tr>
              <td style="padding:2px 0;color:#d6e2db;">Week (7d)</td>
              <td style="padding:2px 4px;text-align:right;color:#fbbf24;font-weight:700;">${props.stats.week.count}×</td>
              <td style="padding:2px 0;text-align:right;color:#f5f6f4;">${fmtAvg(props.stats.week.avg_duration_min)}</td>
            </tr>
            <tr>
              <td style="padding:2px 0;color:#d6e2db;">Maand (30d)</td>
              <td style="padding:2px 4px;text-align:right;color:#fbbf24;font-weight:700;">${props.stats.month.count}×</td>
              <td style="padding:2px 0;text-align:right;color:#f5f6f4;">${fmtAvg(props.stats.month.avg_duration_min)}</td>
            </tr>
          </tbody>
        </table>`
      : `<div style="margin-top:6px;padding-top:5px;border-top:1px solid #1f3b2c;font-size:10px;color:#9bb0a4;line-height:1.35;">
          PDOK BGT locatie · nog geen actieve NDW-brugopeningskoppeling voor deze brug.
        </div>`;

    return `<div class="ndw-pop">
      ${gmRow}
      <h3>${escapeHtml(props.title)}</h3>
      <dl>
        <dt>Status</dt><dd style="color:${stateColor};font-weight:700;">${stateLabel}</dd>
        ${authRow}
        ${timeRows}
      </dl>
      ${statsBlock}
      <div class="ndw-pop-footer">
        <div class="id" title="${escapeHtml(props.id)}">${escapeHtml(props.ris_code || props.source)}</div>
        <button type="button" class="ndw-detail-btn" data-open-drawer="true">Details</button>
      </div>
    </div>`;
  }

  if (props.layer === 'coverage') {
    const cleanName = props.name.replace(/_/g, ' ');
    const lenRow =
      props.length_m !== null
        ? `<dt>Lengte</dt><dd>${
            props.length_m >= 1000
              ? `${(props.length_m / 1000).toFixed(2).replace('.', ',')} km`
              : `${props.length_m} m`
          }</dd>`
        : '';
    const lanesRow =
      props.lanes !== null ? `<dt>Rijstroken</dt><dd>${escapeHtml(props.lanes)}</dd>` : '';
    const statusText = props.has_deviation
      ? 'Afwijking actief'
      : props.has_live_data
      ? 'Live gemeten · normaal'
      : 'Geconfigureerd (wacht op passage)';
    const statusColor = props.has_deviation ? '#fbbf24' : '#2dd4bf';
    return `<div class="ndw-pop">
      ${gmRow}
      <h3>${escapeHtml(cleanName)}</h3>
      <dl>
        <dt>Type</dt><dd style="color:#2dd4bf;">${props.kind === 'traveltime_route' ? 'Gemeten traject' : 'Snelheids-/telpunt'}</dd>
        <dt>Weg</dt><dd>${escapeHtml(props.road)}</dd>
        <dt>Status</dt><dd style="color:${statusColor};">${statusText}</dd>
        ${lenRow}
        ${lanesRow}
      </dl>
      <div class="ndw-pop-footer">
        <div class="id" title="${escapeHtml(props.id)}">${escapeHtml(props.id)}</div>
        <button type="button" class="ndw-detail-btn" data-open-drawer="true">Details</button>
      </div>
    </div>`;
  }

  // DRIP
  const textBlock = props.has_text
    ? `<div style="margin:6px 0;padding:6px 8px;background:#040806;border:1px solid #2a4a38;border-radius:3px;font-family:'JetBrains Mono',monospace;font-size:11px;font-weight:700;color:#fbbf24;line-height:1.35;">${props.lines.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}</div>`
    : '';
  const imgBlock = props.has_image
    ? `<div style="margin:6px 0;padding:4px;background:#040806;border:1px solid #2a4a38;border-radius:3px;text-align:center;"><img src="/api/ndw/drip-image/${encodeURIComponent(props.id)}" alt="${escapeHtml(props.name)}" style="max-width:100%;max-height:120px;height:auto;display:inline-block;" /></div>`
    : '';
  const emptyBlock =
    !props.has_text && !props.has_image
      ? `<div style="margin:6px 0;font-size:11px;color:#60756a;">Geen actieve tekst of afbeelding</div>`
      : '';
  return `<div class="ndw-pop">
    ${gmRow}
    <h3>${escapeHtml(props.name)}</h3>
    ${textBlock}
    ${imgBlock}
    ${emptyBlock}
    <dl>
      <dt>Status</dt><dd>${escapeHtml(props.working_status)}</dd>
      <dt>Bijgewerkt</dt><dd>${escapeHtml(formatTimeHHMM(props.updated_at))}</dd>
    </dl>
    <div class="ndw-pop-footer">
      <div class="id" title="${escapeHtml(props.id)}">${escapeHtml(props.id)}</div>
      <button type="button" class="ndw-detail-btn" data-open-drawer="true">Details</button>
    </div>
  </div>`;
}

const INTERACTIVE_LAYERS = [
  'ndw-drips-layer',
  'ndw-bridges-layer',
  'ndw-situation-points',
  'ndw-speeds-layer',
  'ndw-situation-lines',
  'ndw-traveltimes-delayed',
  'ndw-coverage-sensors',
  'ndw-coverage-lines',
];

export const NdwMap: React.FC<NdwMapProps> = ({
  boundary,
  adjacentBoundaries,
  scope,
  visibility,
  situations,
  bridges,
  traveltimes,
  speeds,
  drips,
  coverage,
  selectedItem,
  onSelectItem,
  onOpenDetailDrawer,
  focusGm1708Trigger,
  flyToTarget,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const hoverPopupRef = useRef<Popup | null>(null);
  const clickPopupRef = useRef<Popup | null>(null);
  const suppressCloseRef = useRef(false);
  const [mapReady, setMapReady] = useState(false);
  const [basemap, setBasemap] = useState<'dark' | 'pdok' | 'satellite'>('dark');

  const onSelectRef = useRef(onSelectItem);
  onSelectRef.current = onSelectItem;
  const onOpenDetailDrawerRef = useRef(onOpenDetailDrawer);
  onOpenDetailDrawerRef.current = onOpenDetailDrawer;
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedItem
    ? `${selectedItem.properties.layer}:${selectedItem.properties.id}`
    : null;

  // Lookup map to reconstruct full typed properties (MapLibre stringifies nested objects/arrays like bridge `stats` and DRIP `lines`)
  const featureLookupRef = useRef<Map<string, NdwFeatureProperties>>(new Map());

  // Filtered GeoJSON per layer based on scope + visibility
  const filteredData = useMemo(() => {
    const inScope = (p: { in_gm1708: boolean }) => scope === 'all' || p.in_gm1708;
    const lookup = new Map<string, NdwFeatureProperties>();

    const sitPointFeatures: any[] = [];
    const sitLineFeatures: any[] = [];
    if (visibility.situations) {
      for (const f of situations.features) {
        if (!inScope(f.properties)) continue;
        if (!visibility.categories[f.properties.category]) continue;
        lookup.set(`situations:${f.properties.id}`, f.properties);
        if (f.geometry.type === 'Point') sitPointFeatures.push(f);
        else sitLineFeatures.push(f);
      }
    }

    const bridgeFeatures: any[] = [];
    if (visibility.bridges) {
      for (const f of bridges.features) {
        if (!inScope(f.properties)) continue;
        if (f.properties.state === 'closed' && !visibility.showClosedBridges) continue;
        if (f.properties.state === 'upcoming' && !visibility.showUpcomingBridges) continue;
        lookup.set(`bridges:${f.properties.id}`, f.properties);
        bridgeFeatures.push(f);
      }
    }

    const ttDelayedFeatures: any[] = [];
    if (visibility.traveltimes) {
      for (const f of traveltimes.features) {
        if (!inScope(f.properties)) continue;
        if (f.properties.delayed) {
          lookup.set(`traveltimes:${f.properties.id}`, f.properties);
          ttDelayedFeatures.push(f);
        }
      }
    }

    const covLineFeatures: any[] = [];
    const covSensorFeatures: any[] = [];
    if (visibility.coverage) {
      for (const f of coverage.features) {
        if (!inScope(f.properties)) continue;
        lookup.set(`coverage:${f.properties.id}`, f.properties);
        if (f.geometry.type === 'LineString') covLineFeatures.push(f);
        else covSensorFeatures.push(f);
      }
    }

    const speedFeatures: any[] = [];
    if (visibility.speeds) {
      for (const f of speeds.features) {
        if (!inScope(f.properties)) continue;
        lookup.set(`speeds:${f.properties.id}`, f.properties);
        speedFeatures.push(f);
      }
    }

    const dripFeatures: any[] = [];
    if (visibility.drips) {
      for (const f of drips.features) {
        if (!inScope(f.properties)) continue;
        if (!visibility.showBlankDrips && !f.properties.has_display) continue;
        lookup.set(`drips:${f.properties.id}`, f.properties);
        dripFeatures.push(f);
      }
    }

    featureLookupRef.current = lookup;

    return {
      sitPoints: { type: 'FeatureCollection', features: sitPointFeatures },
      sitLines: { type: 'FeatureCollection', features: sitLineFeatures },
      bridges: { type: 'FeatureCollection', features: bridgeFeatures },
      ttDelayed: { type: 'FeatureCollection', features: ttDelayedFeatures },
      covLines: { type: 'FeatureCollection', features: covLineFeatures },
      covSensors: { type: 'FeatureCollection', features: covSensorFeatures },
      speeds: { type: 'FeatureCollection', features: speedFeatures },
      drips: { type: 'FeatureCollection', features: dripFeatures },
    };
  }, [scope, visibility, situations, bridges, traveltimes, speeds, drips, coverage]);

  // Initialise MapLibre GL JS
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const bounds = computeBoundaryBounds(boundary);
    const hashView = parseHashView();

    const map = new MapLibreMap({
      container: containerRef.current,
      style: 'https://tiles.openfreemap.org/styles/dark',
      center: hashView
        ? [hashView.lon, hashView.lat]
        : [boundary.properties.centroid_lon, boundary.properties.centroid_lat],
      zoom: hashView ? hashView.zoom : 10.9,
      attributionControl: false,
      fadeDuration: 0,
    });

    map.addControl(new NavigationControl({ showCompass: true }), 'bottom-right');
    map.addControl(
      new GeolocateControl({
        positionOptions: { enableHighAccuracy: true },
        trackUserLocation: false,
      }),
      'bottom-right'
    );

    const hoverPopup = new Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 12,
      maxWidth: '280px',
      className: 'pointer-events-none',
    });
    hoverPopupRef.current = hoverPopup;

    const clickPopup = new Popup({
      closeButton: true,
      closeOnClick: false,
      offset: 14,
      maxWidth: '340px',
    });
    clickPopup.on('close', () => {
      if (!suppressCloseRef.current) {
        onSelectRef.current(null);
      }
    });
    clickPopupRef.current = clickPopup;

    map.on('moveend', () => {
      const c = map.getCenter();
      const z = map.getZoom().toFixed(2);
      const nextHash = `#${z}/${c.lat.toFixed(4)}/${c.lng.toFixed(4)}`;
      if (window.location.hash !== nextHash) {
        window.history.replaceState(null, '', nextHash);
      }
    });

    map.on('load', () => {
      // Extra basemaps (PDOK Grijs & Esri Satelliet)
      map.addSource('pdok-grijs', {
        type: 'raster',
        tiles: [
          'https://service.pdok.nl/brt/achtergrondkaart/wmts/v2_0/grijs/EPSG:3857/{z}/{x}/{y}.png',
        ],
        tileSize: 256,
        maxzoom: 19,
      });
      map.addLayer({
        id: 'pdok-grijs-layer',
        type: 'raster',
        source: 'pdok-grijs',
        layout: { visibility: 'none' },
        paint: {
          'raster-brightness-max': 0.52,
          'raster-contrast': 0.2,
          'raster-saturation': -0.5,
        },
      });

      map.addSource('esri-satelliet', {
        type: 'raster',
        tiles: [
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        ],
        tileSize: 256,
        maxzoom: 18,
      });
      map.addLayer({
        id: 'esri-satelliet-layer',
        type: 'raster',
        source: 'esri-satelliet',
        layout: { visibility: 'none' },
      });

      // Custom DRIP icons
      if (!map.hasImage('drip-active')) {
        map.addImage('drip-active', createDripIconImage(true));
      }
      if (!map.hasImage('drip-blank')) {
        map.addImage('drip-blank', createDripIconImage(false));
      }

      // 0. Buurgemeenten (subtiel gestippeld rond Steenwijkerland)
      map.addSource('adjacent-boundaries', {
        type: 'geojson',
        data:
          adjacentBoundaries ||
          ({ type: 'FeatureCollection', features: [] } as any),
      });

      map.addLayer({
        id: 'adjacent-boundaries-outline',
        type: 'line',
        source: 'adjacent-boundaries',
        paint: {
          'line-color': '#38bdf8',
          'line-width': 1,
          'line-opacity': 0.22,
          'line-dasharray': [4, 4],
        },
      });

      // 1. Gemeentepolygoon Steenwijkerland (GM1708) — blijft altijd duidelijk zichtbaar
      map.addSource('steenwijkerland-boundary', {
        type: 'geojson',
        data: boundary as any,
      });

      map.addLayer({
        id: 'boundary-fill',
        type: 'fill',
        source: 'steenwijkerland-boundary',
        paint: {
          'fill-color': '#0ea5e9',
          'fill-opacity': 0.055,
        },
      });

      map.addLayer({
        id: 'boundary-outline',
        type: 'line',
        source: 'steenwijkerland-boundary',
        paint: {
          'line-color': '#38bdf8',
          'line-width': 2.4,
          'line-opacity': 0.92,
        },
      });

      // 2. NDW Meetdekking (losse kaartlaag, standaard uit — toont alle gemeten wegen & meetpunten, ook zonder afwijking)
      map.addSource('ndw-coverage-lines', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      map.addLayer({
        id: 'ndw-coverage-lines-casing',
        type: 'line',
        source: 'ndw-coverage-lines',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#040a07',
          'line-width': ['interpolate', ['linear'], ['zoom'], 8, 2.8, 12, 4.8, 15, 7],
          'line-opacity': 0.55,
        },
      });

      map.addLayer({
        id: 'ndw-coverage-lines',
        type: 'line',
        source: 'ndw-coverage-lines',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#2dd4bf',
          'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1.5, 12, 2.8, 15, 4.4],
          'line-opacity': 0.62,
        },
      });

      map.addSource('ndw-coverage-sensors', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      map.addLayer({
        id: 'ndw-coverage-sensors',
        type: 'circle',
        source: 'ndw-coverage-sensors',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 3.8, 12, 6.2, 15, 8.5],
          'circle-color': 'rgba(45, 212, 191, 0.16)',
          'circle-stroke-color': '#2dd4bf',
          'circle-stroke-width': 1.4,
          'circle-opacity': 0.85,
        },
      });

      // 3. NDW Vertraging (reistijden >= 1.5x normaal)
      map.addSource('ndw-tt-delayed', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      map.addLayer({
        id: 'ndw-traveltimes-delayed-casing',
        type: 'line',
        source: 'ndw-tt-delayed',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#060e0a',
          'line-width': ['interpolate', ['linear'], ['zoom'], 7, 3.6, 11, 5.8, 15, 9],
          'line-opacity': 0.85,
        },
      });

      map.addLayer({
        id: 'ndw-traveltimes-delayed',
        type: 'line',
        source: 'ndw-tt-delayed',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': [
            'step',
            ['get', 'ratio'],
            '#fdae61',
            2.0,
            '#e34a33',
            3.0,
            '#7f0000',
          ],
          'line-width': ['interpolate', ['linear'], ['zoom'], 7, 2.2, 11, 3.8, 15, 6.2],
          'line-opacity': 0.94,
        },
      });

      // 4. NDW Situatie-lijnen (afsluiting, rijstrook, snelheidsbeperking, omleiding)
      map.addSource('ndw-sit-lines', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      map.addLayer({
        id: 'ndw-situation-lines-casing',
        type: 'line',
        source: 'ndw-sit-lines',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#060e0a',
          'line-width': ['interpolate', ['linear'], ['zoom'], 7, 4.4, 11, 6.8, 15, 10],
          'line-opacity': 0.9,
        },
      });

      map.addLayer({
        id: 'ndw-situation-lines',
        type: 'line',
        source: 'ndw-sit-lines',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': [
            'match',
            ['get', 'category'],
            'ongeval',
            '#e31a1c',
            'file',
            '#b10026',
            'hinder',
            '#ff7f00',
            'afsluiting',
            '#6a3d9a',
            'rijstrook',
            '#1f78b4',
            'werkzaamheden',
            '#38bdf8',
            'snelheid',
            '#33a02c',
            'omleiding',
            '#b15928',
            '#7a7a7a',
          ],
          'line-width': ['interpolate', ['linear'], ['zoom'], 7, 2.6, 11, 4.4, 15, 7],
          'line-opacity': 0.96,
        },
      });

      // 5. NDW Snelheden (meetpunten)
      map.addSource('ndw-speeds', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      map.addLayer({
        id: 'ndw-speeds-layer',
        type: 'circle',
        source: 'ndw-speeds',
        paint: {
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            7,
            ['case', ['==', ['get', 'in_gm1708'], true], 3.2, 2.0],
            10,
            ['case', ['==', ['get', 'in_gm1708'], true], 5.2, 3.6],
            13,
            ['case', ['==', ['get', 'in_gm1708'], true], 6.8, 5.6],
            16,
            8.2,
          ],
          'circle-color': [
            'case',
            ['==', ['get', 'speed_kmh'], null],
            '#60756a',
            [
              'step',
              ['get', 'speed_kmh'],
              '#d73027',
              30,
              '#fc8d59',
              50,
              '#fee08b',
              70,
              '#91cf60',
              90,
              '#1a9850',
            ],
          ],
          'circle-stroke-color': [
            'case',
            ['==', ['get', 'in_gm1708'], true],
            '#060e0a',
            '#060e0a',
          ],
          'circle-stroke-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            7,
            ['case', ['==', ['get', 'in_gm1708'], true], 1.1, 0.45],
            12,
            1.5,
          ],
          'circle-opacity': 0.94,
        },
      });

      // 6. NDW Situatie-punten (ongeval, file, hinder, werkzaamheden, overig)
      map.addSource('ndw-sit-points', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      map.addLayer({
        id: 'ndw-situation-points',
        type: 'circle',
        source: 'ndw-sit-points',
        paint: {
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            7,
            ['match', ['get', 'category'], 'ongeval', 5.5, 'file', 5.5, 4.2],
            11,
            ['match', ['get', 'category'], 'ongeval', 7.5, 'file', 7.5, 6],
            15,
            9.5,
          ],
          'circle-color': [
            'match',
            ['get', 'category'],
            'ongeval',
            '#e31a1c',
            'file',
            '#b10026',
            'hinder',
            '#ff7f00',
            'afsluiting',
            '#6a3d9a',
            'rijstrook',
            '#1f78b4',
            'werkzaamheden',
            '#38bdf8',
            'snelheid',
            '#33a02c',
            'omleiding',
            '#b15928',
            '#7a7a7a',
          ],
          'circle-stroke-color': '#060e0a',
          'circle-stroke-width': 1.8,
          'circle-opacity': 0.96,
        },
      });

      // 7. Beweegbare bruggen (open, gepland & dicht)
      map.addSource('ndw-bridges', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      map.addLayer({
        id: 'ndw-bridges-halo',
        type: 'circle',
        source: 'ndw-bridges',
        filter: ['==', ['get', 'state'], 'active'],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 9, 12, 13.5],
          'circle-color': 'rgba(56, 189, 248, 0.24)',
          'circle-stroke-color': '#38bdf8',
          'circle-stroke-width': 1.2,
        },
      });

      map.addLayer({
        id: 'ndw-bridges-layer',
        type: 'circle',
        source: 'ndw-bridges',
        paint: {
          'circle-radius': [
            'match',
            ['get', 'state'],
            'active',
            6.8,
            'upcoming',
            5.6,
            4.8,
          ],
          'circle-color': [
            'match',
            ['get', 'state'],
            'active',
            '#38bdf8',
            'upcoming',
            '#fbbf24',
            '#0d2118',
          ],
          'circle-stroke-color': [
            'match',
            ['get', 'state'],
            'active',
            '#060e0a',
            'upcoming',
            '#060e0a',
            '#10b981',
          ],
          'circle-stroke-width': [
            'match',
            ['get', 'state'],
            'closed',
            2.1,
            1.8,
          ],
          'circle-opacity': [
            'match',
            ['get', 'state'],
            'active',
            0.98,
            'upcoming',
            0.92,
            0.92,
          ],
        },
      });

      // 8. NDW DRIP's
      map.addSource('ndw-drips', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      map.addLayer({
        id: 'ndw-drips-layer',
        type: 'symbol',
        source: 'ndw-drips',
        layout: {
          'icon-image': ['case', ['==', ['get', 'has_display'], true], 'drip-active', 'drip-blank'],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 7, 0.6, 11, 0.82, 14, 1.0],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });

      if (!hashView) {
        map.fitBounds(bounds, { padding: 48, maxZoom: 11.6, duration: 0 });
      }

      // Hover interaction across all NDW layers
      map.on('mousemove', (e: MapLayerMouseEvent) => {
        const hits = map.queryRenderedFeatures(e.point, {
          layers: INTERACTIVE_LAYERS.filter((id) => Boolean(map.getLayer(id))),
        });

        if (!hits.length) {
          map.getCanvas().style.cursor = '';
          hoverPopup.remove();
          return;
        }

        map.getCanvas().style.cursor = 'pointer';
        const feat = hits[0];
        const props = (feat.properties || {}) as Record<string, any>;
        if (selectedIdRef.current === `${props.layer}:${props.id}`) {
          hoverPopup.remove();
          return;
        }
        const html = buildHoverPopupHtml(props);
        if (html) {
          hoverPopup.setLngLat(e.lngLat).setHTML(html).addTo(map);
        }
      });

      map.on('mouseout', () => {
        hoverPopup.remove();
      });

      // Click opens pinned waarisdetreinmap-style popup (with "Details" button for full drawer)
      map.on('click', (e: MapLayerMouseEvent) => {
        const hits = map.queryRenderedFeatures(e.point, {
          layers: INTERACTIVE_LAYERS.filter((id) => Boolean(map.getLayer(id))),
        });
        if (!hits.length) {
          onSelectRef.current(null);
          return;
        }
        const feat = hits[0];
        const props = (feat.properties || {}) as Record<string, any>;
        const fullProps = featureLookupRef.current.get(`${props.layer}:${props.id}`);
        if (fullProps) {
          const anchorLngLat: [number, number] =
            feat.geometry.type === 'Point' && Array.isArray((feat.geometry as any).coordinates)
              ? [(feat.geometry as any).coordinates[0], (feat.geometry as any).coordinates[1]]
              : [e.lngLat.lng, e.lngLat.lat];
          hoverPopup.remove();
          onSelectRef.current({
            properties: fullProps,
            lngLat: anchorLngLat,
          });
        }
      });

      setMapReady(true);
    });

    mapRef.current = map;

    return () => {
      hoverPopup.remove();
      clickPopup.remove();
      map.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, []);

  // Sync pinned click popup with selectedItem (including live refresh updates)
  useEffect(() => {
    if (!mapReady || !mapRef.current || !clickPopupRef.current) return;
    const map = mapRef.current;
    const popup = clickPopupRef.current;

    if (!selectedItem) {
      suppressCloseRef.current = true;
      popup.remove();
      suppressCloseRef.current = false;
      return;
    }

    hoverPopupRef.current?.remove();
    const latestProps =
      featureLookupRef.current.get(`${selectedItem.properties.layer}:${selectedItem.properties.id}`) ||
      selectedItem.properties;

    suppressCloseRef.current = true;
    popup
      .setLngLat(selectedItem.lngLat)
      .setHTML(buildClickPopupHtml(latestProps))
      .addTo(map);
    suppressCloseRef.current = false;

    const btn = popup.getElement()?.querySelector('[data-open-drawer="true"]');
    if (btn) {
      const handleOpen = (ev: Event) => {
        ev.stopPropagation();
        onOpenDetailDrawerRef.current();
      };
      btn.addEventListener('click', handleOpen);
      return () => {
        btn.removeEventListener('click', handleOpen);
      };
    }
  }, [selectedItem, filteredData, mapReady]);

  // Sync GM1708 boundary + adjacent boundaries
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const bSrc = mapRef.current.getSource('steenwijkerland-boundary') as GeoJSONSource | undefined;
    if (bSrc) bSrc.setData(boundary as any);
    const adjSrc = mapRef.current.getSource('adjacent-boundaries') as GeoJSONSource | undefined;
    if (adjSrc && adjacentBoundaries) adjSrc.setData(adjacentBoundaries as any);
  }, [boundary, adjacentBoundaries, mapReady]);

  // Sync all NDW GeoJSON sources
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const m = mapRef.current;

    (m.getSource('ndw-sit-points') as GeoJSONSource | undefined)?.setData(filteredData.sitPoints as any);
    (m.getSource('ndw-sit-lines') as GeoJSONSource | undefined)?.setData(filteredData.sitLines as any);
    (m.getSource('ndw-bridges') as GeoJSONSource | undefined)?.setData(filteredData.bridges as any);
    (m.getSource('ndw-tt-delayed') as GeoJSONSource | undefined)?.setData(filteredData.ttDelayed as any);
    (m.getSource('ndw-coverage-lines') as GeoJSONSource | undefined)?.setData(filteredData.covLines as any);
    (m.getSource('ndw-coverage-sensors') as GeoJSONSource | undefined)?.setData(filteredData.covSensors as any);
    (m.getSource('ndw-speeds') as GeoJSONSource | undefined)?.setData(filteredData.speeds as any);
    (m.getSource('ndw-drips') as GeoJSONSource | undefined)?.setData(filteredData.drips as any);
  }, [filteredData, mapReady]);

  // Basemap switcher
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const m = mapRef.current;
    if (m.getLayer('pdok-grijs-layer')) {
      m.setLayoutProperty('pdok-grijs-layer', 'visibility', basemap === 'pdok' ? 'visible' : 'none');
    }
    if (m.getLayer('esri-satelliet-layer')) {
      m.setLayoutProperty(
        'esri-satelliet-layer',
        'visibility',
        basemap === 'satellite' ? 'visible' : 'none'
      );
    }
  }, [basemap, mapReady]);

  // Re-center on Steenwijkerland GM1708 when requested
  useEffect(() => {
    if (!mapReady || !mapRef.current || focusGm1708Trigger === 0) return;
    const bounds = computeBoundaryBounds(boundary);
    mapRef.current.fitBounds(bounds, { padding: 48, maxZoom: 11.8, duration: 650 });
  }, [focusGm1708Trigger, boundary, mapReady]);

  // Fly to searched feature
  useEffect(() => {
    if (!mapReady || !mapRef.current || !flyToTarget) return;
    mapRef.current.flyTo({
      center: flyToTarget.lngLat,
      zoom: Math.max(mapRef.current.getZoom(), 12.8),
      duration: 650,
    });
  }, [flyToTarget, mapReady]);

  return (
    <div className="relative flex-1 w-full h-full overflow-hidden bg-[var(--bg-main)]">
      <div ref={containerRef} className="w-full h-full" />

      {/* Kaartachtergrond & GM1708 snelknop (rechtsboven) */}
      <div className="absolute top-3 right-3 z-20 flex flex-col items-end gap-1.5 select-none">
        <div className="flex items-center bg-[var(--bg-card)]/95 border border-[var(--border-subtle)] rounded-[4px] p-0.5 shadow-xl text-[11px] font-semibold">
          <Layers className="w-3.5 h-3.5 text-[var(--text-muted)] mx-1.5 shrink-0" />
          {(
            [
              { id: 'dark', label: 'Donker' },
              { id: 'pdok', label: 'PDOK' },
              { id: 'satellite', label: 'Satelliet' },
            ] as const
          ).map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => setBasemap(b.id)}
              className={`px-2 py-1 rounded-[3px] transition-colors cursor-pointer whitespace-nowrap ${
                basemap === b.id
                  ? 'bg-[var(--bg-elevated)] text-[var(--accent-gold-bright)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
              }`}
            >
              {b.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => {
            if (!mapRef.current) return;
            const bounds = computeBoundaryBounds(boundary);
            mapRef.current.fitBounds(bounds, { padding: 48, maxZoom: 11.8, duration: 600 });
          }}
          className="px-2.5 py-1.5 rounded-[4px] bg-[var(--bg-card)]/95 hover:bg-[var(--bg-card-hover)] border border-[var(--border-subtle)] hover:border-[var(--border-focus)] text-[11px] font-semibold text-[var(--status-blue)] flex items-center gap-1.5 shadow-xl cursor-pointer transition-colors"
          title="Zoom naar gemeentegrens Steenwijkerland (GM1708)"
        >
          <Compass className="w-3.5 h-3.5" />
          <span>Centreer GM1708</span>
        </button>
      </div>
    </div>
  );
};
