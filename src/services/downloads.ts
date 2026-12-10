import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { supabase } from './supabaseClient';

export interface SharedFile { id: string; filename: string; size: number; sha256: string; state: string; uploaded_at: number | null; expires_at: number | null }
export interface FileList { files: SharedFile[]; events: { filename: string; reason: string; removed_at: number }[]; server_now: number; max_size: number | null; cleanup_pending: boolean }
const PART_SIZE = 16 * 1024 * 1024;
const MAX_PART_SIZE = 95 * 1024 * 1024;
const MAX_PARTS = 10_000;
export function fileSize(size: number) { return size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KiB` : size < 1024 * 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MiB` : `${(size / 1024 / 1024 / 1024).toFixed(2)} GiB`; }
async function accessToken() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Sign in to download files.');
  return session.access_token;
}
class TransferError extends Error {
  constructor(message: string, public status = 0) { super(message); }
}
async function request(path = '', password?: string, method = 'GET', body?: unknown, signal?: AbortSignal) {
  const response = await fetch(`/api/downloads${path}`, { method, signal, cache: 'no-store', headers: {
    Authorization: `Bearer ${await accessToken()}`, ...(password ? { 'X-Admin-Password': encodeURIComponent(password) } : {}),
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
  }, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new TransferError(result?.error || 'File service could not be reached. Please try again.', response.status);
  return result;
}
export const listFiles = (password?: string): Promise<FileList> => request(password ? '/admin' : '', password);
export const deleteFile = (id: string, password: string) => request(`/${id}`, password, 'DELETE');

async function sendBinary(path: string, method: string, body: Blob, password: string, signal: AbortSignal,
  onProgress?: (loaded: number) => void, headers: Record<string, string> = {}) {
  signal.throwIfAborted();
  // Refresh the current session for each chunk so long transfers can cross a token refresh.
  const token = await accessToken();
  signal.throwIfAborted();
  return new Promise<any>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const finish = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    xhr.open(method, `/api/downloads${path}`);
    xhr.timeout = path.endsWith('/complete') ? 0 : 10 * 60_000;
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('X-Admin-Password', encodeURIComponent(password));
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value);
    xhr.upload.onprogress = event => { if (event.lengthComputable) onProgress?.(event.loaded); };
    xhr.onload = () => {
      finish();
      let result;
      try { result = JSON.parse(xhr.responseText); } catch { reject(new TransferError('Upload service could not be reached.', xhr.status)); return; }
      if (xhr.status < 200 || xhr.status >= 300) reject(new TransferError(result.error || 'Upload failed. Please retry.', xhr.status));
      else resolve(result);
    };
    xhr.onerror = () => { finish(); reject(new TransferError('Upload interrupted. Please check your connection and retry.')); };
    xhr.ontimeout = () => { finish(); reject(new TransferError('Upload timed out. Please retry.', 408)); };
    xhr.onabort = () => { finish(); reject(new DOMException('Upload cancelled.', 'AbortError')); };
    xhr.send(body);
  });
}
async function retryTransfer<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try { return await operation(); }
    catch (reason) {
      const retryable = reason instanceof TransferError && (reason.status === 0 || reason.status >= 500 || [408, 409, 429].includes(reason.status));
      if (!retryable || attempt >= 2 || signal.aborted) throw reason;
      await new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(new DOMException('Upload cancelled.', 'AbortError')); };
        const timer = window.setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, (attempt + 1) * 1000);
        signal.addEventListener('abort', abort, { once: true });
      });
    }
  }
}

export async function uploadFile(file: File, password: string, onProgress: (value: number | null) => void, signal: AbortSignal): Promise<void> {
  if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new Error('Choose a non-empty file.');
  if (Math.ceil(file.size / MAX_PARTS) > MAX_PART_SIZE) throw new Error('This file exceeds the hosting transport and storage part-count limits.');
  // Incremental hashing keeps memory bounded and never decodes or transforms file contents.
  onProgress(null);
  const hash = sha256.create();
  for (let offset = 0; offset < file.size; offset += 1024 * 1024) {
    signal.throwIfAborted();
    hash.update(new Uint8Array(await file.slice(offset, offset + 1024 * 1024).arrayBuffer()));
  }
  const checksum = bytesToHex(hash.digest());
  signal.throwIfAborted();
  let uploadId: string | undefined;
  try {
    let result;
    if (file.size <= PART_SIZE) {
      result = await sendBinary('/upload', 'POST', file, password, signal,
        loaded => onProgress(Math.round(loaded / file.size * 100)), {
          'X-File-Name': encodeURIComponent(file.name), 'X-File-Size': String(file.size), 'X-File-SHA256': checksum,
        });
    } else {
      const session = await request('/uploads', password, 'POST', { filename: file.name, size: file.size, sha256: checksum }, signal);
      uploadId = session.id;
      const partSize = Number(session.part_size);
      if (!uploadId || !Number.isSafeInteger(partSize) || partSize < PART_SIZE || partSize > MAX_PART_SIZE || Math.ceil(file.size / partSize) > MAX_PARTS) throw new Error('Could not initialize the file upload. Please refresh and retry.');
      onProgress(0);
      for (let offset = 0, number = 1; offset < file.size; offset += partSize, number++) {
        const part = file.slice(offset, offset + partSize);
        await retryTransfer(() => sendBinary(`/uploads/${uploadId}/parts/${number}`, 'PUT', part, password, signal,
          loaded => onProgress(Math.min(100, Math.round((offset + loaded) / file.size * 100)))), signal);
      }
      onProgress(100);
      result = await retryTransfer(() => sendBinary(`/uploads/${uploadId}/complete`, 'POST', new Blob([]), password, signal), signal);
    }
    if (result.file?.sha256 !== checksum || result.file?.size !== file.size) throw new Error('Integrity verification failed. Refresh the file list before retrying.');
  } catch (reason) {
    if (uploadId) { try { await deleteFile(uploadId, password); } catch { /* automatic cleanup retries interrupted uploads */ } }
    if (signal.aborted) throw new Error('Upload cancelled. Any incomplete transfer will be cleaned up automatically.');
    throw reason;
  }
}

export async function startDownload(file: SharedFile) {
  // Preflight for a useful inline error; the attachment endpoint independently rechecks everything.
  const current = await listFiles();
  if (!current.files.some(row => row.id === file.id)) throw new Error('This file has expired or was removed. Refresh the list.');
  const token = await accessToken();
  const iframe = document.createElement('iframe');
  iframe.name = `file-download-${crypto.randomUUID()}`;
  iframe.hidden = true;
  iframe.title = 'File download';
  const form = document.createElement('form');
  form.method = 'POST'; form.action = `/api/downloads/${file.id}/download`; form.target = iframe.name;
  const input = document.createElement('input'); input.type = 'hidden'; input.name = 'access_token'; input.value = token;
  form.append(input); document.body.append(iframe, form); form.submit(); form.remove();
  window.setTimeout(() => iframe.remove(), 24 * 60 * 60_000);
}
