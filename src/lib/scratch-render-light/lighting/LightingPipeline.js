const twgl = require('twgl.js');

const PenSkin = require('../PenSkin');
const TextBubbleSkin = require('../TextBubbleSkin');
const shaders = require('./shaders');
const Shadows = require('./Shadows');

/**
 * 2D lighting, drawn as part of the scene rather than on top of it.
 *
 * A frame with lighting on goes like this (see RenderWebGL.draw):
 *
 *   1. Light pass. Every light is added into a small float buffer (half the canvas by default):
 *      the light arriving at each pixel (with and without shadows), the direction it arrives
 *      from, and the glow it leaves in the air. Lights without anything to cast a shadow are one
 *      instanced draw; each shadow-casting light first draws its soft-shadow mask from the
 *      occluder polygons (Shadows.js), then itself through that mask. The sun or moon gets one
 *      full-screen mask of its own.
 *   2. Scene pass. Sprites are drawn as usual, but into a float target and with the `lit` shader
 *      effect: each sprite multiplies its own colour by the light under it, shades its edges
 *      from that direction (a relief taken from its own alpha), and may add its own emission.
 *      Because this happens per sprite, a sprite that should not be lit simply is not: the old
 *      "multiply the finished frame" approach could never tell sprites apart.
 *   3. Bloom from everything brighter than white, then one composite pass that adds the glow of
 *      the air, exposes, tone maps and grades into the renderer's ordinary 8-bit framebuffer.
 *      The post effects and the presentation pass carry on from there unchanged.
 *
 * With lighting off, none of this runs and the renderer draws exactly as before.
 *
 * Positions are in stage coordinates and go through the renderer's projection at draw time, so
 * the camera extension's pan and zoom move lights along with everything else.
 *
 * Views. What the light lands on depends on how the game is drawn (scene `view`):
 *
 *   side     a platformer: the picture is the back wall, a light's height is how far in front of it
 *            the light hangs, objects stand some depth in front of the wall.
 *   top      straight down: the picture is the ground, heights are heights.
 *   oblique  the three-quarter view of most RPGs: the ground seen from above, while everything
 *            standing on it is drawn upright. A light drawn at a lantern shines from that height
 *            above its foot, straight below it on screen; upright sprites take the light, and the
 *            shadows, of the ground they stand on, and lay their own shadows on it.
 *
 * Sprites can carry a normal map per costume (setNormalMap): it replaces the relief the shader
 * otherwise infers from the costume's own outline and shading.
 */

const MAX_LIGHTS = 512;
// Lights other extensions add (setExtraLights), all of them together; they come after the scene's own.
const MAX_EXTRA_LIGHTS = 256;
// Shadows cost a mask pass per light; past this many, the rest are drawn without.
const MAX_SHADOWED_LIGHTS = 64;
const NO_PARAMS = new Float32Array(4);
// How far light gets into a wall on the side facing it, in stage units: the lit rim of the ground.
const WALL_PENETRATION = 14;
const FLOATS_PER_LIGHT = 16;
const BLOOM_LEVELS = 6;

const DEFAULT_SCENE = Object.freeze({
    ambient: [1, 1, 1],
    sky: [0, 0, 0],
    exposure: 1,
    bloom: 0.6,
    bloomThreshold: 1,
    bloomKnee: 0.4,
    haze: 0,
    hazeTint: [1, 1, 1],
    vignette: 0,
    vignetteTint: [0, 0, 0],
    saturation: 1,
    contrast: 1,
    warmth: 0,
    tonemap: 'keep',
    relief: 1,
    bevel: 5,
    specular: 0.35,
    resolution: 0.5,
    view: 'side'
});

const VIEWS = ['side', 'top', 'oblique'];
// How far behind its lowest line an upright sprite takes the light of its ground, in stage units:
// inside the patch it stands on (Shadows.js), which its own shadows leave alone.
const UPRIGHT_LIFT = 2;

const DEFAULT_DRAWABLE = Object.freeze({
    receive: 1, relief: 1, emission: 0, local: 1, shadow: 'pixel', back: true, upright: false, normal: 1, flipY: false
});
// How a sprite takes shadows: not at all, per pixel, or one value for the whole sprite.
const SHADOW_MODES = {none: 0, pixel: 1, whole: 2};

const finite = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const rgb = (value, fallback) => {
    if (Array.isArray(value) && value.length >= 3) {
        return [finite(value[0], 0), finite(value[1], 0), finite(value[2], 0)];
    }
    return fallback.slice();
};

class LightingPipeline {
    /**
     * @param {RenderWebGL} renderer The renderer this pipeline draws for.
     */
    constructor (renderer) {
        this._renderer = renderer;
        this._gl = renderer._gl;
        const gl = this._gl;
        const webgl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
        /**
         * Whether this browser can run the pipeline at all: WebGL 2 for the passes, and float
         * render targets for light brighter than white.
         * @type {boolean}
         */
        this.supported = Boolean(webgl2 && gl.getExtension('EXT_color_buffer_float'));
        this.enabled = false;
        this.error = '';

        this._scene = {...DEFAULT_SCENE};
        this._lights = [];
        /** Lights added by other extensions (particles...), by their key. */
        this._extraLights = new Map();
        // 挡光体：光照扩展每步整表给一份（setOccluders），别的来源（瓦片地图）各按自己的键另给
        // （setExtraOccluders），合在一起交给 Shadows。
        this._baseOccluders = [];
        this._extraOccluders = new Map();
        this._lightData = new Float32Array(MAX_LIGHTS * FLOATS_PER_LIGHT);
        this._lightCount = 0;

        this._programs = null;
        this._targets = null;
        this._vao = null;
        this._instanceBuffer = null;
        this._contextId = 0;

        /** Shared by every lit sprite this frame; the per-sprite part is added on top. */
        this._spriteUniforms = {
            u_litLight: null,
            u_litDir: null,
            u_litViewport: new Float32Array(2),
            u_litAmbient: new Float32Array(3),
            u_litSky: new Float32Array(3),
            u_litSun: new Float32Array(3),
            u_litSunDir: new Float32Array([0, 0, 1]),
            u_litSpecular: 0,
            u_litParams: new Float32Array(4),
            u_litLocal: 1,
            u_litShadowed: null,
            u_litSunMask: null,
            u_litSunShadow: 0,
            u_litShadow: 1,
            u_litBack: 1,
            u_litCenter: new Float32Array(2),
            u_litUpright: 0,
            u_litLift: 0,
            u_litUp: new Float32Array([0, 1, 0]),
            u_litNormal: null,
            u_litNormalOn: 0,
            u_litNormalFlip: 1
        };
        /** Normal maps by skin id: {texture, width, height}. */
        this._normals = new Map();
        this._flatNormal = null;
        this._shadows = new Shadows(gl);
        this._lightMeta = [];
        this._sunShadow = {on: false, dx: 0, dy: 1, half: 0.03, elevation: 0.6};
        this._unit = 1;
        this._projection = null;
        this._sun = new Float32Array(3);
        this._sunDir = new Float32Array([0, 0, 1]);
        this._defaultParams = new Float32Array(4);
        this._pixelsPerUnit = 1;

        this.stats = {lights: 0, drawn: 0, shadowed: 0, occluders: 0, edges: 0, frames: 0, ms: 0};
    }

