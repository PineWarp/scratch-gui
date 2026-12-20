/**
 * 按场景的引擎时钟。
 *
 * 光照的渐变和闪烁、粒子、物理读的是同一个时间，规矩只有一条：
 *
 *  - 走的是**真实流逝的时间**，一步最多算十分之一秒（切到别的标签页、卡了一下，回来不会一下子跳过去）；
 *  - **作品暂停时不走**（VM 暂停时没有步进，这里自然不推进；恢复后的第一步也封顶）；
 *  - **场景暂停时那个场景不走**（做暂停菜单的正路：四家同停）；
 *  - **场景不在场上时不走**（休眠、卸载的）。在场上就走，不管它有没有脚本在跑——编辑器里作品停着，
 *    灯照样闪、粒子照样喷。
 *
 * 在 VM 每一步的 BEFORE_EXECUTE 里推进，所以同一步里积木和各家的 AFTER_EXECUTE 读到的是同一个时刻。
 * 一个 runtime 一份（谁先要谁建），键是那个场景的舞台。
 *
 * `scene.world.timeScale`（全场慢动作）只留了键，这一版不读。
 */

/*
 * 时钟挂在 runtime 上，不放在模块里：每个扩展包各打包了一份 fx-core，放模块里就是一家一个，
 * 起点各不相同。用全局登记的 Symbol，谁先要谁建，后来的拿到同一个对象。
 */
const KEY = Symbol.for('gandi.engine.sceneClock');

const MAX_STEP = 0.1;

const createClock = runtime => {
    const times = new WeakMap();    // 舞台 → {t, dt, at}：at 是这条记录最后一次被推进是第几步
    // 没有舞台的 runtime（裸跑的测试）也给一个能用的时间
    const bare = {t: 0, dt: 0, at: 0};
    let last = 0;
    let step = 0;

    const entry = stage => {
        if (!stage) {
            return bare;
        }
        let e = times.get(stage);
        if (!e) {
            e = {t: 0, dt: 0, at: 0};
            times.set(stage, e);
        }
        return e;
    };

    /** 推进一条记录。 */
    const advance = (e, d) => {
        e.dt = d;
        e.t += d;
        e.at = step;
    };
    /** 这一步走了多少：这一步没被推进过的（场景离场了、暂停着）就是 0，不留着上一次的数。 */
    const deltaOf = e => (e.at === step ? e.dt : 0);

    const foreground = () => runtime.getForegroundStage?.() ?? runtime.getTargetForStage?.() ?? null;
    const stageOf = target => (target && runtime.getStageForTarget?.(target)) ?? runtime.getTargetForStage?.() ?? null;

    const tick = () => {
        const now = performance.now();
        const dt = last ? Math.min((now - last) / 1000, MAX_STEP) : 0;
        last = now;
        step++;
        advance(bare, dt);
        const scenes = runtime.scenes;
        const list = scenes && Array.isArray(scenes.scenes) ? scenes.scenes : null;
        let any = false;
        if (list) {
            for (const scene of list) {
                // 只有在场上的场景走；暂停的在场上但不走
                if (!scene || scene.state !== 'live') {
                    continue;
                }
                let stage = null;
                try {
                    stage = scenes.stageOfScene(scene);
                } catch {
                    stage = null;
                }
                if (!stage) {
                    continue;
                }
                any = true;
                advance(entry(stage), scene.paused ? 0 : dt);
            }
        }
        if (!any) {
            // 没有场景记录（作品刚装载、老路径建的 runtime）：就是前台那一个
            const stage = foreground();
            if (stage) {
                advance(entry(stage), dt);
            }
        }
    };
    runtime.on('BEFORE_EXECUTE', tick);

    const clock = {
        /** 这个场景的引擎时间（秒）。不给舞台就是前台的。 */
        now: stage => entry(stage ?? foreground()).t,
        /** 这个场景这一步走了多少秒（暂停时是 0）。 */
        delta: stage => deltaOf(entry(stage ?? foreground())),
        /** 这个角色所在场景的时间。积木里用：线程在跑哪个场景就是哪个。 */
        nowFor: target => entry(stageOf(target)).t,
        deltaFor: target => deltaOf(entry(stageOf(target))),
        /** 第几步（VM 每步进一次加一）。 */
        get step () {
            return step;
        },
        /** 整个 runtime 不要了才调：别家也在读同一个，扩展自己卸载时不要调。 */
        dispose () {
            runtime.off('BEFORE_EXECUTE', tick);
            if (runtime[KEY] === clock) {
                delete runtime[KEY];
            }
        }
    };
    return clock;
};

/**
 * 这个 runtime 的场景时钟（一个 runtime 共用一份，光照、粒子、物理拿到的是同一个对象）。
 * @param {object} runtime scratch-vm 的 runtime
 * @returns {{now: function, delta: function, nowFor: function, deltaFor: function, step: number}} 时钟
 */
export function sceneClockOf (runtime) {
    let clock = runtime[KEY];
    if (!clock) {
        clock = createClock(runtime);
        Object.defineProperty(runtime, KEY, {value: clock, configurable: true, enumerable: false, writable: true});
    }
    return clock;
}
