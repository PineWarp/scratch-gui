import {STORE_KEY, fullNameOfCostume} from '@gandi-engine/fx-core/src/host.js';
import {DATA_VERSION, MATERIAL_NS} from './rig.js';

/**
 * 读旧作品：把第 1 版的光照数据改成第 2 版。
 *
 * 第 2 版（2026-10 定稿）：
 *  - 灯：`colour`→`color`，强度和光晕从倍数改成百分比，`sourceRadius`（舞台单位）→`shadowSoftness`（百分比），
 *    闪烁的 `torch`→`fire`，场景里的灯的方向从「相对朝右偏多少」换成舞台方向；
 *  - 角色的受光 / 挡光：节名 `material`→`lighting`，`local`→`receiveLights`，`depth`→`lift`，法线贴图从
 *    「造型名 → 图」的一张表挪到各张造型自己那一层，法线强度并进立体感；
 *  - 场景：`enabled`→`on`，几个颜色键改名，日月光影子柔和从度改成百分比，雾气改名，视角挪到场景公共节
 *    （值 `top`→`topdown`）。
 *
 * 每份数据带 `v`：没有的就是第 1 版，改完盖上 `v: 2`。换单位的那几步不是幂等的，所以只看 `v`；
 * 纯改名的那几步对什么版本都做（今天定稿前写出去的半新半旧的数据也能收干净，做两遍没有副作用）。
 * 积木不迁（老积木对不上新的）。
 *
 * 写的规矩和宿主一样：改一处就换一个新对象（运行时按引用判断「变没变」），改完由调用方通知
 * 宿主把版本号推上去。只在一份存档第一次被看到时做（migrated 记着哪些看过了）。
 */

const num = v => (Number.isFinite(Number(v)) ? Number(v) : null);
const round = (v, digits = 2) => {
    const k = 10 ** digits;
    return Math.round(v * k) / k;
};
const isObject = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isOld = d => isObject(d) && !(Number(d.v) >= DATA_VERSION);

/** 改名：回「改没改」。新键已经有了就只删旧的。 */
const rename = (d, from, to) => {
    if (!(from in d)) {
        return false;
    }
    if (!(to in d)) {
        d[to] = d[from];
    }
    delete d[from];
    return true;
};

/**
 * 一盏灯。
 * @param {object} item 存档里的那一件
 * @param {boolean} inScene 摆在场景里的（方向要换成舞台上的方向）
 * @returns {object} 新对象；没有要改的原样返回
 */
export const migrateLight = (item, inScene) => {
    if (!isObject(item)) {
        return item;
    }
    const old = isOld(item);
    const d = {...item};
    let changed = false;
    changed = rename(d, 'colour', 'color') || changed;
    if (d.flicker === 'torch') {
        d.flicker = 'fire';
        changed = true;
    }
    if (d.whenHidden === 'on') {
        d.whenHidden = 'keep';
        changed = true;
    }
    if ('sourceRadius' in d) {
        // 舞台单位 → 百分比（100 = 10 个单位）
        if (!('shadowSoftness' in d) && num(d.sourceRadius) !== null) {
            d.shadowSoftness = round(num(d.sourceRadius) * 10);
        }
        delete d.sourceRadius;
        changed = true;
    }
    if (old) {
        // 倍数 → 百分比
        if (num(d.intensity) !== null) {
            d.intensity = round(num(d.intensity) * 100);
        }
        if (num(d.halo) !== null) {
            d.halo = round(num(d.halo) * 100);
        }
        if (inScene) {
            // 老的：0 朝右。新的和 Scratch 一样：0 上、90 右
            let a = (((90 + (num(d.direction) ?? 0)) % 360) + 360) % 360;
            if (a > 180) {
                a -= 360;
            }
            d.direction = a;
        }
        d.v = DATA_VERSION;
        changed = true;
    }
    return changed ? d : item;
};

