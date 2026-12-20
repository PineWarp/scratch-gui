import {clamp} from './config.js';
import {usesScreenCoordinates} from '@gandi-engine/fx-core/src/script/coordinates.js';

/*
 * 粒子和几何碰撞体的扫掠检测。
 *
 * 这条路是每颗开了碰撞的粒子每一步都要走的，1 万颗就是一步 1 万次，所以全程不分配：
 * 命中结果写进一个共用的 HIT 里（用完即丢，调用方在下一次检测前读完），格子键是整数，
 * 候选去重用递增的戳记，不用 Set。以前每次检测新建闭包、拼字符串键、复制一份命中对象，
 * 1 万颗粒子一帧约十万个小对象，GC 周期性地卡一下。
 */

/** 最近一次命中：t 是沿这一段走到的比例，(nx, ny) 是法线。 */
const HIT={t:0,nx:0,ny:0};

const circleHit=(x,y,dx,dy,cx,cy,r)=>{
    const ox=x-cx,oy=y-cy,a=dx*dx+dy*dy,c=ox*ox+oy*oy-r*r;
    if(c<=0){
        const len=Math.hypot(ox,oy);
        if(len>1e-9){HIT.t=0;HIT.nx=ox/len;HIT.ny=oy/len;return true;}
        const speed=Math.hypot(dx,dy);HIT.t=0;HIT.nx=speed?-dx/speed:1;HIT.ny=speed?-dy/speed:0;return true;
    }
    if(a<1e-12)return false;const b=2*(ox*dx+oy*dy),disc=b*b-4*a*c;if(disc<0)return false;
    const t=(-b-Math.sqrt(disc))/(2*a);if(t<0||t>1)return false;
    HIT.t=t;HIT.nx=(x+dx*t-cx)/r;HIT.ny=(y+dy*t-cy)/r;return true;
};
const boxHit=(x,y,dx,dy,left,right,bottom,top,inside)=>{
    let enter=0,exit=1,enx=0,eny=0,exx=0,exy=0;
    // x 轴
    if(Math.abs(dx)<1e-12){if(x<left||x>right)return false;}
    else{let a=(left-x)/dx,b=(right-x)/dx,sign=-1;if(a>b){const s=a;a=b;b=s;sign=1;}
        if(a>enter){enter=a;enx=sign;eny=0;}if(b<exit){exit=b;exx=-sign;exy=0;}if(enter>exit)return false;}
    // y 轴
    if(Math.abs(dy)<1e-12){if(y<bottom||y>top)return false;}
    else{let a=(bottom-y)/dy,b=(top-y)/dy,sign=-1;if(a>b){const s=a;a=b;b=s;sign=1;}
        if(a>enter){enter=a;enx=0;eny=sign;}if(b<exit){exit=b;exx=0;exy=-sign;}if(enter>exit)return false;}
    if(inside){if(exit<0||exit>1||exx===0&&exy===0)return false;HIT.t=exit;HIT.nx=-exx;HIT.ny=-exy;return true;}
    if(enter<0||enter>1)return false;
    if(enx===0&&eny===0){const n=Math.hypot(dx,dy)||1;enx=-dx/n;eny=-dy/n;}
    HIT.t=enter;HIT.nx=enx;HIT.ny=eny;return true;
};
/** 线段碰撞体：两个端点的圆，和两侧平移 r 的平行线，取最早的那个。 */
const lineHit=(x,y,dx,dy,r,c)=>{
    const lx=c.x2-c.x,ly=c.y2-c.y,len=Math.hypot(lx,ly);if(len<1e-9)return circleHit(x,y,dx,dy,c.x,c.y,r);
    const tx=lx/len,ty=ly/len,nx=-ty,ny=tx,dist=(x-c.x)*nx+(y-c.y)*ny,velocity=dx*nx+dy*ny;
    const alongStart=(x-c.x)*tx+(y-c.y)*ty;
    if(alongStart>=0&&alongStart<=len&&Math.abs(dist)<=r){const side=Math.abs(dist)>1e-9?Math.sign(dist):velocity?-Math.sign(velocity):1;HIT.t=0;HIT.nx=nx*side;HIT.ny=ny*side;return true;}
    let found=false,bt=Infinity,bnx=0,bny=0;
    if(circleHit(x,y,dx,dy,c.x,c.y,r)&&HIT.t<bt){found=true;bt=HIT.t;bnx=HIT.nx;bny=HIT.ny;}
    if(circleHit(x,y,dx,dy,c.x2,c.y2,r)&&HIT.t<bt){found=true;bt=HIT.t;bnx=HIT.nx;bny=HIT.ny;}
    if(Math.abs(velocity)>1e-9)for(let side=-1;side<=1;side+=2){
        const t=(side*r-dist)/velocity,along=(x+dx*t-c.x)*tx+(y+dy*t-c.y)*ty;
        if(t>=0&&t<=1&&along>=0&&along<=len&&t<bt){found=true;bt=t;bnx=nx*side;bny=ny*side;}
    }
    if(found){HIT.t=bt;HIT.nx=bnx;HIT.ny=bny;}return found;
};
const sweep=(x,y,x2,y2,r,c)=>{
    const dx=x2-x,dy=y2-y;
    if(c.type==='circle')return circleHit(x,y,dx,dy,c.x,c.y,c.radius+r);
    if(c.type==='line')return lineHit(x,y,dx,dy,r,c);
    const sign=c.type==='bounds'?-1:1;
    return boxHit(x,y,dx,dy,c.x-c.width/2-sign*r,c.x+c.width/2+sign*r,c.y-c.height/2-sign*r,c.y+c.height/2+sign*r,c.type==='bounds');
};
const contains=(x,y,r,c)=>{
    if(c.type==='circle')return Math.hypot(x-c.x,y-c.y)<=c.radius+r;
    if(c.type==='line'){const dx=c.x2-c.x,dy=c.y2-c.y,t=clamp(((x-c.x)*dx+(y-c.y)*dy)/Math.max(dx*dx+dy*dy,1e-12),0,1);return Math.hypot(x-c.x-dx*t,y-c.y-dy*t)<=r;}
    if(c.type==='bounds')return Math.abs(x-c.x)>=c.width/2-r||Math.abs(y-c.y)>=c.height/2-r;
    return Math.abs(x-c.x)<=c.width/2+r&&Math.abs(y-c.y)<=c.height/2+r;
};

