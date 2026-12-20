import {
    flickerGain, spotDirection, rigLightKey, SCENE_DEFAULTS, SCENE_LIGHT_DEFAULTS, SCENE_NS, MATERIAL_NS, MATERIAL_DEFAULTS, PARTICLE_LIGHTS
} from './rig.js';
import {castOf, occludersOf, standsUp} from './occluders.js';
import {decodeMap} from './normalmap.js';
import {STYLE_KEYS, STYLE_COLOR_KEYS} from './styles.js';
import {LIMITS} from './model.js';
import {migrateStore} from './migrate.js';
import {prepareOccluders, brightnessAt} from './sample.js';
import {storeVersionOf, objectDataForCostume, sceneViewOf} from '@gandi-engine/fx-core/src/host.js';
import {createSceneReader} from '@gandi-engine/fx-core/src/scene-sync.js';
import {lintUserShader, shaderFileChanged, shaderProblemText, shaderQuarantined} from '@gandi-engine/fx-core/src/shader-check.js';
import {sceneClockOf} from '@gandi-engine/fx-core/src/scene-clock.js';
import {hexToRgb, rgbToHex} from '@gandi-engine/fx-core/src/color.js';

/**
 * VM 这边的光照：把物体上的灯、材质、场景设置汇总起来交给渲染器。
 *
 * 真正画光的是 scratch-render 的 `renderer.lighting`（lighting/LightingPipeline.js）。扩展每一步
 * （AFTER_EXECUTE，紧接着就是 renderer.draw）按顺序调：
 *
 *  1. `beginStep()`：跑渐变（写进积木的临时改动里）；
 *  2. 角色身上的灯和材质同步到这一帧的位置（extension.js 在两步之间刷 rig）；
 *  3. `flush()`：把前台场景这一刻的场景设置、全部的灯、挡光的形状交给渲染器。和上一步完全
 *     一样就不交 —— 交了渲染器就得重画，静止画面会一直在画。
 *
 * **按场景各存一份。** 积木对画面的改动、积木放的灯、对场景里摆的灯的改动、渐变、闪光，键都是
 * 那个场景的舞台：后台场景的脚本改的是它自己那一份，画出来的只有前台那一份。
 *
 * **时间读 fx-core 的场景时钟**（scene-clock.js）：真实流逝、一步封顶 0.1 秒；作品暂停、场景暂停、
 * 场景不在场上时不走。闪烁、渐变、闪一下都按它算，所以暂停时全停住，恢复后接着走。
 *
 * **积木改的都是临时的。** 停止、读档时全部清掉（角色身上的灯和材质的临时改动由 rig-sync 自己清）。
 *
 * **渐变是等待型的**：发起渐变的积木拿到一个 Promise，渐变走完才放行；被同一项的新设置 / 新渐变
 * 顶掉、停止、角色被删时立刻放行（settle）。
 *
 * 灯有四个来源：装配出来的（rig.js 按角色和挂件报上来）、场景里摆的（舞台那节的 `lights`）、
 * 积木放的（按名字）、「闪一下」留下的临时光。前两种的数据在存档里，后两种只活在运行时。
 */

const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

const QUALITY = {performance: 0.25, balanced: 0.5, quality: 1};

/** 数值的硬范围：积木给的数夹到这里面（界面滑条的范围更窄）。方向类的取模，不在表里。 */
export const LIGHT_RANGES = {
    intensity: [0, 2000], radius: [1, 5000], falloff: [0, 16], halo: [0, 800], height: [1, 5000],
    angle: [1, 179], softness: [0, 90], shadowSoftness: [0, 10000], flickerSpeed: [0, 1000], flickerAmount: [0, 400]
};
export const SCENE_RANGES = {
    exposure: [0, 1600], ambientIntensity: [0, 800], sunIntensity: [0, 800], skyIntensity: [0, 800], sunElevation: [1, 90],
    bloom: [0, 800], mist: [0, 800], vignette: [0, 100], saturation: [0, 400], contrast: [0, 400], warmth: [-100, 100],
    relief: [0, 400], sunShadowSoftness: [10, 1500]
};
export const MATERIAL_RANGES = {
    emission: [0, 800], receive: [0, 100], receiveLights: [0, 100], relief: [0, 400], lift: [0, 5000], height: [0, 5000]
};
const ANGLE_KEYS = new Set(['direction', 'sunDirection']);
/** 「渐变结束时切电影感」「整套风格渐变完了」借用的计时渐变的键（不是真的场景键）。 */
const FILM_TIMER = '\u0000film';
const STYLE_TIMER = '\u0000style';

/** 把一个数夹进这一项的范围；方向取到 (-180, 180]。 */
export const clampProp = (ranges, key, value) => {
    const v = Number(value);
    if (ANGLE_KEYS.has(key)) {
        const a = ((v % 360) + 360) % 360;
        return a > 180 ? a - 360 : a;
    }
    const range = ranges[key];
    return range ? Math.min(range[1], Math.max(range[0], v)) : v;
};

const scaled = (hex, k) => hexToRgb(hex).map(v => v * k);

/** 渐变到一半时的值。 */
const lerpValue = (tween, k) => {
    if (tween.kind === 'color') {
        const a = hexToRgb(tween.from);
        const b = hexToRgb(tween.to);
        return rgbToHex([a[0] + ((b[0] - a[0]) * k), a[1] + ((b[1] - a[1]) * k), a[2] + ((b[2] - a[2]) * k)]);
    }
    if (tween.kind === 'angle') {
        // 走最近的那一边
        const delta = ((((tween.to - tween.from) % 360) + 540) % 360) - 180;
        return clampProp({}, 'direction', tween.from + (delta * k));
    }
    return tween.from + ((tween.to - tween.from) * k);
};

/* ---- 渐变表：每条渐变可以挂一个等它的积木（resolve）。不管怎么结束的，都要放行 ---- */

const settle = tween => {
    if (tween && tween.resolve) {
        const resolve = tween.resolve;
        tween.resolve = null;
        resolve();
    }
};
const dropTween = (map, key) => {
    const tween = map.get(key);
    if (tween) {
        map.delete(key);
        settle(tween);
    }
};
/** 记一条渐变（顶掉同一项上原来的那条）。`wait` 为真时回一个 Promise，渐变结束时兑现。 */
const putTween = (map, key, tween, wait) => {
    dropTween(map, key);
    map.set(key, tween);
    return wait ? new Promise(resolve => {
        tween.resolve = resolve;
    }) : null;
};
const clearTweens = map => {
    for (const tween of map.values()) {
        settle(tween);
    }
    map.clear();
};

/** 「闪一下」的包络：t 秒之后还剩几成。 */
const flashEnvelope = (t, tau) => (t < 0 ? 0 : Math.exp(-t / tau));
const LIGHT_FLASH_TAU = 0.09;       // 灯闪：约 0.35 秒落回去
const POINT_FLASH_TAU = 0.12;       // 某一点闪：约 0.6 秒
const SCENE_FLASH_TAU = 0.10;       // 画面闪：约 0.45 秒
const FLASH_FLOOR = 0.02;

