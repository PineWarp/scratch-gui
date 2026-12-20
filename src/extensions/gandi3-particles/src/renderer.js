import {getImageResources} from '@gandi-engine/fx-core/src/image-resources.js';
import {GpuTimer} from '@gandi-engine/fx-core/src/gpu-timer.js';
import {getDrawBridge} from '@gandi-engine/fx-core/src/draw-bridge.js';
import {layoutParticles} from './draw-order.js';
import {watchContext} from '@gandi-engine/fx-core/src/context-state.js';
import {usesScreenCoordinates, screenPassProjection, cameraSignature, screenWorldMatrix} from '@gandi-engine/fx-core/src/script/coordinates.js';
import {withGLState, createProgram} from '@gandi-engine/fx-core/src/gl-state.js';
import {builtinFire, fireAtlasURL, fireAppearance} from './fire-appearance.js';
import {frameClock, frameCountOf, sequenceOf} from './frames.js';
import {compileLookProgram, writeShaderExtra, shaderQuarantined, quarantineShader, lookCodeOf, bindShaderExtra, lookUniforms, setLookUniforms, SceneCopy, SHADER_EXTRA_STRIDE} from './shaders.js';
import {writeRibbonGeometry, instanceRadius, ribbonLocalAt} from './ribbon-geometry.js';
import {selectVisible} from './render-visibility.js';
import {withRegionUnit} from './regions.js';

/*
 * 只有一条路：WebGL2 实例化绘制，替换宿主的绘制入口。
 *
 * 以前没有 WebGL2、或者宿主绘制入口换不掉时，退到「兼容透明绘制」：每颗粒子在 CPU 上逐像素
 * 画进一张位图再当皮肤贴上去，几百颗就掉到 60 帧以下，而且粒子范围一变就销毁重建贴图。
 * 现在不做兼容：条件不满足就不画粒子，状态里说明原因（inspect().fallbackReason）。
 */

/** 实例数据缓冲比需要的大这么多倍、又超过这么多个 float，就收缩回去。 */
const SHRINK_RATIO=4,SHRINK_FLOATS=65536;

export const VERTEX=`#version 300 es
precision highp float;
layout(location=0) in vec2 a_quad;
layout(location=1) in vec4 a_rect;
layout(location=2) in vec4 a_params;
layout(location=3) in vec4 a_color;
layout(location=4) in vec4 a_join;
uniform mat4 u_projection;
uniform vec2 u_atlas;
uniform float u_expand;
uniform mat3 u_regionMatrix;
out vec2 v_regionUV;
out vec2 v_uv; out vec2 v_local; out vec4 v_color; out vec2 v_rotation;flat out vec2 v_cell;flat out float v_ribbon;
flat out vec2 v_cellNext;out float v_frameBlend;
uniform float u_frameBlend;
vec2 cellOf(float f){return vec2(mod(f,u_atlas.x),floor(f/u_atlas.x));}
void main(){
    float cs=cos(a_params.x),sn=sin(a_params.x);
    vec2 p=a_quad*a_rect.zw*u_expand;
    if(a_params.z>.5){
        float t=a_quad.y+.5;
        float x=a_quad.x*2.*mix(a_join.x,a_join.y,t)*u_expand;
        p=vec2(x,a_quad.y*a_rect.w+x*mix(a_join.z,a_join.w,t));
    }
    p=vec2(p.x*cs+p.y*sn,-p.x*sn+p.y*cs)+a_rect.xy;
    gl_Position=u_projection*vec4(p,0.,1.);
    v_regionUV=(u_regionMatrix*vec3(p,1.)).xy;
    float frames=u_atlas.x*u_atlas.y,f0=floor(a_params.y+1e-4);
    vec2 cell=cellOf(f0);
    v_cell=cell;v_cellNext=cellOf(mod(f0+1.,frames));v_frameBlend=u_frameBlend*clamp(a_params.y-f0,0.,1.);
    v_uv=(vec2(a_quad.x+.5,.5-a_quad.y)+cell)/u_atlas;
    v_local=a_quad*2.;v_color=a_color;if(a_params.z>.5)v_color.a=mix(a_params.w,a_color.a,a_quad.y+.5);v_rotation=vec2(cs,sn);v_ribbon=a_params.z;
}`;
export const FRAGMENT=`#version 300 es
precision highp float;
in vec2 v_uv;in vec2 v_local;in vec4 v_color;in vec2 v_rotation;flat in vec2 v_cell;flat in float v_ribbon;
flat in vec2 v_cellNext;in float v_frameBlend;
uniform sampler2D u_texture;uniform sampler2D u_normal;
uniform sampler2D u_regionTexture;uniform int u_regionMode;uniform float u_regionThreshold;
in vec2 v_regionUV;
uniform int u_hasTexture;uniform int u_hasNormal;uniform int u_primitive;uniform int u_pass;
uniform float u_glow;uniform float u_normalStrength;uniform float u_flipY;uniform float u_gain;
uniform float u_emissive;uniform float u_litReceive;
uniform vec4 u_material;
uniform mat2 u_normalBasis;
uniform vec2 u_atlas;uniform vec2 u_texel;uniform vec2 u_normalTexel;
out vec4 outColor;
vec2 cellUV(vec2 cell,vec2 texel){
    vec2 local=vec2(v_local.x*.5+.5,.5-v_local.y*.5);local.y=mix(local.y,1.-local.y,u_flipY);
    return clamp((cell+local)/u_atlas,cell/u_atlas+texel*.5,(cell+1.)/u_atlas-texel*.5);
}
vec2 atlasUV(vec2 texel){return cellUV(v_cell,texel);}
/* 五角星的距离场（中心 0、半径 1 的星）：图元「星星」 */
float starShape(vec2 p){
    const float an=3.14159265/5.,en=3.14159265/2.4;
    vec2 acs=vec2(cos(an),sin(an)),ecs=vec2(cos(en),sin(en));
    float bn=mod(atan(p.x,p.y),2.*an)-an;
    p=length(p)*vec2(cos(bn),abs(sin(bn)));
    p-=acs;p+=ecs*clamp(-dot(p,ecs),0.,acs.y/ecs.y);
    return length(p)*sign(p.x);
}
void main(){
    vec2 uv=atlasUV(u_texel);
    vec4 tex=u_hasTexture==1?texture(u_texture,uv):vec4(1.);
    if(u_hasTexture==1&&v_frameBlend>.001)tex=mix(tex,texture(u_texture,cellUV(v_cellNext,u_texel)),v_frameBlend);
    vec2 profile=v_ribbon>.5?vec2(v_local.x,0.):v_local;
    float radius=length(profile),coverage=1.;
    if(u_hasTexture==0){
        if(u_primitive==0)coverage=exp(-4.*dot(profile,profile))*(1.-smoothstep(.85,1.,radius));
        else if(u_primitive==1)coverage=1.-smoothstep(.94,1.,radius);
        else if(u_primitive==3)coverage=(1.-smoothstep(.3,1.,abs(profile.x)))*(1.-abs(profile.y));
        else if(u_primitive==4)coverage=1.-smoothstep(.1,.22,abs(radius-.78));
        else if(u_primitive==5)coverage=1.-smoothstep(-.04,.04,starShape(profile*1.05));
        else if(u_primitive==6){vec2 a=abs(profile);coverage=clamp(exp(-18.*a.x*a.x)*(1.-a.y)+exp(-18.*a.y*a.y)*(1.-a.x),0.,1.)*(1.-smoothstep(.9,1.,radius))+exp(-10.*dot(profile,profile))*.6;}
    }
    float alpha=clamp(tex.a*v_color.a*coverage*u_gain,0.,1.);
    if(u_regionMode!=0){
        if(u_regionMode<0||any(lessThan(v_regionUV,vec2(0.)))||any(greaterThanEqual(v_regionUV,vec2(1.))))discard;
        alpha*=step(max(u_regionThreshold,1./255.),texture(u_regionTexture,v_regionUV).a);
    }
    vec3 color=(u_hasTexture==1?tex.rgb/max(tex.a,.00001):tex.rgb)*v_color.rgb;
    if(u_pass==1)outColor=u_material*alpha;
    else if(u_pass==2)outColor=vec4(color*u_glow*alpha,alpha);
    else if(u_pass==3){
        vec4 normalTex=texture(u_normal,atlasUV(u_normalTexel));
        vec3 normal=u_hasNormal==1&&normalTex.a>.00001?normalTex.xyz/normalTex.a*2.-1.:vec3(0.,0.,1.);
        normal.xy*=u_normalStrength;normal.y*=1.-2.*u_flipY;
        normal.xy=vec2(normal.x*v_rotation.x+normal.y*v_rotation.y,-normal.x*v_rotation.y+normal.y*v_rotation.x);
        normal.xy=u_normalBasis*normal.xy;
        normal=normalize(normal);outColor=vec4((normal*.5+.5)*alpha,alpha);
    }else{
        vec3 lit=color*alpha;
#ifdef PARTICLE_LIT
        lit=litReceive(lit,u_litReceive);
#endif
        outColor=vec4(lit*u_emissive,alpha);
    }
}`;
/**
 * 受光的片元着色器：插进光照管线给的那段 GLSL（LightingPipeline.RECEIVER_GLSL，提供 litReceive），
 * 打开 PARTICLE_LIT。只在光照那一趟（draw-bridge 回调的 options.lighting 为真）用。
 */
