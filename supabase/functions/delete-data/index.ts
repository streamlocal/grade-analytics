// delete-data: remove ALL of the user's rows + stored credential.
import { adminClient, requireUser, json } from '../_shared/auth.ts';
import { preflight } from '../_shared/cors.ts';

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  let user;
  try {
    ({ user } = await requireUser(req));
  } catch (e) {
    return e as Response;
  }
  const a = adminClient();
  const { error: resetError } = await a.rpc('reset_grade_account_settings', { p_user_id: user.id });
  if (resetError) return json({ error: 'Could not reset distribution history and account settings.' }, 500);
  // Order matters (children first).
  await a.from('activity_events').delete().eq('user_id', user.id);
  await a.from('assignment_snapshots').delete().eq('user_id', user.id);
  await a.from('assignments').delete().eq('user_id', user.id);
  await a.from('course_snapshots').delete().eq('user_id', user.id);
  await a.from('courses').delete().eq('user_id', user.id);
  await a.from('sync_runs').delete().eq('user_id', user.id);
  await a.from('lms_credentials').delete().eq('user_id', user.id);
  return json({ ok: true });
});
