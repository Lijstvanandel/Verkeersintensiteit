import { NdwHistorySnapshot } from '../types/ndw';

const DB_NAME = 'gm1708_ndw_traffic_archive_v1';
const DB_VERSION = 1;
const STORE_NAME = 'snapshots';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB niet beschikbaar'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('ts', 'ts', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open fout'));
  });
}

export async function saveLocalTrafficSnapshots(snapshots: NdwHistorySnapshot[]): Promise<number> {
  if (!snapshots.length) return 0;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    let written = 0;
    for (const s of snapshots) {
      if (s && s.id && s.municipality_code === 'GM1708') {
        store.put(s);
        written++;
      }
    }
    tx.oncomplete = () => {
      db.close();
      resolve(written);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('IndexedDB write fout'));
    };
  });
}

export async function getAllLocalTrafficSnapshots(): Promise<NdwHistorySnapshot[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => {
      db.close();
      const list = Array.isArray(req.result) ? (req.result as NdwHistorySnapshot[]) : [];
      list.sort((a, b) => a.ts - b.ts);
      resolve(list);
    };
    req.onerror = () => {
      db.close();
      reject(req.error || new Error('IndexedDB read fout'));
    };
  });
}

export async function getLocalTrafficSnapshotCount(): Promise<number> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.count();
    req.onsuccess = () => {
      db.close();
      resolve(Number(req.result || 0));
    };
    req.onerror = () => {
      db.close();
      reject(req.error || new Error('IndexedDB count fout'));
    };
  });
}
