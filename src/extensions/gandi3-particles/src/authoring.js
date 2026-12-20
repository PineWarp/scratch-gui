/**
 * 编辑层：粒子编辑器里看到的「模块栈」「效果参数」，和运行时那份扁平配置之间的换算。
 *
 * 引擎只认扁平配置（config.js 的 normalizeEmitter）。编辑器把每一层画成一条模块栈：发射 → 出生 →
 * 每帧 → 外观 → 事件，不用的模块不出现，用的可以临时关掉。存档里仍然是扁平配置，外加两样
 * 只给编辑器和实例化用的东西：
 *
 *   - `stack`：这一层显示哪些模块、什么顺序、开没开 —— [{id, type, on}]。一个模块没在栈里或者
 *     关着，实例化时把它管的字段写回「不起作用」的值（NEUTRAL），所以关掉重力就是真的没有重力，
 *     再打开时原来的数还在。
 *   - `bind`：哪个字段挂到了效果参数上 —— {字段路径: {param, scale}}。实例化时按这一只的参数值换掉。
 *
 * 效果本身多一张参数表 `params`：[{id, name, type, default, min, max}]。放置页（每个挂件、场景
 * 发射器各自一份）和积木改的就是这些值。
 */
import {copy, number, clamp} from './config.js';

/** 五段，按执行顺序。 */
export const STAGES = ['spawn', 'init', 'update', 'look', 'event'];

/*
 * 模块类型：属于哪一段、管哪些字段、关掉时这些字段写成什么。fixed 的不能删也不能关
 * （发射器本身的设置、初始值、外观 —— 没有它们一颗粒子都画不出来）。
 * list 的是一列里的一项（二期的力、事件、设置属性），按 id 对应配置里那一列的条目。
 */
export const MODULE_TYPES = {
    emitter: {stage: 'spawn', fixed: true},
    rate: {stage: 'spawn', neutral: {rate: 0}},
    burst: {stage: 'spawn', neutral: {burst: 0}},
    bursts: {stage: 'spawn', neutral: {bursts: []}},
    distance: {stage: 'spawn', neutral: {spawnDistance: 0}},
    eventOnly: {stage: 'spawn', neutral: {eventOnly: false}},
    shape: {stage: 'init', neutral: {'shape.type': 'point'}},
    initial: {stage: 'init', fixed: true},
    recycle: {stage: 'init', neutral: {'environment.recycle': false}},
    gravity: {stage: 'update', neutral: {'motion.gravityX': 0, 'motion.gravityY': 0}},
    wind: {stage: 'update', neutral: {'motion.windX': 0, 'motion.windY': 0}},
    drag: {stage: 'update', neutral: {'motion.drag': 0}},
    jitter: {stage: 'update', neutral: {'motion.noise': 0}},
    sizeLife: {stage: 'update', neutral: {'curves.size': [[0, 1], [1, 1]]}},
    alphaLife: {stage: 'update', neutral: {'curves.alpha': [[0, 1], [1, 1]]}},
    speedLife: {stage: 'update', neutral: {'curves.speed': [[0, 1], [1, 1]]}},
    rotationLife: {stage: 'update', neutral: {'curves.rotation': [[0, 0], [1, 0]]}},
    colorLife: {stage: 'update', neutral: {'curves.color': [[0, '#ffffff'], [1, '#ffffff']]}},
    collision: {stage: 'update', neutral: {'collision.enabled': false}},
    physics: {stage: 'update', neutral: {'physics.enabled': false}},
    // 一列里的一项：栈里一项对应列表里 id 相同的那一条
    force: {stage: 'update', list: 'forces'},
    setInit: {stage: 'init', list: 'setters', match: it => it.stage === 'init'},
    setUpdate: {stage: 'update', list: 'setters', match: it => it.stage !== 'init'},
    event: {stage: 'event', list: 'events'},
    look: {stage: 'look', fixed: true},
    shader: {stage: 'look', neutral: {'appearance.shader.enabled': false}},
    trail: {stage: 'look', neutral: {'trail.mode': 'none'}},
    light: {stage: 'look', neutral: {'lighting.glow': 0, 'lighting.illuminate': 0}},
    transition: {stage: 'event', neutral: {'transition.enabled': false}},
    script: {stage: 'update', neutral: {'script.moduleId': ''}}
};

