import { decryptCredential, json, requireUser } from '../_shared/auth.ts';
import { preflight } from '../_shared/cors.ts';
import { distributionBatchSize, fetchCanvasDistribution } from '../_shared/providers/canvas-distributions.ts';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

Deno.serve(async (request) => {
  const pre = preflight(request);
  if (pre) return pre;
  if (request.method !== 'POST') return json({ error: 'POST only' }, 405);
  let auth: Awaited<ReturnType<typeof requireUser>>;
  try {
    auth = await requireUser(request);
  } catch (error) {
    if (error instanceof Response) return error;
    return json({ error: 'Could not verify this session.' }, 500);
  }

  const body = await request.json().catch(() => null);
  const ids: unknown = body?.course_ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > distributionBatchSize ||
      !ids.every((id): id is string => typeof id === 'string' && uuid.test(id))) {
    return json({ error: 'Select up to four valid courses.' }, 400);
  }
  const uniqueIds = [...new Set(ids as string[])];
  try {
    const { admin, user } = auth;
    const { data, error } = await admin.from('courses').select('id,lms_course_id')
      .eq('user_id', user.id).in('id', uniqueIds);
    if (error) return json({ error: 'Could not load your courses.' }, 502);
    const owned = new Map((data ?? []).map((course) => [String(course.id), String(course.lms_course_id)]));
    if (!owned.size) return json({ error: 'No matching courses found.' }, 404);
    const { cred, token } = await decryptCredential(admin, user.id);
    if (cred.provider !== 'canvas') return json({ error: 'Score details are available for Canvas connections.' }, 400);
    const courses = await Promise.all(uniqueIds.map(async (id) => {
      const lmsId = owned.get(id);
      if (!lmsId) return { id, error: 'Course not found.' };
      try {
        return { id, data: await fetchCanvasDistribution(cred.base_url, token, id, lmsId) };
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        return { id, error: /^(Canvas |This |Invalid or expired Canvas)/.test(message) ? message : 'Could not load score details from Canvas.' };
      }
    }));
    const response = json({ courses });
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  } catch (error) {
    const disconnected = error instanceof Error && error.message === 'No LMS credential saved.';
    return json({ error: disconnected ? error.message : 'Could not load the saved Canvas connection.' }, disconnected ? 400 : 502);
  }
});