    /** Whether the next frame is drawn through the pipeline. */
    get active () {
        return this.enabled && this.supported && !this.error;
    }

    /**
     * Turn lighting on or off.
     * @param {boolean} enabled On or off.
     */
    setEnabled (enabled) {
        enabled = Boolean(enabled);
        if (enabled === this.enabled) return;
        this.enabled = enabled;
        if (!enabled) this._release();
        this._touch();
    }

    /**
     * Set the look of the whole scene. Anything left out keeps its current value.
     * @param {object} patch Scene settings; see DEFAULT_SCENE for the fields.
     */
    setScene (patch) {
        const s = {...this._scene, ...(patch || {})};
        this._scene = {
            ambient: rgb(s.ambient, DEFAULT_SCENE.ambient),
            sky: rgb(s.sky, DEFAULT_SCENE.sky),
            exposure: clamp(finite(s.exposure, 1), 0, 16),
            bloom: clamp(finite(s.bloom, 0.6), 0, 8),
            bloomThreshold: clamp(finite(s.bloomThreshold, 1), 0, 16),
            bloomKnee: clamp(finite(s.bloomKnee, 0.4), 0.01, 4),
            haze: clamp(finite(s.haze, 0), 0, 8),
            hazeTint: rgb(s.hazeTint, DEFAULT_SCENE.hazeTint),
            vignette: clamp(finite(s.vignette, 0), 0, 1),
            vignetteTint: rgb(s.vignetteTint, DEFAULT_SCENE.vignetteTint),
            saturation: clamp(finite(s.saturation, 1), 0, 4),
            contrast: clamp(finite(s.contrast, 1), 0, 4),
            warmth: clamp(finite(s.warmth, 0), -1, 1),
            tonemap: s.tonemap === 'film' ? 'film' : 'keep',
            relief: clamp(finite(s.relief, 1), 0, 4),
            bevel: clamp(finite(s.bevel, 5), 0, 64),
            specular: clamp(finite(s.specular, 0.35), 0, 4),
            resolution: [0.25, 0.5, 1].includes(Number(s.resolution)) ? Number(s.resolution) : 0.5,
            view: VIEWS.includes(s.view) ? s.view : 'side'
        };
        this._touch();
    }

    /** @returns {object} A copy of the current scene settings. */
    getScene () {
        return JSON.parse(JSON.stringify(this._scene));
    }

    /**
     * Replace the list of lights.
     *
     * Each light: `{type: 'point' | 'spot' | 'sun', x, y, color: [r, g, b] (0-1), intensity,
     * radius, falloff, height, direction, angle, softness, halo, elevation}`. Directions are in
     * Scratch degrees (0 up, 90 right); for a sun, `direction` is where the light comes from.
     * @param {Array<object>} lights The lights, in stage coordinates.
     */
    setLights (lights) {
        this._lights = Array.isArray(lights) ? lights.slice(0, MAX_LIGHTS) : [];
        this._countLights();
        this._touch();
    }

    /**
     * Lights another extension adds on top of the scene's own (a particle fire lighting the walls
     * around it). Same fields as setLights, points and spots only; each key keeps its own list, so
     * two extensions never overwrite each other or the scene. Put `shadows: false` on anything
     * numerous: shadowed lights cost a pass each and share a budget of 64 with the scene.
     * @param {string} key Who these lights belong to.
     * @param {?Array<object>} lights The lights, in stage coordinates; null or [] takes them away.
     */
    setExtraLights (key, lights) {
        const list = Array.isArray(lights) ? lights.filter(l => l && l.type !== 'sun').slice(0, MAX_EXTRA_LIGHTS) : [];
        if (list.length) {
            this._extraLights.set(key, list);
        } else if (!this._extraLights.delete(key)) {
            return;
        }
        this._countLights();
        this._touch();
    }

    _countLights () {
        let extra = 0;
        for (const list of this._extraLights.values()) extra += list.length;
        this.stats.lights = this._lights.length + Math.min(extra, MAX_EXTRA_LIGHTS);
    }

    /** The scene's lights, then the ones other extensions added, up to the budget. */
    * _eachLight () {
        yield* this._lights;
        let extra = 0;
        for (const list of this._extraLights.values()) {
            for (const light of list) {
                if (extra++ >= MAX_EXTRA_LIGHTS) return;
                yield light;
            }
        }
    }

    /**
     * Replace the shadow-casting polygons.
     * @param {Array<object>} list Closed polygons as flat [x, y, ...] in stage coordinates:
     *   `{owner, points, kind: 'wall' | 'object', z0, z1, upright}` (see Shadows.setOccluders). A
     *   light whose `owner` matches a polygon's is not shadowed by it.
     */
    setOccluders (list) {
        this._baseOccluders = Array.isArray(list) ? list : [];
        this._applyOccluders();
    }

    /**
     * Shadow-casting polygons from somewhere other than the scene's own list (the tile map's solid
     * tiles): kept beside it under a key, so neither replaces the other.
     * @param {string} key Whose polygons these are.
     * @param {?Array<object>} list Polygons as for setOccluders; null or empty takes them away.
     */
    setExtraOccluders (key, list) {
        if (Array.isArray(list) && list.length > 0) {
            this._extraOccluders.set(key, list);
        } else if (!this._extraOccluders.delete(key)) {
            return;
        }
        this._applyOccluders();
    }

