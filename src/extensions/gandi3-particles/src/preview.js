import {compileLayer, paramValues} from './authoring.js';
import {createProgram} from '@gandi-engine/fx-core/src/gl-state.js';
import {getImageResources} from '@gandi-engine/fx-core/src/image-resources.js';
import {ParticleController} from './controller.js';
import {normalizeAsset, copy} from './config.js';
import {VERTEX, FRAGMENT, PRIMITIVES, UNIFORM_NAMES, prepareInstances, applyBlend, atlasOf} from './renderer.js';
import {builtinFire, fireAtlasURL, fireAppearance} from './fire-appearance.js';
import {compileLookProgram, lookCodeOf, bindShaderExtra, lookUniforms, setLookUniforms, SceneCopy, shaderQuarantined} from './shaders.js';
import {effectToAsset} from './effect-doc.js';
import {sampleCurve} from './config.js';

/**
 * 粒子编辑器的预览：自己一块 WebGL2 画布、自己一份模拟，不经过舞台，也不进作品的粒子总数。
 *
 * 模拟就是另开一个 ParticleController（假 runtime，不渲染）：转换、脚本、曲线、拖尾和舞台上
 * 是同一份代码。绘制用舞台同一对着色器和同一个 prepareInstances，所以看到的就是舞台上的样子
 * （光照除外：预览里没有光照，辉光按「光照关着」那条路自己画一圈）。
 *
 * 播放由调用方驱动（frame(now)），这里不自己挂 rAF：编辑器要在页签不可见、窗口失焦、
 * 长时间没操作时停下，这些只有宿主知道。
 */

const STRIDE = 16;
const MAX_STEP = 0.1;

/**
 * 预览的假 runtime：控制器要的那几样，别的都没有。
 *
 * renderer 只描述「舞台镜头」：舞台尺寸（跟作品的舞台一样大）和静止镜头的投影。模拟里
 * 「飞出画面就回收重发」「发射区域跟着镜头走」「屏幕坐标」都按它算 —— 以前没有这一项，
 * 预览里雪花从不回收，分布和舞台上对不上。
 */
const fakeRuntime = hostRuntime => {
    const size = () => {
        const s = hostRuntime?.renderer?._nativeSize;
        return Array.isArray(s) && s[0] > 0 && s[1] > 0 ? [s[0], s[1]] : [480, 360];
    };
    let key = '', projection = null;
    return {
        targets: [],
        gandi: {configs: {}},
        currentStepTime: 1000 / 60,
        renderer: {
            get _nativeSize () {
                return size();
            },
            // 和 scratch-render 一样的正交投影：舞台中心在原点，镜头没有移动
            get _projection () {
                const [w, h] = size();
                if (key !== `${w}x${h}`) {
                    key = `${w}x${h}`;
                    projection = new Float32Array([2 / w, 0, 0, 0, 0, 2 / h, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1]);
                }
                return projection;
            },
            dirty: false
        },
        on () {},
        off () {},
        emitProjectChanged () {},
        requestRedraw () {}
    };
};

/*
 * 预览背景画在 GL 里，不用 CSS 垫在透明画布后面：叠加混合（火、光）写出来的颜色比 alpha 大，
 * 透明画布再合成到网页上时这部分会被压掉，预览里的火就比舞台上暗一截。舞台是直接在 GL 里
 * 叠在背景上的，这里照做。
 */
const BACKDROP_VERTEX = `#version 300 es
layout(location=0) in vec2 a_quad;
void main(){gl_Position=vec4(a_quad*2.,0.,1.);}`;
const BACKDROP_FRAGMENT = `#version 300 es
precision highp float;
uniform int u_mode;
uniform vec4 u_base;uniform vec4 u_line;uniform vec4 u_alt;
uniform vec4 u_view;   // css 宽、css 高、每舞台单位几 css 像素、设备像素比
uniform vec2 u_center; // 画面中心的舞台坐标
uniform vec2 u_stage;  // 舞台尺寸
uniform sampler2D u_image;
out vec4 outColor;
void main(){
    vec2 css=gl_FragCoord.xy/u_view.w;
    if(u_mode==1){
        vec2 cell=floor(css/16.);
        outColor=mod(cell.x+cell.y,2.)<1.?u_base:u_alt;return;
    }
    vec2 stage=(css-u_view.xy*.5)/u_view.z+u_center;
    if(u_mode==2){
        vec2 uv=vec2((stage.x+u_stage.x*.5)/u_stage.x,(u_stage.y*.5-stage.y)/u_stage.y);
        if(all(greaterThanEqual(uv,vec2(0.)))&&all(lessThan(uv,vec2(1.)))){outColor=texture(u_image,uv);return;}
        outColor=u_base;return;
    }
    vec2 g=mod(css,24.);
    float line=step(g.x,1.)+step(g.y,1.);
    outColor=mix(u_base,vec4(u_line.rgb*u_line.a+u_base.rgb*(1.-u_line.a),1.),min(line,1.));
}`;
const BACKDROPS = {
    dark: {mode: 0, base: [21, 24, 31], line: [255, 255, 255, 0.04]},
    light: {mode: 0, base: [244, 245, 248], line: [0, 0, 0, 0.05]},
    checker: {mode: 1, base: [191, 195, 203], alt: [230, 232, 236]},
    stage: {mode: 2, base: [21, 24, 31]}
};

