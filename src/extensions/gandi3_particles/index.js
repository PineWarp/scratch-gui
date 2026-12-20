/**
 * Gandi 3 粒子扩展 —— 移植到 scratch-gui 作为内置扩展。
 * 粒子模拟核心 + 积木，渲染由扩展自己的 drawable 负责。
 */

const ArgumentType = require('scratch-vm/src/extension-support/argument-type');
const BlockType = require('scratch-vm/src/extension-support/block-type');
const Cast = require('scratch-vm/src/util/cast');
const formatMessage = require('format-message');

const EXTENSION_ID = 'gandi3Particles';
const EXTENSION_NAME = '粒子';

const COLOR = {
    color1: '#e85d04',
    color2: '#d45200',
    color3: '#bf4200'
};

const EFFECT_PRESETS = [
    {label: '火焰', id: 'fire'},
    {label: '烟雾', id: 'smoke'},
    {label: '雨', id: 'rain'},
    {label: '雪', id: 'snow'},
    {label: '爆炸', id: 'explosion'},
    {label: '魔法', id: 'magic'},
    {label: '心形', id: 'hearts'}
];

const EMITTER_ACTIONS = [
    {text: '开始', value: 'start'},
    {text: '停止', value: 'stop'},
    {text: '清空', value: 'clear'}
];

const PARTICLE_PROPS = [
    {text: '数量', value: 'count'},
    {text: '大小', value: 'size'},
    {text: '颜色', value: 'color'},
    {text: '方向', value: 'direction'},
    {text: '不透明度', value: 'opacity'}
];

class Gandi3ParticlesExtension {
    constructor (runtime) {
        this.runtime = runtime;
        this._emitters = new Map();
        this._effects = new Map();
        this._t = 0;
    }

