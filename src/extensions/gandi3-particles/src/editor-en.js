/*
 * 编辑器那一半的英文：角色栏「发射器」一节，和粒子编辑器第一屏上内置模板、示例的名字、小签、说明、层名。
 * 键是中文原文（editor.js、presets.js、examples.js、script-examples.js），交给宿主的 i18n
 * （见 editor.js → installEditorSide 的 `messages`），少了哪一条就退回中文。
 *
 * 和积木那张表（blocks-en.js）分开：效果下拉里是小写的（`fire`），卡片上是首字母大写的名字（`Fire`）。
 * 说明会随「从模板新建」写进作品（上限 200 个字符），别写长。
 * 同一个中文词在三个扩展和碰撞页的表里必须是同一个英文（宿主把它们并成一张表）。
 */
export const EDITOR_EN = {
    '粒子': 'Particles',
    '关': 'Off',
    '在粒子编辑器里打开这个发射器用的效果': 'Open this emitter’s effect in the particle editor',
    '新粒子': 'New Effect',
    '层 1': 'Layer 1',
    ' 副本': ' copy',

    /* 内置模板 */
    '火焰': 'Fire',
    '烟雾': 'Smoke',
    '火花': 'Sparks',
    '爆炸': 'Explosion',
    '雨': 'Rain',
    '雪': 'Snow',
    '雾': 'Fog',
    '尘埃': 'Dust',
    '散射弹幕': 'Bullet Spray',
    '环形弹幕': 'Bullet Ring',
    '命中爆点': 'Impact',
    '粒子尾迹': 'Particle Trail',
    '带状拖尾': 'Ribbon Trail',
    '法术光球': 'Magic Orb',
    '雨水涟漪（脚本）': 'Rain Ripples',

    /* 模板里层的名字 */
    '火': 'Flame',
    '烟': 'Smoke',
    '火星': 'Sparks',
    '火团': 'Fireball',
    '雨丝': 'Raindrops',
    '雨滴': 'Raindrops',
    '涟漪': 'Ripples',
    '雪花': 'Snowflakes',
    '雾团': 'Fog',
    '尘粒': 'Dust',
    '子弹': 'Bullets',
    '尾迹': 'Trail',
    '拖尾': 'Ribbon',
    '光点': 'Glints',
    '按落地高度转换': 'Convert by Landing Height',

    /* 示例：名字 */
    '烟花': 'Fireworks',
    '雨和水花': 'Rain & Splashes',
    '传送门': 'Portal',
    '魔法尘': 'Magic Dust',
    '爱心': 'Heart',
    '螺旋': 'Spiral',
    '萤火虫': 'Fireflies',
    '文字粒子': 'Text Particles',
    '泡泡': 'Bubbles',
    '热浪': 'Heat Haze',
    '冲击波': 'Shockwave',
    '星星': 'Stars',
    '能量球': 'Energy Orbs',

    /* 示例：小签 */
    '事件链': 'Event Chain',
    '事件': 'Events',
    '漩涡': 'Vortex',
    '噪声场': 'Noise Field',
    '路径': 'Path',
    '式子': 'Expression',
    '代码': 'Code',
    '文字': 'Text',
    '着色器': 'Shader',
    '着色器 · 扭曲': 'Shader · Distort',
    '扭曲': 'Distort',

    /* 示例：层、代码模块的名字 */
    '火箭': 'Rocket',
    '炸开': 'Burst',
    '闪光': 'Flash',
    '水花': 'Splash',
    '光环': 'Ring',
    '中心': 'Center',
    '星尘': 'Stardust',
    '心': 'Heart',
    '追着鼠标': 'Chase the Mouse',
    '萤火': 'Fireflies',
    '泡': 'Bubbles',
    '热气': 'Haze',
    '波纹': 'Ripple',
    '星': 'Stars',
    '光球': 'Orbs',

    /* 示例：说明 */
    '火箭升空、到顶炸开、火花里再闪几下：三层用「消失时」串起来': 'A rocket climbs, bursts at the top, and the sparks twinkle: three layers chained with On Vanish',
    '雨丝按速度拉长，落地那一刻（消失时）溅起几颗水花': 'Raindrops stretch with speed and splash where they land (On Vanish)',
    '粒子沿圆环切线出发，漩涡把它们卷进中心；每颗带一条尾巴': 'Particles leave a ring along its tangent and a vortex pulls them in; each one has a tail',
    '星星顺着看不见的气流（噪声场）飘，大小忽大忽小': 'Stars drift on an invisible current (a noise field) and pulse in size',
    '沿一条心形路径出生，朝外飞：路径形状 + 法线朝向': 'Born along a heart-shaped path, flying outward: path shape + normal direction',
    '方向写成式子 time * 540：发射口一直在转，甩出一条螺旋': 'Direction is the expression time * 540: the nozzle keeps turning and throws a spiral',
    '一段代码：每只萤火虫慢慢飘向鼠标，还会自己晃': 'A bit of code: each firefly drifts toward the mouse and wobbles on its own',
    '从一段文字的轮廓上发射：文字形状 + 只从边缘': 'Emits from the outline of some text: text shape + edge only',
    '外观着色器画的泡泡：彩色薄膜边、一个高光，慢慢往上飘': 'Bubbles drawn by a look shader: a rainbow film, one highlight, floating up slowly',
    '火苗上面一层看不见的粒子，把后面的画面扭一扭（混合方式：扭曲）': 'An invisible layer above the flame bends the picture behind it (blend mode: Distort)',
    '一圈往外扩的扭曲：混合方式选「扭曲」、不写代码就是这样': 'A ring of distortion spreading outward: just the Distort blend mode, no code',
    '外观着色器画五角星，每颗按自己的随机数闪': 'A look shader draws five-pointed stars; each twinkles by its own random number',
    '外观着色器：每个球里的颜色自己流动（等离子）': 'Look shader: colors flow inside each orb (plasma)',

    /* 调试页 */
    '未启动': 'Not running',
    '{total} 个 · 上限 {cap} · {emitters} 个发射器': '{total} particles · max {cap} · {emitters} emitters',
    '粒子数快到上限了': 'Particle count is near the limit',
    '降低速率或缩短寿命': 'Lower the rate or shorten the lifetime'
};
