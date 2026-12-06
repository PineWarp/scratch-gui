import WindowManager from '../../window-system/window-manager.js';

const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

/* ═══ CONDITIONAL BREAKPOINTS ═══ */

function createConditionalBreakpoints(addon, msg) {
    const vm = addon.tab.traps.vm;
    const runtime = vm?.runtime;
    if (!runtime) return null;

    /* breakpoints: Map<blockId, {condition: string, targetId: string}> */
    const breakpoints = new Map();
    let contextMenuInjected = false;

    /* inject context menu item for setting breakpoints */
    const injectContextMenu = () => {
        if (contextMenuInjected) return;
        contextMenuInjected = true;
        const ws = addon.tab.traps.scratchBlocks?.getMainWorkspace?.();
        if (!ws) return;
        const originalShow = ws.showContextMenu_;
        if (originalShow.__bpPatched) return;
        originalShow.__bpPatched = true;
        ws.showContextMenu_ = function (opts) {
            const block = this.getSelection()?.rootBlock || this.getSelectedBlock?.();
            if (!block) { originalShow.call(this, opts); return; }
            const blockId = block.id;
            const existing = breakpoints.get(blockId);
            const menuItems = [];
            if (existing) {
                menuItems.push({
                    text: msg('hardcore-p2/remove-bp'),
                    enabled: true,
                    callback: () => { breakpoints.delete(blockId); }
                });
            } else {
                menuItems.push({
                    text: msg('hardcore-p2/set-bp'),
                    enabled: true,
                    callback: () => { openBPForm(blockId, block); }
                });
            }
            if (menuItems.length) {
                opts = opts || [];
                if (Array.isArray(opts)) {
                    opts = opts.concat(menuItems);
                } else if (typeof opts === 'function') {
                    /* Blockly menu callback - we can't easily inject, skip */
                }
            }
            originalShow.call(this, opts);
        };
    };

    /* form to set condition */
    let bpWin = null;
    const openBPForm = (blockId, block) => {
        if (bpWin) { bpWin.destroy(false); bpWin = null; }
        bpWin = WindowManager.createWindow({
            id: 'hc-bp-form',
            title: msg('hardcore-p2/bp-title'),
            width: 360, height: 220,
            minWidth: 280, minHeight: 180,
            className: 'hc-bp-window',
            minimizable: false, maximizable: false,
            closable: true, resizable: false,
            onClose: () => { bpWin = null; }
        });
        bpWin.show().bringToFront();
        const content = document.createElement('div');
        content.className = 'hc-bp-content';
        content.innerHTML =
            '<div class="hc-bp-field">' +
            '<label class="hc-bp-label">' + esc(msg('hardcore-p2/bp-condition-label')) + '</label>' +
            '<input class="hc-bp-input" id="hc-bp-cond" type="text" placeholder="' + esc(msg('hardcore-p2/bp-placeholder')) + '" autocomplete="off" spellcheck="false" />' +
            '</div>' +
            '<div class="hc-bp-buttons">' +
            '<button class="hc-bp-btn hc-bp-cancel">' + esc(msg('hardcore-p2/cancel')) + '</button>' +
            '<button class="hc-bp-btn hc-bp-ok">' + esc(msg('hardcore-p2/ok')) + '</button>' +
            '</div>';
        bpWin.getContentElement().appendChild(content);
        const input = content.querySelector('#hc-bp-cond');
        setTimeout(() => input.focus(), 50);
        const ok = () => {
            const cond = input.value.trim();
            if (cond) {
                breakpoints.set(blockId, {condition: cond, targetId: vm.editingTarget?.id || null});
            }
            bpWin.destroy(false); bpWin = null;
        };
        const cancel = () => { bpWin.destroy(false); bpWin = null; };
        content.querySelector('.hc-bp-ok').addEventListener('click', ok);
        content.querySelector('.hc-bp-cancel').addEventListener('click', cancel);
        input.addEventListener('keydown', e => {
            e.stopPropagation();
            if (e.key === 'Enter') { e.preventDefault(); ok(); }
            if (e.key === 'Escape') { e.preventDefault(); cancel(); }
        });
    };

    /* check breakpoints on each step */
    const checkBreakpoints = () => {
        if (!runtime || breakpoints.size === 0) return;
        const engine = vm.__mwDebuggerController?.engine;
        if (!engine || engine.isPaused()) return;
        const threads = runtime.threads || [];
        for (const thread of threads) {
            if (thread.status !== 0) continue; /* only running threads */
            const stack = thread.stack || [];
            if (!stack.length) continue;
            const topBlockId = stack[stack.length - 1];
            if (!breakpoints.has(topBlockId)) continue;
            const bp = breakpoints.get(topBlockId);
            /* evaluate condition against thread context */
            const target = runtime.getTargetById(thread.targetId);
            if (!target) continue;
            try {
                const scope = {};
                if (target.variables) {
                    for (const [id, name] of Object.entries(target.variables)) {
                        scope[name] = target.lookupVariableById(id);
                    }
                }
                const keys = Object.keys(scope);
                const values = Object.values(scope);
                const transformed = bp.condition.replace(/\b(\w+)\b/g, (m, name) => {
                    const i = keys.findIndex(k => k.toLowerCase() === name.toLowerCase());
                    return i >= 0 ? `_v${i}` : m;
                });
                const fn = new Function(...keys, `return ${transformed};`);
                if (fn(...values)) {
                    engine.setPaused(true);
                    return;
                }
            } catch (e) { /* invalid condition */ }
        }
    };

    /* hook into after-step */
    const removeHook = runtime.__mwDebuggerController?.addAfterStepCallback(checkBreakpoints) || (() => {});

    /* DOM context menu fallback (right-click on block) */
    document.addEventListener('contextmenu', e => {
        const blockEl = e.target.closest('.blocklyBlock');
        if (!blockEl) return;
        const blockId = blockEl.getAttribute('data-id');
        if (!blockId) return;
        /* Blockly's own context menu will handle most cases; we add via showContextMenu_ hook */
    }, true);

    /* periodic check as fallback */
    const interval = setInterval(checkBreakpoints, 100);

    const dispose = () => {
        clearInterval(interval);
        removeHook();
        breakpoints.clear();
    };

    return { dispose, getBreakpoints: () => breakpoints };
}

