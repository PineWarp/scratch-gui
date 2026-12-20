import {compileLayer, paramValues} from './authoring.js';
import {EXAMPLES} from './examples.js';
import {SMOKE_TEXTURE} from './preset-textures.js';
import {normalizeEmitter, normalizeAsset, copy, clamp, number, LIMITS} from './config.js';
import {rainScriptTemplate} from './script-examples.js';
import {normalizeModule} from '@gandi-engine/fx-core/src/script/script-model.js';

const flames={receive:false,glow:1.3,illuminate:1,radius:180};
export const PRESETS={
    fire:{name:'火焰',rate:100,life:[.65,1.4],speed:[24,52],direction:0,spread:50,size:[18,32],rotation:[-8,8],spin:[-6,6],
        shape:{type:'line',width:18},motion:{gravityY:24,noise:36,frequency:1.1,drag:.55},lighting:flames,
        appearance:{primitive:'flame',aspect:.75,fps:24},
        curves:{color:[[0,'#fff1b2'],[.18,'#ffd365'],[.5,'#ff861c'],[.8,'#e6420d'],[1,'#642213']],
            size:[[0,.7],[.18,1],[.48,.65],[.75,.28],[1,0]],alpha:[[0,.9],[.18,1],[.45,.45],[.8,.08],[1,0]],speed:[[0,.85],[.4,1],[1,1.1]]}},
    smoke:{name:'烟雾',rate:24,life:[1.5,2.8],speed:[16,30],direction:0,spread:30,size:[30,50],spin:[-18,18],motion:{gravityY:7,windX:5,noise:10,frequency:.45,drag:.3},
        appearance:{source:SMOKE_TEXTURE,blend:'alpha'},lighting:{receive:true,glow:0,illuminate:0},
        curves:{color:[[0,'#68636b'],[.4,'#89858d'],[1,'#aaa7af']],size:[[0,.55],[.35,1.1],[1,1.8]],alpha:[[0,0],[.14,.28],[.5,.2],[1,0]]}},
    sparks:{name:'火花',rate:30,life:[.4,1],speed:[100,220],direction:0,spread:120,size:[2,5],motion:{gravityY:-220,drag:.4},lighting:flames,
        appearance:{primitive:'streak',blend:'add',aspect:.25},curves:{color:[[0,'#fff3b0'],[1,'#ff520b']]}},
    explosion:{name:'爆炸',rate:0,burst:160,loop:false,life:[.3,1],speed:[80,280],spread:360,size:[8,20],motion:{drag:2,gravityY:-30},lighting:flames,
        curves:{color:[[0,'#fff4bd'],[.4,'#ff941f'],[1,'#a82a15']],alpha:[[0,1],[1,0]]}},
    rain:{name:'雨',x:0,y:210,rate:220,life:[1.1,1.7],speed:[350,500],direction:175,spread:4,size:[12,24],rotation:[175,175],environment:{recycle:true},
        shape:{type:'line',width:800,followCamera:true},appearance:{primitive:'streak',aspect:.07},curves:{color:[[0,'#b2d6ef']],size:[[0,1],[1,1]],alpha:[[0,.45],[.9,.45],[1,0]]}},
    snow:{name:'雪',y:210,rate:70,life:[4,8],speed:[30,65],direction:180,spread:25,size:[2,7],shape:{type:'line',width:800,followCamera:true},environment:{recycle:true},
        motion:{windX:4,noise:9,frequency:.4},curves:{size:[[0,1],[1,1]],alpha:[[0,0],[.1,.8],[.9,.8],[1,0]]}},
    fog:{name:'雾',rate:12,life:[6,10],speed:[3,10],direction:90,spread:40,size:[120,200],shape:{type:'rectangle',width:700,height:350,followCamera:true},environment:{recycle:true},
        motion:{windX:1,noise:3},curves:{size:[[0,.7],[1,1.5]],color:[[0,'#adb7c5']],alpha:[[0,0],[.3,.12],[.7,.12],[1,0]]}},
    dust:{name:'尘埃',rate:20,life:[4,8],speed:[2,6],spread:360,size:[1,4],shape:{type:'rectangle',width:640,height:360,followCamera:true},motion:{noise:3},environment:{recycle:true},
        curves:{alpha:[[0,0],[.2,.5],[.8,.5],[1,0]]}},
    bullets:{name:'散射弹幕',rate:12,life:[3,4],speed:[170,210],direction:0,spread:45,size:[6,9],appearance:{primitive:'circle'},lighting:{receive:false,glow:.5},
        curves:{size:[[0,1],[1,1]],alpha:[[0,1],[1,1]],color:[[0,'#70c8ff']]},collision:{enabled:true,response:'die',radius:3}},
    ring:{name:'环形弹幕',rate:0,burst:48,burstEven:true,life:[3,3],speed:[150,150],spread:360,size:[7,7],appearance:{primitive:'circle'},lighting:{receive:false,glow:.7},
        curves:{size:[[0,1],[1,1]],alpha:[[0,1],[1,1]],color:[[0,'#d784ff']]},collision:{enabled:true,radius:3}},
    impact:{name:'命中爆点',rate:0,burst:32,life:[.15,.5],speed:[40,160],spread:360,size:[3,8],motion:{drag:3},lighting:{receive:false,glow:1},curves:{color:[[0,'#ffffff'],[1,'#68c4ff']]}},
    trail:{name:'粒子尾迹',rate:0,life:[.2,.6],speed:[0,5],spread:360,size:[8,14],trail:{mode:'particles',spacing:5},lighting:{receive:false,glow:.6},curves:{color:[[0,'#a8edff'],[1,'#367cff']]}},
    ribbon:{name:'带状拖尾',rate:0,trail:{mode:'ribbon',spacing:4,lifetime:.6,width:12,breakDistance:160},lighting:{receive:false,glow:.4},curves:{color:[[0,'#afffff'],[1,'#3060ff']],alpha:[[0,1],[1,0]]}},
    orb:{name:'法术光球',rate:50,life:[.4,.9],speed:[3,15],spread:360,size:[12,24],shape:{type:'circle',width:30,height:30},motion:{noise:8},lighting:{receive:false,glow:1.4,illuminate:1,radius:180},
        curves:{color:[[0,'#d5ffff'],[.4,'#58bfff'],[1,'#6045df']]}}
};
PRESETS.rainRipples={...PRESETS.rain,name:'雨水涟漪（脚本）'};
const presetConfig=(name,id)=>normalizeEmitter({...PRESETS[name]||PRESETS.fire,id,template:PRESETS[name]?name:'fire'},id);

