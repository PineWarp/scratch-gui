/**
 * 表达式：粒子编辑器里任何一个数都能写一行式子，比如 `sin(p.age * 6) * 40`、`强度 * 60 + rand(-5, 5)`。
 *
 * 自己解析、自己出代码：只认白名单里的变量和函数，出来的 JS 里不会有用户写的任何标识符（全部换成
 * 引擎自己的读法），所以用 new Function 编成函数是安全的，而且和手写的一样快（每帧每颗粒子都要算）。
 *
 * 能写的：
 *   数字、+ - * / %、^（乘方）、比较 < > <= >= == !=、&& || !、a ? b : c、括号
 *   p.age p.life p.progress p.x p.y p.vx p.vy p.speed p.size p.rotation p.spin p.opacity p.random，
 *     以及效果里声明的属性（p.热度）—— 只在「每颗粒子」的地方能用
 *   time（发射器已经跑了几秒）、t（发射器这一轮走到哪，0..1）、dt
 *   效果参数，直接写名字（强度、主色不行 —— 只收数和开关）
 *   pi e
 *   sin cos tan asin acos atan atan2 abs sqrt pow exp log floor ceil round sign min max
 *   clamp(v, a, b) lerp(a, b, t) smoothstep(a, b, x) step(edge, x) fract(x) mod(a, b)
 *   rand(a, b)（出生时每次抽；每帧的地方每颗粒子固定）  noise(x, y)（-1..1 附近，连续）
 *
 * 出错时给 {error: 说明, at: 第几个字符}，编辑器把那一处标红。
 */
import {noise2} from './features.js';

const FUNCS = {
    sin: [1, 'Math.sin'], cos: [1, 'Math.cos'], tan: [1, 'Math.tan'], asin: [1, 'Math.asin'], acos: [1, 'Math.acos'],
    atan: [1, 'Math.atan'], atan2: [2, 'Math.atan2'], abs: [1, 'Math.abs'], sqrt: [1, 'Math.sqrt'], pow: [2, 'Math.pow'],
    exp: [1, 'Math.exp'], log: [1, 'Math.log'], floor: [1, 'Math.floor'], ceil: [1, 'Math.ceil'], round: [1, 'Math.round'],
    sign: [1, 'Math.sign'], min: [-2, 'Math.min'], max: [-2, 'Math.max'],
    clamp: [3, 'H.clamp'], lerp: [3, 'H.lerp'], smoothstep: [3, 'H.smoothstep'], step: [2, 'H.step'], fract: [1, 'H.fract'],
    mod: [2, 'H.mod'], rand: [2, null], noise: [2, 'H.noise']
};

const HELPERS = {
    clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
    lerp: (a, b, t) => a + (b - a) * t,
    smoothstep: (a, b, x) => {
        const t = Math.max(0, Math.min(1, (x - a) / ((b - a) || 1e-9)));
        return t * t * (3 - 2 * t);
    },
    step: (edge, x) => (x < edge ? 0 : 1),
    fract: x => x - Math.floor(x),
    mod: (a, b) => a - b * Math.floor(a / (b || 1e-9)),
    noise: (x, y) => noise2(x, y) * 1.4,
    // 每帧的 rand：每颗粒子、每个调用处固定（按粒子自己的随机数和调用序号散列）
    stable: (seed, k, a, b) => {
        let h = Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453;
        h -= Math.floor(h);
        return a + (b - a) * h;
    }
};

/** 粒子属性 → 读法（i 是粒子下标，P 是池子） */
const PARTICLE = {
    age: 'P.age[i]', life: 'P.life[i]', progress: '(P.age[i]/P.life[i])', x: 'P.x[i]', y: 'P.y[i]', vx: 'P.vx[i]', vy: 'P.vy[i]',
    speed: 'Math.hypot(P.vx[i],P.vy[i])', size: 'P.size[i]', rotation: '(P.angle[i]*57.29577951308232)', spin: '(P.spin[i]*57.29577951308232)',
    opacity: 'P.opacity[i]', random: '(P.random[i]/6.283185307179586)'
};

/* ---- 词法 ---- */

