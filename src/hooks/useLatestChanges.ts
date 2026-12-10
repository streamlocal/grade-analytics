import { useEffect, useState } from 'react';
import { supabase } from '../services/supabaseClient';
import type { ActivityEvent, SyncRun } from '../models/types';

export function useLatestChanges(enabled: boolean) {
  const [state, setState] = useState<{ events: ActivityEvent[]; run: SyncRun | null; error: string }>({
    events: [], run: null, error: '',
  });
  useEffect(() => {
    if (!enabled) return;
    let request = 0;
    async function load() {
      const current = ++request;
      const latest = await supabase.from('sync_runs').select('*').eq('status', 'complete').order('started_at', { ascending: false }).limit(1).maybeSingle();
      if (current !== request) return;
      if (latest.error || !latest.data) {
        setState({ events: [], run: null, error: latest.error ? 'The latest sync details could not be loaded.' : '' });
        return;
      }
      const row = latest.data as SyncRun;
      const query = await supabase.from('activity_events').select('*')
        .gte('created_at', row.started_at)
        .lte('created_at', row.finished_at ?? new Date().toISOString())
        .in('type', ['ASSIGNMENT_GRADED', 'ASSIGNMENT_SCORE_CHANGED', 'DUE_DATE_CHANGED'])
        .order('created_at', { ascending: false }).limit(300);
      if (current !== request) return;
      if (query.error) setState({ events: [], run: null, error: 'Changes from the latest sync could not be loaded.' });
      else setState({ events: (query.data ?? []) as ActivityEvent[], run: row, error: '' });
    }
    void load();
    window.addEventListener('ga-sync-complete', load);
    return () => { request += 1; window.removeEventListener('ga-sync-complete', load); };
  }, [enabled]);
  return state;
}
