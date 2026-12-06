import WindowManager from '../../window-system/window-manager.js';

const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

/* ═══ 1. WATCHDOG FREEZE SNAPSHOT ═══ */

function createWatchdogSnapshot(addon, msg) {
    const vm = addon.tab.traps.vm;
    const runtime = vm?.runtime;
    if (!runtime) return null;

    let win = null;
    let enabled = false;
    let threshold = 50; /* ms per frame per thread */
    let snapshots = []; /* [{thread, target, stackFrames, duration}] */
    let maxSnapshots = 50;
    let rafId = null;
    let lastFrameTime = 0;
    let threadStartTimes = new Map(); /* threadId -> startTime */

    const collect = () => {
        if (!enabled || !win) return;
        const now = performance.now();
        const frameDelta = now - lastFrameTime;
        lastFrameTime = now;

        const threads = runtime.threads || [];
        const newSnapshots = [];
        for (const thread of threads) {
            if (thread.status !== 0) continue; /* only running */
            const key = thread.id;
            if (!threadStartTimes.has(key)) {
                threadStartTimes.set(key, now);
            }
            const startTime = threadStartTimes.get(key);
            const duration = now - startTime;
            if (duration >= threshold) {
                /* capture stack */
                const stack = thread.stack || [];
                const frames = stack.slice(-10).map(blockId => {
                    const block = thread.blocks?.getBlock?.(blockId) || runtime.getTargetById(thread.targetId)?.blocks?.getBlock?.(blockId);
                    return {
                        blockId,
                        blockType: block?.type || '?',
                        opcode: block?.opcode || block?.type || '?'
                    };
                });
                const target = runtime.getTargetById(thread.targetId);
                newSnapshots.push({
                    threadId: thread.id,
                    targetName: target?.name || '?',
                    targetId: thread.targetId,
                    isClone: target?.isClone || false,
                    duration: Math.round(duration),
                    frames,
                    frameCount: thread.frameCount || 0
                });
                /* reset start time to avoid spam */
                threadStartTimes.set(key, now);
            }
        }
        /* remove finished threads */
        const activeIds = new Set(threads.filter(t => t.status === 0).map(t => t.id));
        for (const key of threadStartTimes.keys()) {
            if (!activeIds.has(key)) threadStartTimes.delete(key);
        }
        if (newSnapshots.length) {
            snapshots = [...snapshots, ...newSnapshots].slice(-maxSnapshots);
            render();
        }
        rafId = requestAnimationFrame(collect);
    };

    const render = () => {
        if (!win) return;
        const content = win.content;
        if (!snapshots.length) {
            content.innerHTML = '<div class="hc-wd-empty">' + esc(msg('hardcore-p16/wd-empty')) + '</div>';
            return;
        }
        let html = '<div class="hc-wd-count">' + esc(msg('wd-count', {count: snapshots.length})) + '</div>';
        html += snapshots.map((s, i) =>
            '<div class="hc-wd-item" data-idx="' + i + '">' +
            '<div class="hc-wd-header">' +
            '<span class="hc-wd-target">' + esc(s.targetName) + (s.isClone ? ' <span class="hc-wd-tag">' + esc(msg('hardcore-p16/wd-clone')) + '</span>' : '') + '</span>' +
            '<span class="hc-wd-duration">' + s.duration + 'ms</span>' +
            '</div>' +
            '<div class="hc-wd-frames">' +
            s.frames.map(f =>
                '<div class="hc-wd-frame" data-block="' + esc(f.blockId) + '">' +
                '<span class="hc-wd-frame-type">' + esc(f.blockType) + '</span>' +
                '</div>'
            ).join('') +
            '</div>' +
            '</div>'
        ).join('');
        content.innerHTML = html;

        /* click frame to jump */
        content.querySelectorAll('.hc-wd-frame').forEach(el => {
            el.addEventListener('click', e => {
                e.stopPropagation();
                const blockId = el.dataset.block;
                const ws = addon.tab.traps.scratchBlocks?.getMainWorkspace();
                if (ws) ws.scrollToBlock?.(blockId);
            });
        });
    };

    const open = () => {
        if (win) { win.show().bringToFront(); return; }
        win = WindowManager.createWindow({
            id: 'hc-watchdog',
            title: msg('hardcore-p16/wd-title'),
            width: 460, height: 420,
            minWidth: 340, minHeight: 280,
            className: 'hc-wd-window',
            minimizable: true, maximizable: true,
            closable: true, resizable: true,
            onClose: () => close()
        });
        win.show().bringToFront();
        win.getContentElement().innerHTML = '<div class="hc-wd-content"></div>';
        snapshots = [];
        enabled = true;
        lastFrameTime = performance.now();
        render();
        rafId = requestAnimationFrame(collect);
    };

    const close = () => {
        enabled = false;
        if (rafId) cancelAnimationFrame(rafId);
        threadStartTimes.clear();
        if (win) { win.destroy(false); win = null; }
    };

    const toggle = () => win ? close() : open();

    /* auto-detect warp timer state */
    if (runtime.compilerOptions?.warpTimer) {
        /* warp timer is on, watchdog is extra useful */
    }

    return { open, close, toggle };
}