/** 格子边长，和一个格子坐标对 → 一个整数键（±32767 个格子，也就是 ±4M 舞台单位）。 */
const CELL=128;
const cellKey=(x,y)=>((x+32768)&0xffff)*65536+((y+32768)&0xffff);

export class CollisionWorld {
    constructor(){
        this.cells=new Map();this.spare=[];this.large=[];this.items=[];
        /** 碰撞体 id → 整数身份。粒子身上记的「正贴着哪几个」用它，重建之后同一个 id 身份不变。 */
        this.identities=new Map();this.byIdentity=new Map();this.serial=0;
        /** 角色碰撞体（跟着角色走的包围盒）每次重建复用同一个对象，别每帧新建。 */
        this.targetItems=new Map();
        this.marks=new Uint32Array(64);this.stamp=0;this.candidates=[];
        this.geometry=[];this.rebuilds=0;this.skipped=0;
        /** hit() 的返回值，同样复用：读完再调下一次。 */
        this.nearest={t:0,nx:0,ny:0,collider:null,index:0};
    }
    /**
     * 按这一帧的碰撞体重建格子。
     *
     * 碰撞体的位置和上一帧一样（静止的墙、没动的角色）就不重建：以前每帧都把每个碰撞体
     * 最多 256 个格子重新拼一遍字符串键塞进 Map。
     */
    rebuild(colliders,resolve){
        const items=this.items;items.length=0;
        for(const source of colliders){if(!source.enabled)continue;let item=source;
            if(source.type==='target'){const b=resolve?.(source);if(!b)continue;
                item=this.targetItems.get(source.id);if(!item||item.source!==source){item={...source,type:'rectangle',source};this.targetItems.set(source.id,item);}
                item.x=b.x;item.y=b.y;item.width=b.width;item.height=b.height;}
            items.push(item);
        }
        // 几何没变就不重建格子
        const geometry=this.geometry;let same=geometry.length===items.length*6;
        for(let i=0,k=0;i<items.length;i++,k+=6){const c=items[i],x2=c.x2??0,y2=c.y2??0,w=c.width??c.radius??0,h=c.height??0;
            if(same&&(geometry[k]!==c.x||geometry[k+1]!==c.y||geometry[k+2]!==w||geometry[k+3]!==h||geometry[k+4]!==x2||geometry[k+5]!==y2||geometry.owners?.[i]!==c))same=false;
            geometry[k]=c.x;geometry[k+1]=c.y;geometry[k+2]=w;geometry[k+3]=h;geometry[k+4]=x2;geometry[k+5]=y2;(geometry.owners||=[])[i]=c;}
        geometry.length=items.length*6;if(geometry.owners)geometry.owners.length=items.length;
        if(same&&this.rebuilds){this.skipped++;return;}
        this.rebuilds++;
        for(const cell of this.cells.values()){cell.length=0;this.spare.push(cell);}this.cells.clear();this.large.length=0;this.byIdentity.clear();
        if(this.marks.length<items.length)this.marks=new Uint32Array(Math.max(items.length,this.marks.length*2));
        const alive=new Set();
        for(let index=0;index<items.length;index++){const item=items[index];
            if(!this.identities.has(item.id))this.identities.set(item.id,++this.serial);const identity=this.identities.get(item.id);this.byIdentity.set(identity,item);alive.add(item.id);
            const l=item.type==='circle'?item.x-item.radius:item.type==='line'?Math.min(item.x,item.x2):item.x-item.width/2;
            const r=item.type==='circle'?item.x+item.radius:item.type==='line'?Math.max(item.x,item.x2):item.x+item.width/2;
            const b=item.type==='circle'?item.y-item.radius:item.type==='line'?Math.min(item.y,item.y2):item.y-item.height/2;
            const t=item.type==='circle'?item.y+item.radius:item.type==='line'?Math.max(item.y,item.y2):item.y+item.height/2;
            const x0=Math.floor(l/CELL),x1=Math.floor(r/CELL),y0=Math.floor(b/CELL),y1=Math.floor(t/CELL);
            if(item.type==='bounds'||(x1-x0+1)*(y1-y0+1)>256){this.large.push(index);continue;}
            for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){const key=cellKey(x,y);let cell=this.cells.get(key);if(!cell){cell=this.spare.pop()||[];this.cells.set(key,cell);}cell.push(index);}
        }
        // 已经不存在的碰撞体的身份扔掉，不然碰撞体 id 一直换（按帧生成的墙）就一直长
        if(this.identities.size>alive.size*2+64)for(const id of this.identities.keys())if(!alive.has(id))this.identities.delete(id);
        for(const [id]of this.targetItems)if(!alive.has(id))this.targetItems.delete(id);
    }
    /**
     * (x, y) → (x2, y2) 这一段、半径 r 的粒子最先碰到哪个碰撞体。
     * @returns {?object} 复用的 nearest（下次调用会被覆盖）；没碰到是 null。
     */
    hit(x,y,x2,y2,r,mask,ignore=-1){
        const stamp=++this.stamp,marks=this.marks,candidates=this.candidates;candidates.length=0;
        if(stamp===0xffffffff){marks.fill(0);this.stamp=1;}
        const s=this.stamp;
        for(const i of this.large)if(marks[i]!==s){marks[i]=s;candidates.push(i);}
        const x0=Math.floor((Math.min(x,x2)-r)/CELL),x1=Math.floor((Math.max(x,x2)+r)/CELL),y0=Math.floor((Math.min(y,y2)-r)/CELL),y1=Math.floor((Math.max(y,y2)+r)/CELL);
        if((x1-x0+1)*(y1-y0+1)>4096){for(let i=0;i<this.items.length;i++)if(marks[i]!==s){marks[i]=s;candidates.push(i);}}
        else for(let py=y0;py<=y1;py++)for(let px=x0;px<=x1;px++){const cell=this.cells.get(cellKey(px,py));if(!cell)continue;
            for(let k=0;k<cell.length;k++){const i=cell[k];if(marks[i]!==s){marks[i]=s;candidates.push(i);}}}
        let found=false;const nearest=this.nearest,set=ignore instanceof Set;
        for(let k=0;k<candidates.length;k++){const collider=this.items[candidates[k]],identity=this.identities.get(collider.id);
            if(identity===ignore||set&&ignore.has(identity)||!(collider.group&mask))continue;
            if(sweep(x,y,x2,y2,r,collider)&&(!found||HIT.t<nearest.t)){found=true;nearest.t=HIT.t;nearest.nx=HIT.nx;nearest.ny=HIT.ny;nearest.collider=collider;nearest.index=identity;}}
        return found?nearest:null;
    }
}

