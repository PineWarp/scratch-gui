/**
 * 积木里的颜色参数：四个扩展认同一套写法。
 *
 * 和 Scratch 自己的 `Cast.toRgbColorObject` 一个规矩：`#` 开头的是十六进制（`#rrggbb`、`#rgb`），
 * 否则当成颜色数（`0xRRGGBB` 那个整数，变量里存成字符串的也认）。认不出回 null，那一块就不做事——
 * 不拿一个默认色糊弄过去。
 */

/**
 * @param {*} value 色块给的 `#rrggbb`，或者手打的、变量里的
 * @returns {?string} `#rrggbb`（小写）；认不出是 null
 */
export const parseColor = value => {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return `#${(Math.round(value) & 0xffffff).toString(16).padStart(6, '0')}`;
    }
    const text = String(value ?? '').trim();
    let m = /^#?([0-9a-f]{6})$/i.exec(text);
    if (m && (text.startsWith('#') || /[a-f]/i.test(m[1]))) {
        return `#${m[1].toLowerCase()}`;
    }
    m = /^#([0-9a-f]{3})$/i.exec(text);
    if (m) {
        return `#${m[1].split('').map(c => c + c).join('').toLowerCase()}`;
    }
    // 存成字符串的颜色数（六位全是数字的也按数算，和 Scratch 一致）
    if (/^\d+$/.test(text)) {
        return `#${(Number(text) & 0xffffff).toString(16).padStart(6, '0')}`;
    }
    return null;
};

/** `#rrggbb` → [r, g, b]，每个 0–1。认不出回白色。 */
export const hexToRgb = hex => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) {
        return [1, 1, 1];
    }
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

/** [r, g, b]（0–1）→ `#rrggbb`。 */
export const rgbToHex = rgb =>
    `#${rgb.map(v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('')}`;