const newSceneState = () => ({
    /** 积木对画面的改动：盖在舞台那份上。 */
    override: {},
    /** 画面的渐变：键 → {kind, from, to, t0, dur, done?, resolve?} */
    tweens: new Map(),
    /** 积木放的灯：名字 → {preset, base, changes, x, y, data（算好的，变了就清）} */
    placed: new Map(),
    /** 积木对场景里摆的灯的改动：名字 → patch */
    patches: new Map(),
    /** 被积木删掉的、编辑器里摆的灯的名字：这次运行里当它不存在 */
    removed: new Set(),
    /** 场景里的灯的渐变：`名字\0键` → {name, key, kind, from, to, t0, dur, resolve?} */
    lampTweens: new Map(),
    /** 场景里的灯的「闪一下」：名字 → 起始时刻 */
    lampFlash: new Map(),
    /** 「在 x y 闪一下」留下的临时光 */
    flashes: [],
    /** 「画面闪一下」：{color: [r, g, b], t0} */
    sceneFlash: null
});

const settleState = st => {
    clearTweens(st.tweens);
    clearTweens(st.lampTweens);
};

/**
 * 这个角色算不算这个场景的。还没标过场景的哪儿都算；跨场景角色（`sceneId === '*'`）看它的
 * 场景名单（`sceneSet`：`'*'` 是每个场景，否则是一组场景 id）。
 */
const inScene = (target, stage) => {
    const sid = stage ? stage.sceneId : null;
    if (sid === null || typeof sid === 'undefined') {
        return true;
    }
    // 克隆体的场景归属跟本体走
    const tid = target.sceneId ?? target.sprite?.clones?.[0]?.sceneId;
    if (tid === null || typeof tid === 'undefined' || tid === sid) {
        return true;
    }
    if (tid !== '*') {
        return false;
    }
    const set = target.sceneSet ?? target.sprite?.clones?.[0]?.sceneSet;
    return !set || set === '*' || typeof set.has !== 'function' || set.has(sid);
};

/**
 * 立着的角色站在哪一条线上（舞台 y）：造型画出来的最低点，和挡光形状的最低点取低的那个。
 * 一个物体可以有好几个碰撞体（树干一个、树冠一个），它们都站在这同一条线上：树冠的影子
 * 按它离地多高投出去，而不是当成贴着地。
 */
const groundOf = (target, polygons, renderer) => {
    let low = Infinity;
    for (const points of polygons) {
        for (let i = 1; i < points.length; i += 2) {
            low = Math.min(low, points[i]);
        }
    }
    try {
        const bounds = renderer && Number.isInteger(target.drawableID) ? renderer.getBounds(target.drawableID) : null;
        if (bounds && Number.isFinite(bounds.bottom)) {
            low = Math.min(low, bounds.bottom);
        }
    } catch {
        // 造型还没画出来：就用挡光形状的
    }
    return Number.isFinite(low) ? low : null;
};

export class LightingRuntime {
    constructor (runtime) {
        this.runtime = runtime;
        this.clock = sceneClockOf(runtime);
        /** 装配出来的灯：id → {target, data, x, y} */
        this.rigLights = new Map();
        /** 每个场景自己的状态：舞台 → newSceneState() */
        this.scenes = new Map();
        /** 角色身上的灯的渐变：`角色\0件\0键` → {target, stage, itemId, key, kind, from, to, t0, dur, resolve?} */
        this.rigTweens = new Map();
        /** 角色身上的灯的「闪一下」：rigLightKey → {target, stage, t0} */
        this.rigFlash = new Map();
        /** 角色的受光 / 挡光的渐变：`角色\0键` → {target, stage, key, from, to, t0, dur, resolve?} */
        this.matTweens = new Map();
        this.lastLights = [];
        this._lightsDirty = true;
        this._signature = [];
        this._sceneSignature = [];
        this._stageParamsFor = -1;
        /** 每个角色的材质（挡光方式要用）：target → 数据 */
        this.materials = new Map();
        /** 挡光形状的缓存：target → {key, polygons} */
        this._occluderCache = new Map();
        this._occluderList = [];
        this._occluderRev = 0;
        this._prepared = {rev: -1, view: '', extra: 0, list: []};
        /** 每个角色交给渲染器的「贴着表面 / 立着」，变了才重交 */
        this._backs = new WeakMap();
        /** 交给渲染器的法线贴图：皮肤 id → data URL */
        this._skinNormals = new Map();
        /** 场景里摆的灯合并过默认值的样子：存档里的原件 → 冻结的对象（原件不换就一直用同一个） */
        this._mergedLamps = new WeakMap();
        /** 亮度读数按「角色 + 帧」记着：帽子和读数同一帧只算一次 */
        this._brightness = new WeakMap();
        this._stepNo = 0;
        this._view = 'side';
        /** 编辑器悬停预览：不进存档、不进撤销，和积木的临时改动分开 */
        this._preview = {light: null, scene: null};
        this._readScene = createSceneReader(SCENE_NS, SCENE_DEFAULTS);
        this.lightRig = null;
        this.materialRig = null;
        /** 最近一次「没做成」的原因，调试面板拿去显示。 */
        this.note = '';

        this._stop = () => this.resetOverrides();
        this._loaded = () => this.onProjectLoaded();
        this._switched = () => {
            /*
             * 切到一个场景 = 它从头开始（「重新开始本场景」走的也是这个事件）：它那一份积木改动
             * 清掉——画面、积木放的灯、它的角色身上被积木改过的灯和受光。别的场景的不动。
             * 离开的那个场景回了休眠，它那一份在下一步由 beginStep 丢掉。
             */
            const stage = this.foregroundStage();
            this.clearScene(stage);
            this.clearTargets(target => inScene(target, stage));
        };
        runtime.on('PROJECT_STOP_ALL', this._stop);
        runtime.on('PROJECT_LOADED', this._loaded);
        runtime.on('SCENE_SWITCHED', this._switched);
        this._migrate(true);
    }

    /** rig-sync 建好之后交进来：渐变要往它们的覆盖里写。 */
    attach ({lightRig, materialRig}) {
        this.lightRig = lightRig;
        this.materialRig = materialRig;
    }

    get pipeline () {
        return this.runtime.renderer?.lighting ?? null;
    }

    get supported () {
        return Boolean(this.pipeline?.supported);
    }

    /* ---------------------------------------------------------------- 场景 */

    /** 画出来的那个场景的舞台。 */
    foregroundStage () {
        const rt = this.runtime;
        return rt.getForegroundStage?.() ?? rt.getTargetForStage?.() ?? null;
    }

    /** 这个角色所在场景的舞台（积木里用：线程在跑哪个场景就是哪个）。 */
    stageFor (target) {
        const rt = this.runtime;
        return (target && rt.getStageForTarget?.(target)) ?? rt.getTargetForStage?.() ?? null;
    }

    stateOf (stage) {
        let st = this.scenes.get(stage);
        if (!st) {
            st = newSceneState();
            this.scenes.set(stage, st);
        }
        return st;
    }

    /** 这个场景的引擎时间（秒）。 */
    now (stage) {
        return this.clock.now(stage);
    }

    /** 舞台那一节存的（合并过默认值）。 */
    sceneData (stage) {
        return this._readScene(stage);
    }

    /** 这个场景现在生效的设置：存档那份，盖上积木的改动。 */
    scene (stage = this.foregroundStage()) {
        const st = this.scenes.get(stage);
        const data = this._readScene(stage);
        return st && Object.keys(st.override).length ? {...data, ...st.override} : data;
    }

