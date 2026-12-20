import VM from 'scratch-vm';
import formatMessage from 'format-message';
import storage from '../lib/persistence/storage';
import {MAXIMUM_CLOUD_VARIABLES} from '../lib/constants/tw-cloud-limits';
import {installProjectMetadata} from '../lib/mw-project-metadata';
import {installSb3SaveCache} from '../lib/mw/sb3-save-cache';

const SET_VM = 'scratch-gui/vm/SET_VM';
const defaultVM = new VM();
defaultVM.setCompatibilityMode(true);
defaultVM.runtime.cloudOptions.limit = MAXIMUM_CLOUD_VARIABLES;
defaultVM.attachStorage(storage);

// WORKAROUND (BugIDE): scratch-vm's setLocale() only re-applies translations
// when the requested locale differs from format-message's *current* locale.
// format-message auto-detects the browser/system locale at load time, so on a
// Chinese-locale browser the default is already 'zh-cn'. The GUI then calls
// setLocale('zh-cn', messages) and the guard sees
// `locale === formatMessage.setup().locale`, SKIPPING formatMessage.setup().
// Extension-block translations are never registered, so every extension block
// (music / pen / tw / text2speech / translate / ...) falls back to English
// while the rest of the GUI stays Chinese. We force the translations to be
// applied whenever they are missing for the requested locale, independent of the
// locale-equality guard.
const _setLocale = defaultVM.setLocale.bind(defaultVM);
defaultVM.setLocale = (locale, messages) => {
    const current = formatMessage.setup();
    const registered = Boolean(current.translations && current.translations[locale]);
    if (locale !== current.locale || !registered) {
        formatMessage.setup({
            locale: locale,
            translations: {[locale]: messages}
        });
    }
    return _setLocale(locale, messages);
};

installProjectMetadata(defaultVM);
// Reuse the previous save's compressed assets instead of recompressing the
// whole project every time. Wraps the VM's save methods, so every save path
// benefits without knowing about it.
installSb3SaveCache(defaultVM);

// BugIDE: Gandi 3 光照 + 粒子扩展注册为内置扩展
const Gandi3Lighting = require('../extensions/gandi3_lighting');
const Gandi3Particles = require('../extensions/gandi3_particles');
defaultVM.extensionManager.addBuiltinExtension('gandi3Lighting', Gandi3Lighting);
defaultVM.extensionManager.addBuiltinExtension('gandi3Particles', Gandi3Particles);

const initialState = defaultVM;

const reducer = function (state, action) {
    if (typeof state === 'undefined') state = initialState;
    switch (action.type) {
    case SET_VM:
        return action.vm;
    default:
        return state;
    }
};
const setVM = function (vm) {
    return {
        type: SET_VM,
        vm: vm
    };
};

export {
    reducer as default,
    initialState as vmInitialState,
    setVM
};
