import {getRegistry} from './registry.js';
import {getContextState, watchContext} from './context-state.js';
import {resolveCostume} from './costume-sources.js';
import {withGLState} from './gl-state.js';

export function getImageResources(runtime){
    const registry=getRegistry(runtime);if(registry.imageResources?.version>=4)return registry.imageResources;
    const renderer=runtime.renderer,entries=new Map(),identities=new WeakMap(),graphics=getContextState(renderer);let serial=0,binding=null;
    let maximumTextureSize=renderer._gl.getParameter?.(renderer._gl.MAX_TEXTURE_SIZE)||4096;
    const identity=value=>{if(!value||typeof value!=='object')return String(value);if(!identities.has(value))identities.set(value,++serial);return identities.get(value);};
    const describe=(source,target)=>{
        if(/^(data:image\/|https?:|blob:)/i.test(source))return {key:source,url:()=>source};
        if(source.startsWith('costume:')||source.startsWith('costume-ref:')){
            const {costume}=resolveCostume(runtime,source,target);
            if(!costume?.asset)throw Error('找不到指定造型图片');return {key:`costume:${costume.assetId}:${identity(costume.asset)}`,url:()=>costume.asset.encodeDataURI()};
        }
        const vm=runtime.extensionManager?.vm,file=vm?.getGandiAssetsFileList?.().find(f=>f.fullName===source),asset=file&&vm.getGandiAssetById(file.id)?.asset;
        if(!asset?.data)throw Error('图片必须是 Data URL、图片网址、作品文件或 costume:造型名');
        const mime={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',svg:'image/svg+xml'}[source.split('.').at(-1).toLowerCase()];
        if(!mime)throw Error('资源不是支持的图片格式');return {key:`file:${file.id}:${identity(asset.data)}`,revoke:true,url:()=>URL.createObjectURL(new Blob([asset.data],{type:mime}))};
    };
    const upload=resource=>{if(graphics&&!graphics.canUpload)return false;return withGLState(renderer._gl,()=>{
        const gl=renderer._gl,unpack=gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL),flip=gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
        try{
            gl.activeTexture(gl.TEXTURE0);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
            const existing=renderer._allSkins[resource.skinId];
            if(existing){if(!gl.isTexture(existing._texture))existing._texture=null;renderer.updateBitmapSkin(resource.skinId,resource.pixels,1);}
            else resource.skinId=renderer.createBitmapSkin(resource.pixels,1);
            gl.bindTexture(gl.TEXTURE_2D,renderer._allSkins[resource.skinId].getTexture([100,100]));
            gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
            return true;
        }finally{gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,unpack);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,flip);}
    });};
    const restore=()=>{maximumTextureSize=renderer._gl.getParameter(renderer._gl.MAX_TEXTURE_SIZE)||maximumTextureSize;for(const resource of entries.values())if(resource.pixels&&resource.refs)resource.ready=upload(resource);runtime.requestRedraw?.();renderer.dirty=true;};
    const manager={version:4,entries,describe,
        memory(){let gpuBytes=0,pixelBytes=0;for(const resource of entries.values()){pixelBytes+=resource.pixels?.data?.byteLength||0;if(resource.skinId!==null)gpuBytes+=resource.width*resource.height*4;}return {gpuBytes,pixelBytes,count:entries.size};},
        acquire(source,target){
            const descriptor=describe(source,target);let resource=entries.get(descriptor.key);
            if(!binding)binding=watchContext(runtime,{priority:10,lost:()=>{for(const resource of entries.values())resource.ready=false;},restored:restore});
            if(resource){resource.refs++;return resource;}
            resource={id:`image${++serial}`,key:descriptor.key,refs:1,ready:false,error:'',skinId:null,width:0,height:0};entries.set(descriptor.key,resource);
            resource.promise=new Promise(resolve=>{
                const image=new Image();image.crossOrigin='anonymous';resource.image=image;
                let settled=false,url='';const finish=result=>{if(settled)return;settled=true;clearTimeout(timer);image.onload=image.onerror=null;if(descriptor.revoke&&url)URL.revokeObjectURL(url);resource.image=null;resolve(result);};
                const fail=(message,details={})=>{resource.error=message;finish({ok:false,error:message,...details});};
                const timer=setTimeout(()=>fail('图片加载超时'),15000);resource.cancel=()=>{fail('图片资源已释放');image.src='';};
                image.onload=()=>{
                    try{
                        if(!resource.refs)return fail('图片资源已释放');
                        const limit=Math.min(4096,maximumTextureSize),scale=Math.min(1,limit/Math.max(image.naturalWidth,image.naturalHeight));
                        resource.width=Math.max(1,Math.round(image.naturalWidth*scale));resource.height=Math.max(1,Math.round(image.naturalHeight*scale));
                        const limits=registry.getProviders('particles').map(p=>p.state?.quality?.textureMiB??256),maximumMiB=limits.length?Math.min(...limits):256;
                        const memory=manager.memory(),usedBytes=Math.max(memory.gpuBytes,memory.pixelBytes);
                        if(usedBytes+resource.width*resource.height*4>maximumMiB*1048576)return fail('共享图片纹理超出内存预算，请释放未使用资源或提高纹理预算',{reason:'texture-budget',maximumMiB,usedBytes});
                        const canvas=document.createElement('canvas');canvas.width=resource.width;canvas.height=resource.height;const context=canvas.getContext('2d');context.drawImage(image,0,0,canvas.width,canvas.height);
                        resource.pixels=context.getImageData(0,0,canvas.width,canvas.height);resource.ready=upload(resource);
                        finish({ok:true,id:resource.id,width:resource.width,height:resource.height});runtime.requestRedraw?.();renderer.dirty=true;
                    }catch(error){fail(error.message);}
                };image.onerror=()=>fail('图片解码失败或跨域访问被拒绝');
                try{url=descriptor.url();image.src=url;}catch(error){fail(error.message);}
            });return resource;
        },
        release(resource){
            if(!resource||resource.refs<=0)return;resource.refs--;
            if(!resource.refs){resource.cancel?.();if(resource.skinId!==null)renderer.destroySkin(resource.skinId);if(entries.get(resource.key)===resource)entries.delete(resource.key);resource.skinId=null;resource.ready=false;resource.pixels=null;}
            if(!entries.size&&binding){binding.release();binding=null;}
        },
        texture(resource){return resource?.ready?renderer._allSkins[resource.skinId]?.getTexture([100,100])||null:null;},
        inspect(){return [...entries.values()].map(({id,refs,ready,error,width,height,skinId,pixels})=>({id,refs,ready,error,width,height,gpuBytes:skinId!==null?width*height*4:0,pixelBytes:pixels?.data?.byteLength||0}));}
    };
    registry.imageResources=manager;return manager;
}