/** 新建一层、旧效果推出栈时的默认顺序。 */
export const DEFAULT_ORDER = Object.keys(MODULE_TYPES);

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
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 这个模块在这份配置里算不算「用上了」（和关掉时的样子不一样）。 */
export const moduleInUse = (config, type) => {
    const def = MODULE_TYPES[type];
    if (!def || def.list) {
        return false;
    }
    if (def.fixed) {
        return true;
    }
    return Object.entries(def.neutral).some(([path, value]) => {
        const current = getPath(config, path);
        return current !== undefined && !same(current, value);
    });
};

/**
 * 旧效果（没有 stack）推一条栈出来：固定的三个加上用上了的那些。
 * 这样老效果打开时，右栏只出现它真正用到的模块。
 */
export const deriveStack = config => DEFAULT_ORDER.flatMap(type => {
    const def = MODULE_TYPES[type];
    if (def.list) {
        return listItems(config, type).map(it => ({id: it.id, type, on: true}));
    }
    return moduleInUse(config, type) ? [{id: type, type, on: true}] : [];
});

/** 一列模块在配置里对应的那些条目。 */
const listItems = (config, type) => {
    const def = MODULE_TYPES[type];
    const list = Array.isArray(config?.[def.list]) ? config[def.list] : [];
    return def.match ? list.filter(def.match) : list;
};
/** 条目 id → 它是哪一种一列模块。 */
const listTypeOf = (config, id) => Object.keys(MODULE_TYPES).find(type => MODULE_TYPES[type].list && listItems(config, type).some(it => it.id === id));

const hsl = value => {
    const n = parseInt(String(value).slice(1, 7), 16);
    const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
    if (!d) {
        return [0, 0, l];
    }
    const s = d / (1 - Math.abs(2 * l - 1));
    const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h * 60, s, l];
};
const hex = (h, s, l) => {
    const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
    const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return `#${[r, g, b].map(v => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('')}`;
};
/**
 * 换颜色：渐变里每个色标换成这个颜色的色相和饱和度，亮度留着。火焰「亮黄 → 橙 → 暗红」
 * 换成蓝色是「亮蓝 → 蓝 → 暗蓝」，明暗层次还在；直接换成一个纯色就成了一块平的色块。
 */
export const recolor = (stops, color) => {
    const [h, s] = hsl(color);
    const n = parseInt(String(color).slice(1, 7), 16);
    const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    return (stops || [[0, '#ffffff']]).map(([t, c]) => {
        const [, cs, cl] = hsl(c);
        // 没有颜色的色标（白、灰：雪、烟、白点）换色相换不出东西，直接染上去，原来的亮度当系数
        if (cs < 0.12) {
            return [t, `#${rgb.map(v => Math.round(v * cl).toString(16).padStart(2, '0')).join('')}`];
        }
        return [t, hex(h, s, cl)];
    });
};

const PARAM_TYPES = ['number', 'color', 'bool'];
/** 参数不能叫这些：积木属性下拉里它们是五项和「粒子数」（中英都算）。 */
export const RESERVED_PARAM_NAMES = new Set(['amount', 'size', 'direction', 'opacity', 'color', 'count',
    '数量', '大小', '方向', '不透明度', '颜色', '粒子数']);
const PARAM_ID = /^[A-Za-z0-9_一-鿿]{1,40}$/;
const COLOR = /^#[0-9a-f]{6}$/i;

/** 效果参数表：最多 16 个，id 唯一。 */
export const normalizeParams = v => {
    const out = [];
    for (const p of Array.isArray(v) ? v : []) {
        if (!p || typeof p !== 'object' || out.length >= 16) {
            continue;
        }
        const id = String(p.id || '').trim();
        if (!PARAM_ID.test(id) || out.some(x => x.id === id)) {
            continue;
        }
        const type = PARAM_TYPES.includes(p.type) ? p.type : 'number';
        const min = number(p.min, 0), max = number(p.max, type === 'number' ? 2 : 1);
        const lo = Math.min(min, max), hi = Math.max(min, max);
        let def;
        if (type === 'color') {
            def = COLOR.test(String(p.default)) ? String(p.default).toLowerCase() : '#ffffff';
        } else if (type === 'bool') {
            def = Boolean(p.default);
        } else {
            def = clamp(number(p.default, 1), lo, hi);
        }
        // 积木按名字找参数：一个效果里不能重名，也不能叫五项和「粒子数」的名字（界面起名时就拦，这里兜底加序号）
        let name = String(p.name || id).trim().slice(0, 40) || id;
        for (let n = 2; RESERVED_PARAM_NAMES.has(name.toLowerCase()) || out.some(x => x.name === name); n++) {
            name = `${String(p.name || id).trim().slice(0, 36)} ${n}`;
        }
        out.push({id, name, type, default: def,
            ...(type === 'number' ? {min: lo, max: hi, step: clamp(number(p.step, 0.01), 0.0001, 1000)} : {})});
    }
    return out;
};

