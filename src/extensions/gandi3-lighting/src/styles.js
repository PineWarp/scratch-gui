/**
 * 画面风格。
 *
 * 一个风格就是场景那一节里的一组值：选一个，这些值一次写进去（一条撤销），之后每一项照样
 * 可以单独改。它们各自调到「选上就成立」：选「月夜」、摆几盏火把，画面就是一个夜景，而不是
 * 一张被压暗的截图。
 *
 * 风格只管 STYLE_KEYS 里的这些键。视角、画质、日月光有没有影子、立体感的总倍数、场景里摆的灯，
 * 都不归风格管：换风格不该把这些一起换掉。作者自己存的风格（场景数据里的 `styles`）用同一组键。
 */

export const STYLE_KEYS = Object.freeze([
    'ambientColor', 'ambientIntensity', 'skyColor', 'skyIntensity',
    'sun', 'sunColor', 'sunIntensity', 'sunDirection', 'sunElevation',
    'exposure', 'bloom', 'mist', 'vignette',
    'saturation', 'contrast', 'warmth', 'film'
]);

/** 里面是颜色的那几个键：渐变时按颜色插值。 */
export const STYLE_COLOR_KEYS = Object.freeze(['ambientColor', 'skyColor', 'sunColor']);

/** 里面是开关的那几个键：渐变时在开头或结尾切，不插值。 */
export const STYLE_SWITCH_KEYS = Object.freeze(['sun', 'film']);

export const SCENE_STYLES = [
    {
        id: 'plain', label: '原样',
        patch: {
            ambientColor: '#ffffff', ambientIntensity: 100, skyColor: '#000000', skyIntensity: 0,
            sun: false, exposure: 100, bloom: 40, mist: 0, vignette: 0,
            saturation: 100, contrast: 100, warmth: 0, film: false
        }
    },
    {
        id: 'day', label: '晴天',
        patch: {
            ambientColor: '#f4f1ea', ambientIntensity: 78, skyColor: '#bcd9ff', skyIntensity: 30,
            sun: true, sunColor: '#fff0d2', sunIntensity: 45, sunDirection: -40, sunElevation: 38,
            exposure: 100, bloom: 35, mist: 0, vignette: 12,
            saturation: 106, contrast: 104, warmth: 6, film: false
        }
    },
    {
        id: 'dusk', label: '黄昏',
        patch: {
            ambientColor: '#7a6290', ambientIntensity: 58, skyColor: '#ffb27a', skyIntensity: 45,
            sun: true, sunColor: '#ff8c4d', sunIntensity: 70, sunDirection: 72, sunElevation: 14,
            exposure: 104, bloom: 80, mist: 20, vignette: 32,
            saturation: 112, contrast: 108, warmth: 28, film: false
        }
    },
    {
        id: 'night', label: '月夜',
        patch: {
            ambientColor: '#34416f', ambientIntensity: 34, skyColor: '#7fa0e8', skyIntensity: 40,
            sun: true, sunColor: '#a9c1ff', sunIntensity: 22, sunDirection: -35, sunElevation: 42,
            exposure: 108, bloom: 100, mist: 30, vignette: 40,
            saturation: 94, contrast: 108, warmth: -12, film: false
        }
    },
    {
        id: 'cave', label: '洞穴',
        patch: {
            ambientColor: '#1c2030', ambientIntensity: 16, skyColor: '#40587f', skyIntensity: 18,
            sun: false, exposure: 112, bloom: 110, mist: 40, vignette: 52,
            saturation: 100, contrast: 112, warmth: 8, film: false
        }
    },
    {
        id: 'neon', label: '霓虹',
        patch: {
            ambientColor: '#241a40', ambientIntensity: 24, skyColor: '#ff4fd8', skyIntensity: 28,
            sun: false, exposure: 110, bloom: 140, mist: 45, vignette: 40,
            saturation: 124, contrast: 112, warmth: -6, film: false
        }
    },
    {
        id: 'dungeon', label: '地牢',
        patch: {
            ambientColor: '#2a1c12', ambientIntensity: 18, skyColor: '#6b4424', skyIntensity: 14,
            sun: false, exposure: 110, bloom: 95, mist: 35, vignette: 55,
            saturation: 96, contrast: 114, warmth: 32, film: false
        }
    },
    {
        id: 'cinema', label: '电影',
        patch: {
            ambientColor: '#b9c2da', ambientIntensity: 46, skyColor: '#8fb0ff', skyIntensity: 25,
            sun: true, sunColor: '#ffe2b8', sunIntensity: 40, sunDirection: 55, sunElevation: 26,
            exposure: 100, bloom: 60, mist: 15, vignette: 40,
            saturation: 104, contrast: 106, warmth: 10, film: true
        }
    }
];

export const styleById = id => SCENE_STYLES.find(s => s.id === id) || null;

/**
 * 找一个风格。
 *
 * 积木下拉里存的是 **id**：内置的是键（`night`），自己存的是存的时候发的那个 id——名字改了，积木
 * 不会断。手打、变量给的名字也认（内置的中文名、自己存的名字）。先按 id 找，再按名字找；
 * 界面不许把自己存的风格起成内置的名字，所以两边不会抢。
 * @param {*} key 积木下拉给的值，或者手打 / 变量给的名字
 * @param {Array<object>} [custom] 这个场景里自己存的风格 `[{id, name, values}]`
 * @returns {?{id: string, label: string, patch: object}} 找不到是 null
 */
export const findStyle = (key, custom) => {
    const text = String(key ?? '').trim();
    if (!text) {
        return null;
    }
    const list = Array.isArray(custom) ? custom.filter(s => s && typeof s === 'object') : [];
    const asStyle = own => ({
        id: String(own.id ?? own.name),
        label: String(own.name ?? own.id),
        patch: own.values && typeof own.values === 'object' ? own.values : {}
    });
    const byId = SCENE_STYLES.find(s => s.id === text);
    if (byId) {
        return byId;
    }
    const ownById = list.find(s => String(s.id) === text);
    if (ownById) {
        return asStyle(ownById);
    }
    const byName = SCENE_STYLES.find(s => s.label === text);
    if (byName) {
        return byName;
    }
    const ownByName = list.find(s => s.name === text);
    return ownByName ? asStyle(ownByName) : null;
};

/**
 * 这个名字能不能拿来存一个新风格：不能和内置的键、内置的名字、已经存过的重。
 * @param {string} name 想起的名字
 * @param {Array<object>} [custom] 这个场景里自己存的风格
 * @param {string} [exceptId] 给它自己改名时，把它自己排除
 * @returns {boolean} 被占了
 */
export const styleNameTaken = (name, custom, exceptId) => {
    const text = String(name ?? '').trim();
    if (!text) {
        return true;
    }
    if (SCENE_STYLES.some(s => s.id === text || s.label === text)) {
        return true;
    }
    const list = Array.isArray(custom) ? custom.filter(s => s && typeof s === 'object') : [];
    return list.some(s => String(s.id) !== String(exceptId ?? '') && (s.name === text || String(s.id) === text));
};
