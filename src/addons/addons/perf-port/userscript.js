import WindowManager from '../../window-system/window-manager.js';

const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

/* ═══ 1. SVG VIEWPORT CULLING ═══ */
/* Gandi 3: 19899 blocks, DOM 106690→3345, zoom 1679ms→17ms (97x) */

function createSvgCulling(addon, msg) {
    let enabled = false;
    let svg = null;
    let workspace = null;
    let observer = null;
    let rafId = null;
    let cullCache = new Map(); /* blockId -> {visible, lastGen} */
    let geometryGeneration = 0;
    const CULL_MARGIN = 240; /* buffer in workspace units */
    const TAIL_CULL_HYSTERESIS = 200;
    const TEXT_MIN_SCALE = 0.3;

    const getWorkspace = () => addon.tab.traps.scratchBlocks?.getMainWorkspace?.();

    const getViewport = () => {
        const ws = getWorkspace();
        if (!ws) return null;
        const metrics = ws.getMetrics();
        return {
            left: metrics.viewLeft,
            top: metrics.viewTop,
            right: metrics.viewLeft + metrics.viewWidth,
            bottom: metrics.viewTop + metrics.viewHeight,
            scale: ws.scale
        };
    };

    const isBlockVisible = (block, viewport) => {
        if (!block) return true;
        const xy = block.getRelativeToSurfaceXY?.();
        if (!xy) return true;
        const m = block.getHeightWidth?.();
        if (!m) return true;
        const s = viewport.scale || 1;
        const left = xy.x * s;
        const top = xy.y * s;
        const right = (xy.x + m.width) * s;
        const bottom = (xy.y + m.height) * s;
        return right >= viewport.left - CULL_MARGIN &&
               left <= viewport.right + CULL_MARGIN &&
               bottom >= viewport.top - CULL_MARGIN &&
               top <= viewport.bottom + CULL_MARGIN;
    };

    const cullFrame = () => {
        if (!enabled || !svg) return;
        const viewport = getViewport();
        if (!viewport) return;
        const blocks = workspace.getAllBlocks?.() || [];
        const scale = viewport.scale || 1;
        const shouldHideText = scale < TEXT_MIN_SCALE;

        for (const block of blocks) {
            if (!block.outputConnection && !block.previousConnection) continue;
            if (!block.isDragging?.()) {
                const svgEl = block.getSvgRoot?.();
                if (!svgEl) continue;
                const visible = isBlockVisible(block, viewport);
                const cached = cullCache.get(block.id);
                if (cached && cached.visible === visible && cached.gen === geometryGeneration) continue;

                if (!visible) {
                    if (svgEl.parentNode) {
                        svgEl.parentNode.removeChild(svgEl);
                        block.__cullParent = svgEl.parentNode;
                        block.__cullNextSibling = svgEl.nextSibling;
                    }
                } else {
                    if (block.__cullParent) {
                    const parent = block.__cullParent;
                    const next = block.__cullNextSibling;
                    if (next) {
                        parent.insertBefore(svgEl, next);
                    } else {
                        parent.appendChild(svgEl);
                    }
                    delete block.__cullParent;
                    delete block.__cullNextSibling;
                }
                cullCache.set(block.id, {visible, gen: geometryGeneration});
            }
        }
        }

        if (shouldHideText) {
            svg.querySelectorAll('.blocklyText').forEach(el => {
                el.style.display = 'none';
            });
        } else {
            svg.querySelectorAll('.blocklyText').forEach(el => {
                if (el.style.display === 'none') el.style.display = '';
            });
        }

        rafId = requestAnimationFrame(cullFrame);
    };

    const toggle = () => {
        enabled = !enabled;
        if (enabled) {
            workspace = getWorkspace();
            svg = document.querySelector('.blocklySvg');
            if (!workspace || !svg) { enabled = false; return; }

            /* track geometry changes */
            const origResize = workspace.resize?.bind(workspace);
            if (origResize) {
                workspace.resize = function(...args) {
                    geometryGeneration++;
                    cullCache.clear();
                    return origResize(...args);
                };
            }

            observer = new MutationObserver(() => {
                geometryGeneration++;
            });
            observer.observe(svg, {childList: true, subtree: true, attributes: true, attributeFilter: ['transform']});

            /* initial cull */
            cullFrame();
        } else {
            if (rafId) cancelAnimationFrame(rafId);
            if (observer) { observer.disconnect(); observer = null; }
            /* restore all detached blocks */
            const blocks = workspace?.getAllBlocks?.() || [];
            for (const block of blocks) {
                if (block.__cullParent) {
                    const svgEl = block.getSvgRoot?.();
                    if (svgEl && block.__cullParent) {
                        if (block.__cullNextSibling) {
                            block.__cullParent.insertBefore(svgEl, block.__cullNextSibling);
                        } else {
                            block.__cullParent.appendChild(svgEl);
                        }
                    }
                    delete block.__cullParent;
                    delete block.__cullNextSibling;
                }
            }
            svg.querySelectorAll('.blocklyText').forEach(el => {
                if (el.style.display === 'none') el.style.display = '';
            });
            cullCache.clear();
        }
    };

    return { toggle, get enabled() { return enabled; } };
}

