import React,{useEffect,useRef,useState} from "react";
import {mountPlanetAnimation,PLANET_RESOLUTION} from "./financePlanetAnimation.js";

// All resources belong to this visual component and are released immediately
// on unmount. No finance state or data-readiness decisions occur here.
export default function FinanceInteractivePlanet({paused=false,zh=false,children}){
  const canvasRef=useRef(null),controllerRef=useRef(null);
  const [ready,setReady]=useState(false);
  useEffect(()=>{
    let active=true;
    const canvas=canvasRef.current;
    setReady(false);
    if(!canvas)return;
    const controller=mountPlanetAnimation(canvas,{window,document,onReady:value=>{if(active)setReady(value);}});
    controllerRef.current=controller;
    return ()=>{active=false;controller?.dispose();controllerRef.current=null;};
  },[]);
  useEffect(()=>{controllerRef.current?.setPaused(paused);},[paused]);
  return <div className="mh-planet-globe" data-3d-ready={ready?"true":"false"}>
    {children}
    <canvas ref={canvasRef} className="mh-planet-canvas" width={PLANET_RESOLUTION} height={PLANET_RESOLUTION}
      tabIndex={ready?0:-1} role="img" aria-hidden={!ready} data-i18n-ignore
      aria-label={zh?"三维星球，可用手指、鼠标或方向键旋转":"3D planet: drag with touch or mouse, or use arrow keys"}
      title={zh?"拖动星球自由旋转":"Drag to rotate the planet"}/>
  </div>;
}
