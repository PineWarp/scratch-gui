// One shared, deterministic atlas, generated only when a fire effect is used.
// Both GPU and compatibility rendering sample these same small tiles.
const FIRE_FRAMES = 32;
const FIRE_COLUMNS = 8;
const FIRE_ROWS = 4;
export const builtinFire = appearance => appearance.primitive === 'flame' && !appearance.source &&
    !appearance.videoTargetId && !appearance.videoTargetName;
export const fireAppearance = appearance => builtinFire(appearance) ? {...appearance, columns: FIRE_COLUMNS, rows: FIRE_ROWS} : appearance;
const clamp = x => Math.max(0, Math.min(1, x));
const smooth = (a, b, x) => {const t = clamp((x - a) / (b - a));return t * t * (3 - 2 * t);};
const hash = (x, y) => {const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;return n - Math.floor(n);};
const noise = (x, y) => {
    const ix = Math.floor(x), iy = Math.floor(y), u = smooth(0, 1, x - ix), v = smooth(0, 1, y - iy);
    return (hash(ix, iy) * (1 - u) + hash(ix + 1, iy) * u) * (1 - v) +
        (hash(ix, iy + 1) * (1 - u) + hash(ix + 1, iy + 1) * u) * v;
};
const fbm = (x, y) => .57 * noise(x, y) + .28 * noise(x * 2.07 + 13, y * 2.07) + .15 * noise(x * 4.13, y * 4.13 + 7);
let atlasURL;
export function fireAtlasURL() {
    if (atlasURL) return atlasURL;
    /*
     * 每帧 128 像素见方（以前 64）：火苗粒子在大舞台上有两三百像素高，64 的图放大四倍，边是糊的。
     * 边缘也不再是高斯渐变：用带噪声的阈值切出一条硬边，火舌尖端按噪声断开，放大了也有形状。
     * 只在第一次用到火时生成一次（1024×512），大约几十毫秒。
     */
    const tile = 128, canvas = document.createElement('canvas');canvas.width = tile * FIRE_COLUMNS;canvas.height = tile * FIRE_ROWS;
    const ctx = canvas.getContext('2d'), pixels = ctx.createImageData(canvas.width, canvas.height);
    for (let frame = 0; frame < FIRE_FRAMES; frame++) {
        const phase = frame / FIRE_FRAMES * Math.PI * 2;
        const sx = Math.cos(phase) * .7, sy = Math.sin(phase) * .7;
        for (let py = 0; py < tile; py++) for (let px = 0; px < tile; px++) {
            // v：0 在上（火舌尖），1 在下（火根）
            const x = (px + .5) / tile * 2 - 1, v = (py + .5) / tile, y = v * 2 - 1;
            const n = fbm(x * 3.5 + sx, y * 4 + sy);
            const fine = noise(x * 11 + sx * 3, y * 13 - phase * 1.5);
            const center = .19 * Math.sin(phase + v * 6) * (1 - v) + .11 * (n - .5);
            const width = (.03 + .47 * Math.pow(v, .7)) * (.85 + .3 * n);
            const d = Math.abs(x - center) / width;
            const edge = 1 - smooth(.6, .9, d + (fine - .5) * .3);
            const tip = smooth(.02, .15 + (n - .5) * .14, v);
            const base = 1 - smooth(.68, .98, v);
            const alpha = edge * tip * base * (.7 + .3 * fine);
            const at = (((Math.floor(frame / FIRE_COLUMNS) * tile + py) * canvas.width) + frame % FIRE_COLUMNS * tile + px) * 4;
            pixels.data[at] = pixels.data[at + 1] = pixels.data[at + 2] = 255;pixels.data[at + 3] = Math.round(clamp(alpha) * 255);
        }
    }
    ctx.putImageData(pixels, 0, 0);atlasURL = canvas.toDataURL('image/png');return atlasURL;
}