    /** 视角：`side` | `topdown` | `oblique`。 */
    viewOf (stage = this.foregroundStage()) {
        return sceneViewOf(this.runtime, stage);
    }

    /** 积木改画面：盖在舞台那份上，停止时清掉。这几项正在进行的渐变作废（等它的积木放行）。 */
    setScene (stage, patch) {
        const st = this.stateOf(stage);
        for (const key of Object.keys(patch)) {
            dropTween(st.tweens, key);
        }
        // 渐变到某个风格时挂着的「结束时再切」：直接设了开关，就不该再被它改回去
        if ('film' in patch) {
            dropTween(st.tweens, FILM_TIMER);
        }
        if ('sun' in patch && st.tweens.get('sunIntensity')?.done) {
            dropTween(st.tweens, 'sunIntensity');
        }
        Object.assign(st.override, patch);
    }

    /**
     * 在几秒内把画面的一项变过去。
     * @param {object} stage 舞台
     * @param {string} key 哪一项
     * @param {*} to 变成多少（颜色是 `#rrggbb`）
     * @param {number} seconds 几秒
     * @param {{done?: function, wait?: boolean}} [opts] done：变完之后做什么；wait：回一个等它变完的 Promise
     * @returns {?Promise} 要等的话是 Promise；马上就到位了是 null
     */
    fadeScene (stage, key, to, seconds, {done, wait} = {}) {
        const st = this.stateOf(stage);
        const from = this.scene(stage)[key];
        if (!(seconds > 0)) {
            dropTween(st.tweens, key);
            st.override[key] = to;
            done?.(st);
            return null;
        }
        const kind = STYLE_COLOR_KEYS.includes(key) ? 'color' : (ANGLE_KEYS.has(key) ? 'angle' : 'number');
        return putTween(st.tweens, key, {
            kind, from: kind === 'color' ? String(from) : num(from), to: kind === 'color' ? String(to) : num(to),
            t0: this.now(stage), dur: seconds, done
        }, wait);
    }

    /**
     * 换成一种风格：马上换，或者在几秒内整套渐变过去。
     * @param {object} stage 舞台
     * @param {{id: string, patch: object}} style 风格
     * @param {number} [seconds] 几秒；0 就是马上
     * @returns {?Promise} 渐变的话是「整套变完」的 Promise；马上换是 null
     */
    applyStyle (stage, style, seconds = 0) {
        const st = this.stateOf(stage);
        const patch = style.patch || {};
        // 上一次渐变留下的计时作废：等它的积木放行，以这一次为准
        dropTween(st.tweens, STYLE_TIMER);
        dropTween(st.tweens, FILM_TIMER);
        if (!(seconds > 0)) {
            const values = {};
            for (const key of STYLE_KEYS) {
                if (key in patch) {
                    values[key] = patch[key];
                }
            }
            this.setScene(stage, {...values, style: style.id});
            return null;
        }
        const now = this.scene(stage);
        st.override.style = style.id;
        const sunOn = Boolean(now.sun);
        const wantSun = 'sun' in patch ? Boolean(patch.sun) : sunOn;
        for (const key of STYLE_KEYS) {
            if (!(key in patch) || key === 'sun' || key === 'film') {
                continue;
            }
            if (key.startsWith('sun') && !sunOn && wantSun) {
                // 日月光本来关着：颜色、方向、高度直接到位，只有强度从 0 起
                if (key === 'sunIntensity') {
                    st.override.sunIntensity = 0;
                    this.fadeScene(stage, key, patch[key], seconds);
                } else {
                    dropTween(st.tweens, key);
                    st.override[key] = patch[key];
                }
                continue;
            }
            if (key.startsWith('sun') && !wantSun) {
                continue;
            }
            this.fadeScene(stage, key, patch[key], seconds);
        }
        if (wantSun && !sunOn) {
            st.override.sun = true;
            if (!('sunIntensity' in patch)) {
                const target = num(now.sunIntensity, 50);
                st.override.sunIntensity = 0;
                this.fadeScene(stage, 'sunIntensity', target, seconds);
            }
        } else if (!wantSun && sunOn) {
            // 要关的最后关：先把强度降到 0，关掉之后把强度放回去（下次打开不是 0）
            const keep = num(now.sunIntensity, 50);
            this.fadeScene(stage, 'sunIntensity', 0, seconds, {done: state => {
                state.override.sun = false;
                state.override.sunIntensity = keep;
            }});
        }
        const t0 = this.now(stage);
        if ('film' in patch && Boolean(patch.film) !== Boolean(now.film)) {
            // 电影感是换一条色调曲线，没有中间值：结束时切。借一条不改值的渐变来计时
            putTween(st.tweens, FILM_TIMER, {kind: 'number', from: 0, to: 1, t0, dur: seconds, hidden: true, done: state => {
                state.override.film = Boolean(patch.film);
            }}, false);
        }
        return putTween(st.tweens, STYLE_TIMER, {kind: 'number', from: 0, to: 1, t0, dur: seconds, hidden: true}, true);
    }

    /** 画面闪一下：环境光上加一层这个颜色，很快落回去。 */
    flashScene (stage, color) {
        const st = this.stateOf(stage);
        st.sceneFlash = {color: hexToRgb(color), t0: this.now(stage)};
    }

    /** 在一点闪一下：一团临时的光，亮完自己消失。 */
    flashAt (stage, x, y, color, radius) {
        const st = this.stateOf(stage);
        st.flashes.push({x, y, color: hexToRgb(color), radius: Math.max(1, radius), t0: this.now(stage)});
        // 太多了就顶掉最早的
        if (st.flashes.length > LIMITS.flashes) {
            st.flashes.splice(0, st.flashes.length - LIMITS.flashes);
        }
    }

    /* ---------------------------------------------------------------- 场景里的灯 */

    /** 舞台那一节里摆的灯（存档里的原件）。 */
    _editorLamps (stage) {
        const list = this._readScene(stage).lights;
        return Array.isArray(list) ? list : [];
    }

    _hasEditorLamp (stage, st, name) {
        return !st.removed.has(name) &&
            this._editorLamps(stage).some(d => d && typeof d === 'object' && String(d.name ?? '') === name);
    }

    /**
     * 这个场景里的灯：编辑器摆的（盖上积木的改动；被积木删掉的不算）在前，积木放的在后。
     * @param {object} stage 舞台
     * @returns {Array<{name: string, placed: boolean, data: object}>} 灯
     */
    sceneLamps (stage) {
        const st = this.scenes.get(stage);
        const out = [];
        for (const raw of this._editorLamps(stage)) {
            if (!raw || typeof raw !== 'object') {
                continue;
            }
            const name = String(raw.name ?? '');
            if (st && st.removed.has(name)) {
                continue;
            }
            let merged = this._mergedLamps.get(raw);
            if (!merged) {
                merged = Object.freeze({...SCENE_LIGHT_DEFAULTS, ...raw});
                this._mergedLamps.set(raw, merged);
            }
            const patch = st ? st.patches.get(name) : null;
            out.push({name, placed: false, data: patch ? {...merged, ...patch} : merged});
        }
        if (st) {
            for (const [name, lamp] of st.placed) {
                if (!lamp.data) {
                    lamp.data = {...lamp.base, ...lamp.changes, name, on: lamp.changes.on !== false, x: lamp.x, y: lamp.y};
                }
                out.push({name, placed: true, data: lamp.data});
            }
        }
        return out;
    }

