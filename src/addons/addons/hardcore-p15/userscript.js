import WindowManager from '../../window-system/window-manager.js';

const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

/* ═══ HELPERS: scan all blocks across all targets ═══ */

const getAllBlocks = runtime => {
    const blocks = [];
    for (const target of runtime?.targets || []) {
        if (target.isStage) continue;
        const allBlocks = target.blocks?.getAllBlocks?.() || [];
        for (const b of allBlocks) {
            blocks.push({block: b, targetId: target.id, targetName: target.name});
        }
    }
    return blocks;
};

const findBroadcastReferences = (runtime, broadcastName) => {
    const refs = [];
    for (const target of runtime?.targets || []) {
        if (target.isStage) continue;
        const blocks = target.blocks?.getAllBlocks?.() || [];
        for (const b of blocks) {
            const opt = b.fields?.BROADCAST_OPTION;
            if (opt && opt.value === broadcastName) {
                refs.push({targetId: target.id, targetName: target.name, blockId: b.id, blockType: b.type});
            }
        }
    }
    return refs;
};

const findVariableReferences = (runtime, varId, varName) => {
    const refs = [];
    for (const target of runtime?.targets || []) {
        if (target.isStage) continue;
        const blocks = target.blocks?.getAllBlocks?.() || [];
        for (const b of blocks) {
            // Check field references (data blocks)
            for (const [fieldName, field] of Object.entries(b.fields || {})) {
                if (field.id === varId) {
                    refs.push({targetId: target.id, targetName: target.name, blockId: b.id, blockType: b.type, fieldName});
                }
            }
        }
    }
    return refs;
};

/* ═══ 1. BATCH REPLACE (variable/broadcast) with scope preview ═══ */

