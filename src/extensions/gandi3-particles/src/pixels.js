/**
 * 在 CPU 上读一张图的像素：图片形状（从造型的实心 / 边缘发射）、文字形状、流场图用。
 *
 * 贴图走 GPU（fx-core 的 image-resources），这里只要一份 ImageData，所以单独读、单独缓存。
 * 来源和贴图一样：Data URL、图片网址、作品文件名、costume:造型名（在所有角色里找第一张叫这个
 * 名字的）、costume-ref:（造型菜单给的引用）。文字直接画到画布上。
 *
 * 在没有 document 的地方（Node 里跑测试）什么都不做，返回 null。
 */
import {resolveCostume, costumeIs} from '@gandi-engine/fx-core/src/costume-sources.js';

const cache = new Map();
const MAX = 512;

const costumeUrl = (runtime, source) => {
    if (source.startsWith('costume-ref:')) {
        return resolveCostume(runtime, source, null)?.costume?.asset?.encodeDataURI?.() || null;
    }
    const name = source.slice('costume:'.length);
    for (const t of runtime?.targets || []) {
        if (!t.isOriginal && t.isOriginal !== undefined) {
            continue;
        }
        const c = (t.getCostumes?.() || t.sprite?.costumes || []).find(x => costumeIs(x, name));
        if (c?.asset) {
            return c.asset.encodeDataURI();
        }
    }
    return null;
};

const fileUrl = (runtime, source) => {
    const vm = runtime?.extensionManager?.vm;
    const file = vm?.getGandiAssetsFileList?.().find(f => f.fullName === source);
    const asset = file && vm.getGandiAssetById(file.id)?.asset;
    if (!asset?.data) {
        return null;
    }
    const mime = {png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml'}[source.split('.').at(-1).toLowerCase()];
    return mime ? URL.createObjectURL(new Blob([asset.data], {type: mime})) : null;
};

const rasterize = (image, maxSide) => {
    const w = image.naturalWidth || image.width, h = image.naturalHeight || image.height;
    const scale = Math.min(1, maxSide / Math.max(w, h, 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const g = canvas.getContext('2d', {willReadFrequently: true});
    g.drawImage(image, 0, 0, canvas.width, canvas.height);
    return g.getImageData(0, 0, canvas.width, canvas.height);
};

/** 一段文字画成像素（白字透明底），字号 96，最长边不超过 maxSide。 */
export const textPixels = (text, font = 'sans-serif', maxSide = 512) => {
    if (typeof document === 'undefined') {
        return null;
    }
    const key = `text:${font}:${maxSide}:${text}`;
    if (cache.has(key)) {
        return cache.get(key);
    }
    const canvas = document.createElement('canvas');
    const g = canvas.getContext('2d', {willReadFrequently: true});
    const size = 96, face = `bold ${size}px ${font}`;
    g.font = face;
    const w = Math.max(1, Math.ceil(g.measureText(text).width) + 8), h = Math.ceil(size * 1.3);
    const scale = Math.min(1, maxSide / Math.max(w, h));
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    g.scale(scale, scale);
    g.font = face;
    g.textBaseline = 'middle';
    g.fillStyle = '#fff';
    g.fillText(text, 4, h / 2);
    const data = g.getImageData(0, 0, canvas.width, canvas.height);
    remember(key, data);
    return data;
};

const remember = (key, value) => {
    if (cache.size >= MAX) {
        cache.delete(cache.keys().next().value);
    }
    cache.set(key, value);
};

/**
 * 读一张图的像素（异步，按来源缓存）。拿不到（找不到造型、跨域、解码失败）给 null。
 * stamp 是来源现在的版本（造型的 assetId）：造型被改过图时换一个，不拿缓存里的旧像素。
 */
export const loadPixels = (runtime, source, maxSide = 512, stamp = '') => {
    if (typeof document === 'undefined' || !source) {
        return Promise.resolve(null);
    }
    const key = `img:${maxSide}:${stamp}:${source}`;
    if (cache.has(key)) {
        return Promise.resolve(cache.get(key));
    }
    let url = null, revoke = false;
    try {
        if (/^(data:image\/|https?:|blob:)/i.test(source)) {
            url = source;
        } else if (source.startsWith('costume:') || source.startsWith('costume-ref:')) {
            url = costumeUrl(runtime, source);
        } else {
            url = fileUrl(runtime, source);
            revoke = Boolean(url);
        }
    } catch {
        url = null;
    }
    if (!url) {
        return Promise.resolve(null);
    }
    const job = new Promise(resolve => {
        const image = new Image();
        image.crossOrigin = 'anonymous';
        const done = value => {
            if (revoke) {
                URL.revokeObjectURL(url);
            }
            resolve(value);
        };
        const timer = setTimeout(() => done(null), 15000);
        image.onload = () => {
            clearTimeout(timer);
            try {
                const data = rasterize(image, maxSide);
                remember(key, data);
                done(data);
            } catch {
                done(null);
            }
        };
        image.onerror = () => {
            clearTimeout(timer);
            done(null);
        };
        image.src = url;
    });
    return job;
};
