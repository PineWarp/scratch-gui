import {CustomTheme, customThemeManager, GradientUtils} from '../../../src/lib/themes/custom-themes.js';

const makeAccent = (stops, primaryColor = '#ff6b6b', direction = 90) => (
    GradientUtils.createGradientAccent(stops, primaryColor, {direction})
);

const positions = data => data.colors.map(stop => stop.position);

// 旧版导出器会把 `color-mix(in srgb, #ff6b6b 80%, transparent)` 里的 80% 当成 stop 位置，
// 于是一次刷新之后所有 stop 都堆在 80%（渐变变成硬边）。这些用例锁住修复。
describe('custom theme gradient round trip', () => {
    test('color-mix stops keep their own positions on export', () => {
        const theme = new CustomTheme(
            'RoundTrip', '', makeAccent([
                {color: '#ff0055', position: 0},
                {color: '#ffaa00', position: 40},
                {color: '#00ccff', position: 100}
            ], '#ff0055', 135),
            'light', 'three', 'left', null, null
        );

        const exported = theme.export();
        expect(positions(exported.accent)).toEqual([0, 40, 100]);
        expect(exported.accent.direction).toBe(135);
        expect(exported.accent.primaryColor).toBe('#ff0055');
        // 生成出来的 CSS 里位置也必须还是 0/40/100
        expect(positions(GradientUtils.parseLinearGradient(
            theme.getGuiColors()['menu-bar-background-image']
        ))).toEqual([0, 40, 100]);
    });

    test('export → import → export is lossless', () => {
        const theme = new CustomTheme(
            'Lossless', '', makeAccent([
                {color: '#123456', position: 10},
                {color: '#abcdef', position: 55}
            ], '#abcdef', 270),
            'dark', 'three', 'left', null, null
        );

        const first = theme.export();
        const reloaded = CustomTheme.import(JSON.parse(JSON.stringify(first)));
        const second = reloaded.export();

        expect(second.accent.colors).toEqual(first.accent.colors);
        expect(second.accent.direction).toBe(first.accent.direction);
        expect(second.accent.primaryColor).toBe(first.accent.primaryColor);
    });

    test('editing a theme (updateTheme with a fresh accent) keeps its gradient', () => {
        const uuid = 'custom-theme-gradient-update';
        const original = new CustomTheme(
            'EditMe', '', makeAccent([
                {color: '#ff0000', position: 0},
                {color: '#00ff00', position: 30},
                {color: '#0000ff', position: 100}
            ], '#ff0000', 90),
            'light', 'three', 'left', null, null
        );
        Object.defineProperty(original, 'uuid', {value: uuid, writable: false});
        customThemeManager.themes.set(uuid, original);

        const save = jest.spyOn(customThemeManager, 'saveCustomThemes')
            .mockImplementation(() => {});
        try {
            const updates = {
                name: 'Edited',
                accent: makeAccent([
                    {color: '#ff0000', position: 0},
                    {color: '#00ff00', position: 70},
                    {color: '#0000ff', position: 100}
                ], '#00ff00', 45)
            };
            const updated = customThemeManager.updateTheme(uuid, updates);
            const exported = updated.export();

            expect(positions(exported.accent)).toEqual([0, 70, 100]);
            expect(exported.accent.direction).toBe(45);
            expect(exported.accent.primaryColor).toBe('#00ff00');

            // 刷新后重新读回来
            const reloaded = CustomTheme.import(JSON.parse(JSON.stringify(exported)));
            expect(positions(reloaded.export().accent)).toEqual([0, 70, 100]);
        } finally {
            save.mockRestore();
            customThemeManager.themes.delete(uuid);
        }
    });

    test('legacy accent objects (no source stops) still export correctly', () => {
        const legacyAccent = {
            guiColors: {
                'menu-bar-background-image': 'linear-gradient(90deg, ' +
                    'color-mix(in srgb, #ff0000 80%, transparent) 0%, ' +
                    'color-mix(in srgb, #00ff00 80%, transparent) 50%, ' +
                    'color-mix(in srgb, #0000ff 80%, transparent) 100%)'
            },
            blockColors: {}
        };
        const theme = new CustomTheme('Legacy', '', legacyAccent, 'light', 'three', 'left', null, null);

        expect(positions(theme.export().accent)).toEqual([0, 50, 100]);
    });

    test('a theme already damaged by the old exporter is healed on import', () => {
        const imported = CustomTheme.import({
            name: 'Damaged',
            gui: 'light',
            blocks: 'three',
            accent: {
                direction: 90,
                colors: [
                    {color: '#ff0000', position: 80},
                    {color: '#00ff00', position: 80},
                    {color: '#0000ff', position: 80}
                ]
            }
        });

        expect(positions(imported.export().accent)).toEqual([0, 50, 100]);
        expect(imported.getGuiColors()['menu-bar-background-image'])
            .toContain('color-mix(in srgb, #00ff00 80%, transparent) 50%');
    });
});

describe('gradient string parsing', () => {
    test('reads positions outside color-mix() instead of the mix percentage', () => {
        const parsed = GradientUtils.parseLinearGradient(
            'linear-gradient(225deg, ' +
            'color-mix(in srgb, #ff6b6b 80%, transparent) 12%, ' +
            'rgba(255, 170, 0, 0.8) 45%, ' +
            '#00ccff 88%)'
        );

        expect(parsed.direction).toBe(225);
        expect(parsed.colors).toEqual([
            {color: '#ff6b6b', position: 12},
            {color: '#ffaa00', position: 45},
            {color: '#00ccff', position: 88}
        ]);
    });

    test('understands `to <side>` directions and missing positions', () => {
        const parsed = GradientUtils.parseLinearGradient(
            'linear-gradient(to right, #ff0000, #00ff00, #0000ff)'
        );

        expect(parsed.direction).toBe(90);
        expect(positions(parsed)).toEqual([0, 50, 100]);
    });

    test('normalizeGradient refuses data it cannot understand', () => {
        expect(GradientUtils.normalizeGradient({colors: [{color: 'not-a-color', position: 0}]}))
            .toBeNull();
        expect(GradientUtils.parseLinearGradient('none')).toBeNull();
    });
});
