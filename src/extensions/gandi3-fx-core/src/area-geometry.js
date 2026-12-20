// Common emitter geometry; triangle is a polygon preset, not a separate solver.
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const num=(v,d=0)=>Number.isFinite(Number(v))?Number(v):d;
export const AREA_SHAPES=['line','ellipse','ring','rectangle','polygon'];
export const AREA_PRESETS={line:'线段',ellipse:'圆形 / 椭圆',ring:'环形',rectangle:'矩形',triangle:'三角形',polygon:'多边形'};
const MAX_AREA_VERTICES=16;
const MAX_AREA_OBJECTS=32;
export const normalizeAreaLight=(v={},fallback='area1')=>{v=v&&typeof v==='object'?v:{};return ({
    id:String(v.id||fallback).trim().slice(0,80)||fallback,name:String(v.name||v.id||fallback).slice(0,80),enabled:v.enabled!==false,
    shape:AREA_SHAPES.includes(v.shape)?v.shape:'rectangle',x:num(v.x),y:num(v.y),angle:num(v.angle),
    width:clamp(Math.abs(num(v.width,160)),1,100000),height:clamp(Math.abs(num(v.height,100)),1,100000),
    thickness:clamp(Math.abs(num(v.thickness,8)),.1,10000),innerRatio:clamp(num(v.innerRatio,.65),0,.99),
    vertices:(Array.isArray(v.vertices)&&v.vertices.length>=3?v.vertices:[[-1,-1],[1,-1],[1,1],[-1,1]]).slice(0,MAX_AREA_VERTICES).map(p=>[clamp(num(p?.[0]),-10,10),clamp(num(p?.[1]),-10,10)]),
    color:/^#[0-9a-f]{6}$/i.test(String(v.color))?String(v.color):'#ffd27a',intensity:clamp(num(v.intensity,1),0,8),
    radius:clamp(Math.abs(num(v.radius,120)),1,100000),falloff:clamp(num(v.falloff,2),.1,16),lightHeight:clamp(num(v.lightHeight,100),-100000,100000),
    layer:Math.round(clamp(num(v.layer,1),1,16)),shadows:v.shadows!==false,priority:clamp(num(v.priority),-100,100),
    binding:v.binding?{targetId:String(v.binding.targetId||''),targetName:String(v.binding.targetName||''),offsetX:num(v.binding.offsetX),offsetY:num(v.binding.offsetY)}:null
});};
export const areaPreset=(shape,id)=>normalizeAreaLight({id,name:AREA_PRESETS[shape]||id,shape:shape==='triangle'?'polygon':shape,
    ...(shape==='triangle'?{vertices:[[0,1],[-1,-1],[1,-1]]}:{})},id);
export const normalizeAreaQuality=(v={})=>{v=v&&typeof v==='object'?v:{};return ({
    maximum:Math.round(clamp(num(v.maximum,8),0,8)),resolution:Math.round(clamp(num(v.resolution,192),64,256)),
    shadows:['performance','balanced','quality'].includes(v.shadows)?v.shadows:'balanced'
});};
export const areaLocalToWorld=(c,x,y)=>{
    const a=c.angle*Math.PI/180,cs=Math.cos(a),sn=Math.sin(a);return [c.x+x*cs+y*sn,c.y-x*sn+y*cs];
};
export const areaWorldToLocal=(c,x,y)=>{
    const a=c.angle*Math.PI/180,cs=Math.cos(a),sn=Math.sin(a);x-=c.x;y-=c.y;return [x*cs-y*sn,x*sn+y*cs];
};
export const areaOutline=c=>{
    let points;if(c.shape==='polygon')points=c.vertices.map(([x,y])=>[x*c.width/2,y*c.height/2]);
    else if(c.shape==='line')points=[[-c.width/2,0],[c.width/2,0]];
    else if(c.shape==='rectangle')points=[[-c.width/2,-c.height/2],[c.width/2,-c.height/2],[c.width/2,c.height/2],[-c.width/2,c.height/2]];
    else points=Array.from({length:64},(_,i)=>[Math.cos(i*Math.PI/32)*c.width/2,Math.sin(i*Math.PI/32)*c.height/2]);
    return points.map(([x,y])=>areaLocalToWorld(c,x,y));
};
export const areaBounds=c=>{
    const p=areaOutline(c),pad=c.shape==='line'?c.thickness/2:0;
    return {left:Math.min(...p.map(p=>p[0]))-pad,right:Math.max(...p.map(p=>p[0]))+pad,bottom:Math.min(...p.map(p=>p[1]))-pad,top:Math.max(...p.map(p=>p[1]))+pad};
};
// The visible camera plus a light-radius margin includes offscreen sources.
// Receiver and source sampling use the same affine world metric, including
// rotated, skewed and non-uniformly scaled cameras.
export const areaView=(projection,stageSize,radius=0)=>{
    const p=projection?new Float32Array(projection):new Float32Array([2/stageSize[0],0,0,0,0,2/stageSize[1],0,0,0,0,-1,0,0,0,0,1]);
    const det=p[0]*p[5]-p[1]*p[4];if(!Number.isFinite(det)||Math.abs(det)<1e-12)return null;
    const inv=[p[5]/det,-p[1]/det,-p[4]/det,p[0]/det];
    const origin=[-inv[0]*p[12]-inv[2]*p[13],-inv[1]*p[12]-inv[3]*p[13]];
    const margin=[1+radius*Math.hypot(p[0],p[4]),1+radius*Math.hypot(p[1],p[5])];
    const sourceProjection=new Float32Array(p);for(const i of [0,4,8,12])sourceProjection[i]/=margin[0];for(const i of [1,5,9,13])sourceProjection[i]/=margin[1];
    return {projection:p,sourceProjection,origin,inv,margin,worldBasis:[inv[0]*2*margin[0],inv[1]*2*margin[0],inv[2]*2*margin[1],inv[3]*2*margin[1]]};
};