/** 这一层的栈：没给就按配置推；类型不认识的、重复的丢掉；固定的三个缺了补上。 */
export const normalizeStack = (v, config) => {
    if (!Array.isArray(v)) {
        return deriveStack(config);
    }
    const out = [];
    for (const it of v) {
        if (!it || typeof it !== 'object' || out.length >= 64) {
            continue;
        }
        const type = String(it.type || '');
        const def = MODULE_TYPES[type];
        if (!def) {
            continue;
        }
        const id = String(it.id || type).slice(0, 40);
        if (out.some(x => x.id === id) || (!def.list && id !== type)) {
            continue;
        }
        // 一列的：配置里得真有这一条（类型跟着条目走：设置属性从「每帧」改成「出生时」换段）
        if (def.list) {
            const real = listTypeOf(config, id);
            if (!real) {
                continue;
            }
            out.push({id, type: real, on: it.on !== false});
            continue;
        }
        out.push({id, type, on: def.fixed ? true : it.on !== false});
    }
    for (const type of DEFAULT_ORDER) {
        if (MODULE_TYPES[type].fixed && !out.some(x => x.type === type)) {
            out.push({id: type, type, on: true});
        }
        // 配置里有、栈里没有的条目补上（积木、旧存档写进来的），不让它们藏起来
        if (MODULE_TYPES[type].list) {
            for (const item of listItems(config, type)) {
                if (!out.some(x => x.id === item.id)) {
                    out.push({id: item.id, type, on: true});
                }
            }
        }
    }
    return out;
};

/** 字段 → 参数的绑定：{路径: {param, scale}}。只收参数表里有的参数。 */
export const normalizeBind = (v, params) => {
    const out = {};
    if (!v || typeof v !== 'object') {
        return out;
    }
    for (const [path, b] of Object.entries(v)) {
        if (!b || typeof b !== 'object' || !/^[a-zA-Z.]{1,60}$/.test(path)) {
            continue;
        }
        const param = String(b.param || '');
        if (!params.some(p => p.id === param)) {
            continue;
        }
        out[path] = {param, scale: number(b.scale, 1)};
    }
    return out;
};

/*
 * 表达式（layer.exprs：字段路径 → 一行式子）。出生时定下的几项（寿命、速度、大小、旋转、角速度）每颗粒子
 * 算一次，编成「出生时设置属性」；其余的（速率、方向、重力……）是整个发射器的数，每一步按发射器时间算一次，
 * 编成 modulate 的 expr 条目。式子本身在 expressions.js。
 */
export const EXPR_BIRTH = {life: 'life', speed: 'speed', size: 'size', rotation: 'rotation', spin: 'spin'};
export const EXPR_PATHS = ['rate', 'speed', 'life', 'size', 'direction', 'spread', 'rotation', 'spin', 'motion.gravityX', 'motion.gravityY',
    'motion.windX', 'motion.windY', 'motion.drag', 'motion.noise', 'shape.width', 'shape.height'];
export const normalizeExprs = v => {
    const out = {};
    if (!v || typeof v !== 'object') {
        return out;
    }
    for (const [path, src] of Object.entries(v)) {
        if (EXPR_PATHS.includes(path) && typeof src === 'string' && src.trim()) {
            out[path] = src.slice(0, 2000);
        }
    }
    return out;
};