    /** 这个场景里叫这个名字的灯（重名的全算）。 */
    lampsNamed (stage, name) {
        return this.sceneLamps(stage).filter(l => l.name === name);
    }

    /**
     * 放一盏有名字的灯。
     *
     * 名字就是那一盏：积木已经放过同名的，就是改它——同一个预设只挪位置（改过的值、渐变、开没开都
     * 不动），换了预设才换成新的那一套（积木改过的值照样留着）。放在重复执行里、重跑一遍初始化，
     * 都不会越放越多。编辑器里摆的同名的灯不归这一块管，不会被它换掉。
     * 名额满了，最早放的那一盏退场。
     */
    placeLamp (stage, name, x, y, preset) {
        const st = this.stateOf(stage);
        const had = st.placed.get(name);
        if (had) {
            had.x = x;
            had.y = y;
            if (had.preset !== preset.id) {
                had.preset = preset.id;
                had.base = {...SCENE_LIGHT_DEFAULTS, ...preset.patch};
            }
            had.data = null;
            this._lightsDirty = true;
            return;
        }
        if (st.placed.size >= LIMITS.placed) {
            const first = st.placed.keys().next().value;
            st.placed.delete(first);
            if (!this._hasEditorLamp(stage, st, first)) {
                this._forgetLamp(st, first);
            }
            this.note = `积木放的灯超过 ${LIMITS.placed} 盏，最早放的「${first}」退场了`;
        }
        st.placed.set(name, {preset: preset.id, base: {...SCENE_LIGHT_DEFAULTS, ...preset.patch}, changes: {}, x, y, data: null});
        this._lightsDirty = true;
    }

    /** 这个名字上挂着的渐变和闪光都不要了（等它的积木放行）。 */
    _forgetLamp (st, name) {
        for (const key of [...st.lampTweens.keys()]) {
            if (key.startsWith(`${name}\u0000`)) {
                dropTween(st.lampTweens, key);
            }
        }
        st.lampFlash.delete(name);
    }

    /** 改场景里叫这个名字的灯。`keepTween` 是渐变自己在写，不作废渐变。 */
    patchLamp (stage, name, patch, keepTween = false) {
        const st = this.stateOf(stage);
        if (!keepTween) {
            for (const key of Object.keys(patch)) {
                dropTween(st.lampTweens, `${name}\u0000${key}`);
            }
        }
        const placed = st.placed.get(name);
        if (placed) {
            const {x, y, ...rest} = patch;
            if (typeof x === 'number') {
                placed.x = x;
            }
            if (typeof y === 'number') {
                placed.y = y;
            }
            if (Object.keys(rest).length) {
                placed.changes = {...placed.changes, ...rest};
            }
            placed.data = null;
        }
        if (this._hasEditorLamp(stage, st, name)) {
            st.patches.set(name, {...(st.patches.get(name) || {}), ...patch});
        }
        this._lightsDirty = true;
    }

    /** @returns {?Promise} 要等的话是 Promise */
    fadeLamp (stage, name, key, to, seconds) {
        const lamp = this.lampsNamed(stage, name)[0];
        if (!lamp) {
            return null;
        }
        if (!(seconds > 0)) {
            this.patchLamp(stage, name, {[key]: to});
            return null;
        }
        const st = this.stateOf(stage);
        return putTween(st.lampTweens, `${name}\u0000${key}`, {
            name, key, kind: ANGLE_KEYS.has(key) ? 'angle' : 'number', from: num(lamp.data[key]), to: num(to), t0: this.now(stage), dur: seconds
        }, true);
    }

    flashLamp (stage, name) {
        this.stateOf(stage).lampFlash.set(name, this.now(stage));
    }

    /** 删掉：积木放的真删；编辑器摆的这次运行里当它不存在，停止后回来。 */
    removeLamp (stage, name) {
        const st = this.stateOf(stage);
        this._forgetLamp(st, name);
        st.placed.delete(name);
        st.patches.delete(name);
        if (this._editorLamps(stage).some(d => d && typeof d === 'object' && String(d.name ?? '') === name)) {
            st.removed.add(name);
        }
        this._lightsDirty = true;
    }

    /** 删掉全部积木放的灯（编辑器摆的不动）。 */
    removePlaced (stage) {
        const st = this.scenes.get(stage);
        if (!st) {
            return;
        }
        for (const name of [...st.placed.keys()]) {
            st.placed.delete(name);
            if (!this._hasEditorLamp(stage, st, name)) {
                this._forgetLamp(st, name);
            }
        }
        this._lightsDirty = true;
    }

    /** 清掉积木对这盏灯的全部改动；积木放的灯回到放下时预设的值（位置不动）。删掉的不会因此回来。 */
    resetLamp (stage, name) {
        const st = this.scenes.get(stage);
        if (!st) {
            return;
        }
        this._forgetLamp(st, name);
        st.patches.delete(name);
        const placed = st.placed.get(name);
        if (placed) {
            placed.changes = {};
            placed.data = null;
        }
        this._lightsDirty = true;
    }

    /* ---------------------------------------------------------------- 角色身上的灯和材质 */

    setLight (id, record) {
        this.rigLights.set(id, record);
        this._lightsDirty = true;
    }

    removeLight (id) {
        if (this.rigLights.delete(id)) {
            this._lightsDirty = true;
        }
        this.rigFlash.delete(id);
    }

    /** 这盏灯这一刻在舞台上的位置（挂点算出来的）。 */
    rigLightPosition (target, itemId) {
        const record = this.rigLights.get(rigLightKey(target, itemId));
        return record ? {x: record.x, y: record.y} : null;
    }

    /** @returns {?Promise} 要等的话是 Promise */
    fadeRigLight (target, item, key, to, seconds) {
        const id = `${target.id}\u0000${item.id}\u0000${key}`;
        if (!(seconds > 0)) {
            dropTween(this.rigTweens, id);
            this.lightRig.override(target, {[key]: to}, item.id);
            return null;
        }
        const stage = this.stageFor(target);
        return putTween(this.rigTweens, id, {
            target, stage, itemId: item.id, key, kind: ANGLE_KEYS.has(key) ? 'angle' : 'number',
            from: num(item[key]), to: num(to), t0: this.now(stage), dur: seconds
        }, true);
    }

    /** 这盏灯的这一项被直接设了：正在进行的渐变作废。 */
    cancelRigTween (target, itemId, key) {
        dropTween(this.rigTweens, `${target.id}\u0000${itemId}\u0000${key}`);
    }

    flashRigLight (target, itemId) {
        const stage = this.stageFor(target);
        this.rigFlash.set(rigLightKey(target, itemId), {target, stage, t0: this.now(stage)});
        this._lightsDirty = true;
    }

    /** 清掉这只角色这盏灯上的渐变和闪光（覆盖由调用方在 rig-sync 那边清）。 */
    clearRigLight (target, itemId) {
        const prefix = `${target.id}\u0000${itemId}\u0000`;
        for (const key of [...this.rigTweens.keys()]) {
            if (key.startsWith(prefix)) {
                dropTween(this.rigTweens, key);
            }
        }
        this.rigFlash.delete(rigLightKey(target, itemId));
        this._lightsDirty = true;
    }

