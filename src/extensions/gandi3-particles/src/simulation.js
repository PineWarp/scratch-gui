import {rgb, clamp, sampleCurve} from './config.js';
import {EventQueue, collisionMatrix, resolveParticleMotion} from './collision.js';
import {transferParticle} from './transition.js';
import {outsideRecycleView} from './simulation-viewport.js';
import {usesScreenCoordinates} from '@gandi-engine/fx-core/src/script/coordinates.js';
import {sampleRegion} from './regions.js';
import {prepareForces, applyForces, compileSetters, applyInitSetters, applyUpdateSetters, samplePath, recordEvent} from './features.js';
import {compileExpression} from './expressions.js';
import {frameClock, frameCountOf, sequenceOf} from './frames.js';

/** 设置属性里的表达式：每颗粒子的语境（能用 p），出生时 rand 每次抽。编不过的当 0，错误记在 sim.exprErrors。 */
const settersExpression=function(src,config,stage){
    const r=compileExpression(src,{particle:true,birth:stage==='init',attributes:config.attributes,params:config.paramDefs});
    if(r.error){(this.exprErrors||(this.exprErrors=[])).push({expr:src,error:r.error});return ()=>0;}
    return r.fn;
};

const FIELDS=['x','y','vx','vy','age','life','size','angle','spin','random','frame','outsideAge','rotationOffset'];
const VISUAL_FIELDS=['opacity','red','green','blue'];
/*
 * 二期：每帧的「设置属性」写的乘数（大小、透明度、颜色，每帧从 1 重算，不动 opacity / red… 那几列 ——
 * 那几列归脚本和事件的继承颜色），事件用的计时和深度，16 列自己声明的属性 a0..a15。
 */
