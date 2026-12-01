import fs from 'node:fs';
import path from 'node:path';
import {
  NdwAnomalyEventSummary,
  NdwAnomalyKind,
  NdwAnomalySeverity,
  NdwBridgeLogPoint,
  NdwBridgeProperties,
  NdwExportDataset,
  NdwGeoJsonCollection,
  NdwHistorySnapshot,
  NdwHistoryStatsResponse,
  NdwMeetpuntLogSummary,
  NdwSituationLogPoint,
  NdwSituationProperties,
  NdwSpeedLogPoint,
  NdwSpeedProperties,
  NdwStatsPeriod,
  NdwStatsTrendBucket,
  NdwTimelineBucket,
  NdwTimelineResponse,
  NdwTrafficAnomaly,
  NdwTravelTimeLogPoint,
  NdwTravelTimeProperties,
  SITUATION_CATEGORY_MAP,
} from '../types/ndw';

const MAX_RETENTION_DAYS = 90;
const MAX_SNAPSHOTS_IN_MEMORY = 135_000; // ~93 days of 1-minute snapshots

function round5(n: number): number {
  return Math.round(n * 1e5) / 1e5;
}

function getFeatureMidpoint(
  geom:
    | { type: 'Point'; coordinates: [number, number] }
    | { type: 'LineString'; coordinates: Array<[number, number]> }
): [number, number] {
  if (geom.type === 'Point') return [round5(geom.coordinates[0]), round5(geom.coordinates[1])];
  const coords = geom.coordinates;
  if (!coords.length) return [6.118, 52.787];
  const mid = coords[Math.floor(coords.length / 2)] || coords[0];
  return [round5(mid[0]), round5(mid[1])];
}

