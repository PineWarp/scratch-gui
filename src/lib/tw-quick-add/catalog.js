/**
 * 能快捷添加的积木清单：每块积木拆成「字 / 槽 / 肚子 / 字」。
 *
 * 移植自 Gandi 3 quickadd/catalog.ts，来源换成 BugIDE/scratch-gui 的积木栏：
 * 1. `makeToolboxXML()` —— 标准积木 + 已装扩展（runtime.getBlocksXML）；
 * 2. 变量和列表 —— 从 VM 现取，正在编辑的角色 + 舞台的；
 * 3. 自制积木 —— 从工作区顶层 procedures_definition 现取，字在 mutation 的 proccode 里。
 *
 * 每个积木在一个不画图的 `Blockly.Workspace` 里造一块，顺着 inputList 读：标签是字，
 * 下拉是菜单槽（选项一并读下来），带影子块的输入按影子分数字 / 文字 / 颜色 / 菜单，
 * 没影子的是布尔槽，statement 输入是肚子。XML 元素留着，添加时照它克隆再填值。
 *
 * 按三份来源的字符串缓存：积木栏、变量、自制积木都没变就不重建。
 */

import makeToolboxXML from '../make-toolbox-xml';

/**
 * @typedef {import('./parse').SlotOption} SlotOption
 * @typedef {import('./parse').Slot} Slot
 * @typedef {import('./parse').Literal} Literal
 * @typedef {import('./parse').Statement} Statement
 * @typedef {import('./parse').Part} Part
 * @typedef {import('./parse').Shape} Shape
 * @typedef {import('./parse').Template} Template
 */

