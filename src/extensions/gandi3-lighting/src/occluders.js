import {objectItemsOf, objectDataOf, localOnStage} from '@gandi-engine/fx-core/src/host.js';

/**
 * 挡光的形状：一个角色 → 舞台坐标下的一组闭合多边形。
 *
 * 默认按物体上的碰撞体（物理扩展装配的那一列 `hull`），读的是物体数据本身，所以不装物理
 * 扩展、或者物理没在跑，碰撞体照样挡光。没有碰撞体的物体可以在材质里把形状选成「造型轮廓」，
 * 用造型的凸包挡光。怎么挡（墙体还是物体）见 castOf。
 *
 * 碰撞体的坐标约定和物理扩展一致（physics/src/rig.js）：本地坐标 y 向下，角度顺时针为正，
 * 圆的 ry 不等于 radius 时是椭圆，多边形的点相对碰撞体中心。
 */

export const HULL_NS = 'hull';

const HULL_DEFAULTS = Object.freeze({
    on: true,
    source: 'box',
    dx: 0,
    dy: 0,
    width: 60,
    height: 60,
    radius: 30,
    polygon: [],
    angle: 0,
    sensor: false
});

const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

/** 本地坐标下的一圈点（y 向下），已加上碰撞体中心和角度。 */
const localShape = h => {
    const dx = num(h.dx);
    const dy = num(h.dy);
    const rad = num(h.angle) * Math.PI / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const place = (x, y) => [dx + (x * c) - (y * s), dy + (x * s) + (y * c)];
    switch (h.source) {
    case 'circle': {
        const rx = Math.abs(num(h.radius, 30));
        const ry = h.ry === undefined || h.ry === null ? rx : Math.abs(num(h.ry));
        const out = [];
        for (let i = 0; i < 20; i++) {
            const t = (i / 20) * Math.PI * 2;
            out.push(place(rx * Math.cos(t), ry * Math.sin(t)));
        }
        return out;
    }
    case 'capsule': {
        const w = Math.abs(num(h.width, 60));
        const hh = Math.abs(num(h.height, 60));
        const wide = w >= hh;
        const r = (wide ? hh : w) / 2;
        const reach = ((wide ? w : hh) / 2) - r;
        const out = [];
        for (let i = 0; i <= 8; i++) {
            const t = (-Math.PI / 2) + ((i / 8) * Math.PI);
            out.push(wide ? place(reach + (r * Math.cos(t)), r * Math.sin(t)) : place(r * Math.sin(t), reach + (r * Math.cos(t))));
        }
        for (let i = 0; i <= 8; i++) {
            const t = (Math.PI / 2) + ((i / 8) * Math.PI);
            out.push(wide ? place(-reach + (r * Math.cos(t)), r * Math.sin(t)) : place(r * Math.sin(t), -reach + (r * Math.cos(t))));
        }
        return out;
    }
    case 'polygon': {
        const pts = Array.isArray(h.polygon) ? h.polygon : [];
        return pts.length >= 3 ? pts.map(([x, y]) => [dx + num(x), dy + num(y)]) : null;
    }
    case 'costume':
        return null;
    default: {
        const w = Math.abs(num(h.width, 60)) / 2;
        const hh = Math.abs(num(h.height, 60)) / 2;
        return [place(-w, -hh), place(w, -hh), place(w, hh), place(-w, hh)];
    }
    }
};

/** 造型的凸包（舞台坐标）。 */
const costumeHull = (target, renderer) => {
    if (!renderer || !Number.isInteger(target.drawableID)) {
        return null;
    }
    try {
        renderer.getBounds(target.drawableID);
        const drawable = renderer._allDrawables[target.drawableID];
        const pts = drawable && drawable._getTransformedHullPoints && drawable._getTransformedHullPoints();
        if (!pts || pts.length < 3) {
            return null;
        }
        const flat = [];
        for (const [x, y] of pts) {
            flat.push(x, y);
        }
        return flat;
    } catch {
        return null;
    }
};

/** 物体离后墙的默认深度（横版里没填深度、却要按「物体」投影时）。 */
export const DEFAULT_OBJECT_DEPTH = 24;
/** 俯视里物体没填高度时有多高。 */
export const DEFAULT_OBJECT_HEIGHT = 24;

const PHYSICS_DEFAULTS = Object.freeze({on: false, type: 'dynamic'});

const hullsOf = target => objectItemsOf(target, HULL_NS, HULL_DEFAULTS).filter(h => h.on !== false && !h.sensor);

