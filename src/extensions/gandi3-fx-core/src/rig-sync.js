import {anchorOf, localOnStage, objectDataOf, objectItemsOf, objectIdOfTarget, storeVersionOf} from './host.js';

/**
 * 把物体上的挂件每帧同步进运行时。
 *
 * 引擎扩展的配置挂在物体（造型文件夹）上，运行时要的是「舞台上每一个角色和克隆体
 * 现在该有什么」。这里每一步扫一遍 targets：
 *
 *   - 一个角色（本体或克隆体）当前造型所属的物体上有这一节，就 `apply`；
 *   - 它换到了别的物体、被删了，就 `remove`；隐藏了按 `hiddenPolicy` 处理；
 *   - 积木改的临时覆盖（`override`）只作用于这一只，换物体时清掉。
 *
 * 一节要么是**一份**（`many: false`，物体上的材质、刚体这种），要么是**一列挂件**
 * （`many: true`，灯、发射器、碰撞体这种，一个物体想装几个装几个）。一列的情况下
 * 每个挂件各自 apply / remove，回调里带 `itemId`。
 *
 * 几百个克隆体每帧扫一遍，所以这里只做整数比较：一只角色的 (当前造型, 存档版本,
 * 覆盖计数, 隐藏) 没变就复用上一步算好的挂件列表，`apply` 带 `changed: false`；位姿
 * （挂点的舞台坐标、角色方向）变了 0.5px 以上才调 `move`。
 *
 * @param {object} runtime scratch-vm 的 runtime
 * @param {object} spec
 * @param {string} spec.ns registerObjectSection 的 id
 * @param {object} spec.defaults 默认值
 * @param {boolean} [spec.many] 这一节是一列挂件
 * @param {'remove' | 'keep' | ((item) => 'remove' | 'keep')} [spec.hiddenPolicy] 角色隐藏时：'remove'（默认）
 *   整套拆掉，发射器是这样；'keep' 照常 apply、ctx 里带 hidden，让运行时自己决定（物理的隐藏三档在
 *   控制器里，拆掉身体它就没机会处理了）。给函数就是按件决定：光照的灯有一项「角色隐藏时照常亮」，
 *   留下的那几件照常 apply（ctx.hidden 为真），其余拆掉
 * @param {boolean} [spec.inheritOverrides] 克隆体出生时要不要带上来源此刻的覆盖，默认带
 *   （见下面 onCreated）。不想要的传 false
 * @param {(target, data, stagePoint, ctx: {objectId, itemId, fresh, changed, hidden, step}) => void} spec.apply
 *   该有：建或更新。每步都调；`changed` 为假表示数据和上一步一样，只需要处理每帧都变的东西（闪烁之类）
 * @param {(target, itemId, stagePoint, ctx: {objectId, data, hidden}) => void} [spec.move] 位姿变了（不含刚建的那一步）
 * @param {(target, ctx: {objectId, itemId}) => void} spec.remove 不该有：拆掉
 * @param {(data) => boolean} [spec.active] 这份数据算不算「开着」，默认看 data.on
 * @param {boolean} [spec.manual] 不自己挂 AFTER_EXECUTE，由拥有者每帧调 `refresh()`。粒子要这样：
 *   它得先把发射器摆到角色这一帧的位置、再模拟，挂在同一个事件上谁先谁后取决于注册顺序，
 *   粒子会在上一帧的位置出生。
 */
