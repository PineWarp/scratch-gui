import {createRigSync} from '@gandi-engine/fx-core/src/rig-sync.js';
import {createSceneReader} from '@gandi-engine/fx-core/src/scene-sync.js';
import {STORE_KEY} from '@gandi-engine/fx-core/src/host.js';
import {instantiateAsset, resolveAsset} from './presets.js';
import {recolor} from './authoring.js';
import {normalizeEmitterItem, cleanEmitterItem, assetIsFinite, EFFECT_VERSION} from './effect-doc.js';
import {LIMITS} from './config.js';

export {recolor};

/**
 * 发射器 → 控制器里的运行时发射器。
 *
 * 发射器只有两个家：
 *
 *   - **角色身上**（装配里挂的）：每一只穿着带它的造型的角色和克隆体各有一组，位置每帧按挂点算；
 *   - **场景里**：光与粒子页摆的（存在舞台上），积木「放一个 … 叫 …」放的（不存档），
 *     和积木「播放」放的（没名字、放完自己没）。后两种和摆的走同一条路，只是数据在内存里。
 *
 * 一条发射器 = 一个效果 + 在哪 + 什么时候发 + 只改这里的几项。效果有几层，就建出几个运行时发射器：
 * 定位层的 id 是 `rig:<角色id>:<条目id>` / `scene:<条目id>`，其余几层在后面加 `~<层id>`。
 * 效果按 id 找：作品里的，其次内置模板。找不到的什么都不发。
 *
 * **每个发射器归一个场景**（建出来时记在运行时发射器的 `sceneStage` 上）：角色身上的归那个角色所在的场景，场景里摆的归
 * 存着它的那个舞台，积木放的、播放的归执行那块积木的线程所在的场景。它的时间走那个场景的钟（场景暂停就定住），
 * 不在前台的场景不画；场景离场（切走、停掉）时它的发射器连飞着的粒子一起拿掉。见 controller.markScenes。
 */

export const EMITTER_NS = 'emitter';

export const EMITTER_DEFAULTS = {
    v: EFFECT_VERSION,
    on: true,
    name: '',               // 空 = 用效果的名字；积木按它找，可以重名
    anchor: '',
    dx: 0,                  // 相对挂点的偏移（本地坐标，y 向下）
    dy: 0,
    effect: 'fire',         // 效果 id（作品里的或内置模板）
    when: 'always',         // always | moving | appear | disappear | manual
    order: 'front',         // front 我前面 | back 我后面
    rotate: true,           // 跟着角色的方向转；左右翻转的角色朝左时左右镜像
    inside: false           // 只在我的造型里出生和显示
    /*
     * 只改这里的五项，没设就不写这个键（= 按效果）。都是改整团：
     *   amount 数量 %（每层的每秒、爆发一起乘）、size 大小 %（整个效果等比放大）、color 颜色（整团换色）、
     *   direction 方向（相对我面朝的方向：0 = 正前方）、opacity 不透明度 %。
     * params：{参数 id: 值}，只存改过的。
     * 积木的临时改动（rig-sync 的 override）还可能带：effect、named（{参数名: 值}）、run（'start' | 'stop'）
     */
};

/** 五项的键，和积木属性下拉、光与粒子页「只改这里」同名同序。 */
export const TUNE_KEYS = ['amount', 'size', 'color', 'direction', 'opacity'];

const emitterId = (target, itemId) => `rig:${target.id}:${itemId}`;

/** 效果 id → 引擎里的资源；找不到给 null（发射器什么都不发，界面上标出来）。 */
export const effectOf = (controller, id) => resolveAsset(String(id ?? ''), controller.state.assets) || null;

const blank = v => v === '' || v === undefined || v === null;
const num = v => (blank(v) || !Number.isFinite(Number(v)) ? undefined : Number(v));
const clampTo = (v, a, b) => Math.max(a, Math.min(b, v));

const isPlain = v => v && typeof v === 'object' && !Array.isArray(v);
/** 对象深合并；数组和标量直接替换。 */
export const deepMerge = (a, b) => {
    const out = {...(a || {})};
    for (const [k, v] of Object.entries(b || {})) {
        out[k] = isPlain(v) && isPlain(out[k]) ? deepMerge(out[k], v) : v;
    }
    return out;
};

/* ---------- 五项：怎么落到每一层的配置上 ---------- */

export const rootOf = asset => asset.emitters.find(e => e.id === asset.rootId) || asset.emitters[0];

