import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './hooks/AuthContext';
import { supabase } from './services/supabaseClient';
import { api } from './services/api';
import { TopBar } from './components/ui';
import GameLauncher from './components/GameLauncher';
import Login from './pages/Login';
import Setup from './pages/Setup';
import Dashboard from './pages/Dashboard';
import CourseDetail from './pages/CourseDetail';
import Assignments from './pages/Assignments';
import History from './pages/History';
import WhatIf from './pages/WhatIf';
import Compare from './pages/Compare';
import Settings from './pages/Settings';
import AdminDashboard from './pages/AdminDashboard';
import Quizzes from './pages/Quizzes';
import { BetaContext, defaultBetaFlags, parseBetaFlags } from './beta';
import { AiProvider, useAi } from './hooks/useAi';
import { isCanvasTokenRejected, useCanvasToken } from './hooks/useCanvasToken';
import CanvasTokenDialog from './components/CanvasTokenDialog';
import { DistributionProvider } from './distributions/useDistributions';
const Distributions = lazy(() => import('./pages/Distributions'));
const Briefing = lazy(() => import('./pages/Briefing'));
const AiChat = lazy(() => import('./pages/AiChat'));

export type Appearance = 'current' | 'old' | 'glass' | 'paper';
let siteLoadSyncUser: string | null = null;
let siteLoadSyncPromise: Promise<unknown> | null = null;

function savedAppearance(): Appearance {
  const value = localStorage.getItem('ga-appearance');
  if (value === 'old') return 'old';
  if (value === 'glass' || value === 'paper') return value;
  return 'current';
}

function Shell() {
  const { session, loading } = useAuth();
  return <AiProvider userId={session?.user.id ?? null}><WorkspaceShell key={session?.user.id} session={session} loading={loading} /></AiProvider>;
}

