import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { distributionBatchSize } from '../../supabase/functions/_shared/providers/canvas-distributions.ts';
import { api } from '../services/api';
import { supabase } from '../services/supabaseClient';
import { summarizeCourse, type CourseDistribution, type CourseStanding } from './model';

interface Preferences {
  badges: boolean;
  onlyGraded: boolean;
  hideCompletion: boolean;
  excluded: string[];
}

interface HistoryPoint {
  id: string;
  period: string | null;
  t: string;
  grade: number;
  average: number;
}

interface Entry {
  loading?: boolean;
  error?: string;
  data?: CourseDistribution;
  standing?: CourseStanding;
  fetchedAt?: number;
}

interface Distributions {
  entries: Record<string, Entry | undefined>;
  load: (ids: string[], force?: boolean) => void;
  history: HistoryPoint[];
  historyLoaded: boolean;
  preferences: Preferences;
  changePreferences: (changes: Partial<Preferences>) => void;
  clearHistory: () => void;
  syncError: string;
}

const Context = createContext<Distributions | null>(null);
const defaults: Preferences = { badges: true, onlyGraded: true, hideCompletion: true, excluded: [] };
const freshness = 10 * 60_000;
const retryWindow = 30_000;

function storedValue(key: string): string | null {
  try { return localStorage.getItem(key); }
  catch { return null; }
}

function parseStorage(value: string | null): unknown {
  try { return JSON.parse(value ?? 'null'); }
  catch { return null; }
}

function readStorage(key: string): unknown {
  return parseStorage(storedValue(key));
}

function writeStorage(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch { /* Keep the live view usable when browser storage is unavailable. */ }
}

function removeStorage(key: string) {
  try { localStorage.removeItem(key); } catch { /* Browser storage can be disabled. */ }
}

function preferencesFrom(value: unknown): Preferences {
  const raw = value as Partial<Preferences> | null;
  return {
    badges: raw?.badges !== false,
    onlyGraded: raw?.onlyGraded !== false,
    hideCompletion: raw?.hideCompletion !== false,
    excluded: Array.isArray(raw?.excluded) ? raw.excluded.filter((id): id is string => typeof id === 'string') : [],
  };
}

function historyFrom(raw: unknown): HistoryPoint[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((point): point is HistoryPoint => point && typeof point.id === 'string' &&
    (point.period == null || typeof point.period === 'string') &&
    typeof point.t === 'string' && Number.isFinite(Date.parse(point.t)) &&
    Number.isFinite(point.grade) && Number.isFinite(point.average))
    .map(({ id, period, t, grade, average }) =>
      ({ id, period: period || null, t: new Date(t).toISOString(), grade, average }));
}

function pointKey(point: HistoryPoint) {
  return JSON.stringify([point.id, point.period, point.t]);
}

function uniquePoints(points: HistoryPoint[]) {
  return [...new Map(points.map((point) => [pointKey(point), point])).values()];
}

function chartHistory(points: HistoryPoint[]) {
  const sorted = [...points].sort((a, b) => a.t.localeCompare(b.t));
  const daily = new Map<string, HistoryPoint>();
  for (const point of sorted) {
    const key = JSON.stringify([point.id, point.period, new Date(point.t).toDateString()]);
    daily.set(key, point);
  }
  return [...daily.values()].sort((a, b) => a.t.localeCompare(b.t)).slice(-2000);
}

function newHistoryPoint(rows: HistoryPoint[], data: CourseDistribution, standing: CourseStanding): HistoryPoint | null {
  const { grade, average } = standing;
  if (grade === null || average === null) return null;
  const { id, period, checkedAt: t } = data;
  const day = new Date(t).toDateString();
  let last: HistoryPoint | undefined;
  for (const row of rows) {
    if (row.id === id && row.period === period && new Date(row.t).toDateString() === day && (!last || row.t > last.t)) {
      last = row;
    }
  }
  if (last && last.grade === grade && last.average === average) return null;
  return { id, period, t, grade, average };
}

