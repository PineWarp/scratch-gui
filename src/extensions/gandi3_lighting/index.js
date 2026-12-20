/**
 * Gandi 3 光照扩展 —— 移植到 scratch-gui 作为内置扩展。
 * 积木逻辑 + 运行时状态机，渲染由 scratch-render 的 LightingPipeline 负责。
 */

const ArgumentType = require('scratch-vm/src/extension-support/argument-type');
const BlockType = require('scratch-vm/src/extension-support/block-type');
const TargetType = require('scratch-vm/src/extension-support/target-type');
const Cast = require('scratch-vm/src/util/cast');
const formatMessage = require('format-message');

const EXTENSION_ID = 'gandi3Lighting';
const EXTENSION_NAME = '光照';

const COLOR = {
    color1: '#4f5bd5',
    color2: '#4450bd',
    color3: '#3944a3'
};

const LIGHT_PRESETS = [
    {label: '手电筒', id: 'flashlight', color: [1, 0.9, 0.7], intensity: 200, radius: 300},
    {label: '火把', id: 'torch', color: [1, 0.6, 0.2], intensity: 150, radius: 200},
    {label: '蜡烛', id: 'candle', color: [1, 0.85, 0.5], intensity: 80, radius: 120},
    {label: '台灯', id: 'lamp', color: [0.9, 0.95, 1], intensity: 120, radius: 250},
    {label: '霓虹', id: 'neon', color: [1, 0.2, 0.8], intensity: 180, radius: 280},
    {label: '月光', id: 'moonlight', color: [0.7, 0.8, 1], intensity: 60, radius: 9999},
    {label: '自定义', id: 'custom', color: [1, 1, 1], intensity: 100, radius: 200}
];

const SCENE_STYLES = [
    {label: '正常', id: 'normal', ambient: [1, 1, 1], sky: [0, 0, 0]},
    {label: '夜景', id: 'night', ambient: [0.15, 0.15, 0.25], sky: [0.02, 0.02, 0.06]},
    {label: '黄昏', id: 'sunset', ambient: [0.6, 0.4, 0.2], sky: [0.8, 0.4, 0.15]},
    {label: '电影感', id: 'cinematic', ambient: [0.2, 0.2, 0.3], sky: [0.05, 0.05, 0.1]},
    {label: '恐怖', id: 'horror', ambient: [0.08, 0.08, 0.12], sky: [0.01, 0.01, 0.03]}
];

const SWITCHES = [{text: '打开', value: 'on'}, {text: '关闭', value: 'off'}];
const LIGHT_PROPS = [
    {text: '强度', value: 'intensity'},
    {text: '半径', value: 'radius'},
    {text: '高度', value: 'height'},
    {text: '衰减', value: 'falloff'},
    {text: '光晕', value: 'halo'}
];
const FLICKERS = [
    {text: '不闪', value: 0},
    {text: '微闪', value: 0.1},
    {text: '火把闪', value: 0.3},
    {text: '电灯闪', value: 0.8}
];

class Gandi3LightingExtension {
    constructor (runtime) {
        this.runtime = runtime;
        this._lights = new Map();
        this._sceneStyle = 'normal';
        this._flickerTime = 0;
        this._enabled = false;
    }

