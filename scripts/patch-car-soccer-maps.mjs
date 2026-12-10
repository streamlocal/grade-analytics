import { readFileSync, writeFileSync } from 'node:fs';

const path = new URL('../dist/car-soccer/assets/main-Ds67--rX.js', import.meta.url);
let game = readFileSync(path, 'utf8');
const before = 'const Jn=[{id:"ice-rings"';
const after = 'const Jn=[{id:"easy-rings",name:"Easy Rings · 20 Levels",author:"Grade Analytics",authorUrl:"../#/settings",category:"Rings",description:"A progressive speedrun: wide opening levels, then climbs, S-turns and early Ice Rings-sized openings. Pass every ring, then land on the numbered CP platform. Timer starts when you move; personal best stays on this device.",preview:"./assets/maps/easy-rings.svg",previewAlt:"A winding aerial route with numbered checkpoint platforms in Easy Rings",load:async n=>{const t=await fetch("./assets/maps/easy-rings.csmap.json?v=2",{signal:n});if(!t.ok)throw new Error("Easy Rings could not be loaded. Please try again.");return t.json()}},{id:"ice-rings"';
const first=game.indexOf(before);
if(first<0 || game.indexOf(before,first+before.length)>=0) throw new Error('Car Soccer map catalog changed; review the Easy Rings integration.');
game=game.slice(0,first)+after+game.slice(first+before.length);
const courseBefore='S=new Ul(it.pack.data,o.getCarHitbox(),o.ballRadius)';
if(game.split(courseBefore).length!==2)throw new Error('Car Soccer course setup changed; review Easy Rings checkpoint integration.');
game=game.replace(courseBefore,'S=new (it.pack.data.ringsCourse?GaRingsRun:Ul)(it.pack.data,o.getCarHitbox(),o.ballRadius)');
game+='\n'+readFileSync(new URL('./easy-rings-run.mjs',import.meta.url),'utf8').replace(/^export /gm,'');
game+=`
const GaRingsRun=createRingsRunClass(Ul);
const gaOriginalCourseHud=rd.prototype.update;
rd.prototype.update=function(run){
  if(!run.map.ringsCourse){if(this.gaDetails)this.gaDetails.hidden=true;this.element.classList.remove('ga-rings-hud');return gaOriginalCourseHud.call(this,run);}
  this.element.classList.add('ga-rings-hud');
  if(!this.gaDetails){this.gaDetails=document.createElement('div');this.gaDetails.className='ga-course-details';this.gaDetails.innerHTML='<div class="ga-course-checkpoint"></div><div class="ga-course-instruction"></div><div class="ga-course-best"></div>';this.element.insertBefore(this.gaDetails,this.progress);}
  this.gaDetails.hidden=false;
  const state=describeRingsRun(run);
  this.updateReadout(run.map.name,state.level,Math.floor(run.ticks/120),run.falls,run.stage,20,run.complete);
  this.time.textContent=state.time;
  this.time.setAttribute('aria-label','Run time '+state.time);
  this.gaDetails.querySelector('.ga-course-checkpoint').textContent=state.checkpoint;
  this.gaDetails.querySelector('.ga-course-instruction').textContent=state.instruction;
  this.gaDetails.querySelector('.ga-course-best').textContent=state.best;
  this.progress.setAttribute('aria-label','Checkpoints saved');
  this.progress.setAttribute('aria-valuetext',run.stage+' of 20 checkpoints saved');
};
`;
writeFileSync(path,game);
const css=new URL('../dist/car-soccer/assets/main-BYqUVBMP.css',import.meta.url);
writeFileSync(css,readFileSync(css,'utf8')+`\n.ga-rings-hud .course-hud__heading{display:block}.ga-rings-hud .course-hud__name,.ga-rings-hud .course-hud__stage{display:block}.ga-rings-hud .course-hud__stage{margin-top:4px;font-size:11px;white-space:normal}.ga-course-details{padding:7px 0;font-size:10px;line-height:1.55}.ga-course-checkpoint{color:#68e9ce;font-weight:700}.ga-course-instruction{color:var(--graphite)}.ga-course-best{color:var(--graphite-2)}\n`);
