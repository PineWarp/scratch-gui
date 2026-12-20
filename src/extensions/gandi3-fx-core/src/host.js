/**
 * 编辑器那半边怎么装进去。
 *
 * 引擎扩展是一个文件两边装：VM 的脚本加载器捡 `globalThis.tempExt` 拿积木；同一段
 * 脚本跑到最后调这里，把面板、检查器分节、装配工具交给编辑器（gandi-gui-3.0 的
 * `window.__gandi3Engine`，见 src/engine/hook.ts）。
 *
 * 不在编辑器里跑（比如作品播放器、没有界面的环境）就什么都不做 —— 积木照常工作，
 * 只是没有装配界面。编辑器晚于脚本起来的情况也接住：先排队，编辑器起来了再装。
 *
 * 编辑器端的模块长得和插件系统的 PluginModule 一样：{id, name, setup(ctx)}。
 * setup 里拿到的 ctx 是 EngineContext（宿主 src/engine/types.ts）。
 */

const g = globalThis;

/**
 * 把编辑器端模块交给宿主。
 * @param {{id: string, name: string, description?: string, setup: (ctx: any) => (void | (() => void))}} mod 编辑器端模块。
 */
export function installEditorSide (mod) {
    if (typeof window === 'undefined') {
        return;
    }
    const hook = g.__gandi3Engine;
    if (hook && hook.ready) {
        hook.install(mod);
        return;
    }
    (g.__gandi3EngineQueue = g.__gandi3EngineQueue || []).push(mod);
}

/**
 * 编辑器在不在。运行时里的积木实现偶尔要知道（比如「打开装配」这种积木）。
 */
export const hasEditor = () => Boolean(g.__gandi3Engine && g.__gandi3Engine.ready);

/**
 * 运行时读物体数据的口子。
 *
 * 宿主在时走宿主的物体层（`ctx.runtime.objectData`）；宿主不在（播放器）时直接读
 * `target.extensionStorage['gandi3.engine']` —— 数据格式见宿主 src/engine/objects.ts。
 * 两条路读到的是同一份数据，所以作品在编辑器里怎么配，播放器里就怎么跑。
 *
 * 这些读函数每帧每只角色都要问一遍，所以全部带缓存：返回的对象是冻结的、同一份数据
 * 同一个引用，调用方只读、别改。缓存键是宿主的存档版本号（storeVersion / version）——
 * 播放器里没有宿主、版本恒 0，等于永久缓存；积木改的临时覆盖走 rig-sync 自己的计数，
 * 不经过这里。
 */
export const STORE_KEY = 'gandi3.engine';

const originalOf = target => (target && target.isOriginal === false ? (target.sprite?.clones?.[0] ?? target) : target);

// 造型文件夹的分隔符和资源库一致：a//b//名字 里的文件夹是 a//b
const SEP = '//';
const costumeFolder = name => {
    const at = name.lastIndexOf(SEP);
    return at > 0 ? name.slice(0, at) : '';
};

const objectIdOf = (marks, costumeName) => {
    const folder = costumeFolder(costumeName);
    let best = '';
    for (const m of marks) {
        if ((folder === m || folder.startsWith(`${m}${SEP}`)) && m.length > best.length) {
            best = m;
        }
    }
    return best;
};

const storeOf = target => originalOf(target)?.extensionStorage?.[STORE_KEY] ?? null;

// 缺省值用同一个冻结对象：缓存键靠引用比较，每次新建一个空数组就永远比不上
const NO_MARKS = Object.freeze([]);
const EMPTY = Object.freeze([]);
const EMPTY_OBJ = Object.freeze({});
const ORIGIN = Object.freeze({x: 0, y: 0});

/** 这个角色（本体）的存档版本：宿主在就问宿主，不在就是 0。 */
export const storeVersionOf = target => {
    const hook = g.__gandi3Engine;
    if (!hook) {
        return 0;
    }
    if (typeof hook.storeVersion === 'function') {
        const o = originalOf(target);
        return o ? hook.storeVersion(o.id) : 0;
    }
    return typeof hook.version === 'function' ? hook.version() : 0;
};

