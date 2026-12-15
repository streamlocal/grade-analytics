import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { supabase } from './supabaseClient';
import { listFiles, type SharedFile } from './downloads';

const STEP = 8 * 1024 * 1024;
type PartKey = [string, string, string, number, number];
const key = (user: string, file: SharedFile, start: number): PartKey =>
  [user, file.id, file.sha256, file.expires_at!, start];

function openCache(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('grade-prepared-downloads', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('parts');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Resolve writes only after the transaction commits, so resume never skips uncommitted data.
async function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openCache();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('parts', mode);
      const req = action(tx.objectStore('parts'));
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error || new Error('Browser storage unavailable.'));
    });
  } finally { db.close(); }
}

export async function currentUser() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Sign in to prepare this download.');
  return session.user.id;
}

export async function savedProgress(user: string, files: SharedFile[], serverNow?: number) {
  const active = new Map(files.map(f => [f.id, f]));
  const progress: Record<string, number> = {};
  const keys = await transaction('readwrite', store => {
    const request = store.getAllKeys();
    if (serverNow !== undefined) request.onsuccess = () => {
      for (const k of request.result as PartKey[]) {
        const [owner, id, hash, expiry] = k;
        if (expiry <= serverNow || (user === owner && active.get(id)?.sha256 !== hash)) store.delete(k);
      }
    };
    return request;
  });
  for (const [owner, id, hash, expiry, offset] of keys as PartKey[]) {
    const file = active.get(id);
    if (owner === user && file?.sha256 === hash && expiry > (serverNow ?? 0) && offset === (progress[id] || 0))
      progress[id] = Math.min(file.size, offset + STEP);
  }
  return progress;
}

export async function discard(user: string, file: SharedFile) {
  const range = IDBKeyRange.bound(key(user, file, 0), key(user, file, Number.MAX_SAFE_INTEGER));
  await transaction('readwrite', s => s.delete(range));
}

class StopTransfer extends Error {}
async function fetchPart(user: string, file: SharedFile, start: number, end: number, signal: AbortSignal,
                         report: (bytes: number, state: string) => void) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.user.id !== user) throw new StopTransfer('Sign in again to resume.');
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal.addEventListener('abort', stop, { once: true });
    let timer = window.setTimeout(stop, 60000);
    try {
      signal.throwIfAborted();
      const res = await fetch('/api/downloads/' + file.id + '/part', {
        headers: { Authorization: 'Bearer ' + session.access_token, Range: 'bytes=' + start + '-' + end },
        cache: 'no-store', signal: controller.signal,
      });
      if (!res.ok) {
        if (res.status === 410) {
          await discard(user, file);
          throw new StopTransfer('This file expired or was removed.');
        }
        if (res.status === 429) throw new StopTransfer('Please wait a minute and resume.');
        if (res.status >= 500 || res.status === 408) throw new Error('Connection interrupted.');
        throw new StopTransfer('Could not retrieve the file. Refresh the list and try again.');
      }
      if (res.status !== 206 || !res.body || res.headers.get('Content-Range') !== 'bytes ' + start + '-' + end + '/' + file.size ||
          res.headers.get('X-File-SHA256') !== file.sha256) {
        await res.body?.cancel();
        throw new StopTransfer('Unexpected file response. Try Standard download.');
      }
      const reader = res.body.getReader();
      const bytes = new Uint8Array(end - start + 1);
      let size = 0, last = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        window.clearTimeout(timer);
        timer = window.setTimeout(stop, 60000);
        bytes.set(value, size);
        size += value.length;
        if (Date.now() - last > 100) { report(start + size, 'Preparing…'); last = Date.now(); }
      }
      if (size !== bytes.length) throw new Error('Incomplete file segment.');
      return bytes;
    } catch (err) {
      signal.throwIfAborted();
      if (err instanceof StopTransfer) throw err;
      if (attempt >= 2) throw new StopTransfer('Connection interrupted. Resume when you’re back online.');
      report(start, 'Reconnecting…');
    } finally {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      stop();
    }
    await new Promise(resolve => window.setTimeout(resolve, (attempt + 1) * 1000));
  }
}

export async function prepare(user: string, file: SharedFile, signal: AbortSignal,
                              report: (bytes: number, state: string) => void) {
  const hash = sha256.create();
  const parts: Blob[] = [];
  for (let start = 0; start < file.size; start += STEP) {
    signal.throwIfAborted();
    const end = Math.min(file.size, start + STEP) - 1;
    const id = key(user, file, start);
    let part: Blob | undefined = await transaction('readonly', s => s.get(id));
    if (!part || part.size !== end - start + 1) {
      const bytes = await fetchPart(user, file, start, end, signal, report);
      signal.throwIfAborted();
      part = new Blob([bytes]);
      await transaction('readwrite', s => s.put(part, id));
      hash.update(bytes);
      report(end + 1, 'Preparing…');
    } else {
      hash.update(new Uint8Array(await part.arrayBuffer()));
    }
    parts.push(part);
  }
  signal.throwIfAborted();
  report(file.size, 'Checking file…');
  if (bytesToHex(hash.digest()) !== file.sha256) {
    await discard(user, file);
    throw new StopTransfer('File verification failed. Start a new download.');
  }
  // The final part may have been cached on a previous visit. Check access again before saving.
  const list = await listFiles();
  if (await currentUser() !== user) throw new StopTransfer('Sign in again to resume.');
  if (!list.files.some(f => f.id === file.id && f.sha256 === file.sha256 && (f.expires_at || 0) > list.server_now)) {
    await discard(user, file);
    throw new StopTransfer('This file expired or was removed.');
  }
  signal.throwIfAborted();
  return new Blob(parts, { type: 'application/octet-stream' });
}
