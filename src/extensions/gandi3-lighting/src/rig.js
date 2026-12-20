import {createRigSync} from '@gandi-engine/fx-core/src/rig-sync.js';
import {storeVersionOf} from '@gandi-engine/fx-core/src/host.js';

/**
 * 物体上的数据 → 渲染器的光照管线。
 *
 * 三处数据（存档形状上线后只加键、不改键）：
 *  - 「灯」（`light`，一列）：挂在挂点上的灯。每一只穿这套造型的角色和克隆体各有一份，
 *    位置每帧按挂点算（跟着角色的位置、方向、大小走）。
 *  - 「受光 / 挡光」（`lighting`，一份，物体 → 文件夹 → 造型逐层覆盖）：这个造型受多少光、
 *    边缘立体感多强、自己发多少光、怎么挡光。
 *  - 场景（舞台上的 `scene.lighting`）：环境光、日月光、泛光、调色、场景里摆的灯、自己存的风格。
 *    视角在场景公共节 `scene.world.view`（fx-core 的 sceneViewOf），光照和物理读同一份。
 *
 * 这里不做任何计算量大的事：灯的列表交给 LightingRuntime，它每步汇总一次交给渲染器。
 */

/** 光照自己那几份数据的版本号：每盏灯、每层材质、场景那一节各带一个 `v`。没有的算 1（见 migrate.js）。 */
export const DATA_VERSION = 2;

export const LIGHT_NS = 'light';

/*
 * 「多亮、多强」一律是百分比：100 = 白色环境光那么亮。和环境光、日月光、自发光同一把尺子，
 * 界面和积木读到的是同一个数。
 */
export const LIGHT_DEFAULTS = {
    on: true,
    name: '',
    anchor: '',
    dx: 0,                  // 相对挂点的偏移（本地坐标，y 向下）
    dy: 0,
    type: 'point',          // point | spot（以后只加值）
    color: '#ffc27a',
    intensity: 140,         // %，滑条 0–600
    radius: 200,            // 范围
    falloff: 1,             // 衰减：0 铺满 … 4 很集中
    halo: 60,               // %：空气里的光晕；聚光是光柱
    height: 80,             // 横版是离后墙多远，俯视是离地多高；越低，边缘的明暗越强
    shadows: true,          // 影子：被挡光的东西挡住
    shadowSoftness: 100,    // 影子柔和 %：发光体本身有多大，越大影子的边越柔（100 = 10 个舞台单位）
    direction: 0,           // 聚光的朝向：相对角色面朝的方向偏多少度
    angle: 50,
    softness: 12,
    flicker: 'none',        // none | fire | breathe | pulse
    flickerSpeed: 100,      // %
    flickerAmount: 100,     // %：0 就是不闪
    whenHidden: 'off'       // 角色隐藏时：off 熄灭 | keep 照常亮（看不见的打光角色）
};

/** 场景里摆的灯：舞台坐标，不跟角色走；朝向是舞台上的方向（0 上、90 右），默认朝下。 */
export const SCENE_LIGHT_DEFAULTS = (() => {
    const {anchor, dx, dy, whenHidden, ...rest} = LIGHT_DEFAULTS;
    return {...rest, x: 0, y: 0, direction: 180};
})();

/** 角色的受光 / 挡光那一节。存档里的节名是 `lighting`（和 `data.physics`、`scene.lighting` 一个写法）；代码里沿用 material 这个词。 */
export const MATERIAL_NS = 'lighting';

export const MATERIAL_DEFAULTS = {
    receive: 100,           // 受光 %：0 就是不受光，保持原样
    receiveLights: 100,     // 受灯光 %：远景调低，只吃环境光和日月光，不被前景的火把照亮
    emission: 0,            // 自发光 %：黑暗里也亮，超过 100 会泛光
    relief: 100,            // 立体感 %：边缘被侧光照亮 / 背光变暗的程度；有法线贴图时就是贴图的强度
    normalMap: '',          // 法线贴图（data URL，以后可以是资源引用）。一般写在某一张造型那一层
    normalFlipY: false,     // 绿通道朝下的法线贴图（DirectX 习惯）
    shadow: 'pixel',        // 受阴影：pixel 逐像素 | whole 整个角色取一个值 | none 不受阴影
    cast: 'auto',           // 挡光：auto 自动 | wall 墙体 | object 物体 | none 不挡（见 occluders.js 的 castOf）
    shape: 'auto',          // 挡光的形状：auto 有碰撞体用碰撞体 | hull 碰撞体 | costume 造型轮廓
    lift: 0,                // 离地（俯视）或离后墙（横版）多远：0 贴着；越远，影子越大越偏越柔
    height: 0,              // 自己多高（俯视）或多厚（横版、斜俯视里立着的）：0 按默认
    stand: 'auto'           // 斜俯视里立着还是躺着：auto 挡光的算立着 | upright | flat
};

export const SCENE_NS = 'lighting';

export const SCENE_DEFAULTS = {
    on: true,
    style: 'plain',
    ambientColor: '#ffffff',
    ambientIntensity: 100,
    skyColor: '#000000',
    skyIntensity: 0,
    sun: false,
    sunColor: '#fff0d2',
    sunIntensity: 50,
    sunDirection: -40,      // 光从哪个方向来（Scratch 角度：0 上，90 右）
    sunElevation: 35,       // 离地平线的高度，度
    sunShadows: true,       // 日月光有没有影子
    sunShadowSoftness: 100, // 日月光的影子柔和 %（100 = 2°），和灯的同一把尺子
    exposure: 100,
    bloom: 40,
    mist: 0,                // 雾气：灯照到的空气也微微发亮
    vignette: 0,
    saturation: 100,
    contrast: 100,
    warmth: 0,
    film: false,
    relief: 100,
    quality: 'balanced',    // performance | balanced | quality
    lights: Object.freeze([]),      // 场景里摆的灯：{v, id, name, x, y, 其余同 SCENE_LIGHT_DEFAULTS}
    styles: Object.freeze([])       // 自己存的风格：{v, id, name, values}
};