export function createRigSync (runtime, spec) {
    const many = Boolean(spec.many);
    const keepHidden = spec.hiddenPolicy === 'keep';
    const hiddenPerItem = typeof spec.hiddenPolicy === 'function' ? spec.hiddenPolicy : null;
    // target → {objectId, ci, v, ov, hidden, items: 上一步的挂件列表, pose: Map<itemId, {x, y, dir}>}
    const live = new Map();
    const overrides = new WeakMap();      // target → {objectId, all: patch, byItem: {[itemId]: patch}}
    // 覆盖的计数只增不减：删掉再加也是新值，才不会跟上一步的键撞上
    const ovCount = new WeakMap();        // target → number
    // WeakMap 没法遍历；停止时要清的是「有覆盖的」而不是「正生效的」——隐藏着或关着的那只也算
    const overridden = new Set();
    const active = spec.active || (d => d.on !== false);
    const NONE = Object.freeze([]);
    const ORIGIN = Object.freeze({x: 0, y: 0});
    let stepNo = 0;

    const bumpOv = target => {
        ovCount.set(target, (ovCount.get(target) ?? 0) + 1);
    };

    const merged = (target, base, itemId) => {
        const o = overrides.get(target);
        if (!o || o.objectId !== objectIdOfTarget(target)) {
            return base;
        }
        return {...base, ...o.all, ...(o.byItem[itemId] || {})};
    };

    /** 这一只现在有哪些挂件（一份的那种就是 [{id: ''}]），含覆盖。 */
    const itemsFor = target => {
        if (!many) {
            return [{...merged(target, objectDataOf(target, spec.ns, spec.defaults), ''), id: ''}];
        }
        const base = objectItemsOf(target, spec.ns, spec.defaults);
        /*
         * 没有积木改过这一只，就把存档那份原样交出去。
         *
         * 这里每件都 {...} 一次的话，同步层就没法按引用判断「这一件变没变」—— 全是新
         * 对象，只能每帧把每一件重新应用一遍。有覆盖的那些照旧合并（它们本来就每帧在变）。
         */
        if (!overrides.has(target)) {
            return base;
        }
        return base.map(it => ({...merged(target, it, it.id), id: it.id}));
    };
    const dataFor = (target, itemId = '') => itemsFor(target).find(it => it.id === itemId) ?? {...spec.defaults, id: itemId};

    const dropOverride = target => {
        if (overrides.has(target)) {
            bumpOv(target);
        }
        overrides.delete(target);
        overridden.delete(target);
    };

    /*
     * 克隆体出生时带上来源此刻的覆盖。
     *
     * Scratch 里克隆体继承的是「克隆那一刻的样子」（特效、变量、位置都抄一份）；积木改过的灯、
     * 发射器也该一样：本体把灯调红了再克隆，克隆体的灯就是红的。只抄值，之后各改各的。
     *
     * VM 发 targetWasCreated 时给的来源永远是本体（`sprite.clones[0]`），哪怕是一只克隆体在
     * 「克隆 自己」。真正的来源是正在执行那条线程的角色：同一个角色就认它，别的角色（「克隆
     * 角色2」）才认本体。事件发在 makeClone 抄造型之前，所以这里不比对物体：覆盖里记着它是
     * 哪个物体的，取值时对不上自然不生效。
     */
    const onCreated = (target, source) => {
        if (!target || !source || target === source) {
            return;
        }
        const running = runtime.sequencer?.activeThread?.target;
        const from = running && running !== target && running.sprite === target.sprite ? running : source;
        const o = overrides.get(from);
        if (!o) {
            return;
        }
        const byItem = {};
        for (const id in o.byItem) {
            byItem[id] = {...o.byItem[id]};
        }
        overrides.set(target, {objectId: o.objectId, all: {...o.all}, byItem});
        overridden.add(target);
        bumpOv(target);
    };
    if (spec.inheritOverrides !== false) {
        runtime.on('targetWasCreated', onCreated);
    }

    /*
     * 一只角色出错只跳过它自己。
     *
     * 以前整个 step 包在一个 try 里：第 65 个克隆体的发射器超了上限、抛一个错，这一帧剩下
     * 的角色全都没同步，后面清理已删克隆体的那段也没跑 —— 每一帧都卡在同一只上，死掉的
     * 克隆体的发射器永远删不掉。同一句错误每秒最多报一次，别刷满控制台。
     */
    const reported = new Map();
    const report = error => {
        const message = String(error?.message || error);
        const now = performance.now();
        if ((reported.get(message) ?? -Infinity) > now - 1000) {
            return;
        }
        reported.set(message, now);
        if (reported.size > 64) {
            reported.clear();
        }
        console.error(`[${spec.ns}] 同步出错`, error);
    };
    const guarded = (fn, ...args) => {
        try {
            fn(...args);
        } catch (error) {
            report(error);
        }
    };

    const removeAll = (target, had) => {
        for (const itemId of had.pose.keys()) {
            guarded(spec.remove, target, {objectId: had.objectId, itemId});
        }
    };

    const step = () => {
        const t0 = performance.now();
        const stats = globalThis.__engineStats;
        let applies = 0;
        stepNo++;
        const seen = new Set();
        for (const target of runtime.targets || []) {
            if (target.isStage) {
                continue;
            }
            try {
                applies += syncTarget(target, seen);
            } catch (error) {
                // 这一只算「还在」：别让下面的清理把它上一步建好的东西拆掉
                if (live.has(target)) {
                    seen.add(target);
                }
                report(error);
            }
        }
        for (const [target, had] of live) {
            if (!seen.has(target)) {
                removeAll(target, had);
                live.delete(target);
            }
        }
        // 克隆体带着覆盖被删了：overridden 是强引用，不清它这只就一直留到停止
        if (overridden.size) {
            const targets = runtime.targets || [];
            for (const target of [...overridden]) {
                if (!targets.includes(target)) {
                    dropOverride(target);
                }
            }
        }
        if (stats) {
            stats.syncSteps++;
            stats.syncApplies += applies;
            stats.syncMs += performance.now() - t0;
        }
    };

    /** 同步一只角色；返回这一步真正 apply 了几件。 */
    const syncTarget = (target, seen) => {
        let applies = 0;
        {
            const objectId = objectIdOfTarget(target);
            let had = live.get(target);
            if (had && had.objectId !== objectId) {
                // 换到了别的物体：整套换，临时覆盖也作废
                removeAll(target, had);
                live.delete(target);
                dropOverride(target);
                had = undefined;
            }
            const hidden = target.visible === false;
            const ci = target.currentCostume ?? 0;
            const v = storeVersionOf(target);
            const ov = ovCount.get(target) ?? 0;
            const changed = !had || had.ci !== ci || had.v !== v || had.ov !== ov || had.hidden !== hidden;
            let items;
            if (changed) {
                if (hidden && hiddenPerItem) {
                    // 按件决定：留下来的照常 apply，别的当它没有
                    items = itemsFor(target).filter(active).filter(it => hiddenPerItem(it) === 'keep');
                } else {
                    items = hidden && !keepHidden ? NONE : itemsFor(target).filter(active);
                }
            } else {
                items = had.items;
            }
            if (!had && items.length === 0) {
                return 0;
            }
            const now = had ?? {objectId, ci, v, ov, hidden, items, pose: new Map()};
            if (changed) {
                now.ci = ci;
                now.v = v;
                now.ov = ov;
                now.hidden = hidden;
                now.items = items;
                for (const itemId of [...now.pose.keys()]) {
                    if (!items.some(it => it.id === itemId)) {
                        spec.remove(target, {objectId, itemId});
                        now.pose.delete(itemId);
                    }
                }
            }
            const dir = target.direction;
            for (const it of items) {
                // 挂在挂点上，再加这一件自己的偏移（dx / dy，本地坐标）
                const base = anchorOf(target, it.anchor || '') ?? ORIGIN;
                const at = localOnStage(target, {x: base.x + Number(it.dx || 0), y: base.y + Number(it.dy || 0)});
                const pose = now.pose.get(it.id);
                const fresh = !pose;
                if (fresh || changed) {
                    applies++;
                }
                try {
                    spec.apply(target, it, at, {objectId, itemId: it.id, fresh, changed: fresh || changed, hidden, step: stepNo});
                } catch (error) {
                    // 只这一件没建成：不记位姿，下一步当新的再试
                    report(error);
                    continue;
                }
                if (fresh) {
                    now.pose.set(it.id, {x: at.x, y: at.y, dir});
                } else if (Math.abs(pose.x - at.x) >= 0.5 || Math.abs(pose.y - at.y) >= 0.5 || pose.dir !== dir) {
                    pose.x = at.x;
                    pose.y = at.y;
                    pose.dir = dir;
                    if (spec.move) {
                        spec.move(target, it.id, at, {objectId, data: it, hidden});
                    }
                }
            }
            if (now.pose.size) {
                live.set(target, now);
                seen.add(target);
            } else {
                live.delete(target);
            }
        }
        return applies;
    };

    const onStep = () => {
        try {
            step();
        } catch (error) {
            report(error);
        }
    };
    const onStop = () => {
        // 停止时把积木改的临时覆盖清掉：下次运行从物体的默认值开始
        for (const target of [...overridden]) {
            dropOverride(target);
        }
    };
    if (!spec.manual) {
        runtime.on('AFTER_EXECUTE', onStep);
    }
    runtime.on('PROJECT_STOP_ALL', onStop);

    return {
        /** 这一只现在生效的数据（含覆盖）；一列的那种给 itemId。 */
        dataFor,
        /** 这一只现在的全部挂件（含覆盖）。 */
        items: itemsFor,
        /** 积木改这一只：不写回物体。不给 itemId 就改它的每一件。 */
        override (target, patch, itemId) {
            const objectId = objectIdOfTarget(target);
            let o = overrides.get(target);
            if (!o || o.objectId !== objectId) {
                o = {objectId, all: {}, byItem: {}};
                overrides.set(target, o);
            }
            overridden.add(target);
            if (itemId === undefined || itemId === null) {
                // 值是 undefined 的键：把这一项覆盖拿掉（回到物体上存的那个值），不是「盖成 undefined」
                for (const [key, value] of Object.entries(patch)) {
                    if (value === undefined) {
                        delete o.all[key];
                    } else {
                        o.all[key] = value;
                    }
                }
            } else {
                o.byItem[itemId] = {...(o.byItem[itemId] || {}), ...patch};
            }
            bumpOv(target);
        },
        clearOverride (target, itemId) {
            if (itemId === undefined || itemId === null) {
                dropOverride(target);
            } else {
                const o = overrides.get(target);
                if (o) {
                    delete o.byItem[itemId];
                    bumpOv(target);
                }
            }
        },
        /**
         * 清掉一批角色的临时覆盖。场景「从头开始」时用：只清那个场景的角色，别的场景还在跑。
         * @param {(target) => boolean} pick 清不清这一只
         */
        clearOverridesWhere (pick) {
            for (const target of [...overridden]) {
                if (pick(target)) {
                    dropOverride(target);
                }
            }
        },
        /** 现在有几只在生效。 */
        count: () => live.size,
        /** 立刻扫一遍（编辑器里改了配置时）。 */
        refresh: onStep,
        /**
         * 只同步这一只：积木改了它的覆盖、马上要用到结果时用。
         * 几百个克隆体各改各的，每次都扫全场就是平方级的活。
         */
        refreshTarget (target) {
            if (!target || target.isStage || !(runtime.targets || []).includes(target)) {
                return;
            }
            try {
                syncTarget(target, new Set());
            } catch (error) {
                report(error);
            }
        },
        dispose () {
            if (!spec.manual) {
                runtime.off('AFTER_EXECUTE', onStep);
            }
            runtime.off('PROJECT_STOP_ALL', onStop);
            runtime.off('targetWasCreated', onCreated);
            for (const [target, had] of live) {
                removeAll(target, had);
            }
            live.clear();
            overridden.clear();
        }
    };
}
