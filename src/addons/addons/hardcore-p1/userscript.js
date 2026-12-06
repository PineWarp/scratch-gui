import WindowManager from '../../window-system/window-manager.js';

const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

/* ═══ GLOBAL OUTLINE PANEL ═══ */

function createOutlinePanel(addon, msg) {
    let win = null, listEl = null, visible = false;
    const vm = addon.tab.traps.vm;
    const runtime = vm?.runtime;

    const buildTree = () => {
        const targets = runtime?.targets || [];
        const tree = [];
        for (const target of targets) {
            if (target.isStage) continue;
            const blocks = target.blocks?.getAllBlocks?.() || [];
            const customs = [], broadcasts = [], entries = [];
            for (const b of blocks) {
                if (b.type === 'procedures_definition') customs.push(b);
                if (b.type === 'event_whenbroadcastreceived') {
                    const opt = b.inputs?.BROADCAST_OPTION;
                    const name = opt?.shadow?.value || opt?.block?.value || '?';
                    broadcasts.push({name, block: b});
                }
                if (b.type === 'event_whenflagclicked' || b.type === 'event_whenthisspriteclicked' || b.type === 'event_whenstageclicked') {
                    entries.push({type: 'entry', label: b.type === 'event_whenflagclicked' ? msg('hardcore-p1/green-flag') : msg('hardcore-p1/clicked'), block: b});
                }
                if (b.type === 'event_whenkeypressed') {
                    entries.push({type: 'entry', label: msg('hardcore-p1/key-pressed', {key: b.inputs?.KEY_OPTION?.shadow?.value || '?'}), block: b});
                }
            }
            tree.push({name: target.name, id: target.id, customs, broadcasts, entries});
        }
        return tree;
    };

    const render = () => {
        if (!listEl) return;
        const tree = buildTree();
        if (!tree.length) {listEl.innerHTML = `<div class="hc-p1-empty">${esc(msg('hardcore-p1/no-sprites'))}</div>`;return;}
        listEl.innerHTML = tree.map(sp =>
            `<div class="hc-p1-sprite">` +
            `<div class="hc-p1-sprite-header" data-sprite="${esc(sp.id)}">` +
            `<span class="hc-p1-sprite-name">${esc(sp.name)}</span>` +
            `<span class="hc-p1-sprite-count">${sp.customs.length + sp.broadcasts.length + sp.entries.length}</span>` +
            `</div>` +
            sp.entries.map(e => `<div class="hc-p1-item" data-type="entry" data-sprite="${esc(sp.id)}"><span class="hc-p1-icon">▶</span> ${esc(e.label)}</div>`).join('') +
            sp.broadcasts.map(b => `<div class="hc-p1-item" data-type="broadcast" data-sprite="${esc(sp.id)}"><span class="hc-p1-icon">📡</span> ${esc(msg('hardcore-p1/when-receive', {name: b.name}))}</div>`).join('') +
            sp.customs.map(c => {
                const name = c.inputs?.NAME?.shadow?.value || c.inputs?.NAME?.block?.value || 'Custom';
                return `<div class="hc-p1-item" data-type="custom" data-sprite="${esc(sp.id)}"><span class="hc-p1-icon">🔧</span> ${esc(name)}</div>`;
            }).join('') +
            `</div>`
        ).join('');

        listEl.querySelectorAll('.hc-p1-sprite-header').forEach(el => {
            el.addEventListener('click', () => {
                const sprite = el.parentElement;
                sprite.classList.toggle('collapsed');
            });
        });
        listEl.querySelectorAll('.hc-p1-item').forEach(el => {
            el.addEventListener('click', () => {
                const spriteId = el.dataset.sprite;
                const target = runtime.getTargetById(spriteId);
                if (target) vm.setEditingTarget(spriteId);
                setTimeout(() => {
                    const ws = addon.tab.traps.scratchBlocks?.getMainWorkspace();
                    if (ws) {
                        const blocks = target.blocks?.getAllBlocks?.() || [];
                        for (const b of blocks) {
                            if (b.isDragging) continue;
                            ws.scrollToBlock?.(b.id);
                            break;
                        }
                    }
                }, 100);
                close();
            });
        });
    };

    const open = () => {
        if (win) {win.show().bringToFront();return;}
        win = WindowManager.createWindow({id:'hc-outline',title:msg('hardcore-p1/outline-title'),width:340,height:480,minWidth:240,minHeight:200,className:'hc-p1-outline-window',minimizable:true,maximizable:true,closable:true,resizable:true,onClose:()=>close()});
        win.show().bringToFront();
        const content = document.createElement('div');content.className='hc-p1-outline-content';
        content.innerHTML = `<div class="hc-p1-outline-header">${esc(msg('hardcore-p1/global-outline'))}</div><div class="hc-p1-outline-list"></div><div class="hc-p1-outline-footer">${esc(msg('hardcore-p1/click-to-jump'))}</div>`;
        win.getContentElement().appendChild(content);
        listEl = content.querySelector('.hc-p1-outline-list');
        render();
        visible = true;
    };
    const close = () => {visible=false;if(win){win.destroy(false);win=null}listEl=null};
    return {open,close,toggle:()=>visible?close():open()};
}

