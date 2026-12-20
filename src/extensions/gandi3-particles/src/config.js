import {normalizeScript, normalizeModules, validateModule} from '@gandi-engine/fx-core/src/script/script-model.js';
import {normalizeParams, normalizeStack, normalizeBind, normalizeExprs} from './authoring.js';
import {normalizeFrames, FRAME_MODES, MAX_FRAMES} from './frames.js';

const VERSION=1;
const BUILD=163;
// 扩展 id 只写在这一处：opcode 前缀、存档键、翻译键都从它来。要改名改这一行。
export const ID='gandiParticles';
export const NAME='Gandi 粒子系统';
// 作品里存效果的键：扩展 id 首字母小写；每个效果一个键 `<键>/<效果 id>`（见 controller.readStored）
export const CONFIG_KEY=ID[0].toLowerCase()+ID.slice(1);
// 旧档（v1）那一整块存在这个键下。只读：读进来转一次，下一次存档时删掉
export const LEGACY_CONFIG_KEYS=['witcatParticles'];
// emitters 只数作者建的自由发射器；装配在角色 / 克隆体上的（rig:）另算 rigEmitters ——
// 弹幕作品一屏几百个克隆体，每只一个发射器，和 64 个自由发射器挤一个名额就是全体失灵。
/** 编辑器放出来的发射器（挂在角色上 rig:…、放在场景里 scene:…）：临时的，不进存档，占角色发射器的名额。 */
export const isPlacedId = id => {
    const s = String(id);
    return s.startsWith('rig:') || s.startsWith('scene:');
};

export const LIMITS={emitters:64,rigEmitters:2048,particles:10000,perEmitter:10000,events:1024,colliders:256,assets:128,assetEmitters:16};
export const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
export const number=(x,fallback=0)=>Number.isFinite(Number(x))?Number(x):fallback;
export const copy=value=>{if(Array.isArray(value))return value.map(copy);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,copy(v)]));return value;};
const enumValue=(v,values,fallback)=>values.includes(v)?v:fallback;
const color=v=>/^#[0-9a-f]{6}$/i.test(String(v))?String(v).toLowerCase():'#ffffff';
export const rgb=v=>[1,3,5].map(i=>parseInt(color(v).slice(i,i+2),16)/255);
const range=(v,fallback,min,max)=>{
    const a=clamp(number(Array.isArray(v)?v[0]:v,fallback[0]),min,max);
    const b=clamp(number(Array.isArray(v)?v[1]:v,fallback[1]),min,max);return [Math.min(a,b),Math.max(a,b)];
};
const curve=(v,fallback,min=-100000,max=100000)=>{
    const points=Array.isArray(v)?v.filter(x=>Array.isArray(x)&&x.length>=2).slice(0,32):fallback;
    const sorted=points.map(([t,n])=>[clamp(number(t),0,1),clamp(number(n),min,max)]).sort((a,b)=>a[0]-b[0]);
    return sorted.length?sorted:copy(fallback);
};
export const sampleCurve=(points,t)=>{
    if(t<=points[0][0])return points[0][1];
    for(let i=1;i<points.length;i++)if(t<=points[i][0]){const a=points[i-1],b=points[i];return a[1]+(b[1]-a[1])*clamp((t-a[0])/Math.max(b[0]-a[0],1e-9),0,1);}
    return points.at(-1)[1];
};
const gradient=(v)=>{
    const points=Array.isArray(v)?v.filter(x=>Array.isArray(x)&&x.length>=2).slice(0,16):[[0,'#ffffff'],[1,'#ffffff']];
    return points.length?points.map(([t,c])=>[clamp(number(t),0,1),color(c)]).sort((a,b)=>a[0]-b[0]):[[0,'#ffffff']];
};
const affected=v=>v==='all'||v===undefined?'all':[...new Set((Array.isArray(v)?v:String(v).split(/[,，\s]+/)).map(Number).filter(n=>Number.isInteger(n)&&n>=1&&n<=16))].sort((a,b)=>a-b);
/*
 * 物理：这一层要不要接进物理世界，和交给物理的那份参数（物理扩展的 particleCoupling.attach 定义
 * 并校验这些字段，这里只挑出普通的值原样存着）。point.maximum 默认 200：一个物理世界总共
 * 一万个点，五十只克隆体每只五百个会直接超预算。
 */
