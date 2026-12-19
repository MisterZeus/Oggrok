// D22: remembers the file being shown so that a page reload (F5) can reopen it.
// The file's bytes are kept in IndexedDB (localStorage is too small), and only
// for files under REMEMBER_LIMIT. A visit that is not a reload clears it.

export const REMEMBER_LIMIT = 50 * 1024 * 1024;

const DB_NAME = 'oggrok';
const STORE = 'session';
const KEY = 'lastFile';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, op) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = op(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** True when this page load is a reload of the same page (F5, Ctrl+R, reload button). */
export function isReload() {
  const nav = performance.getEntriesByType?.('navigation')[0];
  return nav ? nav.type === 'reload' : false;
}

/**
 * Stores `file` for the next reload, or forgets the stored one if `file` is too big.
 * Returns true if `file` is now stored (the page then says so and offers to forget it, D54).
 */
export async function rememberFile(file) {
  try {
    if (file.size < REMEMBER_LIMIT) { await run('readwrite', s => s.put(file, KEY)); return true; }
    await forgetFile();
  } catch (err) {
    console.warn('Could not remember the file for reload:', err);
  }
  return false;
}

export async function forgetFile() {
  try { await run('readwrite', s => s.delete(KEY)); } catch { /* storage unavailable */ }
}

/** The stored File, or null. */
export async function recallFile() {
  try {
    const f = await run('readonly', s => s.get(KEY));
    return f instanceof Blob ? f : null;
  } catch {
    return null;
  }
}
