/**
 * 效果的存档形状（v2）和引擎里用的那份「资源」之间的换算。
 *
 * 存进作品、交给粒子编辑器 / 光与粒子页的是**效果文档**：
 *
 *   {v: 2, id, name, folder, rev, params, vars, code, main, layers: [层]}
 *
 * 每一层只有效果自己的性质（放到角色 / 场景上之后才有的东西——绑定、图层、区域、参数值——不在里面）；
 * 一列的东西（力、子粒子、设置属性、定时爆发）每条自己带 `on`，数组顺序就是执行顺序；「变成另一层」
 * 是 `events` 里时机为 `life`、带 `become` 的一条。
 *
 * 引擎内部（模拟、装配同步、预览）还按原来那份资源干活：`{rootId, emitters: [扁平配置 + stack + bind + exprs],
 * attributes, modules}`。两边只在这个文件里换算：控制器读档 / 存档、以及名字带 Effect 的那组接口走这里。
 * 换算是可逆的：资源 → 文档 → 资源，编译出来的运行时配置一样（tools 里有对照脚本）。
 */
import {copy, normalizeAsset, number, clamp} from './config.js';
import {MODULE_TYPES, normalizeStack} from './authoring.js';

export const EFFECT_VERSION = 2;

/** 新效果的 id：字母数字下划线短横，定了不变。旧档里中文的 id 读进来照用（装配里按它引用）。 */
export const EFFECT_ID = /^[A-Za-z0-9_\-一-鿿]{1,80}$/;

const getPath = (o, path) => path.split('.').reduce((x, k) => (x === null || x === undefined ? undefined : x[k]), o);
const setPath = (o, path, value) => {
    const keys = path.split('.');
    let x = o;
    for (const k of keys.slice(0, -1)) {
        if (!x[k] || typeof x[k] !== 'object') {
            x[k] = {};
        }
        x = x[k];
    }
    x[keys.at(-1)] = copy(value);
};

/** 一层里不进文档的字段：放出来之后才有的、运行时塞进去的、已经并到别处的。 */
const LAYER_DROP = ['template', 'enabled', 'cameraMode', 'region', 'binding', 'order', 'transition', 'attributes',
    'paramValues', 'paramDefs', 'siblings', 'stack'];
/** 文档里光照一节只有这四项；其余的引擎里用默认值。 */
const LIGHT_KEYS = ['illuminate', 'radius', 'receive'];
/** 一列的东西：配置里的键。 */
const LISTS = ['forces', 'setters', 'events'];

/** 「变成另一层」在文档里那条事件的 id。 */
const BECOME_ID = 'become';

const eventToDoc = (ev, on) => ({
    id: ev.id, on, when: ev.on, every: ev.every, target: ev.target, count: ev.count, probability: ev.probability,
    inheritVelocity: ev.inheritVelocity, inheritColor: ev.inheritColor, inheritSize: ev.inheritSize,
    inheritVars: ev.inheritAttributes !== false, notify: ev.broadcast || ''
});

