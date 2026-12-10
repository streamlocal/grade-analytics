import { createDownloadHandler } from './downloads.js';
const handle = createDownloadHandler({ url: __SUPABASE_URL__, anon: __SUPABASE_ANON_KEY__ });
export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname.startsWith('/api/downloads')) return handle(request, env, ctx);
    return env.ASSETS.fetch(request);
  },
};
