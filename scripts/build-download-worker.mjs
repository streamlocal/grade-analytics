import { build } from 'esbuild';
import { loadEnv } from 'vite';
import { mkdir, readdir, rename, cp, writeFile } from 'node:fs/promises';
// GitHub Pages serves the Vite files directly at the repository base path.
if (process.env.VITE_BASE && process.env.VITE_BASE !== '/') process.exit(0);

const env = loadEnv('production', process.cwd(), 'VITE_');
const url = process.env.VITE_SUPABASE_URL || env.VITE_SUPABASE_URL;
const anon = process.env.VITE_SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY;
if (!url || !anon) throw new Error('Public Supabase build configuration is required.');
const entries = await readdir('dist');
await mkdir('dist/client', { recursive: true });
for (const entry of entries) await rename(`dist/${entry}`, `dist/client/${entry}`);
await build({ entryPoints: ['worker/index.js'], outfile: 'dist/server/index.js', bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
  define: { __SUPABASE_URL__: JSON.stringify(url), __SUPABASE_ANON_KEY__: JSON.stringify(anon) } });
await mkdir('dist/.openai', { recursive: true });
await cp('.openai/hosting.json', 'dist/.openai/hosting.json');
await cp('drizzle', 'dist/.openai/drizzle', { recursive: true });
await writeFile('dist/server/wrangler.json', JSON.stringify({
  name: 'grade-analytics-downloads', main: 'index.js', compatibility_date: '2026-05-15',
  assets: { directory: '../client', binding: 'ASSETS', run_worker_first: ['/api/downloads*'] },
  d1_databases: [{ binding: 'DB', database_name: 'site-creator-d1', database_id: '00000000-0000-4000-8000-000000000000' }],
  r2_buckets: [{ binding: 'BUCKET', bucket_name: 'site-creator-r2' }],
}, null, 2));