/**
 * 这个克隆体当前穿的造型属于哪个物体。
 * 按 (造型序号, 造型名, marks 数组引用, 造型数) 记住上一次的答案：宿主改文件夹标记时
 * 会整个换掉 marks 数组，换造型、改名、加删造型都在键里。
 */
const idCache = new WeakMap();      // target → {ci, name, marks, len, id}
export const objectIdOfTarget = target => {
    if (!target) {
        return '';
    }
    const marks = storeOf(target)?.marks ?? NO_MARKS;
    const costumes = target.sprite?.costumes;
    const ci = target.currentCostume ?? 0;
    const len = costumes?.length ?? 0;
    // 全名（带文件夹）：标记认的是文件夹，光拿纯名字永远对不上任何一个标记
    const name = costumeNameOf(target);
    const hit = idCache.get(target);
    if (hit && hit.ci === ci && hit.name === name && hit.marks === marks && hit.len === len) {
        return hit.id;
    }
    const id = objectIdOf(marks, name);
    idCache.set(target, {ci, name, marks, len, id});
    return id;
};

/*
 * 合并过默认值的数据 / 挂件列表，按 (存档对象, 物体 id, 节, 版本, 默认值表) 缓存。
 * 键挂在存档对象上：存档被整个换掉（载入作品、探针写入）自然就是新键；没有存档的
 * 角色挂在本体上。
 */
const mergedCache = new WeakMap();  // store | target → Map<`${ns}\0${objectId}`, {v, defaults, value}>
const cachedMerge = (target, ns, defaults, compute) => {
    const s = storeOf(target);
    const holder = s ?? originalOf(target) ?? target;
    if (!holder || typeof holder !== 'object') {
        return compute(null, '');
    }
    const id = objectIdOfTarget(target);
    const v = storeVersionOf(target);
    let map = mergedCache.get(holder);
    if (!map) {
        map = new Map();
        mergedCache.set(holder, map);
    }
    // 物体 id 是文件夹名，里面可能有空格，分隔符用 \0；造型也进键，一张一份
    const key = `${ns}\u0000${id}\u0000${costumeNameOf(target)}`;
    const hit = map.get(key);
    if (hit && hit.v === v && hit.defaults === defaults) {
        return hit.value;
    }
    const value = compute(s, id);
    map.set(key, {v, defaults, value});
    return value;
};

/**
 * 物体上某一节的数据（不含运行时覆盖）。冻结的缓存对象，别改。
 *
 * 逐层覆盖，从外往里：**所属物体 → 它底下各级文件夹 → 这张造型自己**。里面一层只存它改过的
 * 那几项，没写的跟着外面一层 —— 冰面那张造型只改摩擦，别的照旧跟着整个角色。叠到物体为止、
 * 不再往上：标成物体的文件夹是独立的一份。编辑器（objects.ts 的 dataLayers / resolveData）
 * 按同一条规则读写，两边必须一致。
 */
export const objectDataOf = (target, ns, defaults = EMPTY_OBJ) =>
    cachedMerge(target, ns, defaults, (s, id) => {
        const base = s?.objects?.[id]?.data?.[ns];
        const costume = costumeNameOf(target);
        const at = costume.lastIndexOf(SEP);
        const folder = at > 0 ? costume.slice(0, at) : '';
        const own = s?.costumes?.[costume]?.data?.[ns];
        // 绝大多数角色只有物体那一层：别为它多拼一次
        if (!own && folder === id) {
            return Object.freeze({...defaults, ...(base ?? EMPTY_OBJ)});
        }
        const out = {...defaults, ...(base ?? EMPTY_OBJ)};
        // 物体底下的各级文件夹：id 是 folder 的前缀（或者是根目录 ''）
        let cur = id;
        const rest = id === '' ? folder : folder.slice(id.length + SEP.length);
        for (const part of rest ? rest.split(SEP) : []) {
            cur = cur ? `${cur}${SEP}${part}` : part;
            const one = s?.objects?.[cur]?.data?.[ns];
            if (one) {
                Object.assign(out, one);
            }
        }
        if (own) {
            Object.assign(out, own);
        }
        return Object.freeze(out);
    });

