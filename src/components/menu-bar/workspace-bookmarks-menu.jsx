import classNames from 'classnames';
import PropTypes from 'prop-types';
import React, {useCallback, useMemo, useRef, useState} from 'react';
import {FormattedMessage, defineMessages, intlShape} from 'react-intl';

import {
    Download,
    Pencil,
    Plus,
    Star,
    Trash2,
    Upload,
    GripVertical
} from 'lucide-react';

import ChevronDown from './ChevronDown.jsx';

const ICON_SIZE = 16;
const CARET_SIZE = 12;

import {MenuItem, MenuSection} from '../menu/menu.jsx';

const messages = defineMessages({
    bookmarkDefaultCategory: {
        id: 'tw.menuBar.bookmarkDefaultCategory',
        defaultMessage: 'General',
        description: 'Default category name for workspace bookmarks'
    }
});

import styles from './workspace-bookmarks-menu.css';

/* ── helpers ─────────────────────────────────────────────── */

const stopPropagation = e => {
    e.stopPropagation();
};

/** Format a timestamp as a short relative string. */
const formatRelativeTime = (timestamp, intl) => {
    if (!timestamp) return null;
    const diff = Date.now() - timestamp;
    const min = Math.floor(diff / 60000);
    if (min < 1) return intl ? intl.formatMessage({id: 'tw.workspaceBookmarks.timeJustNow', defaultMessage: 'Just now'}) : '刚刚';
    if (min < 60) return intl ? intl.formatMessage({id: 'tw.workspaceBookmarks.timeMinutes', defaultMessage: '{min}m ago'}, {min}) : `${min}分钟前`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return intl ? intl.formatMessage({id: 'tw.workspaceBookmarks.timeHours', defaultMessage: '{hr}h ago'}, {hr}) : `${hr}小时前`;
    const day = Math.floor(hr / 24);
    if (day < 7) return intl ? intl.formatMessage({id: 'tw.workspaceBookmarks.timeDays', defaultMessage: '{day}d ago'}, {day}) : `${day}天前`;
    try {
        return new Date(timestamp).toLocaleDateString();
    } catch {
        return null;
    }
};

/** Split text into segments, bolding the matched query portion. */
const highlightText = (text, query) => {
    if (!query || !text) return text;
    const lower = text.toLowerCase();
    const idx = lower.indexOf(query);
    if (idx < 0) return text;
    return [
        text.slice(0, idx),
        <mark key="hl" className={styles.searchHighlight}>{text.slice(idx, idx + query.length)}</mark>,
        text.slice(idx + query.length)
    ];
};

/* ── component ───────────────────────────────────────────── */

