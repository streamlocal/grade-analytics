import { useEffect, useRef, useState } from 'react';
import { fileSize, type SharedFile } from '../services/downloads';
import { currentUser, discard, prepare, savedProgress } from '../services/prepared';
import './download-options.css';

type Props = {
  file: SharedFile;
  unavailable: boolean;
  standard: () => void;
  busy: boolean;
  initialBytes: number;
  close: () => void;
};

export default function DownloadOptions({ file, unavailable, standard, busy, initialBytes, close }: Props) {
  const [phase, setPhase] = useState<'choose' | 'running' | 'paused' | 'ready'>(initialBytes ? 'paused' : 'choose');
  const [bytes, setBytes] = useState(initialBytes);
  const [label, setLabel] = useState('Preparing…');
  const [error, setError] = useState('');
  const [url, setUrl] = useState('');
  const [clearing, setClearing] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const link = useRef<HTMLAnchorElement>(null);
  const video = /\.(mp4|m4v|mov|mkv|webm|avi|mpeg|mpg|wmv|flv|ts|ogv|3gp)$/i.test(file.filename);
  const percent = phase === 'ready' ? 100 : Math.min(99, Math.floor(bytes / file.size * 100));
  const running = phase === 'running';

  useEffect(() => () => { operation.current?.abort(); }, []);
  useEffect(() => {
    if (unavailable) operation.current?.abort();
  }, [unavailable]);
  useEffect(() => {
    if (!url) return;
    link.current?.click();
    // Allow the browser to open the local blob even if the dialog is closed immediately.
    return () => { window.setTimeout(() => URL.revokeObjectURL(url), 60000); };
  }, [url]);

  async function start() {
    if (operation.current || unavailable) return;
    const ctrl = new AbortController();
    operation.current = ctrl;
    setError('');
    setLabel(bytes ? 'Resuming…' : 'Preparing…');
    setPhase('running');
    try {
      const user = await currentUser();
      const blob = await prepare(user, file, ctrl.signal, (n, status) => {
        if (!ctrl.signal.aborted) { setBytes(n); setLabel(status); }
      });
      ctrl.signal.throwIfAborted();
      setUrl(URL.createObjectURL(blob));
      setPhase('ready');
      void discard(user, file).catch(() => setError('Could not clear saved progress. Clear site data to remove it.'));
    } catch (err) {
      if (!ctrl.signal.aborted) {
        setError(err instanceof DOMException || err instanceof ReferenceError
          ? 'Browser storage is full or unavailable. Free up space or use Standard download.'
          : err instanceof Error ? err.message : 'Preparation interrupted. Try again.');
      }
      try {
        const saved = await savedProgress(await currentUser(), [file]);
        setBytes(saved[file.id] || 0);
      } catch { setBytes(0); }
      setPhase('paused');
    } finally { operation.current = null; }
  }

  async function clear() {
    setClearing(true);
    try {
      if (bytes) await discard(await currentUser(), file);
      setBytes(0); setError(''); setPhase('choose');
    } catch { setError('Could not clear saved progress. Check your browser storage settings.'); }
    finally { setClearing(false); }
  }

  if (unavailable) return <p className="error" role="alert">This file expired or was removed.</p>;
  if (phase === 'choose') return <div className="dl-options">
    <button type="button" disabled={busy} onClick={standard}>
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" /></svg>
      <span><strong>{busy ? 'Starting…' : 'Standard download'}</strong><small>Save directly with your browser’s download manager.</small></span>
    </button>
    <button type="button" disabled={busy} onClick={() => void start()}>
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m12 2 9 5v10l-9 5-9-5V7l9-5ZM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5" /></svg>
      <span><strong>Prepared download</strong><small>Processes the entire {video ? 'video' : 'file'} in your browser. You can resume on this device, and the download starts instantly once it’s ready.</small></span>
    </button>
  </div>;

  return <div className="dl-preparation">
    <div className="dl-status">
      <strong role="status">{running ? label : phase === 'ready' ? 'File ready' : bytes ? 'Preparation paused' : 'Preparation stopped'}</strong>
      <strong>{percent}%</strong>
    </div>
    <progress aria-label="Preparation progress" max="100" value={percent} />
    <span className="muted">{fileSize(bytes)} of {fileSize(file.size)}</span>
    {error && <p role="alert" className="error">{error}</p>}
    {phase === 'ready' ? <>
      <p>Your browser should start saving automatically. If it doesn’t, use the link below.</p>
      <div className="dl-actions"><a ref={link} className="btn primary" href={url} download={file.filename}>Save file</a>
        <button className="btn" type="button" onClick={close}>Done</button></div>
    </> : <>
      <p className="muted">{running ? 'Keep this tab open to finish. Closing it pauses preparation.' : 'Resume in this browser before the file expires. Only fully received parts are saved.'}</p>
      <div className="dl-actions">
        {running ? <button type="button" className="btn" onClick={() => operation.current?.abort()}>Pause</button> :
          <><button type="button" className="btn primary" disabled={busy || clearing} onClick={() => void start()}>{bytes ? 'Resume' : 'Retry'}</button>
            <button type="button" className="btn" disabled={busy || clearing} onClick={standard}>Standard download</button>
            <button type="button" className="btn ghost" disabled={busy || clearing} onClick={() => void clear()}>{bytes ? 'Discard progress' : 'Back'}</button></>}
      </div>
    </>}
  </div>;
}