function createBatchReplace(addon, msg) {
    const vm = addon.tab.traps.vm;
    const runtime = vm?.runtime;
    if (!runtime) return null;

    let win = null;

    const open = (type, name, id) => {
        if (win) { win.destroy(false); win = null; }
        win = WindowManager.createWindow({
            id: 'hc-batch-replace',
            title: msg('br-title', {name}),
            width: 440, height: 460,
            minWidth: 340, minHeight: 360,
            className: 'hc-br-window',
            minimizable: false, maximizable: false,
            closable: true, resizable: true,
            onClose: () => { win = null; }
        });
        win.show().bringToFront();

        /* gather references */
        let refs;
        let scopeInfo = '';
        if (type === 'broadcast') {
            refs = findBroadcastReferences(runtime, name);
            scopeInfo = msg('hardcore-p15/br-scope-global');
        } else {
            refs = findVariableReferences(runtime, id, name);
            /* check scope: is it global or sprite-local? */
            const stage = runtime.getTargetForStage();
            const isGlobal = stage?.variables?.[id] != null;
            scopeInfo = isGlobal ? msg('hardcore-p15/br-scope-global') : msg('br-scope-local', {sprite: vm.editingTarget?.name || ''});
            /* check for name conflicts across scopes */
            const allTargets = runtime.targets || [];
            const conflicts = [];
            for (const t of allTargets) {
                if (t.isStage) continue;
                if (t.id === vm.editingTarget?.id) continue;
                for (const [vid, vname] of Object.entries(t.variables || {})) {
                    if (vname === name) conflicts.push(t.name);
                }
            }
            if (conflicts.length) {
                scopeInfo += ' ' + msg('br-conflict', {sprites: conflicts.join(', ')});
            }
        }

        const content = document.createElement('div');
        content.className = 'hc-br-content';
        content.innerHTML =
            '<div class="hc-br-info">' +
            '<div class="hc-br-row"><span class="hc-br-key">' + esc(msg('hardcore-p15/br-type')) + '</span><span class="hc-br-val">' + esc(type === 'broadcast' ? msg('hardcore-p15/br-broadcast') : msg('hardcore-p15/br-variable')) + '</span></div>' +
            '<div class="hc-br-row"><span class="hc-br-key">' + esc(msg('hardcore-p15/br-name')) + '</span><span class="hc-br-val">' + esc(name) + '</span></div>' +
            '<div class="hc-br-row"><span class="hc-br-key">' + esc(msg('hardcore-p15/br-scope')) + '</span><span class="hc-br-val">' + esc(scopeInfo) + '</span></div>' +
            '<div class="hc-br-row"><span class="hc-br-key">' + esc(msg('hardcore-p15/br-refs')) + '</span><span class="hc-br-val">' + refs.length + ' ' + esc(msg('hardcore-p15/br-blocks')) + '</span></div>' +
            '</div>' +
            '<div class="hc-br-refs">' +
            (refs.length ? refs.map(r =>
                '<div class="hc-br-ref-row" data-target="' + esc(r.targetId) + '" data-block="' + esc(r.blockId) + '">' +
                '<span class="hc-br-ref-sprite">' + esc(r.targetName) + '</span>' +
                '<span class="hc-br-ref-block">' + esc(r.blockType) + '</span>' +
                '</div>'
            ).join('') : '<div class="hc-br-empty">' + esc(msg('hardcore-p15/br-no-refs')) + '</div>') +
            '</div>' +
            '<div class="hc-br-field">' +
            '<label class="hc-br-label">' + esc(msg('hardcore-p15/br-new-name')) + '</label>' +
            '<input class="hc-br-input" id="hc-br-new" type="text" value="' + esc(name) + '" autocomplete="off" spellcheck="false" />' +
            '</div>' +
            '<div class="hc-br-buttons">' +
            '<button class="hc-br-btn hc-br-cancel">' + esc(msg('hardcore-p15/cancel')) + '</button>' +
            '<button class="hc-br-btn hc-br-ok"' + (refs.length === 0 ? ' disabled' : '') + '>' + esc(msg('hardcore-p15/br-replace')) + '</button>' +
            '</div>';
        win.getContentElement().appendChild(content);

        const newNameInput = content.querySelector('#hc-br-new');
        setTimeout(() => newNameInput.focus(), 50);

        /* click ref row to jump */
        content.querySelectorAll('.hc-br-ref-row').forEach(row => {
            row.addEventListener('click', () => {
                const targetId = row.dataset.target;
                const blockId = row.dataset.block;
                const target = runtime.getTargetById(targetId);
                if (target) vm.setEditingTarget(targetId);
                setTimeout(() => {
                    const ws = addon.tab.traps.scratchBlocks?.getMainWorkspace();
                    if (ws) ws.scrollToBlock?.(blockId);
                }, 100);
            });
        });

        const ok = () => {
            const newName = newNameInput.value.trim();
            if (!newName || newName === name) return;
            if (type === 'broadcast') {
                /* rename broadcast: update all references */
                const stage = runtime.getTargetForStage();
                const oldVar = stage?.variables?.[id];
                if (oldVar) {
                    oldVar.name = newName;
                    oldVar.value = newName;
                }
                /* update all block fields */
                for (const target of runtime.targets || []) {
                    if (target.isStage) continue;
                    const blocks = target.blocks?.getAllBlocks?.() || [];
                    for (const b of blocks) {
                        const opt = b.fields?.BROADCAST_OPTION;
                        if (opt && opt.value === name) {
                            opt.value = newName;
                            opt.id = id; /* keep same id */
                        }
                    }
                }
                const ws = addon.tab.traps.scratchBlocks?.getMainWorkspace();
                if (ws) ws.renameVariableById?.(id, newName);
            } else {
                /* rename variable */
                const ws = addon.tab.traps.scratchBlocks?.getMainWorkspace();
                if (ws) ws.renameVariableById?.(id, newName);
                /* update VM */
                for (const target of runtime.targets || []) {
                    if (target.variables?.[id]) {
                        target.variables[id].name = newName;
                    }
                }
            }
            vm.emitProjectChanged?.();
            win.destroy(false); win = null;
        };

        const cancel = () => { win.destroy(false); win = null; };
        content.querySelector('.hc-br-ok').addEventListener('click', ok);
        content.querySelector('.hc-br-cancel').addEventListener('click', cancel);
        newNameInput.addEventListener('keydown', e => {
            e.stopPropagation();
            if (e.key === 'Enter') { e.preventDefault(); ok(); }
            if (e.key === 'Escape') { e.preventDefault(); cancel(); }
        });
    };

    return { open };
}

