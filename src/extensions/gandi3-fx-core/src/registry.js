// Each single-file extension includes this module. Runtime identity, not class
// identity or installation order, determines which registry they share.
const REGISTRY_KEY=Symbol.for('gandi.fx.v1');
const ISOLATED_REGISTRY_KEY=Symbol.for('gandi.fx.v1.isolated');
const compatible=value=>value?.version===1&&['registerProvider','getCapability','getProviders','subscribe','notify'].every(key=>typeof value[key]==='function');
export function getRegistry(runtime){
    if(!runtime||typeof runtime!=='object')throw new TypeError('A runtime is required');
    // Never call into, overwrite or dispose a foreign protocol. Keep the
    // fallback stable across separately bundled copies and hot replacements,
    // even if the foreign slot later disappears; a reload negotiates anew.
    const isolated=runtime[ISOLATED_REGISTRY_KEY];
    if(compatible(isolated))return isolated;
    const existing=runtime[REGISTRY_KEY];
    if(compatible(existing))return existing;
    const isolation=Boolean(existing),key=isolation?ISOLATED_REGISTRY_KEY:REGISTRY_KEY;
    const providers=new Map(),listeners=new Set();
    const registry={version:1,runtime,providers,revision:0,editor:null,
        protocol:{isolated:isolation,foreignVersion:isolation&&['number','string'].includes(typeof existing.version)?existing.version:null},
        protocolWarning:isolation?'有旧版特效扩展无法联动，已保留独立运行。请更新旧版扩展并刷新作品。':'',
        notify(){
            registry.revision++;
            for(const fn of [...listeners]){try{fn(registry);}catch(error){registry.lastError=String(error);}}
        },
        subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
        registerProvider(id,capabilities,provider){
            if(!id||!provider)throw new TypeError('Provider ID and implementation are required');
            const entry={id,capabilities:{...capabilities},provider};
            providers.set(id,entry);registry.notify();
            // A stale extension must never unregister a newer replacement.
            return ()=>{if(providers.get(id)===entry){providers.delete(id);registry.notify();}};
        },
        getCapability(name){
            for(const entry of providers.values())if(entry.capabilities[name])return entry.provider;
            return null;
        },
        getProviders(name){return [...providers.values()].filter(e=>!name||e.capabilities[name]).map(e=>e.provider);},
        inspect(){return {version:1,revision:registry.revision,protocol:{...registry.protocol},providers:[...providers.values()].map(e=>({id:e.id,capabilities:e.capabilities}))};}
    };
    Object.defineProperty(runtime,key,{value:registry,configurable:true});
    return registry;
}

// Keeps the simulator independent of render calls. Recovery never tries to
// simulate a whole background-tab interval at once.
export class FixedClock {
    constructor({step=1/60,maxSteps=5,maxDelta=.25}={}){
        this.step=step;this.maxSteps=maxSteps;this.maxDelta=maxDelta;this.remainder=0;this.droppedTime=0;
    }
    reset(){this.remainder=0;}
    advance(delta,callback){
        if(!Number.isFinite(delta)||delta<=0)return 0;
        const accepted=Math.min(delta,this.maxDelta);this.droppedTime+=delta-accepted;this.remainder+=accepted;
        let count=0;
        while(this.remainder+1e-10>=this.step&&count<this.maxSteps){this.remainder-=this.step;callback(this.step);count++;}
        if(this.remainder>=this.step){const discard=Math.floor(this.remainder/this.step)*this.step;this.droppedTime+=discard;this.remainder-=discard;}
        this.remainder=Math.max(0,this.remainder);return count;
    }
}
