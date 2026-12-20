import {createBlockText} from '@gandi-engine/fx-core/src/l10n.js';
import {EXTENSION_ID, ICON_DATA_URI} from './constants.js';
import {lightingBlocks, lightingMethods} from './blocks.js';
import {createLightRig, createMaterialRig} from './rig.js';
import {LightingRuntime} from './runtime.js';
import {LIGHTING_MODEL} from './model.js';
import {EN} from './l10n-en.js';

/* 引擎积木共用一族底色：石板色，各自只留分类图标那一点色相。 */
const ENGINE_COLOURS = {color1: '#4f5bd5', color2: '#4450bd', color3: '#3944a3'};

const RUNTIME_KEY = Symbol.for('gandi.lighting.runtime');

/**
 * 光照扩展：VM 那一半。
 *
 * 画光的是渲染器（scratch-render 的 renderer.lighting）；这里只把物体上的灯和材质、舞台上的
 * 场景设置每步汇总过去（runtime.js），再把积木接上。编辑器那一半在 editor.js，由 index.js 装。
 *
 * 每一步（AFTER_EXECUTE，紧接着就是 renderer.draw）的顺序是定死的：先跑渐变 → 再把角色身上的灯
 * 和材质同步到这一帧的位置 → 最后汇总交给渲染器。所以两个 rig 都是手动刷的：各挂各的事件的话，
 * 谁先谁后取决于注册顺序，灯会慢角色一帧。
 */
export class GandiLightingExtension {
    constructor (runtime) {
        this.runtime = runtime;
        this.lastError = '';
        this.t = createBlockText(runtime, {en: EN});

        // 同一个 runtime 上重装（热替换、重新加载扩展）：先把上一份拆掉，别叠两层
        runtime[RUNTIME_KEY]?.dispose();
        this.lighting = new LightingRuntime(runtime);
        this.lightRig = createLightRig(runtime, this.lighting);
        this.materialRig = createMaterialRig(runtime, this.lighting);
        this.lighting.attach({lightRig: this.lightRig, materialRig: this.materialRig});

        const step = () => {
            try {
                this.lighting.beginStep();
                this.lightRig.refresh();
                this.materialRig.refresh();
                this.lighting.flush();
            } catch (error) {
                // 一步出错不能把后面的每一步都带倒；同一句错只报一次
                const message = String(error?.message || error);
                if (message !== this.lastError) {
                    this.lastError = message;
                    console.error('[lighting] 这一步出错', error);
                }
            }
        };
        runtime.on('AFTER_EXECUTE', step);

        const dispose = () => {
            runtime.off('AFTER_EXECUTE', step);
            this.lightRig.dispose();
            this.materialRig.dispose();
            this.lighting.dispose();
            if (runtime[RUNTIME_KEY] === handle) {
                delete runtime[RUNTIME_KEY];
            }
        };
        // model：编辑器（宿主画的「光与粒子」页）从这里读数据的样子、预设和风格；
        // lighting 上有给它悬停预览用的 previewLight / previewScene
        const handle = {dispose, lighting: this.lighting, extension: this, model: LIGHTING_MODEL};
        runtime[RUNTIME_KEY] = handle;
        globalThis.__gandiLighting = handle;
        runtime.on('RUNTIME_DISPOSED', dispose);
    }

    getInfo () {
        const {blocks, menus} = lightingBlocks(this);
        return {
            id: EXTENSION_ID,
            // 积木栏里的分类名：两个字，引擎组里三个分类并排。扩展库卡片上的全名在 index.js 的 l10n 里。
            // （下拉里的「光照」译成小写的 lighting，分类名要大写开头，所以这里单独写）
            name: this.t('光照') === '光照' ? '光照' : 'Lighting',
            ...ENGINE_COLOURS,
            menuIconURI: ICON_DATA_URI,
            blockIconURI: ICON_DATA_URI,
            blocks,
            menus
        };
    }
}

Object.assign(GandiLightingExtension.prototype, lightingMethods);

/**
 * 给 CLI / 智能体看的：这个角色身上此刻亮着哪些灯、在哪、多亮（gandi state --engine，见 gandi-gui-3.0 agent/runner.ts）。
 * 积木读得到的值不重复；这里是挂点算完之后的真实位置和开关。
 */
GandiLightingExtension.prototype.agentState = function (target) {
    const lights = [];
    for (const record of this.lighting.rigLights.values()) {
        if (record.target !== target) continue;
        const d = record.data ?? {};
        lights.push({name: d.name, type: d.type, on: d.on !== false, x: Math.round(record.x), y: Math.round(record.y),
            ...(d.intensity !== undefined ? {intensity: d.intensity} : {}), ...(d.radius !== undefined ? {radius: d.radius} : {}),
            ...(d.type === 'spot' && d.direction !== undefined ? {direction: d.direction} : {})});
    }
    return lights.length ? {lights} : null;
};

export const extension = GandiLightingExtension;