/**
 * 同 objectDataOf，但问的是**指定的一张造型**（不一定是现在穿着的那张）：逐层覆盖的结果。
 *
 * 光照的法线贴图要用：贴图存在某一张造型（或它的文件夹）那一层上，运行时得把角色每一张
 * 造型的贴图都交给渲染器，而不只是此刻穿着的这张。不走 cachedMerge（那个缓存的键里是「现在
 * 穿的造型」）：按 (存档对象, 节, 造型全名) 另记一张，版本号变了或默认值表换了才重算。
 * @param {object} target 角色或克隆体
 * @param {object} costume 造型对象（`sprite.costumes[i]`）
 * @param {string} ns 节
 * @param {object} [defaults] 默认值
 * @returns {object} 冻结的数据，别改
 */
const costumeDataCache = new WeakMap();    // store → Map<`${ns}\0${全名}`, {v, defaults, value}>
export const objectDataForCostume = (target, costume, ns, defaults = EMPTY_OBJ) => {
    const s = storeOf(target);
    if (!s || !costume) {
        return defaults === EMPTY_OBJ ? EMPTY_OBJ : Object.freeze({...defaults});
    }
    const full = fullNameOfCostume(costume);
    const v = storeVersionOf(target);
    let map = costumeDataCache.get(s);
    if (!map) {
        map = new Map();
        costumeDataCache.set(s, map);
    }
    const key = `${ns}\u0000${full}`;
    const hit = map.get(key);
    if (hit && hit.v === v && hit.defaults === defaults) {
        return hit.value;
    }
    const id = objectIdOf(s.marks ?? NO_MARKS, full);
    const at = full.lastIndexOf(SEP);
    const folder = at > 0 ? full.slice(0, at) : '';
    const out = {...defaults, ...(s.objects?.[id]?.data?.[ns] ?? EMPTY_OBJ)};
    let cur = id;
    const rest = id === '' ? folder : folder.slice(id.length + SEP.length);
    for (const part of rest ? rest.split(SEP) : []) {
        cur = cur ? `${cur}${SEP}${part}` : part;
        const one = s.objects?.[cur]?.data?.[ns];
        if (one) {
            Object.assign(out, one);
        }
    }
    const own = s.costumes?.[full]?.data?.[ns];
    if (own) {
        Object.assign(out, own);
    }
    const value = Object.freeze(out);
    map.set(key, {v, defaults, value});
    return value;
};

/**
 * 场景的视角：横版 `side` / 俯视 `topdown` / 斜俯视 `oblique`。
 *
 * 一个场景只存一份，在场景公共节 `scene.world.view` 里，光照、物理、瓦片都读它（值和物理角色
 * 走法的 `topdown` 是同一个词）。老存档里光照和物理世界各存了一份（`scene.lighting.view` 把俯视
 * 写作 `top`，`scene.physicsWorld.view` 写作 `topdown`）：公共节没有时照这个顺序退回去读，读出来
 * 一律是这三个值之一。
 * @param {object} runtime scratch-vm 的 runtime
 * @param {object} [stage] 哪个场景的舞台；不给就是当前线程所在的场景（没有线程时是前台）
 * @returns {'side' | 'topdown' | 'oblique'} 视角
 */
export const sceneViewOf = (runtime, stage) => {
    const scene = (stage ?? runtime?.getTargetForStage?.())?.extensionStorage?.[STORE_KEY]?.scene;
    const raw = scene?.world?.view ?? scene?.lighting?.view ?? scene?.physicsWorld?.view;
    if (raw === 'top' || raw === 'topdown') {
        return 'topdown';
    }
    return raw === 'oblique' ? 'oblique' : 'side';
};

