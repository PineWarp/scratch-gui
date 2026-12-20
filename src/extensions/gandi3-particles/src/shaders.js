/**
 * 外观着色器：用户写一个函数决定一颗粒子画成什么样。
 *
 *     vec4 look(Particle p) {
 *         float ring = abs(length(p.local) - p.progress);
 *         return vec4(hsv2rgb(vec3(p.seed + time * 0.2, 0.8, 1.0)), smoothstep(0.08, 0.0, ring));
 *     }
 *
 * 用户碰不到外壳：版本、精度、输入输出、main、预乘都是这里写的；用户代码前面插一行 #line 1，
 * 编译器报的行号就是用户自己那段的行号。能用的东西（p 的字段、time、param(i)、辅助函数）见
 * SHELL_API。
 *
 * 安全（WebGL 本身不让着色器碰到网页，要防的是卡死 GPU 和把引擎的东西改掉）：
 *   - 静态检查：不许预处理指令（#）、不许声明 uniform / in / out / layout / attribute / varying，
 *     不许 while / do，for 只能是「int i = 常数; i < 常数（≤ 64）; i++」，不许碰 gl_ 开头的东西，
 *     不许 webgl_ 开头的名字，源码最多 8KB；
 *   - 编译不过就退回默认外观（粒子照样画），错误带行号给编辑器；
 *   - 运行时太慢（GPU 计时持续超预算）由渲染器熔断，退回默认外观。
 */
import {VERTEX, FRAGMENT} from './renderer.js';
import {createProgram} from '@gandi-engine/fx-core/src/gl-state.js';
import {SHADER_LIMIT, lintUserShader, parseShaderLog, shaderQuarantined, quarantineShader, releaseShader} from '@gandi-engine/fx-core/src/shader-check.js';
import {builtinFire} from './fire-appearance.js';

export {SHADER_LIMIT, parseShaderLog};
/** 每颗粒子给着色器的额外数据：custom（声明为「给着色器」的属性，最多 4 个）、extra（进度、年龄、随机数、大小）、motion（速度、寿命、帧）。 */
export const SHADER_EXTRA_STRIDE = 12;

/**
 * 顶点着色器：原来那份，再多收三组每颗粒子的数据，原样交给片元（flat）。
 * 用到时才拼（renderer.js 和这里互相 import，模块刚加载时 VERTEX 可能还没定义）。
 */
const shaderVertex = () => VERTEX
    .replace('layout(location=4) in vec4 a_join;', `layout(location=4) in vec4 a_join;
layout(location=5) in vec4 a_custom;
layout(location=6) in vec4 a_extra;
layout(location=7) in vec4 a_motion;
flat out vec4 v_custom;flat out vec4 v_extra;flat out vec4 v_motion;`)
    .replace('void main(){', 'void main(){\n    v_custom=a_custom;v_extra=a_extra;v_motion=a_motion;');

