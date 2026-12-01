import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import { point } from '@turf/helpers';
import {
  AdjacentBoundariesCollection,
  MunicipalityBoundaryFeature,
} from '../types/radar';
import {
  NdwBridgeProperties,
  NdwBridgeStatsResponse,
  NdwCoverageProperties,
  NdwDripProperties,
  NdwGeoJsonCollection,
  NdwGeoJsonFeature,
  NdwScope,
  NdwSituationProperties,
  NdwSourceStatus,
  NdwSpeedProperties,
  NdwStatusResponse,
  NdwTravelTimeProperties,
  SituationCategory,
} from '../types/ndw';
import { NdwHistoryStore, inferRoadLabel } from './ndwHistoryStore';
import { BridgeStatsStore, RawNdwBridgeEvent } from './bridgeStatsStore';

const PDOK_GM1708_URL =
  'https://api.pdok.nl/kadaster/brk-bestuurlijke-gebieden/ogc/v1/collections/gemeentegebied/items?identificatie=GM1708';

// Allowlisted NDW Open Data DATEX II v3 endpoints (exact feeds used by waarisdetreinmap.nl)
const NDW_FEED_URLS = {
  situations: 'https://opendata.ndw.nu/actueel_beeld.xml.gz',
  bridges: 'https://opendata.ndw.nu/planningsfeed_brugopeningen.xml.gz',
  drips: 'https://opendata.ndw.nu/dynamische_route_informatie_paneel.xml.gz',
  speed_config:
    'https://opendata.ndw.nu/snelheden_en_intensiteiten_configuratie_meetlocaties.xml.gz',
  speeds: 'https://opendata.ndw.nu/snelheden_en_intensiteiten_meetgegevens.xml.gz',
  tt_config: 'https://opendata.ndw.nu/reistijden_configuratie_meetlocaties.xml.gz',
  traveltimes: 'https://opendata.ndw.nu/reistijden_meetgegevens.xml.gz',
} as const;

type FeedKey = keyof typeof NDW_FEED_URLS;

interface BBox {
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

interface SpeedSiteConfig {
  id: string;
  name: string;
  lat: number;
  lon: number;
  bearing: number | null;
  lanes: number | null;
  equipment: string;
  speedAnyIndices: number[];
  flowAnyIndices: number[];
  inGm1708: boolean;
  inRegion: boolean;
}

interface TravelTimeSiteConfig {
  id: string;
  name: string;
  coords: Array<[number, number]>;
  lengthM: number | null;
  inGm1708: boolean;
  inRegion: boolean;
}

interface FeedHttpCache {
  etag: string | null;
  lastModified: string | null;
  fetchedAt: string | null;
  httpStatus: number | null;
}

const REGION_BBOX: BBox = {
  minLon: 5.55,
  maxLon: 6.48,
  minLat: 52.48,
  maxLat: 53.02,
};

function round5(n: number): number {
  return Math.round(n * 1e5) / 1e5;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_DRIP_PNG_BYTES = 256 * 1024;

function decodeSafePngBase64(raw: string): Buffer | null {
  const cleaned = raw.replace(/\s+/g, '');
  if (!cleaned || cleaned.length > 360_000 || !/^[A-Za-z0-9+/=]+$/.test(cleaned)) {
    return null;
  }
  try {
    const buf = Buffer.from(cleaned, 'base64');
    if (buf.length < 24 || buf.length > MAX_DRIP_PNG_BYTES) return null;
    if (!buf.subarray(0, 8).equals(PNG_MAGIC)) return null;
    return buf;
  } catch {
    return null;
  }
}

/**
 * Offsets overlapping bidirectional road sensors slightly (~10m) to the right
 * of their travel bearing (Dutch right-hand traffic) so both directions are clickable.
 */
function offsetCoordRightOfBearing(
  lon: number,
  lat: number,
  bearingDeg: number,
  meters: number
): [number, number] {
  const rightRad = (((bearingDeg + 90) % 360) * Math.PI) / 180;
  const dLat = (meters * Math.cos(rightRad)) / 111_320;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const dLon = (meters * Math.sin(rightRad)) / (111_320 * cosLat);
  return [round5(lon + dLon), round5(lat + dLat)];
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_m, dec) => String.fromCharCode(parseInt(dec, 10)));
}

function extractFirstTagText(xml: string, localName: string): string | null {
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${localName}>`, 'i');
  const m = xml.match(re);
  if (!m) return null;
  return decodeXmlEntities(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function extractAllTagTexts(xml: string, localName: string): string[] {
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${localName}>`, 'gi');
  const results: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const cleaned = decodeXmlEntities(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    if (cleaned) results.push(cleaned);
  }
  return results;
}

function extractAttr(tagHeader: string, attrName: string): string | null {
  const re = new RegExp(`(?:[a-zA-Z0-9_-]+:)?${attrName}="([^"]*)"`, 'i');
  const m = tagHeader.match(re);
  return m ? decodeXmlEntities(m[1]) : null;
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

function parsePosList(posListText: string): Array<[number, number]> {
  const parts = posListText.trim().split(/\s+/);
  const coords: Array<[number, number]> = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const lat = Number(parts[i]);
    const lon = Number(parts[i + 1]);
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      lat >= 49 &&
      lat <= 55 &&
      lon >= 2 &&
      lon <= 9
    ) {
      coords.push([round5(lon), round5(lat)]);
    }
  }
  return coords;
}

function simplifyLineCoords(coords: Array<[number, number]>, maxPoints = 40): Array<[number, number]> {
  if (coords.length <= maxPoints) return coords;
  const out: Array<[number, number]> = [coords[0]];
  const step = (coords.length - 1) / (maxPoints - 1);
  for (let i = 1; i < maxPoints - 1; i++) {
    out.push(coords[Math.round(i * step)]);
  }
  out.push(coords[coords.length - 1]);
  return out;
}