// liquid：接哪种液体，写液体的名字（物理那边按名字认；旧档里的 liquidGroup 是内部 id，不认了）
const PHYSICS_KEYS=['world','mode','liquid','radiusMode','radiusScale','speedCurve','rotationCurve','exitVelocity'];
const normalizePhysics=v=>{
    const input=v&&typeof v==='object'?v:{},out={enabled:Boolean(input.enabled)};
    for(const key of PHYSICS_KEYS)if(['string','number'].includes(typeof input[key])&&input[key]!=='')out[key]=input[key];
    const point={};
    if(input.point&&typeof input.point==='object')for(const [key,value]of Object.entries(input.point))if(['__proto__','prototype','constructor'].includes(key))continue;else if(['number','string','boolean'].includes(typeof value))point[key]=value;else if(Array.isArray(value)&&value.length<=16&&value.every(Number.isInteger))point[key]=[...value];
    if(point.maximum===undefined)point.maximum=200;
    out.point=point;
    return out;
};
/** 能随发射器时间变化的字段（simulation.js 的 prepareModulate 读这些）。 */
export const MODULATE_PATHS=['rate','speed','life','size','direction','spread','rotation','spin','motion.gravityX','motion.gravityY','motion.windX','motion.windY','motion.drag','motion.noise','shape.width','shape.height'];
const RANGE_PATHS=['speed','life','size','rotation','spin'];
const normalizeModulate=v=>(Array.isArray(v)?v:[]).filter(it=>it&&MODULATE_PATHS.includes(it.path)).slice(0,16)
    .filter((it,i,a)=>a.findIndex(x=>x.path===it.path)===i)
    .map(it=>({path:it.path,keys:curve(it.keys,[[0,1],[1,1]]),mode:enumValue(it.mode,['set','mul','expr'],RANGE_PATHS.includes(it.path)?'mul':'set'),
        cycle:clamp(number(it.cycle,5),.05,3600),repeat:it.repeat!==false,...(it.mode==='expr'?{expr:String(it.expr||'').slice(0,2000)}:{})}));
/*
 * 实例化时带进来、只在运行时用的几样（编辑层 compileLayer 写的）：这一只的效果参数值、参数表（表达式按名字
 * 找参数）、同一个效果里各层的实际 id（脚本 ctx.emit('烟') 按层名找）。
 */
const plainMap=(v,test,max=64)=>{const out={};if(v&&typeof v==='object'&&!Array.isArray(v))for(const [k,x]of Object.entries(v).slice(0,max))if(!['__proto__','prototype','constructor'].includes(k)&&test(x))out[k]=x;return out;};
const normalizeParamDefs=v=>(Array.isArray(v)?v:[]).slice(0,16).filter(p=>p&&typeof p.id==='string').map(p=>({id:p.id.slice(0,40),name:String(p.name||p.id).slice(0,40),type:enumValue(p.type,['number','color','bool'],'number'),default:p.default}));
/*
 * 二期：一列一列的东西（定时爆发、力、设置属性、事件）。每一项有自己的 id（模块栈按它对上），
 * 数值都夹在引擎受得了的范围里。
 */
const itemId=(v,prefix,i)=>String(v?.id||`${prefix}${i+1}`).replace(/[^A-Za-z0-9_\-\u4e00-\u9fff]/g,'').slice(0,40)||`${prefix}${i+1}`;
const uniqueItems=list=>list.filter((it,i,a)=>a.findIndex(x=>x.id===it.id)===i);
const listOf=(v,max)=>(Array.isArray(v)?v:[]).filter(x=>x&&typeof x==='object').slice(0,max);
export const normalizeBursts=v=>uniqueItems(listOf(v,16).map((b,i)=>({id:itemId(b,'burst',i),time:clamp(number(b.time),0,86400),
    count:Math.round(clamp(number(b.count,30),0,LIMITS.perEmitter)),cycles:Math.round(clamp(number(b.cycles,1),0,100000)),
    interval:clamp(number(b.interval,1),.01,86400),probability:clamp(number(b.probability,1),0,1),even:Boolean(b.even)})));
export const FORCE_TYPES=['curl','vortex','attract','limit','flow','drag','turbulence'];
export const normalizeForces=v=>uniqueItems(listOf(v,16).filter(f=>FORCE_TYPES.includes(f.type)).map((f,i)=>({id:itemId(f,f.type,i),type:f.type,
    strength:clamp(number(f.strength,f.type==='limit'?200:60),-100000,100000),
    x:clamp(number(f.x),-100000,100000),y:clamp(number(f.y),-100000,100000),
    radius:clamp(number(f.radius,f.type==='curl'?0:160),0,100000),falloff:enumValue(f.falloff,['none','linear','smooth'],'linear'),
    scale:clamp(number(f.scale,.02),.0001,10),speed:clamp(number(f.speed,.5),0,100),pull:clamp(number(f.pull),-100000,100000),
    target:enumValue(f.target,['point','mouse','sprite'],'point'),sprite:String(f.sprite||'').slice(0,80),
    source:String(f.source||'').slice(0,20000),width:clamp(number(f.width,480),1,100000),height:clamp(number(f.height,360),1,100000),
    seed:(number(f.seed,7)>>>0)||1})));
