import { readFileSync } from 'node:fs';

// Load the exact WASM physics shipped with the game without its rendering/UI.
export async function loadShippedCarPhysics({ personalBoost = false } = {}) {
  const sourceUrl = new URL('../public/car-soccer/assets/main-Ds67--rX.js', import.meta.url);
  const source = readFileSync(sourceUrl,'utf8');
  const start = source.indexOf('async function mu(');
  const controls = source.indexOf('const $i=',start);
  const end = source.indexOf('const Je=',controls);
  if(start<0 || controls<start || end<controls) throw new Error('Shipped physics bootstrap changed.');
  const bootstrap = source.slice(start,controls)
    .replace('await TA(()=>import("./__vite-browser-external-BIHI7g3E.js"),[])','await import("node:module")')
    .replaceAll('import.meta.url',JSON.stringify(sourceUrl.href));
  const base = new URL('../public/car-soccer/',import.meta.url).href;
  const boost = personalBoost ? readFileSync(new URL('./personal-boost.mjs',import.meta.url),'utf8').replace(/^export /gm,'')+'\ninstallPersonalBoostPhysics(ku,P,U);' : '';
  const module = `import {readFile} from 'node:fs/promises';
const A=(o,k,v)=>o[k]=v;
const fetch=async url=>new Response(await readFile(new URL(url,${JSON.stringify(base)})));
${bootstrap}
${source.slice(controls,end)}
${boost}
export {ku as Physics,P,U};`;
  return import('data:text/javascript;base64,'+Buffer.from(module).toString('base64'));
}