const ortho = (width, height, zoom, cx, cy) => {
    // 舞台坐标（y 向上）→ 裁剪空间；列主序 mat4
    const sx = (2 * zoom) / width, sy = (2 * zoom) / height;
    return new Float32Array([sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, 1, 0, -cx * sx, -cy * sy, 0, 1]);
};

export class ParticlePreview {
    /**
     * @param {HTMLCanvasElement} canvas
     * @param {object} [options]
     * @param {object} [options.hostRuntime] 作品的 runtime：贴图来源（造型、作品文件）按它解析
     */
    constructor (canvas, {hostRuntime = null} = {}) {
        this.canvas = canvas;
        this.hostRuntime = hostRuntime;
        this.gl = canvas.getContext('webgl2', {premultipliedAlpha: true, alpha: true, antialias: false, preserveDrawingBuffer: true});
        if (!this.gl) {
            throw new Error('需要 WebGL2');
        }
        this.runtime = fakeRuntime(hostRuntime);
        this.controller = new ParticleController(this.runtime, {render: false});
        // 图片 / 文字形状、流场图的像素按作品的 runtime 找造型和文件
        Object.defineProperty(this.controller, 'pixelRuntime', {get: () => this.hostRuntime});
        this.entries = new Map();          // 发射器 id → {simulation, data, sort, revision, count, vao, buffer, capacity}
        this.textures = new Map();         // 来源 → {texture, width, height, ready, error}
        this.hidden = new Set();
        this.speed = 1;
        this.playing = true;
        this.time = 0;
        this.zoom = 1;
        this.center = {x: 0, y: 0};
        this.stats = {count: 0, simMs: 0, drawMs: 0, capped: ''};
        this.lastNow = null;
        this.asset = null;
        this.onTexture = null;
        // 清屏颜色（预乘）。编辑器里透明、背景交给 CSS；缩略图铺不透明深底，见 renderThumbnail
        this.background = [0, 0, 0, 0];
        this.backdrop = null;          // 'dark' | 'light' | 'checker' | 'stage' | null（透明）
        this.backdropTexture = null;
        this.backdropSize = [480, 360];
        this.init();
    }

