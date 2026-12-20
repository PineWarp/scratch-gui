import {ID, isPlacedId, copy, normalizeState, CONFIG_KEY, LEGACY_CONFIG_KEYS, LIMITS, normalizeEmitter, normalizeCollider, normalizeAsset, validateConfig, redact} from './config.js';
import {getRegistry, FixedClock} from '@gandi-engine/fx-core/src/registry.js';
import {CollisionWorld, collisionMatrix} from './collision.js';
import {ParticleLightBudget, lightAffectsProjection} from './light-budget.js';
import {ParticleScripts} from './script-runtime.js';
import {ParticleRegions} from './regions.js';
import {ParticlePhysicsHost} from './physics-host.js';
import {acquireStepFrame} from '@gandi-engine/fx-core/src/step-frame.js';
import {sceneClockOf} from '@gandi-engine/fx-core/src/scene-clock.js';
import {ParticleRenderer} from './renderer.js';
import {migrateLegacyState, instantiateAsset, resolveAsset, presetAsset, presetAssets, exampleAssets, PRESETS} from './presets.js';
import {EmitterSimulation} from './simulation.js';
import {uiText, uiLocale} from '@gandi-engine/fx-core/src/l10n.js';
import {checkExpression} from './expressions.js';
import {checkShaderCode, releaseShader, shaderQuarantined, SHADER_TEMPLATES} from './shaders.js';
import {validateModule} from '@gandi-engine/fx-core/src/script/script-model.js';
import {buildImageSamples, attributeIndex} from './features.js';
import {loadPixels, textPixels} from './pixels.js';
import {sequenceOf, packLayout, cellLimitOf} from './frames.js';
import {resolveCostume} from '@gandi-engine/fx-core/src/costume-sources.js';
import {usesScreenCoordinates, screenWorldMatrix, cameraSignature, pointerInWorld} from '@gandi-engine/fx-core/src/script/coordinates.js';
import {ensureEmitterTargetReference} from './runtime-checkpoint.js';
import {updateRecycleView} from './simulation-viewport.js';
import {instanceRadius} from './ribbon-geometry.js';
import {assetToEffect, effectToAsset, normalizeEffect, assetIsFinite, cleanEmitterItem, EFFECT_VERSION} from './effect-doc.js';

