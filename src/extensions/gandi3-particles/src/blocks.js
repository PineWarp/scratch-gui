import {hasEditor, anchorsOf, anchorOnStage, redrawAfterCommands} from '@gandi-engine/fx-core/src/host.js';
import {pointerInWorld} from '@gandi-engine/fx-core/src/script/coordinates.js';
import {parseColor} from '@gandi-engine/fx-core/src/color.js';
import {ID} from './config.js';
import {effectOf, rootOf, amountOf, sizeOf, opacityOf, colorOf, emitterAngle, facesLeft, wantsEmitting, isScreenFixed, paramsFor, inScene} from './rig.js';
import {normalizeEmitterItem} from './effect-doc.js';

/**
 * 粒子的积木：21 块。
 *
 * 发射器长什么样、什么时候发在界面上配（粒子编辑器、光与粒子页），积木只管运行起来以后的事：
 *
 * - **一次性的效果用「播放」**：不起名字、不用删、放完自己没。
 * - **发射器按名字找**，一个下拉：「我的发射器」（我身上全部）、「刚播放的」、我身上的名字、场景里的名字。
 *   同名的一起响应；说的都是「我」——要动别的角色身上的，发个广播让它自己来。
 * - **能改的只有五项和效果自己露出来的参数**：数量、大小、颜色、方向、不透明度。别的数是效果的性质，
 *   要在运行时改，就在粒子编辑器里把它挂到一个参数上。参数按名字认：同名就是同一个旋钮。
 * - 积木放的、改的都只管这一次运行：不进存档，停止就没了。
 * - 写了时长的那一块（在 … 秒内把 … 变为）等到做完，和原版「在 … 秒内滑行到」一样。
 *
 * opcode 和光照成对起名（`setLight` / `setEmitter`、`fadeLight` / `fadeEmitter`、`lightValue` / `emitterValue`…），
 * 参数名同一组：NAME（哪个发射器）PROP VALUE SECONDS EVENT。
 */

/** 下拉里的特殊值，Scratch 自己的写法。 */
const MINE = '_mine_';
const LAST = '_last_';
const ANY = '_any_';
const ALL = '_all_';
const MYSELF = '_myself_';
const MOUSE = '_mouse_';

/** 记在线程上：这段脚本刚播放 / 放下的那个发射器。 */
const LAST_KEY = Symbol.for('gandi.particles.last');

const NUMERIC = ['amount', 'size', 'direction', 'opacity'];
const RANGES = {amount: [0, 1000], size: [1, 1000], opacity: [0, 100], direction: [-1e6, 1e6]};
/** 手打 / 变量给的中文说法也认。 */
const PROP_ALIASES = {数量: 'amount', 大小: 'size', 方向: 'direction', 不透明度: 'opacity', 颜色: 'color', 粒子数: 'count'};

const num = v => ({type: 'number', defaultValue: v});
const str = v => ({type: 'string', defaultValue: v});
const menu = (name, value) => ({type: 'string', menu: name, ...(value === undefined ? {} : {defaultValue: value})});

const finite = v => {
    const n = Number(v);
    return v === '' || v === null || v === undefined || typeof v === 'boolean' || !Number.isFinite(n) ? null : n;
};
const clampTo = (v, [a, b]) => Math.max(a, Math.min(b, v));
/**
 * 颜色：四个引擎扩展认同一套写法（fx-core 的 parseColor，和 Scratch 的 Cast 一个认法）——`#rrggbb`、`#rgb`，
 * 或者颜色数（0xRRGGBB）。认不出给空串（这一块不做事）。
 */
const toHex = v => parseColor(v) || '';
const truthy = v => v === true || v === 1 || ['true', '1', 'on', '开', '是'].includes(String(v).trim().toLowerCase());

