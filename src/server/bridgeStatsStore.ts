import fs from 'node:fs';
import path from 'node:path';
import {
  NdwBridgePeriodStats,
  NdwBridgeProperties,
  NdwBridgeStats,
  NdwBridgeStatsResponse,
  NdwBridgeStatsRow,
  NdwGeoJsonCollection,
  NdwGeoJsonFeature,
  NdwScope,
} from '../types/ndw';

const PDOK_BGT_OVERBRUGGING_URL =
  'https://api.pdok.nl/lv/bgt/ogc/v1/collections/overbruggingsdeel/items';
const PDOK_TOP10NL_WEG_URL =
  'https://api.pdok.nl/kadaster/brt-top10nl/ogc/v1/collections/wegdeel_hartlijn/items';

const GM1708_BBOX_STR = '5.79,52.64,6.21,52.86';
const PDOK_SYNC_TTL_MS = 7 * 86_400_000;
const EVENT_RETENTION_DAYS = 35;
const UPCOMING_HORIZON_MS = 3 * 3_600_000;

export interface RawNdwBridgeEvent {
  situationId: string;
  title: string;
  road: string;
  risCode: string;
  source: string;
  lon: number;
  lat: number;
  startMs: number;
  endMs: number | null;
  feed: 'planningsfeed' | 'actueel_beeld';
}

interface BridgeCatalogEntry {
  id: string;
  title: string;
  road: string;
  authority: string;
  traffic_type: string;
  ris_code: string;
  source: string;
  catalog_source: 'ndw' | 'pdok_bgt';
  ndw_connected: boolean;
  lon: number;
  lat: number;
  first_seen_ms: number;
  last_seen_ms: number;
}

interface BridgeOpeningEvent {
  eventKey: string;
  bridgeId: string;
  startMs: number;
  endMs: number | null;
  durationSec: number | null;
  source: string;
  feed: 'planningsfeed' | 'actueel_beeld';
}

interface PersistedCatalogFile {
  pdokLastSyncedMs: number;
  bridges: BridgeCatalogEntry[];
}

function round5(n: number): number {
  return Math.round(n * 1e5) / 1e5;
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function mapBronhouder(code: string): string {
  const c = (code || '').trim().toUpperCase();
  const map: Record<string, string> = {
    G1708: 'Gemeente Steenwijkerland',
    P0023: 'Provincie Overijssel',
    P0022: 'Provincie Drenthe',
    P0021: 'Provincie Fryslân',
    P0024: 'Provincie Flevoland',
    W0664: 'Waterschap Drents Overijsselse Delta',
    W0650: 'Wetterskip Fryslân',
    R0001: 'Rijkswaterstaat',
  };
  if (map[c]) return map[c];
  if (c.startsWith('P')) return `Provincie (${c})`;
  if (c.startsWith('G')) return `Gemeente (${c})`;
  if (c.startsWith('W')) return `Waterschap (${c})`;
  if (c.startsWith('R')) return `Rijkswaterstaat (${c})`;
  return c || 'Wegbeheerder';
}

function computeGeometryCentroid(geom: any): [number, number] | null {
  if (!geom || !geom.coordinates) return null;
  if (geom.type === 'Point' && Array.isArray(geom.coordinates)) {
    const lon = Number(geom.coordinates[0]);
    const lat = Number(geom.coordinates[1]);
    return Number.isFinite(lon) && Number.isFinite(lat) ? [round5(lon), round5(lat)] : null;
  }

  let ring: any[] | null = null;
  if (geom.type === 'Polygon' && Array.isArray(geom.coordinates[0])) {
    ring = geom.coordinates[0];
  } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates[0]?.[0])) {
    ring = geom.coordinates[0][0];
  }
  if (!ring || ring.length === 0) return null;

  let sumLon = 0;
  let sumLat = 0;
  let count = 0;
  for (const pt of ring) {
    if (Array.isArray(pt) && pt.length >= 2) {
      const lon = Number(pt[0]);
      const lat = Number(pt[1]);
      if (Number.isFinite(lon) && Number.isFinite(lat)) {
        sumLon += lon;
        sumLat += lat;
        count++;
      }
    }
  }
  if (count === 0) return null;
  return [round5(sumLon / count), round5(sumLat / count)];
}

