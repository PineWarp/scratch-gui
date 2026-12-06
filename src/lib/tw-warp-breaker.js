/**
 * Warp 线程超时熔断（GUI 层安全网，不修改 scratch-vm 源码）。
 *
 * 背景：scratch-vm 的 warp（加速）线程在单次 `sequencer.stepThread` 里会连续执行
 * 多个积木，解释执行时受硬编码 `Sequencer.WARP_TIME`（500ms）限制；但编译线程
 * （`thread.isCompiled`）走 `compilerExecute`，当编译选项 `warpTimer` 关闭时，warp
 * 模式下完全不检查超时，一段长计算可能长时间占用主线程。
 *
 * 本模块包装 `sequencer.stepThread`：记录每次 step 的 wall-clock 起始时间，step
 * 返回后若耗时超过可配置阈值且线程仍处于 RUNNING，则把状态设为 YIELD_TICK，强制
 * 让出一次——线程不会被杀死，下一帧 `stepThreads` 会把 YIELD_TICK 复位为 RUNNING
 * 继续执行。这与内置「循环计时器」（编译期插入 isStuck 检查）互补，不冲突。
 *
 * 作用范围是所有线程，warp 模式最容易触发；普通线程一步只执行一个积木，只有该积木
 * 本身耗时超阈值才会让出，语义上同样安全。
 *
 * 局限（诚实说明）：JavaScript 单线程无法中断一个正在同步执行、永不返回的积木。
 * 本熔断在「每次 step 返回后」检查，只能让长脚本从下一帧起分帧推进，无法缩短已经
 * 发生的那一次超时，也无法打断单个内部死循环的积木。
 *
 * 性能：阈值 <= 0（禁用）时完全卸载包装，恢复原始 stepThread，零额外开销。
 */

// 与 scratch-vm engine/thread.js 的静态常量保持一致
const THREAD_STATUS_RUNNING = 0;
const THREAD_STATUS_YIELD_TICK = 3;

// 本地持久化键（通过 safe-storage 读写，隐私模式下安全降级）
const WARP_BREAKER_STORAGE_KEY = 'tw-warp-breaker-threshold';

// 每个 vm 实例的安装状态用 WeakMap 跟踪：避免重复包装，vm 回收后自动释放
const installed = new WeakMap();

const now = () => (
    typeof performance !== 'undefined' && typeof performance.now === 'function' ?
        performance.now() :
        Date.now()
);

/**
 * 安装 / 更新 / 卸载 warp 超时熔断器。幂等：重复调用只更新阈值。
 * @param {object} vm scratch-vm 实例
 * @param {number} thresholdMs 阈值（毫秒）。<= 0 或非有限值表示禁用并卸载包装。
 */
const applyWarpBreaker = (vm, thresholdMs) => {
    if (!vm || !vm.runtime || !vm.runtime.sequencer) return;
    const sequencer = vm.runtime.sequencer;
    const threshold = Number(thresholdMs);
    const enabled = Number.isFinite(threshold) && threshold > 0;
    const state = installed.get(vm);

    if (!enabled) {
        // 卸载：恢复原始 stepThread，消除任何额外开销
        if (state) {
            sequencer.stepThread = state.original;
            installed.delete(vm);
        }
        return;
    }

    if (state) {
        // 已安装，仅更新阈值（包装闭包读取 record.threshold）
        state.threshold = threshold;
        return;
    }

    const original = sequencer.stepThread;
    const record = {original, threshold};
    installed.set(vm, record);

    sequencer.stepThread = function (thread) {
        const start = now();
        const result = original.call(this, thread);
        // 仅当线程仍在运行且本次 step 耗时超阈值时，强制单 tick 让出。
        // 不杀死线程：下一帧 stepThreads 会把 YIELD_TICK 复位为 RUNNING。
        if (thread.status === THREAD_STATUS_RUNNING &&
            now() - start > record.threshold) {
            thread.status = THREAD_STATUS_YIELD_TICK;
        }
        return result;
    };
};

export {
    applyWarpBreaker,
    WARP_BREAKER_STORAGE_KEY
};
export default applyWarpBreaker;