/* ═══ 2. COLLISION GRID INDEX ═══ */
/* Gandi 3: 800 clones full-screen miss 24.4ms → 93µs */

function createCollisionGrid(addon, msg) {
    const vm = addon.tab.traps.vm;
    const runtime = vm?.runtime;
    if (!runtime) return null;

    const CELL = 48;
    const MAX_CELLS = 64;
    let grid = new Map(); /* "col,row" -> Set<targetId> */
    let targetCells = new Map(); /* targetId -> Set<"col,row"> */
    let dirty = new Set();
    let enabled = false;

    const rebuildTarget = target => {
        if (!target || target.isStage) return;
        const id = target.id;
        const oldCells = targetCells.get(id);
        if (oldCells) {
            for (const key of oldCells) {
                const bucket = grid.get(key);
                if (bucket) { bucket.delete(id); if (bucket.size === 0) grid.delete(key); }
            }
        }
        const cells = new Set();
        const x = target.x || 0;
        const y = target.y || 0;
        const w = (target.width || 40) / 2;
        const h = (target.height || 40) / 2;
        const c0 = Math.floor((x - w) / CELL);
        const r0 = Math.floor((y - h) / CELL);
        const c1 = Math.floor((x + w) / CELL);
        const r1 = Math.floor((y + h) / CELL);
        for (let c = c0; c <= c1; c++) {
            for (let r = r0; r <= r1; r++) {
                if (c < 0 || c > 20 || r < 0 || r > 15) continue;
                if (Math.abs((c1-c0+1) * (r1-r0+1)) > MAX_CELLS) continue;
                const key = `${c},${r}`;
                if (!grid.has(key)) grid.set(key, new Set());
                grid.get(key).add(id);
                cells.add(key);
            }
        }
        targetCells.set(id, cells);
    };

    const rebuildAll = () => {
        grid.clear();
        targetCells.clear();
        dirty.clear();
        for (const target of runtime.targets || []) {
            if (target.isStage) continue;
            rebuildTarget(target);
        }
    };

    const markMoved = target => {
        if (!target || target.isStage) return;
        dirty.add(target.id);
    };

    const flush = () => {
        if (!enabled) return;
        if (dirty.size === 0) return;
        for (const id of dirty) {
            const target = runtime.targets?.find(t => t.id === id);
            if (target) rebuildTarget(target);
        }
        dirty.clear();
    };

    /* query: find targets near a point */
    const queryNear = (x, y, radius) => {
        flush();
        const results = new Set();
        const r = Math.ceil(radius / CELL);
        const cx = Math.floor(x / CELL);
        const cy = Math.floor(y / CELL);
        for (let dc = -r; dc <= r; dc++) {
            for (let dr = -r; dr <= r; dr++) {
                const key = `${cx+dc},${cy+dr}`;
                const bucket = grid.get(key);
                if (bucket) {
                    for (const id of bucket) results.add(id);
                }
            }
        }
        return results;
    };

    /* patch touching detection */
    const patchTouching = () => {
        const targets = runtime.targets || [];
        for (const target of targets) {
            if (target.isStage) continue;
            const origTouching = target.touchingSprite?.bind(target);
            if (!origTouching || target.__gridPatched) continue;
            target.__gridPatched = true;
            target.touchingSprite = function(otherSprite) {
                if (!enabled) return origTouching(otherSprite);
                /* fast path: use grid to find candidates */
                const otherTargets = (otherSprite?.allClones || [otherSprite])
                    .filter(t => t && !t.isStage && t.visible && !t.draggable);
                const myClones = this.allClones || [this];
                let anyTouch = false;
                for (const myT of myClones) {
                    if (!myT.visible) continue;
                    const candidates = queryNear(myT.x || 0, myT.y || 0, 60);
                    for (const otherId of candidates) {
                        const otherT = runtime.targets.find(t => t.id === otherId);
                        if (!otherT || !otherT.visible || otherT.isStage) continue;
                        if (otherTargets.includes(otherT)) {
                            if (origTouching.call(myT, otherT.sprite)) {
                                anyTouch = true;
                                break;
                            }
                        }
                    }
                    if (anyTouch) break;
                }
                return anyTouch;
            };
        }
    };

    /* hook into VM step to flush dirty entries */
    const afterStep = () => {
        if (enabled) flush();
    };
    const removeHook = runtime.__mwDebuggerController?.addAfterStepCallback(afterStep) || (() => {});

    const toggle = () => {
        enabled = !enabled;
        if (enabled) {
            rebuildAll();
            patchTouching();
            /* hook position updates */
            for (const target of runtime.targets || []) {
                if (target.isStage) continue;
                const origSetXY = target.setXY?.bind(target);
                if (origSetXY && !target.__gridHooked) {
                    target.__gridHooked = true;
                    target.setXY = function(x, y) {
                        const result = origSetXY(x, y);
                        markMoved(this);
                        return result;
                    };
                }
                const origSetRotation = target.setRotation?.bind(target);
                if (origSetRotation && !target.__gridRotHooked) {
                    target.__gridRotHooked = true;
                    target.setRotation = function(deg) {
                        const result = origSetRotation(deg);
                        markMoved(this);
                        return result;
                    };
                }
            }
        } else {
            removeHook();
            /* restore original touchingSprite */
            for (const target of runtime.targets || []) {
                if (target.__gridPatched) {
                    /* can't easily restore, but grid is disabled so it falls back */
                }
            }
        }
    };

    return { toggle, get enabled() { return enabled; }, queryNear };
}

