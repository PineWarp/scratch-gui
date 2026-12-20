/**
 * 舞台上某一点有多亮：在 CPU 上算，不读显存。
 *
 * 给「我这里的亮度」和「当我这里的亮度 …」用。绘制路径里不能有同步的显卡查询（一查整帧就慢
 * 几倍），而且浏览器画不了光照时玩法也得照常，所以这里拿运行时已经整理好的灯和挡光多边形，
 * 按渲染器（scratch-render 的 lighting/Shadows.js）同一套几何再算一遍：
 *
 *  - 墙体：在画面里直接挡光。灯到取样点的线段穿过它就算挡住；取样点在墙里面也算。
 *    从上往下看时，比灯矮的墙按「物体」算（影子有长有短）。
 *  - 物体：站在 z0–z1 之间。影子是它的轮廓从灯出发、在这两个高度上各投一份，取外包。
 *    贴着表面的不挡自己脚下那一块；悬着的只落在贴着表面的东西上。
 *  - 立着的（斜俯视）：轮廓上每个点按它画得多高算高度，影子倒在地上。
 *
 * 和画面的差别：影子按硬边算（没有半影），墙体朝灯那一面透进去的那几个单位的亮边不算。
 * 全部用舞台坐标（y 向上）。
 */

/** 物体的顶够到灯高的这个比例，就当它和灯一样高（影子拉到头）。和 Shadows.js 的 NEAR_LIGHT 一致。 */
const NEAR_LIGHT = 0.95;
/** 立着的东西没填厚度时：按较短那一边的这个比例估，至少这么多。 */
const UPRIGHT_DEPTH = 0.35;
const UPRIGHT_MIN_DEPTH = 4;
/** 立着的东西脚下那一条：前面留这么多、后面留这么多（它自己从这里取光）。 */
const UPRIGHT_FRONT = 6;
const UPRIGHT_STRIP = 4;
/** 灯就在立着的东西头顶、而它差不多和灯一样高时，影子淡掉。 */
const OVERHEAD_FADE = 12;
const OVERHEAD_FROM = 0.6;
const OVERHEAD_TO = 0.85;
/** 日月光的影子最远拖多长（舞台单位）：无限高的墙、很低的太阳。 */
const SUN_LONGEST = 4000;

const smoothstep = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / Math.max(b - a, 1e-6)));
    return t * t * (3 - (2 * t));
};

const luminance = c => (0.2126 * c[0]) + (0.7152 * c[1]) + (0.0722 * c[2]);

/** 从灯高 h 把高度 z 上的一点投到表面：放大多少倍。 */
const fromLight = (z, h) => h / (h - Math.min(z, h * NEAR_LIGHT));

/** 点在多边形里吗（任意多边形，射线法）。pts 是 [x, y, x, y, …]。 */
const inside = (pts, x, y) => {
    let hit = false;
    const n = pts.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = pts[i * 2];
        const yi = pts[(i * 2) + 1];
        const xj = pts[j * 2];
        const yj = pts[(j * 2) + 1];
        if (((yi > y) !== (yj > y)) && (x < (((xj - xi) * (y - yi)) / (yj - yi)) + xi)) {
            hit = !hit;
        }
    }
    return hit;
};

/** 线段 a–b 和线段 c–d 相交吗。 */
const crosses = (ax, ay, bx, by, cx, cy, dx, dy) => {
    const d1 = ((bx - ax) * (cy - ay)) - ((by - ay) * (cx - ax));
    const d2 = ((bx - ax) * (dy - ay)) - ((by - ay) * (dx - ax));
    if ((d1 > 0) === (d2 > 0) && d1 !== 0 && d2 !== 0) {
        return false;
    }
    const d3 = ((dx - cx) * (ay - cy)) - ((dy - cy) * (ax - cx));
    const d4 = ((dx - cx) * (by - cy)) - ((dy - cy) * (bx - cx));
    if ((d3 > 0) === (d4 > 0) && d3 !== 0 && d4 !== 0) {
        return false;
    }
    return !(d1 === 0 && d2 === 0);
};

