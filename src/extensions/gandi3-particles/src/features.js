/**
 * 粒子编辑器二期的几样「原料」：力场、设置属性、形状采样、事件。模拟（simulation.js）在固定的
 * 几个地方调进来，这里不碰池子以外的东西。
 *
 *   - 力（config.forces）：噪声场（curl，粒子顺着看不见的气流走，不聚团）、漩涡、吸引 / 排斥、
 *     限速、流场图、湍流。中心 x / y 相对发射器；吸引的目标还可以是鼠标或某个角色。
 *   - 设置属性（config.setters）：出生时或每帧，把一个属性（大小、透明度、颜色、速度、旋转、
 *     自己声明的属性……）设成 / 加上 / 乘上一个值；值是常数、随机、曲线、两条曲线之间随机、渐变，
 *     曲线的横轴可以是寿命进度、年龄、速度、发射器时间、每颗粒子自己的随机数或某个属性。
 *   - 形状（config.shape）：弧、图片（造型的实心 / 边缘，可带朝向和颜色）、文字、路径。图片和
 *     文字要先读像素，由控制器异步准备好交给模拟（sim.shapeSamples），没准备好之前按点发。
 *   - 事件（config.events）：出生、死亡、碰撞、每隔几秒、每走几像素，在另一层生成几颗。模拟只把
 *     「谁在哪、什么速度颜色大小」记进 sim.eventOut，控制器在这一步所有发射器都走完之后统一生成。
 */
import {clamp, sampleCurve, rgb} from './config.js';

/* ---------- 噪声 ---------- */

const PERM = new Uint8Array(512);
{
    let s = 1234567;
    const p = Array.from({length: 256}, (_, i) => i);
    for (let i = 255; i > 0; i--) {
        s = (s * 1103515245 + 12345) >>> 0;
        const j = s % (i + 1);
        [p[i], p[j]] = [p[j], p[i]];
    }
    for (let i = 0; i < 512; i++) {
        PERM[i] = p[i & 255];
    }
}
const GRAD = new Float32Array(512);
for (let i = 0; i < 256; i++) {
    const a = PERM[i] / 256 * Math.PI * 2;
    GRAD[i * 2] = Math.cos(a);
    GRAD[i * 2 + 1] = Math.sin(a);
}
const fade = t => t * t * t * (t * (t * 6 - 15) + 10);

/** 二维梯度噪声（Perlin），大致在 -0.7..0.7。seed 挪开采样位置，不同的力场不一样。 */
export const noise2 = (x, y, seed = 0) => {
    x += seed * 17.13;
    y += seed * 31.71;
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const X = xi & 255, Y = yi & 255;
    const dot = (h, dx, dy) => GRAD[h * 2] * dx + GRAD[h * 2 + 1] * dy;
    const aa = PERM[PERM[X] + Y], ab = PERM[PERM[X] + Y + 1], ba = PERM[PERM[X + 1] + Y], bb = PERM[PERM[X + 1] + Y + 1];
    const u = fade(xf), v = fade(yf);
    const x1 = dot(aa, xf, yf) + u * (dot(ba, xf - 1, yf) - dot(aa, xf, yf));
    const x2 = dot(ab, xf, yf - 1) + u * (dot(bb, xf - 1, yf - 1) - dot(ab, xf, yf - 1));
    return x1 + v * (x2 - x1);
};

/** 旋度噪声：势函数的旋度，无散的速度场（粒子不会聚成一团）。out = [vx, vy]。 */
export const curl2 = (x, y, t, seed, out) => {
    const e = 0.5;
    const n1 = noise2(x, y + e + t, seed), n2 = noise2(x, y - e + t, seed);
    const n3 = noise2(x + e + t * 0.7, y, seed), n4 = noise2(x - e + t * 0.7, y, seed);
    out[0] = (n1 - n2) / (2 * e);
    out[1] = -(n3 - n4) / (2 * e);
    return out;
};

