import {initialPlanetOrientation,dragPlanet,spinPlanet,buildPlanetTextureRows,createPlanetProjection,renderPlanetPixels} from "./financePlanetMath.js";

// Independent renderer lifecycle. Uses a bounded-resolution Canvas 2D
// surface; the original CSS/SVG sphere remains visible until first paint.
export const PLANET_RESOLUTION=160;
export const PLANET_FRAME_MS=1000/24;
const TEXTURE_W=256,TEXTURE_H=128;
const TEXTURE_ROWS_PER_STEP=8;
const SLOW_FRAME_MS=12,SLOW_FRAME_LIMIT=4;
export function mountPlanetAnimation(canvas,{window:win,document:doc,onReady=()=>{},paused=false}){
  let ctx;
  try{ctx=canvas.getContext("2d",{alpha:true});}catch{return null;}
  if(!ctx||typeof win.requestAnimationFrame!=="function")return null;
  let disposed=false,raf=null,textureRow=0,ready=false,dirty=true,slow=0,lastPaint=null;
  let pointer=null,lastX=0,lastY=0,orientation=initialPlanetOrientation();
  let points=null,image=null,texture=null;
  const motion=win.matchMedia?.("(prefers-reduced-motion: reduce)");
  const automatic=()=>!paused&&!motion?.matches&&pointer===null;
  const schedule=()=>{
    if(disposed||raf!==null||doc.hidden)return;
    if(textureRow<TEXTURE_H||dirty||automatic())raf=win.requestAnimationFrame(frame);
  };
  function stopFrame(){
    if(raf!==null){win.cancelAnimationFrame(raf);raf=null;}
    lastPaint=null;
  }
  function cleanup(){
    if(disposed)return;
    disposed=true;stopFrame();
    if(pointer!==null){const id=pointer;pointer=null;try{if(canvas.hasPointerCapture?.(id))canvas.releasePointerCapture(id);}catch{}}
    for(const [name,handler] of listeners)canvas.removeEventListener(name,handler);
    doc.removeEventListener("visibilitychange",visibility);
    motion?.removeEventListener?.("change",motionChanged);
    points=null;image=null;texture=null;
  }
  function fallback(){
    cleanup();onReady(false);
  }
  function frame(time){
    raf=null;
    if(disposed||doc.hidden)return;
    try{
      if(textureRow<TEXTURE_H){
        if(!texture)texture=new Uint8ClampedArray(TEXTURE_W*TEXTURE_H*3);
        const start=win.performance.now();
        // At most one small chunk per frame, and stop early on slower devices.
        const end=Math.min(textureRow+TEXTURE_ROWS_PER_STEP,TEXTURE_H);
        do{buildPlanetTextureRows(texture,TEXTURE_W,TEXTURE_H,textureRow,textureRow+1);textureRow++;}
        while(textureRow<end&&win.performance.now()-start<3);
        if(textureRow<TEXTURE_H){schedule();return;}
      }
      if(lastPaint!==null&&time-lastPaint<PLANET_FRAME_MS-2){schedule();return;}
      const dt=lastPaint===null?0:time-lastPaint;
      if(automatic()&&dt>0){orientation=spinPlanet(orientation,dt);dirty=true;}
      if(dirty){
        const start=win.performance.now();
        if(!points){
          canvas.width=PLANET_RESOLUTION;canvas.height=PLANET_RESOLUTION;
          points=createPlanetProjection(PLANET_RESOLUTION);image=ctx.createImageData(PLANET_RESOLUTION,PLANET_RESOLUTION);
        }
        renderPlanetPixels(image.data,points,texture,TEXTURE_W,TEXTURE_H,orientation);
        ctx.putImageData(image,0,0);
        const elapsed=win.performance.now()-start;
        if(ready){slow=elapsed>SLOW_FRAME_MS?slow+1:0;if(slow>=SLOW_FRAME_LIMIT){fallback();return;}}
        dirty=false;lastPaint=time;
        if(!ready){ready=true;onReady(true);}
      }else if(automatic()&&lastPaint===null){
        // After release, visibility resume or motion setting change, establish
        // the next spin clock without changing the orientation on this frame.
        lastPaint=time;
      }
      schedule();
    }catch{fallback();}
  }
  function down(e){
    if(!ready||pointer!==null||e.isPrimary===false||e.button!==0)return;
    pointer=e.pointerId;lastX=e.clientX;lastY=e.clientY;lastPaint=null;
    try{canvas.setPointerCapture(e.pointerId);}catch{pointer=null;return;}
    e.preventDefault();
  }
  function move(e){
    if(e.pointerId!==pointer)return;
    orientation=dragPlanet(orientation,e.clientX-lastX,e.clientY-lastY);
    lastX=e.clientX;lastY=e.clientY;dirty=true;schedule();e.preventDefault();
  }
  function release(e){
    if(e.pointerId!==pointer)return;
    const id=pointer;pointer=null;lastPaint=null;
    try{if(canvas.hasPointerCapture?.(id))canvas.releasePointerCapture(id);}catch{}
    schedule();
  }
  function key(e){
    if(!ready||!["ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(e.key))return;
    e.preventDefault();
    orientation=dragPlanet(orientation,e.key==="ArrowLeft"?-9:e.key==="ArrowRight"?9:0,e.key==="ArrowUp"?-9:e.key==="ArrowDown"?9:0);
    dirty=true;schedule();
  }
  function visibility(){
    if(doc.hidden){stopFrame();if(pointer!==null)release({pointerId:pointer});}
    else{lastPaint=null;schedule();}
  }
  function motionChanged(){stopFrame();schedule();}
  const listeners=[["pointerdown",down],["pointermove",move],["pointerup",release],["pointercancel",release],["lostpointercapture",release],["keydown",key],["contextlost",fallback]];
  for(const [name,handler] of listeners)canvas.addEventListener(name,handler);
  doc.addEventListener("visibilitychange",visibility);
  motion?.addEventListener?.("change",motionChanged);
  schedule();
  return {dispose:cleanup,setPaused(value){paused=Boolean(value);stopFrame();schedule();}};
}
