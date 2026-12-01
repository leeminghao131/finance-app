import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {initialPlanetOrientation,dragPlanet,spinPlanet,planetInverseMatrix,buildPlanetTextureRows,createPlanetProjection,renderPlanetPixels} from "../src/financePlanetMath.js";
import {mountPlanetAnimation,PLANET_RESOLUTION} from "../src/financePlanetAnimation.js";
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`);
test("quaternion supports rotation beyond poles, local spin preserves orientation and norm",()=>{
  let q=initialPlanetOrientation();
  const before=q.slice();
  for(let i=0;i<400;i++)q=dragPlanet(q,13,24);
  near(Math.hypot(...q),1);
  assert.notDeepEqual(q,before);
  const after=spinPlanet(q,42);
  near(Math.hypot(...after),1);assert.notDeepEqual(after,q);
  const m=planetInverseMatrix(after);
  for(let i=0;i<3;i++)for(let j=0;j<3;j++){
    let dot=0;for(let k=0;k<3;k++)dot+=m[i*3+k]*m[j*3+k];
    near(dot,i===j?1:0);
  }
  assert.deepEqual(dragPlanet(q,0,0),q);
});
test("actual sphere projection changes surface pixels with 3D rotation, keeps silhouette",()=>{
  const w=64,h=32,n=48,texture=new Uint8ClampedArray(w*h*3);
  buildPlanetTextureRows(texture,w,h,0,h);
  const points=createPlanetProjection(n);
  const a=new Uint8ClampedArray(n*n*4),b=new Uint8ClampedArray(n*n*4),q=initialPlanetOrientation();
  renderPlanetPixels(a,points,texture,w,h,q);
  renderPlanetPixels(b,points,texture,w,h,dragPlanet(q,55,93));
  assert.notDeepEqual(a,b);
  assert.equal(a[3],0);
  assert.equal(a[(24*n+24)*4+3],255);
  for(let i=3;i<a.length;i+=4)assert.equal(a[i],b[i]);
});
function harness({reduced=false,fail=false,slow=false}={}){
  const events=()=>{const m=new Map();return {m,addEventListener(k,fn){m.set(k,fn)},removeEventListener(k){m.delete(k)},emit(k,e={}){m.get(k)?.(e)}};};
  const doc={...events(),hidden:false},motion={...events(),matches:reduced};
  const canvas={...events(),captured:null,width:0,height:0};
  const tasks=new Map();let next=0,now=0,paints=0,cost=0,latest=null;
  const win={performance:{now:()=>now+cost},matchMedia:()=>motion,
    requestAnimationFrame(fn){tasks.set(++next,fn);return next},
    cancelAnimationFrame(id){tasks.delete(id)}};
  canvas.getContext=()=>fail?null:{createImageData(w,h){return {data:new Uint8ClampedArray(w*h*4)}},putImageData(im){paints++;latest=im.data.slice();if(slow)cost+=20}};
  canvas.setPointerCapture=id=>{canvas.captured=id};
  canvas.hasPointerCapture=id=>canvas.captured===id;
  canvas.releasePointerCapture=()=>{canvas.captured=null};
  return {win,doc,motion,canvas,tasks,paints:()=>paints,latest:()=>latest,
    tick(){now+=50;const a=[...tasks.values()];tasks.clear();a.forEach(fn=>fn(now));},
    event:(id,x=0,y=0)=>({pointerId:id,isPrimary:true,button:0,clientX:x,clientY:y,preventDefault(){}})};
}
test("renderer paints progressively, supports drag/release, hides and fully disposes",()=>{
  const h=harness(),states=[],c=mountPlanetAnimation(h.canvas,{window:h.win,document:h.doc,onReady:v=>states.push(v)});
  assert.ok(c);assert.equal(h.paints(),0);
  for(let i=0;i<20;i++)h.tick();
  assert.deepEqual(states,[true]);assert.equal(h.canvas.width,PLANET_RESOLUTION);
  const before=h.latest();h.canvas.emit("pointerdown",h.event(1));
  h.canvas.emit("pointermove",h.event(2,90,90));h.tick();assert.deepEqual(h.latest(),before);
  h.canvas.emit("pointermove",h.event(1,35,75));h.tick();assert.notDeepEqual(h.latest(),before);
  const dragged=h.latest();h.canvas.emit("pointerup",h.event(1));assert.equal(h.canvas.captured,null);
  h.tick();h.tick();assert.notDeepEqual(h.latest(),dragged);
  h.doc.hidden=true;h.doc.emit("visibilitychange");assert.equal(h.tasks.size,0);
  h.doc.hidden=false;h.doc.emit("visibilitychange");assert.equal(h.tasks.size,1);
  const hiddenFrame=h.latest();h.tick();h.tick();assert.notDeepEqual(h.latest(),hiddenFrame);
  c.setPaused(true);assert.equal(h.tasks.size,0);
  const pausedFrame=h.latest();c.setPaused(false);h.tick();h.tick();assert.notDeepEqual(h.latest(),pausedFrame);
  c.dispose();assert.equal(h.tasks.size,0);assert.equal(h.canvas.m.size,0);assert.equal(h.doc.m.size,0);assert.equal(h.motion.m.size,0);
  const count=h.paints();h.tick();assert.equal(h.paints(),count);
});
test("reduced motion and verification failure stop auto-spin, preserve manual rotation",()=>{
  const h=harness({reduced:true});const c=mountPlanetAnimation(h.canvas,{window:h.win,document:h.doc});
  for(let i=0;i<20;i++)h.tick();
  assert.equal(h.tasks.size,0);const before=h.latest();
  h.canvas.emit("keydown",{key:"ArrowUp",preventDefault(){}});h.tick();assert.notDeepEqual(h.latest(),before);assert.equal(h.tasks.size,0);
  h.motion.matches=false;h.motion.emit("change");assert.equal(h.tasks.size,1);
  c.setPaused(true);assert.equal(h.tasks.size,0);c.dispose();
});
test("unavailable context and repeatedly slow frames fall back safely",()=>{
  const missing=harness({fail:true});
  assert.equal(mountPlanetAnimation(missing.canvas,{window:missing.win,document:missing.doc}),null);
  assert.equal(missing.tasks.size,0);
  const h=harness({slow:true}),states=[];
  mountPlanetAnimation(h.canvas,{window:h.win,document:h.doc,onReady:v=>states.push(v)});
  for(let i=0;i<30;i++)h.tick();
  assert.deepEqual(states,[true,false]);assert.equal(h.tasks.size,0);assert.equal(h.canvas.m.size,0);
});
test("visual code stays isolated, original SVG remains, overlay cannot swallow pointer events",()=>{
  const read=name=>readFileSync(new URL("../src/"+name,import.meta.url),"utf8");
  const screen=read("FinanceCosmicLoadingScreen.jsx"),css=read("financeCosmicLoadingScreen.css");
  assert.match(screen,/<FinanceInteractivePlanet paused=\{paused\} zh=\{zh\}>/);
  assert.match(screen,/mh-planet-map/);
  assert.match(css,/\.mh-planet-orbits,\.mh-planet-atmosphere[^\n]+pointer-events:none/);
  for(const f of ["FinanceInteractivePlanet.jsx","financePlanetMath.js","financePlanetAnimation.js"])
    assert.doesNotMatch(read(f),/supabase|localStorage|indexedDB|fetch\(|loadCloudData|addRecord|updateRecord|deleteRecord/);
});
