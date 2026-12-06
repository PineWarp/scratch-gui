// Adds a white plus button to the bottom-right corner of "如果" (control_if)
// and "如果否则" (control_if_else) blocks:
//   - clicking the plus on a "如果" block converts it into a "如果否则"
//     block, keeping its condition and its if-branch intact;
//   - clicking the plus on a "如果否则" block inserts a new nested
//     "如果否则" block at the end of its "否则" branch.
//
// Everything produces ordinary control_if / control_if_else blocks, so
// projects using this feature stay fully compatible with other editors.
//
// The button is drawn on workspace blocks only: the blocks inside the block
// palette (flyout) are templates and must stay untouched, see isPaletteBlock().

export default async function ({addon, console}) {
    const ScratchBlocks = await addon.tab.traps.getBlockly();
    const vm = addon.tab.traps.vm;

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const PLUS_CLASS = 'sa-if-plus';

    const isIfBlock = block => block && (block.type === 'control_if' || block.type === 'control_if_else');

    /**
     * True for the blocks that live in the block palette (flyout).
     *
     * The palette is a separate, read-only workspace whose blocks are
     * templates: Blockly rebuilds them and nothing there is part of the
     * project. Putting the button on them left a live control inside the
     * palette, so clicking it ran the conversion on the palette's own block —
     * "如果" turned into "如果否则" and stayed that way for every later drag,
     * because the flyout keeps the block it created until the category is
     * rebuilt. Dragging a palette block out already creates a fresh block in
     * the main workspace, and that copy gets its own button on first render,
     * so the palette needs no button at all.
     */
    const isPaletteBlock = block => Boolean(block && (
        block.isInFlyout ||
        (block.workspace && block.workspace.isFlyout)
    ));

    /**
     * Vertical center of the thin bar under the last statement input, in block
     * units. On a C-shaped block that bar is the bottom-right area of the
     * outline (EXTRA_STATEMENT_ROW_Y tall), and the next-block notch hangs
     * NOTCH_HEIGHT below it, so both are subtracted from the block height.
     * Centering the button there keeps it inside the block's outline instead
     * of hanging off the bottom edge.
     */
    const getBottomBarCenterY = block => {
        const blockSvg = ScratchBlocks.BlockSvg || {};
        const extraRow = typeof blockSvg.EXTRA_STATEMENT_ROW_Y === 'number' ?
            blockSvg.EXTRA_STATEMENT_ROW_Y : 32;
        const notch = typeof blockSvg.NOTCH_HEIGHT === 'number' ?
            blockSvg.NOTCH_HEIGHT : 8;
        return block.height - notch - (extraRow / 2);
    };

    /**
     * Right edge of the block's drawn outline, in block units. block.width is
     * inflated to include the blocks nested inside its C shape, whose own
     * outlines can extend past the C — anchoring to it leaves the button
     * floating far to the right when the block contains other blocks. The SVG
     * path is exactly the drawn outline, so its bounding box gives the real
     * right edge that the bottom bar ends at.
     */
    const getDrawnRightEdge = block => {
        if (!block.svgPath_ || typeof block.svgPath_.getBBox !== 'function') {
            return block.width;
        }
        try {
            const bounds = block.svgPath_.getBBox();
            if (bounds && bounds.width > 0) {
                return bounds.x + bounds.width;
            }
        } catch (error) {
            // getBBox throws while the block is not attached to the document.
        }
        return block.width;
    };

    /**
     * Anchors the button at the right end of the block's bottom bar. Only the
     * block's own dimensions are used: getHeightWidth() would also include the
     * blocks stacked below, which would push the button off the block.
     */
    const positionPlusButton = (group, block) => {
        const rightEdge = getDrawnRightEdge(block);
        const centerY = getBottomBarCenterY(block);
        if (typeof rightEdge !== 'number' || typeof centerY !== 'number' ||
            rightEdge <= 24) {
            return;
        }
        group.setAttribute(
            'transform',
            `translate(${rightEdge - 15}, ${centerY})`
        );
    };

    const removePlusButton = block => {
        const svgRoot = block && block.getSvgRoot();
        if (!svgRoot) return;
        const existing = svgRoot.querySelector(`.${PLUS_CLASS}`);
        if (existing) existing.remove();
    };

    /**
     * Renders the white plus button on one block's SVG root. The button is a
     * small circle with a plus mark, anchored at the block's bottom-right
     * corner so it sits over the open end of the C shape.
     */
    const addPlusButton = block => {
        const svgRoot = block.getSvgRoot();
        if (!svgRoot) return;
        if (isPaletteBlock(block)) {
            removePlusButton(block);
            return;
        }

        let group = svgRoot.querySelector(`.${PLUS_CLASS}`);
        if (!group) {
            group = document.createElementNS(SVG_NS, 'g');
            group.classList.add(PLUS_CLASS);

            const background = document.createElementNS(SVG_NS, 'circle');
            background.classList.add('sa-if-plus-bg');
            background.setAttribute('r', '9');

            const mark = document.createElementNS(SVG_NS, 'g');
            mark.classList.add('sa-if-plus-mark');
            const horizontal = document.createElementNS(SVG_NS, 'path');
            horizontal.setAttribute('d', 'M -4.5 0 H 4.5');
            const vertical = document.createElementNS(SVG_NS, 'path');
            vertical.setAttribute('d', 'M 0 -4.5 V 4.5');
            mark.appendChild(horizontal);
            mark.appendChild(vertical);

            group.appendChild(background);
            group.appendChild(mark);

            // The block reference is read back on click (SVG elements cannot
            // hold expando properties reliably across the Blockly render
            // cycles).
            group.__ifPlusBlock = block;

            svgRoot.appendChild(group);
        }

        try {
            // Re-position on every render: the block grows or shrinks when its
            // branches change, and a stale transform would drift out of place.
            positionPlusButton(group, block);
        } catch (error) {
            // Fallback: render still succeeded, only the position is off.
            console.warn('if-plus: could not position the plus button', error);
        }
    };

    /**
     * Rebuilds a block as another type through XML, the same way the
     * block-switching addon does it: block types cannot be changed in place,
     * so the block is serialized, its type is swapped, and a new block is
     * pasted back at the original position and reconnected to its parent.
     * Because control_if and control_if_else share their CONDITION and
     * SUBSTACK inputs, the condition and the if-branch survive untouched.
     */
    const pasteBlockXML = (workspace, xml) => {
        const block = ScratchBlocks.Xml.domToBlock(xml, workspace);
        const x = parseInt(xml.getAttribute('x'), 10);
        const y = parseInt(xml.getAttribute('y'), 10);
        if (!isNaN(x) && !isNaN(y)) block.moveBy(x, y);
        return block;
    };

    const convertIfToIfElse = block => {
        ScratchBlocks.Events.setGroup(true);
        try {
            const workspace = block.workspace;
            const xml = ScratchBlocks.Xml.blockToDom(block);
            const position = block.getRelativeToSurfaceXY();
            xml.setAttribute('x', position.x);
            xml.setAttribute('y', position.y);
            xml.setAttribute('type', 'control_if_else');

            const parentBlock = block.getParent();
            let parentConnection = null;
            let blockConnectionType = null;
            if (parentBlock) {
                const parentConnections = parentBlock.getConnections_();
                parentConnection = parentConnections.find(
                    c => c.targetConnection && c.targetConnection.sourceBlock_ === block
                );
                const blockConnections = block.getConnections_();
                const blockToParentConnection = blockConnections.find(
                    c => c.targetConnection && c.targetConnection.sourceBlock_ === parentBlock
                );
                blockConnectionType = blockToParentConnection && blockToParentConnection.type;
            }

            block.dispose();
            const newBlock = pasteBlockXML(workspace, xml);

            if (parentConnection && blockConnectionType !== null) {
                const newBlockConnections = newBlock.getConnections_();
                const newBlockConnection = newBlockConnections.find(c => c.type === blockConnectionType);
                if (newBlockConnection) newBlockConnection.connect(parentConnection);
            }
        } finally {
            ScratchBlocks.Events.setGroup(false);
        }
    };

    /**
     * Inserts a fresh "如果否则" block at the end of a "如果否则" block's
     * "否则" branch: after the last block that branch holds, or straight into
     * the empty branch input when nothing is there yet.
     */
    const nestIfElse = block => {
        ScratchBlocks.Events.setGroup(true);
        try {
            const workspace = block.workspace;
            const elseInput = block.getInput('SUBSTACK2');
            if (!elseInput || !elseInput.connection) return;

            let last = elseInput.connection.targetBlock();
            while (last && last.nextConnection && last.nextConnection.isConnected()) {
                last = last.nextConnection.targetBlock();
            }

            const newBlock = workspace.newBlock('control_if_else');
            if (typeof newBlock.initSvg === 'function') newBlock.initSvg();
            if (typeof newBlock.render === 'function') newBlock.render();

            if (last) {
                last.nextConnection.connect(newBlock.previousConnection);
            } else {
                elseInput.connection.connect(newBlock.previousConnection);
            }

            if (typeof workspace.centerOnBlock === 'function') {
                workspace.centerOnBlock(newBlock.id);
            }
        } finally {
            ScratchBlocks.Events.setGroup(false);
        }
    };

    const onPlusClick = block => {
        if (block.type === 'control_if') {
            convertIfToIfElse(block);
        } else if (block.type === 'control_if_else') {
            nestIfElse(block);
        }
    };

    // mousedown listener: the plus button lives inside the block's SVG tree,
    // so clicks on it bubble up to the document. Capturing phase keeps the
    // handler ahead of Blockly's own drag logic, and stopping propagation
    // there keeps the click from starting a block drag.
    const onDocumentMouseDown = e => {
        if (addon.self.disabled) return;
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;
        const group = target.closest(`.${PLUS_CLASS}`);
        if (!group) return;
        // Only the drawn button counts as a press on it. Anything hit inside
        // the group's padding (the stylesheet keeps that area non-interactive)
        // must fall through to Blockly untouched.
        if (!target.closest('.sa-if-plus-bg') && !target.closest('.sa-if-plus-mark')) return;
        const block = group.__ifPlusBlock;
        if (!block || !isIfBlock(block) || isPaletteBlock(block)) return;
        e.stopPropagation();
        e.preventDefault();
        onPlusClick(block);
    };
    document.addEventListener('mousedown', onDocumentMouseDown, true);

    // Render hook: every time a block is (re)rendered, put the plus button
    // back on the "如果" / "如果否则" blocks. Disposed blocks simply lose
    // their button with their SVG tree. Palette blocks never keep one.
    const originalRender = ScratchBlocks.BlockSvg.prototype.render;
    ScratchBlocks.BlockSvg.prototype.render = function () {
        const result = originalRender.apply(this, arguments);
        if (!addon.self.disabled && isIfBlock(this)) {
            if (isPaletteBlock(this)) {
                removePlusButton(this);
            } else {
                addPlusButton(this);
            }
        }
        return result;
    };

    // Button on every if block that is already on screen.
    const refreshAll = () => {
        if (addon.self.disabled) return;
        const workspace = ScratchBlocks.getMainWorkspace && ScratchBlocks.getMainWorkspace();
        if (!workspace || typeof workspace.getAllBlocks !== 'function') return;
        for (const block of workspace.getAllBlocks(true)) {
            if (isIfBlock(block)) addPlusButton(block);
        }
    };

    addon.self.addEventListener('disabled', () => {
        document.removeEventListener('mousedown', onDocumentMouseDown, true);
        const workspace = ScratchBlocks.getMainWorkspace && ScratchBlocks.getMainWorkspace();
        if (!workspace || typeof workspace.getAllBlocks !== 'function') return;
        for (const block of workspace.getAllBlocks(true)) {
            if (isIfBlock(block)) removePlusButton(block);
        }
    });
    addon.self.addEventListener('reenabled', refreshAll);

    refreshAll();
}