const TOUCH_POINT=new Float32Array(3);
/** 「碰到粒子」的格子：边长，和格子坐标对 → 一个整数键。 */
const TOUCH_CELL=32;
const touchKey=(x,y)=>((x+32768)&0xffff)*65536+((y+32768)&0xffff);
const merge=(base,patch)=>{
    const out=copy(base);
    for(const [key,value]of Object.entries(patch||{})){
        if(['__proto__','constructor','prototype'].includes(key))continue;
        out[key]=value&&typeof value==='object'&&!Array.isArray(value)&&out[key]&&typeof out[key]==='object'&&!Array.isArray(out[key])?merge(out[key],value):copy(value);
    }
    return out;
};
export class ParticleController {
    constructor(runtime,{render=true,now=()=>performance.now()}={}){
        this.runtime=runtime;this.version=(/* inlined export .VERSION */1);this.build=(/* inlined export .BUILD */163);this.registry=getRegistry(runtime);this.emitters=new Map();this.clock=new FixedClock();this.world=new CollisionWorld();
        this.lightBudget=new ParticleLightBudget();
        this.assetListeners=new Set();this.assetModules=new Map();this.groupParams=new Map();
        this.eventsDropped=0;this.lastEvent=null;this.broadcasts=new Map();
        // 力场里「吸引到鼠标 / 某个角色」要的位置（舞台坐标）
        this.worldApi={
            mouse:()=>pointerInWorld(this.runtime),
            spritePosition:name=>{const t=this.runtime.getSpriteTargetByName?.(name);return t?{x:t.x,y:t.y}:null;}
        };
        // 接进物理世界的发射器（物理扩展的 particleCoupling.attach，临时的、不进物理的存档）
        this.physicsAttached=new Set();this.physicsLinkSeen=null;
        this.scripts=new ParticleScripts(this);
        this.regions=new ParticleRegions(this);
        this.physics=new ParticlePhysicsHost(this);
        this.frameLease=acquireStepFrame(runtime);this.stepFrame=this.frameLease.context;
        this.birthScale=1;
        this.stepSerial=0;
        this.now=now;this.lastTime=null;this.paused=false;this.stopped=false;this.disposed=false;this.errors=[];this.frame=0;this.simulationMs=0;
        /** 每帧模拟之前要先跑的（装配同步），见 tick()。 */
        this.beforeStep=[];
        /*
         * 按场景的引擎时钟（fx-core，光照、物理读的是同一个）：作品暂停、场景暂停、场景不在场上时，那个场景的粒子不走。
         * 预览用的假 runtime 没有事件，没有时钟，照旧按真实间隔走。
         */
        this.sceneClock=typeof runtime.on==='function'&&typeof runtime.emit==='function'?sceneClockOf(runtime):null;
        this.sceneDt=new Map();this.sceneSeen=new WeakMap();this.frameDelta=0;
        this.renderer=render&&runtime.renderer?new ParticleRenderer(runtime,this.registry):null;
        if(this.renderer)this.renderer.shouldRender=()=>this.state?.enabled&&!this.stopped;
        this.events=[];const on=(event,fn)=>{runtime.on?.(event,fn);this.events.push([event,fn]);};
        on('AFTER_EXECUTE',()=>this.tick());
        on('PROJECT_START',()=>{this.previewForced=false;this.restart();});
        on('PROJECT_STOP_ALL',()=>this.stopAll());
        // PROJECT_RUN_STOP merely means scripts finished. Continuous emitters
        // remain active until Stop All or an explicit particle command.
        on('PROJECT_RUN_PAUSE',()=>{this.paused=true;this.lastTime=null;});
        on('PROJECT_RUN_RESUME',()=>{this.paused=false;this.lastTime=null;});
        on('PROJECT_LOADED',()=>this.loadState());
        on('RUNTIME_DISPOSED',()=>this.dispose());
        this.unregister=this.registry.registerProvider('particles',{particles:true,editor:true,surfaces:true},this);
        this.loadState();
    }
    loadState(){
        this.scripts.clear();
        this.regions.clear();
        if(this.saveTimer){clearTimeout(this.saveTimer);this.saveTimer=null;}
        this.state=normalizeState();this.state.assets=this.readStored();this.assetModules?.clear();this.docCache=new WeakMap();
        for(const id of this.physicsAttached)this.physicsLink()?.detach(id);this.physicsAttached.clear();
        for(const [id,e]of this.emitters){this.physics.removeEmitter(e);this.cancelPrewarm(e);this.renderer?.remove(id);}this.emitters.clear();
        this.clock.reset();this.lastTime=null;this.stopped=false;
        this.lightBudget.reset();
        for(const config of this.state.emitters)this._instantiate(config,false);
        for(const e of this.emitters.values())this._startEmitter(e);
        this.registry.notify();this.requestDraw();
    }
    /*
     * 临时发射器：只活在这次运行里，不进作品存档，改动也不算「作品已改动」。
     *
     *   - 装配在角色 / 克隆体上的（rig:）：它们是从物体的存档算出来的，存档归物体管；
     *   - 跟过克隆体的：克隆体不存档，重新打开时它不存在，存下来的发射器就成了原地发射、
     *     积木还删不掉的「幽灵发射器」。
     *
     * 以前全都写进存档：角色一动，setPosition 每帧 changed()，每 150ms 深拷贝一次整份状态
     * 并把作品标成已改动；运行时存盘还会把克隆体的发射器存下来。
     */
    isTransient(e){return Boolean(e?.transient||isPlacedId(e?.config?.id));}
    /*
     * 作品里存的只有效果：`configs[键] = {v: 2}` 是标记，每个效果一个键 `键/<id>`（协作按键同步，
     * 两个人各改一个效果不会互相盖）。发射器、碰撞体、开关、时间倍率都是运行出来的，不存。
     *
     * 旧档是一整块（没有 v）：里面的资源读进来转一次，发射器和碰撞体不要了；下一次存档时整块换成新形状。
     */
    readStored(){
        const configs=this.runtime.gandi?.configs||{},prefix=`${CONFIG_KEY}/`,assets={};
        this.stored=new Map();this.storedSig=new Map();
        for(const key of [...LEGACY_CONFIG_KEYS,CONFIG_KEY]){
            const legacy=configs[key];
            if(!legacy||typeof legacy!=='object'||legacy.v===EFFECT_VERSION)continue;
            try{Object.assign(assets,normalizeState(migrateLegacyState(legacy)).assets);}catch(error){console.warn('[particles] 旧存档读不了',error);}
        }
        for(const [key,doc]of Object.entries(configs)){
            if(!key.startsWith(prefix)||!doc||typeof doc!=='object')continue;
            const id=key.slice(prefix.length);if(!id||!Object.hasOwn(assets,id)&&Object.keys(assets).length>=LIMITS.assets)continue;
            try{assets[id]=effectToAsset({...doc,id},id);this.stored.set(id,doc);this.storedSig.set(id,this.assetSig(assets[id]));}
            catch(error){console.warn('[particles] 读不了效果',id,error);}
        }
        return assets;
    }
    assetSig(asset){return `${asset.rev}|${asset.name}|${asset.folder}`;}
    /**
     * 存档那边被换了（协作里别人改了效果、别人删了一个）：按引用看一眼，变了的重读，没了的删掉。
     * 自己还有没写出去的改动时不看 —— 那时两边本来就不一样。
     */
    reconcileStored(){
        if(this.saveTimer||this.disposed||!this.stored)return;
        const configs=this.runtime.gandi?.configs;if(!configs)return;
        const prefix=`${CONFIG_KEY}/`;let touched=null;
        for(const id of Object.keys(this.state.assets)){
            const doc=configs[prefix+id];if(doc===this.stored.get(id))continue;
            if(!doc||typeof doc!=='object'){delete this.state.assets[id];this.stored.delete(id);this.storedSig.delete(id);}
            else{try{this.state.assets[id]=effectToAsset({...doc,id},id);}catch{continue;}this.stored.set(id,doc);this.storedSig.set(id,this.assetSig(this.state.assets[id]));}
            (touched||=[]).push(id);
        }
        for(const key of Object.keys(configs)){
            if(!key.startsWith(prefix))continue;const id=key.slice(prefix.length),doc=configs[key];
            if(!id||Object.hasOwn(this.state.assets,id)||!doc||typeof doc!=='object'||Object.keys(this.state.assets).length>=LIMITS.assets)continue;
            try{this.state.assets[id]=effectToAsset({...doc,id},id);}catch{continue;}
            this.stored.set(id,doc);this.storedSig.set(id,this.assetSig(this.state.assets[id]));(touched||=[]).push(id);
        }
        if(touched)for(const id of touched)this.assetChanged(id,true,false);
    }
    freeEmitterCount(){let n=0;for(const e of this.emitters.values())if(!isPlacedId(e.config.id))n++;return n;}
    rigEmitterCount(){return this.emitters.size-this.freeEmitterCount();}
    _instantiate(config,start=true){
        const e=new EmitterSimulation(config);this.emitters.set(config.id,e);e.acceptBirth=(x,y)=>this.regions.accepts(e,x,y);
        if(config.binding?.isClone)e.transient=true;
        this.updatePose(e);this.renderer?.add(e);
        e.stepFrame=this.stepFrame;e.simulationClock=this.clock;
        this.scripts.attach(e);
        e.resolveTransition=id=>this.transitionTarget(e,id);
        e.worldApi=this.worldApi;
        this.syncFeatureAssets(e);
        this.syncPhysics(e);
        if(start)this._startEmitter(e);
        return e;
    }
    /*
     * 图片 / 文字形状、流场图要读像素（pixels.js，异步）：读好了交给模拟（shapeSamples、flowFields），
     * 没读好之前按点发、流场不起作用。同一个来源不重复读。
     */
    syncFeatureAssets(e){
        const c=e.config,s=c.shape,runtime=this.pixelRuntime||this.runtime;
        if(s.type==='image'||s.type==='text'){
            const key=`${s.type}|${s.source}|${s.text}|${s.font}|${s.mode}|${s.width}`;
            if(e.shapeKey!==key){
                e.shapeKey=key;e.shapeSamples=null;
                const build=image=>{if(e.shapeKey===key&&image){e.shapeSamples=buildImageSamples(image,{mode:s.mode,size:s.width});this.requestDraw();}};
                if(s.type==='text')build(textPixels(s.text,s.font));
                else loadPixels(runtime,s.source).then(build);
            }
        }else{e.shapeKey=null;e.shapeSamples=null;}
        const flows=(c.forces||[]).filter(f=>f.type==='flow'&&f.source);
        if(flows.length){
            e.flowFields||=new Map();
            for(const f of flows){
                const key=`${f.id}|${f.source}`;if(e.flowFields.get(f.id)?.key===key)continue;
                e.flowFields.set(f.id,{key,width:0,height:0,data:null});
                loadPixels(runtime,f.source,256).then(image=>{if(image&&e.flowFields.get(f.id)?.key===key)e.flowFields.set(f.id,{key,width:image.width,height:image.height,data:image.data});});
            }
            for(const id of [...e.flowFields.keys()])if(!flows.some(f=>f.id===id))e.flowFields.delete(id);
        }else e.flowFields=null;
        // 多张造型的序列帧：拼成一张图集（frames.js 的 packLayout），整层只上传这一张贴图
        const sequence=sequenceOf(c.appearance);
        if(sequence){
            // 造型改过图（assetId 变了）要重拼：键里带上每帧现在的 assetId
            const stamps=sequence.map(f=>{try{return resolveCostume(runtime,f.source,null)?.costume?.assetId||'';}catch{return '';}});
            const side=cellLimitOf(sequence.length),key=`frames|${side}|${sequence.map((f,k)=>`${f.source}@${stamps[k]}`).join('|')}`;
            if(e.sheetKey!==key){
                e.sheetKey=key;e.sheet=null;
                Promise.all(sequence.map((f,k)=>loadPixels(runtime,f.source,side,stamps[k]))).then(images=>{
                    if(e.sheetKey!==key||typeof document==='undefined')return;
                    const ok=images.filter(Boolean);if(!ok.length)return;
                    const cell=Math.max(...ok.map(im=>Math.max(im.width,im.height))),{columns,rows,wrapCell}=packLayout(images.length,cell);
                    const canvas=document.createElement('canvas');canvas.width=cell*columns;canvas.height=cell*rows;
                    const g=canvas.getContext('2d');
                    const put=(im,k)=>{if(!im)return;const tmp=document.createElement('canvas');tmp.width=im.width;tmp.height=im.height;tmp.getContext('2d').putImageData(im,0,0);
                        // 帧和格一样大时原样贴（像素画不糊）；小的居中，不放大
                        g.drawImage(tmp,k%columns*cell+Math.floor((cell-im.width)/2),Math.floor(k/columns)*cell+Math.floor((cell-im.height)/2));};
                    images.forEach(put);if(wrapCell>=0)put(images[0],wrapCell);
                    e.sheet={kind:'frames',url:canvas.toDataURL('image/png'),columns,rows,count:images.length};e.revision++;this.requestDraw();
                });
            }
            return;
        }
        // 多张贴图随机选一张：拼成一张横条（每格一样大），粒子出生时抽一格
        const sources=c.appearance.sources;
        if(sources.length>1){
            const key=sources.join('|');
            if(e.sheetKey!==key){
                e.sheetKey=key;e.sheet=null;
                Promise.all(sources.map(src=>loadPixels(runtime,src,256))).then(images=>{
                    if(e.sheetKey!==key||typeof document==='undefined')return;
                    const ok=images.filter(Boolean);if(!ok.length)return;
                    const cell=Math.max(...ok.map(im=>Math.max(im.width,im.height)));
                    const canvas=document.createElement('canvas');canvas.width=cell*images.length;canvas.height=cell;
                    const g=canvas.getContext('2d');
                    images.forEach((im,k)=>{if(!im)return;const tmp=document.createElement('canvas');tmp.width=im.width;tmp.height=im.height;tmp.getContext('2d').putImageData(im,0,0);
                        const s=cell/Math.max(im.width,im.height),w=im.width*s,h=im.height*s;g.drawImage(tmp,k*cell+(cell-w)/2,(cell-h)/2,w,h);});
                    e.sheet={url:canvas.toDataURL('image/png'),columns:images.length};e.revision++;this.requestDraw();
                });
            }
        }else{e.sheetKey=null;e.sheet=null;}
    }
    /*
     * 事件：每一步所有发射器都走完之后，把它们记下的事件（sim.eventOut）变成目标层里的新粒子。
     * 一步最多生 2048 颗；事件生出来的粒子带着深度，套到第 3 层就不再触发（features.js EVENT_DEPTH）。
     * 带广播名的事件在作品运行时发一条 Scratch 广播（同一个名字一帧最多一次），位置记在 lastEvent。
     */
    processEvents(){
        let budget=2048,available=this.available();
        for(const e of this.emitters.values()){
            if(!e.eventOut.length)continue;
            const records=e.eventOut.splice(0);
            for(const rec of records){
                const ev=rec.ev;
                // 通知积木：同一个名字（发给同一个角色的）一帧只记头一条，带着那一颗此刻的位置和速度
                // 编辑器里放出来看一眼的（controller.play，silent）不通知：悬停预览不该把作者的脚本跑起来
                if(ev.broadcast&&!e.silent){
                    const stage=e.sceneStage||null,key=ev.broadcast+'\u0000'+(rec.other||'')+'\u0000'+(stage?.id||'');
                    if(!this.broadcasts.has(key))this.broadcasts.set(key,{name:ev.broadcast,x:rec.x,y:rec.y,vx:rec.vx,vy:rec.vy,effect:e.config.template,
                        target:rec.other?this.target({targetId:rec.other}):null,stage});
                }
                if(!ev.target||!ev.count)continue;
                const target=this.emitters.get(ev.target);
                if(!target||budget<=0||available<=0){this.eventsDropped++;continue;}
                const made=this.spawnFromEvent(target,rec,Math.min(ev.count,budget,available));budget-=made;available-=made;
            }
        }
        if(this.broadcasts.size){
            // 作品停着（编辑器里预览）时不起帽子
            if(!this.stopped&&!this.previewForced&&this.onNotify){try{this.onNotify([...this.broadcasts.values()]);}catch(error){console.warn('[particles] 通知积木出错',error);}}
            this.broadcasts.clear();
        }
    }
    /** 在目标层里、事件发生的位置生几颗，按事件的设定继承速度、颜色、大小、属性。返回生了几颗。 */
    spawnFromEvent(t,rec,count){
        const p=t.pool,before=p.count,ev=rec.ev;
        t.spawnDepth=rec.depth;
        try{t.spawn(count,Infinity,{x:rec.x,y:rec.y,angle:0});}finally{t.spawnDepth=0;}
        let vx=rec.vx*ev.inheritVelocity,vy=rec.vy*ev.inheritVelocity;
        if(t.config.space==='local'&&t.pose.angle){const a=t.pose.angle*Math.PI/180,cs=Math.cos(a),sn=Math.sin(a);[vx,vy]=[vx*cs-vy*sn,vx*sn+vy*cs];}
        const attrs=rec.attrs?rec.attrs.map(([id,v])=>[attributeIndex(t.config,id),v]).filter(([k])=>k>=0):null;
        for(let n=before;n<p.count;n++){
            const i=p.alive[n];p.vx[i]+=vx;p.vy[i]+=vy;
            if(ev.inheritColor){p.red[i]*=rec.r;p.green[i]*=rec.g;p.blue[i]*=rec.b;}
            if(ev.inheritSize)p.size[i]=rec.size;
            if(attrs)for(const [k,v]of attrs)p[`a${k}`][i]=v;
        }
        t.revision++;return p.count-before;
    }
    /* ---- 物理：一层打开了「物理」，建出来就接进物理世界，删掉时解开 ---- */
    physicsLink(){const c=this.registry.getCapability('physics')?.particleCoupling;return typeof c?.attach==='function'?c:null;}
    physicsSpec(config){const {enabled,...spec}=config.physics;return spec;}
    /**
     * 按这一层的 physics 挂接或解开。attach 相同的参数不做事，所以每次改配置都可以放心调。
     * 物理那边拒绝（这个 id 被积木接管了、参数不对）就记在 e.physicsError 上，粒子照常跑、不走物理。
     */
    syncPhysics(e){
        const link=this.physicsLink(),id=e.config.id;
        if(!link)return;
        if(e.config.physics?.enabled){
            try{link.attach(id,this.physicsSpec(e.config));this.physicsAttached.add(id);e.physicsError='';}
            catch(error){e.physicsError=error.message;}
        }else if(this.physicsAttached.has(id)){this.physicsAttached.delete(id);link.detach(id);e.physicsError='';}
    }
    detachPhysics(id){if(!this.physicsAttached.has(id))return;this.physicsAttached.delete(id);this.physicsLink()?.detach(id);}
    /** 物理扩展比粒子晚装上、或者重装了：把打开了物理的都补挂一遍（每帧查一次，身份没变就什么都不做）。 */
    resyncPhysics(){
        const link=this.physicsLink();if(link===this.physicsLinkSeen)return;
        this.physicsLinkSeen=link;this.physicsAttached.clear();
        if(link)for(const e of this.emitters.values())if(e.config.physics?.enabled)this.syncPhysics(e);
    }
    /** 这个发射器接物理的状态：物理那边的 status，加上被拒时的原因。 */
    physicsStatus(id){
        const e=this.emitters.get(String(id));if(!e?.config.physics?.enabled)return null;
        if(e.physicsError)return {state:'error',error:e.physicsError,points:0};
        const link=this.physicsLink();if(!link)return {state:'physics-unavailable',error:'',points:0};
        try{return link.status(e.config.id);}catch(error){return {state:'error',error:error.message,points:0};}
    }
    _startEmitter(e){const config=e.config;
        if(config.enabled&&config.burst)e.spawn(config.burst,this.available(),e.pose,config.burstEven);
        if(config.prewarm&&config.enabled){
            this.prewarm(config.id,config.prewarm,{automatic:true});
        }
    }
    cancelPrewarm(e){if(!e)return;e.prewarmRequest=null;e.motionOwner?.cancelPrewarm?.();e.prewarming=false;e.prewarmRemaining=0;e.resolvePrewarm?.({ok:false,reason:'cancelled'});e.resolvePrewarm=null;}
    prewarm(id,seconds,{automatic=false}={}){
        const e=this.emitters.get(id);if(!e)return Promise.resolve({ok:false,reason:'emitter-not-found'});
        if(e.motionOwner){
            if(!e.motionOwner.prewarm)return Promise.resolve({ok:false,reason:'请更新物理系统以支持世界预热'});
            const request=e.prewarmRequest={};
            const begin=()=>{if(e.prewarmRequest!==request||this.disposed||this.emitters.get(id)!==e)return {ok:false,reason:'cancelled'};
                try{return e.motionOwner?.prewarm?e.motionOwner.prewarm(seconds):{ok:false,reason:'physics-disconnected'};}catch(error){return {ok:false,reason:String(error?.message||error)};}};
            // Green flag listeners may reset the world after resetting emitters.
            // Start only after all listeners have finished, then coalesce worlds.
            e.prewarmReady=automatic?Promise.resolve().then(begin):Promise.resolve(begin());return e.prewarmReady;
        }
        this.cancelPrewarm(e);
        // 粒子关着的时候预热不会推进，别让「预热并等待」一直等下去
        if(!this.state.enabled)return Promise.resolve({ok:false,reason:'disabled'});
        e.prewarmRemaining=e.prewarmTotal=Math.ceil(Math.max(0,Math.min(20,Number(seconds)||0))*60);e.prewarming=e.prewarmRemaining>0;
        if(!e.prewarming)return Promise.resolve({ok:true});
        e.prewarmReady=new Promise(resolve=>{e.resolvePrewarm=resolve;});this.requestDraw();return e.prewarmReady;
    }
    processPrewarm({maxSteps=60,maxMs=4}={}){
        const start=this.now();let steps=0;
        for(const e of this.emitters.values()){
            while(!e.motionOwner&&e.prewarming&&steps<maxSteps&&this.now()-start<maxMs){
                const paused=e.paused;e.paused=false;this.beginStep();e.step(1/60,this.world,this.available());this.scripts.flush();e.paused=paused;e.prewarmRemaining--;steps++;
                if(e.prewarmRemaining<=0){e.prewarming=false;e.resolvePrewarm?.({ok:true});e.resolvePrewarm=null;}
            }
            if(steps>=maxSteps||this.now()-start>=maxMs)break;
        }return steps;
    }
    total(){let count=0;for(const e of this.emitters.values())count+=e.pool.count;return count;}
    beginStep(emitters=null){this.stepSerial++;this.scripts.beginStep();for(const e of emitters||this.emitters.values())if(emitters||!e.motionOwner)e.stepSerial=this.stepSerial;}
    transitionState(e,id=e.config.transition.targetId){
        const target=this.emitters.get(id);
        if(!e.config.transition.enabled)return 'disabled';
        if(!target)return 'missing';if(target===e)return 'self';
        if(!target.config.enabled)return 'target-disabled';if(target.paused&&!target.motionOwner?.world?.prewarmStepping)return 'target-paused';if(target.prewarming)return 'target-prewarming';
        for(const sim of [e,target]){
            if(usesScreenCoordinates(sim)&&!sim.screenMatrix)return 'coordinates';
            const m=collisionMatrix(sim);if(!m.every(Number.isFinite)||Math.abs(m[0]*m[3]-m[1]*m[2])<1e-10)return 'coordinates';
        }
        return target.pool.available?'ready':'full';
    }
    transitionTarget(e,id){return this.transitionState(e,id)==='ready'?this.emitters.get(id):null;}
    available(){return Math.max(0,this.state.maximum-this.total());}
    target(ref){
        if(!ref)return null;
        const targets=this.runtime.targets||[];
        if(ref.targetId)return targets.find(t=>t.id===ref.targetId)||null;
        return targets.find(t=>t.isOriginal!==false&&t.getName?.()===ref.targetName)||null;
    }
    cameraOffset(config,screen){
        if(config.shape.followCamera&&config.space==='world'&&!screen){
            const p=this.runtime.renderer?._projection;if(p){const det=p[0]*p[5]-p[1]*p[4];if(Math.abs(det)>1e-10)return [(-p[5]*p[12]+p[4]*p[13])/det,(p[1]*p[12]-p[0]*p[13])/det];}
        }
        return [0,0];
    }
    detachPose(e,config,preserveCamera=true){
        // Keep the effective frame when auto depended on a fixed-screen sprite.
        if(preserveCamera&&config.cameraMode==='auto'&&e.cameraScreen&&config.space!=='screen')config.cameraMode='unfollow';
        config.binding=null;
        const screen=config.cameraMode==='unfollow'||config.cameraMode==='auto'&&config.space==='screen';
        const [x,y]=this.cameraOffset(config,screen);
        config.x=e.pose.x-x;config.y=e.pose.y-y;config.angle=e.pose.angle;
    }
    updatePose(e){
        const c=e.config,b=c.binding;let target=this.target(b);e.hidden=false;
        // Scratch regenerates original target IDs on project load. Resolve
        // persisted originals once by name; a deleted clone must stay detached.
        if(!target&&b&&!e.hadBinding&&!b.isClone&&b.targetName){
            target=this.target({targetName:b.targetName});if(target)b.targetId=target.id;
        }
        if(b&&!target&&e.hadBinding){
            if(b.onDelete==='delete'){this.remove(c.id);return;}
            this.detachPose(e,c);e.hadBinding=false;e.breakTrail();this.save(e);return this.updatePose(e);
        }
        if(target&&b){ensureEmitterTargetReference(this,target);b.isClone=target.isOriginal===false;b.targetName=target.getName?.()||b.targetName;if(b.isClone)e.transient=true;}
        e.boundTarget=target||null;e.cameraRenderer=this.runtime.renderer;
        const screen=usesScreenCoordinates(e);
        if(e.cameraScreen!==undefined&&e.cameraScreen!==screen){e.pool.outsideAge.fill(0);e.previousCollisionMatrix=null;e.breakTrail();}
        e.cameraScreen=screen;
        const [cameraX,cameraY]=b?[0,0]:this.cameraOffset(c,screen);
        e.screenMatrix=screen?screenWorldMatrix(this.runtime.renderer):null;
        if(b&&target){
            const angle=b.rotate?(target.direction??90)-90:0,radians=angle*Math.PI/180,cs=Math.cos(radians),sn=Math.sin(radians);
            e.pose={x:target.x+b.x*cs+b.y*sn,y:target.y-b.x*sn+b.y*cs,angle:c.angle+angle};
            // Bound placement has one offset source. Cache the resolved origin
            // for reporters, editing and saved bindings whose clone is gone.
            c.x=e.pose.x;c.y=e.pose.y;
            e.boundTarget=target;e.hadBinding=true;e.hidden=target.visible===false;
        }else e.pose={x:c.x,y:c.y,angle:c.angle};
        e.pose.x+=cameraX;e.pose.y+=cameraY;
        // 不在前台的场景：粒子照它自己场景的时间走，但不画（也不当灯）
        if(e.offstage)e.hidden=true;
        updateRecycleView(e,this.runtime.renderer);
        this.regions.refresh(e);
    }
    /** 画面的四条边（跟着镜头走）。占第 16 组：不撞边缘的那几层在碰撞时把这一组去掉（collision.js）。 */
    edgeCollider(){
        const r=this.runtime.renderer,size=r?._nativeSize||[480,360],p=r?._projection;
        let x=0,y=0,width=size[0],height=size[1];
        if(p){
            const det=p[0]*p[5]-p[1]*p[4];
            if(Math.abs(det)>1e-10){x=(-p[5]*p[12]+p[4]*p[13])/det;y=(p[1]*p[12]-p[0]*p[13])/det;width=2/Math.hypot(p[0],p[1])||width;height=2/Math.hypot(p[4],p[5])||height;}
        }
        const c=this.edge||(this.edge={id:'@edge',type:'bounds',group:0x8000,enabled:true,targetId:'',targetName:'',x2:0,y2:0,radius:0});
        c.x=x;c.y=y;c.width=width;c.height=height;return c;
    }
    rebuildColliders(){
        let edge=false;for(const e of this.emitters.values())if(e.config.collision.enabled&&e.config.collision.edge&&(e.pool.count||e.emitting)){edge=true;break;}
        if(!this.state.colliders.length&&!edge){if(this.world.items.length)this.world.rebuild([]);return;}
        const list=this.colliderList||(this.colliderList=[]);list.length=0;for(const c of this.state.colliders)list.push(c);if(edge)list.push(this.edgeCollider());
        this.world.rebuild(list,c=>{
            const target=this.target(c);if(!target||target.visible===false)return null;
            const bounds=this.runtime.renderer?.getBounds?.(target.drawableID);if(!bounds)return null;
            // Target colliders retain their existing AABB semantics in the
            // common world frame, including G Camera's fixed stage sprites.
            const r=this.runtime.renderer,m=r._allDrawables?.[target.drawableID]?.customizedProjection&&screenWorldMatrix(r);
            if(m){
                const x=(bounds.left+bounds.right)/2,y=(bounds.bottom+bounds.top)/2,w=bounds.right-bounds.left,h=bounds.top-bounds.bottom;
                return {x:m[0]*x+m[2]*y+m[4],y:m[1]*x+m[3]*y+m[5],width:Math.abs(m[0])*w+Math.abs(m[2])*h,height:Math.abs(m[1])*w+Math.abs(m[3])*h};
            }
            return {x:(bounds.left+bounds.right)/2,y:(bounds.top+bounds.bottom)/2,width:bounds.right-bounds.left,height:bounds.top-bounds.bottom};
        });
    }
    /** 停着的时候有人要它动（单击了一块积木、编辑器里放一下看看）：接着走，不清东西。 */
    wake(){if(this.stopped){this.stopped=false;this.lastTime=null;}}
    /**
     * 这个角色现在碰没碰到某种效果的粒子（effectId 空 = 任意效果）。按粒子中心算；角色画了碰撞体的按碰撞体，
     * 没画的按造型轮廓（和「碰到 [角色]？」同一把尺子）。remove：把碰到的清掉（照常触发效果里「消失时」的子粒子和通知）。
     * 返回碰到几颗；不清的时候碰到一颗就返回。自己身上的发射器喷出来的不算。
     */
    touchParticles(target,effectId='',remove=false){
        // 没有画出来的（隐藏的、在后台场景里的）碰不到任何东西
        if(!target||target.isStage||target.visible===false||target.drawableID===null||target.drawableID===undefined)return 0;
        const r=this.runtime.renderer,bounds=r?.getBounds?.(target.drawableID);if(!bounds)return 0;
        const grid=this.touchGrid(effectId),mine='rig:'+target.id+':';let index;let drawable;let n=0;
        const x0=Math.floor(bounds.left/TOUCH_CELL),x1=Math.floor(bounds.right/TOUCH_CELL),y0=Math.floor(bounds.bottom/TOUCH_CELL),y1=Math.floor(bounds.top/TOUCH_CELL);
        // 大得离谱的角色（铺满舞台的地面）格子太多：那就把有粒子的格子过一遍
        const cells=(x1-x0+1)*(y1-y0+1)>grid.size*2?[...grid.values()]:null;
        const visit=cell=>{
            for(let k=0;k<cell.length;k+=5){
                const e=cell[k],i=cell[k+1],generation=cell[k+2],x=cell[k+3],y=cell[k+4];
                if(generation<0||x<bounds.left||x>bounds.right||y<bounds.bottom||y>bounds.top||e.config.id.startsWith(mine))continue;
                if(index===undefined){
                    // 碰撞索引是懒建的：这只角色画了碰撞体才去要它
                    const store=(target.isOriginal===false?target.sprite?.clones?.[0]:target)?.extensionStorage?.['gandi3.engine'];
                    index=this.runtime.getCollisionIndex&&(this.runtime.collisionIndex||store)?this.runtime.getCollisionIndex():null;
                    drawable=r._allDrawables?.[target.drawableID]||null;drawable?.updateCPURenderAttributes?.();
                }
                let hit=index?index.touchingPoint(target,x,y):-1;
                if(hit!==true&&hit!==false){TOUCH_POINT[0]=x;TOUCH_POINT[1]=y;hit=drawable?.isTouching?Boolean(drawable.isTouching(TOUCH_POINT)):true;}
                if(!hit)continue;
                n++;if(!remove)return true;
                // 这一颗清掉：索引里记成没了（同一帧别的角色不会再碰到它）
                const p=e.pool;cell[k+2]=-1;if(p.generation[i]===generation&&p.slot[i]>=0)e.removeParticle(p.slot[i],'collision');
            }
            return false;
        };
        if(cells){for(const cell of cells)if(visit(cell))return n;}
        else for(let cy=y0;cy<=y1;cy++)for(let cx=x0;cx<=x1;cx++){const cell=grid.get(touchKey(cx,cy));if(cell&&visit(cell))return n;}
        if(n)this.requestDraw();
        return n;
    }
    /**
     * 这种效果（空 = 全部）的活粒子按格子分好：格子键 → [发射器, 槽, 代, x, y, …]（舞台坐标）。
     * 粒子在两帧之间不动，所以一帧建一次：几百只克隆体各问一句，只有第一句要过一遍全部粒子。
     */
    touchGrid(effectId){
        if(this.touchSerial!==this.tickSerial){this.touchSerial=this.tickSerial;this.touchGrids=new Map();}
        const key=effectId||'';let grid=this.touchGrids.get(key);if(grid)return grid;
        grid=new Map();
        for(const e of this.emitters.values()){
            const p=e.pool;if(!p.count||e.offstage||effectId&&e.config.template!==effectId)continue;
            const m=collisionMatrix(e);
            for(let k=0;k<p.count;k++){
                const i=p.alive[k],x=m[0]*p.x[i]+m[2]*p.y[i]+m[4],y=m[1]*p.x[i]+m[3]*p.y[i]+m[5],ck=touchKey(Math.floor(x/TOUCH_CELL),Math.floor(y/TOUCH_CELL));
                let cell=grid.get(ck);if(!cell){cell=[];grid.set(ck,cell);}
                cell.push(e,i,p.generation[i],x,y);
            }
        }
        this.touchGrids.set(key,grid);return grid;
    }
    /**
     * 停止：清掉所有粒子，积木开的发射器都不发。挂在角色上、放在场景里的「一直」发的那些下一帧接着发
     * （装配层照存档把它们开回来，见 rig.js 的 resync）—— 和刚打开作品、还没按绿旗时一个样。
     */
    stopAll(){
        this.stopped=true;this.previewForced=false;this.lastTime=null;this.state.timeScale=1;
        for(const e of this.emitters.values()){this.cancelPrewarm(e);e.clear();e.emitting=false;}
        this.resyncPlaced();
        this.syncLights();this.requestDraw();
    }
    /*
     * 编辑器预览：作品停着的时候，挂在角色上、放在场景里的发射器也在真舞台上跑（发射方式一律按「一直」），
     * 放置页开着时用。按引用计数，开关要成对叫。不算作品在运行、不存档；最后一个关掉时退回停止的样子
     * （预览期间按了绿旗就交给作品，不清）。
     */
    setEditorPreview(on){
        this.previewCount=Math.max(0,(this.previewCount||0)+(on?1:-1));
        if(!this.previewCount&&this.previewForced)this.stopAll();
        this.requestDraw();
        return this.previewCount>0;
    }
    /** 预览开着、作品停着：把装配出来的发射器（rig: / scene: 开头）都打开。 */
    applyEditorPreview(){
        if(!this.previewCount||!this.stopped&&!this.previewForced)return;
        if(this.stopped){this.stopped=false;this.previewForced=true;this.lastTime=null;}
        for(const [id,e]of this.emitters)if(isPlacedId(id)&&!e.emitting){e.emitting=true;e.paused=false;}
    }
    tick(){
        if(this.disposed)return;const now=this.now();let delta=this.lastTime===null?(this.runtime.currentStepTime||1000/60)/1000:(now-this.lastTime)/1000;this.lastTime=now;
        this.tickSerial=(this.tickSerial||0)+1;
        this.frameDelta=Math.min(Math.max(0,delta),.1);this.sceneDt.clear();
        // 装配同步排在模拟前面：先把发射器摆到角色这一帧的位置，粒子才在这一帧的位置出生。
        // 以前两边各挂一个 AFTER_EXECUTE，谁先谁后看注册顺序，粒子总在上一帧的位置出生。
        if((this.tickSerial&15)===0)this.reconcileStored();
        // 同步里哪一步出错都不能把这一帧的模拟带走（以前见过：一个异常打断整帧，画面停住但作品还在跑）
        for(const fn of this.beforeStep){
            try{fn();}catch(error){const at=this.now();if(!(at-this.syncWarnedAt<1000)){this.syncWarnedAt=at;console.warn('[particles] 发射器同步出错',error);}}
        }
        this.applyEditorPreview();
        this.resyncPhysics();
        this.registry.getCapability('physics')?.particleCoupling?.sync();
        if(this.paused||this.stopped||!this.state.enabled){
            // 粒子关着时预热永远跑不完，等它的「预热并等待」积木会一直挂着
            if(!this.state.enabled)for(const e of this.emitters.values())if(e.prewarming)this.cancelPrewarm(e);
            this.clock.reset();return;
        }
        if(this.sceneClock?.step>0)delta=this.markScenes();
        this.advance(delta);
        this.syncLights();
    }
    /** 前台场景的舞台（没有场景记录时就是那一个舞台）。 */
    foregroundStage(){return this.runtime.getForegroundStage?.()||this.runtime.getTargetForStage?.()||null;}
    /**
     * 这个场景这一步走了多少秒：场景的时钟比上一步多出来的那一截（暂停、不在场上就是 0）。不给舞台 = 前台。
     * 没有时钟（预览）时是这一帧的真实间隔。渐变积木也读它。
     */
    sceneDelta(stage){
        const clock=this.sceneClock;if(!clock||!(clock.step>0))return this.frameDelta;
        const key=stage||this.foregroundStage();if(!key)return this.frameDelta;
        let dt=this.sceneDt.get(key);
        if(dt===undefined){
            // 不直接用 clock.delta：场景离场之后那个数停在最后一步的值上不归零；这里看时间真的走了没有
            const t=clock.now(key),prev=this.sceneSeen.get(key);this.sceneSeen.set(key,t);
            dt=prev===undefined?0:Math.max(0,Math.min(t-prev,clock.delta(key),.1));this.sceneDt.set(key,dt);
        }
        return dt;
    }
    /**
     * 每个发射器归一个场景（建它的人记在 sceneStage 上，没记的算前台）：它的时间是那个场景的时间，
     * 不在前台的场景不画（updatePose 里按 offstage 藏起来）。返回这一步要模拟多少秒——在走的场景走的是同一个数，
     * 不走的那些发射器整个跳过（sceneFrozen）。
     */
    markScenes(){
        const fg=this.foregroundStage(),targets=this.runtime.targets||[];let delta=this.sceneDelta(fg),gone=null,live=null;
        for(const e of this.emitters.values()){
            const stage=e.sceneStage||fg,dt=this.sceneDelta(stage);
            e.offstage=Boolean(fg)&&stage!==fg;e.sceneFrozen=!(dt>0);if(dt>delta)delta=dt;
            // 它的场景离场了（切走、停掉、换了作品）：时间不会再走，飞着的永远落不了地，直接拿掉
            if(e.sceneFrozen&&e.sceneStage){
                let on=(live||=new Map()).get(e.sceneStage);if(on===undefined){on=targets.includes(e.sceneStage);live.set(e.sceneStage,on);}
                if(!on)(gone||=[]).push(e.config.id);
            }
        }
        if(gone)for(const id of gone)this.remove(id);
        return delta;
    }
    /*
     * 粒子当光源：照亮周围（「光照」里的照亮强度 > 0 的层）。每一步把代表点交给光照管线
     * （renderer.lighting.setExtraLights，和场景自己的灯分开存），不投影。没装光照、停着的时候撤掉。
     */
    syncLights(){
        const lighting=this.runtime.renderer?.lighting;
        if(typeof lighting?.setExtraLights!=='function')return;
        const quota=this.runtime[Symbol.for('gandi.lighting.runtime')]?.lighting?.particleLights?.();
        const samples=this.stopped||!this.state.enabled?[]:this.lightSamples(Number.isFinite(quota)?quota:this.state.lightingBudget.maximum);
        if(!samples.length){if(this.lightsShown){lighting.setExtraLights('particles',null);this.lightsShown=false;}return;}
        lighting.setExtraLights('particles',samples.map(s=>({type:'point',x:s.x,y:s.y,color:s.color,intensity:s.intensity,radius:s.radius,
            falloff:s.falloff,height:s.height,sourceRadius:s.sourceRadius,halo:0,shadows:false,owner:'particles'})));
        this.lightsShown=true;
    }
    /**
     * 按真实流逝的时间推进：这一帧过了多久就走多久，超过 1/60 秒切成几个等长的小步。
     *
     * 以前是固定 1/60 秒一步、剩下的留到下一帧：120 帧时一帧走一步、下一帧不走，粒子一顿一顿的；
     * 每帧最多 5 步，时间倍率设 8 实际只有 5 倍（30 帧时只有 2.5 倍），多出来的时间悄悄丢掉。
     * 一帧最长按 0.1 秒算（和运行时的帧间隔上限一致）：切回标签页那一帧不会一下子跳一大截。
     */
    advanceTime(delta,step){
        const accepted=Math.min(Math.max(0,delta),.1);this.clock.droppedTime+=Math.max(0,delta-accepted);
        const total=accepted*this.state.timeScale;if(!(total>0))return 0;
        const count=Math.min(64,Math.max(1,Math.ceil(total*60-1e-9))),dt=total/count;
        for(let n=0;n<count;n++)step(dt);
        return count;
    }
    advance(delta,{single=false,emitterId=null}={}){
        return this.stepFrame.run(()=>this.advanceFrame(delta,{single,emitterId}));
    }
    advanceFrame(delta,{single=false,emitterId=null}={}){
        this.registry.getCapability('physics')?.particleCoupling?.sync();
        if(single){
            const selected=[...this.emitters.values()].filter(e=>e.motionOwner&&(!emitterId||e.config.id===emitterId)),worlds=new Map(selected.map(e=>[e.motionOwner.world,e.motionOwner.manager.controller]));
            const paused=this.paused,stopped=this.stopped,saved=selected.map(e=>[e,e.paused]);
            try{this.paused=this.stopped=false;for(const [e]of saved)e.paused=false;for(const [world,owner]of worlds)owner.stepWorld(world.id);}
            finally{this.paused=paused;this.stopped=stopped;for(const [e,value]of saved)e.paused=value;}
            if(emitterId&&selected.length)return;
        }
        const start=this.now();let changed=false,work=false;
        const quality=this.state.quality,stats=this.renderer?.frameStats;
        // The previous frame already reflects the current multiplier. Apply
        // the budget ratio to that multiplier, otherwise sustained overdraw
        // settles above the requested budget (sqrt of the required rate).
        // 只按填充率降出生率。绘制批次和粒子多少无关（每个发射器固定一两次），拿它压出生率只会
        // 把出生率一路压到下限 5%，粒子再少也回不来。
        const desired=quality.mode==='adaptive'&&stats?Math.max(.05,Math.min(1,this.birthScale*Math.min(1.2,quality.fillScreens/Math.max(stats.fill,.001)))):1;
        this.birthScale=quality.mode==='adaptive'?this.birthScale+(desired-this.birthScale)*(1-Math.exp(-Math.max(0,Math.min(delta,.25))*5)):1;
        for(const e of [...this.emitters.values()]){
            e.rateScale=e.config.collision.enabled?1:this.birthScale;
            const {x,y,angle}=e.pose,hidden=e.hidden,screen=e.screenMatrix,cameraScreen=e.cameraScreen;
            e.frameRevision=e.revision;e.framePrewarming=e.prewarming;const regionRevision=e.regionRevision;this.updatePose(e);if(regionRevision!==e.regionRevision)changed=true;
            if(x!==e.pose.x||y!==e.pose.y||angle!==e.pose.angle||hidden!==e.hidden||cameraScreen!==e.cameraScreen||screen?.some((value,i)=>value!==e.screenMatrix?.[i]))changed=true;
            const c=e.config;
            if(e.retiring&&!e.pool.count&&!e.trailPoints.length){this.remove(e.config.id);changed=true;continue;}
            e.frameWork=!e.paused&&!e.sceneFrozen&&(e.pool.count>0||e.trailPoints.length>0||e.emitting&&!c.eventOnly&&(c.rate>0||c.duration>0||c.trail.mode!=='none'||c.bursts.length>0||c.spawnDistance>0||c.modulate.length>0));
            work ||= !e.motionOwner&&(e.frameWork||e.prewarming);
        }
        if(work||single)this.rebuildColliders();
        if(!single)this.processPrewarm();
        const step=dt=>{
            this.beginStep();
            let available=this.available();
            for(const e of this.emitters.values()){
                if(e.motionOwner||e.prewarming||single&&emitterId&&e.config.id!==emitterId||!single&&(e.sceneFrozen||!e.frameWork&&!e.pool.count))continue;
                const before=e.pool.count,paused=e.paused;if(single)e.paused=false;
                e.step(dt,this.world,available);e.paused=paused;available+=before-e.pool.count-e.transferredThisStep;
            }this.processEvents();this.scripts.flush();this.frame++;
        };
        if(single)step(1/60);else if(work)this.advanceTime(delta,step);
        for(const e of this.emitters.values())if(e.revision!==e.frameRevision||e.prewarming!==e.framePrewarming)changed=true;
        this.regions.prune();this.simulationMs=this.now()-start;if(changed)this.requestDraw();
    }
    lightingRevision(){
        const videos=this.registry.getCapability('lighting')?.videos?.entries;
        return `${this.lightBudget.pending?Math.floor(this.now()/(1000/60)):0}|`+[...this.emitters.values()].map(e=>{
            const a=e.config.appearance,target=a.videoTargetId||this.runtime.targets?.find(t=>t.getName?.()===a.videoTargetName)?.id;
            this.regions.refresh(e);return `${e.revision}:${e.regionRevision||0}:${e.pose.x}:${e.pose.y}:${e.pose.angle}:${e.hidden}:${e.prewarming}:${videos?.get(target)?.frame||0}:${usesScreenCoordinates(e)?cameraSignature(this.runtime.renderer):''}`;
        }).join('|');
    }
    requestDraw(){this.renderRevision=(this.renderRevision||0)+1;this.runtime.requestRedraw?.();if(this.runtime.renderer)this.runtime.renderer.dirty=true;}
    /**
     * 过一会儿把存档写回作品。给了发射器、而它是临时的，就什么都不做。
     *
     * 连续改（积木每帧改参数）时不会每 150ms 都写一次：定时器在最后一次改动后 400ms 才到期，
     * 但最多拖 2 秒 —— 一直在改也至少每 2 秒写一次，运行中存盘拿到的不会太旧。
     */
    save(e=null){
        if(e&&this.isTransient(e))return;
        const now=this.now();this.saveFirst??=now;
        if(this.saveTimer)clearTimeout(this.saveTimer);
        const wait=Math.max(0,Math.min(400,this.saveFirst+2000-now));
        this.saveTimer=setTimeout(()=>{this.saveTimer=null;this.flush();},wait);
    }
    flush(){
        if(this.saveTimer){clearTimeout(this.saveTimer);this.saveTimer=null;}
        this.saveFirst=null;
        if(!this.runtime.gandi||!this.stored)return;
        const configs=this.runtime.gandi.configs||={},prefix=`${CONFIG_KEY}/`;let changed=false;
        const mark=configs[CONFIG_KEY];
        if(!mark||mark.v!==EFFECT_VERSION||Object.keys(mark).length!==1){configs[CONFIG_KEY]={v:EFFECT_VERSION};changed=true;}
        // 旧档那一整块已经转成一个效果一个键了：旧键删掉
        for(const key of LEGACY_CONFIG_KEYS)if(key!==CONFIG_KEY&&Object.hasOwn(configs,key)){delete configs[key];changed=true;}
        for(const [id,asset]of Object.entries(this.state.assets)){
            const key=prefix+id,sig=this.assetSig(asset);
            if(this.storedSig.get(id)===sig&&configs[key]===this.stored.get(id))continue;
            const doc=assetToEffect(asset);configs[key]=doc;this.stored.set(id,doc);this.storedSig.set(id,sig);changed=true;
        }
        for(const key of Object.keys(configs)){
            if(!key.startsWith(prefix)||Object.hasOwn(this.state.assets,key.slice(prefix.length)))continue;
            delete configs[key];this.stored.delete(key.slice(prefix.length));this.storedSig.delete(key.slice(prefix.length));changed=true;
        }
        if(changed)this.runtime.emitProjectChanged?.();
    }
    /** 配置变了：存档（临时发射器不存）、通知编辑器、重画。 */
    changed(e=null){
        this.requestDraw();
        // 克隆体一批批地生出来、删掉，每只都通知一次编辑器就是每帧几十次重渲染；临时的合并成一次
        if(e&&this.isTransient(e)){if(!this.notifyQueued){this.notifyQueued=true;queueMicrotask(()=>{this.notifyQueued=false;this.registry.notify();});}}
        else this.registry.notify();
    }
    /** 只是位置变了：跟着角色走的发射器每帧都这样，只需要重画，别惊动存档和编辑器。 */
    moved(e){if(this.isTransient(e))this.requestDraw();else this.changed(e);}
    /**
     * 按资源建一组自由发射器：主发射器叫 id，其余几层叫 id_<资源里的发射器id>。
     *
     * replace：同名的已经在了就连同它那一组换掉（积木「创建发射器」反复执行时是这个意思）；
     * 否则报错。x / y 给了就把整组平移过去，主发射器落在这一点上。
     */
    create(id,preset='fire',{x,y,replace=false,params}={}){
        id=String(id||'emitter1').trim().slice(0,80);if(!id)throw new Error('发射器 ID 不能为空');
        if(this.emitters.has(id)){if(!replace)throw new Error(`发射器 ${id} 已存在`);this.removeGroup(id);}
        this.groupParams.delete(id);
        if(this.freeEmitterCount()>=LIMITS.emitters)throw new Error('发射器数量已达上限');
        const asset=this._asset(preset)||presetAsset('fire'),configs=instantiateAsset(asset,id,this.emitters.keys(),'_',{params});
        if(this.freeEmitterCount()+configs.length>LIMITS.emitters)throw new Error(`这个粒子需要 ${configs.length} 个发射器，剩余名额不足`);
        const modules=asset.modules||{},remap=new Map();
        const fresh=Object.keys(modules).filter(old=>!Object.hasOwn(this.state.modules,`${id}_${old}`.slice(0,70))).length;
        if(Object.keys(this.state.modules).length+fresh>32)throw Error('脚本模块名额不足');
        // 模块按发射器 id 命名，同一个 id 再建一次就是覆盖同一份，不会越堆越多
        for(const [old,module]of Object.entries(modules)){const name=`${id}_${old}`.slice(0,70);this.scripts.define({...module,id:name});remap.set(old,name);}
        const root=configs.find(c=>c.id===id)||configs[0],dx=x===undefined?0:Number(x)-root.x,dy=y===undefined?0:Number(y)-root.y;
        for(const config of configs){
            if(remap.has(config.script.moduleId))config.script.moduleId=remap.get(config.script.moduleId);
            config.x+=Number.isFinite(dx)?dx:0;config.y+=Number.isFinite(dy)?dy:0;
        }
        this.scripts.withCommandBudget(()=>{
            for(const config of configs){this.state.emitters.push(config);this._instantiate(config,false);}for(const config of configs)this._startEmitter(this.emitters.get(config.id));this.scripts.flush();
        });this.stopped=false;this.changed();return id;
    }
    /** 删掉一组：主发射器，和按它的 id 建出来、同一个资源的那几层。 */
    removeGroup(id){
        const root=this.emitters.get(id);if(!root)return false;
        const asset=root.config.template,prefix=`${id}_`;
        for(const e of [...this.emitters.values()])if(e!==root&&e.config.template===asset&&e.config.id.startsWith(prefix))this.remove(e.config.id);
        return this.remove(id);
    }
    /**
     * 改一组自由发射器（积木「创建发射器」建的）的效果参数：按新的参数值把这一组重新编译一遍，
     * 位置、跟随、图层、开没开保持原样，已经飞出去的粒子不动。
     */
    setGroupParams(id,values){
        id=String(id);const root=this.emitters.get(id);if(!root)throw new Error(`发射器 ${id} 不存在`);
        const asset=resolveAsset(root.config.template,this.state.assets);if(!asset?.params?.length)return false;
        const params={...(this.groupParams.get(id)||{}),...values};this.groupParams.set(id,params);
        const members=[...this.emitters.keys()].filter(k=>k===id||(k.startsWith(id+'_')&&this.emitters.get(k).config.template===asset.id));
        const configs=instantiateAsset(asset,id,[...this.emitters.keys()].filter(k=>!members.includes(k)),'_',{params});
        const fresh=configs.find(c=>c.id===id)||configs[0],dx=root.config.x-fresh.x,dy=root.config.y-fresh.y;
        for(const config of configs){
            const old=this.emitters.get(config.id);if(!old)continue;
            this.upsert({...config,x:config.x+dx,y:config.y+dy,angle:old.config.angle,binding:old.config.binding,order:old.config.order,enabled:old.config.enabled,script:old.config.script});
        }
        return true;
    }
    /**
     * 退场：不再发，已经飞出去的粒子放完再删（advanceFrame 里删）。挂着的角色隐藏、被删时走这里 ——
     * Scratch 里「炸开」的写法就是「立即发射 → 隐藏 → 删除克隆体」，立刻删发射器的话刚放出去的粒子一起没了。
     */
    retire(id){
        const e=this.emitters.get(id);if(!e)return false;
        if(!e.pool.count&&!e.trailPoints.length){return this.remove(id);}
        e.retiring=true;e.emitting=false;e.breakTrail();return true;
    }
    upsert(input){
        const id=String(input?.id||'');if(!id)throw new Error('发射器 ID 不能为空');
        let old=this.emitters.get(id);if(old?.retiring){old.retiring=false;}
        if(old?.config.binding){this.updatePose(old);old=this.emitters.get(id);}
        if(old&&Object.keys(input).every(key=>['id','x','y','angle'].includes(key)))return this.setPosition(id,...['x','y','angle'].map(key=>Object.hasOwn(input,key)?input[key]:old.config[key]));
        const config=normalizeEmitter(merge(old?.config||{},input),id);
        if(old?.config.binding&&input.binding===null){this.detachPose(old,config,!Object.hasOwn(input,'cameraMode'));for(const key of ['x','y','angle'])if(Object.hasOwn(input,key))config[key]=Number(input[key])||0;}
        if(old&&input.script&&Object.hasOwn(input.script,'moduleId')&&input.script.moduleId!==old.config.script.moduleId)config.script.params={...input.script.params};
        if(old){const index=this.state.emitters.findIndex(e=>e.id===id);this.state.emitters[index]=config;
            if(config.binding?.targetId!==old.config.binding?.targetId||config.binding?.targetName!==old.config.binding?.targetName)old.hadBinding=false;
            if(config.binding?.isClone)old.transient=true;
            old.configure(config);this.updatePose(old);this.scripts.attach(old);this.syncFeatureAssets(old);this.syncPhysics(old);
            if(config.binding&&!Object.hasOwn(input,'binding')&&['x','y'].some(key=>Object.hasOwn(input,key)))this.setPosition(id,input.x??config.x,input.y??config.y,config.angle);
            this.changed(old);return config;
        }
        // 装配发射器和自由发射器各有各的名额（LIMITS.rigEmitters / emitters），见 config.js
        if(isPlacedId(id)){if(this.rigEmitterCount()>=LIMITS.rigEmitters)throw new Error('角色上的发射器数量已达上限');}
        else if(this.freeEmitterCount()>=LIMITS.emitters)throw new Error('发射器数量已达上限');
        this.state.emitters.push(config);const e=this._instantiate(config);
        this.changed(e);return config;
    }
    setPosition(id,x,y,angle){
        id=String(id);const e=this.emitters.get(id);
        const finite=v=>Number.isFinite(Number(v))?Number(v):0;x=finite(x);y=finite(y);angle=finite(angle);
        if(!e)return this.upsert({id,x,y,angle});
        if(e.config.binding){this.updatePose(e);if(!this.emitters.has(id))return this.upsert({id,x,y,angle});}
        const c=e.config;if(c.x===x&&c.y===y&&c.angle===angle)return c;
        if(c.binding&&e.boundTarget){
            const target=e.boundTarget,a=(c.binding.rotate?(target.direction??90)-90:0)*Math.PI/180,cs=Math.cos(a),sn=Math.sin(a),dx=x-target.x,dy=y-target.y;
            c.binding.x=dx*cs-dy*sn;c.binding.y=dx*sn+dy*cs;
        }
        // Transform edits leave curves, resources and live particle data intact.
        c.x=x;c.y=y;c.angle=angle;e.revision++;this.updatePose(e);this.moved(e);return c;
    }
    remove(id){
        const e=this.emitters.get(id);if(!e)return false;this.detachPhysics(id);this.physics.removeEmitter(e,true);this.lightBudget.forget(id);this.cancelPrewarm(e);this.renderer?.remove(id);this.emitters.delete(id);this.regions.prune();this.state.emitters=this.state.emitters.filter(c=>c.id!==id);this.changed(e);return true;
    }
    /**
     * 「立即发射 N 个」是把整个效果放一次：主层放 N 颗，同一个效果的其余几层各按自己「爆发」的数量放
     * （爆炸的闪光、烟、碎石跟着火花一起出来）。只由主层带：siblings 的第一项是主层（instantiateAsset）。
     * 没有爆发的层（持续发射的、只由事件生成的）不动。
     */
    burstSiblings(e){
        const ids=Object.values(e.config.siblings||{});if(ids[0]!==e.config.id)return;
        for(const sid of ids.slice(1)){
            const s=this.emitters.get(sid);if(!s||!(s.config.burst>0)||s.config.eventOnly)continue;
            this.updatePose(s);s.spawn(s.config.burst,this.available(),s.pose,s.config.burstEven);
        }
    }
    command(id,action,count=0){
        const e=this.emitters.get(id);if(!e)return false;
        // 命令里跑的脚本回调记在命令那份预算上，不再把这一步的预算整份重置（见 script-runtime）
        return this.scripts.withCommandBudget(()=>this.runCommand(e,id,action,count));
    }
    runCommand(e,id,action,count){
        if(action==='clear'||action==='restart')this.lightBudget.forget(id);
        if(action==='start'){
            /*
             * 已经在发的再「发射」一次不重来：以前每次都把计时清零，「移动时发射」每帧发一次命令，
             * 带时长的循环爆发永远等不到周期结束。
             *
             * 纯爆发的资源（速率 0、只有 burst，比如爆炸、命中爆点）：「发射」就是放一次。以前
             * start 只把 emitting 打开，这类资源点了没反应。开着循环的等周期到了自己放。
             */
            const c=e.config,was=e.emitting&&!e.paused;
            if(!was){e.breakTrail();e.elapsed=0;e.burstState=(c.bursts||[]).map(b=>({next:b.time,done:0}));}
            e.emitting=true;e.paused=false;this.stopped=false;
            if(c.burst>0&&(!was||c.rate<=0&&!(c.duration&&c.loop))){this.updatePose(e);e.spawn(c.burst,this.available(),e.pose,c.burstEven);}
        }
        else if(action==='stop'){e.emitting=false;e.breakTrail();}
        else if(action==='pause'){e.paused=true;e.breakTrail();}
        else if(action==='resume'){if(e.paused)e.breakTrail();e.paused=false;this.stopped=false;}
        else if(action==='clear'){this.cancelPrewarm(e);e.clear();}
        else if(action==='restart'){this.cancelPrewarm(e);e.reset();this.updatePose(e);e.spawn(e.config.burst,this.available(),e.pose,e.config.burstEven);if(e.config.prewarm)this.prewarm(id,e.config.prewarm,{automatic:true});this.stopped=false;}
        else if(action==='burst'){this.updatePose(e);e.spawn(Number(count),this.available(),e.pose,e.config.burstEven);this.burstSiblings(e);this.stopped=false;}
        else if(action==='delete')return this.remove(id);
        else return false;
        this.scripts.flush();this.requestDraw();return true;
    }
    /** 发射器整批关 / 重开过了：让装配层按现在的样子重新记，免得它以为开着的其实关了（或者反过来再开一遍）。 */
    resyncPlaced(){this.emitterRig?.resync?.();this.sceneEmitters?.resync?.();}
    restart(){
        this.scripts.beginStep();
        this.lightBudget.reset();
        this.paused=this.stopped=false;this.lastTime=null;this.clock.reset();this.state.timeScale=1;
        for(const e of this.emitters.values()){this.cancelPrewarm(e);e.reset();}
        for(const e of this.emitters.values()){this.updatePose(e);if(e.config.enabled){e.spawn(e.config.burst,this.available(),e.pose,e.config.burstEven);if(e.config.prewarm)this.prewarm(e.config.id,e.config.prewarm,{automatic:true});}}this.resyncPlaced();this.requestDraw();
    }
    /* ---- 粒子资源（见 config.js 的 normalizeAsset） ---- */
    /** id → 引擎里的资源（内部形状，不对外；对外用 effect(id)）：作品里的优先，其次内置模板、示例；都没有给 null。 */
    _asset(id){return resolveAsset(String(id??''),this.state.assets);}
    /**
     * 效果的名字 ↔ id。积木下拉存的是 id；手打、变量、代码模式里写的是名字。
     * effectIdOf：给 id 原样返回，给名字先找作品里的、再找内置模板；找不到给空串。effectNameOf：id → 名字。
     */
    effectIdOf(text){
        text=String(text??'');if(!text)return '';
        const hit=this._asset(text);if(hit)return hit.id;
        const named=this._assets().find(a=>a.name===text)||presetAssets().find(a=>a.name===text);return named?named.id:'';
    }
    effectNameOf(id){return this._asset(String(id??''))?.name??'';}
    /** 作品里的效果（引擎里的形状，内部用），按名字排。 */
    _assets(){return Object.values(this.state.assets).sort((a,b)=>a.name.localeCompare(b.name,'zh'));}
    /** 编辑器用：检查一行式子（语境 {particle, birth, attributes, params}）、一段代码模块（{code}）。 */
    checkExpression(src,ctx={}){return checkExpression(src,{...ctx,attributes:ctx.attributes??ctx.vars});}
    checkModule(module){return validateModule({id:'check',name:'check',...module});}
    /** 编辑器：检查一段外观着色器 → {ok, problems:[{line,message}], quarantined}；模板；解除隔离。 */
    checkShader(code){return {...checkShaderCode(code),quarantined:shaderQuarantined(code),fused:Boolean(this.renderer?.fusedShaders?.has(code))};}
    shaderTemplates(){return SHADER_TEMPLATES.map(t=>({...t}));}
    releaseShader(code){releaseShader(code);this.renderer?.fusedShaders?.delete(code);}
    /** 舞台上各层外观着色器的错误（编不过 / 太慢被停用 / 被隔离）。 */
    shaderErrors(){return this.renderer?.inspect?.().shaderErrors||[];}
    newAssetId(){let id;do id=`p${Math.random().toString(36).slice(2,8)}`;while(Object.hasOwn(this.state.assets,id)||PRESETS[id]);return id;}
    /** 空白 / 从模板 / 从另一个效果新建一份，返回新 id。 */
    createEffect({from='',name=''}={}){
        if(Object.keys(this.state.assets).length>=LIMITS.assets)throw new Error('效果数量已达上限');
        const source=from?this._asset(from):null,id=this.newAssetId();
        // 空白：一层，只有发射器、持续发射、初始值、外观（「从零开始」：别的模块自己加）
        const base=source?copy(source):{rootId:'main',emitters:[{...this._blankLayer(),id:'main',name:uiText('层 1')}]};
        // 从内置模板、示例新建：层名、说明、小签、代码模块的名字按新建时的界面语言定下来，之后就是作品里的数据了
        if(source?.builtin){
            for(const e of base.emitters||[])if(e.name)e.name=uiText(e.name);
            for(const m of Object.values(base.modules||{}))if(m?.name)m.name=uiText(m.name);
            if(base.description)base.description=uiText(base.description);
            if(base.tags)base.tags=uiText(base.tags);
        }
        delete base.builtin;delete base.example;
        // 名字不和已有的（作品里的、预设）撞：菜单里两个「火焰」分不清哪个是哪个
        const taken=new Set([...Object.values(this.state.assets),...presetAssets()].map(a=>a.name));
        // 模板在界面上的叫法（英文界面是 Fire）也算占着：第一份叫「Fire 2」，和模板分得开
        for(const a of presetAssets())taken.add(uiText(a.name));
        let label=String(name||(source?(source.builtin?uiText(source.name):`${source.name}${uiText(' 副本')}`):uiText('新粒子'))).slice(0,76),unique=label;
        for(let n=2;taken.has(unique);n++)unique=`${label} ${n}`;
        this.state.assets[id]=normalizeAsset({...base,id,name:unique,rev:0},id);
        this.assetChanged(id);return id;
    }
    /**
     * 「从零开始」的一层（新建空白效果、编辑器里加空白的一层都用它）：栈里只有四个固定的/必需的模块，
     * 别的（随寿命变化、重力……）一个都不带 —— 没写进栈的模块编译时按关掉处理，所以就是一颗颗匀速飞出的白点。
     */
    _blankLayer(){return {rate:30,life:[1,1.5],speed:[40,80],spread:40,size:[8,14],
        stack:[{id:'emitter',type:'emitter',on:true},{id:'rate',type:'rate',on:true},{id:'initial',type:'initial',on:true},{id:'look',type:'look',on:true}]};}
    renameEffect(id,name){const a=this.state.assets[id];if(!a)return false;name=String(name||'').trim().slice(0,80);if(!name||name===a.name)return false;this.state.assets[id]={...a,name};this.assetChanged(id,false);return true;}
    moveEffect(id,folder){const a=this.state.assets[id];if(!a)return false;this.state.assets[id]={...a,folder:String(folder||'').slice(0,200)};this.assetChanged(id,false);return true;}
    /** 删掉一个效果。还用着它的发射器什么都不发（界面上标出来）。 */
    deleteEffect(id){if(!Object.hasOwn(this.state.assets,id))return false;delete this.state.assets[id];this.assetChanged(id);return true;}
    /** 挂着这个效果的角色（一个角色挂几件也算一条，count 是件数）。effectUsage 用。 */
    _spritesUsing(id){
        const sprites=[],seen=new Set();
        for(const t of this.runtime.targets||[]){
            if(!t.isOriginal||seen.has(t.sprite))continue;seen.add(t.sprite);
            const n=this.rigItemsUsing?.(t,id)||0;if(n)sprites.push({targetId:t.id,name:t.sprite?.name||'',count:n});
        }
        return sprites;
    }
    /* ---- 效果：文档形状的那组接口，给粒子编辑器、光与粒子页、资源库（形状见 effect-doc.js） ---- */
    /** 引擎里的资源 → 效果文档。按资源对象记住：没改过的效果每次拿到的是同一个文档对象（只读，要改先复制）。 */
    docOf(asset){if(!asset)return null;let doc=this.docCache.get(asset);if(!doc){doc=assetToEffect(asset);this.docCache.set(asset,doc);}return asset.builtin?this._localDoc(doc):doc;}
    /**
     * 内置模板、示例给界面看的那份文档：名字、说明、小签、层名、代码模块名按界面语言说（中文界面、播放器里就是原样）。
     * 只是给人看的：资源本身（_asset）、积木下拉里的字、按名字找效果都不经过这里。每种语言记一份，同一份文档每次拿到同一个对象。
     */
    _localDoc(doc){
        const locale=uiLocale();if(locale.startsWith('zh'))return doc;
        const cache=this.localDocs||(this.localDocs=new WeakMap()),hit=cache.get(doc);if(hit&&hit.locale===locale)return hit.doc;
        const local={...doc,name:uiText(doc.name),...(doc.description?{description:uiText(doc.description)}:{}),...(doc.tags?{tags:uiText(doc.tags)}:{}),
            layers:doc.layers.map(l=>(l.name?{...l,name:uiText(l.name)}:l)),
            code:Object.fromEntries(Object.entries(doc.code||{}).map(([id,m])=>[id,{...m,name:uiText(m.name)}]))};
        cache.set(doc,{locale,doc:local});return local;
    }
    /** id → 效果：作品里的优先，其次内置模板、示例（这两种带 builtin: true）；都没有给 null。 */
    effect(id){return this.docOf(this._asset(id));}
    /** 作品里的效果，按名字排。 */
    listEffects(){return this._assets().map(a=>this.docOf(a));}
    builtinEffects(){return presetAssets().map(a=>this.docOf(a));}
    exampleEffects(){return exampleAssets().map(a=>this.docOf(a));}
    duplicateEffect(id){return this.createEffect({from:id});}
    /** 整份换掉一个效果（编辑器保存）。rev 加一，用它的发射器下一帧按新的重建，飞出去的粒子不动。 */
    updateEffect(id,doc){
        const old=this.state.assets[id];if(!old)throw new Error('效果不存在');
        this.state.assets[id]=effectToAsset({...copy(doc),id,rev:old.rev+1},id);this.assetChanged(id);return this.docOf(this.state.assets[id]);
    }
    /** 编辑器改了结构（加层、删层、加一条力）之后补齐字段、夹范围。 */
    normalizeEffect(doc){return normalizeEffect(doc);}
    /** 「从零开始」的一层：一颗颗匀速飞出的白点，别的都是不起作用的值。 */
    newLayer(name='层 1'){return assetToEffect(normalizeAsset({rootId:'main',emitters:[{...this._blankLayer(),id:'main',name}]},'blank')).layers[0];}
    /** 这个效果会不会自己结束（每一层都不是一直发）。给 id、文档、资源都行。 */
    isFinite(effect){
        const asset=typeof effect==='string'?this._asset(effect):effect&&Array.isArray(effect.layers)?effectToAsset(effect):effect;
        return assetIsFinite(asset);
    }
    /** 发射器的一条写成干净的 v2（新界面写回旧条目之前过一遍，旧键去掉）。 */
    cleanEmitterItem(item){return cleanEmitterItem(item);}
    /**
     * 谁在用这个效果：挂着它的角色、场景里摆的发射器、积木下拉里选了它的角色。
     * 资源库的使用数 = sprites.length + scene + blocks.length。
     */
    effectUsage(id){
        id=String(id);const sprites=this._spritesUsing(id),blocks=[];let scene=0;const seen=new Set();
        for(const t of this.runtime.targets||[]){
            if(t.isStage)scene+=this.sceneItemsUsing?.(t,id)||0;
            if(t.isOriginal===false||seen.has(t.sprite))continue;seen.add(t.sprite);
            const all=t.blocks?._blocks||{};
            for(const key in all){
                const b=all[key];if(!b||b.opcode!==`${ID}_menu_effects`&&b.opcode!==`${ID}_menu_touchEffects`)continue;
                let hit=false;for(const f in b.fields)if(String(b.fields[f]?.value)===id)hit=true;
                if(hit){blocks.push({targetId:t.id,name:t.isStage?'舞台':t.sprite?.name||''});break;}
            }
        }
        return {sprites,scene,blocks};
    }
    /**
     * 作品里每个效果的使用数（和 effectUsage 的 sprites.length + scene + blocks.length 一样算），一次扫完：id → 数。
     * 资源库每次重读都要全部效果的数，逐个调 effectUsage 是「效果数 × 全部积木」—— 八个效果、三万积木的作品一次一百多毫秒（#349）。
     */
    effectUseCounts(){
        const counts=new Map(Object.keys(this.state.assets).map(id=>[id,0])),seen=new Set(),menus=new Set([`${ID}_menu_effects`,`${ID}_menu_touchEffects`]);
        const bump=(id,n)=>counts.set(id,counts.get(id)+n);
        for(const t of this.runtime.targets||[]){
            if(t.isStage)for(const id of counts.keys())bump(id,this.sceneItemsUsing?.(t,id)||0);
            if(t.isOriginal===false||seen.has(t.sprite))continue;seen.add(t.sprite);
            for(const id of counts.keys())if(this.rigItemsUsing?.(t,id))bump(id,1);
            const hit=new Set(),all=t.blocks?._blocks||{};
            for(const key in all){
                const b=all[key];if(!b||!menus.has(b.opcode))continue;
                for(const f in b.fields){const v=String(b.fields[f]?.value);if(counts.has(v))hit.add(v);}
            }
            for(const id of hit)bump(id,1);
        }
        return counts;
    }
    /** 资源变了：存档、通知编辑器。rebuild=false 只是改名 / 挪文件夹，运行中的发射器不用动。 */
    assetChanged(id,rebuild=true,save=true){
        this.assetVersion=(this.assetVersion||0)+1;if(rebuild)this.assetModules.clear();
        if(save)this.save();this.registry.notify();this.requestDraw();
        for(const fn of this.assetListeners)try{fn(id);}catch(error){console.warn('[particles] 资源监听出错',error);}
    }
    /**
     * 脚本模块：作品里的在 state.modules；资源自带的按 `asset:<资源>:<模块>` 引用（装配挂件用），
     * 不写进 state.modules —— 挂件是运行时的，模块跟着资源走。
     */
    moduleOf(id){
        if(Object.hasOwn(this.state.modules,id))return this.state.modules[id];
        if(!String(id).startsWith('asset:'))return null;
        let module=this.assetModules.get(id);if(module!==undefined)return module;
        const at=id.lastIndexOf(':'),asset=this._asset(id.slice(6,at)),source=asset?.modules?.[id.slice(at+1)];
        module=source?{...source,id}:null;this.assetModules.set(id,module);return module;
    }
    setCollider(config){
        const collider=normalizeCollider(config),index=this.state.colliders.findIndex(c=>c.id===collider.id);
        if(index>=0)this.state.colliders[index]=collider;else if(this.state.colliders.length<LIMITS.colliders)this.state.colliders.push(collider);else throw new Error('碰撞体数量已达上限');
        this.changed();return collider;
    }
    exportState(){return JSON.stringify(this.state,null,2);}
    importState(value){
        let parsed;try{parsed=migrateLegacyState(typeof value==='string'?JSON.parse(value):value);}catch(error){return {ok:false,errors:[{path:'$',message:error.message}]};}
        const result=validateConfig(parsed);if(!result.ok)return result;
        this.flush();this.runtime.gandi||={};this.runtime.gandi.configs||={};this.runtime.gandi.configs[CONFIG_KEY]=result.normalized;this.loadState();this.flush();return {ok:true};
    }
    lightSamples(maximum){
        if(this.stopped||!this.state.enabled||this.renderer?.graphics?.state?.blocked||maximum<=0||this.state.lightingBudget.maximum<=0){this.lightBudget.reset();return [];}
        const candidates=[];
        for(const e of this.emitters.values()){
            const entry=this.renderer?.entries.get(e.config.id),config=e.config;
            if(config.lighting.mode==='area'&&this.registry.getCapability('lighting')?.areaLightingAvailable)continue;
            if(e.prewarming||e.hidden||!this.screenOpticsSupported(e)||config.order.mode==='overlay'||entry?.shaded===false||config.lighting.illuminate<=0)continue;
            this.regions.refresh(e);const samples=e.samples(config.lighting.samples,entry?this.renderer.sourceSampler(entry):null);
            if(usesScreenCoordinates(e)){
                const matrix=screenWorldMatrix(this.runtime.renderer);if(!matrix)continue;const signature=cameraSignature(this.runtime.renderer);
                for(const sample of samples){const {x,y}=sample;sample.x=matrix[0]*x+matrix[2]*y+matrix[4];sample.y=matrix[1]*x+matrix[3]*y+matrix[5];sample.screenProjection=signature;}
            }
            candidates.push(...samples.filter(sample=>lightAffectsProjection(sample,this.runtime.renderer?._projection)));
        }
        return this.lightBudget.update(candidates,maximum,this.state.lightingBudget,this.now());
    }
    areaLightSources(){
        if(!this.renderer||this.stopped||!this.state.enabled||this.renderer.graphics?.state?.blocked)return [];
        const result=[],r=this.runtime.renderer,separator=r.layerManager?.shaderSeparators?.[0]?.[2]??Infinity;
        for(const e of this.emitters.values()){
            const c=e.config,entry=this.renderer.entries.get(c.id);if(c.lighting.mode!=='area'||c.lighting.illuminate<=0||!entry||e.prewarming||e.hidden||c.order.mode==='overlay'||!this.screenOpticsSupported(e)||!e.pool.count&&!e.trailPoints.length||r._drawList.indexOf(entry.drawableID)>=separator)continue;
            this.renderer.prepare(entry);this.renderer.configureResources(entry);const texture=this.renderer.textureFor(entry);
            const boundsKey=`${entry.revision}:${usesScreenCoordinates(e)?cameraSignature(r):''}`;
            if(entry.areaBoundsKey!==boundsKey){
                let left=Infinity,right=-Infinity,bottom=Infinity,top=-Infinity;const data=entry.data;
                for(let n=0;n<entry.count;n++){const k=n*(/* inlined export .INSTANCE_STRIDE */16);if(data[k+11]<=.001&&(!data[k+6]||data[k+7]<=.001))continue;const radius=instanceRadius(data,k);left=Math.min(left,data[k]-radius);right=Math.max(right,data[k]+radius);bottom=Math.min(bottom,data[k+1]-radius);top=Math.max(top,data[k+1]+radius);}
                let bounds=Number.isFinite(left)?{left,right,bottom,top}:null;
                if(bounds&&usesScreenCoordinates(e)){
                    const m=screenWorldMatrix(r);if(!m)continue;const corners=[[left,bottom],[left,top],[right,bottom],[right,top]].map(([x,y])=>[m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]]);
                    bounds={left:Math.min(...corners.map(p=>p[0])),right:Math.max(...corners.map(p=>p[0])),bottom:Math.min(...corners.map(p=>p[1])),top:Math.max(...corners.map(p=>p[1]))};
                }entry.areaBounds=bounds;entry.areaBoundsKey=boundsKey;
            }
            if(!entry.areaBounds)continue;
            this.regions.refresh(e);result.push({id:`particles:${c.id}`,ownerId:`particles:${c.id}`,revision:`${e.revision}:${e.regionRevision||0}:${e.pose.x}:${e.pose.y}:${e.pose.angle}:${texture.revision}:${cameraSignature(r)}`,
                bounds:entry.areaBounds,
                layer:c.lighting.layer,radius:c.lighting.radius,height:c.lighting.height,falloff:c.lighting.falloff,intensity:c.lighting.illuminate,priority:c.lighting.priority,shadows:c.lighting.shadows,
                draw:(projection,size,options)=>this.renderer.draw(entry,projection,'emissionSource',{framebufferWidth:size[0],framebufferHeight:size[1],...options})});
        }return result;
    }
    configureLightingBudget(patch){
        this.state.lightingBudget=normalizeState({lightingBudget:{...this.state.lightingBudget,...patch}}).lightingBudget;
        this.changed();return {...this.state.lightingBudget};
    }
    configureQuality(patch){this.state.quality=normalizeState({quality:{...this.state.quality,...patch}}).quality;this.changed();return {...this.state.quality};}
    performanceStatus(){
        const quality=this.state.quality,stats=this.renderer?.frameStats||{},images=this.renderer?.images;
        let imageBytes=0,pixelBytes=0;for(const resource of images?.entries.values()||[]){if(resource.skinId!==null)imageBytes+=resource.width*resource.height*4;pixelBytes+=resource.pixels?.data?.byteLength||0;}
        return {quality:{...quality},backend:this.renderer?.backend,fallbackReason:this.renderer?.fallbackReason,birthScale:this.birthScale,frame:{...stats},imageBytes,pixelBytes,resourceBudgetSupported:images?.version>=2,
            overFill:(stats.fill||0)>quality.fillScreens,overBatches:(stats.drawCalls||0)>quality.batches,overImages:imageBytes>quality.textureMiB*1048576,gpu:this.renderer?.timer?.inspect()||null};
    }
    screenOpticsSupported(e){return !usesScreenCoordinates(e)||this.registry.getCapability('lighting')?.fxScreenSurfacesVersion===1;}
    surfaces(){
        if(!this.renderer?.interceptSupported||this.stopped||!this.state.enabled)return [];
        const result=[],r=this.runtime.renderer,separator=r.layerManager?.shaderSeparators?.[0]?.[2]??Infinity;
        for(const e of this.emitters.values()){
            const c=e.config,entry=this.renderer.entries.get(c.id);
            if(!entry||e.prewarming||e.hidden||!this.screenOpticsSupported(e)||usesScreenCoordinates(e)&&!screenWorldMatrix(r)||c.order.mode==='overlay'||!e.pool.count&&!e.trailPoints.length||r._drawList.indexOf(entry.drawableID)>=separator)continue;
            const target=e.surfaceTarget||=( {id:`particles:${c.id}`,isStage:false,isOriginal:true,visible:true,drawableID:entry.drawableID,effects:{},sprite:{name:c.name},getName:()=>e.config.name} );
            this.regions.refresh(e);target.currentCostume=`${e.revision}:${e.regionRevision||0}:${e.pose.x}:${e.pose.y}:${e.pose.angle}:${this.renderer.textureFor(entry).revision}:${usesScreenCoordinates(e)?cameraSignature(r):''}`;
            target.fxSurface={revision:target.currentCostume,
                material:{enabled:c.lighting.occlude,participatesInLighting:c.lighting.receive,affectsLayers:c.lighting.affectsLayers,transmission:c.lighting.transmission,staticOccluder:false},
                textureLight:{enabled:c.lighting.glow>0,intensity:c.lighting.glow,coreVisibility:1,layer:c.lighting.layer,radius:c.lighting.radius,samples:c.lighting.samples},
                normal:Boolean(entry.normal?.ready),normalResource:entry.normal,
                normalBasis:usesScreenCoordinates(e)?(projection,size)=>this.renderer.normalBasisFor(entry,projection,size):null,
                withFallbackNormal:callback=>this.renderer.withFallbackNormal(entry,callback),
                prepareFallback:()=>this.renderer.prepareFallback(entry)};
            result.push(target);
        }return result;
    }
    emitterStatus(id){
        const e=this.emitters.get(id);if(!e)return null;
        const lighting=this.registry.getCapability('lighting'),requested=e.config.lighting.illuminate>0?e.config.lighting.samples:0;
        const graphicsBlocked=Boolean(this.renderer?.graphics?.state?.blocked||lighting?.graphics?.state?.blocked);
        const linked=Boolean(lighting?.state.enabled&&this.state.enabled&&!this.stopped&&!graphicsBlocked);
        const allocated=linked?(lighting._activeTextureEmitters||[]).filter(sample=>sample.sourceTargetId===`particles:${id}`).length:0;
        const excluded=e.config.order.mode==='overlay'||this.renderer?.entries.get(id)?.shaded===false;
        const area=e.config.lighting.mode==='area'&&lighting?.areaLightingAvailable,areaActive=lighting?._activeAreaSources?.some(s=>s.id===`particles:${id}`);
        return {id,count:e.pool.count,emitting:e.emitting,paused:e.paused||this.paused,events:e.events.count,recycled:e.recycled,
            physics:this.registry.getCapability('physics')?.particleCoupling?.status(id)||{state:'unlinked',mode:'none',points:0,error:''},
            camera:{mode:e.config.cameraMode,effective:usesScreenCoordinates(e)?'unfollow':'follow',installed:Boolean(this.runtime.ext_GandiKamera)},
            transition:{state:this.transitionState(e),targetId:e.config.transition.targetId,targetName:this.emitters.get(e.config.transition.targetId)?.config.name||''},
            script:e.script?.status()||{active:false,reason:e.config.script.moduleId?'模块不存在':'未绑定'},
            region:{status:e.region?.status||'none',targetName:e.config.region.targetName,spawn:e.config.region.spawn,render:e.config.region.render,threshold:e.config.region.threshold},
            recycling:{requested:e.config.environment.recycle,active:Boolean(e.recycleView),collisionExcluded:e.config.collision.enabled,occlusionExcluded:e.config.lighting.occlude},
            prewarmProgress:e.motionOwner?.world?.prewarmStatus?.().prewarmProgress??(e.prewarmTotal?1-e.prewarmRemaining/e.prewarmTotal:1),
            state:e.motionOwner?.world?.prewarmTask?'prewarming':this.stopped||!this.state.enabled?'disabled':e.prewarming?'prewarming':e.paused||this.paused?'paused':e.emitting?'emitting':e.pool.count||e.trailPoints.length?'draining':'idle',
            binding:this.target(e.config.binding)?.getName?.()||e.config.binding?.targetName||'',
            lighting:{installed:Boolean(lighting),enabled:Boolean(lighting?.state.enabled),requested,allocated,
                state:graphicsBlocked?'graphics-unavailable':!lighting?'standalone':!lighting.state.enabled?'disabled':excluded?'foreground':!this.screenOpticsSupported(e)?'screen-unsupported':!requested?'no-illumination':!e.pool.count&&!e.trailPoints.length?'idle':area?(areaActive?'area':'area-budget'):allocated?'linked':'no-slots'}};
    }
    inspect(){return {version:this.version,build:this.build,scripts:this.scripts.inspect(),regions:this.regions.inspect(),protocol:this.registry.inspect?.().protocol||null,enabled:this.state.enabled,paused:this.paused,stopped:this.stopped,frame:this.frame,particles:this.total(),
        simulationMs:this.simulationMs,droppedTime:this.clock.droppedTime,performance:this.performanceStatus(),lightingBudget:{...this.state.lightingBudget,allocated:this.lightBudget.selected.length,settling:this.lightBudget.pending},renderer:this.renderer?.inspect()||null,
        lighting:Boolean(this.registry.getCapability('lighting')),emitters:[...this.emitters.values()].map(e=>({id:e.config.id,name:e.config.name,count:e.pool.count,
            emitting:e.emitting,paused:e.paused,layer:e.config.lighting.layer,order:e.config.order.mode,dropped:e.dropped,recycled:e.recycled,events:e.events.count,droppedEvents:e.events.dropped,
            prewarming:Boolean(e.prewarming||e.motionOwner?.world?.prewarmTask),prewarmProgress:this.emitterStatus(e.config.id).prewarmProgress,collisionLimited:e.collisionLimited,lighting:this.emitterStatus(e.config.id).lighting,config:redact(e.config)}))};}
    dispose(){
        this.regions.clear();
        this.scripts.clear();
        if(this.disposed)return;this.disposed=true;this.frameLease.release();this.flush();
        // 交给光照的灯、接进物理的发射器都撤掉
        try{this.runtime.renderer?.lighting?.setExtraLights?.('particles',null);}catch{}
        for(const id of this.physicsAttached)try{this.physicsLink()?.detach(id);}catch{}this.physicsAttached.clear();for(const [event,fn]of this.events)this.runtime.off?.(event,fn);
        for(const e of this.emitters.values()){this.physics.removeEmitter(e);this.cancelPrewarm(e);}this.unregisterEditor?.();this.unregister?.();this.renderer?.dispose();this.emitters.clear();
    }
}