/* ---------- 力 ---------- */

const falloffOf = (f, d) => {
    if (!f.radius) {
        return 1;
    }
    const t = d / f.radius;
    if (t >= 1) {
        return f.falloff === 'none' ? 0 : 0;
    }
    return f.falloff === 'none' ? 1 : f.falloff === 'smooth' ? 1 - t * t * (3 - 2 * t) : 1 - t;
};

/**
 * 这一步的力场准备：中心点换到粒子所在的坐标系（世界 / 局部），吸引目标（鼠标、角色）取一次位置。
 * 返回一组能直接在每颗粒子上用的条目。
 */
export const prepareForces = (sim, world) => {
    const c = sim.config, list = c.forces;
    if (!list || !list.length) {
        return null;
    }
    const local = c.space === 'local', pose = sim.pose;
    const a = (pose.angle || 0) * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a);
    /** 相对发射器的一点 → 粒子坐标系 */
    const anchor = (x, y) => (local ? [x, y] : [pose.x + x * cs + y * sn, pose.y - x * sn + y * cs]);
    /** 世界里的一点 → 粒子坐标系 */
    const fromWorld = (x, y) => {
        if (!local) {
            return [x, y];
        }
        const dx = x - pose.x, dy = y - pose.y;
        return [dx * cs - dy * sn, dx * sn + dy * cs];
    };
    const out = [];
    for (const f of list) {
        let center = anchor(f.x, f.y);
        if (f.type === 'attract' && f.target !== 'point') {
            const at = f.target === 'mouse' ? world?.mouse?.() : world?.spritePosition?.(f.sprite);
            if (!at) {
                continue;
            }
            center = fromWorld(at.x, at.y);
        }
        out.push({f, cx: center[0], cy: center[1], flow: f.type === 'flow' ? sim.flowFields?.get(f.id) : null});
    }
    return out.length ? out : null;
};

const scratch = [0, 0];

/** 一颗粒子这一小步受的力：直接改 vx / vy。 */
export const applyForces = (sim, prepared, i, dt) => {
    const p = sim.pool;
    for (const {f, cx, cy, flow} of prepared) {
        const x = p.x[i], y = p.y[i];
        if (f.type === 'curl' || f.type === 'turbulence') {
            const t = sim.time * f.speed;
            curl2(x * f.scale, y * f.scale, t, f.seed, scratch);
            const w = f.radius ? falloffOf(f, Math.hypot(x - cx, y - cy)) : 1;
            p.vx[i] += scratch[0] * f.strength * w * dt * (f.type === 'turbulence' ? 3 : 1);
            p.vy[i] += scratch[1] * f.strength * w * dt * (f.type === 'turbulence' ? 3 : 1);
        } else if (f.type === 'vortex') {
            const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy) || 1e-6, w = falloffOf(f, d);
            // 切向（顺时针为正，舞台 y 向上）+ 往里拉
            p.vx[i] += (dy / d * f.strength - dx / d * f.pull) * w * dt;
            p.vy[i] += (-dx / d * f.strength - dy / d * f.pull) * w * dt;
        } else if (f.type === 'attract') {
            const dx = cx - x, dy = cy - y, d = Math.hypot(dx, dy) || 1e-6, w = falloffOf(f, d);
            p.vx[i] += dx / d * f.strength * w * dt;
            p.vy[i] += dy / d * f.strength * w * dt;
        } else if (f.type === 'limit') {
            const v = Math.hypot(p.vx[i], p.vy[i]);
            if (v > f.strength && v > 0) {
                const k = f.strength / v;
                p.vx[i] *= k;
                p.vy[i] *= k;
            }
        } else if (f.type === 'drag') {
            const k = Math.exp(-Math.abs(f.strength) / 100 * dt * (f.radius ? falloffOf(f, Math.hypot(x - cx, y - cy)) : 1));
            p.vx[i] *= k;
            p.vy[i] *= k;
        } else if (f.type === 'flow' && flow) {
            // 流场图铺在发射器周围 width × height 的一块上：红 = 横，绿 = 竖（0.5 是不动）
            const u = (x - cx) / f.width + 0.5, v = 0.5 - (y - cy) / f.height;
            if (u >= 0 && u < 1 && v >= 0 && v < 1) {
                const px = Math.floor(u * flow.width), py = Math.floor(v * flow.height), k = (py * flow.width + px) * 4;
                if (flow.data[k + 3] > 8) {
                    p.vx[i] += (flow.data[k] / 255 - 0.5) * 2 * f.strength * dt;
                    p.vy[i] += (0.5 - flow.data[k + 1] / 255) * 2 * f.strength * dt;
                }
            }
        }
    }
};