const MUL_FIELDS=['sizeMul','alphaMul','tintR','tintG','tintB'];
const ATTR_FIELDS=Array.from({length:16},(_,k)=>`a${k}`);
const EXTRA_FIELDS=[...MUL_FIELDS,'evClock',...ATTR_FIELDS];
export const PARTICLE_SNAPSHOT_FIELDS=[...FIELDS,...VISUAL_FIELDS,...EXTRA_FIELDS,'depth','birth','pierce','lightGroup','physicalVelocity','rotationPolicy','transitionDecision'];
/** 粒子池一开始只开这么多格，不够再翻倍，最多到发射器的上限。 */
const INITIAL_CAPACITY=64;
const POOL_ARRAYS=[...FIELDS,...VISUAL_FIELDS,...EXTRA_FIELDS,'depth','generation','birth','pierce','lastHit','lightGroup','physicalVelocity','rotationPolicy','transitionDecision','transferStep','transferFrame','alive','slot','free','nextAlive','previousAlive'];
/** 新开的格子里各字段的初值（没列的是 0）。 */
const POOL_FILL={lightGroup:255,lastHit:-1,transferStep:-1,transferFrame:-1,slot:-1,nextAlive:-1,previousAlive:-1,opacity:1,red:1,green:1,blue:1,sizeMul:1,alphaMul:1,tintR:1,tintG:1,tintB:1};
class ParticlePool {
    /*
     * maximum 是这个发射器最多能有几颗；数组的实际长度（capacity，也就是 x.length）按需增长。
     * 以前一建就按上限开满：默认上限 1000，一个发射器一套数组约 100KB，克隆体上每只一个，
     * 几百只就是几十 MB —— 而绝大多数发射器同时活着的粒子远少于上限。
     */
    constructor(maximum){
        this.maximum=maximum;const capacity=Math.min(maximum,INITIAL_CAPACITY);
        this.generation=new Uint32Array(capacity);this.birth=new Float64Array(capacity);this.pierce=new Int16Array(capacity);
        this.physicalVelocity=new Uint8Array(capacity);this.rotationPolicy=new Uint8Array(capacity);this.transitionDecision=new Uint8Array(capacity);
        this.lightGroup=new Uint8Array(capacity);this.lastHit=new Int32Array(capacity);this.transferStep=new Float64Array(capacity);this.transferFrame=new Float64Array(capacity);
        this.alive=new Uint32Array(capacity);this.slot=new Int32Array(capacity);this.free=new Uint32Array(capacity);
        this.nextAlive=new Int32Array(capacity);this.previousAlive=new Int32Array(capacity);
        for(const key of [...FIELDS,...VISUAL_FIELDS,...EXTRA_FIELDS])this[key]=new Float32Array(capacity);this.depth=new Uint8Array(capacity);
        for(const [key,value]of Object.entries(POOL_FILL))this[key].fill(value);
        this.count=0;this.freeCount=capacity;this.serial=0;this.firstAlive=this.lastAlive=-1;
        for(let i=0;i<capacity;i++)this.free[i]=capacity-1-i;
    }
    get available(){return Math.max(0,this.maximum-this.count);}
    /** 数组长度扩到 capacity，新格子按 POOL_FILL 填好、放进空闲表。 */
    grow(capacity){
        const oldLength=this.x.length;if(capacity<=oldLength)return;
        for(const key of POOL_ARRAYS){const old=this[key],next=new old.constructor(capacity);if(Object.hasOwn(POOL_FILL,key))next.fill(POOL_FILL[key],oldLength);next.set(old);this[key]=next;}
        for(let i=capacity-1;i>=oldLength;i--)this.free[this.freeCount++]=i;
        this.onGrow?.(capacity);
    }
    allocate(){if(this.count>=this.maximum)return -1;
        if(!this.freeCount)this.grow(Math.min(this.maximum,Math.max(INITIAL_CAPACITY,this.x.length*2)));
        const i=this.free[--this.freeCount];this.slot[i]=this.count;this.alive[this.count++]=i;this.generation[i]++;this.birth[i]=++this.serial;this.lightGroup[i]=255;
        this.previousAlive[i]=this.lastAlive;this.nextAlive[i]=-1;if(this.lastAlive<0)this.firstAlive=i;else this.nextAlive[this.lastAlive]=i;this.lastAlive=i;return i;}
    copyBirthOrder(output){let n=0;for(let i=this.firstAlive;i>=0;i=this.nextAlive[i])output[n++]=i;return output.subarray(0,n);}
    /** 改上限：多出来的粒子删掉；数组不预先扩，用到再长。 */
    resize(maximum){
        while(this.count>maximum)this.removeAt(this.count-1);
        this.maximum=maximum;
    }
    removeAt(position){const i=this.alive[position],previous=this.previousAlive[i],next=this.nextAlive[i];
        this.onRemove?.(i,this.generation[i]);
        if(previous<0)this.firstAlive=next;else this.nextAlive[previous]=next;if(next<0)this.lastAlive=previous;else this.previousAlive[next]=previous;
        this.previousAlive[i]=this.nextAlive[i]=-1;const last=this.alive[--this.count];this.alive[position]=last;this.slot[last]=position;this.slot[i]=-1;this.free[this.freeCount++]=i;}
    clear(){while(this.count)this.removeAt(this.count-1);}
    handle(i){return `${i}:${this.generation[i]}`;}
    has(handle){const [i,g]=String(handle).split(':').map(Number);return Number.isInteger(i)&&i>=0&&i<this.x.length&&this.generation[i]===g&&this.slot[i]>=0;}
}
const buildLut=config=>{
    const data=new Float32Array(256*8),colors=config.curves.color.map(([t,c])=>[t,rgb(c)]);
    for(let i=0;i<256;i++){
        const t=i/255;let a=colors[0],b=a;
        for(let k=1;k<colors.length;k++){b=colors[k];if(t<=b[0])break;a=b;}
        const mix=clamp((t-a[0])/Math.max(b[0]-a[0],1e-9),0,1),o=i*8;
        data[o]=sampleCurve(config.curves.size,t);data[o+1]=sampleCurve(config.curves.alpha,t);
        data[o+2]=sampleCurve(config.curves.speed,t);data[o+3]=sampleCurve(config.curves.rotation,t)*Math.PI/180;
        for(let channel=0;channel<3;channel++)data[o+4+channel]=a[1][channel]+(b[1][channel]-a[1][channel])*mix;
    }return data;
};
/*
 * 随发射器时间变化（config.modulate）：每一步按发射器自己的时间取曲线上的值，写进 this.mod，
 * 读这些字段的地方先看 this.mod。不能直接改 config —— 自由发射器的 config 就是存档里那一份。
 * 有时长的发射器按「这一轮走到哪」取，没时长的按条目自己的一轮秒数（cycle）取。
 */