// Presets are declarative compositions of public emitter capabilities.
/*
 * 层的名字说这一层喷的是什么（火、烟、雨丝），不重复效果的名字：粒子编辑器里效果名和层名在同一屏上，
 * 「火焰 · 火焰 / 火焰烟雾」是把同一个词写了三遍。只有一层的模板在这张表里取层名。
 */
const LAYER_NAMES={smoke:'烟',sparks:'火星',explosion:'火团',rain:'雨丝',snow:'雪花',fog:'雾团',dust:'尘粒',bullets:'子弹',ring:'子弹',impact:'火星',trail:'尾迹',ribbon:'拖尾',orb:'光点'};
export const PRESET_GROUPS={fire:{name:'火焰',rootId:'main',emitters:[
    {...PRESETS.fire,id:'main',name:'火',template:'fire',transition:{enabled:true,targetId:'smoke',unit:'life',at:.68,probability:.45,inheritVelocity:.35,inheritSize:false}},
    {...PRESETS.smoke,id:'smoke',name:'烟',template:'smoke',rate:0}
]}};
PRESET_GROUPS.rainRipples=rainScriptTemplate(PRESETS.rain);
const uniqueId=(base,occupied)=>{
    let id=base.slice(0,80),n=2;while(occupied.has(id)){const suffix=`_${n++}`;id=base.slice(0,80-suffix.length)+suffix;}occupied.add(id);return id;
};
/**
 * 内置预设包装成只读的粒子资源（id 就是预设名），和作品里的资源同一个形状。
 * 编辑器「从预设新建」复制一份这个；装配和积木找资源时先找作品里的，再找它。
 */
/*
 * 按规范化过的样子给（normalizeAsset）：每个发射器字段都齐。原始的预设表里很多字段没写
 * （火焰没有 x），拿它算相对位置会得到 NaN。预设是固定的，规范化一次记下来，别人拿去
 * 用之前自己复制（instantiateAsset、createAsset 都会复制）。
 */