/* ---------- 设置属性 ---------- */

const LUT = 256;
const bake = keys => {
    const out = new Float32Array(LUT);
    for (let i = 0; i < LUT; i++) {
        out[i] = sampleCurve(keys, i / (LUT - 1));
    }
    return out;
};
const bakeColor = stops => {
    const out = new Float32Array(LUT * 3), colors = stops.map(([t, c]) => [t, rgb(c)]);
    for (let i = 0; i < LUT; i++) {
        const t = i / (LUT - 1);
        let a = colors[0], b = a;
        for (let k = 1; k < colors.length; k++) {
            b = colors[k];
            if (t <= b[0]) {
                break;
            }
            a = b;
        }
        const m = clamp((t - a[0]) / Math.max(b[0] - a[0], 1e-9), 0, 1);
        for (let ch = 0; ch < 3; ch++) {
            out[i * 3 + ch] = a[1][ch] + (b[1][ch] - a[1][ch]) * m;
        }
    }
    return out;
};

/** 属性名 → 池子里第几列（a0..a15）。 */
export const attributeIndex = (config, id) => (config.attributes || []).findIndex(a => a.id === id);

/**
 * 把 config.setters 编成能直接用的样子：查表（曲线 256 点）、横轴取什么、写到哪。
 * 表达式（mode: expr）在三期由 expressions.js 编好了挂在 source.fn 上，这里原样带过去。
 */
export const compileSetters = (config, compileExpression) => {
    const out = {init: [], update: []};
    for (const s of config.setters || []) {
        const src = s.source;
        const target = s.target.startsWith('attr:') ? {attr: attributeIndex(config, s.target.slice(5))} : {name: s.target};
        if (target.attr === -1) {
            continue;
        }
        let overAttr = -1;
        if (src.over.startsWith('attr:')) {
            overAttr = attributeIndex(config, src.over.slice(5));
        }
        const item = {
            stage: s.stage, op: s.op, target, mode: src.mode, value: src.value, min: src.min, max: src.max, over: src.over, overAttr,
            span: src.span,
            lut: src.mode === 'curve' || src.mode === 'curve2' ? bake(src.keys) : null,
            lut2: src.mode === 'curve2' ? bake(src.keys2) : null,
            colour: src.mode === 'gradient' ? bakeColor(src.stops) : null,
            fn: src.mode === 'expr' && compileExpression ? compileExpression(src.expr, config, s.stage) : null
        };
        (s.stage === 'init' ? out.init : out.update).push(item);
    }
    return out.init.length || out.update.length ? out : null;
};

/** 每颗粒子自己的随机数（0..1，一辈子不变）。 */
const ownRandom = (p, i) => p.random[i] / (Math.PI * 2);

const axisOf = (sim, s, i) => {
    const p = sim.pool;
    switch (s.over) {
    case 'progress': return p.age[i] / p.life[i];
    case 'age': return p.age[i] / s.span;
    case 'speed': return Math.hypot(p.vx[i], p.vy[i]) / s.span;
    case 'time': return (sim.time % s.span) / s.span;
    case 'random': return ownRandom(p, i);
    default: return s.overAttr >= 0 ? p[`a${s.overAttr}`][i] / s.span : 0;
    }
};

