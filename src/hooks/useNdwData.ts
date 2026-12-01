import { useCallback, useEffect, useRef, useState } from 'react';
import {
  NdwBridgeProperties,
  NdwCoverageProperties,
  NdwDripProperties,
  NdwGeoJsonCollection,
  NdwScope,
  NdwSituationProperties,
  NdwSpeedProperties,
  NdwStatusResponse,
  NdwTravelTimeProperties,
} from '../types/ndw';

const EMPTY_COLLECTION = {
  type: 'FeatureCollection' as const,
  features: [],
};

export interface UseNdwDataResult {
  status: NdwStatusResponse | null;
  situations: NdwGeoJsonCollection<NdwSituationProperties>;
  bridges: NdwGeoJsonCollection<NdwBridgeProperties>;
  traveltimes: NdwGeoJsonCollection<NdwTravelTimeProperties>;
  speeds: NdwGeoJsonCollection<NdwSpeedProperties>;
  drips: NdwGeoJsonCollection<NdwDripProperties>;
  coverage: NdwGeoJsonCollection<NdwCoverageProperties>;
  speedsLoaded: boolean;
  coverageLoaded: boolean;
  isSyncing: boolean;
  error: string | null;
  refreshNow: () => Promise<void>;
}

export function useNdwData(
  loadSpeeds: boolean,
  loadCoverage: boolean,
  scope: NdwScope,
  getOslAccessToken: () => Promise<string | null>,
  onHeelNlUnauthorized?: () => void
): UseNdwDataResult {
  const [status, setStatus] = useState<NdwStatusResponse | null>(null);
  const [situations, setSituations] =
    useState<NdwGeoJsonCollection<NdwSituationProperties>>(EMPTY_COLLECTION);
  const [bridges, setBridges] =
    useState<NdwGeoJsonCollection<NdwBridgeProperties>>(EMPTY_COLLECTION);
  const [traveltimes, setTraveltimes] =
    useState<NdwGeoJsonCollection<NdwTravelTimeProperties>>(EMPTY_COLLECTION);
  const [speeds, setSpeeds] =
    useState<NdwGeoJsonCollection<NdwSpeedProperties>>(EMPTY_COLLECTION);
  const [drips, setDrips] =
    useState<NdwGeoJsonCollection<NdwDripProperties>>(EMPTY_COLLECTION);
  const [coverage, setCoverage] =
    useState<NdwGeoJsonCollection<NdwCoverageProperties>>(EMPTY_COLLECTION);

  const [speedsLoaded, setSpeedsLoaded] = useState(false);
  const [coverageLoaded, setCoverageLoaded] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lastUpdatedRef = useRef<Record<string, string | null>>({
    situations: null,
    bridges: null,
    traveltimes: null,
    speeds: null,
    drips: null,
    coverage: null,
  });
  const lastFetchedScopeRef = useRef<NdwScope>(scope);
  const loadSpeedsRef = useRef(loadSpeeds);
  loadSpeedsRef.current = loadSpeeds;
  const loadCoverageRef = useRef(loadCoverage);
  loadCoverageRef.current = loadCoverage;

  const getTokenRef = useRef(getOslAccessToken);
  getTokenRef.current = getOslAccessToken;
  const onUnauthorizedRef = useRef(onHeelNlUnauthorized);
  onUnauthorizedRef.current = onHeelNlUnauthorized;

  const fetchLayer = useCallback(
    async <T,>(
      basePath: string,
      targetScope: NdwScope,
      bearerToken: string | null
    ): Promise<{ data: NdwGeoJsonCollection<T> | null; unauthorized: boolean }> => {
      const url = `${basePath}?scope=${targetScope}`;
      const headers: Record<string, string> = {};
      if (targetScope === 'all' && bearerToken) {
        headers.Authorization = `Bearer ${bearerToken}`;
      }
      const res = await fetch(url, { headers });
      if (res.status === 401 || res.status === 403) {
        return { data: null, unauthorized: true };
      }
      if (!res.ok) return { data: null, unauthorized: false };
      const json = await res.json();
      if (json && json.type === 'FeatureCollection' && Array.isArray(json.features)) {
        return { data: json as NdwGeoJsonCollection<T>, unauthorized: false };
      }
      return { data: null, unauthorized: false };
    },
    []
  );

  const syncFromServer = useCallback(
    async (forceLayers = false) => {
      setIsSyncing(true);
      try {
        const stRes = await fetch('/api/ndw/status.json');
        if (!stRes.ok) {
          throw new Error(`Status HTTP ${stRes.status}`);
        }
        const st: NdwStatusResponse = await stRes.json();
        setStatus(st);
        setError(null);

        let effectiveScope: NdwScope = scope;
        let bearerToken: string | null = null;
        if (effectiveScope === 'all') {
          bearerToken = await getTokenRef.current();
          if (!bearerToken) {
            effectiveScope = 'gm1708';
            onUnauthorizedRef.current?.();
          }
        }

        const scopeChanged = lastFetchedScopeRef.current !== effectiveScope;
        const mustFetch = forceLayers || scopeChanged;
        let sawUnauthorized = false;

        const tasks: Array<Promise<void>> = [];

        if (
          st.layers.situations.ready &&
          (mustFetch || lastUpdatedRef.current.situations !== st.layers.situations.updated)
        ) {
          tasks.push(
            fetchLayer<NdwSituationProperties>(
              '/api/ndw/situations.geojson',
              effectiveScope,
              bearerToken
            ).then((r) => {
              if (r.unauthorized) sawUnauthorized = true;
              if (r.data) {
                setSituations(r.data);
                lastUpdatedRef.current.situations = st.layers.situations.updated;
              }
            })
          );
        }

        if (
          st.layers.bridges.ready &&
          (mustFetch || lastUpdatedRef.current.bridges !== st.layers.bridges.updated)
        ) {
          tasks.push(
            fetchLayer<NdwBridgeProperties>(
              '/api/ndw/bridges.geojson',
              effectiveScope,
              bearerToken
            ).then((r) => {
              if (r.unauthorized) sawUnauthorized = true;
              if (r.data) {
                setBridges(r.data);
                lastUpdatedRef.current.bridges = st.layers.bridges.updated;
              }
            })
          );
        }

        if (
          st.layers.traveltimes.ready &&
          (mustFetch || lastUpdatedRef.current.traveltimes !== st.layers.traveltimes.updated)
        ) {
          tasks.push(
            fetchLayer<NdwTravelTimeProperties>(
              '/api/ndw/traveltimes.geojson',
              effectiveScope,
              bearerToken
            ).then((r) => {
              if (r.unauthorized) sawUnauthorized = true;
              if (r.data) {
                setTraveltimes(r.data);
                lastUpdatedRef.current.traveltimes = st.layers.traveltimes.updated;
              }
            })
          );
        }

        if (
          st.layers.drips.ready &&
          (mustFetch || lastUpdatedRef.current.drips !== st.layers.drips.updated)
        ) {
          tasks.push(
            fetchLayer<NdwDripProperties>(
              '/api/ndw/drips.geojson',
              effectiveScope,
              bearerToken
            ).then((r) => {
              if (r.unauthorized) sawUnauthorized = true;
              if (r.data) {
                setDrips(r.data);
                lastUpdatedRef.current.drips = st.layers.drips.updated;
              }
            })
          );
        }

        if (
          loadSpeedsRef.current &&
          st.layers.speeds.ready &&
          (mustFetch || !speedsLoaded || lastUpdatedRef.current.speeds !== st.layers.speeds.updated)
        ) {
          tasks.push(
            fetchLayer<NdwSpeedProperties>(
              '/api/ndw/speeds.geojson',
              effectiveScope,
              bearerToken
            ).then((r) => {
              if (r.unauthorized) sawUnauthorized = true;
              if (r.data) {
                setSpeeds(r.data);
                setSpeedsLoaded(true);
                lastUpdatedRef.current.speeds = st.layers.speeds.updated;
              }
            })
          );
        }

        if (
          loadCoverageRef.current &&
          st.layers.coverage?.ready &&
          (mustFetch ||
            !coverageLoaded ||
            lastUpdatedRef.current.coverage !== st.layers.coverage.updated)
        ) {
          tasks.push(
            fetchLayer<NdwCoverageProperties>(
              '/api/ndw/coverage.geojson',
              effectiveScope,
              bearerToken
            ).then((r) => {
              if (r.unauthorized) sawUnauthorized = true;
              if (r.data) {
                setCoverage(r.data);
                setCoverageLoaded(true);
                lastUpdatedRef.current.coverage = st.layers.coverage.updated;
              }
            })
          );
        }

        await Promise.all(tasks);

        if (sawUnauthorized && effectiveScope === 'all') {
          onUnauthorizedRef.current?.();
        } else {
          lastFetchedScopeRef.current = effectiveScope;
        }
      } catch (err: any) {
        setError(err?.message || 'Kan NDW-status niet ophalen');
      } finally {
        setIsSyncing(false);
      }
    },
    [fetchLayer, scope, speedsLoaded, coverageLoaded]
  );

  // Lazy-load speeds immediately when user checks the layer
  useEffect(() => {
    if (loadSpeeds && !speedsLoaded) {
      syncFromServer(false);
    }
  }, [loadSpeeds, speedsLoaded, syncFromServer]);

  // Lazy-load measurement coverage layer immediately when user enables it
  useEffect(() => {
    if (loadCoverage && !coverageLoaded) {
      syncFromServer(false);
    }
  }, [loadCoverage, coverageLoaded, syncFromServer]);

  // Refetch immediately when switching between GM1708 and OSL-authenticated Heel NL
  useEffect(() => {
    if (lastFetchedScopeRef.current !== scope) {
      syncFromServer(true);
    }
  }, [scope, syncFromServer]);

  // Initial load + faster warmup polling until all core layers are ready, then 60s polling
  useEffect(() => {
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const isReady = () =>
      lastUpdatedRef.current.situations !== null &&
      lastUpdatedRef.current.bridges !== null &&
      lastUpdatedRef.current.drips !== null &&
      lastUpdatedRef.current.traveltimes !== null &&
      (!loadSpeedsRef.current || lastUpdatedRef.current.speeds !== null) &&
      (!loadCoverageRef.current || lastUpdatedRef.current.coverage !== null);

    const scheduleNext = (allReady: boolean) => {
      if (cancelled) return;
      const delayMs = allReady ? 60_000 : 4_000;
      timerId = setTimeout(async () => {
        if (cancelled) return;
        await syncFromServer(false);
        scheduleNext(isReady());
      }, delayMs);
    };

    syncFromServer(true).then(() => {
      scheduleNext(isReady());
    });

    return () => {
      cancelled = true;
      if (timerId) clearTimeout(timerId);
    };
  }, [syncFromServer]);

  const refreshNow = useCallback(async () => {
    setIsSyncing(true);
    try {
      await fetch('/api/ndw/refresh', { method: 'POST' }).catch(() => {});
      await syncFromServer(true);
    } finally {
      setIsSyncing(false);
    }
  }, [syncFromServer]);

  return {
    status,
    situations,
    bridges,
    traveltimes,
    speeds,
    drips,
    coverage,
    speedsLoaded,
    coverageLoaded,
    isSyncing,
    error,
    refreshNow,
  };
}