/** 一只挂件 / 场景发射器的参数值：它自己给的，没给的用参数表的默认值。 */
export const paramValues = (params, given) => {
    const out = {};
    for (const p of params || []) {
        const v = given && Object.hasOwn(given, p.id) ? given[p.id] : undefined;
        if (p.type === 'color') {
            out[p.id] = COLOR.test(String(v)) ? String(v).toLowerCase() : p.default;
        } else if (p.type === 'bool') {
            // 积木传进来的是文字：「false」「0」「关」都算关
            out[p.id] = v === undefined ? p.default : v === true || v === 1 || ['true', '1', 'on', '开'].includes(String(v));
        } else {
            out[p.id] = v === undefined || !Number.isFinite(Number(v)) ? p.default : Number(v);
        }
    }
    return out;
};

/*
 * 数值字段挂到数值参数：普通字段 = 参数 × 倍数；范围字段（寿命、速度这种 [最小, 最大]）整段
 * 乘上「参数 × 倍数」，随机的幅度保留。颜色字段挂颜色参数：直接换成参数的颜色。开关参数挂
 * 开关字段：开关跟着参数走（倍数为负时反过来）。
 */
const applyBind = (config, path, b, value, param) => {
    const current = getPath(config, path);
    if (current === undefined) {
        return;
    }
    if (param.type === 'color') {
        if (typeof current === 'string') {
            setPath(config, path, value);
        } else if (Array.isArray(current) && Array.isArray(current[0]) && typeof current[0][1] === 'string') {
            // 颜色渐变挂到颜色参数：保留每一站的明暗，换成参数的色相（和放置页「颜色」同一个规矩）
            setPath(config, path, recolor(current, value));
        }
        return;
    }
    if (param.type === 'bool') {
        if (typeof current === 'boolean') {
            setPath(config, path, b.scale < 0 ? !value : Boolean(value));
        }
        return;
    }
    const k = Number(value) * b.scale;
    if (Array.isArray(current) && current.length === 2 && current.every(n => typeof n === 'number')) {
        setPath(config, path, [current[0] * k, current[1] * k]);
    } else if (typeof current === 'number') {
        setPath(config, path, k);
    }
};

/**
 * 编辑层 → 运行时配置：关着的、不在栈里的模块写回不起作用的值；挂了参数的字段换成参数的值。
 * 不改传进来的对象。
 */
export const compileLayer = (layer, params = [], values = {}, attributes = []) => {
    const out = copy(layer);
    // 效果的属性表每一层都带着（设置属性、事件继承、着色器按它找）
    out.attributes = copy(attributes);
    const stack = normalizeStack(layer.stack, layer);
    const live = new Set(stack.filter(it => it.on).map(it => it.id));
    // 一列的：只留开着的条目，按栈里的先后排（栈里拖动排序就是改执行的先后：两个设置属性改同一样东西时后一个在前一个的结果上算）
    const order = new Map(stack.map((it, i) => [it.id, i]));
    for (const key of new Set(Object.values(MODULE_TYPES).filter(d => d.list).map(d => d.list))) {
        if (Array.isArray(out[key])) {
            out[key] = out[key].filter(it => live.has(it.id)).sort((a, b) => order.get(a.id) - order.get(b.id));
        }
    }
    for (const [type, def] of Object.entries(MODULE_TYPES)) {
        if (def.fixed || def.list || live.has(type)) {
            continue;
        }
        for (const [path, value] of Object.entries(def.neutral)) {
            if (getPath(out, path) !== undefined) {
                setPath(out, path, value);
            }
        }
    }
    const bind = normalizeBind(layer.bind, params);
    for (const [path, b] of Object.entries(bind)) {
        const param = params.find(p => p.id === b.param);
        applyBind(out, path, b, values[b.param], param);
    }
    // 表达式：出生时的 → 设置属性；整个发射器的 → modulate
    const exprs = normalizeExprs(layer.exprs);
    for (const [path, src] of Object.entries(exprs)) {
        if (EXPR_BIRTH[path]) {
            out.setters = [...(out.setters || []), {id: `expr-${path}`, stage: 'init', target: EXPR_BIRTH[path], op: 'set', source: {mode: 'expr', expr: src}}];
        } else {
            out.modulate = [...(out.modulate || []).filter(m => m.path !== path), {path, mode: 'expr', expr: src}];
        }
    }
    out.paramValues = {...values};
    out.paramDefs = params.map(p => ({id: p.id, name: p.name, type: p.type, default: p.default}));
    delete out.stack;
    delete out.bind;
    delete out.exprs;
    return out;
};
