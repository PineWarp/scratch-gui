/*
 * 编辑器那一半（角色栏的「灯」「受光与挡光」、舞台栏的「光照」）的英文。键是 editor.js 里的中文原文，
 * 交给宿主的 i18n（见 editor.js → installEditorSide 的 `messages`），少了哪一条就退回中文。
 *
 * 和积木那张表（l10n-en.js）分开：下拉里是小写的一截话（`moonlit`），面板上是首字母大写的名字（`Moonlit`）。
 * 这里没有的词（灯、点光、聚光……）宿主的语言包里有，用宿主的；内置风格的名字和「光与粒子」页上的同词。
 * 同一个中文词在三个扩展和碰撞页的表里必须是同一个英文（宿主把它们并成一张表）。
 */
export const EDITOR_EN = {
    '光照': 'Lighting',
    '受光与挡光': 'Light & Shadow',
    '在光与粒子页里调': 'Edit in Light & FX',
    '风格': 'Look',
    '关': 'Off',

    /* 画面风格（内置的；自己存的是用户起的名字，不翻） */
    '原样': 'Unchanged',
    '晴天': 'Sunny',
    '黄昏': 'Dusk',
    '月夜': 'Moonlit',
    '洞穴': 'Cave',
    '霓虹': 'Neon',
    '地牢': 'Dungeon',
    '电影': 'Cinematic',
    '自定义': 'Custom',

    /* 摘要里的词 */
    '不受光': 'Unlit',
    '远景': 'Distant',
    '受光': 'Lit',
    '自动挡光': 'Auto Shadow',
    '墙体': 'Wall',
    '物体': 'Object',
    '不挡光': 'No Shadow',

    /* 调试页 */
    '未启动': 'Not running',
    '这个浏览器不支持': 'Not supported in this browser',
    '{drawn} / {lights} 盏灯在画': '{drawn} / {lights} lights drawn'
};
