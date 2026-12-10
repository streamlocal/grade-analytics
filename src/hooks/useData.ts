import { useEffect, useRef, useState } from 'react';
import { supabase } from '../services/supabaseClient';
import type { Assignment, ActivityEvent, Course, CourseSnapshot, SyncRun } from '../models/types';
import { ANNOUNCEMENT_WEEK_MS, groupActivity, visibleActivity } from '../utils/activity';
import { useBeta } from '../beta';
import { useAuth } from './AuthContext';
import { readOffline, writeOffline } from '../utils/offline';

export function useCourses() {
  const beta = useBeta();
  const { user } = useAuth();
  const cached = beta.offline ? readOffline<Course>(user?.id, 'courses') : null;
  const [courses, setCourses] = useState<Course[]>(cached?.rows ?? []);
  const [fromCache, setFromCache] = useState(Boolean(cached));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const hasLoaded = useRef(false);

  async function load() {
    // Keep the existing screen in place during background syncs. Replacing a
    // populated dashboard with a skeleton on every refresh was both jarring
    // and could reset inputs in Compare while a grade was being edited.
    if (!hasLoaded.current) {
      setLoading(true);
      setError(null);
    }
    const { data, error } = await supabase
      .from('courses').select('id,lms_course_id,name,course_code,teacher_names,current_score,current_grade,points_possible,tracked,level,categories,grade_checked_at,assignments_checked_at,assignments_check_error').order('name');
    if (error) {
      setError(error.message);
      const saved = beta.offline ? readOffline<Course>(user?.id, 'courses') : null;
      if (saved) { setCourses(saved.rows); setFromCache(true); hasLoaded.current = true; }
    }
    else {
      setCourses((data ?? []) as Course[]);
      setFromCache(false);
      if (beta.offline) writeOffline(user?.id, 'courses', (data ?? []) as Course[]);
      hasLoaded.current = true;
      setError(null);
    }
    setLoading(false);
  }
  useEffect(() => {
    void load();
    window.addEventListener('ga-sync-complete', load);
    return () => window.removeEventListener('ga-sync-complete', load);
  }, [beta.offline, user?.id]);
  return { courses, loading, error, fromCache, savedAt: cached?.savedAt ?? null, reload: load };
}

export function useSnapshots(courseId: string | null) {
  const [snaps, setSnaps] = useState<CourseSnapshot[]>([]);
  const [tick, setTick] = useState(0);
  const previousCourseId = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const reload = () => setTick((value) => value + 1);
    window.addEventListener('ga-sync-complete', reload);
    return () => window.removeEventListener('ga-sync-complete', reload);
  }, []);
  useEffect(() => {
    let cancelled = false;
    // A background refresh must not blank an already visible chart. Clear only
    // when the visitor actually switches to another course.
    if (previousCourseId.current !== courseId) setSnaps([]);
    previousCourseId.current = courseId;
    if (!courseId) return () => { cancelled = true; };
    void fetchSnapshotsForCourses([courseId]).then((data) => {
      if (!cancelled) setSnaps(data);
    }).catch(() => { if (!cancelled) setSnaps([]); });
    return () => { cancelled = true; };
  }, [courseId, tick]);
  return snaps;
}

export async function fetchSnapshotsForCourses(courseIds: string[]): Promise<CourseSnapshot[]> {
  if (!courseIds.length) return [];
  const all: CourseSnapshot[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase.from('course_snapshots').select('*')
      .in('course_id', courseIds).order('created_at').order('id')
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    all.push(...((data ?? []) as CourseSnapshot[]));
    if (!data || data.length < pageSize) break;
  }
  return all;
}