const readPath=(c,path)=>{const dot=path.indexOf('.');return dot<0?c[path]:c[path.slice(0,dot)]?.[path.slice(dot+1)];};
export class EmitterSimulation {
    constructor(config){this.config=config;this.pool=new ParticlePool(config.maximum);this.lut=buildLut(config);this.events=new EventQueue();
        this.rng=config.seed;this.emitting=config.enabled;this.paused=false;this.elapsed=0;this.fraction=0;this.revision=0;this.dropped=0;this.recycled=0;this.transferredThisStep=0;
        this.stepSerial=0;this.resolveTransition=null;
        this.pose={x:config.x,y:config.y,angle:config.angle};this.previousPose=null;this.trailPoints=[];this.trailDistance=0;this.time=0;this.lastOrigin=null;
        this.contacts=new Map();this.hitIgnore=new Set();this.motionResult=new Float64Array(2);this.previousCollisionMatrix=null;this.collisionLimited=0;
        this.eventOut=[];this.eventsDropped=0;this.spawnDepth=0;this.burstState=[];this.distancePose=null;this.distanceLeft=0;this.prepareFeatures();}
    /** 二期的几样：设置属性编成查表、事件按种类分好、定时爆发的计时清零。 */
    prepareFeatures(){
        const c=this.config;
        this.exprErrors=null;
        this.compiled=compileSetters(c,(src,config,stage)=>settersExpression.call(this,src,config,stage));
        // 整个发射器的表达式（modulate 的 expr 条目）：不能用 p
        this.modExprs=new Map();
        for(const it of c.modulate||[])if(it.mode==='expr'){
            const r=compileExpression(it.expr,{particle:false,attributes:c.attributes,params:c.paramDefs});
            if(r.error)(this.exprErrors||(this.exprErrors=[])).push({expr:it.expr,error:r.error});else this.modExprs.set(it.path,r.fn);
        }
        const by={birth:[],death:[],collision:[],interval:[],distance:[]};
        for(const ev of c.events||[])if(ev.target&&ev.count>0||ev.broadcast)by[ev.on].push(ev);
        this.eventsBy=Object.values(by).some(list=>list.length)?by:null;
        this.burstState=(c.bursts||[]).map(b=>({next:b.time,done:0}));
    }
    /** 这一步随时间变化的字段的当前值（没有就是 null）。 */
    prepareModulate(){
        const c=this.config,list=c.modulate;
        if(!list||!list.length){this.mod=null;return;}
        const map=this.mod||(this.mod=new Map());map.clear();
        for(const it of list){
            if(it.mode==='expr'){const fn=this.modExprs?.get(it.path);if(fn){const v=fn(this,-1),base=readPath(c,it.path);map.set(it.path,Array.isArray(base)?[v,v]:v);}continue;}
            const t=c.duration>0?this.elapsed/c.duration:(it.repeat?(this.time%it.cycle)/it.cycle:this.time/it.cycle);
            const s=sampleCurve(it.keys,clamp(t,0,1)),base=readPath(c,it.path);
            if(Array.isArray(base))map.set(it.path,it.mode==='set'?[s,s]:[base[0]*s,base[1]*s]);
            else if(typeof base==='number')map.set(it.path,it.mode==='mul'?base*s:s);
        }
    }
    random(){let x=this.rng;x^=x<<13;x^=x>>>17;x^=x<<5;this.rng=x>>>0;return this.rng/4294967296;}
    randomRange(a){return a[0]+(a[1]-a[0])*this.random();}
    configure(config){
        if(config.maximum!==this.pool.maximum)this.pool.resize(config.maximum);
        if(JSON.stringify(config.environment)!==JSON.stringify(this.config.environment)||config.space!==this.config.space||config.collision.enabled!==this.config.collision.enabled)this.pool.outsideAge.fill(0);
        if(config.space!==this.config.space||config.trail.mode!==this.config.trail.mode){this.trailPoints=[];this.previousPose=null;this.trailDistance=0;}
        else if(config.binding?.targetId!==this.config.binding?.targetId||config.binding?.targetName!==this.config.binding?.targetName)this.breakTrail();
        this.config=config;this.lut=buildLut(config);this.prepareFeatures();this.revision++;
    }
    breakTrail(){
        this.previousPose=null;this.trailDistance=0;
        if(this.trailPoints.length&&!this.trailPoints.at(-1).break)this.trailPoints.push({break:true,time:this.time});
        this.revision++;
    }
    reset(){this.pool.clear();this.script?.reset();this.rng=this.config.seed;this.elapsed=this.fraction=this.time=0;this.burstState=(this.config.bursts||[]).map(b=>({next:b.time,done:0}));this.distancePose=null;this.distanceLeft=0;this.eventOut.length=0;this.emitting=this.config.enabled;this.paused=false;this.events.clear();this.trailPoints=[];this.previousPose=null;this.trailDistance=0;this.contacts.clear();this.previousCollisionMatrix=null;this.revision++;}
    clear(){this.pool.clear();this.script?.reset();this.trailPoints=[];this.previousPose=null;this.events.clear();this.contacts.clear();this.previousCollisionMatrix=null;this.revision++;}
    removeParticle(position,reason){const i=this.pool.alive[position];this.script?.run('onDeath',i,0,null,reason);
        if(this.eventsBy&&(reason==='lifetime'||reason==='collision'))for(const ev of this.eventsBy.death)recordEvent(this,ev,i);this.contacts.delete(i);this.pool.removeAt(position);this.revision++;}
    finishBirth(index,initialize){
        if(this.script)this.script.prepareBirth(index,initialize);else initialize?.();
        if(this.acceptBirth&&!this.acceptBirth(this.pool.x[index],this.pool.y[index])){this.pool.removeAt(this.pool.count-1);return false;}
        this.script?.run('onSpawn',index);
        if(this.script&&this.acceptBirth&&!this.acceptBirth(this.pool.x[index],this.pool.y[index])){this.script.cancelBirth(index);this.pool.removeAt(this.pool.count-1);return false;}return true;
    }
    spawn(count,globalAvailable=Infinity,origin=this.pose,radial=false,deferScript=false){
        const wanted=Number.isFinite(count)?Math.floor(Math.max(0,count)):0,amount=Math.floor(Math.max(0,Math.min(wanted,this.pool.available,globalAvailable))),p=this.pool,c=this.config;
        const mod=this.mod,speedRange=mod?.get('speed')??c.speed,lifeRange=mod?.get('life')??c.life,sizeRange=mod?.get('size')??c.size,
            rotationRange=mod?.get('rotation')??c.rotation,spinRange=mod?.get('spin')??c.spin,baseDirection=mod?.get('direction')??c.direction,spread=mod?.get('spread')??c.spread,
            shapeWidth=mod?.get('shape.width')??c.shape.width,shapeHeight=mod?.get('shape.height')??c.shape.height;
        this.dropped+=wanted-amount;
        /*
         * 出生区域（只在角色造型里出生）按拒绝采样：抽一个点，不在区域里就扔掉。以前扔掉就算了，
         * 区域比发射形状小多少，实际发射率就少多少，也不记进 dropped。现在一颗最多重抽 8 次。
         */
        let accepted=0,retries=0;for(let n=0;n<amount;n++){
            const i=p.allocate();this.contacts.delete(i);let x=0,y=0,sampleAngle=0,sampled=-1;const shape=c.shape,sw=shapeWidth,sh=shapeHeight;
            if(shape.type==='line')x=(this.random()-.5)*sw;
            else if(shape.type==='circle'||shape.type==='ring'){const angle=this.random()*Math.PI*2,r=shape.type==='ring'||shape.edge?1:Math.sqrt(this.random());x=Math.cos(angle)*sw*.5*r;y=Math.sin(angle)*sh*.5*r;}
            else if(shape.type==='rectangle'){
                x=(this.random()-.5)*sw;y=(this.random()-.5)*sh;
                if(shape.edge){const s=this.random()*(sw+sh)*2;if(s<sw)y=-sh/2;
                    else if(s<sw+sh)x=sw/2;else if(s<2*sw+sh)y=sh/2;else x=-sw/2;}
            }
            else if(shape.type==='arc'){
                // 弧：从 arcStart 开始转 arc 度（0° 朝上、顺时针），实心或只在边上
                const a=(shape.arcStart+this.random()*shape.arc)*Math.PI/180,r=shape.edge?1:Math.sqrt(this.random());
                x=Math.sin(a)*sw*.5*r;y=Math.cos(a)*sh*.5*r;sampleAngle=a*180/Math.PI;
            }else if(shape.type==='path'&&shape.points.length){
                const q=samplePath(shape.points,shape.closed,this.random(),this.pathTmp||(this.pathTmp={x:0,y:0,angle:0}));x=q.x;y=q.y;sampleAngle=q.angle-90;
            }else if((shape.type==='image'||shape.type==='text')&&this.shapeSamples?.count){
                const s=this.shapeSamples;sampled=Math.floor(this.random()*s.count);x=s.xs[sampled];y=s.ys[sampled];sampleAngle=s.angles[sampled];
            }
            const rotation=origin.angle*Math.PI/180,cs=Math.cos(rotation),sn=Math.sin(rotation);
            if(c.space==='local'){
                if(origin===this.pose){p.x[i]=x;p.y[i]=y;}
                else{
                    // Distance-sampled births are on the travelled segment,
                    // expressed relative to the current emitter afterwards.
                    const dx=origin.x+x*cs+y*sn-this.pose.x,dy=origin.y-x*sn+y*cs-this.pose.y;
                    const current=this.pose.angle*Math.PI/180,localCos=Math.cos(current),localSin=Math.sin(current);
                    p.x[i]=dx*localCos-dy*localSin;p.y[i]=dx*localSin+dy*localCos;
                }
            }else{p.x[i]=origin.x+x*cs+y*sn;p.y[i]=origin.y-x*sn+y*cs;}
            // 形状带朝向：边缘朝外（法线）或沿着走（切线），「方向」变成相对它再偏多少
            // 采样点记的都是法线（朝外 / 路径的左侧）；切线 = 法线 + 90°
            const oriented=shape.orient==='normal'?sampleAngle:shape.orient==='tangent'?sampleAngle+90:0;
            const direction=(baseDirection+oriented+(radial?n/Math.max(amount,1)*spread:(this.random()-.5)*spread)+(c.space==='local'?0:origin.angle))*Math.PI/180;
            const speed=this.randomRange(speedRange);p.vx[i]=Math.sin(direction)*speed;p.vy[i]=Math.cos(direction)*speed;
            p.age[i]=0;p.outsideAge[i]=0;p.life[i]=Math.max(.01,this.randomRange(lifeRange));p.size[i]=this.randomRange(sizeRange);
            p.angle[i]=this.randomRange(rotationRange)*Math.PI/180;p.spin[i]=this.randomRange(spinRange)*Math.PI/180;
            p.random[i]=this.random()*Math.PI*2;p.frame[i]=c.appearance.randomFrame?Math.floor(this.random()*frameCountOf(c.appearance)):0;
            p.pierce[i]=c.collision.pierce;p.lastHit[i]=-1;
            p.transitionDecision[i]=0;p.transferStep[i]=-1;p.transferFrame[i]=-1;
            p.physicalVelocity[i]=0;
            p.rotationPolicy[i]=0;p.rotationOffset[i]=this.lut[3];
            for(const key of VISUAL_FIELDS)p[key][i]=1;
            for(const key of MUL_FIELDS)p[key][i]=1;
            p.evClock[i]=0;p.depth[i]=this.spawnDepth;
            if(c.trail.mode==='each'){const h=this.ensureHistory();h.count[i]=0;h.head[i]=0;}
            if(c.appearance.sources.length>1&&!sequenceOf(c.appearance))p.frame[i]=Math.floor(this.random()*c.appearance.sources.length);
            const attrs=c.attributes;if(attrs?.length)for(let k=0;k<attrs.length;k++)p[ATTR_FIELDS[k]][i]=attrs[k].default;
            if(sampled>=0&&shape.takeColor&&this.shapeSamples?.colors){const cs3=this.shapeSamples.colors;p.red[i]=cs3[sampled*3];p.green[i]=cs3[sampled*3+1];p.blue[i]=cs3[sampled*3+2];}
            if(this.compiled?.init.length)applyInitSetters(this,this.compiled.init,i);
            if(deferScript||this.finishBirth(i)){accepted++;if(this.eventsBy?.birth.length&&!deferScript)for(const ev of this.eventsBy.birth)recordEvent(this,ev,i);}
            else if(this.acceptBirth&&retries<8*(n+1)&&retries<amount*8){retries++;n--;}
            else this.dropped++;
        }
        if(accepted)this.revision++;return accepted;
    }
    /** 定时爆发：到点放一把，重复几次、隔多久、概率多少（每一轮从头算）。 */
    runBursts(available){
        const c=this.config;let births=0;
        for(let k=0;k<c.bursts.length;k++){
            const b=c.bursts[k],st=this.burstState[k]||(this.burstState[k]={next:b.time,done:0});
            let guard=0;
            while(this.elapsed+1e-9>=st.next&&(b.cycles===0||st.done<b.cycles)&&guard++<8){
                if(b.probability>=1||this.random()<b.probability)births+=this.spawn(b.count,Math.max(0,available-births),this.pose,b.even);
                st.done++;st.next+=b.interval;
            }
        }
        return births;
    }
    /** 按距离发射：发射器每走 spawnDistance 像素放一颗，沿走过的那段均匀排开。 */
    spawnAlongPath(available){
        const c=this.config,pose=this.pose,old=this.distancePose;let births=0;
        this.distancePose={x:pose.x,y:pose.y,angle:pose.angle};
        if(!old)return 0;
        const d=Math.hypot(pose.x-old.x,pose.y-old.y);
        if(d<1e-6||d>Math.max(c.trail.breakDistance,c.spawnDistance*64))return 0;
        let at=c.spawnDistance-this.distanceLeft,made=0;
        for(;at<=d&&made<1024;at+=c.spawnDistance,made++){
            const t=at/d;births+=this.spawn(1,Math.max(0,available-births),{x:old.x+(pose.x-old.x)*t,y:old.y+(pose.y-old.y)*t,angle:pose.angle});
        }
        this.distanceLeft=(this.distanceLeft+d)%c.spawnDistance;
        return births;
    }
    /**
     * 每颗粒子一条拖尾（trail.mode = 'each'）：每颗粒子记最近 segments 个历史点（环形），走过
     * trail.spacing 像素记一个。数组跟着池子长。
     */
    ensureHistory(){
        const c=this.config;if(c.trail.mode!=='each'){this.history=null;return null;}
        const S=c.trail.segments,cap=this.pool.x.length;
        if(!this.history||this.history.S!==S||this.history.cap<cap){
            const old=this.history,h={S,cap,x:new Float32Array(cap*S),y:new Float32Array(cap*S),count:new Uint8Array(cap),head:new Uint8Array(cap)};
            if(old&&old.S===S){h.x.set(old.x);h.y.set(old.y);h.count.set(old.count);h.head.set(old.head);}
            this.history=h;
        }
        return this.history;
    }
    recordHistory(i){
        const h=this.history,S=h.S,p=this.pool,n=h.count[i];
        if(n){const last=(h.head[i]-1+S)%S,dx=p.x[i]-h.x[i*S+last],dy=p.y[i]-h.y[i*S+last];if(dx*dx+dy*dy<this.config.trail.spacing*this.config.trail.spacing)return;}
        h.x[i*S+h.head[i]]=p.x[i];h.y[i*S+h.head[i]]=p.y[i];h.head[i]=(h.head[i]+1)%S;h.count[i]=Math.min(S,n+1);
    }
    /** 碰撞事件（粒子撞到了、没死：反弹、穿透）：collision.js 在命中点调。 */
    collisionEvents(i){if(this.eventsBy)for(const ev of this.eventsBy.collision)recordEvent(this,ev,i);}
    step(dt,world,available=Infinity){
        if(this.paused)return 0;
        const birthSerial=this.pool.serial,births=this.beginEmission(dt,available);
        this.updateParticles(dt,world,{birthSerial});return births;
    }
    // Emission and lifetime remain owned here when a physics world owns motion.
    // The standalone step still uses the same order and conversion timing.
    beginEmission(dt,available=Infinity){
        this.transferredThisStep=0;
        if(this.paused&&!this.motionOwner?.world?.prewarmStepping)return 0;const c=this.config,p=this.pool,oldElapsed=this.elapsed,hadGeometry=p.count||this.trailPoints.length;this.time+=dt;this.elapsed+=dt;
        let births=0;this.lastDt=dt;this.prepareModulate();const mod=this.mod;
        const activeDt=c.duration&&!c.loop?Math.min(dt,Math.max(0,c.duration-oldElapsed)):dt;
        if(this.emitting&&!c.eventOnly&&c.bursts.length)births+=this.runBursts(Math.max(0,available-births));
        if(this.emitting&&!c.eventOnly&&c.spawnDistance>0)births+=this.spawnAlongPath(Math.max(0,available-births));
        if(this.emitting&&!c.eventOnly){this.fraction+=(mod?.get('rate')??c.rate)*activeDt*(this.rateScale??1);const count=Math.floor(this.fraction+1e-10);this.fraction=Math.max(0,this.fraction-count);births=this.spawn(count,available);}
        if(c.duration&&this.elapsed+1e-10>=c.duration){
            if(c.loop){
                const loops=Math.floor((this.elapsed+1e-10)/c.duration);this.elapsed=Math.max(0,this.elapsed-loops*c.duration);
                // 新的一轮：定时爆发从头来
                this.burstState=c.bursts.map(b=>({next:b.time,done:0}));
                if(this.emitting&&c.burst&&!c.eventOnly){for(let i=0;i<Math.min(loops,8);i++)births+=this.spawn(c.burst,Math.max(0,available-births),this.pose,c.burstEven);this.dropped+=Math.max(0,loops-8)*c.burst;}
            }else this.emitting=false;
        }
        if(c.trail.mode!=='none'){
            const old=this.previousPose,pose=this.pose;
            if(old){const distance=Math.hypot(pose.x-old.x,pose.y-old.y);
                if(distance>c.trail.breakDistance){this.trailDistance=0;if(c.trail.mode==='ribbon'&&this.emitting)this.trailPoints.push({break:true,time:this.time},{...pose,time:this.time});}
                else if(distance>1e-6){
                    const first=c.trail.spacing-this.trailDistance;let generated=0;
                    for(let d=first;d<=distance&&generated<1024;d+=c.trail.spacing,generated++){
                        const t=d/distance,point={x:old.x+(pose.x-old.x)*t,y:old.y+(pose.y-old.y)*t,angle:pose.angle,time:this.time};
                        if(c.trail.mode==='particles'&&this.emitting)births+=this.spawn(1,Math.max(0,available-births),point);
                        else if(c.trail.mode==='ribbon'&&this.emitting)this.trailPoints.push(point);
                    }this.trailDistance=(this.trailDistance+distance)%c.trail.spacing;
                }
            }else if(c.trail.mode==='ribbon'&&this.emitting)this.trailPoints.push({...pose,time:this.time});
            this.previousPose={...pose};while(this.trailPoints.length&&(this.trailPoints[0].time<this.time-c.trail.lifetime||this.trailPoints.length>2048))this.trailPoints.shift();
        }
        if(hadGeometry||p.count||births||this.trailPoints.length)this.revision++;return births;
    }
    updateParticles(dt,world,{birthSerial=this.pool.serial,externalMotion=false,motionDt=dt}={}){
        if(this.paused&&!this.motionOwner?.world?.prewarmStepping)return;
        const c=this.config,p=this.pool,hadGeometry=p.count||this.trailPoints.length;
        const matrix=!externalMotion&&c.collision.enabled?collisionMatrix(this):null,recycling=!externalMotion&&c.environment.recycle&&!c.collision.enabled&&!c.lighting.occlude&&this.recycleView;
        const rule=c.transition,target=rule.enabled?this.resolveTransition?.(rule.targetId):null;
        /*
         * 重力和风是世界方向的力。本地空间里粒子坐标跟着发射器转，力得先转进发射器的坐标系，
         * 不然角色一转身，重力也跟着转（倒立的角色冒出来的烟往上掉）。
         */
        const mod=this.mod,mv=key=>mod?.get('motion.'+key)??c.motion[key];
        const m={gravityX:mv('gravityX'),gravityY:mv('gravityY'),windX:mv('windX'),windY:mv('windY'),drag:mv('drag'),noise:mv('noise'),frequency:c.motion.frequency};
        let forceX=m.gravityX+m.windX,forceY=m.gravityY+m.windY;
        const forces=!externalMotion?prepareForces(this,this.worldApi):null,setters=this.compiled?.update.length?this.compiled.update:null;
        const intervalEvents=this.eventsBy?.interval.length?this.eventsBy.interval:null,distanceEvents=this.eventsBy?.distance.length?this.eventsBy.distance:null;
        const trailEach=c.trail.mode==='each'?this.ensureHistory():null;
        if(c.space==='local'&&this.pose.angle){
            const a=this.pose.angle*Math.PI/180,cs=Math.cos(a),sn=Math.sin(a),fx=forceX,fy=forceY;
            forceX=cs*fx-sn*fy;forceY=sn*fx+cs*fy;
        }
        for(let n=p.count-1;n>=0;n--){
            const i=p.alive[n];if(this.transferPending(i))continue;
            if(this.script?.pending.has(i))continue;
            const oldAge=p.age[i],threshold=rule.unit==='seconds'?rule.at:rule.at*p.life[i];
            const due=rule.enabled&&threshold<=p.life[i]+1e-8&&oldAge+dt+1e-8>=threshold;
            if(due&&!p.transitionDecision[i])p.transitionDecision[i]=this.random()<rule.probability?1:2;
            const converting=due&&(p.transitionDecision[i]===1||p.transitionDecision[i]===3)&&target?.pool.available;
            // Coupled particles transition after a shared physical substep;
            // never integrate individual particles with different physical dt.
            const stepDt=!externalMotion&&converting&&p.transitionDecision[i]!==3?Math.max(0,Math.min(dt,threshold-oldAge)):dt;
            p.age[i]+=stepDt;if(!converting&&p.age[i]>=p.life[i]){this.removeParticle(n,'lifetime');continue;}
            const o=Math.min(255,Math.floor(p.age[i]/p.life[i]*255))*8;
            if(!externalMotion){
            const phase=p.random[i]+this.time*m.frequency*6.283185;
            p.vx[i]+=(forceX+Math.sin(phase)*m.noise)*stepDt;
            p.vy[i]+=(forceY+Math.cos(phase*.79)*m.noise)*stepDt;
            if(forces)applyForces(this,forces,i,stepDt);
            const drag=Math.exp(-m.drag*stepDt);p.vx[i]*=drag;p.vy[i]*=drag;
            // Existing particles leaving physics already have actual velocity.
            // Reapplying a birth speed curve (possibly zero) would change it.
            const speedScale=p.physicalVelocity[i]?1:this.lut[o+2];
            const dx=p.vx[i]*stepDt*speedScale,dy=p.vy[i]*stepDt*speedScale;let nx=p.x[i]+dx,ny=p.y[i]+dy;
            if(c.collision.enabled&&world){
                const survived=resolveParticleMotion(this,i,nx,ny,stepDt,world,matrix,p.birth[i]<=birthSerial?this.previousCollisionMatrix:null);
                if(!survived){this.removeParticle(n,'collision');continue;}nx=this.motionResult[0];ny=this.motionResult[1];
            }
            p.x[i]=nx;p.y[i]=ny;
            }
            p.angle[i]+=p.spin[i]*(externalMotion?motionDt:stepDt);
            if(setters)applyUpdateSetters(this,setters,i,stepDt);
            if(trailEach)this.recordHistory(i);
            if(intervalEvents)for(const ev of intervalEvents)if(Math.floor(p.age[i]/ev.every)>Math.floor((p.age[i]-stepDt)/ev.every))recordEvent(this,ev,i);
            if(distanceEvents){
                const before=p.evClock[i];p.evClock[i]+=Math.hypot(p.vx[i],p.vy[i])*stepDt;
                for(const ev of distanceEvents)if(Math.floor(p.evClock[i]/ev.every)>Math.floor(before/ev.every))recordEvent(this,ev,i);
            }
            if(!this.script?.pending.has(i))this.script?.run('onUpdate',i,stepDt);
            if(this.script?.pending.has(i))continue;
            if(converting){
                if(transferParticle(this,i,target,rule,this.stepSerial)){this.removeParticle(n,'convert');continue;}
                p.transitionDecision[i]=3;if(p.age[i]>=p.life[i]){this.removeParticle(n,'lifetime');continue;}
            }
            p.outsideAge[i]=recycling&&outsideRecycleView(this,i,o)?p.outsideAge[i]+stepDt:0;
            if(p.outsideAge[i]>0&&p.outsideAge[i]+1e-6>=c.environment.delay){this.removeParticle(n,'recycle');this.recycled++;}
        }
        if(matrix)this.previousCollisionMatrix=matrix;
        if(hadGeometry||p.count||this.trailPoints.length)this.revision++;
    }
    transferPending(i){return this.pool.transferStep[i]===this.stepSerial||Boolean(this.stepFrame?.current&&this.pool.transferFrame[i]===this.stepFrame.current);}
    curveRotation(i,offset){const policy=this.pool.rotationPolicy[i];return policy===1?this.pool.rotationOffset[i]:policy===2?0:this.lut[offset+3];}
    worldPosition(i,out){const p=this.pool;if(this.config.space!=='local'){out[0]=p.x[i];out[1]=p.y[i];return out;}
        const a=this.pose.angle*Math.PI/180,cs=Math.cos(a),sn=Math.sin(a);out[0]=this.pose.x+p.x[i]*cs+p.y[i]*sn;out[1]=this.pose.y-p.x[i]*sn+p.y[i]*cs;return out;}
    samples(maximum,sourceColor=null){
        const p=this.pool,c=this.config.lighting;
        const groups=Array.from({length:Math.min(maximum,c.samples)},(_,index)=>({index,x:0,y:0,r:0,g:0,b:0,weight:0})),point=[0,0];
        if(!groups.length)return [];
        const accumulate=(x,y,o,area,frame,index)=>{
            if(this.config.region?.render){const m=usesScreenCoordinates(this)?this.screenMatrix:null;if(!sampleRegion(this.region,m?m[0]*x+m[2]*y+m[4]:x,m?m[1]*x+m[3]*y+m[5]:y))return;}
            const texture=sourceColor?sourceColor(frame):null,weight=this.lut[o+1]*(index===undefined?1:p.opacity[index])*area*(texture?texture[3]:1);if(weight<=0)return;
            let groupIndex=x<this.pose.x?0:1;
            if(index!==undefined&&groups.length>1){
                const old=p.lightGroup[index],band=Math.min(20,c.radius*.04);
                if(old===0&&x<this.pose.x+band)groupIndex=0;else if(old===1&&x>this.pose.x-band)groupIndex=1;
                p.lightGroup[index]=groupIndex;
            }
            const group=groups[groups.length===1?0:groupIndex];
            group.weight+=weight;group.x+=x*weight;group.y+=y*weight;
            group.r+=this.lut[o+4]*(index===undefined?1:p.red[index])*weight*(texture?texture[0]:1);group.g+=this.lut[o+5]*(index===undefined?1:p.green[index])*weight*(texture?texture[1]:1);group.b+=this.lut[o+6]*(index===undefined?1:p.blue[index])*weight*(texture?texture[2]:1);
        };
        const look=this.config.appearance,clock=sourceColor&&!(look.sources.length>1&&!sequenceOf(look))?frameClock({...look,frameBlend:false}):null;
        for(let n=0;n<p.count;n++){
            const i=p.alive[n],o=Math.min(255,Math.floor(p.age[i]/p.life[i]*255))*8;this.worldPosition(i,point);
            accumulate(point[0],point[1],o,p.size[i]*p.size[i]*this.lut[o]*this.lut[o],clock?clock(p.age[i],p.life[i],p.frame[i]):p.frame[i],i);
        }
        if(this.config.trail.mode==='ribbon')for(let i=1;i<this.trailPoints.length;i++){
            const a=this.trailPoints[i-1],b=this.trailPoints[i];if(a.break||b.break)continue;
            const o=Math.min(255,Math.max(0,Math.floor((this.time-b.time)/this.config.trail.lifetime*255)))*8;
            accumulate((a.x+b.x)/2,(a.y+b.y)/2,o,this.config.trail.width*this.lut[o]*Math.hypot(b.x-a.x,b.y-a.y),0);
        }
        const total=groups.reduce((sum,g)=>sum+g.weight,0);return groups.filter(g=>g.weight>0).map(g=>({
            x:g.x/g.weight,y:g.y/g.weight,color:[g.r/g.weight,g.g/g.weight,g.b/g.weight],intensity:c.illuminate*g.weight/total,
            weight:g.weight*c.illuminate,priority:c.priority,
            radius:c.radius,height:c.height,falloff:c.falloff,sourceRadius:Math.min(12,c.radius*.08),layer:c.layer,
            sourceTargetId:this.target?.id||`particles:${this.config.id}`,sourceTargetName:this.config.name,sourceSampleIndex:g.index,shadowGroup:`particles:${this.config.id}`}));
    }
}
