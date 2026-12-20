import {getRegistry} from '@gandi-engine/fx-core/src/registry.js';
import {ParticleController} from './controller.js';
import {createBlockText} from '@gandi-engine/fx-core/src/l10n.js';
import {ID, LIMITS} from './config.js';
import {icon_namespaceObject as icon} from './assets/icon.svg.js';
import {particleBlocks, particleMethods} from './blocks.js';
import {EN} from './blocks-en.js';
import {createEmitterRig, createSceneEmitters, migrateStoredEmitters, EMITTER_DEFAULTS, SCENE_EMITTER_DEFAULTS, SCENE_DEFAULTS, TUNE_KEYS,
    RUNTIME_EMITTERS} from './rig.js';
import {EFFECT_VERSION} from './effect-doc.js';
import {ParticlePreview, renderThumbnail, renderLayerIcon} from './preview.js';
import {effectToAsset} from './effect-doc.js';

/* 引擎积木共用一族底色。 */
const ENGINE_COLOURS = {color1: '#d6336c', color2: '#bf2a5e', color3: '#a62350'};

/**
 * 粒子扩展：VM 那一半。控制器是引擎；发射器（角色身上的、场景里的、积木放的）每帧在模拟之前同步进去；
 * 积木接在这三样上。编辑器那一半在 editor.js。
 */
export class GandiParticlesExtension {
    constructor (runtime) {
        this.runtime = runtime;
        getRegistry(runtime).getCapability('particles')?.dispose();
        this.controller = new ParticleController(runtime);
        const controller = this.controller;
        this.text = createBlockText(runtime, {en: EN});
        this.sceneEmitters = createSceneEmitters(runtime, controller);
        this.emitterRig = createEmitterRig(runtime, controller, this.sceneEmitters);
        // 积木这一帧的活：正在走的渐变、等发射器建好再发的命令、等效果放完的脚本（blocks.js）
        this.fades = [];
        this.pending = [];
        this.waiting = [];
        /*
         * 同步排在模拟前面（控制器 tick 里调）：先把渐变走一步，再把发射器摆到这一帧的位置、把积木这一帧放的
         * 建出来，然后才模拟。角色身上的在场景里的前面：它「消失时」要往场景里放一个，同一帧就能建出来。
         */
        controller.beforeStep.push(() => this.stepBefore(), this.emitterRig.refresh, this.sceneEmitters.step, () => this.stepAfter());
        controller.sceneEmitters = this.sceneEmitters;
        controller.emitterRig = this.emitterRig;
        controller.onNotify = list => this.dispatchNotify(list);
        const onStop = () => this.stopRuntime();
        runtime.on?.('PROJECT_STOP_ALL', onStop);
        runtime.on?.('PROJECT_START', onStop);
        // 切到一个场景、重新开始本场景（发这个事件时前台已经是它）：它从头开始，上一轮积木改的不留
        const onSwitched = () => this.restartScene(controller.foregroundStage());
        runtime.on?.('SCENE_SWITCHED', onSwitched);
        /** 给光与粒子页：发射器的默认值和新建一条（宿主不用自己写死两份）。 */
        controller.model = {
            version: EFFECT_VERSION,
            defaults: {emitter: EMITTER_DEFAULTS, sceneEmitter: SCENE_EMITTER_DEFAULTS, scene: SCENE_DEFAULTS},
            fresh: {
                emitter: effect => ({...EMITTER_DEFAULTS, effect: String(effect || EMITTER_DEFAULTS.effect)}),
                sceneEmitter: effect => ({...SCENE_EMITTER_DEFAULTS, effect: String(effect || SCENE_EMITTER_DEFAULTS.effect)})
            },
            tune: TUNE_KEYS,
            when: {emitter: ['always', 'moving', 'appear', 'disappear', 'manual'], sceneEmitter: ['always', 'manual']},
            order: {emitter: ['front', 'back'], sceneEmitter: ['front', 'back', 'screen']},
            limits: {particles: LIMITS.particles, effects: LIMITS.assets, layers: LIMITS.assetEmitters, placed: RUNTIME_EMITTERS}
        };
        // 文档（效果）和引擎里的资源都认
        const assetFrom = effect => (typeof effect === 'string' ? controller._asset(effect) :
            effect && Array.isArray(effect.layers) ? effectToAsset(effect) : effect);
        // 粒子编辑器（宿主那边）拿控制器时顺带拿到预览和缩略图：它们要和舞台同一份着色器与模拟代码
        controller.createPreview = canvas => new ParticlePreview(canvas, {hostRuntime: runtime});
        /** 效果的静帧（深色底）：给 id、文档、资源都行。→ Promise<dataURL> */
        controller.thumbnail = (effect, size) => renderThumbnail(assetFrom(effect), {size, hostRuntime: runtime});
        /** 一层的小图标：这一层的一颗粒子放大了画。layer 是文档里的层，effect 是它所在的效果（可省）。→ Promise<dataURL> */
        controller.layerIcon = (layer, size, effect) => renderLayerIcon(layer, {size, hostRuntime: runtime, effect});
        /**
         * 在舞台上放一次（和积木「在 x y 播放」同一个入口）：没名字、放完自己没。
         * options：{x, y, direction, size, color, opacity, amount, params, order}。作品停着时也能放（编辑器里悬停预览）。
         */
        controller.play = (effect, options = {}) => {
            const id = typeof effect === 'string' ? effect : effect?.id;
            controller.wake();
            // silent：这是放出来看一眼的，效果里的「通知积木」不起帽子
            return this.sceneEmitters.place({...options, effect: id, name: '', silent: true});
        };
        // 读档（和刚装上扩展）时把旧形状的发射器条目换成 v2
        const migrate = () => {
            try {
                migrateStoredEmitters(runtime, controller);
            } catch (error) {
                console.warn('[particles] 旧发射器迁移失败', error);
            }
        };
        runtime.on?.('PROJECT_LOADED', migrate);
        migrate();
        const dispose = controller.dispose.bind(controller);
        controller.dispose = () => {
            runtime.off?.('PROJECT_LOADED', migrate);
            runtime.off?.('PROJECT_STOP_ALL', onStop);
            runtime.off?.('PROJECT_START', onStop);
            runtime.off?.('SCENE_SWITCHED', onSwitched);
            this.stopRuntime();
            this.emitterRig.dispose();
            this.sceneEmitters.dispose();
            dispose();
        };
    }

    getInfo () {
        const {blocks, menus} = particleBlocks(this);
        return {
            id: ID,
            name: this.text('粒子'),
            ...ENGINE_COLOURS,
            menuIconURI: icon,
            blockIconURI: icon,
            blocks,
            menus
        };
    }
}

Object.assign(GandiParticlesExtension.prototype, particleMethods);