/** 画质 → 粒子最多能当几盏灯。 */
export const PARTICLE_LIGHTS = {performance: 8, balanced: 32, quality: 64};

/**
 * 闪烁：不改数据，只在交给渲染器时乘一个系数。
 * @param {string} mode none | fire | breathe | pulse
 * @param {number} t 时间（秒，光照自己的时钟）
 * @param {number} [speed] 速度 %
 * @param {number} [amount] 幅度 %：0 = 不闪
 * @returns {number} 亮度的倍数
 */
export const flickerGain = (mode, t, speed = 100, amount = 100) => {
    const k = Number.isFinite(Number(amount)) ? Math.max(0, Number(amount)) / 100 : 1;
    if (k === 0 || !mode || mode === 'none') {
        return 1;
    }
    const s = t * (Number.isFinite(Number(speed)) ? Math.max(0, Number(speed)) / 100 : 1);
    let gain;
    switch (mode) {
    case 'fire':
        gain = 0.84 + (0.08 * Math.sin(s * 17.3)) + (0.05 * Math.sin(s * 43.7)) + (0.03 * Math.sin(s * 7.1));
        break;
    case 'breathe':
        gain = 0.72 + (0.28 * (0.5 + (0.5 * Math.sin(s * 2.2))));
        break;
    case 'pulse':
        gain = 0.55 + (0.45 * Math.pow(0.5 + (0.5 * Math.sin(s * 3.6)), 3));
        break;
    default:
        return 1;
    }
    return Math.max(0, 1 - ((1 - gain) * k));
};

/**
 * 灯的朝向（Scratch 角度）。画布里角色固定朝右（90°），`direction` 是相对它的偏转、
 * 顺时针为正；舞台上跟着角色转，左右翻转的角色只镜像不旋转。
 */
export const spotDirection = (target, d) => {
    const offset = Number(d.direction || 0);
    const style = target.rotationStyle;
    if (style === "don't rotate") {
        return 90 + offset;
    }
    if (style === 'left-right') {
        return target.direction < 0 ? -(90 + offset) : 90 + offset;
    }
    return target.direction + offset;
};

/**
 * 角色身上的灯。
 *
 * 由扩展每步手动刷（`manual`）：光照要先把灯摆到角色这一帧的位置，再汇总交给渲染器；各挂各的
 * AFTER_EXECUTE 的话谁先谁后取决于注册顺序，灯会慢角色一帧。
 * 关着的灯也照常同步（`active` 恒真）：「闪一下」要能让一盏关着的灯亮一下，开没开由运行时看。
 */
export function createLightRig (runtime, lighting) {
    const idOf = (target, itemId) => `rig:${target.id}:${itemId}`;
    // 大小和朝向由 LightingRuntime 每步从角色身上读（只改大小不会触发 move）
    const place = (target, d, at) => {
        lighting.setLight(idOf(target, d.id), {target, data: d, x: at.x, y: at.y});
    };
    return createRigSync(runtime, {
        ns: LIGHT_NS,
        defaults: LIGHT_DEFAULTS,
        many: true,
        manual: true,
        active: () => true,
        hiddenPolicy: d => (d.whenHidden === 'keep' ? 'keep' : 'remove'),
        apply (target, d, at, {changed}) {
            if (changed) {
                place(target, d, at);
            }
        },
        move (target, itemId, at, {data}) {
            place(target, data, at);
        },
        remove (target, {itemId}) {
            lighting.removeLight(idOf(target, itemId));
        }
    });
}

/** 灯在运行时里的键：角色 id + 这一件的 id（和 createLightRig 里的一致）。 */
export const rigLightKey = (target, itemId) => `rig:${target.id}:${itemId}`;

export function createMaterialRig (runtime, lighting) {
    const applied = new WeakMap();
    return createRigSync(runtime, {
        ns: MATERIAL_NS,
        defaults: MATERIAL_DEFAULTS,
        manual: true,
        active: () => true,
        // 隐藏的角色不画，材质留着不碍事；拆了再建反而要重交一遍法线贴图
        hiddenPolicy: 'keep',
        apply (target, d) {
            /*
             * 法线贴图存在各张造型自己那一层，改的不一定是现在穿着的这张：存档版本一变就让运行时
             * 把这只角色的贴图重新对一遍（播放器里版本恒 0，等于只在第一次对）。
             */
            const key = `${d.receive}|${d.relief}|${d.emission}|${d.receiveLights}|${d.cast}|${d.shape}|${d.lift}|${d.height}|` +
                `${d.stand}|${d.shadow}|${d.normalFlipY}|${target.drawableID}|${target.currentCostume}|` +
                `${storeVersionOf(target)}|${String(d.normalMap || '').length}`;
            if (applied.get(target) === key) {
                return;
            }
            applied.set(target, key);
            lighting.setMaterial(target, d);
        },
        remove (target) {
            applied.delete(target);
            lighting.setMaterial(target, null);
        }
    });
}
