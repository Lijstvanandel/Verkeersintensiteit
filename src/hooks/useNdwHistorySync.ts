import { useCallback, useEffect, useRef, useState } from 'react';
import {
  auth,
  fetchUserTrafficSnapshotsFromFirestore,
  onAuthStateChanged,
  signInWithGoogle,
  signOutFirebase,
  syncTrafficSnapshotsToFirestore,
  type User,
} from '../firebase';
import {
  getAllLocalTrafficSnapshots,
  getLocalTrafficSnapshotCount,
  saveLocalTrafficSnapshots,
} from '../lib/localTrafficHistoryStore';
import { NdwHistorySnapshot } from '../types/ndw';

export interface NdwHistorySyncState {
  localCount: number;
  cloudCount: number;
  cloudUser: User | null;
  isSyncing: boolean;
  lastSyncTime: string | null;
  syncError: string | null;
  connectGoogleCloud: () => Promise<void>;
  disconnectGoogleCloud: () => Promise<void>;
  triggerSyncNow: () => Promise<void>;
}

export function useNdwHistorySync(): NdwHistorySyncState {
  const [localCount, setLocalCount] = useState(0);
  const [cloudCount, setCloudCount] = useState(0);
  const [cloudUser, setCloudUser] = useState<User | null>(auth.currentUser);
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncTime, setLastSyncTime] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const restoredRef = useRef(false);
  const syncInFlightRef = useRef(false);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setCloudUser(u);
    });
    return () => unsub();
  }, []);

  const restoreToServerIfNeeded = useCallback(async (snapshots: NdwHistorySnapshot[]) => {
    if (!snapshots.length) return;
    try {
      const idRes = await fetch('/api/ndw/history/backup?idsOnly=1');
      if (!idRes.ok) return;
      const idJson = await idRes.json();
      const serverIds = new Set<string>(Array.isArray(idJson?.ids) ? idJson.ids : []);
      const missing = snapshots.filter((s) => !serverIds.has(s.id));
      if (!missing.length) return;

      for (let i = 0; i < missing.length; i += 200) {
        const chunk = missing.slice(i, i + 200);
        await fetch('/api/ndw/history/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ snapshots: chunk }),
        });
      }
    } catch {
      // Non-fatal restore error
    }
  }, []);

  const runSyncCycle = useCallback(async () => {
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    setIsSyncing(true);
    setSyncError(null);

    try {
      // 1. On initial boot, restore any saved browser snapshots to the server
      if (!restoredRef.current) {
        restoredRef.current = true;
        try {
          const localSnaps = await getAllLocalTrafficSnapshots();
          if (localSnaps.length > 0) {
            await restoreToServerIfNeeded(localSnaps);
          }
        } catch {
          // IndexedDB may be unavailable in restricted iframe contexts
        }
      }

      // 2. Pull recent GM1708 snapshots from server into IndexedDB
      const res = await fetch('/api/ndw/history/backup?limit=300');
      let serverSnaps: NdwHistorySnapshot[] = [];
      if (res.ok) {
        const data = await res.json();
        serverSnaps = Array.isArray(data?.snapshots) ? data.snapshots : [];
        if (serverSnaps.length > 0) {
          try {
            await saveLocalTrafficSnapshots(serverSnaps);
          } catch {
            // Non-fatal
          }
        }
      }

      try {
        const cnt = await getLocalTrafficSnapshotCount();
        setLocalCount(cnt);
      } catch {
        setLocalCount(serverSnaps.length);
      }

      // 3. Optional Firebase Cloud-backup when user signed in with verified Google account
      const user = auth.currentUser;
      if (user && user.emailVerified) {
        try {
          const cloudSnaps = await fetchUserTrafficSnapshotsFromFirestore(user.uid);
          setCloudCount(cloudSnaps.length);
          if (cloudSnaps.length > 0) {
            try {
              await saveLocalTrafficSnapshots(cloudSnaps);
            } catch {}
            await restoreToServerIfNeeded(cloudSnaps);
          }
          if (serverSnaps.length > 0) {
            const uploaded = await syncTrafficSnapshotsToFirestore(serverSnaps, 30);
            if (uploaded > 0) {
              setCloudCount((prev) => prev + uploaded);
            }
          }
        } catch (cloudErr: any) {
          setSyncError(cloudErr?.message || 'Cloud-sync tijdelijk niet beschikbaar');
        }
      }

      setLastSyncTime(new Date().toISOString());
    } catch (err: any) {
      setSyncError(err?.message || 'Synchronisatie GM1708-archief mislukt');
    } finally {
      syncInFlightRef.current = false;
      setIsSyncing(false);
    }
  }, [restoreToServerIfNeeded]);

  useEffect(() => {
    runSyncCycle();
    const timer = setInterval(runSyncCycle, 90_000);
    return () => clearInterval(timer);
  }, [runSyncCycle]);

  const connectGoogleCloud = useCallback(async () => {
    setSyncError(null);
    try {
      await signInWithGoogle();
      await runSyncCycle();
    } catch (err: any) {
      setSyncError(err?.message || 'Koppelen met Google Cloud-backup mislukt');
    }
  }, [runSyncCycle]);

  const disconnectGoogleCloud = useCallback(async () => {
    setSyncError(null);
    try {
      await signOutFirebase();
      setCloudCount(0);
    } catch (err: any) {
      setSyncError(err?.message || 'Uitloggen mislukt');
    }
  }, []);

  return {
    localCount,
    cloudCount,
    cloudUser,
    isSyncing,
    lastSyncTime,
    syncError,
    connectGoogleCloud,
    disconnectGoogleCloud,
    triggerSyncNow: runSyncCycle,
  };
}