export function particleBlocks (ext) {
    const T = ext.text;
    const cmd = (opcode, text, args = {}, extra = {}) => ({opcode, blockType: 'command', text: T(text), arguments: args, ...extra});
    const rep = (opcode, text, args = {}, extra = {}) => ({opcode, blockType: 'reporter', text: T(text), arguments: args, disableMonitor: true, ...extra});
    const boo = (opcode, text, args = {}, extra = {}) => ({opcode, blockType: 'Boolean', text: T(text), arguments: args, disableMonitor: true, ...extra});
    const hat = (opcode, text, args = {}, extra = {}) => ({opcode, blockType: 'hat', text: T(text), arguments: args,
        isEdgeActivated: false, shouldRestartExistingThreads: false, ...extra});
    const fold = (title, closed) => `---${T(title)}|${closed ? 'fold-closed' : 'fold'}`;
    const items = list => list.map(([value, text]) => ({value, text: T(text)}));
    // 说「我」的：舞台上没有「我」，不让它出现
    const me = {filter: ['sprite']};

    const info = {
        blocks: [
            ...(hasEditor() ? [
                {blockType: 'button', text: T('粒子编辑器'), func: 'openEditor'},
                {blockType: 'button', text: T('光与粒子'), func: 'openRig'}
            ] : []),
            // 最常用的八块不进任何一节：一进分类先看到积木，不是一排标题
            cmd('play', '在 [AT] 播放 [EFFECT]', {AT: menu('places', MYSELF), EFFECT: menu('effects', 'explosion')}),
            cmd('playAt', '在 x [X] y [Y] 播放 [EFFECT]', {X: num(0), Y: num(0), EFFECT: menu('effects', 'explosion')}),
            cmd('playWait', '在 [AT] 播放 [EFFECT] 并等待', {AT: menu('places', MYSELF), EFFECT: menu('effects', 'explosion')}),
            cmd('controlEmitter', '让 [NAME] [ACTION]', {NAME: menu('emitters', MINE), ACTION: menu('actions', 'start')}),
            cmd('burstEmitter', '让 [NAME] 喷出 [COUNT] 颗', {NAME: menu('emitters', MINE), COUNT: num(30)}),
            cmd('setEmitter', '把 [NAME] 的 [PROP] 设为 [VALUE]', {NAME: menu('emitters', MINE), PROP: menu('props', 'amount'), VALUE: num(100)}),
            cmd('setEmitterColor', '把 [NAME] 的 [PROP] 设为 [COLOR]', {NAME: menu('emitters', MINE), PROP: menu('colorProps', 'color'),
                COLOR: {type: 'color', defaultValue: '#ff4d4d'}}),
            boo('isTouching', '碰到 [EFFECT] 的粒子？', {EFFECT: menu('touchEffects', ANY)}, me),

            fold('调整'),
            cmd('changeEmitter', '把 [NAME] 的 [PROP] 增加 [VALUE]', {NAME: menu('emitters', MINE), PROP: menu('props', 'amount'), VALUE: num(10)}),
            cmd('fadeEmitter', '在 [SECONDS] 秒内把 [NAME] 的 [PROP] 变为 [VALUE]', {SECONDS: num(1), NAME: menu('emitters', MINE),
                PROP: menu('props', 'amount'), VALUE: num(0)}),
            rep('emitterValue', '[NAME] 的 [PROP]', {NAME: menu('emitters', MINE), PROP: menu('values', 'amount')}),
            cmd('setEmitterEffect', '把 [NAME] 换成 [EFFECT]', {NAME: menu('emitters', MINE), EFFECT: menu('effects', 'fire')}),
            cmd('resetEmitter', '把 [NAME] 恢复原样', {NAME: menu('emitters', MINE)}),

            fold('碰到与通知'),
            cmd('removeTouching', '清掉碰到我的 [EFFECT] 粒子', {EFFECT: menu('touchEffects', ANY)}, me),
            hat('whenNotify', '当粒子通知 [EVENT]', {EVENT: menu('notifies')}),
            rep('notifyValue', '这颗粒子的 [PROP]', {PROP: menu('particleValues', 'x')}),

            fold('场景里的发射器', true),
            cmd('placeEmitter', '在 x [X] y [Y] 放一个 [EFFECT] 叫 [NAME]', {X: num(0), Y: num(0), EFFECT: menu('effects', 'fire'), NAME: str(T('火1'))}),
            cmd('moveEmitter', '把发射器 [NAME] 移到 x [X] y [Y]', {NAME: menu('sceneEmitters'), X: num(0), Y: num(0)}),
            cmd('removeEmitter', '删除发射器 [NAME]', {NAME: menu('removable')}),

            fold('所有粒子', true),
            cmd('clearAll', '清空所有粒子'),
            cmd('setTimeScale', '把粒子的时间倍率设为 [VALUE]', {VALUE: num(1)})
        ],
        menus: {
            // 作品里起的名字、位置能塞积木；纯枚举定死
            places: {acceptReporters: true, items: 'placeMenu'},
            effects: {acceptReporters: true, items: 'effectMenu'},
            touchEffects: {acceptReporters: true, items: 'touchEffectMenu'},
            emitters: {acceptReporters: true, items: 'emitterMenu'},
            sceneEmitters: {acceptReporters: true, items: 'sceneEmitterMenu'},
            removable: {acceptReporters: true, items: 'removableMenu'},
            actions: {items: items([['start', '开始'], ['stop', '停止'], ['clear', '清空']])},
            props: {items: 'propMenu'},
            colorProps: {items: 'colorPropMenu'},
            values: {items: 'valueMenu'},
            notifies: {items: 'notifyMenu'},
            particleValues: {items: items([['x', 'x'], ['y', 'y'], ['direction', '方向'], ['speed', '速度'], ['effect', '效果'], ['other', '碰到的角色']])}
        }
    };
    redrawAfterCommands(ext, info.blocks);
    return info;
}