const presetCache=new Map();
/* 缩略图拍第几秒：爆发的要趁还没散（默认 0.8 秒时早就没了），满屏的天气要等它铺开 */
const THUMB_TIMES={explosion:.18,impact:.1,sparks:.4,ring:.35,rain:1.2,rainRipples:1.2,snow:4,fog:4,dust:4};
export const presetAsset=name=>{
    if(presetCache.has(name))return presetCache.get(name);
    let raw=null;
    if(PRESET_GROUPS[name]){const g=PRESET_GROUPS[name];raw={id:name,name:g.name||PRESETS[name]?.name||name,folder:'',rootId:g.rootId,emitters:copy(g.emitters),...(g.modules?{modules:copy(g.modules)}:{}),rev:0};}
    else if(PRESETS[name])raw={id:name,name:PRESETS[name].name||name,folder:'',rootId:'main',emitters:[{...copy(PRESETS[name]),id:'main',template:name,name:LAYER_NAMES[name]||'层 1'}],rev:0};
    if(raw&&THUMB_TIMES[name])raw.thumbTime=THUMB_TIMES[name];
    const asset=raw?{...normalizeAsset(raw,name),builtin:true}:null;
    if(asset)presetCache.set(name,asset);
    return asset;
};
/** 全部内置预设（按预设表的顺序）。 */
export const presetAssets=()=>Object.keys(PRESETS).map(presetAsset).filter(Boolean);
/** 示例（新建页「看示例」）：和预设一样只读、按 id 找，example 标记一下。 */
const exampleCache=new Map();
export const exampleAsset=id=>{
    if(exampleCache.has(id))return exampleCache.get(id);
    const raw=EXAMPLES[id];
    const asset=raw?{...normalizeAsset({...copy(raw),id,rev:0},id),builtin:true,example:true}:null;
    if(asset)exampleCache.set(id,asset);
    return asset;
};
export const exampleAssets=()=>Object.keys(EXAMPLES).map(exampleAsset).filter(Boolean);
/** 资源 id → 资源：先作品里的，再内置预设、示例；都没有给 null。 */
export const resolveAsset=(id,assets={})=>(Object.hasOwn(assets||{},id)?assets[id]:null)||presetAsset(id)||exampleAsset(id);
/**
 * 把一个资源实例化成真正的发射器配置：主发射器的 id 用 rootInstanceId，其余的在它后面
 * 加后缀，转换目标和脚本里引用发射器的参数跟着换。每份配置的 template 记下资源 id，
 * 资源改了之后按它找到这些发射器重建。
 */
export const instantiateAsset=(asset,rootInstanceId,existing=[],separator='_',{params}={})=>{
    // 编辑层 → 运行时：关掉的模块写回不起作用的值、挂了参数的字段换成这一只的参数值（authoring.js）
    const values=paramValues(asset.params,params);
    const occupied=new Set(existing);occupied.add(rootInstanceId);const ids=new Map([[asset.rootId,rootInstanceId]]);
    for(const e of asset.emitters)if(e.id!==asset.rootId)ids.set(e.id,uniqueId(`${rootInstanceId}${separator}${e.id}`,occupied));
    return asset.emitters.map(layer=>{
        const e=compileLayer(layer,asset.params||[],values,asset.attributes||[]);
        const script=copy(e.script||{}),source=asset.modules?.[script.moduleId],module=source?normalizeModule(source):null;script.params||={};
        for(const def of module?.parameters||[])if(def.type==='emitter'){const old=script.params[def.key]??def.default;script.params[def.key]=ids.get(old)||old;}
        return normalizeEmitter({...copy(e),id:ids.get(e.id),template:asset.id,script,siblings:Object.fromEntries(ids),
            transition:{...e.transition,targetId:ids.get(e.transition?.targetId)||e.transition?.targetId||''},
            events:(e.events||[]).map(ev=>({...ev,target:ids.get(ev.target)||ev.target}))},ids.get(e.id));
    });
};

// One-time v145 data compatibility only; the engine and renderer have no
// fire/smoke coupling. Once saved, the project contains ordinary emitters.
export const migrateLegacyState=value=>{
    if(!value||!Array.isArray(value.emitters))return value;
    const state=copy(value),occupied=new Set(state.emitters.map(e=>e?.id)),additions=[];
    for(const e of state.emitters){
        const old=e?.appearance;if(!old||!Object.hasOwn(old,'smoke'))continue;
        const amount=clamp(number(old.smoke,1),0,3);delete old.smoke;
        if(!amount||old.primitive!=='flame'||old.source||old.videoTargetId||old.videoTargetName||e.transition?.enabled||e.transition?.targetId)continue;
        if(state.emitters.length+additions.length>=LIMITS.emitters)throw Error('旧烟雾配置需要一个普通发射器，请先释放发射器名额');
        const id=uniqueId(`${e.id}_smoke`,occupied),smoke=presetConfig('smoke',id);
        Object.assign(smoke,{name:`${e.name||e.id}烟雾`.slice(0,80),rate:0,x:e.x,y:e.y,angle:e.angle,space:e.space,enabled:e.enabled!==false});
        smoke.order=copy(e.order||smoke.order);smoke.lighting.layer=e.lighting?.layer||1;
        smoke.lighting.affectsLayers=copy(e.lighting?.affectsLayers||'all');
        // The preset's ordinary motion parameters inherit the scene wind.
        smoke.motion.windX=number(e.motion?.windX,5)*.6;smoke.motion.windY=number(e.motion?.windY)*.3;
        additions.push(smoke);e.transition={enabled:true,targetId:id,unit:'life',at:.68,probability:Math.min(1,amount*.45),inheritVelocity:.35,inheritSize:false};
    }
    state.emitters.push(...additions);
    for(const [name,t]of Object.entries(state.templates||{}))if(t?.appearance&&Object.hasOwn(t.appearance,'smoke')){
        const emitters=migrateLegacyState({emitters:[t]}).emitters;
        state.templates[name]=emitters.length>1?{name:t.name||name,rootId:t.id,emitters}:emitters[0];
    }
    return state;
};