/** 给用户用的几样（写在外壳里、用户代码之前）。 */
const SHELL_API = `
struct Particle {
    vec2 uv;        // 粒子方块里的位置 0..1（左下 0,0）
    vec2 local;     // 以中心为原点 -1..1
    vec4 color;     // 这颗粒子现在的颜色（随寿命的颜色、设置属性、透明度都算进去了），rgb 0..1、a 透明度
    float progress; // 寿命走到哪 0..1
    float age;      // 活了几秒
    float life;     // 一共能活几秒
    float seed;     // 这颗粒子自己的随机数 0..1，一辈子不变
    float size;     // 大小（像素）
    vec2 velocity;  // 速度（像素/秒，舞台方向）
    vec4 custom;    // 声明为「给着色器」的属性（前 4 个）
    float frame;    // 序列帧第几帧
};
uniform float u_time;
uniform vec4 u_userParams[4];
uniform vec2 u_resolution;
uniform sampler2D u_scene;uniform vec4 u_sceneRect;uniform float u_distort;
#define time u_time
#define distortion u_distort
// 粒子后面的画面（只有混合方式是「扭曲」时有；offset 是像素偏移）
vec4 behind(vec2 offset){
    if(u_sceneRect.z<1.)return vec4(0.);
    vec4 t=texture(u_scene,clamp((gl_FragCoord.xy+offset-u_sceneRect.xy)/u_sceneRect.zw,0.,1.));
    return vec4(t.rgb/max(t.a,.00001),t.a);
}
float param(int i){return u_userParams[i/4][i-(i/4)*4];}
vec4 sampleMain(vec2 uv){
    vec2 cell=floor(v_cell+.5);
    vec4 t=u_hasTexture==1?texture(u_texture,clamp((cell+vec2(uv.x,1.-uv.y))/u_atlas,cell/u_atlas+u_texel*.5,(cell+1.)/u_atlas-u_texel*.5)):vec4(1.);
    return u_hasTexture==1?vec4(t.rgb/max(t.a,.00001),t.a):t;
}
float hash21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
    return mix(mix(hash21(i),hash21(i+vec2(1,0)),f.x),mix(hash21(i+vec2(0,1)),hash21(i+vec2(1,1)),f.x),f.y)*2.-1.;}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<5;i++){v+=a*noise(p);p=p*2.03+vec2(17.1,3.7);a*=.5;}return v;}
float voronoi(vec2 p){vec2 i=floor(p),f=fract(p);float d=8.;
    for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec2 g=vec2(x,y),o=vec2(hash21(i+g),hash21(i+g+19.7));d=min(d,length(g+o-f));}return d;}
vec3 hsv2rgb(vec3 c){vec3 p=abs(fract(c.xxx+vec3(1.,2./3.,1./3.))*6.-3.);return c.z*mix(vec3(1.),clamp(p-1.,0.,1.),c.y);}
vec3 rgb2hsv(vec3 c){vec4 K=vec4(0.,-1./3.,2./3.,-1.);vec4 p=mix(vec4(c.bg,K.wz),vec4(c.gb,K.xy),step(c.b,c.g));
    vec4 q=mix(vec4(p.xyw,c.r),vec4(c.r,p.yzx),step(p.x,c.r));float d=q.x-min(q.w,q.y);return vec3(abs(q.z+(q.w-q.y)/(6.*d+1e-10)),d/(q.x+1e-10),q.x);}
float sdCircle(vec2 p,float r){return length(p)-r;}
float sdBox(vec2 p,vec2 b){vec2 d=abs(p)-b;return length(max(d,0.))+min(max(d.x,d.y),0.);}
float sdStar(vec2 p,float r){const float an=3.14159265/5.,en=3.14159265/2.4;vec2 acs=vec2(cos(an),sin(an)),ecs=vec2(cos(en),sin(en));
    float bn=mod(atan(p.x,p.y),2.*an)-an;p=length(p)*vec2(cos(bn),abs(sin(bn)));p-=r*acs;p+=ecs*clamp(-dot(p,ecs),0.,r*acs.y/ecs.y);return length(p)*sign(p.x);}
`;

/** 片元外壳：原来那份的输入和 uniform，main 换成调用户的 look()。 */
const shellFragment = code => {
    const head = FRAGMENT.slice(0, FRAGMENT.indexOf('vec2 cellUV('));
    return `${head}flat in vec4 v_custom;flat in vec4 v_extra;flat in vec4 v_motion;
${SHELL_API}
#line 1
${code}
void main(){
    Particle p;
    p.uv=vec2(v_local.x*.5+.5,v_local.y*.5+.5);p.local=v_local;p.color=v_color;
    p.progress=v_extra.x;p.age=v_extra.y;p.seed=v_extra.z;p.size=v_extra.w;
    p.velocity=v_motion.xy;p.life=v_motion.z;p.frame=v_motion.w;p.custom=v_custom;
    vec4 c=look(p);
    c=clamp(c,0.,64.);c.a=clamp(c.a*u_gain,0.,1.);
    if(u_regionMode!=0){
        if(u_regionMode<0||any(lessThan(v_regionUV,vec2(0.)))||any(greaterThanEqual(v_regionUV,vec2(1.))))discard;
        c.a*=step(max(u_regionThreshold,1./255.),texture(u_regionTexture,v_regionUV).a);
    }
    if(u_pass==1)outColor=u_material*c.a;
    else if(u_pass==2)outColor=vec4(c.rgb*u_glow*c.a,c.a);
    else if(u_pass==3)outColor=vec4(.5*c.a,.5*c.a,c.a,c.a);
    else outColor=vec4(c.rgb*c.a*u_emissive,c.a);
}`;
};