/** 引擎里的一层 → 文档里的一层。 */
const layerToDoc = layer => {
    const stack = normalizeStack(layer.stack, layer);
    const live = new Set(stack.filter(it => it.on).map(it => it.id));
    const order = new Map(stack.map((it, i) => [it.id, i]));
    const out = copy(layer);
    // 关着的单项写成不起作用的值：文档里「是不是中性值」就是「用没用」
    for (const [type, def] of Object.entries(MODULE_TYPES)) {
        if (def.fixed || def.list || live.has(type) || type === 'transition') {
            continue;
        }
        for (const [path, value] of Object.entries(def.neutral)) {
            if (getPath(out, path) !== undefined) {
                setPath(out, path, value);
            }
        }
    }
    // 一列的：按栈里的先后排，开没开写在每条自己身上
    for (const key of LISTS) {
        const list = Array.isArray(out[key]) ? out[key] : [];
        list.sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
        out[key] = key === 'events' ?
            list.map(ev => eventToDoc(ev, live.has(ev.id))) :
            list.map(it => ({...it, on: live.has(it.id)}));
    }
    out.bursts = (out.bursts || []).map(b => ({...b, on: true}));
    // 「变成另一层」并进 events：寿命到某一刻，这一颗变成目标层的一颗
    const t = layer.transition;
    if (t && t.targetId) {
        out.events.push({
            id: BECOME_ID, on: Boolean(t.enabled) && live.has('transition'), when: 'life', at: t.at, unit: t.unit,
            target: t.targetId, become: true, count: 1, probability: t.probability,
            inheritVelocity: t.inheritVelocity, inheritColor: false, inheritSize: Boolean(t.inheritSize),
            inheritVars: true, notify: ''
        });
    }
    const light = out.lighting || {};
    out.lighting = {emission: light.glow ?? 0};
    for (const key of LIGHT_KEYS) {
        out.lighting[key] = light[key];
    }
    const col = out.collision || {};
    out.collision = {on: Boolean(col.enabled), response: col.response, restitution: col.restitution, pierce: col.pierce,
        radius: col.radius, edge: col.edge !== false};
    // 开关键一律 on（引擎里这几处叫 enabled）
    {
        const {enabled, ...rest} = out.physics || {};
        out.physics = {on: Boolean(enabled), ...rest};
        const shader = out.appearance?.shader || {};
        out.appearance = {...out.appearance, shader: {on: Boolean(shader.enabled), code: shader.code || ''}};
    }
    out.script = {id: out.script?.moduleId || '', on: out.script?.enabled !== false};
    // 引擎里「不随镜头」有两种写法（space: 'screen'，或者 cameraMode: 'unfollow'），文档里只有前一种
    if (layer.cameraMode === 'unfollow' && out.space === 'world') {
        out.space = 'screen';
    }
    for (const key of LAYER_DROP) {
        delete out[key];
    }
    return out;
};

/** 引擎里的资源 → 效果文档。 */
export const assetToEffect = asset => {
    if (!asset) {
        return null;
    }
    const code = {};
    for (const [id, m] of Object.entries(asset.modules || {})) {
        code[id] = {name: m.name || id, code: m.code || ''};
    }
    return {
        v: EFFECT_VERSION,
        id: asset.id,
        name: asset.name,
        folder: asset.folder || '',
        ...(asset.description ? {description: asset.description} : {}),
        ...(asset.tags ? {tags: asset.tags} : {}),
        ...(asset.thumbTime === undefined ? {} : {thumbTime: asset.thumbTime}),
        rev: asset.rev || 0,
        params: copy(asset.params || []),
        vars: copy(asset.attributes || []),
        code,
        main: asset.rootId,
        layers: asset.emitters.map(layerToDoc),
        ...(asset.builtin ? {builtin: true} : {}),
        ...(asset.example ? {example: true} : {})
    };
};

