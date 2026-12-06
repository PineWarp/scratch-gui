import {updateRestore} from "../../../reducers/restore-deletion";

export default async function ({addon, console}) {
    const {tab, msg} = addon;
    const vm = tab.traps.vm;

    const CONTAINER_SELECTOR = "[class*='sprite-selector_sprite-selector']";
    const ITEM_SELECTOR = "[class*='sprite-selector-item_sprite-selector-item']";
    const SCROLL_SELECTOR = "[class*='sprite-selector_scroll-wrapper']";

    let active = false;
    const ids = new Set();
    let toolbar = null;
    let countEl = null;

    /** 从卡片 DOM 读 React props 里的角色 id（不依赖 DOM 顺序）。 */
    const getIdFromCard = card => {
        const key = Object.keys(card).find(k => k.startsWith('__reactInternalInstance$') || k.startsWith('__reactFiber$'));
        if (!key) return null;
        let fiber = card[key];
        while (fiber) {
            const props = fiber.memoizedProps || fiber.pendingProps;
            if (props && typeof props.id === 'string') return props.id;
            fiber = fiber.return;
        }
        return null;
    };

    const spriteName = id => {
        const target = vm.runtime.getTargetById(id);
        return target && target.isSprite ? (target.sprite.name || '') : '';
    };

    const refreshCount = () => {
        if (!countEl) return;
        let n = 0;
        for (const id of ids) {
            if (vm.runtime.getTargetById(id)) n++;
        }
        countEl.textContent = msg('selected-count', {count: n});
    };

    const renderItems = () => {
        const root = document.querySelector(CONTAINER_SELECTOR);
        if (!root) return;
        for (const card of root.querySelectorAll(ITEM_SELECTOR)) {
            const id = getIdFromCard(card);
            if (!id) continue;
            const on = active && ids.has(id);
            card.classList.toggle('sa-multi-select', on);
            card.dataset.saMulti = on ? 'on' : '';
        }
        refreshCount();
    };

    const setActive = next => {
        active = next;
        if (!next) ids.clear();
        if (toolbar) {
            toolbar.classList.toggle('sa-multi-active', next);
            toolbar.querySelector('[data-sa-action="enter"]').style.display = next ? 'none' : '';
            toolbar.querySelector('[data-sa-action="exit"]').style.display = next ? '' : 'none';
        }
        renderItems();
    };

    const buildToolbar = () => {
        toolbar = document.createElement('div');
        toolbar.className = 'sa-multi-toolbar';

        const enter = document.createElement('button');
        enter.type = 'button';
        enter.dataset.saAction = 'enter';
        enter.textContent = msg('multi-select');
        enter.addEventListener('click', () => setActive(true));
        toolbar.appendChild(enter);

        const count = document.createElement('span');
        count.className = 'sa-multi-count';
        countEl = count;
        toolbar.appendChild(count);

        const makeBtn = (action, label, disabled) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.dataset.saAction = action;
            btn.textContent = label;
            btn.disabled = disabled;
            toolbar.appendChild(btn);
            return btn;
        };

        const selectAll = makeBtn('select-all', msg('select-all'), false);
        const clear = makeBtn('clear', msg('clear'), true);
        const show = makeBtn('show', msg('show'), true);
        const hide = makeBtn('hide', msg('hide'), true);
        const del = makeBtn('delete', msg('delete'), true);
        const exit = makeBtn('exit', msg('done'), false);
        exit.dataset.saAction = 'exit';
        exit.style.display = 'none';
        toolbar.appendChild(exit);

        toolbar.addEventListener('click', e => {
            const btn = e.target.closest('button[data-sa-action]');
            if (!btn) return;
            e.preventDefault();
            switch (btn.dataset.saAction) {
            case 'enter':
                setActive(true);
                break;
            case 'exit':
                setActive(false);
                break;
            case 'select-all':
                for (const card of document.querySelectorAll(`${CONTAINER_SELECTOR} ${ITEM_SELECTOR}`)) {
                    const id = getIdFromCard(card);
                    if (id) ids.add(id);
                }
                renderItems();
                break;
            case 'clear':
                ids.clear();
                renderItems();
                break;
            case 'show':
            case 'hide': {
                const visible = btn.dataset.saAction === 'show';
                for (const id of [...ids]) {
                    const target = vm.runtime.getTargetById(id);
                    if (target && target.isSprite && typeof target.setVisible === 'function') {
                        target.setVisible(visible);
                    }
                }
                break;
            }
            case 'delete': {
                const restores = [];
                for (const id of [...ids]) {
                    const target = vm.runtime.getTargetById(id);
                    if (!target || !target.isSprite) continue;
                    const restore = vm.deleteSprite(id);
                    if (typeof restore === 'function') restores.push(restore);
                }
                if (restores.length) {
                    tab.redux.dispatch(updateRestore({
                        restoreFun: () => Promise.all(restores.map(f => f())),
                        deletedItem: 'Sprite'
                    }));
                }
                ids.clear();
                renderItems();
                break;
            }
            }
            // 按钮状态跟随选择集
            const n = ids.size;
            selectAll.disabled = n >= liveSpriteCount();
            clear.disabled = n === 0;
            show.disabled = n === 0;
            hide.disabled = n === 0;
            del.disabled = n === 0;
        });

        return toolbar;
    };

    const liveSpriteCount = () => vm.runtime.targets.filter(t => t.isSprite()).length;

    const root = await tab.waitForElement(CONTAINER_SELECTOR);
    if (!root) return;

    // 工具栏插在角色信息栏和列表之间
    const scroll = root.querySelector(SCROLL_SELECTOR);
    if (scroll) {
        scroll.insertAdjacentElement('beforebegin', buildToolbar());
    } else {
        root.appendChild(buildToolbar());
    }

    // 多选态下点击卡片只切换选中，不切换编辑角色（capture 阶段拦掉 React 的合成事件）
    root.addEventListener('click', e => {
        if (!active) return;
        const card = e.target.closest(ITEM_SELECTOR);
        if (!card || !root.contains(card)) return;
        const id = getIdFromCard(card);
        if (!id) return;
        e.preventDefault();
        e.stopPropagation();
        if (ids.has(id)) ids.delete(id);
        else ids.add(id);
        renderItems();
        const n = ids.size;
        toolbar.querySelector('[data-sa-action="select-all"]').disabled = n >= liveSpriteCount();
        toolbar.querySelector('[data-sa-action="clear"]').disabled = n === 0;
        toolbar.querySelector('[data-sa-action="show"]').disabled = n === 0;
        toolbar.querySelector('[data-sa-action="hide"]').disabled = n === 0;
        toolbar.querySelector('[data-sa-action="delete"]').disabled = n === 0;
    }, true);

    renderItems();
    vm.on('targetsUpdate', renderItems);
}
