import { useEffect, useRef, useState, type FormEvent } from 'react';
import { isCanvasTokenRejected } from '../hooks/useCanvasToken';
import { api } from '../services/api';
import { fmtDateTime } from '../utils/format';
import CanvasTokenGuide from './CanvasTokenGuide';

export default function CanvasTokenDialog({ baseUrl, blocked, expiresAt, onDismiss, onReplace, onRetry }: {
  baseUrl?: string;
  blocked: boolean;
  expiresAt?: string;
  onDismiss: () => void;
  onReplace: () => void;
  onRetry: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => { element.close(); };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!baseUrl || !token.trim() || saving) return;
    setSaving(true);
    setError('');
    try {
      await api.saveCredential(baseUrl, token.trim());
      setToken('');
      onReplace();
    } catch (error) {
      setError(isCanvasTokenRejected(error)
        ? 'Canvas rejected that token. Copy the full token from Canvas and try again.'
        : 'The replacement could not be verified. Check your connection and try again.');
    } finally { setSaving(false); }
  }

  return <dialog ref={dialog} className="file-dialog canvas-renewal" aria-labelledby="canvas-renewal-title" aria-describedby="canvas-renewal-description"
    onCancel={event => { event.preventDefault(); if (!blocked && !saving) onDismiss(); }}>
    <span className="settings-kicker">Canvas connection</span>
    <h2 id="canvas-renewal-title">{blocked ? 'Replace your Canvas token' : 'Your Canvas token expires soon'}</h2>
    <p id="canvas-renewal-description" className="muted">{blocked
      ? 'Canvas rejected your saved token. Verify a replacement to get back to your grades.'
      : `Your token expires ${fmtDateTime(expiresAt!)}. Replace it now to keep your grades syncing.`}</p>
    <CanvasTokenGuide baseUrl={baseUrl} showWalkthrough={false} />
    <form className="form" onSubmit={submit}>
      <label>New Canvas API token<input type="password" value={token} onChange={event => setToken(event.target.value)}
        disabled={!baseUrl || saving} autoComplete="off" placeholder="Paste the new token from Canvas" /></label>
      {!baseUrl && <p role="status" className="muted">The portal needs to load your saved Canvas address. Check your connection and try again.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="auth-dialog-actions">
        <button className="btn primary" type="submit" disabled={!baseUrl || !token.trim() || saving}>{saving ? 'Verifying…' : 'Verify and save token'}</button>
        {!blocked && <button className="btn" type="button" disabled={saving} onClick={onDismiss}>Remind me later</button>}
        {!baseUrl && <button className="btn" type="button" onClick={onRetry}>Check connection again</button>}
      </div>
    </form>
  </dialog>;
}
