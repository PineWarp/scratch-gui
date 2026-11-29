/**
 * 编译错误分析：从错误消息中提取位置信息与常见原因提示。
 * 输入：{sprite, error}（来自 tw reducer 的 compileErrors 条目）
 * 输出：{sprite, error, hint, opcodes, blockText}
 */
const analyzeCompileError = entry => {
    const error = String((entry && entry.error) || '');
    const sprite = String((entry && entry.sprite) || '');
    const result = {sprite, error, hint: null, opcodes: [], blockText: null};

    // 提取 opcode（tw compiler 错误常见 "opcode 'xxx'" / 'motion_move'）
    const opcodeMatches = error.matchAll(/(?:opcode\s+)?['"]([a-z0-9_]+_[a-z0-9_]+)['"]/gi);
    for (const m of opcodeMatches) {
        if (!result.opcodes.includes(m[1])) result.opcodes.push(m[1]);
    }

    // 提取积木文本（常见 "block 'xxx'"）
    const blockMatch = error.match(/block\s+['"]([^'"]+)['"]/i);
    if (blockMatch) result.blockText = blockMatch[1];

    // 常见原因提示
    if (/cannot compile/i.test(error)) {
        result.hint = 'This feature is not supported by the script compiler yet. The script will still run in the slower interpreter mode.';
    } else if (/unsupported/i.test(error)) {
        result.hint = 'An unsupported feature was found while compiling. The script will still run in interpreter mode.';
    } else if (/stack|deep|nested|recursion/i.test(error)) {
        result.hint = 'The script is too deeply nested or recursive to compile.';
    } else if (/extension/i.test(error)) {
        result.hint = 'An extension block failed to compile. Check whether the extension is loaded correctly.';
    } else if (/warp|too long|size/i.test(error)) {
        result.hint = 'The script exceeds a compiler limit (too long, too many blocks, or too deep).';
    } else if (/variable|list/i.test(error)) {
        result.hint = 'A variable or list referenced by this script could not be resolved.';
    }
    return result;
};

/** 组装可复制文本 */
const formatForCopy = entry => {
    const {sprite, error} = analyzeCompileError(entry);
    return `Sprite: ${sprite}\n${error}`;
};

export {analyzeCompileError, formatForCopy};
