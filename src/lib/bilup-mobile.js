/**
 * BugIDE Android 壳的 Web 侧适配层。
 *
 * 只在 window.BugIDENative 存在时激活；在桌面版 / 浏览器里整个模块是空操作，
 * 对现有行为零影响。
 *
 * 它负责四件事（也就是原生壳与 Web 之间的四个契约）：
 *   1. 从 `?project=<id>` 读作品，`/__project/<id>/project.json` 取结构；
 *   2. 素材走 `/__blob/<md5>.<ext>`，与 sb3 里的 md5ext 完全一致；
 *   3. 自动保存只序列化结构（vm.toJSON），新素材单独上传；
 *   4. 加载完成后通知原生"页面可用了"，看门狗从这一刻才开始计时。
 */

import storage from './persistence/storage';

const native = typeof window === 'undefined' ? null : window.BugIDENative;

const params = (() => {
    try {
        return new URLSearchParams(window.location.search);
    } catch (e) {
        return new URLSearchParams('');
    }
})();

const projectId = params.get('project') || '';
const level = params.get('level') || 'full';

/** 已经落盘过的素材文件名（md5.ext）。新素材不在其中，需要上传。 */
const knownAssets = new Set();

let vm = null;
let saveTimer = null;
let saving = false;
let dirty = false;

/**
 * 写一条结构化事件到原生日志。
 * @param {string} kind 事件类型
 * @param {string} detail 详情
 * @returns {void}
 */
const log = (kind, detail) => {
    try {
        if (window.BugIDE && window.BugIDE.log) window.BugIDE.log(kind, detail);
    } catch (e) { /* 日志失败不能影响主流程 */ }
};

/**
 * 等 window.vm 出现。
 *
 * vm-manager-hoc 在 componentDidMount 里把它挂到 window 上，
 * 早于这个时刻去拿必然是 undefined，所以必须等而不是直接取。
 *
 * @param {number} [timeoutMs] 超时毫秒数
 * @returns {Promise<object>} vm 实例
 */
const waitForVm = (timeoutMs = 20000) => new Promise((resolve, reject) => {
    if (window.vm) {
        resolve(window.vm);
        return;
    }
    const started = Date.now();
    const tick = () => {
        if (window.vm) {
            resolve(window.vm);
            return;
        }
        if (Date.now() - started > timeoutMs) {
            reject(new Error('vm 未就绪'));
            return;
        }
        setTimeout(tick, 100);
    };
    tick();
});

/**
 * 把 project.json 里出现的素材名记下来：这些已经在磁盘上，不需要再上传。
 * @param {object} json 作品结构
 * @returns {void}
 */
const collectKnownAssets = json => {
    try {
        const targets = json.targets || [];
        for (const target of targets) {
            for (const costume of target.costumes || []) {
                if (costume.md5ext) knownAssets.add(costume.md5ext);
            }
            for (const sound of target.sounds || []) {
                if (sound.md5ext) knownAssets.add(sound.md5ext);
            }
        }
    } catch (e) { /* 结构异常时不影响加载 */ }
};

/**
 * 二进制转 base64。
 * @param {ArrayBuffer|Uint8Array} buffer 数据
 * @returns {string} base64
 */
const toBase64 = buffer => {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    let binary = '';
    const CHUNK = 0x8000; // 分块，避免 apply 参数过多导致栈溢出
    for (let i = 0; i < bytes.length; i += CHUNK) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
};

/**
 * 上传编辑过程中新产生的素材。
 *
 * 这一步不能省：project.json 里只有 md5ext 引用，没有字节。
 * 用户新画的造型如果只存在内存里，下次打开会变成空白。
 *
 * @param {object} runtime vm.runtime
 * @returns {void}
 */
const uploadNewAssets = runtime => {
    const targets = (runtime && runtime.targets) || [];
    for (const target of targets) {
        const sprite = target.sprite;
        if (!sprite) continue;
        const assets = [];
        if (sprite.costumes) assets.push(...sprite.costumes);
        if (sprite.sounds) assets.push(...sprite.sounds);

        for (const item of assets) {
            const name = item.md5ext || (item.assetId && item.dataFormat ?
                `${item.assetId}.${item.dataFormat}` : null);
            if (!name || knownAssets.has(name)) continue;
            const asset = item.asset;
            if (!asset || !asset.data) continue;
            try {
                const ok = window.BugIDE.saveBlob(item.assetId, item.dataFormat, toBase64(asset.data));
                if (ok) knownAssets.add(name);
                else log('asset_upload_failed', name);
            } catch (e) {
                log('asset_upload_error', `${name}: ${e}`);
            }
        }
    }
};

/**
 * 自动保存。
 *
 * 刻意不用 vm.saveProjectSb3()：那会现场打一个 zip，
 * 150MB 的作品等于在内存里再来一份，是"编辑着就闪退"的头号成因。
 * 这里只序列化结构（几百 KB ~ 几 MB），素材走单独通道。
 *
 * 全程同步：JS 单线程 + saving 标志就够了，不需要 await 引入的竞态。
 *
 * @returns {boolean} 是否完成（无变更或被运行状态挡下也算完成）
 */
const saveNow = () => {
    if (!vm || saving || !dirty) return true;
    // 运行中不做快照：targets 一直在变，而且此时内存占用最高，
    // 再叠加一次序列化容易成为压垮内存的最后一根稻草
    if (vm.runtime && vm.runtime.threads && vm.runtime.threads.length > 0) {
        return false;
    }
    saving = true;
    try {
        uploadNewAssets(vm.runtime);
        const json = JSON.stringify(vm.toJSON());
        const ok = window.BugIDE.save(json);
        if (ok) {
            dirty = false;
            log('autosave', `${json.length} bytes`);
        } else {
            log('autosave_failed', `${json.length} bytes`);
        }
        return ok;
    } catch (e) {
        log('autosave_error', String(e));
        return false;
    } finally {
        saving = false;
    }
};

