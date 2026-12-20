/**
 * 外观着色器的起手模板（编辑器「着色器」页里挑一个开始改）。每个都是一个完整的 look()。
 * blend：用它时顺便把混合方式换成这个（热浪要「扭曲」才读得到后面的画面）。
 */
export const SHADER_TEMPLATES = [
    {id: 'dot', name: '圆点', description: '和默认「柔光」差不多，从这里改起', code: `// 一颗柔和的圆点：越靠边越淡
vec4 look(Particle p) {
    float d = length(p.local);
    float a = 1.0 - smoothstep(0.0, 1.0, d);
    return vec4(p.color.rgb, p.color.a * a * a);
}
`},
    {id: 'texture', name: '贴图', description: '画外观里选的贴图，再乘上粒子颜色', code: `// sampleMain(uv) 读外观里选的贴图（没选贴图时是白色）
vec4 look(Particle p) {
    vec4 t = sampleMain(p.uv);
    return vec4(t.rgb * p.color.rgb, t.a * p.color.a);
}
`},
    {id: 'ring', name: '扩散光环', description: '随寿命变大、变淡的一圈', code: `vec4 look(Particle p) {
    float r = mix(0.2, 0.9, p.progress);
    float ring = abs(length(p.local) - r);
    float a = smoothstep(0.12, 0.0, ring) * (1.0 - p.progress);
    return vec4(p.color.rgb, a * p.color.a);
}
`},
    {id: 'rainbow', name: '彩虹', description: '每颗的颜色随时间转', code: `vec4 look(Particle p) {
    float d = length(p.local);
    vec3 c = hsv2rgb(vec3(p.seed + time * 0.3 + d * 0.5, 0.7, 1.0));
    float a = 1.0 - smoothstep(0.3, 1.0, d);
    return vec4(c, a * p.color.a);
}
`},
    {id: 'star', name: '闪烁星', description: '五角星，一闪一闪', code: `vec4 look(Particle p) {
    float star = 1.0 - smoothstep(-0.02, 0.04, sdStar(p.local, 0.55));
    float twinkle = 0.6 + 0.4 * sin(time * 10.0 + p.seed * 40.0);
    float core = exp(-dot(p.local, p.local) * 8.0);
    return vec4(p.color.rgb + core * 0.5, (star * twinkle + core * 0.6) * p.color.a);
}
`},
    {id: 'smoke', name: '烟', description: '噪声做的一团烟，边缘不规则', code: `vec4 look(Particle p) {
    vec2 q = p.local * 1.6 + vec2(p.seed * 10.0, -time * 0.4);
    float n = fbm(q) * 0.5 + 0.5;
    float d = length(p.local);
    float a = smoothstep(1.0, 0.2, d + (1.0 - n) * 0.6);
    return vec4(mix(p.color.rgb * 0.6, p.color.rgb, n), a * p.color.a * (1.0 - p.progress));
}
`},
    {id: 'flame', name: '火苗', description: '往上窜的一簇火，颜色写在代码里', code: `vec4 look(Particle p) {
    vec2 q = vec2(p.local.x, p.local.y + 0.3);
    float n = fbm(vec2(q.x * 2.0, q.y * 2.0 - time * 3.0) + p.seed * 7.0);
    float shape = 1.0 - length(vec2(q.x * 1.6, q.y * 0.9)) + n * 0.45;
    float heat = clamp(shape * 1.8, 0.0, 1.0);
    vec3 c = mix(vec3(0.8, 0.1, 0.0), vec3(1.0, 0.9, 0.4), heat);
    float edge = 1.0 - smoothstep(0.6, 1.0, length(p.local));
    return vec4(c, smoothstep(0.0, 0.25, shape) * edge * p.color.a);
}
`},
    {id: 'dissolve', name: '溶解', description: '贴图随寿命被噪声一点点吃掉，缺口发亮', code: `vec4 look(Particle p) {
    vec4 base = sampleMain(p.uv);
    float n = noise(p.uv * 8.0 + p.seed * 13.0) * 0.5 + 0.5;
    float cut = p.progress;
    if (n < cut) {
        return vec4(0.0);
    }
    float edge = smoothstep(cut + 0.08, cut, n);
    vec3 c = mix(base.rgb * p.color.rgb, vec3(1.0, 0.6, 0.1), edge);
    return vec4(c, base.a * p.color.a);
}
`},
    {id: 'plasma', name: '等离子', description: '几道正弦波叠出来的流动色彩', code: `vec4 look(Particle p) {
    vec2 q = p.local * 3.0;
    float v = sin(q.x + time * 2.0) + sin(q.y * 1.3 - time * 1.7) + sin(length(q) * 2.0 - time * 3.0 + p.seed * 6.28);
    vec3 c = 0.5 + 0.5 * cos(vec3(0.0, 2.1, 4.2) + v + time);
    float a = 1.0 - smoothstep(0.7, 1.0, length(p.local));
    return vec4(c, a * p.color.a);
}
`},
    {id: 'bubble', name: '泡泡', description: '透明的泡泡：一圈彩色边、一个高光', code: `vec4 look(Particle p) {
    float d = length(p.local);
    if (d > 1.0) {
        return vec4(0.0);
    }
    float rim = smoothstep(0.75, 1.0, d) * (1.0 - smoothstep(0.95, 1.0, d));
    vec2 h = p.local - vec2(-0.35, 0.35);
    float shine = exp(-dot(h, h) * 30.0);
    vec3 film = hsv2rgb(vec3(d * 0.8 + p.seed + time * 0.1, 0.5, 1.0));
    return vec4(film + shine, (rim * 0.8 + shine + 0.05) * p.color.a);
}
`},
    {id: 'cells', name: '细胞', description: '沃罗诺伊噪声：一格一格的纹理', code: `vec4 look(Particle p) {
    float v = voronoi(p.local * 3.0 + vec2(p.seed * 9.0, time * 0.5));
    float d = length(p.local);
    float a = (1.0 - smoothstep(0.6, 1.0, d)) * smoothstep(0.05, 0.25, v);
    return vec4(p.color.rgb * (0.6 + v), a * p.color.a);
}
`},
    {id: 'haze', name: '热浪', description: '把后面的画面扭一扭（混合方式会换成「扭曲」）', blend: 'distort', code: `// behind(偏移) 读粒子后面的画面；distortion 是外观里的「扭曲强度」
vec4 look(Particle p) {
    float d = length(p.local);
    float edge = 1.0 - smoothstep(0.4, 1.0, d);
    vec2 wave = vec2(noise(p.uv * 5.0 + vec2(0.0, time * 3.0)), noise(p.uv * 5.0 + vec2(7.0, time * 3.0)));
    vec4 bg = behind(wave * distortion * edge);
    return vec4(bg.rgb, bg.a * edge * p.color.a);
}
`},
    {id: 'param', name: '用效果参数', description: 'param(0) 是效果的第一个参数：拿它调亮度', code: `// 效果参数按顺序是 param(0)、param(1)……（开关是 0 或 1，颜色参数读不到）
vec4 look(Particle p) {
    float bright = param(0);
    float d = length(p.local);
    float a = 1.0 - smoothstep(0.2, 1.0, d);
    return vec4(p.color.rgb * (1.0 + bright), a * p.color.a);
}
`}
];

export const shaderTemplate = id => SHADER_TEMPLATES.find(t => t.id === id) || SHADER_TEMPLATES[0];
