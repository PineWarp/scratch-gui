const keyOf=sample=>`${sample.sourceTargetId}:${sample.layer}:${sample.sourceSampleIndex}`;
export const lightAffectsProjection=(sample,projection)=>{
    if(!projection)return true;
    const x=projection[0]*sample.x+projection[4]*sample.y+projection[12],y=projection[1]*sample.x+projection[5]*sample.y+projection[13];
    const dx=Math.max(0,Math.abs(x)-1.16),dy=Math.max(0,Math.abs(y)-1.16);
    const rx=Math.max(1e-6,sample.radius*Math.hypot(projection[0],projection[4])),ry=Math.max(1e-6,sample.radius*Math.hypot(projection[1],projection[5]));
    return dx*dx/(rx*rx)+dy*dy/(ry*ry)<=1;
};

// Keep surviving owners in their previous slots. Equal-priority newcomers must
// exceed the incumbent's energy by a margin before taking its allocation.
export class ParticleLightBudget {
    constructor(){this.reset();}
    reset(){this.selected=[];this.history=new Map();this.tick=null;this.pending=false;}
    forget(id){const owner=`particles:${id}`;this.selected=this.selected.filter(key=>this.history.get(key)?.sourceTargetId!==owner);for(const [key,value]of this.history)if(value.sourceTargetId===owner)this.history.delete(key);this.pending=false;}
    update(candidates,maximum,options,now){
        // 新光照一盏不投影的灯很便宜（光照那边给的额度：所有扩展加起来 256 盏），粒子最多交 64 盏
        maximum=Math.max(0,Math.min(64,Math.floor(maximum),options.maximum));
        const prior=new Map(this.selected.map((key,i)=>[key,i])),hysteresis=options.hysteresis;
        const eligible=candidates.filter(s=>s.weight>0&&s.intensity>0);
        eligible.sort((a,b)=>b.priority-a.priority||
            b.weight*(prior.has(keyOf(b))?1+hysteresis:1)-a.weight*(prior.has(keyOf(a))?1+hysteresis:1)||keyOf(a).localeCompare(keyOf(b)));
        const chosen=eligible.slice(0,maximum);
        chosen.sort((a,b)=>(prior.get(keyOf(a))??Infinity)-(prior.get(keyOf(b))??Infinity));
        const tick=Math.floor(now/(1000/60)),delta=this.tick===null?Infinity:Math.max(0,(tick-this.tick)*1000/60);this.tick=tick;this.pending=false;
        const amount=options.smoothingMs>0?1-Math.exp(-Math.min(delta,500)/options.smoothingMs):1,next=new Map();
        const values=chosen.map(sample=>{
            const key=keyOf(sample),old=this.history.get(key);
            const jump=old&&Math.hypot(old.x-sample.x,old.y-sample.y)>Math.max(64,sample.radius*.5);
            const blend=old&&!jump?amount:1,value={...sample,color:[...sample.color]};
            if(old&&blend<1){
                for(const field of ['x','y','intensity']){const factor=field!=='intensity'&&old.screenProjection!==sample.screenProjection?1:blend;value[field]=old[field]+(sample[field]-old[field])*factor;}
                for(let i=0;i<3;i++)value.color[i]=old.color[i]+(sample.color[i]-old.color[i])*blend;
                const residual=Math.max(Math.abs(value.x-sample.x),Math.abs(value.y-sample.y),Math.abs(value.intensity-sample.intensity)*100,
                    ...value.color.map((v,i)=>Math.abs(v-sample.color[i])*100));
                if(residual>.05)this.pending=true;else Object.assign(value,sample,{color:[...sample.color]});
            }
            next.set(key,value);return value;
        });
        // Removed/transparent emitters vanish immediately; smoothing never
        // retains light from an emitter that no longer supplies energy.
        this.selected=values.map(keyOf);this.history=next;return values;
    }
}
