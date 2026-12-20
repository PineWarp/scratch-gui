/**
 * 粒子编辑器新建页「看示例」：每个示例演示一种玩法（事件链、碰撞前落地溅起、漩涡、噪声场、路径、
 * 文字、表达式、外观着色器……）。和内置模板一样只读，新建出来就是作品里的普通效果，每一项都能改。
 *
 * 写法和作品里的效果一样（发射器是编辑层的样子：没写 stack 就按用上的字段推出来）。方向 0° 朝上、
 * 顺时针；舞台 y 向上。
 */

const heart = Array.from({length: 28}, (_, k) => {
    const t = k / 28 * Math.PI * 2;
    return [Math.round(16 * Math.sin(t) ** 3 * 5), Math.round((13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) * 5)];
});

import {shaderTemplate} from './shader-templates.js';

const fade = [[0, 1], [1, 0]];
const look = id => ({enabled: true, code: shaderTemplate(id).code});
const inOut = [[0, 0], [0.15, 1], [0.75, 1], [1, 0]];

export const EXAMPLES = {
    'example-firework': {
        name: '烟花', description: '火箭升空、到顶炸开、火花里再闪几下：三层用「消失时」串起来', tags: '事件链', thumbTime: 1.7,
        rootId: 'rocket',
        emitters: [
            {id: 'rocket', name: '火箭', y: -170, rate: 0, burst: 0, bursts: [{id: 'b1', time: 0, count: 1, cycles: 0, interval: 1.1}],
                life: [1.05, 1.25], speed: [280, 330], direction: 0, spread: 18, size: [3, 4], maximum: 30,
                motion: {gravityY: -200}, curves: {size: [[0, 1], [1, 1]], alpha: [[0, 1], [1, 1]], color: [[0, '#fff3c4'], [1, '#ffd580']]},
                appearance: {primitive: 'soft', blend: 'add'}, trail: {mode: 'each', segments: 12, width: 3, spacing: 4},
                lighting: {glow: 0.6},
                events: [{id: 'boom', on: 'death', target: 'burst', count: 70, inheritVelocity: 0.15, broadcast: '烟花炸开'}]},
            {id: 'burst', name: '炸开', eventOnly: true, rate: 0, burst: 0, life: [1.1, 1.7], speed: [70, 160], spread: 360, size: [3, 5], maximum: 1200,
                motion: {gravityY: -90, drag: 1.1}, curves: {size: [[0, 1], [1, 0.4]], alpha: [[0, 1], [0.7, 0.8], [1, 0]], color: [[0, '#ffffff'], [1, '#ffffff']]},
                appearance: {primitive: 'soft', blend: 'add'}, trail: {mode: 'each', segments: 8, width: 2.4, spacing: 3},
                setters: [{id: 'colour', stage: 'init', target: 'color', op: 'set', source: {mode: 'gradient', over: 'random',
                    stops: [[0, '#ff5f6d'], [0.25, '#ffc371'], [0.5, '#fff176'], [0.75, '#47e891'], [1, '#6fb8ff']]}}],
                events: [{id: 'glint', on: 'death', target: 'twinkle', count: 1, probability: 0.35, inheritColor: true}]},
            {id: 'twinkle', name: '闪光', eventOnly: true, rate: 0, burst: 0, life: [0.3, 0.6], speed: [0, 8], spread: 360, size: [3, 5], maximum: 400,
                curves: {size: [[0, 1], [1, 1]], alpha: [[0, 1], [0.25, 0.2], [0.5, 1], [0.75, 0.2], [1, 0]], color: [[0, '#ffffff'], [1, '#ffffff']]},
                appearance: {primitive: 'spark', blend: 'add'}}
        ]
    },
    'example-rain': {
        name: '雨和水花', description: '雨丝按速度拉长，落地那一刻（消失时）溅起几颗水花', tags: '事件',
        rootId: 'rain',
        emitters: [
            {id: 'rain', name: '雨', y: 200, rate: 180, shape: {type: 'rectangle', width: 620, height: 10}, direction: 180, spread: 4,
                speed: [500, 540], life: [0.72, 0.76], size: [1.6, 2.2], maximum: 400,
                curves: {size: [[0, 1], [1, 1]], alpha: [[0, 0.7], [1, 0.7]], color: [[0, '#a8d4ff'], [1, '#d8ecff']]},
                appearance: {primitive: 'soft', blend: 'screen', orient: 'stretch', stretch: 0.03},
                events: [{id: 'splash', on: 'death', target: 'splash', count: 3, inheritVelocity: 0}]},
            {id: 'splash', name: '水花', eventOnly: true, rate: 0, burst: 0, life: [0.25, 0.42], speed: [40, 100], direction: 0, spread: 130, size: [1.6, 2.6], maximum: 900,
                motion: {gravityY: -520}, curves: {size: [[0, 1], [1, 0.6]], alpha: fade, color: [[0, '#d8ecff'], [1, '#a8d4ff']]},
                appearance: {primitive: 'circle', blend: 'screen'}}
        ]
    },
    'example-portal': {
        name: '传送门', description: '粒子沿圆环切线出发，漩涡把它们卷进中心；每颗带一条尾巴', tags: '漩涡',
        rootId: 'ring',
        emitters: [
            {id: 'ring', name: '光环', rate: 170, shape: {type: 'ring', width: 170, height: 170, edge: true, orient: 'tangent'},
                speed: [40, 70], spread: 10, life: [1.2, 1.9], size: [3, 5], maximum: 600,
                forces: [{id: 'swirl', type: 'vortex', strength: 110, pull: 55, x: 0, y: 0, radius: 0}],
                curves: {size: [[0, 1], [1, 0.3]], alpha: inOut, color: [[0, '#7ee0ff'], [0.5, '#c58cff'], [1, '#ff6bd6']]},
                appearance: {primitive: 'soft', blend: 'add'}, trail: {mode: 'each', segments: 6, width: 2, spacing: 3}, lighting: {glow: 0.5}},
            {id: 'core', name: '中心', rate: 30, speed: [0, 6], spread: 360, life: [0.8, 1.2], size: [40, 70], maximum: 80,
                curves: {size: [[0, 0.6], [1, 1.2]], alpha: [[0, 0], [0.3, 0.35], [1, 0]], color: [[0, '#b28cff'], [1, '#5f7bff']]},
                appearance: {primitive: 'soft', blend: 'add'}}
        ]
    },
    'example-magic-dust': {
        name: '魔法尘', description: '星星顺着看不见的气流（噪声场）飘，大小忽大忽小', tags: '噪声场',
        rootId: 'dust',
        emitters: [
            {id: 'dust', name: '星尘', rate: 45, shape: {type: 'circle', width: 260, height: 150}, speed: [4, 14], spread: 360, life: [2.5, 4], size: [5, 9], maximum: 300,
                rotation: [0, 360], spin: [-60, 60],
                forces: [{id: 'flow', type: 'curl', strength: 70, scale: 0.012, speed: 0.35, radius: 0}],
                curves: {size: [[0, 1], [1, 1]], alpha: inOut, color: [[0, '#fff1a8'], [0.5, '#ffc3e1'], [1, '#b8a8ff']]},
                setters: [{id: 'pulse', stage: 'update', target: 'size', op: 'mul', source: {mode: 'curve', over: 'age', span: 0.9,
                    keys: [[0, 0.7], [0.5, 1.3], [1, 0.7]]}}],
                appearance: {primitive: 'star', blend: 'screen'}}
        ]
    },
    'example-heart': {
        name: '爱心', description: '沿一条心形路径出生，朝外飞：路径形状 + 法线朝向', tags: '路径',
        rootId: 'heart',
        emitters: [
            {id: 'heart', name: '心', rate: 140, shape: {type: 'path', points: heart, closed: true, orient: 'normal'},
                speed: [20, 45], spread: 10, life: [0.8, 1.2], size: [3, 6], maximum: 300,
                motion: {drag: 1.2}, curves: {size: fade, alpha: [[0, 1], [1, 0]], color: [[0, '#ff9ac1'], [1, '#ff3d6e']]},
                appearance: {primitive: 'soft', blend: 'add'}, lighting: {glow: 0.4}}
        ]
    },
    'example-spiral': {
        name: '螺旋', description: '方向写成式子 time * 540：发射口一直在转，甩出一条螺旋', tags: '式子',
        rootId: 'spiral',
        emitters: [
            {id: 'spiral', name: '光点', rate: 160, speed: [110, 120], spread: 4, life: [1.4, 1.6], size: [4, 6], maximum: 400,
                exprs: {direction: 'time * 540', size: '3 + p.random * 4'},
                curves: {size: fade, alpha: [[0, 1], [1, 0]], color: [[0, '#7ee0ff'], [0.5, '#8f7bff'], [1, '#ff6bd6']]},
                appearance: {primitive: 'soft', blend: 'add'}}
        ]
    },
    'example-fireflies': {
        name: '萤火虫', description: '一段代码：每只萤火虫慢慢飘向鼠标，还会自己晃', tags: '代码',
        rootId: 'fly',
        modules: {chase: {name: '追着鼠标', code: `// 每帧：朝鼠标加一点速度，再左右晃
function onUpdate(p, ctx) {
    const at = ctx.worldPosition(p);
    p.vx += (ctx.mouse.x - at.x) * 0.6 * ctx.dt + Math.cos(p.age * 3 + p.size) * 40 * ctx.dt;
    p.vy += (ctx.mouse.y - at.y) * 0.6 * ctx.dt + Math.sin(p.age * 2.3 + p.size) * 40 * ctx.dt;
    p.vx *= 0.98;
    p.vy *= 0.98;
}
`}},
        emitters: [
            {id: 'fly', name: '萤火', rate: 8, shape: {type: 'rectangle', width: 300, height: 200}, speed: [0, 10], spread: 360, life: [5, 8], size: [5, 8], maximum: 60,
                curves: {size: [[0, 1], [1, 1]], alpha: [[0, 0], [0.1, 1], [0.2, 0.4], [0.35, 1], [0.5, 0.5], [0.7, 1], [0.9, 0.6], [1, 0]], color: [[0, '#e8ff9a'], [1, '#b9ff6b']]},
                script: {moduleId: 'chase', enabled: true},
                appearance: {primitive: 'soft', blend: 'add'}, lighting: {glow: 0.8, illuminate: 0.6, radius: 60}}
        ]
    },
    'example-text': {
        name: '文字粒子', description: '从一段文字的轮廓上发射：文字形状 + 只从边缘', tags: '文字',
        rootId: 'text',
        emitters: [
            {id: 'text', name: '文字', rate: 900, shape: {type: 'text', text: 'GANDI', width: 320, mode: 'edge', orient: 'normal'},
                speed: [2, 9], spread: 20, life: [0.35, 0.6], size: [2.5, 4], maximum: 700,
                curves: {size: fade, alpha: [[0, 1], [1, 0]], color: [[0, '#b9f0ff'], [1, '#2d8cff']]},
                appearance: {primitive: 'spark', blend: 'add'}}
        ]
    },
    'example-bubbles': {
        name: '泡泡', description: '外观着色器画的泡泡：彩色薄膜边、一个高光，慢慢往上飘', tags: '着色器', thumbTime: 2.5,
        rootId: 'bubbles',
        emitters: [
            {id: 'bubbles', name: '泡', y: -170, rate: 6, shape: {type: 'rectangle', width: 360, height: 10}, direction: 0, spread: 12,
                speed: [40, 70], life: [4, 6], size: [26, 54], maximum: 60,
                motion: {noise: 30}, curves: {size: [[0, 0.6], [0.2, 1], [1, 1]], alpha: [[0, 0], [0.1, 1], [0.92, 1], [1, 0]], color: [[0, '#ffffff'], [1, '#ffffff']]},
                appearance: {primitive: 'soft', blend: 'alpha', shader: look('bubble')}}
        ]
    },
    'example-haze': {
        name: '热浪', description: '火苗上面一层看不见的粒子，把后面的画面扭一扭（混合方式：扭曲）', tags: '着色器 · 扭曲', thumbTime: 1.5,
        rootId: 'fire',
        emitters: [
            {id: 'fire', name: '火', y: -120, rate: 40, shape: {type: 'rectangle', width: 60, height: 6}, direction: 0, spread: 10,
                speed: [60, 90], life: [0.7, 1], size: [26, 36], maximum: 120,
                curves: {size: [[0, 1], [1, 0.4]], alpha: inOut, color: [[0, '#ffffff'], [1, '#ffffff']]},
                appearance: {primitive: 'soft', blend: 'add', shader: look('flame')}},
            {id: 'haze', name: '热气', y: -60, rate: 14, shape: {type: 'rectangle', width: 70, height: 10}, direction: 0, spread: 8,
                speed: [50, 70], life: [1.4, 1.8], size: [70, 100], maximum: 60,
                curves: {size: [[0, 0.6], [1, 1.2]], alpha: inOut, color: [[0, '#ffffff'], [1, '#ffffff']]},
                appearance: {primitive: 'soft', blend: 'distort', distort: 6, shader: look('haze')}}
        ]
    },
    'example-shockwave': {
        name: '冲击波', description: '一圈往外扩的扭曲：混合方式选「扭曲」、不写代码就是这样', tags: '扭曲', thumbTime: 0.5,
        rootId: 'wave',
        emitters: [
            {id: 'wave', name: '波纹', rate: 0, burst: 0, bursts: [{id: 'b1', time: 0, count: 1, cycles: 0, interval: 1.2}],
                speed: [0, 0], life: [0.9, 0.9], size: [40, 40], maximum: 4,
                curves: {size: [[0, 0.2], [1, 6]], alpha: [[0, 1], [1, 0]], color: [[0, '#ffffff'], [1, '#ffffff']]},
                appearance: {primitive: 'soft', blend: 'distort', distort: 24}},
            {id: 'flash', name: '闪光', rate: 0, burst: 0, bursts: [{id: 'b1', time: 0, count: 1, cycles: 0, interval: 1.2}],
                speed: [0, 0], life: [0.9, 0.9], size: [40, 40], maximum: 4,
                curves: {size: [[0, 0.2], [1, 6]], alpha: [[0, 1], [0.6, 0.7], [1, 0]], color: [[0, '#ffffff'], [0.4, '#bfe6ff'], [1, '#6fb8ff']]},
                appearance: {primitive: 'soft', blend: 'add', shader: look('ring')}}
        ]
    },
    'example-stars': {
        name: '星星', description: '外观着色器画五角星，每颗按自己的随机数闪', tags: '着色器', thumbTime: 1.2,
        rootId: 'stars',
        emitters: [
            {id: 'stars', name: '星', rate: 24, shape: {type: 'rectangle', width: 420, height: 260}, speed: [0, 6], spread: 360, life: [1.5, 2.5], size: [16, 30], maximum: 80,
                curves: {size: [[0, 0], [0.2, 1], [0.8, 1], [1, 0]], alpha: [[0, 1], [1, 1]], color: [[0, '#fff3b0'], [1, '#ffd166']]},
                appearance: {primitive: 'soft', blend: 'add', shader: look('star')}}
        ]
    },
    'example-plasma': {
        name: '能量球', description: '外观着色器：每个球里的颜色自己流动（等离子）', tags: '着色器', thumbTime: 1,
        rootId: 'orbs',
        emitters: [
            {id: 'orbs', name: '光球', rate: 5, shape: {type: 'circle', width: 200, height: 120}, speed: [10, 30], spread: 360, life: [2, 3], size: [50, 80], maximum: 20,
                curves: {size: [[0, 0], [0.15, 1], [0.85, 1], [1, 0]], alpha: [[0, 1], [1, 1]], color: [[0, '#ffffff'], [1, '#ffffff']]},
                appearance: {primitive: 'soft', blend: 'screen', shader: look('plasma')}}
        ]
    }
};
