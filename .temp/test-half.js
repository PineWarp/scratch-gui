import WindowManager from '../../window-system/window-manager.js';

const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

/* â•â•â•?1. SVG VIEWPORT CULLING â•â•â•?*/
/* Gandi 3: 19899 blocks, DOM 106690â†?345, zoom 1679msâ†?7ms (97x) */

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

/* â•â•â•?2. COLLISION GRID INDEX â•â•â•?*/
/* Gandi 3: 800 clones full-screen miss 24.4ms â†?93Âµs */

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