    /** @returns {?Promise} 要等的话是 Promise */
    fadeMaterial (target, key, from, to, seconds) {
        const id = `${target.id}\u0000${key}`;
        if (!(seconds > 0)) {
            dropTween(this.matTweens, id);
            this.materialRig.override(target, {[key]: to});
            return null;
        }
        const stage = this.stageFor(target);
        return putTween(this.matTweens, id, {target, stage, key, kind: 'number', from: num(from), to: num(to), t0: this.now(stage), dur: seconds}, true);
    }

    cancelMaterialTween (target, key) {
        dropTween(this.matTweens, `${target.id}\u0000${key}`);
    }

    setMaterial (target, d) {
        if (d) {
            this.materials.set(target, d);
        } else {
            this.materials.delete(target);
        }
        this._applyDrawable(target, d, d ? castOf(target, d, this._view) : null);
        if (d) {
            this._applyNormals(target, d);
        }
    }

    /**
     * 这个角色的法线贴图交给渲染器。
     *
     * 贴图存在各张造型自己那一层（或它的文件夹那一层：一组造型共用一张），所以每一张造型各问
     * 一遍逐层覆盖的结果。皮肤是整个角色共用的（克隆体也是那几张），交一次就够；角色或克隆体
     * 被删时不收回——别的克隆体还穿着同一张皮。
     */
    _applyNormals (target, d) {
        const costumes = target?.sprite?.costumes;
        if (!Array.isArray(costumes)) {
            return;
        }
        const current = costumes[target.currentCostume];
        for (const costume of costumes) {
            // 现在穿着的这张直接用同步层给的（含积木的临时改动），别的造型读存档
            const data = costume === current ? d : objectDataForCostume(target, costume, MATERIAL_NS, MATERIAL_DEFAULTS);
            this._setSkinNormal(costume.skinId, typeof data.normalMap === 'string' ? data.normalMap : '');
        }
    }

    _setSkinNormal (skinId, url) {
        if (!Number.isInteger(skinId) || (this._skinNormals.get(skinId) || '') === url) {
            return;
        }
        const p = this.pipeline;
        if (!url) {
            this._skinNormals.delete(skinId);
            p?.setNormalMap(skinId, null);
            return;
        }
        this._skinNormals.set(skinId, url);
        decodeMap(url).then(image => {
            if (this._skinNormals.get(skinId) === url) {
                this.pipeline?.setNormalMap(skinId, image);
            }
        }).catch(() => {
            if (this._skinNormals.get(skinId) === url) {
                this._skinNormals.delete(skinId);
            }
        });
    }

    /**
     * 把材质交给渲染器。「贴着表面」= 贴着后墙或地面、自己不按物体挡光：只有这些接收悬空物体的
     * 影子（一根柱子的影子落在它身后的墙上，不落在旁边另一个物体身上）。立着的（斜俯视）按
     * 脚下那块地取光。
     */
    _applyDrawable (target, d, cast) {
        const upright = Boolean(d && cast && standsUp(d, cast, this._view));
        const back = !cast || (!upright && cast.kind !== 'object' && num(d.lift) <= 0);
        this._backs.set(target, {back, upright});
        const p = this.pipeline;
        if (!p || !Number.isInteger(target?.drawableID)) {
            return;
        }
        p.setDrawable(target.drawableID, d ? {
            receive: num(d.receive, 100) / 100,
            relief: num(d.relief, 100) / 100,
            emission: num(d.emission, 0) / 100,
            local: num(d.receiveLights, 100) / 100,
            shadow: d.shadow,
            back,
            upright,
            // 法线贴图的强度并进了立体感：着色器里两个数相乘，这一个恒为 1
            normal: 1,
            flipY: Boolean(d.normalFlipY)
        } : null);
    }

    /* ---------------------------------------------------------------- 停止、读档 */

    /** 清掉一个场景里积木的全部改动（等渐变的积木全部放行）。 */
    clearScene (stage) {
        const st = this.scenes.get(stage);
        if (st) {
            settleState(st);
            this.scenes.set(stage, newSceneState());
        }
        this._lightsDirty = true;
    }

    /**
     * 清掉一批角色身上积木的改动：灯和受光的临时覆盖、渐变、闪光（等渐变的积木放行）。
     * @param {(target) => boolean} pick 清不清这一只
     */
    clearTargets (pick) {
        for (const tweens of [this.rigTweens, this.matTweens]) {
            for (const [id, tween] of tweens) {
                if (pick(tween.target)) {
                    tweens.delete(id);
                    settle(tween);
                }
            }
        }
        for (const [id, flash] of this.rigFlash) {
            if (pick(flash.target)) {
                this.rigFlash.delete(id);
            }
        }
        this.lightRig?.clearOverridesWhere?.(pick);
        this.materialRig?.clearOverridesWhere?.(pick);
        this._lightsDirty = true;
    }

    _clearAll () {
        for (const st of this.scenes.values()) {
            settleState(st);
        }
        this.scenes.clear();
        clearTweens(this.rigTweens);
        clearTweens(this.matTweens);
        this.rigFlash.clear();
        this._lightsDirty = true;
    }

    /** 停止：所有场景里积木的改动、渐变、闪光全部清掉。 */
    resetOverrides () {
        this._clearAll();
    }

    onProjectLoaded () {
        this._clearAll();
        this._preview = {light: null, scene: null};
        this._migrate(true);
    }

    /**
     * 旧版的数据升到当前版本：每份存档第一次被看到时做一次（migrateStore 自己记着看过哪些）。
     * @param {boolean} [everywhere] 连不在场上的场景一起扫（装载时）；每步只看场上的，够便宜
     */
    _migrate (everywhere = false) {
        const rt = this.runtime;
        let all = null;
        if (everywhere) {
            try {
                all = rt.scenes?.allOriginalTargets?.() ?? null;
            } catch {
                all = null;
            }
        }
        let changed = false;
        for (const target of all || rt.targets || []) {
            if (target && target.isOriginal !== false && migrateStore(target)) {
                changed = true;
            }
        }
        if (changed) {
            // 直接改了存档：让宿主把版本号推上去，读的缓存才会失效
            globalThis.__gandi3Engine?.debug?.notify?.();
        }
    }

    /* ---------------------------------------------------------------- 编辑器预览 */

    /**
     * 编辑器悬停预览：临时多画一盏灯（舞台坐标，字段同场景里的灯）。传 null 收回。
     * 不进存档、不进撤销，和积木的临时改动分开存：停止不清它。
     * @param {?object} data 灯
     */
    previewLight (data) {
        this._preview.light = data && typeof data === 'object' ? {...SCENE_LIGHT_DEFAULTS, ...data} : null;
        this._lightsDirty = true;
    }

    /**
     * 编辑器悬停预览：临时盖一层画面设置（只影响画出来的样子，积木读到的不变）。传 null 收回。
     * @param {?object} patch 场景设置
     */
    previewScene (patch) {
        this._preview.scene = patch && typeof patch === 'object' ? {...patch} : null;
    }

    /* ---------------------------------------------------------------- 每步 */