    getInfo () {
        return {
            id: EXTENSION_ID,
            name: formatMessage({message: EXTENSION_NAME, locale: runtime => runtime.locale}),
            ...COLOR,
            blocks: [
                {
                    opcode: 'setStyle',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '把画面变成 [STYLE]', locale: runtime => runtime.locale}),
                    arguments: {
                        STYLE: {
                            type: ArgumentType.STRING,
                            menu: 'styles',
                            defaultValue: 'night'
                        }
                    }
                },
                {
                    opcode: 'switchLight',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '让 [NAME] [ONOFF]', locale: runtime => runtime.locale}),
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'lights'},
                        ONOFF: {type: ArgumentType.BOOLEAN, menu: 'switches', defaultValue: true}
                    }
                },
                {
                    opcode: 'setLight',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '把 [NAME] 的 [PROP] 设为 [VALUE]', locale: runtime => runtime.locale}),
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'lights'},
                        PROP: {type: ArgumentType.STRING, menu: 'lightProps', defaultValue: 'intensity'},
                        VALUE: {type: ArgumentType.NUMBER, defaultValue: 200}
                    }
                },
                {
                    opcode: 'flashLight',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '让 [NAME] 闪一下', locale: runtime => runtime.locale}),
                    arguments: {NAME: {type: ArgumentType.STRING, menu: 'lights'}}
                },
                {
                    opcode: 'flashAt',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '在 x [X] y [Y] 闪一下', locale: runtime => runtime.locale}),
                    arguments: {
                        X: {type: ArgumentType.NUMBER, defaultValue: 0},
                        Y: {type: ArgumentType.NUMBER, defaultValue: 0}
                    }
                },
                {
                    opcode: 'flashScreen',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '画面闪一下', locale: runtime => runtime.locale}),
                    arguments: {
                        COLOR: {type: ArgumentType.COLOR, defaultValue: 0xFFFFFF}
                    }
                },
                {
                    opcode: 'brightness',
                    blockType: BlockType.REPORTER,
                    text: formatMessage({message: '我这里的亮度', locale: runtime => runtime.locale}),
                    disableMonitor: true,
                    arguments: {}
                },
                {
                    opcode: 'placeLight',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '在 x [X] y [Y] 放一盏 [PRESET] 叫 [NAME]', locale: runtime => runtime.locale}),
                    arguments: {
                        X: {type: ArgumentType.NUMBER, defaultValue: 0},
                        Y: {type: ArgumentType.NUMBER, defaultValue: 0},
                        PRESET: {type: ArgumentType.STRING, menu: 'presets', defaultValue: 'flashlight'},
                        NAME: {type: ArgumentType.STRING, defaultValue: '灯1'}
                    }
                },
                {
                    opcode: 'moveLight',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '把灯 [NAME] 移到 x [X] y [Y]', locale: runtime => runtime.locale}),
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'lights'},
                        X: {type: ArgumentType.NUMBER, defaultValue: 0},
                        Y: {type: ArgumentType.NUMBER, defaultValue: 0}
                    }
                },
                {
                    opcode: 'removeLight',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '删除灯 [NAME]', locale: runtime => runtime.locale}),
                    arguments: {NAME: {type: ArgumentType.STRING, menu: 'lights'}}
                },
                {
                    opcode: 'changeLight',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '把 [NAME] 的 [PROP] 增加 [VALUE]', locale: runtime => runtime.locale}),
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'lights'},
                        PROP: {type: ArgumentType.STRING, menu: 'lightProps', defaultValue: 'intensity'},
                        VALUE: {type: ArgumentType.NUMBER, defaultValue: 50}
                    }
                },
                {
                    opcode: 'setLightColor',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '把 [NAME] 的颜色设为 [COLOR]', locale: runtime => runtime.locale}),
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'lights'},
                        COLOR: {type: ArgumentType.COLOR, defaultValue: 0xFF5A4D}
                    }
                },
                {
                    opcode: 'setLightFlicker',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '把 [NAME] 的闪烁设为 [FLICKER]', locale: runtime => runtime.locale}),
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'lights'},
                        FLICKER: {type: ArgumentType.NUMBER, menu: 'flickers', defaultValue: 0}
                    }
                },
                {
                    opcode: 'isLightOn',
                    blockType: BlockType.BOOLEAN,
                    text: formatMessage({message: '[NAME] 亮着？', locale: runtime => runtime.locale}),
                    arguments: {NAME: {type: ArgumentType.STRING, menu: 'lights'}}
                },
                {
                    opcode: 'resetLight',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '把 [NAME] 恢复原样', locale: runtime => runtime.locale}),
                    arguments: {NAME: {type: ArgumentType.STRING, menu: 'lights'}}
                }
            ],
            menus: {
                styles: {acceptReporters: true, items: SCENE_STYLES.map(s => ({text: s.label, value: s.id}))},
                lights: {acceptReporters: true, items: 'lightMenu'},
                presets: {acceptReporters: true, items: LIGHT_PRESETS.map(p => ({text: p.label, value: p.id}))},
                switches: {items: SWITCHES},
                lightProps: {items: LIGHT_PROPS},
                flickers: {items: FLICKERS}
            }
        };
    }

    lightMenu () {
        const names = [...this._lights.keys()];
        if (names.length === 0) return [{text: '（还没有灯）', value: ''}];
        return names.map(name => ({text: name, value: name}));
    }

    _getLight (name) {
        return this._lights.get(name);
    }

    _syncLights () {
        const renderer = this.runtime.renderer;
        if (!renderer || !renderer.lighting || !renderer.lighting.active) return;
        const lights = [];
        for (const [name, light] of this._lights) {
            if (light.on) {
                lights.push({
                    type: 'point',
                    x: light.x,
                    y: light.y,
                    color: light.color,
                    intensity: light.intensity,
                    radius: light.radius,
                    falloff: light.falloff || 2,
                    height: light.height || 0,
                    halo: light.halo || 0,
                    flicker: light.flicker || 0,
                    owner: name
                });
            }
        }
        renderer.lighting.setLights(lights);
    }

    _applySceneStyle () {
        const renderer = this.runtime.renderer;
        if (!renderer || !renderer.lighting || !renderer.lighting.active) return;
        const style = SCENE_STYLES.find(s => s.id === this._sceneStyle) || SCENE_STYLES[0];
        renderer.lighting.setScene({
            ambient: style.ambient,
            sky: style.sky
        });
    }

    setStyle (args) {
        this._sceneStyle = args.STYLE;
        this._applySceneStyle();
    }

    switchLight (args) {
        const light = this._getLight(args.NAME);
        if (!light) return;
        light.on = args.ONOFF;
        this._syncLights();
    }

    setLight (args) {
        const light = this._getLight(args.NAME);
        if (!light) return;
        const prop = args.PROP;
        const value = Cast.toNumber(args.VALUE);
        if (prop === 'intensity') light.intensity = value;
        else if (prop === 'radius') light.radius = value;
        else if (prop === 'height') light.height = value;
        else if (prop === 'falloff') light.falloff = value;
        else if (prop === 'halo') light.halo = value;
        this._syncLights();
    }

    changeLight (args) {
        const light = this._getLight(args.NAME);
        if (!light) return;
        const prop = args.PROP;
        const delta = Cast.toNumber(args.VALUE);
        if (prop === 'intensity') light.intensity = Math.max(0, light.intensity + delta);
        else if (prop === 'radius') light.radius = Math.max(0, light.radius + delta);
        else if (prop === 'height') light.height = Math.max(0, light.height + delta);
        else if (prop === 'halo') light.halo = Math.max(0, light.halo + delta);
        this._syncLights();
    }

    setLightColor (args) {
        const light = this._getLight(args.NAME);
        if (!light) return;
        const color = Cast.toRgbColor(args.COLOR);
        light.color = color;
        this._syncLights();
    }

    setLightFlicker (args) {
        const light = this._getLight(args.NAME);
        if (!light) return;
        light.flicker = Cast.toNumber(args.FLICKER);
    }

    flashLight (args) {
        const light = this._getLight(args.NAME);
        if (!light) return;
        light._flashTime = 0.3;
        light._flashIntensity = 1.5;
    }

    flashAt (args) {
        const x = Cast.toNumber(args.X);
        const y = Cast.toNumber(args.Y);
        const renderer = this.runtime.renderer;
        if (!renderer || !renderer.lighting || !renderer.lighting.active) return;
        const flash = {
            type: 'point',
            x, y,
            color: [1, 0.9, 0.7],
            intensity: 300,
            radius: 200,
            falloff: 2,
            height: 0,
            owner: '_flash_'
        };
        renderer.lighting.setLights([flash]);
        setTimeout(() => this._syncLights(), 200);
    }

    flashScreen (args) {
        const color = Cast.toRgbColor(args.COLOR);
        const renderer = this.runtime.renderer;
        if (!renderer || !renderer.lighting || !renderer.lighting.active) return;
        renderer.lighting.setScene({sky: color});
        setTimeout(() => this._applySceneStyle(), 150);
    }

    brightness () {
        const renderer = this.runtime.renderer;
        if (!renderer || !renderer.lighting || !renderer.lighting.active) return 0;
        const target = this.runtime.getEditingTarget();
        if (!target || !target.isStage) {
            const pos = target.drawableID ? renderer.getBounds(target.drawableID) : null;
            if (pos) {
                const cx = (pos.left + pos.right) / 2;
                const cy = (pos.top + pos.bottom) / 2;
                return renderer.lighting.brightnessAt ? renderer.lighting.brightnessAt(cx, cy) : 50;
            }
        }
        return 50;
    }

    placeLight (args) {
        const name = args.NAME || `灯${this._lights.size + 1}`;
        const preset = LIGHT_PRESETS.find(p => p.id === args.PRESET) || LIGHT_PRESETS[0];
        const x = Cast.toNumber(args.X);
        const y = Cast.toNumber(args.Y);
        this._lights.set(name, {
            name,
            on: true,
            x, y,
            color: preset.color,
            intensity: preset.intensity,
            radius: preset.radius,
            falloff: 2,
            height: 0,
            halo: 0,
            flicker: 0
        });
        this._syncLights();
    }

    moveLight (args) {
        const light = this._getLight(args.NAME);
        if (!light) return;
        light.x = Cast.toNumber(args.X);
        light.y = Cast.toNumber(args.Y);
        this._syncLights();
    }

    removeLight (args) {
        this._lights.delete(args.NAME);
        this._syncLights();
    }

    isLightOn (args) {
        const light = this._getLight(args.NAME);
        return light ? light.on : false;
    }

    resetLight (args) {
        this._lights.delete(args.NAME);
        this._syncLights();
    }
}

module.exports = Gandi3LightingExtension;