/** 用户外壳前面有几行（报错行号要减掉）：#line 1 之后用户代码从第 1 行算，所以不用减。 */
export const buildShader = code => ({vertex: shaderVertex(), fragment: shellFragment(code)});


/**
 * 静态检查：返回 null（通过）或 {line, message}。
 */
export const lintShader = code => lintUserShader(code, /\bvec4\s+look\s*\(\s*Particle\s+\w+\s*\)/, 'vec4 look(Particle p)');

/**
 * 在一个 GL 上下文里把用户的着色器编成程序（按源码缓存）。编不过给 {error: [{line, message}]}。
 * cache 是调用方自己的 Map（每个 GL 上下文一份）。
 */
export const compileLookProgram = (gl, code, cache) => {
    if (cache.has(code)) {
        return cache.get(code);
    }
    let result;
    const lint = lintShader(code);
    if (lint) {
        result = {error: [lint]};
    } else {
        const {vertex, fragment} = buildShader(code);
        try {
            result = {program: createProgram(gl, vertex, fragment)};
        } catch (err) {
            const problems = parseShaderLog(err.message);
            result = {error: problems.length ? problems : [{line: 1, message: String(err.message || err).slice(0, 300)}]};
        }
    }
    if (cache.size > 32) {
        const [oldKey, old] = cache.entries().next().value;
        if (old?.program) {
            gl.deleteProgram(old.program);
        }
        cache.delete(oldKey);
    }
    cache.set(code, result);
    return result;
};

let checkGl = null;
const checkCache = new Map();
/** 编辑器用：检查一段着色器（在一个单独的小画布上编一次）。返回 {ok, problems}。 */
export const checkShaderCode = code => {
    const lint = lintShader(code);
    if (lint) {
        return {ok: false, problems: [lint]};
    }
    if (typeof document === 'undefined') {
        return {ok: true, problems: []};
    }
    if (!checkGl) {
        checkGl = document.createElement('canvas').getContext('webgl2');
    }
    if (!checkGl) {
        return {ok: true, problems: []};
    }
    const r = compileLookProgram(checkGl, code, checkCache);
    return r.error ? {ok: false, problems: r.error} : {ok: true, problems: []};
};

/** 按「给着色器」的属性、进度、年龄、随机数、速度，把一颗粒子的额外数据写进 out[k..k+11]。 */
export const writeShaderExtra = (sim, i, out, k, shaderAttrs, size, frame) => {
    const p = sim.pool;
    for (let n = 0; n < 4; n++) {
        out[k + n] = n < shaderAttrs.length ? p[`a${shaderAttrs[n]}`][i] : 0;
    }
    out[k + 4] = Math.min(1, p.age[i] / p.life[i]);
    out[k + 5] = p.age[i];
    out[k + 6] = p.random[i] / (Math.PI * 2);
    out[k + 7] = size;
    out[k + 8] = p.vx[i];
    out[k + 9] = p.vy[i];
    out[k + 10] = p.life[i];
    out[k + 11] = frame;
};

/** 效果参数（数、开关）→ 16 个 float（着色器里 param(0..15)）。 */
export const shaderParams = config => {
    const out = new Float32Array(16);
    (config.paramDefs || []).slice(0, 16).forEach((def, k) => {
        const v = config.paramValues?.[def.id] ?? def.default;
        out[k] = def.type === 'bool' ? (v ? 1 : 0) : Number(v) || 0;
    });
    return out;
};

/* ---- 隔离：刚用上就让显卡出事（WebGL 上下文丢了）的着色器，在这台机器上先不启用 ---- */

export {shaderQuarantined, quarantineShader, releaseShader};

/* ---- 舞台和预览共用：选哪段 look()、额外数据缓冲、uniform、扭曲用的背景拷贝 ---- */

/** 混合方式是「扭曲」、自己又没写外观着色器时用的这一段：中间往外推，边缘淡掉。 */
export const DISTORT_LOOK = `vec4 look(Particle p) {
    float d = length(p.local);
    float edge = 1.0 - smoothstep(0.55, 1.0, d);
    vec2 push = p.local * (1.0 - d) * distortion;
    vec4 bg = behind(-push);
    return vec4(bg.rgb, bg.a * edge * p.color.a);
}`;

/** 这一层要用的 look() 源码；不用就是空串。 */
export const lookCodeOf = appearance => {
    if (appearance.shader?.enabled && appearance.shader.code && !builtinFire(appearance)) {
        return appearance.shader.code;
    }
    return appearance.blend === 'distort' ? DISTORT_LOOK : '';
};

