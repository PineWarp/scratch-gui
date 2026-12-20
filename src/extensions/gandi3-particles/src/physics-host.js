import {captureEmitterRuntime, prepareEmitterRuntime, restoreEmitterRuntime} from './runtime-checkpoint.js';
import {usesScreenCoordinates} from '@gandi-engine/fx-core/src/script/coordinates.js';

// Versioned runtime API. The physics extension does not import the particle
// implementation or run a second copy of its controller.
export class ParticlePhysicsHost {
    constructor(controller){this.controller=controller;this.version=1;this.sharedLiquidVersion=1;this.prewarmVersion=1;this.contactVersion=1;this.checkpointVersion=1;}
    captureCheckpoint(e){return captureEmitterRuntime(this.controller,e);}
    prepareCheckpoint(input,options){return prepareEmitterRuntime(this.controller,input,options);}
    restoreCheckpoint(plan){return restoreEmitterRuntime(this.controller,plan);}
    emitter(id){const e=this.controller.emitters.get(String(id));if(!e)throw Error('找不到发射器：'+id);return e;}
    space(e){return usesScreenCoordinates(e)?'screen':'world';}
    matrix(e){
        if(e.config.space!=='local')return [1,0,0,1,0,0];
        const angle=e.pose.angle*Math.PI/180,cs=Math.cos(angle),sn=Math.sin(angle);
        return [cs,-sn,sn,cs,e.pose.x,e.pose.y];
    }
    active(e){const c=this.controller;return !c.disposed&&c.state.enabled&&!e.prewarming&&(e.motionOwner?.world?.prewarmStepping?e.config.enabled:!c.stopped&&!c.paused&&!e.paused);}
    claim(e,owner){
        if(e.motionOwner&&e.motionOwner!==owner)throw Error('发射器已接入另一个物理世界');
        owner.pendingPrewarm=e.prewarming?e.prewarmRemaining/60:0;
        this.controller.cancelPrewarm(e);e.motionOwner=owner;
        e.pool.onRemove=(index,generation)=>owner.removeParticle(index,generation);
        // 粒子池按需长大（simulation.js 的 ParticlePool.grow），物理那边按池子长度开的平行数组得跟着长
        e.pool.onGrow=()=>owner.resize?.();
    }
    release(e,owner){if(e.motionOwner!==owner)return;e.motionOwner=null;e.pool.onRemove=null;e.pool.onGrow=null;this.controller.requestDraw();}
    removeEmitter(e,removeConfiguration=false){
        if(e.motionOwner)e.motionOwner.release(removeConfiguration);
        else if(removeConfiguration)this.controller.registry.getCapability('physics')?.particleCoupling?.detach?.(e.config.id);
    }
    begin(links,dt){
        const c=this.controller;c.beginStep(links.map(link=>link.emitter));
        for(const link of links){const e=link.emitter;c.updatePose(e);if(e.motionOwner!==link||!(link.active?link.active():this.active(e)&&!link.error))continue;
            e.rateScale=1;e.beginEmission(dt*c.state.timeScale,c.available());
        }
        c.scripts.flush();
    }
    finish(links,dt){
        const c=this.controller;
        for(const link of links)if(link.emitter.motionOwner===link&&(link.active?link.active():this.active(link.emitter)&&!link.error)){
            link.emitter.updateParticles(dt*c.state.timeScale,null,{externalMotion:true,motionDt:dt});
        }
        // 接了物理的层不走控制器自己的那一步：它们记下的事件（碰到时、消失时……）在这里变成子粒子和通知，
        // 否则作品里只有接物理的层时没人来收
        c.processEvents();c.scripts.flush();c.requestDraw();
    }
    contacts(links,dt){
        const c=this.controller;
        for(const link of links){const e=link.emitter;if(e.motionOwner!==link||!this.active(e))continue;
            for(const event of link.contactEvents||[]){const {index,generation,hit}=event;if(e.pool.slot[index]<0||e.pool.generation[index]!==generation||e.script?.pending.has(index))continue;
                // 物理那边把碰到的角色（克隆体就是那一只、软体也认）挂在 hit.target 上；老版本的物理包没有它，按刚体找
                hit.targetId=hit.target?.id||(hit.body?link.manager.controller.objects.get(hit.body)?.target?.id||'':'');
                e.events.push({...hit,emitterId:e.config.id,particleId:e.pool.handle(index)});
                // 效果里「碰到时」的子粒子和通知：接触开始的那一下算一次碰到，和自带碰撞在命中点记的是同一种事件
                if(hit.phase!=='end'&&e.eventsBy?.collision.length){e.hitOther=hit.targetId;e.collisionEvents(index);e.hitOther='';}
                e.script?.run(hit.phase==='end'?'onContactEnd':'onCollision',index,dt,hit);
            }
        }c.scripts.flush();
    }
}