    _applyOccluders () {
        let all = this._baseOccluders;
        if (this._extraOccluders.size > 0) {
            all = all.slice();
            for (const list of this._extraOccluders.values()) {
                for (let i = 0; i < list.length; i++) all.push(list[i]);
            }
        }
        this._shadows.setOccluders(all);
        this.stats.occluders = this._shadows.stats.occluders;
        this._touch();
    }

    /**
     * How one sprite takes light. `null` puts it back to the default.
     * @param {number} drawableID The drawable.
     * @param {?{receive: number, relief: number, emission: number, local: number}} params How much
     *   light it takes (0-1), how strongly its edges are shaded (0 flat, 1 normal), how much it glows
     *   on its own, and how much of the nearby lights reach it (0-1; lower for far backgrounds, which
     *   in 2D sit right behind the torches but should only take the ambient light and the sun).
     *   `shadow` is how it takes shadows: 'pixel' (default), 'whole' (one value, sampled at its
     *   centre, so a moving character is not sliced by a shadow edge) or 'none'. `back` (default
     *   true): it lies on the surface (the back wall, the ground), so objects floating above it
     *   shadow it too. `upright` (oblique view): it stands on the ground and takes the light of the
     *   ground at its feet. `normal`: how strongly its normal map (if its costume has one) bends
     *   the light, 0-2; `flipY` for maps whose green channel points down.
     */
    setDrawable (drawableID, params) {
        const drawable = this._renderer._allDrawables[drawableID];
        if (!drawable) return;
        if (!params) {
            if (drawable._lighting) {
                drawable._lighting = null;
                this._touch();
            }
            return;
        }
        const next = {
            receive: clamp(finite(params.receive, 1), 0, 1),
            relief: clamp(finite(params.relief, 1), 0, 4),
            emission: clamp(finite(params.emission, 0), 0, 16),
            local: clamp(finite(params.local, 1), 0, 1),
            shadow: Object.prototype.hasOwnProperty.call(SHADOW_MODES, params.shadow) ? params.shadow : 'pixel',
            back: params.back !== false,
            upright: Boolean(params.upright),
            normal: clamp(finite(params.normal, 1), 0, 2),
            flipY: Boolean(params.flipY)
        };
        const had = drawable._lighting;
        const keys = Object.keys(DEFAULT_DRAWABLE);
        if (had && keys.every(k => had[k] === next[k])) return;
        drawable._lighting = keys.every(k => DEFAULT_DRAWABLE[k] === next[k]) ? null : next;
        this._touch();
    }

    /**
     * Whether a drawable can go into an instanced batch while lighting is on: only those lit
     * exactly like the default, since a batch shares one set of uniforms.
     * @param {Drawable} drawable The drawable.
     * @returns {boolean} true if it can be batched.
     */
    batchable (drawable) {
        return !drawable._lighting && !this._special(drawable);
    }

    _special (drawable) {
        return drawable.skin instanceof PenSkin || drawable.skin instanceof TextBubbleSkin;
    }

