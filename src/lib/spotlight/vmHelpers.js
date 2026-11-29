// VM, sprite, costume, and custom block helpers

import {BlockInstance} from './BlockTypeInfo.js';

/**
 * Cached lightweight type infos for the blocks the VM data describes directly:
 * variable reporters, list reporters and custom block calls. The cache key
 * includes the names, so renaming something produces a new entry — which also
 * keeps the rendered preview cache honest. The workspace is refreshed on
 * every use because the popup can outlive a sprite switch.
 * @type {Map}
 */
const vmTypeInfos = new Map();

const getVmTypeInfo = (cacheKey, blockType, buildDom, env) => {
    let typeInfo = vmTypeInfos.get(cacheKey);
    if (!typeInfo) {
        typeInfo = {id: blockType, inputs: []};
        vmTypeInfos.set(cacheKey, typeInfo);
    }
    typeInfo.Blockly = env.Blockly;
    typeInfo.workspace = env.workspace;
    typeInfo.domForm = buildDom();
    return typeInfo;
};

const buildVariableBlockDom = (blockType, fieldName, variable, variableType) => {
    const domForm = document.createElement('block');
    domForm.setAttribute('type', blockType);
    const field = document.createElement('field');
    field.setAttribute('name', fieldName);
    if (variable.id) field.setAttribute('id', variable.id);
    // Lists must carry variabletype="list" exactly like the flyout XML does; without
    // it the field resolves the name as a scalar variable and the block fails to render.
    if (variableType) field.setAttribute('variabletype', variableType);
    field.textContent = variable.name;
    domForm.appendChild(field);
    return domForm;
};

// Same mutation format the "My Blocks" flyout roundtrips through
// scratch-blocks' own callerMutationToDom (blocks_vertical/procedures.js).
// NOTE: this fork's registerable call block type is `procedures_call` — there
// is no `procedures_callnoreturn` here, and an unregistered type renders as an
// empty unknown (red) block. callerDomToMutation JSON.parses argumentids/warp,
// so those must be valid JSON; VM mutations usually already store them as JSON
// strings, so pass strings through untouched and only stringify other values.
const procAttrJson = value => {
    if (value === null || typeof value === 'undefined') return '[]';
    if (typeof value === 'string') return value;
    return JSON.stringify(value);
};
const buildProcedureCallDom = mutation => {
    const domForm = document.createElement('block');
    domForm.setAttribute('type', 'procedures_call');
    const mutationEl = document.createElement('mutation');
    mutationEl.setAttribute('proccode', String(mutation.proccode || ''));
    mutationEl.setAttribute('argumentids', procAttrJson(mutation.argumentids));
    if (typeof mutation.warp === 'string') {
        mutationEl.setAttribute('warp', mutation.warp);
    } else {
        mutationEl.setAttribute(
            'warp', JSON.stringify(mutation.warp === undefined ? false : !!mutation.warp)
        );
    }
    // True, exactly like the flyout's caller XML (core/procedures.js sets
    // generateshadows=true when building "My Blocks"): it is what makes each
    // argument render with its default shadow input (a fillable value slot),
    // so a dragged-out call block is identical to one dragged from the palette.
    mutationEl.setAttribute('generateshadows', 'true');
    if (mutation.global) mutationEl.setAttribute('global', 'true');
    if (mutation.customcolor) {
        mutationEl.setAttribute('customcolor', String(mutation.customcolor));
    }
    domForm.appendChild(mutationEl);
    return domForm;
};

const makeVariableBlockInstance = (variable, env) => new BlockInstance(
    getVmTypeInfo(`data_variable\u0001${variable.id}\u0001${variable.name}`, 'data_variable',
        () => buildVariableBlockDom('data_variable', 'VARIABLE', variable), env)
);

const makeListBlockInstance = (variable, env) => new BlockInstance(
    getVmTypeInfo(`data_listcontents\u0001${variable.id}\u0001${variable.name}`, 'data_listcontents',
        () => buildVariableBlockDom('data_listcontents', 'LIST', variable, 'list'), env)
);

const makeCustomBlockCallInstance = (customBlock, env) => new BlockInstance(
    getVmTypeInfo(`procedures_call\u0001${customBlock.prototypeBlockId}\u0001${customBlock.procCode}`,
        'procedures_call',
        () => buildProcedureCallDom(customBlock.mutation || {}), env)
);

