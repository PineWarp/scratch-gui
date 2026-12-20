import {collisionMatrix} from './collision.js';
import {usesScreenCoordinates, screenWorldMatrix} from '@gandi-engine/fx-core/src/script/coordinates.js';
import {withGLState} from '@gandi-engine/fx-core/src/gl-state.js';

const identity=[1,0,0,1,0,0],affine=m=>[m[0],m[1],m[4],m[5],m[12],m[13]];
const multiply=(a,b)=>[a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]];
const inverse=m=>{const d=m[0]*m[3]-m[1]*m[2];return Number.isFinite(d)&&Math.abs(d)>1e-12?[m[3]/d,-m[1]/d,-m[2]/d,m[0]/d,(m[2]*m[5]-m[3]*m[4])/d,(m[1]*m[4]-m[0]*m[5])/d]:null;};
// Video extensions may replace the drawable skin without changing the target's
// costume. Keep its effective transform, but substitute the costume's size and
// pivot in Scratch's normalized quad coordinates. Never swap the live skin.
const costumeModel=(model,liveSkin,costumeSkin)=>{
    if(!model)return null;const world=affine(model);if(liveSkin===costumeSkin)return world;
    const a=liveSkin?.size,b=costumeSkin?.size,ac=liveSkin?.rotationCenter,bc=costumeSkin?.rotationCenter;
    if(!a||!b||!ac||!bc||!(a[0]>0&&a[1]>0&&b[0]>0&&b[1]>0))return null;
    const x=((bc[0]-b[0]/2)-(ac[0]-a[0]/2))/a[0],y=-((bc[1]-b[1]/2)-(ac[1]-a[1]/2))/a[1];
    return multiply(world,[b[0]/a[0],0,0,b[1]/a[1],x,y]);
};
export const sampleRegion=(region,x,y)=>{
    if(!region)return true;if(!region.ready)return false;
    const m=region.matrix,u=m[0]*x+m[2]*y+m[4],v=m[1]*x+m[3]*y+m[5];
    if(u<0||v<0||u>=1||v>=1)return false;
    const image=region.source,px=Math.min(image.width-1,Math.floor(u*image.width)),py=Math.min(image.height-1,Math.floor(v*image.height));
    return image.pixels[(py*image.width+px)*4+3]>=Math.max(1,region.threshold*255);
};

