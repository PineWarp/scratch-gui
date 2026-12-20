import {usesScreenCoordinates} from '@gandi-engine/fx-core/src/script/coordinates.js';

// Snapshot the actual stage camera once per emitter update. Rendering and
// offscreen preview calls must not mutate the simulation's recycle decision.

export function updateRecycleView(sim,renderer){
    const c=sim.config,projection=renderer?._projection,size=renderer?._nativeSize;
    sim.recycleView=null;
    if(!c.environment.recycle||c.collision.enabled||c.lighting.occlude||!projection||!size)return;
    const [w,h]=size;if(!(w>0&&h>0))return;
    let a=projection[0],b=projection[1],d=projection[4],e=projection[5],tx=projection[12],ty=projection[13];
    if(usesScreenCoordinates(sim)){a=2/w;b=d=0;e=2/h;tx=ty=0;}
    if(![a,b,d,e,tx,ty].every(Number.isFinite)||Math.abs(a*e-b*d)<1e-12)return;
    if(c.space==='local'){
        const angle=sim.pose.angle*Math.PI/180,cs=Math.cos(angle),sn=Math.sin(angle),aa=a*cs-d*sn,bb=b*cs-e*sn;
        tx+=a*sim.pose.x+d*sim.pose.y;ty+=b*sim.pose.x+e*sim.pose.y;d=a*sn+d*cs;e=b*sn+e*cs;a=aa;b=bb;
    }
    const view=sim._recycleViewBuffer||=new Float64Array(12),margin=c.environment.margin;
    view.set([a,b,d,e,tx,ty,1+2*margin/w,1+2*margin/h,Math.hypot(a,d),Math.hypot(b,e),Math.hypot(projection[0],projection[4]),Math.hypot(projection[1],projection[5])]);
    sim.recycleSizeFactor=.5*Math.hypot(c.appearance.aspect,1);
    sim.recycleView=view;
}

export function outsideRecycleView(sim,index,curveOffset){
    const v=sim.recycleView,p=sim.pool,c=sim.config;
    if(!v)return false;
    let radius=p.size[index]*sim.lut[curveOffset]*sim.recycleSizeFactor;
    // Keep sources that can still cast light/glow into the visible scene.
    if(c.lighting.glow>0)radius*=2.4;
    const lightRadius=c.lighting.glow>0||c.lighting.illuminate>0?c.lighting.radius:0;
    const x=v[0]*p.x[index]+v[2]*p.y[index]+v[4],y=v[1]*p.x[index]+v[3]*p.y[index]+v[5];
    return Math.abs(x)-Math.max(radius*v[8],lightRadius*v[10])>v[6]||Math.abs(y)-Math.max(radius*v[9],lightRadius*v[11])>v[7];
}