export const litFragment=glsl=>FRAGMENT.replace('precision highp float;',`precision highp float;
#define PARTICLE_LIT
${glsl}`);
export const UNIFORM_NAMES=['projection','atlas','expand','texture','normal','hasTexture','hasNormal','primitive','pass','glow','normalStrength','flipY','gain','material','normalBasis','texel','normalTexel','regionMatrix','regionMode','regionThreshold','regionTexture','emissive','litReceive','frameBlend'];
const LIT_UNIFORMS=['litLight','litSunMask','litViewport','litAmbient','litSun','litSunShadow'];
/** 光照开着时，辉光不再自己画一圈光晕：把颜色写亮（超过 1），交给光照的泛光。 */
export const emissiveGain=glow=>1+glow*.75;
export const PRIMITIVES={soft:0,circle:1,square:2,streak:3,flame:0,ring:4,star:5,spark:6};

/*
 * 混合方式（贴图是预乘过的）：普通、叠加（越叠越亮）、正片叠底（越叠越暗，影子、墨迹）、滤色
 * （提亮但不过曝，雾气、光斑）。舞台和预览都按这一张表设。
 */
export const applyBlend=(gl,mode)=>{
    if(mode==='add')gl.blendFuncSeparate(gl.ONE,gl.ONE,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    else if(mode==='multiply')gl.blendFuncSeparate(gl.DST_COLOR,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    else if(mode==='screen')gl.blendFuncSeparate(gl.ONE,gl.ONE_MINUS_SRC_COLOR,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    else gl.blendFuncSeparate(gl.ONE,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
};

/**
 * 这一层实际用的图集：内置火苗、多张贴图随机或多张造型的序列帧（控制器拼好的一张图 e.sheet）、或者作品给的序列帧图。
 * 返回 {source, columns, rows, fps, aspect}。
 */
export const atlasOf=(e,appearance)=>{
    const a=fireAppearance(appearance);
    if(e.sheet&&!builtinFire(appearance))return {...a,source:e.sheet.url,columns:e.sheet.columns,rows:e.sheet.rows||1,fps:e.sheet.kind==='frames'?a.fps:0};
    // 多张造型还没拼好：先按单张画第一帧（columns / rows 是图集切分的设置，这时不算）
    if(sequenceOf(appearance))return {...a,columns:1,rows:1};
    return a;
};

/** 每颗粒子一条拖尾：历史点 + 现在的位置，复用这组点对象，不每帧分配。 */
const trailPoints=[];
const trailPoint=k=>trailPoints[k]||(trailPoints[k]={x:0,y:0,break:false});

/**
 * 一个发射器的粒子 → 实例数据（每颗 16 个 float，见 VERTEX 的 a_rect / a_params / a_color / a_join）。
 * e 是 {simulation, data, sort, revision, count}，写完 e.count / e.revision / e.needsUpload。
 * 舞台和粒子编辑器的预览（preview.js）共用这一份，两边看到的才一样。
 */
export function prepareInstances(e){
    const s=e.simulation,c=s.config,p=s.pool,pose=s.pose,signature=`${s.revision}:${pose.x}:${pose.y}:${pose.angle}`;
    if(e.revision===signature)return;
    const fire=builtinFire(c.appearance),appearance=atlasOf(s,c.appearance),look=c.appearance;
    const eachTrail=c.trail.mode==='each'&&s.history?c.trail.segments:0;
    // 外观着色器：每个实例记下是哪颗粒子，画完再按同样的顺序写一份额外数据（进度、随机数、速度、属性……）
    const shaderActive=Boolean(c.appearance.shader?.enabled&&c.appearance.shader.code)&&!fire;e.shaderActive=shaderActive;
    const segments=c.trail.mode==='ribbon'?s.trailPoints.length:0,needed=(p.count*(1+eachTrail)+segments)*(/* inlined export .INSTANCE_STRIDE */16);
    if(e.data.length<needed)e.data=new Float32Array(Math.max(needed,Math.ceil(e.data.length*1.5),1200));
    // 一次爆发撑大之后别一直占着：比需要的大 4 倍以上、又超过 64K 个 float 就缩回去
    else if(e.data.length>SHRINK_FLOATS&&e.data.length>needed*SHRINK_RATIO)e.data=new Float32Array(Math.max(needed*2,1200));
    const data=e.data,point=[0,0],indexes=p.alive.subarray(0,p.count);
    if(shaderActive&&(!e.instParticle||e.instParticle.length<needed/16))e.instParticle=new Int32Array(Math.max(needed/16,64));
    const inst=shaderActive?e.instParticle:null;
    // Membership maintains birth order even when removal swaps alive slots.
    // Alpha blends can traverse it linearly instead of sorting every frame.
    let order=indexes;if(c.appearance.blend==='alpha'){if(!e.sort||e.sort.length<p.count)e.sort=new Uint32Array(p.x.length);order=p.copyBirthOrder(e.sort);}
    let count=0;
    const put=(x,y,width,height,angle,frame,o,i)=>{
        if(inst)inst[count]=i;
        const k=count++*(/* inlined export .INSTANCE_STRIDE */16);data[k]=x;data[k+1]=y;data[k+2]=width;data[k+3]=height;data[k+4]=angle;data[k+5]=frame;data[k+6]=data[k+7]=0;data.fill(0,k+12,k+16);
        data[k+8]=s.lut[o+4]*p.red[i]*p.tintR[i];data[k+9]=s.lut[o+5]*p.green[i]*p.tintG[i];data[k+10]=s.lut[o+6]*p.blue[i]*p.tintB[i];data[k+11]=s.lut[o+1]*p.opacity[i]*p.alphaMul[i];
        return k;
    };
    const frames=appearance.rows*appearance.columns,poseAngle=c.space==='local'?pose.angle*Math.PI/180:0;
    const multi=Boolean(s.sheet)&&s.sheet.kind!=='frames'&&!fire;
    /** 这一颗画第几帧：多张贴图随机时固定一张；序列帧按播放方式和逐帧时长走（frames.js）。帧间混合时带小数。 */
    // 多张造型的图集还没拼好（或拼的是上一版帧表）时只画第一帧，那时贴图是 appearance.source 那一张
    const sequence=sequenceOf(look),ready=!sequence||s.sheet?.kind==='frames'&&s.sheet.count===sequence.length;
    const clock=multi||fire?null:frameClock(look,ready?frameCountOf(look):1);
    const frameOf=i=>multi?p.frame[i]%frames:clock(p.age[i],p.life[i],p.frame[i]);
    for(let n=0;n<p.count;n++){
        const i=order[n],o=Math.min(255,Math.floor(p.age[i]/p.life[i]*255))*8;s.worldPosition(i,point);
        const size=p.size[i]*s.lut[o]*p.sizeMul[i];let angle=p.angle[i]+s.curveRotation(i,o)+poseAngle,height=size;
        if(!fire&&look.orient!=='fixed'){
            // 朝速度方向（加上随寿命的旋转）；拉伸：越快越长
            angle=Math.atan2(p.vx[i],p.vy[i])+s.curveRotation(i,o)+poseAngle;
            if(look.orient==='stretch')height=size*(1+Math.hypot(p.vx[i],p.vy[i])*look.stretch);
        }
        if(fire){
            const velocityAngle=Math.atan2(p.vx[i],Math.max(12,p.vy[i]))+(c.space==='local'?pose.angle*Math.PI/180:0);
            const bend=velocityAngle*.65+Math.sin(p.random[i]+s.time*2.3)*.1+p.angle[i]+s.curveRotation(i,o);
            const frame=(Math.floor(p.age[i]*appearance.fps+p.random[i]*5))%(/* inlined export .FIRE_FRAMES */32);
            put(point[0],point[1]+size*.22,size*appearance.aspect*1.3,size*1.9,bend,frame,o,i);
        }else{
            put(point[0],point[1],size*appearance.aspect,height,angle,frameOf(i),o,i);
            if(eachTrail){const before=count;count=writeParticleTrail(s,i,o,point,size,data,count);if(inst)inst.fill(i,before,count);}
        }
    }
    if(segments)for(let i=1;i<s.trailPoints.length;i++){
        const a=s.trailPoints[i-1],b=s.trailPoints[i];if(a.break||b.break)continue;
        const offset=point=>Math.min(255,Math.max(0,Math.floor((s.time-point.time)/c.trail.lifetime*255)))*8;
        const oa=offset(a),ob=offset(b),k=count*(/* inlined export .INSTANCE_STRIDE */16);
        if(!writeRibbonGeometry(s.trailPoints,i,c.trail.width*s.lut[oa]/2,c.trail.width*s.lut[ob]/2,data,k))continue;
        data[k+7]=s.lut[oa+1];data[k+8]=s.lut[ob+4];data[k+9]=s.lut[ob+5];data[k+10]=s.lut[ob+6];data[k+11]=s.lut[ob+1];if(inst)inst[count]=-1;count++;
    }
    if(shaderActive){
        const need=count*SHADER_EXTRA_STRIDE;if(!e.extra||e.extra.length<need)e.extra=new Float32Array(Math.max(need,768));
        const attrs=(c.attributes||[]).map((a,k)=>(a.shader?k:-1)).filter(k=>k>=0).slice(0,4);
        for(let k=0;k<count;k++){const i=inst[k];if(i>=0)writeShaderExtra(s,i,e.extra,k*SHADER_EXTRA_STRIDE,attrs,p.size[i]*p.sizeMul[i],p.frame[i]);else e.extra.fill(0,k*SHADER_EXTRA_STRIDE,(k+1)*SHADER_EXTRA_STRIDE);}
    }
    e.count=count;e.revision=signature;e.needsUpload=true;
}

/**
 * 每颗粒子自己的拖尾（trail.mode = 'each'）：模拟每隔 trail.spacing 像素记一个历史点（sim.history），
 * 这里把「历史点 → 现在的位置」连成一条带，越老越细越淡。返回写完之后的实例数。
 */
function writeParticleTrail(s,i,o,now,size,data,count){
    const h=s.history,c=s.config,S=c.trail.segments,n=h.count[i];if(n<1)return count;
    const local=c.space==='local',a=s.pose.angle*Math.PI/180,cs=Math.cos(a),sn=Math.sin(a);
    // 从最老的点排到最新的点，最后是粒子现在的位置
    for(let k=0;k<n;k++){
        const slot=(h.head[i]-n+k+S)%S,px=h.x[i*S+slot],py=h.y[i*S+slot],q=trailPoint(k);
        if(local){q.x=s.pose.x+px*cs+py*sn;q.y=s.pose.y-px*sn+py*cs;}else{q.x=px;q.y=py;}
        q.break=false;
    }
    const last=trailPoint(n);last.x=now[0];last.y=now[1];last.break=false;
    trailPoints.length=Math.max(trailPoints.length,n+1);
    const pts=trailPoints,width=c.trail.width*(size/Math.max(1,c.size[1]));
    const r=s.lut[o+4]*s.pool.red[i]*s.pool.tintR[i],g=s.lut[o+5]*s.pool.green[i]*s.pool.tintG[i],b=s.lut[o+6]*s.pool.blue[i]*s.pool.tintB[i],alpha=s.lut[o+1]*s.pool.opacity[i]*s.pool.alphaMul[i];
    for(let k=1;k<=n;k++){
        const k0=(k-1)/n,k1=k/n,at=count*(/* inlined export .INSTANCE_STRIDE */16);
        const saved=pts[k+1];if(k===n)pts[k+1]=undefined;
        const ok=writeRibbonGeometry(pts,k,width*k0/2,width*k1/2,data,at);
        if(k===n)pts[k+1]=saved;
        if(!ok)continue;
        data[at+7]=alpha*k0;data[at+8]=r;data[at+9]=g;data[at+10]=b;data[at+11]=alpha*k1;count++;
    }
    return count;
}

export class ParticleRenderer {
    constructor(runtime,registry){
        this.runtime=runtime;this.registry=registry;this.renderer=runtime.renderer;this.gl=this.renderer?._gl;
        this.entries=new Map();this.drawCalls=0;this.uploads=0;this.lost=false;this.error='';
        this.images=this.gl?getImageResources(runtime):null;
        if(!this.gl||typeof this.renderer.createBitmapSkin!=='function'||typeof this.renderer._drawThese!=='function'){this.error='当前舞台缺少粒子纹理绘制能力';return;}
        const gl=this.gl;
        this.backend='none';this.fallbackReason='';
        this.timer=new GpuTimer(gl);this.frameStats={drawCalls:0,visible:0,culled:0,fill:0,uploadBytes:0};
        try{this.bridge=getDrawBridge(this.renderer);}catch(error){this.error=error.message;return;}
        this.interceptSupported=this.bridge.interceptSupported;this._before=this.bridge.before(()=>{
            if(this.graphics?.state?.blocked)return;
            if(this.renderer.dirty||this.renderer.peDirty||this.renderer.layerManager?.needResort){this.frameStats={drawCalls:0,visible:0,culled:0,fill:0,uploadBytes:0};this.checkShaderBudget();this.lookLastFrame=this.lookThisFrame;this.lookThisFrame=false;this.timer.beginFrame(this.registry.getCapability('particles')?.state.quality?.gpuTiming!==false||Boolean(this.lookLastFrame));}
            else this.timer.poll();
            this.syncBackend();this.syncOrder();
        });
        this._layout=this.bridge.layout(list=>{
            const r=this.renderer,group=r._layerGroups?.sprite;if(!group||!r.layerManager?.shaderSeparators)return;
            const sep=r.layerManager.shaderSeparators[0];sep[2]=layoutParticles(list,[...this.entries.values()],this.runtime.targets||[],group.drawListOffset,r._endIndexForKnownLayerGroup(group),sep[2]);
        });
        this._overlay=this.bridge.after(()=>{
            for(const entry of this.entries.values())if(entry.simulation.config.order.mode==='overlay'){
                this.renderer._doExitDrawRegion?.();this.draw(entry,this.renderer._projection,'color',{fxOverlay:true});this.renderer._regionId=null;
            }
        });
        this._after=this.bridge.after(()=>this.timer.endFrame(),100);
        this._lost=()=>{this.lost=true;this.timer.contextLost();
            // 刚用上的外观着色器可能就是元凶：在本机隔离，下次先不启用（编辑器里可以解除）
            const now=performance.now();for(const [code,first]of this.lookRecent||[])if(now-first<3000)quarantineShader(code);
            this.lookCache=null;this.lookUniformCache=null;this.sceneCopy=null;};this._restored=()=>{
            this.timer.contextRestored();
            this.lost=false;
            for(const [field,valid]of [['program','isProgram'],['quad','isBuffer'],['white','isTexture'],['sampler','isSampler']])if(!this[field]||!this.gl[valid]?.(this[field]))this[field]=null;
            for(const e of this.entries.values()){
                for(const view of e.views){if(!this.gl.isVertexArray?.(view.vao))view.vao=null;if(!this.gl.isBuffer(view.buffer)){view.buffer=null;view.capacity=0;}view.uploaded=null;}
                e.revision=-1;
                const skin=this.renderer._allSkins[e.skinId];if(skin&&!this.gl.isTexture(skin._texture))skin._texture=null;
                this.renderer.updateBitmapSkin(e.skinId,new ImageData(1,1),1);
            }this.syncBackend(true);this.runtime.requestRedraw?.();
        };
        this.graphics=watchContext(runtime,{priority:20,lost:this._lost,restored:this._restored,changed:()=>this.registry.notify()});
        this.syncBackend(true);
    }
    syncBackend(force=false){
        if(this.lost||this.graphics?.state?.blocked||!this.bridge)return;
        if(!force&&this.backend!=='none')return;
        if(!this.interceptSupported)return this.disable('宿主的绘制入口不可替换，粒子不显示');
        if(!this.gl.drawArraysInstanced||!this.gl.createVertexArray||!this.gl.createSampler)return this.disable('需要 WebGL2，粒子不显示');
        try{this.init();this.backend='gpu';this.fallbackReason='';this.error='';}catch(error){return this.disable(`GPU 初始化失败：${error.message}`);}
        for(const e of this.entries.values()){e.revision=-1;this.renderer.updateDrawableSkinId(e.drawableID,e.skinId);this.renderer._allDrawables[e.drawableID].customizedProjection=null;this.renderer.updateDrawableVisible(e.drawableID,true);}
    }
    /** 画不了：不退到 CPU，直接不画，原因留在 fallbackReason / error 里给状态面板看。 */
    disable(reason){this.backend='none';this.fallbackReason=reason;this.error=reason;this.runtime.requestRedraw?.();}
    projectionFor(e,projection=this.renderer._projection){
        if(!usesScreenCoordinates(e.simulation))return projection;
        e.screenProjection||=new Float32Array(16);return screenPassProjection(this.renderer,projection,e.screenProjection);
    }
    normalBasisFor(e,projection,size=this.renderer._nativeSize){
        const p=this.projectionFor(e,projection);if(!p)return [1,0,0,1];const [w,h]=size,a=p[0]*w,b=p[1]*h,c=p[4]*w,d=p[5]*h,nx=Math.hypot(a,b)||1,ny=Math.hypot(c,d)||1;
        return [a/nx,b/nx,c/ny,d/ny];
    }
    init(){
        if(this.program||this.lost)return;
        const gl=this.gl;let program,quad,white,sampler;const uniforms={};
        try{withGLState(gl,()=>{
            program=createProgram(gl,VERTEX,FRAGMENT);
            for(const name of UNIFORM_NAMES)uniforms[name]=gl.getUniformLocation(program,`u_${name}`);
            quad=gl.createBuffer();white=gl.createTexture();sampler=gl.createSampler();if(!quad||!white||!sampler)throw new Error('GPU 资源分配失败');
            gl.bindBuffer(gl.ARRAY_BUFFER,quad);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-.5,-.5,.5,-.5,-.5,.5,-.5,.5,.5,-.5,.5,.5]),gl.STATIC_DRAW);
            gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,white);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([255,255,255,255]));
            gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
            gl.samplerParameteri(sampler,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.samplerParameteri(sampler,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.samplerParameteri(sampler,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.samplerParameteri(sampler,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        });}catch(error){if(program)gl.deleteProgram(program);if(quad)gl.deleteBuffer(quad);if(white)gl.deleteTexture(white);if(sampler)gl.deleteSampler(sampler);throw error;}
        Object.assign(this,{program,quad,white,sampler,uniforms});
    }
    litProgramFor(glsl){
        if(this.litProgram&&this.litSource===glsl)return this.litProgram;
        const gl=this.gl;if(this.litProgram)gl.deleteProgram(this.litProgram);
        this.litProgram=null;this.litSource=glsl;
        try{
            const program=createProgram(gl,VERTEX,litFragment(glsl)),uniforms={};
            for(const name of [...UNIFORM_NAMES,...LIT_UNIFORMS])uniforms[name]=gl.getUniformLocation(program,`u_${name}`);
            this.litProgram=program;this.litUniforms=uniforms;
        }catch(error){console.warn('[粒子] 受光着色器编不过，粒子按不受光画',error);}
        return this.litProgram;
    }
    /*
     * 熔断：有外观着色器在画、粒子的 GPU 时间连续 90 帧超过 10ms，停用最近用上的那一段（退回默认外观，
     * 状态里写着为什么）。GPU 计时在有着色器的时候自动打开。
     */
    checkShaderBudget(){
        // 只看画了外观着色器的那些帧（计时也只在这时自动打开）
        if(!this.lookRecent?.size||!this.lookThisFrame){this.slowFrames=0;return;}
        const ms=this.timer?.inspect?.().milliseconds;
        if(typeof ms!=='number')return;
        this.slowFrames=ms>10?(this.slowFrames||0)+1:0;
        if(this.slowFrames<90)return;
        this.slowFrames=0;
        const [code]=[...this.lookRecent].sort((a,b)=>b[1]-a[1])[0]||[];
        if(code){(this.fusedShaders||(this.fusedShaders=new Set())).add(code);this.lookRecent.delete(code);this.registry.notify?.();}
    }
    add(simulation){
        if(!this.bridge)return null;
        const drawableID=this.renderer.createDrawable('sprite');
        const entry={simulation,drawableID,revision:-1,data:new Float32Array(0),count:0,views:[]};
        entry.skinId=this.renderer.createBitmapSkin(new ImageData(1,1),1);
        this.renderer.updateDrawableSkinId(drawableID,entry.skinId);
        entry.unregister=this.interceptSupported?this.bridge.register(drawableID,(projection,pass,opts)=>this.draw(entry,projection,pass,opts)):()=>{};
        this.entries.set(simulation.config.id,entry);simulation.drawableID=drawableID;
        this.configureResources(entry);
        return entry;
    }
    remove(id){
        const e=this.entries.get(id);if(!e)return;e.unregister();
        for(const kind of ['image','normal']){this.images?.release(e[kind]);this.images?.release(e[`${kind}Pending`]);}
        if(!this.lost)for(const view of e.views){if(view.buffer)this.gl.deleteBuffer(view.buffer);if(view.vao)this.gl.deleteVertexArray(view.vao);}
        this.renderer.destroyDrawable(e.drawableID,'sprite');this.renderer.destroySkin(e.skinId);this.entries.delete(id);
    }
    syncOrder(){
        for(const e of this.entries.values())this.configureResources(e);
    }
    configureResources(e){
        const c=e.simulation.config,target=e.simulation.boundTarget||this.runtime.targets?.find(t=>t.id===c.binding?.targetId);
        // 多张贴图随机：控制器拼好的一张横条（controller.syncFeatureAssets → sim.sheet）
        const imageSource=builtinFire(c.appearance)?fireAtlasURL():(e.simulation.sheet?.url||c.appearance.source);
        /*
         * 每次宿主画一帧都会走到这里，每个发射器一次。describe 对造型来源要解析一段 JSON、
         * 扫一遍角色表，对作品文件要扫一遍文件列表 —— 来源、角色、造型都没变时这些全是白做。
         * 记一个签名，没变就跳过；每 30 次强制重来一次，造型图片在编辑器里被改掉也能跟上。
         */
        const costume=target?.getCostumes?.()?.[target.currentCostume];
        const memo=`${imageSource}|${c.appearance.normalSource}|${target?.id||''}|${target?.currentCostume??''}|${costume?.assetId||''}`;
        const blocked=e.imageBudgetBlocked||e.normalBudgetBlocked;
        if(!blocked&&e.resourceMemo===memo&&(e.resourceMemoAge=(e.resourceMemoAge||0)+1)<30)return;
        e.resourceMemo=memo;e.resourceMemoAge=0;
        for(const [kind,source]of [['image',imageSource],['normal',c.appearance.normalSource]]){
            let key='';try{key=source?this.images.describe(source,target).key:'';}catch(error){e.resourceError=error.message;continue;}
            const blocked=e[`${kind}BudgetBlocked`],limit=this.registry.getCapability('particles')?.state.quality?.textureMiB??256;
            if(e[`${kind}Key`]===key&&(!blocked||limit<=blocked.maximumMiB&&this.images.memory().gpuBytes>=blocked.usedBytes))continue;
            e[`${kind}Key`]=key;e[`${kind}BudgetBlocked`]=null;
            this.images.release(e[`${kind}Pending`]);e[`${kind}Pending`]=null;
            if(!source){this.images.release(e[kind]);e[kind]=null;continue;}
            let resource;try{resource=this.images.acquire(source,target);}catch(error){e.resourceError=error.message;continue;}
            e[`${kind}Pending`]=resource;
            resource.promise.then(result=>{
                if(this.entries.get(e.simulation.config.id)!==e||e[`${kind}Pending`]!==resource)return;
                e[`${kind}Pending`]=null;
                if(result.ok){this.images.release(e[kind]);e[kind]=resource;e.resourceError='';e.simulation.revision++;}
                else{this.images.release(resource);e.resourceError=result.error;if(result.reason==='texture-budget')e[`${kind}BudgetBlocked`]=result;}
                this.runtime.requestRedraw?.();this.renderer.dirty=true;
            });
        }
    }
    textureFor(e){
        const config=e.simulation.config.appearance,lighting=this.registry.getCapability('lighting');
        if(config.videoTargetId||config.videoTargetName){
            const target=this.runtime.targets?.find(t=>t.id===config.videoTargetId||!config.videoTargetId&&t.getName?.()===config.videoTargetName);
            const video=target&&lighting?.videos.entries.get(target.id),skin=video&&this.renderer._allSkins[video.skinId];
            if(skin)return {texture:skin.getTexture([100,100]),revision:video.frame,video:true,pixels:video.pixels,key:video,width:video.pixels?.width,height:video.pixels?.height};
        }
        return {texture:this.images.texture(e.image),revision:e.image?.id||0,pixels:e.image?.pixels,key:e.image,width:e.image?.width,height:e.image?.height};
    }
    sourceSampler(e){
        // The builtin atlas contains white coverage, with color supplied by curves.
        if(builtinFire(e.simulation.config.appearance))return null;
        const source=this.textureFor(e);if(!source.pixels)return null;
        return frame=>this.sourceColor(e,frame,source);
    }
    sourceColor(e,frame,source=this.textureFor(e)){
        const appearance=atlasOf(e.simulation,e.simulation.config.appearance);
        if(!source.pixels)return [1,1,1,1];
        const signature=`${source.revision}:${appearance.columns}:${appearance.rows}`;
        if(e.meanSource!==source.key||e.meanSignature!==signature){e.meanSource=source.key;e.meanSignature=signature;e.meanColors=new Map();}
        if(e.meanColors.has(frame))return e.meanColors.get(frame);
        const {width,height,data}=source.pixels,columns=appearance.columns,rows=appearance.rows,cellWidth=width/columns,cellHeight=height/rows;
        const x0=frame%columns*cellWidth,y0=Math.floor(frame/columns)*cellHeight,countX=Math.max(1,Math.min(8,Math.floor(cellWidth))),countY=Math.max(1,Math.min(8,Math.floor(cellHeight)));
        let red=0,green=0,blue=0,alpha=0;
        for(let y=0;y<countY;y++)for(let x=0;x<countX;x++){
            const px=Math.min(width-1,Math.floor(x0+(x+.5)/countX*cellWidth)),py=Math.min(height-1,Math.floor(y0+(y+.5)/countY*cellHeight)),i=(py*width+px)*4,a=data[i+3]/255;
            red+=data[i]/255*a;green+=data[i+1]/255*a;blue+=data[i+2]/255*a;alpha+=a;
        }
        const result=alpha?[red/alpha,green/alpha,blue/alpha,alpha/(countX*countY)]:[0,0,0,0];e.meanColors.set(frame,result);return result;
    }
    prepare(e){prepareInstances(e);}
    visibleView(e,projection,expand){
        const culling=this.registry.getCapability('particles')?.state.quality?.culling!==false&&!e.shaderActive;
        const key=[e.revision,projection[0],projection[1],projection[4],projection[5],projection[12],projection[13],expand,culling].join(':');
        /*
         * 最多同时留两份：舞台主画面一份，光照的离屏画面一份（它们的投影不一样，剔除结果也不一样）。
         * 每份各有自己的 GPU 缓冲和 VAO：以前两份共用一个缓冲，主画面和光照交替画的时候，同一帧
         * 里来回重新上传，而且是在缓冲刚被画过之后就覆盖它。
         */
        let view=e.views.find(v=>v.key===key);if(view)return view;
        if(e.views.length<2){view={storage:new Float32Array(0),vao:null,buffer:null,capacity:0,uploaded:null};e.views.push(view);}else{view=e.views.shift();e.views.push(view);}
        const floats=e.count*(/* inlined export .INSTANCE_STRIDE */16);
        if(culling&&(view.storage.length<floats||view.storage.length>SHRINK_FLOATS&&view.storage.length>floats*SHRINK_RATIO))view.storage=new Float32Array(Math.max(floats,1200));
        view.data=culling?view.storage:e.data;
        Object.assign(view,selectVisible(e.data,e.count,projection,expand,view.data,{culling}),{key});
        view.uploadKey=view.count===e.count?e.revision:key;return view;
    }
    regionFor(e){return e.simulation.config.region?.render?(this.registry.getCapability('particles')?.regions.forSource(e.simulation)||{ready:false}):null;}
    /*
     * 光照的 CPU 计算模式要的「粒子画成一张位图」不再提供：不做兼容。光照在 GPU 模式下直接
     * 调 draw() 画粒子，这两个只留一个空壳，让 surfaces() 交出去的对象形状不变。
     */
    prepareFallback(){}
    withFallbackNormal(e,callback){return callback();}
    draw(e,projection,pass,opts={}){
        if(this.lost||this.graphics?.state?.blocked||this.error||this.shouldRender&&!this.shouldRender())return;
        const s=e.simulation,c=s.config;if(s.hidden||s.prewarming)return;
        if(c.order.mode==='overlay'&&!opts.fxOverlay)return;
        if(pass==='emission'&&!c.lighting.glow)return;
        const passId={color:0,emissionSource:0,receiver:1,coverage:1,emission:2,normal:3}[pass];if(passId===undefined)return;
        this.prepare(e);if(!e.count)return;
        const gl=this.gl,r=this.renderer;
        /*
         * 光照那一趟（options.lighting）：勾了「被场景光照亮」的用受光版本的程序；
         * 辉光交给光照的泛光，不再自己画光晕。
         */
        const pipeline=opts.lighting===true?r.lighting:null;
        const receiver=pipeline&&c.lighting.receive&&pass==='color'?pipeline.receiverUniforms?.():null;
        const litProgram=receiver?.u_litLight&&pipeline.constructor?.RECEIVER_GLSL?this.litProgramFor(pipeline.constructor.RECEIVER_GLSL):null;
        /*
         * 外观着色器（shaders.js）：颜色那一趟换成用户的程序。编不过、被熔断、被隔离的退回默认外观，
         * 错误记在 e.shaderError（粒子状态里看得到）。受光和自带光晕这时都不做：交给用户自己写。
         */
        let lookProgram=null,lookU=null;const code=pass==='color'?lookCodeOf(c.appearance):'';
        if(code){
            if(this.fusedShaders?.has(code))e.shaderError=[{line:1,message:'这段着色器太慢，已停用'}];
            else if(shaderQuarantined(code))e.shaderError=[{line:1,message:'上次用这段着色器时显卡出了问题，已停用'}];
            else{
                const r=compileLookProgram(gl,code,this.lookCache||(this.lookCache=new Map()));
                if(r.program){lookProgram=r.program;this.lookThisFrame=true;lookU=lookUniforms(gl,r.program,this.lookUniformCache||(this.lookUniformCache=new Map()),UNIFORM_NAMES);e.shaderError=null;(this.lookRecent||(this.lookRecent=new Map())).set(code,this.lookRecent.get(code)??performance.now());}
                else e.shaderError=r.error;
            }
        }
        const program=lookProgram||litProgram||this.program,u=lookProgram?lookU:litProgram?this.litUniforms:this.uniforms;
        projection=this.projectionFor(e,projection);if(!projection)return;
        const selfGlow=pass==='color'&&c.lighting.glow>0&&!pipeline&&!lookProgram&&(!this.registry.getCapability('lighting')?.state.enabled||usesScreenCoordinates(e.simulation)&&this.registry.getCapability('lighting')?.fxScreenSurfacesVersion!==1||c.order.mode==='overlay'||e.shaded===false);
        const view=this.visibleView(e,projection,selfGlow?2.4:1);
        /*
         * 填充量：view 是按放大后的尺寸（光晕 2.4 倍）剔除和统计的。实际画了两遍：原尺寸一遍
         * （放大面积的 1/5.76），光晕一遍（放大面积本身）。以前记成放大面积 × 2，高估约 1.7 倍，
         * 自适应模式因此多压了出生率。
         */
        if(pass==='color'&&this.bridge.depth){this.frameStats.visible+=view.count;this.frameStats.culled+=view.culled;this.frameStats.fill+=selfGlow?view.fill*(1+1/5.76):view.fill;}
        if(!view.count)return;
        const region=this.regionFor(e),regionTexture=region?.ready?this.registry.getCapability('particles').regions.texture(region):null;
        try{withGLState(gl,()=>{const render=()=>{
            if(!view.vao){
                view.vao=gl.createVertexArray();view.buffer=gl.createBuffer();gl.bindVertexArray(view.vao);
                if(!view.vao||!view.buffer){if(view.vao)gl.deleteVertexArray(view.vao);if(view.buffer)gl.deleteBuffer(view.buffer);view.vao=view.buffer=null;throw Error('无法分配粒子实例缓冲');}
                gl.bindBuffer(gl.ARRAY_BUFFER,this.quad);gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,8,0);
                gl.bindBuffer(gl.ARRAY_BUFFER,view.buffer);
                for(let i=1;i<=4;i++){gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,4,gl.FLOAT,false,(/* inlined export .INSTANCE_STRIDE */16)*4,(i-1)*16);gl.vertexAttribDivisor(i,1);}
                view.capacity=0;view.uploaded=null;
            }else gl.bindVertexArray(view.vao);
            // 外观着色器的额外数据：5、6、7 号属性，自己一个缓冲（没剔除，顺序和实例一样）
            bindShaderExtra(gl,view,e.shaderActive?e.extra:null,view.count,view.uploadKey);
            if(view.uploaded!==view.uploadKey){gl.bindBuffer(gl.ARRAY_BUFFER,view.buffer);const bytes=view.count*(/* inlined export .INSTANCE_STRIDE */16)*4;
                // 缓冲不够就长 1.5 倍；比需要的大 4 倍以上（一次爆发之后）就按需要重开，别一直占着显存
                if(view.capacity<bytes||view.capacity>SHRINK_FLOATS*4&&view.capacity>bytes*SHRINK_RATIO){view.capacity=view.capacity<bytes?Math.max(bytes,Math.ceil(view.capacity*1.5)):bytes*2;gl.bufferData(gl.ARRAY_BUFFER,view.capacity,gl.DYNAMIC_DRAW);}
                gl.bufferSubData(gl.ARRAY_BUFFER,0,view.data.subarray(0,view.count*(/* inlined export .INSTANCE_STRIDE */16)));this.uploads++;this.frameStats.uploadBytes+=bytes;view.uploaded=view.uploadKey;}
            gl.useProgram(program);gl.enable(gl.BLEND);gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.disable(gl.STENCIL_TEST);gl.colorMask(true,true,true,true);gl.blendEquation(gl.FUNC_ADD);
            gl.uniform1i(u.regionMode,region?(region.ready&&regionTexture?1:-1):0);gl.uniform1i(u.regionTexture,region?2:0);
            if(region){const m=region.matrix||[1,0,0,1,0,0];gl.uniformMatrix3fv(u.regionMatrix,false,[m[0],m[1],0,m[2],m[3],0,m[4],m[5],1]);gl.uniform1f(u.regionThreshold,region.threshold||0);
                gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,regionTexture||this.white);gl.bindSampler(2,null);
            }
            applyBlend(gl,pass==='color'?c.appearance.blend:'alpha');
            const appearance=atlasOf(e.simulation,c.appearance);gl.uniform1f(u.frameBlend,c.appearance.frameBlend&&!builtinFire(c.appearance)?1:0);
            gl.uniformMatrix4fv(u.projection,false,projection);gl.uniform2f(u.atlas,appearance.columns,appearance.rows);
            const source=this.textureFor(e),texture=source.texture,normal=this.images.texture(e.normal);
            gl.uniform1i(u.pass,passId);gl.uniform1i(u.primitive,PRIMITIVES[c.appearance.primitive]);gl.uniform1i(u.hasTexture,texture?1:0);gl.uniform1i(u.hasNormal,normal?1:0);
            gl.uniform1i(u.texture,0);gl.uniform1i(u.normal,1);gl.uniform1f(u.glow,c.lighting.glow);gl.uniform1f(u.normalStrength,c.appearance.normalStrength);gl.uniform1f(u.flipY,c.appearance.flipY?1:0);
            gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,texture||this.white);gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,normal||this.white);
            gl.bindSampler(0,this.sampler);gl.bindSampler(1,this.sampler);gl.uniform2f(u.texel,1/(source.width||1),1/(source.height||1));gl.uniform2f(u.normalTexel,1/(e.normal?.width||1),1/(e.normal?.height||1));
            const [sw,sh]=r._nativeSize,bx=projection[0]*sw,by=projection[1]*sh,cx=projection[4]*sw,cy=projection[5]*sh,bLength=Math.hypot(bx,by)||1,cLength=Math.hypot(cx,cy)||1;
            gl.uniformMatrix2fv(u.normalBasis,false,[bx/bLength,by/bLength,cx/cLength,cy/cLength]);
            gl.uniform4fv(u.material,opts.fxMaterial||[c.lighting.receive?1:0,0,0,1]);gl.uniform1f(u.expand,1);gl.uniform1f(u.gain,1);
            gl.uniform1f(u.emissive,pipeline&&pass==='color'&&!lookProgram?emissiveGain(c.lighting.glow):1);
            // 扭曲：先把后面已经画好的拷一份（5 号纹理单元，画完还原）
            const scene=lookProgram&&c.appearance.blend==='distort'?(this.sceneCopy||(this.sceneCopy=new SceneCopy(gl))).capture():null;
            if(lookProgram)setLookUniforms(gl,u,{time:e.simulation.time,config:c,resolution:r._nativeSize,scene});
            // 受光：光照缓冲和太阳遮罩绑到 3、4 号纹理单元，画完还原（withGLState 只管 0、1）
            let restoreLit=null;
            if(litProgram){
                const saved=[3,4].map(unit=>{gl.activeTexture(gl.TEXTURE0+unit);return [unit,gl.getParameter(gl.TEXTURE_BINDING_2D),gl.getParameter(gl.SAMPLER_BINDING)];});
                gl.activeTexture(gl.TEXTURE3);gl.bindTexture(gl.TEXTURE_2D,receiver.u_litLight);gl.bindSampler(3,null);
                gl.activeTexture(gl.TEXTURE4);gl.bindTexture(gl.TEXTURE_2D,receiver.u_litSunMask||this.white);gl.bindSampler(4,null);
                gl.uniform1i(u.litLight,3);gl.uniform1i(u.litSunMask,4);
                gl.uniform2fv(u.litViewport,receiver.u_litViewport);gl.uniform3fv(u.litAmbient,receiver.u_litAmbient);gl.uniform3fv(u.litSun,receiver.u_litSun);
                gl.uniform1f(u.litSunShadow,receiver.u_litSunShadow);gl.uniform1f(u.litReceive,1);
                restoreLit=()=>{for(const [unit,texture,sampler]of saved){gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,texture);gl.bindSampler(unit,sampler);}gl.activeTexture(gl.TEXTURE0);};
            }
            this.timer.measure(()=>gl.drawArraysInstanced(gl.TRIANGLES,0,6,view.count));this.drawCalls++;this.frameStats.drawCalls++;
            restoreLit?.();scene?.restore();
            if(selfGlow){
                gl.blendFuncSeparate(gl.ONE,gl.ONE,gl.ZERO,gl.ONE);gl.uniform1i(u.primitive,0);gl.uniform1f(u.expand,2.4);gl.uniform1f(u.gain,Math.min(c.lighting.glow*.18,.5)*(builtinFire(c.appearance)?.12:1));
                this.timer.measure(()=>gl.drawArraysInstanced(gl.TRIANGLES,0,6,view.count));this.drawCalls++;this.frameStats.drawCalls++;
            }
        };return region?withRegionUnit(gl,render):render();},opts.fxGLState);}catch(error){if(this.lost||gl.isContextLost())return;this.disable(`GPU 绘制失败：${error.message}`);}
    }
    inspect(){return {available:Boolean(this.bridge)&&!this.graphics?.state?.blocked,backend:this.backend,fallbackReason:this.fallbackReason,capabilities:{additive:this.backend==='gpu',opticalSurfaces:Boolean(this.interceptSupported),ordering:this.bridge?.layoutSupported!==false},interceptSupported:this.interceptSupported,error:this.error,drawCalls:this.drawCalls,uploads:this.uploads,batches:this.entries.size,frame:{...this.frameStats},gpu:this.timer?.inspect(),contextLost:this.lost,graphics:this.graphics?.state?.inspect(),resources:this.images?.inspect(),
        bufferBytes:[...this.entries.values()].reduce((n,e)=>n+e.views.reduce((m,v)=>m+v.capacity,0),0),
        resourceErrors:[...this.entries.values()].filter(e=>e.resourceError).map(e=>({id:e.simulation.config.id,error:e.resourceError})),
        shaderErrors:[...this.entries.values()].filter(e=>e.shaderError).map(e=>({id:e.simulation.config.id,error:e.shaderError}))};}
    dispose(){
        this.sceneCopy?.dispose();this.sceneCopy=null;
        this._before?.();this._layout?.();this._overlay?.();this._after?.();this.timer?.dispose();for(const id of [...this.entries.keys()])this.remove(id);
        this.graphics?.release();this.graphics=null;
        if(this.gl){
            if(!this.lost){if(this.program)this.gl.deleteProgram(this.program);if(this.quad)this.gl.deleteBuffer(this.quad);if(this.white)this.gl.deleteTexture(this.white);if(this.sampler)this.gl.deleteSampler(this.sampler);}}
    }
}
