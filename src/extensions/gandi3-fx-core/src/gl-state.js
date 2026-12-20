// 混合方式、颜色掩码、清屏色读一次要等 GPU 进程（实测一次 150 微秒，别的状态 2 微秒），每帧读几十次就是好几毫秒。
// 第一次问的时候读一遍，之后看着写入的方法记下来。上下文丢了状态就没了，下次重新读。
const shadows=new WeakMap();
export function glShadow(gl){
    let s=shadows.get(gl);
    if(s)return s;
    const get=p=>gl.getParameter(p);
    s={srcRGB:get(gl.BLEND_SRC_RGB),dstRGB:get(gl.BLEND_DST_RGB),srcAlpha:get(gl.BLEND_SRC_ALPHA),dstAlpha:get(gl.BLEND_DST_ALPHA),
        eqRGB:get(gl.BLEND_EQUATION_RGB),eqAlpha:get(gl.BLEND_EQUATION_ALPHA),mask:get(gl.COLOR_WRITEMASK),clear:get(gl.COLOR_CLEAR_VALUE)};
    shadows.set(gl,s);
    const hook=(name,note)=>{
        const original=gl[name];
        if(typeof original!=='function')return;
        gl[name]=function(...args){note(...args);return original.apply(this,args);};
    };
    // 包在实例上只包一次；上下文恢复后 shadows 里没了，再来一次只是多包一层，记的还是同一份最新的
    const live=()=>shadows.get(gl)||s;
    hook('blendFunc',(src,dst)=>Object.assign(live(),{srcRGB:src,dstRGB:dst,srcAlpha:src,dstAlpha:dst}));
    hook('blendFuncSeparate',(srcRGB,dstRGB,srcAlpha,dstAlpha)=>Object.assign(live(),{srcRGB,dstRGB,srcAlpha,dstAlpha}));
    hook('blendEquation',eq=>Object.assign(live(),{eqRGB:eq,eqAlpha:eq}));
    hook('blendEquationSeparate',(eqRGB,eqAlpha)=>Object.assign(live(),{eqRGB,eqAlpha}));
    hook('colorMask',(r,g,b,a)=>{live().mask=[r,g,b,a];});
    hook('clearColor',(r,g,b,a)=>{live().clear=[r,g,b,a];});
    gl.canvas?.addEventListener?.('webglcontextlost',()=>shadows.delete(gl),{once:true});
    return s;
}

// Guard only the state the FX renderer can modify. Use a private VAO so host
// vertex attribute pointers/divisors never need per-attribute readback.
export function withGLState(gl,callback,scope){
    // A synchronous caller may already own a snapshot. Every child restores
    // that same boundary state, so no intervening draw can invalidate it.
    if(scope?.gl===gl&&scope.active&&typeof scope.restore==='function'){
        try{return callback(scope);}finally{scope.restore();}
    }
    const get=p=>gl.getParameter(p),active=get(gl.ACTIVE_TEXTURE),textures=[],samplers=[],shadow=glShadow(gl);
    for(let i=0;i<2;i++){gl.activeTexture(gl.TEXTURE0+i);textures.push(get(gl.TEXTURE_BINDING_2D));samplers.push(gl.bindSampler?get(gl.SAMPLER_BINDING):null);}
    gl.activeTexture(active);
    const state={program:get(gl.CURRENT_PROGRAM),vao:gl.bindVertexArray?get(gl.VERTEX_ARRAY_BINDING):null,buffer:get(gl.ARRAY_BUFFER_BINDING),
        unpackPremultiply:get(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL),unpackFlip:get(gl.UNPACK_FLIP_Y_WEBGL),
        srcRGB:shadow.srcRGB,dstRGB:shadow.dstRGB,srcAlpha:shadow.srcAlpha,dstAlpha:shadow.dstAlpha,
        eqRGB:shadow.eqRGB,eqAlpha:shadow.eqAlpha,mask:shadow.mask,
        flags:[gl.BLEND,gl.DEPTH_TEST,gl.CULL_FACE,gl.STENCIL_TEST].map(p=>[p,gl.isEnabled(p)])};
    const restore=()=>{
        gl.useProgram(state.program);gl.bindVertexArray?.(state.vao);gl.bindBuffer(gl.ARRAY_BUFFER,state.buffer);
        gl.blendFuncSeparate(state.srcRGB,state.dstRGB,state.srcAlpha,state.dstAlpha);gl.blendEquationSeparate(state.eqRGB,state.eqAlpha);
        gl.colorMask(...state.mask);for(const [flag,enabled]of state.flags)gl[enabled?'enable':'disable'](flag);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,state.unpackPremultiply);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,state.unpackFlip);
        for(let i=0;i<2;i++){gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,textures[i]);gl.bindSampler?.(i,samplers[i]);}gl.activeTexture(active);
    };
    const owned={gl,active:true,restore};
    try{return callback(owned);}finally{owned.active=false;restore();}
}

// Only for offscreen passes whose outer owner captures/restores all host state.
// Establish a known Scratch-compatible draw state; keep framebuffer, viewport
// and scissor under the caller's control. Never use this at an unknown boundary.
export function withOwnedDrawState(gl,callback){
    const restore=()=>{
        gl.useProgram(null);gl.bindVertexArray(null);gl.bindBuffer(gl.ARRAY_BUFFER,null);
        gl.enable(gl.BLEND);gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.disable(gl.STENCIL_TEST);
        gl.blendEquation(gl.FUNC_ADD);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);gl.colorMask(true,true,true,true);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
        for(let i=0;i<2;i++){gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,null);gl.bindSampler(i,null);}gl.activeTexture(gl.TEXTURE0);
    };
    const scope={gl,active:true,restore};restore();
    try{return callback(scope);}finally{scope.active=false;restore();}
}

export function createProgram(gl,vertex,fragment){
    const shaders=[];let program;
    try{
        for(const [kind,source]of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
            const shader=gl.createShader(kind);shaders.push(shader);gl.shaderSource(shader,source);gl.compileShader(shader);
            if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(shader));
        }
        program=gl.createProgram();for(const shader of shaders)gl.attachShader(program,shader);gl.linkProgram(program);
        if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));
        return program;
    }catch(error){if(program)gl.deleteProgram(program);throw error;}finally{for(const shader of shaders)gl.deleteShader(shader);}
}