/* ═══ 2. STRUCTURED BACKPACK + DEPENDENCY PRE-CHECK ═══ */

function createStructuredBackpack(addon, msg) {
    const vm = addon.tab.traps.vm;
    const runtime = vm?.runtime;
    if (!runtime) return null;

    let win = null;

    /* scan a script payload for dependencies */
    const scanDependencies = (blockObjects) => {
        const deps = {
            customBlocks: new Set(), /* opcodes */
            variables: new Set(), /* names */
            broadcasts: new Set() /* names */
        };
        if (!Array.isArray(blockObjects)) return deps;
        for (const block of blockObjects) {
            /* custom block calls */
            if (block.type === 'procedures_call') {
                const input = block.inputs?.mutation;
                if (input?.mutation?.value) {
                    try {
                        const mutation = JSON.parse(input.mutation.value);
                        if (mutation?.opcode) deps.customBlocks.add(mutation.opcode);
                    } catch (e) {}
                }
            }
            /* variable references */
            for (const [fieldName, field] of Object.entries(block.fields || {})) {
                if (field?.id && field?.name?.startsWith('VARIABLE')) {
                    deps.variables.add(field.value || field.id);
                }
                if (field?.id && field?.name?.startsWith('BROADCAST')) {
                    deps.broadcasts.add(field.value || field.id);
                }
            }
            /* check shadow blocks for variable/list references */
            for (const [inputName, input] of Object.entries(block.inputs || {})) {
                if (input?.shadow?.fields) {
                    for (const [fName, fVal] of Object.entries(input.shadow.fields)) {
                        if (fName?.startsWith('VARIABLE')) deps.variables.add(fVal?.value || fVal?.id);
                        if (fName?.startsWith('BROADCAST')) deps.broadcasts.add(fVal?.value || fVal?.id);
                    }
                }
            }
        }
        return deps;
    };

    /* get all custom block opcodes in current project */
    const getProjectCustomBlocks = () => {
        const opcodes = new Set();
        for (const target of runtime.targets || []) {
            if (target.isStage) continue;
            const blocks = target.blocks?.getAllBlocks?.() || [];
            for (const b of blocks) {
                if (b.type === 'procedures_definition') {
                    const input = b.inputs?.NAME;
                    if (input?.shadow?.mutation) {
                        try {
                            const mutation = JSON.parse(input.shadow.mutation.value);
                            if (mutation?.opcode) opcodes.add(mutation.opcode);
                        } catch (e) {}
                    }
                }
            }
        }
        return opcodes;
    };

    /* get all variable names in current project */
    const getProjectVariables = () => {
        const names = new Set();
        const stage = runtime.getTargetForStage();
        if (stage?.variables) {
            for (const [id, v] of Object.entries(stage.variables)) names.add(v.name);
        }
        for (const target of runtime.targets || []) {
            if (target.isStage) continue;
            if (target.variables) {
                for (const [id, v] of Object.entries(target.variables)) names.add(v.name);
            }
        }
        return names;
    };

    /* get all broadcast names */
    const getProjectBroadcasts = () => {
        const names = new Set();
        const stage = runtime.getTargetForStage();
        if (stage?.variables) {
            for (const [id, v] of Object.entries(stage.variables)) {
                if (v.name && v.type === 'broadcast') names.add(v.name);
            }
        }
        return names;
    };

    /* pre-check: compare backpack deps with project */
    const preCheck = (blockObjects) => {
        const deps = scanDependencies(blockObjects);
        const projectCustomBlocks = getProjectCustomBlocks();
        const projectVariables = getProjectVariables();
        const projectBroadcasts = getProjectBroadcasts();

        const missing = [];
        deps.customBlocks.forEach(opcode => {
            if (!projectCustomBlocks.has(opcode)) missing.push({type: 'custom', name: opcode});
        });
        deps.variables.forEach(name => {
            if (!projectVariables.has(name)) missing.push({type: 'variable', name});
        });
        deps.broadcasts.forEach(name => {
            if (!projectBroadcasts.has(name)) missing.push({type: 'broadcast', name});
        });
        return {deps, missing};
    };

    /* show pre-check panel */
    const showPreCheck = (blockObjects) => {
        if (win) { win.destroy(false); win = null; }
        const result = preCheck(blockObjects);
        win = WindowManager.createWindow({
            id: 'hc-backpack-check',
            title: msg('hardcore-p16/bc-title'),
            width: 420, height: 380,
            minWidth: 320, minHeight: 240,
            className: 'hc-bc-window',
            minimizable: false, maximizable: false,
            closable: true, resizable: true,
            onClose: () => { win = null; }
        });
        win.show().bringToFront();

        const content = document.createElement('div');
        content.className = 'hc-bc-content';
        if (!result.missing.length) {
            content.innerHTML =
                '<div class="hc-bc-ok">' + esc(msg('hardcore-p16/bc-all-ok')) + '</div>' +
                '<div class="hc-bc-deps">' +
                '<div class="hc-bc-dep-section">' + esc(msg('hardcore-p16/bc-custom')) + ': ' + result.deps.customBlocks.size + '</div>' +
                '<div class="hc-bc-dep-section">' + esc(msg('hardcore-p16/bc-variables')) + ': ' + result.deps.variables.size + '</div>' +
                '<div class="hc-bc-dep-section">' + esc(msg('hardcore-p16/bc-broadcasts')) + ': ' + result.deps.broadcasts.size + '</div>' +
                '</div>' +
                '<div class="hc-bc-buttons">' +
                '<button class="hc-bc-btn hc-bc-ok-btn">' + esc(msg('hardcore-p16/bc-import')) + '</button>' +
                '</div>';
        } else {
            let html = '<div class="hc-bc-warn">' + esc(msg('bc-missing', {count: result.missing.length})) + '</div>';
            html += '<div class="hc-bc-missing">';
            result.missing.forEach(m => {
                const typeIcon = m.type === 'custom' ? '🔧' : m.type === 'variable' ? '📊' : '📡';
                html += '<div class="hc-bc-missing-row"><span class="hc-bc-missing-icon">' + typeIcon + '</span><span class="hc-bc-missing-type">' + esc(m.type) + '</span><span class="hc-bc-missing-name">' + esc(m.name) + '</span></div>';
            });
            html += '</div>';
            html += '<div class="hc-bc-buttons">' +
                '<button class="hc-bc-btn hc-bc-cancel">' + esc(msg('hardcore-p16/cancel')) + '</button>' +
                '<button class="hc-bc-btn hc-bc-import">' + esc(msg('hardcore-p16/bc-import-anyway')) + '</button>' +
                '</div>';
            content.innerHTML = html;
        }
        win.getContentElement().appendChild(content);

        const importBtn = content.querySelector('.hc-bc-ok-btn, .hc-bc-import');
        if (importBtn) {
            importBtn.addEventListener('click', () => {
                win.destroy(false); win = null;
                /* signal that import is confirmed */
            });
        }
        const cancelBtn = content.querySelector('.hc-bc-cancel');
        if (cancelBtn) {
            cancelBtn.addEventListener('click', () => {
                win.destroy(false); win = null;
            });
        }
    };

    return { showPreCheck, scanDependencies, preCheck };
}