function getAmsterdamCalendarParts(ts: number): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  date: string;
  yearMonth: string;
  yearWeek: string;
} {
  const d = new Date(ts);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Amsterdam',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);

  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hour = get('hour') % 24;
  const minute = get('minute');

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const date = `${year}-${pad2(month)}-${pad2(day)}`;
  const yearMonth = `${year}-${pad2(month)}`;

  // ISO 8601 week calculation on local Amsterdam calendar date
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  const dayNum = utcDate.getUTCDay() || 7;
  utcDate.setUTCDate(utcDate.getUTCDate() + 4 - dayNum);
  const isoYear = utcDate.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const isoWeek = Math.ceil(((utcDate.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  const yearWeek = `${isoYear}-W${pad2(isoWeek)}`;

  return { year, month, day, hour, minute, date, yearMonth, yearWeek };
}

export function inferRoadLabel(name: string, id: string): string {
  const text = `${name} ${id}`.toUpperCase();
  const explicitRoad = text.match(/\b([AN]\d{1,3})\b/);
  if (explicitRoad) return explicitRoad[1];
  if (/^032[A-Z0-9]/i.test(name) || /RWS01_MONIBAS_032|RWSTI/.test(text) && /032/.test(text)) {
    return 'A32';
  }
  const nMatch = text.match(/(N331|N333|N334|N761|N351|N375|A32)/);
  if (nMatch) return nMatch[1];
  return 'GM1708';
}

function classifySpeedAnomaly(
  road: string,
  speedKmh: number | null,
  flowVph: number | null,
  lanes: number | null
): {
  tag: NdwSpeedLogPoint['anomaly'];
  kind: NdwAnomalyKind | null;
  severity: NdwAnomalySeverity | null;
  detail: string;
} {
  const isHighway = road === 'A32' || road.startsWith('A');
  const severeSpeedThreshold = isHighway ? 55 : 35;
  const dropSpeedThreshold = isHighway ? 75 : 55;
  const highFlowThreshold = lanes && lanes >= 2 ? 2200 : 1100;

  if (speedKmh !== null && speedKmh > 0 && speedKmh < severeSpeedThreshold) {
    return {
      tag: 'severe_speed_drop',
      kind: 'speed_drop',
      severity: 'critical',
      detail: `Sterke snelheidsdaling: ${speedKmh} km/u (drempel <${severeSpeedThreshold} km/u op ${road})${flowVph !== null ? ` · ${flowVph} vtg/u` : ''}`,
    };
  }
  if (speedKmh !== null && speedKmh > 0 && speedKmh < dropSpeedThreshold) {
    return {
      tag: 'speed_drop',
      kind: 'speed_drop',
      severity: 'high',
      detail: `Verlaagde rijsnelheid: ${speedKmh} km/u (drempel <${dropSpeedThreshold} km/u op ${road})${flowVph !== null ? ` · ${flowVph} vtg/u` : ''}`,
    };
  }
  if (flowVph !== null && flowVph >= highFlowThreshold) {
    return {
      tag: 'high_flow',
      kind: 'high_flow',
      severity: 'medium',
      detail: `Hoge verkeersintensiteit: ${flowVph} vtg/u (drempel ≥${highFlowThreshold} vtg/u op ${road})${speedKmh !== null ? ` · ${speedKmh} km/u` : ''}`,
    };
  }
  return { tag: 'none', kind: null, severity: null, detail: '' };
}

function severityRank(sev: NdwAnomalySeverity): number {
  if (sev === 'critical') return 3;
  if (sev === 'high') return 2;
  return 1;
}

/**
 * RFC 4180 CSV cell escaping + Excel/Calc formula-injection neutralization.
 */
function csvEscape(val: unknown): string {
  if (val === null || val === undefined) return '';
  let str = String(val).replace(/\r?\n/g, ' ').trim();
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (str.includes(';') || str.includes('"') || str.includes(',')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function aggregateAnomalyEvents(snapshots: NdwHistorySnapshot[]): NdwAnomalyEventSummary[] {
  const GAP_MS = 20 * 60_000;
  const activeByKey = new Map<string, NdwAnomalyEventSummary>();
  const finished: NdwAnomalyEventSummary[] = [];

  for (const snap of snapshots) {
    for (const a of snap.anomalies) {
      const key = `${a.kind}::${a.ref_id}`;
      const existing = activeByKey.get(key);
      if (existing && a.ts - existing.last_ts <= GAP_MS) {
        existing.last_ts = Math.max(existing.last_ts, a.ts);
        existing.samples += 1;
        if (severityRank(a.severity) > severityRank(existing.severity)) {
          existing.severity = a.severity;
        }
        // Track peak anomaly value (lowest speed for speed_drop, highest value for others)
        const isBetterPeak =
          a.metric_value !== null &&
          (existing.peak_value === null ||
            (a.kind === 'speed_drop'
              ? a.metric_value < existing.peak_value
              : a.metric_value > existing.peak_value));
        if (isBetterPeak) {
          existing.peak_value = a.metric_value;
          existing.peak_ts = a.ts;
          existing.detail = a.detail;
        }
      } else {
        if (existing) finished.push(existing);
        activeByKey.set(key, {
          id: `${a.kind}_${a.ref_id}_${a.ts}`,
          kind: a.kind,
          severity: a.severity,
          ref_id: a.ref_id,
          title: a.title,
          road: a.road,
          detail: a.detail,
          first_ts: a.ts,
          last_ts: a.ts,
          peak_ts: a.ts,
          samples: 1,
          peak_value: a.metric_value,
          metric_unit: a.metric_unit,
          lon: a.lon,
          lat: a.lat,
        });
      }
    }
  }

  for (const ev of activeByKey.values()) {
    finished.push(ev);
  }

  finished.sort((a, b) => {
    if (b.peak_ts !== a.peak_ts) return b.peak_ts - a.peak_ts;
    return severityRank(b.severity) - severityRank(a.severity);
  });

  return finished;
}

export class NdwHistoryStore {
  private readonly historyFile: string;
  private snapshotsById = new Map<string, NdwHistorySnapshot>();
  private sortedSnapshots: NdwHistorySnapshot[] = [];
  private isDirty = false;
  private lastCompactMs = 0;

  constructor(cacheDir: string) {
    const safeDir = path.resolve(cacheDir);
    fs.mkdirSync(safeDir, { recursive: true });
    this.historyFile = path.resolve(safeDir, 'gm1708-history.jsonl');
    if (!this.historyFile.startsWith(safeDir + path.sep)) {
      throw new Error('Ongeldig archiefpad voor GM1708-historie');
    }
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.historyFile)) return;
    try {
      const raw = fs.readFileSync(this.historyFile, 'utf8');
      const lines = raw.split('\n');
      const cutoffMs = Date.now() - MAX_RETENTION_DAYS * 86_400_000;
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as NdwHistorySnapshot;
          if (
            parsed &&
            parsed.municipality_code === 'GM1708' &&
            typeof parsed.id === 'string' &&
            Number.isFinite(parsed.ts) &&
            parsed.ts >= cutoffMs
          ) {
            this.snapshotsById.set(parsed.id, parsed);
          }
        } catch {
          // Skip malformed line safely
        }
      }
      this.rebuildSortedIndex();
    } catch (err) {
      console.error('Fout bij laden GM1708-verkeershistorie:', err);
    }
  }

  private rebuildSortedIndex(): void {
    const cutoffMs = Date.now() - MAX_RETENTION_DAYS * 86_400_000;
    const list: NdwHistorySnapshot[] = [];
    for (const [id, snap] of this.snapshotsById.entries()) {
      if (snap.ts < cutoffMs) {
        this.snapshotsById.delete(id);
        continue;
      }
      list.push(snap);
    }
    list.sort((a, b) => a.ts - b.ts);
    if (list.length > MAX_SNAPSHOTS_IN_MEMORY) {
      const excess = list.length - MAX_SNAPSHOTS_IN_MEMORY;
      const dropped = list.splice(0, excess);
      for (const d of dropped) this.snapshotsById.delete(d.id);
    }
    this.sortedSnapshots = list;
    this.isDirty = false;
  }

  private getSorted(): NdwHistorySnapshot[] {
    if (this.isDirty) this.rebuildSortedIndex();
    return this.sortedSnapshots;
  }

  private persistCompact(): void {
    try {
      const snaps = this.getSorted();
      const tmpFile = `${this.historyFile}.tmp`;
      const payload = snaps.map((s) => JSON.stringify(s)).join('\n') + (snaps.length ? '\n' : '');
      fs.writeFileSync(tmpFile, payload, 'utf8');
      fs.renameSync(tmpFile, this.historyFile);
      this.lastCompactMs = Date.now();
    } catch (err) {
      console.error('Fout bij opslaan GM1708-verkeershistorie:', err);
    }
  }

  /**
   * Records a strict GM1708-only snapshot from the latest NDW GeoJSON layers.
   * Anything outside the Steenwijkerland (GM1708) polygon is strictly ignored.
   */
  public recordFromLayers(params: {
    speeds: NdwGeoJsonCollection<NdwSpeedProperties>;
    traveltimes: NdwGeoJsonCollection<NdwTravelTimeProperties>;
    situations: NdwGeoJsonCollection<NdwSituationProperties>;
    bridges: NdwGeoJsonCollection<NdwBridgeProperties>;
    capturedAtMs?: number;
  }): NdwHistorySnapshot | null {
    const nowMs = params.capturedAtMs ?? Date.now();
    // Align to 1-minute bucket so repeated polls within the same minute update cleanly
    const minuteMs = Math.floor(nowMs / 60_000) * 60_000;
    const snapId = `snap_${minuteMs}`;
    const iso = new Date(minuteMs).toISOString();
    const cal = getAmsterdamCalendarParts(minuteMs);

    const anomalies: NdwTrafficAnomaly[] = [];

    // 1. GM1708 Meetpunten (snelheden & intensiteiten)
    const gmSpeeds: NdwSpeedLogPoint[] = [];
    let speedSum = 0;
    let activeSpeedSites = 0;
    let minSpeed: number | null = null;
    let maxFlow: number | null = null;
    let totalFlow = 0;

    for (const f of params.speeds.features) {
      if (!f.properties.in_gm1708) continue; // STRICT GM1708 POLYGON FILTER
      const p = f.properties;
      const [lon, lat] = getFeatureMidpoint(f.geometry);
      const road = inferRoadLabel(p.name, p.id);
      const anomalyCheck = classifySpeedAnomaly(road, p.speed_kmh, p.flow_vph, p.lanes);

      if (p.speed_kmh !== null && Number.isFinite(p.speed_kmh) && p.speed_kmh > 0) {
        speedSum += p.speed_kmh;
        activeSpeedSites++;
        if (minSpeed === null || p.speed_kmh < minSpeed) minSpeed = p.speed_kmh;
      }
      if (p.flow_vph !== null && Number.isFinite(p.flow_vph) && p.flow_vph >= 0) {
        totalFlow += p.flow_vph;
        if (maxFlow === null || p.flow_vph > maxFlow) maxFlow = p.flow_vph;
      }

      gmSpeeds.push({
        id: p.id,
        name: p.name,
        road,
        speed_kmh: p.speed_kmh,
        flow_vph: p.flow_vph,
        lanes: p.lanes,
        bearing: p.bearing,
        lon,
        lat,
        anomaly: anomalyCheck.tag,
      });

      if (anomalyCheck.kind && anomalyCheck.severity) {
        anomalies.push({
          id: `${snapId}_sp_${p.id}`,
          ts: minuteMs,
          iso,
          kind: anomalyCheck.kind,
          severity: anomalyCheck.severity,
          ref_id: p.id,
          title: `Meetpunt ${p.name}`,
          road,
          detail: anomalyCheck.detail,
          metric_value: anomalyCheck.kind === 'speed_drop' ? p.speed_kmh : p.flow_vph,
          metric_unit: anomalyCheck.kind === 'speed_drop' ? 'km/u' : 'vtg/u',
          lon,
          lat,
        });
      }
    }

    // 2. GM1708 Reistijden & Vertragingen
    const gmTravelTimes: NdwTravelTimeLogPoint[] = [];
    let delayedTraveltimes = 0;
    let maxDelayRatio: number | null = null;

    for (const f of params.traveltimes.features) {
      if (!f.properties.in_gm1708) continue; // STRICT GM1708 POLYGON FILTER
      const p = f.properties;
      const [lon, lat] = getFeatureMidpoint(f.geometry);
      if (maxDelayRatio === null || p.ratio > maxDelayRatio) {
        maxDelayRatio = p.ratio;
      }
      if (p.delayed) {
        delayedTraveltimes++;
        const sev: NdwAnomalySeverity =
          p.ratio >= 3.0 ? 'critical' : p.ratio >= 2.0 ? 'high' : 'medium';
        const road = inferRoadLabel(p.name, p.id);
        anomalies.push({
          id: `${snapId}_tt_${p.id}`,
          ts: minuteMs,
          iso,
          kind: 'traveltime_delay',
          severity: sev,
          ref_id: p.id,
          title: p.name.replace(/_/g, ' '),
          road,
          detail: `Reistijdvertraging ${p.ratio.toFixed(1).replace('.', ',')}× normaal (+${Math.round(p.delay_s / 60)} min · ${p.duration_s}s i.p.v. ${p.normal_s}s)`,
          metric_value: p.ratio,
          metric_unit: '× normaal',
          lon,
          lat,
        });
      }
      // Keep delayed trajectories + up to 60 GM1708 trajectories for complete replay
      if (p.delayed || gmTravelTimes.length < 60) {
        gmTravelTimes.push({
          id: p.id,
          name: p.name,
          duration_s: p.duration_s,
          normal_s: p.normal_s,
          delay_s: p.delay_s,
          ratio: p.ratio,
          speed_kmh: p.speed_kmh,
          delayed: p.delayed,
          lon,
          lat,
        });
      }
    }

    // 3. GM1708 Actuele Situaties
    const gmSituations: NdwSituationLogPoint[] = [];
    for (const f of params.situations.features) {
      if (!f.properties.in_gm1708) continue; // STRICT GM1708 POLYGON FILTER
      const p = f.properties;
      const [lon, lat] = getFeatureMidpoint(f.geometry);
      gmSituations.push({
        id: p.id,
        category: p.category,
        title: p.title,
        road: p.road || inferRoadLabel(p.title, p.id),
        description: p.description,
        severity: p.severity,
        source: p.source,
        start_time: p.start_time,
        end_time: p.end_time,
        lon,
        lat,
        geom_kind: p.geom_kind,
      });

      if (p.category !== 'overig') {
        const sev: NdwAnomalySeverity =
          p.category === 'ongeval' || p.category === 'file'
            ? 'critical'
            : p.category === 'afsluiting' || p.category === 'rijstrook'
            ? 'high'
            : 'medium';
        const catMeta = SITUATION_CATEGORY_MAP[p.category];
        anomalies.push({
          id: `${snapId}_sit_${p.id}`,
          ts: minuteMs,
          iso,
          kind: 'situation',
          severity: sev,
          ref_id: p.id,
          title: p.title,
          road: p.road || inferRoadLabel(p.title, p.id),
          detail: `${catMeta?.label || p.category}: ${p.description}`,
          metric_value: p.speed_limit_kmh,
          metric_unit: p.speed_limit_kmh ? 'km/u' : '',
          lon,
          lat,
        });
      }
    }

    // 4. GM1708 Brugopeningen (alleen open/gepland loggen in 1-minuut verkeerssnapshots)
    const gmBridges: NdwBridgeLogPoint[] = [];
    let activeBridges = 0;
    for (const f of params.bridges.features) {
      if (!f.properties.in_gm1708) continue; // STRICT GM1708 POLYGON FILTER
      const p = f.properties;
      if (p.state === 'closed') continue;
      const [lon, lat] = getFeatureMidpoint(f.geometry);
      gmBridges.push({
        id: p.id,
        title: p.title,
        ris_code: p.ris_code,
        state: p.state,
        start_time: p.start_time,
        end_time: p.end_time,
        duration_min: p.duration_min,
        lon,
        lat,
      });
      if (p.state === 'active') {
        activeBridges++;
        anomalies.push({
          id: `${snapId}_br_${p.id}`,
          ts: minuteMs,
          iso,
          kind: 'bridge',
          severity: 'medium',
          ref_id: p.id,
          title: p.title,
          road: 'Brug GM1708',
          detail: `Actieve brugopening${p.duration_min ? ` (~${p.duration_min} min)` : ''}`,
          metric_value: p.duration_min,
          metric_unit: p.duration_min ? 'min' : '',
          lon,
          lat,
        });
      }
    }

    // Skip recording empty snapshot before initial feeds have loaded
    if (
      gmSpeeds.length === 0 &&
      gmTravelTimes.length === 0 &&
      gmSituations.length === 0 &&
      gmBridges.length === 0
    ) {
      return null;
    }

    const snapshot: NdwHistorySnapshot = {
      id: snapId,
      municipality_code: 'GM1708',
      ts: minuteMs,
      iso,
      date: cal.date,
      yearMonth: cal.yearMonth,
      yearWeek: cal.yearWeek,
      speeds: gmSpeeds,
      traveltimes: gmTravelTimes,
      situations: gmSituations,
      bridges: gmBridges,
      anomalies,
      summary: {
        speed_sites_count: gmSpeeds.length,
        active_speed_sites: activeSpeedSites,
        avg_speed_kmh: activeSpeedSites > 0 ? Math.round(speedSum / activeSpeedSites) : null,
        min_speed_kmh: minSpeed,
        max_flow_vph: maxFlow,
        total_flow_vph: totalFlow,
        delayed_traveltimes: delayedTraveltimes,
        max_delay_ratio: maxDelayRatio,
        active_situations: gmSituations.length,
        active_bridges: activeBridges,
        anomaly_count: anomalies.length,
      },
    };

    const existed = this.snapshotsById.has(snapId);
    this.snapshotsById.set(snapId, snapshot);
    this.isDirty = true;

    try {
      if (!existed) {
        fs.appendFileSync(this.historyFile, JSON.stringify(snapshot) + '\n', 'utf8');
      } else if (Date.now() - this.lastCompactMs > 5 * 60_000) {
        this.persistCompact();
      } else {
        fs.appendFileSync(this.historyFile, JSON.stringify(snapshot) + '\n', 'utf8');
      }
    } catch (err) {
      console.error('Fout bij schrijven GM1708-snapshot:', err);
    }

    return snapshot;
  }

  public getArchiveMeta(): {
    totalSnapshots: number;
    earliestTs: number | null;
    latestTs: number | null;
  } {
    const snaps = this.getSorted();
    return {
      totalSnapshots: snaps.length,
      earliestTs: snaps.length > 0 ? snaps[0].ts : null,
      latestTs: snaps.length > 0 ? snaps[snaps.length - 1].ts : null,
    };
  }

  public queryTimeline(startMs: number, endMs: number): NdwTimelineResponse {
    const all = this.getSorted();
    const safeStart = Math.min(startMs, endMs);
    const safeEnd = Math.max(startMs, endMs);

    const filtered = all.filter((s) => s.ts >= safeStart && s.ts <= safeEnd);

    // 48 histogram buckets across the selected time window
    const BUCKET_COUNT = 48;
    const span = Math.max(60_000, safeEnd - safeStart);
    const bucketWidth = span / BUCKET_COUNT;
    const buckets: NdwTimelineBucket[] = [];

    for (let i = 0; i < BUCKET_COUNT; i++) {
      const bStart = Math.floor(safeStart + i * bucketWidth);
      const bEnd = i === BUCKET_COUNT - 1 ? safeEnd : Math.floor(safeStart + (i + 1) * bucketWidth);
      buckets.push({
        startMs: bStart,
        endMs: bEnd,
        snapshotCount: 0,
        anomalyCount: 0,
        severeCount: 0,
        avgSpeedKmh: null,
        maxFlowVph: null,
      });
    }

    const bucketSpeedSums = new Array<number>(BUCKET_COUNT).fill(0);
    const bucketSpeedCounts = new Array<number>(BUCKET_COUNT).fill(0);

    for (const s of filtered) {
      const idx = Math.min(
        BUCKET_COUNT - 1,
        Math.max(0, Math.floor((s.ts - safeStart) / bucketWidth))
      );
      const b = buckets[idx];
      b.snapshotCount += 1;
      b.anomalyCount += s.summary.anomaly_count;
      const severe = s.anomalies.filter((a) => a.severity === 'critical' || a.severity === 'high').length;
      b.severeCount += severe;
      if (s.summary.avg_speed_kmh !== null) {
        bucketSpeedSums[idx] += s.summary.avg_speed_kmh;
        bucketSpeedCounts[idx] += 1;
      }
      if (
        s.summary.max_flow_vph !== null &&
        (b.maxFlowVph === null || s.summary.max_flow_vph > b.maxFlowVph)
      ) {
        b.maxFlowVph = s.summary.max_flow_vph;
      }
    }

    for (let i = 0; i < BUCKET_COUNT; i++) {
      if (bucketSpeedCounts[i] > 0) {
        buckets[i].avgSpeedKmh = Math.round(bucketSpeedSums[i] / bucketSpeedCounts[i]);
      }
    }

    // Smartly cap returned snapshots to max 360 for smooth browser playback while preserving peak anomalies
    let replaySnapshots = filtered;
    const MAX_RETURNED = 360;
    if (filtered.length > MAX_RETURNED) {
      const stride = filtered.length / MAX_RETURNED;
      const selected: NdwHistorySnapshot[] = [];
      for (let i = 0; i < MAX_RETURNED; i++) {
        const segStart = Math.floor(i * stride);
        const segEnd = Math.min(filtered.length, Math.floor((i + 1) * stride));
        let best = filtered[segStart];
        for (let j = segStart + 1; j < segEnd; j++) {
          if (filtered[j].summary.anomaly_count > best.summary.anomaly_count) {
            best = filtered[j];
          }
        }
        selected.push(best);
      }
      replaySnapshots = selected;
    }

    const anomalies = aggregateAnomalyEvents(filtered);

    return {
      range: { startMs: safeStart, endMs: safeEnd },
      snapshots: replaySnapshots,
      buckets,
      anomalies: anomalies.slice(0, 200),
      archive: this.getArchiveMeta(),
    };
  }

  private selectSnapshotsForPeriod(
    period: NdwStatsPeriod,
    weekKey?: string | null,
    monthKey?: string | null
  ): {
    snapshots: NdwHistorySnapshot[];
    periodLabel: string;
    selectedWeek: string | null;
    selectedMonth: string | null;
    availableWeeks: string[];
    availableMonths: string[];
  } {
    const all = this.getSorted();
    const weeksSet = new Set<string>();
    const monthsSet = new Set<string>();
    for (const s of all) {
      if (s.yearWeek) weeksSet.add(s.yearWeek);
      if (s.yearMonth) monthsSet.add(s.yearMonth);
    }
    const availableWeeks = Array.from(weeksSet).sort().reverse();
    const availableMonths = Array.from(monthsSet).sort().reverse();

    const nowMs = Date.now();
    let snapshots = all;
    let periodLabel = 'Alle historie (GM1708)';
    let selectedWeek: string | null = null;
    let selectedMonth: string | null = null;

    if (period === 'day') {
      const cutoff = nowMs - 24 * 3_600_000;
      snapshots = all.filter((s) => s.ts >= cutoff);
      periodLabel = 'Afgelopen 24 uur (Per dag)';
    } else if (period === 'week') {
      const cutoff = nowMs - 7 * 86_400_000;
      snapshots = all.filter((s) => s.ts >= cutoff);
      periodLabel = 'Afgelopen 7 dagen (Per week)';
    } else if (period === 'month') {
      const cutoff = nowMs - 30 * 86_400_000;
      snapshots = all.filter((s) => s.ts >= cutoff);
      periodLabel = 'Afgelopen 30 dagen (Per maand)';
    } else if (period === 'weeknum') {
      selectedWeek =
        weekKey && availableWeeks.includes(weekKey)
          ? weekKey
          : availableWeeks[0] || getAmsterdamCalendarParts(nowMs).yearWeek;
      snapshots = all.filter((s) => s.yearWeek === selectedWeek);
      periodLabel = `Week ${selectedWeek}`;
    } else if (period === 'monthnum') {
      selectedMonth =
        monthKey && availableMonths.includes(monthKey)
          ? monthKey
          : availableMonths[0] || getAmsterdamCalendarParts(nowMs).yearMonth;
      snapshots = all.filter((s) => s.yearMonth === selectedMonth);
      periodLabel = `Maand ${selectedMonth}`;
    }

    return {
      snapshots,
      periodLabel,
      selectedWeek,
      selectedMonth,
      availableWeeks,
      availableMonths,
    };
  }

  public computeStats(
    period: NdwStatsPeriod,
    weekKey?: string | null,
    monthKey?: string | null
  ): NdwHistoryStatsResponse {
    const sel = this.selectSnapshotsForPeriod(period, weekKey, monthKey);
    const snaps = sel.snapshots;

    const meetpuntMap = new Map<
      string,
      {
        id: string;
        name: string;
        road: string;
        lanes: number | null;
        lon: number;
        lat: number;
        samples: number;
        activeSamples: number;
        speedSum: number;
        minSpeed: number | null;
        maxSpeed: number | null;
        flowSum: number;
        flowSamples: number;
        maxFlow: number | null;
        anomalyCount: number;
        lastSpeed: number | null;
        lastFlow: number | null;
        lastTs: number;
      }
    >();

    let meetpuntSamples = 0;
    let totalAnomalies = 0;
    let totalSpeedSum = 0;
    let totalSpeedCount = 0;
    let globalMinSpeed: number | null = null;
    let globalMaxFlow: number | null = null;
    let globalMaxDelayRatio: number | null = null;

    // Trend buckets: by hour for 'day', by date for week/month/weeknum/monthnum, by yearMonth for 'all'
    const trendMap = new Map<
      string,
      {
        label: string;
        key: string;
        snapshots: number;
        anomalies: number;
        speedSum: number;
        speedCount: number;
        maxFlow: number | null;
      }
    >();

    for (const snap of snaps) {
      totalAnomalies += snap.summary.anomaly_count;
      if (
        snap.summary.max_delay_ratio !== null &&
        (globalMaxDelayRatio === null || snap.summary.max_delay_ratio > globalMaxDelayRatio)
      ) {
        globalMaxDelayRatio = snap.summary.max_delay_ratio;
      }

      const cal = getAmsterdamCalendarParts(snap.ts);
      let tKey = snap.date;
      let tLabel = snap.date.slice(5);
      if (period === 'day') {
        const hh = String(cal.hour).padStart(2, '0');
        tKey = `${snap.date}T${hh}`;
        tLabel = `${hh}:00`;
      } else if (period === 'all') {
        tKey = snap.yearMonth;
        tLabel = snap.yearMonth;
      }
      let tb = trendMap.get(tKey);
      if (!tb) {
        tb = {
          label: tLabel,
          key: tKey,
          snapshots: 0,
          anomalies: 0,
          speedSum: 0,
          speedCount: 0,
          maxFlow: null,
        };
        trendMap.set(tKey, tb);
      }
      tb.snapshots += 1;
      tb.anomalies += snap.summary.anomaly_count;
      if (snap.summary.avg_speed_kmh !== null) {
        tb.speedSum += snap.summary.avg_speed_kmh;
        tb.speedCount += 1;
      }
      if (
        snap.summary.max_flow_vph !== null &&
        (tb.maxFlow === null || snap.summary.max_flow_vph > tb.maxFlow)
      ) {
        tb.maxFlow = snap.summary.max_flow_vph;
      }

      for (const sp of snap.speeds) {
        meetpuntSamples++;
        let mp = meetpuntMap.get(sp.id);
        if (!mp) {
          mp = {
            id: sp.id,
            name: sp.name,
            road: sp.road,
            lanes: sp.lanes,
            lon: sp.lon,
            lat: sp.lat,
            samples: 0,
            activeSamples: 0,
            speedSum: 0,
            minSpeed: null,
            maxSpeed: null,
            flowSum: 0,
            flowSamples: 0,
            maxFlow: null,
            anomalyCount: 0,
            lastSpeed: null,
            lastFlow: null,
            lastTs: 0,
          };
          meetpuntMap.set(sp.id, mp);
        }
        mp.samples += 1;
        if (sp.anomaly !== 'none') mp.anomalyCount += 1;
        if (sp.speed_kmh !== null && sp.speed_kmh > 0) {
          mp.activeSamples += 1;
          mp.speedSum += sp.speed_kmh;
          totalSpeedSum += sp.speed_kmh;
          totalSpeedCount += 1;
          if (mp.minSpeed === null || sp.speed_kmh < mp.minSpeed) mp.minSpeed = sp.speed_kmh;
          if (mp.maxSpeed === null || sp.speed_kmh > mp.maxSpeed) mp.maxSpeed = sp.speed_kmh;
          if (globalMinSpeed === null || sp.speed_kmh < globalMinSpeed) {
            globalMinSpeed = sp.speed_kmh;
          }
        }
        if (sp.flow_vph !== null && sp.flow_vph >= 0) {
          mp.flowSum += sp.flow_vph;
          mp.flowSamples += 1;
          if (mp.maxFlow === null || sp.flow_vph > mp.maxFlow) mp.maxFlow = sp.flow_vph;
          if (globalMaxFlow === null || sp.flow_vph > globalMaxFlow) globalMaxFlow = sp.flow_vph;
        }
        if (snap.ts >= mp.lastTs) {
          mp.lastTs = snap.ts;
          mp.lastSpeed = sp.speed_kmh;
          mp.lastFlow = sp.flow_vph;
        }
      }
    }

    const meetpunten: NdwMeetpuntLogSummary[] = Array.from(meetpuntMap.values())
      .map((mp) => ({
        id: mp.id,
        name: mp.name,
        road: mp.road,
        lanes: mp.lanes,
        lon: mp.lon,
        lat: mp.lat,
        samples: mp.samples,
        activeSamples: mp.activeSamples,
        avgSpeedKmh: mp.activeSamples > 0 ? Math.round(mp.speedSum / mp.activeSamples) : null,
        minSpeedKmh: mp.minSpeed,
        maxSpeedKmh: mp.maxSpeed,
        avgFlowVph: mp.flowSamples > 0 ? Math.round(mp.flowSum / mp.flowSamples) : null,
        maxFlowVph: mp.maxFlow,
        anomalyCount: mp.anomalyCount,
        lastSpeedKmh: mp.lastSpeed,
        lastFlowVph: mp.lastFlow,
        lastTs: mp.lastTs,
      }))
      .sort((a, b) => {
        if (b.anomalyCount !== a.anomalyCount) return b.anomalyCount - a.anomalyCount;
        return (b.maxFlowVph ?? -1) - (a.maxFlowVph ?? -1);
      });

    const events = aggregateAnomalyEvents(snaps);
    const speedDropEvents = events.filter((e) => e.kind === 'speed_drop').length;
    const highFlowEvents = events.filter((e) => e.kind === 'high_flow').length;
    const traveltimeDelayEvents = events.filter((e) => e.kind === 'traveltime_delay').length;
    const situationEvents = events.filter((e) => e.kind === 'situation').length;
    const bridgeEvents = events.filter((e) => e.kind === 'bridge').length;

    const trend: NdwStatsTrendBucket[] = Array.from(trendMap.values())
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((t) => ({
        label: t.label,
        key: t.key,
        snapshots: t.snapshots,
        anomalies: t.anomalies,
        avgSpeedKmh: t.speedCount > 0 ? Math.round(t.speedSum / t.speedCount) : null,
        maxFlowVph: t.maxFlow,
      }));

    return {
      period,
      periodLabel: sel.periodLabel,
      selectedWeek: sel.selectedWeek,
      selectedMonth: sel.selectedMonth,
      availableWeeks: sel.availableWeeks,
      availableMonths: sel.availableMonths,
      archive: this.getArchiveMeta(),
      totals: {
        snapshots: snaps.length,
        meetpuntSamples,
        uniqueMeetpunten: meetpunten.length,
        totalAnomalies,
        anomalyEvents: events.length,
        speedDropEvents,
        highFlowEvents,
        traveltimeDelayEvents,
        situationEvents,
        bridgeEvents,
        avgSpeedKmh: totalSpeedCount > 0 ? Math.round(totalSpeedSum / totalSpeedCount) : null,
        minSpeedKmh: globalMinSpeed,
        maxFlowVph: globalMaxFlow,
        maxDelayRatio: globalMaxDelayRatio,
      },
      meetpunten,
      anomalies: events.slice(0, 250),
      trend,
    };
  }

  public exportCsv(
    period: NdwStatsPeriod,
    weekKey?: string | null,
    monthKey?: string | null,
    dataset: NdwExportDataset = 'all'
  ): { filename: string; content: string } {
    const sel = this.selectSnapshotsForPeriod(period, weekKey, monthKey);
    const snaps = sel.snapshots;
    const slug =
      period === 'weeknum' && sel.selectedWeek
        ? sel.selectedWeek
        : period === 'monthnum' && sel.selectedMonth
        ? sel.selectedMonth
        : period;

    const rows: string[] = [];

    if (dataset === 'speeds') {
      rows.push(
        [
          'gemeente',
          'tijdstip_iso',
          'datum',
          'week',
          'meetpunt_id',
          'meetpunt_naam',
          'weg',
          'snelheid_kmh',
          'intensiteit_vtg_u',
          'rijstroken',
          'richting_graden',
          'afwijking',
          'lon',
          'lat',
        ].join(';')
      );
      for (const s of snaps) {
        for (const sp of s.speeds) {
          rows.push(
            [
              'GM1708',
              s.iso,
              s.date,
              s.yearWeek,
              sp.id,
              sp.name,
              sp.road,
              sp.speed_kmh ?? '',
              sp.flow_vph ?? '',
              sp.lanes ?? '',
              sp.bearing ?? '',
              sp.anomaly,
              sp.lon,
              sp.lat,
            ]
              .map(csvEscape)
              .join(';')
          );
        }
      }
      return {
        filename: `gm1708-ndw-meetpunten-${slug}.csv`,
        content: '\uFEFF' + rows.join('\r\n') + '\r\n',
      };
    }

    if (dataset === 'anomalies') {
      rows.push(
        [
          'gemeente',
          'tijdstip_iso',
          'datum',
          'week',
          'type_afwijking',
          'ernst',
          'referentie_id',
          'titel',
          'weg',
          'waarde',
          'eenheid',
          'omschrijving',
          'lon',
          'lat',
        ].join(';')
      );
      for (const s of snaps) {
        for (const a of s.anomalies) {
          rows.push(
            [
              'GM1708',
              a.iso,
              s.date,
              s.yearWeek,
              a.kind,
              a.severity,
              a.ref_id,
              a.title,
              a.road,
              a.metric_value ?? '',
              a.metric_unit,
              a.detail,
              a.lon,
              a.lat,
            ]
              .map(csvEscape)
              .join(';')
          );
        }
      }
      return {
        filename: `gm1708-ndw-afwijkingen-${slug}.csv`,
        content: '\uFEFF' + rows.join('\r\n') + '\r\n',
      };
    }

    // 'all': Complete unified GM1708 dataset (meetpunten + vertraagde reistijden + situaties + bruggen)
    rows.push(
      [
        'gemeente',
        'tijdstip_iso',
        'datum',
        'week',
        'laag',
        'id',
        'naam_of_titel',
        'weg',
        'snelheid_kmh',
        'intensiteit_vtg_u',
        'reistijd_ratio',
        'afwijking_of_categorie',
        'omschrijving',
        'lon',
        'lat',
      ].join(';')
    );

    for (const s of snaps) {
      for (const sp of s.speeds) {
        rows.push(
          [
            'GM1708',
            s.iso,
            s.date,
            s.yearWeek,
            'meetpunt',
            sp.id,
            sp.name,
            sp.road,
            sp.speed_kmh ?? '',
            sp.flow_vph ?? '',
            '',
            sp.anomaly,
            sp.lanes ? `${sp.lanes} rijstrook/stroken` : '',
            sp.lon,
            sp.lat,
          ]
            .map(csvEscape)
            .join(';')
        );
      }
      for (const tt of s.traveltimes) {
        if (!tt.delayed) continue;
        rows.push(
          [
            'GM1708',
            s.iso,
            s.date,
            s.yearWeek,
            'reistijd_vertraging',
            tt.id,
            tt.name,
            inferRoadLabel(tt.name, tt.id),
            tt.speed_kmh ?? '',
            '',
            tt.ratio,
            'traveltime_delay',
            `Duur ${tt.duration_s}s vs normaal ${tt.normal_s}s (+${tt.delay_s}s)`,
            tt.lon,
            tt.lat,
          ]
            .map(csvEscape)
            .join(';')
        );
      }
      for (const sit of s.situations) {
        rows.push(
          [
            'GM1708',
            s.iso,
            s.date,
            s.yearWeek,
            'situatie',
            sit.id,
            sit.title,
            sit.road,
            '',
            '',
            '',
            sit.category,
            sit.description,
            sit.lon,
            sit.lat,
          ]
            .map(csvEscape)
            .join(';')
        );
      }
      for (const br of s.bridges) {
        rows.push(
          [
            'GM1708',
            s.iso,
            s.date,
            s.yearWeek,
            'brugopening',
            br.id,
            br.title,
            'Brug GM1708',
            '',
            '',
            '',
            br.state,
            br.duration_min ? `Duur ~${br.duration_min} min` : '',
            br.lon,
            br.lat,
          ]
            .map(csvEscape)
            .join(';')
        );
      }
    }

    return {
      filename: `gm1708-ndw-dataset-${slug}.csv`,
      content: '\uFEFF' + rows.join('\r\n') + '\r\n',
    };
  }

  public exportJson(
    period: NdwStatsPeriod,
    weekKey?: string | null,
    monthKey?: string | null,
    dataset: NdwExportDataset = 'all'
  ): { filename: string; payload: Record<string, unknown> } {
    const stats = this.computeStats(period, weekKey, monthKey);
    const sel = this.selectSnapshotsForPeriod(period, weekKey, monthKey);
    const slug =
      period === 'weeknum' && sel.selectedWeek
        ? sel.selectedWeek
        : period === 'monthnum' && sel.selectedMonth
        ? sel.selectedMonth
        : period;

    const snapshotsOut = sel.snapshots.map((s) => {
      if (dataset === 'speeds') {
        return {
          id: s.id,
          ts: s.ts,
          iso: s.iso,
          date: s.date,
          yearWeek: s.yearWeek,
          speeds: s.speeds,
        };
      }
      if (dataset === 'anomalies') {
        return {
          id: s.id,
          ts: s.ts,
          iso: s.iso,
          date: s.date,
          yearWeek: s.yearWeek,
          anomalies: s.anomalies,
        };
      }
      return s;
    });

    return {
      filename: `gm1708-ndw-${dataset}-${slug}.json`,
      payload: {
        source: 'NDW Open Data (DATEX II v3) · Onafhankelijk Steenwijkerland',
        municipality_code: 'GM1708',
        municipality_name: 'Gemeente Steenwijkerland',
        exported_at: new Date().toISOString(),
        dataset,
        period: stats.period,
        period_label: stats.periodLabel,
        totals: stats.totals,
        meetpunten_summary: stats.meetpunten,
        anomaly_events: stats.anomalies,
        snapshots: snapshotsOut,
      },
    };
  }

  public getBackupPayload(options: {
    sinceMs?: number;
    idsOnly?: boolean;
    limitCount?: number;
  }): { total: number; ids?: string[]; snapshots?: NdwHistorySnapshot[] } {
    const all = this.getSorted();
    const filtered =
      options.sinceMs && Number.isFinite(options.sinceMs)
        ? all.filter((s) => s.ts >= options.sinceMs!)
        : all;

    if (options.idsOnly) {
      return {
        total: filtered.length,
        ids: filtered.map((s) => s.id),
      };
    }

    const cap = Math.min(600, Math.max(1, options.limitCount || 300));
    const slice = filtered.slice(-cap);
    return {
      total: filtered.length,
      snapshots: slice,
    };
  }

  public restoreSnapshots(incoming: unknown[]): { accepted: number; total: number } {
    if (!Array.isArray(incoming)) return { accepted: 0, total: this.snapshotsById.size };
    const cutoffMs = Date.now() - MAX_RETENTION_DAYS * 86_400_000;
    let accepted = 0;

    for (const raw of incoming.slice(0, 600)) {
      if (!raw || typeof raw !== 'object') continue;
      const snap = raw as Partial<NdwHistorySnapshot>;
      if (
        snap.municipality_code !== 'GM1708' ||
        typeof snap.id !== 'string' ||
        !/^[a-zA-Z0-9_-]{4,64}$/.test(snap.id) ||
        !Number.isFinite(snap.ts) ||
        Number(snap.ts) < cutoffMs ||
        typeof snap.iso !== 'string' ||
        !Array.isArray(snap.speeds)
      ) {
        continue;
      }
      if (!this.snapshotsById.has(snap.id)) {
        const ts = Number(snap.ts);
        const cal = getAmsterdamCalendarParts(ts);
        const speeds = snap.speeds.slice(0, 80);
        const traveltimes = Array.isArray(snap.traveltimes) ? snap.traveltimes.slice(0, 80) : [];
        const situations = Array.isArray(snap.situations) ? snap.situations.slice(0, 80) : [];
        const bridges = Array.isArray(snap.bridges) ? snap.bridges.slice(0, 40) : [];
        const anomalies = Array.isArray(snap.anomalies) ? snap.anomalies.slice(0, 120) : [];

        const validSpeeds = speeds
          .map((s) => s.speed_kmh)
          .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0);
        const validFlows = speeds
          .map((s) => s.flow_vph)
          .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0);

        const normalized: NdwHistorySnapshot = {
          id: snap.id,
          municipality_code: 'GM1708',
          ts,
          iso: snap.iso.slice(0, 64),
          date: snap.date || cal.date,
          yearMonth: snap.yearMonth || cal.yearMonth,
          yearWeek: snap.yearWeek || cal.yearWeek,
          speeds,
          traveltimes,
          situations,
          bridges,
          anomalies,
          summary: snap.summary || {
            speed_sites_count: speeds.length,
            active_speed_sites: validSpeeds.length,
            avg_speed_kmh:
              validSpeeds.length > 0
                ? Math.round(validSpeeds.reduce((a, b) => a + b, 0) / validSpeeds.length)
                : null,
            min_speed_kmh: validSpeeds.length > 0 ? Math.min(...validSpeeds) : null,
            max_flow_vph: validFlows.length > 0 ? Math.max(...validFlows) : null,
            total_flow_vph: validFlows.reduce((a, b) => a + b, 0),
            delayed_traveltimes: traveltimes.filter((t) => t.delayed).length,
            max_delay_ratio: traveltimes.length
              ? Math.max(...traveltimes.map((t) => t.ratio))
              : null,
            active_situations: situations.length,
            active_bridges: bridges.filter((b) => b.state === 'active').length,
            anomaly_count: anomalies.length,
          },
        };
        this.snapshotsById.set(normalized.id, normalized);
        accepted++;
      }
    }

    if (accepted > 0) {
      this.isDirty = true;
      this.persistCompact();
    }

    return { accepted, total: this.snapshotsById.size };
  }
}