export const SETTER_TARGETS=['size','opacity','color','speed','rotation','spin','vx','vy','life'];
const setterSource=s=>{
    const v=s&&typeof s==='object'?s:{};
    const mode=enumValue(v.mode,['const','random','curve','curve2','gradient','expr'],'const');
    return {mode,value:clamp(number(v.value,1),-1e6,1e6),min:clamp(number(v.min),-1e6,1e6),max:clamp(number(v.max,1),-1e6,1e6),
        keys:curve(v.keys,[[0,1],[1,0]],-1e6,1e6),keys2:curve(v.keys2,[[0,1],[1,1]],-1e6,1e6),stops:gradient(v.stops),
        over:typeof v.over==='string'&&/^(progress|age|speed|time|random|attr:[A-Za-z0-9_\u4e00-\u9fff]{1,40})$/.test(v.over)?v.over:'progress',
        span:clamp(number(v.span,1),.0001,1e6),expr:String(v.expr||'').slice(0,2000)};
};
export const normalizeSetters=v=>uniqueItems(listOf(v,32).map((s,i)=>{
    const target=typeof s.target==='string'&&(SETTER_TARGETS.includes(s.target)||/^attr:[A-Za-z0-9_\u4e00-\u9fff]{1,40}$/.test(s.target))?s.target:'size';
    return {id:itemId(s,'set',i),stage:enumValue(s.stage,['init','update'],'update'),target,op:enumValue(s.op,['set','add','mul'],'set'),source:setterSource(s.source),...(['look','motion','custom'].includes(s.group)?{group:s.group}:{})};
}));
export const EVENT_KINDS=['birth','death','collision','interval','distance'];
export const normalizeEvents=v=>uniqueItems(listOf(v,16).map((e,i)=>({id:itemId(e,'event',i),on:enumValue(e.on,EVENT_KINDS,'death'),
    every:clamp(number(e.every,e.on==='distance'?20:.5),.01,100000),target:String(e.target||'').slice(0,80),
    count:Math.round(clamp(number(e.count,8),0,1000)),probability:clamp(number(e.probability,1),0,1),
    inheritVelocity:clamp(number(e.inheritVelocity,0),-10,10),inheritColor:Boolean(e.inheritColor),inheritSize:Boolean(e.inheritSize),
    inheritAttributes:e.inheritAttributes!==false,broadcast:String(e.broadcast||'').slice(0,80)})));
/** 自定义粒子属性：一个效果最多 16 个数，按 id 找。 */
export const normalizeAttributes=v=>uniqueItems(listOf(v,16).map((a,i)=>({id:String(a.id||`attr${i+1}`).replace(/[^A-Za-z0-9_\u4e00-\u9fff]/g,'').slice(0,40)||`attr${i+1}`,
    name:String(a.name||a.id||`属性${i+1}`).slice(0,40),default:clamp(number(a.default),-1e6,1e6),shader:Boolean(a.shader)})));