export function useAssignments(courseId?: string | null) {
  const beta = useBeta();
  const { user } = useAuth();
  const cached = beta.offline && !courseId ? readOffline<Assignment>(user?.id, 'assignments') : null;
  const [rows, setRows] = useState<Assignment[]>(cached?.rows ?? []);
  const [fromCache, setFromCache] = useState(Boolean(cached));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null | undefined>(cached ? courseId : undefined);
  const [tick, setTick] = useState(0);
  const loadedForRef = useRef<string | null | undefined>(cached ? courseId : undefined);
  const reload = () => setTick((t) => t + 1);
  useEffect(() => {
    window.addEventListener('ga-sync-complete', reload);
    return () => window.removeEventListener('ga-sync-complete', reload);
  }, []);
  useEffect(() => {
    let cancelled = false;
    const newScope = loadedForRef.current !== courseId;
    if (newScope) {
      setLoading(true);
      setError(null);
    }
    if (courseId === null) {
      setRows([]);
      setLoadedFor(null);
      loadedForRef.current = null;
      setLoading(false);
      return () => { cancelled = true; };
    }
    async function load() {
      const all: Assignment[] = [];
      const pageSize = 1000;
      for (let offset = 0; ; offset += pageSize) {
        let q = supabase.from('assignments').select('*')
          .order('due_at', { nullsFirst: false }).order('id').range(offset, offset + pageSize - 1);
        if (courseId) q = q.eq('course_id', courseId);
        const { data, error: queryError } = await q;
        if (cancelled) return;
        if (queryError) {
          setError(queryError.message);
          const saved = beta.offline && !courseId ? readOffline<Assignment>(user?.id, 'assignments') : null;
          if (saved) { setRows(saved.rows); setFromCache(true); setLoadedFor(courseId); loadedForRef.current = courseId; }
          // Keep known assignments visible if a background refresh fails.
          if (newScope && !saved) {
            setRows([]);
            setLoadedFor(courseId);
            loadedForRef.current = courseId;
          }
          setLoading(false);
          return;
        }
        all.push(...((data ?? []) as Assignment[]));
        if (!data || data.length < pageSize) break;
      }
      if (!cancelled) {
        setRows(all);
        setFromCache(false);
        if (beta.offline && !courseId) writeOffline(user?.id, 'assignments', all);
        setLoadedFor(courseId);
        loadedForRef.current = courseId;
        setError(null);
        setLoading(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [courseId, tick, beta.offline, user?.id]);
  return {
    assignments: loadedFor === courseId ? rows : [],
    loading: loadedFor !== courseId || loading,
    error: loadedFor === courseId ? error : null,
    fromCache,
    savedAt: cached?.savedAt ?? null,
    reload,
  };
}

export function useActivity() {
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [marking, setMarking] = useState(false);
  const markingRef = useRef(false);
  const hasLoaded = useRef(false);
  const duplicateIds = useRef(new Map<string, string[]>());
  useEffect(() => {
    const reload = () => setTick((value) => value + 1);
    window.addEventListener('ga-sync-complete', reload);
    window.addEventListener('ga-activity-change', reload);
    return () => {
      window.removeEventListener('ga-sync-complete', reload);
      window.removeEventListener('ga-activity-change', reload);
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!hasLoaded.current) {
        setLoading(true);
        setError(null);
      }
      const now = Date.now();
      const cutoff = new Date(now - ANNOUNCEMENT_WEEK_MS).toISOString();
      const all: ActivityEvent[] = [];
      const pageSize = 500;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error: queryError } = await supabase.from('activity_events').select('*')
          .gte('created_at', cutoff).neq('type', 'ASSIGNMENT_REMOVED')
          .order('created_at', { ascending: false }).order('id', { ascending: false })
          .range(offset, offset + pageSize - 1);
        if (cancelled) return;
        if (queryError) {
          setError(queryError.message);
          setLoading(false);
          return;
        }
        all.push(...((data ?? []) as ActivityEvent[]));
        if (!data || data.length < pageSize) break;
      }
      const groups = groupActivity(all);
      duplicateIds.current = new Map(groups.map(({ event, ids }) => [event.id, ids]));
      setEvents(groups.map(({ event }) => event).filter((event) => visibleActivity(event, now)));
      hasLoaded.current = true;
      setError(null);
      setLoading(false);
    }
    void load();
    return () => { cancelled = true; };
  }, [tick]);

  async function markSeen(items: ActivityEvent[]) {
    if (markingRef.current || !items.length) return;
    markingRef.current = true;
    setMarking(true);
    setError(null);
    const ids = [...new Set(items.flatMap((item) => duplicateIds.current.get(item.id) ?? [item.id]))];
    try {
      await updateActivitySeen(ids, true);
      const hidden = new Set(items.map((item) => item.id));
      setEvents((current) => current.filter((item) => !hidden.has(item.id)));
      window.dispatchEvent(new Event('ga-activity-change'));
    } catch {
      setError('Could not mark activity as seen. Please try again.');
    } finally {
      markingRef.current = false;
      setMarking(false);
    }
  }

  return { events, loading, error, marking, markSeen, reload: () => setTick((value) => value + 1) };
}

export async function updateActivitySeen(ids: string[], seen: boolean) {
  for (let offset = 0; offset < ids.length; offset += 1000) {
    const { error } = await supabase.rpc('set_activity_seen', { p_event_ids: ids.slice(offset, offset + 1000), p_seen: seen });
    if (error) throw error;
  }
}
export function useLastSync() {
  const [run, setRun] = useState<SyncRun | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const reload = () => setTick((value) => value + 1);
    window.addEventListener('ga-sync-complete', reload);
    return () => window.removeEventListener('ga-sync-complete', reload);
  }, []);
  useEffect(() => {
    supabase.from('sync_runs').select('*')
      .eq('status', 'complete')
      .order('started_at', { ascending: false }).limit(1).maybeSingle()
      .then(({ data }) => setRun((data ?? null) as SyncRun | null));
  }, [tick]);
  return { run, reload: () => setTick((value) => value + 1) };
}