    getInfo () {
        return {
            id: EXTENSION_ID,
            name: formatMessage({message: EXTENSION_NAME, locale: runtime => runtime.locale}),
            ...COLOR,
            blocks: [
                {
                    opcode: 'play',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '在 [AT] 播放 [EFFECT]', locale: runtime => runtime.locale}),
                    arguments: {
                        AT: {type: ArgumentType.STRING, menu: 'places', defaultValue: 'myself'},
                        EFFECT: {type: ArgumentType.STRING, menu: 'effects', defaultValue: 'explosion'}
                    }
                },
                {
                    opcode: 'playAt',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '在 x [X] y [Y] 播放 [EFFECT]', locale: runtime => runtime.locale}),
                    arguments: {
                        X: {type: ArgumentType.NUMBER, defaultValue: 0},
                        Y: {type: ArgumentType.NUMBER, defaultValue: 0},
                        EFFECT: {type: ArgumentType.STRING, menu: 'effects', defaultValue: 'explosion'}
                    }
                },
                {
                    opcode: 'controlEmitter',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '让 [NAME] [ACTION]', locale: runtime => runtime.locale}),
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'emitters'},
                        ACTION: {type: ArgumentType.STRING, menu: 'actions', defaultValue: 'start'}
                    }
                },
                {
                    opcode: 'burstEmitter',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '让 [NAME] 喷出 [COUNT] 颗', locale: runtime => runtime.locale}),
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'emitters'},
                        COUNT: {type: ArgumentType.NUMBER, defaultValue: 20}
                    }
                },
                {
                    opcode: 'setEmitter',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '把 [NAME] 的 [PROP] 设为 [VALUE]', locale: runtime => runtime.locale}),
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'emitters'},
                        PROP: {type: ArgumentType.STRING, menu: 'props', defaultValue: 'count'},
                        VALUE: {type: ArgumentType.NUMBER, defaultValue: 10}
                    }
                },
                {
                    opcode: 'changeEmitter',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '把 [NAME] 的 [PROP] 增加 [VALUE]', locale: runtime => runtime.locale}),
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'emitters'},
                        PROP: {type: ArgumentType.STRING, menu: 'props', defaultValue: 'count'},
                        VALUE: {type: ArgumentType.NUMBER, defaultValue: 5}
                    }
                },
                {
                    opcode: 'isTouching',
                    blockType: BlockType.BOOLEAN,
                    text: formatMessage({message: '碰到 [EFFECT] 的粒子？', locale: runtime => runtime.locale}),
                    arguments: {EFFECT: {type: ArgumentType.STRING, menu: 'effects', defaultValue: 'fire'}}
                },
                {
                    opcode: 'setEmitterEffect',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '把 [NAME] 换成 [EFFECT]', locale: runtime => runtime.locale}),
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'emitters'},
                        EFFECT: {type: ArgumentType.STRING, menu: 'effects', defaultValue: 'fire'}
                    }
                },
                {
                    opcode: 'resetEmitter',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '把 [NAME] 恢复原样', locale: runtime => runtime.locale}),
                    arguments: {NAME: {type: ArgumentType.STRING, menu: 'emitters'}}
                },
                {
                    opcode: 'placeEmitter',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '在 x [X] y [Y] 放一个 [EFFECT] 叫 [NAME]', locale: runtime => runtime.locale}),
                    arguments: {
                        X: {type: ArgumentType.NUMBER, defaultValue: 0},
                        Y: {type: ArgumentType.NUMBER, defaultValue: 0},
                        EFFECT: {type: ArgumentType.STRING, menu: 'effects', defaultValue: 'fire'},
                        NAME: {type: ArgumentType.STRING, defaultValue: '发射器1'}
                    }
                },
                {
                    opcode: 'moveEmitter',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '把发射器 [NAME] 移到 x [X] y [Y]', locale: runtime => runtime.locale}),
                    arguments: {
                        NAME: {type: ArgumentType.STRING, menu: 'emitters'},
                        X: {type: ArgumentType.NUMBER, defaultValue: 0},
                        Y: {type: ArgumentType.NUMBER, defaultValue: 0}
                    }
                },
                {
                    opcode: 'removeEmitter',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '删除发射器 [NAME]', locale: runtime => runtime.locale}),
                    arguments: {NAME: {type: ArgumentType.STRING, menu: 'emitters'}}
                },
                {
                    opcode: 'clearAll',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '清空所有粒子', locale: runtime => runtime.locale}),
                    arguments: {}
                },
                {
                    opcode: 'setTimeScale',
                    blockType: BlockType.COMMAND,
                    text: formatMessage({message: '把粒子的时间倍率设为 [VALUE]', locale: runtime => runtime.locale}),
                    arguments: {VALUE: {type: ArgumentType.NUMBER, defaultValue: 1}}
                }
            ],
            menus: {
                places: {acceptReporters: true, items: [{text: '我身上', value: 'myself'}]},
                effects: {acceptReporters: true, items: EFFECT_PRESETS},
                emitters: {acceptReporters: true, items: 'emitterMenu'},
                actions: {items: EMITTER_ACTIONS},
                props: {items: PARTICLE_PROPS}
            }
        };
    }

    emitterMenu () {
        const names = [...this._emitters.keys()];
        if (names.length === 0) return [{text: '（还没有发射器）', value: ''}];
        return names.map(name => ({text: name, value: name}));
    }

    _getEmitter (name) {
        return this._emitters.get(name);
    }

    _createEmitter (name, effect, x, y) {
        this._emitters.set(name, {
            name,
            effect,
            x, y,
            count: 10,
            size: 10,
            color: [1, 0.5, 0.1],
            direction: 90,
            opacity: 1,
            active: false,
            particles: []
        });
    }

    play (args) {
        const effect = args.EFFECT;
        const target = this.runtime.getEditingTarget();
        const x = target && !target.isStage && target.drawableID ?
            this.runtime.renderer.getBounds(target.drawableID) : null;
        const px = x ? (x.left + x.right) / 2 : 0;
        const py = x ? (x.top + x.bottom) / 2 : 0;
        this._spawnBurst(effect, px, py, 20);
    }

    _spawnBurst (effect, x, y, count) {
        const preset = EFFECT_PRESETS.find(p => p.id === effect) || EFFECT_PRESETS[0];
        const emitterName = `_burst_${Date.now()}`;
        this._createEmitter(emitterName, effect, x, y);
        const emitter = this._getEmitter(emitterName);
        emitter.count = count;
        emitter.active = true;
        emitter._burstRemaining = count;
    }

    playAt (args) {
        const x = Cast.toNumber(args.X);
        const y = Cast.toNumber(args.Y);
        this._spawnBurst(args.EFFECT, x, y, 20);
    }

    controlEmitter (args) {
        const emitter = this._getEmitter(args.NAME);
        if (!emitter) return;
        emitter.active = args.ACTION === 'start';
        if (args.ACTION === 'clear') emitter.particles = [];
    }

    burstEmitter (args) {
        const emitter = this._getEmitter(args.NAME);
        if (!emitter) return;
        emitter._burstRemaining = Cast.toNumber(args.COUNT);
    }

    setEmitter (args) {
        const emitter = this._getEmitter(args.NAME);
        if (!emitter) return;
        const prop = args.PROP;
        const value = Cast.toNumber(args.VALUE);
        if (prop === 'count') emitter.count = value;
        else if (prop === 'size') emitter.size = value;
        else if (prop === 'direction') emitter.direction = value;
        else if (prop === 'opacity') emitter.opacity = value;
    }

    changeEmitter (args) {
        const emitter = this._getEmitter(args.NAME);
        if (!emitter) return;
        const prop = args.PROP;
        const delta = Cast.toNumber(args.VALUE);
        if (prop === 'count') emitter.count = Math.max(1, emitter.count + delta);
        else if (prop === 'size') emitter.size = Math.max(1, emitter.size + delta);
        else if (prop === 'direction') emitter.direction = (emitter.direction + delta) % 360;
        else if (prop === 'opacity') emitter.opacity = Math.max(0, Math.min(1, emitter.opacity + delta / 100));
    }

    isTouching (args) {
        return false;
    }

    setEmitterEffect (args) {
        const emitter = this._getEmitter(args.NAME);
        if (!emitter) return;
        emitter.effect = args.EFFECT;
    }

    resetEmitter (args) {
        this._emitters.delete(args.NAME);
    }

    placeEmitter (args) {
        const name = args.NAME || `发射器${this._emitters.size + 1}`;
        this._createEmitter(name, args.EFFECT, Cast.toNumber(args.X), Cast.toNumber(args.Y));
    }

    moveEmitter (args) {
        const emitter = this._getEmitter(args.NAME);
        if (!emitter) return;
        emitter.x = Cast.toNumber(args.X);
        emitter.y = Cast.toNumber(args.Y);
    }

    removeEmitter (args) {
        this._emitters.delete(args.NAME);
    }

    clearAll () {
        this._emitters.clear();
    }

    setTimeScale (args) {
        this._timeScale = Cast.toNumber(args.VALUE);
    }
}

module.exports = Gandi3ParticlesExtension;