/** 数量：倍数。旧档的「速率」（每秒多少颗，只改主层）按主层原来的速率折成倍数。 */
export const amountOf = (d, asset) => {
    const v = num(d.amount);
    if (v !== undefined) {
        return clampTo(v / 100, 0, 10);
    }
    const legacy = num(d.legacyRate);
    const base = rootOf(asset)?.rate;
    return legacy !== undefined && base > 0 ? clampTo(legacy / base, 0, 10) : 1;
};
export const sizeOf = d => {
    const v = num(d.size);
    return v === undefined ? 1 : clampTo(v / 100, 0.01, 10);
};
export const opacityOf = d => {
    const v = num(d.opacity);
    return v === undefined ? 1 : clampTo(v / 100, 0, 1);
};
export const colorOf = d => (/^#[0-9a-f]{6}$/i.test(String(d.color || '')) ? String(d.color).toLowerCase() : '');
/**
 * 方向：整个效果要多转多少度（顺时针为正）。没设就是 0（照效果里画的）。
 *   - 场景里的发射器：方向是舞台方向（0 上、90 右），定位层朝那边喷；
 *   - 角色身上的（relative）：方向是相对我面朝的方向，0 = 正前方、90 = 我的右手边、180 = 背后。
 *     造型是朝右画的，所以「正前方」在造型里是 90。
 */
export const turnOf = (d, asset, relative = false) => {
    const v = num(d.direction);
    if (v !== undefined) {
        return v + (relative ? 90 : 0) - (rootOf(asset)?.direction || 0);
    }
    // 旧档里场景发射器的「整组转多少度」
    return num(d.angle) || 0;
};

/** 随时间变化 / 式子里这几项是长度：整体放大时一起乘。 */
const SPATIAL = new Set(['speed', 'size', 'motion.gravityX', 'motion.gravityY', 'motion.windX', 'motion.windY', 'motion.noise',
    'shape.width', 'shape.height']);
const scaleModulate = (list, pick, k) => (list || []).map(m => {
    if (!pick(m.path) || k === 1) {
        return m;
    }
    if (m.mode === 'expr') {
        return {...m, expr: `(${m.expr})*${k}`};
    }
    // 「设为」的曲线是绝对值；「乘」的是倍数，底数已经乘过了
    return m.mode === 'set' ? {...m, keys: m.keys.map(([t, v]) => [t, v * k])} : m;
});

/**
 * 整个效果等比放大 k 倍：粒子大小、速度、形状、拖尾、力、重力和风、照亮半径都乘 k，
 * 放大之后是同一个效果的大一号（炸得更开），不只是粒子变胖。
 */
export const scaleConfig = (c, k) => {
    if (k === 1) {
        return c;
    }
    const s = v => v * k;
    return {
        ...c,
        size: c.size.map(s),
        speed: c.speed.map(s),
        spawnDistance: s(c.spawnDistance),
        shape: {...c.shape, width: s(c.shape.width), height: s(c.shape.height), points: c.shape.points.map(([x, y]) => [x * k, y * k])},
        motion: {...c.motion, gravityX: s(c.motion.gravityX), gravityY: s(c.motion.gravityY), windX: s(c.motion.windX), windY: s(c.motion.windY),
            noise: s(c.motion.noise)},
        trail: {...c.trail, width: s(c.trail.width), spacing: s(c.trail.spacing), breakDistance: s(c.trail.breakDistance)},
        collision: {...c.collision, radius: s(c.collision.radius)},
        lighting: {...c.lighting, radius: s(c.lighting.radius)},
        environment: {...c.environment, margin: s(c.environment.margin)},
        appearance: {...c.appearance, distort: s(c.appearance.distort)},
        // 力：位置、范围、强度是长度；噪声的疏密是「每像素」，反着除；区域阻力是「每秒」，不动
        forces: c.forces.map(f => ({...f, x: s(f.x), y: s(f.y), radius: s(f.radius), width: s(f.width), height: s(f.height),
            strength: f.type === 'drag' ? f.strength : s(f.strength), pull: s(f.pull), scale: f.scale / k})),
        modulate: scaleModulate(c.modulate, path => SPATIAL.has(path), k)
    };
};

/** 左右镜像：朝左的角色身上，往右喷的变成往左喷。重力和风是世界的，不镜像。 */
export const mirrorConfig = c => ({
    ...c,
    direction: -c.direction,
    rotation: [-c.rotation[1], -c.rotation[0]],
    spin: [-c.spin[1], -c.spin[0]],
    shape: {...c.shape, arcStart: -(c.shape.arcStart + c.shape.arc), points: c.shape.points.map(([x, y]) => [-x, y])},
    forces: c.forces.map(f => ({...f, x: -f.x}))
});

/** 五项里除了方向的四项 → 这一层的配置。方向是整组一起转，摆位置的时候算。 */
export const tuneConfig = (c, {amount, size, opacity, color}) => {
    let out = c;
    if (amount !== 1) {
        out = {
            ...out,
            rate: out.rate * amount,
            burst: Math.round(out.burst * amount),
            bursts: out.bursts.map(b => ({...b, count: Math.round(b.count * amount)})),
            // 按距离发：数量翻倍就是间距减半；数量 0 = 不发（0 是「关」）
            spawnDistance: amount > 0 ? out.spawnDistance / amount : 0,
            modulate: scaleModulate(out.modulate, path => path === 'rate', amount)
        };
    }
    out = scaleConfig(out, size);
    if (opacity !== 1) {
        out = {...out, curves: {...out.curves, alpha: out.curves.alpha.map(([t, v]) => [t, v * opacity])}};
    }
    if (color) {
        out = {...out, curves: {...out.curves, color: recolor(out.curves.color, color)}};
    }
    return out;
};

/* ---------- 一条发射器 → 一组运行时发射器 ---------- */

const NO_REGION = Object.freeze({targetId: '', targetName: '', isClone: false, spawn: false, render: false});

/** 这个角色所在场景的舞台；跨场景角色、没有场景记录时是 null（跟着前台）。 */
export const stageOfTarget = (runtime, target) => runtime.scenes?.stageOfTarget?.(target) || null;
/**
 * 这个角色算不算这个场景的（和光照同一个判断）：克隆体跟本体走；跨场景角色看它在不在这个场景里露面。
 * 没有场景记录时都算。场景「从头开始」时按它挑出要清掉积木改动的角色。
 */
export const inScene = (target, stage) => {
    const sid = stage ? stage.sceneId : null;
    if (sid === null || sid === undefined) {
        return true;
    }
    const tid = target.sceneId ?? target.sprite?.clones?.[0]?.sceneId;
    if (tid === null || tid === undefined || tid === sid) {
        return true;
    }
    if (tid !== '*') {
        return false;
    }
    const set = target.sceneSet ?? target.sprite?.clones?.[0]?.sceneSet;
    return !set || set === '*' || typeof set.has !== 'function' || set.has(sid);
};
/** 这个角色的场景已经离场了（切走了、被停掉了）：它身上的发射器直接拿掉，不放「消失时」。 */
const sceneLeft = (runtime, target) => {
    const scene = runtime.scenes?.sceneOf?.(target);
    return Boolean(scene) && scene.state !== 'live';
};

/**
 * 按一个效果建出（或者原地更新）一组运行时发射器。`previous` 是上次建出的那组，效果少了几层时多出来的拆掉。
 * 返回 [{id, dx, dy, angle}]，定位层在最前，其余几层带着相对定位层的偏移（已经按大小、镜像算过）。
 */
const buildGroup = (controller, asset, d, rootId, previous, {name, order, cameraMode = 'auto', region = null, mirror = false, enabled = true, stage = null,
    pose = null, silent = false}) => {
    // 这一只的参数值（光与粒子页「只改这里」、积木改的）：挂了参数的字段按它编译，见 authoring.js
    const configs = instantiateAsset(asset, rootId, [], '~', {params: paramsFor(d, asset)});
    const root = rootOf(asset);
    for (const old of previous || []) {
        if (!configs.some(c => c.id === old.id) && controller.emitters.has(old.id)) {
            controller.remove(old.id);
        }
    }
    const tune = {amount: amountOf(d, asset), size: sizeOf(d), opacity: opacityOf(d), color: colorOf(d)};
    const rad = pose ? (pose.angle * Math.PI) / 180 : 0, cs = Math.cos(rad), sn = Math.sin(rad);
    const list = [];
    const created = [];             // 这一次新建出来的（原来没有的）那几层
    for (const [i, layer] of asset.emitters.entries()) {
        const isRoot = layer === root;
        let value = tuneConfig(configs[i], tune);
        if (mirror) {
            value = mirrorConfig(value);
        }
        // 效果里的代码不进作品的模块表，按 asset:<效果>:<代码> 引用（controller.moduleOf）
        if (value.script?.moduleId && asset.modules?.[value.script.moduleId]) {
            value = {...value, script: {...value.script, moduleId: `asset:${asset.id}:${value.script.moduleId}`}};
        }
        // 定位层在发射器的位置上；其余几层按效果里相对定位层的位置摆
        let dx = isRoot ? 0 : (layer.x - root.x) * tune.size;
        const dy = isRoot ? 0 : (layer.y - root.y) * tune.size;
        let angle = isRoot ? 0 : layer.angle - root.angle;
        if (mirror) {
            dx = -dx;
            angle = -angle;
        }
        /*
         * 一建出来就在它该在的位置上（舞台坐标 y 向上，整组顺时针转 pose.angle）：控制器建的那一刻就喷开头那一下爆发，
         * 先建在效果里画的位置上、再挪过去的话，「在 x y 播放 爆炸」那一下会炸在舞台中间。
         */
        const at = pose ? {x: pose.x + dx * cs + dy * sn, y: pose.y - dx * sn + dy * cs, angle: pose.angle + angle} : null;
        const existed = controller.emitters.has(configs[i].id);
        try {
            controller.upsert({...value, ...at, name, enabled, binding: null, order, cameraMode, region: region || NO_REGION});
        } catch (error) {
            // 建到一半没名额了：这一次新建出来的那几层拆掉，不留半截效果；交给调用的人决定要不要再试
            for (const id of created) {
                if (controller.emitters.has(id)) {
                    controller.remove(id);
                }
            }
            throw error;
        }
        if (!existed) {
            created.push(configs[i].id);
        }
        // 归哪个场景：它的时间走那个场景的钟，不在前台就不画（controller.markScenes）。null = 跟着前台
        const made = controller.emitters.get(configs[i].id);
        if (made) {
            made.sceneStage = stage;
            // 编辑器里的悬停预览：照常发、照常画，但效果里的「通知积木」不起帽子（controller.processEvents）
            made.silent = silent;
        }
        const item = {id: configs[i].id, dx, dy, angle};
        if (isRoot) {
            list.unshift(item);
        } else {
            list.push(item);
        }
    }
    return list;
};

/** 把一组摆到 (x, y)，整组顺时针转 angle 度（舞台坐标 y 向上）。 */
const poseGroup = (controller, list, x, y, angle) => {
    const rad = (angle * Math.PI) / 180, cs = Math.cos(rad), sn = Math.sin(rad);
    for (const it of list) {
        controller.setPosition(it.id, x + it.dx * cs + it.dy * sn, y - it.dx * sn + it.dy * cs, angle + it.angle);
    }
};

const commandGroup = (controller, list, action, count) => {
    let ok = false;
    for (const it of list || []) {
        ok = controller.command(it.id, action, count) || ok;
    }
    return ok;
};

/**
 * 放一遍：会自己结束的效果从头放完；一直发的只放开头那一下爆发（「出现时」「消失时」用，不能留一个停不下来的）。
 */
const playOnce = (controller, asset, list) => {
    if (!list || !list.length) {
        return;
    }
    if (assetIsFinite(asset)) {
        commandGroup(controller, list, 'start');
        return;
    }
    // 定位层带头喷：它自己的爆发数，其余几层各按自己的（controller.burstSiblings）
    const root = controller.emitters.get(list[0].id);
    controller.command(list[0].id, 'burst', root?.config.burst || 0);
};

/** 一条发射器现在该不该在发（不算「移动时」那种要看情况的）。run 是积木的「开始 / 停止」。 */
export const wantsEmitting = d => {
    if (d.run === 'stop') {
        return false;
    }
    if (d.when === 'manual') {
        return d.run === 'start';
    }
    return d.when === 'always' || d.when === undefined;
};

const signature = (asset, d, extra) => JSON.stringify([asset.id, asset.rev, asset.builtin ? 1 : 0, d.amount, d.size, d.color, d.opacity,
    d.legacyRate, d.name, d.order, d.when, d.inside, d.params ?? null, d.named ?? null, extra]);

/**
 * 这一条的参数值：存档里按参数 id 存的，加上积木按名字改的（named）。
 * 积木认名字不认 id：同名 = 同一个旋钮，换了效果、新效果里也有这个名字的参数，改过的值照样管用。
 */
export const paramsFor = (d, asset) => {
    if (!d.named) {
        return d.params;
    }
    const out = {...(d.params || {})};
    for (const p of asset.params || []) {
        if (Object.hasOwn(d.named, p.name)) {
            out[p.id] = d.named[p.name];
        }
    }
    return out;
};

/* ---------- 谁在用某个效果（资源库的使用数、删除确认） ---------- */

const itemsIn = store => {
    const out = [];
    for (const holder of [...Object.values(store?.objects || {}), ...Object.values(store?.costumes || {})]) {
        for (const it of holder?.items?.[EMITTER_NS] || []) {
            out.push(it);
        }
    }
    return out;
};
const effectIdOf = it => normalizeEmitterItem(it)?.effect ?? EMITTER_DEFAULTS.effect;

/** 这一只物体上（全部造型）有几件挂着这个效果。 */
export const rigItemsUsing = (target, effectId) => itemsIn(target?.extensionStorage?.[STORE_KEY]).filter(it => effectIdOf(it) === effectId).length;

/** 这个舞台的场景里有几个发射器用着这个效果。 */
export const sceneItemsUsing = (stage, effectId) => {
    const list = stage?.extensionStorage?.[STORE_KEY]?.scene?.[SCENE_NS]?.emitters;
    return (Array.isArray(list) ? list : []).filter(it => (normalizeEmitterItem(it)?.effect ?? SCENE_EMITTER_DEFAULTS.effect) === effectId).length;
};

/** 全部角色扫一遍：效果 id → 几个角色挂着它（一个角色挂几件也算一个）。 */
export const rigAssetCounts = targets => {
    const counts = new Map();
    const seen = new Set();
    for (const t of targets || []) {
        if (t.isOriginal === false || seen.has(t.sprite)) {
            continue;
        }
        seen.add(t.sprite);
        const mine = new Set(itemsIn(t.extensionStorage?.[STORE_KEY]).map(effectIdOf));
        for (const id of mine) {
            counts.set(id, (counts.get(id) || 0) + 1);
        }
    }
    return counts;
};

/**
 * 读档之后把旧形状的发射器条目原地换成 v2（`asset` → `effect`、`trigger` → `when`、`sizeScale` → `size`、
 * `rate` 折成「数量 %」、`spread` 丢掉）。换的是条目对象本身（同步层按引用认变没变）。返回换了几条。
 */
export const migrateStoredEmitters = (runtime, controller) => {
    let n = 0;
    const fix = list => {
        if (!Array.isArray(list)) {
            return list;
        }
        let touched = false;
        const out = list.map(it => {
            const d = normalizeEmitterItem(it);
            if (d === it) {
                return it;
            }
            touched = true;
            n++;
            const clean = cleanEmitterItem(it);
            if (d.legacyRate !== undefined && blank(clean.amount)) {
                const asset = effectOf(controller, clean.effect);
                const base = asset ? rootOf(asset)?.rate : 0;
                if (base > 0) {
                    clean.amount = Math.round(clampTo(d.legacyRate / base, 0, 10) * 100);
                }
            }
            return clean;
        });
        return touched ? out : list;
    };
    const seen = new Set();
    for (const t of runtime.targets || []) {
        const holder = t.isOriginal === false ? null : t;
        if (!holder || seen.has(holder.sprite || holder)) {
            continue;
        }
        seen.add(holder.sprite || holder);
        const store = holder.extensionStorage?.[STORE_KEY];
        if (!store) {
            continue;
        }
        const before = n;
        for (const group of [store.objects, store.costumes]) {
            for (const key of Object.keys(group || {})) {
                const items = group[key]?.items;
                if (items && Array.isArray(items[EMITTER_NS])) {
                    const fixed = fix(items[EMITTER_NS]);
                    if (fixed !== items[EMITTER_NS]) {
                        group[key] = {...group[key], items: {...items, [EMITTER_NS]: fixed}};
                    }
                }
            }
        }
        const scene = store.scene?.[SCENE_NS];
        if (scene && Array.isArray(scene.emitters)) {
            const fixed = fix(scene.emitters);
            if (fixed !== scene.emitters) {
                store.scene = {...store.scene, [SCENE_NS]: {...scene, v: EFFECT_VERSION, emitters: fixed}};
            }
        }
        if (n !== before) {
            globalThis.__gandi3EngineNotify?.(holder.id);
        }
    }
    return n;
};

/** 「移动时」：停下来超过这么久（毫秒）才算停。一帧没动不算停，不然每隔一帧开关一次。 */
const MOVING_HOLD = 120;

/**
 * 角色朝向 → 发射器的角度（顺时针为正，和 Scratch 的方向一致）。
 * 只有「任意旋转」的角色才让发射器跟着转；「左右翻转」的朝左时走镜像（见 facesLeft），「不旋转」的不动。
 */
export const emitterAngle = (target, rotate) => {
    if (!rotate) {
        return 0;
    }
    const style = target.rotationStyle;
    return style === 'all around' || style === undefined || style === null ? (target.direction - 90) : 0;
};
/** 这个角色不随镜头（镜头扩展把它钉在屏幕上了）：和 fx-core 的 usesScreenCoordinates 同一个判断。 */
export const isScreenFixed = (runtime, target) => Boolean(runtime.renderer?._allDrawables?.[target?.drawableID]?.customizedProjection);
/** 左右翻转的角色现在朝左（和渲染器翻造型的判断一样）。 */
export const facesLeft = target => target.rotationStyle === 'left-right' && (target.direction ?? 90) < 0;

/* ---------- 角色身上的发射器 ---------- */

export function createEmitterRig (runtime, controller, scene) {
    // target:item → {sig, ids, d, asset, at, angle, mirror, emitting}：上次按什么建的、建出了哪几个、现在在哪
    const built = new Map();
    const motion = new Map();        // target:item → {x, y, moving, still: 最后一次在动的时刻}
    controller.rigItemsUsing = rigItemsUsing;
    controller.sceneItemsUsing = sceneItemsUsing;
    controller.rigAssetCounts = () => rigAssetCounts(runtime.targets);
    const dropGroup = list => {
        for (const it of list || []) {
            if (controller.emitters.has(it.id)) {
                controller.remove(it.id);
            }
        }
    };
    const sync = createRigSync(runtime, {
        ns: EMITTER_NS,
        defaults: EMITTER_DEFAULTS,
        many: true,
        manual: true,
        apply (target, raw, at, {fresh, itemId}) {
            const d = normalizeEmitterItem(raw);
            const id = emitterId(target, itemId);
            const key = `${target.id}:${itemId}`;
            const asset = effectOf(controller, d.effect);
            let entry = built.get(key);
            const mirror = d.rotate !== false && facesLeft(target);
            const base = mirror ? 0 : emitterAngle(target, d.rotate !== false);
            const angle = asset ? base + (mirror ? -1 : 1) * turnOf(d, asset, true) : base;
            // 角色不随镜头（界面角色）：它身上的粒子也不随镜头
            const fixed = isScreenFixed(runtime, target);
            /*
             * 找不到效果：什么都不发。「消失时」的平时也不建，只记着它现在在哪、长什么样，
             * 等角色隐藏 / 被删的那一刻在原地放一遍（见 remove）。
             */
            if (!asset || d.when === 'disappear') {
                if (entry?.ids) {
                    dropGroup(entry.ids);
                }
                if (!entry || entry.ids) {
                    entry = {sig: '', ids: null};
                    built.set(key, entry);
                    motion.delete(key);
                }
                entry.d = d;
                entry.asset = asset;
                entry.x = at.x;
                entry.y = at.y;
                entry.angle = angle;
                entry.mirror = mirror;
                entry.fixed = fixed;
                return;
            }
            const emitting = wantsEmitting(d);
            const sig = signature(asset, d, [mirror, fixed]);
            const exists = controller.emitters.has(id);
            let list = entry?.ids;
            if (fresh || !exists || !list || entry.sig !== sig) {
                /*
                 * 「我前面 / 我后面」是紧贴自己这个角色的前面 / 后面（after / before），跟着它在
                 * 图层里的位置走：图层比它高的角色照样挡住粒子，移到最上层后粒子也跟着上来。
                 */
                const order = {mode: d.order === 'back' ? 'before' : 'after', targetId: target.id, targetName: target.sprite?.name || ''};
                const region = d.inside ? {targetId: target.id, targetName: target.sprite?.name || '', isClone: target.isOriginal === false,
                    spawn: true, render: true} : null;
                list = buildGroup(controller, asset, d, id, entry?.ids, {
                    name: `${target.sprite?.name || ''} 的${d.name || asset.name || '粒子'}`, order, region, mirror,
                    cameraMode: fixed ? 'unfollow' : 'auto', stage: stageOfTarget(runtime, target), pose: {x: at.x, y: at.y, angle},
                    // 刚建出来时发不发；之后的开关走下面的命令（配置里的 enabled 决定绿旗重来时发不发）
                    enabled: emitting});
                entry = {sig, ids: list, emitting: exists ? entry?.emitting : emitting};
                built.set(key, entry);
                if (!exists) {
                    motion.delete(key);
                }
                // 出现时：角色显示出来 / 克隆体出生 / 换到带它的造型，放一遍（上一次的粒子还没散完也照放）
                if ((fresh || !exists) && d.when === 'appear' && d.run !== 'stop') {
                    poseGroup(controller, list, at.x, at.y, angle);
                    playOnce(controller, asset, list);
                }
            }
            entry.d = d;
            entry.asset = asset;
            entry.x = at.x;
            entry.y = at.y;
            entry.angle = angle;
            entry.mirror = mirror;
            entry.fixed = fixed;
            // 「一直 / 等积木」的开关变了（界面上改了什么时候发、积木开始 / 停止）：只在变的那一下发命令
            if (d.when !== 'moving' && d.when !== 'appear' && entry.emitting !== emitting) {
                entry.emitting = emitting;
                commandGroup(controller, list, emitting ? 'start' : 'stop');
            }
            poseGroup(controller, list, at.x, at.y, angle);
            if (d.when === 'moving') {
                /*
                 * 只在「开始动」「停下来」那一下发命令，不是每帧都发：每帧 start 一次会把计时清零，
                 * 带时长的循环爆发永远等不到周期结束。
                 *
                 * 动没动按位置变没变判断；停下来要持续 MOVING_HOLD 毫秒才算停：帧率高于脚本改位置的
                 * 频率时，中间那些帧没动不代表角色停了。积木说了「停止」就一直停着。
                 */
                const now = performance.now();
                let m = motion.get(key);
                if (!m) {
                    m = {x: target.x, y: target.y, moving: false, still: -Infinity};
                    motion.set(key, m);
                    commandGroup(controller, list, 'stop');
                }
                if (d.run === 'stop') {
                    if (m.moving) {
                        m.moving = false;
                        commandGroup(controller, list, 'stop');
                    }
                    m.x = target.x;
                    m.y = target.y;
                } else if (target.x !== m.x || target.y !== m.y) {
                    m.x = target.x;
                    m.y = target.y;
                    m.still = now;
                    if (!m.moving) {
                        m.moving = true;
                        commandGroup(controller, list, 'start');
                    }
                } else if (m.moving && now - m.still > MOVING_HOLD) {
                    m.moving = false;
                    commandGroup(controller, list, 'stop');
                }
            }
        },
        remove (target, {itemId}) {
            const key = `${target.id}:${itemId}`;
            const entry = built.get(key);
            built.delete(key);
            motion.delete(key);
            // 角色隐藏、被删：退场而不是立刻删，飞出去的粒子（「喷一下 → 隐藏 → 删除克隆体」）放完再走。
            // 整个场景离场了的（切场景、停掉后台场景）：连飞着的一起拿掉，也不放「消失时」
            const left = sceneLeft(runtime, target);
            for (const it of entry?.ids || [{id: emitterId(target, itemId)}]) {
                if (controller.emitters.has(it.id)) {
                    if (left) {
                        controller.remove(it.id);
                    } else {
                        controller.retire(it.id);
                    }
                }
            }
            if (left) {
                return;
            }
            /*
             * 消失时：在它最后的位置放一遍。只在作品运行着的时候（停止时克隆体全被删掉，不能满屏炸一遍），
             * 而且积木没说「停止」。放出来的不再属于这个角色：它没了也照样放完。
             */
            const d = entry?.d;
            if (d && d.when === 'disappear' && entry.asset && d.run !== 'stop' && scene && !controller.stopped && !controller.paused) {
                scene.place({effect: entry.asset.id, x: entry.x, y: entry.y, turn: entry.angle, mirror: entry.mirror, fixed: entry.fixed, once: true,
                    amount: d.amount, size: d.size, color: d.color, opacity: d.opacity, legacyRate: d.legacyRate, params: d.params, named: d.named,
                    order: 'front', stage: stageOfTarget(runtime, target) || undefined});
            }
        }
    });
    return {
        ...sync,
        /**
         * 发射器被整批关掉 / 重开之后（停止、绿旗）叫一次：按它们现在真的在不在发重新记。
         * 下一帧同步时，「什么时候发」是「一直」的那些和记的对不上，就会被开回来 —— 停止之后它们接着发。
         */
        resync () {
            for (const entry of built.values()) {
                const root = entry.ids?.[0];
                if (root) {
                    entry.emitting = Boolean(controller.emitters.get(root.id)?.emitting);
                }
            }
        },
        /** 这一只身上这一条现在建出来的那组运行时发射器（没建就是空的）。 */
        group (target, itemId) {
            return built.get(`${target.id}:${itemId}`)?.ids || [];
        },
        /** 这一只身上这一条用的效果（引擎里的资源）。 */
        assetFor (target, itemId) {
            return built.get(`${target.id}:${itemId}`)?.asset || effectOf(controller, normalizeEmitterItem(sync.dataFor(target, itemId)).effect);
        }
    };
}

export {emitterId};

/* ---------- 场景里的发射器 ---------- */

export const SCENE_NS = 'particles';

/** 摆在场景里的一个发射器：和角色身上的比，没有挂点、跟着转、只在造型里，多一个舞台坐标。 */
export const SCENE_EMITTER_DEFAULTS = {
    v: EFFECT_VERSION,
    id: '',
    on: true,
    name: '',
    x: 0,                   // 舞台坐标，y 向上
    y: 0,
    effect: 'rain',
    when: 'always',         // always | manual
    order: 'front'          // front 所有角色前 | back 所有角色后 | screen 贴在屏幕上（最前、不随镜头）
    // 五项（amount size color direction opacity）没设就不写键；direction 是舞台方向（0 上、90 右）
};

/** 场景这一节的默认值：发射器清单，和两项全场设置。 */
export const SCENE_DEFAULTS = {v: EFFECT_VERSION, emitters: [], max: LIMITS.particles, adaptive: false};

/** 积木放的、播放的发射器同时最多这么多个；满了最早的那个退场。 */
export const RUNTIME_EMITTERS = 256;

/**
 * 场景里的发射器：舞台存档里摆的（`scene.particles.emitters`），加上积木放的、播放的。
 *
 * 三种走同一条路建出来，区别只在数据放哪、活多久：
 *   - 摆的：存在舞台上，一个场景一份；在场的每个场景（前台的、在后台跑着或暂停着的）各建各的，离场的拿掉。
 *     运行时 id `scene:<条目 id>`；两个在场的场景里条目 id 撞了（复制出来的场景），后进场的那个是 `scene:<舞台 id>/<条目 id>`；
 *   - 放的（有名字）：只在内存里，停止、那个场景从头开始时全删；同一个场景里同名再放一次是把原来那个挪过来；
 *   - 播放的（没名字）：放完自己没；一直发的效果放到停止。运行时 id `scene:+<序号>`。
 *
 * 每一帧在模拟之前同步（控制器 tick 里调 step）：积木这一帧放的、改的，到这一帧末尾才真正建出来、开始发，
 * 所以「播放」后面紧跟着「把 [刚播放的] 的 [大小] 设为 200」对第一批粒子也算数。
 */
export function createSceneEmitters (runtime, controller) {
    const built = new Map();        // key → {sig, ids, emitting, d, asset}
    // 在场的每个场景一份：舞台 → {data: 上次读到的那一节（按引用认变没变）, items: 规范成 v2 的条目, keys: 条目 id → key}
    const scenes = new Map();
    const usedKeys = new Map();     // key → 舞台：两个在场的场景里条目 id 撞了（复制出来的场景），后来的那个带上舞台 id
    const overrides = new Map();    // 摆的条目的 key → 积木的临时改动（五项、参数、效果、run，还有 x、y、removed）
    let runtimeItems = [];          // 积木放的 / 播放的：{rid, name, temp, stage, initial, ...发射器的字段}
    let serial = 0;
    let stepNo = 0;
    const readScene = createSceneReader(SCENE_NS, SCENE_DEFAULTS);

    /** 前台场景的舞台。 */
    const foreground = () => runtime.getForegroundStage?.() || runtime.getTargetForStage?.() || null;
    /** 现在是哪个场景在说话：积木执行期间是线程所在的场景，别的时候是前台。 */
    const currentStage = () => runtime.getTargetForStage?.() || null;
    /** 在场的场景的舞台（在后台跑着的、暂停着的也算）。没有场景记录时就是那一个舞台。 */
    const liveStages = () => {
        const out = [];
        const manager = runtime.scenes;
        if (manager && typeof manager.liveScenes === 'function') {
            for (const scene of manager.liveScenes()) {
                const stage = manager.stageOfScene(scene);
                if (stage) {
                    out.push(stage);
                }
            }
        }
        if (!out.length) {
            const stage = runtime.getTargetForStage?.();
            if (stage) {
                out.push(stage);
            }
        }
        return out;
    };

    const dropGroup = (list, graceful = false) => {
        for (const it of list || []) {
            if (controller.emitters.has(it.id)) {
                if (graceful) {
                    controller.retire(it.id);
                } else {
                    controller.remove(it.id);
                }
            }
        }
    };
    const keyOf = it => (it.rid ? `+${it.rid}` : it.key);
    const nameOf = d => String(d.name || effectOf(controller, d.effect)?.name || '');
    const merged = it => {
        const o = overrides.get(it.key);
        return o ? {...it, ...o} : it;
    };
    /** 摆的条目在存档变了之后是新对象：按 key 找回现在那一条。 */
    const currentOf = it => (it.rid ? it : scenes.get(it.stage)?.items.find(x => x.key === it.key) || null);
    /** 整组转多少度。turn 是放的时候就算好的（沿用角色那一刻的朝向）；之后积木设了「方向」就按方向。 */
    const angleOf = (d, asset) => (d.turn !== undefined && blank(d.direction) ? Number(d.turn) || 0 : (d.mirror ? -1 : 1) * turnOf(d, asset));

    /** 这一组现在还有没有东西：飞着的粒子、拖尾，或者还会再发新的。 */
    const stillGoing = (entry, d) => {
        for (const it of entry.ids || []) {
            const e = controller.emitters.get(it.id);
            if (!e) {
                continue;
            }
            if (e.pool.count || e.trailPoints.length || e.prewarming) {
                return true;
            }
            const c = e.config;
            if (d.once || c.eventOnly || !e.emitting) {
                continue;
            }
            if (c.duration > 0) {
                return true;        // 不循环的到点会自己把 emitting 关掉；循环的一直发
            }
            if (c.rate > 0 || c.spawnDistance > 0 || c.trail.mode === 'particles' || c.trail.mode === 'ribbon' || c.modulate.some(m => m.path === 'rate')) {
                return true;
            }
            // 定时爆发还有没放完的
            if (c.bursts.some((b, k) => b.cycles === 0 || (e.burstState[k]?.done ?? 0) < b.cycles)) {
                return true;
            }
        }
        return false;
    };

    const syncOne = (key, d) => {
        const rootId = `scene:${key}`;
        const asset = effectOf(controller, d.effect);
        let entry = built.get(key);
        if (!asset) {
            if (entry?.ids) {
                dropGroup(entry.ids);
            }
            if (!entry || entry.ids) {
                entry = {sig: '', ids: null};
                built.set(key, entry);
            }
            entry.d = d;
            entry.asset = null;
            return null;
        }
        // 只放一遍、效果又是一直发的：不让它发，只喷开头那一下
        const burstOnly = Boolean(d.once) && !assetIsFinite(asset);
        const emitting = !burstOnly && wantsEmitting(d);
        const mirror = Boolean(d.mirror);
        const sig = signature(asset, d, [mirror, burstOnly, d.after || '', d.fixed ? 1 : 0]);
        const exists = controller.emitters.has(rootId);
        const angle = angleOf(d, asset);
        let list = entry?.ids;
        if (!list || !exists || entry.sig !== sig) {
            const screen = d.order === 'screen';
            list = buildGroup(controller, asset, d, rootId, entry?.ids, {
                name: nameOf(d) || '粒子',
                // after：画在某个角色前面（「在我这里播放」）；它没了就落到所有角色前
                order: d.after && !screen ? {mode: 'after', targetId: d.after, targetName: ''} :
                    {mode: screen ? 'overlay' : d.order === 'back' ? 'back' : 'front'},
                cameraMode: screen || d.fixed ? 'unfollow' : 'auto', mirror, enabled: emitting, stage: d.stage || null,
                pose: {x: Number(d.x) || 0, y: Number(d.y) || 0, angle}, silent: Boolean(d.silent)});
            entry = {sig, ids: list, emitting: exists ? entry?.emitting : emitting};
            built.set(key, entry);
            if (!exists && burstOnly) {
                poseGroup(controller, list, Number(d.x) || 0, Number(d.y) || 0, angle);
                playOnce(controller, asset, list);
            }
        }
        entry.d = d;
        entry.asset = asset;
        if (!burstOnly && entry.emitting !== emitting) {
            entry.emitting = emitting;
            commandGroup(controller, list, emitting ? 'start' : 'stop');
        }
        poseGroup(controller, list, Number(d.x) || 0, Number(d.y) || 0, angle);
        return entry;
    };

    /** 一个场景的存档变了（或者第一次见到这个场景）：重新规范一遍它的条目。 */
    const load = (stage, data, previous) => {
        const entry = previous || {keys: new Map()};
        entry.data = data;
        const seen = new Set();
        entry.items = [];
        for (const raw of Array.isArray(data.emitters) ? data.emitters : []) {
            const it = {...SCENE_EMITTER_DEFAULTS, ...normalizeEmitterItem(raw)};
            const itemId = String(it.id || '');
            if (!itemId || seen.has(itemId)) {
                continue;
            }
            seen.add(itemId);
            let key = entry.keys.get(itemId);
            if (!key) {
                key = usedKeys.has(itemId) && usedKeys.get(itemId) !== stage ? `${stage.id}/${itemId}` : itemId;
                entry.keys.set(itemId, key);
                usedKeys.set(key, stage);
            }
            it.key = key;
            it.stage = stage;
            entry.items.push(it);
        }
        for (const [itemId, key] of [...entry.keys]) {
            if (!seen.has(itemId)) {
                entry.keys.delete(itemId);
                usedKeys.delete(key);
                overrides.delete(key);
            }
        }
        scenes.set(stage, entry);
        return entry;
    };
    /** 一个场景离场了：它摆的发射器连同飞着的粒子一起拿掉（回来时按存档重新开始）。 */
    const forget = (stage, entry) => {
        for (const key of entry.keys.values()) {
            dropGroup(built.get(key)?.ids);
            built.delete(key);
            usedKeys.delete(key);
            overrides.delete(key);
        }
        scenes.delete(stage);
    };

    /*
     * 建不出来（最常见：发射器的总名额满了）不能把这一帧打断——这里是在控制器的 tick 里跑的，抛出去整帧的模拟都没了。
     * 这一条跳过；摆在场景里的隔半秒再试，积木放的 / 播放的这一个就不要了。同一种情况每秒最多在控制台说一次。
     */
    const failed = new Map();       // 摆的条目的 key → 上次没建成是第几步
    let warnedAt = -Infinity;
    const trySync = (key, d) => {
        try {
            return syncOne(key, d);
        } catch (error) {
            const now = performance.now();
            if (now - warnedAt > 1000) {
                warnedAt = now;
                console.warn('[particles] 发射器没建成', error);
            }
            return undefined;
        }
    };

    /** 每帧一次，在模拟之前（控制器 tick 里）。 */
    const step = () => {
        stepNo++;
        const keep = new Set();
        const stages = liveStages();
        const live = new Set(stages);
        const front = foreground();
        for (const [stage, entry] of [...scenes]) {
            if (!live.has(stage)) {
                forget(stage, entry);
            }
        }
        for (const stage of stages) {
            const data = readScene(stage);
            let entry = scenes.get(stage);
            if (!entry || entry.data !== data) {
                entry = load(stage, data, entry);
            }
            if (stage === front && entry.settings !== data) {
                // 全场两项设置（粒子上限、自动降画质）：按前台场景的
                entry.settings = data;
                const max = Number(data.max);
                controller.state.maximum = Number.isFinite(max) && max > 0 ? Math.round(clampTo(max, 1, LIMITS.particles)) : LIMITS.particles;
                controller.state.quality.mode = data.adaptive ? 'adaptive' : 'fixed';
            } else if (stage !== front) {
                entry.settings = null;      // 回到前台时再应用一次
            }
            for (const it of entry.items) {
                const d = merged(it);
                if (d.on === false || d.removed) {
                    continue;
                }
                keep.add(it.key);
                if (failed.has(it.key)) {
                    if (stepNo - failed.get(it.key) < 30) {
                        continue;
                    }
                    failed.delete(it.key);
                }
                if (trySync(it.key, d) === undefined) {
                    failed.set(it.key, stepNo);
                }
            }
        }
        const alive = [];
        for (const it of runtimeItems) {
            if (it.gone) {
                continue;       // 被删除、被名额挤掉的：下面让它退场
            }
            const key = keyOf(it);
            if (it.stage && !live.has(it.stage)) {
                // 它的场景离场了：连飞着的一起拿掉
                dropGroup(built.get(key)?.ids);
                built.delete(key);
                continue;
            }
            const entry = built.get(key);
            // 播放的：建好之后至少模拟过一步，发完了、粒子也没了，就整个拿掉。起了名字的留着（能再「开始」）
            if (it.temp && entry?.ids && it.builtAt !== undefined && stepNo > it.builtAt + 1 && !stillGoing(entry, it)) {
                continue;
            }
            const made = trySync(key, it);
            if (made === undefined) {
                // 没建成：这一个不要了（不每帧重试）；已经建出来过的那几层在下面退场
                it.gone = true;
                continue;
            }
            keep.add(key);
            alive.push(it);
            if (made && it.builtAt === undefined) {
                it.builtAt = stepNo;
            }
        }
        runtimeItems = alive;
        if (failed.size > 512) {
            failed.clear();
        }
        for (const [key, entry] of built) {
            if (!keep.has(key)) {
                // 不再发，飞出去的放完再走
                dropGroup(entry.ids, true);
                built.delete(key);
            }
        }
    };

    /** 名额满了：让最早的那个退场。先挑发完了的，再挑没名字的，最后才动有名字的。 */
    const makeRoom = () => {
        const live = runtimeItems.filter(it => !it.gone);
        if (live.length < RUNTIME_EMITTERS) {
            return;
        }
        const idle = live.find(it => {
            const entry = built.get(keyOf(it));
            return entry?.ids && !stillGoing(entry, it);
        });
        (idle || live.find(it => it.temp) || live[0]).gone = true;
    };

    /** 积木放的、播放的立刻全拿掉，摆的那些回到存档的样子。给舞台就只管那个场景。 */
    const clearRuntime = stage => {
        const keepItems = [];
        for (const it of runtimeItems) {
            if (stage && it.stage && it.stage !== stage) {
                keepItems.push(it);
                continue;
            }
            dropGroup(built.get(keyOf(it))?.ids);
            built.delete(keyOf(it));
        }
        runtimeItems = keepItems;
        if (!stage) {
            overrides.clear();
            return;
        }
        for (const key of scenes.get(stage)?.keys.values() || []) {
            overrides.delete(key);
        }
    };
    // 停止、绿旗：积木放的、播放的全没了；摆的那些回到存档的样子
    const onStop = () => clearRuntime();
    // 切到一个场景（包括「重新开始本场景」）：那个场景从头开始，上一轮积木放的、改的不留
    const onSwitched = info => {
        const scene = runtime.scenes?.get?.(info?.to);
        const stage = scene ? runtime.scenes.stageOfScene(scene) : null;
        if (stage) {
            clearRuntime(stage);
        }
    };
    runtime.on?.('PROJECT_STOP_ALL', onStop);
    runtime.on?.('PROJECT_START', onStop);
    runtime.on?.('SCENE_SWITCHED', onSwitched);

    /** 「恢复原样」管的那几项：五项、参数、效果、开始 / 停止。位置、删没删不算。 */
    const RESET_KEYS = [...TUNE_KEYS, 'params', 'named', 'effect', 'run', 'legacyRate'];

    /** 一条发射器给积木用的把手。 */
    const handleOf = it => ({
        kind: it.rid ? 'runtime' : 'scene',
        key: keyOf(it),
        get data () {
            const now = currentOf(it) || it;
            return it.rid ? now : merged(now);
        },
        get asset () {
            return effectOf(controller, this.data.effect);
        },
        get group () {
            return built.get(keyOf(it))?.ids || [];
        },
        get alive () {
            if (it.rid) {
                return runtimeItems.includes(it) && !it.gone;
            }
            const now = currentOf(it);
            return Boolean(now) && now.on !== false && !merged(now).removed;
        },
        patch (p) {
            if (it.rid) {
                Object.assign(it, p);
            } else {
                overrides.set(it.key, {...(overrides.get(it.key) || {}), ...p});
            }
        },
        reset () {
            if (it.rid) {
                for (const key of RESET_KEYS) {
                    if (key in it.initial) {
                        it[key] = it.initial[key];
                    } else {
                        delete it[key];
                    }
                }
                return;
            }
            const o = overrides.get(it.key);
            if (!o) {
                return;
            }
            const kept = {};
            for (const key of Object.keys(o)) {
                if (!RESET_KEYS.includes(key)) {
                    kept[key] = o[key];
                }
            }
            if (Object.keys(kept).length) {
                overrides.set(it.key, kept);
            } else {
                overrides.delete(it.key);
            }
        },
        remove () {
            if (it.rid) {
                it.gone = true;
            } else {
                overrides.set(it.key, {...(overrides.get(it.key) || {}), removed: true});
            }
        },
        /** 同 remove：不再发，飞出去的放完（编辑器里的悬停预览停下来用）。 */
        stop () {
            this.remove();
        }
    });

    /** 这个场景里叫这个名字的（摆的 + 放的，不含播放的）；不给名字就是全部。 */
    const itemsNamed = (name, stage) => {
        const all = name === undefined;
        const at = stage || currentStage() || foreground();
        const out = [];
        for (const it of scenes.get(at)?.items || []) {
            const d = merged(it);
            if (d.on !== false && !d.removed && (all || nameOf(d) === name)) {
                out.push(it);
            }
        }
        for (const it of runtimeItems) {
            if (!it.gone && !it.temp && (!it.stage || !at || it.stage === at) && (all || it.name === name)) {
                out.push(it);
            }
        }
        return out;
    };

    return {
        step,
        /**
         * 发射器被整批关掉 / 重开之后（停止、绿旗）叫一次：按它们现在真的在不在发重新记。
         * 下一帧同步时，「什么时候发」是「一直」的那些和记的对不上，就会被开回来 —— 停止之后它们接着发。
         */
        resync () {
            for (const entry of built.values()) {
                const root = entry.ids?.[0];
                if (root) {
                    entry.emitting = Boolean(controller.emitters.get(root.id)?.emitting);
                }
            }
        },
        /** 前台场景这一节的数据（合并过默认值）。 */
        data: () => readScene(foreground()),
        /** 立刻重读一遍存档（一般不用调：每帧按引用看，变了自己重读）。 */
        refresh () {
            for (const entry of scenes.values()) {
                entry.data = null;
            }
            step();
        },
        /** 场景里叫这个名字的（摆的 + 放的）；不给名字就是全部（不含播放的）。场景不给就是现在说话的那个。 */
        find (name, stage) {
            return itemsNamed(name, stage).map(handleOf);
        },
        /** 积木下拉用：这个场景里发射器的名字（摆的 + 这次运行里放的）。场景不在场上也能问（读它的存档）。 */
        names (stage) {
            const at = stage || currentStage() || foreground();
            const out = new Set();
            for (const raw of at ? readScene(at).emitters || [] : []) {
                const it = normalizeEmitterItem(raw);
                const name = it && it.on !== false ? nameOf(it) : '';
                if (name) {
                    out.add(name);
                }
            }
            for (const it of runtimeItems) {
                if (!it.gone && !it.temp && it.name && (!it.stage || !at || it.stage === at)) {
                    out.add(it.name);
                }
            }
            return [...out];
        },
        /**
         * 放一个。
         *   - 有名字：这个场景里积木已经放过一个叫这个名字的，就把它挪过来——效果一样只挪位置（改过的值、渐变、发没发都不动，
         *     放在「重复执行」里跟着鼠标走不会每帧重炸一次）；效果不一样才换，改过的值留着。没有才新放。
         *     只认积木放的：编辑器里摆的同名发射器不被它换。
         *   - 没名字：一次性的，放完自己没。
         * 属于哪个场景：options.stage，不给就是现在说话的那个（执行这块积木的线程所在的场景）。返回它的把手。
         */
        place (options) {
            const name = String(options.name || '');
            const stage = options.stage || currentStage() || null;
            const fields = {effect: String(options.effect ?? ''), x: Number(options.x) || 0, y: Number(options.y) || 0};
            if (name) {
                const hit = runtimeItems.find(it => !it.gone && !it.temp && it.name === name && it.stage === stage);
                if (hit) {
                    hit.x = fields.x;
                    hit.y = fields.y;
                    if (hit.effect !== fields.effect) {
                        hit.effect = fields.effect;
                        hit.initial.effect = fields.effect;
                    }
                    return handleOf(hit);
                }
            }
            makeRoom();
            const it = {...SCENE_EMITTER_DEFAULTS, ...options, ...fields, name, stage, rid: ++serial, temp: !name, id: undefined};
            it.initial = {...it};
            runtimeItems.push(it);
            return handleOf(it);
        },
        /** 积木放的、播放的全删（「删除发射器 [全部放的]」）：不再发，飞出去的放完。给舞台就只删那个场景的。 */
        removeRuntime (stage) {
            for (const it of runtimeItems) {
                if (!stage || !it.stage || it.stage === stage) {
                    it.gone = true;
                }
            }
        },
        /** 播放出来的（没名字的）立刻全拿掉，连飞着的粒子一起（「清空所有粒子」）。给舞台就只管那个场景的。 */
        clearPlays (stage) {
            const keepItems = [];
            for (const it of runtimeItems) {
                if (it.temp && (!stage || !it.stage || it.stage === stage)) {
                    dropGroup(built.get(keyOf(it))?.ids);
                    built.delete(keyOf(it));
                } else {
                    keepItems.push(it);
                }
            }
            runtimeItems = keepItems;
        },
        /** 现在有几个积木放的 / 播放的（调试、验收用）。 */
        runtimeCount () {
            return runtimeItems.filter(it => !it.gone).length;
        },
        dispose () {
            runtime.off?.('PROJECT_STOP_ALL', onStop);
            runtime.off?.('PROJECT_START', onStop);
            runtime.off?.('SCENE_SWITCHED', onSwitched);
            clearRuntime();
            for (const entry of built.values()) {
                dropGroup(entry.ids);
            }
            built.clear();
            scenes.clear();
            usedKeys.clear();
        }
    };
}
