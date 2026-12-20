import {installEditorSide} from '@gandi-engine/fx-core/src/host.js';
import {SCENE_NS, SCENE_DEFAULTS, LIGHT_NS, LIGHT_DEFAULTS, MATERIAL_NS, MATERIAL_DEFAULTS} from './rig.js';
import {findStyle, SCENE_STYLES} from './styles.js';
import {uiText} from '@gandi-engine/fx-core/src/l10n.js';
import {EDITOR_EN} from './editor-en.js';
import {EXTENSION_ID, EXTENSION_NAME} from './constants.js';

/**
 * 光照在编辑器里长出来的部分，全部走宿主的 EngineContext（gandi-gui-3.0/src/engine）：
 *  - 装配编辑器里一页：用宿主的「光与粒子」整页（engine/pages/fx），在真实的舞台上摆灯、调
 *    受光挡光、调画面，和粒子共用一页。选着角色调的是它身上的，选着舞台调的是整个场景。
 *    那一页从运行时句柄的 `model`（model.js）读数据的样子；
 *  - 角色上两节：「灯」（这个角色身上有哪几盏，一盏一行）和「受光与挡光」（一份，一句摘要）。
 *    两节都只是登记和摘要 —— 宿主按「注册了哪些节」列东西的地方（角色栏的摘要、智能体的装配文件）
 *    靠它认得这些数据；细的只在光与粒子页调；
 *  - 舞台栏里一节「光照」：总开关，和现在是什么风格（点它去那一页调）；
 *  - 调试面板里一栏。
 */

const TINT = '#ffd34d';

/** 现在是哪个风格：内置的、自己存的都认；逐项调过、对不上哪个就是「自定义」。 */
const styleName = d => {
    const style = findStyle(d.style, d.styles);
    if (!style) {
        return uiText('自定义');
    }
    // 内置风格的名字按界面语言说；自己存的是用户起的名字，原样
    return SCENE_STYLES.includes(style) ? uiText(style.label) : style.label;
};

/** 挡光那一项在摘要里的叫法，和光与粒子页那一行同词。 */
const CAST = {auto: '自动挡光', wall: '墙体', object: '物体', none: '不挡光'};

/** 受光挡光的一句摘要：「受光 · 物体」「远景 · 墙体」「不受光 · 不挡光」。 */
const materialSummary = d => {
    const receive = Number(d.receive) === 0 ? '不受光' : (Number(d.receiveLights) < 100 ? '远景' : '受光');
    return [receive, CAST[d.cast] ?? CAST.auto].map(word => uiText(word)).join(' · ');
};

const openPage = () => globalThis.__gandi3OpenRigPage?.(EXTENSION_ID);

export function installLightingEditor (getHandle) {
    installEditorSide({
        id: EXTENSION_ID,
        name: EXTENSION_NAME,
        description: '点光、聚光、日月光，软阴影与法线贴图，横版和俯视都能用',
        // 这一半界面上的字的译文：宿主收下，画的时候按界面语言查
        messages: {en: EDITOR_EN},
        setup (ctx) {
            ctx.registerRigPage({label: '光照', order: 1, tint: TINT, host: 'lighting'});

            /* ---- 角色上的灯：一盏一行。行是宿主画的摘要，改它们去光与粒子页 ---- */
            ctx.registerObjectSection({
                id: LIGHT_NS,
                title: '灯',
                tint: TINT,
                many: true,
                itemName: '灯',
                defaults: LIGHT_DEFAULTS,
                summary: d => uiText(d.on === false ? '关' : (d.type === 'spot' ? '聚光' : '点光')),
                rows: []
            });

            /* ---- 角色的受光与挡光：一份（物体 → 文件夹 → 造型逐层覆盖）。这里只有一句摘要和去那一页的钮 ---- */
            ctx.registerObjectSection({
                id: MATERIAL_NS,
                title: '受光与挡光',
                tint: TINT,
                defaults: MATERIAL_DEFAULTS,
                summary: materialSummary,
                rows: [
                    {kind: 'button', label: '在光与粒子页里调', onClick: openPage}
                ]
            });

            /* ---- 舞台栏：总开关和现在的风格，细调在光与粒子页（选着舞台时就是场景那一层） ---- */
            ctx.registerSceneSection({
                id: SCENE_NS,
                title: '光照',
                tint: TINT,
                defaults: SCENE_DEFAULTS,
                summary: d => (d.on === false ? uiText('关') : styleName(d)),
                rows: [
                    {kind: 'switch', key: 'on', label: '光照'},
                    {
                        kind: 'group',
                        label: '风格',
                        children: [{
                            kind: 'mount',
                            // 一颗写着风格名的按钮：数据变了自己换字，点它打开场景的光与粒子页
                            render: (host, api) => {
                                const button = document.createElement('button');
                                button.type = 'button';
                                button.className = 'eng-btn';
                                const paint = d => {
                                    button.textContent = `${styleName({...SCENE_DEFAULTS, ...d})} ›`;
                                };
                                paint(api.data());
                                button.addEventListener('click', openPage);
                                host.append(button);
                                const off = api.onData(paint);
                                return () => {
                                    off?.();
                                    button.remove();
                                };
                            }
                        }]
                    }
                ]
            });

            /* ---- 调试 ---- */
            ctx.registerDebugRow({
                id: 'lighting',
                label: '光照',
                tint: TINT,
                sample: () => {
                    const pipeline = getHandle()?.lighting?.pipeline;
                    if (!pipeline) {
                        return {ms: 0, note: uiText('未启动')};
                    }
                    if (!pipeline.supported) {
                        return {ms: 0, note: uiText('这个浏览器不支持')};
                    }
                    const s = pipeline.stats;
                    const ms = s.frames ? s.ms : 0;
                    return {ms, note: pipeline.enabled ? uiText('{drawn} / {lights} 盏灯在画', {drawn: s.drawn, lights: s.lights}) : uiText('关')};
                }
            });

            ctx.registerBlockCategory({id: EXTENSION_ID, label: '光照', tint: TINT, group: 'engine'});
        }
    });
}
