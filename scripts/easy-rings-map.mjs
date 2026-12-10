import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const encode = (values, Type) => Buffer.from(new Type(values).buffer).toString('base64');
const mesh = (positions, indices) => ({ positions: encode(positions, Float32Array), indices: encode(indices, Uint32Array) });
const box = mesh(
  [-.5,-.5,-.5, .5,-.5,-.5, .5,.5,-.5, -.5,.5,-.5, -.5,-.5,.5, .5,-.5,.5, .5,.5,.5, -.5,.5,.5],
  [0,2,1,0,3,2, 4,5,6,4,6,7, 0,1,5,0,5,4, 1,2,6,1,6,5, 2,3,7,2,7,6, 3,0,4,3,4,7],
);

function ringMesh() {
  const vertices = [], triangles = [], segments = 64, sides = 8, tube = .045;
  for (let a = 0; a < segments; a++) for (let b = 0; b < sides; b++) {
    const u = a * Math.PI * 2 / segments, v = b * Math.PI * 2 / sides;
    vertices.push(tube * Math.sin(v), (1 + tube * Math.cos(v)) * Math.cos(u), (1 + tube * Math.cos(v)) * Math.sin(u));
    const i = a * sides + b, j = ((a + 1) % segments) * sides + b;
    const k = ((a + 1) % segments) * sides + (b + 1) % sides, l = a * sides + (b + 1) % sides;
    triangles.push(i,j,k, i,k,l);
  }
  return mesh(vertices, triangles);
}

function matrix(position, scale, yaw = 0) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [c*scale[0],s*scale[0],0,0, -s*scale[1],c*scale[1],0,0, 0,0,scale[2],0, ...position,1];
}