const sampleLut = (lut, x) => lut[Math.min(LUT - 1, Math.max(0, Math.round(clamp(x, 0, 1) * (LUT - 1))))];

/** 设置属性的值（颜色的写进 rgbOut，返回 NaN）。出生时的随机每次抽，每帧的随机用粒子自己的随机数。 */
export const setterValue = (sim, s, i, birth, rgbOut) => {
    const p = sim.pool;
    switch (s.mode) {
    case 'const': return s.value;
    case 'random': return s.min + (s.max - s.min) * (birth ? sim.random() : ownRandom(p, i));
    case 'curve': return sampleLut(s.lut, axisOf(sim, s, i));
    case 'curve2': {
        const x = axisOf(sim, s, i), r = ownRandom(p, i);
        return sampleLut(s.lut, x) * (1 - r) + sampleLut(s.lut2, x) * r;
    }
    case 'gradient': {
        const x = s.over === 'random' && birth ? sim.random() : axisOf(sim, s, i);
        const k = Math.min(LUT - 1, Math.max(0, Math.round(clamp(x, 0, 1) * (LUT - 1)))) * 3;
        rgbOut[0] = s.colour[k];
        rgbOut[1] = s.colour[k + 1];
        rgbOut[2] = s.colour[k + 2];
        return NaN;
    }
    case 'expr': return s.fn ? s.fn(sim, i) : 0;
    default: return 0;
    }
};

const combine = (op, old, v) => (op === 'add' ? old + v : op === 'mul' ? old * v : v);
const rgbTmp = [1, 1, 1];

/** 出生时的设置属性：直接改这颗粒子的初值。 */
export const applyInitSetters = (sim, list, i) => {
    const p = sim.pool;
    for (const s of list) {
        const v = setterValue(sim, s, i, true, rgbTmp);
        if (s.target.attr !== undefined) {
            const col = p[`a${s.target.attr}`];
            col[i] = combine(s.op, col[i], v);
            continue;
        }
        switch (s.target.name) {
        case 'size': p.size[i] = Math.max(0, combine(s.op, p.size[i], v)); break;
        case 'life': p.life[i] = Math.max(0.01, combine(s.op, p.life[i], v)); break;
        case 'opacity': p.opacity[i] = clamp(combine(s.op, p.opacity[i], v), 0, 1); break;
        case 'rotation': p.angle[i] = combine(s.op, p.angle[i] * 180 / Math.PI, v) * Math.PI / 180; break;
        case 'spin': p.spin[i] = combine(s.op, p.spin[i] * 180 / Math.PI, v) * Math.PI / 180; break;
        case 'vx': p.vx[i] = combine(s.op, p.vx[i], v); break;
        case 'vy': p.vy[i] = combine(s.op, p.vy[i], v); break;
        case 'speed': {
            const sp = Math.hypot(p.vx[i], p.vy[i]), next = combine(s.op, sp, v);
            if (sp > 1e-9) {
                p.vx[i] *= next / sp;
                p.vy[i] *= next / sp;
            } else {
                p.vy[i] = next;
            }
            break;
        }
        case 'color':
            if (Number.isNaN(v)) {
                p.red[i] = s.op === 'mul' ? p.red[i] * rgbTmp[0] : rgbTmp[0];
                p.green[i] = s.op === 'mul' ? p.green[i] * rgbTmp[1] : rgbTmp[1];
                p.blue[i] = s.op === 'mul' ? p.blue[i] * rgbTmp[2] : rgbTmp[2];
            }
            break;
        }
    }
};

/**
 * 每帧的设置属性。大小、透明度、颜色写进另外三组乘数（sizeMul / alphaMul / tint*），每帧从 1
 * 重新算：曲线是「随寿命的样子」，不是每帧再乘一遍。速度、旋转、自己的属性直接改（加 = 每秒加多少）。
 */