/**
 * 命令积木做完之后请求重画一次。在 getInfo 里、积木表建好之后调（重复调没关系）。
 *
 * 原版的规矩：一轮脚本跑下来没有谁请求重画，这一帧里就接着跑下一轮，直到时间用完。所以「重复执行」
 * 里只有不动画面的积木时，一帧能转几百上千圈；动作、外观积木会请求重画，于是一圈一帧。
 * 扩展的命令积木（加速度、喷粒子、调灯）改的都是「下一帧看得见的东西」，作者也是按一圈一帧想的：
 * 不请求的话「重复执行 { 把速度增加 1 }」一帧加几百次（实测 1.3 秒后速度 11995，该是 78）。
 * @param {object} ext 扩展实例（积木的实现是它身上的方法）
 * @param {Array} blocks getInfo 的 blocks
 */
export const redrawAfterCommands = (ext, blocks) => {
    const runtime = ext?.runtime;
    if (!runtime || typeof runtime.requestRedraw !== 'function') {
        return;
    }
    for (const block of blocks || []) {
        if (!block || typeof block !== 'object' || block.blockType !== 'command') {
            continue;
        }
        const name = block.func || block.opcode;
        const run = ext[name];
        if (typeof run !== 'function' || run.redraws) {
            continue;
        }
        const wrapped = function (...args) {
            const out = run.apply(this, args);
            runtime.requestRedraw();
            return out;
        };
        wrapped.redraws = true;
        ext[name] = wrapped;
    }
};

/** 这张造型的上级链，从外往里：'' → 'a' → 'a//b'。 */
export const folderChainOf = costumeName => {
    const at = String(costumeName || '').lastIndexOf('//');
    const folder = at > 0 ? String(costumeName).slice(0, at) : '';
    const out = [''];
    if (!folder) {
        return out;
    }
    let cur = '';
    for (const part of folder.split('//')) {
        cur = cur ? `${cur}//${part}` : part;
        out.push(cur);
    }
    return out;
};

/** 现在穿的是哪一张造型（全名，含文件夹）。 */
const fullNames = new WeakMap();    // 造型对象 → {name, folder, full}
export function costumeNameOf (target) {
    return fullNameOfCostume(target?.sprite?.costumes?.[target?.currentCostume ?? 0]);
}

/** 一张造型的全名（文件夹各级用 // 连上名字），也就是它在存档 `costumes` 里的键。 */
export function fullNameOfCostume (c) {
    if (!c) {
        return '';
    }
    if (!c.folder) {
        return c.name ?? '';
    }
    // 存档里的键是全名（文件夹各级用 // 连上显示名）。name 是运行名，导入的老造型叫 `A//1`、folder 是 A，
    // 所以拼的时候用显示名，否则会拼成 A//A//1。和 scratch-vm 的 pathNameOf 同一个规则。
    // 每帧每只角色都要问，拼出来的串按造型对象记着，改名、挪文件夹才重拼
    const hit = fullNames.get(c);
    if (hit && hit.name === c.name && hit.folder === c.folder) {
        return hit.full;
    }
    const full = `${String(c.folder).split('/').join(SEP)}${SEP}${costumeDisplayName(c.name)}`;
    fullNames.set(c, {name: c.name, folder: c.folder, full});
    return full;
}

/**
 * 造型的显示名：去掉导入的老前缀（最后一个 `//` 之前，各段都不能为空）。
 * 扩展包是独立打的包，拿不到 VM 内部的模块，所以这里是 scratch-vm `util/folder-tree` 的 displayNameOf
 * （造型那一支）的一份拷贝；gandi_compat_roundtrip 单测里对着同一张表断言两边一致，改一边要改另一边。
 * @param {*} name 运行名
 * @returns {string} 显示名
 */
export function costumeDisplayName (name) {
    if (typeof name !== 'string' || name.startsWith('#modules/') || name.indexOf('//') === -1) {
        return name ?? '';
    }
    const parts = name.split('//');
    if (parts.some(part => part === '')) {
        return name;
    }
    const folder = parts.slice(0, -1).join('/').split('/').map(part => part.trim()).filter(Boolean).join('/');
    return folder ? parts[parts.length - 1] : name;
}

