// Pure visual math. Quaternion orientation allows continuous rotation over
// both poles (no latitude clamp or gimbal lock). No finance data involved.
const TAU=Math.PI*2;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const mix=(a,b,t)=>a+(b-a)*t;
export function normalizePlanetQuaternion(q){
  const n=Math.hypot(...q);
  return n>0&&Number.isFinite(n)?q.map(v=>v/n):[1,0,0,0];
}
export function multiplyPlanetQuaternion(a,b){
  const [w,x,y,z]=a,[v,i,j,k]=b;
  return normalizePlanetQuaternion([w*v-x*i-y*j-z*k,w*i+x*v+y*k-z*j,w*j-x*k+y*v+z*i,w*k+x*j-y*i+z*v]);
}
export function planetAxisRotation(x,y,z,angle){
  const n=Math.hypot(x,y,z);
  if(!n||!Number.isFinite(angle))return [1,0,0,0];
  const s=Math.sin(angle/2)/n;
  return [Math.cos(angle/2),x*s,y*s,z*s];
}
export const initialPlanetOrientation=()=>multiplyPlanetQuaternion(planetAxisRotation(1,0,0,.18),planetAxisRotation(0,1,0,.9));
// Drag rotates about screen-space axes, including beyond both poles.
export function dragPlanet(q,dx,dy){
  const d=Math.hypot(dx,dy);
  if(!d||!Number.isFinite(d))return q;
  return multiplyPlanetQuaternion(planetAxisRotation(-dy,dx,0,Math.min(d*.016,Math.PI)),q);
}
// Resume rotation around the planet's local north/south axis, preserving its tilt.
export function spinPlanet(q,ms){
  return multiplyPlanetQuaternion(q,planetAxisRotation(0,1,0,Math.max(0,Math.min(ms,80))*.00034));
}
export function planetInverseMatrix(q){
  const [w,x,y,z]=normalizePlanetQuaternion(q);
  return [1-2*(y*y+z*z),2*(x*y+w*z),2*(x*z-w*y),
    2*(x*y-w*z),1-2*(x*x+z*z),2*(y*z+w*x),
    2*(x*z+w*y),2*(y*z-w*x),1-2*(x*x+y*y)];
}
function hash(x,y,z){
  let h=Math.imul(x,374761393)^Math.imul(y,668265263)^Math.imul(z,1442695041);
  h=Math.imul(h^(h>>>13),1274126177);
  return ((h^(h>>>16))>>>0)/4294967295;
}
function noise(x,y,z){
  const a=Math.floor(x),b=Math.floor(y),c=Math.floor(z);
  let u=x-a,v=y-b,w=z-c;
  u=u*u*(3-2*u);v=v*v*(3-2*v);w=w*w*(3-2*w);
  return mix(mix(mix(hash(a,b,c),hash(a+1,b,c),u),mix(hash(a,b+1,c),hash(a+1,b+1,c),u),v),
    mix(mix(hash(a,b,c+1),hash(a+1,b,c+1),u),mix(hash(a,b+1,c+1),hash(a+1,b+1,c+1),u),v),w);
}
function fractal(x,y,z){
  let sum=0,a=.5;
  for(let k=0;k<4;k++){sum+=a*noise(x,y,z);x=x*2.03+5.3;y=y*2.01+8.7;z=z*2.05+3.1;a*=.5;}
  return sum;
}
// Prepare a seamless, deterministic fictional world; rows can be generated
// incrementally so the main thread is not blocked by a large texture.
export function buildPlanetTextureRows(texture,width,height,start,end){
  for(let j=start;j<Math.min(end,height);j++){
    const lat=(j/(height-1)-.5)*Math.PI,y=Math.sin(lat),c=Math.cos(lat);
    for(let i=0;i<width;i++){
      const lon=i/width*TAU,x=c*Math.cos(lon),z=c*Math.sin(lon);
      const n=fractal(x*3.2+4,y*3.2+8,z*3.2+13),detail=fractal(x*18+7,y*18+2,z*18+3);
      let r,g,b;
      if(n>.46){const k=clamp((n-.46)*4.5,0,1);r=mix(86,151,k);g=mix(132,145,k);b=mix(120,105,k);}
      else{const k=clamp((n-.20)*3.2,0,1);r=mix(15,42,k);g=mix(49,104,k);b=mix(79,131,k);}
      const relief=(detail-.45)*35;r+=relief;g+=relief;b+=relief;
      const cloud=clamp((fractal(x*6+31,y*9+22,z*6+11)-.52)*2.2,0,.48);
      const mist=Math.max(cloud,clamp((Math.abs(y)-.88)*5,0,.65));
      const p=(j*width+i)*3;
      texture[p]=mix(r,194,mist);texture[p+1]=mix(g,213,mist);texture[p+2]=mix(b,213,mist);
    }
  }
}
export function createPlanetProjection(size){
  const r=size/2-1,points=[];
  for(let j=0;j<size;j++)for(let i=0;i<size;i++){
    const x=(i+.5-size/2)/r,y=(size/2-j-.5)/r,rr=x*x+y*y;
    if(rr>1)continue;
    const z=Math.sqrt(1-rr),lit=Math.max(0,-.48*x+.43*y+.765*z);
    points.push({p:(j*size+i)*4,x,y,z,light:.12+.88*lit,glow:Math.pow(1-z,3.7)*(.12+.55*lit),edge:clamp((1-Math.sqrt(rr))*r,0,1)});
  }
  return points;
}
// Orthographic ray-sphere projection: each visible pixel maps to a rotated
// unit-sphere surface point, not to a scrolling flat map. Lighting remains
// fixed in view space, so the planet rotates under the light source.
export function renderPlanetPixels(output,points,texture,width,height,orientation){
  const m=planetInverseMatrix(orientation);
  for(const o of points){
    const x=m[0]*o.x+m[1]*o.y+m[2]*o.z;
    const y=m[3]*o.x+m[4]*o.y+m[5]*o.z;
    const z=m[6]*o.x+m[7]*o.y+m[8]*o.z;
    const u=Math.floor((Math.atan2(z,x)/TAU+1)*width)%width;
    const v=clamp(Math.round((Math.asin(clamp(y,-1,1))/Math.PI+.5)*(height-1)),0,height-1);
    const p=o.p,k=(v*width+u)*3;
    output[p]=texture[k]*o.light+o.glow*54;
    output[p+1]=texture[k+1]*o.light+o.glow*139;
    output[p+2]=texture[k+2]*o.light+o.glow*181;
    output[p+3]=255*o.edge;
  }
}