export const normalizeEmitter=(input={},id='emitter1')=>{
    const v=input&&typeof input==='object'?input:{},motion=v.motion||{},shape=v.shape||{},appearance=v.appearance||{},light=v.lighting||{},collision=v.collision||{},trail=v.trail||{},environment=v.environment||{},transition=v.transition||{};
    return {
        id:String(v.id||id).trim().slice(0,80)||id,name:String(v.name||v.id||id).slice(0,80),template:String(v.template||'custom'),
        enabled:v.enabled!==false,x:number(v.x),y:number(v.y),angle:number(v.angle),
        space:enumValue(v.space,['world','local','screen'],'world'),
        cameraMode:enumValue(v.cameraMode,['auto','follow','unfollow'],'auto'),
        script:normalizeScript(v.script),
        region:{targetId:String(v.region?.targetId||''),targetName:String(v.region?.targetName||''),isClone:Boolean(v.region?.isClone),spawn:Boolean(v.region?.spawn),render:Boolean(v.region?.render),threshold:clamp(number(v.region?.threshold,.01),0,1)},
        binding:v.binding?{targetId:String(v.binding.targetId||''),targetName:String(v.binding.targetName||''),isClone:Boolean(v.binding.isClone),
            x:number(v.binding.x),y:number(v.binding.y),rotate:Boolean(v.binding.rotate),onDelete:enumValue(v.binding.onDelete,['detach','delete'],'detach')}:null,
        order:{mode:enumValue(v.order?.mode,['back','front','before','after','overlay'],'front'),targetId:String(v.order?.targetId||''),targetName:String(v.order?.targetName||'')},
        rate:clamp(number(v.rate,80),0,20000),burst:Math.round(clamp(number(v.burst),0,LIMITS.perEmitter)),burstEven:Boolean(v.burstEven),
        duration:clamp(number(v.duration),0,86400),loop:v.loop!==false,prewarm:clamp(number(v.prewarm),0,20),
        maximum:Math.round(clamp(number(v.maximum,1000),1,LIMITS.perEmitter)),seed:(number(v.seed,12345)>>>0)||1,
        life:range(v.life,[1,2],.01,120),speed:range(v.speed,[20,60],-10000,10000),direction:number(v.direction),spread:clamp(number(v.spread,30),0,360),
        size:range(v.size,[8,16],.01,2048),rotation:range(v.rotation,[0,360],-36000,36000),spin:range(v.spin,[0,0],-36000,36000),
        shape:{type:enumValue(shape.type,['point','line','circle','ring','rectangle','arc','image','text','path'],'point'),width:clamp(number(shape.width,80),0,100000),
            height:clamp(number(shape.height,80),0,100000),edge:Boolean(shape.edge),followCamera:Boolean(shape.followCamera),
            arc:clamp(number(shape.arc,90),0,360),arcStart:clamp(number(shape.arcStart,-45),-36000,36000),
            source:String(shape.source||'').slice(0,20000),text:String(shape.text||'Gandi').slice(0,200),font:String(shape.font||'sans-serif').slice(0,80),
            mode:enumValue(shape.mode,['fill','edge'],'fill'),orient:enumValue(shape.orient,['none','normal','tangent'],'none'),takeColor:Boolean(shape.takeColor),
            points:(Array.isArray(shape.points)?shape.points:[]).filter(q=>Array.isArray(q)&&q.length>=2).slice(0,256).map(([x,y])=>[clamp(number(x),-100000,100000),clamp(number(y),-100000,100000)]),
            closed:Boolean(shape.closed)},
        environment:{recycle:Boolean(environment.recycle),margin:clamp(number(environment.margin,160),0,10000),delay:clamp(number(environment.delay,.5),0,30)},
        motion:{gravityX:clamp(number(motion.gravityX),-10000,10000),gravityY:clamp(number(motion.gravityY),-10000,10000),
            windX:clamp(number(motion.windX),-10000,10000),windY:clamp(number(motion.windY),-10000,10000),
            drag:clamp(number(motion.drag),0,100),noise:clamp(number(motion.noise),0,1000),frequency:clamp(number(motion.frequency,1),0,100)},
        appearance:{source:String(appearance.source||''),normalSource:String(appearance.normalSource||''),videoTargetId:String(appearance.videoTargetId||''),videoTargetName:String(appearance.videoTargetName||''),
            primitive:enumValue(appearance.primitive,['soft','circle','square','streak','flame','ring','star','spark'],'soft'),blend:enumValue(appearance.blend,['alpha','add','multiply','screen','distort'],'alpha'),
            orient:enumValue(appearance.orient,['fixed','velocity','stretch'],'fixed'),stretch:clamp(number(appearance.stretch,.02),0,10),
            frameMode:enumValue(appearance.frameMode,FRAME_MODES,'fps'),frameBlend:Boolean(appearance.frameBlend),
            // 多张造型的序列帧（frames.js）：两帧以上才起作用，这时 columns / rows 不看
            frames:normalizeFrames(appearance.frames),
            sources:(Array.isArray(appearance.sources)?appearance.sources:[]).map(String).filter(Boolean).slice(0,16),
            // 外观着色器（用户写的 look()，见 shaders.js）；扭曲（混合方式 distort）的强度
            shader:{enabled:Boolean(appearance.shader?.enabled),code:String(appearance.shader?.code||'').slice(0,8192)},
            distort:clamp(number(appearance.distort,16),0,200),
            columns:Math.round(clamp(number(appearance.columns,1),1,64)),rows:Math.round(clamp(number(appearance.rows,1),1,64)),
            fps:clamp(number(appearance.fps,12),0,120),randomFrame:Boolean(appearance.randomFrame),aspect:clamp(number(appearance.aspect,1),.02,50),
            normalStrength:clamp(number(appearance.normalStrength,1),0,4),flipY:Boolean(appearance.flipY)},
        curves:{size:curve(v.curves?.size,[[0,1],[1,0]],0,20),alpha:curve(v.curves?.alpha,[[0,1],[1,0]],0,1),
            speed:curve(v.curves?.speed,[[0,1],[1,1]],0,20),rotation:curve(v.curves?.rotation,[[0,0],[1,0]],-36000,36000),color:gradient(v.curves?.color)},
        lighting:{mode:enumValue(light.mode,['area','points'],'area'),shadows:light.shadows!==false,receive:light.receive!==false,glow:clamp(number(light.glow),0,8),illuminate:clamp(number(light.illuminate),0,8),
            radius:clamp(number(light.radius,120),1,100000),height:clamp(number(light.height,20),-100000,100000),falloff:clamp(number(light.falloff,2),.1,16),
            layer:Math.round(clamp(number(light.layer,1),1,16)),affectsLayers:affected(light.affectsLayers),
            samples:Math.round(clamp(number(light.samples,1),1,2)),priority:clamp(number(light.priority),-100,100),
            occlude:Boolean(light.occlude),transmission:clamp(number(light.transmission),0,1)},
        transition:{enabled:Boolean(transition.enabled),targetId:String(transition.targetId||'').trim().slice(0,80),
            unit:enumValue(transition.unit,['life','seconds'],'life'),at:clamp(number(transition.at,.8),0,transition.unit==='seconds'?120:1),
            probability:clamp(number(transition.probability,1),0,1),inheritVelocity:clamp(number(transition.inheritVelocity,1),0,1),inheritSize:Boolean(transition.inheritSize)},
        collision:{enabled:Boolean(collision.enabled),mask:(number(collision.mask,65535)>>>0)&65535,
            radius:clamp(number(collision.radius,2),0,1000),response:enumValue(collision.response,['die','bounce','pierce'],'die'),
            restitution:clamp(number(collision.restitution,.7),0,2),pierce:Math.round(clamp(number(collision.pierce,1),0,100)),
            // 撞不撞舞台边缘（画面的四条边）；别的碰撞对象以后加
            edge:collision.edge!==false},
        trail:{mode:enumValue(trail.mode,['none','particles','ribbon','each'],'none'),segments:Math.round(clamp(number(trail.segments,10),2,32)),spacing:clamp(number(trail.spacing,8),.1,1000),
            lifetime:clamp(number(trail.lifetime,.6),.01,30),width:clamp(number(trail.width,8),.1,1000),breakDistance:clamp(number(trail.breakDistance,200),1,100000)},
        physics:normalizePhysics(v.physics),
        modulate:normalizeModulate(v.modulate),
        bursts:normalizeBursts(v.bursts),spawnDistance:clamp(number(v.spawnDistance),0,100000),eventOnly:Boolean(v.eventOnly),
        forces:normalizeForces(v.forces),setters:normalizeSetters(v.setters),events:normalizeEvents(v.events),
        attributes:normalizeAttributes(v.attributes),
        paramValues:plainMap(v.paramValues,x=>['number','string','boolean'].includes(typeof x)),
        paramDefs:normalizeParamDefs(v.paramDefs),
        siblings:plainMap(v.siblings,x=>typeof x==='string')
    };
};
export const normalizeCollider=(v={})=>({id:String(v.id||'collider'),type:enumValue(v.type,['rectangle','circle','line','bounds','target'],'rectangle'),
    x:number(v.x),y:number(v.y),width:Math.abs(number(v.width,100)),height:Math.abs(number(v.height,100)),
    x2:number(v.x2,100),y2:number(v.y2),radius:Math.abs(number(v.radius,30)),group:(number(v.group,1)>>>0)&65535,
    enabled:v.enabled!==false,targetId:String(v.targetId||''),targetName:String(v.targetName||'')});