/* ═══ 3. FRAME PERFORMANCE PROBE ═══ */

function createFrameProbe(addon, msg) {
    const vm = addon.tab.traps.vm;
    const runtime = vm?.runtime;
    if (!runtime) return null;

    let win = null;
    let enabled = false;
    let rafId = null;
    let samples = [];
    let maxSamples = 300;
    let blockTimings = new Map(); /* blockId -> {total, count} */
    let lastFrameTime = 0;

    const collect = () => {
        if (!enabled || !win) return;
        const now = performance.now();
        const frameTime = now - lastFrameTime;
        lastFrameTime = now;

        const threads = runtime.threads || [];
        let running = 0, waiting = 0;
        for (const t of threads) {
            if (t.status === 0) running++;
            else if (t.status <= 3) waiting++;
        }

        /* collect block timings from profiler if available */
        if (window.RWPerformanceProfiler && window.RWPerformanceProfiler._blockCounters) {
            for (const [opcode, count] of window.RWPerformanceProfiler._blockCounters) {
                if (!blockTimings.has(opcode)) blockTimings.set(opcode, {total: 0, count: 0});
                const entry = blockTimings.get(opcode);
                entry.total += count;
                entry.count++;
            }
        }

        samples.push({
            time: now,
            frameTime: Math.round(frameTime * 100) / 100,
            threads: threads.length,
            running,
            waiting
        });
        if (samples.length > maxSamples) samples.shift();

        /* update UI if open */
        if (win) renderProbe();

        rafId = requestAnimationFrame(collect);
    };

    const renderProbe = () => {
        if (!win) return;
        const content = win.getContentElement();
        if (!samples.length) {
            content.innerHTML = '<div class="hc-fp-empty">' + esc(msg('fp-empty')) + '</div>';
            return;
        }
        const avgFrame = samples.reduce((s, x) => s + x.frameTime, 0) / samples.length;
        const maxFrame = Math.max(...samples.map(s => s.frameTime));
        const p95Frame = samples.slice().sort((a,b) => a.frameTime - b.frameTime)[Math.floor(samples.length * 0.95)]?.frameTime || 0;

        /* top blocks by execution count */
        const topBlocks = [...blockTimings.entries()]
            .sort((a, b) => b[1].total - a[1].total)
            .slice(0, 10);

        let html = '<div class="hc-fp-stats">' +
            '<div class="hc-fp-stat"><span class="hc-fp-key">' + esc(msg('fp-avg')) + '</span><span class="hc-fp-val">' + avgFrame.toFixed(1) + 'ms</span></div>' +
            '<div class="hc-fp-stat"><span class="hc-fp-key">' + esc(msg('fp-max')) + '</span><span class="hc-fp-val">' + maxFrame.toFixed(1) + 'ms</span></div>' +
            '<div class="hc-fp-stat"><span class="hc-fp-key">' + esc(msg('fp-p95')) + '</span><span class="hc-fp-val">' + p95Frame.toFixed(1) + 'ms</span></div>' +
            '<div class="hc-fp-stat"><span class="hc-fp-key">' + esc(msg('fp-threads')) + '</span><span class="hc-fp-val">' + samples[samples.length-1]?.threads + '</span></div>' +
            '</div>';

        if (topBlocks.length) {
            html += '<div class="hc-fp-section">' + esc(msg('fp-top-blocks')) + '</div>';
            html += '<div class="hc-fp-blocks">';
            topBlocks.forEach(([opcode, data]) => {
                const avg = data.total / data.count;
                html += '<div class="hc-fp-block-row"><span class="hc-fp-block-name">' + esc(opcode) + '</span><span class="hc-fp-block-count">' + data.total + '</span><span class="hc-fp-block-avg">' + avg.toFixed(1) + '</span></div>';
            });
            html += '</div>';
        }

        /* mini chart */
        html += '<div class="hc-fp-chart">';
        const maxFT = Math.max(...samples.map(s => s.frameTime), 1);
        samples.forEach((s, i) => {
            const h = Math.max(1, (s.frameTime / maxFT) * 40);
            const color = s.frameTime > 33 ? '#e53935' : s.frameTime > 16 ? '#ff9800' : '#4caf50';
            html += `<div class="hc-fp-bar" style="height:${h}px;background:${color}"></div>`;
        });
        html += '</div>';

        content.innerHTML = html;
    };

    const open = () => {
        if (win) { win.show().bringToFront(); return; }
        win = WindowManager.createWindow({
            id: 'hc-frame-probe',
            title: msg('fp-title'),
            width: 380, height: 420,
            minWidth: 300, minHeight: 280,
            className: 'hc-fp-window',
            minimizable: true, maximizable: true,
            closable: true, resizable: true,
            onClose: () => close()
        });
        win.show().bringToFront();
        win.getContentElement().innerHTML = '<div class="hc-fp-content"></div>';
        renderProbe();
        enabled = true;
        lastFrameTime = performance.now();
        rafId = requestAnimationFrame(collect);
    };

    const close = () => {
        enabled = false;
        if (rafId) cancelAnimationFrame(rafId);
        if (win) { win.destroy(false); win = null; }
        samples = [];
        blockTimings.clear();
    };

    const toggle = () => win ? close() : open();

    return { open, close, toggle };
}