/**
 * 这个角色怎么挡光。视角不同，同样的材质意思不同（渲染器那边见 scratch-render 的
 * lighting/Shadows.js）：
 *
 *  - 横版（side）：画面是后墙。墙体是地形、房间的外壳，整个纵深都是实心的，在画面里直接挡光；
 *    物体站在后墙前面「深度」那么远（默认 24），厚「高度」（默认 0，一片薄的），影子投到后墙。
 *  - 俯视（topdown）：画面是地面。墙体比灯高，在画面里挡光（填了高度就按那么高）；物体从离地
 *    「深度」起，高「高度」（默认 24），影子从脚下拉出去。
 *  - 斜俯视（oblique）：地面从上往下看，立着的东西正着画。立着的物体按造型轮廓（默认）或碰撞体
 *    的剪影，画多高就算多高，影子倒在地上；「高度」当它前后有多厚（篱笆薄、树圆）。躺着的同俯视。
 *
 * 「自动」：没有碰撞体就不投影；有碰撞体时，横版和俯视里物理的静止刚体算墙体，其余算物体；
 * 斜俯视里都算物体（房子、树也是立着的剪影）。
 * @param {object} target 角色或克隆体
 * @param {object} material 受光 / 挡光那一节（cast / shape / lift / height / stand）
 * @param {string} [view] 'side' | 'topdown' | 'oblique'
 * @returns {{kind: 'wall' | 'object' | 'none', z0: number, z1: number, depth: number,
 *   shape: 'hull' | 'costume', upright: boolean}}
 */
export const castOf = (target, material, view = 'side') => {
    let cast = material?.cast || 'auto';
    // 早先一版的「按造型轮廓」
    let shape = material?.shape || 'auto';
    if (cast === 'costume') {
        cast = 'object';
        shape = 'costume';
    }
    const hasHulls = hullsOf(target).length > 0;
    const none = {kind: 'none', z0: 0, z1: 0, depth: 0, shape: 'hull', upright: false};
    if (cast === 'auto') {
        if (!hasHulls) {
            return none;
        }
        const body = objectDataOf(target, 'physics', PHYSICS_DEFAULTS);
        cast = view !== 'oblique' && body.on && body.type === 'static' ? 'wall' : 'object';
    }
    if (cast === 'none') {
        return none;
    }
    const stand = material?.stand || 'auto';
    const upright = view === 'oblique' && cast === 'object' && stand !== 'flat';
    if (shape === 'auto') {
        // 立着的东西按剪影投影：碰撞体在斜俯视里一般只包着脚下那一块
        shape = upright || !hasHulls ? 'costume' : 'hull';
    }
    const depth = Math.max(0, num(material?.lift));
    const height = Math.max(0, num(material?.height));
    if (cast === 'wall') {
        // 横版的墙整个纵深都是实心的；俯视的墙不填高度就当比灯高
        return {kind: 'wall', z0: 0, z1: view === 'side' || height <= 0 ? Infinity : height, depth: 0, shape, upright: false};
    }
    if (view === 'side') {
        const z0 = depth > 0 ? depth : DEFAULT_OBJECT_DEPTH;
        return {kind: 'object', z0, z1: z0 + height, depth: z0, shape, upright: false};
    }
    // 立着的：高度按画出来的算，填的「高度」当它前后有多厚（0 按轮廓猜）
    return {kind: 'object', z0: depth, z1: depth + (height > 0 ? height : DEFAULT_OBJECT_HEIGHT), depth, shape, upright,
        thickness: upright ? height : 0};
};

/**
 * 斜俯视里这个角色立着吗：投影的物体默认立着，不投影的（花草、路面）默认躺着，
 * 材质「立着」可以改。
 * @param {object} material 材质
 * @param {object} cast castOf 的结果
 * @param {string} view 视角
 * @returns {boolean} 立着
 */
export const standsUp = (material, cast, view) => {
    if (view !== 'oblique') {
        return false;
    }
    const stand = material?.stand || 'auto';
    return stand === 'upright' || (stand === 'auto' && cast.upright);
};

/**
 * 这个角色挡光的多边形。
 * @param {object} target 角色或克隆体
 * @param {'hull' | 'costume'} shape 按碰撞体还是按造型轮廓
 * @param {object} renderer scratch-render
 * @returns {Array<Array<number>>} 每个多边形是 [x, y, x, y, ...]（舞台坐标）
 */
export const occludersOf = (target, shape, renderer) => {
    if (shape === 'costume') {
        const hull = costumeHull(target, renderer);
        return hull ? [hull] : [];
    }
    const out = [];
    for (const h of hullsOf(target)) {
        if (h.on === false || h.sensor) {
            continue;
        }
        if (h.source === 'costume') {
            const hull = costumeHull(target, renderer);
            if (hull) {
                out.push(hull);
            }
            continue;
        }
        const local = localShape(h);
        if (!local) {
            continue;
        }
        const flat = [];
        for (const [x, y] of local) {
            const p = localOnStage(target, {x, y});
            flat.push(p.x, p.y);
        }
        out.push(flat);
    }
    return out;
};