    init () {
        const gl = this.gl;
        this.program = createProgram(gl, VERTEX, FRAGMENT);
        this.uniforms = {};
        // 外观着色器（shaders.js）：按源码缓存的程序和它们的 uniform 位置
        this.lookCache = new Map();
        this.lookUniformCache = new Map();
        for (const name of UNIFORM_NAMES) {
            this.uniforms[name] = gl.getUniformLocation(this.program, `u_${name}`);
        }
        this.quad = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5]), gl.STATIC_DRAW);
        this.white = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.white);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
        this.backdropProgram = createProgram(gl, BACKDROP_VERTEX, BACKDROP_FRAGMENT);
        this.backdropUniforms = {};
        for (const name of ['mode', 'base', 'line', 'alt', 'view', 'center', 'stage', 'image']) {
            this.backdropUniforms[name] = gl.getUniformLocation(this.backdropProgram, `u_${name}`);
        }
        this.backdropVao = gl.createVertexArray();
        gl.bindVertexArray(this.backdropVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
        gl.bindVertexArray(null);
        this.sampler = gl.createSampler();
        gl.samplerParameteri(this.sampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.samplerParameteri(this.sampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.samplerParameteri(this.sampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.samplerParameteri(this.sampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }

    /**
     * 换一个资源，或者同一个资源改了参数。
     *
     * 同一个资源改参数时，已经在的发射器原地换配置（controller.upsert → configure），粒子不清空：
     * 拖一个滑块就能看到效果慢慢变过去。换了资源、或者 restart 为真才从头放。
     */
    setAsset (value, {restart = false} = {}) {
        const asset = normalizeAsset(copy(value), value?.id || 'preview');
        const c = this.controller;
        const same = this.asset && this.asset.id === asset.id && !restart;
        this.asset = asset;
        // 脚本模块按资源里的 id 原样定义：预览的控制器是自己的，不会和作品撞名
        for (const id of Object.keys(c.state.modules)) {
            if (!asset.modules?.[id]) {
                c.scripts.remove(id);
            }
        }
        for (const [id, module] of Object.entries(asset.modules || {})) {
            try {
                c.scripts.define({...module, id});
            } catch (error) {
                this.stats.error = error.message;
            }
        }
        const ids = new Set(asset.emitters.map(e => e.id));
        for (const id of [...c.emitters.keys()]) {
            if (!ids.has(id) || !same) {
                c.remove(id);
                this.dropEntry(id);
            }
        }
        // 编辑层 → 运行时（模块开关、参数绑定），和舞台上实例化走同一个 compileLayer；层 id 不换，手柄和隐藏按它找
        const values = paramValues(asset.params, this.params);
        for (const layer of asset.emitters) {
            c.upsert({...compileLayer(layer, asset.params || [], values, asset.attributes || []), binding: null});
        }
        // 叠放顺序跟资源里的顺序一致：Map 按插入顺序，重排一次
        const order = new Map(asset.emitters.map((e, i) => [e.id, i]));
        c.emitters = new Map([...c.emitters].sort((a, b) => (order.get(a[0]) ?? 0) - (order.get(b[0]) ?? 0)));
        /*
         * 换了资源：直接算到第 0.8 秒（和资源库缩略图同一刻）再接着放。从 0 开始放的话，
         * 刚打开的那一下画面是空的；窗口没焦点、停着不播时就一直是空的。
         */
        if (!same) {
            this.seek(asset.thumbTime ?? THUMB_TIME);
        }
        this.draw();
    }

    /** 同 setAsset，给的是效果文档（effect-doc.js 的形状）。 */
    setEffect (doc, options) {
        this.setAsset(effectToAsset(doc, doc?.id || 'preview'), options);
    }

    /**
     * 让发射器自己走：'circle' 绕一个半径 60 的圈、2 秒一圈；'none' 回到原位不动。
     * 拖尾、按距离发这类「不动就不出」的效果，不走就什么都看不见。
     */
    setMotion (mode) {
        this.motion = mode === 'circle' ? 'circle' : 'none';
        if (this.motion === 'none') {
            this.placeLayers(0, 0);
        }
    }

    /** 每一层挪到「原来的位置 + (dx, dy)」。 */
    placeLayers (dx, dy) {
        for (const layer of this.asset?.emitters || []) {
            if (this.controller.emitters.has(layer.id)) {
                this.controller.setPosition(layer.id, layer.x + dx, layer.y + dy, layer.angle);
            }
        }
    }

    /** 编辑器「参数」抽屉里试的参数值（不进资源）：同一个资源原地重编。 */
    setParams (values) {
        this.params = values && typeof values === 'object' ? {...values} : null;
        if (this.asset) {
            this.setAsset(this.asset);
        }
    }

    setHidden (ids) {
        this.hidden = new Set(ids || []);
        this.draw();
    }

    restart () {
        const c = this.controller;
        c.restart();
        // 舞台上预热分几帧补算、补完之前不画；预览直接一次补完，跳到哪一刻都和舞台同一个样子
        c.processPrewarm({maxSteps: 1e6, maxMs: 1e9});
        this.time = 0;
        this.lastNow = null;
    }

    /**
     * 背景：深 / 浅 / 棋盘 / 舞台（给一张舞台的图）。null 是透明（缩略图用自己的清屏色）。
     * image 是舞台此刻的样子（和作品舞台一样大）。
     */
    setBackdrop (kind, image = null) {
        const gl = this.gl;
        this.backdrop = BACKDROPS[kind] ? kind : null;
        if (image) {
            if (!this.backdropTexture) {
                this.backdropTexture = gl.createTexture();
            }
            gl.bindTexture(gl.TEXTURE_2D, this.backdropTexture);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            this.backdropSize = this.runtime.renderer._nativeSize;
        }
        this.draw();
    }

    drawBackdrop () {
        const b = BACKDROPS[this.backdrop];
        if (!b) {
            return;
        }
        const gl = this.gl, u = this.backdropUniforms;
        const rgba = c => [c[0] / 255, c[1] / 255, c[2] / 255, c[3] ?? 1];
        gl.useProgram(this.backdropProgram);
        gl.disable(gl.BLEND);
        gl.bindVertexArray(this.backdropVao);
        gl.uniform1i(u.mode, b.mode === 2 && !this.backdropTexture ? 0 : b.mode);
        gl.uniform4fv(u.base, rgba(b.base));
        gl.uniform4fv(u.line, b.line ? [b.line[0] / 255, b.line[1] / 255, b.line[2] / 255, b.line[3]] : [0, 0, 0, 0]);
        gl.uniform4fv(u.alt, rgba(b.alt || b.base));
        const dpr = this.canvas.width / (this.cssWidth || this.canvas.width);
        gl.uniform4f(u.view, this.cssWidth || this.canvas.width, this.cssHeight || this.canvas.height, this.zoom, dpr);
        gl.uniform2f(u.center, this.center.x, this.center.y);
        gl.uniform2f(u.stage, this.backdropSize[0], this.backdropSize[1]);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.backdropTexture || this.white);
        gl.bindSampler(0, this.sampler);
        gl.uniform1i(u.image, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        gl.bindVertexArray(null);
    }

    /** 从头算到第 t 秒（暂停时拖播放头、缩略图取静帧用）。 */
    seek (t) {
        this.restart();
        this.advance(Math.max(0, t));
        this.draw();
    }

    advance (seconds) {
        const c = this.controller;
        let left = seconds;
        const start = performance.now();
        while (left > 1e-6) {
            // 发射器在走的时候步子切小：一步跨太远，拖尾会断
            const dt = Math.min(this.motion === 'circle' ? 1 / 60 : MAX_STEP, left);
            if (this.motion === 'circle') {
                const a = (this.time + dt) * Math.PI;
                this.placeLayers(Math.cos(a) * 60, Math.sin(a) * 60);
            }
            c.advance(dt);
            this.time += dt;
            left -= dt;
        }
        this.stats.simMs = performance.now() - start;
    }

    /** 播放中每帧调一次。now 是 performance.now()。 */
    frame (now) {
        if (this.lastNow === null) {
            this.lastNow = now;
        }
        const dt = Math.min(MAX_STEP, Math.max(0, (now - this.lastNow) / 1000));
        this.lastNow = now;
        if (this.playing && dt > 0) {
            this.advance(dt * this.speed);
        }
        this.draw();
    }

    pause () {
        this.playing = false;
        this.lastNow = null;
    }

    play () {
        this.playing = true;
        this.lastNow = null;
    }

    resize (width, height, dpr = 1) {
        const w = Math.max(1, Math.round(width * dpr)), h = Math.max(1, Math.round(height * dpr));
        if (this.canvas.width !== w || this.canvas.height !== h) {
            this.canvas.width = w;
            this.canvas.height = h;
        }
        this.cssWidth = width;
        this.cssHeight = height;
        this.draw();
    }

    /** 画面范围：以 (x, y) 为中心，1 个舞台单位 = zoom 个 CSS 像素。 */
    view (zoom, x = 0, y = 0) {
        this.zoom = zoom;
        this.center = {x, y};
        this.draw();
    }

    entryFor (e) {
        let entry = this.entries.get(e.config.id);
        if (!entry || entry.simulation !== e) {
            if (entry) {
                this.dropEntry(e.config.id);
            }
            entry = {simulation: e, data: new Float32Array(0), sort: null, revision: -1, count: 0, vao: null, buffer: null, capacity: 0};
            this.entries.set(e.config.id, entry);
        }
        return entry;
    }

    dropEntry (id) {
        const entry = this.entries.get(id);
        if (!entry) {
            return;
        }
        if (entry.buffer) {
            this.gl.deleteBuffer(entry.buffer);
        }
        if (entry.extraBuffer) {
            this.gl.deleteBuffer(entry.extraBuffer);
        }
        if (entry.vao) {
            this.gl.deleteVertexArray(entry.vao);
        }
        this.entries.delete(id);
    }

    /** 贴图：内置火苗图集、Data URL / 网址直接加载；造型和作品文件按作品的 runtime 解析成网址。 */
    textureOf (appearance) {
        const source = builtinFire(appearance) ? fireAtlasURL() : appearance.source;
        if (!source) {
            return null;
        }
        let entry = this.textures.get(source);
        if (entry) {
            return entry.ready ? entry : null;
        }
        entry = {texture: null, width: 1, height: 1, ready: false, error: ''};
        this.textures.set(source, entry);
        let url = source, revoke = false;
        if (!/^(data:image\/|https?:|blob:)/i.test(source)) {
            try {
                const d = this.hostRuntime?.renderer ? getImageResources(this.hostRuntime).describe(source, null) : null;
                if (!d) {
                    throw new Error('找不到图片');
                }
                url = d.url();
                revoke = Boolean(d.revoke);
            } catch (error) {
                entry.error = error.message;
                return null;
            }
        }
        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.onload = () => {
            if (this.disposed) {
                return;
            }
            const gl = this.gl;
            entry.texture = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, entry.texture);
            /*
             * 预乘上传：着色器按舞台的贴图（位图皮肤，预乘过的）写的，取样后 tex.rgb / tex.a 还原颜色。
             * 以前这里不预乘，半透明的地方被 alpha 一除全过曝成白色 —— 火苗和烟在预览里是一团白，
             * 和舞台上对不上。
             */
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            entry.width = image.naturalWidth || 1;
            entry.height = image.naturalHeight || 1;
            entry.ready = true;
            if (revoke) {
                URL.revokeObjectURL(url);
            }
            this.draw();
            this.onTexture?.();
        };
        image.onerror = () => {
            entry.error = '图片加载失败';
        };
        image.src = url;
        return null;
    }

    draw () {
        if (this.disposed) {
            return;
        }
        const gl = this.gl, u = this.uniforms, c = this.controller;
        const t0 = performance.now();
        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        gl.clearColor(...this.background);
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.drawBackdrop();
        const width = this.cssWidth || this.canvas.width, height = this.cssHeight || this.canvas.height;
        const projection = ortho(width, height, this.zoom, this.center.x, this.center.y);
        gl.enable(gl.BLEND);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.CULL_FACE);
        gl.blendEquation(gl.FUNC_ADD);
        const common = u => {
            gl.uniformMatrix4fv(u.projection, false, projection);
            gl.uniform1i(u.regionMode, 0);
            gl.uniform1i(u.regionTexture, 2);
            gl.uniformMatrix3fv(u.regionMatrix, false, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
            gl.uniform1i(u.texture, 0);
            gl.uniform1i(u.normal, 1);
            gl.uniform1i(u.hasNormal, 0);
            gl.uniform1i(u.pass, 0);
            gl.uniform4fv(u.material, [0, 0, 0, 1]);
            gl.uniformMatrix2fv(u.normalBasis, false, [1, 0, 0, 1]);
        };
        gl.useProgram(this.program);
        gl.uniformMatrix4fv(u.projection, false, projection);
        gl.uniform1i(u.regionMode, 0);
        gl.uniform1i(u.regionTexture, 2);
        gl.uniformMatrix3fv(u.regionMatrix, false, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
        gl.uniform1i(u.texture, 0);
        gl.uniform1i(u.normal, 1);
        gl.uniform1i(u.hasNormal, 0);
        gl.uniform1i(u.pass, 0);
        gl.uniform4fv(u.material, [0, 0, 0, 1]);
        gl.uniformMatrix2fv(u.normalBasis, false, [1, 0, 0, 1]);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.white);
        gl.bindSampler(1, this.sampler);
        let total = 0;
        for (const e of c.emitters.values()) {
            total += e.pool.count;
            if (this.hidden.has(e.config.id) || e.hidden) {
                continue;
            }
            const entry = this.entryFor(e);
            prepareInstances(entry);
            if (!entry.count) {
                continue;
            }
            const cfg = e.config;
            if (!entry.vao) {
                entry.vao = gl.createVertexArray();
                entry.buffer = gl.createBuffer();
                gl.bindVertexArray(entry.vao);
                gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
                gl.enableVertexAttribArray(0);
                gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
                gl.bindBuffer(gl.ARRAY_BUFFER, entry.buffer);
                for (let i = 1; i <= 4; i++) {
                    gl.enableVertexAttribArray(i);
                    gl.vertexAttribPointer(i, 4, gl.FLOAT, false, STRIDE * 4, (i - 1) * 16);
                    gl.vertexAttribDivisor(i, 1);
                }
            } else {
                gl.bindVertexArray(entry.vao);
            }
            gl.bindBuffer(gl.ARRAY_BUFFER, entry.buffer);
            if (entry.needsUpload) {
                const floats = entry.count * STRIDE;
                if (entry.capacity < floats * 4) {
                    entry.capacity = Math.max(floats * 4, Math.ceil(entry.capacity * 1.5));
                    gl.bufferData(gl.ARRAY_BUFFER, entry.capacity, gl.DYNAMIC_DRAW);
                }
                gl.bufferSubData(gl.ARRAY_BUFFER, 0, entry.data.subarray(0, floats));
                entry.needsUpload = false;
                entry.uploads = (entry.uploads || 0) + 1;
            }
            bindShaderExtra(gl, entry, entry.shaderActive ? entry.extra : null, entry.count, entry.uploads);
            // 外观着色器：编得过就换成它画（编不过、被隔离的照默认外观画，错误留给编辑器看）
            const code = lookCodeOf(cfg.appearance);
            let look = null;
            entry.shaderError = null;
            if (code && shaderQuarantined(code)) {
                entry.shaderError = [{line: 1, message: '上次用这段着色器时显卡出了问题，已停用'}];
            } else if (code) {
                const r = compileLookProgram(gl, code, this.lookCache);
                entry.shaderError = r.error || null;
                if (r.program) {
                    look = lookUniforms(gl, r.program, this.lookUniformCache, UNIFORM_NAMES);
                    gl.useProgram(r.program);
                    common(look);
                    gl.activeTexture(gl.TEXTURE1);
                    gl.bindTexture(gl.TEXTURE_2D, this.white);
                }
            }
            const programU = look || u;
            const appearance = atlasOf(e, cfg.appearance);
            const tex = this.textureOf(e.sheet && !builtinFire(cfg.appearance) ? {...cfg.appearance, source: e.sheet.url} : cfg.appearance);
            gl.uniform1f(programU.frameBlend, cfg.appearance.frameBlend && !builtinFire(cfg.appearance) ? 1 : 0);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, tex?.texture || this.white);
            gl.bindSampler(0, this.sampler);
            gl.uniform1i(programU.hasTexture, tex ? 1 : 0);
            gl.uniform2f(programU.texel, 1 / (tex?.width || 1), 1 / (tex?.height || 1));
            gl.uniform2f(programU.normalTexel, 1, 1);
            gl.uniform2f(programU.atlas, appearance.columns, appearance.rows);
            gl.uniform1i(programU.primitive, PRIMITIVES[cfg.appearance.primitive]);
            gl.uniform1f(programU.glow, cfg.lighting.glow);
            gl.uniform1f(programU.normalStrength, cfg.appearance.normalStrength);
            gl.uniform1f(programU.flipY, cfg.appearance.flipY ? 1 : 0);
            gl.uniform1f(programU.expand, 1);
            gl.uniform1f(programU.gain, 1);
            gl.uniform1f(programU.emissive, 1);
            applyBlend(gl, cfg.appearance.blend);
            const scene = look && cfg.appearance.blend === 'distort' ? (this.sceneCopy || (this.sceneCopy = new SceneCopy(gl))).capture() : null;
            if (look) {
                setLookUniforms(gl, look, {time: e.time, config: cfg, resolution: [this.canvas.width, this.canvas.height], scene});
            }
            gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, entry.count);
            scene?.restore();
            if (look) {
                gl.useProgram(this.program);
            }
            // 和舞台上「光照关着」时一样：有辉光的再放大 2.4 倍叠一圈（写了外观着色器的不叠）
            if (cfg.lighting.glow > 0 && !look) {
                gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
                gl.uniform1i(programU.primitive, 0);
                gl.uniform1f(programU.expand, 2.4);
                gl.uniform1f(programU.gain, Math.min(cfg.lighting.glow * 0.18, 0.5) * (builtinFire(cfg.appearance) ? 0.12 : 1));
                gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, entry.count);
            }
        }
        gl.bindVertexArray(null);
        const maximum = c.state.maximum;
        this.stats.count = total;
        // 哪个上限卡住了（界面按它说人话）：global = 全局粒子上限，emitter = 某个发射器自己的上限
        const full = [...c.emitters.values()].find(e => e.pool.count >= e.config.maximum);
        this.stats.capped = total >= maximum ? 'global' : (full ? 'emitter' : '');
        this.stats.cappedEmitter = full ? full.config.id : '';
        this.stats.drawMs = performance.now() - t0;
    }

    /** 当前画面存成 PNG（资源库缩略图）。 */
    toDataURL () {
        return this.canvas.toDataURL('image/png');
    }

    dispose () {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        const gl = this.gl;
        for (const id of [...this.entries.keys()]) {
            this.dropEntry(id);
        }
        for (const t of this.textures.values()) {
            if (t.texture) {
                gl.deleteTexture(t.texture);
            }
        }
        gl.deleteProgram(this.program);
        for (const r of this.lookCache.values()) {
            if (r.program) {
                gl.deleteProgram(r.program);
            }
        }
        this.sceneCopy?.dispose();
        gl.deleteProgram(this.backdropProgram);
        gl.deleteVertexArray(this.backdropVao);
        if (this.backdropTexture) {
            gl.deleteTexture(this.backdropTexture);
        }
        gl.deleteBuffer(this.quad);
        gl.deleteTexture(this.white);
        gl.deleteSampler(this.sampler);
        this.controller.dispose();
        gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
}