export const LOOK_UNIFORMS = ['time', 'userParams', 'resolution', 'scene', 'sceneRect', 'distort'];

/**
 * 额外数据（5、6、7 号属性）接到当前绑定的 VAO 上：holder 是 VAO 的主人（舞台的 view、预览的 entry）。
 * extra 为空时把这三个属性关掉（换回默认外观之后，旧缓冲可能比实例少，WebGL 会报越界）。
 */
export const bindShaderExtra = (gl, holder, extra, count, key) => {
    if (!extra) {
        if (holder.extraBuffer) {
            for (let k = 0; k < 3; k++) {
                gl.disableVertexAttribArray(5 + k);
            }
            gl.deleteBuffer(holder.extraBuffer);
            holder.extraBuffer = null;
        }
        return;
    }
    if (!holder.extraBuffer) {
        holder.extraBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, holder.extraBuffer);
        for (let k = 0; k < 3; k++) {
            gl.enableVertexAttribArray(5 + k);
            gl.vertexAttribPointer(5 + k, 4, gl.FLOAT, false, SHADER_EXTRA_STRIDE * 4, k * 16);
            gl.vertexAttribDivisor(5 + k, 1);
        }
        holder.extraKey = null;
    }
    if (holder.extraKey !== key) {
        gl.bindBuffer(gl.ARRAY_BUFFER, holder.extraBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, extra.subarray(0, count * SHADER_EXTRA_STRIDE), gl.DYNAMIC_DRAW);
        holder.extraKey = key;
    }
};

/** 用户程序的 uniform 位置（按程序缓存）。 */
export const lookUniforms = (gl, program, cache, names) => {
    let u = cache.get(program);
    if (!u) {
        u = {};
        for (const name of [...names, ...LOOK_UNIFORMS]) {
            u[name] = gl.getUniformLocation(program, `u_${name}`);
        }
        cache.set(program, u);
    }
    return u;
};

/** time、param()、分辨率；scene 为 {rect} 时扭曲能读背景（纹理已绑在 5 号单元）。 */
export const setLookUniforms = (gl, u, {time, config, resolution, scene}) => {
    gl.uniform1f(u.time, time % 3600);
    gl.uniform4fv(u.userParams, shaderParams(config));
    gl.uniform2f(u.resolution, resolution[0], resolution[1]);
    gl.uniform1i(u.scene, 5);
    gl.uniform4f(u.sceneRect, ...(scene ? scene.rect : [0, 0, 0, 0]));
    gl.uniform1f(u.distort, config.appearance.distort ?? 16);
};

/**
 * 扭曲要读「粒子后面已经画了什么」：把当前视口拷一份到纹理，绑到 5 号单元。
 * 返回 {rect, restore}；restore 把 5 号单元原来的绑定放回去。
 */
export class SceneCopy {
    constructor (gl) {
        this.gl = gl;
        this.texture = null;
        this.size = [0, 0];
    }
    capture () {
        const gl = this.gl;
        const [x, y, w, h] = gl.getParameter(gl.VIEWPORT);
        if (w < 1 || h < 1) {
            return null;
        }
        gl.activeTexture(gl.TEXTURE5);
        const savedTexture = gl.getParameter(gl.TEXTURE_BINDING_2D), savedSampler = gl.getParameter(gl.SAMPLER_BINDING);
        if (!this.texture) {
            this.texture = gl.createTexture();
        }
        gl.bindTexture(gl.TEXTURE_2D, this.texture);
        gl.bindSampler(5, null);
        if (this.size[0] !== w || this.size[1] !== h) {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            this.size = [w, h];
        }
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, x, y, w, h);
        gl.activeTexture(gl.TEXTURE0);
        return {
            rect: [x, y, w, h],
            restore: () => {
                gl.activeTexture(gl.TEXTURE5);
                gl.bindTexture(gl.TEXTURE_2D, savedTexture);
                gl.bindSampler(5, savedSampler);
                gl.activeTexture(gl.TEXTURE0);
            }
        };
    }
    dispose () {
        if (this.texture) {
            this.gl.deleteTexture(this.texture);
        }
        this.texture = null;
    }
}

export {SHADER_TEMPLATES, shaderTemplate} from './shader-templates.js';