/**
 * 一层受光 / 挡光。
 * @param {object} mat 存档里的那一层
 * @returns {{mat: object, maps: ?object, strength: ?number}} 新的那一层（没动就是原来那个对象）；老的
 *   法线贴图表和法线强度另外交出去，由 migrateStore 分到各张造型上
 */
const migrateMaterial = mat => {
    if (!isObject(mat)) {
        return {mat, maps: null, strength: null};
    }
    const d = {...mat};
    let changed = false;
    changed = rename(d, 'local', 'receiveLights') || changed;
    changed = rename(d, 'depth', 'lift') || changed;
    let maps = null;
    let strength = null;
    if (isObject(d.normals)) {
        maps = d.normals;
    }
    if ('normals' in d) {
        delete d.normals;
        changed = true;
    }
    if ('normal' in d) {
        strength = num(d.normal);
        delete d.normal;
        changed = true;
    }
    // 更早的一版把「按造型轮廓挡光」写成 cast: 'costume'
    if (d.cast === 'costume') {
        d.cast = 'object';
        if (!d.shape || d.shape === 'auto') {
            d.shape = 'costume';
        }
        changed = true;
    }
    if (isOld(mat)) {
        d.v = DATA_VERSION;
        changed = true;
    }
    return {mat: changed ? d : mat, maps, strength};
};

const viewOf = raw => (raw === 'top' || raw === 'topdown' ? 'topdown' : (raw === 'oblique' ? 'oblique' : 'side'));

/**
 * 场景（舞台上的 `scene`）。
 * @param {object} scene `store.scene`
 * @returns {object} 新对象；没有要改的原样返回
 */
export const migrateScene = scene => {
    if (!isObject(scene)) {
        return scene;
    }
    let next = scene;
    // 公共节里的视角：`top` 是定稿前的写法
    if (isObject(scene.world) && scene.world.view === 'top') {
        next = {...next, world: {...scene.world, view: 'topdown'}};
    }
    const src = scene.lighting;
    if (!isObject(src)) {
        return next;
    }
    const old = isOld(src);
    const d = {...src};
    let changed = false;
    changed = rename(d, 'enabled', 'on') || changed;
    changed = rename(d, 'ambient', 'ambientColor') || changed;
    changed = rename(d, 'sky', 'skyColor') || changed;
    changed = rename(d, 'sunColour', 'sunColor') || changed;
    changed = rename(d, 'sunAngle', 'sunDirection') || changed;
    changed = rename(d, 'haze', 'mist') || changed;
    if ('sunSoftness' in d) {
        // 度 → 百分比（100 = 2°）
        if (!('sunShadowSoftness' in d) && num(d.sunSoftness) !== null) {
            d.sunShadowSoftness = round(num(d.sunSoftness) * 50);
        }
        delete d.sunSoftness;
        changed = true;
    }
    if ('view' in d) {
        // 视角挪到场景公共节，光照和物理读同一份；公共节已经有了就以它为准
        if (!isObject(next.world) || typeof next.world.view === 'undefined') {
            next = {...next, world: {v: 1, ...(isObject(next.world) ? next.world : {}), view: viewOf(d.view)}};
        }
        delete d.view;
        changed = true;
    }
    if (Array.isArray(d.lights)) {
        const lights = d.lights.map(l => migrateLight(l, true));
        if (lights.some((l, i) => l !== d.lights[i])) {
            d.lights = lights;
            changed = true;
        }
    }
    if (old) {
        d.v = DATA_VERSION;
        changed = true;
    }
    return changed ? {...next, lighting: d} : next;
};

/**
 * 这一行（物体那一行，或者某张造型自己那一行）里的灯和受光 / 挡光。回新的一行，没动就原样返回。
 * @param {object} row `{anchors, data, items}`
 * @param {function} onMaps 这一行里有老的法线贴图表时调：(表, 法线强度, 这一层)
 * @returns {object} 行
 */