/**
 * 物体上某一节的一列挂件（不含运行时覆盖），每一件都合并过默认值。冻结的缓存数组，别改。
 *
 * 两层相加：整套造型共用的那一份（物体），加上这一张造型自己加的那几件。走路八帧共用一套
 * 判定框，攻击那一帧再多加一个拳头的框，不用把整套复制一遍。顺序是组在前、造型在后。
 */
/*
 * 上一次合并出来的是哪几件，对应存档里的哪几件原件。
 *
 * 拖一件挂件时这一节的版本号每帧都变，整列重新合并就是每帧几百个新对象 —— 同步那一层
 * 只能按引用判断「这一件到底变没变」，全是新对象就只能每帧把每一件重新应用一遍（实测
 * 一百盏灯时同步吃掉四分之一的帧时间）。存档里每次写只换动过的那一件，所以没动的那些
 * 原件引用不变，合并结果也就能原样沿用。
 *
 * **这是对写路径的要求**：改一件必须换一个新对象（宿主的 objects.ts 就是这么写的），
 * 原地改属性、只推版本号是不够的 —— 这里会认为它没变。探针和扩展直接写存档时同理。
 */
const itemReuse = new WeakMap();

export const objectItemsOf = (target, ns, defaults = EMPTY_OBJ) =>
    cachedMerge(target, ns, defaults, s => {
        const costume = costumeNameOf(target);
        /*
         * 沿上级链一路相加：根目录的 → 各级文件夹的 → 这一张造型自己加的，顺序从外往里。
         * 编辑器（objects.ts 的 resolveItems）按同一条规则读，两边必须一致。
         */
        const parts = [];
        for (const folder of folderChainOf(costume)) {
            const one = s?.objects?.[folder]?.items?.[ns];
            if (Array.isArray(one) && one.length) {
                parts.push(one);
            }
        }
        const own = s?.costumes?.[costume]?.items?.[ns];
        if (Array.isArray(own) && own.length) {
            parts.push(own);
        }
        const list = parts.length === 1 ? parts[0] : (parts.length ? parts.flat() : null);
        if (!Array.isArray(list) || list.length === 0) {
            return EMPTY;
        }
        const holder = s ?? originalOf(target) ?? target;
        let box = itemReuse.get(holder);
        if (!box) {
            box = new Map();
            itemReuse.set(holder, box);
        }
        const key = `${ns}\u0000${objectIdOfTarget(target)}\u0000${costume}`;
        const was = box.get(key);
        /*
         * 上层（文件夹那一层）的件可以逐帧改几项：`frames[造型全名]` 是这一帧盖上去的那几项（位置、强度、开关…），
         * 走路八帧共用一盏火把、手每帧在不同的地方。编辑器（光与粒子页 data.ts 的 withFrame）按同一条规则读。
         */
        const merged = Object.freeze(list.map((it, i) => (
            was && was.raw[i] === it && was.list[i] && was.defaults === defaults
                ? was.list[i]
                : Object.freeze({...defaults, ...it, ...(it.frames?.[costume] ?? null)})
        )));
        box.set(key, {raw: list, list: merged, defaults});
        return merged;
    });

/** 物体上的挂点（存档里的数组本身，别改）。 */
export const anchorsOf = target => {
    const s = storeOf(target);
    if (!s) {
        return EMPTY;
    }
    return s.objects?.[objectIdOfTarget(target)]?.anchors ?? EMPTY;
};

/**
 * 挂点在这一帧的位置（物体本地坐标，y 向下）。逐帧模式下没存过的帧继承前一帧——只在
 * 物体自己的文件夹里往回找，别的物体的造型夹在中间也不算。
 * 返回的是存档里的对象（或共享的原点），只读。
 * @returns {{x: number, y: number} | null}
 */
