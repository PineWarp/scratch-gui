import {collisionMatrix} from './collision.js';
import {scriptView, scriptReadonly, scriptFunction, SCRIPT_LIMITS, compileScript} from '@gandi-engine/fx-core/src/script/script-language.js';
import {parameterValue} from '@gandi-engine/fx-core/src/script/script-parameters.js';
import {normalizeModule} from '@gandi-engine/fx-core/src/script/script-model.js';
import {transferParticle, deferTransferredBirth} from './transition.js';

const scalar=(v,min=-1e6,max=1e6)=>{if(typeof v!=='number'||!Number.isFinite(v))throw Error('粒子属性需要有限数值');return Math.max(min,Math.min(max,v));};
const numeric={x:['x'],y:['y'],vx:['vx'],vy:['vy'],size:['size',.01,2048],life:['life',.01,120],age:['age',0,120],rotation:['angle',-36000,36000,Math.PI/180],spin:['spin',-36000,36000,Math.PI/180],opacity:['opacity',0,1]};
const colorChannels=['red','green','blue'];
const setColor=(pool,index,value)=>{if(typeof value!=='string'||!/^#[\da-f]{6}$/i.test(value))throw Error('颜色需要 #RRGGBB');for(let n=0;n<3;n++)pool[colorChannels[n]][index]=parseInt(value.slice(1+n*2,3+n*2),16)/255;};
const position=(e,index)=>{const m=collisionMatrix(e),p=e.pool;return {x:m[0]*p.x[index]+m[2]*p.y[index]+m[4],y:m[1]*p.x[index]+m[3]*p.y[index]+m[5]};};
const localPosition=(e,world)=>{const m=collisionMatrix(e),det=m[0]*m[3]-m[1]*m[2];if(!Number.isFinite(det)||Math.abs(det)<1e-10)return null;const x=world.x-m[4],y=world.y-m[5];return {x:(m[3]*x-m[2]*y)/det,y:(m[0]*y-m[1]*x)/det};};
const plain=v=>v&&typeof v==='object'&&(Object.getPrototypeOf(v)===null||Object.getPrototypeOf(v)===Object.prototype);

class Binding{
    constructor(manager,e,module,program){
        this.manager=manager;this.e=e;this.module=module;this.program=program;this.columns=new Map();this.pending=new Map();this.error=null;this.index=0;this.dt=0;this.hit=null;this.reason='';this.enabled=true;
        this.data=scriptView(key=>this.columns.get(key)?.[this.index]||0,(key,value)=>this.writeData(this.index,key,value));
        this.params=scriptReadonly(Object.create(null));
        const actions={kill:scriptFunction(()=>this.queue('kill')),convert:scriptFunction((id,patch={})=>this.queue('convert',id,1,patch))};
        this.particle=scriptView(key=>{
            const p=e.pool,i=this.index,field=numeric[key];if(field)return p[field[0]][i]/(field[3]||1);
            if(colorChannels.includes(key))return p[key][i];
            if(key==='color')return '#'+colorChannels.map(k=>Math.round(p[k][i]*255).toString(16).padStart(2,'0')).join('');
            if(key==='data')return this.data;if(key==='id')return p.handle(i);if(key==='progress')return Math.min(1,p.age[i]/p.life[i]);
            if(Object.hasOwn(actions,key))return actions[key];
            // 效果里声明的粒子属性（粒子编辑器「属性」）：按 id 或名字读
            const attr=this.attributeColumn(key);if(attr)return p[attr][i];
            throw Error('未知粒子属性 '+key);
        },(key,value)=>this.write(this.index,key,value));
        this.context=scriptView(key=>{
            if(key==='params')return this.params;if(key==='dt')return this.dt;if(key==='time')return e.time;
            if(key==='hit')return this.hit;if(key==='reason')return this.reason;
            if(key==='mouse')return scriptReadonly(manager.controller.worldApi?.mouse?.()||{x:0,y:0});
            if(key==='width')return this.manager.controller.runtime.renderer?._nativeSize?.[0]||480;
            if(key==='height')return this.manager.controller.runtime.renderer?._nativeSize?.[1]||360;
            if(key==='camera'){const m=manager.controller.runtime.renderer?._projection,w=manager.controller.runtime.renderer?._nativeSize?.[0]||480;
                const det=m?m[0]*m[5]-m[1]*m[4]:1;return scriptReadonly(m&&Math.abs(det)>1e-10?{x:(-m[5]*m[12]+m[4]*m[13])/det,y:(m[1]*m[12]-m[0]*m[13])/det,zoom:Math.hypot(m[0],m[4])*w/2,rotation:Math.atan2(m[4],m[0])*180/Math.PI}:{x:0,y:0,zoom:1,rotation:0});}
            if(Object.hasOwn(contextMethods,key))return contextMethods[key];throw Error('未知上下文属性 '+key);
        });
        const contextMethods={
            inRegion:scriptFunction((p,id=e.config.id)=>{if(p!==this.particle)throw Error('只能查询当前粒子');const target=manager.controller.emitters.get(String(id));if(!target)return false;manager.controller.regions.refresh(target);const w=position(e,this.index);return manager.controller.regions.contains(target,w.x,w.y);}),
            random:scriptFunction((min=0,max=1)=>scalar(min)+(scalar(max)-min)*e.random()),
            clamp:scriptFunction((v,a,b)=>Math.max(scalar(a),Math.min(scalar(b),scalar(v)))),
            lerp:scriptFunction((a,b,t)=>scalar(a)+(scalar(b)-a)*scalar(t)),
            screenPosition:scriptFunction(p=>{if(p!==this.particle)throw Error('只能读取当前粒子');const w=position(e,this.index),r=manager.controller.runtime.renderer,m=r?._projection,size=r?._nativeSize||[480,360];return m?{x:(m[0]*w.x+m[4]*w.y+m[12])*size[0]/2,y:(m[1]*w.x+m[5]*w.y+m[13])*size[1]/2}:w;}),
            worldPosition:scriptFunction(p=>{if(p!==this.particle)throw Error('只能读取当前粒子');return position(e,this.index);}),
            spawn:scriptFunction((id,count=1,patch={})=>this.queue('spawn',id,count,patch)),
            // 在同一个效果的另一层生成：写粒子编辑器里的层名（「火花」），不用管实际 id
            emit:scriptFunction((layer,count=1,patch={})=>{const name=String(layer??'');return this.queue('spawn',e.config.siblings?.[name]||name,count,patch);}),
            // 某个角色现在在哪（舞台坐标）；没有这个角色给 null
            target:scriptFunction(name=>{const at=manager.controller.worldApi?.spritePosition?.(String(name??''));return at?scriptReadonly({x:at.x,y:at.y}):null;})
        };
        try{this.refreshParameters();}catch(e){this.error={message:e.message,line:1,column:1,hook:'parameters'};}
    }
    refreshParameters(){
        for(const k of Object.keys(this.params))delete this.params[k];
        for(const def of this.module.parameters)this.params[def.key]=parameterValue(def,this.e.config.script.params[def.key]??def.default);
        this.enabled=this.e.config.script.enabled;
    }
    writeData(index,key,value){
        if(!/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(key))throw Error('自定义数值字段名无效');
        let data=this.columns.get(key);if(!data){if(this.columns.size>=16)throw Error('每颗粒子最多 16 个自定义数值');data=new Float64Array(this.e.pool.x.length);this.columns.set(key,data);}
        if(data.length<this.e.pool.x.length){const grown=new Float64Array(this.e.pool.x.length);grown.set(data);data=grown;this.columns.set(key,data);}
        data[index]=scalar(value);return value;
    }
    /** 声明过的粒子属性 → 池子里那一列（a0..a15）；没有给 null。 */
    attributeColumn(key){const k=(this.e.config.attributes||[]).findIndex(a=>a.id===key||a.name===key);return k>=0?`a${k}`:null;}
    write(index,key,value){
        const field=numeric[key],p=this.e.pool,attr=field?null:this.attributeColumn(key);
        if(field)p[field[0]][index]=scalar(value,field[1],field[2])*(field[3]||1);
        else if(attr)p[attr][index]=scalar(value);
        else if(colorChannels.includes(key))p[key][index]=scalar(value,0,1);
        else if(key==='color')setColor(p,index,value);else throw Error('此粒子属性不可修改：'+key);
        this.e.revision++;return value;
    }
    queue(kind,id,count=1,patch={}){
        if(this.reason&&kind!=='spawn')return false;
        if(kind!=='spawn'&&this.pending.has(this.index))return false;
        if(this.manager.queue.length>=2048)throw Error('脚本操作队列已满');
        id=String(id||'');if(kind!=='kill'&&!this.manager.target(this.e,id,kind==='convert'))return false;
        count=Math.floor(scalar(count,0,256));if(!count)return false;
        const changes=this.manager.checkPatch(patch),request={binding:this,kind,id,count,index:this.index,generation:this.e.pool.generation[this.index],world:position(this.e,this.index),patch:changes};
        if(kind!=='spawn')this.pending.set(this.index,request);this.manager.queue.push(request);return true;
    }
    run(hook,index,dt=0,hit=null,reason=''){
        if(!this.enabled||this.error||!this.program?.hooks.includes(hook)||this.manager.budget.left<=0)return;
        this.index=index;this.dt=dt;this.hit=hit?scriptReadonly(hit):null;this.reason=reason;const checkpoint=this.manager.queue.length;
        try{this.program.execute(hook,[this.particle,this.context],this.manager.budget);}
        catch(error){
            // 总预算用完：这次回调作废（排进去的命令撤掉），但脚本没错，下一步照常跑。
            // 以前一律记成错误，一个发射器的重脚本会让别的发射器的脚本永久停用。
            if(!error?.budgetExhausted)this.error={message:error.message,line:error.line,column:error.column,hook};
            for(const request of this.manager.queue.splice(checkpoint))if(request.kind!=='spawn')request.binding.pending.delete(request.index);
        }finally{this.reason='';this.hit=null;}
    }
    prepareBirth(index,initialize){for(const data of this.columns.values())if(index<data.length)data[index]=0;initialize?.();}
    cancelBirth(index){this.pending.delete(index);this.manager.queue=this.manager.queue.filter(r=>r.binding!==this||r.index!==index||r.generation!==this.e.pool.generation[index]);}
    spawn(index,initialize){this.prepareBirth(index,initialize);this.run('onSpawn',index);}
    reset(){this.error=null;this.pending.clear();this.manager.queue=this.manager.queue.filter(r=>r.binding!==this);for(const data of this.columns.values())data.fill(0);}
    status(){return {moduleId:this.module.id,name:this.module.name,enabled:this.enabled,active:this.enabled&&!this.error,error:this.error,fields:[...this.columns.keys()],hooks:this.program?.hooks||[]};}
}

export class ParticleScripts{
    constructor(controller){this.controller=controller;this.cache=new Map();this.queue=[];this.beginStep();}
    /*
     * 两份预算：模拟一步用 step，积木发的命令（发射、立即发射、重播）用 commands。
     * 命令以前直接把 step 那份重置 —— 「移动时发射」每帧发一次命令，等于每帧多给一整份预算。
     * 两份都在每一步开头补满。
     */
    beginStep(){this.stepBudget={left:SCRIPT_LIMITS.step};this.commandBudget={left:SCRIPT_LIMITS.step/4};this.budget=this.stepBudget;}
    /** 积木命令期间跑的回调记在命令那份预算上。 */
    withCommandBudget(fn){const previous=this.budget;this.budget=this.commandBudget;try{return fn();}finally{this.budget=previous;}}
    attach(e){
        const module=this.controller.moduleOf(e.config.script.moduleId);
        if(!module){e.script=null;return;}
        let cached=this.cache.get(module.id);
        if(!cached||cached.code!==module.code){try{cached={code:module.code,program:compileScript(module.code)};}catch(error){cached={code:module.code,error:{message:error.message,line:error.line,column:error.column,hook:'compile'}};}this.cache.set(module.id,cached);}
        if(e.script?.program===cached.program&&e.script?.module.id===module.id&&!cached.error){e.script.module=module;try{e.script.refreshParameters();}catch(error){e.script.error={message:error.message,line:1,column:1,hook:'parameters'};}return;}
        e.script=new Binding(this,e,module,cached.program);if(cached.error)e.script.error=cached.error;
    }
    define(value){const module=normalizeModule(value),program=compileScript(module.code),state=this.controller.state;
        if(!Object.hasOwn(state.modules,module.id)&&Object.keys(state.modules).length>=32)throw Error('最多 32 个脚本模块');
        state.modules[module.id]=module;this.cache.set(module.id,{code:module.code,program});
        for(const e of this.controller.emitters.values())if(e.config.script.moduleId===module.id){
            const previous=e.config.script.params,params={};
            for(const def of module.parameters)if(Object.hasOwn(previous,def.key)){
                try{params[def.key]=parameterValue(def,previous[def.key]);}catch{params[def.key]=def.default;}
            }
            e.config.script.params=params;this.attach(e);
        }
        this.controller.changed();return module;
    }
    remove(id){delete this.controller.state.modules[id];this.cache.delete(id);for(const e of this.controller.emitters.values())if(e.config.script.moduleId===id){e.script=null;e.config.script.moduleId='';}this.controller.changed();}
    target(source,id,converting=false){const target=this.controller.emitters.get(id);if(!target||converting&&target===source||!target.config.enabled||target.paused&&!target.motionOwner?.world?.prewarmStepping||target.prewarming||!target.pool.available)return null;return target;}
    checkPatch(patch){
        if(!plain(patch))throw Error('粒子覆盖参数需要对象');const result=Object.create(null);
        for(const [key,value]of Object.entries(patch)){
            if(numeric[key]){const f=numeric[key];result[key]=scalar(value,f[1],f[2]);}
            else if(key==='velocity'){if(!Array.isArray(value)||value.length!==2)throw Error('velocity 需要两个数');result.vx=scalar(value[0]);result.vy=scalar(value[1]);}
            else if(key==='color'){if(typeof value!=='string'||!/^#[\da-f]{6}$/i.test(value))throw Error('颜色需要 #RRGGBB');result.color=value;}
            else if(key==='data'){if(!plain(value)||Object.keys(value).length>16)throw Error('自定义数据需要最多 16 个数值');result.data=Object.fromEntries(Object.entries(value).map(([k,v])=>{if(!/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(k)||['__proto__','constructor','prototype'].includes(k))throw Error('无效自定义字段');return [k,scalar(v)];}));}
            else throw Error('未知粒子覆盖参数 '+key);
        }return result;
    }
    apply(target,index,patch){for(const [key,value]of Object.entries(patch)){
        if(key==='data'){for(const [k,v]of Object.entries(value))target.script?.writeData(index,k,v);}
        else if(key==='color')setColor(target.pool,index,value);
        else{const f=numeric[key];target.pool[f[0]][index]=value*(f[3]||1);}
    }}
    flush(){
        const requests=this.queue;this.queue=[];
        for(const request of requests){
            const {binding,kind,index,generation,patch,world}=request,source=binding.e,p=source.pool;
            if(kind!=='spawn')binding.pending.delete(index);
            if(!this.controller.emitters.has(source.config.id)||source.script!==binding)continue;
            const at=kind==='spawn'?-1:p.slot[index];
            if(kind!=='spawn'&&(at<0||p.generation[index]!==generation))continue;
            if(kind==='kill'){source.removeParticle(at,'script');continue;}
            const target=this.target(source,request.id,kind==='convert');if(!target)continue;
            if(kind==='convert'){
                if(transferParticle(source,index,target,{inheritVelocity:0,inheritSize:false},source.stepSerial,j=>this.apply(target,j,patch)))source.removeParticle(at,'convert');
            }else{
                const pos=localPosition(target,world);if(!pos)continue;
                const count=Math.min(request.count,this.controller.available(),target.pool.available);
                for(let n=0;n<count;n++){
                    if(target.spawn(1,1,target.pose,false,true)!==1)break;const j=target.pool.alive[target.pool.count-1];
                    target.pool.x[j]=pos.x;target.pool.y[j]=pos.y;deferTransferredBirth(source,target,j);
                    target.finishBirth(j,()=>this.apply(target,j,patch));
                }
            }
        }
    }
    clear(){this.queue=[];this.cache.clear();this.beginStep();}
    inspect(){return {modules:Object.values(this.controller.state.modules).map(m=>({id:m.id,name:m.name,parameters:m.parameters})),pending:this.queue.length,remainingInstructions:this.budget.left,limits:SCRIPT_LIMITS};}
}