/* ═══ 2. BROADCAST ORPHAN DETECTION ═══ */

function createOrphanDetect(addon, msg) {
    const vm = addon.tab.traps.vm;
    const runtime = vm?.runtime;
    if (!runtime) return null;

    let win = null;

    const scan = () => {
        const senders = new Map(); /* name -> [{targetName, blockId, blockType}] */
        const receivers = new Map();
        for (const target of runtime.targets || []) {
            if (target.isStage) continue;
            const blocks = target.blocks?.getAllBlocks?.() || [];
            for (const b of blocks) {
                if (b.type === 'event_broadcast' || b.type === 'event_broadcastandwait') {
                    const name = b.fields?.BROADCAST_OPTION?.value || '?';
                    if (!senders.has(name)) senders.set(name, []);
                    senders.get(name).push({targetName: target.name, blockId: b.id, blockType: b.type});
                }
                if (b.type === 'event_whenbroadcastreceived') {
                    const name = b.fields?.BROADCAST_OPTION?.value || '?';
                    if (!receivers.has(name)) receivers.set(name, []);
                    receivers.get(name).push({targetName: target.name, blockId: b.id, blockType: b.type});
                }
            }
        }
        const orphans = [];
        for (const [name, sends] of senders) {
            if (!receivers.has(name)) {
                orphans.push({name, type: 'no-receiver', sends, receivers: []});
            }
        }
        for (const [name, recvs] of receivers) {
            if (!senders.has(name)) {
                orphans.push({name, type: 'no-sender', sends: [], receivers: recvs});
            }
        }
        return orphans.sort((a, b) => a.name.localeCompare(b.name));
    };

    const open = () => {
        if (win) { win.show().bringToFront(); return; }
        win = WindowManager.createWindow({
            id: 'hc-orphan',
            title: msg('hardcore-p15/od-title'),
            width: 440, height: 420,
            minWidth: 340, minHeight: 280,
            className: 'hc-od-window',
            minimizable: true, maximizable: true,
            closable: true, resizable: true,
            onClose: () => { win = null; }
        });
        win.show().bringToFront();
        win.getContentElement().innerHTML = '<div class="hc-od-content"></div>';
        render();
    };

    const render = () => {
        if (!win) return;
        const orphans = scan();
        const content = win.getContentElement().querySelector('.hc-od-content');
        if (!orphans.length) {
            content.innerHTML = '<div class="hc-od-empty">' + esc(msg('hardcore-p15/od-clean')) + '</div>';
            return;
        }
        let html = '<div class="hc-od-count">' + esc(msg('od-count', {count: orphans.length})) + '</div>';
        html += orphans.map(o =>
            '<div class="hc-od-item">' +
            '<div class="hc-od-name">' + esc(o.name) + '</div>' +
            '<div class="hc-od-type ' + o.type + '">' +
            (o.type === 'no-receiver' ?
                esc(msg('hardcore-p15/od-no-receiver')) + ' (' + o.sends.length + ' ' + esc(msg('hardcore-p15/br-sends')) + ')' :
                esc(msg('hardcore-p15/od-no-sender')) + ' (' + o.receivers.length + ' ' + esc(msg('hardcore-p15/od-receivers')) + ')') +
            '</div>' +
            '<div class="hc-od-refs">' +
            (o.type === 'no-receiver' ? o.sends : o.receivers).map(r =>
                '<div class="hc-od-ref" data-target="' + esc(r.targetName) + '">' +
                '<span class="hc-od-ref-sprite">' + esc(r.targetName) + '</span>' +
                '<span class="hc-od-ref-type">' + esc(r.blockType) + '</span>' +
                '</div>'
            ).join('') +
            '</div>' +
            '</div>'
        ).join('');
        content.innerHTML = html;

        content.querySelectorAll('.hc-od-ref').forEach(el => {
            el.addEventListener('click', () => {
                const targetName = el.dataset.target;
                const target = runtime.targets.find(t => t.name === targetName);
                if (target) vm.setEditingTarget(target.id);
            });
        });
    };

    const close = () => { if (win) { win.destroy(false); win = null; } };

    /* auto-scan on open */
    const toggle = () => {
        if (win) close();
        else open();
    };

    return { open, close, toggle, scan };
}