/** 线段 a–b 穿过多边形的任何一条边吗。 */
const segmentHits = (pts, ax, ay, bx, by) => {
    const n = pts.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
        if (crosses(ax, ay, bx, by, pts[j * 2], pts[(j * 2) + 1], pts[i * 2], pts[(i * 2) + 1])) {
            return true;
        }
    }
    return false;
};

/** 一堆点的凸包（单调链），回 [x, y, …]，逆时针。 */
const hullOf = points => {
    const n = points.length / 2;
    if (n < 3) {
        return points;
    }
    const order = [];
    for (let i = 0; i < n; i++) {
        order.push(i);
    }
    order.sort((a, b) => (points[a * 2] - points[b * 2]) || (points[(a * 2) + 1] - points[(b * 2) + 1]));
    const cross = (o, a, b) =>
        ((points[a * 2] - points[o * 2]) * (points[(b * 2) + 1] - points[(o * 2) + 1])) -
        ((points[(a * 2) + 1] - points[(o * 2) + 1]) * (points[b * 2] - points[o * 2]));
    const lower = [];
    for (const i of order) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 0) {
            lower.pop();
        }
        lower.push(i);
    }
    const upper = [];
    for (let k = order.length - 1; k >= 0; k--) {
        const i = order[k];
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], i) <= 0) {
            upper.pop();
        }
        upper.push(i);
    }
    lower.pop();
    upper.pop();
    const out = [];
    for (const i of lower.concat(upper)) {
        out.push(points[i * 2], points[(i * 2) + 1]);
    }
    return out;
};

/**
 * 把运行时交给渲染器的挡光体整理成取样要用的样子。
 * @param {Array<object>} list `{owner, points, kind, z0, z1, upright, base, thickness}`，舞台坐标
 * @param {string} view 视角
 * @returns {Array<object>} 整理过的
 */
export const prepareOccluders = (list, view) => {
    const side = view === 'side';
    const out = [];
    for (const o of list || []) {
        const pts = o && o.points;
        if (!pts || pts.length < 6) {
            continue;
        }
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (let i = 0; i < pts.length; i += 2) {
            minX = Math.min(minX, pts[i]);
            maxX = Math.max(maxX, pts[i]);
            minY = Math.min(minY, pts[i + 1]);
            maxY = Math.max(maxY, pts[i + 1]);
        }
        const wall = o.kind !== 'object';
        const z0 = Math.max(0, Number(o.z0 ?? o.depth) || 0);
        const top = Number(o.z1);
        let z1 = Number.isFinite(top) ? Math.max(z0, top) : Infinity;
        // 横版里墙整个纵深都是实心的；物体没给顶就当一片薄的
        if (wall && side) {
            z1 = Infinity;
        } else if (!wall && !Number.isFinite(z1)) {
            z1 = z0;
        }
        const upright = !wall && !side && Boolean(o.upright);
        let base = minY;
        if (upright && Number.isFinite(Number(o.base))) {
            base = Math.min(minY, Number(o.base));
        }
        const thick = Number(o.thickness);
        out.push({
            owner: o.owner,
            pts,
            wall,
            z0,
            z1,
            upright,
            base,
            back: upright ? (thick > 0 ? thick : Math.max(Math.min(maxX - minX, maxY - minY) * UPRIGHT_DEPTH, UPRIGHT_MIN_DEPTH)) : 0,
            minX,
            minY,
            maxX,
            maxY
        });
    }
    return out;
};

/** 一个点光（脚在 fx, fy，高 h）给一个物体投的影子：一个凸多边形。 */
const pointShadow = (o, fx, fy, h) => {
    const pts = o.pts;
    const out = [];
    if (o.upright) {
        // 每个角按它画得多高算高度，站在最低那条线上；再往后站一份，圆的东西侧面来光时影子才不是一条缝
        for (let i = 0; i < pts.length; i += 2) {
            const k = fromLight(pts[i + 1] - o.base, h);
            for (let b = 0; b < 2; b++) {
                const gy = o.base + (b * o.back);
                out.push(fx + ((pts[i] - fx) * k), fy + ((gy - fy) * k));
            }
        }
        return hullOf(out);
    }
    const k0 = fromLight(o.z0, h);
    const k1 = fromLight(o.z1, h);
    for (let i = 0; i < pts.length; i += 2) {
        const x = pts[i] - fx;
        const y = pts[i + 1] - fy;
        out.push(fx + (x * k0), fy + (y * k0), fx + (x * k1), fy + (y * k1));
    }
    return hullOf(out);
};

