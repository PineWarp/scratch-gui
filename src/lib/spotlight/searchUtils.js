import {
    getAllSprites,
    getAllCostumes,
    getAllCustomBlocks,
    getAllSounds,
    getAllVariables,
    getAllLists,
    makeVariableBlockInstance,
    makeListBlockInstance,
    makeCustomBlockCallInstance
} from './vmHelpers.js';
import {evaluateMath, tryUnitConversion} from './mathUtils.js';
import {recentRank, RECENTS_MAX} from './recents.js';

const normalize = value => `${value || ''}`.normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

// 运行时构造：写成正则字面量会被 @babel/plugin-transform-unicode-property-regex
// 交给 regexpu-core 重写，而当前锁文件里的 regexpu-core 与旧版 babel 辅助插件
// 不兼容，编译时会抛 "symbol.charCodeAt is not a function"。字符串形式不经过该
// 变换，浏览器原生支持 \p{...}（u 标志），语义不变。
const WORD_SEPARATOR = new RegExp('[^\\p{L}\\p{N}]+', 'u');

const isSubsequence = (needle, haystack) => {
    let index = 0;
    for (const character of haystack) {
        if (character === needle[index]) index++;
        if (index === needle.length) return true;
    }
    return false;
};

const scoreText = (value, rawQuery) => {
    const text = normalize(value);
    const query = normalize(rawQuery);
    if (!text || !query) return 0;
    if (text === query) return 4000;
    if (text.startsWith(query)) return 3200 - text.length;

    const words = text.split(WORD_SEPARATOR).filter(Boolean);
    if (words.some(word => word.startsWith(query))) return 2600 - text.length;
    if (text.includes(query)) return 2000 - text.length;

    const terms = query.split(/\s+/);
    if (terms.every(term => words.some(word => word.includes(term)))) return 1400 - text.length;
    if (terms.every(term => words.some(word => isSubsequence(term, word)))) return 600 - text.length;

    const initials = words.map(word => word[0]).join('');
    if (initials.length > 1 && initials.startsWith(query)) return 500 - text.length;
    return 0;
};

const recentBoost = (recents, kind, key) => {
    if (!recents || recents.length === 0 || !key) return 0;
    const rank = recentRank(recents, kind, key);
    return rank >= 0 ? (RECENTS_MAX - rank) * 30 : 0;
};