const IDENT = /[A-Za-z_一-鿿][A-Za-z0-9_一-鿿]*/y;
const NUMBER = /(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/iy;
const OPS = ['**', '<=', '>=', '==', '!=', '&&', '||', '+', '-', '*', '/', '%', '^', '<', '>', '!', '?', ':', '(', ')', ',', '.'];

const tokenize = src => {
    const out = [];
    let at = 0;
    while (at < src.length) {
        const c = src[at];
        if (/\s/.test(c)) {
            at++;
            continue;
        }
        NUMBER.lastIndex = at;
        let m = NUMBER.exec(src);
        if (m && /[\d.]/.test(c)) {
            out.push({type: 'num', value: Number(m[0]), at});
            at += m[0].length;
            continue;
        }
        IDENT.lastIndex = at;
        m = IDENT.exec(src);
        if (m) {
            out.push({type: 'id', value: m[0], at});
            at += m[0].length;
            continue;
        }
        const op = OPS.find(o => src.startsWith(o, at));
        if (!op) {
            throw {error: `看不懂「${c}」`, at};
        }
        out.push({type: 'op', value: op === '**' ? '^' : op, at});
        at += op.length;
    }
    out.push({type: 'end', at: src.length});
    return out;
};

/* ---- 语法（递归下降），直接出 JS 代码串 ---- */

const PRECEDENCE = [['||'], ['&&'], ['==', '!='], ['<', '>', '<=', '>='], ['+', '-'], ['*', '/', '%']];

const parse = (src, ctx) => {
    const toks = tokenize(src);
    let k = 0, randSites = 0;
    const peek = () => toks[k];
    const take = () => toks[k++];
    const expect = v => {
        const t = take();
        if (t.type !== 'op' || t.value !== v) {
            throw {error: t.type === 'end' ? `少了「${v}」` : `这里应该是「${v}」`, at: t.at};
        }
    };
    const ternary = () => {
        const cond = binary(0);
        if (peek().type === 'op' && peek().value === '?') {
            take();
            const a = ternary();
            expect(':');
            const b = ternary();
            return `((${cond})?(${a}):(${b}))`;
        }
        return cond;
    };
    const binary = level => {
        if (level >= PRECEDENCE.length) {
            return power();
        }
        let left = binary(level + 1);
        while (peek().type === 'op' && PRECEDENCE[level].includes(peek().value)) {
            const op = take().value;
            const right = binary(level + 1);
            left = op === '==' ? `(+((${left})===(${right})))` : op === '!=' ? `(+((${left})!==(${right})))` :
                ['<', '>', '<=', '>='].includes(op) ? `(+((${left})${op}(${right})))` :
                    op === '&&' ? `(+(!!(${left})&&!!(${right})))` : op === '||' ? `(+(!!(${left})||!!(${right})))` : `(${left}${op}${right})`;
        }
        return left;
    };
    const power = () => {
        const base = unary();
        if (peek().type === 'op' && peek().value === '^') {
            take();
            return `Math.pow(${base},${power()})`;
        }
        return base;
    };
    const unary = () => {
        const t = peek();
        if (t.type === 'op' && (t.value === '-' || t.value === '+' || t.value === '!')) {
            take();
            const v = unary();
            return t.value === '!' ? `(+!(${v}))` : `(${t.value}${v})`;
        }
        return primary();
    };
    const primary = () => {
        const t = take();
        if (t.type === 'num') {
            return String(t.value);
        }
        if (t.type === 'op' && t.value === '(') {
            const v = ternary();
            expect(')');
            return `(${v})`;
        }
        if (t.type !== 'id') {
            throw {error: t.type === 'end' ? '式子没写完' : `这里不能是「${t.value}」`, at: t.at};
        }
        const name = t.value;
        // 函数
        if (peek().type === 'op' && peek().value === '(') {
            const f = FUNCS[name];
            if (!f) {
                throw {error: `没有「${name}」这个函数`, at: t.at};
            }
            take();
            const args = [];
            if (!(peek().type === 'op' && peek().value === ')')) {
                args.push(ternary());
                while (peek().type === 'op' && peek().value === ',') {
                    take();
                    args.push(ternary());
                }
            }
            expect(')');
            if (f[0] > 0 && args.length !== f[0] && !(name === 'rand' && args.length <= 2)) {
                throw {error: `${name} 要 ${f[0]} 个数`, at: t.at};
            }
            if (f[0] < 0 && args.length < -f[0]) {
                throw {error: `${name} 至少要 ${-f[0]} 个数`, at: t.at};
            }
            if (name === 'rand') {
                const [a = '0', b = '1'] = args.length === 1 ? ['0', args[0]] : args;
                if (ctx.particle && !ctx.birth) {
                    return `H.stable(P.random[i],${randSites++},${a},${b})`;
                }
                return `(${a}+((${b})-(${a}))*S.random())`;
            }
            return `${f[1]}(${args.join(',')})`;
        }
        // p.xxx
        if (name === 'p') {
            if (!(peek().type === 'op' && peek().value === '.')) {
                throw {error: '「p」后面要写 . 和属性名，比如 p.age', at: t.at};
            }
            take();
            const f = take();
            if (f.type !== 'id') {
                throw {error: 'p. 后面要写属性名', at: f.at};
            }
            if (!ctx.particle) {
                throw {error: '这里是整个发射器的数，没有「这一颗粒子」，p 用不了', at: t.at};
            }
            if (PARTICLE[f.value]) {
                return PARTICLE[f.value];
            }
            const attr = (ctx.attributes || []).findIndex(a => a.id === f.value || a.name === f.value);
            if (attr >= 0) {
                return `P.a${attr}[i]`;
            }
            throw {error: `粒子没有「${f.value}」`, at: f.at};
        }
        if (name === 'time') {
            return 'S.time';
        }
        if (name === 't') {
            return '(S.config.duration>0?S.elapsed/S.config.duration:0)';
        }
        if (name === 'dt') {
            return '(S.lastDt||0)';
        }
        if (name === 'pi') {
            return 'Math.PI';
        }
        if (name === 'e') {
            return 'Math.E';
        }
        const param = (ctx.params || []).find(p => p.id === name || p.name === name);
        if (param) {
            if (param.type === 'color') {
                throw {error: `「${name}」是颜色参数，式子里只能用数`, at: t.at};
            }
            return `(+(S.config.paramValues?.[${JSON.stringify(param.id)}]??${JSON.stringify(param.type === 'bool' ? (param.default ? 1 : 0) : param.default)}))`;
        }
        throw {error: `不认识「${name}」`, at: t.at};
    };
    const code = ternary();
    if (peek().type !== 'end') {
        throw {error: `多了「${peek().value}」`, at: peek().at};
    }
    return code;
};

const cache = new Map();

/**
 * 编一行式子。ctx：{particle: 能不能用 p（每颗粒子的地方）, birth: 出生时（rand 每次抽）, attributes, params}。
 * 返回 {fn(sim, i) → 数} 或 {error, at}。结果按源码和语境缓存。
 */
export const compileExpression = (src, ctx = {}) => {
    const text = String(src ?? '').slice(0, 2000);
    const key = JSON.stringify([text, Boolean(ctx.particle), Boolean(ctx.birth), (ctx.attributes || []).map(a => a.id), (ctx.params || []).map(p => [p.id, p.type])]);
    if (cache.has(key)) {
        return cache.get(key);
    }
    let result;
    try {
        if (!text.trim()) {
            throw {error: '式子是空的', at: 0};
        }
        const code = parse(text, ctx);
        // eslint-disable-next-line no-new-func
        const inner = new Function('S', 'P', 'i', 'H', `return (${code});`);
        const fn = (sim, i) => {
            const v = inner(sim, sim.pool, i, HELPERS);
            return Number.isFinite(v) ? v : 0;
        };
        result = {fn};
    } catch (err) {
        result = err && typeof err === 'object' && 'error' in err ? {error: err.error, at: err.at} : {error: String(err?.message || err), at: 0};
    }
    if (cache.size > 2000) {
        cache.clear();
    }
    cache.set(key, result);
    return result;
};

/** 给编辑器：检查一行式子（不编函数也行，但顺手编了）。 */
export const checkExpression = (src, ctx = {}) => {
    const r = compileExpression(src, ctx);
    return r.error ? {ok: false, error: r.error, at: r.at} : {ok: true};
};