function WorkspaceShell({ session, loading }: { session: ReturnType<typeof useAuth>['session']; loading: boolean }) {
  const ai = useAi();
  // Start with cached workspace data and let the quick sync itself determine
  // whether a Canvas credential is available. This avoids a separate backend
  // round trip before every page-load refresh.
  const [needsSetup, setNeedsSetup] = useState(false);
  const canvasToken = useCanvasToken(needsSetup ? undefined : session?.user.id);
  const [connectionChecked, setConnectionChecked] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [appearance, setAppearance] = useState<Appearance>(savedAppearance);
  const [appearanceError, setAppearanceError] = useState('');
  const [adminPassword, setAdminPassword] = useState<string | null>(null);
  const [betaFlags, setBetaFlags] = useState(defaultBetaFlags);
  const appearanceWrite = useRef<Promise<void>>(Promise.resolve());
  const appearanceVersion = useRef(0);
  const appearanceUser = useRef<string | null>(null);
  const betaPreferenceEpoch = useRef(0);

  useEffect(() => {
    const changed = () => { betaPreferenceEpoch.current += 1; };
    window.addEventListener('ga-beta-preferences-saved', changed);
    return () => window.removeEventListener('ga-beta-preferences-saved', changed);
  }, []);

  useEffect(() => {
    let active = true;
    if (!session) { setBetaFlags(defaultBetaFlags); return; }
    setBetaFlags(parseBetaFlags(session.user.user_metadata?.beta_features));
    const epoch = betaPreferenceEpoch.current;
    // Fetch the account's latest preferences on this page load. Auth metadata
    // updates made in Settings deliberately do not alter the active snapshot.
    void supabase.auth.getUser().then(({ data }) => {
      if (active && epoch === betaPreferenceEpoch.current && data.user?.id === session.user.id) setBetaFlags(parseBetaFlags(data.user.user_metadata?.beta_features));
    });
    return () => { active = false; };
  }, [session?.user.id]);

  useEffect(() => {
    document.documentElement.dataset.appearance = appearance;
    localStorage.setItem('ga-appearance', appearance);
  }, [appearance]);

  useEffect(() => {
    if (!session) return;
    let active = true;
    const userId = session.user.id;
    if (appearanceUser.current !== userId) {
      appearanceUser.current = userId;
      setAppearance('current');
    }
    const refresh = async () => {
      const version = appearanceVersion.current;
      await appearanceWrite.current;
      const { data, error } = await supabase.from('user_settings').select('appearance').eq('user_id', userId).maybeSingle();
      if (!active || version !== appearanceVersion.current) return;
      if (error) { setAppearanceError('Appearance could not be loaded from your account.'); return; }
      const accountAppearance = data?.appearance;
      setAppearance(['current', 'old', 'glass', 'paper'].includes(accountAppearance ?? '') ? accountAppearance as Appearance : 'current');
      setAppearanceError('');
    };
    const onFocus = () => { void refresh(); };
    const onVisibility = () => { if (document.visibilityState === 'visible') void refresh(); };
    void refresh();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [session?.user.id]);

  async function changeAppearance(next: Appearance) {
    const version = ++appearanceVersion.current;
    setAppearance(next);
    setAppearanceError('');
    if (!session) return;
    const userId = session.user.id;
    appearanceWrite.current = appearanceWrite.current.catch(() => {}).then(async () => {
      const { error } = await supabase.from('user_settings').upsert(
        { user_id: userId, appearance: next }, { onConflict: 'user_id' },
      );
      if (error && version === appearanceVersion.current) {
        setAppearanceError('Saved on this device, but could not sync to your account.');
      }
    });
    await appearanceWrite.current;
  }

  useEffect(() => {
    let active = true;
    if (!session) {
      setNeedsSetup(false);
      setConnectionChecked(false);
      return () => { active = false; };
    }
    setAdminPassword(null);
    setConnectionChecked(false);
    setNeedsSetup(false);
    setConnectionChecked(true);
    return () => { active = false; };
  }, [session?.user.id]);

  useEffect(() => {
    if (!session) {
      siteLoadSyncUser = null;
      siteLoadSyncPromise = null;
      return;
    }
    if (!connectionChecked || needsSetup) return;
    if (siteLoadSyncUser !== session.user.id) {
      siteLoadSyncUser = session.user.id;
      siteLoadSyncPromise = api.quickSync();
    }
    let active = true;
    setSyncing(true);
    void siteLoadSyncPromise!.then(() => {
      if (active) window.dispatchEvent(new Event('ga-sync-complete'));
    }).catch((error) => {
      if (!active) return;
      const message = error instanceof Error ? error.message : '';
      if (message.includes('No LMS credential saved.')) {
        setSyncError('');
        setNeedsSetup(true);
        return;
      }
      setSyncError(`Could not update Canvas on this load. Showing the last saved data. ${message}`);
    }).finally(() => { if (active) setSyncing(false); });
    return () => { active = false; };
  }, [session?.user.id, connectionChecked, needsSetup]);

  async function syncNow(quick = false) {
    setSyncing(true);
    try {
      if (quick) await api.quickSync();
      else await api.syncNow();
      setSyncError('');
      window.dispatchEvent(new Event('ga-sync-complete'));
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Sync failed. Previous data kept.';
      if (isCanvasTokenRejected(e)) canvasToken.checkAgain();
      if (quick || isCanvasTokenRejected(e)) setSyncError(message);
      else alert(message);
    } finally { setSyncing(false); }
  }

  if (loading) return <main><p className="muted">Loading…</p></main>;
  if (!session) return <Login />;
  if (needsSetup) return <Setup onDone={() => {
    siteLoadSyncUser = session.user.id;
    siteLoadSyncPromise = Promise.resolve();
    setNeedsSetup(false);
  }} />;

  return (
    <BetaContext.Provider value={betaFlags}><DistributionProvider userId={session.user.id}><div className="workspace">
      <TopBar onSync={() => syncNow()} syncing={syncing} />
      <div className="workspace-main">
        {syncError && <div className="site-sync-error error" role="status">{syncError}</div>}
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/course/:id" element={<CourseDetail />} />
          <Route path="/history" element={<History />} />
          <Route path="/assignments" element={<Assignments />} />
          <Route path="/planner" element={<Navigate to="/distributions" replace />} />
          <Route path="/distributions" element={<Suspense fallback={<main><p className="muted">Loading distributions…</p></main>}><Distributions /></Suspense>} />
          <Route path="/briefing" element={ai.enabled ? <Suspense fallback={<main><p className="muted">Loading briefing…</p></main>}><Briefing /></Suspense> : ai.loading ? <main><p className="muted">Checking availability…</p></main> : <Navigate to="/" replace />} />
          <Route path="/chat" element={ai.enabled ? <Suspense fallback={<main><p className="muted">Loading chat…</p></main>}><AiChat /></Suspense> : ai.loading ? <main><p className="muted">Checking availability…</p></main> : <Navigate to="/" replace />} />
          <Route path="/quizzes" element={<Quizzes />} />
          <Route path="/what-if" element={<WhatIf />} />
          <Route path="/compare" element={<Compare />} />
          <Route path="/settings" element={<Settings onNeedsSetup={() => setNeedsSetup(true)} appearance={appearance} canvasExpiresAt={canvasToken.expiresAt}
            onAppearanceChange={changeAppearance} appearanceError={appearanceError} onAdminVerified={setAdminPassword} />} />
          <Route path="/admin" element={adminPassword ? <AdminDashboard password={adminPassword} onSignOut={() => setAdminPassword(null)} /> : <Navigate to="/settings" replace />} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </div>
      {canvasToken.notice && <CanvasTokenDialog {...canvasToken.notice} onDismiss={canvasToken.dismiss}
        onRetry={canvasToken.checkAgain} onReplace={() => {
          canvasToken.replaced();
          setSyncError('');
          window.dispatchEvent(new Event('ga-canvas-token-replaced'));
          void (siteLoadSyncPromise ?? Promise.resolve()).catch(() => {}).then(() => syncNow(true));
        }} />}
    </div></DistributionProvider></BetaContext.Provider>
  );
}

export default function App() {
  // Keep session warm: Supabase auto-refreshes; fall back to login on failure.
  useEffect(() => {
    supabase.auth.getSession();
  }, []);
  return (
    <AuthProvider>
      <HashRouter>
        <div className="app"><Shell /><GameLauncher /></div>
      </HashRouter>
    </AuthProvider>
  );
}
