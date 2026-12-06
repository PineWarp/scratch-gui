/**
 * 中文数字（「二十」「一百」）是**要认的输入**，不是界面文案。
 * 口语里的数：「五十」50、「十五」15、「一百二十」120、「两」2、「半」0.5、「三点五」3.5、
 * 「负十」-10；阿拉伯数字（含全角）原样。给一句话添加积木里的数字槽用。
 * （移植自 Gandi 3 quickadd/numbers.ts）
 */

const DIGIT = {
    零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9
};
const UNIT = {十: 10, 百: 100, 千: 1000};

/** 全角数字和小数点换成半角。 */
export const halfWidth = s => s.replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xff10 + 0x30)).replace(/．/g, '.');

const cnInteger = s => {
    if (!s) {
        return null;
    }
    let big = 0;
    let total = 0;
    let cur = -1;
    for (const ch of s) {
        if (ch in DIGIT) {
            cur = DIGIT[ch];
        } else if (ch in UNIT) {
            // 「十」前面没数就是一十；「二百」是 2 × 100。
            total += (cur < 0 ? 1 : cur) * UNIT[ch];
            cur = -1;
        } else if (ch === '万') {
            big += (total + Math.max(cur, 0)) * 10000;
            total = 0;
            cur = -1;
        } else {
            return null;
        }
    }
    return big + total + Math.max(cur, 0);
};

/** 一段只含数字的字 → 数；认不出返回 null。 */
export const toNumber = raw => {
    let s = halfWidth(raw.trim());
    if (!s) {
        return null;
    }
    let sign = 1;
    if (s.startsWith('-') || s.startsWith('负')) {
        sign = -1;
        s = s.slice(1);
    }
    if (/^\d+(\.\d+)?$/.test(s)) {
        return sign * parseFloat(s);
    }
    if (s === '半') {
        return sign * 0.5;
    }
    const [intPart, fracPart] = s.split('点');
    const whole = intPart === '' ? 0 : cnInteger(intPart);
    if (whole === null) {
        return null;
    }
    let value = whole;
    if (fracPart !== undefined) {
        let scale = 0.1;
        for (const ch of fracPart) {
            const d = /\d/.test(ch) ? Number(ch) : DIGIT[ch];
            if (d === undefined || Number.isNaN(d)) {
                return null;
            }
            value += d * scale;
            scale /= 10;
        }
    }
    return sign * value;
};

/** 拼音打的数：「wu shi」「ershi」。整个词都得是数的音节才算。 */
const PINYIN_DIGITS = [
    ['liang', '两'], ['ling', '零'], ['qian', '千'], ['shi', '十'], ['bai', '百'], ['wan', '万'],
    ['san', '三'], ['liu', '六'], ['jiu', '九'], ['yi', '一'], ['er', '二'], ['si', '四'],
    ['wu', '五'], ['qi', '七'], ['ba', '八']
];

const pinyinNumeral = word => {
    let out = '';
    let p = 0;
    while (p < word.length) {
        const hit = PINYIN_DIGITS.find(([py]) => word.startsWith(py, p));
        if (!hit) {
            return null;
        }
        out += hit[1];
        p += hit[0].length;
    }
    return out || null;
};

/** 一段字里所有像数的片段：位置和值。 */
export const findNumbers = s => {
    const out = [];
    const latin = /[a-z]+/g;
    let w;
    while ((w = latin.exec(s))) {
        const han = pinyinNumeral(w[0]);
        const value = han === null ? null : toNumber(han);
        if (value !== null) {
            out.push({start: w.index, end: w.index + w[0].length, value});
        }
    }
    const re = /(?:-|负)?(?:[0-9０-９]+(?:[.．][0-9０-９]+)?|[零〇一二两三四五六七八九十百千万]+(?:点[零〇一二三四五六七八九0-9]+)?|半)/g;
    let m;
    while ((m = re.exec(s))) {
        const value = toNumber(m[0]);
        if (value !== null) {
            out.push({start: m.index, end: m.index + m[0].length, value});
        }
    }
    return out.sort((a, b) => a.start - b.start);
};

/** 数的写法：整数不带小数点，小数最多三位。 */
export const numberText = n => Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