/* ═══ 3. SYMBOL REFERENCE PANEL (variables + broadcasts + custom blocks) ═══ */

function createSymbolRefs(addon, msg) {
    const vm = addon.tab.traps.vm;
    const runtime = vm?.runtime;
    if (!runtime) return null;

    let win = null;

    const open = (type, name, id) => {
        if (win) { win.destroy(false); win = null; }
        win = WindowManager.createWindow({
            id: 'hc-symbol-refs',
            title: msg('sr-title', {name}),
            width: 420, height: 440,
            minWidth: 320, minHeight: 280,
            className: 'hc-sr-window',
            minimizable: true, maximizable: true,
            closable: true, resizable: true,
            onClose: () => { win = null; }
        });
        win.show().bringToFront();

        let defs = [];
        let refs = [];

        if (type === 'variable') {
            /* find definition(s) */
            for (const target of runtime.targets || []) {
                if (target.variables?.[id]) {
                    defs.push({targetName: target.isStage ? msg('hardcore-p15/sr-stage') : target.name, targetId: target.id, blockId: null});
                }
            }
            refs = findVariableReferences(runtime, id, name);
        } else if (type === 'broadcast') {
            defs = [{targetName: msg('hardcore-p15/sr-stage'), targetId: runtime.getTargetForStage()?.id || '', blockId: null}];
            refs = findBroadcastReferences(runtime, name);
        } else if (type === 'custom') {
            /* find definition and references */
            for (const target of runtime.targets || []) {
                if (target.isStage) continue;
                const blocks = target.blocks?.getAllBlocks?.() || [];
                for (const b of blocks) {
                    if (b.id === id) {
                        defs.push({targetName: target.name, targetId: target.id, blockId: b.id});
                    }
                    /* check if this block calls the custom block */
                    for (const [inName, input] of Object.entries(b.inputs || {})) {
                        if (input?.block?.id === id || input?.shadow?.id === id) {
                            refs.push({targetId: target.id, targetName: target.name, blockId: b.id, blockType: b.type});
                        }
                    }
                }
            }
        }

        const content = document.createElement('div');
        content.className = 'hc-sr-content';
        content.innerHTML =
            '<div class="hc-sr-section">' + esc(msg('hardcore-p15/sr-defs')) + '</div>' +
            (defs.length ? defs.map(d =>
                '<div class="hc-sr-row hc-sr-def" data-target="' + esc(d.targetId) + '"' + (d.blockId ? ' data-block="' + esc(d.blockId) + '"' : '') + '>' +
                '<span class="hc-sr-sprite">' + esc(d.targetName) + '</span>' +
                '<span class="hc-sr-type">' + esc(msg('hardcore-p15/sr-definition')) + '</span>' +
                '</div>'
            ).join('') : '<div class="hc-sr-empty">' + esc(msg('hardcore-p15/sr-no-defs')) + '</div>') +
            '<div class="hc-sr-section">' + esc(msg('hardcore-p15/sr-refs')) + ' (' + refs.length + ')</div>' +
            (refs.length ? refs.map(r =>
                '<div class="hc-sr-row hc-sr-ref" data-target="' + esc(r.targetId) + '" data-block="' + esc(r.blockId) + '">' +
                '<span class="hc-sr-sprite">' + esc(r.targetName) + '</span>' +
                '<span class="hc-sr-type">' + esc(r.blockType) + '</span>' +
                '</div>'
            ).join('') : '<div class="hc-sr-empty">' + esc(msg('hardcore-p15/sr-no-refs')) + '</div>');

        win.getContentElement().appendChild(content);

        content.querySelectorAll('.hc-sr-row').forEach(row => {
            row.addEventListener('click', () => {
                const targetId = row.dataset.target;
                const blockId = row.dataset.block;
                const target = runtime.getTargetById(targetId);
                if (target) vm.setEditingTarget(targetId);
                if (blockId) {
                    setTimeout(() => {
                        const ws = addon.tab.traps.scratchBlocks?.getMainWorkspace();
                        if (ws) ws.scrollToBlock?.(blockId);
                    }, 100);
                }
            });
        });
    };

    return { open };
}