/** 文档里的一层 → 引擎里那份扁平配置的原料（还没规范化）。off：关着的一列条目的 id，规范化之后再写进栈。 */
const layerFromDoc = (layer, off) => {
    const out = copy(layer);
    const events = [];
    let transition = null;
    for (const ev of Array.isArray(layer.events) ? layer.events : []) {
        if (!ev || typeof ev !== 'object') {
            continue;
        }
        if (ev.when === 'life') {
            // 这一版一层只认一条「变成」；多出来的不要
            if (!transition && ev.become !== false) {
                transition = {enabled: ev.on !== false, targetId: String(ev.target || ''), unit: ev.unit === 'seconds' ? 'seconds' : 'life',
                    at: number(ev.at, .8), probability: number(ev.probability, 1), inheritVelocity: clamp(number(ev.inheritVelocity, 1), 0, 1),
                    inheritSize: Boolean(ev.inheritSize)};
            }
            continue;
        }
        if (ev.on === false && ev.id) {
            off.add(String(ev.id));
        }
        events.push({id: ev.id, on: ev.when, every: ev.every, target: ev.target, count: ev.count, probability: ev.probability,
            inheritVelocity: ev.inheritVelocity, inheritColor: ev.inheritColor, inheritSize: ev.inheritSize,
            inheritAttributes: ev.inheritVars !== false, broadcast: ev.notify || ''});
    }
    out.events = events;
    out.transition = transition || {enabled: false};
    for (const key of ['forces', 'setters']) {
        out[key] = (Array.isArray(layer[key]) ? layer[key] : []).filter(it => it && typeof it === 'object').map(it => {
            if (it.on === false && it.id) {
                off.add(String(it.id));
            }
            const {on, ...rest} = it;
            return rest;
        });
    }
    // 定时爆发关着的那几把直接不要：引擎里它们没有单独的开关
    out.bursts = (Array.isArray(layer.bursts) ? layer.bursts : []).filter(b => b && b.on !== false).map(({on, ...rest}) => rest);
    const light = layer.lighting || {};
    out.lighting = {glow: light.emission ?? light.glow ?? 0};
    for (const key of LIGHT_KEYS) {
        if (light[key] !== undefined) {
            out.lighting[key] = light[key];
        }
    }
    out.script = {moduleId: String(layer.script?.id ?? layer.script?.moduleId ?? ''), enabled: (layer.script?.on ?? layer.script?.enabled) !== false, params: {}};
    // 开关键：文档里是 on，引擎里是 enabled
    if (layer.collision && typeof layer.collision === 'object') {
        const {on, ...rest} = layer.collision;
        out.collision = {...rest, enabled: Boolean(on ?? rest.enabled)};
    }
    if (layer.physics && typeof layer.physics === 'object') {
        const {on, ...rest} = layer.physics;
        out.physics = {...rest, enabled: Boolean(on ?? rest.enabled)};
    }
    if (layer.appearance?.shader && typeof layer.appearance.shader === 'object') {
        const {on, ...rest} = layer.appearance.shader;
        out.appearance = {...out.appearance, shader: {...rest, enabled: Boolean(on ?? rest.enabled)}};
    }
    delete out.stack;
    return out;
};

/**
 * 效果文档 → 引擎里的资源（规范化过的）。认不出版本的（旧档那份资源）原样交给 normalizeAsset。
 */
export const effectToAsset = (doc, id = doc?.id || 'effect') => {
    if (!doc || typeof doc !== 'object') {
        return normalizeAsset({}, id);
    }
    if (!Array.isArray(doc.layers)) {
        // 旧形状（emitters / rootId / attributes / modules）：就是引擎里那份
        return normalizeAsset(copy(doc), id);
    }
    const offs = [];
    const emitters = doc.layers.filter(l => l && typeof l === 'object').map(layer => {
        const off = new Set();
        offs.push(off);
        return layerFromDoc(layer, off);
    });
    const modules = {};
    for (const [mid, m] of Object.entries(doc.code && typeof doc.code === 'object' ? doc.code : {})) {
        modules[mid] = {id: mid, name: m?.name || mid, code: String(m?.code || '')};
    }
    const asset = normalizeAsset({
        id: doc.id || id, name: doc.name, folder: doc.folder, description: doc.description, tags: doc.tags, thumbTime: doc.thumbTime,
        rev: doc.rev, params: doc.params, attributes: doc.vars, modules, rootId: doc.main, emitters
    }, id);
    // 关着的一列条目：栈里标成关（规范化推出来的栈默认都开着）
    asset.emitters.forEach((layer, i) => {
        const off = offs[i];
        if (!off || !off.size) {
            return;
        }
        for (const it of layer.stack) {
            if (off.has(it.id)) {
                it.on = false;
            }
        }
    });
    // 「变成」关着：transition.enabled 已经是 false，栈里那一项跟着关
    return asset;
};

/** 补齐字段、夹范围：文档 → 资源 → 文档。编辑器改了结构之后调一下，拿到的每一层都是完整的。 */
export const normalizeEffect = (doc, id = doc?.id || 'effect') => {
    const asset = effectToAsset(doc, id);
    const out = assetToEffect(asset);
    if (doc?.builtin) {
        out.builtin = true;
    }
    if (doc?.example) {
        out.example = true;
    }
    return out;
};