export const applyUpdateSetters = (sim, list, i, dt) => {
    const p = sim.pool;
    let size = 1, alpha = 1, r = 1, g = 1, b = 1;
    for (const s of list) {
        const v = setterValue(sim, s, i, false, rgbTmp);
        if (s.target.attr !== undefined) {
            const col = p[`a${s.target.attr}`];
            col[i] = s.op === 'add' ? col[i] + v * dt : combine(s.op, col[i], v);
            continue;
        }
        switch (s.target.name) {
        case 'size': size = combine(s.op, size, v); break;
        case 'opacity': alpha = combine(s.op, alpha, v); break;
        case 'color':
            if (Number.isNaN(v)) {
                if (s.op === 'mul') {
                    r *= rgbTmp[0];
                    g *= rgbTmp[1];
                    b *= rgbTmp[2];
                } else {
                    r = rgbTmp[0];
                    g = rgbTmp[1];
                    b = rgbTmp[2];
                }
            }
            break;
        case 'rotation': p.angle[i] = s.op === 'add' ? p.angle[i] + v * dt * Math.PI / 180 : combine(s.op, p.angle[i] * 180 / Math.PI, v) * Math.PI / 180; break;
        case 'spin': p.spin[i] = combine(s.op === 'add' ? 'set' : s.op, p.spin[i] * 180 / Math.PI, s.op === 'add' ? p.spin[i] * 180 / Math.PI + v * dt : v) * Math.PI / 180; break;
        case 'vx': p.vx[i] = s.op === 'add' ? p.vx[i] + v * dt : combine(s.op, p.vx[i], v); break;
        case 'vy': p.vy[i] = s.op === 'add' ? p.vy[i] + v * dt : combine(s.op, p.vy[i], v); break;
        case 'speed': {
            const sp = Math.hypot(p.vx[i], p.vy[i]);
            const next = s.op === 'add' ? sp + v * dt : s.op === 'mul' ? sp * Math.pow(Math.max(v, 0), dt) : v;
            if (sp > 1e-9) {
                p.vx[i] *= next / sp;
                p.vy[i] *= next / sp;
            }
            break;
        }
        case 'life': break;
        }
    }
    p.sizeMul[i] = Math.max(0, size);
    p.alphaMul[i] = clamp(alpha, 0, 1);
    p.tintR[i] = r;
    p.tintG[i] = g;
    p.tintB[i] = b;
};

/* ---------- 形状采样 ---------- */

/**
 * 路径：折线按长度均匀取点，带切线方向（度，舞台 0° 朝上顺时针）。
 * 返回 {x, y, angle}；out 复用。
 */