/** 灯在立着的东西正头顶、它又差不多和灯一样高：影子淡掉多少（0 没影子 … 1 照常）。 */
const overhead = (o, fx, fy, h) => {
    const reach = smoothstep(OVERHEAD_FROM, OVERHEAD_TO, (o.maxY - o.base) / Math.max(h, 1e-3));
    if (reach <= 0) {
        return 1;
    }
    const dx = Math.max((o.minX - 3) - fx, 0, fx - (o.maxX + 3));
    const dy = Math.max((o.base - UPRIGHT_FRONT) - fy, 0, fy - (o.base + UPRIGHT_STRIP));
    const near = 1 - smoothstep(0, OVERHEAD_FADE, Math.hypot(dx, dy));
    return 1 - (near * reach);
};

/**
 * 这一点被一盏点光 / 聚光的影子盖住了吗。
 * @param {Array<object>} occluders prepareOccluders 的结果
 * @param {string} view 视角
 * @param {{x: number, y: number, h: number, owner: *, radius: number}} light 灯的脚、高度、主人、范围
 * @param {{x: number, y: number, owner: *, back: boolean}} at 取样点；back = 它贴着表面（悬着的物体的影子才落得到它身上）
 * @returns {boolean} 盖住了
 */
const pointShadowed = (occluders, view, light, at) => {
    const side = view === 'side';
    const {x: fx, y: fy, h} = light;
    for (const o of occluders) {
        if (o.owner !== null && typeof o.owner !== 'undefined' && (o.owner === light.owner || o.owner === at.owner)) {
            continue;
        }
        // 比灯照得到的地方还远：不用看
        if (o.maxX < fx - light.radius || o.minX > fx + light.radius || o.maxY < fy - light.radius || o.minY > fy + light.radius) {
            continue;
        }
        if (o.wall && (side || o.z1 >= h * NEAR_LIGHT)) {
            // 灯在墙里面：那块墙不挡它
            if (inside(o.pts, fx, fy)) {
                continue;
            }
            if (inside(o.pts, at.x, at.y) || segmentHits(o.pts, fx, fy, at.x, at.y)) {
                return true;
            }
            continue;
        }
        if (o.z0 >= h * NEAR_LIGHT) {
            continue;
        }
        const grounded = o.upright || o.z0 < 0.5;
        // 悬着的东西，影子只落在贴着表面的东西上
        if (!grounded && !at.back) {
            continue;
        }
        if (o.upright && overhead(o, fx, fy, h) < 0.5) {
            continue;
        }
        if (!inside(pointShadow(o, fx, fy, h), at.x, at.y)) {
            continue;
        }
        // 贴着表面的东西不挡自己脚下那一块
        if (grounded && !o.upright && inside(o.pts, at.x, at.y)) {
            continue;
        }
        return true;
    }
    return false;
};

/**
 * 这一点被日月光的影子盖住了吗。
 * @param {Array<object>} occluders prepareOccluders 的结果
 * @param {string} view 视角
 * @param {{direction: number, elevation: number}} sun 光从哪边来（Scratch 角度）、离地平线多高（度）
 * @param {{x: number, y: number, owner: *, back: boolean}} at 取样点
 * @returns {boolean} 盖住了
 */