function cleanBridgeLabel(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/^\s*[-·]+\s*/, '')
    .trim();
}

function formatBridgeDisplayName(
  topName: string | null,
  roadNum: string | null,
  streetName: string | null,
  authority: string,
  trafficType: string
): { title: string; road: string } {
  const parts: string[] = [];
  const cleanTop = topName ? cleanBridgeLabel(topName) : '';
  const cleanRoad = roadNum ? cleanBridgeLabel(roadNum) : '';
  const cleanStreet = streetName ? cleanBridgeLabel(streetName) : '';

  if (cleanTop && !parts.includes(cleanTop)) parts.push(cleanTop);
  if (cleanRoad && !parts.some((p) => p.toLowerCase().includes(cleanRoad.toLowerCase()))) {
    parts.push(cleanRoad);
  }
  if (
    cleanStreet &&
    !parts.some((p) => p.toLowerCase().includes(cleanStreet.toLowerCase())) &&
    parts.length < 2
  ) {
    parts.push(cleanStreet);
  }

  const roadLabel = cleanRoad || cleanStreet || '';
  if (parts.length > 0) {
    return {
      title: parts.join(' · '),
      road: roadLabel || parts[0],
    };
  }

  const kindLabel =
    trafficType && trafficType.toLowerCase().includes('voetganger')
      ? 'Beweegbare voetgangersbrug'
      : trafficType && trafficType.toLowerCase().includes('fiets')
      ? 'Beweegbare fietsbrug'
      : 'Beweegbare brug';

  return {
    title: `${kindLabel} (${authority})`,
    road: roadLabel || authority,
  };
}

function emptyPeriodStats(): NdwBridgePeriodStats {
  return {
    count: 0,
    avg_duration_min: null,
    total_duration_min: 0,
    max_duration_min: null,
  };
}

function computePeriodStats(
  events: BridgeOpeningEvent[],
  windowStartMs: number,
  nowMs: number
): NdwBridgePeriodStats {
  let count = 0;
  let durationSumSec = 0;
  let durationKnownCount = 0;
  let maxDurationSec = 0;

  for (const ev of events) {
    // Only count openings that actually started within [windowStartMs, nowMs]
    if (ev.startMs > nowMs || ev.startMs < windowStartMs) continue;
    count++;

    let durSec = ev.durationSec;
    if (durSec === null && ev.endMs !== null && ev.endMs > ev.startMs) {
      durSec = Math.round((Math.min(ev.endMs, nowMs) - ev.startMs) / 1000);
    } else if (durSec === null && ev.startMs <= nowMs && nowMs - ev.startMs <= 3 * 3_600_000) {
      // Currently ongoing live opening without end time yet
      durSec = Math.max(60, Math.round((nowMs - ev.startMs) / 1000));
    }

    if (durSec !== null && durSec >= 15 && durSec <= 6 * 3_600) {
      durationSumSec += durSec;
      durationKnownCount++;
      if (durSec > maxDurationSec) maxDurationSec = durSec;
    }
  }

  if (count === 0) return emptyPeriodStats();

  const avgMin =
    durationKnownCount > 0 ? Math.round((durationSumSec / durationKnownCount / 60) * 10) / 10 : null;
  const totalMin = Math.round((durationSumSec / 60) * 10) / 10;
  const maxMin = maxDurationSec > 0 ? Math.round((maxDurationSec / 60) * 10) / 10 : null;

  return {
    count,
    avg_duration_min: avgMin,
    total_duration_min: totalMin,
    max_duration_min: maxMin,
  };
}

export class BridgeStatsStore {
  private readonly catalogFile: string;
  private readonly eventsFile: string;

  private bridges = new Map<string, BridgeCatalogEntry>();
  private eventsByKey = new Map<string, BridgeOpeningEvent>();
  private liveActueelByBridgeId = new Map<
    string,
    { situationId: string; startMs: number; endMs: number | null; source: string; eventKey: string }
  >();
  private pdokLastSyncedMs = 0;
  private isSyncingPdok = false;
  private lastCompactMs = 0;