export function collisionMatrix(sim){
    const screen=usesScreenCoordinates(sim)?sim.screenMatrix:null;
    if(sim.config.space!=='local')return screen||[1,0,0,1,0,0];
    const a=sim.pose.angle*Math.PI/180,cs=Math.cos(a),sn=Math.sin(a),x=sim.pose.x,y=sim.pose.y;
    if(!screen)return [cs,-sn,sn,cs,x,y];
    return [screen[0]*cs-screen[2]*sn,screen[1]*cs-screen[3]*sn,
        screen[0]*sn+screen[2]*cs,screen[1]*sn+screen[3]*cs,
        screen[0]*x+screen[2]*y+screen[4],screen[1]*x+screen[3]*y+screen[5]];
}

// Continue along the unused part of the step after each collision. This catches
// several thin walls in a single frame while bounding pathological corridors.
export function resolveParticleMotion(sim,i,nx,ny,dt,world,matrix,previousMatrix){
    const p=sim.pool,c=sim.config.collision,a=matrix[0],b=matrix[1],cc=matrix[2],d=matrix[3],tx=matrix[4],ty=matrix[5],old=previousMatrix||matrix,det=a*d-b*cc;
    let sx=old[0]*p.x[i]+old[2]*p.y[i]+old[4],sy=old[1]*p.x[i]+old[3]*p.y[i]+old[5],ex=a*nx+cc*ny+tx,ey=b*nx+d*ny+ty;
    const radius=c.radius*Math.max(Math.hypot(a,b),Math.hypot(cc,d));let remaining=1,contacts=sim.contacts.get(i);
    const ignore=sim.hitIgnore;ignore.clear();if(contacts)for(const id of contacts){const collider=world.byIdentity.get(id);if(collider&&contains(sx,sy,radius,collider))ignore.add(id);else contacts.delete(id);}
    for(let iteration=0;iteration<8;iteration++){
        const hit=world.hit(sx,sy,ex,ey,radius,c.edge===false?c.mask&0x7fff:c.mask,ignore);if(!hit)break;
        const hitT=hit.t,hitNX=hit.nx,hitNY=hit.ny,collider=hit.collider,identity=hit.index;
        const hx=sx+(ex-sx)*hitT,hy=sy+(ey-sy)*hitT;
        sim.events.pushHit(sim.config.id,i,p.generation[i],collider.id,collider.targetId||'',hx,hy,sim.time-dt+dt*(1-remaining+remaining*hitT));
        // 碰撞事件：在撞击点记（先把粒子挪到撞击点，记完挪回去）
        if(sim.eventsBy?.collision.length){const px=p.x[i],py=p.y[i];p.x[i]=(d*(hx-tx)-cc*(hy-ty))/det;p.y[i]=(-b*(hx-tx)+a*(hy-ty))/det;sim.hitOther=collider.targetId||'';sim.collisionEvents(i);sim.hitOther='';p.x[i]=px;p.y[i]=py;}
        if(sim.script){
            const event={colliderId:collider.id,targetId:collider.targetId||'',x:hx,y:hy,normalX:hitNX,normalY:hitNY};
            const px=p.x[i],py=p.y[i];p.x[i]=(d*(hx-tx)-cc*(hy-ty))/det;p.y[i]=(-b*(hx-tx)+a*(hy-ty))/det;
            const hitX=p.x[i],hitY=p.y[i];
            sim.script.run('onCollision',i,dt,event);
            if(sim.script.pending.has(i)||p.x[i]!==hitX||p.y[i]!==hitY){sim.motionResult[0]=p.x[i];sim.motionResult[1]=p.y[i];return true;}
            p.x[i]=px;p.y[i]=py;
        }
        if(c.response==='die'||c.response==='pierce'&&p.pierce[i]--<=0){sim.contacts.delete(i);return false;}
        remaining*=1-hitT;
        if(c.response==='pierce'){
            if(!contacts){contacts=new Set();sim.contacts.set(i,contacts);}contacts.add(identity);ignore.add(identity);sx=hx;sy=hy;
        }else{
            const vx=a*p.vx[i]+cc*p.vy[i],vy=b*p.vx[i]+d*p.vy[i],dot=vx*hitNX+vy*hitNY;
            const rx=(vx-2*dot*hitNX)*c.restitution,ry=(vy-2*dot*hitNY)*c.restitution;
            p.vx[i]=(d*rx-cc*ry)/det;p.vy[i]=(-b*rx+a*ry)/det;
            const dx=ex-hx,dy=ey-hy,travelDot=dx*hitNX+dy*hitNY;
            sx=hx+hitNX*.001;sy=hy+hitNY*.001;ex=sx+(dx-2*travelDot*hitNX)*c.restitution;ey=sy+(dy-2*travelDot*hitNY)*c.restitution;
            ignore.clear();
        }
        if(iteration===7){ex=sx;ey=sy;sim.collisionLimited++;}
    }
    sim.motionResult[0]=(d*(ex-tx)-cc*(ey-ty))/det;sim.motionResult[1]=(-b*(ex-tx)+a*(ey-ty))/det;return true;
}

