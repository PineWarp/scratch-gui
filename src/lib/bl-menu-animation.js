// 右键菜单退场动画的统一 JS 入口，关键帧与选择器见 ./bl-menu-animation.css。
//
// 全站四套右键菜单的关闭方式各不相同，但退场流程统一为：
//   1) 给菜单节点打上 data-bl-menu-closing 标记，CSS 开始播退场动画；
//   2) 等 MENU_EXIT_MS 之后才真正移除节点 / 恢复 display:none。
// 动画开关跟随「设置 → 开启窗口动画」（html.no-window-animation），
// 关掉动画时所有 helper 都退化成「立刻关闭」，行为与改动前一致。

const MENU_CLOSING_ATTR = 'data-bl-menu-closing';

// 与 bl-menu-animation.css 里 bl-menu-exit 的时长（0.13s）对齐；留一点余量再收尾
const MENU_EXIT_MS = 150;

// Blockly 克隆层比动画多留一点时间，避免末帧被提前移除
const BLOCKLY_GHOST_LIFETIME_MS = MENU_EXIT_MS + 60;

const menuAnimationsEnabled = () => !(
    typeof document !== 'undefined' &&
    document.documentElement &&
    document.documentElement.classList.contains('no-window-animation')
);

/**
 * 播放菜单退场动画，动画结束后执行 finish（默认直接移除节点）。
 * 已经处于退场中的节点忽略重复调用，避免动画被打断。
 * @param {Element} element 菜单节点
 * @param {Function} [finish] 动画结束后的收尾动作
 * @returns {void}
 */
const playMenuExit = (element, finish = el => el.remove()) => {
    if (!element) return;
    if (element.getAttribute(MENU_CLOSING_ATTR) === 'true') return;
    if (!menuAnimationsEnabled()) {
        finish(element);
        return;
    }
    element.setAttribute(MENU_CLOSING_ATTR, 'true');
    element._blMenuExitTimer = setTimeout(() => {
        element._blMenuExitTimer = null;
        finish(element);
    }, MENU_EXIT_MS);
};

/**
 * 取消（或收尾）一次退场：清掉定时器与标记。
 * react-contextmenu 复用同一个 <nav>，重新弹出时必须立刻恢复显示态。
 * @param {Element} element 菜单节点
 * @returns {void}
 */
const cancelMenuExit = element => {
    if (!element) return;
    clearTimeout(element._blMenuExitTimer);
    element._blMenuExitTimer = null;
    element.removeAttribute(MENU_CLOSING_ATTR);
};

/**
 * 截取 Blockly 右键菜单当前状态，克隆到 body 下的临时层单独播退场动画。
 *
 * 不能直接延迟隐藏原节点：Blockly 的 WidgetDiv.hide 是同步清空容器的（新菜单
 * 要立刻复用同一个 DIV），旧菜单没退场完时新菜单已经渲染进同一个容器，定时
 * 清空会把新菜单一起删掉。克隆层复制原菜单节点并带上 blocklyWidgetDiv 类，
 * 让 `.blocklyWidgetDiv .goog-menu…` 那套样式（含毛玻璃覆盖）继续命中。
 * @param {object} WidgetDiv scratch-blocks 的 Blockly.WidgetDiv
 * @param {object} ContextMenu scratch-blocks 的 Blockly.ContextMenu
 * @returns {void}
 */
const snapshotBlocklyContextMenu = (WidgetDiv, ContextMenu) => {
    if (!menuAnimationsEnabled()) return;
    // 只处理右键菜单；字段编辑器、下拉等其它 widget 直接关闭
    if (WidgetDiv.owner_ !== ContextMenu) return;
    const container = WidgetDiv.DIV;
    if (!container || container.style.display === 'none') return;
    const menu = container.querySelector('.blocklyContextMenu');
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const ghost = document.createElement('div');
    ghost.className = 'blocklyWidgetDiv bl-menu-ghost';
    ghost.setAttribute(MENU_CLOSING_ATTR, 'true');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.position = 'fixed';
    ghost.style.left = `${rect.left}px`;
    ghost.style.top = `${rect.top}px`;
    ghost.style.width = `${rect.width}px`;
    // 必须显式给高度：菜单在克隆层里是 position:absolute，撑不开父层，
    // 父层高度为 auto(0) 时 .blocklyContextMenu 的 max-height:100% 会把它
    // 压成「一小节」。这里用原菜单的可见高度兜住，并同时把克隆的 max-height
    // 写成像素值，避免再依赖百分比解析。
    ghost.style.height = `${rect.height}px`;
    ghost.style.display = 'block';
    ghost.style.margin = '0';
    ghost.style.pointerEvents = 'none';
    ghost.style.direction = container.style.direction || '';
    const clone = menu.cloneNode(true);
    clone.style.maxHeight = `${rect.height}px`;
    ghost.appendChild(clone);
    document.body.appendChild(ghost);
    setTimeout(() => ghost.remove(), BLOCKLY_GHOST_LIFETIME_MS);
};

/**
 * 给 scratch-blocks 原生右键菜单补退场动画。
 * @param {object} ScratchBlocks scratch-blocks 模块的 default 导出（Blockly 对象）
 * @returns {void}
 */
const installBlocklyContextMenuExit = ScratchBlocks => {
    const WidgetDiv = ScratchBlocks && ScratchBlocks.WidgetDiv;
    const ContextMenu = ScratchBlocks && ScratchBlocks.ContextMenu;
    if (!WidgetDiv || !ContextMenu) return;
    if (typeof WidgetDiv.hide !== 'function' || WidgetDiv.mwExitAnimationInstalled) return;
    WidgetDiv.mwExitAnimationInstalled = true;

    const originalHide = WidgetDiv.hide;
    WidgetDiv.hide = function (...args) {
        // hide(true) 用于滚动 / 拖拽 / 缩放等场景，这些时候不做退场动画
        if (args[0] !== true) {
            try {
                snapshotBlocklyContextMenu(WidgetDiv, ContextMenu);
            } catch (e) {
                // 动画失败不应影响菜单关闭
            }
        }
        return originalHide.apply(this, args);
    };

    // 新 widget（多数情况是新右键菜单）即将显示时撤掉还在淡出的克隆层，
    // 避免旧菜单残影叠在新菜单上面。
    const originalShow = WidgetDiv.show;
    if (typeof originalShow === 'function') {
        WidgetDiv.show = function (...args) {
            document.querySelectorAll('.bl-menu-ghost').forEach(ghost => ghost.remove());
            return originalShow.apply(this, args);
        };
    }
};

export {
    installBlocklyContextMenuExit,
    menuAnimationsEnabled,
    cancelMenuExit,
    playMenuExit,
    MENU_CLOSING_ATTR,
    MENU_EXIT_MS
};
