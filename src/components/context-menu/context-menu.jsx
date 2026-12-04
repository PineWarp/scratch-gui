import React, {useEffect, useRef} from 'react';
import PropTypes from 'prop-types';
import {ContextMenu, MenuItem} from 'react-contextmenu';
import classNames from 'classnames';

import {resolveContextMenuIcon, ICON_SIZE, ICON_STROKE} from '../../lib/context-menu-icons';
import {cancelMenuExit, playMenuExit, MENU_CLOSING_ATTR} from '../../lib/bl-menu-animation.js';
import styles from './context-menu.css';

const iconPropType = PropTypes.oneOfType([PropTypes.string, PropTypes.elementType]);

// react-contextmenu 的全局显隐事件（库内 actions.js 的常量）
const MENU_SHOW_EVENT = 'REACT_CONTEXTMENU_SHOW';
const MENU_HIDE_EVENT = 'REACT_CONTEXTMENU_HIDE';

// 库把 <nav> 挂在 ContextMenu 实例的 menu 字段上（v2.9.4 的 menuRef 回调），
// 退场动画需要直接操作这个节点。
/**
 * @param {object} instance react-contextmenu 的 ContextMenu 实例
 * @returns {Element|null} 菜单的 <nav> 节点
 */
const getMenuElement = instance => (instance ? instance.menu : null);

/**
 * 包一层 react-contextmenu：在库的隐藏事件之后补一个退场动画。
 *
 * 库隐藏菜单时只把 <nav> 设为 inline opacity:0 / pointer-events:none，并摘掉
 * react-contextmenu--visible 类；context-menu.css 原本靠这个类立即 display:none
 * （性能需要）。这里在隐藏事件里给节点打上退场标记，让 display:none 延后到
 * 动画播完，隐藏前的位置与内容因此能完整地淡出一次。
 *
 * 监听器注册在 useEffect 里，晚于库自己的 globalEventListener（模块加载时注册），
 * 所以事件到达时库的状态已经是隐藏后的值，用 visibleRef 记录「它刚才是否显示」。
 * @param {object} props 透传给 react-contextmenu 的 props（必须包含 id）
 * @returns {React.Element} 带退场动画的右键菜单
 */
const StyledContextMenu = ({id, ...props}) => {
    const menuRef = useRef(null);
    const visibleRef = useRef(false);

    useEffect(() => {
        const isThisMenu = event => {
            const detail = event && event.detail;
            return !detail || !detail.id || detail.id === id;
        };
        const handleShow = event => {
            if (!isThisMenu(event)) return;
            visibleRef.current = true;
            // 上一次退场还没播完就重新弹出：立刻恢复显示态，让入场动画重新播
            cancelMenuExit(getMenuElement(menuRef.current));
        };
        const handleHide = event => {
            if (!visibleRef.current || !isThisMenu(event)) return;
            visibleRef.current = false;
            playMenuExit(
                getMenuElement(menuRef.current),
                nav => nav.removeAttribute(MENU_CLOSING_ATTR)
            );
        };
        window.addEventListener(MENU_SHOW_EVENT, handleShow);
        window.addEventListener(MENU_HIDE_EVENT, handleHide);
        return () => {
            window.removeEventListener(MENU_SHOW_EVENT, handleShow);
            window.removeEventListener(MENU_HIDE_EVENT, handleHide);
        };
    }, [id]);

    return (
        <ContextMenu
            {...props}
            className={styles.contextMenu}
            id={id}
            ref={menuRef}
        />
    );
};

StyledContextMenu.propTypes = {
    id: PropTypes.string.isRequired
};

const MenuItemIcon = ({icon}) => {
    const Icon = resolveContextMenuIcon(icon);
    return (
        <Icon
            aria-hidden
            className={styles.menuItemIcon}
            size={ICON_SIZE}
            strokeWidth={ICON_STROKE}
        />
    );
};

MenuItemIcon.propTypes = {
    icon: iconPropType
};

// react-contextmenu 的 MenuItem 会把未知 props 透传到 DOM 上，所以 icon 必须
// 在这一层解构掉，否则 React 会报 “icon” 不是合法的 DOM 属性。
const createMenuItem = className => {
    const Component = ({icon, children, ...props}) => (
        <MenuItem
            {...props}
            attributes={{className}}
        >
            <MenuItemIcon icon={icon} />
            {children}
        </MenuItem>
    );
    Component.propTypes = {
        children: PropTypes.node,
        icon: iconPropType
    };
    return Component;
};

const StyledMenuItem = createMenuItem(styles.menuItem);

const BorderedMenuItem = createMenuItem(classNames(styles.menuItem, styles.menuItemBordered));

const DangerousMenuItem = createMenuItem(
    classNames(styles.menuItem, styles.menuItemBordered, styles.menuItemDanger)
);


export {
    BorderedMenuItem,
    DangerousMenuItem,
    StyledContextMenu as ContextMenu,
    StyledMenuItem as MenuItem
};
