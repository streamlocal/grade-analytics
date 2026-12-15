export const DAY = 86_400_000;
export const PART_SIZE = 16 * 1024 * 1024;
// Transport/storage protocol limits, rather than a site file-size or storage quota.
export const MAX_PART_SIZE = 95 * 1024 * 1024;
const MAX_PARTS = 10_000;
const SINGLE_REQUEST_LIMIT = MAX_PART_SIZE;
const PENDING_TIMEOUT = 30 * 60_000;
const PUBLIC_COLUMNS = 'id,filename,content_type,size,sha256,state,uploaded_at,expires_at';
const NO_CACHE = { 'Cache-Control': 'private, no-store, no-transform, max-age=0', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new HttpError(status, message); };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...NO_CACHE, 'Content-Type': 'application/json' } });
const run = (db, sql, ...args) => db.prepare(sql).bind(...args).run();
const first = (db, sql, ...args) => db.prepare(sql).bind(...args).first();
const all = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;

export function validFilename(name) {
  if (!name || name === '.' || name === '..' || /[\x00-\x1f\x7f/\\]/.test(name) || new TextEncoder().encode(name).length > 240) fail(400, 'Use a filename without paths or control characters (240 UTF-8 bytes maximum).');
  return name;
}
export function disposition(name) {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
function sameOrigin(req) {
  const origin = req.headers.get('Origin');
  if ((origin && origin !== new URL(req.url).origin) || req.headers.get('Sec-Fetch-Site') === 'cross-site') fail(403, 'Open downloads from this website.');
}
async function rate(db, key, now, maximum = 120, window = 60_000) {
  const bucket = `${key}:${Math.floor(now / window)}`;
  const row = await first(db, 'INSERT INTO download_limits(key,count,expires_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1 RETURNING count', bucket, now + window * 2);
  if (row.count > maximum) fail(429, 'Too many requests. Please wait and try again.');
}

// Uses the existing Supabase identity and admin password verifier. No role or user ID from the browser is trusted.
export async function authenticate(req, config, fetcher, formToken) {
  const token = req.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1] || formToken;
  if (!token || token.length > 8192) fail(401, 'Sign in to download files.');
  const response = await fetcher(`${config.url}/auth/v1/user`, {
    headers: { apikey: config.anon, Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) fail(response.status >= 500 ? 503 : 401, response.status >= 500 ? 'Sign-in service is unavailable. Try again.' : 'Your session has expired. Sign in again.');
  const user = await response.json();
  if (!user.id) fail(401, 'Sign in again.');
  return { id: user.id, token };
}
export async function authorizeAdmin(req, user, config, fetcher) {
  let password;
  try { password = decodeURIComponent(req.headers.get('X-Admin-Password') || ''); } catch { fail(400, 'Invalid administrator password.'); }
  if (!password || password.length > 1024) fail(403, 'Administrator sign-in required.');
  const response = await fetcher(`${config.url}/functions/v1/admin-dashboard`, {
    method: 'POST', headers: { apikey: config.anon, Authorization: `Bearer ${user.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'verify', password }), signal: AbortSignal.timeout(20_000),
  });
  const result = await response.json().catch(() => null);
  if (response.status >= 500) fail(503, 'Administrator verification is unavailable. Try again.');
  if (!response.ok || result?.verified !== true) fail(403, 'Administrator password or access is incorrect.');
}

async function remove(env, row, reason, now) {
  // Revocation commits first. A failed storage delete never restores access; cleanup retries it.
  await run(env.DB, "UPDATE downloads SET state='deleting',removal_reason=COALESCE(removal_reason,?) WHERE id=?", reason, row.id);
  if (row.multipart_id) {
    try { await env.BUCKET.resumeMultipartUpload(row.object_key, row.multipart_id).abort(); }
    catch (e) {
      // A completed/previously aborted upload has no remaining multipart session.
      const absent = /no.?such.?upload|multipart upload.*(not found|does not exist|not exist)|already (aborted|completed)/i.test(String(e?.message || e));
      if (!absent && !(await env.BUCKET.head(row.object_key))) throw e;
    }
  }
  await env.BUCKET.delete(row.object_key);
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO download_events(id,filename,reason,removed_at) VALUES(?,?,?,?)').bind(row.id, row.filename, row.removal_reason || reason, now),
    env.DB.prepare("DELETE FROM downloads WHERE id=? AND state='deleting'").bind(row.id),
    env.DB.prepare('DELETE FROM download_parts WHERE file_id=?').bind(row.id),
  ]);
}
export async function cleanup(env, now = Date.now()) {
  const rows = await all(env.DB, "SELECT * FROM downloads WHERE state='deleting' OR (state='ready' AND expires_at<=?) OR (state IN ('uploading','verifying') AND COALESCE(touched_at,created_at)<=?) LIMIT 500", now, now - PENDING_TIMEOUT);
  let removed = 0, failed = 0;
  for (const row of rows) {
    try { await remove(env, row, row.state === 'ready' ? 'expired' : ['uploading','verifying'].includes(row.state) ? 'interrupted' : row.removal_reason || 'deleted', now); removed++; }
    catch { failed++; }
  }
  // Recover an object even if a runtime stopped between an R2 write and its metadata commit.
  // The grace period protects in-flight uploads; generated keys are never reused.
  const scan = await first(env.DB, "SELECT value FROM download_maintenance WHERE key='orphan-cursor'");
  let objects;
  try { objects = await env.BUCKET.list({ prefix: 'downloads/', limit: 100, ...(scan?.value ? { cursor: scan.value } : {}) }); }
  catch (e) {
    if (!scan?.value) throw e;
    objects = await env.BUCKET.list({ prefix: 'downloads/', limit: 100 });
  }
  for (const object of objects.objects) {
    if (new Date(object.uploaded).getTime() > now - PENDING_TIMEOUT) continue;
    if (!(await first(env.DB, 'SELECT id FROM downloads WHERE object_key=?', object.key))) {
      try { await env.BUCKET.delete(object.key); removed++; } catch { failed++; }
    }
  }
  await run(env.DB, "INSERT INTO download_maintenance(key,value) VALUES('orphan-cursor',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", objects.truncated ? objects.cursor : null);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM download_events WHERE removed_at<?').bind(now - 7 * DAY),
    env.DB.prepare('DELETE FROM download_limits WHERE expires_at<?').bind(now),
  ]);
  return { removed, failed, checked_at: now };
}

export async function upload(req, env, user, now) {
  let filename;
  try { filename = validFilename(decodeURIComponent(req.headers.get('X-File-Name') || '')); } catch (e) { if (e instanceof HttpError) throw e; fail(400, 'Invalid filename.'); }
  const size = Number(req.headers.get('X-File-Size'));
  if (!Number.isSafeInteger(size) || size <= 0) fail(400, 'Select a non-empty file.');
  if (size > SINGLE_REQUEST_LIMIT) fail(413, 'Use the updated chunked uploader for large files. Refresh this page and try again.');
  if (!req.headers.has('Content-Length')) fail(411, 'A file length is required. Retry using the file picker.');
  if (Number(req.headers.get('Content-Length')) !== size) fail(400, 'File length does not match the upload.');
  const sha256 = req.headers.get('X-File-SHA256') || '';
  if (!/^[0-9a-f]{64}$/.test(sha256)) fail(400, 'A SHA-256 checksum is required.');
  if (!req.body) fail(400, 'Select a file.');
  await rate(env.DB, `upload:${user.id}`, now, 30, 3_600_000);
  const id = crypto.randomUUID(), objectKey = `downloads/${id}`;
  await run(env.DB, `INSERT INTO downloads(id,object_key,filename,content_type,size,sha256,admin_id,state,created_at)
    VALUES(?,?,?,?,?,?,?,'uploading',?)`, id, objectKey, filename, 'application/octet-stream', size, sha256, user.id, now);
  try {
    // R2 verifies SHA-256 against the raw incoming stream and atomically stores the original bytes.
    const object = await env.BUCKET.put(objectKey, req.body, { sha256, onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: 'application/octet-stream', cacheControl: 'no-store, no-transform' } });
    if (!object || object.size !== size) fail(400, 'Upload was incomplete. Please retry.');
    const uploadedAt = Date.now();
    const result = await run(env.DB, "UPDATE downloads SET state='ready',uploaded_at=?,expires_at=? WHERE id=? AND state='uploading'", uploadedAt, uploadedAt + DAY, id);
    if (result.meta.changes !== 1) fail(409, 'Upload was cancelled. Please retry.');
    return json({ file: await first(env.DB, `SELECT ${PUBLIC_COLUMNS} FROM downloads WHERE id=?`, id) }, 201);
  } catch (error) {
    // Keep the reservation if physical deletion fails so the next cleanup can find it.
    await run(env.DB, "UPDATE downloads SET state='deleting',removal_reason='interrupted' WHERE id=?", id);
    try { await remove(env, { id, object_key: objectKey, filename }, 'interrupted', Date.now()); } catch { /* cleanup retries */ }
    if (error instanceof HttpError) throw error;
    fail(502, 'Upload failed or its checksum did not match. The file was not published. Please retry.');
  }
}

async function beginMultipart(req, env, user, now) {
  if (Number(req.headers.get('Content-Length') || 0) > 8192) fail(413, 'Upload metadata is too large.');
  const body = await req.json().catch(() => null);
  if (!body || typeof body.filename !== 'string') fail(400, 'Select a file.');
  const filename = validFilename(body.filename), size = body.size, sha256 = body.sha256;
  if (!Number.isSafeInteger(size) || size <= 0) fail(400, 'Choose a non-empty file with a valid byte length.');
  const partSize = Math.max(PART_SIZE, Math.ceil(size / MAX_PARTS));
  if (partSize > MAX_PART_SIZE) fail(413, 'This file exceeds the hosting transport and storage part-count limits.');
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) fail(400, 'A SHA-256 checksum is required.');
  await rate(env.DB, `upload:${user.id}`, now, 30, 3_600_000);
  const id = crypto.randomUUID(), objectKey = `downloads/${id}`;
  await run(env.DB, `INSERT INTO downloads(id,object_key,filename,content_type,size,sha256,admin_id,state,created_at,touched_at,part_size)
    VALUES(?,?,?,?,?,?,?,'uploading',?,?,?)`, id, objectKey, filename, 'application/octet-stream', size, sha256, user.id, now, now, partSize);
  let multipart;
  try {
    multipart = await env.BUCKET.createMultipartUpload(objectKey, { httpMetadata: { contentType: 'application/octet-stream', cacheControl: 'no-store, no-transform' } });
    const saved = await run(env.DB, "UPDATE downloads SET multipart_id=?,touched_at=? WHERE id=? AND state='uploading'", multipart.uploadId, Date.now(), id);
    if (saved.meta.changes !== 1) fail(410, 'Upload was cancelled.');
    // Only the opaque file ID is returned. The storage upload ID remains server-side.
    return json({ id, part_size: partSize, max_size: null }, 201);
  } catch (e) {
    if (multipart) { try { await multipart.abort(); } catch { /* persisted session or storage lifecycle retries */ } }
    await run(env.DB, "UPDATE downloads SET state='deleting',removal_reason='interrupted' WHERE id=?", id);
    throw e;
  }
}

async function uploadSession(env, id, user) {
  const row = await first(env.DB, 'SELECT * FROM downloads WHERE id=? AND admin_id=?', id, user.id);
  if (!row || row.state === 'deleting') fail(410, 'This upload was removed or timed out. Start a new upload.');
  return row;
}
async function claimUpload(env, row, allowedState = 'uploading') {
  const lease = crypto.randomUUID(), now = Date.now();
  const result = await run(env.DB, 'UPDATE downloads SET upload_lease=?,lease_until=?,touched_at=? WHERE id=? AND state=? AND (lease_until IS NULL OR lease_until<=?)',
    lease, now + 15 * 60_000, now, row.id, allowedState, now);
  if (result.meta.changes !== 1) fail(409, 'This upload is busy. Wait a moment and retry.');
  return lease;
}
async function releaseUpload(env, id, lease) {
  await run(env.DB, 'UPDATE downloads SET upload_lease=NULL,lease_until=NULL,touched_at=? WHERE id=? AND upload_lease=?', Date.now(), id, lease);
}

async function uploadPart(req, env, user, id, partNumber) {
  const row = await uploadSession(env, id, user);
  if (row.state !== 'uploading' || !row.multipart_id) fail(409, 'This upload is no longer accepting parts.');
  const partSize = row.part_size || PART_SIZE;
  const count = Math.ceil(row.size / partSize);
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > count) fail(400, 'Invalid upload part.');
  const size = Math.min(partSize, row.size - (partNumber - 1) * partSize);
  if (!req.body || !req.headers.has('Content-Length') || Number(req.headers.get('Content-Length')) !== size) fail(400, 'Upload part length is incorrect. Please retry.');
  const lease = await claimUpload(env, row);
  try {
    const part = await env.BUCKET.resumeMultipartUpload(row.object_key, row.multipart_id).uploadPart(partNumber, req.body);
    const result = await run(env.DB, `INSERT INTO download_parts(file_id,part_number,etag,size)
      SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM downloads WHERE id=? AND state='uploading' AND upload_lease=?)
      ON CONFLICT(file_id,part_number) DO UPDATE SET etag=excluded.etag,size=excluded.size`, id, partNumber, part.etag, size, id, lease);
    if (result.meta.changes !== 1) fail(410, 'This upload was cancelled.');
    return json({ part: partNumber, size });
  } finally { await releaseUpload(env, id, lease); }
}

async function finishMultipart(req, env, user, id) {
  let row = await uploadSession(env, id, user);
  if (row.state === 'ready') return json({ file: await first(env.DB, `SELECT ${PUBLIC_COLUMNS} FROM downloads WHERE id=?`, id) });
  if (!['uploading', 'verifying'].includes(row.state)) fail(409, 'This upload cannot be completed.');
  const lease = await claimUpload(env, row, row.state);
  try {
    if (row.state === 'uploading') {
      const parts = await all(env.DB, 'SELECT part_number,etag,size FROM download_parts WHERE file_id=? ORDER BY part_number', id);
      const partSize = row.part_size || PART_SIZE;
      const count = Math.ceil(row.size / partSize);
      if (parts.length !== count || parts.some((part, i) => part.part_number !== i + 1 || part.size !== Math.min(partSize, row.size - i * partSize))) fail(409, 'Some upload parts are missing. Retry the upload.');
      // Transition first so no concurrent part request can change the object being assembled.
      const locked = await run(env.DB, "UPDATE downloads SET state='verifying',touched_at=? WHERE id=? AND state='uploading' AND upload_lease=?", Date.now(), id, lease);
      if (locked.meta.changes !== 1) fail(410, 'This upload was cancelled.');
      let object = await env.BUCKET.head(row.object_key);
      if (!object) object = await env.BUCKET.resumeMultipartUpload(row.object_key, row.multipart_id).complete(parts.map(part => ({ partNumber: part.part_number, etag: part.etag })));
      if (object.size !== row.size) fail(400, 'The completed file has an incorrect byte length. Start a new upload.');
      await run(env.DB, 'UPDATE downloads SET multipart_id=NULL,touched_at=? WHERE id=? AND upload_lease=?', Date.now(), id, lease);
    } else if (row.multipart_id) {
      // Recover a lost completion response without trusting client-provided part lists.
      const existing = await env.BUCKET.head(row.object_key);
      if (!existing) {
        const parts = await all(env.DB, 'SELECT part_number,etag FROM download_parts WHERE file_id=? ORDER BY part_number', id);
        await env.BUCKET.resumeMultipartUpload(row.object_key, row.multipart_id).complete(parts.map(part => ({ partNumber: part.part_number, etag: part.etag })));
      }
      await run(env.DB, 'UPDATE downloads SET multipart_id=NULL,touched_at=? WHERE id=? AND upload_lease=?', Date.now(), id, lease);
    }
    const object = await env.BUCKET.get(row.object_key);
    if (!object || object.size !== row.size) fail(400, 'The completed file is incomplete. Start a new upload.');
    // Native streaming SHA-256 uses bounded memory independently of file size.
    const digest = new crypto.DigestStream('SHA-256');
    let lastActivity = Date.now();
    const activity = new TransformStream({
      async transform(chunk, controller) {
        const now = Date.now();
        if (now - lastActivity >= 30_000) {
          const active = await run(env.DB, "UPDATE downloads SET touched_at=?,lease_until=? WHERE id=? AND state='verifying' AND upload_lease=?", now, now + 15 * 60_000, id, lease);
          if (active.meta.changes !== 1) fail(410, 'This upload was cancelled.');
          lastActivity = now;
        }
        controller.enqueue(chunk);
      },
    });
    const [, checksum] = await Promise.all([object.body.pipeThrough(activity).pipeTo(digest), digest.digest]);
    const actual = Array.from(new Uint8Array(checksum), byte => byte.toString(16).padStart(2, '0')).join('');
    if (actual !== row.sha256) fail(400, 'File integrity verification failed. The upload was not published.');
    const uploadedAt = Date.now();
    const published = await run(env.DB, "UPDATE downloads SET state='ready',uploaded_at=?,expires_at=?,upload_lease=NULL,lease_until=NULL WHERE id=? AND state='verifying' AND upload_lease=?", uploadedAt, uploadedAt + DAY, id, lease);
    if (published.meta.changes !== 1) fail(410, 'This upload was cancelled.');
    await run(env.DB, 'DELETE FROM download_parts WHERE file_id=?', id);
    return json({ file: await first(env.DB, `SELECT ${PUBLIC_COLUMNS} FROM downloads WHERE id=?`, id) }, 201);
  } catch (e) {
    // Bad contents must never become downloadable. Transient failures retain state for retry.
    if (e instanceof HttpError && e.status === 400) {
      row = await first(env.DB, 'SELECT * FROM downloads WHERE id=?', id);
      if (row) { try { await remove(env, row, 'interrupted', Date.now()); } catch { /* cleanup retries */ } }
    }
    throw e;
  } finally { await releaseUpload(env, id, lease); }
}

export function createDownloadHandler(config, fetcher = fetch) {
  return async function handle(req, env, ctx) {
    const url = new URL(req.url), path = url.pathname;
    try {
      if (!env.DB || !env.BUCKET) fail(503, 'File storage is unavailable. Try again later.');
      sameOrigin(req);
      const now = Date.now();
      if (path === '/api/downloads/cleanup' && req.method === 'POST') {
        // Safe unattended maintenance: no caller-selected IDs, and only server-expired/revoked records qualify.
        const lease = await first(env.DB, 'INSERT INTO download_limits(key,count,expires_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET expires_at=excluded.expires_at WHERE download_limits.expires_at<=? RETURNING key', 'cleanup-lease', now + 30_000, now);
        if (!lease) return json({ busy: true });
        const result = await cleanup(env, now);
        return json(result, result.failed ? 503 : 200);
      }
      const downloadMatch = path.match(/^\/api\/downloads\/([0-9a-f-]{36})\/(download|part)$/);
      const partial = downloadMatch?.[2] === 'part';
      let formToken;
      if (downloadMatch && !partial && req.method === 'POST' && req.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded')) {
        if (!req.headers.has('Content-Length') || Number(req.headers.get('Content-Length')) > 10_000) fail(413, 'Invalid download request.');
        formToken = new URLSearchParams(await req.text()).get('access_token');
      }
      const user = await authenticate(req, config, fetcher, formToken);
      const isMultipart = path === '/api/downloads/uploads' || path.startsWith('/api/downloads/uploads/');
      if (partial) await rate(env.DB, `download-parts:${user.id}`, now, 360);
      else await rate(env.DB, `requests${isMultipart ? "-multipart" : ""}:${user.id}`, now, isMultipart ? 240 : 120);
      if (downloadMatch) {
        if (req.method !== (partial ? 'GET' : 'POST')) fail(405, 'Confirm this download in Settings.');
        const row = await first(env.DB, "SELECT * FROM downloads WHERE id=? AND state='ready' AND expires_at>?", downloadMatch[1], Date.now());
        if (!row) fail(410, 'This file has expired or was removed. Refresh the download list.');
        let range;
        if (partial) {
          const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.get('Range') || '');
          const start = Number(match?.[1]), end = Number(match?.[2]);
          if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
              start > end || end >= row.size || end - start >= PART_SIZE) {
            return new Response(null, { status: 416, headers: { ...NO_CACHE, 'Content-Range': `bytes */${row.size}` } });
          }
          range = { offset: start, length: end - start + 1 };
        }
        const object = await env.BUCKET.get(row.object_key, range ? { range } : undefined);
        if (!object || object.size !== row.size) fail(410, 'This file is no longer available.');
        // Recheck after storage I/O to reject expiry/deletion racing a request before any bytes are sent.
        const available = await first(env.DB, "SELECT id FROM downloads WHERE id=? AND state='ready' AND expires_at>?", row.id, Date.now());
        if (!available) { await object.body.cancel(); fail(410, 'This file has expired or was removed.'); }
        if (range) {
          return new Response(object.body, { status: 206, headers: {
            ...NO_CACHE, 'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${range.offset}-${range.offset + range.length - 1}/${row.size}`,
            'Content-Length': String(range.length), 'X-File-SHA256': row.sha256,
          } });
        }
        return new Response(object.body, { headers: { ...NO_CACHE, 'Content-Type': 'application/octet-stream', 'Content-Length': String(row.size), 'Content-Disposition': disposition(row.filename), 'X-File-SHA256': row.sha256 } });
      }
      const isAdmin = isMultipart || path === '/api/downloads/admin' || path === '/api/downloads/upload' || req.method === 'DELETE';
      if (isAdmin) {
        await rate(env.DB, `admin${isMultipart ? "-multipart" : ""}:${user.id}`, now, isMultipart ? 180 : 20);
        await authorizeAdmin(req, user, config, fetcher);
      }
      if (path === '/api/downloads/upload' && req.method === 'POST') return await upload(req, env, user, now);
      if (path === '/api/downloads/uploads' && req.method === 'POST') return await beginMultipart(req, env, user, now);
      const partMatch = path.match(/^\/api\/downloads\/uploads\/([0-9a-f-]{36})\/parts\/([0-9]{1,5})$/);
      if (partMatch && req.method === 'PUT') return await uploadPart(req, env, user, partMatch[1], Number(partMatch[2]));
      const finishMatch = path.match(/^\/api\/downloads\/uploads\/([0-9a-f-]{36})\/complete$/);
      if (finishMatch && req.method === 'POST') return await finishMultipart(req, env, user, finishMatch[1]);
      const deleteMatch = path.match(/^\/api\/downloads\/([0-9a-f-]{36})$/);
      if (deleteMatch && req.method === 'DELETE') {
        const row = await first(env.DB, 'SELECT * FROM downloads WHERE id=?', deleteMatch[1]);
        if (row) await remove(env, row, 'deleted', Date.now());
        return json({ deleted: true });
      }
      if ((path === '/api/downloads' || path === '/api/downloads/admin') && req.method === 'GET') {
        // Await cleanup on list reads as a fallback. Expiration is independently enforced above.
        const result = await cleanup(env, now);
        const files = await all(env.DB, `SELECT ${PUBLIC_COLUMNS} FROM downloads WHERE ${isAdmin ? "state IN ('ready','deleting','uploading','verifying')" : "state='ready' AND expires_at>?"} ORDER BY created_at DESC`, ...(isAdmin ? [] : [Date.now()]));
        const events = isAdmin ? await all(env.DB, 'SELECT filename,reason,removed_at FROM download_events ORDER BY removed_at DESC LIMIT 20') : [];
        return json({ files, events, server_now: Date.now(), max_size: null, cleanup_pending: result.failed > 0 });
      }
      fail(404, 'Download endpoint not found.');
    } catch (e) {
      if (!(e instanceof HttpError)) console.error('Download storage operation failed.');
      return json({ error: e instanceof HttpError ? e.message : 'File storage operation failed. Access remains blocked for removed files; please retry.' }, e instanceof HttpError ? e.status : 503);
    }
  };
}