    /** 跑渐变。在 rig 同步之前调。 */
    beginStep () {
        this._stepNo++;
        this._migrate();

        const rt = this.runtime;
        const live = rt.targets || [];
        const fg = this.foregroundStage();
        for (const [stage, st] of this.scenes) {
            // 场景不在场上了（卸载、休眠）：它那一份丢掉
            if (stage !== fg && !live.includes(stage)) {
                settleState(st);
                this.scenes.delete(stage);
                continue;
            }
            this._runSceneTweens(stage, st);
        }
        this._runTargetTweens(this.rigTweens, (tween, value) => {
            this.lightRig.override(tween.target, {[tween.key]: value}, tween.itemId);
        }, live);
        this._runTargetTweens(this.matTweens, (tween, value) => {
            this.materialRig.override(tween.target, {[tween.key]: value});
        }, live);
        for (const [id, flash] of this.rigFlash) {
            if (!live.includes(flash.target)) {
                this.rigFlash.delete(id);
            }
        }
    }

    _runSceneTweens (stage, st) {
        const t = this.now(stage);
        for (const [key, tween] of st.tweens) {
            const k = Math.min(1, (t - tween.t0) / tween.dur);
            if (!tween.hidden) {
                st.override[key] = lerpValue(tween, k);
            }
            if (k >= 1) {
                st.tweens.delete(key);
                tween.done?.(st);
                settle(tween);
            }
        }
        for (const [id, tween] of st.lampTweens) {
            const k = Math.min(1, (t - tween.t0) / tween.dur);
            this.patchLamp(stage, tween.name, {[tween.key]: lerpValue(tween, k)}, true);
            if (k >= 1) {
                st.lampTweens.delete(id);
                settle(tween);
            }
        }
    }

    _runTargetTweens (tweens, write, live) {
        for (const [id, tween] of tweens) {
            // 角色、克隆体被删了：渐变不要了，等它的积木放行
            if (!live.includes(tween.target)) {
                tweens.delete(id);
                settle(tween);
                continue;
            }
            const k = Math.min(1, (this.now(tween.stage) - tween.t0) / tween.dur);
            write(tween, lerpValue(tween, k));
            if (k >= 1) {
                tweens.delete(id);
                settle(tween);
            }
        }
    }

    _sceneForPipeline (s, st, view, t) {
        const ambient = scaled(s.ambientColor, num(s.ambientIntensity, 100) / 100);
        if (st && st.sceneFlash) {
            const k = 1.5 * flashEnvelope(t - st.sceneFlash.t0, SCENE_FLASH_TAU);
            if (k < FLASH_FLOOR) {
                st.sceneFlash = null;
            } else {
                for (let i = 0; i < 3; i++) {
                    ambient[i] += st.sceneFlash.color[i] * k;
                }
            }
        }
        return {
            ambient,
            sky: scaled(s.skyColor, num(s.skyIntensity, 0) / 100),
            exposure: num(s.exposure, 100) / 100,
            bloom: num(s.bloom, 40) / 100,
            haze: num(s.mist, 0) / 100,
            vignette: num(s.vignette, 0) / 100,
            saturation: num(s.saturation, 100) / 100,
            contrast: num(s.contrast, 100) / 100,
            warmth: num(s.warmth, 0) / 100,
            tonemap: s.film ? 'film' : 'keep',
            relief: num(s.relief, 100) / 100,
            resolution: QUALITY[s.quality] ?? 0.5,
            // 存档里俯视叫 topdown（和物理的走法同一个词），渲染器管线里叫 top
            view: view === 'topdown' ? 'top' : view
        };
    }

    /**
     * 这个场景这一刻全部的灯，交给渲染器的样子（强度、光晕已经换成倍数，乘过闪烁和闪光；
     * 影子柔和已经换成发光体的半径）。
     * @param {object} stage 舞台
     * @param {object} [s] 这个场景生效的设置
     * @returns {Array<object>} 灯
     */
    /** 一段灯的着色器能不能用。能用返回代码（空串是不用），不能用返回 null，原因在 shaderProblem。 */
    checkLightShader (code) {
        this.shaderProblem = '';
        if (!code) return '';
        const lint = lintUserShader(code, /\bvec3\s+light\s*\(\s*Light\s+\w+\s*\)/, 'vec3 light(Light l)');
        if (lint) {
            this.shaderProblem = shaderProblemText([lint]);
            return null;
        }
        if (shaderQuarantined(code)) {
            this.shaderProblem = '上次用这段着色器时显卡出了问题，已停用';
            return null;
        }
        return code;
    }

    /**
     * 这盏灯现在用哪段着色器。写的是代码文件时跟着文件走：编辑器里改完存盘就变；
     * 改错了留着上一段能用的，原因读得到。
     */
    lightShaderOf (d) {
        if (!d.shaderFile) return d.shader || '';
        const holders = this._shaderFiles || (this._shaderFiles = new Map());
        let holder = holders.get(d.shaderFile);
        if (!holder || holder.base !== d.shader) {
            holder = {base: d.shader, code: d.shader || ''};
            holders.set(d.shaderFile, holder);
        }
        const next = shaderFileChanged(this.runtime, d.shaderFile, holder);
        if (next !== null) {
            const code = this.checkLightShader(next);
            if (code !== null) holder.code = code;
        }
        this.lastShaderCode = holder.code;
        return holder.code;
    }

    collectLights (stage, s = this.scene(stage)) {
        const st = this.stateOf(stage);
        const t = this.now(stage);
        const out = [];
        if (s.sun) {
            out.push({
                type: 'sun',
                color: hexToRgb(s.sunColor),
                intensity: num(s.sunIntensity, 50) / 100,
                direction: num(s.sunDirection, -40),
                elevation: num(s.sunElevation, 35),
                shadows: s.sunShadows !== false,
                // 影子柔和是百分比，100 = 2°
                softness: num(s.sunShadowSoftness, 100) / 50
            });
        }
        const add = (d, x, y, size, direction, seed, owner, gain) => {
            out.push({
                type: d.type === 'spot' ? 'spot' : 'point',
                x,
                y,
                color: hexToRgb(d.color),
                intensity: (num(d.intensity, 140) / 100) * flickerGain(d.flicker, t + seed, d.flickerSpeed, d.flickerAmount) * gain,
                radius: num(d.radius, 200) * size,
                falloff: num(d.falloff, 1),
                height: num(d.height, 80) * size,
                halo: num(d.halo, 0) / 100,
                direction,
                angle: num(d.angle, 50),
                softness: num(d.softness, 12),
                shadows: d.shadows !== false,
                // 影子柔和是百分比，100 = 发光体半径 10 个舞台单位
                sourceRadius: (num(d.shadowSoftness, 100) / 10) * size,
                shader: this.lightShaderOf(d),
                shaderParams: d.shaderParams || null,
                owner
            });
        };
        /** 开着的灯闪一下是 1 + 2e^…，关着的是 2e^…：闪完还是关着。 */
        const gainOf = (on, t0) => {
            let boost = 0;
            if (typeof t0 === 'number') {
                boost = 2 * flashEnvelope(t - t0, LIGHT_FLASH_TAU);
                if (boost < FLASH_FLOOR) {
                    boost = -1;
                }
            }
            return {gain: (on ? 1 : 0) + Math.max(0, boost), over: boost < 0};
        };
        for (const [id, {target, data, x, y}] of this.rigLights) {
            if (!inScene(target, stage)) {
                continue;
            }
            const flash = this.rigFlash.get(id);
            const {gain, over} = gainOf(data.on !== false, flash ? flash.t0 : null);
            if (over) {
                this.rigFlash.delete(id);
            }
            if (gain <= 0) {
                continue;
            }
            const size = Math.abs(num(target.size, 100)) / 100;
            add(data, x, y, size, data.type === 'spot' ? spotDirection(target, data) : 90,
                target.id.charCodeAt(target.id.length - 1) % 7, target.id, gain);
        }
        let seed = 0;
        for (const {name, data} of this.sceneLamps(stage)) {
            const {gain, over} = gainOf(data.on !== false, st.lampFlash.has(name) ? st.lampFlash.get(name) : null);
            if (over) {
                st.lampFlash.delete(name);
            }
            seed++;
            if (gain <= 0) {
                continue;
            }
            // 场景里的灯方向就是舞台上的方向
            add(data, num(data.x), num(data.y), 1, num(data.direction, 180), seed, null, gain);
        }
        for (let i = st.flashes.length - 1; i >= 0; i--) {
            const f = st.flashes[i];
            const k = 3 * flashEnvelope(t - f.t0, POINT_FLASH_TAU);
            if (k < FLASH_FLOOR) {
                st.flashes.splice(i, 1);
                continue;
            }
            out.push({
                type: 'point', x: f.x, y: f.y, color: f.color, intensity: k, radius: f.radius, falloff: 1, height: 60,
                halo: 0.8, direction: 90, angle: 50, softness: 12, shadows: true, sourceRadius: 20, owner: null
            });
        }
        return out;
    }