/**
 * Get all sprites/targets from the VM
 * @param {any} vm VM instance
 * @returns {Array<{
 *     id: string,
 *     name: string,
 *     costume: any,
 *     isStage: boolean
 * }>} List of sprites
 */
const getAllSprites = vm => {
    const targets = [];
    for (const target of vm.runtime.targets) {
        if (target.isOriginal && !target.isStage) {
            const costumes = target.getCostumes();
            targets.push({
                id: target.id,
                name: target.sprite.name,
                costume: costumes[target.currentCostume] || costumes[0] || null,
                isStage: target.isStage
            });
        }
    }
    return targets;
};

/**
 * Get all costumes from the current editing target
 * @param {any} vm VM instance
 * @returns {Array<{
 *     index: number,
 *     name: string,
 *     asset: any
 * }>} List of costumes
 */
const getAllCostumes = vm => {
    const costumes = [];
    const editingTarget = vm.editingTarget;
    if (editingTarget) {
        const targetCostumes = editingTarget.getCostumes();
        for (let i = 0; i < targetCostumes.length; i++) {
            costumes.push({
                index: i,
                name: targetCostumes[i].name,
                asset: targetCostumes[i].asset
            });
        }
    }
    return costumes;
};

/**
 * Get all custom blocks (procedures) from all sprites in the project
 * @param {any} vm VM instance
 * @returns {Array<{
 *     targetId: string,
 *     targetName: string,
 *     procCode: string,
 *     blockId: string,
 *     prototypeBlockId: string,
 *     displayName: string,
 *     mutation: object,
 *     isGlobal: boolean
 * }>} List of custom blocks
 */
const getAllCustomBlocks = vm => {
    const customBlocks = [];
    for (const target of vm.runtime.targets) {
        if (target.isOriginal) {
            const blocks = target.blocks;
            for (const blockId in blocks._blocks) {
                const block = blocks._blocks[blockId];
                if (block.opcode === 'procedures_definition') {
                    const prototypeBlockId = block.inputs.custom_block?.block;
                    if (prototypeBlockId) {
                        const prototypeBlock = blocks._blocks[prototypeBlockId];
                        if (prototypeBlock && prototypeBlock.mutation) {
                            const procCode = prototypeBlock.mutation.proccode;
                            const displayName = procCode.replace(/%[sb]/g, '()').trim();
                            const global = prototypeBlock.mutation.global;
                            customBlocks.push({
                                targetId: target.id,
                                targetName: target.isStage ? 'Stage' : target.sprite.name,
                                procCode: procCode,
                                blockId: blockId,
                                prototypeBlockId: prototypeBlockId,
                                displayName: displayName,
                                mutation: prototypeBlock.mutation,
                                isGlobal: global === true || global === 'true'
                            });
                        }
                    }
                }
            }
        }
    }
    return customBlocks;
};

/**
 * Get every variable of one type that the current editing target can see: the
 * stage's globals plus the target's own locals.
 * @param {any} vm VM instance
 * @param {string} type '' for variables, 'list' for lists
 * @returns {Array<{id: string, name: string, isLocal: boolean}>}
 */
const getScopeVariables = (vm, type) => {
    const variables = [];
    const seen = new Set();
    const stage = vm.runtime.getTargetForStage();
    const editingTarget = vm.editingTarget;
    const addFrom = (container, isLocal) => {
        if (!container) return;
        for (const id of Object.keys(container)) {
            const variable = container[id];
            if (!variable || variable.type !== type) continue;
            if (seen.has(id)) continue;
            seen.add(id);
            variables.push({id: id, name: variable.name, isLocal: isLocal});
        }
    };
    addFrom(stage && stage.variables, false);
    if (editingTarget && editingTarget !== stage) addFrom(editingTarget.variables, true);
    return variables;
};

const getAllVariables = vm => getScopeVariables(vm, '');

const getAllLists = vm => getScopeVariables(vm, 'list');

const getAllSounds = vm => {
    const sounds = [];
    const editingTarget = vm.editingTarget;
    if (editingTarget) {
        const targetSounds = editingTarget.getSounds();
        for (let i = 0; i < targetSounds.length; i++) {
            sounds.push({
                index: i,
                name: targetSounds[i].name,
                asset: targetSounds[i].asset
            });
        }
    }
    return sounds;
};

export {
    getAllSprites,
    getAllCostumes,
    getAllCustomBlocks,
    getAllSounds,
    getAllVariables,
    getAllLists,
    makeVariableBlockInstance,
    makeListBlockInstance,
    makeCustomBlockCallInstance
};