/*
 * 资源库缩略图：共用一块离屏画布，按 (资源 id, rev) 缓存。
 *
 * 浏览器同时能开的 WebGL 上下文有限（十几个），一个缩略图开一个会把舞台的挤掉；所以只开一块，
 * 画完一张存成 PNG 再画下一张。
 */
let thumbPreview = null;
let thumbQueue = Promise.resolve();
const thumbCache = new Map();
export const THUMB_TIME = 0.8;

/** 这个资源要的贴图都加载完（或失败）了没有。 */
const texturesSettled = (p) => p.asset.emitters.every(e => {
    const source = builtinFire(e.appearance) ? fireAtlasURL() : e.appearance.source;
    const t = source && p.textures.get(source);
    return !source || (t && (t.ready || t.error));
});

/** 慢快门叠几帧、每帧隔多久（秒）。 */
const EXPOSURE_FRAMES = 8;
const EXPOSURE_STEP = 0.06;

/**
 * 把预览此刻的画面拍成缩略图。
 *
 * 稀的效果（火花、雨、尘埃、萤火虫）一帧只有几个点，缩到小图上几乎是黑的，认不出是什么。
 * 像慢快门那样把后面半秒里的几帧叠起来（每个像素取最亮的那一帧）：点连成线、成片；本来就密的（火、烟、雾）
 * 叠完和一帧差不多。只放一次的效果不叠——叠了就看不出它是「炸开的那一下」。
 * 叠完还是很暗的（半透明的尘埃、雾）整体提亮一点：只放大比底色亮出来的那一截，底色不动。
 * @param {ParticlePreview} p 已经 seek 到要拍的那一刻的预览
 * @param {boolean} oneShot 只放一次的效果
 * @returns {string} PNG 的 Data URL
 */