/* ═══ MAIN ═══ */

export default async function({addon, msg, console}) {
    const vm = addon.tab.traps.vm;
    if (!vm?.runtime) { console.warn('[hardcore-p15] No VM runtime'); return }
    const runtime = vm.runtime;

    const batchReplace = createBatchReplace(addon, msg);
    const orphanDetect = createOrphanDetect(addon, msg);
    const symbolRefs = createSymbolRefs(addon, msg);

    /* menu bar buttons */
    const mb = document.querySelector('.menu-bar-container') || document.querySelector('[class*="menuBar"]');
    if (mb) {
        const mkBtn = (label, icon, handler) => {
            const btn = document.createElement('button');
            btn.className = 'hc-p15-menu-btn';
            btn.title = label;
            btn.innerHTML = `<span>${icon}</span>`;
            btn.addEventListener('click', e => { e.stopPropagation(); handler(); });
            mb.appendChild(btn);
        };
        mkBtn(msg('hardcore-p15/menu-orphan'), '🔍', () => orphanDetect.toggle());
    }

    /* right-click on variable in variable panel → batch replace / symbol refs */
    document.addEventListener('contextmenu', e => {
        /* variable panel: right-click on variable block */
        const varEl = e.target.closest('[class*="variable-block"], [class*="data-block"], .sa-var-block');
        if (varEl) {
            /* try to get variable info from Blockly */
            const ws = addon.tab.traps.scratchBlocks?.getMainWorkspace?.();
            if (ws) {
                const block = ws.getBlockById?.(varEl.getAttribute('data-id') || varEl.id);
                if (block && block.type === 'data_variable') {
                    const varId = block.getVariable?.()?.id || block.id;
                    const varName = block.getVariable?.()?.name || block.getFieldValue?.(block.inputList?.[0]?.name) || '?';
                    /* check if this is a variable or list */
                    const isList = block.type === 'data_listcontents';
                    if (isList) return;
                    e.preventDefault();
                    /* open symbol refs panel */
                    symbolRefs.open('variable', varName, varId);
                    return;
                }
            }
        }
        /* broadcast block right-click */
        const bcastEl = e.target.closest('[class*="broadcast"]');
        if (bcastEl) {
            const ws = addon.tab.traps.scratchBlocks?.getMainWorkspace?.();
            if (ws) {
                const block = ws.getBlockById?.(bcastEl.getAttribute('data-id') || bcastEl.id);
                if (block && (block.type === 'event_broadcast' || block.type === 'event_whenbroadcastreceived')) {
                    const bname = block.getFieldValue?.(block.inputList?.find(i => i.name === 'BROADCAST_OPTION')?.name) || '?';
                    e.preventDefault();
                    symbolRefs.open('broadcast', bname, '');
                    return;
                }
            }
        }
    }, true);

    /* keyboard shortcut: Ctrl+Shift+O for orphan detect */
    document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'O') {
            e.preventDefault();
            orphanDetect.toggle();
        }
    });

    addon.tab.addEventListener('urlChange', () => orphanDetect.close());
    addon.tab.addEventListener('close', () => orphanDetect.close());
}
