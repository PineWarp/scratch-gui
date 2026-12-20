/**
 * 序列帧：一颗粒子此刻画第几帧。
 *
 * 帧有两种来源，计时是同一套：
 * - 图集：一张贴图切成 columns × rows 格（appearance.columns / rows），每格一拍；
 * - 多张造型：appearance.frames = [{source, d}]，每帧一张造型，d 是这一帧占几拍（同动画片段，1 拍 = 1 / fps 秒）。
 *   两帧以上才算序列帧；控制器把它们拼成一张图集（controller.syncFeatureAssets → sim.sheet），渲染时和图集一样按格取。
 *
 * 播放方式 frameMode：fps 循环、once 播一次停在最后一帧、pingpong 来回、life 按生命周期铺满（拍数当相对时长）。
 * 起始帧是第几帧（粒子出生时定，p.frame）；帧间混合时返回带小数的帧号，小数是朝下一格混了多少。
 *
 * 纯函数，舞台、粒子编辑器的预览和测试用的是同一份。
 */

export const MAX_FRAMES = 64;
export const FRAME_MODES = ['fps', 'once', 'pingpong', 'life'];
/** 一帧最短、最长几拍。 */
export const BEAT_RANGE = [0.05, 100];

const finite = (x, fallback) => (Number.isFinite(Number(x)) ? Number(x) : fallback);

/** 存档里的 frames 整理成 [{source, d}]：坏的项丢掉，拍数夹在范围里，最多 64 帧。也收纯字符串（每帧一拍）。 */
export const normalizeFrames = raw => (Array.isArray(raw) ? raw : [])
    .map(f => {
        if (typeof f === 'string') {
            return f ? {source: f, d: 1} : null;
        }
        if (!f || typeof f !== 'object' || typeof f.source !== 'string' || !f.source) {
            return null;
        }
        return {source: f.source, d: Math.max(BEAT_RANGE[0], Math.min(BEAT_RANGE[1], finite(f.d, 1)))};
    })
    .filter(Boolean)
    .slice(0, MAX_FRAMES);

/** 这一层是不是多张造型的序列帧（两帧以上）。是就返回帧表，不是返回 null。 */
export const sequenceOf = look => (Array.isArray(look?.frames) && look.frames.length > 1 ? look.frames : null);

/** 一共几帧：多张造型数帧数，否则是图集的格数。 */
export const frameCountOf = look => {
    const seq = sequenceOf(look);
    return seq ? seq.length : Math.max(1, (look?.columns || 1) * (look?.rows || 1));
};

/**
 * 多张造型拼成图集怎么排：格子边长 cell，一排最多排到 4096 像素宽。
 * 有空格时把第一帧再放进紧跟着最后一帧的那格：着色器的帧间混合按「格号 + 1」取下一格，
 * 循环到最后一帧时要混回第一帧。
 */
export const packLayout = (count, cell) => {
    const columns = Math.max(1, Math.min(count, Math.floor(4096 / Math.max(1, cell))));
    const rows = Math.ceil(count / columns);
    return {columns, rows, wrapCell: columns * rows > count ? count : -1};
};

/** 拼图集时一格多大：帧多时格子小一点，整张图不超过 4096 × 4096。 */
export const cellLimitOf = count => (count <= 16 ? 512 : 256);

/**
 * 一层的帧时钟：返回 (age, life, start) → 帧号。
 * look 是运行时配置里的 appearance；count 是一共几帧（frameCountOf）。
 * 全是 1 拍时走匀速算法，结果和加逐帧时长之前完全一样（老作品不变）。
 */
export const frameClock = (look, count = frameCountOf(look)) => {
    const n = Math.max(1, Math.floor(count));
    if (n <= 1) {
        return () => 0;
    }
    const mode = FRAME_MODES.includes(look.frameMode) ? look.frameMode : 'fps';
    const fps = Math.max(0, finite(look.fps, 12));
    const blend = Boolean(look.frameBlend);
    const seq = sequenceOf(look);
    const beats = seq && seq.length === n ? seq.map(f => (f.d > 0 ? f.d : 1)) : null;
    const uneven = Boolean(beats && beats.some(d => Math.abs(d - 1) > 1e-9));
    // 前缀和：ends[i] 是第 i 帧结束在第几拍
    const ends = new Float64Array(n);
    {
        let acc = 0;
        for (let i = 0; i < n; i++) {
            acc += uneven ? beats[i] : 1;
            ends[i] = acc;
        }
    }
    const total = ends[n - 1];
    // 匀速的循环和按寿命（老作品全走这两条）：单独一个闭包，和加逐帧时长之前的算法逐字一样，每颗粒子每帧不多花
    if (!uneven && mode === 'fps') {
        return blend ? (age, life, start) => (start + age * fps) % n : (age, life, start) => Math.floor((start + age * fps) % n);
    }
    if (!uneven && mode === 'life') {
        return (age, life, start) => {
            const f = (Math.min(n - 1e-3, age / life * n) + start) % n;
            return blend ? f : Math.floor(f);
        };
    }
    const lenOf = i => (uneven ? beats[i] : 1);
    const startOf = i => (i > 0 ? ends[i - 1] : 0);
    /** 第几拍落在哪一帧（0 ≤ pos < total）。 */
    const indexAt = pos => {
        if (!uneven) {
            return Math.min(n - 1, Math.floor(pos));
        }
        let lo = 0, hi = n - 1;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (pos < ends[mid]) {
                hi = mid;
            } else {
                lo = mid + 1;
            }
        }
        return lo;
    };
    /** 拍 → 帧号；混合时带上这一帧走过了几成。 */
    const at = pos => {
        if (!uneven) {
            return blend ? pos : Math.floor(pos);
        }
        const i = indexAt(pos);
        return blend ? i + Math.min(0.999, Math.max(0, (pos - startOf(i)) / lenOf(i))) : i;
    };
    const wrap = pos => ((pos % total) + total) % total;
    // 匀速时起始帧就是起始拍；有逐帧时长时换成那一帧开始的那一拍
    const offsetOf = start => {
        const k = ((Math.floor(start) % n) + n) % n;
        return uneven ? startOf(k) : k;
    };
    if (mode === 'life') {
        return (age, life, start) => at(wrap(Math.min(total - 1e-3, age / (life > 0 ? life : 1) * total) + offsetOf(start)));
    }
    if (mode === 'once') {
        return (age, life, start) => {
            const pos = offsetOf(start) + age * fps;
            return pos >= total ? n - 1 : at(pos);
        };
    }
    if (mode === 'pingpong') {
        // 来回：两头那一帧只停一次（同动画片段），一个来回 = 2 × 总拍数 − 首尾两帧
        const span = 2 * total - lenOf(0) - lenOf(n - 1);
        return (age, life, start) => {
            let pos = offsetOf(start) + age * fps;
            pos = ((pos % span) + span) % span;
            if (pos < total) {
                return at(pos);
            }
            // 回程不混合：着色器只会朝「格号 + 1」混，倒着走混的方向是反的
            let back = pos - total;
            for (let i = n - 2; i >= 1; i--) {
                const d = lenOf(i);
                if (back < d) {
                    return i;
                }
                back -= d;
            }
            return 0;
        };
    }
    return (age, life, start) => at(wrap(offsetOf(start) + age * fps));
};

/** 一遍有多少拍（编辑器显示总时长用）。 */
export const totalBeats = look => {
    const seq = sequenceOf(look);
    return seq ? seq.reduce((s, f) => s + (f.d > 0 ? f.d : 1), 0) : frameCountOf(look);
};
