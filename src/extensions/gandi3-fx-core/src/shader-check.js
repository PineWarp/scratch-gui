/**
 * 用户写的 GLSL 片段：粒子外观、水面、灯共用的一套规矩。
 *
 * WebGL 本身不让着色器碰到网页，要防的是卡死 GPU 和把引擎的东西改掉：不许预处理指令、不许声明 uniform 和输入输出，
 * 不许 while / do，for 只能是次数写死的，不许碰 gl_ 开头的东西，源码最多 8KB。
 * 上次用的时候显卡出了问题（上下文丢了）的代码记在本机，下次不启用，见 quarantineShader。
 */
export const SHADER_LIMIT = 8192;
const FOR_OK = /^for\s*\(\s*int\s+([A-Za-z_]\w*)\s*=\s*-?\d+\s*;\s*\1\s*(<|<=)\s*(\d+)\s*;\s*(?:\1\s*\+\+|\+\+\s*\1|\1\s*\+=\s*[1-9]\d*)\s*\)/;

/**
 * @param {string} code 用户的代码
 * @param {RegExp} entry 入口函数的样子
 * @param {string} entryText 入口函数怎么写，给报错用
 * @returns {?{line: number, message: string}} 第一个问题，没问题是 null
 */
export const lintUserShader = (code, entry, entryText) => {
    const text = String(code ?? '');
    if (text.length > SHADER_LIMIT) return {line: 1, message: `着色器最长 ${SHADER_LIMIT / 1024}KB`};
    const lines = text.split('\n');
    // 注释先去掉（行号不变）
    const bare = text.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
    const bareLines = bare.split('\n');
    const checks = [
        [/#/, '不能写 # 开头的预处理指令'],
        [/\b(uniform|layout|attribute|varying|buffer|shared)\b/, '不能声明 uniform / layout 之类（要用的外壳里都给了）'],
        [/^\s*(in|out|inout)\s+\w+\s+\w+\s*;/, '不能声明输入输出'],
        [/\b(while|do)\b/, '不能用 while / do（循环请用 for，次数写死）'],
        [/\bgl_\w*/, '不能用 gl_ 开头的内置变量'],
        [/\b_?webgl_\w*/, '不能用 webgl_ 开头的名字'],
        [/\bmain\s*\(/, `不用写 main，写 ${entryText} 就行`]
    ];
    for (const [re, message] of checks)
        for (let k = 0; k < bareLines.length; k++) if (re.test(bareLines[k])) return {line: k + 1, message};
    for (let k = 0; k < bareLines.length; k++) {
        const line = bareLines[k];
        let idx = line.search(/\bfor\s*\(/);
        while (idx >= 0) {
            const m = FOR_OK.exec(line.slice(idx));
            if (!m) return {line: k + 1, message: 'for 只能写成 for (int i = 0; i < 16; i++) 这样，次数是常数'};
            if (Number(m[3]) > 64) return {line: k + 1, message: 'for 最多循环 64 次'};
            const next = line.slice(idx + 3).search(/\bfor\s*\(/);
            idx = next < 0 ? -1 : idx + 3 + next;
        }
    }
    if (!entry.test(bare)) return {line: lines.length, message: `要有一个 ${entryText} 函数`};
    return null;
};

/** 编译器的报错（「ERROR: 0:12: 'x' : undeclared identifier」）→ [{line, message}]（只要用户那段里的）。 */
export const parseShaderLog = log =>
    String(log || '')
        .split('\n')
        .map(l => {
            const m = /ERROR:\s*\d+:(\d+):\s*(.*)$/.exec(l.trim());
            return m ? {line: Number(m[1]), message: m[2].trim()} : null;
        })
        .filter(Boolean);

/** 报错 → 一句给人看的话。 */
export const shaderProblemText = problems =>
    (problems || []).map(p => `第 ${p.line} 行：${p.message}`).join('；');

/** 这串字是代码，不是文件名。文件名里不会有这几个字符。 */
const isShaderCode = text => /[\n;{]/.test(text);
const fileOf = (runtime, name) => {
    const gandi = runtime?.gandi;
    return gandi?.findAssetByPath?.(name) || gandi?.findAssetByPath?.(name + '.glsl') || null;
};
const textOf = file => {
    const asset = file.asset;
    return typeof asset === 'string' ? asset : String(asset?.decodeText?.() ?? '');
};

/**
 * 积木上填的着色器：作品里一个代码文件（下拉里选，`水.glsl`，或者不带后缀），也可以直接是代码。
 * @returns {{code: string, file: ?string}} 代码，和它来自哪个文件；空串表示不用自定义着色器
 */
export const shaderSource = (runtime, value) => {
    const text = String(value ?? '').trim();
    if (!text) return {code: '', file: null};
    if (isShaderCode(text)) return {code: text, file: null};
    const file = fileOf(runtime, text);
    if (!file) throw Error('找不到着色器文件：' + text);
    return {code: textOf(file), file: text};
};

/**
 * 文件改过没有：改过返回新代码，没改、文件没了（留着原来的，不让画面突然变样）返回 null。
 * 每帧都问，所以比的是资源 id，不解码。holder 上记 shaderAssetId。
 */
export const shaderFileChanged = (runtime, name, holder) => {
    const file = fileOf(runtime, name);
    if (!file || holder.shaderAssetId === file.assetId) return null;
    const first = holder.shaderAssetId === undefined;
    holder.shaderAssetId = file.assetId;
    return first ? null : textOf(file);
};

/** 下拉里列的：作品里所有 .glsl 文件。值和显示都是路径，选中之后框里看到的就是它。 */
export const shaderFileMenu = runtime => {
    const gandi = runtime?.gandi,
        files = (gandi?.assets || []).filter(file => String(file.dataFormat).toLowerCase() === 'glsl');
    const items = files.map(file => {
        const path = gandi.pathOf ? gandi.pathOf(file) : `${file.name}.${file.dataFormat}`;
        return {text: path, value: path};
    });
    return items.length ? items : [{text: '', value: ''}];
};

const QUARANTINE_KEY = 'gandi.particles.shaderQuarantine';
const hashCode = text => {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
};
let quarantine = null;
const readQuarantine = () => {
    if (!quarantine) {
        try {
            quarantine = new Set(JSON.parse(globalThis.localStorage?.getItem(QUARANTINE_KEY) || '[]'));
        } catch {
            quarantine = new Set();
        }
    }
    return quarantine;
};
export const shaderQuarantined = code => readQuarantine().has(hashCode(String(code)));
export const quarantineShader = code => {
    try {
        const set = readQuarantine();
        set.add(hashCode(String(code)));
        quarantine = set;
        globalThis.localStorage?.setItem(QUARANTINE_KEY, JSON.stringify([...set].slice(-64)));
    } catch {
        // 存不下就算了
    }
};
export const releaseShader = code => {
    try {
        const set = readQuarantine();
        set.delete(hashCode(String(code)));
        globalThis.localStorage?.setItem(QUARANTINE_KEY, JSON.stringify([...set]));
    } catch {
        // 存不下就算了
    }
};
