import {assetUrls, fetchAny, L, esc} from './online-library.js';

const STORE = 'bl:vinyl';
const TRACK_STORE = 'bl:vinyl-tracks';
const DB_NAME = 'bl:vinyl-media';
const DB_STORE = 'files';
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const formatTime = value => {
    if (!isFinite(value) || value < 0) value = 0;
    const minutes = Math.floor(value / 60);
    const seconds = Math.floor(value % 60);
    return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
};

let databasePromise = null;
const openDatabase = () => {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
        if (!window.indexedDB) {
            reject(new Error('IndexedDB unavailable'));
            return;
        }
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
            if (!request.result.objectStoreNames.contains(DB_STORE)) {
                request.result.createObjectStore(DB_STORE, {keyPath: 'id'});
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('IndexedDB blocked'));
    });
    databasePromise.catch(() => {
        databasePromise = null;
    });
    return databasePromise;
};
const dbRun = (mode, operation) => openDatabase().then(db => new Promise((resolve, reject) => {
    const transaction = db.transaction(DB_STORE, mode);
    let request;
    try {
        request = operation(transaction.objectStore(DB_STORE));
    } catch (error) {
        reject(error);
        return;
    }
    request.onsuccess = () => {
        // A readwrite transaction is not durable until oncomplete. Waiting here
        // prevents metadata from claiming a track was saved after an abort.
        if (mode === 'readwrite') transaction.oncomplete = () => resolve(request.result);
        else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Transaction aborted'));
}));

export default function createVinylPlayer () {
    let cfg = {volume: 70, reverb: 25, mode: 'loop', spectrum: true, current: -1};
    try {
        const saved = JSON.parse(localStorage.getItem(STORE) || '{}');
        if (typeof saved.volume === 'number') cfg.volume = clamp(saved.volume, 0, 100);
        if (typeof saved.reverb === 'number') cfg.reverb = clamp(saved.reverb, 0, 100);
        if (['order', 'loop', 'shuffle'].includes(saved.mode)) cfg.mode = saved.mode;
        if (typeof saved.spectrum === 'boolean') cfg.spectrum = saved.spectrum;
        if (typeof saved.current === 'number') cfg.current = saved.current;
    } catch (error) {
        // Defaults are sufficient when storage is unavailable or malformed.
    }

    let tracks = [];
    let current = -1;
    let win = null;
    let listEl = null;
    let titleEl = null;
    let timeEl = null;
    let fillEl = null;
    let canvas = null;
    let canvasCtx = null;
    let audio = null;
    let context = null;
    let master = null;
    let dry = null;
    let wet = null;
    let convolver = null;
    let analyser = null;
    let frequencyData = null;
    let animationFrame = 0;
    let idleFrames = 0;
    let disposed = false;
    let statusText = '';
    let restoring = false;
    let restoreError = false;
    let resizeObserver = null;

    const destroyAudio = () => {
        stopViz();
        if (audio) {
            audio.pause();
            audio.removeAttribute('src');
            audio.load();
        }
        if (context) {
            try { context.close(); } catch (error) { /* already closed */ }
        }
        audio = null;
        context = null;
        master = dry = wet = convolver = analyser = frequencyData = null;
    };

    const saveCfg = () => {
        cfg.current = current;
        try {
            localStorage.setItem(STORE, JSON.stringify(cfg));
        } catch (error) {
            // Playback does not depend on persistence.
        }
    };
    const saveMeta = () => {
        try {
            const metadata = tracks.filter(track => track.saved).map(track => ({
                id: track.id,
                name: track.name,
                size: track.size,
                type: track.type
            }));
            localStorage.setItem(TRACK_STORE, JSON.stringify(metadata));
        } catch (error) {
            // IndexedDB may still contain the audio; a full quota should not break playback.
        }
    };
    const newId = () => `vt${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const setStatus = text => {
        statusText = text;
        if (win) win.querySelector('.vy-save-state').textContent = text;
    };
    const refreshStatus = () => {
        const saved = tracks.filter(track => track.saved).length;
        const pending = tracks.filter(track => track.pending).length;
        if (pending) setStatus(L(`正在保存 ${pending} 首…`, `Saving ${pending} track(s)…`));
        else if (!tracks.length) setStatus(L('导入的音乐会保存在此浏览器中', 'Imported music is saved in this browser'));
        else if (saved === tracks.length) setStatus(L(`已保存 ${saved} 首，重开仍在`, `${saved} track(s) saved locally`));
        else setStatus(L(`${tracks.length - saved} 首仅本次有效`, `${tracks.length - saved} track(s) are session-only`));
    };

    const persist = track => {
        track.pending = true;
        dbRun('readwrite', store => store.put({
            id: track.id,
            name: track.name,
            type: track.type,
            size: track.size,
            blob: track.blob
        })).then(() => {
            const live = tracks.find(item => item.id === track.id);
            if (!live || disposed) return;
            live.pending = false;
            live.saved = true;
            saveMeta();
            refreshStatus();
        }).catch(() => {
            const live = tracks.find(item => item.id === track.id);
            if (!live) return;
            live.pending = false;
            live.saved = false;
            refreshStatus();
        });
    };

    const restoreTracks = async () => {
        if (restoring) return;
        restoring = true;
        setStatus(L('正在恢复已保存的音乐…', 'Restoring saved music…'));
        try {
            const metadata = JSON.parse(localStorage.getItem(TRACK_STORE) || '[]');
            if (!Array.isArray(metadata)) throw new Error('Invalid track metadata');
            const restored = [];
            const currentId = tracks[current] && tracks[current].id;
            for (const item of metadata) {
                if (!item || !item.id) continue;
                try {
                    const record = await dbRun('readonly', store => store.get(item.id));
                    if (record && record.blob && !disposed) {
                        restored.push({
                            id: item.id,
                            name: item.name || record.name || 'track',
                            size: item.size || record.size || record.blob.size,
                            type: item.type || record.type || record.blob.type,
                            blob: record.blob,
                            url: URL.createObjectURL(record.blob),
                            saved: true,
                            pending: false
                        });
                    }
                } catch (error) {
                    // Keep other tracks usable if one record cannot be read.
                }
            }
            if (disposed) {
                restored.forEach(track => URL.revokeObjectURL(track.url));
                return;
            }
            tracks = restored.concat(tracks);
            const previousCurrent = tracks.findIndex(track => track.id === currentId);
            current = previousCurrent >= 0
                ? previousCurrent
                : (tracks.length ? clamp(cfg.current, 0, tracks.length - 1) : -1);
            saveMeta();
            render();
        } catch (error) {
            restoreError = true;
            setStatus(L('暂时无法恢复音乐；新导入的曲目仍可使用', 'Saved music could not be restored; new imports still work'));
        } finally {
            restoring = false;
            if (restoreError) setStatus(L('暂时无法恢复音乐；新导入的曲目仍可使用', 'Saved music could not be restored; new imports still work'));
            else refreshStatus();
        }
    };

    const makeImpulse = (seconds, decay) => {
        const length = Math.max(1, Math.floor(context.sampleRate * seconds));
        const impulse = context.createBuffer(2, length, context.sampleRate);
        for (let channel = 0; channel < 2; channel++) {
            const data = impulse.getChannelData(channel);
            for (let i = 0; i < length; i++) {
                data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
            }
        }
        return impulse;
    };
    const applyAudioSettings = () => {
        if (master) master.gain.value = cfg.volume / 100;
        if (dry && wet) {
            const amount = cfg.reverb / 100;
            dry.gain.value = 1 - amount * 0.55;
            wet.gain.value = amount * 0.85;
        }
    };
    const ensureAudio = () => {
        if (audio) return true;
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return false;
        try {
            context = new AudioContext();
            audio = document.createElement('audio');
            audio.preload = 'auto';
            master = context.createGain();
            dry = context.createGain();
            wet = context.createGain();
            convolver = context.createConvolver();
            convolver.buffer = makeImpulse(2.4, 2.8);
            convolver.normalize = true;
            analyser = context.createAnalyser();
            analyser.fftSize = 256;
            analyser.smoothingTimeConstant = 0.72;
            frequencyData = new Uint8Array(analyser.frequencyBinCount);
            const source = context.createMediaElementSource(audio);
            source.connect(dry);
            source.connect(convolver);
            convolver.connect(wet);
            dry.connect(master);
            wet.connect(master);
            master.connect(context.destination);
            master.connect(analyser);
            applyAudioSettings();
            audio.addEventListener('play', () => setPlaying(true));
            audio.addEventListener('pause', () => setPlaying(false));
            audio.addEventListener('ended', onEnded);
            audio.addEventListener('timeupdate', syncProgress);
            audio.addEventListener('loadedmetadata', syncProgress);
            audio.addEventListener('error', () => setPlaying(false));
            return true;
        } catch (error) {
            destroyAudio();
            return false;
        }
    };

    const isPlaying = () => !!(audio && !audio.paused);
    function setPlaying (playing) {
        if (win) {
            win.classList.toggle('is-playing', playing);
            win.querySelector('.vy-play-i').innerHTML = playing ?
                '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>' :
                '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
        }
        if (playing) startViz();
        renderList();
    }

    const playAt = index => {
        if (!tracks.length || !ensureAudio()) return;
        current = clamp(index, 0, tracks.length - 1);
        if (context.state === 'suspended') context.resume();
        audio.src = tracks[current].url;
        audio.currentTime = 0;
        const promise = audio.play();
        if (promise && promise.catch) promise.catch(() => setPlaying(false));
        saveCfg();
        render();
    };
    const togglePlay = () => {
        if (!tracks.length) {
            pickFiles();
            return;
        }
        if (!ensureAudio()) return;
        if (context.state === 'suspended') context.resume();
        if (audio.paused) {
            if (!audio.src || !tracks[current] || audio.src !== tracks[current].url) {
                playAt(current < 0 ? 0 : current);
            } else {
                const promise = audio.play();
                if (promise && promise.catch) promise.catch(() => {});
            }
        } else audio.pause();
    };
    const step = direction => {
        if (tracks.length) playAt((current + direction + tracks.length) % tracks.length);
    };
    function onEnded () {
        if (cfg.mode === 'shuffle') {
            let next = current;
            if (tracks.length > 1) {
                while (next === current) next = Math.floor(Math.random() * tracks.length);
            }
            playAt(next);
        } else if (cfg.mode === 'loop') playAt(current);
        else if (current < tracks.length - 1) step(1);
        else setPlaying(false);
    }

    const addBlob = (blob, name, autoplay) => {
        if (disposed || !blob || !blob.size) return null;
        const track = {
            id: newId(),
            name: name || `track-${tracks.length + 1}`,
            url: URL.createObjectURL(blob),
            blob,
            size: blob.size,
            type: blob.type || '',
            saved: false,
            pending: true
        };
        tracks.push(track);
        persist(track);
        if (current < 0) current = 0;
        saveCfg();
        render();
        if (autoplay) playAt(tracks.length - 1);
        return track;
    };
    const pickFiles = () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'audio/*';
        input.multiple = true;
        input.style.display = 'none';
        input.addEventListener('change', () => {
            let firstNew = -1;
            for (const file of Array.from(input.files || [])) {
                const track = addBlob(file, file.name, false);
                if (track && firstNew < 0) firstNew = tracks.indexOf(track);
            }
            if (firstNew >= 0) playAt(firstNew);
            input.remove();
        });
        input.addEventListener('cancel', () => input.remove());
        document.body.appendChild(input);
        input.click();
    };
    const addRemote = async item => {
        let lastError = null;
        for (const url of assetUrls(item.md5)) {
            try {
                const buffer = await fetchAny(url, 14000, true);
                const extension = item.md5.split('.').pop().toLowerCase();
                const types = {mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4'};
                const track = addBlob(new Blob([buffer], {type: types[extension] || 'audio/*'}), item.name, true);
                if (track) return track;
            } catch (error) {
                lastError = error;
            }
        }
        throw lastError || new Error('Audio download failed');
    };

    const removeAt = index => {
        const track = tracks[index];
        if (!track) return;
        const wasCurrent = index === current;
        const wasPlaying = isPlaying();
        tracks.splice(index, 1);
        URL.revokeObjectURL(track.url);
        dbRun('readwrite', store => store.delete(track.id)).catch(() => {});
        if (!tracks.length) {
            current = -1;
            if (audio) {
                audio.pause();
                audio.removeAttribute('src');
            }
        } else {
            if (index < current) current--;
            if (wasCurrent) {
                current = clamp(index, 0, tracks.length - 1);
                if (audio) {
                    audio.pause();
                    audio.removeAttribute('src');
                }
                if (wasPlaying) playAt(current);
            }
        }
        saveMeta();
        saveCfg();
        render();
    };

    function syncProgress () {
        if (!win || !audio) return;
        const duration = isFinite(audio.duration) ? audio.duration : 0;
        fillEl.style.width = `${duration ? clamp(audio.currentTime / duration * 100, 0, 100) : 0}%`;
        timeEl.textContent = `${formatTime(audio.currentTime)} / ${formatTime(duration)}`;
    }
    const stopViz = () => {
        if (animationFrame) cancelAnimationFrame(animationFrame);
        animationFrame = 0;
    };
    const drawViz = () => {
        if (!canvasCtx || !canvas) return;
        const width = canvas.clientWidth || 400;
        const height = canvas.clientHeight || 64;
        canvasCtx.clearRect(0, 0, width, height);
        const count = 56;
        const gap = 2;
        const barWidth = (width - gap * (count - 1)) / count;
        const gradient = canvasCtx.createLinearGradient(0, height, 0, 0);
        gradient.addColorStop(0, 'rgba(120, 200, 210, 0.55)');
        gradient.addColorStop(0.55, 'rgba(150, 130, 230, 0.85)');
        gradient.addColorStop(1, 'rgba(255, 150, 190, 0.95)');
        if (analyser && isPlaying()) analyser.getByteFrequencyData(frequencyData);
        else frequencyData && frequencyData.fill(0);
        canvasCtx.fillStyle = gradient;
        let average = 0;
        for (let i = 0; i < count; i++) {
            let value = 0;
            if (frequencyData) {
                const index = Math.min(frequencyData.length - 1,
                    Math.floor(Math.pow(i / count, 1.6) * frequencyData.length * 0.72));
                value = frequencyData[index] / 255;
            }
            average += value;
            canvasCtx.fillRect(i * (barWidth + gap), height - Math.max(3, value * height * 0.92),
                Math.max(1, barWidth), Math.max(3, value * height * 0.92));
        }
        average /= count;
        canvasCtx.fillStyle = `rgba(255,255,255,${0.1 + average * 0.55})`;
        canvasCtx.fillRect(0, height - 1.5, width, 1.5);
    };
    function startViz () {
        if (animationFrame || disposed) return;
        idleFrames = 0;
        const loop = () => {
            animationFrame = requestAnimationFrame(loop);
            drawViz();
            if (isPlaying()) idleFrames = 0;
            else if (++idleFrames > 40) stopViz();
        };
        animationFrame = requestAnimationFrame(loop);
    }
    const sizeViz = () => {
        if (!canvas || !canvasCtx) return;
        const ratio = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.max(1, Math.round((canvas.clientWidth || 400) * ratio));
        canvas.height = Math.max(1, Math.round((canvas.clientHeight || 64) * ratio));
        canvasCtx.setTransform(ratio, 0, 0, ratio, 0, 0);
    };

    const discSVG = () => '<svg viewBox="0 0 120 120" class="vy-disc-svg" aria-hidden="true">' +
        '<defs><radialGradient id="vyDisc" cx="40%" cy="34%" r="72%"><stop offset="0%" stop-color="#4a5060"/>' +
        '<stop offset="60%" stop-color="#22262f"/><stop offset="100%" stop-color="#101318"/></radialGradient></defs>' +
        '<circle cx="60" cy="60" r="57" fill="url(#vyDisc)"/>' +
        [52, 47, 41, 34, 28].map(radius => `<circle cx="60" cy="60" r="${radius}" fill="none" stroke="rgba(255,255,255,.05)"/>`).join('') +
        '<path d="M60 60 L60 8 A52 52 0 0 1 96 20 Z" fill="rgba(255,255,255,.12)"/>' +
        '<path d="M28 84 Q52 74 78 88" fill="none" stroke="rgba(255,255,255,.1)"/>' +
        '<circle cx="60" cy="60" r="21" fill="#c94f7c"/><text x="60" y="47" text-anchor="middle" font-size="11" font-weight="700" fill="#fff">STAR</text>' +
        '<circle cx="60" cy="60" r="4.2" fill="#0b0c10"/></svg>';

    function renderList () {
        if (!listEl) return;
        if (!tracks.length) {
            listEl.innerHTML = `<div class="vy-empty">${esc(L('点下面的「导入音乐」添加音频文件', 'Use “Import music” below to add audio files'))}</div>`;
        } else {
            listEl.innerHTML = tracks.map((track, index) => `<div class="vy-item${index === current ? ' is-on' : ''}" data-i="${index}">` +
                `<span class="vy-item-n">${index + 1}</span><span class="vy-item-t">${esc(track.name)}</span>` +
                (index === current && isPlaying() ? '<span class="vy-eq"><i></i><i></i><i></i></span>' : '') +
                `<button type="button" class="vy-del" data-i="${index}" title="${esc(L('删除', 'Remove'))}" aria-label="${esc(L('删除', 'Remove'))} ${esc(track.name)}">×</button></div>`).join('');
        }
        if (titleEl) {
            titleEl.textContent = tracks[current] ? tracks[current].name : L('还没有音乐', 'No music yet');
            titleEl.classList.toggle('is-empty', !tracks[current]);
        }
        if (win) {
            for (const button of win.querySelectorAll('.vy-mode')) {
                button.classList.toggle('is-on', button.dataset.mode === cfg.mode);
            }
        }
        if (!restoring && statusText.indexOf(L('正在保存', 'Saving')) !== 0) refreshStatus();
    }
    function render () {
        renderList();
        syncProgress();
    }

    const close = () => {
        if (!win) return;
        stopViz();
        win.style.display = 'none';
    };
    const open = () => {
        buildWindow();
        win.style.display = 'flex';
        sizeViz();
        startViz();
        render();
    };
    const toggle = () => {
        if (win && win.style.display !== 'none') close();
        else open();
    };

    function enableDragging () {
        const header = win.querySelector('.vy-header');
        header.addEventListener('pointerdown', event => {
            if (event.target.closest('button') || win.classList.contains('is-max')) return;
            const rect = win.getBoundingClientRect();
            const offsetX = event.clientX - rect.left;
            const offsetY = event.clientY - rect.top;
            win.style.right = 'auto';
            win.style.bottom = 'auto';
            const move = moveEvent => {
                win.style.left = `${clamp(moveEvent.clientX - offsetX, 0, window.innerWidth - 60)}px`;
                win.style.top = `${clamp(moveEvent.clientY - offsetY, 0, window.innerHeight - 40)}px`;
            };
            const stop = () => {
                window.removeEventListener('pointermove', move, true);
                window.removeEventListener('pointerup', stop, true);
                window.removeEventListener('pointercancel', stop, true);
            };
            window.addEventListener('pointermove', move, true);
            window.addEventListener('pointerup', stop, true);
            window.addEventListener('pointercancel', stop, true);
            event.preventDefault();
        });
    };

    function buildWindow () {
        if (win) return;
        win = document.createElement('section');
        win.className = 'vy-win';
        win.setAttribute('aria-label', L('八音盒', 'Vinyl Player'));
        win.style.display = 'none';
        win.innerHTML = `<div class="vy-header"><span class="vy-header-title">${esc(L('八音盒', 'Vinyl Player'))}</span>` +
            `<div class="vy-window-controls"><button type="button" class="vy-window-btn vy-min" title="${esc(L('最小化', 'Minimize'))}">−</button>` +
            `<button type="button" class="vy-window-btn vy-max" title="${esc(L('最大化', 'Maximize'))}">□</button>` +
            `<button type="button" class="vy-window-btn vy-close" title="${esc(L('关闭', 'Close'))}">×</button></div></div>` +
            `<div class="vy-content"><div class="vy-body"><div class="vy-left"><div class="vy-disc">${discSVG()}</div></div>` +
            `<div class="vy-right"><div class="vy-title is-empty"></div><div class="vy-list"></div><div class="vy-bar"><div class="vy-bar-fill"></div></div>` +
            `<div class="vy-time">0:00 / 0:00</div><div class="vy-ctrl">` +
            `<button type="button" class="vy-btn vy-prev" title="${esc(L('上一首', 'Previous'))}"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zM20 6v12L9 12z"/></svg></button>` +
            `<button type="button" class="vy-btn vy-play" title="${esc(L('播放或暂停', 'Play or pause'))}"><span class="vy-play-i"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></span></button>` +
            `<button type="button" class="vy-btn vy-next" title="${esc(L('下一首', 'Next'))}"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M16 6h2v12h-2zM4 6v12l11-6z"/></svg></button></div>` +
            `<div class="vy-modes"><button type="button" class="vy-mode" data-mode="order">${esc(L('顺序', 'Order'))}</button>` +
            `<button type="button" class="vy-mode" data-mode="loop">${esc(L('循环', 'Loop'))}</button>` +
            `<button type="button" class="vy-mode" data-mode="shuffle">${esc(L('随机', 'Shuffle'))}</button></div>` +
            `<div class="vy-row"><label class="vy-row-l" for="sa-vy-vol">${esc(L('音量', 'Volume'))}</label><input id="sa-vy-vol" class="vy-range" type="range" min="0" max="100" value="${cfg.volume}"><span class="vy-row-v" data-for="volume">${cfg.volume}</span></div>` +
            `<div class="vy-row"><label class="vy-row-l" for="sa-vy-rev">${esc(L('混响', 'Reverb'))}</label><input id="sa-vy-rev" class="vy-range" type="range" min="0" max="100" value="${cfg.reverb}"><span class="vy-row-v" data-for="reverb">${cfg.reverb}</span></div>` +
            `<div class="vy-row vy-spec-row"><label class="vy-row-l" for="sa-vy-spec">${esc(L('显示音谱', 'Show spectrum'))}</label><input id="sa-vy-spec" class="vy-spec-cb" type="checkbox"${cfg.spectrum ? ' checked' : ''}></div>` +
            `<div class="vy-actions"><button type="button" class="vy-import">${esc(L('导入音乐', 'Import music'))}</button></div><div class="vy-save-state"></div></div></div><canvas class="vy-viz"></canvas></div>`;
        document.body.appendChild(win);
        listEl = win.querySelector('.vy-list');
        titleEl = win.querySelector('.vy-title');
        timeEl = win.querySelector('.vy-time');
        fillEl = win.querySelector('.vy-bar-fill');
        canvas = win.querySelector('.vy-viz');
        canvasCtx = canvas.getContext('2d');
        win.classList.toggle('vy-no-spec', !cfg.spectrum);
        win.addEventListener('click', event => {
            const target = event.target;
            if (target.closest('.vy-close') || target.closest('.vy-min')) close();
            else if (target.closest('.vy-max')) {
                win.classList.toggle('is-max');
                setTimeout(sizeViz, 0);
            } else if (target.closest('.vy-import')) pickFiles();
            else if (target.closest('.vy-play')) togglePlay();
            else if (target.closest('.vy-prev')) step(-1);
            else if (target.closest('.vy-next')) step(1);
            else if (target.closest('.vy-del')) removeAt(Number(target.closest('.vy-del').dataset.i));
            else if (target.closest('.vy-mode')) {
                cfg.mode = target.closest('.vy-mode').dataset.mode;
                saveCfg();
                renderList();
            } else if (target.closest('.vy-item')) playAt(Number(target.closest('.vy-item').dataset.i));
        });
        for (const [id, key] of [['#sa-vy-vol', 'volume'], ['#sa-vy-rev', 'reverb']]) {
            win.querySelector(id).addEventListener('input', event => {
                cfg[key] = Number(event.target.value);
                win.querySelector(`[data-for="${key}"]`).textContent = event.target.value;
                applyAudioSettings();
                saveCfg();
            });
        }
        win.querySelector('#sa-vy-spec').addEventListener('change', event => {
            cfg.spectrum = event.target.checked;
            win.classList.toggle('vy-no-spec', !cfg.spectrum);
            if (canvas) canvas.style.visibility = cfg.spectrum ? '' : 'hidden';
            saveCfg();
            setTimeout(() => {
                sizeViz();
                startViz();
            }, 230);
        });
        const bar = win.querySelector('.vy-bar');
        const seek = event => {
            if (!audio || !isFinite(audio.duration) || audio.duration <= 0) return;
            const rect = bar.getBoundingClientRect();
            audio.currentTime = clamp((event.clientX - rect.left) / rect.width, 0, 1) * audio.duration;
            syncProgress();
        };
        bar.addEventListener('pointerdown', event => {
            seek(event);
            const move = moveEvent => seek(moveEvent);
            const stop = () => {
                window.removeEventListener('pointermove', move, true);
                window.removeEventListener('pointerup', stop, true);
                window.removeEventListener('pointercancel', stop, true);
            };
            window.addEventListener('pointermove', move, true);
            window.addEventListener('pointerup', stop, true);
            window.addEventListener('pointercancel', stop, true);
            event.preventDefault();
        });
        enableDragging();
        if (window.ResizeObserver) {
            resizeObserver = new ResizeObserver(sizeViz);
            resizeObserver.observe(canvas);
        }
        render();
        refreshStatus();
    }

    restoreTracks();
    return {
        open,
        close,
        toggle,
        addRemote,
        isOpen: () => !!(win && win.style.display !== 'none'),
        isPlaying,
        tracks: () => tracks.map(track => ({id: track.id, name: track.name, saved: track.saved, pending: track.pending})),
        dispose: () => {
            disposed = true;
            stopViz();
            destroyAudio();
            if (resizeObserver) resizeObserver.disconnect();
            if (win) win.remove();
            for (const track of tracks) URL.revokeObjectURL(track.url);
            tracks = [];
        }
    };
}
