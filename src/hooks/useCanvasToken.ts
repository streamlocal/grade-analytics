import { useEffect, useRef, useState } from 'react';
import { api } from '../services/api';
import { supabase } from '../services/supabaseClient';

export const CANVAS_EXPIRATION_CHANGED = 'ga-canvas-expiration-changed';
const CHECK_INTERVAL = 5 * 60_000;
const WARNING_WINDOW = 24 * 60 * 60_000;

type TokenStatus = { baseUrl: string; expiresAt?: string | null } | { rejected: true; baseUrl?: string };
type SavedExpiration = { baseUrl: string; last4: string; expiresAt: string | null };

function expirationKey(userId: string) { return `ga-canvas-expiration:${userId}`; }

export async function readCanvasExpiration(userId: string, baseUrl: string, last4: string): Promise<string | null> {
  const key = expirationKey(userId);
  let legacy: SavedExpiration | null = null;
  try { legacy = JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { /* Device storage can be unavailable. */ }
  const matches = (reminder: SavedExpiration | null) => reminder?.baseUrl === baseUrl && reminder.last4 === last4;
  const { data, error } = matches(legacy) && typeof legacy?.expiresAt === 'string' && Number.isFinite(Date.parse(legacy.expiresAt))
    ? await supabase.rpc('import_legacy_canvas_reminder', { p_user_id: userId, p_reminder: legacy })
    : await supabase.from('user_settings').select('canvas_reminder').eq('user_id', userId).maybeSingle()
      .then(({ data, error }) => ({ data: data?.canvas_reminder, error }));
  if (error) throw error;
  if (matches(legacy)) {
    try {
      if (JSON.stringify(JSON.parse(localStorage.getItem(key) ?? 'null')) === JSON.stringify(legacy)) {
        localStorage.removeItem(key);
      }
    } catch { /* The saved cloud reminder remains available. */ }
  }
  const reminder = data as SavedExpiration | null;
  return matches(reminder) && typeof reminder?.expiresAt === 'string' ? reminder.expiresAt : null;
}

export async function saveCanvasExpiration(userId: string, expiration: SavedExpiration) {
  const { error } = await supabase.from('user_settings').upsert(
    { user_id: userId, canvas_reminder: expiration }, { onConflict: 'user_id' },
  );
  if (error) throw error;
  try { localStorage.removeItem(expirationKey(userId)); } catch { /* The saved cloud reminder remains available. */ }
  window.dispatchEvent(new Event(CANVAS_EXPIRATION_CHANGED));
}

export function isCanvasTokenRejected(error: unknown) {
  return error instanceof Error && error.message === 'Invalid or expired Canvas token.';
}

export function canvasTokenWarning(expiresAt: string | null | undefined, now: number) {
  const remaining = Date.parse(expiresAt ?? '') - now;
  return remaining > 0 && remaining <= WARNING_WINDOW;
}

export function useCanvasToken(userId: string | undefined) {
  const [status, setStatus] = useState<TokenStatus | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [now, setNow] = useState(Date.now);
  const generation = useRef(0);

  function checkAgain() {
    generation.current += 1;
    setRevision(value => value + 1);
  }

  function replaced() {
    setStatus(null);
    setDismissed(null);
    checkAgain();
  }

  useEffect(() => {
    if (!userId) { setStatus(null); return; }
    const current = ++generation.current;
    let checking = false;
    let lastCheck = -Infinity;

    async function check() {
      if (checking || Date.now() - lastCheck < 15_000) return;
      checking = true;
      lastCheck = Date.now();
      setNow(lastCheck);
      try {
        const result = await api.checkCanvasToken();
        const last4 = result.token_last4 ?? (await api.connectionStatus()).token_last4;
        const saved = last4
          ? await readCanvasExpiration(userId!, result.base_url, last4).catch(() => null)
          : null;
        const expiresAt = result.expires_at === undefined ? saved : result.expires_at;
        if (generation.current === current) setStatus({ baseUrl: result.base_url, expiresAt });
      } catch (error) {
        if (generation.current !== current) return;
        if (isCanvasTokenRejected(error)) {
          setStatus(previous => ({ rejected: true, baseUrl: previous?.baseUrl }));
          const connection = await api.connectionStatus().catch(() => null);
          if (generation.current === current && connection?.connected) {
            setStatus({ rejected: true, baseUrl: connection.base_url });
          }
        } else if (error instanceof Error && error.message === 'No LMS credential saved.') {
          setStatus(previous => previous && 'rejected' in previous ? previous : null);
        }
      } finally {
        checking = false;
      }
    }

    function checkVisible() {
      if (document.visibilityState === 'visible') {
        setNow(Date.now());
        void check();
      }
    }
    void check();
    const interval = window.setInterval(checkVisible, CHECK_INTERVAL);
    window.addEventListener('focus', checkVisible);
    document.addEventListener('visibilitychange', checkVisible);
    window.addEventListener(CANVAS_EXPIRATION_CHANGED, checkAgain);
    return () => {
      generation.current += 1;
      window.clearInterval(interval);
      window.removeEventListener('focus', checkVisible);
      document.removeEventListener('visibilitychange', checkVisible);
      window.removeEventListener(CANVAS_EXPIRATION_CHANGED, checkAgain);
    };
  }, [userId, revision]);

  const expiresAt = status && !('rejected' in status) ? status.expiresAt : undefined;
  const expiring = Boolean(expiresAt && expiresAt !== dismissed && canvasTokenWarning(expiresAt, now));
  return {
    notice: status && 'rejected' in status
      ? { baseUrl: status.baseUrl, blocked: true }
      : expiring ? { baseUrl: status?.baseUrl, blocked: false, expiresAt: expiresAt! } : null,
    expiresAt,
    dismiss: () => setDismissed(expiresAt ?? null),
    checkAgain,
    replaced,
  };
}