const sunShadowed = (occluders, view, sun, at) => {
    const side = view === 'side';
    const rad = (Number(sun.direction) || 0) * Math.PI / 180;
    // 朝着太阳的方向；影子往反方向拖
    const tx = Math.sin(rad);
    const ty = Math.cos(rad);
    const lift = Math.max(Math.tan(Math.max(Number(sun.elevation) || 0, 5) * Math.PI / 180), 0.05);
    for (const o of occluders) {
        if (o.owner !== null && typeof o.owner !== 'undefined' && o.owner === at.owner) {
            continue;
        }
        if (o.wall && side) {
            // 墙体之间的空隙就是窗：从这一点朝太阳看过去，被墙挡住就照不到
            if (inside(o.pts, at.x, at.y) ||
                segmentHits(o.pts, at.x, at.y, at.x + (tx * SUN_LONGEST), at.y + (ty * SUN_LONGEST))) {
                return true;
            }
            continue;
        }
        const grounded = o.upright || o.z0 < 0.5;
        if (!grounded && !at.back) {
            continue;
        }
        const pts = o.pts;
        const cloud = [];
        if (o.upright) {
            for (let i = 0; i < pts.length; i += 2) {
                const along = Math.min((pts[i + 1] - o.base) / lift, SUN_LONGEST);
                for (let b = 0; b < 2; b++) {
                    cloud.push(pts[i] - (tx * along), o.base + (b * o.back) - (ty * along));
                }
            }
        } else {
            const s0 = Math.min(o.z0 / lift, SUN_LONGEST);
            const s1 = Math.min(o.z1 / lift, SUN_LONGEST);
            if (s1 <= 0) {
                continue;
            }
            for (let i = 0; i < pts.length; i += 2) {
                cloud.push(pts[i] - (tx * s0), pts[i + 1] - (ty * s0), pts[i] - (tx * s1), pts[i + 1] - (ty * s1));
            }
        }
        if (!inside(hullOf(cloud), at.x, at.y)) {
            continue;
        }
        if (grounded && !o.upright && inside(o.pts, at.x, at.y)) {
            continue;
        }
        return true;
    }
    return false;
};

/**
 * 一点的亮度。0 全黑，100 相当于白色环境光，可以超过 100。
 * @param {object} input
 * @param {{x: number, y: number, owner: *, back: boolean}} input.at 取样点
 * @param {string} input.view 视角
 * @param {Array<number>} input.ambient 环境光（已乘强度）
 * @param {Array<number>} input.sky 天光（已乘强度）
 * @param {Array<object>} input.lights 交给渲染器的那份灯（含一条 type: 'sun'）
 * @param {Array<object>} input.occluders prepareOccluders 的结果
 * @returns {number} 亮度，一位小数
 */
export const brightnessAt = ({at, view, ambient, sky, lights, occluders}) => {
    // 俯视时天光照亮整个地面；横版里它只加在朝上的边缘上，不算进「这里多亮」
    let total = luminance(ambient) + (view === 'side' ? 0 : luminance(sky));
    for (const l of lights) {
        const lum = luminance(l.color) * l.intensity;
        if (lum <= 0) {
            continue;
        }
        if (l.type === 'sun') {
            if (l.shadows === false || !occluders.length || !sunShadowed(occluders, view, l, at)) {
                total += lum;
            }
            continue;
        }
        // 斜俯视：灯画在它的高度上，照的是正下方那块地
        const fx = l.x;
        const fy = view === 'oblique' ? l.y - l.height : l.y;
        const dx = at.x - fx;
        const dy = at.y - fy;
        const d = Math.hypot(dx, dy) / Math.max(l.radius, 0.001);
        if (d >= 1) {
            continue;
        }
        let window = 1 - (d * d);
        window *= window;
        let a = window / (1 + (l.falloff * 4 * d * d));
        if (l.type === 'spot' && d > 0) {
            const rad = l.direction * Math.PI / 180;
            const cos = ((dx * Math.sin(rad)) + (dy * Math.cos(rad))) / Math.hypot(dx, dy);
            const outer = Math.cos(Math.min(179, l.angle) / 2 * Math.PI / 180);
            const inner = Math.cos(Math.max(0, (l.angle / 2) - l.softness) * Math.PI / 180);
            const k = Math.min(1, Math.max(0, (cos - outer) / Math.max(inner - outer, 1e-4)));
            a *= k * k * (3 - (2 * k));
        }
        if (a <= 0) {
            continue;
        }
        if (l.shadows !== false && occluders.length &&
            pointShadowed(occluders, view, {x: fx, y: fy, h: Math.max(1, l.height), owner: l.owner, radius: l.radius}, at)) {
            continue;
        }
        total += lum * a;
    }
    return Math.round(total * 1000) / 10;
};