/*
 * 粒子资源：一团效果 = 一组发射器（主发射器 + 经「转换」接出去的二段发射器）。
 *
 * 装配挂件和积木按 id 引用它，改名不断。id 一旦定了就不变；rev 每次保存加一，运行中的
 * 发射器看到 rev 变了就按新参数重建。发射器在资源里的 id（main、smoke……）只在这个资源
 * 里有意义，实例化时换成真正的发射器 id（见 presets.js 的 instantiateAsset）。
 */
export const ASSET_ID=/^[A-Za-z0-9_\-\u4e00-\u9fff]{1,80}$/;
export const normalizeAsset=(v={},id='asset1')=>{
    const input=v&&typeof v==='object'?v:{};
    const list=(Array.isArray(input.emitters)?input.emitters:[input]).slice(0,LIMITS.assetEmitters);
    // 编辑层（authoring.js）：效果参数表，每层的模块栈和参数绑定。只给编辑器和实例化用，运行时配置里没有。
    const params=normalizeParams(input.params);
    const layer=(e,i)=>{const config=normalizeEmitter(e,`part${i+1}`);return {...config,stack:normalizeStack(e?.stack,config),bind:normalizeBind(e?.bind,params),exprs:normalizeExprs(e?.exprs)};};
    const emitters=list.map(layer).filter((e,i,a)=>a.findIndex(x=>x.id===e.id)===i);
    if(!emitters.length)emitters.push(layer({},0));
    const rootId=emitters.some(e=>e.id===input.rootId)?String(input.rootId):emitters[0].id;
    return {id:String(input.id||id).slice(0,80),name:String(input.name||id).slice(0,80),folder:String(input.folder||'').slice(0,200),
        rootId,emitters,params,attributes:normalizeAttributes(input.attributes),...(input.modules&&Object.keys(input.modules).length?{modules:normalizeModules(input.modules)}:{}),
        ...(input.description?{description:String(input.description).slice(0,200)}:{}),
        // 缩略图、编辑器刚打开时取第几秒（烟花这种要等一会儿才好看）
        ...(input.thumbTime!==undefined&&Number.isFinite(Number(input.thumbTime))?{thumbTime:clamp(number(input.thumbTime),0,20)}:{}),...(input.tags?{tags:String(input.tags).slice(0,40)}:{}),
        rev:Math.max(0,Math.floor(number(input.rev,0)))};
};
/**
 * 作品里的全部粒子资源。
 *
 * 旧作品的 templates 读一次就转成 assets，之后不再写 templates。转换时资源 id 就用原来的
 * 模板名：装配挂件原来按模板名引用，这样读档后照样找得到，不用改物体上的数据。
 */