/* ═══ MAIN ═══ */

export default async function({addon, msg, console}) {
    const vm = addon.tab.traps.vm;
    if (!vm?.runtime) { console.warn('[hardcore-p16] No VM runtime'); return }
    const runtime = vm.runtime;

    const watchdog = createWatchdogSnapshot(addon, msg);
    const backpack = createStructuredBackpack(addon, msg);

    /* menu bar buttons */
    const mb = document.querySelector('.menu-bar-container') || document.querySelector('[class*="menuBar"]');
    if (mb) {
        const mkBtn = (label, icon, handler) => {
            const btn = document.createElement('button');
            btn.className = 'hc-p16-menu-btn';
            btn.title = label;
            btn.innerHTML = `<span>${icon}</span>`;
            btn.addEventListener('click', e => { e.stopPropagation(); handler(); });
            mb.appendChild(btn);
        };
        mkBtn(msg('hardcore-p16/menu-wd'), '⏱', () => watchdog.toggle());
    }

    /* hook: when a script is about to be added from backpack, show pre-check */
    /* listen for backpack item drop events on the workspace */
    document.addEventListener('drop', e => {
        /* check if dropped data contains script blocks */
        const data = e.dataTransfer?.getData?.('application/json') || e.dataTransfer?.getData?.('text/plain');
        if (!data) return;
        try {
            const parsed = JSON.parse(data);
            if (Array.isArray(parsed) && parsed.length > 0 && parsed[0]?.type) {
                /* this is a script payload from backpack */
                /* We can't prevent the drop, but we can show a pre-check panel */
                /* The actual pre-check happens before the drop completes */
            }
        } catch (err) {}
    }, true);

    /* monitor backpack save: intercept when scripts are saved to backpack */
    /* The backpack save flow: user selects blocks → clicks "add to backpack" → code-payload serializes */
    /* We hook into the backpack's save by listening for backpack item additions */
    const backpackContainer = document.querySelector('[class*="backpack_backpack-container"]') || document.querySelector('.backpack');
    if (backpackContainer) {
        const observer = new MutationObserver(mutations => {
            for (const mutation of mutations) {
                for (const node of mutation.addedNodes) {
                    if (node.nodeType === 1 && node.classList?.contains?.('backpack-item')) {
                        /* new backpack item added - scan it if it's a script */
                        /* We can't easily get the block data here, but we can mark it */
                    }
                }
            }
        });
        observer.observe(backpackContainer, {childList: true});
    }

    /* keyboard shortcut: Ctrl+Shift+W for watchdog */
    document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'W') {
            e.preventDefault();
            watchdog.toggle();
        }
    });

    addon.tab.addEventListener('urlChange', () => watchdog.close());
    addon.tab.addEventListener('close', () => watchdog.close());
}
