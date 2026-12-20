/**
 * 积木文字的翻译。
 *
 * 和编辑器界面的 `t()` 同一种做法：**中文原文就是键**，别的语言各一张 `{中文原文: 译文}` 的表。
 * 积木定义里照旧写中文，读得懂；缺了哪一条译文就退回中文原文（永远是一句通顺的话）。
 *
 * 语言跟着 VM 走：编辑器换语言时调 `vm.setLocale`，VM 会重新问一遍 `getInfo()`，积木栏跟着重建，
 * 所以这里不用自己订阅什么，每次 `getInfo()` 里现取就对。
 *
 * **译文里参数的先后必须和中文原文一样。** 代码模式是按积木文字里 `[参数]` 出现的先后排参数的
 * （gandi-gui-3.0 的 `src/dsl/schema.ts`）：英文把 `[SECONDS]` 挪到句尾，同一行代码在中文界面和英文界面
 * 里就成了两个意思。所以这里拦一道：先后不一样的译文不用，退回中文原文，并在控制台说一声。
 * 英文宁可写得生硬一点（`in [SECONDS] secs fade [NAME] [PROP] to [VALUE]`），原版的英文也是时长在前。
 *
 * @param {object} runtime scratch-vm 的 runtime
 * @param {Object<string, Object<string, string>>} tables 译文表，键是语言代码（Scratch 的写法：`en` `ja` `zh-tw`…）
 * @returns {(text: string) => string} 给一句中文，回当前语言的说法
 */
/**
 * 编辑器那一半**自己拼出来**的字（摘要、提示、自己画的行）：问宿主现在这门语言怎么说。
 *
 * 写在定义里的字（节名、行名、选项）不用过这里，宿主画的时候自己翻；只有扩展自己算出来再交给宿主的
 * 字符串才要（宿主分不清里面哪一截是用户起的名字）。译文是扩展在 `installEditorSide` 的 `messages`
 * 里交上去的那张表；没有宿主（播放器）、没交过这一句，都原样返回中文。`{名字}` 用 params 填。
 * **别把用户起的名字送进来。**
 * @param {string} text 中文原文
 * @param {Object<string, string|number>} [params] 要填进 `{名字}` 的值
 * @returns {string} 当前界面语言的说法
 */
export function uiText (text, params) {
    const translate = globalThis.__gandi3Engine?.t;
    if (typeof translate === 'function') {
        try {
            return translate(text, params);
        } catch {
            /* 宿主的口子坏了也别让摘要画不出来 */
        }
    }
    if (!params) {
        return text;
    }
    return String(text).replace(/\{(\w+)\}/g, (whole, name) => (params[name] === undefined ? whole : String(params[name])));
}

/** 编辑器现在的界面语言（Scratch 的写法，小写）；没有宿主时是中文。 */
export function uiLocale () {
    try {
        return String(globalThis.__gandi3Engine?.locale?.() || 'zh-cn').toLowerCase();
    } catch {
        return 'zh-cn';
    }
}

export function createBlockText (runtime, tables = {}) {
    const localeNow = () => {
        try {
            const fm = runtime?.getOriginalFormatMessage?.();
            return String(fm?.setup?.().locale || 'zh-cn').toLowerCase();
        } catch {
            return 'zh-cn';
        }
    };
    const slotsOf = text => {
        const names = [];
        for (const match of String(text).matchAll(/\[([^\]]+)\]/g)) {
            names.push(match[1]);
        }
        return names.join(',');
    };
    const warned = new Set();
    /** 参数先后和原文一样才用这句译文。 */
    const checked = (text, translated) => {
        if (!text.includes('[') || slotsOf(text) === slotsOf(translated)) {
            return translated;
        }
        if (!warned.has(text)) {
            warned.add(text);
            console.warn(`[l10n] 译文里参数的先后和原文不一样，先用原文：「${text}」→「${translated}」`);
        }
        return text;
    };
    return text => {
        const locale = localeNow();
        const exact = tables[locale];
        if (exact && typeof exact[text] === 'string') {
            return checked(text, exact[text]);
        }
        // 中文各地的写法没有单独的表时用原文；别的语言退到英文，再退到原文
        if (locale.startsWith('zh')) {
            return text;
        }
        const language = tables[locale.split('-')[0]];
        if (language && typeof language[text] === 'string') {
            return checked(text, language[text]);
        }
        const english = tables.en;
        return english && typeof english[text] === 'string' ? checked(text, english[text]) : text;
    };
}