/* ═══ FIND USAGES ═══ */

function createFindUsages(addon, msg) {
    let win = null, visible = false;
    const vm = addon.tab.traps.vm;
    const runtime = vm?.runtime;

    const findUsages = (blockId) => {
        const results = [];
        const targets = runtime?.targets || [];
        for (const target of targets) {
            if (target.isStage) continue;
            const blocks = target.blocks?.getAllBlocks?.() || [];
            for (const b of blocks) {
                if (b.id === blockId) continue;
                const inputs = b.inputs || {};
                for (const [key, input] of Object.entries(inputs)) {
                    if (input?.block?.id === blockId || input?.shadow?.id === blockId) {
                        const name = target.name;
                        const blockName = b.inputs?.NAME?.shadow?.value || b.inputs?.NAME?.block?.value || b.type;
                        results.push({sprite: name, blockType: b.type, blockName, inputKey: key});
                    }
                }
            }
        }
        return results;
    };

    const show = (blockId, blockName) => {
        if (win) {win.show().bringToFront();return;}
        const results = findUsages(blockId);
        win = WindowManager.createWindow({id:'hc-find-usages',title:msg('hardcore-p1/find-title', {name: blockName}),width:400,height:320,minWidth:280,minHeight:180,className:'hc-p1-findusages-window',minimizable:true,maximizable:true,closable:true,resizable:true,onClose:()=>close()});
        win.show().bringToFront();
        const content = document.createElement('div');content.className='hc-p1-findusages-content';
        if (!results.length) {
            content.innerHTML = `<div class="hc-p1-empty">${esc(msg('hardcore-p1/no-usages'))}</div>`;
        } else {
            content.innerHTML = `<div class="hc-p1-findusages-header">${esc(msg('hardcore-p1/usages-count', {count: results.length}))}</div>` +
                results.map((r,i) => `<div class="hc-p1-usage-row" data-idx="${i}"><span class="hc-p1-usage-sprite">${esc(r.sprite)}</span><span class="hc-p1-usage-block">${esc(r.blockName)} (${esc(r.blockType)})</span></div>`).join('');
            content.querySelectorAll('.hc-p1-usage-row').forEach(el => {
                el.addEventListener('click', () => {
                    const idx = Number(el.dataset.idx);
                    const r = results[idx];
                    const target = runtime.targets.find(t => t.name === r.sprite);
                    if (target) vm.setEditingTarget(target.id);
                    close();
                });
            });
        }
        win.getContentElement().appendChild(content);
        visible = true;
    };

    const close = () => {visible=false;if(win){win.destroy(false);win=null}};
    return {show, close};
}

/* ═══ BROADCAST TOPOLOGY ═══ */