const glyphs = {
  C:['01111','11000','10000','10000','10000','11000','01111'],
  P:['11110','10001','10001','11110','10000','10000','10000'],
  S:['01111','10000','10000','01110','00001','00001','11110'],
  T:['11111','00100','00100','00100','00100','00100','00100'],
  A:['01110','10001','10001','11111','10001','10001','10001'],
  R:['11110','10001','10001','11110','10100','10010','10001'],
  F:['11111','10000','10000','11110','10000','10000','10000'],
  I:['11111','00100','00100','00100','00100','00100','11111'],
  N:['10001','11001','11001','10101','10011','10011','10001'],
  H:['10001','10001','10001','11111','10001','10001','10001'],
  '0':['01110','10001','10011','10101','11001','10001','01110'],
  '1':['00100','01100','00100','00100','00100','00100','01110'],
  '2':['01110','10001','00001','00010','00100','01000','11111'],
  '3':['11110','00001','00001','01110','00001','00001','11110'],
  '4':['00010','00110','01010','10010','11111','00010','00010'],
  '5':['11111','10000','10000','11110','00001','00001','11110'],
  '6':['01110','10000','10000','11110','10001','10001','01110'],
  '7':['11111','00001','00010','00100','01000','01000','01000'],
  '8':['01110','10001','10001','01110','10001','10001','01110'],
  '9':['01110','10001','10001','01111','00001','00001','01110'],
};
function labelMesh(text) {
  const p=[],indices=[],width=text.length*6-1;
  [...text].forEach((char,k)=> (glyphs[char]??[]).forEach((row,y)=>[...row].forEach((pixel,x)=>{
    if(pixel!=='1')return;
    const left=k*6+x-width/2, bottom=3.5-y, i=p.length/3;
    p.push(left,bottom,0, left+.85,bottom,0, left+.85,bottom+.85,0, left,bottom+.85,0);
    indices.push(i,i+1,i+2,i,i+2,i+3);
  })));
  return mesh(p,indices);
}
const lengths=[5600,6400,7000,7600,8200,8800,9400,10000,10600,11200,11800,12400,13000,13400,13800,14200,14600,15000,15400,16000];
const counts=[2,3,3,4,4,4,5,5,5,6,6,6,7,7,7,8,8,8,9,10];
const radii=[1350,1250,1200,1125,1050,1000,950,900,875,850,825,800,780,760,740,720,700,680,665,650];
const bends=[0,800,1500,2100,-2200,2200,-2500,2500,2700,-2800,2900,3100,-3100,3300,3400,-3500,3600,-3800,3900,4100];
const shifts=[0,900,2200,-1800,-2600,3100,3700,-4200,-3600,4600,5200,-5000,-5400,6000,5500,-5800,-6400,6600,6000,-6500];
const heights=[0,0,0,150,0,300,100,400,300,250,500,350,550,500,400,600,450,700,650,600,650];
const names=['Takeoff','First bend','Lift','Right sweep','Left sweep','S-turn','Climb and turn','Low sweep','Weave','Long arc','Rise and fall','Crosswind','Double bend','High line','Flow','Switchback','Lift and weave','Precision','Ice approach','Final run'];
const normalize=v=>{const n=Math.hypot(...v);return v.map(x=>x/n);};
function ringMatrix(position, radius, normal) {
  const [x,y,z]=normal, h=Math.hypot(x,y), lateral=[-y/h,x/h,0], up=[-z*x/h,-z*y/h,h];
  return [...normal.map(v=>v*radius),0,...lateral.map(v=>v*radius),0,...up.map(v=>v*radius),0,...position,1];
}
export function createEasyRingsMap() {
  const map = {
    version:1, name:'Easy Rings · 20 Levels', author:'Grade Analytics', ringsCourse:true, courseRevision:2,
    description:'A progressive speedrun: start with wide rings, build through climbs and S-turns, and finish with openings comparable to early Ice Rings. Pass every ring, then land on each numbered CP platform.',
    skyColor:0x122b40, killZ:-1000,
    meshes:[box,ringMesh()],
    materials:[
      {color:0x4a6577,roughness:.8},
      {color:0x68e9ce,emissive:0x164c42,roughness:.35},
      {color:0x71c8ff,emissive:0x173d65,roughness:.35},
      {color:0xc6b5ff,emissive:0x40335f,roughness:.35},
      {color:0xffd28c,emissive:0x614216,roughness:.35},
      {color:0xe9fcff,emissive:0x33545b,roughness:.4},
    ],instances:[],checkpoints:[],gates:[],levelNames:names,
  };
  const points=[[0,0,0]];
  for(let i=0;i<20;i++)points.push([points[i][0]+lengths[i],points[i][1]+shifts[i],heights[i+1]]);
  const paths=lengths.map((length,stage)=>{
    const a=points[stage],b=points[stage+1],yaw=Math.atan2(b[1]-a[1],b[0]-a[0]);
    return Array.from({length:counts[stage]},(_,j)=>{
      const t=(j+1)/(counts[stage]+1),offset=bends[stage]*Math.sin(Math.PI*t*(stage<5?1:2));
      const lift=stage<2?0:200+stage*45;
      return [a[0]+(b[0]-a[0])*t-Math.sin(yaw)*offset,a[1]+(b[1]-a[1])*t+Math.cos(yaw)*offset,a[2]+(b[2]-a[2])*t+1580+lift*Math.sin(Math.PI*t)+(stage<8?0:350*Math.sin(2*Math.PI*t))];
    });
  });
  const addBox=(p,size,material,collision=false,yaw=0)=>map.instances.push({mesh:0,material,matrix:matrix(p,size,yaw),collision});
  for(let i=0;i<=20;i++) {
    const p=points[i],target=i===20?p:paths[i][0],yaw=i===20?0:Math.atan2(target[1]-p[1],target[0]-p[0]);
    const color=i===20?4:1+Math.floor(i/5), half=i<5?1400:i<12?1250:1100;
    map.checkpoints.push({position:[p[0],p[1],p[2]+25],yaw,radius:Math.min(5000,half*Math.SQRT2+100),landingHalfSize:[half,half],killZ:p[2]-1000,name:i===0?'START':`CP ${i}`});
    addBox([p[0],p[1],p[2]-100],[half*2,half*2,200],0,true);
    addBox([p[0],p[1],p[2]+1],[half*1.65,half*1.65,2],color);
    for(const side of [-1,1]) {
      addBox([p[0]+side*(half-25),p[1],p[2]+8],[35,half*2-100,16],color);
      addBox([p[0],p[1]+side*(half-25),p[2]+8],[half*2-100,35,16],color);
    }
    const label=i===0?'START':i===20?'FINISH':`CP${String(i).padStart(2,'0')}`;
    const meshIndex=map.meshes.push(labelMesh(label))-1,scale=i<5?65:55;
    // Floor labels face approaching cars; the entire platform is the landing trigger.
    const incoming=i===0?yaw:Math.atan2(p[1]-paths[i-1].at(-1)[1],p[0]-paths[i-1].at(-1)[0]);
    map.instances.push({mesh:meshIndex,material:5,matrix:[Math.sin(incoming)*scale,-Math.cos(incoming)*scale,0,0,Math.cos(incoming)*scale,Math.sin(incoming)*scale,0,0,0,0,1,0,p[0],p[1],p[2]+5,1],collision:false});
    if(i<20) {
      const forward=[Math.cos(yaw),Math.sin(yaw)];
      addBox([p[0]+forward[0]*850,p[1]+forward[1]*850,p[2]+5],[450,65,4],5,false,yaw);
      for(const side of [-1,1])addBox([p[0]+forward[0]*1010-Math.sin(yaw)*side*90,p[1]+forward[1]*1010+Math.cos(yaw)*side*90,p[2]+5],[230,65,4],5,false,yaw-side*Math.PI/4);
    }
  }
  for(let stage=0;stage<20;stage++) {
    const route=[points[stage],...paths[stage],points[stage+1]];
    paths[stage].forEach((position,j)=>{
      const normal=normalize(route[j+2].map((v,k)=>v-route[j][k])),radius=radii[stage];
      // Match the visible opening. The collision rim handles the car's body size.
      map.gates.push({position,normal,radius:radius*.955,stage});
      map.instances.push({mesh:1,material:1+Math.floor(stage/5),matrix:ringMatrix(position,radius,normal),collision:true});
    });
  }
  return map;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const directory = new URL('../dist/car-soccer/assets/maps/', import.meta.url);
  mkdirSync(directory, {recursive:true});
  const map=createEasyRingsMap();
  writeFileSync(new URL('easy-rings.csmap.json', directory), JSON.stringify(map));
  console.log(`Easy Rings: ${map.checkpoints.length-1} levels, ${map.gates.length} rings.`);
}
