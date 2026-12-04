// Adds a white plus button to the bottom-right corner of "如果" (control_if)
// and "如果否则" (control_if_else) blocks:
//   - clicking the plus on a "如果" block converts it into a "如果否则"
//     block, keeping its condition and its if-branch intact;
//   - clicking the plus on a "如果否则" block inserts a new nested
//     "如果否则" block at the end of its "否则" branch.
//
// Everything produces ordinary control_if / control_if_else blocks, so
// projects using this feature stay fully compatible with other editors.

export default async function ({addon, console}) {
    const ScratchBlocks = await addon.tab.traps.getBlockly();
    const vm = addon.tab.traps.vm;

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const PLUS_CLASS = 'sa-if-plus';

    const isIfBlock = block => block && (block.type === 'control_if' || block.type === 'control_if_else');

    /**
     * Renders the white plus button on one block's SVG root. The button is a
     * small circle with a plus mark, anchored at the block's bottom-right
     * corner so it sits over the open end of the C shape.
     */
    const addPlusButton = block => {
        const svgRoot = block.getSvgRoot();
        if (!svgRoot) return;
        if (svgRoot.querySelector(`.${PLUS_CLASS}`)) return;

        const group = document.createElementNS(SVG_NS, 'g');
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

        try {
            // getBoundingRectangle is in screen coordinates; the button lives
            // inside the block's own SVG tree, so position it in block units —
            // inset from the bottom-right corner so the whole button stays
            // inside the block (over the end of the bottom bar of the C).
            const {width, height} = block.getHeightWidth();
            if (typeof width === 'number' && typeof height === 'number' &&
                width > 24 && height > 24) {
                group.setAttribute(
                    'transform',
                    `translate(${width - 15}, ${height - 15})`
                );
            }
        } catch (error) {
            // Fallback: render still succeeded, only the position is off.
            console.warn('if-plus: could not position the plus button', error);
        }

        // The block reference is read back on click (SVG elements cannot hold
        // expando properties reliably across the Blockly render cycles).
        group.__ifPlusBlock = block;

        svgRoot.appendChild(group);
    };

    const removePlusButton = block => {
        const svgRoot = block && block.getSvgRoot();
        if (!svgRoot) return;
        const existing = svgRoot.querySelector(`.${PLUS_CLASS}`);
        if (existing) existing.remove();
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
        const block = group.__ifPlusBlock;
        if (!block || !isIfBlock(block)) return;
        e.stopPropagation();
        e.preventDefault();
        onPlusClick(block);
    };
    document.addEventListener('mousedown', onDocumentMouseDown, true);

    // Render hook: every time a block is (re)rendered, put the plus button
    // back on the "如果" / "如果否则" blocks. Disposed blocks simply lose
    // their button with their SVG tree.
    const originalRender = ScratchBlocks.BlockSvg.prototype.render;
    ScratchBlocks.BlockSvg.prototype.render = function () {
        const result = originalRender.apply(this, arguments);
        if (!addon.self.disabled && isIfBlock(this)) {
            addPlusButton(this);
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