const rankNamed = (items, query, getText, toResult, getBoost) => items.map((item, index) => {
    const base = scoreText(getText(item), query);
    return {
        item,
        index,
        score: base > 0 ? base + (getBoost ? getBoost(item) : 0) : 0
    };
}).filter(result => result.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(result => ({...toResult(result.item), score: result.score}));

const appendSection = (blockList, title, results) => {
    if (results.length === 0) return;
    blockList.push({block: null, isHeader: true, headerText: title});
    blockList.push(...results);
};

const SUGGESTED_ACTION_IDS = ['green-flag', 'open-settings', 'open-extensions', 'open-help'];

const buildEmptyState = (blockList, querier, actions, recents, msg) => {
    const recentResults = [];
    for (const entry of recents) {
        if (recentResults.length >= 8) break;
        if (entry.kind === 'action') {
            const action = actions.find(candidate => candidate.id === entry.key);
            if (action) recentResults.push({block: null, actionData: action, isAction: true});
        } else if (entry.kind === 'block') {
            const results = querier.queryWorkspace(entry.key).results;
            if (results.length > 0) {
                recentResults.push({
                    block: results[0].getBlock(),
                    autocompleteFactory: endOnly => results[0].toText(endOnly)
                });
            }
        }
    }
    appendSection(blockList, msg('/middle-click-popup/recent'), recentResults);

    if (recentResults.length < 4) {
        const recentActionIds = new Set(recents.filter(e => e.kind === 'action').map(e => e.key));
        const suggested = SUGGESTED_ACTION_IDS
            .map(id => actions.find(action => action.id === id))
            .filter(action => action && !recentActionIds.has(action.id))
            .map(action => ({block: null, actionData: action, isAction: true}));
        appendSection(blockList, msg('/middle-click-popup/suggested'), suggested);
    }
};

/**
 * Search blocks and project assets, returning a short ranked result list.
 * @param {string} searchValue Search value
 * @param {any} querier WorkspaceQuerier instance
 * @param {any[]} blockTypes Indexed block types
 * @param {any} vm VM instance
 * @param {number} previewLimit Maximum block results
 * @param {string} searchMode 'blocks' or 'everything'
 * @param {object} extras Everything-mode extras: {actions, recents}
 * @param {function(string): string} msg The translations used for section titles.
 * @returns {object} Search results and computed value metadata
 */
const performSearch = (searchValue, querier, blockTypes, vm, previewLimit, searchMode = 'everything', extras = {}, msg = k => k) => {
    const query = normalize(searchValue);
    const blockList = [];
    const {actions = [], docs = [], recents = []} = extras;

    if (!query) {
        if (searchMode === 'everything') {
            buildEmptyState(blockList, querier, actions, recents, msg);
        }
        return {
            blockList,
            queryIllegalResult: null,
            limited: false,
            mathResult: null,
            conversionResult: null
        };
    }

    const queryResultObj = querier.queryWorkspace(searchValue);
    const queryResults = queryResultObj.results;
    const entityLimit = Math.max(4, Math.min(8, Math.floor(previewLimit / 4)));
    let limited = queryResultObj.limited || queryResults.length > previewLimit;

    // VM-backed sections: variable reporters, list reporters and custom block
    // calls. Their entries are real blocks, so they preview like palette blocks
    // and drag straight out of the popup — in both search modes, which is what
    // makes a middle-click search able to insert them directly.
    const env = {Blockly: extras.Blockly, workspace: extras.workspace};
    let variables = [];
    let lists = [];
    let customBlockCalls = [];
    if (env.Blockly && env.workspace) {
        variables = rankNamed(
            getAllVariables(vm),
            query,
            item => `${item.name} variable 变量`,
            item => ({block: makeVariableBlockInstance(item, env)})
        );
        lists = rankNamed(
            getAllLists(vm),
            query,
            item => `${item.name} list 列表`,
            item => ({block: makeListBlockInstance(item, env)})
        );
        // Only the blocks the current target can actually call: its own plus
        // the global ones. A call to another sprite's local procedure would
        // silently do nothing at runtime.
        const editingId = vm.editingTarget && vm.editingTarget.id;
        customBlockCalls = rankNamed(
            getAllCustomBlocks(vm).filter(
                item => item.targetId === editingId || item.isGlobal
            ),
            query,
            item => `${item.displayName} ${item.targetName} custom block procedure`,
            item => ({block: makeCustomBlockCallInstance(item, env)}),
            item => recentBoost(recents, 'asset', `customblock:${item.displayName}`)
        );
    }

    if (searchMode === 'everything') {
        const sprites = rankNamed(
            getAllSprites(vm),
            query,
            item => `${item.name} sprite character`,
            item => ({block: null, spriteData: item, isSprite: true}),
            item => recentBoost(recents, 'asset', `sprite:${item.name}`)
        );
        const costumes = rankNamed(
            getAllCostumes(vm),
            query,
            item => `${item.name} costume image`,
            item => ({block: null, costumeData: item, isCostume: true}),
            item => recentBoost(recents, 'asset', `costume:${item.name}`)
        );
        const sounds = rankNamed(
            getAllSounds(vm),
            query,
            item => `${item.name} sound audio`,
            item => ({block: null, soundData: item, isSound: true}),
            item => recentBoost(recents, 'asset', `sound:${item.name}`)
        );

        limited = limited || [sprites, costumes, sounds, variables, lists, customBlockCalls]
            .some(results => results.length > entityLimit);
        appendSection(blockList, msg('/middle-click-popup/sprites'), sprites.slice(0, entityLimit));
        appendSection(blockList, msg('/middle-click-popup/costumes'), costumes.slice(0, entityLimit));
        appendSection(blockList, msg('/middle-click-popup/sounds'), sounds.slice(0, entityLimit));
    } else if ([variables, lists, customBlockCalls].some(results => results.length > entityLimit)) {
        limited = true;
    }

    appendSection(blockList, msg('/middle-click-popup/variables'), variables.slice(0, entityLimit));
    appendSection(blockList, msg('/middle-click-popup/lists'), lists.slice(0, entityLimit));
    appendSection(blockList, msg('/middle-click-popup/custom-blocks'), customBlockCalls.slice(0, entityLimit));

    if (searchMode === 'everything') {
        const actionResults = rankNamed(
            actions,
            query,
            item => `${item.label} ${(item.keywords || []).join(' ')}`,
            item => ({block: null, actionData: item, isAction: true}),
            item => recentBoost(recents, 'action', item.id)
        );
        const docsResults = rankNamed(
            docs,
            query,
            item => `${item.label} ${(item.keywords || []).join(' ')}`,
            item => ({block: null, actionData: item, isAction: true}),
            item => recentBoost(recents, 'action', item.id)
        );
        appendSection(blockList, msg('/middle-click-popup/actions'), actionResults.slice(0, entityLimit));
        appendSection(blockList, msg('/middle-click-popup/docs'), docsResults.slice(0, entityLimit));
    }

    const blocks = queryResults.map((queryResult, index) => ({
        queryResult,
        index,
        score: (scoreText(queryResult.toText(false), query) || 1) +
            (searchMode === 'everything' ? recentBoost(recents, 'block', queryResult.toText(false)) : 0)
    })).sort((a, b) => b.score - a.score || a.index - b.index)
        .slice(0, previewLimit)
        .map(result => ({
            block: result.queryResult.getBlock(),
            autocompleteFactory: endOnly => result.queryResult.toText(endOnly),
            score: result.score
        }));
    appendSection(blockList, msg('/middle-click-popup/blocks'), blocks);

    const mathResult = evaluateMath(searchValue);
    const conversionResult = mathResult === null ? tryUnitConversion(searchValue) : null;

    return {
        blockList,
        queryIllegalResult: queryResultObj.illegalResult,
        limited,
        mathResult,
        conversionResult
    };
};

export {
    performSearch,
    scoreText
};