/**
 * 排一次延迟保存（3 秒防抖）。
 * @param {string} reason 触发原因，仅用于日志
 * @returns {void}
 */
const scheduleSave = reason => {
    dirty = true;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        saveTimer = null;
        saveNow();
    }, 3000);
    if (reason) log('save_scheduled', reason);
};

/**
 * 按 level 降配。等级来自原生侧的 RecoveryPolicy。
 * @param {object} runtimeVm vm 实例
 * @returns {void}
 */
const applyLevel = runtimeVm => {
    try {
        if (level === 'full') return;
        // turbo 模式会让 CPU 跑满，低配机上直接表现为卡死/ANR
        if (runtimeVm.setTurboMode) runtimeVm.setTurboMode(false);
        const renderer = runtimeVm.renderer;
        if (renderer && typeof renderer.setResolution === 'function') {
            // 分辨率只影响舞台帧缓冲，对素材解码内存帮助有限；
            // 真正的降配大头在 scratch-render 的解码策略上（见 README 的待办）
            renderer.setResolution(level === 'safe' ? 1 : 2);
        }
        log('level_applied', level);
    } catch (e) {
        log('level_apply_failed', `${level}: ${e}`);
    }
};

/**
 * 启动流程：等 vm → 设素材源 → 取结构 → 灌进 vm → 挂自动保存 → 报告就绪。
 * @returns {Promise<void>} 无
 */
const boot = async () => {
    if (!native) return; // 桌面 / 浏览器：什么都不做

    if (!projectId) {
        // 没有指定作品：交给 gui 自己的默认工程
        try {
            window.BugIDE.pageReady();
        } catch (e) { /* ignore */ }
        return;
    }

    try {
        vm = await waitForVm();

        // 素材指向本地 blob 源。设置的是 assetHost，不是自定义 storage helper ——
        // 少一层适配，就少一处可能拼错 URL 的地方。
        // 必须在 loadProject 之前设置，因为 vm 是在加载时才去取素材的。
        storage.setAssetHost(`${window.location.origin}/__blob`);

        const url = `/__project/${encodeURIComponent(projectId)}/project.json`;
        const response = await fetch(url, {cache: 'no-store'});
        if (!response.ok) {
            throw new Error(`project.json ${response.status}`);
        }
        const json = await response.json();
        collectKnownAssets(json);

        // 直接把对象交给 vm：走对象分支，不经过 JSZip，避免"整包解压进内存"。
        await vm.loadProject(json);

        /*
         * 极轻量的自愈：如果 1.5 秒后 vm 里一个 target 都没有，说明这次加载被别的
         * 流程覆盖掉了（gui 启动时可能还会走一次自己的初始化）。这时重放一次即可。
         *
         * 只在"空"这个明确的信号上补救，不去比对 target 名称 ——
         * 那种比对在重名工程上会误判，反而制造出稳定的重复加载。
         */
        setTimeout(() => {
            try {
                const count = (vm.runtime.targets || []).length;
                if (count === 0) {
                    log('project_reload_empty', projectId);
                    vm.loadProject(json).catch(e => log('project_reload_failed', String(e)));
                }
            } catch (e) { /* ignore */ }
        }, 1500);

        applyLevel(vm);

        // 编辑一次就排一次快照；debounce 在 scheduleSave 里
        vm.on('PROJECT_CHANGED', () => scheduleSave('project-changed'));
        vm.on('targetsUpdate', () => {
            // targetsUpdate 在运行时会持续触发，靠 saveNow 里的 running 判断挡掉
            scheduleSave('targets-update');
        });

        /*
         * 兜底：靠"用户动过手"来触发保存。
         *
         * PROJECT_CHANGED / targetsUpdate 覆盖不了所有编辑（拖一个积木可能两个都不发），
         * 而监听 Blockly 的 change 事件需要拿到 gui 内部实例，侵入性太强。
         * 这里用一个很便宜的判据：只要本轮有过点击/按键，就认为项目可能变了，
         * 15 秒后统一落一次盘。代价是偶尔多存一次没变的快照，收益是"最多丢 15 秒"。
         */
        let touched = false;
        const markTouched = () => {
            touched = true;
        };
        document.addEventListener('pointerdown', markTouched, {capture: true, passive: true});
        document.addEventListener('keydown', markTouched, {capture: true, passive: true});
        setInterval(() => {
            if (!touched) return;
            touched = false;
            dirty = true;
            saveNow();
        }, 15000);

        // 返回键 / 切后台时，宿主会让页面把最后一个快照刷下去
        if (window.BugIDE) {
            window.BugIDE.onFlush = () => {
                try {
                    if (!vm) return false;
                    const snapshot = JSON.stringify(vm.toJSON());
                    dirty = false;
                    return window.BugIDE.save(snapshot);
                } catch (e) {
                    return false;
                }
            };
        }

        log('project_loaded', `${projectId} level=${level}`);
        window.BugIDE.pageReady();
    } catch (e) {
        log('project_load_failed', `${projectId}: ${e && e.message ? e.message : e}`);
        // 仍然报告 pageReady：页面本身是活的，不该让看门狗把这次失败
        // 误判成"主线程卡死"然后再重载一遍
        try {
            window.BugIDE.pageReady();
        } catch (e2) { /* ignore */ }
    }
};

if (native) {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, {once: true});
    } else {
        boot();
    }
}

export default {boot};
