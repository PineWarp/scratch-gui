/**
 * Custom theme management for BugIDE
 * Handles creation, storage, and management of user-defined themes including custom gradients and accents
 */

import defaultsDeep from 'lodash.defaultsdeep';
import * as blocksThree from './blocks/three.js';
import * as blocksHighContrast from './blocks/high-contrast.js';
import * as blocksDark from './blocks/dark.js';
import {Theme, GUI_MAP} from './index.js';
import {getItem as getStorageItem} from '../utils/safe-storage.js';
import {mergeStoredAppearance} from './appearance.js';

const CUSTOM_THEMES_STORAGE_KEY = 'tw:custom-themes';
const MAX_CUSTOM_THEMES = 50; // Reasonable limit to prevent storage issues

// `createGradientAccent` 给每个 stop 加的不透明度。旧版导出会把它误读成位置，
// 认出这个指纹才能安全地修复被写坏的主题（不去动用户真的把 stop 堆在一起的情况）。
const LEGACY_FLAT_POSITION = 80;

// `to <side>` → 角度。CSS 里 0deg 指向上方，`to right` 等价 90deg。
const SIDE_DIRECTIONS = {
    'top': 0,
    'top right': 45,
    'right': 90,
    'bottom right': 135,
    'bottom': 180,
    'bottom left': 225,
    'left': 270,
    'top left': 315
};

// 极简具名色表：只覆盖 CSS 基础色，够接住第三方主题里的 "red" / "navy"；
// 表里没有的颜色 parseColor 返回 null（不猜，也不伪造 hex）。
const NAMED_COLORS = {
    black: '#000000',
    silver: '#c0c0c0',
    gray: '#808080',
    white: '#ffffff',
    maroon: '#800000',
    red: '#ff0000',
    purple: '#800080',
    fuchsia: '#ff00ff',
    green: '#008000',
    lime: '#00ff00',
    olive: '#808000',
    yellow: '#ffff00',
    navy: '#000080',
    blue: '#0000ff',
    teal: '#008080',
    aqua: '#00ffff',
    orange: '#ffa500',
    rebeccapurple: '#663399'
};

/**
 * Utility functions for custom gradients and accent creation
 */
class GradientUtils {
    /**
     * Create a linear gradient CSS string from color stops
     * @param {Array} colorStops - Array of {color: string, position: number} objects
     * @param {number} direction - Gradient direction in degrees (default: 90 for horizontal)
     * @returns {string} CSS linear-gradient string
     */
    static createLinearGradient (colorStops, direction = 90) {
        if (!Array.isArray(colorStops) || colorStops.length < 2) {
            throw new Error('At least 2 color stops are required');
        }

        const sortedStops = colorStops
            .slice()
            .sort((a, b) => a.position - b.position)
            .map(stop => `${stop.color} ${stop.position}%`);

        return `linear-gradient(${direction}deg, ${sortedStops.join(', ')})`;
    }

    /**
     * Split a CSS value on top-level commas.
     * Commas inside `rgb()`, `color-mix()`, `oklab()` … belong to the color,
     * not to the stop separator, so a plain `split(',')` corrupts every stop.
     * @param {string} text CSS fragment
     * @returns {string[]} non-empty trimmed parts
     */
    static splitTopLevel (text) {
        const parts = [];
        let depth = 0;
        let start = 0;
        for (let i = 0; i < text.length; i++) {
            const ch = text.charAt(i);
            if (ch === '(') depth++;
            else if (ch === ')') depth = Math.max(0, depth - 1);
            else if (ch === ',' && depth === 0) {
                parts.push(text.slice(start, i));
                start = i + 1;
            }
        }
        parts.push(text.slice(start));
        return parts.map(part => part.trim()).filter(Boolean);
    }