/* ═══ MAIN ═══ */

export default async function({addon, msg, console}) {
    const vm = addon.tab.traps.vm;
    if (!vm?.runtime) { console.warn('[perf-port] No VM runtime'); return }

    const culling = createSvgCulling(addon, msg);
    const collision = createCollisionGrid(addon, msg);
    const probe = createFrameProbe(addon, msg);

    /* menu bar buttons */
    const mb = document.querySelector('[class*="menuBar"]') || document.querySelector('[class*="menu-bar"]') || document.querySelector('#menu-bar');
    if (mb) {
        const mkBtn = (label, icon, handler) => {
            const btn = document.createElement('button');
            btn.className = 'hc-perf-menu-btn';
            btn.title = label;
            btn.innerHTML = `<span>${icon}</span>`;
            btn.addEventListener('click', e => { e.stopPropagation(); handler(); });
            mb.appendChild(btn);
        };
        mkBtn(msg('perf-menu-culling'), '\u{1F3AF}', () => culling.toggle());
        mkBtn(msg('perf-menu-collision'), '\u{1F9B4}', () => collision.toggle());
        mkBtn(msg('perf-menu-probe'), '\u{1F4CA}', () => probe.toggle());
    }

    /* keyboard shortcuts */
    document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'C') { e.preventDefault(); culling.toggle(); }
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'G') { e.preventDefault(); collision.toggle(); }
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'P') { e.preventDefault(); probe.toggle(); }
    });

    addon.tab.addEventListener('urlChange', () => probe.close());
    addon.tab.addEventListener('close', () => probe.close());
}
