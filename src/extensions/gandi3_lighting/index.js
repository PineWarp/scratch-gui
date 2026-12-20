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
    {text: '手电筒', value: 'flashlight', color: [1, 0.9, 0.7], intensity: 200, radius: 300},
    {text: '火把', value: 'torch', color: [1, 0.6, 0.2], intensity: 150, radius: 200},
    {text: '蜡烛', value: 'candle', color: [1, 0.85, 0.5], intensity: 80, radius: 120},
    {text: '台灯', value: 'lamp', color: [0.9, 0.95, 1], intensity: 120, radius: 250},
    {text: '霓虹', value: 'neon', color: [1, 0.2, 0.8], intensity: 180, radius: 280},
    {text: '月光', value: 'moonlight', color: [0.7, 0.8, 1], intensity: 60, radius: 9999},
    {text: '自定义', value: 'custom', color: [1, 1, 1], intensity: 100, radius: 200}
];

const SCENE_STYLES = [
    {text: '正常', value: 'normal', ambient: [1, 1, 1], sky: [0, 0, 0]},
    {text: '夜景', value: 'night', ambient: [0.15, 0.15, 0.25], sky: [0.02, 0.02, 0.06]},
    {text: '黄昏', value: 'sunset', ambient: [0.6, 0.4, 0.2], sky: [0.8, 0.4, 0.15]},
    {text: '电影感', value: 'cinematic', ambient: [0.2, 0.2, 0.3], sky: [0.05, 0.05, 0.1]},
    {text: '恐怖', value: 'horror', ambient: [0.08, 0.08, 0.12], sky: [0.01, 0.01, 0.03]}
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
            name: EXTENSION_NAME,
            ...COLOR,
            blockIconURI: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA0MCA0MCI+PGNpcmNsZSBjeD0iMjAiIGN5PSIyMCIgcj0iMTUiIGZpbGw9IiM0ZjViZDUiLz48L3N2Zz4=',
            menuIconURI: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA0MCA0MCI+PGNpcmNsZSBjeD0iMjAiIGN5PSIyMCIgcj0iMTUiIGZpbGw9IiM0ZjViZDUiLz48L3N2Zz4=',
            blocks: [
                {
                    opcode: 'setStyle',
                    blockType: BlockType.COMMAND,
                    text: '把画面变成\n[STYLE]',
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
                    text: '让 [NAME]\n[ONOFF]',
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'lights'},
                        ONOFF: {type: ArgumentType.BOOLEAN, menu: 'switches', defaultValue: true}
                    }
                },
                {
                    opcode: 'setLight',
                    blockType: BlockType.COMMAND,
                    text: '把 [NAME] 的 [PROP]\n设为 [VALUE]',
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'lights'},
                        PROP: {type: ArgumentType.STRING, menu: 'lightProps', defaultValue: 'intensity'},
                        VALUE: {type: ArgumentType.NUMBER, defaultValue: 200}
                    }
                },
                {
                    opcode: 'flashLight',
                    blockType: BlockType.COMMAND,
                    text: '让 [NAME] 闪一下',
                    arguments: {NAME: {type: ArgumentType.STRING, menu: 'lights'}}
                },
                {
                    opcode: 'flashAt',
                    blockType: BlockType.COMMAND,
                    text: '在 x [X] y [Y]\n闪一下',
                    arguments: {
                        X: {type: ArgumentType.NUMBER, defaultValue: 0},
                        Y: {type: ArgumentType.NUMBER, defaultValue: 0}
                    }
                },
                {
                    opcode: 'flashScreen',
                    blockType: BlockType.COMMAND,
                    text: '画面闪一下',
                    arguments: {
                        COLOR: {type: ArgumentType.COLOR, defaultValue: 0xFFFFFF}
                    }
                },
                {
                    opcode: 'brightness',
                    blockType: BlockType.REPORTER,
                    text: '我这里的亮度',
                    disableMonitor: true,
                    arguments: {}
                },
                {
                    opcode: 'placeLight',
                    blockType: BlockType.COMMAND,
                    text: '在 x [X] y [Y]\n放一盏 [PRESET] 叫 [NAME]',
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
                    text: '把灯 [NAME] 移到\nx [X] y [Y]',
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'lights'},
                        X: {type: ArgumentType.NUMBER, defaultValue: 0},
                        Y: {type: ArgumentType.NUMBER, defaultValue: 0}
                    }
                },
                {
                    opcode: 'removeLight',
                    blockType: BlockType.COMMAND,
                    text: '删除灯 [NAME]',
                    arguments: {NAME: {type: ArgumentType.STRING, menu: 'lights'}}
                },
                {
                    opcode: 'changeLight',
                    blockType: BlockType.COMMAND,
                    text: '把 [NAME] 的 [PROP]\n增加 [VALUE]',
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'lights'},
                        PROP: {type: ArgumentType.STRING, menu: 'lightProps', defaultValue: 'intensity'},
                        VALUE: {type: ArgumentType.NUMBER, defaultValue: 50}
                    }
                },
                {
                    opcode: 'setLightColor',
                    blockType: BlockType.COMMAND,
                    text: '把 [NAME] 的颜色\n设为 [COLOR]',
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'lights'},
                        COLOR: {type: ArgumentType.COLOR, defaultValue: 0xFF5A4D}
                    }
                },
                {
                    opcode: 'setLightFlicker',
                    blockType: BlockType.COMMAND,
                    text: '把 [NAME] 的闪烁\n设为 [FLICKER]',
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'lights'},
                        FLICKER: {type: ArgumentType.NUMBER, menu: 'flickers', defaultValue: 0}
                    }
                },
                {
                    opcode: 'isLightOn',
                    blockType: BlockType.BOOLEAN,
                    text: '[NAME] 亮着？',
                    arguments: {NAME: {type: ArgumentType.STRING, menu: 'lights'}}
                },
                {
                    opcode: 'resetLight',
                    blockType: BlockType.COMMAND,
                    text: '把 [NAME] 恢复原样',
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
        const color = Cast.toRgbColorObject(args.COLOR);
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
        const color = Cast.toRgbColorObject(args.COLOR);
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
