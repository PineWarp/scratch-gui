import {GandiParticlesExtension} from './extension.js';
import {installParticlesEditor} from './editor.js';
import {ID, NAME} from './config.js';
import {icon_namespaceObject as icon} from './assets/icon.svg.js';
import {getRegistry} from '@gandi-engine/fx-core/src/registry.js';

/* 一个文件两边装：VM 捡 tempExt，编辑器那一半交给 window.__gandi3Engine。 */

globalThis.tempExt = {
    Extension: GandiParticlesExtension,
    info: {
        name: `${ID}.name`,
        description: `${ID}.description`,
        extensionId: ID,
        iconURL: icon,
        insetIconURL: icon,
        featured: true,
        disabled: false,
        collaborator: '白猫',
        // 署名表是官方扩展库认的那个形状：一条一个人，带主页
        collaboratorList: [
            {collaborator: '白猫', collaboratorURL: 'https://github.com/little-starts'},
            {collaborator: 'kukemc', collaboratorURL: 'https://github.com/kukemc'}
        ]
    },
    l10n: {
        'zh-cn': {[`${ID}.name`]: NAME, [`${ID}.description`]: '火、烟、雨雪、爆炸、弹幕：效果在粒子编辑器里做，挂在角色上或摆在场景里'},
        en: {[`${ID}.name`]: 'Gandi Particles', [`${ID}.description`]: 'Fire, smoke, weather, explosions and bullets: design effects, then attach them to sprites or place them in the scene'}
    }
};

/* 编辑器那边要控制器时按 runtime 去注册表里找 —— 控制器把自己登记成 'particles' 能力。 */
installParticlesEditor(() => {
    const vm = globalThis.__engine?.vm;
    return vm?.runtime ? getRegistry(vm.runtime).getCapability('particles') : null;
});
