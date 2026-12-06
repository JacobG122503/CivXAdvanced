/**
 * IndexedDB: raw Overpass responses per region/tile (instant reopen, offline) and saved worlds.
 * Works on the main thread and in workers.
 */
const DB_NAME = 'world-sim';
const DB_VERSION = 1;
export const OSM_STORE = 'osm';
export const SAVE_STORE = 'saves';
/** Bump when the query changes so stale responses are refetched. */
export const CACHE_VERSION = 'v1';

let dbp: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('no IndexedDB'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(OSM_STORE)) db.createObjectStore(OSM_STORE);
      if (!db.objectStoreNames.contains(SAVE_STORE)) db.createObjectStore(SAVE_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

export async function idbGet<T>(store: string, key: string): Promise<T | undefined> {
  try {
    const db = await open();
    return await new Promise<T | undefined>((resolve, reject) => {
      const r = db.transaction(store, 'readonly').objectStore(store).get(key);
      r.onsuccess = () => resolve(r.result as T | undefined);
      r.onerror = () => reject(r.error);
    });
  } catch {
    return undefined;
  }
}

export async function idbPut(store: string, key: string, value: unknown): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.warn('IndexedDB write failed', e);
  }
}

export async function idbDelete(store: string, key: string): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.warn('IndexedDB delete failed', e);
  }
}

/** Whether a key exists, without reading its value. */
export async function idbHas(store: string, key: string): Promise<boolean> {
  try {
    const db = await open();
    return await new Promise<boolean>((resolve, reject) => {
      const r = db.transaction(store, 'readonly').objectStore(store).count(key);
      r.onsuccess = () => resolve(r.result > 0);
      r.onerror = () => reject(r.error);
    });
  } catch {
    return false;
  }
}

export async function idbKeys(store: string): Promise<string[]> {
  try {
    const db = await open();
    return await new Promise<string[]>((resolve, reject) => {
      const r = db.transaction(store, 'readonly').objectStore(store).getAllKeys();
      r.onsuccess = () => resolve(r.result.map(String));
      r.onerror = () => reject(r.error);
    });
  } catch {
    return [];
  }
}

export async function idbClear(store: string): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* ignore */
  }
}

export const regionKey = (id: number) => `${CACHE_VERSION}:region:${id}`;
export const tileKey = (id: number) => `${CACHE_VERSION}:tile:${id}`;
/** A whole region from Overture's tiles (streets, buildings, places, land use, addresses). */
export const mapKey = (id: number) => `${CACHE_VERSION}:map:${id}`;
/** Overture footprints for a region (buildings OSM lacks). */
export const footprintKey = (id: number) => `${CACHE_VERSION}:footprints:${id}`;