  constructor(cacheDir: string) {
    const safeDir = path.resolve(cacheDir);
    fs.mkdirSync(safeDir, { recursive: true });
    this.catalogFile = path.resolve(safeDir, 'bridge-catalog.json');
    this.eventsFile = path.resolve(safeDir, 'bridge-events.jsonl');
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (fs.existsSync(this.catalogFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.catalogFile, 'utf8')) as PersistedCatalogFile;
        if (typeof parsed.pdokLastSyncedMs === 'number') {
          this.pdokLastSyncedMs = parsed.pdokLastSyncedMs;
        }
        if (Array.isArray(parsed.bridges)) {
          for (const b of parsed.bridges) {
            if (b && typeof b.id === 'string' && Number.isFinite(b.lon) && Number.isFinite(b.lat)) {
              this.bridges.set(b.id, b);
            }
          }
        }
      }
    } catch {
      // Ignore corrupt catalog
    }

    try {
      if (fs.existsSync(this.eventsFile)) {
        const cutoffMs = Date.now() - EVENT_RETENTION_DAYS * 86_400_000;
        const lines = fs.readFileSync(this.eventsFile, 'utf8').split('\n');
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const ev = JSON.parse(trimmed) as BridgeOpeningEvent;
            if (
              ev &&
              typeof ev.eventKey === 'string' &&
              typeof ev.bridgeId === 'string' &&
              Number.isFinite(ev.startMs) &&
              ev.startMs >= cutoffMs
            ) {
              this.eventsByKey.set(ev.eventKey, ev);
            }
          } catch {
            // Skip malformed line
          }
        }
      }
    } catch {
      // Ignore corrupt events file
    }
  }

  private saveCatalogToDisk(): void {
    try {
      const payload: PersistedCatalogFile = {
        pdokLastSyncedMs: this.pdokLastSyncedMs,
        bridges: Array.from(this.bridges.values()),
      };
      const tmp = `${this.catalogFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmp, this.catalogFile);
    } catch {
      // Non-fatal
    }
  }

  private appendEventsToDisk(newEvents: BridgeOpeningEvent[]): void {
    if (newEvents.length === 0) return;
    try {
      const lines = newEvents.map((e) => JSON.stringify(e)).join('\n') + '\n';
      fs.appendFileSync(this.eventsFile, lines, 'utf8');
    } catch {
      // Non-fatal
    }

    const nowMs = Date.now();
    if (nowMs - this.lastCompactMs > 6 * 3_600_000) {
      this.compactEventsFile(nowMs);
    }
  }

  private compactEventsFile(nowMs: number): void {
    this.lastCompactMs = nowMs;
    const cutoffMs = nowMs - EVENT_RETENTION_DAYS * 86_400_000;
    const kept: BridgeOpeningEvent[] = [];
    for (const [k, ev] of this.eventsByKey.entries()) {
      if (ev.startMs < cutoffMs) {
        this.eventsByKey.delete(k);
      } else {
        kept.push(ev);
      }
    }
    try {
      const tmp = `${this.eventsFile}.tmp`;
      fs.writeFileSync(tmp, kept.map((e) => JSON.stringify(e)).join('\n') + (kept.length ? '\n' : ''), 'utf8');
      fs.renameSync(tmp, this.eventsFile);
    } catch {
      // Non-fatal
    }
  }

  /**
   * Fetches all official active movable bridges inside GM1708 from PDOK BGT + TOP10NL
   * (cached for 7 days on disk).
   */
  public async ensurePdokGm1708Bridges(
    isPointInGm1708: (lon: number, lat: number) => boolean,
    force = false
  ): Promise<void> {
    if (this.isSyncingPdok) return;
    const hasPdokBridges = Array.from(this.bridges.values()).some(
      (b) => b.catalog_source === 'pdok_bgt'
    );
    if (!force && hasPdokBridges && Date.now() - this.pdokLastSyncedMs < PDOK_SYNC_TTL_MS) {
      return;
    }

    this.isSyncingPdok = true;
    try {
      const rawMovable: Array<{
        lokaalId: string;
        lon: number;
        lat: number;
        bronhouder: string;
      }> = [];

      let nextUrl: string | null = `${PDOK_BGT_OVERBRUGGING_URL}?bbox=${GM1708_BBOX_STR}&limit=1000&f=json`;
      let page = 0;

      while (nextUrl && page < 12) {
        page++;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12_000);
        const res = await fetch(nextUrl, {
          headers: { Accept: 'application/geo+json, application/json' },
          signal: controller.signal,
        }).finally(() => clearTimeout(timeout));

        if (!res.ok) break;
        const json = (await res.json()) as any;
        const features = Array.isArray(json?.features) ? json.features : [];

        for (const f of features) {
          const p = f?.properties || {};
          if (p.eind_registratie || p.termination_date) continue;
          if (p.status && String(p.status).toLowerCase() !== 'bestaand') continue;
          if (
            p.overbrugging_is_beweegbaar !== true &&
            String(p.overbrugging_is_beweegbaar).toLowerCase() !== 'true'
          ) {
            continue;
          }
          const centroid = computeGeometryCentroid(f.geometry);
          if (!centroid) continue;
          if (!isPointInGm1708(centroid[0], centroid[1])) continue;
          rawMovable.push({
            lokaalId: String(p.lokaal_id || f.id || `${centroid[0]}_${centroid[1]}`),
            lon: centroid[0],
            lat: centroid[1],
            bronhouder: String(p.bronhouder || ''),
          });
        }

        const nextLink = Array.isArray(json?.links)
          ? json.links.find((l: any) => l?.rel === 'next' && typeof l?.href === 'string')
          : null;
        nextUrl = nextLink ? nextLink.href : null;
      }

      if (rawMovable.length === 0) return;

      // Cluster bridge leaves / twin decks within 55 meters into one bridge entry
      const clusters: Array<{
        lokaalId: string;
        lon: number;
        lat: number;
        bronhouder: string;
        count: number;
      }> = [];

      for (const item of rawMovable) {
        const existing = clusters.find(
          (c) => haversineMeters(c.lat, c.lon, item.lat, item.lon) <= 55
        );
        if (existing) {
          existing.lon = round5((existing.lon * existing.count + item.lon) / (existing.count + 1));
          existing.lat = round5((existing.lat * existing.count + item.lat) / (existing.count + 1));
          existing.count += 1;
          if (existing.bronhouder === '' && item.bronhouder) existing.bronhouder = item.bronhouder;
        } else {
          clusters.push({ ...item, count: 1 });
        }
      }

      const nowMs = Date.now();
      // Enrich each clustered bridge with official TOP10NL road / bridge names
      for (const c of clusters) {
        const authority = mapBronhouder(c.bronhouder);
        let topName: string | null = null;
        let roadNum: string | null = null;
        let streetName: string | null = null;
        let trafficType = 'gemengd verkeer';

        try {
          const pad = 0.00045;
          const topUrl = `${PDOK_TOP10NL_WEG_URL}?bbox=${(c.lon - pad).toFixed(5)},${(c.lat - pad).toFixed(5)},${(c.lon + pad).toFixed(5)},${(c.lat + pad).toFixed(5)}&limit=15&f=json`;
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 5_000);
          const topRes = await fetch(topUrl, {
            headers: { Accept: 'application/geo+json, application/json' },
            signal: ctrl.signal,
          }).finally(() => clearTimeout(t));

          if (topRes.ok) {
            const topJson = (await topRes.json()) as any;
            const topFeats = Array.isArray(topJson?.features) ? topJson.features : [];
            // Prioritize features explicitly marked as movable bridge or having a bridge name / road number / street name
            topFeats.sort((a: any, b: any) => {
              const score = (x: any) => {
                const p = x?.properties || {};
                let s = 0;
                const fvStr = Array.isArray(p.fysiekvoorkomen)
                  ? p.fysiekvoorkomen.join(' ')
                  : String(p.fysiekvoorkomen || '');
                if (/beweegba/i.test(fvStr)) s += 12;
                if (p.brugnaam) s += 10;
                if (p.nwegnummer || p.awegnummer || p.swegnummer) s += 5;
                if (p.naam) s += 4;
                if (p.hoofdverkeersgebruik === 'gemengd verkeer') s += 2;
                return s;
              };
              return score(b) - score(a);
            });

            for (const tf of topFeats) {
              const tp = tf?.properties || {};
              if (!topName && typeof tp.brugnaam === 'string' && tp.brugnaam.trim()) {
                topName = tp.brugnaam.trim();
              }
              if (!roadNum) {
                const n =
                  (Array.isArray(tp.nwegnummer) ? tp.nwegnummer[0] : tp.nwegnummer) ||
                  (Array.isArray(tp.awegnummer) ? tp.awegnummer[0] : tp.awegnummer) ||
                  (Array.isArray(tp.swegnummer) ? tp.swegnummer[0] : tp.swegnummer);
                if (typeof n === 'string' && n.trim()) roadNum = n.trim();
              }
              if (!streetName) {
                const st =
                  (Array.isArray(tp.naam) ? tp.naam[0] : tp.naam) ||
                  (Array.isArray(tp.straatnaamnl) ? tp.straatnaamnl[0] : tp.straatnaamnl);
                if (typeof st === 'string' && st.trim()) streetName = st.trim();
              }
              if (
                trafficType === 'gemengd verkeer' &&
                typeof tp.hoofdverkeersgebruik === 'string' &&
                tp.hoofdverkeersgebruik.trim()
              ) {
                trafficType = tp.hoofdverkeersgebruik.trim();
              }
            }
          }
        } catch {
          // Graceful fallback to BGT authority name
        }

        const { title, road } = formatBridgeDisplayName(
          topName,
          roadNum,
          streetName,
          authority,
          trafficType
        );

        const bridgeId = `PDOK_GM1708_${c.lokaalId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48)}`;

        // If an NDW bridge is already registered within 150m, link & enrich instead of duplicating
        const nearNdw = this.findNearestBridge(c.lon, c.lat, 150);
        if (nearNdw) {
          if (!nearNdw.authority || nearNdw.authority === 'NDW / Vaarwegbeheerder') {
            nearNdw.authority = authority;
          }
          if (!nearNdw.road && road) nearNdw.road = road;
          if (!nearNdw.traffic_type || nearNdw.traffic_type === 'wegverkeer') {
            nearNdw.traffic_type = trafficType;
          }
          nearNdw.last_seen_ms = nowMs;
        } else {
          const existing = this.bridges.get(bridgeId);
          this.bridges.set(bridgeId, {
            id: bridgeId,
            title,
            road,
            authority,
            traffic_type: trafficType,
            ris_code: existing?.ris_code || '',
            source: existing?.ndw_connected ? existing.source : 'PDOK BGT · TOP10NL',
            catalog_source: 'pdok_bgt',
            ndw_connected: existing?.ndw_connected || false,
            lon: c.lon,
            lat: c.lat,
            first_seen_ms: existing?.first_seen_ms || nowMs,
            last_seen_ms: nowMs,
          });
        }
      }

      this.pdokLastSyncedMs = nowMs;
      this.saveCatalogToDisk();
    } catch (err) {
      console.error('PDOK BGT beweegbare bruggen sync fout:', err);
    } finally {
      this.isSyncingPdok = false;
    }
  }

  private findNearestBridge(lon: number, lat: number, maxMeters: number): BridgeCatalogEntry | null {
    let best: BridgeCatalogEntry | null = null;
    let bestDist = maxMeters;
    for (const b of this.bridges.values()) {
      const d = haversineMeters(lat, lon, b.lat, b.lon);
      if (d <= bestDist) {
        bestDist = d;
        best = b;
      }
    }
    return best;
  }

  private resolveOrRegisterNdwBridge(ev: RawNdwBridgeEvent, nowMs: number): BridgeCatalogEntry {
    // 1. Exact RIS/ISRS code match
    if (ev.risCode) {
      for (const b of this.bridges.values()) {
        if (b.ris_code && b.ris_code === ev.risCode) {
          b.ndw_connected = true;
          b.last_seen_ms = nowMs;
          if (ev.title && b.title.startsWith('Brug ')) b.title = ev.title;
          if (ev.road && !b.road) b.road = ev.road;
          return b;
        }
      }
    }

    // 2. Spatial match within 150m (links NDW openings to PDOK BGT GM1708 bridges automatically!)
    const near = this.findNearestBridge(ev.lon, ev.lat, 150);
    if (near) {
      near.ndw_connected = true;
      near.last_seen_ms = nowMs;
      if (ev.risCode && !near.ris_code) near.ris_code = ev.risCode;
      if (ev.source && near.source === 'PDOK BGT · TOP10NL') {
        near.source = `${ev.source} · PDOK BGT`;
      }
      return near;
    }

    // 3. Create new NDW catalog entry
    const cleanCode = (ev.risCode || '').replace(/[^A-Za-z0-9_-]/g, '');
    const id = cleanCode
      ? `NDW_${cleanCode}`
      : `NDW_${ev.lon.toFixed(4)}_${ev.lat.toFixed(4)}`.replace(/\./g, '_');

    const title = ev.title || ev.road || (ev.risCode ? `Brug ${ev.risCode}` : 'Beweegbare brug');
    const entry: BridgeCatalogEntry = {
      id,
      title,
      road: ev.road || title,
      authority: ev.source || 'NDW / Vaarwegbeheerder',
      traffic_type: 'wegverkeer',
      ris_code: ev.risCode,
      source: ev.source || 'NDW',
      catalog_source: 'ndw',
      ndw_connected: true,
      lon: round5(ev.lon),
      lat: round5(ev.lat),
      first_seen_ms: nowMs,
      last_seen_ms: nowMs,
    };
    this.bridges.set(id, entry);
    return entry;
  }

  /**
   * Ingests ALL events (past 7 days + current + upcoming) from NDW planningsfeed_brugopeningen.xml.gz.
   */
  public ingestPlanningsFeedEvents(rawEvents: RawNdwBridgeEvent[]): void {
    const nowMs = Date.now();
    const cutoffMs = nowMs - EVENT_RETENTION_DAYS * 86_400_000;
    const newPersisted: BridgeOpeningEvent[] = [];
    let catalogDirty = false;
    const prevBridgeCount = this.bridges.size;

    for (const raw of rawEvents) {
      if (!Number.isFinite(raw.startMs)) continue;
      const bridge = this.resolveOrRegisterNdwBridge(raw, nowMs);
      if (this.bridges.size !== prevBridgeCount) catalogDirty = true;

      if (raw.startMs < cutoffMs) continue;

      const startMinuteBucket = Math.round(raw.startMs / 60_000);
      const eventKey = `${bridge.id}::${startMinuteBucket}`;
      const durationSec =
        raw.endMs !== null && raw.endMs > raw.startMs
          ? Math.round((raw.endMs - raw.startMs) / 1000)
          : null;

      const existing = this.eventsByKey.get(eventKey);
      if (!existing) {
        const record: BridgeOpeningEvent = {
          eventKey,
          bridgeId: bridge.id,
          startMs: raw.startMs,
          endMs: raw.endMs,
          durationSec,
          source: raw.source,
          feed: 'planningsfeed',
        };
        this.eventsByKey.set(eventKey, record);
        newPersisted.push(record);
      } else if (
        (existing.endMs === null && raw.endMs !== null) ||
        (raw.endMs !== null && existing.endMs !== raw.endMs)
      ) {
        existing.endMs = raw.endMs;
        existing.durationSec = durationSec;
        newPersisted.push(existing);
      }
    }

    if (catalogDirty || rawEvents.length > 0) {
      this.saveCatalogToDisk();
    }
    this.appendEventsToDisk(newPersisted);
  }

  /**
   * Tracks real-time bridgeSwingInOperation situations from actueel_beeld.xml.gz
   * so active live openings and their exact closing times are logged into 24h/week/month stats.
   */
  public ingestLiveActueelBeeldBridges(liveEvents: RawNdwBridgeEvent[], nowMs = Date.now()): void {
    const seenBridgeIds = new Set<string>();
    const newPersisted: BridgeOpeningEvent[] = [];

    for (const raw of liveEvents) {
      const bridge = this.resolveOrRegisterNdwBridge(raw, nowMs);
      seenBridgeIds.add(bridge.id);

      const currentLive = this.liveActueelByBridgeId.get(bridge.id);
      const startMs = Number.isFinite(raw.startMs) ? raw.startMs : currentLive?.startMs ?? nowMs;
      const startMinuteBucket = Math.round(startMs / 60_000);
      const eventKey = currentLive?.eventKey || `${bridge.id}::live::${startMinuteBucket}`;

      this.liveActueelByBridgeId.set(bridge.id, {
        situationId: raw.situationId,
        startMs,
        endMs: raw.endMs,
        source: raw.source,
        eventKey,
      });

      const existing = this.eventsByKey.get(eventKey);
      const durationSec =
        raw.endMs !== null && raw.endMs > startMs
          ? Math.round((raw.endMs - startMs) / 1000)
          : null;

      if (!existing) {
        const record: BridgeOpeningEvent = {
          eventKey,
          bridgeId: bridge.id,
          startMs,
          endMs: raw.endMs,
          durationSec,
          source: raw.source,
          feed: 'actueel_beeld',
        };
        this.eventsByKey.set(eventKey, record);
        newPersisted.push(record);
      }
    }

    // Finalize any live openings that just closed (disappeared from actueel_beeld)
    for (const [bridgeId, active] of Array.from(this.liveActueelByBridgeId.entries())) {
      if (!seenBridgeIds.has(bridgeId)) {
        const existing = this.eventsByKey.get(active.eventKey);
        if (existing) {
          const closedAt = nowMs;
          const durSec = Math.max(60, Math.round((closedAt - existing.startMs) / 1000));
          if (durSec <= 6 * 3_600) {
            existing.endMs = closedAt;
            existing.durationSec = durSec;
            newPersisted.push(existing);
          }
        }
        this.liveActueelByBridgeId.delete(bridgeId);
      }
    }

    if (liveEvents.length > 0) {
      this.saveCatalogToDisk();
    }
    this.appendEventsToDisk(newPersisted);
  }

  /**
   * Builds the complete GeoJSON FeatureCollection containing ALL movable bridges:
   * active (open), upcoming (<3h), AND closed (dicht / weg vrij), each with 24h / week / month stats.
   */
  public buildBridgesGeoJson(
    nowMs: number,
    isPointInGm1708: (lon: number, lat: number) => boolean,
    isPointInRegion: (lon: number, lat: number) => boolean
  ): NdwGeoJsonCollection<NdwBridgeProperties> {
    // Group events by bridgeId once
    const eventsByBridge = new Map<string, BridgeOpeningEvent[]>();
    let earliestEventMs: number | null = null;

    for (const ev of this.eventsByKey.values()) {
      const list = eventsByBridge.get(ev.bridgeId);
      if (list) list.push(ev);
      else eventsByBridge.set(ev.bridgeId, [ev]);

      if (ev.startMs <= nowMs && (earliestEventMs === null || ev.startMs < earliestEventMs)) {
        earliestEventMs = ev.startMs;
      }
    }

    const globalObservedDays =
      earliestEventMs !== null
        ? Math.max(1, Math.min(30, Math.round(((nowMs - earliestEventMs) / 86_400_000) * 10) / 10))
        : 0;

    const h24Start = nowMs - 24 * 3_600_000;
    const weekStart = nowMs - 7 * 86_400_000;
    const monthStart = nowMs - 30 * 86_400_000;
    const horizonMs = nowMs + UPCOMING_HORIZON_MS;

    const features: Array<NdwGeoJsonFeature<NdwBridgeProperties>> = [];

    for (const b of this.bridges.values()) {
      const evs = eventsByBridge.get(b.id) || [];
      const liveActueel = this.liveActueelByBridgeId.get(b.id);

      // Determine active opening right now
      let activeEvent: { startMs: number; endMs: number | null } | null = null;
      if (liveActueel) {
        activeEvent = { startMs: liveActueel.startMs, endMs: liveActueel.endMs };
      } else {
        for (const ev of evs) {
          const endMs = ev.endMs ?? ev.startMs + 15 * 60_000;
          if (nowMs >= ev.startMs && nowMs <= endMs) {
            activeEvent = { startMs: ev.startMs, endMs: ev.endMs };
            break;
          }
        }
      }

      // Determine next upcoming opening (<3h for upcoming state, or any future opening for next_opening_at)
      let nextOpening: BridgeOpeningEvent | null = null;
      let lastOpeningMs: number | null = null;

      for (const ev of evs) {
        if (ev.startMs > nowMs) {
          if (!nextOpening || ev.startMs < nextOpening.startMs) {
            nextOpening = ev;
          }
        } else if (ev.startMs <= nowMs) {
          if (lastOpeningMs === null || ev.startMs > lastOpeningMs) {
            lastOpeningMs = ev.startMs;
          }
        }
      }

      let state: 'active' | 'upcoming' | 'closed' = 'closed';
      let startTime: string | null = null;
      let endTime: string | null = null;
      let durationMin: number | null = null;

      if (activeEvent) {
        state = 'active';
        startTime = new Date(activeEvent.startMs).toISOString();
        endTime = activeEvent.endMs ? new Date(activeEvent.endMs).toISOString() : null;
        durationMin =
          activeEvent.endMs && activeEvent.endMs >= activeEvent.startMs
            ? Math.max(1, Math.round((activeEvent.endMs - activeEvent.startMs) / 60_000))
            : Math.max(1, Math.round((nowMs - activeEvent.startMs) / 60_000));
      } else if (nextOpening && nextOpening.startMs <= horizonMs) {
        state = 'upcoming';
        startTime = new Date(nextOpening.startMs).toISOString();
        endTime = nextOpening.endMs ? new Date(nextOpening.endMs).toISOString() : null;
        durationMin =
          nextOpening.endMs && nextOpening.endMs >= nextOpening.startMs
            ? Math.max(1, Math.round((nextOpening.endMs - nextOpening.startMs) / 60_000))
            : null;
      }

      const stats: NdwBridgeStats = {
        h24: computePeriodStats(evs, h24Start, nowMs),
        week: computePeriodStats(evs, weekStart, nowMs),
        month: computePeriodStats(evs, monthStart, nowMs),
        observed_days: b.ndw_connected ? globalObservedDays : 0,
      };

      const inGm1708 = isPointInGm1708(b.lon, b.lat);
      const inRegion = inGm1708 || isPointInRegion(b.lon, b.lat);

      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [b.lon, b.lat] },
        properties: {
          id: b.id,
          layer: 'bridges',
          title: b.title,
          road: b.road,
          authority: b.authority,
          traffic_type: b.traffic_type,
          ris_code: b.ris_code,
          source: b.source,
          catalog_source: b.catalog_source,
          ndw_connected: b.ndw_connected,
          state,
          start_time: startTime,
          end_time: endTime,
          duration_min: durationMin,
          last_opening_at: lastOpeningMs ? new Date(lastOpeningMs).toISOString() : null,
          next_opening_at: nextOpening ? new Date(nextOpening.startMs).toISOString() : null,
          stats,
          in_gm1708: inGm1708,
          in_region: inRegion,
        },
      });
    }

    // Sort so closed bridges render first, upcoming above them, and active open bridges on top
    const stateRank = (s: 'active' | 'upcoming' | 'closed') =>
      s === 'active' ? 2 : s === 'upcoming' ? 1 : 0;
    features.sort((a, b) => stateRank(a.properties.state) - stateRank(b.properties.state));

    return {
      type: 'FeatureCollection',
      features,
    };
  }

  public buildStatsResponse(
    collection: NdwGeoJsonCollection<NdwBridgeProperties>,
    scope: NdwScope
  ): NdwBridgeStatsResponse {
    const filtered = collection.features.filter((f) => scope === 'all' || f.properties.in_gm1708);

    const rows: NdwBridgeStatsRow[] = filtered.map((f) => {
      const [lon, lat] = f.geometry.coordinates as [number, number];
      return {
        ...f.properties,
        lon,
        lat,
      };
    });

    // Sort: active first, then highest 24h/week count, then GM1708, then alphabetical
    const stateRank = (s: 'active' | 'upcoming' | 'closed') =>
      s === 'active' ? 0 : s === 'upcoming' ? 1 : 2;
    rows.sort((a, b) => {
      const sr = stateRank(a.state) - stateRank(b.state);
      if (sr !== 0) return sr;
      if (b.stats.h24.count !== a.stats.h24.count) return b.stats.h24.count - a.stats.h24.count;
      if (b.stats.week.count !== a.stats.week.count) return b.stats.week.count - a.stats.week.count;
      if (b.in_gm1708 !== a.in_gm1708) return Number(b.in_gm1708) - Number(a.in_gm1708);
      return a.title.localeCompare(b.title, 'nl-NL');
    });

    return {
      scope,
      generated_at: new Date().toISOString(),
      totals: {
        total_bridges: rows.length,
        open_now: rows.filter((r) => r.state === 'active').length,
        upcoming: rows.filter((r) => r.state === 'upcoming').length,
        closed_now: rows.filter((r) => r.state === 'closed').length,
        ndw_connected: rows.filter((r) => r.ndw_connected).length,
        events_24h: rows.reduce((s, r) => s + r.stats.h24.count, 0),
        events_week: rows.reduce((s, r) => s + r.stats.week.count, 0),
        events_month: rows.reduce((s, r) => s + r.stats.month.count, 0),
      },
      bridges: rows,
    };
  }
}
