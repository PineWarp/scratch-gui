import createOnlineLibrary from './online-library.js';
import createVinylPlayer from './vinyl-player.js';

// Native Scratch sounds only: importing from the online library calls vm.addSound,
// so projects remain compatible with TurboWarp and other Scratch 3 editors.
export default async function ({addon, console}) {
    const vm = addon.tab.traps.vm;
    let library = null;
    let vinyl = null;

    const start = () => {
        if (library || vinyl) return;
        try {
            vinyl = createVinylPlayer();
            library = createOnlineLibrary({vm, getVinyl: () => vinyl});
        } catch (error) {
            console.error('StartEditor Music Pack failed to initialize', error);
            if (library) library.dispose();
            if (vinyl) vinyl.dispose();
            library = null;
            vinyl = null;
        }
    };
    const stop = () => {
        if (library) library.dispose();
        if (vinyl) vinyl.dispose();
        library = null;
        vinyl = null;
    };

    addon.self.addEventListener('disabled', stop);
    addon.self.addEventListener('reenabled', start);
    start();
}
