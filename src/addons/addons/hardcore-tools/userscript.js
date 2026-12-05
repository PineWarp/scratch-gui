import WindowManager from '../../window-system/window-manager.js';

const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

/* ═══ MATH EVALUATOR ═══ */

const evaluateMath = expression => {
    try {
        let cleaned = expression.replace(/^(what\s+is|what'?s|how\s+much\s+is|calculate|compute)\s+/i, '');
        cleaned = cleaned.replace(/\s+/g, '');
        if (!/^[0-9+\-*/.()%]+$/.test(cleaned)) return null;
        const result = Function(`"use strict"; return (${cleaned})`)();
        if (typeof result === 'number' && !isNaN(result) && isFinite(result)) return result;
    } catch (e) {}
    return null;
};

/* ═══ BLOCK SEARCH ═══ */

const BLOCK_TYPE_MAP = {
    'control_if_else': '如果那么否则',
    'control_if': '如果',
    'control_repeat': '重复',
    'control_forever': '重复执行',
    'control_wait': '等待',
    'control_stop': '停止',
    'event_whenflagclicked': '当绿旗被点击',
    'event_whenbroadcastreceived': '当收到广播',
    'event_broadcast': '广播',
    'event_broadcastandwait': '广播并等待',
    'data_setvariable': '将变量设为',
    'data_changevariable': '将变量增加',
    'motion_movesteps': '移动',
    'motion_gotoxy': '移到 x y',
    'motion_gotomouse': '移到鼠标指针',
    'looks_say': '说',
    'looks_sayforsecs': '说',
    'looks_switchcostumeto': '切换造型为',
    'sound_play': '播放声音',
    'sound_playuntildone': '播放声音直到完成',
    'pen_putdown': '落笔',
    'pen_up': '抬笔',
    'operator_add': '加法',
    'operator_subtract': '减法',
    'operator_multiply': '乘法',
    'operator_divide': '除法',
    'operator_random': '随机数',
};

const searchBlocks = query => {
    if (!query || query.length < 1) return [];
    const q = query.toLowerCase();
    const results = [];
    for (const [opcode, name] of Object.entries(BLOCK_TYPE_MAP)) {
        if (name.toLowerCase().includes(q) || opcode.toLowerCase().includes(q)) {
            results.push({opcode, name, type: 'block'});
        }
    }
    return results.slice(0, 8);
};

/* ═══ UNIFIED COMMAND PALETTE + BLOCK SEARCH ═══ */

function createCommandPalette(addon, msg) {
    let win = null, input = null, listEl = null, items = [], selectedIndex = 0, visible = false;
    const vm = addon.tab.traps.vm;
    const runtime = vm?.runtime;
    const targets = runtime?.targets || [];

    /* command actions */
    const actions = [];
    targets.forEach(t => {
        if (!t.isStage) actions.push({label:`→ ${t.name}`, type: 'command', run:()=>vm.setEditingTarget(t.id)});
    });
    actions.push({label:msg('toggle-compiler'), type:'command', run:()=>{if(runtime.compilerOptions)runtime.compilerOptions.enabled=!runtime.compilerOptions.enabled}});
    actions.push({label:msg('collapse-all'), type:'command', run:()=>{const ws=addon.tab.traps.scratchBlocks?.getMainWorkspace();if(ws)ws.foldAll()}});
    actions.push({label:msg('expand-all'), type:'command', run:()=>{const ws=addon.tab.traps.scratchBlocks?.getMainWorkspace();if(ws)ws.unfoldAll()}});
    actions.push({label:msg('open-debugger'), type:'command', run:()=>document.dispatchEvent(new CustomEvent('open-debugger'))});
    actions.push({label:msg('start-profiler'), type:'command', run:()=>{if(window.RWPerformanceProfiler){if(window.RWPerformanceProfiler.isProfiling())window.RWPerformanceProfiler.stop();else window.RWPerformanceProfiler.start()}}});
    [['[if then else]','control_if_else'],['[repeat]','control_repeat'],['[forever]','control_forever'],['[wait 1 sec]','control_wait'],['[broadcast]','event_broadcast'],['[set var to]','data_setvariable'],['[change var by]','data_changevariable'],['[move 10 steps]','motion_movesteps'],['[go to mouse pointer]','motion_gotomouse'],['[say hello]','looks_say']].forEach(([label,blk])=>{
        actions.push({label:`${msg('insert')} ${label}`, type:'block', opcode:blk, run:()=>{const ws=addon.tab.traps.scratchBlocks?.getMainWorkspace();if(ws){const xml=`<block type="${blk}"><next></next></block>`;ws.newBlock(xml);ws.resize()}}});
    });
    actions.push({label:msg('open-settings'), type:'command', run:()=>document.dispatchEvent(new CustomEvent('open-settings'))});

    /* filter: merge commands + block search + math */
    const filter = query => {
        const q = query.trim().toLowerCase();
        if (!q) return actions;
        /* check for arithmetic */
        const mathResult = evaluateMath(query.trim());
        const items = [];
        /* math result */
        if (mathResult !== null) {
            items.push({label: `= ${mathResult}`, type:'math', mathResult});
        }
        /* command actions matching */
        actions.forEach(a => {
            if (a.label.toLowerCase().includes(q)) items.push(a);
        });
        /* block search */
        searchBlocks(query.trim()).forEach(b => {
            items.push({label:b.name, type:'block', opcode:b.opcode, run:()=>{const ws=addon.tab.traps.scratchBlocks?.getMainWorkspace();if(ws){const xml=`<block type="${b.opcode}"><next></next></block>`;ws.newBlock(xml);ws.resize()}}});
        });
        return items;
    };

    const renderList = filtered => {
        items = filtered; selectedIndex = 0;
        if (!listEl) return;
        if (!items.length) {listEl.innerHTML=`<div class="hc-cp-empty">${esc(msg('no-results'))}</div>`;return;}
        let html = '';
        let lastType = null;
        items.forEach((item, i) => {
            if (item.type !== lastType && lastType !== null) {
                html += `<div class="hc-cp-divider"></div>`;
            }
            lastType = item.type;
            const icon = item.type === 'math' ? '🧮' : item.type === 'block' ? '🧱' : '⚡';
            html += `<div class="hc-cp-item${i===0?' selected':''}" data-idx="${i}"><span class="hc-cp-icon">${icon}</span><span class="hc-cp-label">${esc(item.label)}</span></div>`;
        });
        listEl.innerHTML = html;
        Array.from(listEl.children).forEach(el => {
            el.addEventListener('click', e => {
                e.stopPropagation();
                execute(Number(el.dataset.idx));
            });
            el.addEventListener('mouseenter', () => {
                selectedIndex = Number(el.dataset.idx);
                updateSelection();
            });
        });
    };

    const updateSelection = () => {
        Array.from(listEl.children).forEach((el, i) => {
            if (el.classList.contains('hc-cp-divider')) return;
            el.classList.toggle('selected', items[i] && items.indexOf(items.find((_, idx) => idx === i)) >= 0 && i === selectedIndex);
        });
        const sel = listEl.querySelector('.hc-cp-item.selected');
        if (sel) sel.scrollIntoView({block: 'nearest'});
    };

    const execute = idx => {
        if (idx < 0 || idx >= items.length) return;
        close();
        items[idx].run?.();
    };

    const open = () => {
        if (win) {win.show().bringToFront();input?.focus();return;}
        win = WindowManager.createWindow({
            id:'hc-command-palette',
            title:msg('palette-title'),
            width:440, height:440,
            minWidth:320, minHeight:240,
            maxWidth:600, maxHeight:600,
            className:'hc-cp-window',
            minimizable:false, maximizable:false,
            closable:true, resizable:true,
            onClose:()=>close()
        });
        win.show().bringToFront();
        const content = document.createElement('div');
        content.className = 'hc-cp-content';
        content.innerHTML =
            `<div class="hc-cp-input-row"><span class="hc-cp-icon">⌘</span><input class="hc-cp-input" type="text" placeholder="${esc(msg('search-placeholder'))}" autocomplete="off" spellcheck="false"/></div>` +
            `<div class="hc-cp-list"></div>` +
            `<div class="hc-cp-footer">${esc(msg('footer-hint'))}</div>`;
        win.content.appendChild(content);
        input = content.querySelector('.hc-cp-input');
        listEl = content.querySelector('.hc-cp-list');
        input.addEventListener('input', () => renderList(filter(input.value)));
        input.addEventListener('keydown', e => {
            e.stopPropagation();
            if (e.key === 'ArrowDown') {e.preventDefault();if(selectedIndex<items.length-1){selectedIndex++;updateSelection()}}
            else if (e.key === 'ArrowUp') {e.preventDefault();if(selectedIndex>0){selectedIndex--;updateSelection()}}
            else if (e.key === 'Enter') {e.preventDefault();execute(selectedIndex)}
            else if (e.key === 'Escape') {e.preventDefault();close()}
        });
        renderList(actions);
        setTimeout(() => input?.focus(), 50);
        visible = true;
    };

    const close = () => {visible=false;if(win){win.destroy(false);win=null}input=null;listEl=null};
    return {open, close, toggle: () => visible ? close() : open()};
}

/* ═══ WATCH PANEL ═══ */

function createWatchPanel(addon, msg) {
    let win=null,expressions=[],listEl=null,inputEl=null,visible=false,rafId=null;
    const evaluate = (expr,vm,runtime) => {
        try {
            const targets=runtime?.targets||[];const target=vm?.editingTarget||targets.find(t=>!t.isStage)||targets[0];const scope={};
            if(target?.variables){for(const[id,name]of Object.entries(target.variables)){scope[name]=target.lookupVariableById(id)}}
            if(target?.lists){for(const[id,listObj]of Object.entries(target.lists)){scope[listObj.name]=target.lookupListById?target.lookupListById(id):[]}}
            const keys=Object.keys(scope),values=Object.values(scope);
            const transformed=expr.replace(/\b(\w+)\b/g,(m,name)=>{const i=keys.findIndex(k=>k.toLowerCase()===name.toLowerCase());return i>=0?`_v${i}`:m});
            const fn=new Function(...keys,`return ${transformed};`);
            const result=fn(...values);
            return{ok:true,value:result};
        }catch(e){return{ok:false,error:String(e.message||e)}}
    };
    const update=()=>{if(!visible||!listEl)return;const vm=addon.tab.traps.vm,runtime=vm?.runtime;if(!runtime)return;Array.from(listEl.children).forEach(row=>{const expr=row.dataset.expr;const result=evaluate(expr,vm,runtime);const valEl=row.querySelector('.hc-watch-value');if(result.ok){const v=result.value;valEl.textContent=typeof v==='object'?JSON.stringify(v):String(v);valEl.className='hc-watch-value'}else{valEl.textContent='⚠ '+result.error;valEl.className='hc-watch-value error'}});rafId=requestAnimationFrame(update)};
    const renderList=()=>{if(!listEl)return;if(!expressions.length){listEl.innerHTML=`<div class="hc-watch-empty">${esc(msg('no-watch'))}</div>`;return}listEl.innerHTML=expressions.map((expr,i)=>`<div class="hc-watch-row" data-idx="${i}"><span class="hc-watch-expr">${esc(expr)}</span><span class="hc-watch-value">…</span><button class="hc-watch-del" data-idx="${i}" title="${esc(msg('remove'))}">✕</button></div>`).join('');Array.from(listEl.querySelectorAll('.hc-watch-del')).forEach(btn=>{btn.addEventListener('click',e=>{e.stopPropagation();const idx=Number(btn.dataset.idx);expressions.splice(idx,1);renderList()})})};
    const open=()=>{if(win){win.show().bringToFront();return}win=WindowManager.createWindow({id:'hc-watch-panel',title:msg('watch-title'),width:380,height:360,minWidth:260,minHeight:200,className:'hc-watch-window',minimizable:true,maximizable:true,closable:true,resizable:true,onClose:()=>close()});win.show().bringToFront();const content=document.createElement('div');content.className='hc-watch-content';content.innerHTML=`<div class="hc-watch-input-row"><input class="hc-watch-input" type="text" placeholder="${esc(msg('watch-placeholder'))}" autocomplete="off" spellcheck="false"/><button class="hc-watch-add">${esc(msg('add'))}</button></div><div class="hc-watch-list"></div><div class="hc-watch-footer">${esc(msg('watch-footer'))}</div>`;win.content.appendChild(content);inputEl=content.querySelector('.hc-watch-input');listEl=content.querySelector('.hc-watch-list');const addBtn=content.querySelector('.hc-watch-add');const doAdd=()=>{const expr=inputEl.value.trim();if(!expr||expressions.length>=20||expressions.includes(expr))return;expressions.push(expr);inputEl.value='';renderList()};addBtn.addEventListener('click',doAdd);inputEl.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Enter'){e.preventDefault();doAdd()}});renderList();visible=true;rafId=requestAnimationFrame(update)};
    const close=()=>{visible=false;if(rafId)cancelAnimationFrame(rafId);if(win){win.destroy(false);win=null}inputEl=null;listEl=null};
    return{open,close,toggle:()=>visible?close():open()};
}

/* ═══ BLOCK HEATMAP ═══ */

function createHeatmap(addon, msg) {
    let enabled=false,overlayEl=null,tooltipEl=null,dataMap=new Map(),totalCount=0,observer=null,btnEl=null;
    const getWS=()=>addon.tab.traps.scratchBlocks?.getMainWorkspace?.();
    const collectData=()=>{if(window.RWPerformanceProfiler&&window.RWPerformanceProfiler._blockCounters){dataMap=new Map(window.RWPerformanceProfiler._blockCounters);totalCount=[...dataMap.values()].reduce((s,v)=>s+v,0)}};
    const renderOverlays=()=>{if(!enabled)return;const ws=getWS();if(!ws)return;if(overlayEl)overlayEl.remove();overlayEl=document.createElement('div');overlayEl.className='hc-heatmap-overlay';overlayEl.style.cssText='position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:999';const svg=document.querySelector('.blocklySvg');if(!svg)return;const blocks=ws.getAllBlocks?.()||[];let rendered=0;for(const block of blocks){if(!block.outputConnection&&!block.previousConnection)continue;const opcode=block.type;const data=dataMap.get(opcode);if(!data||data.count<2)continue;const pct=totalCount>0?(data.count/totalCount*100):0;if(pct<0.5)continue;const xy=block.getRelativeToSurfaceXY?.();if(!xy)continue;const m=block.getHeightWidth?.();if(!m)continue;const color=pct>20?'#e53935':pct>10?'#ff9800':pct>5?'#ffc107':'#8bc34a';const label=document.createElement('div');label.className='hc-heatmap-label';label.style.cssText=`position:absolute;left:${xy.x+m.width-30}px;top:${xy.y-4}px;font-size:9px;color:${color};font-weight:bold;opacity:0.85`;label.textContent=`${pct.toFixed(1)}%`;overlayEl.appendChild(label);rendered++}if(rendered>0)svg.parentElement?.appendChild(overlayEl)};
    const showTooltip=(event,opcode)=>{const data=dataMap.get(opcode);if(!data)return;if(!tooltipEl){tooltipEl=document.createElement('div');tooltipEl.className='hc-heatmap-tooltip';tooltipEl.style.cssText='position:fixed;background:var(--ui-modal-background,#333);color:#fff;padding:6px 10px;border-radius:4px;font-size:11px;pointer-events:none;z-index:9999;box-shadow:0 2px 8px rgba(0,0,0,.3)';document.body.appendChild(tooltipEl)}const pct=totalCount>0?(data.count/totalCount*100):0;tooltipEl.innerHTML=`<b>${esc(opcode)}</b><br>${esc(msg('executions'))}: ${data.count}<br>${esc(msg('share'))}: ${pct.toFixed(1)}%`;tooltipEl.style.left=event.clientX+12+'px';tooltipEl.style.top=event.clientY-30+'px';tooltipEl.style.display='block'};
    const hideTooltip=()=>{if(tooltipEl)tooltipEl.style.display='none'};
    const toggle=()=>{enabled=!enabled;if(btnEl)btnEl.classList.toggle('active',enabled);if(enabled){collectData();renderOverlays();observer=new MutationObserver(()=>{if(enabled)renderOverlays()});const svg=document.querySelector('.blocklySvg');if(svg)observer.observe(svg,{childList:true,subtree:true,attributes:true})}else{if(overlayEl){overlayEl.remove();overlayEl=null}if(observer){observer.disconnect();observer=null}}};
    const createButton=()=>{btnEl=document.createElement('button');btnEl.className='hc-heatmap-btn';btnEl.title=msg('heatmap-title');btnEl.innerHTML='<span>🔥</span>';btnEl.addEventListener('click',e=>{e.stopPropagation();toggle()});const mb=document.querySelector('.menu-bar-container')||document.querySelector('[class*="menuBar"]');if(mb)mb.appendChild(btnEl)};
    return{toggle,createButton,get enabled(){return enabled}};
}

/* ═══ MAIN ═══ */

export default async function({addon,msg,console}) {
    const vm=addon.tab.traps.vm;
    if(!vm?.runtime){console.warn('[hardcore-tools] No VM runtime');return}

    const palette=createCommandPalette(addon, msg);
    const watch=createWatchPanel(addon, msg);
    const heatmap=createHeatmap(addon, msg);

    /* Ctrl+K opens command palette */
    document.addEventListener('keydown',e=>{
        if((e.ctrlKey||e.metaKey)&&e.key==='k'){e.preventDefault();palette.toggle()}
    });

    /* middle-click on workspace also opens command palette */
    document.addEventListener('mousedown',e=>{
        if(e.button!==1)return;
        const ws = document.querySelector('.blocklyWorkspace');
        if(!ws)return;
        const rect = ws.getBoundingClientRect();
        if(e.clientX>=rect.left&&e.clientX<=rect.right&&e.clientY>=rect.top&&e.clientY<=rect.bottom){
            e.preventDefault();
            palette.open();
        }
    }, true);

    /* watch button */
    const watchBtn=document.createElement('button');watchBtn.className='hc-watch-btn';watchBtn.title=msg('watch-title');watchBtn.innerHTML='<span>👁</span>';
    watchBtn.addEventListener('click',e=>{e.stopPropagation();watch.toggle()});
    const mb=document.querySelector('.menu-bar-container')||document.querySelector('[class*="menuBar"]');
    if(mb)mb.appendChild(watchBtn);

    heatmap.createButton();

    if(window.RWPerformanceProfiler){setInterval(()=>{if(heatmap.enabled)collectDataFromProfiler()},2000)}

    addon.tab.addEventListener('urlChange',()=>{palette.close();watch.close()});
    addon.tab.addEventListener('close',()=>{palette.close();watch.close();if(observer)observer.disconnect()});
}
