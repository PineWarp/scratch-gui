import {collisionMatrix} from './collision.js';

export function deferTransferredBirth(source,target,index){
    target.pool.transferStep[index]=target.stepSerial;
    const sourceClock=source.motionOwner?.world||source.simulationClock,targetClock=target.motionOwner?.world||target.simulationClock;
    if(sourceClock!==targetClock&&source.stepFrame===target.stepFrame&&target.stepFrame?.current)target.pool.transferFrame[index]=target.stepFrame.current;
}

// All particle types use this same coordinate conversion and destination birth.
export const transferParticle=(source,index,target,rule,stepSerial,initialize)=>{
    const a=collisionMatrix(source),b=collisionMatrix(target),det=b[0]*b[3]-b[1]*b[2];
    if(!a.every(Number.isFinite)||!b.every(Number.isFinite)||Math.abs(det)<1e-10||!target.pool.available)return false;
    if(target.spawn(1,1,target.pose,false,true)!==1)return false;
    const p=source.pool,q=target.pool,j=q.alive[q.count-1];
    const x=a[0]*p.x[index]+a[2]*p.y[index]+a[4]-b[4],y=a[1]*p.x[index]+a[3]*p.y[index]+a[5]-b[5];
    q.x[j]=(b[3]*x-b[2]*y)/det;q.y[j]=(-b[1]*x+b[0]*y)/det;
    const vx=a[0]*p.vx[index]+a[2]*p.vy[index],vy=a[1]*p.vx[index]+a[3]*p.vy[index],mix=rule.inheritVelocity;
    q.vx[j]=q.vx[j]*(1-mix)+(b[3]*vx-b[2]*vy)/det*mix;
    q.vy[j]=q.vy[j]*(1-mix)+(-b[1]*vx+b[0]*vy)/det*mix;
    if(rule.inheritSize)q.size[j]=p.size[index]*Math.sqrt(Math.abs(a[0]*a[3]-a[1]*a[2])/Math.abs(det));
    // A transferred birth is simulated next fixed step, independently of map
    // order. This also bounds cycles to at most one transfer per step.
    deferTransferredBirth(source,target,j);
    if(!target.finishBirth(j,()=>initialize?.(j)))return false;
    source.transferredThisStep++;
    return true;
};
