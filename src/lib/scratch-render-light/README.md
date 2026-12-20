# scratch-render 光照移植

 Gandi 3 的 2D 光照管线移植到 scratch-render（Bilup/scratch-gui 用的渲染器）。

## 文件清单

| 文件 | 说明 |
|------|------|
| `RenderWebGL.js` | 改了 draw()：加 beginFrame → 场景 float FBO → _drawThese(lighting) → endFrame 合成 |
| `ShaderManager.js` | 加了 EXTRA_EFFECT_INFO.lit 效果位（1<<7） |
| `shaders/sprite.frag` | 加了 ENABLE_lit 块：光照 uniform + litReceive 片元逻辑 |
| `shaders/sprite.vert` | 原样（光照不需要新 varying） |
| `lighting/LightingPipeline.js` | 光照管线（1241 行）：光通道 + 场景通道 + Bloom + 合成 |
| `lighting/Shadows.js` | 软阴影系统（凸包/棱柱/边缘） |
| `lighting/shaders.js` | 管线 shader（光通道/合成/bloom） |
| `lighting/shadowShaders.js` | 阴影 shader |

## 应用方式

### 方式一：patch-package（推荐）

把本目录下的文件覆盖到 `node_modules/scratch-render/src/` 对应位置，
然后在 `patches/` 放一个 `scratch-render+*.patch`（patch-package 自动在 postinstall 应用）。

### 方式二：直接覆盖

直接复制到 `node_modules/scratch-render/src/`：
- `RenderWebGL.js` → `node_modules/scratch-render/src/RenderWebGL.js`
- `ShaderManager.js` → `node_modules/scratch-render/src/ShaderManager.js`
- `shaders/sprite.frag` → `node_modules/scratch-render/src/shaders/sprite.frag`
- `lighting/*` → `node_modules/scratch-render/src/lighting/`

### 方式三：fork scratch-render

fork 后直接改源码，package.json 里把 `scratch-render` 的 URL 改成你的 fork。

## 光照 API（LightingPipeline 公开方法）

```javascript
renderer.lighting.setEnabled(true);          // 开/关光照
renderer.lighting.setScene({ambient:[1,1,1], sun:[1,1,0.8], ...});
renderer.lighting.setLights([{type:'point', x:0, y:0, color:[1,0.8,0.5], intensity:200, radius:300, falloff:2, height:0}]);
renderer.lighting.setOccluders([{owner, points, kind:'wall'|'object', z0, z1, upright}]);
renderer.lighting.setDrawable(drawableID, {receive:1, relief:1, emission:0, shadow:'pixel'});
renderer.lighting.setNormalMap(skinId, image);
```

## WebGL 要求

- WebGL2 上下文
- `EXT_color_buffer_float` 扩展
- `drawArraysInstanced` + `vertexAttribDivisor`
- MRT（`drawBuffers`）
- VAO

不支持时 `renderer.lighting.supported` 为 false，`setEnabled(true)` 静默无效，渲染行为与原生一致。

> AI生成