const exposeThumbnail = (p, oneShot) => {
    try {
        const sheet = document.createElement('canvas');
        sheet.width = p.canvas.width;
        sheet.height = p.canvas.height;
        const g = sheet.getContext('2d', {willReadFrequently: true});
        g.drawImage(p.canvas, 0, 0);
        if (!oneShot) {
            g.globalCompositeOperation = 'lighten';
            for (let i = 0; i < EXPOSURE_FRAMES; i++) {
                p.advance(EXPOSURE_STEP);
                p.draw();
                g.drawImage(p.canvas, 0, 0);
            }
            g.globalCompositeOperation = 'source-over';
        }
        const image = g.getImageData(0, 0, sheet.width, sheet.height);
        const px = image.data;
        const bg = [Math.round(p.background[0] * 255), Math.round(p.background[1] * 255), Math.round(p.background[2] * 255)];
        // 最亮的地方比底色亮出多少（跳着采样就够）
        let peak = 0;
        for (let i = 0; i < px.length; i += 16) {
            const over = Math.max(px[i] - bg[0], px[i + 1] - bg[1], px[i + 2] - bg[2]);
            if (over > peak) {
                peak = over;
            }
        }
        // 够亮了（比底色亮出 150 以上）就不动；一点东西都没有（peak 很小）也不动，别把噪点放大
        if (peak >= 4 && peak < 150) {
            const gain = Math.min(8, 170 / peak);
            for (let i = 0; i < px.length; i += 4) {
                for (let k = 0; k < 3; k++) {
                    const over = px[i + k] - bg[k];
                    if (over > 0) {
                        px[i + k] = Math.min(255, bg[k] + (over * gain));
                    }
                }
            }
            g.putImageData(image, 0, 0);
        }
        return sheet.toDataURL('image/png');
    } catch (error) {
        // 叠不成（拿不到 2D 画布之类）就退回一帧，别让缩略图整个没了
        return p.toDataURL();
    }
};

