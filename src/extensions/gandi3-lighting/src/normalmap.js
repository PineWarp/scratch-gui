/**
 * 法线贴图：从造型自动生成、从文件导入、编码成存档里的一张图。
 *
 * 渲染器要的是切线空间法线（x 沿造型宽度向右、y 向上、z 朝外），和造型一样大小比例的一张图；
 * 存档里是 data URL（WebP，浏览器不支持时退回 PNG），存在材质的 `normals[造型名]` 里。
 */

const MAX_SIDE = 1024;

/** 一张图的边长上限：太大的法线贴图没有意义，只会让作品变大。 */
export const fitSize = (w, h, max = MAX_SIDE) => {
    const k = Math.min(1, max / Math.max(w, h, 1));
    return {width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k))};
};

/** 横竖各做一遍盒式模糊（原地），给高度图变圆。 */
const blur = (src, w, h, r) => {
    if (r < 1) {
        return src;
    }
    const tmp = new Float32Array(src.length);
    const pass = (from, to, horizontal) => {
        const span = (r * 2) + 1;
        for (let line = 0; line < (horizontal ? h : w); line++) {
            let sum = 0;
            const at = i => (horizontal ? from[(line * w) + Math.min(w - 1, Math.max(0, i))] :
                from[(Math.min(h - 1, Math.max(0, i)) * w) + line]);
            for (let i = -r; i <= r; i++) {
                sum += at(i);
            }
            const n = horizontal ? w : h;
            for (let i = 0; i < n; i++) {
                to[horizontal ? (line * w) + i : (i * w) + line] = sum / span;
                sum += at(i + r + 1) - at(i - r);
            }
        }
    };
    pass(src, tmp, true);
    pass(tmp, src, false);
    return src;
};

/**
 * 高度图 → 法线贴图（RGBA，a 恒为 255）。
 * @param {Float32Array} height 每个像素的高度（0–1 左右）
 * @param {number} w 宽
 * @param {number} h 高
 * @param {number} strength 坡度放大倍数
 * @returns {Uint8ClampedArray} RGBA
 */
export const heightToNormals = (height, w, h, strength = 2) => {
    const out = new Uint8ClampedArray(w * h * 4);
    const at = (x, y) => height[(Math.min(h - 1, Math.max(0, y)) * w) + Math.min(w - 1, Math.max(0, x))];
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            // Sobel；图的 y 向下，法线的 y 向上
            const gx = (at(x + 1, y - 1) + (2 * at(x + 1, y)) + at(x + 1, y + 1)) -
                (at(x - 1, y - 1) + (2 * at(x - 1, y)) + at(x - 1, y + 1));
            const gy = (at(x - 1, y + 1) + (2 * at(x, y + 1)) + at(x + 1, y + 1)) -
                (at(x - 1, y - 1) + (2 * at(x, y - 1)) + at(x + 1, y - 1));
            let nx = -gx * strength;
            let ny = gy * strength;
            let nz = 1;
            const len = Math.sqrt((nx * nx) + (ny * ny) + 1);
            nx /= len;
            ny /= len;
            nz /= len;
            const o = ((y * w) + x) * 4;
            out[o] = Math.round((nx * 0.5 + 0.5) * 255);
            out[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
            out[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
            out[o + 3] = 255;
        }
    }
    return out;
};

/**
 * 从造型本身推一张法线贴图：轮廓往里鼓成圆边，再叠上造型自己的明暗细节。
 * @param {ImageData} image 造型的像素
 * @param {{bevel?: number, detail?: number, strength?: number}} [opts] 圆边宽（像素）、细节强度、坡度
 * @returns {Uint8ClampedArray} RGBA
 */
export const normalsFromImage = (image, opts = {}) => {
    const {width: w, height: h, data} = image;
    const bevel = Math.max(1, Math.round(opts.bevel ?? Math.max(w, h) / 40));
    const detail = opts.detail ?? 0.35;
    const alpha = new Float32Array(w * h);
    const lum = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
        const a = data[(i * 4) + 3] / 255;
        alpha[i] = a;
        lum[i] = a > 0 ? ((0.2126 * data[i * 4]) + (0.7152 * data[(i * 4) + 1]) + (0.0722 * data[(i * 4) + 2])) / 255 : 0;
    }
    // 三遍盒式模糊近似一条圆滑的边：离轮廓越远越高，到 bevel 那么远就平了
    const dome = blur(blur(blur(alpha.slice(), w, h, Math.ceil(bevel / 2)), w, h, Math.ceil(bevel / 2)), w, h, Math.ceil(bevel / 2));
    const soft = blur(lum.slice(), w, h, 1);
    const height = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
        height[i] = (Math.min(1, dome[i] * 1.6) * alpha[i]) + (soft[i] * detail * alpha[i]);
    }
    return heightToNormals(height, w, h, opts.strength ?? Math.max(1.5, bevel / 3));
};

/** 像素 → data URL（WebP；不支持时浏览器会给 PNG）。 */
export const encodeMap = (rgba, w, h) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const c2d = canvas.getContext('2d');
    c2d.putImageData(new ImageData(rgba, w, h), 0, 0);
    const webp = canvas.toDataURL('image/webp', 0.92);
    return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png');
};

/** 一张图（Image / ImageBitmap）画成像素，边长不超过 max。 */
export const imagePixels = (img, max = MAX_SIDE, scale = 1) => {
    const size = fitSize((img.naturalWidth || img.width) * scale, (img.naturalHeight || img.height) * scale, max);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const c2d = canvas.getContext('2d', {willReadFrequently: true});
    c2d.drawImage(img, 0, 0, size.width, size.height);
    return c2d.getImageData(0, 0, size.width, size.height);
};

/** data URL / blob URL → Image（等它解码完）。 */
export const loadImage = url => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片读不出来'));
    img.src = url;
});

/**
 * 存档里的法线贴图 → 交给渲染器的位图。不预乘、不做色彩转换：法线是数据不是颜色。
 * 同一张图只解一次。
 */
const decoded = new Map();
export const decodeMap = url => {
    let job = decoded.get(url);
    if (!job) {
        job = fetch(url)
            .then(r => r.blob())
            .then(blob => createImageBitmap(blob, {premultiplyAlpha: 'none', colorSpaceConversion: 'none'}));
        decoded.set(url, job);
        job.catch(() => decoded.delete(url));
        // 只留最近用过的一批，不然换来换去的大图会一直占着内存
        if (decoded.size > 256) {
            decoded.delete(decoded.keys().next().value);
        }
    }
    return job;
};