export const normalizeAssets=(assets,legacy)=>{
    const out={};
    const add=(id,value)=>{if(Object.keys(out).length>=LIMITS.assets||!id||Object.hasOwn(out,id))return;out[id]=normalizeAsset({...value,id},id);};
    for(const [id,value]of Object.entries(assets&&typeof assets==='object'?assets:{}))add(String(id).slice(0,80),value);
    for(const [name,t]of Object.entries(legacy&&typeof legacy==='object'?legacy:{})){
        const id=String(name).slice(0,80);
        if(Array.isArray(t?.emitters))add(id,{name:t.name||name,rootId:t.rootId,emitters:t.emitters,modules:t.modules});
        else if(t&&typeof t==='object')add(id,{name,rootId:'main',emitters:[{...t,id:'main'}]});
    }
    return out;
};
export const normalizeState=(v={})=>({version:VERSION,enabled:v.enabled!==false,timeScale:clamp(number(v.timeScale,1),0,8),
    modules:normalizeModules(v.modules),
    maximum:Math.round(clamp(number(v.maximum,10000),1,LIMITS.particles)),
    lightingBudget:{maximum:Math.round(clamp(number(v.lightingBudget?.maximum,32),0,64)),hysteresis:clamp(number(v.lightingBudget?.hysteresis,.2),0,1),smoothingMs:clamp(number(v.lightingBudget?.smoothingMs,80),0,500)},
    quality:{mode:enumValue(v.quality?.mode,['fixed','adaptive'],'fixed'),culling:v.quality?.culling!==false,gpuTiming:v.quality?.gpuTiming===true,
        fillScreens:clamp(number(v.quality?.fillScreens,8),.1,1000),batches:Math.round(clamp(number(v.quality?.batches,128),1,4096)),textureMiB:clamp(number(v.quality?.textureMiB,256),1,4096)},
    emitters:(Array.isArray(v.emitters)?v.emitters:[]).slice(0,LIMITS.emitters).map((e,i)=>normalizeEmitter(e,`emitter${i+1}`)).filter((e,i,a)=>a.findIndex(x=>x.id===e.id)===i),
    assets:normalizeAssets(v.assets,v.templates),
    colliders:(Array.isArray(v.colliders)?v.colliders:[]).slice(0,LIMITS.colliders).map(normalizeCollider)});
