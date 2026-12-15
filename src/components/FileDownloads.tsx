import { useEffect, useRef, useState } from 'react';
import DownloadOptions from './DownloadOptions';
import { currentUser, savedProgress } from '../services/prepared';
import { Card } from './ui';
import { deleteFile, fileSize, listFiles, startDownload, uploadFile, type FileList, type SharedFile } from '../services/downloads';
import { fmtDateTime } from '../utils/format';

function remaining(file: SharedFile, now: number) {
  if (file.state === 'deleting') return 'Removal pending · access blocked';
  if (file.state === 'uploading') return 'Upload in progress';
  if (file.state === 'verifying') return 'Verifying original file integrity…';
  const minutes = Math.ceil(((file.expires_at || 0) - now) / 60_000);
  return minutes <= 0 ? 'Expired · access blocked' : minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m remaining` : `${minutes}m remaining`;
}
function Modal({ title, children, close }: { title: string; children: React.ReactNode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(close); closeRef.current = close;
  useEffect(() => { const previous = document.activeElement as HTMLElement | null; dialog.current?.showModal(); return () => { previous?.focus(); }; }, []);
  return <dialog ref={dialog} className="file-dialog" aria-label={title} onCancel={event => { event.preventDefault(); closeRef.current(); }}>
    <div className="section-heading"><h2>{title}</h2><button type="button" className="btn ghost" onClick={close} aria-label="Close dialog">Close</button></div>{children}
  </dialog>;
}

export default function FileDownloads({ password }: { password?: string }) {
  if (import.meta.env.BASE_URL !== '/') {
    return <Card>
      <h2>File downloads</h2>
      <a className="btn" href="https://canvas-grade-portal.akuszewski28.chatgpt.site/#/settings">Open file downloads on Grade Analytics</a>
    </Card>;
  }
  return <HostedFileDownloads password={password} />;
}

function HostedFileDownloads({ password }: { password?: string }) {
  const [data, setData] = useState<FileList | null>(null);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [selected, setSelected] = useState<SharedFile | null>(null);
  const [browse, setBrowse] = useState(false);
  const [now, setNow] = useState(Date.now());
  const clockOffset = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const admin = Boolean(password);
  const [saved, setSaved] = useState<Record<string, number>>({});
  async function restore(result: FileList) {
    if (admin) return;
    try { setSaved(await savedProgress(await currentUser(), result.files, result.server_now)); }
    catch { setSaved({}); } // Standard download is still available without browser storage.
  }
  function closeDownload() {
    if (busy) return;
    setSelected(null); setError('');
    if (data) void restore(data);
  }

  async function reload() {
    try {
      const result = await listFiles(password);
      clockOffset.current = result.server_now - Date.now(); setNow(result.server_now);
      setData(result); setLoadError(''); void restore(result);
    } catch (reason) { setLoadError(reason instanceof Error ? reason.message : 'Could not load files.'); }
    finally { setLoading(false); }
  }
  useEffect(() => {
    void reload();
    const tick = window.setInterval(() => setNow(Date.now() + clockOffset.current), 1000);
    const refresh = window.setInterval(() => { if (!document.hidden) void reload(); }, 60_000);
    const focus = () => { void reload(); };
    window.addEventListener('focus', focus);
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (admin || event.ctrlKey || event.metaKey || event.altKey || target?.isContentEditable || target?.closest('input,textarea,select,dialog') || event.key.length !== 1) return;
      sequence = (sequence + event.key.toLowerCase()).slice(-8);
      if (sequence.endsWith('download')) { sequence = ''; setBrowse(true); void reload(); }
    };
    let sequence = '';
    window.addEventListener('keydown', key);
    return () => { clearInterval(tick); clearInterval(refresh); window.removeEventListener('focus', focus); window.removeEventListener('keydown', key); controller.current?.abort(); };
  }, [password]);

  async function upload(event: React.FormEvent) {
    event.preventDefault(); if (!file || !password) return;
    setBusy(true); setError(''); setMessage(''); setProgress(null);
    controller.current = new AbortController();
    try {
      await uploadFile(file, password, setProgress, controller.current.signal);
      setMessage(`${file.name} uploaded. The original file is available for 24 hours.`);
      setFile(null); if (picker.current) picker.current.value = '';
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Upload failed.'); }
    finally { controller.current = null; setBusy(false); setProgress(null); await reload(); }
  }
  async function remove(row: SharedFile) {
    if (!password) return;
    setBusy(true); setError(''); setMessage('');
    try { await deleteFile(row.id, password); setMessage(`${row.filename} was deleted.`); setSelected(null); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Deletion failed. Retry to finish removing the file.'); }
    finally { setBusy(false); await reload(); }
  }
  async function download() {
    if (!selected) return;
    setBusy(true); setError('');
    try { await startDownload(selected); setMessage('Download requested. Your browser controls where the original file is saved.'); setSelected(null); setBrowse(false); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not start the download.'); }
    finally { setBusy(false); }
  }
  const visible = (data?.files || []).filter(row => admin || row.state === 'ready' && (row.expires_at || 0) > now);
  const rows = <div className="shared-file-list">{visible.length ? visible.map(row => <div className="shared-file-row" key={row.id}>
    <div className="shared-file-info"><strong>{row.filename}</strong><span>{fileSize(row.size)} · {remaining(row, now)}</span>
      {admin && <><small>Uploaded {row.uploaded_at ? fmtDateTime(new Date(row.uploaded_at).toISOString()) : 'Pending'} · Expires {row.expires_at ? fmtDateTime(new Date(row.expires_at).toISOString()) : 'After upload completes'}</small><details><summary>SHA-256</summary><code>{row.sha256}</code></details></>}
    </div><button type="button" className={`btn ${admin ? 'danger' : 'primary'}`} disabled={busy} onClick={() => { setError(''); setMessage(''); setSelected(row); }}>{admin ? row.state === 'deleting' ? 'Retry removal' : 'Delete' : saved[row.id] ? 'Resume · ' + Math.min(99, Math.floor(100 * saved[row.id] / row.size)) + '%' : 'Download'}</button>
  </div>) : <p className="muted">{loading ? 'Loading available files…' : 'No files are available right now.'}</p>}</div>;
  return <>
    <Card className={admin ? 'admin-files-card' : 'settings-card settings-card-wide'}>
      <div className="settings-card-head"><div><span className="settings-kicker">{admin ? 'File distribution' : 'Shared by your administrator'}</span><h2>{admin ? 'Manage downloads' : 'Downloads'}</h2></div><button type="button" className="btn ghost" disabled={busy} onClick={() => void reload()}>Refresh</button></div>
      <p className="muted">{admin ? 'Upload files without a site-imposed size, file-count, or storage quota. Hosting limits still apply. Each file expires 24 hours after the upload finishes.' : 'Download original files shared by your administrator. Files are available for 24 hours. You can also type “download” on this Settings page to open the list.'}</p>
      <p className="settings-small muted">Files keep their original bytes and extensions. DMG, PKG, ZIP, and other single-file artifacts are supported.</p>
      {admin && <form className="shared-file-upload" onSubmit={event => void upload(event)}>
        <label>Choose file<input ref={picker} type="file" disabled={busy} onChange={event => { const next = event.target.files?.[0] || null; setFile(next); setError(next && next.size === 0 ? 'Choose a non-empty file.' : ''); }} /></label>
        <button type="submit" className="btn primary" disabled={busy || !file || file.size === 0}>Upload file</button>
        {busy && controller.current && <div className="file-upload-progress" role="status"><span>{progress === null ? 'Calculating SHA-256…' : progress === 100 ? 'Verifying and saving…' : `Uploading ${progress}%`}</span><progress max={100} value={progress === null ? undefined : progress} /><button type="button" className="btn" onClick={() => controller.current?.abort()}>Cancel upload</button></div>}
      </form>}
      {(error || loadError) && <p className="error" role="alert">{error || loadError}</p>}{message && <p className="settings-message" role="status">{message}</p>}
      {data?.cleanup_pending && admin && <p className="error" role="status">Some storage removals need a retry. Those files are already blocked from downloads.</p>}
      {rows}
      {admin && Boolean(data?.events.length) && <details className="file-removal-history"><summary>Recent removals</summary>{data?.events.map((event, i) => <p key={`${event.removed_at}-${i}`}><strong>{event.filename}</strong> · {event.reason === 'expired' ? 'Expired and removed' : event.reason === 'interrupted' ? 'Incomplete upload removed' : 'Deleted by administrator'} · {fmtDateTime(new Date(event.removed_at).toISOString())}</p>)}</details>}
    </Card>
    {browse && !selected && <Modal title="Available downloads" close={() => setBrowse(false)}><p className="muted">Choose a file to download the original.</p>{(error || loadError) && <p className="error" role="alert">{error || loadError}</p>}{rows}</Modal>}
    {selected && <Modal title={admin ? 'Delete file?' : 'Download file'} close={closeDownload}>
      <p className="file-modal-name"><strong>{selected.filename}</strong><br />{fileSize(selected.size)}{!admin && ' · ' + remaining(selected, now)}</p>
      {(error || loadError) && <p className="error" role="alert">{error || loadError}</p>}
      {admin ? <>
        <p className="muted">This immediately stops new downloads and permanently removes the stored file.</p>
        <div className="auth-dialog-actions"><button type="button" className="btn danger" disabled={busy} onClick={() => void remove(selected)}>{busy ? 'Please wait…' : 'Delete file'}</button><button type="button" className="btn" disabled={busy} onClick={closeDownload}>Cancel</button></div>
      </> : <DownloadOptions key={selected.id} file={selected} busy={busy} standard={() => void download()}
        initialBytes={saved[selected.id] || 0} close={closeDownload} unavailable={!visible.some(row => row.id === selected.id)} />}
    </Modal>}
  </>;
}
