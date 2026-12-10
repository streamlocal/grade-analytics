import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

export function patchPersonalBoost(game) {
  // The personal setter uses this WASM build's CarState ABI. Fail the build on
  // any physics change instead of writing to an unverified memory address.
  const start = game.indexOf('function F(){return x(`', game.indexOf('async function mu('));
  const end = game.indexOf('`)}', start) + 3;
  if (start < 0 || createHash('sha256').update(game.slice(start, end)).digest('hex') !==
      'b37111f059d3c891f6ea50fd43ef588f27bb4f8f08fff49326a97bd9840366a6') {
    throw new Error('Personal boost needs review for the updated physics build.');
  }
  function replace(before, after) {
    if (game.split(before).length !== 2) throw new Error(`Personal boost integration changed: ${before.slice(0, 80)}`);
    game = game.replace(before, after);
  }

  replace('function Cu(n){', 'function Cu(n){if(n&&n.type==="personal-boost"&&validPersonalBoostMode(n.mode))return{type:"personal-boost",mode:n.mode};');
  replace('class ap{constructor(t,e,s=new Xc(t.state.length),r="game-car"){',
    'class ap{constructor(t,e,s=new Xc(t.state.length),r="game-car"){this.gaPersonalBoostModes=Array(14).fill("normal");');
  replace('command(t,e){if(!this.peer.host){', 'command(t,e){if(applyPersonalBoostCommand(this,t,e))return;if(!this.peer.host){');
  replace('onReady=i=>{this.profileTimes[i]', 'onReady=i=>{if(e.host)this.gaPersonalBoostModes[i]="normal";this.profileTimes[i]');
  replace('car:this.visuals[this.slot]}),this.onState()},e.onPeerLeft=',
    'car:this.visuals[this.slot]}),!e.host&&e.control({type:"personal-boost",mode:this.gaPersonalBoostModes[this.slot]}),this.onState()},e.onPeerLeft=');
  replace('e.onPeerLeft=(i,a)=>{if(this.members', 'e.onPeerLeft=(i,a)=>{this.gaPersonalBoostModes[a]="normal";if(this.members');

  // Six unused fields in the existing snapshot header carry per-car policies.
  // The host sends them with the same authoritative snapshots as the fuel.
  replace('o.set(i,Dn),o.buffer}', 'a.carSeats?.forEach((seat,car)=>o[170+car]=PERSONAL_BOOST_MODES.indexOf(a.personalBoostModes?.[seat]??"normal")),o.set(i,Dn),o.buffer}');
  replace('!n.subarray(164,170).every', '!n.subarray(170,170+t).every(r=>[0,1,2].includes(r))||!n.subarray(164,170).every');
  replace('carSeats:e,carTeams:s,carVisuals:', 'personalBoostModes:Array.from(n.subarray(170,170+t),r=>PERSONAL_BOOST_MODES[r]),carSeats:e,carTeams:s,carVisuals:');
  replace('this.carSeats=s.meta.carSeats,this.carTeams=s.meta.carTeams',
    'this.carSeats=s.meta.carSeats,this.carSeats.forEach((seat,car)=>this.gaPersonalBoostModes[seat]=s.meta.personalBoostModes[car]),this.carTeams=s.meta.carTeams');
  replace('teamSize:this.teamSize,bots:this.bots}),e)', 'teamSize:this.teamSize,bots:this.bots,personalBoostModes:this.gaPersonalBoostModes}),e)');

  replace('let u=!1,p=!1,d=null;', 'let u=!1,p=!1,d=null,gaPersonalBoostMode="normal";o.gaPersonalBoostForCar=car=>d?(d.gaPersonalBoostModes[d.carSeats[car]]??"normal"):car===c?gaPersonalBoostMode:"normal";');
  replace('attach(E,K){d=new ap(o,E,m,r),J.onSkip=', 'attach(E,K){d=new ap(o,E,m,r),setLocalPersonalBoostMode(d,gaPersonalBoostMode),J.onSkip=');
  replace('sa.update(h.currState[to+U.BOOST],h.currState[to+U.IS_BOOSTING]===1,S!==null||F.state.mode==="freeplay"&&wt.boostOption==="unlimited")',
    'sa.update(h.currState[to+U.BOOST],h.currState[to+U.IS_BOOSTING]===1,o.gaPersonalBoostForCar(c)==="unlimited"||o.gaPersonalBoostForCar(c)==="normal"&&(S!==null||F.state.mode==="freeplay"&&wt.boostOption==="unlimited"))');
  replace('unlimitedBoost:!!S||F.state.mode==="freeplay"&&wt.boostOption==="unlimited",pads:',
    'unlimitedBoost:o.gaPersonalBoostForCar(c)==="unlimited"||o.gaPersonalBoostForCar(c)==="normal"&&(!!S||F.state.mode==="freeplay"&&wt.boostOption==="unlimited"),pads:');
  replace('}}),he.openInvite()}Ag().catch', `}}),installPersonalBoostMenu({
    getMode:()=>gaPersonalBoostMode,
    setMode:mode=>{gaPersonalBoostMode=mode;if(d)setLocalPersonalBoostMode(d,mode)},
    onOpen:open=>_e("personal-boost",open),
    canOpen:()=>!mt.captureActive&&!lt.captureActive
  }),he.openInvite()}Ag().catch`);

  game += '\n' + readFileSync(new URL('./personal-boost.mjs', import.meta.url), 'utf8').replace(/^export /gm, '');
  game += '\ninstallPersonalBoostPhysics(ku,P,U);\n';
  return game;
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  const path = new URL('../dist/car-soccer/assets/main-Ds67--rX.js', import.meta.url);
  writeFileSync(path, patchPersonalBoost(readFileSync(path, 'utf8')));
  const css = new URL('../dist/car-soccer/assets/main-BYqUVBMP.css', import.meta.url);
  writeFileSync(css, readFileSync(css, 'utf8') + `
    .ga-personal-boost{width:min(360px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;margin:auto;padding:24px;border:1px solid #52657e;border-radius:16px;background:#101c2d;color:#f1f5ff;font:16px/1.5 system-ui;box-shadow:0 20px 80px #0009}
    .ga-personal-boost::backdrop{background:#0009}.ga-personal-boost h2{margin:0;font-size:24px}.ga-personal-boost p{margin:8px 0 20px;color:#b9c6d9}
    .ga-personal-boost-options{display:grid;gap:10px}.ga-personal-boost button{width:100%;padding:12px;border:1px solid #52657e;border-radius:8px;background:#21354f;color:inherit;font:inherit;cursor:pointer}
    .ga-personal-boost button:hover,.ga-personal-boost button:focus-visible{background:#304c6f;outline:2px solid #92c5ff;outline-offset:2px}.ga-personal-boost button[aria-pressed=true]{border-color:#87d9ca;background:#244c50}.ga-personal-boost-close{margin-top:16px}
  `);
  const html = new URL('../dist/car-soccer/index.html', import.meta.url);
  writeFileSync(html, readFileSync(html, 'utf8').replace('./assets/main-Ds67--rX.js"', './assets/main-Ds67--rX.js?v=personal-boost-1"').replace('./assets/main-BYqUVBMP.css"', './assets/main-BYqUVBMP.css?v=personal-boost-1"'));
}
