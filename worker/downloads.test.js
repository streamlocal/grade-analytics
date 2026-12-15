import { beforeAll, beforeEach, afterAll, describe, it, expect } from 'vitest';
import { Miniflare } from 'miniflare';
import { build } from 'esbuild';
import { readFile, readdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DAY, MAX_PART_SIZE, disposition, validFilename, cleanup } from './downloads.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
let mf, db, bucket, script, persistence;
const origin = 'https://downloads.test';
function makeRuntime() {
  return new Miniflare({ modules: true, script, compatibilityDate: '2026-05-15',
    d1Databases: ['DB'], r2Buckets: ['BUCKET'], d1Persist: join(persistence, 'db'), r2Persist: join(persistence, 'files') });
}
async function call(path = '', options = {}) {
  const { token = 'admin', password = 'correct-admin-password', headers = {}, ...rest } = options;
  return mf.dispatchFetch(`${origin}/api/downloads${path}`, { ...rest, headers: {
    ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(password ? { 'X-Admin-Password': password } : {}), Origin: origin, ...headers,
  } });
}
async function send(bytes, filename, options = {}) {
  return call('/upload', { method: 'POST', body: bytes, ...options, headers: {
    'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length),
    'X-File-Name': encodeURIComponent(filename), 'X-File-Size': String(bytes.length), 'X-File-SHA256': hash(bytes), ...options.headers,
  } });
}
beforeAll(async () => {
  const built = await build({ stdin: { resolveDir: process.cwd(), contents: `
    import { createDownloadHandler } from './worker/downloads.js';
    const identity = async (url, options) => {
      const token = options.headers.Authorization;
      if (url.endsWith('/auth/v1/user')) return new Response(JSON.stringify(token==='Bearer admin' || token==='Bearer regular' ? {id:token.slice(7)} : {error:'invalid'}), {status:token==='Bearer admin'||token==='Bearer regular'?200:401});
      const body=JSON.parse(options.body);
      return new Response(JSON.stringify({verified:token==='Bearer admin' && body.password==='correct-admin-password'}), {status:token==='Bearer regular'?403:200});
    };
    const handler=createDownloadHandler({url:'https://auth.test',anon:'public'},identity);
    export default {fetch(req,env,ctx) {
      const fail=req.headers.get('X-Test-Failure');
      const storage={
        put:(...args)=>{if(fail==='put')throw Error('storage offline');return env.BUCKET.put(...args)},
        get:(...args)=>env.BUCKET.get(...args),
        list:(...args)=>env.BUCKET.list(...args),
        delete:(...args)=>{if(fail==='delete')throw Error('delete offline');return env.BUCKET.delete(...args)},
      };
      return handler(req,{DB:env.DB,BUCKET:storage},ctx);
    }};
  ` }, bundle: true, format: 'esm', platform: 'browser', write: false });
  script = built.outputFiles[0].text;
  persistence = await mkdtemp(join(tmpdir(), 'grade-downloads-'));
  mf = makeRuntime(); db = await mf.getD1Database('DB'); bucket = await mf.getR2Bucket('BUCKET');
  for (const file of (await readdir('drizzle')).filter(file => file.endsWith('.sql')).sort()) {
    const sql = await readFile(`drizzle/${file}`, 'utf8');
    for (const statement of sql.split('--> statement-breakpoint')) if (statement.trim()) await db.prepare(statement.trim()).run();
  }
}, 30_000);
beforeEach(async () => { if (db) await db.prepare('DELETE FROM download_limits').run(); });
afterAll(async () => { await mf?.dispose(); if (persistence) await rm(persistence, { recursive: true, force: true }); });