    /** 和上一步一模一样就不交：静止的画面不该每帧重画。 */
    _sameAsLast (lights) {
        const sig = this._signature;
        let i = 0;
        let same = true;
        const put = v => {
            if (sig[i] !== v) {
                same = false;
                sig[i] = v;
            }
            i++;
        };
        put(lights.length);
        for (const l of lights) {
            put(l.shader);
            put(l.shaderParams ? l.shaderParams.join() : '');
            put(l.x);
            put(l.y);
            put(l.intensity);
            put(l.radius);
            put(l.falloff);
            put(l.height);
            put(l.halo);
            put(l.direction);
            put(l.angle);
            put(l.softness);
            put(l.elevation);
            put(l.color[0]);
            put(l.color[1]);
            put(l.color[2]);
            put(l.type);
            put(l.shadows);
            put(l.sourceRadius);
            put(l.owner);
        }
        if (sig.length !== i) {
            same = false;
            sig.length = i;
        }
        return same;
    }

    /** 场景设置和上一次交的一样吗（逐项比，顺手记下这一次的）。 */
    _sameScene (scene, on) {
        const sig = this._sceneSignature;
        const now = [
            on, ...scene.ambient, ...scene.sky, scene.exposure, scene.bloom, scene.haze, scene.vignette, scene.saturation,
            scene.contrast, scene.warmth, scene.tonemap, scene.relief, scene.resolution, scene.view
        ];
        let same = sig.length === now.length;
        for (let i = 0; i < now.length; i++) {
            if (sig[i] !== now[i]) {
                same = false;
                sig[i] = now[i];
            }
        }
        sig.length = now.length;
        return same;
    }

    /** 把前台场景这一刻的样子交给渲染器。在 rig 同步之后调。 */
    flush () {
        const stage = this.foregroundStage();
        if (!stage) {
            return;
        }
        const st = this.stateOf(stage);
        const p = this.pipeline;
        let s = this.scene(stage);
        if (this._preview.scene) {
            s = {...s, ...this._preview.scene};
        }
        const view = this.viewOf(stage);
        if (view !== this._view) {
            // 换了视角：立不立着、怎么挡光全变了，整个重交
            this._view = view;
            this._occluderCache.clear();
            this._occludersSent = false;
            for (const [target, d] of this.materials) {
                this._applyDrawable(target, d, castOf(target, d, view));
            }
        }
        const on = s.on !== false;
        if (p) {
            const forPipeline = this._sceneForPipeline(s, st, view, this.now(stage));
            if (!this._sameScene(forPipeline, on)) {
                p.setScene(forPipeline);
                p.setEnabled(on);
                this._lightsDirty = true;
            }
            // 舞台背景是一整张图，边缘不该有立体感
            if (Number.isInteger(stage.drawableID) && this._stageParamsFor !== stage.drawableID) {
                this._stageParamsFor = stage.drawableID;
                p.setDrawable(stage.drawableID, {receive: 1, relief: 0, emission: 0});
            }
        }
        if (!on) {
            this.lastLights = [];
            return;
        }
        this._flushOccluders(p, stage);
        const lights = this.collectLights(stage, s);
        if (this._preview.light && this._preview.light.on !== false) {
            const d = this._preview.light;
            lights.push({
                type: d.type === 'spot' ? 'spot' : 'point', x: num(d.x), y: num(d.y), color: hexToRgb(d.color),
                intensity: num(d.intensity, 140) / 100, radius: num(d.radius, 200), falloff: num(d.falloff, 1), height: num(d.height, 80),
                halo: num(d.halo, 0) / 100, direction: num(d.direction, 180), angle: num(d.angle, 50), softness: num(d.softness, 12),
                shadows: d.shadows !== false, sourceRadius: num(d.shadowSoftness, 100) / 10, owner: null
            });
        }
        // 写了着色器的灯每帧都在变：光要重画，帧不能省
        if (p && lights.some(l => l.shader)) {
            p.setShaderTime?.(this.now(stage));
            this.runtime.requestRedraw?.();
            if (this.runtime.renderer) this.runtime.renderer.dirty = true;
        }
        if (!this._lightsDirty && this._sameAsLast(lights)) {
            return;
        }
        this._lightsDirty = false;
        this._sameAsLast(lights);
        this.lastLights = lights;
        if (p && p.enabled) {
            p.setLights(lights);
        }
    }

    /** 挡光的形状：只重算动过的角色，全都没变就不交给渲染器。只算前台场景的角色。 */
    _flushOccluders (p, stage) {
        const renderer = this.runtime.renderer;
        const live = this.runtime.targets || [];
        let changed = false;
        const seen = new Set();
        for (const [target, d] of this.materials) {
            if (!live.includes(target)) {
                this.materials.delete(target);
                continue;
            }
            if (!inScene(target, stage)) {
                continue;
            }
            const cast = castOf(target, d, this._view);
            // 加了或删了碰撞体、物理改成了静止刚体：它是不是贴着表面、立不立着也可能跟着变
            const upright = standsUp(d, cast, this._view);
            const back = !upright && cast.kind !== 'object' && num(d.lift) <= 0;
            const was = this._backs.get(target);
            if (!was || was.back !== back || was.upright !== upright) {
                this._applyDrawable(target, d, cast);
            }
            if (cast.kind === 'none' || target.visible === false) {
                continue;
            }
            seen.add(target);
            const key = `${cast.kind}|${cast.shape}|${cast.z0}|${cast.z1}|${cast.upright}|${cast.thickness}|${target.x}|${target.y}|${target.direction}|` +
                `${target.size}|${target.rotationStyle}|${target.currentCostume}|${storeVersionOf(target)}`;
            const had = this._occluderCache.get(target);
            /*
             * 造型的画本身变了（画板里改了一笔、矢量图刚加载完、扭曲类特效）：轮廓和包围盒跟着变，
             * 上面那串键里看不出来。渲染器给每个 drawable 记着一个「外形第几版」，对一下。
             */
            const drawable = renderer && renderer._allDrawables ? renderer._allDrawables[target.drawableID] : null;
            const shapeGen = () => (drawable && typeof drawable._collisionGen === 'number' ? drawable._collisionGen : 0);
            if (had && had.key === key && had.gen === shapeGen()) {
                continue;
            }
            const polygons = occludersOf(target, cast.shape, renderer);
            // 取轮廓这一下自己可能把版本推一格（矢量图换一档清晰度）：记取完之后的
            const gen = shapeGen();
            if (!had && polygons.length === 0) {
                // 一直没有挡光形状的角色不算变化。按造型轮廓的，造型可能还没画出来（刚装载），
                // 不记这一步的结果，下一步再取
                this._occluderCache.set(target, {key: cast.shape === 'costume' ? '' : key, gen, polygons, cast});
                continue;
            }
            // 造型轮廓取空了（造型还没画出来）：下一步接着取
            this._occluderCache.set(target, {key: polygons.length || cast.shape !== 'costume' ? key : '', gen, polygons, cast,
                base: cast.upright ? groundOf(target, polygons, renderer) : null});
            changed = true;
        }
        for (const [target, had] of this._occluderCache) {
            if (!seen.has(target)) {
                this._occluderCache.delete(target);
                if (had.polygons.length) {
                    changed = true;
                }
            }
        }
        if (!changed && this._occludersSent) {
            return;
        }
        this._occludersSent = true;
        const list = this._occluderList;
        list.length = 0;
        for (const [target, {polygons, cast, base}] of this._occluderCache) {
            for (const points of polygons) {
                list.push({owner: target.id, points, kind: cast.kind, z0: cast.z0, z1: cast.z1, upright: cast.upright, base,
                    thickness: cast.thickness});
            }
        }
        this._occluderRev++;
        p?.setOccluders(list);
    }

