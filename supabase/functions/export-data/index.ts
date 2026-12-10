// export-data: return the user's own rows as JSON for download.
import { adminClient, requireUser, json } from '../_shared/auth.ts';
import { preflight } from '../_shared/cors.ts';

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  let user;
  try {
    ({ user } = await requireUser(req));
  } catch (e) {
    return e as Response;
  }
  const a = adminClient();
  const tables = ['courses', 'course_snapshots', 'assignments', 'assignment_snapshots', 'sync_runs', 'activity_events', 'user_settings'] as const;
  const out: Record<string, unknown> = { exported_at: new Date().toISOString() };
  for (const t of tables) {
    const { data } = await a.from(t).select('*').eq(t === 'user_settings' ? 'user_id' : 'user_id', user.id);
    out[t] = data ?? [];
  }
  const history: unknown[] = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await a.from('distribution_history').select('*').eq('user_id', user.id)
      .order('observed_at').order('course_id').order('period').range(offset, offset + pageSize - 1);
    if (error) return json({ error: 'Could not export distribution history.' }, 500);
    history.push(...data);
    if (data.length < pageSize) break;
  }
  out['distribution_history'] = history;
  const { data: cred } = await a.from('lms_credentials').select('provider,base_url,token_last4,last_verified').eq('user_id', user.id).maybeSingle();
  out['connection'] = cred ?? null; // masked metadata only
  return json(out);
});
