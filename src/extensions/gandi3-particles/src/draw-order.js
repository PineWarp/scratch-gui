// Reposition only particle proxies after the host has sorted its folders.
// Ordinary drawables retain their exact order and their shader-boundary side.
//
// 每个「脏帧」（有东西动了要重画的那一帧）都会跑一次。以前每个发射器都 targets.find 一遍
// 角色表（发射器 × 角色），几百个克隆体、几百个发射器就是几万次比较；现在角色表先按 id
// 和名字建一次索引。没有发射器的时候直接原样返回。
export function layoutParticles(list,entries,targets,start,end,separator){
    if(!entries.length)return separator;
    const proxies=new Set();for(const e of entries)proxies.add(e.drawableID);
    const positions=new Map();for(let i=0;i<list.length;i++)positions.set(list[i],i);
    const base=[],index=new Map();for(const id of list)if(!proxies.has(id)){index.set(id,base.length);base.push(id);}
    let first=0,last=0,boundary=0;
    for(const id of base){const at=positions.get(id);if(at<start)first++;if(at<end)last++;if(at<separator)boundary++;}
    const byId=new Map(),byName=new Map();
    // 按名字找的时候取角色表里第一个同名的，和原来的 targets.find 一样
    for(const t of targets){byId.set(t.id,t);const name=t.getName?.();if(name!==undefined&&!byName.has(name))byName.set(name,t);}
    const buckets=new Map();
    for(const entry of entries){
        if(!positions.has(entry.drawableID))continue;
        const order=entry.simulation.config.order,target=byId.get(order.targetId)||(!order.targetId&&order.targetName?byName.get(order.targetName):undefined);
        const anchor=target?index.get(target.drawableID):undefined;
        let slot=order.mode==='back'?first:last;
        if(anchor!==undefined&&(order.mode==='before'||order.mode==='after'))slot=Math.max(first,Math.min(last,anchor+(order.mode==='after'?1:0)));
        let shaded=slot<boundary;
        if(slot===boundary)shaded=separator===Infinity||Boolean(target&&positions.get(target.drawableID)<separator&&order.mode==='after');
        if(order.mode==='overlay')shaded=false;
        entry.shaded=shaded;let bucket=buckets.get(slot);if(!bucket){bucket=[];buckets.set(slot,bucket);}bucket.push({id:entry.drawableID,shaded});
    }
    const next=[];let split=0;
    for(let i=0;i<=base.length;i++){
        const bucket=buckets.get(i);
        if(bucket){if(bucket.length>1)bucket.sort((a,b)=>Number(b.shaded)-Number(a.shaded));for(const item of bucket){next.push(item.id);if(item.shaded)split++;}}
        if(i<base.length){next.push(base[i]);if(i<boundary)split++;}
    }
    // splice(0, n, ...next) 在长列表上会爆调用栈参数上限，逐项写回
    list.length=next.length;for(let i=0;i<next.length;i++)list[i]=next[i];
    return separator===Infinity?Infinity:split;
}