const WorkspaceBookmarksMenu = props => {
    const {
        bookmarks,
        categories,
        collapsedCategories,
        enableCategories,
        showSearch,
        targetNames,
        currentTargetId,
        onAddBookmark,
        onSwitchToBookmark,
        onEditBookmark,
        onDeleteBookmark,
        onToggleCategoryCollapsed,
        onReorderBookmark,
        onTogglePin,
        onExport,
        onImport,
        onClearAll,
        intl
    } = props;

    const [searchTerm, setSearchTerm] = useState('');
    const [editingIndex, setEditingIndex] = useState(-1);
    const [editValue, setEditValue] = useState('');
    const [dragIndex, setDragIndex] = useState(-1);
    const [dragOverIndex, setDragOverIndex] = useState(-1);
    const editInputRef = useRef(null);

    const query = searchTerm.trim().toLowerCase();

    /* ── search + filter ────────────────────────────────── */

    const filtered = useMemo(() => {
        if (!query) return bookmarks;
        return bookmarks.filter(b => {
            const name = (b.name || '').toLowerCase();
            const category = (b.category || '').toLowerCase();
            return name.includes(query) || category.includes(query);
        });
    }, [bookmarks, query]);

    /* ── group by category (pinned first inside each group) ── */

    const grouped = useMemo(() => {
        if (!enableCategories) return null;
        const byCategory = new Map();
        for (const bookmark of filtered) {
            const category = bookmark.category || intl.formatMessage(messages.bookmarkDefaultCategory);
            if (!byCategory.has(category)) byCategory.set(category, []);
            byCategory.get(category).push(bookmark);
        }
        /* sort: pinned first, then by timestamp desc within each category */
        for (const list of byCategory.values()) {
            list.sort((a, b) => {
                if (!!b.pinned !== !!a.pinned) return a.pinned ? -1 : 1;
                return (b.timestamp || 0) - (a.timestamp || 0);
            });
        }
        const sortedCategories = [...categories].sort((a, b) => a.localeCompare(b));
        return {byCategory, sortedCategories};
    }, [enableCategories, filtered, categories, intl]);

    /* ── keyboard navigation ───────────────────────────── */

    const handleKeyDown = useCallback(e => {
        if (editingIndex >= 0) return; /* let the input handle keys */
        const items = document.querySelectorAll(`.${styles.bookmarkItem}`);
        if (!items.length) return;
        let current = -1;
        items.forEach((el, i) => { if (el.classList.contains(styles.keyboardFocus)) current = i; });
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            const next = current < 0 ? 0 : Math.min(current + 1, items.length - 1);
            items.forEach(el => el.classList.remove(styles.keyboardFocus));
            items[next]?.classList.add(styles.keyboardFocus);
            items[next]?.focus();
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            const next = current <= 0 ? 0 : current - 1;
            items.forEach(el => el.classList.remove(styles.keyboardFocus));
            items[next]?.classList.add(styles.keyboardFocus);
            items[next]?.focus();
        } else if (e.key === 'Enter' && current >= 0) {
            e.preventDefault();
            const idx = Number(items[current].getAttribute('data-bm-index'));
            onSwitchToBookmark(idx);
        } else if ((e.key === 'Delete' || e.key === 'Backspace') && current >= 0) {
            e.preventDefault();
            const idx = Number(items[current].getAttribute('data-bm-index'));
            onDeleteBookmark(idx);
        } else if (e.key === 'F2' && current >= 0) {
            e.preventDefault();
            const idx = Number(items[current].getAttribute('data-bm-index'));
            startEdit(idx);
        }
    }, [editingIndex, onSwitchToBookmark, onDeleteBookmark]);

    /* ── inline edit ────────────────────────────────────── */

    const startEdit = index => {
        const bm = bookmarks[index];
        if (!bm) return;
        setEditingIndex(index);
        setEditValue(bm.name || '');
        setTimeout(() => editInputRef.current?.select(), 0);
    };

    const commitEdit = () => {
        if (editingIndex < 0) return;
        const trimmed = editValue.trim();
        if (trimmed && trimmed !== bookmarks[editingIndex]?.name) {
            onEditBookmark(editingIndex, trimmed);
        }
        setEditingIndex(-1);
        setEditValue('');
    };

    const cancelEdit = () => {
        setEditingIndex(-1);
        setEditValue('');
    };

    /* ── drag reorder ────────────────────────────────────── */

    const handleDragStart = index => e => {
        setDragIndex(index);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(index));
    };

    const handleDragOver = index => e => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (dragOverIndex !== index) setDragOverIndex(index);
    };

    const handleDrop = index => e => {
        e.preventDefault();
        e.stopPropagation();
        if (dragIndex >= 0 && dragIndex !== index && onReorderBookmark) {
            onReorderBookmark(dragIndex, index);
        }
        setDragIndex(-1);
        setDragOverIndex(-1);
    };

    const handleDragEnd = () => {
        setDragIndex(-1);
        setDragOverIndex(-1);
    };

    /* ── render a single bookmark ───────────────────────── */

    const renderBookmark = (bookmark, indexInAll) => {
        const isPinned = !!bookmark.pinned;
        const isCurrent = bookmark.state?.targetId && bookmark.state.targetId === currentTargetId;
        const relTime = formatRelativeTime(bookmark.timestamp, intl);
        const targetName = bookmark.state?.targetId ? (targetNames?.[bookmark.state.targetId] || null) : null;
        const isEditing = editingIndex === indexInAll;
        const isDragging = dragIndex === indexInAll;
        const isDragOver = dragOverIndex === indexInAll && dragIndex !== indexInAll;

        const itemClass = classNames(styles.bookmarkItem, {
            [styles.bookmarkItemPinned]: isPinned,
            [styles.bookmarkItemCurrent]: isCurrent,
            [styles.bookmarkItemDragging]: isDragging,
            [styles.bookmarkItemDragOver]: isDragOver
        });

        /* inline-edit mode */
        if (isEditing) {
            return (
                <MenuItem
                    className={itemClass}
                    key={`edit-${indexInAll}`}
                    onMouseDown={stopPropagation}
                >
                    <div className={styles.bookmarkItemContent}>
                        <div className={styles.bookmarkItemMain}>
                            <input
                                ref={editInputRef}
                                className={styles.editInput}
                                value={editValue}
                                onChange={e => setEditValue(e.target.value)}
                                onBlur={commitEdit}
                                onKeyDown={e => {
                                    e.stopPropagation();
                                    if (e.key === 'Enter') { e.preventDefault(); commitEdit(); }
                                    if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
                                }}
                                onClick={stopPropagation}
                                type="text"
                            />
                        </div>
                    </div>
                </MenuItem>
            );
        }

        return (
            <MenuItem
                className={itemClass}
                key={`${bookmark.name}-${indexInAll}-${bookmark.timestamp || 0}`}
                data-bm-index={indexInAll}
                onClick={() => onSwitchToBookmark(indexInAll)}
            >
                <div className={styles.bookmarkItemContent}>
                    {/* drag handle */}
                    <button
                        className={styles.dragHandle}
                        draggable
                        onDragStart={handleDragStart(indexInAll)}
                        onDragOver={handleDragOver(indexInAll)}
                        onDrop={handleDrop(indexInAll)}
                        onDragEnd={handleDragEnd}
                        type="button"
                        title={intl.formatMessage({
                            defaultMessage: 'Drag to reorder',
                            description: 'Drag handle tooltip',
                            id: 'tw.workspaceBookmarks.dragTooltip'
                        })}
                    >
                        <GripVertical size={14} />
                    </button>

                    <div className={styles.bookmarkItemMain}>
                        <span className={styles.bookmarkItemText} title={bookmark.name}>
                            {highlightText(bookmark.name, query)}
                            {isPinned ? <Star size={12} className={styles.pinIcon} fill="currentColor" /> : null}
                            {relTime ? (
                                <span className={styles.bookmarkMeta}>{' '}({relTime})</span>
                            ) : null}
                            {targetName ? (
                                <span className={styles.bookmarkTarget}>{targetName}</span>
                            ) : null}
                        </span>
                    </div>

                    <div className={styles.bookmarkButtons}>
                        <button
                            className={classNames(styles.bookmarkButton, styles.pinButton, {
                                [styles.pinButtonActive]: isPinned
                            })}
                            onClick={e => {
                                e.stopPropagation();
                                onTogglePin?.(indexInAll);
                            }}
                            type="button"
                            title={intl.formatMessage({
                                defaultMessage: isPinned ? 'Unpin' : 'Pin to top',
                                description: 'Pin/unpin bookmark',
                                id: isPinned ? 'tw.workspaceBookmarks.unpinTooltip' : 'tw.workspaceBookmarks.pinTooltip'
                            })}
                        >
                            <Star size={ICON_SIZE} fill={isPinned ? 'currentColor' : 'none'} />
                        </button>
                        <button
                            className={classNames(styles.bookmarkButton, styles.editBookmarkButton)}
                            onClick={e => {
                                e.stopPropagation();
                                startEdit(indexInAll);
                            }}
                            type="button"
                            title={intl.formatMessage({
                                defaultMessage: 'Rename (F2)',
                                description: 'Rename bookmark',
                                id: 'tw.workspaceBookmarks.editTooltip'
                            })}
                        >
                            <Pencil size={ICON_SIZE} />
                        </button>
                        <button
                            className={styles.bookmarkButton}
                            onClick={e => {
                                e.stopPropagation();
                                onDeleteBookmark(indexInAll);
                            }}
                            type="button"
                            title={intl.formatMessage({
                                defaultMessage: 'Delete (Del)',
                                description: 'Delete bookmark',
                                id: 'tw.workspaceBookmarks.deleteTooltip'
                            })}
                        >
                            <Trash2 size={ICON_SIZE} />
                        </button>
                    </div>
                </div>
            </MenuItem>
        );
    };

    /* ── render flat list (no categories) ────────────────── */

    const renderFlat = () => {
        if (filtered.length === 0) {
            return (
                <MenuItem className={styles.emptyItem}>
                    {query ? (
                        <FormattedMessage
                            defaultMessage="No matching bookmarks"
                            description="Empty state text in bookmarks menu"
                            id="tw.workspaceBookmarks.noMatching"
                        />
                    ) : (
                        <FormattedMessage
                            defaultMessage="No bookmarks yet"
                            description="Empty state text in bookmarks menu"
                            id="tw.workspaceBookmarks.none"
                        />
                    )}
                </MenuItem>
            );
        }
        return filtered.map(bookmark => {
            const indexInAll = bookmarks.indexOf(bookmark);
            return renderBookmark(bookmark, indexInAll);
        });
    };

    /* ── render grouped by category ──────────────────────── */

    const renderGrouped = () => {
        if (!grouped) return null;
        const {byCategory, sortedCategories} = grouped;

        const any = sortedCategories.some(cat => (byCategory.get(cat) || []).length > 0);
        if (!any) {
            return (
                <MenuItem className={styles.emptyItem}>
                    {query ? (
                        <FormattedMessage
                            defaultMessage="No matching bookmarks"
                            description="Empty state text in bookmarks menu"
                            id="tw.workspaceBookmarks.noMatching"
                        />
                    ) : (
                        <FormattedMessage
                            defaultMessage="No bookmarks yet"
                            description="Empty state text in bookmarks menu"
                            id="tw.workspaceBookmarks.none"
                        />
                    )}
                </MenuItem>
            );
        }

        return sortedCategories.flatMap(category => {
            const list = byCategory.get(category);
            if (!list || list.length === 0) return [];

            const isCollapsed = collapsedCategories.includes(category);
            const count = list.length;

            const header = (
                <MenuItem
                    className={classNames(styles.categoryHeader, {
                        [styles.categoryHeaderCollapsed]: isCollapsed
                    })}
                    key={`cat-${category}`}
                    onClick={() => onToggleCategoryCollapsed(category)}
                >
                    <div className={styles.categoryHeaderContent}>
                        <span className={styles.categoryName}>{category}</span>
                        <span className={styles.categoryCount}>{count}</span>
                        <span
                            className={classNames(styles.categoryToggle, {
                                [styles.categoryToggleCollapsed]: isCollapsed
                            })}
                        >
                            <ChevronDown size={CARET_SIZE} />
                        </span>
                    </div>
                </MenuItem>
            );

            if (isCollapsed) return [header];

            const items = list.map(bookmark => {
                const indexInAll = bookmarks.indexOf(bookmark);
                return renderBookmark(bookmark, indexInAll);
            });

            return [header, ...items];
        });
    };

    /* ── main render ─────────────────────────────────────── */

    return (
        <React.Fragment>
            {showSearch ? (
                <li
                    className={styles.searchRow}
                    onClick={stopPropagation}
                    onMouseDown={stopPropagation}
                >
                    <input
                        className={styles.searchInput}
                        onChange={e => setSearchTerm(e.target.value)}
                        onClick={stopPropagation}
                        onKeyDown={e => {
                            stopPropagation(e);
                            handleKeyDown(e);
                        }}
                        placeholder={intl.formatMessage({
                            defaultMessage: 'Search bookmarks...',
                            description: 'Placeholder for bookmarks search input',
                            id: 'tw.workspaceBookmarks.searchPlaceholder'
                        })}
                        type="text"
                        value={searchTerm}
                    />
                </li>
            ) : null}

            <MenuItem onClick={onAddBookmark}>
                <Plus size={ICON_SIZE} />
                <FormattedMessage
                    defaultMessage="Add Current Position"
                    description="Menu item in bookmarks menu"
                    id="tw.workspaceBookmarks.add"
                />
            </MenuItem>

            <MenuSection>
                <div
                    className={styles.keyboardNavArea}
                    onKeyDown={handleKeyDown}
                    tabIndex={0}
                >
                    {enableCategories ? renderGrouped() : renderFlat()}
                </div>
            </MenuSection>

            <MenuSection>
                <MenuItem onClick={onExport}>
                    <Download size={ICON_SIZE} />
                    <FormattedMessage
                        defaultMessage="Export"
                        description="Export bookmarks menu item"
                        id="tw.workspaceBookmarks.export"
                    />
                </MenuItem>
                <MenuItem onClick={onImport}>
                    <Upload size={ICON_SIZE} />
                    <FormattedMessage
                        defaultMessage="Import"
                        description="Import bookmarks menu item"
                        id="tw.workspaceBookmarks.import"
                    />
                </MenuItem>
                <MenuItem onClick={onClearAll}>
                    <Trash2 size={ICON_SIZE} />
                    <FormattedMessage
                        defaultMessage="Clear all"
                        description="Clear all bookmarks menu item"
                        id="tw.workspaceBookmarks.clearAll"
                    />
                </MenuItem>
            </MenuSection>
        </React.Fragment>
    );
};