export const samplePath = (points, closed, u, out) => {
    const n = points.length;
    if (n === 0) {
        out.x = out.y = out.angle = 0;
        return out;
    }
    if (n === 1) {
        out.x = points[0][0];
        out.y = points[0][1];
        out.angle = 0;
        return out;
    }
    const segs = closed ? n : n - 1;
    let total = 0;
    for (let k = 0; k < segs; k++) {
        const a = points[k], b = points[(k + 1) % n];
        total += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    let want = u * total;
    for (let k = 0; k < segs; k++) {
        const a = points[k], b = points[(k + 1) % n], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (want <= len || k === segs - 1) {
            const t = len ? Math.min(1, want / len) : 0;
            out.x = a[0] + (b[0] - a[0]) * t;
            out.y = a[1] + (b[1] - a[1]) * t;
            out.angle = Math.atan2(b[0] - a[0], b[1] - a[1]) * 180 / Math.PI;
            return out;
        }
        want -= len;
    }
    return out;
};

/**
 * 从一张图的像素里挑出发射点：实心（不透明的像素）或边缘（不透明、旁边有透明的），边缘点带法线
 * 方向（朝外）和颜色。最多 4096 个点，位置换算成以图中心为原点、最长边等于 size 的坐标（y 向上）。
 */
export const buildImageSamples = (image, {mode = 'fill', size = 100, threshold = 24} = {}) => {
    const {width: w, height: h, data} = image;
    if (!w || !h) {
        return null;
    }
    const alpha = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : data[(y * w + x) * 4 + 3]);
    const pts = [];
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (alpha(x, y) <= threshold) {
                continue;
            }
            if (mode === 'edge' && alpha(x - 1, y) > threshold && alpha(x + 1, y) > threshold && alpha(x, y - 1) > threshold && alpha(x, y + 1) > threshold) {
                continue;
            }
            pts.push(x, y);
        }
    }
    const count = pts.length / 2;
    if (!count) {
        return null;
    }
    const keep = Math.min(4096, count), stride = count / keep, scale = size / Math.max(w, h);
    const xs = new Float32Array(keep), ys = new Float32Array(keep), angles = new Float32Array(keep), colors = new Float32Array(keep * 3);
    for (let k = 0; k < keep; k++) {
        const j = Math.floor(k * stride), px = pts[j * 2], py = pts[j * 2 + 1];
        xs[k] = (px + 0.5 - w / 2) * scale;
        ys[k] = (h / 2 - py - 0.5) * scale;
        // 法线：透明度的梯度朝外（舞台坐标 y 向上）
        const gx = alpha(px + 1, py) - alpha(px - 1, py), gy = alpha(px, py - 1) - alpha(px, py + 1);
        angles[k] = gx || gy ? Math.atan2(-gx, -gy) * 180 / Math.PI : 0;
        const o = (py * w + px) * 4;
        colors[k * 3] = data[o] / 255;
        colors[k * 3 + 1] = data[o + 1] / 255;
        colors[k * 3 + 2] = data[o + 2] / 255;
    }
    return {xs, ys, angles, colors, count: keep};
};

/* ---------- 事件 ---------- */

/** 每一步最多记这么多条事件（一条事件可以生好几颗）；多出来的记进 dropped。 */
export const EVENT_RECORDS_PER_STEP = 512;
/** 事件生出来的粒子再触发事件，最多套这么多层（烟花炸开 → 火花落地溅起 → 到此为止）。 */
export const EVENT_DEPTH = 3;

const worldTmp = [0, 0];

/** 记一条事件：这颗粒子此刻在世界里的位置、速度、颜色、大小。 */
export const recordEvent = (sim, ev, i) => {
    const p = sim.pool;
    if (p.depth[i] >= EVENT_DEPTH || ev.probability < 1 && sim.random() >= ev.probability) {
        return;
    }
    if (sim.eventOut.length >= EVENT_RECORDS_PER_STEP) {
        sim.eventsDropped++;
        return;
    }
    sim.worldPosition(i, worldTmp);
    let vx = p.vx[i], vy = p.vy[i];
    if (sim.config.space === 'local' && sim.pose.angle) {
        const a = sim.pose.angle * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a);
        [vx, vy] = [vx * cs + vy * sn, -vx * sn + vy * cs];
    }
    const o = Math.min(255, Math.floor(p.age[i] / p.life[i] * 255)) * 8;
    const attrs = ev.inheritAttributes && sim.config.attributes?.length ? sim.config.attributes.map((a, k) => [a.id, p[`a${k}`][i]]) : null;
    sim.eventOut.push({
        ev, x: worldTmp[0], y: worldTmp[1], vx, vy,
        r: sim.lut[o + 4] * p.red[i] * p.tintR[i], g: sim.lut[o + 5] * p.green[i] * p.tintG[i], b: sim.lut[o + 6] * p.blue[i] * p.tintB[i],
        size: p.size[i] * sim.lut[o] * p.sizeMul[i], depth: p.depth[i] + 1, attrs,
        // 碰撞事件：碰到的那个角色的 id（碰到的不是角色是空串）
        other: sim.hitOther || ''
    });
};