/** 资源在第 0.8 秒的样子，PNG 的 Data URL。同一个 (id, rev) 只画一次。 */
export function renderThumbnail (asset, {size = 96, hostRuntime = null} = {}) {
    const key = `${asset.id}:${asset.rev}:${asset.builtin ? 1 : 0}:${size}`;
    if (thumbCache.has(key)) {
        return thumbCache.get(key);
    }
    const job = thumbQueue.then(async () => {
        if (!thumbPreview) {
            thumbPreview = new ParticlePreview(document.createElement('canvas'), {hostRuntime});
        }
        const p = thumbPreview;
        /*
         * 铺不透明的深底再画：叠加混合的粒子 rgb 比 alpha 大，透明底导出 PNG 时要反预乘，
         * 一除就截成白色（火焰成了一团白）。资源库里粒子本来就画在这个颜色上。
         */
        p.background = [21 / 255, 24 / 255, 31 / 255, 1];
        p.hostRuntime = hostRuntime || p.hostRuntime;
        p.resize(size, size, 1);
        p.setAsset(asset, {restart: true});
        // 贴图是异步加载的；先让每个来源都开始加载，最多等 2 秒
        for (const e of p.asset.emitters) {
            p.textureOf(e.appearance);
        }
        for (let waited = 0; !texturesSettled(p) && waited < 2000; waited += 50) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        // 画面范围按资源的发射范围估：大的（雨、雾，几百宽）缩小看
        /*
         * 只放一次的效果（每层都不持续发射，只靠爆发）：第 0.8 秒早散了，缩略图是空的。
         * 拍最短寿命的 35% 那一刻（刚炸开、还没散）。
         */
        const configs = [...p.controller.emitters.values()].map(e => e.config);
        const oneShot = configs.length && configs.every(c => !(c.rate > 0) && !(c.bursts?.length) && !(c.spawnDistance > 0)) &&
            configs.some(c => c.burst > 0);
        /*
         * 不动就不出的效果（每层都不按速率、不爆发，只按距离发或者画拖尾）：发射器不走，缩略图是黑的。
         * 让它绕半圈再拍。
         */
        const movingOnly = configs.length > 0 && configs.every(c => !(c.rate > 0) && !(c.burst > 0) && !(c.bursts?.length)) &&
            configs.some(c => c.spawnDistance > 0 || c.trail.mode === 'particles' || c.trail.mode === 'ribbon');
        p.setMotion(movingOnly ? 'circle' : 'none');
        const time = asset.thumbTime ?? (movingOnly ? 1 : oneShot ? Math.max(0.06, Math.min(...configs.filter(c => c.burst > 0).map(c => c.life[1])) * 0.35) : THUMB_TIME);
        const shapeReach = e => {
            const sh = e.shape;
            if (sh.type === 'point') {
                return 0;
            }
            if (sh.type === 'path') {
                return Math.max(0, ...(sh.points || []).map(([x, y]) => Math.hypot(x, y)));
            }
            return Math.max(sh.width, sh.height) / 2;
        };
        const reach = Math.max(...p.asset.emitters.map(e => Math.max(
            Math.abs(e.x) + shapeReach(e),
            Math.abs(e.y) + Math.abs(e.speed[1]) * Math.min(e.life[1], time) * 0.8,
            e.size[1]
        )), 30);
        const root = p.asset.emitters.find(e => e.id === p.asset.rootId) || p.asset.emitters[0];
        /*
         * 满屏的（雨、雪、雾，几百像素宽）整个缩进来粒子就只剩几个点：只截中间一块（最多 170），
         * 中心挪到粒子飞了一半的地方（雨从上面往下落，截发射口那一条什么都看不见）。
         */
        const dir = root.direction * Math.PI / 180, half = (root.speed[0] + root.speed[1]) / 4 * Math.min(root.life[1], time);
        const crop = reach > 170;
        if (movingOnly) {
            // 把那个圈装进来
            p.view(Math.min(2, size / (2.2 * 80)), root.x, root.y);
        } else {
            p.view(Math.min(2, size / (2.2 * Math.min(reach, 170))),
                root.x + (crop ? Math.sin(dir) * half : 0), root.y + (crop ? Math.cos(dir) * half : 0));
        }
        p.seek(time);
        const url = exposeThumbnail(p, oneShot);
        p.setMotion('none');
        return url;
    });
    thumbQueue = job.catch(() => null);
    thumbCache.set(key, job);
    if (thumbCache.size > 400) {
        thumbCache.delete(thumbCache.keys().next().value);
    }
    return job;
}