function computePolygonBBox(coords: number[][][][]): BBox {
  let minLon = 180;
  let maxLon = -180;
  let minLat = 90;
  let maxLat = -90;
  for (const poly of coords) {
    for (const ring of poly) {
      for (const pt of ring) {
        const lon = Number(pt[0]);
        const lat = Number(pt[1]);
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
    }
  }
  if (minLon > maxLon) {
    return { minLon: 5.79, maxLon: 6.21, minLat: 52.64, maxLat: 52.86 };
  }
  return { minLon, maxLon, minLat, maxLat };
}

function humanizeDatexToken(token: string): string {
  if (!token) return '';
  const map: Record<string, string> = {
    roadClosed: 'Weg afgesloten',
    carriagewayClosures: 'Rijbaan afgesloten',
    rampClosures: 'Oprit of afrit afgesloten',
    slipRoadClosures: 'Verbindingsweg afgesloten',
    entrySlipRoadClosures: 'Oprit afgesloten',
    exitSlipRoadClosures: 'Afrit afgesloten',
    interchangeClosures: 'Knooppunt afgesloten',
    laneClosures: 'Rijstrook afgesloten',
    narrowLanes: 'Versmalde rijstroken',
    hardShoulderRunningInOperation: 'Spitsstrook geopend',
    contraflow: 'Tegenverkeer op rijbaan',
    singleAlternateLineTraffic: 'Verkeer om en om',
    doNotUseSpecifiedLanesOrCarriageways: 'Rijstrook/rijbaan gesloten',
    turningRestrictions: 'Afslaan niet toegestaan',
    bridgeSwingInOperation: 'Brugopening',
    queuingTraffic: 'File / langzaam rijdend verkeer',
    slowTraffic: 'Langzaam rijdend verkeer',
    stationaryTraffic: 'Stilstaand verkeer',
    heavyTraffic: 'Druk verkeer',
    brokenDownVehicle: 'Pechgeval',
    brokenDownHeavyLorry: 'Vrachtwagen met pech',
    abandonedVehicle: 'Achtergelaten voertuig',
    vehicleOnFire: 'Voertuigbrand',
    shedLoad: 'Afgevallen lading',
    spillageOnTheRoad: 'Lekkage op wegdek',
    objectOnTheRoad: 'Voorwerp op de weg',
    fallenTrees: 'Omgevallen boom op wegdek',
    animalOnTheRoad: 'Dier op de weg',
    roadMaintenance: 'Wegonderhoud',
    resurfacingWork: 'Asfalteringswerkzaamheden',
    roadMarkingWork: 'Belijningswerkzaamheden',
    bridgeMaintenanceWork: 'Brugonderhoud',
    speedLimitInForceForSafetyReasons: 'Tijdelijke maximumsnelheid',
    rerouting: 'Omleiding ingesteld',
    diversion: 'Omleiding',
    accident: 'Ongeval',
    multiVehicleAccident: 'Ongeval met meerdere voertuigen',
    seriousAccident: 'Ernstig ongeval',
    earlierAccident: 'Eerder ongeval',
    other: '',
  };
  if (token in map) return map[token];
  // Fallback camelCase -> readable Dutch/sentence
  const spaced = token
    .replace(/^[a-z]+:/i, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const CATEGORY_DUTCH_FALLBACK: Record<SituationCategory, string> = {
  ongeval: 'Ongeval',
  file: 'File / langzaam rijdend verkeer',
  hinder: 'Hinder / obstakel op de weg',
  afsluiting: 'Weg- of rijbaanafsluiting',
  rijstrook: 'Rijstrookafsluiting',
  werkzaamheden: 'Wegwerkzaamheden',
  snelheid: 'Tijdelijke snelheidsbeperking',
  omleiding: 'Omleiding ingesteld',
  overig: 'Verkeersmaatregel',
};

function classifySituation(
  recordTypeRaw: string,
  recordXml: string
): { category: SituationCategory; subtype: string } {
  const t = recordTypeRaw.replace(/^[a-zA-Z0-9_-]+:/, '');

  if (t === 'Accident' || t.includes('Accident')) {
    const sub = extractFirstTagText(recordXml, 'accidentType') || 'accident';
    return { category: 'ongeval', subtype: sub };
  }

  if (t === 'AbnormalTraffic') {
    const sub = extractFirstTagText(recordXml, 'abnormalTrafficType') || 'queuingTraffic';
    return { category: 'file', subtype: sub };
  }

  if (
    t === 'VehicleObstruction' ||
    t === 'GeneralObstruction' ||
    t === 'AnimalPresenceObstruction' ||
    t === 'EnvironmentalObstruction' ||
    t === 'InfrastructureDamageObstruction' ||
    t === 'PoorEnvironmentConditions'
  ) {
    const sub =
      extractFirstTagText(recordXml, 'vehicleObstructionType') ||
      extractFirstTagText(recordXml, 'obstructionType') ||
      extractFirstTagText(recordXml, 'animalPresenceType') ||
      extractFirstTagText(recordXml, 'environmentalObstructionType') ||
      extractFirstTagText(recordXml, 'infrastructureDamageType') ||
      t;
    return { category: 'hinder', subtype: sub };
  }

  if (t === 'MaintenanceWorks' || t === 'ConstructionWorks' || t.includes('Roadworks')) {
    const sub =
      extractFirstTagText(recordXml, 'roadMaintenanceType') ||
      extractFirstTagText(recordXml, 'constructionWorkType') ||
      t;
    return { category: 'werkzaamheden', subtype: sub };
  }

  if (t === 'SpeedManagement') {
    const sub =
      extractFirstTagText(recordXml, 'speedManagementType') ||
      'speedLimitInForceForSafetyReasons';
    return { category: 'snelheid', subtype: sub };
  }

  if (t === 'ReroutingManagement') {
    const sub = extractFirstTagText(recordXml, 'reroutingManagementType') || 'rerouting';
    return { category: 'omleiding', subtype: sub };
  }

  if (t === 'RoadOrCarriagewayOrLaneManagement') {
    const mgmt =
      extractFirstTagText(recordXml, 'roadOrCarriagewayOrLaneManagementType') || '';
    const lower = mgmt.toLowerCase();
    if (
      lower.includes('lane') ||
      lower.includes('shoulder') ||
      lower.includes('contraflow') ||
      lower.includes('alternate') ||
      lower.includes('narrow')
    ) {
      return { category: 'rijstrook', subtype: mgmt || 'laneClosures' };
    }
    return { category: 'afsluiting', subtype: mgmt || 'roadClosed' };
  }

  const fallbackSub =
    extractFirstTagText(recordXml, 'generalNetworkManagementType') ||
    extractFirstTagText(recordXml, 'publicEventType') ||
    t;
  return { category: 'overig', subtype: fallbackSub };
}

function isRecordValidNow(recordXml: string, nowMs: number): {
  active: boolean;
  startIso: string | null;
  endIso: string | null;
  overrunning: boolean;
} {
  const status = extractFirstTagText(recordXml, 'validityStatus');
  if (status === 'suspended') {
    return { active: false, startIso: null, endIso: null, overrunning: false };
  }
  const overrunning = extractFirstTagText(recordXml, 'overrunning') === 'true';
  const startIso = extractFirstTagText(recordXml, 'overallStartTime');
  const endIso = extractFirstTagText(recordXml, 'overallEndTime');

  const startMs = startIso ? Date.parse(startIso) : NaN;
  const endMs = endIso ? Date.parse(endIso) : NaN;

  if (Number.isFinite(startMs) && nowMs < startMs) {
    return { active: false, startIso, endIso, overrunning };
  }
  if (!overrunning && Number.isFinite(endMs) && nowMs > endMs) {
    return { active: false, startIso, endIso, overrunning };
  }

  // Check explicit validPeriod blocks if present
  const periodRegex = /<(?:[a-zA-Z0-9_-]+:)?validPeriod>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?validPeriod>/gi;
  const periods: Array<{ s: number; e: number }> = [];
  let pm: RegExpExecArray | null;
  while ((pm = periodRegex.exec(recordXml)) !== null) {
    const ps = extractFirstTagText(pm[1], 'startOfPeriod');
    const pe = extractFirstTagText(pm[1], 'endOfPeriod');
    const sMs = ps ? Date.parse(ps) : -Infinity;
    const eMs = pe ? Date.parse(pe) : Infinity;
    periods.push({
      s: Number.isFinite(sMs) ? sMs : -Infinity,
      e: Number.isFinite(eMs) ? eMs : Infinity,
    });
  }

  if (periods.length > 0 && !overrunning) {
    const inAnyPeriod = periods.some((p) => nowMs >= p.s && nowMs <= p.e);
    if (!inAnyPeriod) {
      return { active: false, startIso, endIso, overrunning };
    }
  }

  return { active: true, startIso, endIso, overrunning };
}

function extractRecordGeometry(recordXml: string): {
  type: 'Point' | 'LineString';
  coordinates: [number, number] | Array<[number, number]>;
} | null {
  // 1. Check gmlLineString posList (LineString)
  const posList = extractFirstTagText(recordXml, 'posList');
  if (posList) {
    const coords = parsePosList(posList);
    if (coords.length >= 2) {
      return { type: 'LineString', coordinates: simplifyLineCoords(coords, 60) };
    }
    if (coords.length === 1) {
      return { type: 'Point', coordinates: coords[0] };
    }
  }

  // 2. Check pointCoordinates (Point or multiple points -> LineString)
  const ptRegex =
    /<(?:[a-zA-Z0-9_-]+:)?pointCoordinates>[\s\S]*?<(?:[a-zA-Z0-9_-]+:)?latitude>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?latitude>[\s\S]*?<(?:[a-zA-Z0-9_-]+:)?longitude>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?longitude>[\s\S]*?<\/(?:[a-zA-Z0-9_-]+:)?pointCoordinates>/gi;
  const pts: Array<[number, number]> = [];
  let m: RegExpExecArray | null;
  while ((m = ptRegex.exec(recordXml)) !== null) {
    const lat = Number(m[1].trim());
    const lon = Number(m[2].trim());
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      lat >= 49 &&
      lat <= 55 &&
      lon >= 2 &&
      lon <= 9
    ) {
      pts.push([round5(lon), round5(lat)]);
    }
  }

  if (pts.length === 1) {
    return { type: 'Point', coordinates: pts[0] };
  }
  if (pts.length >= 2) {
    // If all points are identical, return Point
    const first = pts[0];
    const distinct = pts.some((p) => Math.abs(p[0] - first[0]) > 1e-5 || Math.abs(p[1] - first[1]) > 1e-5);
    if (!distinct) {
      return { type: 'Point', coordinates: first };
    }
    return { type: 'LineString', coordinates: simplifyLineCoords(pts, 40) };
  }

  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Stream-splits a gzipped or plain XML HTTP Response by closing tag so 145MB XML files
 * are parsed chunk-by-chunk with low peak memory usage.
 */
async function streamXmlElements(
  res: Response,
  closeTag: string,
  onPublicationTime: (iso: string) => void,
  onElement: (elementXml: string) => void
): Promise<void> {
  if (!res.body) return;

  const nodeStream = Readable.fromWeb(res.body as any);
  const chunks: Buffer[] = [];
  let headChecked = false;
  let pubTimeFound = false;

  await new Promise<void>((resolve, reject) => {
    let bufferStr = '';
    let gunzip: zlib.Gunzip | null = null;

    const processText = (text: string) => {
      bufferStr += text;

      if (!pubTimeFound) {
        const pubMatch = bufferStr.match(
          /<(?:[a-zA-Z0-9_-]+:)?publicationTime>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?publicationTime>/i
        );
        if (pubMatch) {
          pubTimeFound = true;
          onPublicationTime(pubMatch[1].trim());
        }
      }

      let idx = bufferStr.indexOf(closeTag);
      while (idx !== -1) {
        const endPos = idx + closeTag.length;
        const segment = bufferStr.slice(0, endPos);
        bufferStr = bufferStr.slice(endPos);
        onElement(segment);
        idx = bufferStr.indexOf(closeTag);
      }

      // Safety trim if buffer grows without matching closeTag (e.g. huge header/footer)
      if (bufferStr.length > 5_000_000) {
        bufferStr = bufferStr.slice(-1_000_000);
      }
    };

    const attachDecompressed = (stream: NodeJS.ReadableStream) => {
      stream.on('data', (chunk: Buffer) => {
        processText(chunk.toString('utf8'));
      });
      stream.on('end', () => resolve());
      stream.on('error', (err) => reject(err));
    };

    nodeStream.on('data', (chunk: Buffer) => {
      if (!headChecked) {
        chunks.push(chunk);
        const combined = Buffer.concat(chunks);
        if (combined.length < 2) return;
        headChecked = true;
        const isGzip = combined[0] === 0x1f && combined[1] === 0x8b;
        if (isGzip) {
          gunzip = zlib.createGunzip();
          attachDecompressed(gunzip);
          gunzip.write(combined);
        } else {
          processText(combined.toString('utf8'));
        }
      } else if (gunzip) {
        gunzip.write(chunk);
      } else {
        processText(chunk.toString('utf8'));
      }
    });

    nodeStream.on('end', () => {
      if (!headChecked && chunks.length > 0) {
        processText(Buffer.concat(chunks).toString('utf8'));
      }
      if (gunzip) {
        gunzip.end();
      } else {
        resolve();
      }
    });

    nodeStream.on('error', (err) => reject(err));
  });
}

export class NdwWorker {
  private boundary: MunicipalityBoundaryFeature;
  private boundaryBBox: BBox;
  private adjacentBoundaries: AdjacentBoundariesCollection = {
    type: 'FeatureCollection',
    features: [],
  };

  private cacheDir: string;
  private speedSites = new Map<string, SpeedSiteConfig>();
  private ttSites = new Map<string, TravelTimeSiteConfig>();

  private situationsGeoJson: NdwGeoJsonCollection<NdwSituationProperties> = {
    type: 'FeatureCollection',
    features: [],
  };
  private bridgesGeoJson: NdwGeoJsonCollection<NdwBridgeProperties> = {
    type: 'FeatureCollection',
    features: [],
  };
  private dripsGeoJson: NdwGeoJsonCollection<NdwDripProperties> = {
    type: 'FeatureCollection',
    features: [],
  };
  private speedsGeoJson: NdwGeoJsonCollection<NdwSpeedProperties> = {
    type: 'FeatureCollection',
    features: [],
  };
  private traveltimesGeoJson: NdwGeoJsonCollection<NdwTravelTimeProperties> = {
    type: 'FeatureCollection',
    features: [],
  };
  private coverageGeoJson: NdwGeoJsonCollection<NdwCoverageProperties> = {
    type: 'FeatureCollection',
    features: [],
  };

  private dripImages = new Map<string, Buffer>();

  // Pre-gzipped JSON buffers for ultra-fast API responses (both full NL and GM1708-only)
  private gzippedLayers: Record<string, Buffer | null> = {
    situations: null,
    bridges: null,
    drips: null,
    speeds: null,
    traveltimes: null,
    coverage: null,
  };
  private gzippedGm1708Layers: Record<string, Buffer | null> = {
    situations: null,
    bridges: null,
    drips: null,
    speeds: null,
    traveltimes: null,
    coverage: null,
  };

  private status: NdwStatusResponse;
  private httpCache: Record<FeedKey, FeedHttpCache>;
  private lastConfigFetchMs: { speed_config: number; tt_config: number } = {
    speed_config: 0,
    tt_config: 0,
  };
  private rateLimitUntilMs = 0;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private isPolling = false;
  private lastManualRefreshMs = 0;
  public readonly historyStore: NdwHistoryStore;
  public readonly bridgeStore: BridgeStatsStore;

  constructor(
    fallbackPolygonPath: string,
    adjacentPolygonsPath: string,
    cacheDir: string
  ) {
    this.cacheDir = cacheDir;
    fs.mkdirSync(this.cacheDir, { recursive: true });

    const polyJson = JSON.parse(fs.readFileSync(fallbackPolygonPath, 'utf8'));
    this.boundary = {
      type: 'Feature',
      properties: {
        code: 'GM1708',
        cbs_code: '1708',
        name: 'Steenwijkerland',
        centroid_lat: 52.766,
        centroid_lon: 6.062,
        poll_radius_nm: 25,
        source_url: PDOK_GM1708_URL,
      },
      geometry: {
        type: 'MultiPolygon',
        coordinates: polyJson.coordinates,
      },
    };
    this.boundaryBBox = computePolygonBBox(this.boundary.geometry.coordinates);

    try {
      const adjJson = JSON.parse(fs.readFileSync(adjacentPolygonsPath, 'utf8'));
      if (adjJson?.type === 'FeatureCollection' && Array.isArray(adjJson.features)) {
        this.adjacentBoundaries = adjJson;
      }
    } catch {
      // Ignore if missing
    }

    this.httpCache = {
      situations: { etag: null, lastModified: null, fetchedAt: null, httpStatus: null },
      bridges: { etag: null, lastModified: null, fetchedAt: null, httpStatus: null },
      drips: { etag: null, lastModified: null, fetchedAt: null, httpStatus: null },
      speed_config: { etag: null, lastModified: null, fetchedAt: null, httpStatus: null },
      speeds: { etag: null, lastModified: null, fetchedAt: null, httpStatus: null },
      tt_config: { etag: null, lastModified: null, fetchedAt: null, httpStatus: null },
      traveltimes: { etag: null, lastModified: null, fetchedAt: null, httpStatus: null },
    };

    const makeSource = (key: FeedKey): NdwSourceStatus => ({
      url: NDW_FEED_URLS[key],
      last_modified: null,
      fetched_at: null,
      http_status: null,
    });

    this.status = {
      layers: {
        situations: { ready: false, count: 0, count_gm1708: 0, updated: null, meta: {} },
        bridges: { ready: false, count: 0, count_gm1708: 0, updated: null, meta: {} },
        drips: { ready: false, count: 0, count_gm1708: 0, updated: null, meta: {} },
        speeds: { ready: false, count: 0, count_gm1708: 0, updated: null, meta: {} },
        traveltimes: { ready: false, count: 0, count_gm1708: 0, updated: null, meta: {} },
        coverage: { ready: false, count: 0, count_gm1708: 0, updated: null, meta: {} },
      },
      sources: {
        situations: makeSource('situations'),
        bridges: makeSource('bridges'),
        drips: makeSource('drips'),
        speed_config: makeSource('speed_config'),
        speeds: makeSource('speeds'),
        tt_config: makeSource('tt_config'),
        traveltimes: makeSource('traveltimes'),
      },
      errors: {},
      server_time: new Date().toISOString(),
    };

    this.historyStore = new NdwHistoryStore(this.cacheDir);
    this.bridgeStore = new BridgeStatsStore(this.cacheDir);
    this.loadDiskCaches();
    if (this.ttSites.size > 0 || this.speedSites.size > 0) {
      this.rebuildCoverageLayer(false);
    }
    this.rebuildBridgesLayer(this.status.layers.bridges.meta?.publication_time || null, false);
    this.recordGm1708HistorySnapshot();
  }

  public recordGm1708HistorySnapshot(): void {
    try {
      this.historyStore.recordFromLayers({
        speeds: this.speedsGeoJson,
        traveltimes: this.traveltimesGeoJson,
        situations: this.situationsGeoJson,
        bridges: this.bridgesGeoJson,
      });
    } catch (err) {
      console.error('Fout bij loggen GM1708-snapshot:', err);
    }
  }

  public getBoundary(): MunicipalityBoundaryFeature {
    return this.boundary;
  }

  public getAdjacentBoundaries(): AdjacentBoundariesCollection {
    return this.adjacentBoundaries;
  }

  public getStatus(): NdwStatusResponse {
    return {
      ...this.status,
      server_time: new Date().toISOString(),
    };
  }

  public getDripImage(id: string): Buffer | null {
    if (!id || id.length > 160) return null;
    return this.dripImages.get(id) || null;
  }

  public getBridgeStats(scope: NdwScope = 'gm1708'): NdwBridgeStatsResponse {
    return this.bridgeStore.buildStatsResponse(this.bridgesGeoJson, scope);
  }

  public getLayerBuffer(
    layer: 'situations' | 'bridges' | 'drips' | 'speeds' | 'traveltimes' | 'coverage',
    scope: 'gm1708' | 'all' = 'gm1708'
  ): { gzipped: Buffer; rawJson: string } {
    if (scope === 'gm1708') {
      const existingGm = this.gzippedGm1708Layers[layer];
      if (existingGm) {
        return { gzipped: existingGm, rawJson: '' };
      }
      const data = this.getLayerCollection(layer);
      const gmOnly = {
        type: 'FeatureCollection' as const,
        features: data.features.filter((f) => Boolean(f.properties?.in_gm1708)),
      };
      const rawJson = JSON.stringify(gmOnly);
      const gzipped = zlib.gzipSync(rawJson);
      this.gzippedGm1708Layers[layer] = gzipped;
      return { gzipped, rawJson };
    }

    const existing = this.gzippedLayers[layer];
    if (existing) {
      return { gzipped: existing, rawJson: '' };
    }
    const data = this.getLayerCollection(layer);
    const rawJson = JSON.stringify(data);
    const gzipped = zlib.gzipSync(rawJson);
    this.gzippedLayers[layer] = gzipped;
    return { gzipped, rawJson };
  }

  public getLayerCollection(
    layer: 'situations' | 'bridges' | 'drips' | 'speeds' | 'traveltimes' | 'coverage'
  ): NdwGeoJsonCollection<any> {
    switch (layer) {
      case 'situations':
        return this.situationsGeoJson;
      case 'bridges':
        return this.bridgesGeoJson;
      case 'drips':
        return this.dripsGeoJson;
      case 'speeds':
        return this.speedsGeoJson;
      case 'traveltimes':
        return this.traveltimesGeoJson;
      case 'coverage':
        return this.coverageGeoJson;
    }
  }

  private setLayerData(
    layer: 'situations' | 'bridges' | 'drips' | 'speeds' | 'traveltimes' | 'coverage',
    collection: NdwGeoJsonCollection<any>,
    meta: Record<string, any>,
    saveToDisk = true
  ) {
    if (layer === 'situations') this.situationsGeoJson = collection;
    else if (layer === 'bridges') this.bridgesGeoJson = collection;
    else if (layer === 'drips') this.dripsGeoJson = collection;
    else if (layer === 'speeds') this.speedsGeoJson = collection;
    else if (layer === 'traveltimes') this.traveltimesGeoJson = collection;
    else if (layer === 'coverage') this.coverageGeoJson = collection;

    const raw = JSON.stringify(collection);
    this.gzippedLayers[layer] = zlib.gzipSync(raw);

    const gmFeatures = collection.features.filter((f) => Boolean(f.properties?.in_gm1708));
    this.gzippedGm1708Layers[layer] = zlib.gzipSync(
      JSON.stringify({ type: 'FeatureCollection', features: gmFeatures })
    );

    const countGm1708 = gmFeatures.length;
    this.status.layers[layer] = {
      ready: true,
      count: collection.features.length,
      count_gm1708: countGm1708,
      updated: new Date().toISOString(),
      meta,
    };

    if (saveToDisk) {
      try {
        fs.writeFileSync(path.join(this.cacheDir, `layer-${layer}.json.gz`), this.gzippedLayers[layer]!);
        fs.writeFileSync(
          path.join(this.cacheDir, 'status-snapshot.json'),
          JSON.stringify({ layers: this.status.layers, sources: this.status.sources })
        );
      } catch {
        // Non-fatal cache write error
      }
    }
  }

  private loadDiskCaches() {
    try {
      const speedCfgPath = path.join(this.cacheDir, 'speed-sites.json.gz');
      if (fs.existsSync(speedCfgPath)) {
        const stat = fs.statSync(speedCfgPath);
        const parsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(speedCfgPath)).toString('utf8')) as SpeedSiteConfig[];
        for (const s of parsed) this.speedSites.set(s.id, s);
        this.lastConfigFetchMs.speed_config = stat.mtimeMs;
      }
    } catch {}

    try {
      const ttCfgPath = path.join(this.cacheDir, 'tt-sites.json.gz');
      if (fs.existsSync(ttCfgPath)) {
        const stat = fs.statSync(ttCfgPath);
        const parsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(ttCfgPath)).toString('utf8')) as TravelTimeSiteConfig[];
        for (const s of parsed) this.ttSites.set(s.id, s);
        this.lastConfigFetchMs.tt_config = stat.mtimeMs;
      }
    } catch {}

    let savedStatus: any = null;
    try {
      const stPath = path.join(this.cacheDir, 'status-snapshot.json');
      if (fs.existsSync(stPath)) {
        savedStatus = JSON.parse(fs.readFileSync(stPath, 'utf8'));
      }
    } catch {}

    for (const layer of ['situations', 'bridges', 'drips', 'speeds', 'traveltimes'] as const) {
      try {
        const p = path.join(this.cacheDir, `layer-${layer}.json.gz`);
        if (fs.existsSync(p)) {
          const gz = fs.readFileSync(p);
          const col = JSON.parse(zlib.gunzipSync(gz).toString('utf8')) as NdwGeoJsonCollection<any>;
          if (layer === 'drips') {
            for (const f of col.features) {
              if (typeof f.properties.has_image !== 'boolean') f.properties.has_image = false;
              if (typeof f.properties.has_display !== 'boolean') {
                f.properties.has_display = Boolean(f.properties.has_text || f.properties.has_image);
              }
            }
          }
          const meta = savedStatus?.layers?.[layer]?.meta || {};
          this.setLayerData(layer, col, meta, false);
          if (savedStatus?.layers?.[layer]?.updated) {
            this.status.layers[layer].updated = savedStatus.layers[layer].updated;
          }
        }
      } catch {}
    }

    if (savedStatus?.sources) {
      for (const key of Object.keys(NDW_FEED_URLS) as FeedKey[]) {
        if (savedStatus.sources[key]) {
          this.status.sources[key] = {
            ...this.status.sources[key],
            ...savedStatus.sources[key],
          };
          // Restore Last-Modified for config feeds so conditional GETs skip unchanged large configs
          if ((key === 'speed_config' || key === 'tt_config') && savedStatus.sources[key].last_modified) {
            this.httpCache[key].lastModified = savedStatus.sources[key].last_modified;
          }
        }
      }
    }
  }

  private isPointInGm1708(lon: number, lat: number): boolean {
    if (
      lon < this.boundaryBBox.minLon ||
      lon > this.boundaryBBox.maxLon ||
      lat < this.boundaryBBox.minLat ||
      lat > this.boundaryBBox.maxLat
    ) {
      return false;
    }
    try {
      return booleanPointInPolygon(point([lon, lat]), this.boundary as any);
    } catch {
      return false;
    }
  }

  private isPointInRegion(lon: number, lat: number): boolean {
    return (
      lon >= REGION_BBOX.minLon &&
      lon <= REGION_BBOX.maxLon &&
      lat >= REGION_BBOX.minLat &&
      lat <= REGION_BBOX.maxLat
    );
  }

  private isLineInGm1708(coords: Array<[number, number]>): boolean {
    let anyInBBox = false;
    for (const [lon, lat] of coords) {
      if (
        lon >= this.boundaryBBox.minLon &&
        lon <= this.boundaryBBox.maxLon &&
        lat >= this.boundaryBBox.minLat &&
        lat <= this.boundaryBBox.maxLat
      ) {
        anyInBBox = true;
        break;
      }
    }
    if (!anyInBBox) return false;
    for (let i = 0; i < coords.length; i++) {
      if (this.isPointInGm1708(coords[i][0], coords[i][1])) return true;
      if (i + 1 < coords.length) {
        const midLon = (coords[i][0] + coords[i + 1][0]) / 2;
        const midLat = (coords[i][1] + coords[i + 1][1]) / 2;
        if (this.isPointInGm1708(midLon, midLat)) return true;
      }
    }
    return false;
  }

  private isLineInRegion(coords: Array<[number, number]>): boolean {
    return coords.some(([lon, lat]) => this.isPointInRegion(lon, lat));
  }

  private async fetchNdwFeed(
    key: FeedKey,
    force = false
  ): Promise<{ res: Response | null; notModified: boolean }> {
    const now = Date.now();
    if (now < this.rateLimitUntilMs) {
      return { res: null, notModified: false };
    }

    const url = NDW_FEED_URLS[key];
    const cache = this.httpCache[key];
    const headers: Record<string, string> = {
      'User-Agent': 'SteenwijkerlandVerkeerKaart/1.0 (+https://onafhankelijksteenwijkerland.nl)',
      Accept: 'application/gzip, application/xml, text/xml, */*',
    };
    if (!force && cache.lastModified) {
      headers['If-Modified-Since'] = cache.lastModified;
    }
    if (!force && cache.etag) {
      headers['If-None-Match'] = cache.etag;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 35_000);
    try {
      const res = await fetch(url, { headers, signal: controller.signal });
      cache.httpStatus = res.status;
      this.status.sources[key].http_status = res.status;

      if (res.status === 304) {
        this.status.sources[key].fetched_at = new Date().toISOString();
        delete this.status.errors[key];
        return { res: null, notModified: true };
      }

      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const waitSec = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(300, retryAfter) : 90;
        this.rateLimitUntilMs = Date.now() + waitSec * 1000;
        this.status.errors[key] = `NDW rate-limit (429), wacht ${waitSec}s — gecachete data blijft actief`;
        return { res: null, notModified: false };
      }

      if (!res.ok) {
        this.status.errors[key] = `NDW HTTP ${res.status}`;
        return { res: null, notModified: false };
      }

      const lm = res.headers.get('last-modified');
      const etag = res.headers.get('etag');
      if (lm) cache.lastModified = lm;
      if (etag) cache.etag = etag;
      cache.fetchedAt = new Date().toISOString();
      this.status.sources[key] = {
        url,
        last_modified: cache.lastModified,
        fetched_at: cache.fetchedAt,
        http_status: res.status,
      };
      delete this.status.errors[key];
      return { res, notModified: false };
    } catch (err: any) {
      this.status.errors[key] = err?.message || 'Netwerkfout bij ophalen NDW-feed';
      return { res: null, notModified: false };
    } finally {
      clearTimeout(timeout);
    }
  }

  private async fetchTextFromResponse(res: Response): Promise<string> {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
      return zlib.gunzipSync(buf).toString('utf8');
    }
    return buf.toString('utf8');
  }

  private async updateSituations(force = false): Promise<void> {
    const { res, notModified } = await this.fetchNdwFeed('situations', force);
    if (notModified || !res) return;

    const xml = await this.fetchTextFromResponse(res);
    const pubTime = extractFirstTagText(xml, 'publicationTime');
    const nowMs = Date.now();
    const features: Array<NdwGeoJsonFeature<NdwSituationProperties>> = [];
    let skippedNoGeom = 0;

    const liveBridgeEvents: RawNdwBridgeEvent[] = [];

    const sitBlocks = xml.split(/<(?:[a-zA-Z0-9_-]+:)?situation(?:\s|>)/i).slice(1);
    for (const sitBlock of sitBlocks) {
      const sitId = extractAttr(sitBlock.slice(0, 200), 'id') || 'sit';
      const overallSeverity = extractFirstTagText(sitBlock.slice(0, 600), 'overallSeverity') || 'unknown';

      const recParts = sitBlock.split(/<(?:[a-zA-Z0-9_-]+:)?situationRecord\s/i).slice(1);
      for (const recRaw of recParts) {
        const recEnd = recRaw.indexOf('</sit:situationRecord>');
        const recXml = recEnd !== -1 ? recRaw.slice(0, recEnd) : recRaw;
        const tagEnd = recXml.indexOf('>');
        const headerAttrs = tagEnd !== -1 ? recXml.slice(0, tagEnd) : '';
        const recId = extractAttr(headerAttrs, 'id') || `${sitId}_rec`;
        const xsiType = extractAttr(headerAttrs, 'type') || 'GeneralNetworkManagement';

        const validity = isRecordValidNow(recXml, nowMs);
        if (!validity.active) continue;

        const geom = extractRecordGeometry(recXml);
        if (!geom) {
          skippedNoGeom++;
          continue;
        }

        const { category, subtype } = classifySituation(xsiType, recXml);
        const roadNum =
          extractFirstTagText(recXml, 'roadNumber') ||
          extractFirstTagText(recXml, 'roadName') ||
          '';
        const comments = extractAllTagTexts(recXml, 'generalPublicComment');
        const readableSub = humanizeDatexToken(subtype) || CATEGORY_DUTCH_FALLBACK[category];
        const description = comments.join(' · ') || readableSub;
        const source = extractFirstTagText(recXml, 'sourceName') || 'NDW';
        const speedLimitRaw = extractFirstTagText(recXml, 'temporarySpeedLimit');
        const speedLimitKmh =
          speedLimitRaw && Number.isFinite(Number(speedLimitRaw))
            ? Math.round(Number(speedLimitRaw))
            : null;

        const titleParts = [
          roadNum,
          speedLimitKmh && category === 'snelheid'
            ? `Max ${speedLimitKmh} km/u`
            : readableSub,
        ].filter(Boolean);
        const title = titleParts.join(' — ') || CATEGORY_DUTCH_FALLBACK[category];

        // Also feed real-time bridgeSwingInOperation openings into BridgeStatsStore
        if (subtype === 'bridgeSwingInOperation') {
          const coord: [number, number] =
            geom.type === 'Point'
              ? (geom.coordinates as [number, number])
              : (geom.coordinates as Array<[number, number]>)[0];
          const risCode = extractFirstTagText(recXml, 'externalLocationCode') || '';
          const startMsParsed = validity.startIso ? Date.parse(validity.startIso) : nowMs;
          const endMsParsed = validity.endIso ? Date.parse(validity.endIso) : NaN;
          liveBridgeEvents.push({
            situationId: recId,
            title: comments[0] || (roadNum ? `${roadNum} — Brug` : risCode ? `Brug ${risCode}` : 'Beweegbare brug'),
            road: roadNum,
            risCode,
            source,
            lon: coord[0],
            lat: coord[1],
            startMs: Number.isFinite(startMsParsed) ? startMsParsed : nowMs,
            endMs: Number.isFinite(endMsParsed) ? endMsParsed : null,
            feed: 'actueel_beeld',
          });
        }

        const inGm1708 =
          geom.type === 'Point'
            ? this.isPointInGm1708(geom.coordinates[0] as number, geom.coordinates[1] as number)
            : this.isLineInGm1708(geom.coordinates as Array<[number, number]>);

        const inRegion =
          geom.type === 'Point'
            ? this.isPointInRegion(geom.coordinates[0] as number, geom.coordinates[1] as number)
            : this.isLineInRegion(geom.coordinates as Array<[number, number]>);

        features.push({
          type: 'Feature',
          geometry: geom as any,
          properties: {
            id: recId,
            layer: 'situations',
            category,
            record_type: xsiType.replace(/^[a-zA-Z0-9_-]+:/, ''),
            subtype,
            title,
            description,
            road: roadNum,
            severity: overallSeverity,
            source,
            start_time: validity.startIso,
            end_time: validity.endIso,
            overrunning: validity.overrunning,
            speed_limit_kmh: speedLimitKmh,
            in_gm1708: inGm1708,
            in_region: inRegion,
            geom_kind: geom.type === 'Point' ? 'point' : 'line',
          },
        });
      }
    }

    // Track real-time bridge openings & closings from actueel_beeld
    this.bridgeStore.ingestLiveActueelBeeldBridges(liveBridgeEvents, nowMs);

    const catCounts: Record<string, number> = {};
    const catCountsGm1708: Record<string, number> = {};
    for (const f of features) {
      const c = f.properties.category;
      catCounts[c] = (catCounts[c] || 0) + 1;
      if (f.properties.in_gm1708) {
        catCountsGm1708[c] = (catCountsGm1708[c] || 0) + 1;
      }
    }

    this.setLayerData(
      'situations',
      { type: 'FeatureCollection', features },
      {
        publication_time: pubTime,
        skipped_no_geometry: skippedNoGeom,
        categories: catCounts,
        categories_gm1708: catCountsGm1708,
      }
    );
  }

  private rebuildBridgesLayer(pubTime: string | null, saveToDisk = true): void {
    const nowMs = Date.now();
    const collection = this.bridgeStore.buildBridgesGeoJson(
      nowMs,
      (lon, lat) => this.isPointInGm1708(lon, lat),
      (lon, lat) => this.isPointInRegion(lon, lat)
    );
    if (!saveToDisk && collection.features.length === 0) return;

    const activeCount = collection.features.filter((f) => f.properties.state === 'active').length;
    const activeGm1708 = collection.features.filter(
      (f) => f.properties.state === 'active' && f.properties.in_gm1708
    ).length;
    const upcomingCount = collection.features.filter((f) => f.properties.state === 'upcoming').length;
    const closedCount = collection.features.filter((f) => f.properties.state === 'closed').length;
    const closedGm1708 = collection.features.filter(
      (f) => f.properties.state === 'closed' && f.properties.in_gm1708
    ).length;
    const ndwConnectedCount = collection.features.filter((f) => f.properties.ndw_connected).length;

    this.setLayerData(
      'bridges',
      collection,
      {
        publication_time: pubTime,
        active_count: activeCount,
        active_gm1708: activeGm1708,
        upcoming_count: upcomingCount,
        closed_count: closedCount,
        closed_gm1708: closedGm1708,
        ndw_connected_count: ndwConnectedCount,
      },
      saveToDisk
    );
  }

  private rebuildCoverageLayer(saveToDisk = false): void {
    if (this.ttSites.size === 0 && this.speedSites.size === 0) return;

    const liveTtMap = new Map<string, { delayed: boolean }>();
    for (const f of this.traveltimesGeoJson.features) {
      liveTtMap.set(f.properties.id, { delayed: f.properties.delayed });
    }
    const liveSpeedMap = new Map<string, { speed_kmh: number | null; flow_vph: number | null }>();
    for (const f of this.speedsGeoJson.features) {
      liveSpeedMap.set(f.properties.id, {
        speed_kmh: f.properties.speed_kmh,
        flow_vph: f.properties.flow_vph,
      });
    }

    const features: Array<NdwGeoJsonFeature<NdwCoverageProperties>> = [];
    let ttTotal = 0;
    let ttGm = 0;
    let spTotal = 0;
    let spGm = 0;

    for (const cfg of this.ttSites.values()) {
      ttTotal++;
      if (cfg.inGm1708) ttGm++;
      const live = liveTtMap.get(cfg.id);
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: cfg.coords },
        properties: {
          id: `tt:${cfg.id}`,
          layer: 'coverage',
          kind: 'traveltime_route',
          name: cfg.name,
          road: inferRoadLabel(cfg.name, cfg.id),
          has_live_data: Boolean(live),
          has_deviation: Boolean(live?.delayed),
          length_m: cfg.lengthM,
          lanes: null,
          equipment: 'NDW Reistijdtraject',
          in_gm1708: cfg.inGm1708,
          in_region: cfg.inRegion,
        },
      });
    }

    // Offset overlapping bidirectional speed sensors slightly so both directions stay clickable
    const coordBuckets = new Map<string, number>();
    for (const cfg of this.speedSites.values()) {
      const key = `${cfg.lon.toFixed(4)},${cfg.lat.toFixed(4)}`;
      coordBuckets.set(key, (coordBuckets.get(key) || 0) + 1);
    }

    for (const cfg of this.speedSites.values()) {
      spTotal++;
      if (cfg.inGm1708) spGm++;
      const live = liveSpeedMap.get(cfg.id);
      const road = inferRoadLabel(cfg.name, cfg.id);
      const isHighway = road === 'A32' || road.startsWith('A');
      const hasDeviation =
        Boolean(live) &&
        ((live!.speed_kmh !== null && live!.speed_kmh > 0 && live!.speed_kmh < (isHighway ? 75 : 55)) ||
          (live!.flow_vph !== null && live!.flow_vph >= (cfg.lanes && cfg.lanes >= 2 ? 2200 : 1100)));

      const key = `${cfg.lon.toFixed(4)},${cfg.lat.toFixed(4)}`;
      const coord: [number, number] =
        (coordBuckets.get(key) || 0) > 1 && cfg.bearing !== null
          ? offsetCoordRightOfBearing(cfg.lon, cfg.lat, cfg.bearing, 10)
          : [cfg.lon, cfg.lat];

      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: coord },
        properties: {
          id: `sp:${cfg.id}`,
          layer: 'coverage',
          kind: 'speed_sensor',
          name: cfg.name,
          road,
          has_live_data: Boolean(live),
          has_deviation: hasDeviation,
          length_m: null,
          lanes: cfg.lanes,
          equipment: cfg.equipment || 'NDW Meetpunt',
          in_gm1708: cfg.inGm1708,
          in_region: cfg.inRegion,
        },
      });
    }

    this.setLayerData(
      'coverage',
      { type: 'FeatureCollection', features },
      {
        traveltime_routes_total: ttTotal,
        traveltime_routes_gm1708: ttGm,
        speed_sensors_total: spTotal,
        speed_sensors_gm1708: spGm,
      },
      saveToDisk
    );
  }

  private async updateBridges(force = false): Promise<void> {
    // Ensure official PDOK BGT + TOP10NL movable bridges inside GM1708 are cataloged (cached 7 days)
    await this.bridgeStore.ensurePdokGm1708Bridges((lon, lat) => this.isPointInGm1708(lon, lat));

    const { res, notModified } = await this.fetchNdwFeed('bridges', force);
    let pubTime: string | null = this.status.layers.bridges.meta?.publication_time || null;

    if (!notModified && res) {
      const xml = await this.fetchTextFromResponse(res);
      pubTime = extractFirstTagText(xml, 'publicationTime') || pubTime;
      const rawEvents: RawNdwBridgeEvent[] = [];

      const sitBlocks = xml.split(/<(?:[a-zA-Z0-9_-]+:)?situation(?:\s|>)/i).slice(1);
      for (const sitBlock of sitBlocks) {
        const sitId = extractAttr(sitBlock.slice(0, 200), 'id') || 'bridge';
        const status = extractFirstTagText(sitBlock, 'validityStatus');
        if (status === 'suspended') continue;

        const startIso = extractFirstTagText(sitBlock, 'overallStartTime');
        const endIso = extractFirstTagText(sitBlock, 'overallEndTime');
        const startMs = startIso ? Date.parse(startIso) : NaN;
        const endMs = endIso ? Date.parse(endIso) : NaN;
        if (!Number.isFinite(startMs)) continue;

        const geom = extractRecordGeometry(sitBlock);
        if (!geom) continue;
        const coord: [number, number] =
          geom.type === 'Point'
            ? (geom.coordinates as [number, number])
            : (geom.coordinates as Array<[number, number]>)[0];

        const risCode = extractFirstTagText(sitBlock, 'externalLocationCode') || '';
        const comment = extractFirstTagText(sitBlock, 'generalPublicComment');
        const roadName =
          extractFirstTagText(sitBlock, 'roadName') ||
          extractFirstTagText(sitBlock, 'roadNumber') ||
          '';
        const source = extractFirstTagText(sitBlock, 'sourceName') || 'BMS01';
        const title = comment || roadName || (risCode ? `Brug ${risCode}` : 'Beweegbare brug');

        rawEvents.push({
          situationId: sitId,
          title,
          road: roadName,
          risCode,
          source,
          lon: coord[0],
          lat: coord[1],
          startMs,
          endMs: Number.isFinite(endMs) ? endMs : null,
          feed: 'planningsfeed',
        });
      }

      this.bridgeStore.ingestPlanningsFeedEvents(rawEvents);
    }

    // Always rebuild bridges GeoJSON so active/upcoming/closed transitions & 24h/week/month stats stay up-to-date
    this.rebuildBridgesLayer(pubTime, true);
  }

  private async updateDrips(force = false): Promise<void> {
    const { res, notModified } = await this.fetchNdwFeed('drips', force);
    if (notModified || !res) return;

    const xml = await this.fetchTextFromResponse(res);
    const pubTime = extractFirstTagText(xml, 'publicationTime');

    // Payload 1: VmsTablePublication -> controller metadata & coordinates
    const controllers = new Map<
      string,
      { name: string; lat: number; lon: number; bearing: number | null }
    >();

    const ctrlRegex = /<(?:[a-zA-Z0-9_-]+:)?vmsController\s+([^>]*)>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?vmsController>/gi;
    let cm: RegExpExecArray | null;
    while ((cm = ctrlRegex.exec(xml)) !== null) {
      const id = extractAttr(cm[1], 'id');
      if (!id) continue;
      const body = cm[2];
      const latStr = extractFirstTagText(body, 'latitude');
      const lonStr = extractFirstTagText(body, 'longitude');
      const lat = latStr ? Number(latStr) : NaN;
      const lon = lonStr ? Number(lonStr) : NaN;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

      const bearingStr = extractFirstTagText(body, 'bearing');
      const bearing = bearingStr && Number.isFinite(Number(bearingStr)) ? Math.round(Number(bearingStr)) : null;
      const name = extractFirstTagText(body, 'description') || id;
      controllers.set(id, { name, lat: round5(lat), lon: round5(lon), bearing });
    }

    // Payload 2: VmsPublication -> live status, text lines & graphical PNG displays per controller
    const statuses = new Map<
      string,
      {
        workingStatus: string;
        lines: string[];
        pictogram: string | null;
        updatedAt: string | null;
        hasImage: boolean;
      }
    >();
    const nextImages = new Map<string, Buffer>();

    const statusBlocks = xml.split(/<(?:[a-zA-Z0-9_-]+:)?vmsControllerStatus(?:\s[^>]*)?>/i).slice(1);
    for (const rawBlock of statusBlocks) {
      const endIdx = rawBlock.indexOf('</vms:vmsControllerStatus>');
      const body = endIdx !== -1 ? rawBlock.slice(0, endIdx) : rawBlock;

      const refMatch = body.match(
        /<(?:[a-zA-Z0-9_-]+:)?(?:vmsControllerReference|vmsUnitReference)\s+([^>]*)/i
      );
      const id = refMatch ? extractAttr(refMatch[1], 'id') : null;
      if (!id) continue;

      const workingStatus = extractFirstTagText(body, 'workingStatus') || 'unknown';
      const updatedAt =
        extractFirstTagText(body, 'timeLastSet') ||
        extractFirstTagText(body, 'statusUpdateTime') ||
        pubTime;

      // DATEX II v3 nests <vms:textLine lineIndex="1"><vms:textLine><vms:textLine>TEXT</vms:textLine></vms:textLine></vms:textLine>
      const leafLineRegex =
        /<(?:[a-zA-Z0-9_-]+:)?(?:textLine|vmsTextLine)(?:\s[^>]*)?>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?(?:textLine|vmsTextLine)>/gi;
      const uniqueLines: string[] = [];
      let lm: RegExpExecArray | null;
      while ((lm = leafLineRegex.exec(body)) !== null) {
        const cleaned = decodeXmlEntities(lm[1]).replace(/\s+/g, ' ').trim();
        if (cleaned && cleaned !== '-' && cleaned !== '--') {
          uniqueLines.push(cleaned);
        }
      }

      const pic =
        extractFirstTagText(body, 'pictogramDescription') ||
        extractFirstTagText(body, 'supplementaryPictogramDescription') ||
        null;

      // Graphical DRIP PNG display (<vms:image><vms:imageData>...</vms:imageData><vms:imageFormat>png</vms:imageFormat></vms:image>)
      let hasImage = false;
      const imgFormat = (extractFirstTagText(body, 'imageFormat') || '').toLowerCase();
      if (imgFormat === 'png') {
        const imgMatch = body.match(
          /<(?:[a-zA-Z0-9_-]+:)?imageData>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?imageData>/i
        );
        if (imgMatch) {
          const pngBuf = decodeSafePngBase64(imgMatch[1]);
          if (pngBuf) {
            nextImages.set(id, pngBuf);
            // Solid-black blank LED PNGs compress to ~85–175 bytes; active LED displays exceed ~220 bytes
            if (workingStatus === 'working' && pngBuf.length > 220) {
              hasImage = true;
            }
          }
        }
      }

      statuses.set(id, { workingStatus, lines: uniqueLines, pictogram: pic, updatedAt, hasImage });
    }

    this.dripImages = nextImages;

    const features: Array<NdwGeoJsonFeature<NdwDripProperties>> = [];
    for (const [id, ctrl] of controllers.entries()) {
      const st = statuses.get(id);
      const lines = st?.lines || [];
      const hasText = lines.length > 0;
      const hasImage = Boolean(st?.hasImage);
      const hasDisplay = hasText || hasImage;
      const inGm1708 = this.isPointInGm1708(ctrl.lon, ctrl.lat);
      const inRegion = this.isPointInRegion(ctrl.lon, ctrl.lat);

      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [ctrl.lon, ctrl.lat] },
        properties: {
          id,
          layer: 'drips',
          name: ctrl.name,
          bearing: ctrl.bearing,
          working_status: st?.workingStatus || 'unknown',
          has_text: hasText,
          has_image: hasImage,
          has_display: hasDisplay,
          lines,
          text_preview: lines.join(' / '),
          pictogram: st?.pictogram || null,
          updated_at: st?.updatedAt || pubTime,
          in_gm1708: inGm1708,
          in_region: inRegion,
        },
      });
    }

    const withTextCount = features.filter((f) => f.properties.has_text).length;
    const withImageCount = features.filter((f) => f.properties.has_image).length;
    const activeDisplayCount = features.filter((f) => f.properties.has_display).length;
    const withTextGm1708 = features.filter((f) => f.properties.has_display && f.properties.in_gm1708).length;

    this.setLayerData(
      'drips',
      { type: 'FeatureCollection', features },
      {
        publication_time: pubTime,
        with_text_count: withTextCount,
        with_image_count: withImageCount,
        active_display_count: activeDisplayCount,
        with_text_gm1708: withTextGm1708,
      }
    );
  }

  private async ensureSpeedConfig(force = false): Promise<void> {
    const stale = Date.now() - this.lastConfigFetchMs.speed_config > 60 * 60_000;
    if (this.speedSites.size > 0 && !stale && !force) return;

    const { res, notModified } = await this.fetchNdwFeed('speed_config', force);
    if (notModified || !res) return;

    const parsedSites = new Map<string, SpeedSiteConfig>();
    await streamXmlElements(
      res,
      '</roa:measurementSite>',
      () => {},
      (segment) => {
        const startIdx = segment.lastIndexOf('<roa:measurementSite ');
        if (startIdx === -1) return;
        const siteXml = segment.slice(startIdx);
        const tagEnd = siteXml.indexOf('>');
        const id = extractAttr(siteXml.slice(0, tagEnd), 'id');
        if (!id) return;

        const latStr = extractFirstTagText(siteXml, 'latitude');
        const lonStr = extractFirstTagText(siteXml, 'longitude');
        const lat = latStr ? Number(latStr) : NaN;
        const lon = lonStr ? Number(lonStr) : NaN;
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

        const name = extractFirstTagText(siteXml, 'measurementSiteName') || id;
        const equipment = extractFirstTagText(siteXml, 'measurementEquipmentTypeUsed') || 'meetpunt';
        const lanesStr = extractFirstTagText(siteXml, 'measurementSiteNumberOfLanes');
        const lanes = lanesStr && Number.isFinite(Number(lanesStr)) ? Number(lanesStr) : null;
        const bearingStr = extractFirstTagText(siteXml, 'bearing');
        const bearing = bearingStr && Number.isFinite(Number(bearingStr)) ? Math.round(Number(bearingStr)) : null;

        // Identify anyVehicle indices for trafficSpeed and trafficFlow
        const speedAnyIndices: number[] = [];
        const flowAnyIndices: number[] = [];
        const charRegex =
          /<roa:measurementSpecificCharacteristics\s+index="(\d+)">([\s\S]*?)<\/roa:measurementSpecificCharacteristics>\s*<\/roa:measurementSpecificCharacteristics>/g;
        let cm: RegExpExecArray | null;
        while ((cm = charRegex.exec(siteXml)) !== null) {
          const idx = Number(cm[1]);
          const inner = cm[2];
          if (!inner.includes('>anyVehicle<')) continue;
          if (inner.includes('>trafficSpeed<')) speedAnyIndices.push(idx);
          else if (inner.includes('>trafficFlow<')) flowAnyIndices.push(idx);
        }

        const rLon = round5(lon);
        const rLat = round5(lat);
        parsedSites.set(id, {
          id,
          name,
          lat: rLat,
          lon: rLon,
          bearing,
          lanes,
          equipment,
          speedAnyIndices,
          flowAnyIndices,
          inGm1708: this.isPointInGm1708(rLon, rLat),
          inRegion: this.isPointInRegion(rLon, rLat),
        });
      }
    );

    if (parsedSites.size > 0) {
      this.speedSites = parsedSites;
      this.lastConfigFetchMs.speed_config = Date.now();
      try {
        fs.writeFileSync(
          path.join(this.cacheDir, 'speed-sites.json.gz'),
          zlib.gzipSync(JSON.stringify(Array.from(parsedSites.values())))
        );
      } catch {}
    }
  }

  private async updateSpeeds(force = false): Promise<void> {
    await this.ensureSpeedConfig(false);
    if (this.speedSites.size === 0) return;

    const { res, notModified } = await this.fetchNdwFeed('speeds', force);
    if (notModified || !res) return;

    let pubTime: string | null = null;
    const nowMs = Date.now();
    let staleCount = 0;
    let unknownSite = 0;
    const features: Array<NdwGeoJsonFeature<NdwSpeedProperties>> = [];

    await streamXmlElements(
      res,
      '</roa:siteMeasurements>',
      (iso) => {
        pubTime = iso;
      },
      (segment) => {
        const startIdx = segment.lastIndexOf('<roa:siteMeasurements>');
        if (startIdx === -1) return;
        const block = segment.slice(startIdx);

        const refMatch = block.match(/<roa:measurementSiteReference[^>]*id="([^"]+)"/);
        if (!refMatch) return;
        const siteId = refMatch[1];
        const cfg = this.speedSites.get(siteId);
        if (!cfg) {
          unknownSite++;
          return;
        }

        const measuredAt = extractFirstTagText(block, 'timeValue');
        if (measuredAt) {
          const tMs = Date.parse(measuredAt);
          if (Number.isFinite(tMs) && nowMs - tMs > 15 * 60_000) {
            staleCount++;
            return;
          }
        }

        const anySpeedSet = cfg.speedAnyIndices.length > 0 ? new Set(cfg.speedAnyIndices) : null;
        const anyFlowSet = cfg.flowAnyIndices.length > 0 ? new Set(cfg.flowAnyIndices) : null;

        let speedSum = 0;
        let speedWeight = 0;
        let fallbackSpeedSum = 0;
        let fallbackSpeedCount = 0;
        let flowSum = 0;
        let flowValid = false;

        const pqRegex =
          /<roa:physicalQuantity\s+index="(\d+)">([\s\S]*?)<\/roa:physicalQuantity>\s*<\/roa:physicalQuantity>/g;
        let pm: RegExpExecArray | null;
        while ((pm = pqRegex.exec(block)) !== null) {
          const idx = Number(pm[1]);
          const inner = pm[2];

          if (inner.includes('roa:TrafficSpeed')) {
            const spMatch = inner.match(/<com:speed>([^<]+)<\/com:speed>/);
            if (!spMatch) continue;
            const sp = Number(spMatch[1]);
            if (!Number.isFinite(sp) || sp < 0 || sp > 220) continue;

            const nMatch = inner.match(/numberOfInputValuesUsed="(\d+)"/);
            const w = nMatch ? Math.max(1, Number(nMatch[1])) : 1;

            if (!anySpeedSet || anySpeedSet.has(idx)) {
              speedSum += sp * w;
              speedWeight += w;
            } else {
              fallbackSpeedSum += sp;
              fallbackSpeedCount++;
            }
          } else if (inner.includes('roa:TrafficFlow')) {
            const flMatch = inner.match(/<com:vehicleFlowRate>([^<]+)<\/com:vehicleFlowRate>/);
            if (!flMatch) continue;
            const fl = Number(flMatch[1]);
            if (!Number.isFinite(fl) || fl < 0) continue;

            if (!anyFlowSet || anyFlowSet.has(idx)) {
              flowSum += fl;
              flowValid = true;
            }
          }
        }

        const avgSpeed =
          speedWeight > 0
            ? Math.round(speedSum / speedWeight)
            : fallbackSpeedCount > 0
            ? Math.round(fallbackSpeedSum / fallbackSpeedCount)
            : null;

        if (avgSpeed === null && !flowValid) return;

        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [cfg.lon, cfg.lat] },
          properties: {
            id: cfg.id,
            layer: 'speeds',
            name: cfg.name,
            speed_kmh: avgSpeed,
            flow_vph: flowValid ? Math.round(flowSum) : null,
            lanes: cfg.lanes,
            equipment: cfg.equipment,
            bearing: cfg.bearing,
            measured_at: measuredAt || pubTime,
            in_gm1708: cfg.inGm1708,
            in_region: cfg.inRegion,
          },
        });
      }
    );

    // Separate overlapping bidirectional meetpunten (e.g. N331/N333/N334/N761 Li + Re at identical coords)
    const coordBuckets = new Map<string, number>();
    for (const f of features) {
      const [lon, lat] = f.geometry.coordinates as [number, number];
      const key = `${lon.toFixed(4)},${lat.toFixed(4)}`;
      coordBuckets.set(key, (coordBuckets.get(key) || 0) + 1);
    }
    for (const f of features) {
      const [lon, lat] = f.geometry.coordinates as [number, number];
      const key = `${lon.toFixed(4)},${lat.toFixed(4)}`;
      if ((coordBuckets.get(key) || 0) > 1 && f.properties.bearing !== null) {
        f.geometry.coordinates = offsetCoordRightOfBearing(lon, lat, f.properties.bearing, 10);
      }
    }

    const withSpeedCount = features.filter((f) => f.properties.speed_kmh !== null).length;

    this.setLayerData(
      'speeds',
      { type: 'FeatureCollection', features },
      {
        publication_time: pubTime,
        with_speed: withSpeedCount,
        stale: staleCount,
        unknown_site: unknownSite,
        configured_sites: this.speedSites.size,
      }
    );
  }

  private async ensureTravelTimeConfig(force = false): Promise<void> {
    const stale = Date.now() - this.lastConfigFetchMs.tt_config > 60 * 60_000;
    if (this.ttSites.size > 0 && !stale && !force) return;

    const { res, notModified } = await this.fetchNdwFeed('tt_config', force);
    if (notModified || !res) return;

    const parsedSites = new Map<string, TravelTimeSiteConfig>();
    let skippedStraight = 0;

    await streamXmlElements(
      res,
      '</roa:measurementSite>',
      () => {},
      (segment) => {
        const startIdx = segment.lastIndexOf('<roa:measurementSite ');
        if (startIdx === -1) return;
        const siteXml = segment.slice(startIdx);
        const tagEnd = siteXml.indexOf('>');
        const id = extractAttr(siteXml.slice(0, tagEnd), 'id');
        if (!id) return;

        const posMatches = siteXml.matchAll(/<loc:posList>([^<]+)<\/loc:posList>/g);
        const allCoords: Array<[number, number]> = [];
        for (const pm of posMatches) {
          const pts = parsePosList(pm[1]);
          for (const pt of pts) {
            const last = allCoords[allCoords.length - 1];
            if (!last || last[0] !== pt[0] || last[1] !== pt[1]) {
              allCoords.push(pt);
            }
          }
        }

        if (allCoords.length < 2) return;

        // Skip synthetic straight-line connections (only 2 points spanning >1.5km) just like waarisdetreinmap
        if (allCoords.length === 2) {
          const d = haversineMeters(
            allCoords[0][1],
            allCoords[0][0],
            allCoords[1][1],
            allCoords[1][0]
          );
          if (d > 1500) {
            skippedStraight++;
            return;
          }
        }

        const name = extractFirstTagText(siteXml, 'measurementSiteName') || id;
        const lenStr = extractFirstTagText(siteXml, 'lengthAffected');
        const lengthM = lenStr && Number.isFinite(Number(lenStr)) ? Math.round(Number(lenStr)) : null;

        const simplified = simplifyLineCoords(allCoords, 28);
        const inGm1708 = this.isLineInGm1708(simplified);
        const inRegion = inGm1708 || this.isLineInRegion(simplified);

        parsedSites.set(id, {
          id,
          name,
          coords: simplified,
          lengthM,
          inGm1708,
          inRegion,
        });
      }
    );

    if (parsedSites.size > 0) {
      this.ttSites = parsedSites;
      this.lastConfigFetchMs.tt_config = Date.now();
      this.status.layers.traveltimes.meta = {
        ...this.status.layers.traveltimes.meta,
        skipped_straight: skippedStraight,
        configured_sites: parsedSites.size,
      };
      try {
        fs.writeFileSync(
          path.join(this.cacheDir, 'tt-sites.json.gz'),
          zlib.gzipSync(JSON.stringify(Array.from(parsedSites.values())))
        );
      } catch {}
    }
  }

  private async updateTravelTimes(force = false): Promise<void> {
    await this.ensureTravelTimeConfig(false);
    if (this.ttSites.size === 0) return;

    const { res, notModified } = await this.fetchNdwFeed('traveltimes', force);
    if (notModified || !res) return;

    let pubTime: string | null = null;
    const nowMs = Date.now();
    let totalMeasured = 0;
    let delayedTotal = 0;
    let delayedGm1708 = 0;
    let staleCount = 0;
    let unknownSite = 0;

    const features: Array<NdwGeoJsonFeature<NdwTravelTimeProperties>> = [];

    await streamXmlElements(
      res,
      '</roa:siteMeasurements>',
      (iso) => {
        pubTime = iso;
      },
      (segment) => {
        const startIdx = segment.lastIndexOf('<roa:siteMeasurements>');
        if (startIdx === -1) return;
        const block = segment.slice(startIdx);

        const refMatch = block.match(/<roa:measurementSiteReference[^>]*id="([^"]+)"/);
        if (!refMatch) return;
        const siteId = refMatch[1];
        const cfg = this.ttSites.get(siteId);
        if (!cfg) {
          unknownSite++;
          return;
        }

        const measuredAt = extractFirstTagText(block, 'timeValue');
        if (measuredAt) {
          const tMs = Date.parse(measuredAt);
          if (Number.isFinite(tMs) && nowMs - tMs > 15 * 60_000) {
            staleCount++;
            return;
          }
        }

        const ttMatch = block.match(/<roa:travelTime[^>]*>[\s\S]*?<roa:duration>([^<]+)<\/roa:duration>/);
        const normMatch = block.match(
          /<roa:normallyExpectedTravelTime[^>]*>[\s\S]*?<roa:duration>([^<]+)<\/roa:duration>/
        );
        if (!ttMatch || !normMatch) return;

        const durationS = Number(ttMatch[1]);
        const normalS = Number(normMatch[1]);
        if (!Number.isFinite(durationS) || !Number.isFinite(normalS) || durationS <= 0 || normalS <= 0) {
          return;
        }

        totalMeasured++;
        const ratio = Number((durationS / normalS).toFixed(2));
        const delayed = ratio >= 1.5;

        if (delayed) {
          delayedTotal++;
          if (cfg.inGm1708) delayedGm1708++;
        }

        // Keep ALL delayed segments nationwide (ratio >= 1.5) PLUS normal segments in the Steenwijkerland region
        if (!delayed && !cfg.inRegion) return;

        const speedKmh =
          cfg.lengthM && durationS > 0
            ? Math.min(160, Math.round((cfg.lengthM / durationS) * 3.6))
            : null;

        features.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: cfg.coords },
          properties: {
            id: cfg.id,
            layer: 'traveltimes',
            name: cfg.name,
            duration_s: Math.round(durationS),
            normal_s: Math.round(normalS),
            delay_s: Math.max(0, Math.round(durationS - normalS)),
            ratio,
            length_m: cfg.lengthM,
            speed_kmh: speedKmh,
            delayed,
            measured_at: measuredAt || pubTime,
            in_gm1708: cfg.inGm1708,
            in_region: cfg.inRegion,
          },
        });
      }
    );

    // Sort so highest delay ratios render on top
    features.sort((a, b) => a.properties.ratio - b.properties.ratio);

    this.setLayerData(
      'traveltimes',
      { type: 'FeatureCollection', features },
      {
        ...this.status.layers.traveltimes.meta,
        publication_time: pubTime,
        total_measured: totalMeasured,
        delayed_count: delayedTotal,
        delayed_gm1708: delayedGm1708,
        stale: staleCount,
        unknown_site: unknownSite,
      }
    );
  }

  public async pollAll(force = false): Promise<NdwStatusResponse> {
    if (this.isPolling) return this.getStatus();
    this.isPolling = true;
    try {
      // Staggered sequential polling (polite to opendata.ndw.nu rate limiter)
      await this.updateSituations(force);
      await sleep(1100);
      await this.updateBridges(force);
      await sleep(1100);
      await this.updateDrips(force);
      await sleep(1100);
      await this.updateTravelTimes(force);
      await sleep(1100);
      await this.updateSpeeds(force);
      this.rebuildCoverageLayer(false);
      this.recordGm1708HistorySnapshot();
    } finally {
      this.isPolling = false;
    }
    return this.getStatus();
  }

  public async triggerManualRefresh(): Promise<{ accepted: boolean; status: NdwStatusResponse }> {
    const now = Date.now();
    if (now - this.lastManualRefreshMs < 20_000 || this.isPolling) {
      return { accepted: false, status: this.getStatus() };
    }
    this.lastManualRefreshMs = now;
    const st = await this.pollAll(false);
    return { accepted: true, status: st };
  }

  public start(): void {
    // Immediate background boot poll (non-blocking)
    this.pollAll(false).catch((err) => {
      console.error('NDW initiële poll fout:', err);
    });

    // Ververst elke minuut (60s), exact zoals waarisdetreinmap.nl
    this.pollTimer = setInterval(() => {
      this.pollAll(false).catch((err) => {
        console.error('NDW periodieke poll fout:', err);
      });
    }, 65_000);
    this.pollTimer.unref();
  }

  public stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