/* ═══ CLONE CONTEXT SELECTOR ═══ */

function createCloneContext(addon, msg) {
    const vm = addon.tab.traps.vm;
    const runtime = vm?.runtime;
    if (!runtime) return null;

    let win = null;
    let selectedCloneId = null;
    let visible = false;

    const getClones = () => {
        const targets = runtime.targets || [];
        return targets.filter(t => !t.isStage && t.isClone);
    };

    const getCloneInfo = (clone) => {
        const vars = {};
        if (clone.variables) {
            for (const [id, name] of Object.entries(clone.variables)) {
                vars[name] = clone.lookupVariableById(id);
            }
        }
        const lists = {};
        if (clone.lists) {
            for (const [id, name] of Object.entries(clone.lists)) {
                lists[name] = clone.lookupListById ? clone.lookupListById(id) : [];
            }
        }
        return { vars, lists };
    };

    const render = () => {
        if (!win) return;
        const clones = getClones();
        const content = win.getContentElement();
        if (!clones.length) {
            content.innerHTML = '<div class="hc-cc-empty">' + esc(msg('hardcore-p2/no-clones')) + '</div>';
            return;
        }
        /* clone selector */
        let html = '<div class="hc-cc-selector"><label>' + esc(msg('hardcore-p2/clone-selector')) + '</label><select class="hc-cc-select">';
        html += '<option value="">— ' + esc(msg('hardcore-p2/all-targets')) + ' —</option>';
        clones.forEach(c => {
            html += `<option value="${esc(c.id)}"${selectedCloneId === c.id ? ' selected' : ''}>${esc(c.name)} (${esc(c.id.slice(0,8))})</option>`;
        });
        html += '</select></div>';

        /* variables panel */
        const showTarget = selectedCloneId ?
            runtime.targets.find(t => t.id === selectedCloneId) :
            vm.editingTarget;

        if (showTarget) {
            const info = getCloneInfo(showTarget);
            const isClone = showTarget.isClone;
            html += `<div class="hc-cc-info">`;
            html += `<div class="hc-cc-name">${esc(showTarget.name)}${isClone ? ' <span class="hc-cc-tag">' + esc(msg('hardcore-p2/clone-tag')) + '</span>' : ''}</div>`;
            html += `<div class="hc-cc-section">${esc(msg('hardcore-p2/variables'))}</div>`;
            const varEntries = Object.entries(info.vars);
            if (varEntries.length) {
                html += '<div class="hc-cc-grid">';
                varEntries.forEach(([name, val]) => {
                    const display = typeof val === 'object' ? JSON.stringify(val).slice(0, 40) : String(val);
                    html += `<div class="hc-cc-row"><span class="hc-cc-key">${esc(name)}</span><span class="hc-cc-val">${esc(display)}</span></div>`;
                });
                html += '</div>';
            } else {
                html += '<div class="hc-cc-empty">' + esc(msg('hardcore-p2/no-vars')) + '</div>';
            }
            if (Object.keys(info.lists).length) {
                html += `<div class="hc-cc-section">${esc(msg('hardcore-p2/lists'))}</div>`;
                const listEntries = Object.entries(info.lists);
                html += '<div class="hc-cc-grid">';
                listEntries.forEach(([name, val]) => {
                    const len = Array.isArray(val) ? val.length : '?';
                    html += `<div class="hc-cc-row"><span class="hc-cc-key">${esc(name)}</span><span class="hc-cc-val">${esc(len)} ${esc(msg('hardcore-p2/items'))}</span></div>`;
                });
                html += '</div>';
            }
            html += '</div>';
        }
        content.innerHTML = html;

        /* wire selector */
        const select = content.querySelector('.hc-cc-select');
        if (select) {
            select.addEventListener('change', () => {
                selectedCloneId = select.value || null;
                render();
            });
        }
    };

    const open = () => {
        if (win) { win.show().bringToFront(); return; }
        win = WindowManager.createWindow({
            id: 'hc-clone-context',
            title: msg('hardcore-p2/cc-title'),
            width: 380, height: 420,
            minWidth: 280, minHeight: 240,
            className: 'hc-cc-window',
            minimizable: true, maximizable: true,
            closable: true, resizable: true,
            onClose: () => close()
        });
        win.show().bringToFront();
        win.getContentElement().innerHTML = '<div class="hc-cc-content"></div>';
        render();
        visible = true;
    };

    const close = () => { visible = false; if (win) { win.destroy(false); win = null; } };

    /* auto-open when debugger pauses */
    const engine = vm.__mwDebuggerController?.engine;
    if (engine && engine.onPauseChanged) {
        engine.onPauseChanged(paused => {
            if (paused && getClones().length > 1) {
                /* don't auto-open, just make available */
            }
        });
    }

    return { open, close, toggle: () => visible ? close() : open() };
}

