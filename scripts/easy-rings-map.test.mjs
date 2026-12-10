import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createEasyRingsMap } from './easy-rings-map.mjs';
import { createRingsRunClass, describeRingsRun, formatRunTime } from './easy-rings-run.mjs';
import { loadShippedCarPhysics } from './shipped-car-physics.mjs';
import { test } from 'vitest';

const bundle=readFileSync(new URL('../public/car-soccer/assets/main-Ds67--rX.js',import.meta.url),'utf8');
function slice(start,end) {
  const a=bundle.indexOf(start),b=bundle.indexOf(end,a);
  assert.ok(a>=0 && b>a, `Game engine section ${start} must exist`);
  return bundle.slice(a,b);
}
const code=[
  'const A=(o,k,v)=>o[k]=v, ad=[1,0,0,0,1,0,0,0,1], n6={size:[0,0,0],offset:[0,0,0]}, js={ball:{radius:93}};',
  slice('function st(n,t)','function nd(n)'),slice('class Ad{','const un='),slice('class A6{','class o6{'),
  '({validate:id,Course:Ul})',
].join('\n');
const {validate,Course}=runInNewContext(code,{atob,Float32Array,Uint32Array,DataView,Uint8Array});
const RingsRun=createRingsRunClass(Course);
const map=createEasyRingsMap();
const decode=(text,Type)=>{const b=Buffer.from(text,'base64');return new Type(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength));};

test('20 levels ramp toward Ice Rings-sized openings and require real turns',()=>{
  validate(map);
  assert.equal(map.checkpoints.length-1,20);
  assert.ok(Buffer.byteLength(JSON.stringify(map))<4*1024*1024);
  assert.ok(map.gates.at(-1).radius<700);
  assert.ok(map.gates[0].radius>map.gates.at(-1).radius*1.8);
  for(let stage=2;stage<20;stage++) {
    const a=map.checkpoints[stage].position,b=map.checkpoints[stage+1].position;
    const straight=b.map((v,i)=>v-a[i]);
    let missed=0;
    for(const gate of map.gates.filter(g=>g.stage===stage)) {
      // Allow any vertical flight profile; this checks turning specifically.
      const t=(gate.normal[0]*(gate.position[0]-a[0])+gate.normal[1]*(gate.position[1]-a[1]))/(gate.normal[0]*straight[0]+gate.normal[1]*straight[1]);
      const distance=Math.hypot(a[0]+t*straight[0]-gate.position[0],a[1]+t*straight[1]-gate.position[1]);
      if(distance>gate.radius)missed++;
    }
    assert.ok(missed>0,`Level ${stage+1} cannot be cleared by a straight flight`);
  }
});

test('visible opening counts edge passes; misses and reverse passes cannot unlock checkpoints',()=>{
  const run=new RingsRun(map),first=map.gates[0];
  const move=(offset,edge=0)=>first.position.map((v,i)=>v+first.normal[i]*offset+(i===1?edge:0));
  run.tick(move(-20,first.radius-15),false);
  run.tick(move(20,first.radius-15),false);
  assert.equal(run.gateIndex,1,'A visible near-rim pass must count');
  assert.match(describeRingsRun(run).instruction,/Rings 1 \/ 2/);
  run.resetPosition();
  run.tick(move(-20,first.radius+150),false);run.tick(move(20,first.radius+150),false);
  assert.equal(run.gateIndex,0);
  run.resetPosition();run.tick(move(20),false);run.tick(move(-20),false);
  assert.equal(run.gateIndex,0);
  run.resetPosition();
  assert.equal(run.tick(map.checkpoints[1].position,true),null);
  assert.equal(run.stage,0);
});

test('actual WASM landings save all 20 checkpoints, including corners, and respawn at each saved platform',async()=>{
  const {Physics,P,U}=await loadShippedCarPhysics();
  const sim=new Physics();await sim.init();sim.createCustomArena();
  const meshes=map.meshes.map(m=>sim.addCustomMesh(decode(m.positions,Float32Array),decode(m.indices,Uint32Array)));
  for(const instance of map.instances)if(instance.collision)sim.addCustomInstance(meshes[instance.mesh],instance.matrix);
  sim.addCar(0);sim.setUnlimitedBoost(true);
  const run=new RingsRun(map,sim.getCarHitbox(),sim.ballRadius);
  const tick=()=>run.tick(Array.from(sim.state.subarray(P.CARS,P.CARS+3)),sim.state[P.CARS+U.ON_GROUND]===1,sim.state.subarray(P.CARS+U.FWD,P.CARS+U.VEL));
  sim.spawnCustomCar(map.checkpoints[0].position,map.checkpoints[0].yaw);
  for(let i=0;i<120;i++){sim.step(1);tick();}
  assert.equal(run.ticks,0,'Timer waits while the car rests at the start');
  for(let stage=0;stage<20;stage++) {
    const gates=map.gates.filter(g=>g.stage===stage);
    for(const gate of gates) {
      for(const side of [-1,1]) {
        sim.spawnCustomCar(gate.position.map((v,i)=>v+side*gate.normal[i]*30),Math.atan2(gate.normal[1],gate.normal[0]));
        sim.step(1);tick();
      }
    }
    assert.match(describeRingsRun(run).instruction,new RegExp(`Land on CP ${stage+1}`));
    const cp=map.checkpoints[stage+1],corner=stage%2===0;
    sim.spawnCustomCar([cp.position[0]+(corner?cp.landingHalfSize[0]-120:0),cp.position[1]+(corner?cp.landingHalfSize[1]-120:0),cp.position[2]+250],cp.yaw);
    let landed=false;
    for(let i=0;i<180;i++){sim.step(1);const result=tick();if(result==='checkpoint'||result==='complete'){landed=true;break;}}
    assert.equal(landed,true,`Actual landing on CP ${stage+1} must register`);
    assert.equal(run.stage,stage+1);
    assert.match(describeRingsRun(run).checkpoint,new RegExp(`CP ${stage+1} / 20`));
    if(stage<19) {
      sim.spawnCustomCar([cp.position[0],cp.position[1],cp.killZ-30],cp.yaw);sim.step(1);
      assert.equal(tick(),'respawn');
      const saved=map.checkpoints[run.stage];
      sim.spawnCustomCar(saved.position,saved.yaw);sim.step(120);
      assert.ok(Math.hypot(sim.state[P.CARS]-cp.position[0],sim.state[P.CARS+1]-cp.position[1])<5,'Respawn uses the saved CP');
      assert.equal(run.stage,stage+1);
    }
  }
  assert.equal(run.complete,true);
  const finish=run.ticks;assert.equal(tick(),null);assert.equal(run.ticks,finish);
  assert.equal(run.bestTicks,finish);
  assert.equal(formatRunTime(123),'0:01.02');
},20000);
