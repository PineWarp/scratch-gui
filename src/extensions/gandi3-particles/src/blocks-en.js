/**
 * 积木文字和菜单项的英文。中文原文是键（见 fx-core 的 l10n.js）；缺了哪一条就退回中文。
 *
 * **方括号里的参数名不能动，先后也必须和中文原文一样。** 代码模式是按积木文字里 `[参数]` 出现的先后排参数的
 * （gandi-gui-3.0 的 `src/dsl/schema.ts`）：英文换了语序，同一行代码在两种界面语言里就是两个意思。
 * 所以英文宁可生硬一点（时长在前、「谁」在「哪一项」前面），和光照那一套成对；l10n.js 会拦下先后不一样的译文
 * （那一句退回中文、控制台警告一次）。上线后中文可以润色，参数的先后同样不能动。
 */
export const EN = {
    '粒子': 'Particles',
    '粒子编辑器': 'Particle editor',
    '光与粒子': 'Lights & particles',

    '在 [AT] 播放 [EFFECT]': 'at [AT] play [EFFECT]',
    '在 x [X] y [Y] 播放 [EFFECT]': 'at x [X] y [Y] play [EFFECT]',
    '在 [AT] 播放 [EFFECT] 并等待': 'at [AT] play [EFFECT] and wait',
    '让 [NAME] [ACTION]': 'tell [NAME] to [ACTION]',
    '让 [NAME] 喷出 [COUNT] 颗': 'tell [NAME] to emit [COUNT] particles',
    '把 [NAME] 的 [PROP] 设为 [VALUE]': 'set [NAME] [PROP] to [VALUE]',
    '把 [NAME] 的 [PROP] 设为 [COLOR]': 'set [NAME] [PROP] to [COLOR]',
    '碰到 [EFFECT] 的粒子？': 'touching [EFFECT] particles?',

    '调整': 'Adjust',
    '把 [NAME] 的 [PROP] 增加 [VALUE]': 'change [NAME] [PROP] by [VALUE]',
    '在 [SECONDS] 秒内把 [NAME] 的 [PROP] 变为 [VALUE]': 'in [SECONDS] secs fade [NAME] [PROP] to [VALUE]',
    '[NAME] 的 [PROP]': '[NAME] [PROP]',
    '把 [NAME] 换成 [EFFECT]': 'switch [NAME] to [EFFECT]',
    '把 [NAME] 恢复原样': 'reset [NAME]',

    '碰到与通知': 'Touching & signals',
    '清掉碰到我的 [EFFECT] 粒子': 'remove [EFFECT] particles touching me',
    '当粒子通知 [EVENT]': 'when a particle signals [EVENT]',
    '这颗粒子的 [PROP]': '[PROP] of this particle',

    '场景里的发射器': 'Emitters in the scene',
    '在 x [X] y [Y] 放一个 [EFFECT] 叫 [NAME]': 'at x [X] y [Y] place a [EFFECT] named [NAME]',
    '把发射器 [NAME] 移到 x [X] y [Y]': 'move emitter [NAME] to x [X] y [Y]',
    '删除发射器 [NAME]': 'remove emitter [NAME]',
    '火1': 'fire1',

    '所有粒子': 'All particles',
    '清空所有粒子': 'clear all particles',
    '把粒子的时间倍率设为 [VALUE]': 'set particle time scale to [VALUE]',

    '开始': 'start',
    '停止': 'stop',
    '清空': 'clear',
    '数量': 'amount',
    '大小': 'size',
    '方向': 'direction',
    '不透明度': 'opacity',
    '颜色': 'color',
    '粒子数': 'particles',
    '速度': 'speed',
    '效果': 'effect',
    '碰到的角色': 'sprite hit',
    '我的发射器': 'my emitters',
    '刚播放的': 'last played',
    '任意效果': 'any effect',
    '我': 'myself',
    '鼠标指针': 'mouse-pointer',
    '全部放的': 'all placed',
    '落地': 'landed',

    // 内置模板的名字（效果下拉里显示用）
    '火焰': 'fire',
    '烟雾': 'smoke',
    '火花': 'sparks',
    '爆炸': 'explosion',
    '雨': 'rain',
    '雪': 'snow',
    '雾': 'fog',
    '尘埃': 'dust',
    '散射弹幕': 'bullet spray',
    '环形弹幕': 'bullet ring',
    '命中爆点': 'impact',
    '粒子尾迹': 'particle trail',
    '带状拖尾': 'ribbon trail',
    '法术光球': 'magic orb',
    '雨水涟漪（脚本）': 'rain ripples (script)'
};