function createBroadcastTopology(addon, msg) {
    let win = null, svgEl = null, visible = false;
    const vm = addon.tab.traps.vm;
    const runtime = vm?.runtime;

    const buildGraph = () => {
        const targets = runtime?.targets || [];
        const nodes = [];
        const edges = [];
        for (const target of targets) {
            const name = target.isStage ? msg('hardcore-p1/stage') : target.name;
            const blocks = target.blocks?.getAllBlocks?.() || [];
            let sends = [], receives = [];
            for (const b of blocks) {
                if (b.type === 'event_broadcast' || b.type === 'event_broadcastandwait') {
                    const opt = b.inputs?.BROADCAST_OPTION;
                    const msgName = opt?.shadow?.value || opt?.block?.value || '?';
                    sends.push(msgName);
                }
                if (b.type === 'event_whenbroadcastreceived') {
                    const opt = b.inputs?.BROADCAST_OPTION;
                    const msgName = opt?.shadow?.value || opt?.block?.value || '?';
                    receives.push(msgName);
                }
            }
            if (sends.length) nodes.push({id: target.id, name, type: receives.length ? 'both' : 'sender', sends, receives});
            if (receives.length && !sends.length) nodes.push({id: target.id, name, type: 'receiver', sends, receives});
        }
        const senders = nodes.filter(n => n.sends.length);
        const receivers = nodes.filter(n => n.receives.length);
        for (const s of senders) {
            for (const r of receivers) {
                if (s.id === r.id) continue;
                const common = s.sends.filter(msgName => r.receives.includes(msgName));
                for (const msgName of common) {
                    const existing = edges.find(e => e.from === s.id && e.to === r.id && e.label === msgName);
                    if (existing) existing.count++;
                    else edges.push({from: s.id, to: r.id, label: msgName, count: 1});
                }
            }
        }
        return {nodes, edges};
    };

    const render = () => {
        if (!svgEl) return;
        const {nodes, edges} = buildGraph();
        const W = 380, H = 400;
        svgEl.setAttribute('viewBox', `0 0 ${W} ${H}`);
        svgEl.setAttribute('width', W);
        svgEl.setAttribute('height', H);
        let svg = '';
        const cx = W/2, cy = H/2, radius = Math.min(W,H)/2 - 50;
        const positions = new Map();
        nodes.forEach((n, i) => {
            const angle = (i / nodes.length) * Math.PI * 2 - Math.PI/2;
            positions.set(n.id, {x: cx + Math.cos(angle)*radius, y: cy + Math.sin(angle)*radius});
        });
        for (const e of edges) {
            const from = positions.get(e.from), to = positions.get(e.to);
            if (!from || !to) continue;
            const color = e.count > 5 ? '#e53935' : e.count > 2 ? '#ff9800' : '#4c97ff';
            svg += `<line x1="${from.x}" y1="${from.y}" x2="${to.x}" y2="${to.y}" stroke="${color}" stroke-width="${Math.min(1 + e.count, 4)}" opacity="0.5" marker-end="url(#hc-p1-arrow)"/>`;
            const mx = (from.x+to.x)/2, my = (from.y+to.y)/2;
            svg += `<text x="${mx}" y="${my}" font-size="8" fill="${color}" text-anchor="middle" opacity="0.7">${esc(e.label)} (${e.count})</text>`;
        }
        for (const n of nodes) {
            const p = positions.get(n.id);
            if (!p) continue;
            const color = n.type === 'both' ? '#4c97ff' : n.type === 'sender' ? '#ff9800' : '#8bc34a';
            svg += `<circle cx="${p.x}" cy="${p.y}" r="14" fill="${color}" opacity="0.2" stroke="${color}" stroke-width="2"/>`;
            svg += `<text x="${p.x}" y="${p.y+3}" font-size="8" fill="${color}" text-anchor="middle">${esc(n.name).slice(0,8)}</text>`;
        }
        svgEl.innerHTML = `<defs><marker id="hc-p1-arrow" markerWidth="8" markerHeight="6" refX="8" refY="3" orient="auto"><path d="M0,0 L8,3 L0,6 Z" fill="context-stroke"/></marker></defs>${svg}`;
    };

    const open = () => {
        if (win) {win.show().bringToFront();return;}
        win = WindowManager.createWindow({id:'hc-broadcast-topo',title:msg('hardcore-p1/topo-title'),width:420,height:460,minWidth:300,minHeight:300,className:'hc-p1-topo-window',minimizable:true,maximizable:true,closable:true,resizable:true,onClose:()=>close()});
        win.show().bringToFront();
        const content = document.createElement('div');content.className='hc-p1-topo-content';
        content.innerHTML = `<div class="hc-p1-topo-header">${esc(msg('hardcore-p1/broadcast-topo'))}</div><svg class="hc-p1-topo-svg" xmlns="http://www.w3.org/2000/svg"></svg><div class="hc-p1-topo-legend"><span class="hc-p1-legend-item"><span class="hc-p1-legend-dot" style="background:#ff9800"></span> ${esc(msg('hardcore-p1/sender'))}</span><span class="hc-p1-legend-item"><span class="hc-p1-legend-dot" style="background:#8bc34a"></span> ${esc(msg('hardcore-p1/receiver'))}</span><span class="hc-p1-legend-item"><span class="hc-p1-legend-dot" style="background:#4c97ff"></span> ${esc(msg('hardcore-p1/both'))}</span></div>`;
        win.getContentElement().appendChild(content);
        svgEl = content.querySelector('.hc-p1-topo-svg');
        render();
        visible = true;
    };
    const close = () => {visible=false;if(win){win.destroy(false);win=null}svgEl=null};
    return {open,close,toggle:()=>visible?close():open()};
}

/* ═══ MAIN ═══ */

export default async function({addon,msg,console}) {
    const vm = addon.tab.traps.vm;
    if (!vm?.runtime) {console.warn('[hardcore-p1] No VM runtime');return}

    const outline = createOutlinePanel(addon, msg);
    const findUsages = createFindUsages(addon, msg);
    const topology = createBroadcastTopology(addon, msg);

    const mb = document.querySelector('.menu-bar-container') || document.querySelector('[class*="menuBar"]');
    if (mb) {
        const mkBtn = (label, icon, handler) => {
            const btn = document.createElement('button');
            btn.className = 'hc-p1-menu-btn';
            btn.title = label;
            btn.innerHTML = `<span>${icon}</span>`;
            btn.addEventListener('click', e => {e.stopPropagation();handler()});
            mb.appendChild(btn);
            return btn;
        };
        mkBtn(msg('hardcore-p1/menu-outline'), '📋', () => outline.toggle());
        mkBtn(msg('hardcore-p1/menu-topo'), '📡', () => topology.toggle());
    }

    document.addEventListener('contextmenu', e => {
        const block = e.target.closest('.blocklyBlock');
        if (!block) return;
        const blockId = block.getAttribute('data-id');
        if (!blockId) return;
        const target = vm.editingTarget;
        if (!target) return;
        const blocks = target.blocks?.getAllBlocks?.() || [];
        const b = blocks.find(b => b.id === blockId);
        if (!b || b.type !== 'procedures_definition') return;
        const name = b.inputs?.NAME?.shadow?.value || 'Custom';
        e.preventDefault();
        findUsages.show(blockId, name);
    }, true);

    addon.tab.addEventListener('urlChange', () => {outline.close();topology.close()});
    addon.tab.addEventListener('close', () => {outline.close();topology.close()});
}