export function DistributionProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const settingsKey = `ga-distributions:${userId}:preferences`;
  const historyKey = `ga-distributions:${userId}:history`;
  const pendingSettingsKey = `${settingsKey}:pending`;
  const [preferences, setPreferences] = useState(() => preferencesFrom({
    ...(readStorage(settingsKey) as Partial<Preferences> | null),
    ...(readStorage(pendingSettingsKey) as Partial<Preferences> | null),
  }));
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [syncError, setSyncError] = useState('');
  const historyRef = useRef(history);
  const pendingPoints = useRef<HistoryPoint[]>([]);
  const pendingPreferences = useRef<Partial<Preferences>>({});
  const accountSync = useRef<Promise<void>>(Promise.resolve());
  const accountGeneration = useRef(0);
  const [entries, setEntries] = useState<Record<string, Entry | undefined>>({});
  const cache = useRef<Record<string, Entry | undefined>>({});
  const pipeline = useRef<Promise<void>>(Promise.resolve());
  const generation = useRef(0);
  const mounted = useRef(true);

  const syncAccount = useCallback(() => {
    const epoch = accountGeneration.current;
    const current = () => mounted.current && epoch === accountGeneration.current;
    accountSync.current = accountSync.current.then(async () => {
      if (!current()) return;
      const legacyHistory = storedValue(historyKey);
      const parsedHistory = parseStorage(legacyHistory);
      const legacyPoints = historyFrom(parsedHistory);
      const points = uniquePoints([...legacyPoints, ...pendingPoints.current]);
      const legacy = readStorage(settingsKey);
      const storedPatch = readStorage(pendingSettingsKey) as Partial<Preferences> | null;
      const patch = { ...storedPatch, ...pendingPreferences.current };
      let state: { history: unknown[]; preferences: unknown } | undefined;
      for (let start = 0; start < Math.max(points.length, 1); start += 1000) {
        const { data, error } = await supabase.rpc('sync_grade_distributions', {
          p_user_id: userId,
          p_points: points.slice(start, start + 1000),
          p_preferences: start === 0 ? patch : {},
          p_legacy_preferences: start === 0 && legacy ? preferencesFrom(legacy) : null,
        });
        if (error) throw error;
        if (!current()) return;
        if (!Array.isArray(data?.history)) throw new Error('Unexpected distribution history response.');
        state = data;
      }
      const synced = new Set(points.map(pointKey));
      pendingPoints.current = pendingPoints.current.filter((point) => !synced.has(pointKey(point)));
      // Clear only the exact legacy copy acknowledged by all upload batches.
      if (Array.isArray(parsedHistory) && legacyPoints.length === parsedHistory.length &&
          storedValue(historyKey) === legacyHistory) removeStorage(historyKey);
      if (JSON.stringify(readStorage(settingsKey)) === JSON.stringify(legacy)) removeStorage(settingsKey);
      if (JSON.stringify(readStorage(pendingSettingsKey)) === JSON.stringify(storedPatch)) removeStorage(pendingSettingsKey);
      for (const key of Object.keys(patch) as Array<keyof Preferences>) {
        if (pendingPreferences.current[key] === patch[key]) delete pendingPreferences.current[key];
      }
      if (state) {
        historyRef.current = chartHistory(historyFrom(state.history));
        setHistory(historyRef.current);
        setHistoryLoaded(true);
        setPreferences(preferencesFrom({
          ...(state.preferences as Partial<Preferences> | null),
          ...(readStorage(pendingSettingsKey) as Partial<Preferences> | null),
          ...pendingPreferences.current,
        }));
      }
      setSyncError('');
    }).catch(() => {
      if (current()) setSyncError('Distribution history and settings could not sync. The app will retry when you reconnect or reopen this tab.');
    });
  }, [historyKey, pendingSettingsKey, settingsKey, userId]);

  const update = useCallback((patch: Record<string, Entry | undefined>) => {
    cache.current = { ...cache.current, ...patch };
    if (mounted.current) setEntries(cache.current);
  }, []);

  const load = useCallback((courseIds: string[], force = false) => {
    const now = Date.now();
    const ids = [...new Set(courseIds)].filter((id) => {
      const entry = cache.current[id];
      return !entry?.loading && (force || !entry?.fetchedAt || now - entry.fetchedAt >= (entry.error ? retryWindow : freshness));
    });
    if (!ids.length) return;
    const epoch = generation.current;
    const current = () => mounted.current && epoch === generation.current;
    update(Object.fromEntries(ids.map((id) => [id, { ...cache.current[id], loading: true, error: undefined }])));

    async function fetchQueue() {
      for (let offset = 0; offset < ids.length && current(); offset += distributionBatchSize) {
        const batch = ids.slice(offset, offset + distributionBatchSize);
        try {
          const { courses } = await api.gradeDistributions(batch);
          if (!current()) return;
          const fetchedAt = Date.now();
          const byId = new Map(courses.map((course) => [course.id, course]));
          const recentHistory = [...historyRef.current, ...pendingPoints.current];
          const observed: HistoryPoint[] = [];
          const patch: Record<string, Entry> = {};
          for (const id of batch) {
            const result = byId.get(id);
            if (result && 'data' in result) {
              const standing = summarizeCourse(result.data);
              patch[id] = { data: result.data, standing, fetchedAt };
              const point = newHistoryPoint(recentHistory, result.data, standing);
              if (point) observed.push(point);
            } else {
              patch[id] = { error: result?.error ?? 'Canvas score details could not be loaded.', fetchedAt };
            }
          }
          update(patch);
          if (observed.length) {
            pendingPoints.current = uniquePoints([...pendingPoints.current, ...observed]);
            syncAccount();
          }
        } catch (error) {
          if (!current()) return;
          const message = error instanceof Error ? error.message : 'Canvas score details could not be loaded.';
          update(Object.fromEntries(batch.map((id) => [id, { error: message, fetchedAt: Date.now() }])));
        }
      }
    }
    pipeline.current = pipeline.current.then(fetchQueue, fetchQueue);
  }, [syncAccount, update]);

  const clearHistory = useCallback(() => {
    generation.current += 1;
    accountGeneration.current += 1;
    cache.current = {};
    setEntries({});
    historyRef.current = [];
    pendingPoints.current = [];
    pendingPreferences.current = {};
    setHistory([]);
    setPreferences(defaults);
    for (const key of [historyKey, settingsKey, pendingSettingsKey]) removeStorage(key);
  }, [historyKey, pendingSettingsKey, settingsKey]);

  useEffect(() => {
    mounted.current = true;
    syncAccount();
    window.addEventListener('focus', syncAccount);
    window.addEventListener('online', syncAccount);
    const importFromOtherTab = (event: StorageEvent) => {
      if (event.key === historyKey && event.newValue !== null) syncAccount();
    };
    window.addEventListener('storage', importFromOtherTab);
    const refresh = () => load(Object.keys(cache.current), true);
    const replaceConnection = () => {
      const ids = Object.keys(cache.current);
      generation.current += 1;
      cache.current = {};
      setEntries({});
      load(ids, true);
    };
    window.addEventListener('ga-sync-complete', refresh);
    window.addEventListener('ga-canvas-token-replaced', replaceConnection);
    return () => {
      mounted.current = false;
      window.removeEventListener('focus', syncAccount);
      window.removeEventListener('online', syncAccount);
      window.removeEventListener('storage', importFromOtherTab);
      window.removeEventListener('ga-sync-complete', refresh);
      window.removeEventListener('ga-canvas-token-replaced', replaceConnection);
    };
  }, [historyKey, load, syncAccount]);

  function changePreferences(changes: Partial<Preferences>) {
    pendingPreferences.current = { ...pendingPreferences.current, ...changes };
    writeStorage(pendingSettingsKey, {
      ...(readStorage(pendingSettingsKey) as Partial<Preferences> | null),
      ...pendingPreferences.current,
    });
    setPreferences((current) => ({ ...current, ...changes }));
    syncAccount();
  }

  return <Context.Provider value={{ entries, load, history, historyLoaded, preferences, changePreferences, clearHistory, syncError }}>
    {children}
  </Context.Provider>;
}

export function useDistributionPreferences() {
  const context = useContext(Context);
  if (!context) return {
    preferences: defaults,
    changePreferences: (_changes: Partial<Preferences>) => {},
    clearHistory: () => {},
    syncError: '',
  };
  const { preferences, changePreferences, clearHistory, syncError } = context;
  return { preferences, changePreferences, clearHistory, syncError };
}

export function useDistributions(ids: string[]) {
  const context = useContext(Context);
  const key = [...ids].sort().join(',');
  const load = context?.load;
  // The key reflects course membership and avoids refetches when the parent
  // recreates the array or the same courses are re-sorted.
  useEffect(() => { if (key) load?.(key.split(',')); }, [key, load]);
  return {
    entries: context?.entries ?? {},
    history: context?.history ?? [],
    historyLoaded: context?.historyLoaded ?? false,
    syncError: context?.syncError ?? '',
    refresh: () => load?.(ids, true),
  };
}