WorkspaceBookmarksMenu.propTypes = {
    bookmarks: PropTypes.arrayOf(PropTypes.shape({
        name: PropTypes.string,
        category: PropTypes.string,
        state: PropTypes.object,
        timestamp: PropTypes.number,
        pinned: PropTypes.bool
    })).isRequired,
    categories: PropTypes.arrayOf(PropTypes.string).isRequired,
    collapsedCategories: PropTypes.arrayOf(PropTypes.string).isRequired,
    enableCategories: PropTypes.bool.isRequired,
    showSearch: PropTypes.bool.isRequired,
    targetNames: PropTypes.object,
    currentTargetId: PropTypes.string,
    intl: intlShape.isRequired,
    onAddBookmark: PropTypes.func.isRequired,
    onSwitchToBookmark: PropTypes.func.isRequired,
    onEditBookmark: PropTypes.func.isRequired,
    onDeleteBookmark: PropTypes.func.isRequired,
    onToggleCategoryCollapsed: PropTypes.func.isRequired,
    onReorderBookmark: PropTypes.func,
    onTogglePin: PropTypes.func,
    onExport: PropTypes.func.isRequired,
    onImport: PropTypes.func.isRequired,
    onClearAll: PropTypes.func.isRequired
};

export default WorkspaceBookmarksMenu;
