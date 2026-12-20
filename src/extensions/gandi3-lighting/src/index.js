import {extension} from './extension.js';
import {installLightingEditor} from './editor.js';
import {EXTENSION_ID, COVER_DATA_URI, ICON_DATA_URI, EXTENSION_NAME} from './constants.js';

/*
 * 一个文件两边装。
 *
 * VM 的脚本加载器捡 `tempExt` 拿积木（见 scratch-vm extension-manager.js）；编辑器
 * 那一半由 installLightingEditor 交给宿主（有宿主才装，播放器里什么都不发生）。
 */

globalThis.tempExt = {
    Extension: extension,
    info: {
        name: `${EXTENSION_ID}.name`,
        description: `${EXTENSION_ID}.description`,
        extensionId: EXTENSION_ID,
        iconURL: COVER_DATA_URI,
        insetIconURL: ICON_DATA_URI,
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
        'zh-cn': {[`${EXTENSION_ID}.name`]: EXTENSION_NAME, [`${EXTENSION_ID}.description`]: '点光、聚光、日月光，软阴影与法线贴图，横版和俯视都能用 —— 灯装配在物体上'},
        en: {[`${EXTENSION_ID}.name`]: 'Gandi Lighting', [`${EXTENSION_ID}.description`]: 'Point, spot and sun lights with soft shadows, bloom and grading, rigged on objects'}
    }
};

installLightingEditor(() => globalThis.__gandiLighting ?? null);
