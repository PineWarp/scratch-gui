import {captureCloneReference, resolveCloneReference} from '@gandi-engine/fx-core/src/clone-reference.js';
import {PARTICLE_SNAPSHOT_FIELDS} from './simulation.js';
import {copyRuntimeSnapshot} from '@gandi-engine/fx-core/src/snapshot-data.js';
import {ID, normalizeEmitter, LIMITS, copy, isPlacedId} from './config.js';
import {ParticleScripts} from './script-runtime.js';

const FORMAT=`${ID}.emitter-runtime`;
// 扩展改名（WitCatParticles → gandiParticles）之前导出的存档串：照样读
const LEGACY_FORMAT='WitCatParticles.emitter-runtime';
const scalarKeys=['rng','elapsed','fraction','dropped','recycled','time','trailDistance'];
const boolKeys=['emitting','paused'];
const canonical=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
const finite=(v,name,min=-1e9,max=1e9)=>{if(typeof v!=='number'||!Number.isFinite(v)||v<min||v>max)throw Error('粒子存档数值无效：'+name);};
const integer=(v,name,min,max)=>{finite(v,name,min,max);if(!Number.isInteger(v))throw Error('粒子存档整数无效：'+name);};
const boolean=(v,name)=>{if(typeof v!=='boolean')throw Error('粒子存档开关无效：'+name);};
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
const pose=(v,label,nullable=false)=>{if(v===null&&nullable)return;if(!plain(v))throw Error('粒子存档位置无效：'+label);for(const k of ['x','y','angle'])finite(v[k],label+'.'+k);};
export function ensureEmitterTargetReference(c,t){
 if(!t||t.isStage||t.isOriginal===false||t.extensionStorage?.gandiPhysics?.targetRef||t.extensionStorage?.[ID]?.checkpointRef)return;
 t.extensionStorage||={};t.extensionStorage[ID]||={};t.extensionStorage[ID].checkpointRef='particle-target:'+(globalThis.crypto?.randomUUID?.()||Date.now().toString(36)+'-'+Math.random().toString(36).slice(2));c.changed();
}
const targetReference=(c,t)=>t?{...(t.isOriginal===false?{clone:captureCloneReference(c.runtime,t)}:{}),id:t.id,name:t.getName?.()||'',original:t.isOriginal!==false,stage:!!t.isStage,namespace:t.extensionStorage?.gandiPhysics?.targetRef?'gandiPhysics':'gandiParticles',persistentId:t.extensionStorage?.gandiPhysics?.targetRef||t.extensionStorage?.gandiParticles?.checkpointRef||''}:null;
function idle(c,e){if(c.disposed||e?.prewarming||e?.script?.pending.size||c.scripts.queue.some(r=>r.binding.e===e))throw Error('请在粒子预热与脚本队列完成后操作运行存档');}
export function captureEmitterRuntime(c,e){
 idle(c,e);const p=e.pool,rows=[];for(let n=0;n<p.count;n++){const i=p.alive[n],values=Object.fromEntries(PARTICLE_SNAPSHOT_FIELDS.map(k=>[k,p[k][i]]));rows.push({handle:p.handle(i),values,stepDeferred:p.transferStep[i]===e.stepSerial,frameDeferred:!!e.stepFrame?.current&&p.transferFrame[i]===e.stepFrame.current});}
 const order=[];for(let i=p.firstAlive;i>=0;i=p.nextAlive[i])order.push(p.handle(i));
 return copyRuntimeSnapshot({format:FORMAT,version:1,id:e.config.id,config:e.config,settings:{timeScale:c.state.timeScale},target:targetReference(c,e.boundTarget),state:{...Object.fromEntries([...scalarKeys,...boolKeys].map(k=>[k,e[k]])),pose:e.pose,previousPose:e.previousPose,lastOrigin:e.lastOrigin,trailPoints:e.trailPoints,serial:p.serial},rows,birthOrder:order,script:e.script?{module:e.script.module,enabled:e.script.enabled,error:e.script.error,columns:Object.fromEntries([...e.script.columns].map(([k,data])=>[k,rows.map((_,n)=>data[p.alive[n]]||0)]))}:null});
}
export function prepareEmitterRuntime(c,input,{included=new Set([input?.id])}={}){
 const saved=copyRuntimeSnapshot(input);if((saved?.format!==FORMAT&&saved?.format!==LEGACY_FORMAT)||saved.version!==1||typeof saved.id!=='string'||saved.config?.id!==saved.id)throw Error('粒子运行存档格式或 ID 无效');
 const existing=c.emitters.get(saved.id);idle(c,existing);if(saved.settings?.timeScale!==c.state.timeScale)throw Error('粒子系统时间倍率与存档不一致，请先恢复时间倍率');
 const config=normalizeEmitter(saved.config,saved.id);if(canonical(config)!==canonical(saved.config))throw Error('粒子存档配置不完整或超出范围');
 if(!Array.isArray(saved.rows)||saved.rows.length>config.maximum||!Array.isArray(saved.birthOrder)||saved.birthOrder.length!==saved.rows.length||!plain(saved.state)||!Array.isArray(saved.state.trailPoints)||saved.state.trailPoints.length>2048)throw Error('粒子存档数量或结构无效');
 if(!existing&&(isPlacedId(saved.id)?c.rigEmitterCount()>=LIMITS.rigEmitters:c.freeEmitterCount()>=LIMITS.emitters))throw Error('发射器数量超过预算');const total=[...c.emitters.values()].filter(e=>!included.has(e.config.id)).reduce((n,e)=>n+e.pool.count,0)+saved.rows.length;if(total>c.state.maximum)throw Error('粒子总数超过预算');
 if(config.binding){const ref=saved.target;if(!ref||typeof ref.original!=='boolean')throw Error('粒子存档绑定信息无效');const matches=ref.original?c.runtime.targets.filter(t=>t.isOriginal!==false&&!!t.isStage===!!ref.stage&&(ref.stage||ref.persistentId?(ref.stage||((ref.namespace||'gandiPhysics')==='gandiParticles'?t.extensionStorage?.gandiParticles?.checkpointRef:t.extensionStorage?.gandiPhysics?.targetRef)===ref.persistentId):t.id===ref.id)):[resolveCloneReference(c.runtime,ref.clone)];if(matches.length!==1)throw Error('粒子绑定的原角色不存在或引用不唯一');const target=matches[0];if(!ref.original&&(ref.stage||ref.id!==target.id))throw Error('粒子克隆运行引用不一致');config.binding={...config.binding,targetId:target.id,targetName:target.getName?.()||target.sprite?.name||''};}else if(saved.target!==null)throw Error('粒子存档绑定信息不一致');
 for(const key of scalarKeys)finite(saved.state[key],key,0,key==='rng'?4294967295:Number.MAX_SAFE_INTEGER);integer(saved.state.rng,'rng',0,4294967295);for(const k of boolKeys)boolean(saved.state[k],k);integer(saved.state.serial,'serial',0,Number.MAX_SAFE_INTEGER);pose(saved.state.pose,'pose');pose(saved.state.previousPose,'previousPose',true);
 if(saved.state.lastOrigin!==null){if(!plain(saved.state.lastOrigin))throw Error('粒子发射原点无效');for(const k of ['x','y'])finite(saved.state.lastOrigin[k],k);}
 for(const row of saved.state.trailPoints){if(!plain(row))throw Error('拖尾节点无效');finite(row.time,'trail time',0);if(row.break!==true){finite(row.x,'trail x');finite(row.y,'trail y');}}
 const handles=new Map(),births=new Set();saved.rows.forEach((row,index)=>{if(typeof row.handle!=='string'||handles.has(row.handle)||!plain(row.values))throw Error('粒子句柄重复或无效');handles.set(row.handle,index);for(const k of PARTICLE_SNAPSHOT_FIELDS)finite(row.values[k],k,k==='age'||k==='outsideAge'?0:-1e9,k==='birth'?Number.MAX_SAFE_INTEGER:1e9);for(const k of ['stepDeferred','frameDeferred'])boolean(row[k],k);const v=row.values;integer(v.birth,'birth',1,saved.state.serial);if(births.has(v.birth))throw Error('粒子出生序号重复');births.add(v.birth);integer(v.pierce,'pierce',-32768,32767);integer(v.lightGroup,'lightGroup',0,255);integer(v.physicalVelocity,'physicalVelocity',0,1);integer(v.rotationPolicy,'rotationPolicy',0,2);integer(v.transitionDecision,'transitionDecision',0,3);if(v.life<=0||v.size<=0)throw Error('粒子寿命与大小必须大于零');for(const k of ['opacity','red','green','blue'])finite(v[k],k,0,1);});
 if(new Set(saved.birthOrder).size!==handles.size||saved.birthOrder.some(h=>!handles.has(h)))throw Error('粒子出生顺序无效');
 let previous=0;for(const h of saved.birthOrder){const birth=saved.rows[handles.get(h)].values.birth;if(birth<=previous)throw Error('粒子出生顺序不递增');previous=birth;}
 let program;
 if(saved.script!==null){const script=saved.script;if(!plain(script)||script.module?.id!==config.script.moduleId||!plain(script.columns)||Object.keys(script.columns).length>16)throw Error('粒子脚本存档无效');boolean(script.enabled,'script enabled');if(script.error!==null&&(!plain(script.error)||typeof script.error.message!=='string'))throw Error('粒子脚本错误状态无效');const facade={state:{modules:{}},emitters:new Map(),changed(){}};const scripts=new ParticleScripts(facade);scripts.define(script.module);program=scripts.cache.get(script.module.id);for(const other of c.emitters.values())if(!included.has(other.config.id)&&other.config.script.moduleId===script.module.id&&canonical(c.state.modules[script.module.id])!==canonical(script.module))throw Error('粒子脚本与存档外发射器共用模块冲突');for(const [key,column]of Object.entries(script.columns)){if(!/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(key)||!Array.isArray(column)||column.length!==saved.rows.length)throw Error('粒子自定义数据列无效');column.forEach(v=>finite(v,key,-1e6,1e6));}}
 else if(config.script.moduleId)throw Error('粒子存档缺少脚本模块');
 // No live pool, script binding or renderer is touched while validating.
 return {saved,config,existing,program};
}
export function restoreEmitterRuntime(c,plan){
 const {saved,config}=plan;if(saved.target?.original===false)resolveCloneReference(c.runtime,saved.target.clone);let e=c.emitters.get(saved.id);if(e!==plan.existing)throw Error('发射器在准备后发生变化');if(e?.motionOwner)throw Error('请先解除发射器物理接管再恢复粒子状态');
 if(saved.script){c.state.modules[saved.script.module.id]=copy(saved.script.module);c.scripts.cache.set(saved.script.module.id,plan.program);}
 if(e){e.pool.clear();e.script?.reset();e.configure(copy(config));const at=c.state.emitters.findIndex(v=>v.id===saved.id);c.state.emitters[at]=e.config;c.updatePose(e);c.scripts.attach(e);}else{c.state.emitters.push(copy(config));e=c._instantiate(c.state.emitters.at(-1),false);}
 const p=e.pool,mapping={},indices=[];for(const row of saved.rows){const i=p.allocate();indices.push(i);mapping[row.handle]=p.handle(i);for(const k of PARTICLE_SNAPSHOT_FIELDS)p[k][i]=row.values[k];p.lastHit[i]=-1;p.transferStep[i]=row.stepDeferred||row.frameDeferred?c.stepSerial:-1;p.transferFrame[i]=row.frameDeferred?(e.stepFrame?.current||-1):-1;}
 const byHandle=new Map(saved.rows.map((r,n)=>[r.handle,indices[n]])),ordered=saved.birthOrder.map(h=>byHandle.get(h));p.firstAlive=ordered[0]??-1;p.lastAlive=ordered.at(-1)??-1;ordered.forEach((i,n)=>{p.previousAlive[i]=ordered[n-1]??-1;p.nextAlive[i]=ordered[n+1]??-1;});p.serial=saved.state.serial;
 for(const k of [...scalarKeys,...boolKeys])e[k]=saved.state[k];for(const k of ['pose','previousPose','lastOrigin','trailPoints'])e[k]=copy(saved.state[k]);e.stepSerial=c.stepSerial;e.transferredThisStep=0;e.events.clear();e.contacts.clear();e.previousCollisionMatrix=null;
 if(saved.script){e.script.columns.clear();for(const [key,values]of Object.entries(saved.script.columns)){const column=new Float64Array(p.x.length);values.forEach((v,n)=>column[indices[n]]=v);e.script.columns.set(key,column);}e.script.enabled=saved.script.enabled;e.script.error=copy(saved.script.error);e.script.pending.clear();}
 e.revision++;c.regions.prune();c.changed();c.requestDraw();return {emitter:e,handles:mapping};
}
