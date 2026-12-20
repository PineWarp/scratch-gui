import {STORE_KEY} from './host.js';

/**
 * 把场景级的设置（舞台上那一份）同步进运行时。
 *
 * 编辑器把「物理世界」「环境光」这些存在舞台的 extensionStorage 里，一个场景一份。
 * 这里每一步看一眼，跟上一次不一样才 `apply` —— 改了立刻生效，切场景也立刻换。
 *
 * 「看一眼」只比引用和版本号：存档对象、这一节的原始对象、宿主的存档版本都没变就直接
 * 返回（播放器里没有宿主，版本恒 0，等于只在第一步和换场景时读）。版本变了再合并默认值
 * 逐键比一遍，别的节的改动不会让这一节重新 apply。
 *
 * @param {object} runtime scratch-vm 的 runtime
 * @param {object} spec
 * @param {string} spec.ns registerSceneSection 的 id
 * @param {object} spec.defaults 默认值
 * @param {(data, ctx: {fresh: boolean}) => void} spec.apply 有变化时调用
 * @param {() => object} [spec.stage] 看哪个舞台，不给就是前台的（多场景里要盯着别的场景时用）
 */
export function createSceneSync (runtime, spec) {
    let key = null;         // {store, raw, v}：上一步看到的引用和版本
    let last = null;        // 上次 apply 的数据
    const stageNow = () => (typeof spec.stage === 'function' ? spec.stage() : null) ?? runtime.getTargetForStage?.();

    const versionOf = stage => {
        const hook = globalThis.__gandi3Engine;
        if (!hook) {
            return 0;
        }
        if (typeof hook.storeVersion === 'function' && stage) {
            return hook.storeVersion(stage.id);
        }
        return typeof hook.version === 'function' ? hook.version() : 0;
    };

    const read = () => {
        const stage = stageNow();
        const raw = stage?.extensionStorage?.[STORE_KEY]?.scene?.[spec.ns];
        return {...spec.defaults, ...(raw || {})};
    };

    // 场景设置都是平的标量：逐键比就够了
    const same = (a, b) => {
        if (!a) {
            return false;
        }
        for (const k in b) {
            if (a[k] !== b[k]) {
                return false;
            }
        }
        for (const k in a) {
            if (!(k in b)) {
                return false;
            }
        }
        return true;
    };

    const step = () => {
        const stage = stageNow();
        const store = stage?.extensionStorage?.[STORE_KEY] ?? null;
        const raw = store?.scene?.[spec.ns] ?? null;
        const v = versionOf(stage);
        if (key && key.store === store && key.raw === raw && key.v === v) {
            return;
        }
        key = {store, raw, v};
        const data = {...spec.defaults, ...(raw || {})};
        if (same(last, data)) {
            return;
        }
        const fresh = last === null;
        last = data;
        try {
            spec.apply(data, {fresh});
        } catch (err) {
            console.warn(`[engine] 场景设置「${spec.ns}」应用失败`, err);
        }
    };

    const reset = () => {
        key = null;
        last = null;
    };

    runtime.on('AFTER_EXECUTE', step);
    runtime.on('PROJECT_LOADED', reset);
    return {
        data: read,
        refresh: () => {
            reset();
            step();
        },
        dispose () {
            runtime.off('AFTER_EXECUTE', step);
            runtime.off('PROJECT_LOADED', reset);
        }
    };
}

/** 宿主的存档版本：这个舞台那一份的；没有宿主（播放器）恒为 0。 */
const stageVersion = stage => {
    const hook = globalThis.__gandi3Engine;
    if (!hook) {
        return 0;
    }
    if (typeof hook.storeVersion === 'function' && stage) {
        return hook.storeVersion(stage.id);
    }
    return typeof hook.version === 'function' ? hook.version() : 0;
};

/**
 * 按舞台读场景里的一节，带缓存。
 *
 * 多场景时每个场景有自己的舞台、自己的一份设置；后台场景的脚本要读写的是它自己那一份，
 * 不是前台的。这里给一个 `(舞台) => 合并过默认值的数据`：存档对象、这一节的原始对象、宿主版本
 * 都没变就回同一个冻结对象（调用方可以拿引用判断「变没变」）。
 * @param {string} ns 节
 * @param {object} defaults 默认值
 * @returns {(stage: object) => object} 读
 */
export function createSceneReader (ns, defaults) {
    const cache = new WeakMap();    // stage → {store, raw, v, data}
    const blank = Object.freeze({...defaults});
    return stage => {
        if (!stage) {
            return blank;
        }
        const store = stage.extensionStorage?.[STORE_KEY] ?? null;
        const raw = store?.scene?.[ns] ?? null;
        const v = stageVersion(stage);
        const hit = cache.get(stage);
        if (hit && hit.store === store && hit.raw === raw && hit.v === v) {
            return hit.data;
        }
        const data = raw ? Object.freeze({...defaults, ...raw}) : blank;
        cache.set(stage, {store, raw, v, data});
        return data;
    };
}