export const validateConfig=value=>{
    let parsed=value;try{if(typeof parsed==='string')parsed=JSON.parse(parsed);}catch{return {ok:false,errors:[{path:'$',message:'JSON 格式无效'}]};}
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return {ok:false,errors:[{path:'$',message:'配置必须是对象'}]};
    const errors=[],error=(path,message)=>errors.push({path,message});
    const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
    const validateTree=(value,schema,path)=>{
        if(typeof schema==='number'){if(typeof value!=='number'||!Number.isFinite(value))error(path,'必须是有限数值');}
        else if(typeof schema==='boolean'){if(typeof value!=='boolean')error(path,'必须是布尔值');}
        else if(typeof schema==='string'){if(typeof value!=='string')error(path,'必须是文本');}
        else if(Array.isArray(schema)){
            if(!Array.isArray(value)){error(path,'必须是数组');return;}
            if(path.includes('.curves.')){
                if(!value.length||value.length>32)error(path,'曲线需要 1–32 个关键点');
                for(const [i,point]of value.entries())if(!Array.isArray(point)||point.length!==2||!Number.isFinite(point[0])||point[0]<0||point[0]>1||
                    (path.endsWith('.color')?!/^#[0-9a-f]{6}$/i.test(String(point[1])):!Number.isFinite(point[1])))error(`${path}[${i}]`,'关键点需要 0–1 的时间和有效值');
            }else if(value.length!==2||value.some(v=>typeof v!=='number'||!Number.isFinite(v)))error(path,'范围需要两个有限数值');
        }else if(plain(schema)){
            if(!plain(value)){error(path,'必须是对象');return;}
            for(const [key,item]of Object.entries(value)){
                if(['__proto__','prototype','constructor'].includes(key)){error(`${path}.${key}`,'无效字段');continue;}
                if(key==='params'&&path.endsWith('.script')){if(!plain(item)||Object.keys(item).length>16||Object.values(item).some(v=>!['number','string','boolean'].includes(typeof v)))error(`${path}.params`,'脚本参数需要最多 16 个简单值');continue;}
                if(key==='affectsLayers'){if(item!=='all'&&(!Array.isArray(item)||item.some(n=>!Number.isInteger(n)||n<1||n>16)))error(`${path}.${key}`,'需要 all 或 1–16 的图层数组');continue;}
                if(key==='binding'&&item===null)continue;
                if(key==='stack'){if(!Array.isArray(item)||item.length>64||item.some(it=>!plain(it)||typeof it.type!=='string'))error(`${path}.stack`,'模块栈需要最多 64 个模块');continue;}
                if(key==='bind'){if(!plain(item)||Object.keys(item).length>64)error(`${path}.bind`,'参数绑定无效');continue;}
                if(['bursts','forces','setters','events','attributes'].includes(key)){if(!Array.isArray(item)||item.length>32||item.some(it=>!plain(it)))error(`${path}.${key}`,'列表无效');continue;}
                if(key==='frames'){if(!Array.isArray(item)||item.length>MAX_FRAMES||item.some(f=>typeof f!=='string'&&(!plain(f)||typeof f.source!=='string')))error(`${path}.frames`,'序列帧需要最多 64 帧造型');continue;}
                if(key==='points'||key==='sources'){if(!Array.isArray(item)||item.length>256)error(`${path}.${key}`,'列表无效');continue;}
                if(['paramValues','siblings'].includes(key)){if(!plain(item))error(`${path}.${key}`,'必须是对象');continue;}
                if(key==='paramDefs'){if(!Array.isArray(item))error(`${path}.${key}`,'必须是数组');continue;}
                if(key==='exprs'){if(!plain(item)||Object.keys(item).length>64||Object.values(item).some(x=>typeof x!=='string'))error(`${path}.exprs`,'表达式无效');continue;}
                if(key==='modulate'){if(!Array.isArray(item)||item.length>16||item.some(it=>!plain(it)||!MODULATE_PATHS.includes(it.path)))error(`${path}.modulate`,'随时间变化的字段无效');continue;}
                // 物理那一块由物理扩展在接入时校验（字段随物理扩展走），这里只要求是对象
                if(key==='physics'){if(!plain(item))error(`${path}.physics`,'必须是对象');continue;}
                if(key in schema)validateTree(item,schema[key],`${path}.${key}`);else error(`${path}.${key}`,'未知字段');
            }
        }
    };
    const schema=normalizeEmitter({binding:{}}),enums={'space':['world','local','screen'],'cameraMode':['auto','follow','unfollow'],'shape.type':['point','line','circle','ring','rectangle','arc','image','text','path'],
        'order.mode':['back','front','before','after','overlay'],'appearance.blend':['alpha','add','multiply','screen','distort'],'appearance.primitive':['soft','circle','square','streak','flame','ring','star','spark'],
        'collision.response':['die','bounce','pierce'],'trail.mode':['none','particles','ribbon','each'],'binding.onDelete':['detach','delete'],'transition.unit':['life','seconds'],'lighting.mode':['area','points']};
    const validateEmitter=(e,path)=>{
        validateTree(e,schema,path);if(!plain(e))return;
        for(const [key,allowed]of Object.entries(enums)){const v=key.split('.').reduce((x,k)=>x?.[k],e);if(v!==undefined&&!allowed.includes(v))error(`${path}.${key}`,'不支持的选项');}
        for(const key of ['id','name'])if(e[key]!==undefined&&(!String(e[key]).trim()||String(e[key]).length>80))error(`${path}.${key}`,'名称需要 1–80 个字符');
        if(e.maximum!==undefined&&(!Number.isInteger(e.maximum)||e.maximum<1||e.maximum>LIMITS.perEmitter))error(`${path}.maximum`,'粒子上限超出范围');
        if(e.region?.threshold!==undefined&&(e.region.threshold<0||e.region.threshold>1))error(`${path}.region.threshold`,'透明度阈值需要 0–1');
        if(e.lighting?.layer!==undefined&&(!Number.isInteger(e.lighting.layer)||e.lighting.layer<1||e.lighting.layer>16))error(`${path}.lighting.layer`,'光源层必须为 1–16');
        if(e.transition){
            for(const key of ['probability','inheritVelocity'])if(e.transition[key]!==undefined&&(e.transition[key]<0||e.transition[key]>1))error(`${path}.transition.${key}`,'需要 0–1 的数值');
            if(e.transition.at!==undefined&&(e.transition.at<0||e.transition.at>(e.transition.unit==='seconds'?120:1)))error(`${path}.transition.at`,'转换时间超出范围');
            if(e.transition.enabled&&e.transition.targetId===e.id)error(`${path}.transition.targetId`,'不能转换到自身');
        }
    };
    if(parsed.emitters!==undefined&&!Array.isArray(parsed.emitters))errors.push({path:'$.emitters',message:'发射器必须是数组'});
    if(parsed.emitters?.length>LIMITS.emitters)errors.push({path:'$.emitters',message:`最多 ${LIMITS.emitters} 个发射器`});
    const ids=new Set();for(const [i,e]of (Array.isArray(parsed.emitters)?parsed.emitters:[]).entries()){
        validateEmitter(e,`$.emitters[${i}]`);if(!plain(e))continue;
        const id=String(e.id||`emitter${i+1}`).trim();if(ids.has(id))errors.push({path:`$.emitters[${i}].id`,message:'发射器 ID 重复'});ids.add(id);
    }
    if(parsed.assets!==undefined){
        if(!plain(parsed.assets))error('$.assets','粒子资源必须是对象');else{
            if(Object.keys(parsed.assets).length>LIMITS.assets)error('$.assets',`最多 ${LIMITS.assets} 个粒子资源`);
            for(const [id,a]of Object.entries(parsed.assets)){
                const path=`$.assets.${id}`;
                if(!plain(a)){error(path,'粒子资源必须是对象');continue;}
                if(!Array.isArray(a.emitters)||!a.emitters.length||a.emitters.length>LIMITS.assetEmitters){error(`${path}.emitters`,`需要 1–${LIMITS.assetEmitters} 个发射器`);continue;}
                const ids=new Set();for(const [i,e]of a.emitters.entries()){validateEmitter(e,`${path}.emitters[${i}]`);if(!e?.id||ids.has(e.id))error(`${path}.emitters[${i}].id`,'资源里的发射器需要唯一 ID');ids.add(e?.id);}
                if(a.rootId!==undefined&&!ids.has(a.rootId))error(`${path}.rootId`,'主发射器不存在');
                if(a.modules!==undefined){if(!plain(a.modules)||Object.keys(a.modules).length>32)error(`${path}.modules`,'无效脚本模块');else for(const [mid,module]of Object.entries(a.modules)){const result=validateModule({...module,id:mid});if(!result.ok)error(`${path}.modules.${mid}`,`${result.error}（第 ${result.line} 行）`);}}
                if(a.params!==undefined&&(!Array.isArray(a.params)||a.params.length>16))error(`${path}.params`,'效果参数最多 16 个');
                for(const key of Object.keys(a))if(!['id','name','folder','rootId','emitters','modules','params','attributes','rev','description','tags','thumbTime'].includes(key))error(`${path}.${key}`,'未知字段');
                if(a.name!==undefined&&typeof a.name!=='string')error(`${path}.name`,'必须是文本');
            }
        }
    }
    if(parsed.colliders!==undefined){
        if(!Array.isArray(parsed.colliders))error('$.colliders','碰撞体必须是数组');else{
            if(parsed.colliders.length>LIMITS.colliders)error('$.colliders','碰撞体数量超出上限');const ids=new Set();
            for(const [i,c]of parsed.colliders.entries()){
                const path=`$.colliders[${i}]`;validateTree(c,normalizeCollider(),path);if(!plain(c))continue;
                if(!c.id||ids.has(c.id))error(`${path}.id`,'碰撞体需要唯一 ID');ids.add(c.id);
                if(c.type!==undefined&&!['rectangle','circle','line','bounds','target'].includes(c.type))error(`${path}.type`,'不支持的碰撞形状');
            }
        }
    }
    for(const [key,v]of Object.entries(parsed)){
        if(key==='modules'){
            if(!plain(v)||Object.keys(v).length>32){error('$.modules','最多 32 个脚本模块');continue;}
            for(const [id,value]of Object.entries(v)){const result=validateModule({...value,id});if(!result.ok)error(`$.modules.${id}`,`${result.error}（第 ${result.line} 行）`);}continue;
        }
        if(['emitters','assets','templates','colliders'].includes(key))continue;
        const schema=normalizeState();if(key in schema)validateTree(v,schema[key],`$.${key}`);else error(`$.${key}`,'未知字段');
    }
    if(parsed.quality?.mode!==undefined&&!['fixed','adaptive'].includes(parsed.quality.mode))error('$.quality.mode','不支持的质量模式');
    return errors.length?{ok:false,errors}:{ok:true,errors,normalized:normalizeState(parsed)};
};
export const redact=v=>typeof v==='string'&&/^data:(image|video)\//i.test(v)?'[资源内容已省略]':Array.isArray(v)?v.map(redact):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,redact(x)])):v;