/**
 * 一个效果会不会自己结束：每一层都不是一直发。
 * 只由别的层生成的不算；没有持续时长的，要求既不按速率发、也不按距离发、没有拖尾式的发射、没有无限重复的定时爆发；
 * 有持续时长的要求不循环。
 */
export const assetIsFinite = asset => {
    if (!asset || !Array.isArray(asset.emitters) || !asset.emitters.length) {
        return true;
    }
    return asset.emitters.every(e => {
        if (e.eventOnly) {
            return true;
        }
        if (e.duration > 0) {
            return !e.loop;
        }
        const stack = normalizeStack(e.stack, e);
        const live = type => stack.some(it => it.type === type && it.on);
        const rate = live('rate') && (e.rate > 0 || (e.modulate || []).some(m => m.path === 'rate') || Boolean(e.exprs?.rate));
        const endless = live('bursts') && (e.bursts || []).some(b => b.cycles === 0);
        const moving = live('distance') && e.spawnDistance > 0 || live('trail') && ['particles', 'ribbon'].includes(e.trail?.mode);
        return !rate && !endless && !moving;
    });
};

/* ---------- 发射器（挂在角色上 / 摆在场景里的那一条） ---------- */

const blank = v => v === '' || v === undefined || v === null;
const numOrBlank = v => (blank(v) || !Number.isFinite(Number(v)) ? '' : Number(v));

const LEGACY_ITEM_KEYS = ['asset', 'trigger', 'sizeScale', 'rate', 'spread', 'layer'];
const itemCache = new WeakMap();

/**
 * 发射器这一条规范成 v2 的键：`effect` `when` `amount` `size` `opacity`…。
 *
 * 旧档的条目带着 `asset` `trigger` `sizeScale` `rate` `spread` `layer`（前后，现在叫 `order`）：**旧键在，就以旧键为准**（同步层给过来的条目
 * 已经合并过默认值，默认值里有新键，没法拿「有没有新键」判断新旧）。所以新界面写回一条旧条目时要把这五个旧键删掉
 * （或者直接存这里返回的对象）。`rate`（每秒多少颗，只改主层）换算成「数量 %」要知道效果，留在 `legacyRate` 上由装配
 * 那边算；`spread` 没有对应的新项，丢掉。
 *
 * 不改传进来的对象；没有旧键的原样返回同一个对象，有旧键的换算一次按原对象记住（同步层按引用判断变没变）。
 */
export const normalizeEmitterItem = it => {
    if (!it || typeof it !== 'object') {
        return it;
    }
    if (!LEGACY_ITEM_KEYS.some(key => key in it)) {
        return it;
    }
    const hit = itemCache.get(it);
    if (hit) {
        return hit;
    }
    const {asset, trigger, sizeScale, rate, spread, layer, ...rest} = it;
    const out = {...rest, v: EFFECT_VERSION};
    if (asset !== undefined) {
        out.effect = asset;
    }
    if (layer !== undefined) {
        out.order = layer;
    }
    if (trigger !== undefined) {
        out.when = trigger;
    }
    if (!blank(sizeScale) && Number.isFinite(Number(sizeScale))) {
        out.size = Number(sizeScale) * 100;
    }
    if (!blank(rate) && Number.isFinite(Number(rate))) {
        out.legacyRate = Number(rate);
    }
    Object.freeze(out);
    itemCache.set(it, out);
    return out;
};

/** 存档用：把一条发射器写成干净的 v2（旧键去掉、数值规整）。新界面写回旧条目之前过一遍。 */
export const cleanEmitterItem = it => {
    const out = {...normalizeEmitterItem(it), v: EFFECT_VERSION};
    delete out.legacyRate;
    // 五项：没设就不写这个键（不用空串占位）
    for (const key of ['amount', 'size', 'direction', 'opacity']) {
        const n = numOrBlank(out[key]);
        if (n === '') {
            delete out[key];
        } else {
            out[key] = n;
        }
    }
    if (blank(out.color)) {
        delete out.color;
    }
    delete out.angle;
    return out;
};