    /* ---------------------------------------------------------------- 读数 */

    /** 取样用的挡光体：自己这份，加上别的来源（瓦片地图）交给渲染器的。 */
    _samplingOccluders () {
        const p = this.pipeline;
        // 别的来源的挡光体只有渲染器那里有一份；管线以后给一个公开的读口子之前先这样取
        const extra = p && p._extraOccluders instanceof Map ? p._extraOccluders : null;
        let extraSize = 0;
        if (extra) {
            for (const list of extra.values()) {
                extraSize += list.length;
            }
        }
        const prepared = this._prepared;
        if (prepared.rev === this._occluderRev && prepared.view === this._view && prepared.extra === extraSize) {
            return prepared.list;
        }
        let all = this._occluderList;
        if (extraSize) {
            all = all.slice();
            for (const list of extra.values()) {
                for (const o of list) {
                    all.push(o);
                }
            }
        }
        this._prepared = {rev: this._occluderRev, view: this._view, extra: extraSize, list: prepareOccluders(all, this._view)};
        return this._prepared.list;
    }

    /**
     * 这只角色所在的地方有多亮（0 全黑，100 相当于白色环境光，可以超过）。算墙体和物体的影子。
     * 浏览器画不了光照时照算：玩法不该跟着画面一起没。
     * 同一帧里同一只角色只算一次：帽子「当我这里的亮度 …」和读数共用。
     * @param {object} target 角色或克隆体
     * @returns {number} 亮度
     */
    brightnessOf (target) {
        const hit = this._brightness.get(target);
        // 同一帧里它自己挪了地方（「移到 x y」之后马上读）就重算：读到的该是新位置的
        if (hit && hit.step === this._stepNo && hit.x === target.x && hit.y === target.y) {
            return hit.value;
        }
        const value = this._measure(target);
        this._brightness.set(target, {step: this._stepNo, x: target.x, y: target.y, value});
        return value;
    }

    _measure (target) {
        const stage = this.stageFor(target);
        const s = this.scene(stage);
        if (s.on === false) {
            return 100;
        }
        const fg = stage === this.foregroundStage();
        const view = this.viewOf(stage);
        // 前台场景用这一帧已经汇总好的；后台场景现算（那里没有画面，也就没有现成的）
        let lights = fg ? this.lastLights : this.collectLights(stage, s);
        const p = this.pipeline;
        if (fg && p && p._extraLights instanceof Map && p._extraLights.size) {
            lights = lights.slice();
            for (const list of p._extraLights.values()) {
                for (const l of list) {
                    lights.push({...l, color: l.color || [1, 1, 1], intensity: num(l.intensity, 1), falloff: num(l.falloff, 1), height: num(l.height, 80)});
                }
            }
        }
        const flags = this._backs.get(target) || {back: true, upright: false};
        let x = num(target.x);
        let y = num(target.y);
        if (flags.upright) {
            // 立着的按脚下那块地取光（和渲染器给它取光的那一点一样）
            try {
                const bounds = this.runtime.renderer.getBounds(target.drawableID);
                if (bounds && Number.isFinite(bounds.bottom)) {
                    y = bounds.bottom + 2;
                    x = (bounds.left + bounds.right) / 2;
                }
            } catch {
                // 造型还没画出来：就用角色的位置
            }
        }
        const st = this.scenes.get(stage);
        // 给一份拷贝：算亮度不该顺手把「画面闪一下」收掉
        const forPipeline = this._sceneForPipeline(s, st ? {sceneFlash: st.sceneFlash} : null, view, this.now(stage));
        return brightnessAt({
            at: {x, y, owner: target.id, back: flags.back},
            view,
            ambient: forPipeline.ambient,
            sky: forPipeline.sky,
            lights,
            occluders: fg ? this._samplingOccluders() : []
        });
    }

    /** 粒子最多能当几盏灯：跟着前台场景的画质走。 */
    particleLights () {
        return PARTICLE_LIGHTS[this.scene().quality] ?? PARTICLE_LIGHTS.balanced;
    }

    /**
     * 影子的名额用得怎么样（页面上那句「有几盏灯没有影子」用）。
     *
     * 渲染器一帧最多给 `limit` 盏灯算影子，按交过去的次序轮；名额用完之后的灯它不再看，所以
     * 「到底有几盏该有影子而没轮到」它自己也不知道。这里给得出的是上限：名额没用完就是 0；用完了
     * 就是「开着影子的灯」减去名额（其中身边没有东西挡光的、在屏幕外的本来也不需要影子）。
     * @returns {{limit: number, shadowed: number, wanted: number, skippedAtMost: number}}
     *   limit 名额；shadowed 上一帧真算了影子的；wanted 开着影子的灯；skippedAtMost 最多有几盏没轮到
     */
    shadowStats () {
        const limit = LIMITS.shadowed;
        const shadowed = num(this.pipeline?.stats?.shadowed);
        let wanted = 0;
        for (const l of this.lastLights) {
            if (l.type !== 'sun' && l.shadows !== false) {
                wanted++;
            }
        }
        return {limit, shadowed, wanted, skippedAtMost: shadowed >= limit ? Math.max(0, wanted - limit) : 0};
    }

    dispose () {
        this.runtime.off('PROJECT_STOP_ALL', this._stop);
        this.runtime.off('PROJECT_LOADED', this._loaded);
        this.runtime.off('SCENE_SWITCHED', this._switched);
        this._clearAll();
        const p = this.pipeline;
        if (p) {
            p.setLights([]);
            p.setEnabled(false);
            for (const skinId of this._skinNormals.keys()) {
                p.setNormalMap(skinId, null);
            }
        }
        this._skinNormals.clear();
    }
}
