import {installEditorSide} from '@gandi-engine/fx-core/src/host.js';
import {EMITTER_NS, EMITTER_DEFAULTS, effectOf} from './rig.js';
import {ID, NAME} from './config.js';
import {uiText} from '@gandi-engine/fx-core/src/l10n.js';
import {EDITOR_EN} from './editor-en.js';

/**
 * 粒子在编辑器里长出来的部分，全部走宿主的 EngineContext（gandi-gui-3.0/src/engine）：
 *  - 装配编辑器里一页：用宿主的「光与粒子」整页（engine/pages/fx），在真实的舞台上挂发射器，
 *    和光照共用一页。选着角色挂在它身上，选着舞台摆在场景里；
 *  - 角色栏里一节「发射器」：这个角色身上有哪几个，每个一行，带一颗「编辑效果」；细的去那一页调；
 *  - 调试面板里一栏、积木分类进「引擎」组。
 *
 * 效果本身（粒子长什么样）在粒子编辑器里做，那是宿主的另一块界面（gandi-gui-3.0/src/particles）。
 */

const TINT = '#ff9a4d';

/** 「什么时候发」在摘要里的叫法，和光与粒子页那一行同词。 */
const WHEN = {always: '一直', moving: '移动时', appear: '出现时', disappear: '消失时', manual: '等积木'};

export function installParticlesEditor (getController) {
    installEditorSide({
        id: ID,
        name: NAME,
        description: '发射器、拖尾、弹幕，和光照联动',
        // 这一半界面上的字的译文：宿主收下，画的时候按界面语言查
        messages: {en: EDITOR_EN},
        setup (ctx) {
            ctx.registerRigPage({label: '粒子', order: 2, tint: TINT, host: 'particles'});

            /** 这个发射器用的效果叫什么；效果被删掉了就照实说（那个发射器什么都不发）。 */
            const effectName = d => {
                const c = getController();
                if (!c) {
                    return String(d.effect ?? '');
                }
                return effectOf(c, d.effect)?.name ?? uiText('效果不见了');
            };

            /* ---- 角色栏：这个角色身上的发射器，每个一行。行是宿主画的摘要，改它们去光与粒子页 ---- */
            ctx.registerObjectSection({
                id: EMITTER_NS,
                title: '发射器',
                tint: TINT,
                many: true,
                itemName: '发射器',
                defaults: EMITTER_DEFAULTS,
                summary: d => (d.on === false ? uiText('关') : [effectName(d), WHEN[d.when] && uiText(WHEN[d.when])].filter(Boolean).join(' · ')),
                // 每一行右边的「编辑效果」：打开这一个用的效果；是内置模板的话粒子编辑器会另存一份，这一个改用那份
                itemAction: {
                    label: '编辑效果',
                    title: '在粒子编辑器里打开这个发射器用的效果',
                    run: (item, {update}) => globalThis.__gandi3Particles?.open?.(item.effect, {onFork: id => update({effect: id})})
                },
                rows: []
            });

            ctx.registerDebugRow({
                id: 'particles',
                label: '粒子',
                tint: TINT,
                sample: () => {
                    const c = getController();
                    if (!c) {
                        return {ms: 0, note: uiText('未启动')};
                    }
                    const perf = c.performanceStatus?.() || {};
                    const total = c.total();
                    const cap = c.state.maximum;
                    return {
                        ms: Number(perf.frameMs ?? perf.ms ?? perf.cpuMs ?? 0),
                        note: uiText('{total} 个 · 上限 {cap} · {emitters} 个发射器', {total, cap, emitters: c.emitters.size}),
                        advice: total > cap * 0.9 ? {text: uiText('粒子数快到上限了'), fix: uiText('降低速率或缩短寿命')} : null
                    };
                }
            });

            ctx.registerBlockCategory({id: ID, label: '粒子', tint: TINT, group: 'engine'});
        }
    });
}
