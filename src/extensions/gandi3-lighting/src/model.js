import {
    DATA_VERSION, LIGHT_NS, LIGHT_DEFAULTS, SCENE_LIGHT_DEFAULTS, MATERIAL_NS, MATERIAL_DEFAULTS, SCENE_NS, SCENE_DEFAULTS, PARTICLE_LIGHTS
} from './rig.js';
import {SCENE_STYLES, STYLE_KEYS, styleNameTaken} from './styles.js';
import {normalsFromImage, encodeMap, imagePixels, loadImage} from './normalmap.js';
import {THUMBS} from './assets/thumbs.js';

/**
 * 光照的数据长什么样、有哪些现成的，给编辑器用。
 *
 * 编辑器的界面是宿主画的（gandi-gui-3.0 的「光与粒子」页，灯和粒子摆在同一页），宿主不带光照的
 * 知识：数据放在哪一节、默认值、灯的预设、画面风格、法线贴图怎么生成、名额是多少，都从这里读。
 * 挂在运行时句柄上（`runtime[Symbol.for('gandi.lighting.runtime')].model`）。
 */

/**
 * 灯的预设：放下去就要对。一次写齐一整套（类型、颜色、强度、范围、衰减、光晕、闪烁），
 * 不带位置和朝向：那是作者自己摆的。键也是积木「放一盏 [ ]」下拉里的值，上线后不能改。
 */
export const LIGHT_PRESETS = [
    {id: 'torch', label: '火把', patch: {type: 'point', color: '#ff9a3c', intensity: 180, radius: 230, falloff: 1.4, halo: 90, shadowSoftness: 120, flicker: 'fire'}},
    {id: 'candle', label: '烛光', patch: {type: 'point', color: '#ffc07a', intensity: 110, radius: 120, falloff: 2, halo: 100, shadowSoftness: 50, flicker: 'fire'}},
    {id: 'bonfire', label: '篝火', patch: {type: 'point', color: '#ff7a2a', intensity: 260, radius: 380, falloff: 1.1, halo: 110, shadowSoftness: 260, flicker: 'fire'}},
    {id: 'lantern', label: '灯笼', patch: {type: 'point', color: '#ffd9a0', intensity: 150, radius: 260, falloff: 1, halo: 70, shadowSoftness: 100, flicker: 'none'}},
    {id: 'window', label: '窗光', patch: {type: 'point', color: '#ffe6b8', intensity: 120, radius: 180, falloff: 0.8, halo: 30, shadowSoftness: 300, flicker: 'none'}},
    {id: 'neon', label: '霓虹', patch: {type: 'point', color: '#ff3fd6', intensity: 220, radius: 200, falloff: 2, halo: 130, shadowSoftness: 160, flicker: 'breathe'}},
    {id: 'magic', label: '魔法', patch: {type: 'point', color: '#6fb8ff', intensity: 200, radius: 240, falloff: 1.6, halo: 140, shadowSoftness: 140, flicker: 'pulse'}},
    {id: 'firefly', label: '萤火', patch: {type: 'point', color: '#b6ff5c', intensity: 90, radius: 90, falloff: 2.2, halo: 160, shadowSoftness: 30, flicker: 'breathe'}},
    {id: 'flashlight', label: '手电', patch: {type: 'spot', color: '#fff4d6', intensity: 240, radius: 460, falloff: 0.7, halo: 80, angle: 34, softness: 10, shadowSoftness: 40, flicker: 'none'}},
    {id: 'stagelight', label: '舞台灯', patch: {type: 'spot', color: '#fff1dc', intensity: 200, radius: 520, falloff: 0.4, halo: 60, angle: 28, softness: 6, shadowSoftness: 80, flicker: 'none'}}
].map(p => ({...p, thumb: THUMBS.presets[p.id] || ''}));

/**
 * 按键或中文名找一个预设（积木里手打、变量给的都认）。
 * @param {*} key 键或名字
 * @returns {?object} 预设；找不到是 null
 */
export const findPreset = key => {
    const text = String(key ?? '').trim();
    return LIGHT_PRESETS.find(p => p.id === text) || LIGHT_PRESETS.find(p => p.label === text) || null;
};

/** 名额。超了怎么办见 spec 5.8；页面上说「有几盏灯没有影子」时用。 */
export const LIMITS = Object.freeze({lights: 512, shadowed: 64, placed: 256, flashes: 32});

/** 选一个图片文件，读成 Image。关掉对话框什么都没选就当失败（界面不会停在「正在导入」）。 */
const pickImage = () => new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/webp,image/jpeg';
    input.oncancel = () => reject(new Error('cancelled'));
    input.onchange = () => {
        const file = input.files && input.files[0];
        if (!file) {
            reject(new Error('cancelled'));
            return;
        }
        const url = URL.createObjectURL(file);
        loadImage(url).then(img => {
            URL.revokeObjectURL(url);
            resolve(img);
        }, err => {
            URL.revokeObjectURL(url);
            reject(err);
        });
    };
    input.click();
});

