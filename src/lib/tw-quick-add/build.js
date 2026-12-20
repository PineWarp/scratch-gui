/**
 * 积木树 → Blockly 的 XML → 工作区里真的积木。
 * 每块都从积木栏那个 <block> 元素克隆（默认影子都在），只把槽的值写进对应的
 * <field>；肚子里的接成 <statement>，下一块接成 <next>。
 * （移植自 Gandi 3 quickadd/build.ts）
 */

// 标签名不分大小写：从积木栏 XML 来的是小写，变量和自制积木那两类是积木库现造的
// HTML 元素，tagName 大写。
const child = (el, tag, name) =>
    [...el.children].find(c => String(c.tagName).toLowerCase() === tag &&
        (name === undefined || c.getAttribute('name') === name)) || null;

const ensureChild = (el, tag, name) => {
    const found = child(el, tag, name);
    if (found) {
        return found;
    }
    const made = el.ownerDocument.createElement(tag);
    if (name !== undefined) {
        made.setAttribute('name', name);
    }
    el.appendChild(made);
    return made;
};

/**
 * 单块积木 XML：克隆模板 + 填槽值 + 递归塞子积木 + 接肚子。
 * @param {object} node parse.js 的 Node 或 Candidate
 * @returns {Element}
 */
export const blockXml = node => {
    const el = node.template.xml.cloneNode(true);
    el.removeAttribute('id');
    // 只摘 block / shadow 的 id（那个会重）；字段上的 id 指的是哪个变量、哪条广播，得留着。
    for (const inner of [...el.querySelectorAll('block[id], shadow[id]')]) {
        inner.removeAttribute('id');
    }
    node.template.parts.forEach((part, i) => {
        if (!('slot' in part)) {
            return;
        }
        const value = node.values.get(i);
        if (value === undefined) {
            return;
        }
        const {slot} = part;
        const option = slot.options && slot.options.find(o => o.value === value);
        if (slot.input) {
            const valueEl = ensureChild(el, 'value', slot.input);
            const shadow = child(valueEl, 'shadow') || (() => {
                const s = el.ownerDocument.createElement('shadow');
                s.setAttribute('type', slot.shadow || 'text');
                valueEl.appendChild(s);
                return s;
            })();
            const fieldName = slot.field || child(shadow, 'field') && child(shadow, 'field').getAttribute('name') || 'TEXT';
            const field = ensureChild(shadow, 'field', fieldName);
            field.textContent = value;
            if (option && option.id) {
                field.setAttribute('id', option.id);
            }
        } else if (slot.field) {
            const field = ensureChild(el, 'field', slot.field);
            field.textContent = value;
            if (option && option.id) {
                field.setAttribute('id', option.id);
            }
        }
    });
    // 槽里塞的积木（条件、报告块）：和影子并排放在同一个 <value> 里。
    node.blocks.forEach((inner, i) => {
        const part = node.template.parts[i];
        if (!part || !('slot' in part) || !part.slot.input) {
            return;
        }
        const valueEl = ensureChild(el, 'value', part.slot.input);
        const old = child(valueEl, 'block');
        if (old) {
            valueEl.removeChild(old);
        }
        valueEl.appendChild(blockXml(inner));
    });
    // 肚子：一个 statement 一串，顺序和 template.statements 一致（SUBSTACK、SUBSTACK2）。
    if ('bodies' in node) {
        node.bodies.forEach((body, i) => {
            const name = node.template.statements[i];
            if (name && body.length) {
                ensureChild(el, 'statement', name).appendChild(chainXml(body));
            }
        });
    }
    return el;
};

/** 这块后面还能不能接：报告块和 cap（停止全部那种）接不住。 */
const takesNext = node => node.template.shape === 'hat' || node.template.shape === 'stack' || node.template.shape === 'c';

/** 一串积木：第一块的 XML，后面的挂在 <next> 里；接不住的到此为止。 */
export const chainXml = nodes => {
    const first = blockXml(nodes[0]);
    let tail = first;
    let prev = nodes[0];
    for (const node of nodes.slice(1)) {
        if (!takesNext(prev)) {
            break;
        }
        const el = blockXml(node);
        const next = tail.ownerDocument.createElement('next');
        next.appendChild(el);
        tail.appendChild(next);
        tail = el;
        prev = node;
    }
    return first;
};

/**
 * 放进工作区，左上角在工作区坐标 (x, y)；返回第一块。
 * @param {object} Blockly ScratchBlocks 模块
 * @param {object} ws Blockly 工作区
 * @param {object[]} nodes parse.js 的 Node[]
 * @returns {?object} 第一块积木
 */
export const insertChain = (Blockly, ws, nodes, x, y) => {
    if (!Blockly || !Blockly.Xml || !nodes.length) {
        return null;
    }
    const xml = chainXml(nodes);
    let block = null;
    Blockly.Events.setGroup(true);
    try {
        block = Blockly.Xml.domToBlock(xml, ws);
        if (block) block.moveBy(x, y);
    } finally {
        Blockly.Events.setGroup(false);
    }
    return block;
};