    /**
     * Give a costume a normal map, or take it away. Tangent-space, green up unless the sprite says
     * otherwise, covering the costume exactly (same aspect; any size).
     * @param {number} skinId The costume's skin.
     * @param {?(ImageBitmap|HTMLImageElement|HTMLCanvasElement|ImageData)} image The map, or null.
     */
    setNormalMap (skinId, image) {
        const gl = this._gl;
        const had = this._normals.get(skinId);
        if (had) {
            if (!gl.isContextLost()) gl.deleteTexture(had.texture);
            this._normals.delete(skinId);
        }
        if (image && this.supported && !gl.isContextLost()) {
            const texture = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, texture);
            // A normal map is data, not colour: no premultiplying, no colour conversion.
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
            gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
            gl.generateMipmap(gl.TEXTURE_2D);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.bindTexture(gl.TEXTURE_2D, null);
            this._normals.set(skinId, {texture, width: image.width, height: image.height});
        }
        this._touch();
    }

    /** @returns {string} 场景的视角：'side' 横版、'top' 正俯视、'oblique' 斜俯视。 */
    get view () {
        return this._scene.view;
    }

    /**
     * 一张皮肤的法线贴图（瓦片地图拿图块集那张造型的来用）。
     * @param {number} skinId 皮肤 id。
     * @returns {?WebGLTexture} 纹理；没有是 null。
     */
    normalMapOf (skinId) {
        const map = this._normals.get(skinId);
        return map ? map.texture : null;
    }

    /** @returns {Array<number>} The skins that have a normal map. */
    normalMapSkins () {
        return [...this._normals.keys()];
    }

    /**
     * A 1x1 flat normal: samplers must always be bound to something.
     * @returns {WebGLTexture} The texture.
     */
    _flat () {
        // Made once: asking GL whether it still exists would stall every draw (dispose() drops it
        // when the context goes).
        if (!this._flatNormal) {
            const gl = this._gl;
            this._flatNormal = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, this._flatNormal);
            const flat = new Uint8Array([128, 128, 255, 255]);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, flat);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.bindTexture(gl.TEXTURE_2D, null);
        }
        return this._flatNormal;
    }

    /**
     * The per-sprite part that depends on its costume and how it stands, shared by one sprite and a
     * batch of clones.
     * @param {?Drawable} drawable The drawable (the first of a batch).
     * @param {object} p Its lighting parameters.
     */
    _surfaceUniforms (drawable, p) {
        const u = this._spriteUniforms;
        const skin = drawable && drawable.skin;
        const map = skin && this._normals.get(skin.id);
        u.u_litNormal = map ? map.texture : this._flat();
        u.u_litNormalOn = map ? p.normal : 0;
        u.u_litNormalFlip = p.flipY ? -1 : 1;
        const upright = this._scene.view === 'oblique' && p.upright;
        u.u_litUpright = upright ? 1 : 0;
        u.u_litLift = UPRIGHT_LIFT * this._pixelsPerUnit;
        // Which way the sky is, in the sprite's own frame: up the picture when the picture is a
        // wall (side on, or anything standing up), out of it when the picture is the ground.
        const up = u.u_litUp;
        const flat = this._scene.view !== 'side' && !upright;
        up[0] = 0;
        up[1] = flat ? 0 : 1;
        up[2] = flat ? 1 : 0;
    }

    _touch () {
        this._renderer.dirty = true;
    }

    /* ---------------------------------------------------------------- resources */

    _init () {
        if (this._programs) return true;
        const gl = this._gl;
        const onError = message => {
            this.error = String(message);
        };
        const make = (vs, fs) => twgl.createProgramInfo(gl, [vs, fs], onError);
        this._programs = {
            light: make(shaders.lightVertex, shaders.lightFragment),
            lightMasked: make(shaders.lightVertex, shaders.lightMaskedFragment),
            prefilter: make(shaders.fullscreenVertex, shaders.bloomPrefilterFragment),
            down: make(shaders.fullscreenVertex, shaders.bloomDownFragment),
            up: make(shaders.fullscreenVertex, shaders.bloomUpFragment),
            composite: make(shaders.fullscreenVertex, shaders.compositeFragment),
            background: make(shaders.fullscreenVertex, shaders.backgroundFragment)
        };
        if (this.error || Object.values(this._programs).some(p => !p)) {
            this.error = this.error || 'lighting shaders failed to compile';
            return false;
        }

        this._emptyVao = gl.createVertexArray();
        this._vao = gl.createVertexArray();
        this._instanceBuffer = gl.createBuffer();
        gl.bindVertexArray(this._vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this._instanceBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, this._lightData.byteLength, gl.DYNAMIC_DRAW);
        for (let i = 0; i < 4; i++) {
            gl.enableVertexAttribArray(i);
            gl.vertexAttribPointer(i, 4, gl.FLOAT, false, FLOATS_PER_LIGHT * 4, i * 16);
            gl.vertexAttribDivisor(i, 1);
        }
        // The same attributes, re-pointed at one light at a time for the masked lights.
        this._singleVao = gl.createVertexArray();
        gl.bindVertexArray(this._singleVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this._instanceBuffer);
        for (let i = 0; i < 4; i++) {
            gl.enableVertexAttribArray(i);
            gl.vertexAttribDivisor(i, 1);
        }
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        return true;
    }

    _texture (width, height, twoChannel = false) {
        const gl = this._gl;
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        if (twoChannel) {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, width, height, 0, gl.RG, gl.HALF_FLOAT, null);
        } else {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
        }
        return {texture, width, height};
    }

    _framebuffer (textures) {
        const gl = this._gl;
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        const buffers = textures.map((t, i) => {
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t.texture, 0);
            return gl.COLOR_ATTACHMENT0 + i;
        });
        gl.drawBuffers(buffers);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
            this.error = `lighting framebuffer incomplete (${status})`;
        }
        return framebuffer;
    }

    _ensureTargets (width, height) {
        const scale = this._scene.resolution;
        const lightWidth = Math.max(1, Math.ceil(width * scale));
        const lightHeight = Math.max(1, Math.ceil(height * scale));
        const t = this._targets;
        if (t && t.width === width && t.height === height &&
            t.lightWidth === lightWidth && t.lightHeight === lightHeight &&
            !this._gl.isContextLost() && this._gl.isTexture(t.scene.texture)) {
            return t;
        }
        this._releaseTargets();
        const scene = this._texture(width, height);
        const light = this._texture(lightWidth, lightHeight);
        const direction = this._texture(lightWidth, lightHeight);
        const halo = this._texture(lightWidth, lightHeight);
        const shadowed = this._texture(lightWidth, lightHeight);
        const mask = this._texture(lightWidth, lightHeight);
        const sunMask = this._texture(lightWidth, lightHeight);
        const bloom = [];
        let w = Math.max(1, Math.ceil(width / 2));
        let h = Math.max(1, Math.ceil(height / 2));
        for (let i = 0; i < BLOOM_LEVELS && w >= 4 && h >= 4; i++) {
            const level = this._texture(w, h);
            level.framebuffer = this._framebuffer([level]);
            bloom.push(level);
            w = Math.max(1, Math.ceil(w / 2));
            h = Math.max(1, Math.ceil(h / 2));
        }
        this._targets = {
            width,
            height,
            lightWidth,
            lightHeight,
            scene,
            sceneFramebuffer: this._framebuffer([scene]),
            light,
            direction,
            halo,
            shadowed,
            lightFramebuffer: this._framebuffer([light, direction, halo, shadowed]),
            mask,
            maskFramebuffer: this._framebuffer([mask]),
            sunMask,
            sunMaskFramebuffer: this._framebuffer([sunMask]),
            bloom
        };
        this._gl.bindFramebuffer(this._gl.FRAMEBUFFER, null);
        return this._targets;
    }

    _releaseTargets () {
        const t = this._targets;
        if (!t) return;
        const gl = this._gl;
        for (const texture of [t.scene, t.light, t.direction, t.halo, t.shadowed, t.mask, t.sunMask, ...t.bloom]) {
            gl.deleteTexture(texture.texture);
            if (texture.framebuffer) gl.deleteFramebuffer(texture.framebuffer);
        }
        gl.deleteFramebuffer(t.sceneFramebuffer);
        gl.deleteFramebuffer(t.lightFramebuffer);
        gl.deleteFramebuffer(t.maskFramebuffer);
        gl.deleteFramebuffer(t.sunMaskFramebuffer);
        this._targets = null;
    }

    _release () {
        this._releaseTargets();
    }

    /**
     * The context was lost and has come back: every GL object is already gone, so forget them
     * without deleting (deleting an object of the lost context is an error). They are made again on
     * first use. Normal maps cannot be: their images are not kept, and extensions set them again.
     */
    forgetContext () {
        this._targets = null;
        this._shadows.forgetContext();
        this._normals.clear();
        this._flatNormal = null;
        this._singleVao = null;
        this._programs = null;
        this._vao = null;
        this._emptyVao = null;
        this._instanceBuffer = null;
    }

    /**
     * Throw away every GL object; used when the context is lost or the renderer goes away.
     */
    dispose () {
        const gl = this._gl;
        this._releaseTargets();
        if (this._programs) {
            for (const p of Object.values(this._programs)) {
                if (p) gl.deleteProgram(p.program);
            }
        }
        if (this._customLights) {
            for (const made of this._customLights.values()) {
                if (made) gl.deleteProgram(made.program);
            }
            this._customLights = null;
        }
        this._shadows.dispose();
        for (const map of this._normals.values()) gl.deleteTexture(map.texture);
        this._normals.clear();
        if (this._flatNormal) gl.deleteTexture(this._flatNormal);
        this._flatNormal = null;
        if (this._singleVao) gl.deleteVertexArray(this._singleVao);
        this._singleVao = null;
        if (this._vao) gl.deleteVertexArray(this._vao);
        if (this._emptyVao) gl.deleteVertexArray(this._emptyVao);
        if (this._instanceBuffer) gl.deleteBuffer(this._instanceBuffer);
        this._programs = null;
        this._vao = null;
        this._emptyVao = null;
        this._instanceBuffer = null;
    }

    /* ---------------------------------------------------------------- per frame */

    /**
     * Pack the lights into instance data, in light-buffer pixels.
     * @param {Float32Array} projection The projection matrix.
     * @param {object} t The render targets.
     * @returns {number} How many lights are on screen.
     */
    /**
     * The program for a light's own shader, built once per source. Null when it does not compile: the light
     * then draws as usual and the reason is in shaderError(code).
     * @param {string} code The author's GLSL.
     * @returns {?object} twgl program info.
     * @private
     */
    _customLight (code) {
        const cache = this._customLights || (this._customLights = new Map());
        if (cache.has(code)) return cache.get(code);
        let message = '';
        const made = twgl.createProgramInfo(this._gl, [shaders.lightVertex, shaders.customLightFragment(code)], text => {
            message = String(text);
        });
        const errors = this._customLightErrors || (this._customLightErrors = new Map());
        if (made) errors.delete(code);
        else errors.set(code, message || 'light shader failed to compile');
        cache.set(code, made || null);
        return made || null;
    }

    /**
     * Why a light's shader did not compile.
     * @param {string} code The author's GLSL.
     * @returns {string} The compiler's log, empty if it is fine or not built yet.
     */
    shaderError (code) {
        return (this._customLightErrors && this._customLightErrors.get(code)) || '';
    }

    /**
     * The clock lights' shaders read as `time`. The extension owns time: it stops with the scene.
     * @param {number} seconds Seconds.
     */
    setShaderTime (seconds) {
        this._shaderTime = seconds;
    }

    _packLights (projection, t) {
        const data = this._lightData;
        const lw = t.lightWidth;
        const lh = t.lightHeight;
        // Stage units to light-buffer pixels. The projection may carry a camera zoom.
        const unitX = Math.hypot(projection[0] * lw / 2, projection[1] * lh / 2);
        const unitY = Math.hypot(projection[4] * lw / 2, projection[5] * lh / 2);
        const unit = (unitX + unitY) / 2;
        this._unit = unit;
        // Which way is up the picture, in light-buffer pixels: an oblique light's foot is below it.
        const upX = projection[4] * lw / 2;
        const upY = projection[5] * lh / 2;
        const upLength = Math.hypot(upX, upY) || 1;
        const oblique = this._scene.view === 'oblique';
        const direction = degrees => {
            const radians = degrees * Math.PI / 180;
            const vx = Math.sin(radians);
            const vy = Math.cos(radians);
            const px = ((projection[0] * vx) + (projection[4] * vy)) * lw / 2;
            const py = ((projection[1] * vx) + (projection[5] * vy)) * lh / 2;
            const length = Math.hypot(px, py) || 1;
            return [px / length, py / length];
        };
        let count = 0;
        // A sun or moon lights everything the same, so it is not drawn into the light buffers:
        // it goes to the sprites as a uniform, which also keeps its direction exact for relief
        // and lets far backgrounds take it while turning the nearby lights down.
        const sun = this._sun;
        const sunDir = this._sunDir;
        sun.fill(0);
        let sunWeight = 0;
        sunDir[0] = 0;
        sunDir[1] = 0;
        sunDir[2] = 0;
        const meta = this._lightMeta;
        meta.length = 0;
        const sunShadow = this._sunShadow;
        sunShadow.on = false;
        for (const light of this._eachLight()) {
            if (count >= MAX_LIGHTS) break;
            if (!light || light.on === false) continue;
            const intensity = Math.max(0, finite(light.intensity, 1));
            if (intensity <= 0) continue;
            const colour = rgb(light.color, [1, 1, 1]);
            const o = count * FLOATS_PER_LIGHT;
            if (light.type === 'sun') {
                const toward = direction(finite(light.direction, -45));
                const elevation = clamp(finite(light.elevation, 45), 0, 90) * Math.PI / 180;
                const weight = ((0.2126 * colour[0]) + (0.7152 * colour[1]) + (0.0722 * colour[2])) * intensity;
                for (let c = 0; c < 3; c++) sun[c] += colour[c] * intensity;
                sunDir[0] += toward[0] * Math.cos(elevation) * weight;
                sunDir[1] += toward[1] * Math.cos(elevation) * weight;
                sunDir[2] += Math.sin(elevation) * weight;
                sunWeight += weight;
                if (light.shadows !== false && !sunShadow.on) {
                    sunShadow.on = true;
                    sunShadow.dx = toward[0];
                    sunShadow.dy = toward[1];
                    sunShadow.half = clamp(finite(light.softness, 2), 0.2, 30) * Math.PI / 180;
                    sunShadow.elevation = Math.max(elevation, 5 * Math.PI / 180);
                }
                continue;
            }
            {
                const x = finite(light.x, 0);
                const y = finite(light.y, 0);
                const clipX = (projection[0] * x) + (projection[4] * y) + projection[12];
                const clipY = (projection[1] * x) + (projection[5] * y) + projection[13];
                const sx = ((clipX * 0.5) + 0.5) * lw;
                const sy = ((clipY * 0.5) + 0.5) * lh;
                const radius = Math.max(1, finite(light.radius, 160)) * unit;
                const lift = Math.max(1, finite(light.height, 80)) * unit;
                // Oblique: the light shines from `height` above the ground point straight below
                // where it is drawn.
                const cx = oblique ? sx - (upX / upLength * lift) : sx;
                const cy = oblique ? sy - (upY / upLength * lift) : sy;
                // Off screen by more than its own reach: skip it.
                if (Math.max(cx, sx) + radius < 0 || Math.min(cx, sx) - radius > lw ||
                    Math.max(cy, sy) + radius < 0 || Math.min(cy, sy) - radius > lh) continue;
                data[o] = cx;
                data[o + 1] = cy;
                data[o + 2] = radius;
                data[o + 3] = lift;
                const spot = light.type === 'spot';
                const facing = direction(finite(light.direction, 90));
                const outer = clamp(finite(light.angle, 60), 1, 179) / 2;
                const inner = Math.max(0, outer - clamp(finite(light.softness, 8), 0, outer));
                data[o + 8] = facing[0];
                data[o + 9] = facing[1];
                data[o + 10] = Math.cos(outer * Math.PI / 180);
                data[o + 11] = Math.cos(inner * Math.PI / 180) + 1e-4;
                data[o + 12] = spot ? 1 : 0;
                data[o + 13] = clamp(finite(light.halo, 0), 0, 8);
                data[o + 14] = sx - cx;
                data[o + 15] = sy - cy;
                meta.push({
                    sx,
                    sy,
                    shadows: light.shadows !== false,
                    owner: typeof light.owner === 'undefined' ? null : light.owner,
                    cx,
                    cy,
                    radius,
                    source: Math.max(0.5, finite(light.sourceRadius, 10) * unit),
                    shader: light.shader || '',
                    params: light.shaderParams || null,
                    height: data[o + 3]
                });
            }
            data[o + 4] = colour[0] * intensity;
            data[o + 5] = colour[1] * intensity;
            data[o + 6] = colour[2] * intensity;
            data[o + 7] = clamp(finite(light.falloff, 2), 0, 16);
            count++;
        }
        const length = Math.hypot(sunDir[0], sunDir[1], sunDir[2]);
        if (sunWeight > 0 && length > 0) {
            for (let c = 0; c < 3; c++) sunDir[c] /= length;
        } else {
            sunDir[0] = 0;
            sunDir[1] = 0;
            sunDir[2] = 1;
        }
        this._lightCount = count;
        return count;
    }

    /**
     * Start a lit frame: draw the light buffers and bind the float scene target.
     * @param {Float32Array} projection The projection the scene is drawn with.
     * @param {number} width Framebuffer width in pixels.
     * @param {number} height Framebuffer height in pixels.
     * @returns {boolean} true if the scene should now be drawn lit (into the bound target).
     */
    beginFrame (projection, width, height) {
        if (!this.active) return false;
        const started = typeof performance === 'undefined' ? 0 : performance.now();
        const gl = this._gl;
        if (gl.isContextLost()) return false;
        if (!this._init()) return false;
        const t = this._ensureTargets(width, height);
        if (this.error) return false;

        const count = this._packLights(projection, t);
        this.stats.drawn = count;
        const lw = t.lightWidth;
        const lh = t.lightHeight;

        // Which lights have something to cast a shadow, and which edges each of them needs.
        const shadows = this._shadows;
        const plain = [];
        const masked = [];
        let sunSlice = null;
        if (!shadows.empty) {
            shadows.prepare(projection, lw, lh, this._unit, this._scene.view);
        }
        for (let i = 0; i < count; i++) {
            const m = this._lightMeta[i];
            let slice = null;
            let objects = null;
            if (m.shadows && !shadows.empty && masked.length < MAX_SHADOWED_LIGHTS) {
                const out = shadows.outOfWalls(m.cx, m.cy, m.owner, m.radius * 0.5);
                m.shadowX = out ? out[0] : m.cx;
                m.shadowY = out ? out[1] : m.cy;
                slice = shadows.collectPoint(m.shadowX, m.shadowY, m.radius, m.owner, m.height);
                objects = shadows.collectObjectsForPoint(m.cx, m.cy, m.radius, m.height, m.source, m.owner);
            }
            // A light with its own shader needs a draw of its own; the masked path is one draw per light.
            if (slice || objects || (m.shader && masked.length < MAX_SHADOWED_LIGHTS && this._customLight(m.shader))) {
                masked.push({index: i, slice, objects, m});
            }
            else plain.push(i);
        }
        const sunOn = this._sunShadow.on && !shadows.empty;
        if (sunOn) {
            sunSlice = shadows.collectSun();
        }
        const sun = this._sunShadow;
        const sunObjects = sunOn && shadows.hasObjects ?
            shadows.collectObjectsForSun(sun.dx, sun.dy, sun.elevation, sun.half, lw, lh) : null;
        if ((masked.length || sunOn) && !shadows.upload()) {
            this.error = shadows.error || 'shadow setup failed';
            return false;
        }
        this.stats.shadowed = masked.length;
        this.stats.edges = shadows.stats.edges;

        // Instance data in draw order: the plain lights, then the masked ones.
        const order = this._drawData || (this._drawData = new Float32Array(this._lightData.length));
        let at = 0;
        for (const i of plain) {
            order.set(this._lightData.subarray(i * FLOATS_PER_LIGHT, (i + 1) * FLOATS_PER_LIGHT), at);
            at += FLOATS_PER_LIGHT;
        }
        for (const {index} of masked) {
            order.set(this._lightData.subarray(index * FLOATS_PER_LIGHT, (index + 1) * FLOATS_PER_LIGHT), at);
            at += FLOATS_PER_LIGHT;
        }

        // Light pass.
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.lightFramebuffer);
        gl.viewport(0, 0, lw, lh);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        if (count > 0) {
            gl.bindBuffer(gl.ARRAY_BUFFER, this._instanceBuffer);
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, order, 0, count * FLOATS_PER_LIGHT);
            gl.bindBuffer(gl.ARRAY_BUFFER, null);
        }
        if (plain.length > 0) {
            const program = this._programs.light;
            gl.useProgram(program.program);
            twgl.setUniforms(program, {u_size: [lw, lh]});
            gl.bindVertexArray(this._vao);
            gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, plain.length);
            gl.bindVertexArray(null);
        }
        if (masked.length > 0) {
            gl.enable(gl.SCISSOR_TEST);
            masked.forEach(({slice, objects, m}, k) => {
                const x0 = Math.max(0, Math.floor(Math.min(m.cx, m.sx) - m.radius));
                const y0 = Math.max(0, Math.floor(Math.min(m.cy, m.sy) - m.radius));
                const x1 = Math.min(lw, Math.ceil(Math.max(m.cx, m.sx) + m.radius));
                const y1 = Math.min(lh, Math.ceil(Math.max(m.cy, m.sy) + m.radius));
                if (x1 <= x0 || y1 <= y0) return;
                gl.scissor(x0, y0, x1 - x0, y1 - y0);
                // Its mask...
                gl.bindFramebuffer(gl.FRAMEBUFFER, t.maskFramebuffer);
                gl.clear(gl.COLOR_BUFFER_BIT);
                if (slice) {
                    shadows.drawPoint(slice, m.shadowX, m.shadowY, m.source, m.radius, WALL_PENETRATION * this._unit, lw, lh);
                }
                if (objects) {
                    shadows.drawObjects(objects, lw, lh);
                }
                // ...then the light through it.
                gl.bindFramebuffer(gl.FRAMEBUFFER, t.lightFramebuffer);
                const custom = m.shader ? this._customLight(m.shader) : null;
                const program = custom || this._programs.lightMasked;
                gl.useProgram(program.program);
                twgl.setUniforms(program, {u_size: [lw, lh], u_mask: t.mask.texture});
                if (custom) {
                    twgl.setUniforms(program, {u_time: this._shaderTime, u_params: m.params || NO_PARAMS});
                }
                gl.bindVertexArray(this._singleVao);
                gl.bindBuffer(gl.ARRAY_BUFFER, this._instanceBuffer);
                const base = (plain.length + k) * FLOATS_PER_LIGHT * 4;
                for (let a = 0; a < 4; a++) {
                    gl.vertexAttribPointer(a, 4, gl.FLOAT, false, FLOATS_PER_LIGHT * 4, base + (a * 16));
                }
                gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, 1);
                gl.bindVertexArray(null);
                gl.bindBuffer(gl.ARRAY_BUFFER, null);
            });
            gl.disable(gl.SCISSOR_TEST);
        }

        // The sun's mask, if anything is there to block it.
        if (sunSlice || sunObjects) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, t.sunMaskFramebuffer);
            gl.viewport(0, 0, lw, lh);
            gl.clear(gl.COLOR_BUFFER_BIT);
            if (sunSlice) {
                shadows.drawSun(sunSlice, sun.dx, sun.dy, sun.half, WALL_PENETRATION * this._unit, lw, lh);
            }
            if (sunObjects) {
                shadows.drawObjects(sunObjects, lw, lh);
            }
        }
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

        // What every lit sprite needs from this frame.
        const s = this._scene;
        const u = this._spriteUniforms;
        u.u_litLight = t.light.texture;
        u.u_litShadowed = t.shadowed.texture;
        u.u_litDir = t.direction.texture;
        u.u_litSunMask = t.sunMask.texture;
        u.u_litSunShadow = sunSlice || sunObjects ? 1 : 0;
        this._sunMasked = Boolean(sunSlice || sunObjects);
        this._projection = projection;
        u.u_litViewport[0] = width;
        u.u_litViewport[1] = height;
        u.u_litAmbient.set(s.ambient);
        u.u_litSky.set(s.sky);
        u.u_litSun.set(this._sun);
        u.u_litSunDir.set(this._sunDir);
        u.u_litSpecular = s.specular;
        this._pixelsPerUnit = Math.hypot(projection[0] * width / 2, projection[1] * height / 2);
        this._defaultParams[0] = 1;
        this._defaultParams[1] = s.relief;
        this._defaultParams[2] = 0;
        this._defaultParams[3] = s.bevel * this._pixelsPerUnit;

        // Scene target.
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.sceneFramebuffer);
        gl.viewport(0, 0, width, height);
        this.stats.ms = (typeof performance === 'undefined' ? 0 : performance.now()) - started;
        return true;
    }

    /**
     * Fill the scene target with the stage's background colour, lit (see shaders.backgroundFragment).
     * Call right after beginFrame, in place of clearing to that colour. Leaves blending on, as the
     * renderer keeps it.
     * @param {Array<number>} colour RGBA 0-1.
     */
    drawBackground (colour) {
        const gl = this._gl;
        const program = this._programs && this._programs.background;
        if (!program || !this._targets) return;
        const u = this._spriteUniforms;
        gl.bindVertexArray(this._emptyVao);
        gl.disable(gl.BLEND);
        gl.useProgram(program.program);
        twgl.setUniforms(program, {
            u_background: colour,
            u_litShadowed: this._targets.shadowed.texture,
            u_litSunMask: this._targets.sunMask.texture,
            u_litViewport: u.u_litViewport,
            u_litAmbient: u.u_litAmbient,
            u_litSky: u.u_litSky,
            u_litUp: u.u_litUp,
            u_litSun: u.u_litSun,
            u_litSunShadow: u.u_litSunShadow
        });
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindVertexArray(null);
        gl.enable(gl.BLEND);
    }

    /**
     * The lighting uniforms for one sprite, to merge over its own.
     * @param {Drawable} drawable The drawable being drawn.
     * @returns {object} Uniforms for the `lit` shader effect.
     */
    /**
     * For another extension's own shader program (particles, say) that wants to take the light:
     * the uniforms RECEIVER_GLSL reads. Valid from beginFrame to endFrame, which is the whole of the
     * lit pass that draws the sprites. The particles extension reads these fields by name: renaming
     * one breaks it (tell whoever owns gandi-engine/packages/particles).
     * @returns {object} Uniforms (textures and values) to set on the program.
     */
    receiverUniforms () {
        const t = this._targets;
        const u = this._spriteUniforms;
        return {
            u_litLight: t ? t.shadowed.texture : null,
            u_litSunMask: t ? t.sunMask.texture : null,
            // 法线贴图要的：光从哪边来、太阳在哪边、高光多强（地图的瓦片用）
            u_litDir: t ? t.direction.texture : null,
            u_litSunDir: u.u_litSunDir,
            u_litSpecular: u.u_litSpecular,
            u_litViewport: u.u_litViewport,
            u_litAmbient: u.u_litAmbient,
            u_litSun: u.u_litSun,
            u_litSunShadow: u.u_litSunShadow
        };
    }

    uniformsFor (drawable) {
        const u = this._spriteUniforms;
        const own = drawable && drawable._lighting;
        const special = drawable && this._special(drawable);
        if (!own && !special) {
            u.u_litParams = this._defaultParams;
            u.u_litLocal = 1;
            u.u_litShadow = 1;
            u.u_litBack = 1;
            this._surfaceUniforms(drawable, DEFAULT_DRAWABLE);
            return u;
        }
        const p = own || DEFAULT_DRAWABLE;
        this._surfaceUniforms(drawable, p);
        const params = drawable._litParams || (drawable._litParams = new Float32Array(4));
        const bubble = drawable.skin instanceof TextBubbleSkin;
        params[0] = bubble ? 0 : p.receive;
        params[1] = special ? 0 : p.relief * this._scene.relief;
        params[2] = p.emission;
        params[3] = this._defaultParams[3];
        u.u_litParams = params;
        u.u_litLocal = p.local;
        const mode = bubble ? 0 : SHADOW_MODES[p.shadow];
        u.u_litShadow = mode;
        u.u_litBack = p.back === false ? 0 : 1;
        if (mode === 2 && this._projection && drawable._position) {
            // Where its centre lands in the framebuffer: the whole sprite takes the shadow there.
            const q = this._projection;
            const x = drawable._position[0];
            const y = drawable._position[1];
            u.u_litCenter[0] = ((((q[0] * x) + (q[4] * y) + q[12]) * 0.5) + 0.5) * u.u_litViewport[0];
            u.u_litCenter[1] = ((((q[1] * x) + (q[5] * y) + q[13]) * 0.5) + 0.5) * u.u_litViewport[1];
        }
        return u;
    }

    /**
     * Uniforms for an instanced batch: every sprite in it is lit like the default, and they all
     * wear the same costume.
     * @param {Drawable} [drawable] One of them.
     * @returns {object} The uniforms.
     */
    batchUniforms (drawable) {
        const u = this._spriteUniforms;
        u.u_litParams = this._defaultParams;
        u.u_litLocal = 1;
        u.u_litShadow = 1;
        u.u_litBack = 1;
        this._surfaceUniforms(drawable || null, DEFAULT_DRAWABLE);
        return u;
    }

    /**
     * Finish a lit frame: bloom, then composite into the renderer's 8-bit framebuffer.
     * @param {object} output twgl framebuffer info to write the finished frame into.
     */
    endFrame (output) {
        const gl = this._gl;
        const t = this._targets;
        if (!t) return;
        const started = typeof performance === 'undefined' ? 0 : performance.now();
        const s = this._scene;
        gl.disable(gl.SCISSOR_TEST);
        gl.bindVertexArray(this._emptyVao);
        gl.disable(gl.BLEND);

        const pass = (program, framebuffer, width, height, uniforms) => {
            gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
            gl.viewport(0, 0, width, height);
            gl.useProgram(program.program);
            twgl.setUniforms(program, uniforms);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
        };

        const levels = t.bloom;
        const bloomOn = s.bloom > 0 && levels.length > 0;
        if (bloomOn) {
            pass(this._programs.prefilter, levels[0].framebuffer, levels[0].width, levels[0].height, {
                u_scene: t.scene.texture,
                u_halo: t.halo.texture,
                u_texel: [1 / t.width, 1 / t.height],
                u_threshold: s.bloomThreshold,
                u_knee: s.bloomKnee
            });
            for (let i = 1; i < levels.length; i++) {
                pass(this._programs.down, levels[i].framebuffer, levels[i].width, levels[i].height, {
                    u_source: levels[i - 1].texture,
                    u_texel: [1 / levels[i - 1].width, 1 / levels[i - 1].height]
                });
            }
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE);
            for (let i = levels.length - 1; i > 0; i--) {
                pass(this._programs.up, levels[i - 1].framebuffer, levels[i - 1].width, levels[i - 1].height, {
                    u_source: levels[i].texture,
                    u_texel: [1 / levels[i].width, 1 / levels[i].height],
                    u_weight: 1
                });
            }
            gl.disable(gl.BLEND);
        }

        const balance = [1 + (0.12 * s.warmth), 1 + (0.02 * s.warmth), 1 - (0.14 * s.warmth)];
        pass(this._programs.composite, output.framebuffer, t.width, t.height, {
            u_scene: t.scene.texture,
            u_halo: t.halo.texture,
            u_light: t.shadowed.texture,
            u_bloom: bloomOn ? levels[0].texture : t.halo.texture,
            u_sunMask: t.sunMask.texture,
            // Only where something casts a sun shadow: without shafts to show, a flat haze of
            // sunlight would just wash the frame out.
            u_sunHaze: this._sunMasked && s.view === 'side' ? Array.from(this._sun, v => v * s.haze * 0.1) : [0, 0, 0],
            u_bloomStrength: bloomOn ? s.bloom * 1.6 / Math.max(1, levels.length) : 0,
            u_haze: s.haze * 0.12,
            u_hazeTint: s.hazeTint,
            u_exposure: s.exposure,
            u_balance: balance,
            u_saturation: s.saturation,
            u_contrast: s.contrast,
            u_vignette: s.vignette,
            u_vignetteTint: s.vignetteTint,
            u_aspect: t.width / Math.max(1, t.height),
            u_tonemap: s.tonemap === 'film' ? 1 : 0
        });

        gl.bindVertexArray(null);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        this.stats.frames++;
        this.stats.ms += (typeof performance === 'undefined' ? 0 : performance.now()) - started;
    }
}

