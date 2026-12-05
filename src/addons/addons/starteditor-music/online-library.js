const CUSTOM_KEY = 'bl.onlineMusic.indexUrl';
const INDEX_URLS = [
    'https://cdn.jsdelivr.net/gh/scratchfoundation/scratch-gui@develop/src/lib/libraries/sounds.json',
    'https://raw.githubusercontent.com/scratchfoundation/scratch-gui/develop/src/lib/libraries/sounds.json',
    'https://cdn.jsdelivr.net/gh/LLK/scratch-gui@develop/src/lib/libraries/sounds.json',
    'https://gitee.com/dot-2/scratch-gui/raw/master/src/lib/libraries/sounds.json'
];
const ASSET_HOSTS = [
    'https://cdn.assets.scratch.mit.edu/internalapi/asset/',
    'https://assets.scratch.mit.edu/'
];

const isZh = () => /^zh/i.test(document.documentElement.lang || navigator.language || '');
const L = (zh, en) => isZh() ? zh : en;
const esc = value => String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
const offline = () => navigator.onLine === false;
const assetUrls = md5 => [
    `${ASSET_HOSTS[0]}${md5}/get/`,
    `${ASSET_HOSTS[1]}${md5}`
];

const fetchAny = (url, timeout, binary) => new Promise((resolve, reject) => {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let done = false;
    const timer = window.setTimeout(() => {
        if (done) return;
        done = true;
        if (controller) controller.abort();
        reject(new Error('timeout'));
    }, timeout);
    const options = {cache: 'no-store', mode: 'cors'};
    if (controller) options.signal = controller.signal;
    fetch(url, options).then(response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return binary ? response.arrayBuffer() : response.text();
    }).then(data => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(data);
    }, error => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(error);
    });
});

const normalize = raw => {
    if (!raw || typeof raw !== 'object') return null;
    let md5 = raw.md5ext || raw.md5 || raw.file || '';
    if (typeof md5 !== 'string') return null;
    md5 = md5.replace(/^\/+/, '');
    if (!/^[0-9a-f]{16,}\.[a-z0-9]{2,5}$/i.test(md5)) return null;
    let tags = [];
    if (Array.isArray(raw.tags)) tags = raw.tags.map(String);
    else if (typeof raw.tags === 'string') tags = raw.tags.split(/[,\s]+/).filter(Boolean);
    const rate = Number(raw.rate) || 0;
    const sampleCount = Number(raw.sampleCount) || 0;
    return {
        id: md5,
        name: String(raw.name || md5.split('.')[0]),
        md5,
        tags,
        rate,
        sampleCount,
        format: String(raw.dataFormat || raw.format || md5.split('.').pop() || 'wav'),
        duration: rate > 0 && sampleCount > 0 ? `${(sampleCount / rate).toFixed(1)}s` : '—'
    };
};

