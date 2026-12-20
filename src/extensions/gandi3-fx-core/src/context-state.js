const KEY=Symbol.for('gandi.fx.context.v1');
const writable=(object,key)=>{for(let at=object;at;at=Object.getPrototypeOf(at)){const d=Object.getOwnPropertyDescriptor(at,key);if(d)return 'value'in d?d.writable!==false:Boolean(d.set);}return Object.isExtensible(object);};

// Validate existing host objects without repairing, replacing or drawing them.
// Reconstructing unrelated costumes, pen, shaders or effects belongs to the host.
function hostContextProblem(renderer,runtimes=[]){
    const gl=renderer._gl;
    if(gl.isContextLost?.())return 'context-lost';
    for(const a of Object.values(renderer._bufferInfo?.attribs||{}))if(a.buffer&&gl.isBuffer&&!gl.isBuffer(a.buffer))return 'host-geometry';
    for(const cache of Object.values(renderer._shaderManager?._shaderCache||{}))for(const shader of cache||[])if(shader?.program&&gl.isProgram&&!gl.isProgram(shader.program))return 'host-shader';
    for(const key of ['fbo','_pickBufferInfo','_queryBufferInfo']){const fb=renderer[key]?.framebuffer;if(fb&&gl.isFramebuffer&&!gl.isFramebuffer(fb))return 'host-framebuffer';}
    for(const effect of renderer._gandiShaderManager?.effectors?.values()||[]){const p=effect._program?.program;if(p&&gl.isProgram&&!gl.isProgram(p))return 'host-postprocessing';}
    for(const runtime of runtimes)for(const target of runtime.targets||[])for(const costume of target.getCostumes?.()||[]){
        const skin=renderer._allSkins?.[costume.skinId];if(!skin)continue;
        if(skin._texture&&gl.isTexture&&!gl.isTexture(skin._texture))return 'host-costume';
        for(const texture of skin._scaledMIPs||[])if(texture&&gl.isTexture&&!gl.isTexture(texture))return 'host-costume';
    }
    return '';
}

export function getContextState(renderer){
    const gl=renderer?._gl,canvas=gl?.canvas;if(!canvas?.addEventListener)return null;
    if(renderer[KEY])return renderer[KEY];
    const owners=new Set(),rebuilt=new Set();let timer=null,notice=null,listening=false,generation=0;
    const state={version:1,phase:'ready',reason:'',losses:0,drawGuard:false,samplingGuard:false,
        get blocked(){return owners.size>0&&this.phase!=='ready'&&this.phase!=='rebuilding';},
        get canUpload(){return !gl.isContextLost?.()&&(!owners.size||this.phase==='ready'||this.phase==='rebuilding');},
        inspect(){return {phase:this.phase,reason:this.reason,losses:this.losses,blocked:this.blocked,drawGuard:this.drawGuard,samplingGuard:this.samplingGuard};},
        retry(){if(!owners.size||this.phase==='ready'||gl.isContextLost?.())return;clearTimeout(timer);this.phase='waiting-host';publish();probe(++generation,Date.now()+2000);},
        subscribe(owner){
            const reattached=!listening;
            owners.add(owner);if(!listening){canvas.addEventListener('webglcontextlost',lost);canvas.addEventListener('webglcontextrestored',restored);listening=true;}
            installGuard('draw','drawGuard');installGuard('_drawThese','samplingGuard');
            if(gl.isContextLost?.()){this.phase='lost';call(owner,'lost');publish();}
            else if(this.phase==='needs-refresh'||reattached&&this.phase!=='ready')this.retry();
            else if(this.phase!=='ready')call(owner,'changed');
            return ()=>{owners.delete(owner);rebuilt.delete(owner);if(!owners.size){generation++;clearTimeout(timer);timer=null;canvas.removeEventListener('webglcontextlost',lost);canvas.removeEventListener('webglcontextrestored',restored);listening=false;notice?.remove();notice=null;}};
        }
    };
    const installGuard=(method,field)=>{
        if(state[field]||typeof renderer[method]!=='function'||!writable(renderer,method))return;
        const original=renderer[method];renderer[method]=function(...args){if(state.blocked)return;return original.apply(this,args);};state[field]=true;
    };
    const call=(owner,method)=>{try{owner[method]?.(state);}catch(error){state.reason=String(error?.message||error).slice(0,500);return false;}return true;};
    const publish=()=>{
        for(const owner of owners)call(owner,'changed');
        if(typeof document==='undefined')return;
        if(state.phase==='ready'||!owners.size){notice?.remove();notice=null;return;}
        const rect=canvas.getBoundingClientRect?.();if(!rect?.width||!rect.height)return;
        if(!notice){notice=document.createElement('div');notice.dataset.gandiFxContext='';notice.setAttribute('role','status');
            Object.assign(notice.style,{position:'fixed',zIndex:'2147483100',background:'#1b1e24',color:'#e6e8ee',border:'1px solid #f0a43c',borderRadius:'6px',padding:'8px',font:'12px "Microsoft YaHei",sans-serif',boxSizing:'border-box'});document.body.append(notice);}
        notice.style.left=`${Math.max(0,rect.left+8)}px`;notice.style.top=`${Math.max(0,rect.top+8)}px`;notice.style.maxWidth=`${Math.max(160,Math.min(420,rect.width-16))}px`;
        notice.textContent=state.phase==='lost'?'GPU 连接已中断，正在等待恢复。':state.phase==='waiting-host'||state.phase==='rebuilding'?'正在等待舞台资源恢复。':'舞台资源未能恢复。请先保存作品，再刷新页面。';
        if(state.phase==='needs-refresh'){const retry=document.createElement('button');retry.textContent='重试恢复';Object.assign(retry.style,{marginLeft:'8px',padding:'4px 8px',background:'#303640',color:'inherit',border:'1px solid #596173',borderRadius:'4px',cursor:'pointer',font:'inherit'});retry.onclick=()=>state.retry();notice.append(retry);}
    };
    const lost=event=>{event.preventDefault();generation++;clearTimeout(timer);timer=null;rebuilt.clear();state.losses++;state.phase='lost';state.reason='context-lost';
        for(const owner of [...owners])if(owners.has(owner))call(owner,'lost');publish();};
    const probe=(token,deadline)=>{
        if(token!==generation||!owners.size)return;
        try{state.reason=hostContextProblem(renderer,new Set([...owners].map(owner=>owner.runtime).filter(Boolean)));}
        catch{state.reason='host-inspection-unavailable';}
        if(state.reason){if(Date.now()<deadline){timer=setTimeout(()=>probe(token,deadline),50);return;}state.phase='needs-refresh';publish();return;}
        state.phase='rebuilding';let ok=true;
        // A retry must not replace successfully rebuilt resources or reset
        // their playback state because another participant failed.
        for(const owner of [...owners].sort((a,b)=>(a.priority||0)-(b.priority||0)))if(owners.has(owner)&&!rebuilt.has(owner)){
            if(call(owner,'restored'))rebuilt.add(owner);else ok=false;
        }
        state.phase=ok?'ready':'needs-refresh';if(ok)state.reason='';publish();renderer.dirty=true;
    };
    const restored=()=>{state.phase='waiting-host';state.reason='';publish();const token=++generation;timer=setTimeout(()=>probe(token,Date.now()+2000),0);};
    Object.defineProperty(renderer,KEY,{value:state});return state;
}

export function watchContext(runtime,owner){
    const state=getContextState(runtime?.renderer);return {state,release:state?.subscribe({...owner,runtime})||(()=>{})};
}
