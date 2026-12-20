/*
 * 光照积木的英文。键是积木定义里的中文原文（blocks.js），和编辑器界面的 t() 同一种做法：
 * 少了哪一条就退回中文。
 *
 * **参数占位符 [NAME] 这些必须原样留着，先后也必须和中文一样**：代码模式按文字里参数出现的先后排
 * 参数，英文把次序挪了，同一行代码在两种界面里就是两个意思（fx-core 的 l10n.js 会拦，拦下来的那
 * 一句显示中文）。所以这里的英文是「时长在前」的写法，和原版的 glide [SECS] secs to … 一样。
 * 灯的预设、画面风格的名字也在这里（下拉里要显示）。
 */
export const EN = {
    '打开装配编辑器': 'Open the rig editor',

    /* 分节 */
    '灯': 'Lights',
    '放灯': 'Placing lights',
    '画面': 'Picture',
    '我': 'Me',

    /* 最上面 */
    '把画面变成 [STYLE]': 'set the look to [STYLE]',
    '在 [SECONDS] 秒内把画面变成 [STYLE]': 'in [SECONDS] secs fade the look to [STYLE]',
    '让 [NAME] [ONOFF]': 'turn [NAME] [ONOFF]',
    '把 [NAME] 的 [PROP] 设为 [VALUE]': 'set [NAME] [PROP] to [VALUE]',
    '让 [NAME] 闪一下': 'flash [NAME]',
    '在 x [X] y [Y] 闪一下 [COLOR] 范围 [RADIUS]': 'at x [X] y [Y] flash [COLOR] range [RADIUS]',
    '画面闪一下 [COLOR]': 'flash the picture [COLOR]',
    '我这里的亮度': 'brightness here',

    /* 灯 */
    '把 [NAME] 的 [PROP] 增加 [VALUE]': 'change [NAME] [PROP] by [VALUE]',
    '在 [SECONDS] 秒内把 [NAME] 的 [PROP] 变为 [VALUE]': 'in [SECONDS] secs fade [NAME] [PROP] to [VALUE]',
    '把 [NAME] 的颜色设为 [COLOR]': 'set [NAME] color to [COLOR]',
    '把 [NAME] 的闪烁设为 [FLICKER]': 'set [NAME] flicker to [FLICKER]',
    '把 [NAME] 的着色器设为 [CODE]': 'set [NAME] shader to [CODE]',
    '把 [NAME] 的着色器参数 [INDEX] 设为 [VALUE]': 'set [NAME] shader param [INDEX] to [VALUE]',
    '着色器错误': 'shader error',
    '[NAME] 的 [PROP]': '[NAME] [PROP]',
    '[NAME] 亮着？': '[NAME] is on?',
    '把 [NAME] 恢复原样': 'reset [NAME]',

    /* 放灯 */
    '在 x [X] y [Y] 放一盏 [PRESET] 叫 [NAME]': 'at x [X] y [Y] place a [PRESET] named [NAME]',
    '把灯 [NAME] 移到 x [X] y [Y]': 'move light [NAME] to x [X] y [Y]',
    '删除灯 [NAME]': 'remove light [NAME]',
    '灯1': 'light1',

    /* 画面 */
    '让 [PROP] [ONOFF]': 'turn [PROP] [ONOFF]',
    '把 [PROP] 的颜色设为 [COLOR]': 'set [PROP] color to [COLOR]',
    '在 [SECONDS] 秒内把 [PROP] 的颜色变为 [COLOR]': 'in [SECONDS] secs fade [PROP] color to [COLOR]',
    '把画面的 [PROP] 设为 [VALUE]': 'set picture [PROP] to [VALUE]',
    '把画面的 [PROP] 增加 [VALUE]': 'change picture [PROP] by [VALUE]',
    '在 [SECONDS] 秒内把画面的 [PROP] 变为 [VALUE]': 'in [SECONDS] secs fade picture [PROP] to [VALUE]',
    '画面的 [PROP]': 'picture [PROP]',

    /* 我 */
    '把我的 [PROP] 设为 [VALUE]': 'set my [PROP] to [VALUE]',
    '把我的 [PROP] 增加 [VALUE]': 'change my [PROP] by [VALUE]',
    '在 [SECONDS] 秒内把我的 [PROP] 变为 [VALUE]': 'in [SECONDS] secs fade my [PROP] to [VALUE]',
    '我的 [PROP]': 'my [PROP]',
    '把我的挡光设为 [CAST]': 'set how I block light to [CAST]',
    '当我这里的亮度 [OP] [VALUE]': 'when brightness here [OP] [VALUE]',

    /* 下拉 */
    '我的灯': 'my lights',
    '全部放的': 'all placed',
    '打开': 'on',
    '关掉': 'off',
    '强度': 'intensity',
    '范围': 'range',
    '衰减': 'falloff',
    '光晕': 'halo',
    '高度': 'height',
    '方向': 'direction',
    '张角': 'angle',
    '柔边': 'soft edge',
    '影子柔和': 'shadow softness',
    '颜色': 'color',
    '不闪': 'steady',
    '火光': 'fire',
    '呼吸': 'breathe',
    '脉冲': 'pulse',
    '光照': 'lighting',
    '日月光': 'sun',
    '日月光的影子': 'sun shadows',
    '电影感': 'film look',
    '环境光': 'ambient light',
    '天光': 'sky light',
    '曝光': 'exposure',
    '环境光强度': 'ambient intensity',
    '日月光强度': 'sun intensity',
    '日月光方向': 'sun direction',
    '日月光高度': 'sun elevation',
    '泛光': 'bloom',
    '雾气': 'mist',
    '暗角': 'vignette',
    '饱和度': 'saturation',
    '对比度': 'contrast',
    '色温': 'warmth',
    '立体感': 'relief',
    '天光强度': 'sky intensity',
    '日月光影子柔和': 'sun shadow softness',
    '自发光': 'emission',
    '受光': 'light received',
    '受灯光': 'lamp light received',
    '离地': 'lift',
    '自动': 'auto',
    '墙体': 'wall',
    '物体': 'object',
    '不挡': 'none',
    '高于': 'above',
    '低于': 'below',

    /* 灯的预设 */
    '火把': 'torch',
    '烛光': 'candle',
    '篝火': 'bonfire',
    '灯笼': 'lantern',
    '窗光': 'window',
    '霓虹': 'neon',
    '魔法': 'magic',
    '萤火': 'firefly',
    '手电': 'flashlight',
    '舞台灯': 'stage light',

    /* 画面风格 */
    '原样': 'as is',
    '晴天': 'sunny',
    '黄昏': 'dusk',
    '月夜': 'moonlit',
    '开始时的样子': 'starting look',
    '洞穴': 'cave',
    '地牢': 'dungeon',
    '电影': 'cinema'
};