export const particleMethods = {
    openRig () {
        globalThis.__gandi3OpenBeside?.('rig', 'blocks');
    },
    // 宿主（gandi-gui 的粒子编辑器）挂的入口
    openEditor () {
        globalThis.__gandi3Particles?.open?.();
    },

    /* ---- 找效果、找发射器 ---- */

    /** 下拉给的是效果 id；手打 / 变量给的可能是名字。找不到给空串。 */
    effectId (value) {
        const text = String(value ?? '');
        if (!text || text === ANY) {
            return '';
        }
        return this.controller.effectIdOf(text);
    },
    /** 一条发射器叫什么：自己的名字，没起就是效果的名字。 */
    emitterName (d) {
        return String(d.name || effectOf(this.controller, d.effect)?.name || '');
    },
    /** 这个角色身上的发射器（开着的），规范成 v2 的键。 */
    myItems (target) {
        if (!target || target.isStage) {
            return [];
        }
        return this.emitterRig.items(target).map(normalizeEmitterItem).filter(it => it.on !== false);
    },
    /** 角色身上的一条 → 把手（和场景里的把手同一组方法）。 */
    rigHandle (target, itemId) {
        const ext = this;
        return {
            kind: 'rig',
            key: `${target.id}:${itemId}`,
            get data () {
                return normalizeEmitterItem(ext.emitterRig.dataFor(target, itemId));
            },
            get asset () {
                return effectOf(ext.controller, this.data.effect);
            },
            get group () {
                return ext.emitterRig.group(target, itemId);
            },
            get alive () {
                return (ext.runtime.targets || []).includes(target);
            },
            patch (p) {
                ext.emitterRig.override(target, p, itemId);
            },
            reset () {
                ext.emitterRig.clearOverride(target, itemId);
            },
            remove () {
                // 角色身上的不归「删除」管
            }
        };
    },
    /**
     * 名字 → 把手们。`_mine_`：我身上全部（舞台 = 这个场景里全部）；`_last_`：这段脚本刚播放的；
     * 其余按名字找：先我身上的，再场景里的。同名的都算。
     */
    emittersNamed (name, util) {
        const key = String(name ?? MINE);
        const target = util?.target;
        if (key === LAST) {
            const handle = util?.thread?.[LAST_KEY];
            return handle && handle.alive ? [handle] : [];
        }
        const mine = this.myItems(target);
        if (key === MINE || key === '') {
            return target && !target.isStage ? mine.map(it => this.rigHandle(target, it.id)) : this.sceneEmitters.find();
        }
        const named = mine.filter(it => this.emitterName(it) === key);
        if (named.length) {
            return named.map(it => this.rigHandle(target, it.id));
        }
        return this.sceneEmitters.find(key);
    },
    /** 这一组还没建出来（这一帧刚放的）：等同步完再做。 */
    whenBuilt (handle, fn) {
        if (handle.group.length) {
            fn(handle.group);
        } else {
            this.pending.push(() => {
                if (handle.group.length) {
                    fn(handle.group);
                }
            });
        }
    },

    /* ---- 播放 ---- */

    /** 「在哪」→ 舞台坐标，和要不要跟着我的朝向。 */
    placeOf (at, util) {
        const key = String(at ?? MYSELF);
        const target = util?.target;
        if (key === MOUSE) {
            // 指着世界里的哪一点（用了镜头扩展的作品里，屏幕上的位置不等于世界里的位置）
            return pointerInWorld(this.runtime) ?? {x: 0, y: 0};
        }
        if (!target || target.isStage) {
            return {x: 0, y: 0};
        }
        let x = target.x, y = target.y;
        if (key !== MYSELF && key !== '') {
            // 我的挂点：按名字（或 id）找；这张造型上没有就落在我这里
            const anchor = anchorsOf(target).find(a => a.name === key || a.id === key);
            if (anchor) {
                const p = anchorOnStage(target, anchor.id);
                x = p.x;
                y = p.y;
            }
        }
        // 和挂在我身上的发射器一个规矩：任意旋转的跟着转，左右翻转的朝左时镜像；画在我前面；我不随镜头它也不随
        const mirror = facesLeft(target);
        return {x, y, turn: mirror ? 0 : emitterAngle(target, true), mirror, after: target.id, fixed: isScreenFixed(this.runtime, target)};
    },
    playEffect (effect, place, util, name = '') {
        const id = this.effectId(effect);
        if (!id) {
            return null;
        }
        this.controller.wake();
        const handle = this.sceneEmitters.place({...place, effect: id, name});
        if (util?.thread) {
            util.thread[LAST_KEY] = handle;
        }
        return handle;
    },
    play (a, util) {
        this.playEffect(a.EFFECT, this.placeOf(a.AT, util), util);
    },
    playAt (a, util) {
        this.playEffect(a.EFFECT, {x: Number(a.X) || 0, y: Number(a.Y) || 0}, util);
    },
    playWait (a, util) {
        const handle = this.playEffect(a.EFFECT, this.placeOf(a.AT, util), util);
        // 一直发的效果没有「放完」：不等
        if (!handle || !this.controller.isFinite(handle.asset)) {
            return undefined;
        }
        return new Promise(resolve => this.waiting.push({handle, resolve}));
    },

    /* ---- 开始 / 停止 / 喷 ---- */

    controlEmitter (a, util) {
        const action = String(a.ACTION);
        if (!['start', 'stop', 'clear'].includes(action)) {
            return;
        }
        for (const handle of this.emittersNamed(a.NAME, util)) {
            if (action === 'start') {
                this.controller.wake();
                const d = handle.data;
                // 本来就该在发的（一直发的、已经开始过的）：同步那边不会再发命令，这里直接说一声——
                // 只有爆发的效果每次「开始」放一遍，放完了的重新放。原来停着的由同步在这一帧末尾打开，不能发两遍
                const was = wantsEmitting(d) || d.when === 'appear';
                handle.patch({run: 'start'});
                if (was) {
                    for (const it of handle.group) {
                        this.controller.command(it.id, 'start');
                    }
                }
            } else if (action === 'stop') {
                handle.patch({run: 'stop'});
                for (const it of handle.group) {
                    this.controller.command(it.id, 'stop');
                }
            } else {
                for (const it of handle.group) {
                    this.controller.command(it.id, 'clear');
                }
            }
        }
    },
    burstEmitter (a, util) {
        const count = Math.max(0, Math.round(Number(a.COUNT) || 0));
        if (!count) {
            return;
        }
        for (const handle of this.emittersNamed(a.NAME, util)) {
            this.controller.wake();
            // 定位层带头：它喷 count 颗，其余几层各按自己的爆发（controller.burstSiblings）
            this.whenBuilt(handle, group => this.controller.command(group[0].id, 'burst', count));
        }
    },

    /* ---- 五项和参数 ---- */

    propKey (value) {
        const text = String(value ?? '');
        return PROP_ALIASES[text] || text;
    },
    /** 下拉给的是参数的名字（同名 = 同一个旋钮）；手打的 id 也认。 */
    paramOf (asset, key) {
        return (asset?.params || []).find(p => p.name === key) || (asset?.params || []).find(p => p.id === key) || null;
    },
    /**
     * 这一条现在的某一项：五项、粒子数，或者效果的一个参数。
     * 方向读的是设的那个数：身上的是相对我面朝的方向，场景里的是舞台方向；没设过就是效果里画的方向换算过来。
     */
    valueOf (handle, key) {
        const d = handle.data, asset = handle.asset;
        if (!asset) {
            return key === 'count' ? 0 : '';
        }
        switch (key) {
        case 'amount':
            return Math.round(amountOf(d, asset) * 1e4) / 100;
        case 'size':
            return Math.round(sizeOf(d) * 1e4) / 100;
        case 'opacity':
            return Math.round(opacityOf(d) * 1e4) / 100;
        case 'direction': {
            const set = finite(d.direction);
            return set === null ? (rootOf(asset)?.direction || 0) - (handle.kind === 'rig' ? 90 : 0) : set;
        }
        case 'color':
            return colorOf(d);
        case 'count': {
            let n = 0;
            for (const it of handle.group) {
                n += this.controller.emitters.get(it.id)?.pool.count || 0;
            }
            return n;
        }
        default: {
            const param = this.paramOf(asset, key);
            if (!param) {
                return '';
            }
            const values = paramsFor(d, asset);
            const value = values && Object.hasOwn(values, param.id) ? values[param.id] : param.default;
            return param.type === 'bool' ? truthy(value) : value;
        }
        }
    },
    /** 这一条这一项正在走的渐变作废（新的设值、新的渐变顶掉它），等着它的脚本放行。 */
    cancelFade (handle, key) {
        if (!this.fades.length) {
            return;
        }
        const keep = [];
        for (const f of this.fades) {
            if (f.handle.key === handle.key && (key === undefined || f.key === key)) {
                f.done();
            } else {
                keep.push(f);
            }
        }
        this.fades = keep;
    },
    /** 设一项。认不出的属性、给的不是数：这一块不做事。 */
    setValue (handle, key, value) {
        this.cancelFade(handle, key);
        this.writeValue(handle, key, value);
    },
    writeValue (handle, key, value) {
        if (NUMERIC.includes(key)) {
            const n = finite(value);
            if (n !== null) {
                handle.patch({[key]: clampTo(n, RANGES[key])});
            }
            return;
        }
        if (key === 'color') {
            const hex = toHex(value);
            if (hex) {
                handle.patch({color: hex});
            }
            return;
        }
        if (key === 'count') {
            return;
        }
        // 参数：按名字记（换了效果、新效果里也有这个名字的参数，照样管用）。这个效果里没有这个参数：不做事
        const param = this.paramOf(handle.asset, key);
        let v;
        if (param?.type === 'color') {
            v = toHex(value);
            if (!v) {
                return;
            }
        } else if (param?.type === 'bool') {
            v = truthy(value);
        } else if (param) {
            v = finite(value);
            if (v === null) {
                return;
            }
        } else {
            return;
        }
        handle.patch({named: {...(handle.data.named || {}), [param.name]: v}});
    },
    setEmitter (a, util) {
        const key = this.propKey(a.PROP);
        if (key === 'color' || key === 'count') {
            return;
        }
        for (const handle of this.emittersNamed(a.NAME, util)) {
            this.setValue(handle, key, a.VALUE);
        }
    },
    setEmitterColor (a, util) {
        const key = this.propKey(a.PROP);
        for (const handle of this.emittersNamed(a.NAME, util)) {
            // 这一块只管颜色：五项里的「颜色」，和颜色类型的参数
            if (key === 'color' || this.paramOf(handle.asset, key)?.type === 'color') {
                this.setValue(handle, key, a.COLOR);
            }
        }
    },
    changeEmitter (a, util) {
        const key = this.propKey(a.PROP), delta = finite(a.VALUE);
        if (delta === null || key === 'color' || key === 'count') {
            return;
        }
        for (const handle of this.emittersNamed(a.NAME, util)) {
            const now = finite(this.valueOf(handle, key));
            if (now !== null) {
                this.setValue(handle, key, now + delta);
            }
        }
    },
    /**
     * 渐变：匀速变过去，**等到做完**（和原版「在 … 秒内滑行到」一样）。
     * 停止、发射器没了、被同一项的新设值 / 新渐变顶掉时立刻放行。
     */
    fadeEmitter (a, util) {
        const key = this.propKey(a.PROP), to = finite(a.VALUE), seconds = Number(a.SECONDS) || 0;
        if (to === null || key === 'color' || key === 'count') {
            return undefined;
        }
        // 秒数按执行这块积木的线程所在场景的时间算：场景暂停时渐变跟着停
        const stage = this.runtime.getTargetForStage?.() || null;
        let left = 0;
        let release = null;
        const done = () => {
            if (--left <= 0 && release) {
                release();
            }
        };
        for (const handle of this.emittersNamed(a.NAME, util)) {
            const from = finite(this.valueOf(handle, key));
            if (from === null) {
                continue;
            }
            this.cancelFade(handle, key);
            if (seconds <= 0) {
                this.writeValue(handle, key, to);
            } else {
                left++;
                this.fades.push({handle, key, from, to, seconds, t: 0, done, stage});
            }
        }
        if (!left) {
            return undefined;
        }
        this.controller.wake();
        return new Promise(resolve => {
            release = resolve;
        });
    },
    emitterValue (a, util) {
        const key = this.propKey(a.PROP);
        const handles = this.emittersNamed(a.NAME, util);
        if (key === 'count') {
            let n = 0;
            for (const handle of handles) {
                n += this.valueOf(handle, 'count');
            }
            return n;
        }
        if (!handles.length) {
            return '';
        }
        return this.valueOf(handles[0], key) ?? '';
    },
    setEmitterEffect (a, util) {
        const id = this.effectId(a.EFFECT);
        if (!id) {
            return;
        }
        for (const handle of this.emittersNamed(a.NAME, util)) {
            handle.patch({effect: id});
        }
    },
    resetEmitter (a, util) {
        for (const handle of this.emittersNamed(a.NAME, util)) {
            this.cancelFade(handle);
            handle.reset();
        }
    },

    /* ---- 碰到与通知 ---- */

    isTouching (a, util) {
        return this.controller.touchParticles(util.target, this.effectId(a.EFFECT), false) > 0;
    },
    removeTouching (a, util) {
        this.controller.touchParticles(util.target, this.effectId(a.EFFECT), true);
    },
    /** 帽子：效果里某个时机「通知积木」了这个名字。载荷在线程上（见 dispatchNotify）。 */
    whenNotify (a, util) {
        const ev = util.thread?.hatParam?.particles;
        return Boolean(ev) && ev.name === String(a.EVENT);
    },
    notifyValue (a, util) {
        const ev = util.thread?.hatParam?.particles;
        if (!ev) {
            return '';
        }
        const value = ev[String(a.PROP)];
        return typeof value === 'number' ? Math.round(value * 100) / 100 : value ?? '';
    },
    /** 控制器这一帧攒下的通知 → 起帽子。碰到的是一个角色时，只在它（那一只）身上起。 */
    dispatchNotify (list) {
        if (typeof this.runtime.startHats !== 'function') {
            return;
        }
        for (const ev of list) {
            const payload = Object.freeze({
                name: ev.name, x: ev.x, y: ev.y, speed: Math.hypot(ev.vx, ev.vy),
                // Scratch 的方向：0 朝上，顺时针
                direction: ev.vx || ev.vy ? Math.atan2(ev.vx, ev.vy) * 180 / Math.PI : 0,
                effect: effectOf(this.controller, ev.effect)?.name ?? ev.effect ?? '',
                other: ev.target ? (ev.target.isStage ? '' : ev.target.sprite?.name || '') : ''
            });
            try {
                // 只在粒子所在的场景里起（没记场景的算前台）
                const sceneId = (ev.stage || this.controller.foregroundStage())?.sceneId || undefined;
                this.runtime.startHats(`${ID}_whenNotify`, null, ev.target || null, {particles: payload}, sceneId);
            } catch (error) {
                console.warn('[particles] 通知积木出错', error);
            }
        }
    },

    /* ---- 场景里的发射器 ---- */

    placeEmitter (a, util) {
        const name = String(a.NAME ?? '').trim();
        this.playEffect(a.EFFECT, {x: Number(a.X) || 0, y: Number(a.Y) || 0}, util, name);
    },
    moveEmitter (a) {
        const x = Number(a.X) || 0, y = Number(a.Y) || 0;
        for (const handle of this.sceneEmitters.find(String(a.NAME ?? ''))) {
            handle.patch({x, y});
        }
    },
    removeEmitter (a) {
        const name = String(a.NAME ?? '');
        if (name === ALL) {
            // 只删这个场景里放的
            this.sceneEmitters.removeRuntime(this.runtime.getTargetForStage?.() || undefined);
            return;
        }
        for (const handle of this.sceneEmitters.find(name)) {
            this.cancelFade(handle);
            handle.remove();
        }
    },

    /* ---- 所有粒子 ---- */

    /** 清空的是说话的这个场景里的粒子：别的场景（在后台跑着的）不动。 */
    clearAll () {
        const stage = this.runtime.getTargetForStage?.() || null;
        const front = this.controller.foregroundStage();
        this.sceneEmitters.clearPlays(stage || undefined);
        for (const [id, e] of [...this.controller.emitters]) {
            if (!stage || (e.sceneStage || front) === stage) {
                this.controller.command(id, 'clear');
            }
        }
    },
    setTimeScale (a) {
        const n = finite(a.VALUE);
        if (n !== null) {
            this.controller.state.timeScale = Math.max(0, Math.min(8, n));
            this.controller.requestDraw();
        }
    },

    /* ---- 每帧：渐变、等放完的、等建好的 ---- */

    /** 模拟之前、同步之前：把渐变走一步（写成覆盖，这一帧的同步就按它建）。 */
    stepBefore () {
        const c = this.controller;
        if (this.fades.length) {
            const frozen = c.paused || c.stopped;
            const keep = [];
            for (const f of this.fades) {
                if (!f.handle.alive) {
                    f.done();
                    continue;
                }
                // 场景的时间（和光照的渐变同一个钟），不乘粒子的时间倍率：倍率设成 0 时等着它的脚本不会卡死
                f.t += frozen ? 0 : c.sceneDelta(f.stage);
                const k = Math.min(1, f.t / f.seconds);
                this.writeValue(f.handle, f.key, f.from + (f.to - f.from) * k);
                if (k < 1) {
                    keep.push(f);
                } else {
                    f.done();
                }
            }
            this.fades = keep;
        }
    },
    /** 同步之后：这一帧刚放的已经建出来了，把攒着的命令发掉；放完的叫醒等它的脚本。 */
    stepAfter () {
        if (this.pending.length) {
            const list = this.pending;
            this.pending = [];
            for (const fn of list) {
                try {
                    fn();
                } catch (error) {
                    console.warn('[particles]', error);
                }
            }
        }
        if (this.waiting.length) {
            const keep = [];
            for (const w of this.waiting) {
                if (w.handle.alive) {
                    keep.push(w);
                } else {
                    w.resolve();
                }
            }
            this.waiting = keep;
        }
    },
    /**
     * 一个场景从头开始（切到它、「重新开始本场景」）：只清它那一份——它的角色身上被积木改过的值、
     * 它那里正在走的渐变。别的场景（在后台跑着的）不动。积木放的、播放的由场景发射器那边清（rig.js）。
     */
    restartScene (stage) {
        this.emitterRig.clearOverridesWhere?.(target => inScene(target, stage));
        if (this.fades.length) {
            const keep = [];
            for (const f of this.fades) {
                if (!stage || !f.stage || f.stage === stage) {
                    f.done();
                } else {
                    keep.push(f);
                }
            }
            this.fades = keep;
        }
    },
    /** 停止：渐变作废，等着的脚本放行（它们的线程已经被停掉了）。 */
    stopRuntime () {
        for (const f of this.fades) {
            f.done();
        }
        this.fades = [];
        this.pending = [];
        for (const w of this.waiting) {
            w.resolve();
        }
        this.waiting = [];
    },

    /* ---- 菜单 ---- */

    effectMenu () {
        // 作品里的在前，内置模板在后；值是 id（改名不断），显示名字
        const own = this.controller.listEffects().map(a => ({value: a.id, text: a.name}));
        // 内置模板的名字跟着界面语言走（只是显示；存进积木的是 id，通知里读到的「效果」是它本来的名字）
        return [...own, ...this.controller.builtinEffects().map(a => ({value: a.id, text: this.text(this.controller.effectNameOf(a.id))}))];
    },
    touchEffectMenu () {
        return [{value: ANY, text: this.text('任意效果')}, ...this.effectMenu()];
    },
    placeMenu () {
        const target = this.runtime.getEditingTarget?.();
        const anchors = target && !target.isStage ? anchorsOf(target).map(a => a.name || a.id).filter(Boolean) : [];
        return [{value: MYSELF, text: this.text('我')}, {value: MOUSE, text: this.text('鼠标指针')},
            ...[...new Set(anchors)].map(name => ({value: name, text: name}))];
    },
    /** 积木「放一个 … 叫 [名字]」里直接写的名字（塞了变量的不知道值，不猜）。 */
    placedNames () {
        const names = new Set();
        const scenes = this.runtime.scenes;
        const targets = scenes?.allOriginalTargets ? scenes.allOriginalTargets() : this.runtime.targets || [];
        for (const target of targets) {
            const all = target.blocks?._blocks || {};
            for (const id in all) {
                const block = all[id];
                if (block.opcode !== `${ID}_placeEmitter`) {
                    continue;
                }
                const input = block.inputs?.NAME;
                if (!input || input.block !== input.shadow) {
                    continue;
                }
                const text = all[input.shadow]?.fields?.TEXT?.value;
                if (typeof text === 'string' && text.trim()) {
                    names.add(text.trim());
                }
            }
        }
        return names;
    },
    sceneNames () {
        // 下拉是给正在编辑的那个场景看的
        return [...new Set([...this.sceneEmitters.names(this.runtime.getEditingStage?.() || undefined), ...this.placedNames()])];
    },
    emitterMenu () {
        const target = this.runtime.getEditingTarget?.();
        const mine = this.myItems(target).map(it => this.emitterName(it)).filter(Boolean);
        const names = [...new Set([...mine, ...this.sceneNames()])];
        return [{value: MINE, text: this.text('我的发射器')}, {value: LAST, text: this.text('刚播放的')}, ...names.map(name => ({value: name, text: name}))];
    },
    sceneEmitterMenu () {
        // 一个都没有时给那个默认名字（和「放一个 … 叫 [火1]」对上），不给空串
        const names = this.sceneNames();
        return (names.length ? names : [this.text('火1')]).map(name => ({value: name, text: name}));
    },
    removableMenu () {
        const names = this.sceneNames();
        return [...(names.length ? names : [this.text('火1')]).map(name => ({value: name, text: name})), {value: ALL, text: this.text('全部放的')}];
    },
    /** 效果的参数：正在编辑的角色身上那些发射器用到的在前，场景里的其次，其余效果的在后；同名的只列一次。值就是名字。 */
    paramItems (types) {
        const c = this.controller;
        const target = this.runtime.getEditingTarget?.();
        const order = [];
        const push = id => {
            const asset = effectOf(c, id);
            if (asset && !order.includes(asset)) {
                order.push(asset);
            }
        };
        for (const it of this.myItems(target)) {
            push(it.effect);
        }
        for (const handle of this.sceneEmitters.find(undefined, this.runtime.getEditingStage?.() || undefined)) {
            push(handle.data.effect);
        }
        for (const doc of c.listEffects()) {
            push(doc.id);
        }
        const seen = new Set(), out = [];
        for (const asset of order) {
            for (const p of asset.params || []) {
                if (types.includes(p.type) && !seen.has(p.name)) {
                    seen.add(p.name);
                    out.push({value: p.name, text: p.name});
                }
            }
        }
        return out;
    },
    propMenu () {
        const T = this.text;
        return [{value: 'amount', text: T('数量')}, {value: 'size', text: T('大小')}, {value: 'direction', text: T('方向')},
            {value: 'opacity', text: T('不透明度')}, ...this.paramItems(['number', 'bool'])];
    },
    colorPropMenu () {
        return [{value: 'color', text: this.text('颜色')}, ...this.paramItems(['color'])];
    },
    valueMenu () {
        const T = this.text;
        return [{value: 'amount', text: T('数量')}, {value: 'size', text: T('大小')}, {value: 'direction', text: T('方向')},
            {value: 'opacity', text: T('不透明度')}, {value: 'color', text: T('颜色')}, {value: 'count', text: T('粒子数')},
            ...this.paramItems(['number', 'bool', 'color'])];
    },
    notifyMenu () {
        const names = new Set();
        for (const doc of this.controller.listEffects()) {
            for (const layer of doc.layers) {
                for (const ev of layer.events || []) {
                    if (ev.notify) {
                        names.add(ev.notify);
                    }
                }
            }
        }
        // 一个都没有时给一个默认名字，不给空串（会被存进积木）
        return (names.size ? [...names] : [this.text('落地')]).map(name => ({value: name, text: name}));
    }
};