export const anchorOf = (target, anchorId) => {
    const list = anchorsOf(target);
    let a = null;
    for (let i = 0; i < list.length; i++) {
        if (list[i].id === anchorId) {
            a = list[i];
            break;
        }
    }
    if (!a) {
        return null;
    }
    if (a.mode === 'center') {
        return ORIGIN;
    }
    if (a.mode === 'fixed') {
        return a.at ?? ORIGIN;
    }
    const costumes = target?.sprite?.costumes ?? EMPTY;
    const ci = target?.currentCostume ?? 0;
    const frames = a.frames ?? EMPTY_OBJ;
    const marks = storeOf(target)?.marks ?? NO_MARKS;
    const objectId = objectIdOfTarget(target);
    for (let k = ci; k >= 0; k--) {
        const name = costumes[k]?.name ?? '';
        if (k !== ci && objectIdOf(marks, name) !== objectId) {
            continue;
        }
        const f = frames[name];
        if (f) {
            return f;
        }
    }
    for (const name in frames) {
        if (frames[name]) {
            return frames[name];
        }
    }
    return a.at ?? ORIGIN;
};

/**
 * 挂点换算到舞台坐标：跟着角色的位置、方向、大小走。
 * 物体本地坐标 y 向下，舞台 y 向上。
 */
export const anchorOnStage = (target, anchorId) => localOnStage(target, anchorOf(target, anchorId) ?? ORIGIN);

/** 物体本地坐标的任意一点换算到舞台坐标。 */
/**
 * 角色可以被非等比缩放（size2d，比如拉成 200% 宽 50% 高），渲染器按 [w, h] 两个方向
 * 各缩各的；只读 size 的话，挂件和碰撞体在拉伸过的角色上就会跑偏。size2d 不可用时
 * （老作品、模块目标）退回 size。
 */
const scaleOf = target => {
    const two = target?.size2d;
    if (Array.isArray(two) && two.length === 2 && Number.isFinite(two[0]) && Number.isFinite(two[1]) && (two[0] || two[1])) {
        return [two[0] / 100, two[1] / 100];
    }
    const one = (target?.size ?? 100) / 100;
    return [one, one];
};

export const localOnStage = (target, p) => {
    const [sx, sy] = scaleOf(target);
    const rad = ((90 - (target?.direction ?? 90)) * Math.PI) / 180;
    const rotate = target?.rotationStyle === 'all around';
    const x = p.x * sx;
    const y = -p.y * sy;
    if (!rotate) {
        const flip = target?.rotationStyle === 'left-right' && (target?.direction ?? 90) < 0 ? -1 : 1;
        return {x: (target?.x ?? 0) + x * flip, y: (target?.y ?? 0) + y};
    }
    return {
        x: (target?.x ?? 0) + x * Math.cos(rad) - y * Math.sin(rad),
        y: (target?.y ?? 0) + x * Math.sin(rad) + y * Math.cos(rad)
    };
};

/**
 * 调试栏里的「同步」一行：三个扩展谁先装上谁注册，页面里只有一份。
 * 读的是 window.__engineStats 里 rig-sync 累计的步数和毫秒，两次采样之间取平均。
 */
export const installSyncDebugRow = ctx => {
    if (g.__gandi3SyncRow || typeof ctx?.registerDebugRow !== 'function') {
        return () => undefined;
    }
    g.__gandi3SyncRow = true;
    let lastSteps = 0;
    let lastMs = 0;
    let lastApplies = 0;
    const row = ctx.registerDebugRow({
        id: 'sync',
        label: '同步',
        tint: '#9aa4b2',
        sample () {
            const s = g.__engineStats;
            if (!s) {
                return {ms: 0, note: '没有计数'};
            }
            // 计数器被 reset() 归零时差值是负的，当作这一段没数据
            const steps = Math.max(0, s.syncSteps - lastSteps);
            const ms = Math.max(0, s.syncMs - lastMs);
            const applies = Math.max(0, s.syncApplies - lastApplies);
            lastSteps = s.syncSteps;
            lastMs = s.syncMs;
            lastApplies = s.syncApplies;
            return {ms: steps ? ms / steps : 0, note: `${applies} 次应用 · ${steps} 步`};
        }
    });
    return () => {
        g.__gandi3SyncRow = false;
        row?.dispose?.();
    };
};