// Each active costume has one bounded CPU alpha cache and one lazily uploaded
// GPU texture. Moving/scaling/rotating a sprite changes only the affine matrix.
export class ParticleRegions{
    constructor(controller){this.controller=controller;this.runtime=controller.runtime;this.sources=new Map();this.serial=0;this.builds=0;this.uploads=0;}
    /*
     * 一帧里会被问好几次（更新位姿、画、光照采样……），角色的位置在这一帧里不会再变，
     * 所以同一帧只算一次。配置换了（upsert 会换一整个 config 对象）另算。
     */
    refresh(e){
        const frame=this.controller.tickSerial||0;
        if(e.regionFrame===frame&&e.regionConfig===e.config.region){
            // 出生区域的矩阵跟发射器自己的位姿走，这个便宜，照算
            if(e.config.region?.spawn)e.regionBirthMatrix=collisionMatrix(e);
            return e.region;
        }
        e.regionFrame=frame;e.regionConfig=e.config.region;
        return this.compute(e);
    }
    compute(e){
        const config=e.config.region,old=e.region;let region=null;
        if(config&&(config.targetId||config.targetName||config.spawn||config.render)){
            region={ready:false,status:'missing',threshold:config.threshold,source:null,matrix:identity};
            const targets=this.runtime.targets||[];
            let target=targets.find(t=>t.id===config.targetId);
            if(!target&&!config.isClone&&config.targetName)target=targets.find(t=>!t.isStage&&t.isOriginal!==false&&t.getName?.()===config.targetName);
            if(target){
                const name=target.getName?.()||config.targetName,isClone=target.isOriginal===false,referenceChanged=config.targetId!==target.id||config.targetName!==name||config.isClone!==isClone;
                config.targetId=target.id;config.targetName=name;config.isClone=isClone;if(referenceChanged)this.controller.save(e);
                region.target=target;const renderer=this.runtime.renderer,drawable=renderer?._allDrawables?.[target.drawableID];
                const costume=target.getCostumes?.()?.[target.currentCostume];
                const skin=costume?.skinId===undefined?drawable?.skin:renderer?._allSkins?.[costume.skinId];
                const model=drawable?.getUniforms?.().u_modelMatrix;
                if(skin&&model){
                    const token=costume?.assetId||costume?.asset?.assetId||skin.id;
                    let source=this.sources.get(skin);
                    /*
                     * 视频、动画这种每帧都在换图的皮肤当区域时，WasAltered 每帧都来，以前每帧都重建
                     * 一张 512² 的透明度缓存。同一张皮肤最多每 100ms 重建一次，区域跟着画面走，
                     * 只是最多晚十分之一秒。
                     */
                    const now=performance.now(),throttled=source&&source.token===token&&source.dirty&&now-(source.builtAt||0)<100;
                    if(!source||source.token!==token||source.dirty&&!throttled){
                        skin.updateSilhouette?.([100,100]);const silhouette=skin._silhouette,data=silhouette?._colorData;
                        if(data&&silhouette._width&&silhouette._height){
                            const scale=Math.min(1,512/Math.max(silhouette._width,silhouette._height)),width=Math.max(1,Math.ceil(silhouette._width*scale)),height=Math.max(1,Math.ceil(silhouette._height*scale));
                            const pixels=new Uint8Array(width*height*4);
                            for(let y=0;y<height;y++)for(let x=0;x<width;x++)pixels[(y*width+x)*4+3]=data[(Math.min(silhouette._height-1,Math.floor((y+.5)/height*silhouette._height))*silhouette._width+Math.min(silhouette._width-1,Math.floor((x+.5)/width*silhouette._width)))*4+3];
                            this.release(source);source={id:++this.serial,token,pixels,width,height,texture:null,skin,builtAt:now};const current=source;source.onAltered=()=>{current.dirty=true;this.runtime.requestRedraw?.();};skin.on?.('WasAltered',source.onAltered);this.sources.set(skin,source);this.builds++;
                        }
                    }
                    let world=costumeModel(model,drawable.skin,skin);
                    if(world&&drawable.customizedProjection){const inv=inverse(affine(renderer._projection));world=inv?multiply(multiply(inv,affine(drawable.customizedProjection)),world):null;}
                    const inv=world&&inverse(world);
                    // Scratch's quad UV is (.5-localX, .5+localY), including
                    // its model's built-in 180-degree orientation.
                    if(source&&inv){region.source=source;region.matrix=multiply([-1,0,0,1,.5,.5],inv);region.ready=true;region.status='ready';}
                    else region.status=source?'transform':'loading';
                }else region.status='loading';
            }
            region.signature=[region.status,region.source?.id,...region.matrix,region.threshold,config.spawn,config.render].join(':');
        }
        if(old?.signature!==region?.signature)e.regionRevision=(e.regionRevision||0)+1;
        e.region=region;if(config?.spawn)e.regionBirthMatrix=collisionMatrix(e);return region;
    }
    contains(e,x,y){return sampleRegion(e.region,x,y);}
    accepts(e,x,y){if(!e.config.region?.spawn)return true;const m=e.regionBirthMatrix||collisionMatrix(e);return this.contains(e,m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]);}
    forSource(e){
        if(!e.config.region?.render)return null;const region=this.refresh(e);if(!region?.ready)return {ready:false};
        const m=usesScreenCoordinates(e)?screenWorldMatrix(this.runtime.renderer):identity;
        return m?{...region,matrix:multiply(region.matrix,m)}:{ready:false};
    }
    texture(region){
        const source=region?.source,gl=this.runtime.renderer?._gl;if(!source||!gl||gl.isContextLost())return null;
        if(source.texture&&gl.isTexture(source.texture))return source.texture;
        withGLState(gl,()=>{gl.activeTexture(gl.TEXTURE0);source.texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,source.texture);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
            gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,source.width,source.height,0,gl.RGBA,gl.UNSIGNED_BYTE,source.pixels);this.uploads++;
        });return source.texture;
    }
    release(source){if(source?.texture)this.runtime.renderer?._gl?.deleteTexture(source.texture);if(source?.onAltered)source.skin?.removeListener?.('WasAltered',source.onAltered);}
    prune(){const used=new Set([...this.controller.emitters.values()].map(e=>e.region?.source));for(const [skin,source]of this.sources)if(!used.has(source)){this.release(source);this.sources.delete(skin);}}
    clear(){for(const source of this.sources.values())this.release(source);this.sources.clear();}
    inspect(){return {sources:this.sources.size,cacheBuilds:this.builds,uploads:this.uploads,cpuBytes:[...this.sources.values()].reduce((n,s)=>n+s.pixels.byteLength,0)};}
}

// The shared FX state guard owns units 0/1. Scope the additional mask unit here
// so older lighting bundles can safely call the new particle drawing passes.
export function withRegionUnit(gl,callback){
    gl.activeTexture(gl.TEXTURE2);const texture=gl.getParameter(gl.TEXTURE_BINDING_2D),sampler=gl.getParameter(gl.SAMPLER_BINDING);
    try{return callback();}finally{gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,texture);gl.bindSampler(2,sampler);}
}