/** 纯标点。 */
const PUNCT_ONLY = /^[?？!！.。,，:：;；、'"()（）【】《》%％$＄#@~～·+\-*/=<>&|^]+$/;
/** 单个字母，后面可以跟个冒号：x、y、x:、y:。 */
const AXIS = /^[a-z][:：]?$/i;

/**
 * 一段标签拆成一个个「字」。
 * 除了按空格拆，还把黏在两头的标点拆出来 —— 扩展积木的文字里问号常常是贴着写的
 * （「用户登录?」），不拆的话用户打「用户登录」就永远差一个字，凑不满一整块。
 */
const literals = text => {
    const out = [];
    for (const token of text.split(/\s+/).filter(Boolean)) {
        for (const piece of token.split(/([?？!！.。,，:：;；、'"()（）【】《》]+)/).filter(Boolean)) {
            const core = piece.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
            out.push({lit: piece, core: core || piece, soft: PUNCT_ONLY.test(piece) || AXIS.test(piece)});
        }
    }
    return out;
};

/** 标签名比对，不分大小写。 */
const tagIs = (el, name) => !!el && String(el.tagName).toLowerCase() === name;

/** 变量 / 列表 / 广播：从 VM 现取，正在编辑的角色 + 舞台的。 */
const variableOptions = (vm, type) => {
    const out = [];
    const seen = new Set();
    const stage = vm.runtime.getTargetForStage ? vm.runtime.getTargetForStage() : null;
    for (const target of [vm.editingTarget, stage]) {
        for (const id of Object.keys(target && target.variables ? target.variables : {})) {
            const v = target.variables[id];
            if (String((v && v.type) ?? '') === type && v && v.name && !seen.has(v.name)) {
                seen.add(v.name);
                out.push({label: String(v.name), value: String(v.name), id: String(id)});
            }
        }
    }
    return out;
};

const VARIABLE_FIELDS = {VARIABLE: 'VARIABLE', LIST: 'LIST', BROADCAST_OPTION: 'BROADCAST_OPTION'};

/** 一个（不画图的）积木的字段：标签是字，别的是槽。 */
const readField = (field, Blockly, vm) => {
    if (Blockly.FieldImage && field instanceof Blockly.FieldImage) {
        return null;
    }
    const name = field.name;
    if (!name) {
        const text = String((field.getText && field.getText()) ?? (field.getValue && field.getValue()) ?? '').trim();
        return text ? {lit: text, core: text, soft: false} : null;
    }
    if (name in VARIABLE_FIELDS) {
        const options = variableOptions(vm, name === 'LIST' ? 'list' : name === 'BROADCAST_OPTION' ? 'broadcast_msg' : 'variable');
        return {slot: {kind: 'variable', field: name, options, fallback: options[0] && options[0].value || ''}};
    }
    if (typeof field.getOptions === 'function') {
        let options = [];
        try {
            options = (field.getOptions())
                .filter(o => typeof o[0] === 'string')
                .map(o => ({label: String(o[0]), value: String(o[1])}));
        } catch (e) {
            options = [];
        }
        return {slot: {kind: 'menu', field: name, options, fallback: String((field.getValue && field.getValue()) ?? ((options[0] && options[0].value) || ''))}};
    }
    return {slot: {kind: 'text', field: name, fallback: String((field.getValue && field.getValue()) ?? '')}};
};

/** 值输入的槽：看积木栏 XML 里给它配的影子块。 */
const readValueInput = (input, xml, ws, Blockly) => {
    const name = input.name;
    const value = [...xml.children].find(el => tagIs(el, 'value') && el.getAttribute('name') === name);
    const shadow = value ? [...value.children].find(el => tagIs(el, 'shadow')) : null;
    const type = shadow && shadow.getAttribute('type') || '';
    const fieldEl = shadow ? [...shadow.children].find(el => tagIs(el, 'field')) : null;
    const field = fieldEl && fieldEl.getAttribute('name') || undefined;
    const fallback = fieldEl ? fieldEl.textContent : '';
    if (!shadow) {
        // 积木栏 XML 里没配影子：布尔口是条件槽，别的（自制积木的参数）当文字。
        const check = input.connection && input.connection.check_;
        const boolean = Array.isArray(check) && check.includes('Boolean');
        return boolean
            ? {kind: 'boolean', input: name, fallback: ''}
            : {kind: 'text', input: name, field: 'TEXT', shadow: 'text', fallback: ''};
    }
    if (NUMBER_SHADOWS.has(type)) {
        return {kind: 'number', input: name, field: field || 'NUM', shadow: type, fallback};
    }
    if (type === 'text') {
        return {kind: 'text', input: name, field: field || 'TEXT', shadow: type, fallback};
    }
    if (type === 'colour_picker') {
        return {kind: 'colour', input: name, field: field || 'COLOUR', shadow: type, fallback};
    }
    /*
     * 别的影子多半是菜单：造一块读它的选项，**顺手把那个字段叫什么也记下来**。
     * 不在这儿把名字取出来，填值时就只能瞎猜成 TEXT，写进去的 <field name="TEXT"> 谁也不认。
     */
    let options = [];
    let menuField = undefined;
    try {
        const sb = ws.newBlock(type);
        for (const inputItem of sb.inputList ?? []) {
            for (const f of inputItem.fieldRow ?? []) {
                if (typeof f.getOptions === 'function' && f.name) {
                    menuField = String(f.name);
                    options = (f.getOptions())
                        .filter(o => typeof o[0] === 'string')
                        .map(o => ({label: String(o[0]), value: String(o[1])}));
                }
            }
        }
        sb.dispose(false);
    } catch (e) {
        options = [];
    }
    return {
        kind: options.length ? 'menu' : 'text',
        input: name,
        field: field || menuField,
        shadow: type,
        options,
        fallback
    };
};

const NUMBER_SHADOWS = new Set([
    'math_number', 'math_positive_number', 'math_whole_number', 'math_integer', 'math_angle'
]);

const shapeOf = (block, statements) => {
    if (block.outputConnection) {
        const check = block.outputConnection.check_;
        return Array.isArray(check) && check.includes('Boolean') ? 'boolean' : 'reporter';
    }
    if (!block.previousConnection) {
        return 'hat';
    }
    if (statements > 0) {
        return 'c';
    }
    return block.nextConnection ? 'stack' : 'cap';
};

/**
 * 自制积木来源：从工作区顶层 procedures_definition 现取。
 * 每块生成一个 procedures_call 元素（mutation 里带 proccode），读法和积木栏里那块一样。
 */
const procedureSources = (workspace) => {
    const out = [];
    if (!workspace) return out;
    for (const root of workspace.getTopBlocks()) {
        if (root.type !== 'procedures_definition') continue;
        const label = root.getChildren && root.getChildren()[0];
        const procCode = label && label.getProcCode ? label.getProcCode() : null;
        if (!procCode) continue;
        const el = document.createElement('block');
        el.setAttribute('type', 'procedures_call');
        const mutation = document.createElement('mutation');
        mutation.setAttribute('proccode', procCode);
        el.appendChild(mutation);
        out.push({
            el,
            categoryKey: 'procedures',
            colour: '#FF6680',
            category: 'procedures'
        });
    }
    return out;
};

/**
 * 一个 <block> 元素 → 一条清单；读不出字的（比如没带 mutation 的自制积木）不要。
 */
const readTemplate = (source, ws, Blockly, vm, seen) => {
    const {el} = source;
    const opcode = el.getAttribute('type') || '';
    const mutation = [...el.children].find(c => tagIs(c, 'mutation'));
    const fieldText = name => {
        const f = [...el.children].find(c => tagIs(c, 'field') && c.getAttribute('name') === name);
        return f ? f.textContent : '';
    };
    // 变量类里每个变量都会来一块 data_variable，光按 opcode 认会互相顶掉。
    const named = Object.keys(VARIABLE_FIELDS).map(fieldText).filter(Boolean).join(',');
    const key = [opcode, mutation && mutation.getAttribute('proccode') || '', named].filter(Boolean).join('|');
    if (!opcode || seen.has(key)) {
        return null;
    }
    seen.add(key);
    let block = null;
    try {
        block = ws.newBlock(opcode);
        // 自制积木的字全在 mutation 里（proccode「跳 %s 下」），不喂进去就是块空积木。
        if (mutation && typeof block.domToMutation === 'function') {
            const quiet = mutation.cloneNode(true);
            if (quiet.hasAttribute('generateshadows')) {
                quiet.setAttribute('generateshadows', 'false');
            }
            block.domToMutation(quiet);
        }
    } catch (e) {
        return null;
    }
    const parts = [];
    const statements = [];
    let literalLength = 0;
    let softLength = 0;
    let head = -1;
    try {
        for (const input of block.inputList ?? []) {
            for (const field of input.fieldRow ?? []) {
                const part = readField(field, Blockly, vm);
                if (!part) {
                    continue;
                }
                if ('lit' in part) {
                    for (const piece of literals(part.lit)) {
                        parts.push(piece);
                        if (head >= 0) {
                            continue;
                        }
                        if (piece.soft) {
                            softLength += piece.core.length;
                        } else {
                            literalLength += piece.core.length;
                        }
                    }
                } else {
                    parts.push(part);
                }
            }
            if (input.type === Blockly.INPUT_VALUE && input.name) {
                parts.push({slot: readValueInput(input, el, ws, Blockly)});
            } else if (input.type === Blockly.NEXT_STATEMENT && input.name) {
                if (head < 0) {
                    head = parts.length;
                }
                statements.push(input.name);
                parts.push({stmt: input.name});
            }
        }
        let namedFlag = false;
        if (literalLength === 0) {
            /*
             * 变量和列表那两块积木身上一个字也没有 —— 名字就是它的全部。
             * 把名字当成字：打「原神启动」就能找出那个变量。
             */
            for (let i = 0; i < parts.length; i++) {
                const part = parts[i];
                if (!('slot' in part) || part.slot.kind !== 'variable' || !part.slot.field) {
                    continue;
                }
                const name = fieldText(part.slot.field);
                if (name) {
                    parts[i] = {lit: name, core: name, soft: false};
                    literalLength += name.length;
                    namedFlag = true;
                }
            }
        }
        if (literalLength + softLength === 0) {
            return null;
        }
        return {
            key, opcode, parts, named: namedFlag || undefined,
            head: head < 0 ? parts.length : head,
            literalLength: literalLength || softLength,
            softOptional: literalLength > 0,
            shape: shapeOf(block, statements.length),
            statements, xml: el,
            category: source.category, categoryKey: source.categoryKey, colour: source.colour
        };
    } finally {
        try {
            block.dispose(false);
        } catch (e) {
            // 扩展块偶尔在 dispose 里抛，随它去。
        }
    }
};

let cached = null;

/**
 * 清单；积木栏、变量、自制积木都没变就是上次那份。
 * @param {*} ScratchBlocks scratch-blocks 全局（window.Blockly）
 * @param {*} vm scratch-vm 实例
 * @param {*} workspace 当前工作区（读自制积木用）
 * @returns {Template[]}
 */
export const catalog = (ScratchBlocks, vm, workspace) => {
    if (!ScratchBlocks || !ScratchBlocks.Workspace) {
        return [];
    }
    let xml = '';
    try {
        const target = vm.editingTarget;
        const extensionXML = vm.runtime.getBlocksXML ? vm.runtime.getBlocksXML(target) : [];
        // 补全 makeToolboxXML 参数（和 blocks.jsx 一致），否则变量/列表积木字段为空
        const targetCostumes = target.getCostumes ? target.getCostumes() : [];
        const costumeName = targetCostumes.length > 0 ? targetCostumes[targetCostumes.length - 1].name : '';
        const stage = vm.runtime.getTargetForStage ? vm.runtime.getTargetForStage() : null;
        const stageCostumes = stage && stage.getCostumes ? stage.getCostumes() : [];
        const backdropName = stageCostumes.length > 0 ? stageCostumes[stageCostumes.length - 1].name : '';
        const targetSounds = target.getSounds ? target.getSounds() : [];
        const soundName = targetSounds.length > 0 ? targetSounds[targetSounds.length - 1].name : '';
        xml = makeToolboxXML(false, target.isStage, target.id, extensionXML,
            costumeName, backdropName, soundName);
    } catch (e) {
        return cached && cached.list ? cached.list : [];
    }
    // Gandi 3 的 catalog 从三个来源凑齐积木栏里能看到的一切：
    // 1. makeToolboxXML —— 标准积木 + 扩展
    // 2. Blockly.DataCategory —— 变量和列表（现生成的，不在 XML 里）
    // 3. Blockly.Procedures.flyoutCategory —— 自制积木
    const dynamic = [];
    if (workspace) {
        try {
            const dataEls = ScratchBlocks.DataCategory(workspace);
            for (const el of dataEls) {
                if (el && el.tagName === 'block') {
                    dynamic.push({el, category: 'data', categoryKey: 'data', colour: '#FF8C1A'});
                }
            }
        } catch (e) {
            // 没有变量或积木库版本不同：跳过。
        }
        try {
            const procEls = ScratchBlocks.Procedures.flyoutCategory(workspace);
            for (const el of procEls) {
                if (el && el.tagName === 'block') {
                    dynamic.push({el, category: 'more', categoryKey: 'procedures', colour: '#FF6680'});
                }
            }
        } catch (e) {
            // 同上。
        }
    }
    dynamic.push(...procedureSources(workspace));

    const key = xml + dynamic.map(s => s.el.outerHTML || '').join('');
    if (cached && cached.key === key) {
        return cached.list;
    }

    const sources = [];
    const root = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
    for (const category of [...root.children]) {
        if (category.tagName !== 'category') {
            continue;
        }
        const categoryKey = category.getAttribute('id') || '';
        const colour = category.getAttribute('colour') || '#4C97FF';
        for (const el of [...category.children]) {
            if (el.tagName === 'block') {
            sources.push({el, category: categoryKey, categoryKey, colour});
            }
        }
    }
    sources.push(...dynamic);

    const list = [];
    const seen = new Set();
    const shed = new ScratchBlocks.Workspace();
    // 全程关事件：这个工作区里造出来的变量积木没有对应的变量，一发事件就会在
    // 序列化那一步抛「variable field with no variable」，连带把整份清单带走。
    ScratchBlocks.Events.disable();
    try {
        for (const source of sources) {
            const tpl = readTemplate(source, shed, ScratchBlocks, vm, seen);
            if (tpl) {
                list.push(tpl);
            }
        }
    } finally {
        try {
            shed.dispose();
        } catch (e) {
            // 拆不干净就随它去，反正没画到屏幕上。
        }
        ScratchBlocks.Events.enable();
    }
    cached = {key, list};
    return list;
};

/**
 * 这块积木的字，槽用值或「…」代替 —— 候选列表里显示用。
 * @param {Template} tpl
 * @param {Map<number, string>=} values
 * @param {Map<number, {template: Template, values: Map, blocks: Map}>=} blocks
 * @returns {string}
 */
export const templateText = (tpl, values, blocks) => tpl.parts.map((part, i) => {
    if ('stmt' in part) {
        return '';
    }
    if ('lit' in part) {
        return part.lit;
    }
    const inner = blocks && blocks.get(i);
    if (inner) {
        return templateText(inner.template, inner.values, inner.blocks);
    }
    const v = values && values.get(i);
    if (v !== undefined && v !== '') {
        const opt = part.slot.options && part.slot.options.find(o => o.value === v);
        return opt ? opt.label : v;
    }
    if (part.slot.kind === 'boolean') {
        return '◇';
    }
    const opt = part.slot.options && part.slot.options.find(o => o.value === part.slot.fallback);
    return opt ? opt.label : (part.slot.fallback || '…');
}).filter(Boolean)
    .reduce((line, word) => (!line || PUNCT_ONLY.test(word) ? line + word : `${line} ${word}`), '');