const presetPatch = id => findPreset(id)?.patch ?? {};

/**
 * 「高度」「离地」这几行在不同视角里指什么。名字是固定的（积木里也是这几个词），视角不同只换提示。
 * @param {'side' | 'topdown' | 'oblique'} view 视角
 * @returns {object} 每一行的名字和提示
 */
const wordsFor = view => {
    const side = view === 'side';
    const oblique = view === 'oblique';
    return {
        lightHeight: {
            label: '高度',
            hint: side ? '灯离后墙多远。越近，边缘的明暗越强，影子越长' :
                (oblique ? '灯离地多高，也就是画面上灯罩到灯杆底的距离' : '灯离地多高。越低，影子越长')
        },
        lift: {
            label: '离地',
            hint: side ? '离后墙多远。越远，影子越大越偏越柔' : '底下离地多高。树冠、屋檐这种悬着的才要填'
        },
        height: {
            label: '高度',
            hint: side ? '前后有多厚' : (oblique ? '立着的东西前后有多厚；躺着的是它有多高。0 是自动' : '它有多高。0 是自动')
        }
    };
};

export const LIGHTING_MODEL = {
    version: DATA_VERSION,
    ns: {light: LIGHT_NS, material: MATERIAL_NS, scene: SCENE_NS, world: 'world'},
    defaults: {light: LIGHT_DEFAULTS, sceneLight: SCENE_LIGHT_DEFAULTS, material: MATERIAL_DEFAULTS, scene: SCENE_DEFAULTS},
    presets: LIGHT_PRESETS,
    styles: SCENE_STYLES.map(s => ({...s, thumb: THUMBS.styles[s.id] || ''})),
    /** 一个风格管哪些键（自己存的风格的 `values` 就是这一组）。 */
    styleKeys: STYLE_KEYS,
    limits: LIMITS,
    particleLights: PARTICLE_LIGHTS,
    /** 存为风格前问一句：`styleNameTaken(名字, 场景数据.styles, 改名时它自己的 id)`。 */
    styleNameTaken,
    words: wordsFor,
    /**
     * 新建时直接写这些的返回值：带着版本号，以后读档才知道它是哪一版的数据。
     * 没写的键就是默认值，所以材质和场景只给一个版本号；灯给完整的一盏（预设的值要写实）。
     */
    fresh: {
        /** 挂在角色上的一盏灯（不含 id、名字、挂点：那是宿主放的时候定的）。 */
        light: presetId => ({v: DATA_VERSION, ...LIGHT_DEFAULTS, ...presetPatch(presetId)}),
        /** 摆在场景里的一盏灯（不含 id、名字、位置）。 */
        sceneLight: presetId => ({v: DATA_VERSION, ...SCENE_LIGHT_DEFAULTS, ...presetPatch(presetId)}),
        /** 受光 / 挡光的任何一层：第一次往这一层写东西时把它一起写进去。 */
        material: () => ({v: DATA_VERSION}),
        /** 场景那一节：第一次写时一起写进去。 */
        scene: () => ({v: DATA_VERSION}),
        /**
         * 把现在的画面存成一个风格。
         * @param {string} name 名字（同一个场景里别重名，积木按名字找）
         * @param {object} scene 现在的场景设置（合并过默认值的）
         * @returns {object} 写进 `scene.lighting.styles` 的那一条
         */
        style: (name, scene) => {
            const values = {};
            for (const key of STYLE_KEYS) {
                values[key] = scene?.[key] ?? SCENE_DEFAULTS[key];
            }
            return {v: DATA_VERSION, id: `S${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: String(name), values};
        }
    },
    normalMap: {
        /**
         * 按造型的轮廓和明暗生成一张法线贴图（data URL）。矢量造型放大一点再算，边才圆得细。
         * @param {object} costume VM 的造型（要有 asset）
         * @returns {Promise<string>} 图
         */
        async fromCostume (costume) {
            if (!costume || !costume.asset) {
                throw new Error('no costume');
            }
            const img = await loadImage(costume.asset.encodeDataURI());
            const w = img.naturalWidth || img.width;
            const h = img.naturalHeight || img.height;
            const scale = costume.dataFormat === 'svg' ? Math.min(4, Math.max(1, 384 / Math.max(w, h, 1))) : 1;
            const px = imagePixels(img, 1024, scale);
            return encodeMap(normalsFromImage(px), px.width, px.height);
        },
        /**
         * 让作者选一张现成的法线贴图（PNG / WebP / JPEG），读成 data URL。取消了就 reject('cancelled')。
         * @returns {Promise<string>} 图
         */
        async pick () {
            const img = await pickImage();
            const px = imagePixels(img);
            return encodeMap(px.data, px.width, px.height);
        }
    }
};