export default function createOnlineLibrary ({vm, getVinyl}) {
    const state = {
        drawer: null,
        open: false,
        loading: false,
        items: null,
        source: '',
        tried: [],
        audio: null,
        playing: null,
        query: '',
        tag: '',
        button: null,
        vinylButton: null,
        net: null,
        observer: null,
        loadGeneration: 0,
        importing: new Set()
    };
    let disposed = false;

    const toast = message => {
        const old = document.getElementById('bom-toast');
        if (old) old.remove();
        const element = document.createElement('div');
        element.id = 'bom-toast';
        element.className = 'bom-toast';
        element.textContent = message;
        document.body.appendChild(element);
        setTimeout(() => element.classList.add('out'), 2200);
        setTimeout(() => element.remove(), 2600);
    };

    const readCustom = () => {
        try {
            return localStorage.getItem(CUSTOM_KEY) || '';
        } catch (error) {
            return '';
        }
    };
    const writeCustom = value => {
        try {
            localStorage.setItem(CUSTOM_KEY, value);
        } catch (error) {
            // Storage can be unavailable in private browsing; the current session still works.
        }
    };
    const getItem = id => state.items && state.items.find(item => item.id === id);
    const body = () => state.drawer && state.drawer.querySelector('[data-bom="body"]');
    const setTools = visible => {
        if (!state.drawer) return;
        state.drawer.querySelector('[data-bom="tools"]').style.display = visible ? 'flex' : 'none';
        state.drawer.querySelector('[data-bom="tags"]').style.display = visible ? 'flex' : 'none';
    };
    const setSource = text => {
        const line = state.drawer && state.drawer.querySelector('[data-bom="src"]');
        if (line) line.textContent = text;
    };

    const stopPreview = () => {
        // Invalidate pending play() promises before pausing. Otherwise an old
        // rejection can select another URL and restart an already closed preview.
        const audio = state.audio;
        state.audio = null;
        state.playing = null;
        if (audio) {
            audio.pause();
            audio.removeAttribute('src');
        }
        if (state.drawer) {
            const old = state.drawer.querySelector('.bom-act.previewing');
            if (old) {
                old.classList.remove('previewing');
                old.textContent = L('试听', 'Play');
            }
        }
    };

    const close = () => {
        state.open = false;
        if (state.drawer) state.drawer.classList.remove('on');
        stopPreview();
    };

    const updateStatus = () => {
        if (state.button) {
            const dot = state.button.querySelector('.bom-dot');
            if (dot) dot.className = `bom-dot ${offline() ? 'off' : (state.loading ? 'busy' : 'on')}`;
            const text = state.button.querySelector('.bom-txt');
            if (text) text.textContent = `☁ ${offline() ? L('请联网', 'Offline') : L('在线素材库', 'Library')}`;
        }
        if (state.net) {
            state.net.textContent = L('请联网', 'Please connect to the internet');
            state.net.classList.toggle('show', offline());
        }
    };

    const renderOffline = () => {
        setTools(false);
        const target = body();
        if (!target) return;
        target.innerHTML = `<div class="bom-offline">` +
            `<div class="bom-cloud">☁</div>` +
            `<div class="bom-big">${esc(L('请联网', 'Please connect to the internet'))}</div>` +
            `<div class="bom-sub">${esc(L('在线音乐素材库需要网络连接才能加载素材', 'The online sound library needs an internet connection'))}</div>` +
            `<button type="button" class="bom-retry" data-bom="retry">${esc(L('重试', 'Retry'))}</button>` +
            `<div class="bom-custom"><input type="url" value="${esc(readCustom())}" placeholder="${esc(L('自定义索引地址（可选）', 'Custom index URL (optional)'))}">` +
            `<button type="button" class="bom-mini" data-bom="custom">${esc(L('使用此源', 'Use'))}</button></div></div>`;
        setSource(offline() ? L('当前处于离线状态', 'You are offline') :
            L('在线素材库暂不可用，可重试或换用自定义索引', 'The online library is unavailable. Retry or use a custom index.'));
        updateStatus();
    };

    const renderList = () => {
        setTools(true);
        const target = body();
        if (!target || !state.items) return;
        const counts = Object.create(null);
        for (const item of state.items) {
            for (const tag of item.tags.slice(0, 3)) {
                const key = tag.toLowerCase();
                if (key) counts[key] = (counts[key] || 0) + 1;
            }
        }
        const keys = Object.keys(counts).sort((a, b) => counts[b] - counts[a]).slice(0, 10);
        const tags = state.drawer.querySelector('[data-bom="tags"]');
        tags.innerHTML = `<button type="button" class="bom-chip${state.tag ? '' : ' on'}" data-bom="chip" data-tag="">${esc(L('全部', 'All'))}</button>` +
            keys.map(key => `<button type="button" class="bom-chip${state.tag === key ? ' on' : ''}" data-bom="chip" data-tag="${esc(key)}">${esc(key)}</button>`).join('');
        const query = state.query.toLowerCase();
        const filtered = state.items.filter(item =>
            (!state.tag || item.tags.join(' ').toLowerCase().includes(state.tag)) &&
            (!query || `${item.name} ${item.tags.join(' ')}`.toLowerCase().includes(query))
        );
        if (!filtered.length) {
            target.innerHTML = `<div class="bom-empty">${esc(L('没有匹配的素材', 'No matching sounds'))}</div>`;
        } else {
            target.innerHTML = `<div class="bom-list">${filtered.map(item => `<div class="bom-item">` +
                `<div class="bom-ico">♪</div><div class="bom-meta">` +
                `<div class="bom-name" title="${esc(item.name)}">${esc(item.name)}</div>` +
                `<div class="bom-info">${esc(item.duration)} · ${esc(item.tags.slice(0, 3).join(' / ') || item.format)}</div></div>` +
                `<button type="button" class="bom-act${state.playing === item.id ? ' previewing' : ''}" data-bom="preview" data-id="${esc(item.id)}">${esc(state.playing === item.id ? L('停止', 'Stop') : L('试听', 'Play'))}</button>` +
                `<button type="button" class="bom-act pri" data-bom="import" data-id="${esc(item.id)}"${state.importing.has(item.id) ? ' disabled' : ''}>${esc(state.importing.has(item.id) ? '…' : L('导入', 'Import'))}</button>` +
                `</div>`).join('')}</div>`;
        }
        setSource(`${L('在线素材 ', 'Online sounds: ')}${filtered.length} / ${state.items.length}` +
            (state.source ? ` · ${state.source.replace(/^https?:\/\//, '').slice(0, 46)}` : ''));
        updateStatus();
    };

    const loadIndex = async force => {
        if (state.loading || disposed) return;
        if (!force && state.items && state.items.length) {
            renderList();
            return;
        }
        if (offline()) {
            renderOffline();
            return;
        }
        state.loading = true;
        const generation = ++state.loadGeneration;
        state.tried = [];
        setTools(false);
        const target = body();
        if (target) target.innerHTML = `<div class="bom-loading"><span class="bom-spin"></span>${esc(L('正在连接在线素材库…', 'Connecting to the online library…'))}</div>`;
        updateStatus();
        const urls = INDEX_URLS.slice();
        const custom = readCustom();
        if (custom) urls.unshift(custom);
        for (const url of urls) {
            if (disposed || generation !== state.loadGeneration) return;
            state.tried.push(url);
            setSource(`${L('正在尝试：', 'Trying: ')}${url.replace(/^https?:\/\//, '').slice(0, 60)}`);
            try {
                const text = await fetchAny(url, 7000, false);
                if (disposed || generation !== state.loadGeneration || offline()) return;
                const raw = JSON.parse(text);
                if (!Array.isArray(raw)) throw new Error('Sound index is not an array');
                const items = raw.map(normalize).filter(Boolean);
                if (!items.length) throw new Error('Sound index is empty');
                state.items = items;
                state.source = url;
                state.loading = false;
                if (state.open) renderList();
                else updateStatus();
                return;
            } catch (error) {
                if (disposed || generation !== state.loadGeneration) return;
                // Try the next mirror. Network and CORS failures are expected on some hosts.
            }
        }
        if (generation !== state.loadGeneration) return;
        state.loading = false;
        if (state.open) renderOffline();
    };

    const open = () => {
        buildDrawer();
        state.open = true;
        state.drawer.classList.add('on');
        if (offline()) renderOffline();
        else if (state.items && state.items.length) renderList();
        else loadIndex(false);
    };

    const preview = (item, button) => {
        if (!item) return;
        if (offline()) {
            toast(L('请联网', 'Please connect to the internet'));
            return;
        }
        if (state.playing === item.id) {
            stopPreview();
            return;
        }
        stopPreview();
        const audio = new Audio();
        const urls = assetUrls(item.md5);
        let index = 0;
        const tryPlay = () => {
            if (disposed || state.audio !== audio || state.playing !== item.id) return;
            if (index >= urls.length) {
                toast(L('试听失败，请检查网络', 'Preview failed. Check your connection.'));
                stopPreview();
                return;
            }
            audio.src = urls[index++];
            const promise = audio.play();
            if (promise && promise.catch) promise.catch(tryPlay);
        };
        state.audio = audio;
        state.playing = item.id;
        button.classList.add('previewing');
        button.textContent = L('停止', 'Stop');
        audio.addEventListener('ended', () => {
            if (state.audio === audio) stopPreview();
        });
        tryPlay();
    };

    const importItem = async (item, button) => {
        if (!item || !vm || !vm.editingTarget || state.importing.has(item.id)) return;
        if (offline()) {
            toast(L('请联网', 'Please connect to the internet'));
            return;
        }
        button.disabled = true;
        state.importing.add(item.id);
        const oldText = button.textContent;
        button.textContent = '…';
        try {
            // This is the same native path used by SoundTab.handleSurpriseSound.
            // It creates an ordinary Scratch sound asset; no project-format changes.
            await vm.addSound({
                format: item.format,
                md5: item.md5,
                rate: item.rate,
                sampleCount: item.sampleCount,
                name: item.name
            });
            vm.emitTargetsUpdate();
            toast(`${L('已导入：', 'Imported: ')}${item.name}`);
        } catch (error) {
            toast(L('导入失败，请检查网络后重试', 'Import failed. Check your connection and retry.'));
        } finally {
            state.importing.delete(item.id);
            button.disabled = false;
            button.textContent = oldText;
            if (state.open && !button.isConnected) renderList();
        }
    };

    function buildDrawer () {
        if (state.drawer) return state.drawer;
        const drawer = document.createElement('div');
        drawer.className = 'bom-drawer';
        drawer.setAttribute('data-bom-drawer', '1');
        drawer.innerHTML = `<div class="bom-head"><div class="bom-title">☁ ${esc(L('在线音乐素材库', 'Online Sound Library'))}</div>` +
            `<button type="button" class="bom-x" data-bom="close" title="${esc(L('关闭', 'Close'))}">×</button></div>` +
            `<div class="bom-tools" data-bom="tools" style="display:none"><input type="search" class="bom-search" data-bom="search" placeholder="${esc(L('搜索素材…', 'Search sounds…'))}">` +
            `<button type="button" class="bom-mini" data-bom="refresh">${esc(L('刷新', 'Refresh'))}</button></div>` +
            `<div class="bom-tags" data-bom="tags" style="display:none"></div><div class="bom-body" data-bom="body"></div><div class="bom-src" data-bom="src"></div>`;
        document.body.appendChild(drawer);
        state.drawer = drawer;
        drawer.addEventListener('click', event => {
            const button = event.target.closest && event.target.closest('[data-bom]');
            if (!button) return;
            const action = button.getAttribute('data-bom');
            if (action === 'close') close();
            else if (action === 'refresh' || action === 'retry') loadIndex(true);
            else if (action === 'custom') {
                const input = drawer.querySelector('.bom-custom input');
                const value = input ? input.value.trim() : '';
                if (value) {
                    writeCustom(value);
                    loadIndex(true);
                } else toast(L('请填写索引地址', 'Enter an index URL'));
            } else if (action === 'chip') {
                state.tag = button.getAttribute('data-tag') || '';
                renderList();
            } else if (action === 'preview') preview(getItem(button.getAttribute('data-id')), button);
            else if (action === 'import') importItem(getItem(button.getAttribute('data-id')), button);
        });
        drawer.addEventListener('input', event => {
            if (event.target.getAttribute('data-bom') === 'search') {
                state.query = event.target.value;
                renderList();
            }
        });
        return drawer;
    }

    const makeButton = (className, html, title, handler) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = className;
        button.innerHTML = html;
        button.title = title;
        button.setAttribute('aria-label', title);
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            handler();
        });
        return button;
    };

    const ensureButton = () => {
        if (disposed) return;
        // React normally leaves our buttons alone. Avoid querying the whole GUI on
        // every Blockly DOM mutation; only look for a new host after React removes one.
        if (state.button && state.button.isConnected && state.vinylButton && state.vinylButton.isConnected) return;
        const wrapper = document.querySelector('[class*="selector_sound-wrapper"]');
        const bar = wrapper && wrapper.querySelector('[class*="selector_new-buttons"]');
        if (!bar) return;
        if (!state.button) {
            state.button = makeButton('bom-open', '<span class="bom-dot on"></span><span class="bom-txt"></span>',
                L('打开在线音乐素材库', 'Open online sound library'), open);
            state.button.setAttribute('data-bom-open', '1');
        }
        if (!state.vinylButton) {
            state.vinylButton = makeButton('bom-open bom-vinyl-open', '<span class="bom-vinyl-icon">◉</span><span>' +
                esc(L('八音盒', 'Vinyl Player')) + '</span>', L('打开八音盒', 'Open Vinyl Player'), () => getVinyl().toggle());
        }
        if (state.button.parentNode !== bar) bar.appendChild(state.button);
        if (state.vinylButton.parentNode !== bar) bar.appendChild(state.vinylButton);
        if (!state.net) {
            state.net = document.createElement('span');
            state.net.className = 'bom-net';
        }
        if (state.net.parentNode !== wrapper) wrapper.appendChild(state.net);
        updateStatus();
    };

    const onOnline = () => {
        updateStatus();
        if (state.open) loadIndex(true);
    };
    const onOffline = () => {
        state.loadGeneration++;
        updateStatus();
        if (state.open) {
            state.loading = false;
            renderOffline();
        }
    };
    const onKeyDown = event => {
        if (event.key === 'Escape' && state.open) close();
    };
    const onDocumentClick = event => {
        if (!state.open || !state.drawer || state.drawer.contains(event.target)) return;
        if (event.target.closest && event.target.closest('[data-bom-open]')) return;
        close();
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('click', onDocumentClick, true);
    state.observer = new MutationObserver(ensureButton);
    state.observer.observe(document.body, {childList: true, subtree: true});
    ensureButton();

    return {
        open,
        close,
        ensureButton,
        dispose: () => {
            disposed = true;
            state.loadGeneration++;
            close();
            if (state.observer) state.observer.disconnect();
            window.removeEventListener('online', onOnline);
            window.removeEventListener('offline', onOffline);
            document.removeEventListener('keydown', onKeyDown, true);
            document.removeEventListener('click', onDocumentClick, true);
            if (state.drawer) state.drawer.remove();
            if (state.button) state.button.remove();
            if (state.vinylButton) state.vinylButton.remove();
            if (state.net) state.net.remove();
        }
    };
}

export {assetUrls, fetchAny, L, esc};
