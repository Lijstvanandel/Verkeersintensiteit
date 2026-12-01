import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
  collection,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  query,
  where,
  limit,
  onSnapshot,
  serverTimestamp,
  Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import { PunctualityLogEntry, sanitizeLogId } from './utils/punctuality';
import { PassageWithTrack, PositionPoint, RouteStatus, TrafficCategory } from './types/radar';
import type { NdwHistorySnapshot } from './types/ndw';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

// Validate connection to Firestore on boot as required
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
testConnection();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function signInWithGoogle(): Promise<User | null> {
  const provider = new GoogleAuthProvider();
  const result = await signInWithPopup(auth, provider);
  return result.user;
}

export async function signOutFirebase(): Promise<void> {
  await signOut(auth);
}

export { onAuthStateChanged };
export type { User };

function clampStr(val: string | null | undefined, maxLen: number, fallback = '-'): string {
  const trimmed = (val || '').trim();
  if (!trimmed) return fallback.slice(0, maxLen);
  return trimmed.slice(0, maxLen);
}

function clampCoord(val: number | null | undefined, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampAltM(val: number | null | undefined): number {
  if (val === null || val === undefined) return -999;
  const n = Number(val);
  if (!Number.isFinite(n)) return -999;
  return Math.max(-500, Math.min(50000, Math.round(n)));
}

function samplePositionsForFirestore(
  passageLat: number,
  passageLon: number,
  entryTimeIso: string,
  positions: PositionPoint[]
): Array<Record<string, number | string | boolean>> {
  const valid = (positions || []).filter(
    (pt) => Number.isFinite(pt?.t) && Number.isFinite(pt?.lat) && Number.isFinite(pt?.lon)
  );
  let source = valid;
  if (source.length > 350) {
    const sampled: PositionPoint[] = [];
    const step = (source.length - 1) / 349;
    for (let i = 0; i < 350; i++) {
      sampled.push(source[Math.min(source.length - 1, Math.round(i * step))]);
    }
    source = sampled;
  }
  if (source.length === 0) {
    const tMs = new Date(entryTimeIso).getTime() || Date.now();
    source = [
      {
        t: tMs,
        lat: passageLat,
        lon: passageLon,
        alt_m: null,
        alt_ft: null,
        alt_baro_m: null,
        alt_baro_ft: null,
        alt_geom_m: null,
        alt_geom_ft: null,
        on_ground: false,
        gs: null,
        track: null,
        vrate: null,
        src: 'adsb_icao',
      },
    ];
  }
  return source.map((pt) => ({
    t: Math.round(pt.t),
    lat: Math.round(clampCoord(pt.lat, -90, 90, passageLat) * 1_000_000) / 1_000_000,
    lon: Math.round(clampCoord(pt.lon, -180, 180, passageLon) * 1_000_000) / 1_000_000,
    altM: clampAltM(pt.alt_m),
    gs: pt.gs !== null && Number.isFinite(pt.gs) ? Math.round(pt.gs) : -1,
    track: pt.track !== null && Number.isFinite(pt.track) ? Math.round(pt.track) : -1,
    src: clampStr(pt.src, 16, 'adsb_icao'),
  }));
}

/**
 * Sanitizes and syncs PunctualityLogEntry items to Firestore (`/punctualityLogs/{logId}`)
 * strictly adhering to the blueprint and security rules.
 */
export async function syncPunctualityLogsToFirestore(
  entries: PunctualityLogEntry[],
  maxBatchCount = 40
): Promise<number> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return 0;

  const ownerId = sanitizeLogId(user.uid);
  const slice = entries.slice(0, maxBatchCount);
  let synced = 0;

  for (const entry of slice) {
    const safeId = sanitizeLogId(`${ownerId}_${entry.id}`);
    const docPath = `punctualityLogs/${safeId}`;
    const docRef = doc(db, 'punctualityLogs', safeId);

    const status = ['ontime', 'delayed', 'early', 'cancelled'].includes(entry.status)
      ? entry.status
      : 'ontime';
    const delayMinutes = Math.max(-120, Math.min(600, Number(entry.delayMinutes) || 0));
    const isoYear = Math.max(2020, Math.min(2100, Number(entry.isoYear) || 2026));
    const isoWeek = Math.max(1, Math.min(53, Number(entry.isoWeek) || 1));
    const date = /^\d{4}-\d{2}-\d{2}$/.test(entry.date) ? entry.date : '2026-10-18';
    const yearMonth = /^\d{4}-\d{2}$/.test(entry.yearMonth) ? entry.yearMonth : '2026-10';
    const yearWeek = /^\d{4}-W\d{2}$/.test(entry.yearWeek) ? entry.yearWeek : '2026-W42';

    try {
      const existingSnap = await getDoc(docRef);
      if (!existingSnap.exists()) {
        try {
          await setDoc(docRef, {
            id: safeId,
            ownerId,
            timestamp: clampStr(entry.timestamp, 64, new Date().toISOString()),
            date,
            yearMonth,
            isoYear,
            isoWeek,
            yearWeek,
            stopId: clampStr(entry.stopId, 64, 'swk-halte-1'),
            stopCode: clampStr(entry.stopCode, 64, 'NL:S:16301010'),
            stopName: clampStr(entry.stopName, 120, 'Halte'),
            town: clampStr(entry.town, 80, 'Steenwijk'),
            line: clampStr(entry.line, 16, '26'),
            operator: clampStr(entry.operator, 64, 'RRReis'),
            destination: clampStr(entry.destination, 120, 'Steenwijk'),
            journeyId: clampStr(entry.journeyId, 80, 'RIT-1'),
            plannedTime: clampStr(entry.plannedTime, 16, '08:00'),
            actualTime: clampStr(entry.actualTime, 32, '08:00'),
            delayMinutes,
            status,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          synced++;
        } catch (writeErr) {
          handleFirestoreError(writeErr, OperationType.CREATE, docPath);
        }
      } else {
        const existingData = existingSnap.data();
        if (
          existingData.status !== status ||
          existingData.delayMinutes !== delayMinutes ||
          existingData.actualTime !== entry.actualTime
        ) {
          try {
            await updateDoc(docRef, {
              timestamp: clampStr(entry.timestamp, 64, new Date().toISOString()),
              actualTime: clampStr(entry.actualTime, 32, '08:00'),
              delayMinutes,
              status,
              updatedAt: serverTimestamp(),
            });
            synced++;
          } catch (updErr) {
            handleFirestoreError(updErr, OperationType.UPDATE, docPath);
          }
        }
      }
    } catch (getErr) {
      handleFirestoreError(getErr, OperationType.GET, docPath);
    }
  }

  return synced;
}

/**
 * Subscribes to the current user's punctualityLogs in Firestore using a scoped `where('ownerId', '==', uid)` query.
 */
export function subscribeUserPunctualityLogs(
  uid: string,
  onLogs: (logs: PunctualityLogEntry[]) => void
): Unsubscribe {
  const safeOwnerId = sanitizeLogId(uid);
  const q = query(collection(db, 'punctualityLogs'), where('ownerId', '==', safeOwnerId), limit(100));

  return onSnapshot(
    q,
    (snapshot) => {
      const items: PunctualityLogEntry[] = [];
      snapshot.forEach((docSnap) => {
        const d = docSnap.data();
        items.push({
          id: String(d.id || docSnap.id),
          timestamp: String(d.timestamp || ''),
          date: String(d.date || ''),
          yearMonth: String(d.yearMonth || ''),
          isoYear: Number(d.isoYear || 2026),
          isoWeek: Number(d.isoWeek || 1),
          yearWeek: String(d.yearWeek || ''),
          stopId: String(d.stopId || ''),
          stopCode: String(d.stopCode || ''),
          stopName: String(d.stopName || ''),
          town: String(d.town || ''),
          line: String(d.line || ''),
          operator: String(d.operator || ''),
          destination: String(d.destination || ''),
          journeyId: String(d.journeyId || ''),
          plannedTime: String(d.plannedTime || ''),
          actualTime: String(d.actualTime || ''),
          delayMinutes: Number(d.delayMinutes || 0),
          status: (d.status as PunctualityLogEntry['status']) || 'ontime',
        });
      });
      onLogs(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'punctualityLogs');
    }
  );
}

/**
 * Syncs real GM1708 PassageWithTrack items to Firestore (`/flightPassages/{docId}`).
 */
export async function syncFlightPassagesToFirestore(
  items: PassageWithTrack[],
  maxBatchCount = 50
): Promise<number> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return 0;

  const ownerId = sanitizeLogId(user.uid);
  const validItems = items
    .filter(
      (it) =>
        it?.passage?.id &&
        it.passage.icao24 &&
        !it.passage.visual_only &&
        !it.passage.id.startsWith('demo-') &&
        !it.passage.id.startsWith('approach-')
    )
    .slice(0, maxBatchCount);

  let synced = 0;

  for (const item of validItems) {
    const p = item.passage;
    const safePassageId = sanitizeLogId(p.id).slice(0, 80);
    const safeId = sanitizeLogId(`${ownerId}_${safePassageId}`).slice(0, 128);
    const docPath = `flightPassages/${safeId}`;
    const docRef = doc(db, 'flightPassages', safeId);

    const entryLat = clampCoord(p.entry_lat, -90, 90, 52.787);
    const entryLon = clampCoord(p.entry_lon, -180, 180, 6.12);
    const exitLat = clampCoord(p.exit_lat, -90, 90, entryLat);
    const exitLon = clampCoord(p.exit_lon, -180, 180, entryLon);
    const minAltM = clampAltM(p.min_alt_m);
    const maxAltM = clampAltM(p.max_alt_m);
    const pointCount = Math.max(1, Math.min(50000, Math.round(p.point_count || item.positions.length || 1)));

    const trafficCategory: TrafficCategory = [
      'commercial',
      'general_aviation',
      'hems_police_sar',
      'military',
      'unknown',
    ].includes(p.traffic_category)
      ? p.traffic_category
      : 'unknown';

    const routeStatus: RouteStatus = [
      'enriched',
      'partial_route_only',
      'not_applicable_vfr_mil',
      'quota_skipped',
      'not_found',
      'pending',
    ].includes(p.route_status)
      ? p.route_status
      : 'pending';

    const compactPositions = samplePositionsForFirestore(
      entryLat,
      entryLon,
      p.entry_time,
      item.positions
    );

    const payload = {
      id: safeId,
      ownerId,
      passageId: safePassageId,
      municipalityCode: clampStr(p.municipality_code, 16, 'GM1708'),
      icao24: clampStr(p.icao24.toLowerCase(), 16, '000000').padEnd(4, '0'),
      callsign: clampStr(p.callsign, 24, '-'),
      registration: clampStr(p.registration, 24, '-'),
      icaoTypeCode: clampStr(p.icao_type_code, 16, '-'),
      modelName: clampStr(p.model_name, 120, '-'),
      operatorName: clampStr(p.operator_name, 120, '-'),
      trafficCategory,
      isMilitary: Boolean(p.is_military),
      hasMlat: Boolean(p.has_mlat_positions),
      entryTime: clampStr(p.entry_time, 64, new Date().toISOString()),
      lastSeenTime: clampStr(p.last_seen_time, 64, p.entry_time || new Date().toISOString()),
      exitTime: clampStr(p.exit_time, 64, '-'),
      isActive: Boolean(p.is_active),
      entryLat,
      entryLon,
      exitLat,
      exitLon,
      minAltM,
      maxAltM,
      pointCount,
      depIata: clampStr(p.dep_iata || p.dep_icao, 16, '-'),
      arrIata: clampStr(p.arr_iata || p.arr_icao, 16, '-'),
      routeStatus,
      positions: compactPositions,
    };

    try {
      const existingSnap = await getDoc(docRef);
      if (!existingSnap.exists()) {
        try {
          await setDoc(docRef, {
            ...payload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          synced++;
        } catch (writeErr) {
          handleFirestoreError(writeErr, OperationType.CREATE, docPath);
        }
      } else {
        const ex = existingSnap.data();
        const needsUpdate =
          Number(ex.pointCount || 0) < payload.pointCount ||
          (Boolean(ex.isActive) && !payload.isActive) ||
          (ex.routeStatus === 'pending' && payload.routeStatus !== 'pending');
        if (needsUpdate) {
          try {
            await updateDoc(docRef, {
              callsign: payload.callsign,
              registration: payload.registration,
              icaoTypeCode: payload.icaoTypeCode,
              modelName: payload.modelName,
              operatorName: payload.operatorName,
              trafficCategory: payload.trafficCategory,
              isMilitary: payload.isMilitary,
              hasMlat: payload.hasMlat,
              lastSeenTime: payload.lastSeenTime,
              exitTime: payload.exitTime,
              isActive: payload.isActive,
              exitLat: payload.exitLat,
              exitLon: payload.exitLon,
              minAltM: payload.minAltM,
              maxAltM: payload.maxAltM,
              pointCount: payload.pointCount,
              depIata: payload.depIata,
              arrIata: payload.arrIata,
              routeStatus: payload.routeStatus,
              positions: payload.positions,
              updatedAt: serverTimestamp(),
            });
            synced++;
          } catch (updErr) {
            handleFirestoreError(updErr, OperationType.UPDATE, docPath);
          }
        }
      }
    } catch (getErr) {
      handleFirestoreError(getErr, OperationType.GET, docPath);
    }
  }

  return synced;
}

/**
 * Fetches all FlightPassageArchive documents belonging to the authenticated user.
 */
export async function fetchUserFlightPassagesFromFirestore(uid: string): Promise<PassageWithTrack[]> {
  const safeOwnerId = sanitizeLogId(uid);
  const q = query(
    collection(db, 'flightPassages'),
    where('ownerId', '==', safeOwnerId),
    limit(500)
  );

  try {
    const snapshot = await getDocs(q);
    const restored: PassageWithTrack[] = [];
    snapshot.forEach((docSnap) => {
      const d = docSnap.data();
      const unDash = (val: unknown) => {
        const s = String(val ?? '').trim();
        return s && s !== '-' ? s : null;
      };
      const minAltM = Number(d.minAltM) === -999 ? null : Number(d.minAltM);
      const maxAltM = Number(d.maxAltM) === -999 ? null : Number(d.maxAltM);
      const rawPositions = Array.isArray(d.positions) ? d.positions : [];
      const positions: PositionPoint[] = rawPositions
        .filter((pt: any) => Number.isFinite(pt?.t) && Number.isFinite(pt?.lat) && Number.isFinite(pt?.lon))
        .map((pt: any) => {
          const altM = pt.altM !== undefined && Number(pt.altM) !== -999 ? Number(pt.altM) : null;
          const altFt = altM !== null ? Math.round(altM * 3.28084) : null;
          return {
            t: Number(pt.t),
            lat: Number(pt.lat),
            lon: Number(pt.lon),
            alt_m: altM,
            alt_ft: altFt,
            alt_baro_m: altM,
            alt_baro_ft: altFt,
            alt_geom_m: null,
            alt_geom_ft: null,
            on_ground: false,
            gs: pt.gs !== undefined && Number(pt.gs) >= 0 ? Number(pt.gs) : null,
            track: pt.track !== undefined && Number(pt.track) >= 0 ? Number(pt.track) : null,
            vrate: null,
            src: String(pt.src || 'adsb_icao'),
          };
        });

      restored.push({
        passage: {
          id: String(d.passageId || docSnap.id),
          municipality_code: String(d.municipalityCode || 'GM1708'),
          icao24: String(d.icao24 || ''),
          callsign: unDash(d.callsign),
          flight_number_iata: null,
          registration: unDash(d.registration),
          icao_type_code: unDash(d.icaoTypeCode),
          model_name: unDash(d.modelName),
          operator_name: unDash(d.operatorName),
          traffic_category: (d.trafficCategory as TrafficCategory) || 'unknown',
          adsb_category: null,
          is_military: Boolean(d.isMilitary),
          has_mlat_positions: Boolean(d.hasMlat),
          entry_time: String(d.entryTime || new Date().toISOString()),
          last_seen_time: String(d.lastSeenTime || d.entryTime || new Date().toISOString()),
          exit_time: unDash(d.exitTime),
          is_active: Boolean(d.isActive),
          entry_lat: Number(d.entryLat || 52.787),
          entry_lon: Number(d.entryLon || 6.12),
          exit_lat: Number.isFinite(Number(d.exitLat)) ? Number(d.exitLat) : null,
          exit_lon: Number.isFinite(Number(d.exitLon)) ? Number(d.exitLon) : null,
          min_alt_m: minAltM,
          max_alt_m: maxAltM,
          min_alt_ft: minAltM !== null ? Math.round(minAltM * 3.28084) : null,
          max_alt_ft: maxAltM !== null ? Math.round(maxAltM * 3.28084) : null,
          point_count: Number(d.pointCount || positions.length || 1),
          dep_icao: null,
          dep_iata: unDash(d.depIata),
          dep_airport_name: null,
          arr_icao: null,
          arr_iata: unDash(d.arrIata),
          arr_airport_name: null,
          scheduled_departure: null,
          actual_departure: null,
          scheduled_arrival: null,
          estimated_arrival: null,
          route_status: (d.routeStatus as RouteStatus) || 'pending',
          enrichment_source: 'firebase_cloud_backup',
        },
        positions,
      });
    });
    return restored;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'flightPassages');
  }
}

/**
 * Syncs GM1708 NDW traffic logging snapshots to Firestore (`/trafficSnapshots/{docId}`)
 * strictly adhering to the TrafficSnapshotArchive blueprint and security rules.
 */
export async function syncTrafficSnapshotsToFirestore(
  snapshots: NdwHistorySnapshot[],
  maxBatchCount = 40
): Promise<number> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return 0;

  const ownerId = sanitizeLogId(user.uid);
  const valid = snapshots
    .filter(
      (s) =>
        s &&
        s.municipality_code === 'GM1708' &&
        typeof s.id === 'string' &&
        Number.isFinite(s.ts) &&
        s.ts >= 1577836800000 &&
        s.ts <= 4102444800000
    )
    .slice(-maxBatchCount);

  let synced = 0;

  for (const snap of valid) {
    const safeSnapId = sanitizeLogId(snap.id).slice(0, 64);
    const safeId = sanitizeLogId(`${ownerId}_${safeSnapId}`).slice(0, 128);
    const docPath = `trafficSnapshots/${safeId}`;
    const docRef = doc(db, 'trafficSnapshots', safeId);

    const date = /^\d{4}-\d{2}-\d{2}$/.test(snap.date) ? snap.date : '2026-12-01';
    const yearMonth = /^\d{4}-\d{2}$/.test(snap.yearMonth) ? snap.yearMonth : '2026-12';
    const yearWeek = /^\d{4}-W\d{2}$/.test(snap.yearWeek) ? snap.yearWeek : '2026-W49';

    const speeds = (snap.speeds || []).slice(0, 80).map((sp) => ({
      id: clampStr(sp.id, 64, 'site'),
      name: clampStr(sp.name, 80, 'Meetpunt'),
      road: clampStr(sp.road, 16, 'GM1708'),
      speed_kmh: sp.speed_kmh !== null && Number.isFinite(sp.speed_kmh) ? Math.round(sp.speed_kmh) : -1,
      flow_vph: sp.flow_vph !== null && Number.isFinite(sp.flow_vph) ? Math.round(sp.flow_vph) : -1,
      lanes: sp.lanes !== null && Number.isFinite(sp.lanes) ? Math.round(sp.lanes) : -1,
      bearing: sp.bearing !== null && Number.isFinite(sp.bearing) ? Math.round(sp.bearing) : -1,
      lon: clampCoord(sp.lon, -180, 180, 6.118),
      lat: clampCoord(sp.lat, -90, 90, 52.787),
      anomaly: clampStr(sp.anomaly, 24, 'none'),
    }));

    const traveltimes = (snap.traveltimes || []).slice(0, 80).map((tt) => ({
      id: clampStr(tt.id, 64, 'tt'),
      name: clampStr(tt.name, 100, 'Traject'),
      duration_s: Math.max(0, Math.round(tt.duration_s || 0)),
      normal_s: Math.max(0, Math.round(tt.normal_s || 0)),
      delay_s: Math.max(0, Math.round(tt.delay_s || 0)),
      ratio: Number(Number(tt.ratio || 1).toFixed(2)),
      speed_kmh: tt.speed_kmh !== null && Number.isFinite(tt.speed_kmh) ? Math.round(tt.speed_kmh) : -1,
      delayed: Boolean(tt.delayed),
      lon: clampCoord(tt.lon, -180, 180, 6.118),
      lat: clampCoord(tt.lat, -90, 90, 52.787),
    }));

    const situations = (snap.situations || []).slice(0, 80).map((sit) => ({
      id: clampStr(sit.id, 80, 'sit'),
      category: clampStr(sit.category, 24, 'overig'),
      title: clampStr(sit.title, 120, 'Situatie'),
      road: clampStr(sit.road, 32, 'GM1708'),
      description: clampStr(sit.description, 200, '-'),
      severity: clampStr(sit.severity, 32, 'unknown'),
      source: clampStr(sit.source, 48, 'NDW'),
      start_time: clampStr(sit.start_time, 64, '-'),
      end_time: clampStr(sit.end_time, 64, '-'),
      lon: clampCoord(sit.lon, -180, 180, 6.118),
      lat: clampCoord(sit.lat, -90, 90, 52.787),
      geom_kind: sit.geom_kind === 'line' ? 'line' : 'point',
    }));

    const bridges = (snap.bridges || []).slice(0, 40).map((br) => ({
      id: clampStr(br.id, 80, 'br'),
      title: clampStr(br.title, 120, 'Brug'),
      ris_code: clampStr(br.ris_code, 32, '-'),
      state: br.state === 'active' ? 'active' : 'upcoming',
      start_time: clampStr(br.start_time, 64, '-'),
      end_time: clampStr(br.end_time, 64, '-'),
      duration_min: br.duration_min !== null && Number.isFinite(br.duration_min) ? Math.round(br.duration_min) : -1,
      lon: clampCoord(br.lon, -180, 180, 6.118),
      lat: clampCoord(br.lat, -90, 90, 52.787),
    }));

    const anomalies = (snap.anomalies || []).slice(0, 120).map((a) => ({
      id: clampStr(a.id, 100, 'anom'),
      ts: Math.round(a.ts || snap.ts),
      iso: clampStr(a.iso, 64, snap.iso),
      kind: clampStr(a.kind, 24, 'situation'),
      severity: clampStr(a.severity, 16, 'medium'),
      ref_id: clampStr(a.ref_id, 80, '-'),
      title: clampStr(a.title, 120, 'Afwijking'),
      road: clampStr(a.road, 32, 'GM1708'),
      detail: clampStr(a.detail, 200, '-'),
      metric_value: a.metric_value !== null && Number.isFinite(a.metric_value) ? Number(a.metric_value) : -1,
      metric_unit: clampStr(a.metric_unit, 24, '-'),
      lon: clampCoord(a.lon, -180, 180, 6.118),
      lat: clampCoord(a.lat, -90, 90, 52.787),
    }));

    const sum = snap.summary;
    const payload = {
      id: safeId,
      ownerId,
      snapshotId: safeSnapId,
      municipalityCode: 'GM1708',
      ts: Math.round(snap.ts),
      iso: clampStr(snap.iso, 64, new Date(snap.ts).toISOString()),
      date,
      yearMonth,
      yearWeek,
      speedSitesCount: Math.max(0, Math.min(200, Math.round(sum?.speed_sites_count ?? speeds.length))),
      avgSpeedKmh:
        sum?.avg_speed_kmh !== null && sum?.avg_speed_kmh !== undefined && Number.isFinite(sum.avg_speed_kmh)
          ? Math.max(-1, Math.min(250, Math.round(sum.avg_speed_kmh)))
          : -1,
      minSpeedKmh:
        sum?.min_speed_kmh !== null && sum?.min_speed_kmh !== undefined && Number.isFinite(sum.min_speed_kmh)
          ? Math.max(-1, Math.min(250, Math.round(sum.min_speed_kmh)))
          : -1,
      maxFlowVph:
        sum?.max_flow_vph !== null && sum?.max_flow_vph !== undefined && Number.isFinite(sum.max_flow_vph)
          ? Math.max(-1, Math.min(25000, Math.round(sum.max_flow_vph)))
          : -1,
      delayedTraveltimes: Math.max(0, Math.min(500, Math.round(sum?.delayed_traveltimes ?? 0))),
      activeSituations: Math.max(0, Math.min(500, Math.round(sum?.active_situations ?? situations.length))),
      activeBridges: Math.max(0, Math.min(200, Math.round(sum?.active_bridges ?? 0))),
      anomalyCount: Math.max(0, Math.min(500, Math.round(sum?.anomaly_count ?? anomalies.length))),
      speeds,
      traveltimes,
      situations,
      bridges,
      anomalies,
    };

    try {
      const existingSnap = await getDoc(docRef);
      if (!existingSnap.exists()) {
        try {
          await setDoc(docRef, {
            ...payload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          synced++;
        } catch (writeErr) {
          handleFirestoreError(writeErr, OperationType.CREATE, docPath);
        }
      } else {
        const ex = existingSnap.data();
        if (
          Number(ex.speedSitesCount || 0) < payload.speedSitesCount ||
          Number(ex.anomalyCount || 0) !== payload.anomalyCount
        ) {
          try {
            await updateDoc(docRef, {
              speedSitesCount: payload.speedSitesCount,
              avgSpeedKmh: payload.avgSpeedKmh,
              minSpeedKmh: payload.minSpeedKmh,
              maxFlowVph: payload.maxFlowVph,
              delayedTraveltimes: payload.delayedTraveltimes,
              activeSituations: payload.activeSituations,
              activeBridges: payload.activeBridges,
              anomalyCount: payload.anomalyCount,
              speeds: payload.speeds,
              traveltimes: payload.traveltimes,
              situations: payload.situations,
              bridges: payload.bridges,
              anomalies: payload.anomalies,
              updatedAt: serverTimestamp(),
            });
            synced++;
          } catch (updErr) {
            handleFirestoreError(updErr, OperationType.UPDATE, docPath);
          }
        }
      }
    } catch (getErr) {
      handleFirestoreError(getErr, OperationType.GET, docPath);
    }
  }

  return synced;
}

/**
 * Fetches all TrafficSnapshotArchive documents belonging to the authenticated user.
 */
export async function fetchUserTrafficSnapshotsFromFirestore(
  uid: string
): Promise<NdwHistorySnapshot[]> {
  const safeOwnerId = sanitizeLogId(uid);
  const q = query(
    collection(db, 'trafficSnapshots'),
    where('ownerId', '==', safeOwnerId),
    limit(400)
  );

  try {
    const snapshot = await getDocs(q);
    const restored: NdwHistorySnapshot[] = [];
    snapshot.forEach((docSnap) => {
      const d = docSnap.data();
      if (d.municipalityCode !== 'GM1708') return;
      const unDash = (val: unknown) => {
        const s = String(val ?? '').trim();
        return s && s !== '-' ? s : null;
      };
      const speeds = (Array.isArray(d.speeds) ? d.speeds : []).map((sp: any) => ({
        id: String(sp.id || ''),
        name: String(sp.name || ''),
        road: String(sp.road || 'GM1708'),
        speed_kmh: Number(sp.speed_kmh) >= 0 ? Number(sp.speed_kmh) : null,
        flow_vph: Number(sp.flow_vph) >= 0 ? Number(sp.flow_vph) : null,
        lanes: Number(sp.lanes) >= 0 ? Number(sp.lanes) : null,
        bearing: Number(sp.bearing) >= 0 ? Number(sp.bearing) : null,
        lon: Number(sp.lon || 6.118),
        lat: Number(sp.lat || 52.787),
        anomaly: (sp.anomaly || 'none') as NdwHistorySnapshot['speeds'][number]['anomaly'],
      }));
      const traveltimes = (Array.isArray(d.traveltimes) ? d.traveltimes : []).map((tt: any) => ({
        id: String(tt.id || ''),
        name: String(tt.name || ''),
        duration_s: Number(tt.duration_s || 0),
        normal_s: Number(tt.normal_s || 0),
        delay_s: Number(tt.delay_s || 0),
        ratio: Number(tt.ratio || 1),
        speed_kmh: Number(tt.speed_kmh) >= 0 ? Number(tt.speed_kmh) : null,
        delayed: Boolean(tt.delayed),
        lon: Number(tt.lon || 6.118),
        lat: Number(tt.lat || 52.787),
      }));
      const situations = (Array.isArray(d.situations) ? d.situations : []).map((sit: any) => ({
        id: String(sit.id || ''),
        category: (sit.category || 'overig') as NdwHistorySnapshot['situations'][number]['category'],
        title: String(sit.title || ''),
        road: String(sit.road || 'GM1708'),
        description: String(sit.description || ''),
        severity: String(sit.severity || 'unknown'),
        source: String(sit.source || 'NDW'),
        start_time: unDash(sit.start_time),
        end_time: unDash(sit.end_time),
        lon: Number(sit.lon || 6.118),
        lat: Number(sit.lat || 52.787),
        geom_kind: (sit.geom_kind === 'line' ? 'line' : 'point') as 'point' | 'line',
      }));
      const bridges = (Array.isArray(d.bridges) ? d.bridges : []).map((br: any) => ({
        id: String(br.id || ''),
        title: String(br.title || ''),
        ris_code: String(br.ris_code || ''),
        state: (br.state === 'active' ? 'active' : 'upcoming') as 'active' | 'upcoming',
        start_time: unDash(br.start_time),
        end_time: unDash(br.end_time),
        duration_min: Number(br.duration_min) >= 0 ? Number(br.duration_min) : null,
        lon: Number(br.lon || 6.118),
        lat: Number(br.lat || 52.787),
      }));
      const anomalies = (Array.isArray(d.anomalies) ? d.anomalies : []).map((a: any) => ({
        id: String(a.id || ''),
        ts: Number(a.ts || d.ts),
        iso: String(a.iso || d.iso),
        kind: (a.kind || 'situation') as NdwHistorySnapshot['anomalies'][number]['kind'],
        severity: (a.severity || 'medium') as NdwHistorySnapshot['anomalies'][number]['severity'],
        ref_id: String(a.ref_id || ''),
        title: String(a.title || ''),
        road: String(a.road || 'GM1708'),
        detail: String(a.detail || ''),
        metric_value: Number(a.metric_value) >= 0 ? Number(a.metric_value) : null,
        metric_unit: unDash(a.metric_unit) || '',
        lon: Number(a.lon || 6.118),
        lat: Number(a.lat || 52.787),
      }));

      const activeSpeeds = speeds.filter((s) => s.speed_kmh !== null && s.speed_kmh > 0);
      const totalFlow = speeds.reduce((acc, s) => acc + (s.flow_vph && s.flow_vph > 0 ? s.flow_vph : 0), 0);

      restored.push({
        id: String(d.snapshotId || docSnap.id),
        municipality_code: 'GM1708',
        ts: Number(d.ts),
        iso: String(d.iso || new Date(Number(d.ts)).toISOString()),
        date: String(d.date || ''),
        yearMonth: String(d.yearMonth || ''),
        yearWeek: String(d.yearWeek || ''),
        speeds,
        traveltimes,
        situations,
        bridges,
        anomalies,
        summary: {
          speed_sites_count: Number(d.speedSitesCount ?? speeds.length),
          active_speed_sites: activeSpeeds.length,
          avg_speed_kmh: Number(d.avgSpeedKmh) >= 0 ? Number(d.avgSpeedKmh) : null,
          min_speed_kmh: Number(d.minSpeedKmh) >= 0 ? Number(d.minSpeedKmh) : null,
          max_flow_vph: Number(d.maxFlowVph) >= 0 ? Number(d.maxFlowVph) : null,
          total_flow_vph: totalFlow,
          delayed_traveltimes: Number(d.delayedTraveltimes ?? 0),
          max_delay_ratio: traveltimes.length ? Math.max(...traveltimes.map((t) => t.ratio)) : null,
          active_situations: Number(d.activeSituations ?? situations.length),
          active_bridges: Number(d.activeBridges ?? 0),
          anomaly_count: Number(d.anomalyCount ?? anomalies.length),
        },
      });
    });
    return restored;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'trafficSnapshots');
  }
}