/**
 * 一层的小图标：这一层的一颗粒子放大了画（样子 + 颜色渐变三分之一处的颜色），粒子编辑器左边的层用。
 * layer 是效果文档里的一层；effect 是它所在的效果（要它的参数表和粒子变量，可省）。→ Promise<dataURL>
 */
const iconCache = new Map();
export function renderLayerIcon (layer, {size = 32, hostRuntime = null, effect = null} = {}) {
    const key = `${size}:${JSON.stringify([layer?.appearance, layer?.curves?.color, layer?.size, layer?.trail?.mode])}`;
    if (iconCache.has(key)) {
        return iconCache.get(key);
    }
    const asset = effectToAsset({v: 2, id: 'icon', name: 'icon', main: layer?.id || 'main', params: effect?.params || [], vars: effect?.vars || [],
        layers: [{...layer, id: layer?.id || 'main'}]}, 'icon');
    const source = asset.emitters[0];
    const at = 1 / 3;
    const stops = source.curves.color;
    let colour = stops[0][1];
    for (const [t, c] of stops) {
        if (t <= at) {
            colour = c;
        }
    }
    const big = (source.size[0] + source.size[1]) / 2 * Math.max(0.05, sampleCurve(source.curves.size, at));
    // 只留「长什么样」：一颗、不动、不变，正中间
    const one = {
        ...source, id: 'main', x: 0, y: 0, angle: 0, rate: 0, burst: 1, burstEven: false, bursts: [], spawnDistance: 0, eventOnly: false,
        duration: 0, loop: false, prewarm: 0, life: [30, 30], speed: [0, 0], spread: 0, size: [big, big], rotation: [0, 0], spin: [0, 0],
        shape: {...source.shape, type: 'point'}, environment: {recycle: false},
        motion: {gravityX: 0, gravityY: 0, windX: 0, windY: 0, drag: 0, noise: 0}, forces: [], setters: [], events: [], modulate: [],
        collision: {enabled: false}, physics: {enabled: false}, transition: {enabled: false}, trail: {mode: 'none'},
        script: {enabled: false, moduleId: ''},
        curves: {size: [[0, 1], [1, 1]], alpha: [[0, 1], [1, 1]], speed: [[0, 1], [1, 1]], rotation: [[0, 0], [1, 0]], color: [[0, colour], [1, colour]]}
    };
    delete one.stack;
    const job = thumbQueue.then(async () => {
        if (!thumbPreview) {
            thumbPreview = new ParticlePreview(document.createElement('canvas'), {hostRuntime});
        }
        const p = thumbPreview;
        p.background = [21 / 255, 24 / 255, 31 / 255, 1];
        p.hostRuntime = hostRuntime || p.hostRuntime;
        p.resize(size, size, 1);
        p.setMotion('none');
        p.setAsset({id: `icon-${iconCache.size}`, name: 'icon', rootId: 'main', emitters: [one], attributes: asset.attributes, params: asset.params}, {restart: true});
        for (const e of p.asset.emitters) {
            p.textureOf(e.appearance);
        }
        for (let waited = 0; !texturesSettled(p) && waited < 1500; waited += 50) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        p.view(size / (1.5 * Math.max(big, 1)), 0, 0);
        p.seek(0.05);
        return p.toDataURL();
    });
    thumbQueue = job.catch(() => null);
    iconCache.set(key, job);
    if (iconCache.size > 300) {
        iconCache.delete(iconCache.keys().next().value);
    }
    return job;
}