const migrateRow = (row, onMaps) => {
    if (!isObject(row)) {
        return row;
    }
    let next = row;
    const lights = row.items && row.items.light;
    if (Array.isArray(lights)) {
        const list = lights.map(l => migrateLight(l, false));
        if (list.some((l, i) => l !== lights[i])) {
            next = {...next, items: {...next.items, light: list}};
        }
    }
    // 节名 material → lighting；两个都有时以新的为准
    const data = next.data;
    if (isObject(data) && 'material' in data) {
        const moved = {...data};
        if (!(MATERIAL_NS in moved)) {
            moved[MATERIAL_NS] = moved.material;
        }
        delete moved.material;
        next = {...next, data: moved};
    }
    const mat = next.data && next.data[MATERIAL_NS];
    if (isObject(mat)) {
        const out = migrateMaterial(mat);
        if (out.mat !== mat) {
            next = {...next, data: {...next.data, [MATERIAL_NS]: out.mat}};
        }
        if (out.maps) {
            onMaps(out.maps, out.strength, out.mat);
        }
    }
    return next;
};

const migrated = new WeakSet();

/**
 * 把一个角色（或舞台）存档里的光照数据升到当前版本。
 * @param {object} target 本体角色或舞台
 * @returns {boolean} 改了东西（调用方据此通知宿主）
 */
export function migrateStore (target) {
    const store = target && target.extensionStorage && target.extensionStorage[STORE_KEY];
    if (!isObject(store) || migrated.has(store)) {
        return false;
    }
    migrated.add(store);
    let changed = false;

    if (target.isStage) {
        if (isObject(store.scene)) {
            const next = migrateScene(store.scene);
            if (next !== store.scene) {
                store.scene = next;
                changed = true;
            }
        }
        return changed;
    }

    const costumes = (target.sprite && target.sprite.costumes) || [];
    /** 老的法线贴图表（挂在某个物体的那一节上）→ 各张造型自己那一层。 */
    const pending = [];
    if (isObject(store.objects)) {
        for (const key of Object.keys(store.objects)) {
            const next = migrateRow(store.objects[key], (maps, strength, mat) => pending.push({objectId: key, maps, strength, mat}));
            if (next !== store.objects[key]) {
                store.objects = {...store.objects, [key]: next};
                changed = true;
            }
        }
    }
    if (isObject(store.costumes)) {
        for (const key of Object.keys(store.costumes)) {
            const next = migrateRow(store.costumes[key], () => undefined);
            if (next !== store.costumes[key]) {
                store.costumes = {...store.costumes, [key]: next};
                changed = true;
            }
        }
    }
    for (const {objectId, maps, strength, mat} of pending) {
        // 「法线强度」并进了「立体感」：只有带贴图的那几张造型要把两个数乘起来
        const relief = strength !== null && strength !== 100 ? round((num(mat.relief) ?? 100) * strength / 100) : null;
        for (const name of Object.keys(maps)) {
            const url = maps[name];
            if (typeof url !== 'string' || !url) {
                continue;
            }
            // 表里的键是造型名（更早是带文件夹的全名）：全名对得上的优先，否则找这个物体底下同名的那一张
            const hits = costumes.filter(c => fullNameOfCostume(c) === name);
            const list = hits.length ? hits : costumes.filter(c => {
                if (c.name !== name) {
                    return false;
                }
                const full = fullNameOfCostume(c);
                const at = full.lastIndexOf('//');
                const folder = at > 0 ? full.slice(0, at) : '';
                return objectId === '' || folder === objectId || folder.startsWith(`${objectId}//`);
            });
            for (const c of list) {
                const full = fullNameOfCostume(c);
                const row = (isObject(store.costumes) && store.costumes[full]) || {anchors: [], data: {}, items: {}};
                const own = (row.data && row.data[MATERIAL_NS]) || {};
                store.costumes = {
                    ...(isObject(store.costumes) ? store.costumes : {}),
                    [full]: {
                        ...row,
                        data: {...row.data, [MATERIAL_NS]: {...own, normalMap: url, ...(relief === null ? {} : {relief}), v: DATA_VERSION}}
                    }
                };
                changed = true;
            }
        }
    }
    return changed;
}