LightingPipeline.DEFAULT_SCENE = DEFAULT_SCENE;
/**
 * What a sprite without relief does with the light, for other programs to paste in (GLSL ES 3.00;
 * define LIT_TEXTURE as texture2D for 1.00). Premultiplied colours are fine: it is linear.
 * `receive` 0-1 as the material's 受光. Takes the walls' shadows, not the objects' -- right for
 * things in the air, like smoke. Uniforms from receiverUniforms().
 */
LightingPipeline.RECEIVER_GLSL = `
#ifndef LIT_TEXTURE
#define LIT_TEXTURE texture
#endif
uniform sampler2D u_litLight;
uniform sampler2D u_litSunMask;
uniform vec2 u_litViewport;
uniform vec3 u_litAmbient;
uniform vec3 u_litSun;
uniform float u_litSunShadow;
vec3 litReceive (vec3 colour, float receive) {
    vec2 uv = gl_FragCoord.xy / u_litViewport;
    vec3 local = LIT_TEXTURE(u_litLight, uv).rgb;
    float sunSeen = u_litSunShadow > 0.5 ? 1.0 - clamp(LIT_TEXTURE(u_litSunMask, uv).r, 0.0, 1.0) : 1.0;
    return mix(colour, colour * (u_litAmbient + (u_litSun * sunSeen) + local), receive);
}
`;
LightingPipeline.MAX_LIGHTS = MAX_LIGHTS;

module.exports = LightingPipeline;