/**
 * 命中事件的环形队列。
 *
 * 满了丢**最旧**的：以前丢的是新来的，反弹后贴在地上的粒子每一步都在产生事件，队列很快
 * 塞满，之后读到的全是很早以前的命中。粒子自己的命中（pushHit）写进预先分配好的记录里，
 * 不新建对象；读的时候（take）才拼成普通对象交出去。
 */
export class EventQueue {
    constructor(capacity=1024){this.capacity=capacity;this.values=new Array(capacity);this.records=new Array(capacity);this.start=0;this.count=0;this.dropped=0;}
    /** 下一个要写的格子；满了就挤掉最旧的那条。 */
    slot(){
        if(this.count===this.capacity){this.start=(this.start+1)%this.capacity;this.count--;this.dropped++;}
        const k=(this.start+this.count)%this.capacity;this.count++;return k;
    }
    push(event){this.values[this.slot()]=event;}
    pushHit(emitterId,index,generation,colliderId,targetId,x,y,time){
        const k=this.slot();let r=this.records[k];if(!r)r=this.records[k]={hit:true};
        r.emitterId=emitterId;r.index=index;r.generation=generation;r.colliderId=colliderId;r.targetId=targetId;r.x=x;r.y=y;r.time=time;this.values[k]=r;
    }
    take(limit=128){const values=[];for(let i=0,n=Math.min(this.count,Math.floor(clamp(Number(limit)||0,0,this.capacity)));i<n;i++){
        const v=this.values[this.start];
        values.push(v?.hit?{emitterId:v.emitterId,particleId:`${v.index}:${v.generation}`,colliderId:v.colliderId,targetId:v.targetId,x:v.x,y:v.y,time:v.time}:v);
        this.values[this.start]=undefined;this.start=(this.start+1)%this.capacity;this.count--;}
        return values;
    }
    clear(){this.values.fill(undefined);this.start=this.count=0;}
}