    /**
     * Read one color token off the front of a gradient stop, leaving the
     * position part behind. Function colors are consumed with balanced parens,
     * so `color-mix(in srgb, #ff6b6b 80%, transparent) 40%` becomes
     * token="color-mix(...)" rest=" 40%".
     * @param {string} text gradient stop
     * @returns {{token: string, rest: string}} color token and remainder
     */
    static readColorToken (text) {
        const source = String(text || '').trim();
        let i = 0;
        while (i < source.length) {
            const ch = source.charAt(i);
            if (ch === '(') {
                let depth = 0;
                let closed = -1;
                for (let j = i; j < source.length; j++) {
                    const inner = source.charAt(j);
                    if (inner === '(') depth++;
                    else if (inner === ')') {
                        depth--;
                        if (depth === 0) {
                            closed = j + 1;
                            break;
                        }
                    }
                }
                if (closed === -1) return {token: source, rest: ''};
                i = closed;
                continue;
            }
            if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '/') break;
            i++;
        }
        return {token: source.slice(0, i), rest: source.slice(i)};
    }

    /**
     * Parse a CSS color expression into a 6-digit hex color.
     * Understands everything this app writes itself (hex, rgb/rgba, hsl/hsla,
     * oklab, `color-mix(…, transparent)`) and returns null instead of guessing.
     * @param {string} value arbitrary CSS color
     * @returns {string|null} `#rrggbb`, or null when not understood
     */
    static parseColor (value) {
        if (typeof value !== 'string') return null;
        const text = value.trim();
        if (!text) return null;

        const hexMatch = text.match(/^#([0-9a-f]{3,8})$/i);
        if (hexMatch) {
            let digits = hexMatch[1];
            if (digits.length === 3 || digits.length === 4) {
                digits = digits.split('')
                    .map(char => char + char)
                    .join('');
            }
            if (digits.length === 8) digits = digits.slice(0, 6); // drop alpha
            return digits.length === 6 ? `#${digits.toLowerCase()}` : null;
        }

        const named = NAMED_COLORS[text.toLowerCase()];
        if (named) return named;

        const rgbMatch = text.match(/^rgba?\(([^)]*)\)$/i);
        if (rgbMatch) {
            const channels = rgbMatch[1].split(/[\s,/]+/)
                .filter(Boolean)
                .slice(0, 3);
            if (channels.length < 3) return null;
            const values = channels.map((channel, index) => {
                const number = parseFloat(channel);
                if (!Number.isFinite(number)) return null;
                // 只有 rgb 通道允许百分比写法；alpha 不会出现在这里
                if (channel.endsWith('%') && index < 3) return Math.round((number * 255) / 100);
                return Math.round(number);
            });
            if (values.some(number => number === null)) return null;
            return `#${values
                .map(number => Math.max(0, Math.min(255, number))
                    .toString(16)
                    .padStart(2, '0'))
                .join('')}`;
        }

        if (/^color-mix\(/i.test(text)) {
            const open = text.indexOf('(');
            const close = text.lastIndexOf(')');
            if (open === -1 || close <= open) return null;
            const parts = this.splitTopLevel(text.slice(open + 1, close));
            for (const part of parts) {
                if (/^in[\s(]/i.test(part)) continue;
                const {token} = this.readColorToken(part);
                if (!token || /^(transparent|currentcolor|none|inherit)$/i.test(token)) continue;
                const parsed = this.parseColor(token);
                if (parsed) return parsed;
            }
            return null;
        }

        const oklabMatch = text.match(/^oklab\(\s*([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)/i);
        if (oklabMatch) {
            const {r, g, b} = this.oklabToRgb(
                parseFloat(oklabMatch[1]),
                parseFloat(oklabMatch[2]),
                parseFloat(oklabMatch[3])
            );
            return `#${[r, g, b].map(channel => channel.toString(16)
                .padStart(2, '0'))
                .join('')}`;
        }

        const hslMatch = text.match(
            /^hsla?\(\s*([+-]?[\d.]+)(?:deg)?[\s,]+([+-]?[\d.]+)%?[\s,]+([+-]?[\d.]+)%?/i
        );
        if (hslMatch) {
            return this.hslToHex(
                parseFloat(hslMatch[1]),
                parseFloat(hslMatch[2]),
                parseFloat(hslMatch[3])
            );
        }

        return null;
    }

    /**
     * Normalize gradient data into the canonical shape used by export /
     * `CustomTheme.import` / the editor: 6-digit hex colors, positions in
     * 0–100, direction as a number in 0–359.
     * @param {object} data `{colors: [{color, position}], direction, primaryColor}`
     * @param {object} [options] options
     * @param {boolean} [options.repairFlatStops] spread stops that all ended up on
     *   the same position (repairs themes damaged by the old color-mix parsing bug)
     * @returns {object|null} normalized data, or null if fewer than 2 usable stops
     */
    static normalizeGradient (data, options = {}) {
        if (!data || !Array.isArray(data.colors)) return null;

        const colors = [];
        data.colors.forEach(stop => {
            if (!stop || typeof stop !== 'object') return;
            const color = this.parseColor(stop.color);
            const position = Number(stop.position);
            if (!color || !Number.isFinite(position)) return;
            colors.push({color, position: Math.max(0, Math.min(100, position))});
        });
        if (colors.length < 2) return null;

        // 旧版导出会把每个 stop 的位置读成 color-mix 里的不透明度（全变成 80%），
        // 整条渐变退化成一条硬边。真实位置已经丢了，只能按原始顺序均匀铺开，
        // 至少形状还接近用户原本设计的渐变。
        if (options.repairFlatStops && colors.length >= 3 &&
            colors.every(stop => stop.position === LEGACY_FLAT_POSITION)) {
            const last = colors.length - 1;
            colors.forEach((stop, index) => {
                stop.position = (index / last) * 100;
            });
        }

        colors.sort((a, b) => a.position - b.position);

        const directionValue = Number(data.direction);
        const direction = Number.isFinite(directionValue) ?
            ((Math.round(directionValue) % 360) + 360) % 360 : 90;

        const normalized = {colors, direction};
        const primaryColor = this.parseColor(data.primaryColor);
        if (primaryColor) normalized.primaryColor = primaryColor;
        return normalized;
    }

    /**
     * Parse a `linear-gradient()` value back into gradient data.
     * Used only for themes saved before the source stops were kept on the
     * accent object (or imported from other apps).
     * @param {string} value CSS linear-gradient value
     * @returns {object|null} normalized gradient data
     */
    static parseLinearGradient (value) {
        if (typeof value !== 'string') return null;
        const match = value.match(/linear-gradient\(([\s\S]*)\)\s*$/i);
        if (!match) return null;

        const parts = this.splitTopLevel(match[1]);
        if (parts.length < 3) return null; // direction (optional) + at least 2 stops

        let direction = 90;
        let stopParts = parts;

        const first = parts[0];
        const angleMatch = first.match(/^([+-]?[\d.]+)deg$/i);
        const turnMatch = first.match(/^([+-]?[\d.]+)turn$/i);
        const sideMatch = first.match(/^to\s+(.+)$/i);
        if (angleMatch) {
            direction = parseFloat(angleMatch[1]);
            stopParts = parts.slice(1);
        } else if (turnMatch) {
            direction = parseFloat(turnMatch[1]) * 360;
            stopParts = parts.slice(1);
        } else if (sideMatch) {
            const side = SIDE_DIRECTIONS[sideMatch[1].trim().toLowerCase()];
            direction = typeof side === 'number' ? side : 90;
            stopParts = parts.slice(1);
        }

        const colors = [];
        stopParts.forEach(part => {
            const {token, rest} = this.readColorToken(part);
            const color = this.parseColor(token);
            if (!color) return;
            const positionMatch = rest.match(/([\d.]+)(%|px)/i);
            colors.push({
                color,
                position: positionMatch && positionMatch[2] === '%' ?
                    parseFloat(positionMatch[1]) : null
            });
        });
        if (colors.length < 2) return null;

        if (colors.every(stop => stop.position === null)) {
            // 和 CSS 一样：都没写位置就均匀铺开
            const last = colors.length - 1;
            colors.forEach((stop, index) => {
                stop.position = (index / last) * 100;
            });
        } else {
            // 缺位置的 stop 在左右最近的已知位置之间线性插值
            const lastIndex = colors.length - 1;
            colors.forEach((stop, index) => {
                if (stop.position !== null) return;
                let before = index - 1;
                while (before >= 0 && colors[before].position === null) before--;
                let after = index + 1;
                while (after <= lastIndex && colors[after].position === null) after++;
                if (before < 0) {
                    stop.position = 0;
                    return;
                }
                if (after > lastIndex) {
                    stop.position = 100;
                    return;
                }
                const startValue = colors[before].position;
                const endValue = colors[after].position;
                stop.position = startValue + ((endValue - startValue) * ((index - before) / (after - before)));
            });
        }

        return this.normalizeGradient({colors, direction}, {repairFlatStops: true});
    }

    /**
     * Convert a color to an RGBA-ish value with the given opacity.
     *
     * ⚠ 不要再用"substr 抠 6 位 hex"的老写法：调用方传进来的 primaryColor 文档写着
     *   "hex, rgb, hsl, etc."，只要它不是 6 位 hex（#abc / #rrggbbaa / rgb() / hsl()），
     *   老写法会算出 rgba(107, 9, NaN, 0.35) 这种非法值。而它生成的是
     *   --looks-transparent / --looks-light-transparent 等 CSS 变量 ——
     *   变量一旦非法，所有 var(--looks-transparent) 的地方（侧栏选中底框、
     *   精灵选中光晕、find-bar 聚焦环……）都会静默变透明，表现为"状态色消失"。
     * 用 color-mix 让浏览器解析颜色，任何合法颜色表达式都成立；
     * 对 6 位 hex 来说结果与 rgba(r,g,b,a) 完全等价，不会改变既有观感。
     * @param {string} color - 任意合法 CSS 颜色（hex / rgb() / hsl() / 具名色）
     * @param {number} opacity - Opacity value (0-1)
     * @returns {string} color-mix 表达式
     */
    static hexToRgba (color, opacity = 1) {
        return `color-mix(in srgb, ${color} ${Math.round(opacity * 100)}%, transparent)`;
    }

    /**
     * Convert hex to HSL
     * @param {string} hex - Hex color string
     * @returns {object} HSL object {h, s, l}
     */
    static hexToHsl (hex) {
        // 只对能解析的颜色做换算；解析不了就返回中性灰，否则会算出
        // "#NaNNaNNaN" 这种非法值，把依赖它的 CSS 变量整体搞坏。
        const normalized = this.parseColor(hex);
        if (!normalized) return {h: 0, s: 0, l: 50};

        const r = parseInt(normalized.slice(1, 3), 16) / 255;
        const g = parseInt(normalized.slice(3, 5), 16) / 255;
        const b = parseInt(normalized.slice(5, 7), 16) / 255;

        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        let h; let s; const l = (max + min) / 2;

        if (max === min) {
            h = s = 0; // achromatic
        } else {
            const d = max - min;
            s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
            switch (max) {
            case r: h = ((g - b) / d) + (g < b ? 6 : 0); break;
            case g: h = ((b - r) / d) + 2; break;
            case b: h = ((r - g) / d) + 4; break;
            }
            h /= 6;
        }

        return {
            h: Math.round(h * 360),
            s: Math.round(s * 100),
            l: Math.round(l * 100)
        };
    }

    /**
     * Convert HSL to hex
     * @param {number} h - Hue (0-360)
     * @param {number} s - Saturation (0-100)
     * @param {number} l - Lightness (0-100)
     * @returns {string} Hex color string
     */
    static hslToHex (h, s, l) {
        h /= 360;
        s /= 100;
        l /= 100;

        const hue2rgb = (p, q, t) => {
            if (t < 0) t += 1;
            if (t > 1) t -= 1;
            if (t < 1 / 6) return p + (((q - p) * 6) * t);
            if (t < 1 / 2) return q;
            if (t < 2 / 3) return p + (((q - p) * ((2 / 3) - t)) * 6);
            return p;
        };

        let r; let g; let b;
        if (s === 0) {
            r = g = b = l; // achromatic
        } else {
            const q = l < 0.5 ? l * (1 + s) : l + s - (l * s);
            const p = (2 * l) - q;
            r = hue2rgb(p, q, h + (1 / 3));
            g = hue2rgb(p, q, h);
            b = hue2rgb(p, q, h - (1 / 3));
        }

        const toHex = c => {
            const hex = Math.round(c * 255).toString(16);
            return hex.length === 1 ? `0${hex}` : hex;
        };

        return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    }

    /**
     * Lighten a color by percentage
     * @param {string} hex - Hex color string
     * @param {number} percent - Percentage to lighten (0-100)
     * @returns {string} Lightened hex color
     */
    static lightenColor (hex, percent) {
        const hsl = this.hexToHsl(hex);
        hsl.l = Math.min(100, hsl.l + percent);
        return this.hslToHex(hsl.h, hsl.s, hsl.l);
    }

    /**
     * Darken a color by percentage
     * @param {string} hex - Hex color string
     * @param {number} percent - Percentage to darken (0-100)
     * @returns {string} Darkened hex color
     */
    static darkenColor (hex, percent) {
        const hsl = this.hexToHsl(hex);
        hsl.l = Math.max(0, hsl.l - percent);
        return this.hslToHex(hsl.h, hsl.s, hsl.l);
    }

    /**
     * Convert OKLab to sRGB (0–255)
     * Based on Björn Ottosson's reference implementation
     * @param {number} L OKLab L component
     * @param {number} a OKLab a component
     * @param {number} b OKLab b component
     * @returns {object} An object of {r, g, b}
     */
    static oklabToRgb (L, a, b) {
        // OKLab → LMS
        const l_ = L + (0.3963377774 * a) + (0.2158037573 * b);
        const m_ = L - (0.1055613458 * a) - (0.0638541728 * b);
        const s_ = L - (0.0894841775 * a) - (1.2914855480 * b);

        const l = l_ * l_ * l_;
        const m = m_ * m_ * m_;
        const s = s_ * s_ * s_;

        // LMS → linear sRGB
        let r = (4.0767416621 * l) - (3.3077115913 * m) + (0.2309699292 * s);
        let g = (-1.2684380046 * l) + (2.6097574011 * m) - (0.3413193965 * s);
        let b2 = (-0.0041960863 * l) - (0.7034186147 * m) + (1.7076147010 * s);

        // linear → gamma
        const compand = x =>
            (x <= 0.0031308 ?
                12.92 * x :
                (1.055 * Math.pow(x, 1 / 2.4)) - 0.055);

        r = compand(r);
        g = compand(g);
        b2 = compand(b2);

        const clamp = v => Math.min(255, Math.max(0, Math.round(v * 255)));

        return {
            r: clamp(r),
            g: clamp(g),
            b: clamp(b2)
        };
    }

    /**
     * Generate color variations for an accent theme
     * @param {string} baseColor - Base hex color
     * @returns {object} Color variations
     */
    static generateColorVariations (baseColor) {
        return {
            primary: baseColor,
            light: this.lightenColor(baseColor, 15),
            lighter: this.lightenColor(baseColor, 30),
            dark: this.darkenColor(baseColor, 15),
            darker: this.darkenColor(baseColor, 30),
            transparent: this.hexToRgba(baseColor, 0.35),
            lightTransparent: this.hexToRgba(baseColor, 0.15),
            mediumTransparent: this.hexToRgba(baseColor, 0.75)
        };
    }

    /**
     * Generate accent theme colors from a primary color
     * @param {string} primaryColor - Primary color (hex, rgb, hsl, etc.)
     * @param {object} options - Options for color generation
     * @returns {object} Generated accent colors
     */
    static generateAccentColors (primaryColor) {
        const variations = this.generateColorVariations(primaryColor);

        return {
            'motion-primary': variations.primary,
            'motion-primary-transparent': variations.mediumTransparent,
            'motion-tertiary': variations.dark,

            'looks-secondary': variations.primary,
            'looks-tertiary': variations.dark,
            'looks-transparent': variations.transparent,
            'looks-light-transparent': variations.lightTransparent,
            'looks-secondary-dark': variations.dark,

            'extensions-primary': variations.light,
            'extensions-tertiary': variations.lighter,
            'extensions-transparent': variations.transparent,
            'extensions-light': variations.lighter,

            'drop-highlight': variations.light
        };
    }

    /**
     * Create a custom gradient accent theme
     * @param {Array} colorStops - Gradient color stops
     * @param {string} primaryColor - Primary accent color
     * @param {object} options - Additional options
     * @returns {object} Custom accent theme object
     */
    static createGradientAccent (colorStops, primaryColor, options = {}) {
        const gradient = this.normalizeGradient({
            colors: colorStops,
            direction: options.direction
        });
        if (!gradient) {
            throw new Error('At least 2 valid color stops are required');
        }

        const baseColors = this.generateAccentColors(primaryColor, options);

        // Create a version with reduced opacity for menu bar background
        const gradientStopsWithOpacity = gradient.colors.map(stop => ({
            color: this.hexToRgba(stop.color, 0.8),
            position: stop.position
        }));
        const gradientWithOpacity = this.createLinearGradient(gradientStopsWithOpacity, gradient.direction);

        const accent = {
            guiColors: {
                ...baseColors,
                'menu-bar-background-image': gradientWithOpacity
            },
            blockColors: {
                checkboxActiveBackground: primaryColor,
                checkboxActiveBorder: this.darkenColor(primaryColor, 10)
            }
        };

        // 把生成这条渐变的原始 stop 挂在 accent 上。
        // 以前导出主题时要回头解析 CSS 字符串，而字符串里的
        // color-mix(in srgb, #ff6b6b 80%, transparent) 会被正则读成
        // "颜色 #ff6b6b，位置 80%" —— 所有 stop 全挤到 80%，刷新后渐变变成硬边。
        // 有了源数据就不需要再解析 CSS（不可枚举，不会被 JSON.stringify 带出去）。
        Object.defineProperty(accent, 'sourceGradient', {
            value: {
                colors: gradient.colors.map(stop => ({...stop})),
                direction: gradient.direction,
                primaryColor: this.parseColor(primaryColor) || gradient.colors[0].color
            },
            enumerable: false
        });

        return accent;
    }

    /**
     * Generate complementary colors for color harmonies
     * @param {string} baseColor - Base hex color
     * @returns {object} Complementary color schemes
     */
    static generateColorHarmonies (baseColor) {
        const hsl = this.hexToHsl(baseColor);

        const complementary = this.hslToHex((hsl.h + 180) % 360, hsl.s, hsl.l);
        const triadic1 = this.hslToHex((hsl.h + 120) % 360, hsl.s, hsl.l);
        const triadic2 = this.hslToHex((hsl.h + 240) % 360, hsl.s, hsl.l);
        const analogous1 = this.hslToHex((hsl.h + 30) % 360, hsl.s, hsl.l);
        const analogous2 = this.hslToHex((hsl.h - 30 + 360) % 360, hsl.s, hsl.l);

        return {
            complementary: [baseColor, complementary],
            triadic: [baseColor, triadic1, triadic2],
            analogous: [baseColor, analogous1, analogous2],
            monochromatic: [
                baseColor,
                this.lightenColor(baseColor, 20),
                this.darkenColor(baseColor, 20)
            ]
        };
    }

    /**
     * Generate gradient presets
     * @returns {Array} Array of gradient presets
     */
    static getGradientPresets () {
        return [
            {
                name: 'Sunset',
                colors: ['#ff6b6b', '#feca57', '#ff9ff3'],
                direction: 90
            },
            {
                name: 'Ocean',
                colors: ['#667eea', '#764ba2', '#6dd5ed'],
                direction: 45
            },
            {
                name: 'Forest',
                colors: ['#134e5e', '#71b280', '#a8e6cf'],
                direction: 135
            },
            {
                name: 'Purple Rain',
                colors: ['#667eea', '#764ba2', '#f093fb'],
                direction: 90
            },
            {
                name: 'Fire',
                colors: ['#ff416c', '#ff4b2b', '#ffb347'],
                direction: 45
            },
            {
                name: 'Aurora',
                colors: ['#00c9ff', '#92fe9d', '#a8e6cf'],
                direction: 90
            },
            {
                name: 'Space',
                colors: ['#2c3e50', '#4ca1af', '#c0392b'],
                direction: 180
            },
            {
                name: 'Cherry',
                colors: ['#eb3349', '#f45c43', '#ff8a80'],
                direction: 90
            }
        ];
    }

    /**
     * Create gradient from preset
     * @param {string} presetName - Name of the preset
     * @param {string} primaryColor - Primary color override (optional)
     * @returns {object} Gradient accent theme
     */
    static createPresetGradient (presetName, primaryColor = null) {
        const preset = this.getGradientPresets().find(p => p.name === presetName);
        if (!preset) {
            throw new Error(`Gradient preset "${presetName}" not found`);
        }

        const colorStops = preset.colors.map((color, index) => ({
            color: color,
            position: (index / (preset.colors.length - 1)) * 100
        }));

        const primary = primaryColor || preset.colors[0];

        return this.createGradientAccent(colorStops, primary, {
            direction: preset.direction
        });
    }
}

/**
 * CustomTheme class extends Theme with additional metadata
 */
class CustomTheme extends Theme {
    constructor (
        name, description, accent, gui, blocks, menuBarAlign, wallpaper, fonts, author = 'User',
        appearance = {}
    ) {
        // If accent is an object (custom gradient),
        // pass a default string to parent and store the custom accent separately
        const accentKey = typeof accent === 'object' ? 'red' : accent; // Default to 'red' as fallback
        super(accentKey, gui, blocks, menuBarAlign, wallpaper, fonts, null, appearance);

        /** @readonly */
        this.name = name;
        /** @readonly */
        this.description = description;
        /** @readonly */
        this.author = author;
        /** @readonly */
        this.createdAt = new Date().toISOString();
        /** @readonly */
        this.uuid = this.generateUUID();

        // Raw gradient data ({colors, direction}) becomes a full accent, same as import()
        const isGradientData = Boolean(accent) && typeof accent === 'object' && Array.isArray(accent.colors);
        let resolved = accent;
        if (isGradientData) {
            resolved = GradientUtils.createGradientAccent(
                accent.colors,
                accent.primaryColor || (accent.colors[0] && accent.colors[0].color) || '#ff6b6b',
                {direction: accent.direction}
            );
        }
        this.customAccent = resolved && typeof resolved === 'object' && resolved.guiColors ? resolved : null;

        // Store the original accent data — always as gradient data when we know it,
        // so export/import never has to reverse-engineer a CSS gradient string.
        if (isGradientData) {
            this.originalAccent = GradientUtils.normalizeGradient(accent, {repairFlatStops: true}) || accent;
        } else if (this.customAccent && this.customAccent.sourceGradient) {
            this.originalAccent =
                GradientUtils.normalizeGradient(this.customAccent.sourceGradient) || accent;
        } else {
            this.originalAccent = accent;
        }
    }

    generateUUID () {
        return `custom-theme-${Date.now()}-${Math.random().toString(36)
            .substr(2, 9)}`;
    }

    /**
     * Override getGuiColors to handle custom accent objects
     * @returns {object} GUI colors
     */
    getGuiColors () {
        if (this.customAccent) {
            // Get the base GUI colors directly without importing from index.js
            let baseGuiColors = {};

            try {
                baseGuiColors = GUI_MAP[this.gui].guiColors || {};
            } catch (e) {
                console.warn('Failed to load GUI theme modules:', e);
                // Fallback to basic colors if import fails
                baseGuiColors = {
                    'color-scheme': 'light',
                    'ui-primary': '#E5F0FF',
                    'text-primary': '#575E75'
                };
            }

            // For custom accents, use the custom accent object directly
            const mergedColors = defaultsDeep(
                {},
                this.customAccent.guiColors || {},
                baseGuiColors
            );

            return mergedColors;
        }

        // For standard accents, use the parent implementation
        return super.getGuiColors();
    }

    _getOptions () {
        return {
            ...super._getOptions(),
            accent: this.originalAccent || this.accent
        };
    }

    _create (options) {
        const theme = new CustomTheme(
            options.name,
            this.description,
            options.accent,
            options.gui,
            options.blocks,
            options.menuBarAlign,
            options.wallpaper,
            options.fonts,
            this.author,
            options.appearance
        );
        theme.createdAt = this.createdAt;
        return theme;
    }

    /**
     * Override getBlockColors to handle custom accent objects
     * @returns {object} Block colors
     */
    getBlockColors () {
        if (this.customAccent) {
            // Get base block colors directly without importing from index.js
            let baseGuiColors = {};
            let baseBlockColors = {};

            try {
                // Import block theme modules directly
                if (this.blocks === 'high-contrast') {
                    baseBlockColors = blocksHighContrast.blockColors || {};
                } else if (this.blocks === 'dark') {
                    baseBlockColors = blocksDark.blockColors || {};
                } else {
                    baseBlockColors = blocksThree.blockColors || {};
                }
 
                baseGuiColors = GUI_MAP[this.gui].blockColors || {};
            } catch (e) {
                console.warn('Failed to load block theme modules:', e);
                // Fallback to basic block colors if import fails
                baseBlockColors = {
                    motion: {primary: '#4C97FF', secondary: '#4280D7', tertiary: '#3373CC'},
                    looks: {primary: '#9966FF', secondary: '#855CD6', tertiary: '#774DCB'}
                };
            }

            // For custom accents, use the custom accent object directly
            const mergedColors = defaultsDeep(
                {},
                this.customAccent.blockColors || {},
                baseGuiColors,
                baseBlockColors
            );

            return mergedColors;
        }

        // For standard accents, use the parent implementation
        return super.getBlockColors();
    }

    /**
     * Export theme to JSON format
     * @returns {object} Theme data
     */
    export () {
        const accentExport = this._exportGradient();

        const menuBarForeground = this.customAccent && this.customAccent.guiColors &&
            this.customAccent.guiColors['menu-bar-foreground'];

        return {
            uuid: this.uuid,
            createdAt: this.createdAt,
            name: this.name,
            description: this.description,
            author: this.author,
            accent: accentExport || (typeof this.originalAccent === 'string' ? this.originalAccent : null),
            menuBarForeground: menuBarForeground || null,
            gui: this.gui,
            blocks: this.blocks,
            menuBarAlign: this.menuBarAlign,
            appearance: this.appearance,
            wallpaper: this.wallpaper || {url: '', opacity: 0.3, darkness: 0, gridVisible: true, history: []},
            fonts: this.fonts || {system: [], google: [], history: []}
        };
    }

    /**
     * Convert OKLab to sRGB (0–255)
     * @param {number} L OKLab L component
     * @param {number} a OKLab a component
     * @param {number} b OKLab b component
     * @returns {object} An object of {r, g, b}
     */
    oklabToRgb (L, a, b) {
        return GradientUtils.oklabToRgb(L, a, b);
    }

    /**
     * Export gradient accent to format
     * @returns {object} Gradient format
     */
    _exportGradient () {
        // Preferred path: the accent carries the stops it was generated from,
        // so the round trip is lossless and no CSS parsing is involved.
        const original = this.originalAccent;
        if (original && typeof original === 'object' && Array.isArray(original.colors)) {
            const normalized = GradientUtils.normalizeGradient(original, {repairFlatStops: true});
            if (normalized) return normalized;
        }

        // Legacy fallback: themes stored as a bare accent object (no source stops)
        // can only be reversed out of their own gradient string.
        // Only ever derive the gradient from this theme's own stored colors —
        // reading the live DOM here would export whatever theme is currently
        // applied and silently overwrite every other theme with it.
        const menuBarImage = (this.customAccent && this.customAccent.guiColors &&
            this.customAccent.guiColors['menu-bar-background-image']) || '';

        return GradientUtils.parseLinearGradient(menuBarImage);
    }

    /**
     * Export standard accent to format
     * @param {string} accent - Standard accent color name
     * @returns {object} Standard accent format
     */
    _exportStandardAccent (accent) {
        return {
            type: 'standard',
            name: accent
        };
    }

    /**
     * Create CustomTheme from exported data
     * @param {object} data the inputted custom theme data
     * @returns {CustomTheme} the finished custom theme object
     */
    static import (data) {
        if (!data || typeof data !== 'object') {
            throw new Error('Invalid theme data');
        }

        if (!data.name || !data.gui || !data.blocks) {
            throw new Error('Missing required theme properties');
        }

        let accentToUse = data.accent;

        // Handle null/undefined accent - create a default accent
        if (!accentToUse) {
            accentToUse = {
                guiColors: GradientUtils.generateAccentColors('#ff6b6b')
            };
        } else if (accentToUse && typeof accentToUse === 'object' && Array.isArray(accentToUse.colors)) {
            // Check if accent is in gradient format (colors array).
            // Repair the flat-80% signature before rebuilding the accent, so a theme
            // already damaged by the old exporter is healed on load instead of
            // staying a hard edge forever.
            const repaired = GradientUtils.normalizeGradient(accentToUse, {repairFlatStops: true});
            const colors = repaired ? repaired.colors : accentToUse.colors;
            const direction = repaired ? repaired.direction :
                (typeof accentToUse.direction === 'undefined' ? 90 : accentToUse.direction);
            // 保留主题自带的强调色；以前这里永远回退到第一个 stop 的颜色
            const primaryColor = accentToUse.primaryColor || (colors[0] ? colors[0].color : '#ff6b6b');
            accentToUse = GradientUtils.createGradientAccent(colors, primaryColor, {direction});
        }

        if (data.menuBarForeground && accentToUse && typeof accentToUse === 'object') {
            // 就地改 guiColors，别用展开运算符重建对象 —— accent 上的 sourceGradient
            // 是不可枚举的，展开会把它丢掉，导出时又只能回退到解析 CSS 字符串。
            accentToUse.guiColors = {
                ...(accentToUse.guiColors || {}),
                'menu-bar-foreground': data.menuBarForeground
            };
        }

        const theme = new CustomTheme(
            data.name,
            data.description || '',
            accentToUse, // This will be the gradient object for custom themes
            data.gui,
            data.blocks,
            data.menuBarAlign,
            data.wallpaper,
            data.fonts,
            data.author || 'Unknown',
            data.appearance || {
                menuBarLayout: data.menuBarLayout || null,
                styles: data.styleSettings || null
            }
        );

        // Preserve original UUID and creation date if available
        if (data.uuid) {
            Object.defineProperty(theme, 'uuid', {value: data.uuid, writable: false});
        }
        if (data.createdAt) {
            Object.defineProperty(theme, 'createdAt', {value: data.createdAt, writable: false});
        }

        // Keep the stored gradient data as the export source of truth so the
        // theme round-trips losslessly through import/export cycles.
        if (data.accent && typeof data.accent === 'object' && Array.isArray(data.accent.colors)) {
            theme.originalAccent =
                GradientUtils.normalizeGradient(data.accent, {repairFlatStops: true}) || theme.originalAccent;
        }

        return theme;
    }
}

/**
 * CustomThemeManager handles storage and management of custom themes
 */
class CustomThemeManager {
    constructor () {
        this.themes = new Map();
        this._listeners = new Set();
        this.loadCustomThemes();
    }

    subscribe (listener) {
        if (typeof listener !== 'function') {
            throw new Error('Listener must be a function');
        }
        this._listeners.add(listener);
        return () => {
            this._listeners.delete(listener);
        };
    }

    _emitChange () {
        for (const listener of this._listeners) {
            try {
                listener();
            } catch (e) {
                // Ignore listener errors
            }
        }
    }

    /**
     * Load custom themes from localStorage
     */
    loadCustomThemes () {
        try {
            const stored = getStorageItem(CUSTOM_THEMES_STORAGE_KEY);
            if (!stored) {
                console.log('No custom themes found in storage');
                return;
            }

            const themesData = JSON.parse(stored);
            if (!Array.isArray(themesData)) {
                console.warn('Invalid themes data format in storage - not an array');
                return;
            }

            console.log(`Loading ${themesData.length} custom themes from storage`);

            let loadedCount = 0;
            for (const themeData of themesData) {
                try {
                    const theme = CustomTheme.import(themeData);
                    this.themes.set(theme.uuid, theme);
                    loadedCount++;
                } catch (e) {
                    console.warn(`Failed to load custom theme "${themeData?.name || 'unknown'}":`, e);
                }
            }

            console.log(`Successfully loaded ${loadedCount}/${themesData.length} custom themes`);
        } catch (e) {
            console.error('Failed to load custom themes from storage:', e);
        }
    }

    /**
     * Save custom themes to localStorage
     */
    saveCustomThemes () {
        try {
            const themesData = Array.from(this.themes.values()).map(theme => theme.export());

            if (themesData.length === 0) {
                localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
                console.log('Cleared custom themes storage (no themes)');
                try {
                    require('../rotur/cloud-sync.js').notifyLocalChange();
                } catch (_) {
                    // cloud sync optional
                }
                this._emitChange();
                return;
            }

            const jsonString = JSON.stringify(themesData, null, 2);

            if (jsonString.length > 5 * 1024 * 1024) {
                console.warn('Theme data is very large (over 5MB), may cause storage issues');
            }

            localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, jsonString);

            console.log(`Saved ${themesData.length} custom themes to storage (${jsonString.length} bytes)`);

            try {
                require('../rotur/cloud-sync.js').notifyLocalChange();
            } catch (_) {
                // cloud sync optional
            }

            this._emitChange();
        } catch (e) {
            console.error('Failed to save custom themes to storage:', e);

            if (e.name === 'QuotaExceededError') {
                // 备份现有数据时可能因隐私模式/存储被禁再次抛异常，必须兜住，
                // 否则会把"备份失败"误当主错误抛出，且异常逃逸会导致流程中断
                try {
                    const currentData = getStorageItem(CUSTOM_THEMES_STORAGE_KEY);
                    if (currentData) {
                        localStorage.setItem(`${CUSTOM_THEMES_STORAGE_KEY}_backup`, currentData);
                    }
                } catch (_) {
                    // 备份失败可忽略，主题仍在内存中
                }
                throw new Error('Storage quota exceeded - try deleting some themes');
            }

            throw new Error(`Failed to save themes: ${e.message}`);
        }
    }

    /**
     * Add a new custom theme
     * @param {CustomTheme} theme a custom theme
     */
    addTheme (theme) {
        if (!(theme instanceof CustomTheme)) {
            throw new Error('Theme must be an instance of CustomTheme');
        }

        if (this.themes.size >= MAX_CUSTOM_THEMES) {
            throw new Error(`Maximum number of custom themes (${MAX_CUSTOM_THEMES}) reached`);
        }

        // Check for duplicate names
        for (const existingTheme of this.themes.values()) {
            if (existingTheme.name === theme.name) {
                throw new Error(`Theme with name "${theme.name}" already exists`);
            }
        }

        this.themes.set(theme.uuid, theme);
        this.saveCustomThemes();
    }

    /**
     * Remove a custom theme
     * @param {string} uuid the uuid of a custom theme
     * @returns {boolean} whether the deletion was successful
     */
    removeTheme (uuid) {
        if (this.themes.has(uuid)) {
            this.themes.delete(uuid);
            this.saveCustomThemes();
            return true;
        }
        return false;
    }

    /**
     * Get a custom theme by UUID
     * @param {string} uuid a custom theme uuid
     * @returns {CustomTheme|null} a custom theme
     */
    getTheme (uuid) {
        return this.themes.get(uuid) || null;
    }

    /**
     * Get all custom themes
     * @returns {CustomTheme[]} all custom themes
     */
    getAllThemes () {
        return Array.from(this.themes.values()).sort((a, b) => a.name.localeCompare(b.name));
    }

    /**
     * Update an existing theme
     * @param {string} uuid a custom theme uuid
     * @param {object} updates an object of key value pairs to edit
     * @throws when the theme doesnt exist
     * @returns {CustomTheme} the updated custom theme
     */
    updateTheme (uuid, updates) {
        const existingTheme = this.themes.get(uuid);
        if (!existingTheme) {
            throw new Error('Theme not found');
        }

        // Create new theme with updates
        const updatedTheme = new CustomTheme(
            updates.name || existingTheme.name,
            typeof updates.description === 'undefined' ? existingTheme.description : updates.description,
            updates.accent || existingTheme.originalAccent || existingTheme.accent,
            updates.gui || existingTheme.gui,
            updates.blocks || existingTheme.blocks,
            updates.menuBarAlign || existingTheme.menuBarAlign,
            updates.wallpaper || existingTheme.wallpaper,
            updates.fonts || existingTheme.fonts,
            existingTheme.author,
            updates.appearance || existingTheme.appearance
        );

        // Preserve original UUID and creation date
        Object.defineProperty(updatedTheme, 'uuid', {value: uuid, writable: false});
        Object.defineProperty(updatedTheme, 'createdAt', {value: existingTheme.createdAt, writable: false});

        this.themes.set(uuid, updatedTheme);
        this.saveCustomThemes();

        return updatedTheme;
    }

    /**
     * Update gradient for an existing custom theme
     * @param {string} uuid - Theme UUID
     * @param {Array} colorStops - New gradient color stops
     * @param {string} primaryColor - New primary accent color
     * @param {object} options - Additional options
     * @returns {CustomTheme} Updated theme
     */
    updateThemeGradient (uuid, colorStops, primaryColor, options = {}) {
        const existingTheme = this.themes.get(uuid);
        if (!existingTheme) {
            throw new Error('Theme not found');
        }

        // Generate new gradient accent
        const gradientAccent = GradientUtils.createGradientAccent(colorStops, primaryColor, options);

        // Create updated theme with new gradient
        const updatedTheme = new CustomTheme(
            existingTheme.name,
            existingTheme.description,
            gradientAccent, // Updated gradient accent
            existingTheme.gui,
            existingTheme.blocks,
            existingTheme.menuBarAlign,
            existingTheme.wallpaper,
            existingTheme.fonts,
            existingTheme.author,
            existingTheme.appearance
        );

        // Preserve original UUID and creation date
        Object.defineProperty(updatedTheme, 'uuid', {value: uuid, writable: false});
        Object.defineProperty(updatedTheme, 'createdAt', {value: existingTheme.createdAt, writable: false});

        this.themes.set(uuid, updatedTheme);
        this.saveCustomThemes();

        return updatedTheme;
    }

    /**
     * Check if a theme has a custom gradient
     * @param {string} uuid - Theme UUID
     * @returns {boolean} True if theme has custom gradient
     */
    hasCustomGradient (uuid) {
        const theme = this.themes.get(uuid);
        return theme && theme.customAccent && theme.customAccent.guiColors &&
            theme.customAccent.guiColors['menu-bar-background-image'];
    }

    /**
     * Convert RGBA color to hex
     * @param {string} rgba - RGBA color string like "rgba(255, 107, 107, 0.8)"
     * @returns {string} Hex color string
     */
    rgbaToHex (rgba) {
        const match = rgba.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*[\d.]+)?\)/);
        if (!match) return rgba; // Return original if not RGBA format

        const r = parseInt(match[1], 10);
        const g = parseInt(match[2], 10);
        const b = parseInt(match[3], 10);

        const toHex = n => {
            const hex = n.toString(16);
            return hex.length === 1 ? `0${hex}` : hex;
        };

        return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    }

    /**
     * Extract gradient information from a custom theme
     * @param {string} uuid - Theme UUID
     * @returns {object|null} Gradient information or null if not a gradient theme
     */
    getThemeGradientInfo (uuid) {
        const theme = this.themes.get(uuid);
        if (!theme || !this.hasCustomGradient(uuid)) {
            return null;
        }

        const gradientString = theme.customAccent.guiColors['menu-bar-background-image'];

        // The theme knows the stops it was built from — trust them instead of
        // reverse-engineering the CSS string (which cannot tell a stop position
        // apart from the `80%` inside `color-mix(…, transparent)`).
        const original = theme.originalAccent;
        const hasSourceStops = Boolean(original) && typeof original === 'object' &&
            Array.isArray(original.colors);
        const gradient = (hasSourceStops ?
            GradientUtils.normalizeGradient(original, {repairFlatStops: true}) : null) ||
            GradientUtils.parseLinearGradient(gradientString);

        if (!gradient || gradient.colors.length < 2) {
            return null;
        }

        const primaryColor =
            GradientUtils.parseColor(hasSourceStops && original.primaryColor) ||
            GradientUtils.parseColor(theme.customAccent.guiColors['motion-primary']) ||
            gradient.colors[0].color;

        return {
            colorStops: gradient.colors,
            direction: gradient.direction,
            primaryColor,
            gradientString
        };
    }

    /**
     * Export all custom themes
     * @returns {object} all your custom themes
     */
    exportAllThemes () {
        const themes = this.getAllThemes().map(theme => theme.export());
        return {
            version: '2.0',
            platform: 'BugIDE',
            timestamp: Date.now(),
            themes: themes
        };
    }

    /**
     * Import themes from exported data
     * @param {object} data your custom theme json file
     * @param {boolean} overwrite Whether to overwrite existing themes with same name
     * @returns {object} Import results
     */
    importThemes (data, overwrite = false) {
        const isPlainObject = obj => obj && typeof obj === 'object' && !Array.isArray(obj);

        const looksLikeNitroboltTheme = obj => isPlainObject(obj) &&
            typeof obj.name === 'string' &&
            (typeof obj.isGradient === 'boolean' || isPlainObject(obj.gradient) || obj.gradient === null) &&
            (typeof obj.primaryColor === 'string' ||
            typeof obj.secondaryColor === 'string' ||
            typeof obj.tertiaryColor === 'string');

        const toNumberOrNull = value => {
            if (typeof value === 'number' && Number.isFinite(value)) return value;
            if (typeof value === 'string' && value.trim() !== '') {
                const parsed = Number(value);
                if (Number.isFinite(parsed)) return parsed;
            }
            return null;
        };

        const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

        const importNitroboltTheme = nitrobolt => {
            const name = (nitrobolt.name || '').trim();
            if (!name) throw new Error('Theme name is required');

            const description = '';

            // Nitrobolt format provides a few colors; treat primary as the accent base.
            const primaryColor = typeof nitrobolt.primaryColor === 'string' ? nitrobolt.primaryColor : '#ff6b6b';

            const gradient = nitrobolt.gradient;
            const hasGradient = Boolean(nitrobolt.isGradient) &&
                isPlainObject(gradient) &&
                Array.isArray(gradient.colors);

            let accent;
            if (hasGradient) {
                const directionRaw = toNumberOrNull(gradient.direction);
                const direction = directionRaw === null ? 90 : directionRaw;

                const colorStops = gradient.colors
                    .filter(stop => stop && typeof stop.color === 'string')
                    .map(stop => {
                        const pos = toNumberOrNull(stop.position);
                        return {
                            color: stop.color,
                            position: pos === null ? 0 : clamp(pos, 0, 100)
                        };
                    })
                    .sort((a, b) => a.position - b.position);

                if (colorStops.length < 2) {
                    throw new Error('Gradient themes must have at least 2 color stops');
                }

                accent = GradientUtils.createGradientAccent(colorStops, primaryColor, {direction});
            } else {
                // No gradient (or gradient is null/missing): keep default GUI theme background.
                accent = {
                    guiColors: GradientUtils.generateAccentColors(primaryColor),
                    blockColors: {
                        checkboxActiveBackground: primaryColor,
                        checkboxActiveBorder: GradientUtils.darkenColor(primaryColor, 10)
                    }
                };
            }

            return new CustomTheme(
                name,
                description,
                accent,
                'light',
                'three',
                'left',
                null,
                null
            );
        };

        let themesToImport;
        if (data && Array.isArray(data.themes)) {
            themesToImport = data.themes.map(t => ({kind: 'bilup', data: t}));
        } else if (Array.isArray(data) && data.every(looksLikeNitroboltTheme)) {
            themesToImport = data.map(t => ({kind: 'nitrobolt', data: t}));
        } else if (looksLikeNitroboltTheme(data)) {
            themesToImport = [{kind: 'nitrobolt', data}];
        } else {
            throw new Error('Invalid import data format');
        }

        const results = {
            imported: 0,
            skipped: 0,
            errors: []
        };

        for (const entry of themesToImport) {
            try {
                const theme = entry.kind === 'bilup' ?
                    CustomTheme.import(entry.data) :
                    importNitroboltTheme(entry.data);

                // Check for existing theme with same name
                const existingTheme = Array.from(this.themes.values())
                    .find(t => t.name === theme.name);

                if (existingTheme && !overwrite) {
                    results.skipped++;
                    continue;
                }

                if (existingTheme && overwrite) {
                    this.removeTheme(existingTheme.uuid);
                }

                this.addTheme(theme);
                results.imported++;
            } catch (e) {
                const themeName = entry && entry.data && entry.data.name ? entry.data.name : 'Unknown';
                results.errors.push(`Failed to import theme "${themeName}": ${e.message}`);
            }
        }

        return results;
    }

    /**
     * Clear all custom themes
     */
    clearAllThemes () {
        this.themes.clear();
        try {
            localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
        } catch (e) {
            console.warn('Failed to clear custom themes storage:', e);
        }
    }

    /**
     * Create a custom theme from current theme
     * @param {Theme} currentTheme the current theme
     * @param {string} name the name for the new theme
     * @param {string} description the description for the new theme
     * @returns {CustomTheme} the new custom theme
     */
    createFromCurrentTheme (currentTheme, name, description = '') {
        if (!name || typeof name !== 'string') {
            throw new Error('Theme name is required');
        }

        const customTheme = new CustomTheme(
            name.trim(),
            description.trim(),
            currentTheme.accent,
            currentTheme.gui,
            currentTheme.blocks,
            currentTheme.menuBarAlign,
            currentTheme.wallpaper,
            currentTheme.fonts,
            'User',
            mergeStoredAppearance(currentTheme.appearance)
        );

        this.addTheme(customTheme);
        return customTheme;
    }

    /**
     * Create a custom gradient theme
     * @param {string} name - Theme name
     * @param {string} description - Theme description
     * @param {Array} colorStops - Gradient color stops
     * @param {string} primaryColor - Primary accent color
     * @param {object} options - Additional options
     * @param {Theme} baseTheme - Base theme for GUI and block settings
     * @returns {CustomTheme} the new theme
     */
    createGradientTheme (name, description, colorStops, primaryColor, options = {}, baseTheme) {
        if (!name || typeof name !== 'string') {
            throw new Error('Theme name is required');
        }

        // Generate gradient accent
        const gradientAccent = GradientUtils.createGradientAccent(colorStops, primaryColor, options);

        const customTheme = new CustomTheme(
            name.trim(),
            description.trim(),
            gradientAccent, // Custom gradient accent
            baseTheme?.gui || 'light',
            baseTheme?.blocks || 'three',
            baseTheme?.menuBarAlign || 'left',
            baseTheme?.wallpaper || null,
            baseTheme?.fonts || null,
            'User',
            mergeStoredAppearance(baseTheme?.appearance)
        );

        this.addTheme(customTheme);
        return customTheme;
    }

    /**
     * Whether a theme name is already in use
     * @param {string} name theme name
     * @returns {boolean} true if taken
     */
    isNameTaken (name) {
        const trimmed = (name || '').trim().toLowerCase();
        if (!trimmed) return false;
        for (const theme of this.themes.values()) {
            if (theme.name.toLowerCase() === trimmed) return true;
        }
        return false;
    }

    /**
     * Produce a unique library name, appending (2), (3), …
     * @param {string} baseName preferred name
     * @returns {string} unique name
     */
    uniqueName (baseName) {
        const base = (baseName || 'Imported Theme').trim() || 'Imported Theme';
        if (!this.isNameTaken(base)) return base;
        let n = 2;
        while (this.isNameTaken(`${base} (${n})`)) n += 1;
        return `${base} (${n})`;
    }

    /**
     * Add a theme from BugIDETheme / BugIDE export JSON into the local library.
     * Always assigns a fresh UUID so marketplace ids never collide with local ones.
     * @param {object} data export payload ({themes:[…]}) or a single theme object
     * @param {object} [meta] optional overrides {name, description, author}
     * @returns {CustomTheme} the saved theme
     */
    addFromExportData (data, meta = {}) {
        let config = data;
        if (data && Array.isArray(data.themes) && data.themes.length > 0) {
            config = data.themes[0];
        }
        if (!config || typeof config !== 'object') {
            throw new Error('Invalid theme data');
        }

        const name = this.uniqueName(meta.name || config.name || 'Imported Theme');
        const description = typeof meta.description === 'string' ?
            meta.description :
            (config.description || '');
        const author = meta.author || config.author || 'User';

        // Drop marketplace uuid so CustomTheme generates a local one.
        const rest = Object.assign({}, config);
        delete rest.uuid;
        delete rest.createdAt;
        const theme = CustomTheme.import({
            ...rest,
            name,
            description,
            author
        });

        this.addTheme(theme);
        return theme;
    }

    /**
     * Get storage diagnostics
     * @returns {object} Storage information
     */
    getStorageInfo () {
        try {
            const stored = getStorageItem(CUSTOM_THEMES_STORAGE_KEY);
            const size = stored ? new Blob([stored]).size : 0;
            const parsed = stored ? JSON.parse(stored) : [];

            return {
                hasData: Boolean(stored),
                themeCount: Array.isArray(parsed) ? parsed.length : 0,
                dataSize: size,
                dataSizeFormatted: `${(size / 1024).toFixed(2)} KB`,
                isValid: Array.isArray(parsed),
                quotaEstimate: {
                    used: size,
                    total: 5 * 1024 * 1024,
                    percentage: ((size / (5 * 1024 * 1024)) * 100).toFixed(2)
                }
            };
        } catch (e) {
            return {
                error: e.message,
                hasData: !!getStorageItem(CUSTOM_THEMES_STORAGE_KEY)
            };
        }
    }
}

// Singleton instance
const customThemeManager = new CustomThemeManager();

export {
    CustomTheme,
    CustomThemeManager,
    GradientUtils,
    customThemeManager
};