/* ═══ SCRIPT INSTANCE TIMELINE ═══ */

function createTimeline(addon, msg) {
    const vm = addon.tab.traps.vm;
    const runtime = vm?.runtime;
    if (!runtime) return null;

    let win = null;
    let visible = false;
    let samples = []; /* [{frame, threads: [{id, target, status, block}]}] */
    let maxSamples = 120;
    let rafId = null;
    let collecting = false;

    const collect = () => {
        if (!collecting || !visible) return;
        const threads = runtime.threads || [];
        const frame = {
            frame: samples.length,
            threads: threads.map(t => ({
                id: t.id,
                target: runtime.getTargetById(t.targetId)?.name || '?',
                status: t.status,
                block: t.peekStack?.() || null
            }))
        };
        samples.push(frame);
        if (samples.length > maxSamples) samples.shift();
        render();
        rafId = requestAnimationFrame(collect);
    };

    const render = () => {
        if (!win) return;
        const content = win.getContentElement();
        if (!samples.length) {
            content.innerHTML = '<div class="hc-tl-empty">' + esc(msg('hardcore-p2/tl-empty')) + '</div>';
            return;
        }
        /* build a grid: rows = unique thread targets, cols = frames */
        const targets = [];
        const targetMap = new Map();
        samples.forEach(frame => {
            frame.threads.forEach(t => {
                if (!targetMap.has(t.target)) {
                    targetMap.set(t.target, targets.length);
                    targets.push(t.target);
                }
            });
        });

        let html = '<div class="hc-tl-grid" style="--cols:' + samples.length + '">';
        /* header row with frame numbers */
        html += '<div class="hc-tl-row hc-tl-header">';
        targets.forEach(t => { html += `<div class="hc-tl-cell hc-tl-name">${esc(t)}</div>`; });
        samples.forEach((f, i) => {
            html += `<div class="hc-tl-cell hc-tl-frame">${i}</div>`;
        });
        html += '</div>';

        /* data rows */
        targets.forEach(target => {
            html += '<div class="hc-tl-row">';
            html += `<div class="hc-tl-cell hc-tl-name">${esc(target)}</div>`;
            samples.forEach(frame => {
                const thread = frame.threads.find(t => t.target === target);
                if (!thread) {
                    html += '<div class="hc-tl-cell hc-tl-empty-cell"></div>';
                } else {
                    const cls = thread.status === 0 ? 'hl-running' : thread.status <= 3 ? 'hl-waiting' : 'hl-done';
                    html += `<div class="hc-tl-cell hc-tl-data ${cls}" title="${esc(msg('status-' + thread.status))}"></div>`;
                }
            });
            html += '</div>';
        });
        html += '</div>';

        /* legend */
        html += '<div class="hc-tl-legend">' +
            '<span class="hc-tl-legend-item"><span class="hc-tl-dot hl-running"></span>' + esc(msg('hardcore-p2/tl-running')) + '</span>' +
            '<span class="hc-tl-legend-item"><span class="hc-tl-dot hl-waiting"></span>' + esc(msg('hardcore-p2/tl-waiting')) + '</span>' +
            '<span class="hc-tl-legend-item"><span class="hc-tl-dot hl-done"></span>' + esc(msg('hardcore-p2/tl-done')) + '</span>' +
            '</div>';

        content.innerHTML = html;
    };

    const open = () => {
        if (win) { win.show().bringToFront(); return; }
        win = WindowManager.createWindow({
            id: 'hc-timeline',
            title: msg('hardcore-p2/tl-title'),
            width: 500, height: 360,
            minWidth: 360, minHeight: 240,
            className: 'hc-tl-window',
            minimizable: true, maximizable: true,
            closable: true, resizable: true,
            onClose: () => close()
        });
        win.show().bringToFront();
        win.getContentElement().innerHTML = '<div class="hc-tl-content"></div>';
        samples = [];
        collecting = true;
        render();
        visible = true;
        rafId = requestAnimationFrame(collect);
    };

    const close = () => {
        visible = false;
        collecting = false;
        if (rafId) cancelAnimationFrame(rafId);
        if (win) { win.destroy(false); win = null; }
    };

    return { open, close, toggle: () => visible ? close() : open() };
}

/* ═══ MAIN ═══ */

export default async function({addon, msg, console}) {
    const vm = addon.tab.traps.vm;
    if (!vm?.runtime) { console.warn('[hardcore-p2] No VM runtime'); return }

    const bp = createConditionalBreakpoints(addon, msg);
    const cc = createCloneContext(addon, msg);
    const tl = createTimeline(addon, msg);

    /* menu bar buttons */
    const mb = document.querySelector('.menu-bar-container') || document.querySelector('[class*="menuBar"]');
    if (mb) {
        const mkBtn = (label, icon, handler) => {
            const btn = document.createElement('button');
            btn.className = 'hc-p2-menu-btn';
            btn.title = label;
            btn.innerHTML = `<span>${icon}</span>`;
            btn.addEventListener('click', e => { e.stopPropagation(); handler(); });
            mb.appendChild(btn);
        };
        mkBtn(msg('hardcore-p2/menu-cc'), '🧬', () => cc.toggle());
        mkBtn(msg('hardcore-p2/menu-tl'), '📊', () => tl.toggle());
    }

    addon.tab.addEventListener('urlChange', () => { cc.close(); tl.close(); });
    addon.tab.addEventListener('close', () => {
        cc.close();
        tl.close();
        bp?.dispose();
    });
}