describe('binary downloads on real local D1/R2 bindings', () => {
  it.each([
    ['Class notes.txt', Buffer.from('Canvas document\nUnicode: café\n')],
    ['binary-unchanged.bin', randomBytes(1024 * 1024 + 17)],
    ['Installer signé.pkg', Buffer.concat([Buffer.from('xar!'), randomBytes(8192)])],
    ['Original.zip', Buffer.from('UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==', 'base64')],
  ])('preserves %s bytes, length, hash, filename, and exact 24h lifetime', async (filename, bytes) => {
    const before = Date.now(); const response = await send(bytes, filename);
    expect(response.status).toBe(201);
    const { file } = await response.json();
    expect(file.expires_at - file.uploaded_at).toBe(DAY);
    expect(file.uploaded_at).toBeGreaterThanOrEqual(before);
    expect(file.uploaded_at).toBeLessThanOrEqual(Date.now());
    const download = await call(`/${file.id}/download`, { token: 'regular', password: null, method: 'POST' });
    expect(download.status).toBe(200);
    const output = Buffer.from(await download.arrayBuffer());
    expect(output.length).toBe(bytes.length); expect(hash(output)).toBe(hash(bytes)); expect(output.equals(bytes)).toBe(true);
    expect(download.headers.get('Content-Length')).toBe(String(bytes.length));
    expect(download.headers.get('Content-Disposition')).toBe(disposition(filename));
    expect(download.headers.get('X-File-SHA256')).toBe(hash(bytes));
    expect(download.headers.get('Cache-Control')).toContain('no-transform');
    expect(download.headers.get('Cache-Control')).toContain('no-store');
    expect(download.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect((await call(`/${file.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await call(`/${file.id}/download`, { method: 'POST' })).status).toBe(410);
    expect(await bucket.get(`downloads/${file.id}`)).toBe(null);
    expect(await db.prepare('SELECT id FROM downloads WHERE id=?').bind(file.id).first()).toBe(null);
  });
  it('serves only authorized, valid slices and rechecks expiry on resume', async () => {
    const bytes = randomBytes(65539);
    const { file } = await (await send(bytes, 'sample.mp4')).json();
    const part = (Range, token = 'regular') => call(`/${file.id}/part`, { token, password: null, headers: { Range } });
    expect((await part('bytes=0-10', null)).status).toBe(401);
    for (const range of ['bytes=6-2', 'bytes=0-65539', 'bytes=0-1,3-4', 'bytes=-2', 'bytes=0-']) {
      expect((await part(range)).status).toBe(416);
    }
    const first = await part('bytes=0-65535');
    expect(first.status).toBe(206);
    expect(first.headers.get('Content-Range')).toBe('bytes 0-65535/65539');
    expect(first.headers.get('X-File-SHA256')).toBe(hash(bytes));
    const last = await part('bytes=65536-65538');
    expect(last.headers.get('Content-Length')).toBe('3');
    const rebuilt = Buffer.concat([Buffer.from(await first.arrayBuffer()), Buffer.from(await last.arrayBuffer())]);
    expect(hash(rebuilt)).toBe(hash(bytes));
    await db.prepare('UPDATE downloads SET expires_at=? WHERE id=?').bind(Date.now() - 1, file.id).run();
    expect((await part('bytes=0-1')).status).toBe(410);
    await call(`/${file.id}`, { method: 'DELETE' });
    expect((await part('bytes=0-1')).status).toBe(410);
  });
  it('accepts the normal browser attachment POST without putting session tokens in URLs', async () => {
    const { file } = await (await send(Buffer.from('original'), 'browser.txt')).json();
    const body = new URLSearchParams({ access_token: 'regular' }).toString();
    const response = await call(`/${file.id}/download`, { token: null, password: null, method: 'POST', body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(body.length) } });
    expect(response.status).toBe(200); expect(await response.text()).toBe('original');
    expect((await call(`/${file.id}/download`, { method: 'GET' })).status).toBe(405);
  });
  it('blocks anonymous access, invalid sessions, regular-user writes, incorrect admin passwords, and cross-origin writes', async () => {
    const bytes = Buffer.from('no');
    expect((await call('', { token: null })).status).toBe(401);
    expect((await call('', { token: 'forged' })).status).toBe(401);
    expect((await send(bytes, 'no.txt', { token: 'regular' })).status).toBe(403);
    expect((await send(bytes, 'no.txt', { password: 'incorrect' })).status).toBe(403);
    expect((await call('/00000000-0000-4000-8000-000000000000', { token: 'regular', method: 'DELETE' })).status).toBe(403);
    expect((await send(bytes, 'no.txt', { headers: { Origin: 'https://evil.test' } })).status).toBe(403);
    expect((await send(bytes, 'no.txt', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
  });
  it('enforces expiry on direct downloads before cleanup and removes expired objects and metadata', async () => {
    const { file } = await (await send(randomBytes(30), 'expire.dmg')).json();
    await db.prepare('UPDATE downloads SET expires_at=? WHERE id=?').bind(Date.now() - 1, file.id).run();
    expect(await bucket.get(`downloads/${file.id}`)).not.toBe(null);
    expect((await call(`/${file.id}/download`, { method: 'POST' })).status).toBe(410);
    const listing = await (await call('')).json();
    expect(listing.files.some(row => row.id === file.id)).toBe(false);
    expect(await bucket.get(`downloads/${file.id}`)).toBe(null);
    expect(await db.prepare('SELECT id FROM downloads WHERE id=?').bind(file.id).first()).toBe(null);
    expect(await db.prepare('SELECT reason FROM download_events WHERE id=?').bind(file.id).first()).toEqual({ reason: 'expired' });
  });
  it('does not publish mismatched checksums, invalid names, zero-length, oversized, or truncated transfers', async () => {
    expect((await send(Buffer.from('bad hash'), 'bad.bin', { headers: { 'X-File-SHA256': '0'.repeat(64) } })).status).toBe(502);
    expect((await send(Buffer.from('x'), '../escape.pkg')).status).toBe(400);
    expect((await send(Buffer.from('x'), 'header\r\nInjected.pkg')).status).toBe(400);
    expect((await send(Buffer.alloc(0), 'empty.bin')).status).toBe(400);
    expect((await send(Buffer.from('x'), 'huge.dmg', { headers: { 'X-File-Size': String(MAX_PART_SIZE + 1) } })).status).toBe(413);
    expect((await send(Buffer.from('cut'), 'cut.bin', { headers: { 'X-File-Size': '100' } })).status).toBe(400);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM downloads WHERE state='uploading'").first()).n).toBe(0);
  });
  it('reports unavailable storage without publishing a file', async () => {
    expect((await send(Buffer.from('offline'), 'offline.pkg', { headers: { 'X-Test-Failure': 'put' } })).status).toBe(502);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM downloads WHERE filename='offline.pkg'").first()).n).toBe(0);
  });
  it('blocks access immediately on partial deletion failure, retains the retry record, then cleans idempotently', async () => {
    const { file } = await (await send(Buffer.from('retry deletion'), 'retry.pkg')).json();
    expect((await call(`/${file.id}`, { method: 'DELETE', headers: { 'X-Test-Failure': 'delete' } })).status).toBe(503);
    expect(await bucket.get(`downloads/${file.id}`)).not.toBe(null);
    expect((await call(`/${file.id}/download`, { method: 'POST' })).status).toBe(410);
    expect(await db.prepare('SELECT state FROM downloads WHERE id=?').bind(file.id).first()).toEqual({ state: 'deleting' });
    expect((await call(`/${file.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await call(`/${file.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await bucket.get(`downloads/${file.id}`)).toBe(null);
  });
  it('cleans interrupted upload reservations and refuses arbitrary cleanup file IDs', async () => {
    const id = crypto.randomUUID(), key = `downloads/${id}`;
    await bucket.put(key, 'abandoned');
    await db.prepare("INSERT INTO downloads(id,object_key,filename,content_type,size,sha256,admin_id,state,created_at) VALUES(?,?,?,?,?,?,?,'uploading',?)")
      .bind(id, key, 'interrupted.zip', 'application/octet-stream', 9, hash('abandoned'), 'admin', Date.now() - 31 * 60_000).run();
    const active = await (await send(Buffer.from('keep'), 'keep.txt')).json();
    const response = await call('/cleanup', { token: null, password: null, method: 'POST', body: JSON.stringify({ id: active.file.id }) });
    expect(response.status).toBe(200);
    expect(await bucket.get(key)).toBe(null);
    expect((await call(`/${active.file.id}/download`, { method: 'POST' })).status).toBe(200);
  });
  it('preserves stored files and exact hashes after runtime restart', async () => {
    const source = randomBytes(77); const { file } = await (await send(source, 'restart.bin')).json();
    await mf.dispose(); mf = makeRuntime(); db = await mf.getD1Database('DB'); bucket = await mf.getR2Bucket('BUCKET');
    const response = await call(`/${file.id}/download`, { method: 'POST' });
    expect(response.status).toBe(200); expect(hash(Buffer.from(await response.arrayBuffer()))).toBe(hash(source));
  });
  it('recovers orphan objects after the upload grace period without deleting active uploads', async () => {
    const key = `downloads/${crypto.randomUUID()}`;
    await bucket.put(key, 'orphan');
    await cleanup({ DB: db, BUCKET: bucket }, Date.now());
    expect(await bucket.get(key)).not.toBe(null);
    await cleanup({ DB: db, BUCKET: bucket }, Date.now() + 31 * 60_000);
    expect(await bucket.get(key)).toBe(null);
  });
  it.skipIf(process.platform !== 'darwin')('preserves an Apple-signed Mach-O executable and passes codesign verification before and after transfer', async () => {
    const original = '/usr/bin/true';
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', original]);
    const bytes = await readFile(original);
    const { file } = await (await send(bytes, 'Apple-signed executable')).json();
    const response = await call(`/${file.id}/download`, { method: 'POST' });
    expect(response.status).toBe(200);
    const output = Buffer.from(await response.arrayBuffer());
    expect(output.length).toBe(bytes.length); expect(hash(output)).toBe(hash(bytes));
    const target = join(persistence, 'Downloaded signed executable');
    await writeFile(target, output, { mode: 0o755 });
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', target]);
  });
  it('does not impose a storage quota and retains request rate protection', async () => {
    await db.prepare("UPDATE downloads SET size=? WHERE filename='restart.bin'").bind(100 * 1024 * 1024 * 1024).run();
    expect((await send(Buffer.from('no site quota'), 'another.bin')).status).toBe(201);
    await db.prepare('DELETE FROM download_limits').run();
    const responses = await Promise.all(Array.from({ length: 22 }, () => call('/admin')));
    expect(responses.filter(response => response.status === 429).length).toBeGreaterThanOrEqual(2);
  });
});
describe('safe download filenames', () => {
  it('preserves Unicode names and extensions without allowing paths or header injection', () => {
    expect(validFilename('Signed App 2.0.dmg')).toBe('Signed App 2.0.dmg');
    expect(disposition('App été.pkg')).toContain("filename*=UTF-8''App%20%C3%A9t%C3%A9.pkg");
    expect(() => validFilename('a\\b')).toThrow();
    expect(() => validFilename('../a')).toThrow();
    expect(() => validFilename('x\r\nY')).toThrow();
  });
});
