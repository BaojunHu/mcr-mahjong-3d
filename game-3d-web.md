# Web 原生 3D 国标麻将客户端技术方案（Three.js 程序化风格）

**目标**：参考 [block-puzzle](https://aaffffffffff123-lang.github.io/block-puzzle/) 的 3D 质感路线，用 **Three.js + 全程序化几何/贴图/动画** 做一套暖色、圆润、有光泽、像桌面玩具一样的 3D 国标麻将客户端；不引入 Unity、不加载 GLTF/FBX、不依赖外部贴图包，用 Vite + TypeScript 开发，Capacitor 打包为 iOS / Android App。支持**主机客户端开放端口作为局域网服务器**的模式（见 11.7）。

**定位**：作为 [game-3d.md](game-3d.md)（Unity 方案）之外的新方案。核心优势是**一套 Web 代码同时跑浏览器、移动 App、局域网服务端客户端**，可直接复用 [game-2d.md](game-2d.md) 里的纯 TS 规则引擎；缺点是物理真实感与高端光照上限不如 Unity。


## 0. 参考站拆解：他们用了什么

对 [block-puzzle](https://aaffffffffff123-lang.github.io/block-puzzle/) 线上页面做了源码级检查，结论如下（以下均为页面实际代码，不是猜测）：

| 维度 | 实际做法 |
|---|---|
| 站点形态 | GitHub Pages 单页静态站；单个 `index.html` 约 2.1MB；Three.js 以 UMD 压缩版**内联**在 `<script id="bp-three">` 中（约 604KB），版本为 **Three.js r128**（源码注释明确提到 "In Three r128..."）；业务逻辑是原生 JS（约 580KB），无 React/Vue 等框架 |
| 渲染器 | 单个 `THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })`；`setClearColor` 设为地平线色；`setPixelRatio(Math.min(devicePixelRatio, 2))`；仅 `renderer.render(scene, camera)` 单通道直出 |
| 后期处理 | **没有** EffectComposer / Bloom / SSAO / 物理相机；没有 HDR 管线；全靠配色、材质、反射和假阴影出效果 |
| 相机 | `PerspectiveCamera`，主视图 **FOV 24°–30°**，呈微缩模型/玩具相机质感；`fitCamera()` 把关键包围点投影到屏幕，迭代调整相机距离与朝向自动取景；相机位姿用 `{ pos, target, fov }` 做补间 |
| 灯光 | `HemisphereLight` 环境光 + 暖色 `DirectionalLight` 主光 + 冷色 `DirectionalLight` 轮廓光；局部有额外补光；**不使用 shadowMap** |
| 环境反射 | `PMREMGenerator.fromScene()`：用一个小型程序化场景（渐变球体 + 几块发光面片）生成环境贴图，供金属/清漆材质做高光反射 |
| 材质 | 以 `MeshStandardMaterial`（约 54 处）为主；局部 `MeshPhysicalMaterial`（clearcoat 清漆高光，做出湿润/釉面质感）；`MeshBasicMaterial` 负责天空、贴花、幽灵预览、假阴影 |
| 几何 | **全部代码生成**：`ExtrudeGeometry`（圆角矩形/异形块 + bevel 倒角）为主力，辅以 Box / Cylinder / Sphere / Circle / Lathe / Torus / 自定义 BufferGeometry；没有加载器，没有模型文件 |
| 贴图 | **全部 Canvas 2D 运行时绘制** → `CanvasTexture`：木纹、地砖、表面纹理、软阴影、污渍等；使用确定性随机种子；通过 `anisotropy`、`repeat` 控制清晰度 |
| 阴影 | 不用实时阴影贴图；用模糊图 `CanvasTexture` 贴在平面/精灵上做接触阴影；贴花用 `polygonOffset` 防止 z-fighting |
| 天空与雾 | 渐变天穹：`SphereGeometry` 逐顶点着色 + `BackSide` + `fog: false`，并跟随相机；`THREE.Fog` 将近处地面与远处天空融合 |
| 动画 | **手写补间与缓动**：`smoothstep` / `smoother` / `easeOutBack` / `easeIn`；`flyTo` 用抬升弧线 + 缩放；落地有挤压回弹；手写粒子与运动学；**没有 GSAP、Tween.js、物理引擎** |
| 交互 | Pointer Events + `setPointerCapture`；`Raycaster` 射线拾取 + 平面求交计算落点；拾取失败时按屏幕空间最近距离兜底；`touch-action: none` 禁用浏览器手势，处理 `pointercancel` / `lostpointercapture` |
| UI | 纯 DOM + CSS + 内联 SVG 图标叠在 Canvas 上；没有 3D 文字，没有 UI 框架 |
| 音频 | WebAudio API 程序化合成 + `OfflineAudioContext` + 内联 base64 采样；首次 `pointerdown` 解锁音频 |
| 稳定性/测试 | 处理 `webglcontextlost`；`CanvasTexture` 源画布保留在 CPU 内存以便恢复；WebGL 不可用时降级提示；暴露 `window.__bp = { manual, advance, render }` 做确定性快进测试；重型几何切片放 Worker 预计算 |

**它好看的配方**（可直接迁移到麻将）：

1. 统一的暖色低饱和调色板，牌面/桌面/天空互相呼应；
2. 圆角 + 倒角几何，让边缘自然出现高光，拒绝薄片感；
3. Canvas 程序化纹理带轻微颗粒与色差，避免纯色塑料感；
4. 低 FOV 透视 + 微俯视构图，像看一个桌面沙盘；
5. 环境贴图给倒角边缘和釉面材质反射，是"贵"的主要来源；
6. 假接触阴影 + 轻雾收边，不靠昂贵阴影贴图；
7. 手写 `smoothstep` + 弧线 + 挤压回弹动画，动作干净不廉价。


## 1. 与现有 Unity 方案的取舍

| 维度 | 本方案：Three.js Web 3D | 现有方案：Unity 3D（game-3d.md） |
|---|---|---|
| 技术栈 | TypeScript + Three.js + Vite + Capacitor | C# + Unity 2022 + DOTween + PhysX |
| 视觉上限 | 风格化玩具质感足够；写实光影、复杂后处理偏弱 | 更高，可做真实光照、丰富后处理、复杂物理 |
| 物理手感 | 无物理引擎，用补间/弹簧/假碰撞脚本化表现 | PhysX 真刚体碰撞、牌墙坍塌 |
| 包体与加载 | 浏览器直接打开，App 包体小，无模型/贴图下载 | 包体较大，需要资源管线 |
| 开发与迭代 | 改代码即热更新，Web 可直接调试 | 需要 Unity 编辑器、原生插件编译链 |
| 规则接入 | 直接复用纯 TS 规则库（game-2d.md 同款），零桥接 | MahjongGB C++ 原生插件 + C# P/Invoke |
| 跨端 | 一套代码跑浏览器 + iOS/Android WebView | iOS/Android 原生 + 可选 WebGL |

**选型建议**：

- 目标是"一个人可控、视觉有高级感、快速上线、三端复用" → **选本方案**。
- 目标是"真实物理推牌、牌墙坍塌、高端光影、主机级表现" → 保留 Unity 方案。
- 两套方案可以共存：规则层、消息协议、服务端协议完全一致，只是呈现层不同。


## 2. 技术栈选型

| 项 | 选择 | 说明 |
|---|---|---|
| 语言 | TypeScript（strict） | 牌状态、事件、场景对象类型安全 |
| 构建 | Vite | 秒级 HMR，产物小；Three.js 可 tree-shaking |
| 渲染 | **Three.js 最新稳定版**（WebGL2） | 不沿用参考站的 r128：新版本颜色管理、光照与材质更规范，且保留 WebGL 降级能力 |
| 渲染辅助 | `three/addons` 按需引入 | 如 `RoundedBoxGeometry`、`RoomEnvironment`（可选） |
| UI | 原生 DOM/CSS + SVG 图标 | 参考站做法；不引 React/Vue，减少包体与抽象层 |
| 动画 | 自研 `Tween` + `Spring` 小模块 | 不引 GSAP（约 60KB+），也不需要物理引擎；麻将动作可脚本化到足够自然 |
| 交互 | Pointer Events + Raycaster + 平面求交 | 触摸端优先，兼容鼠标悬停 |
| 音频 | WebAudio API（可配 Howler.js） | 短促音效用 WebAudio 采样，UI 音可程序化合成 |
| 规则 | `miaoda-game-mcr-mahjong-rules` + `miaoda-game-mcr-mahjong-analysis-core`（纯 TS，MIT） | 与 game-2d.md 一致；联机模式以 service.md 的服务端为准 |
| 打包 | Capacitor 6 | iOS/Android 原生壳；权限配置见 client.md |
| 主机模式 | 伴随 Node 服务（优先）或 App 内嵌服务 + HostBridge | 主机客户端设备监听 `0.0.0.0:<port>`；Capacitor WebView 本身不能监听端口，见 11.7 |
| 测试 | Vitest + Playwright（截图回归） | 规则单测用黄金用例；视觉与交互用确定性快进钩子 |
| 不引入 | React Three Fiber、物理引擎、后处理库、模型加载器 | 先把核心质感做对；后续需要再加 Rapier WASM 等 |

> 说明：参考站用 r128 是历史选择；新项目用现代 Three.js 时，务必开启 `renderer.outputColorSpace = THREE.SRGBColorSpace` 并正确设置颜色贴图的 `colorSpace`，否则 Canvas 贴图会偏灰。


## 3. 视觉风格规范

### 3.1 调色板（直接可用的十六进制色值）

| 用途 | 色值 | 说明 |
|---|---|---|
| 天幕地平线 / 雾 | `#e9f6f0` | 画面远处的暖白青，清屏色与雾色一致 |
| 天幕天顶 | `#74bfe8` | 天穹渐变顶端 |
| 桌面主色（青瓷绒布） | `#a9d3c2` | 参考站薄荷绿地面；让暖色牌体更突出 |
| 桌面暗部 | `#7fae9c` | 桌沿/内侧阴影 |
| 暖木主色 | `#c98f5a` | 桌框、牌背装饰、UI 强调 |
| 深木色 | `#8f5f3d` | 桌腿、边框暗部 |
| 牌体象牙白 | `#fff7e8` | 牌身与牌面底色 |
| 牌背 | `#d98b5f` 或 `#7fb7a3` | 推荐暖橙木，与青瓷桌面对比 |
| 牌面墨色 | `#2f2a24` | 万/字/条的主线条 |
| 牌面红 / 绿 / 蓝 | `#c74a3a` / `#2f8f6b` / `#2f6fa8` | 中、发、筒/条部分、东南西北 |
| 强调色 | `#ff7a5c`（珊瑚橙）/ `#ffb347`（琥珀黄） | 选中、提示、胜利 |
| 成功色 | `#38b27d` | 合法操作、有效进张 |
| 接触阴影色 | `#6a4a33`（透明度 0.22–0.35） | 暖棕阴影比纯黑更"高级" |

### 3.2 造型规范

- 牌体采用真实比例略作夸张：`宽 0.42 × 高 0.58 × 厚 0.22`，圆角 `0.06`，倒角 `0.02–0.03`。**厚度要足够**，否则视角一转就露馅。
- 倒角必须保留 3 段以上（`bevelSegments: 3`），倒角面才会出现连续高光。
- 桌面用圆角方形挤出体（`ExtrudeGeometry` + bevel），而不是纯平面；桌沿有 0.12 左右的厚度，画面更有体积。
- 牌墙、牌河、副露区用同样的圆角 + 倒角语言，不出现尖锐薄片。
- 装饰物（风位指示、骰子、牌尺）少而精，1–2 个即可，避免场景变脏。

### 3.3 材质配方

| 物体 | 材质 | 参数起点 |
|---|---|---|
| 牌身（象牙塑料） | `MeshStandardMaterial` | `color #fff7e8`，`roughness 0.35–0.45`，`metalness 0`，`envMapIntensity 0.5` |
| 牌背/釉面 | `MeshPhysicalMaterial` | `roughness 0.28`，`clearcoat 0.6`，`clearcoatRoughness 0.18`，`envMapIntensity 0.45` |
| 牌面贴图 | `MeshStandardMaterial({ map })` | `roughness 0.45`，`map.colorSpace = SRGBColorSpace`，平面略高于牌面 0.002 或用 `polygonOffset` |
| 桌面绒布 | `MeshStandardMaterial({ map })` | `roughness 0.95`，`metalness 0`；程序化细噪声 |
| 暖木边框 | `MeshStandardMaterial({ map })` | `roughness 0.55–0.65`，共享同一张木纹灰度图并用 `color` 染色 |
| 金属点缀（骰子/包角） | `MeshStandardMaterial` | `metalness 0.75–0.85`，`roughness 0.25–0.35`，依赖 envMap 出反射 |
| 幽灵落点/提示 | `MeshBasicMaterial` | 半透明、`depthWrite: false`、`polygonOffset` |
| 假阴影 | `MeshBasicMaterial({ map: blob, transparent, depthWrite: false })` | 暖棕色，opacity 随牌离桌高度衰减 |

**关键**：高光不靠后处理，靠"倒角 + 低粗糙度 + 环境贴图 + 清漆"。

### 3.4 构图与镜头

- 主视角 FOV 26°–32°，比默认 50° 更有微缩沙盘感；
- 俯角：横屏约 42°–55°，竖屏约 55°–68°，让手牌牌面可读；
- 相机不固定死：用包围点自动取景（见 8.3），保证 4 个座位、手牌、牌河、牌墙都在安全框内；
- 远景用雾和天穹收边，不出现地面尽头；
- 镜头移动只做缓动推拉与轻微跟随，不做晃晕的旋转。

### 3.5 界面规范

- 所有弹窗均不得出现任何滚动条，必须通过优化布局、动态占位或整体缩放适配不同尺寸，确保内容完整展示。


## 4. 总体架构

```
InputController
   │  只能从当前 PlayerView.legalActions 构造 ClientAction
   ▼
GameSession ──┬─ LocalGateway ──▶ miaoda TS 规则库（离线单机）
   │          ├─ RemoteGateway ──▶ Transport(WebSocket) ──▶ 主机客户端上的服务进程（局域网权威）
   │          │                        主机自连: ws://127.0.0.1:<port>
   │          │                        客机连接: ws://<主机局域网IP>:<port>
   │          └─ (后续可选) HostGateway ──▶ 本机内嵌规则，免 WebSocket 回环
   │
   ├─ onView ───▶ DOM HUD（legalActions / 倒计时） + LayoutService
   ├─ onEvent ──▶ AnimationDirector ──▶ TileView 状态机 ──▶ Three.js Scene/Renderer
   └─ StateSync ◀── 快照 / 事件续传 ──▶ snapToLayout()

HostController（仅主机显示）──▶ HostBridge（启动/停止/保活本机服务，返回端口、局域网 IP、二维码）

DOM/CSS HUD ◀── 当前 PlayerView / legalActions / deadlineAt
CameraRig / Picker（Raycaster）
AudioManager（WebAudio）    AssetFactory（Canvas 程序化纹理）

Three.js 场景：Table / Wall / Hands / Melds / Discards / Effects / Sky
                        │
               Capacitor 原生壳（iOS / Android）
```

**分层原则**：

1. **规则层不碰 Three.js**：输入只能从 `legalActions` 构造操作；规则事件是唯一驱动动画的来源。
2. **场景层不猜规则**：`TileView` 只关心"我该去哪、面朝上还是下、选中/提示高亮"，不判断能不能碰/胡。
3. **动画可跳过、可加速**：所有动画走 `AnimationDirector` 队列，支持 2x 速度、跳过、断线重连后直接同步到目标状态。
4. **资产程序化**：默认不下载任何模型/贴图；后续若要换高精度牌面，只替换 `AssetFactory` 的贴图来源，不动场景代码。


## 5. 场景图与牌桌布局

### 5.1 场景树

```
scene
├── skyDome                # 渐变天穹，跟随相机
├── lights                 # Hemisphere + Key + Rim
├── tableGroup
│   ├── tableTop           # 圆角挤出桌面 + 绒布/木纹贴图
│   ├── tableFrame         # 木质边框
│   ├── centerInfo         # 中央风位/剩余牌数（CanvasTexture 或 DOM 覆盖）
│   ├── wallGroup          # 牌墙（InstancedMesh 或共享几何体 Mesh 池）
│   ├── discardGroups[4]   # 四家牌河
│   └── meldGroups[4]      # 四家副露区
├── handGroup              # 当前玩家手牌（含摸牌间隙）
├── otherHandsGroup        # 他家手牌（牌背，只表达数量）
├── effectsGroup           # 粒子、光圈、飘字锚点（文字用 DOM）
└── ghostGroup             # 拖拽落点预览、合法操作提示
```

> `environment` 环境贴图不在场景树显示，只作为材质的 `envMap` 使用。

### 5.2 单张牌的对象结构

```text
TileView (THREE.Group，位置/旋转由动画驱动)
├── body        Mesh：圆角挤出牌身（象牙白）
├── face        Mesh：薄平面，贴牌面纹理；牌面朝上/朝向镜头时可见
├── back        Mesh：薄平面，贴牌背纹理；与 face 互斥显示
├── shadow      Mesh：平面 + 模糊圆形阴影纹理，始终贴桌面，随牌高度缩放/变淡
└── highlight   Mesh/Line：选中或合法提示描边（默认隐藏）
```

为什么用"牌身 + 独立面片"而不是把牌面直接贴在挤出体上：

- `ExtrudeGeometry` 的顶/底面共用同一材质组，且 UV 需要额外处理；独立面片更简单、可控，也方便把牌面切换成不同纹理；
- 面片可用 `polygonOffset` 或抬高 `0.002` 防 z-fighting；
- 选中高亮、牌面闪烁、牌面变暗（听牌提示）只需要操作 `face` 材质，不影响牌身。

### 5.3 空间布局（世界单位）

以桌面宽度约 `6.4` 为基准，牌尺寸 `0.42 × 0.58 × 0.22`：

| 区域 | 布局 |
|---|---|
| 当前玩家手牌 | 屏幕下方，13 张并排 + 1 张摸牌留 `0.10` 间隙；牌面朝上，整体向镜头倾斜约 18°–25° 展示厚度 |
| 他家手牌 | 左右/对家边缘，牌背朝外，按数量等间距排列；不显示牌面 |
| 牌河 | 每家面前独立区域，按 6 张一行折行；落牌后统一朝向，不重叠 |
| 副露区 | 每家手牌区右侧（或面前靠边），碰/杠横向排列，吃牌按顺子方向摆放 |
| 牌墙 | 桌面中央或四边牌墙（按你的牌局流程决定）；牌背朝上，双层堆叠，摸牌从尾部飞向手牌 |
| 中央信息 | 风位指示、剩余牌数、当前行动方；用 DOM 覆盖更清晰，3D 只做一个小罗盘装饰 |

布局全部由 `LayoutService` 根据 `aspect`（横竖屏）、`safeArea` 和 `seat` 计算，输出目标 `{ position, quaternion, scale }`，动画层只负责飞过去。


## 6. 程序化资产

### 6.1 牌面纹理图集（推荐）

34 种牌面 + 8 张花牌 + 牌背 = 43 张，打包到一张 **2048×2048** 图集（8 列 × 6 行 = 48 格，每格约 256×341）。优点：一次上传 GPU、一个材质、减少状态切换。

实现方式二选一：

1. **推荐：SVG 矢量源 → Canvas 2D 绘制**：把 `riichi-mahjong-tiles` 的 CC0 SVG 预加载为 `Image`/`Path2D`，按格绘制到离屏 Canvas，生成 `CanvasTexture`。牌面清晰、可控，能统一改成象牙白底 + 墨色线条。
2. 纯 Canvas 2D 手绘：万/条/筒/字全部用基础图形与文字绘制。可控但工作量大，且小尺寸下汉字/花色的辨识度需要反复调。

```ts
// 生成牌面图集（伪代码骨架）
const FACE_COLS = 8;
const FACE_ROWS = 6;
const CELL_W = 2048 / FACE_COLS; // 256
const CELL_H = 2048 / FACE_ROWS; // ≈341.33

export function createTileAtlas(faceSvgs: Map<string, HTMLImageElement>) {
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 2048;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff7e8';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const order = [
    ...Array.from({ length: 9 }, (_, i) => `${i + 1}m`),
    ...Array.from({ length: 9 }, (_, i) => `${i + 1}p`),
    ...Array.from({ length: 9 }, (_, i) => `${i + 1}s`),
    'E', 'S', 'W', 'N', 'C', 'F', 'P',
    'flower-1', 'flower-2', 'flower-3', 'flower-4',
    'flower-5', 'flower-6', 'flower-7', 'flower-8',
    'back',
  ];

  order.forEach((key, index) => {
    const col = index % FACE_COLS;
    const row = Math.floor(index / FACE_COLS);
    const x = col * CELL_W;
    const y = row * CELL_H;
    if (key === 'back') {
      drawTileBack(ctx, x, y, CELL_W, CELL_H);
      return;
    }
    const img = faceSvgs.get(key);
    if (img) ctx.drawImage(img, x, y, CELL_W, CELL_H);
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  return { texture: tex, cellOf: (key: string) => order.indexOf(key) };
}
```

牌面 UV 映射：每个牌面面片只使用图集中对应格子，通过修改 `PlaneGeometry` 的 `uv` 属性（`u0/u1/v0/v1`）即可，无需克隆纹理。

```ts
function applyAtlasCell(geo: THREE.BufferGeometry, index: number, cols = 8, rows = 6) {
  const col = index % cols;
  const row = Math.floor(index / cols);
  const u0 = col / cols, u1 = (col + 1) / cols;
  // CanvasTexture 默认 flipY = true，画布第 0 行对应 v=1
  const v1 = 1 - row / rows, v0 = 1 - (row + 1) / rows;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const quad = [u0, v1, u1, v1, u0, v0, u1, v0];
  for (let i = 0; i < 4; i++) uv.setXY(i, quad[i * 2], quad[i * 2 + 1]);
  uv.needsUpdate = true;
}
```

### 6.2 桌面、木纹与绒布

全部用 Canvas 2D + 确定性随机数生成，避免每次启动纹理不同：

- **绒布**：底色 `#a9d3c2` + 细颗粒噪声 + 径向明暗（中心亮、边缘暗）；`repeat` 平铺；
- **木纹**：底色 `#c98f5a` + 长条贝塞尔曲线（深浅相间）+ 轻微色斑；同时生成一张灰度木纹作为 `roughnessMap`，让高光有变化；
- **牌背**：底色 `#d98b5f` + 圆角矩形内框 + 细微斜纹；
- **假阴影**：Canvas 径向渐变黑→透明，生成 `BlobTexture` 供所有牌共享。

### 6.3 几何生成

牌身几何只创建一次，所有牌共享：

```ts
import * as THREE from 'three';

function roundedRectShape(w: number, h: number, r: number) {
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

export function createTileBodyGeometry(w = 0.42, h = 0.58, d = 0.22) {
  const bevel = 0.022;
  const geo = new THREE.ExtrudeGeometry(roundedRectShape(w, h, 0.06), {
    depth: d - bevel * 2,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 3,
    curveSegments: 6,
  });
  // 挤出沿 +Z；将厚度中心移到 z=0，方便后续把牌平放/立起
  geo.translate(0, 0, -(d - bevel * 2) / 2);
  geo.computeVertexNormals();
  return geo;
}
```

**牌面/牌背方向约定**：局部坐标中牌面朝 `+Z`，牌身厚度沿 `Z`。平放在桌面上时，让容器绕 X 轴旋转 `-90°`，此时牌面朝 `+Y`；手牌向镜头倾斜时只需在 `-90°` 基础上再绕 X 轴抬起 18°–25°。


## 7. 光照、环境与渲染管线

### 7.1 现代 Three.js 初始化

```ts
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NeutralToneMapping; // 新版本可用；老版本改 ACESFilmicToneMapping
renderer.toneMappingExposure = 1.0;

const HORIZON = new THREE.Color('#e9f6f0');
renderer.setClearColor(HORIZON, 1);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(HORIZON, 12, 34);

const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 80);
```

> 参考站用 r128 没有任何色调映射，靠手工调色；现代 Three.js 的 `NeutralToneMapping` 能保留色相、压住高光，更适合"暖色玩具"风格。

### 7.2 灯光布局

```ts
const hemi = new THREE.HemisphereLight('#fffaf0', '#a8c8b8', 0.55);
scene.add(hemi);

const key = new THREE.DirectionalLight('#fff0d8', 1.35);
key.position.set(-4, 8, 5);
scene.add(key);

const rim = new THREE.DirectionalLight('#d8ecff', 0.45);
rim.position.set(5, 4, -6);
scene.add(rim);
```

- 主光暖色、轮廓光冷色，是参考站画面通透的关键；
- 默认**不开启** `castShadow` / `receiveShadow`，移动端成本低；如果做"高画质档"，只给主光开 `PCFSoftShadowMap`，阴影贴图 1024，并限制投影物体数量；
- 阴影用假接触阴影：每张牌下方放一个 `PlaneGeometry` + 模糊 `CanvasTexture`，牌飞起时提高透明度降低、缩放略缩小。

### 7.3 环境贴图（质感核心）

```ts
import * as THREE from 'three';

export function buildEnvironment(renderer: THREE.WebGLRenderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();

  // 渐变球：上冷下暖，给倒角一个柔和的环境反射
  const domeGeo = new THREE.SphereGeometry(10, 24, 12);
  const colors: number[] = [];
  const pos = domeGeo.attributes.position;
  const top = new THREE.Color('#dff1ff');
  const horizon = new THREE.Color('#fff4e4');
  const ground = new THREE.Color('#b99d7b');
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) / 10;
    if (y > 0) c.copy(horizon).lerp(top, Math.pow(y, 0.6));
    else c.copy(horizon).lerp(ground, Math.pow(-y, 0.5));
    colors.push(c.r, c.g, c.b);
  }
  domeGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  envScene.add(new THREE.Mesh(
    domeGeo,
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide }),
  ));

  // 几块发光面片模拟窗户/顶灯，让金属和清漆有明确高光
  const cards: Array<[number, number, number, number, number]> = [
    [-5, 6, 4, 5, 3],
    [6, 4, -3, 3, 4],
    [0, 8, -6, 7, 2],
  ];
  for (const [x, y, z, w, h] of cards) {
    const card = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }),
    );
    card.position.set(x, y, z);
    card.lookAt(0, 0, 0);
    envScene.add(card);
  }

  const envRT = pmrem.fromScene(envScene, 0.04);
  pmrem.dispose();
  envScene.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  });
  return envRT.texture;
}
```

把返回的 `texture` 赋给需要反射的材质：`envMap: envTexture, envMapIntensity: 0.45–0.7`。这一步比加很多灯更能提升"贵感"。

### 7.4 天穹与雾

- 用一个半径 60 左右的 `SphereGeometry`，按顶点 y 从地平线色插值到天顶色，`BackSide`、`fog: false`、`depthWrite: false`、`renderOrder = -10`；
- 每帧让天穹中心跟随相机位置，避免相机移动时看到边界；
- 雾的 `near/far` 要刚好遮住桌面边缘外延（例如桌面外再延伸 6–10 个单位），远处自然融入地平线色。


## 8. 动画系统

### 8.1 补间模型

不引第三方补间库，一个 `TileView` 同时只跑一个主动画，足够覆盖麻将动作：

```ts
export interface TileTween {
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromQuat: THREE.Quaternion;
  toQuat: THREE.Quaternion;
  fromScale: number;
  toScale: number;
  t: number;
  dur: number;
  arc: number;
  done?: () => void;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

export function updateTileTween(tile: TileView, dt: number) {
  const tw = tile.tween;
  if (!tw) return;
  tw.t = Math.min(tw.t + dt, tw.dur);
  const k = tw.t / tw.dur;
  const e = smooth(k);

  tile.root.position.lerpVectors(tw.fromPos, tw.toPos, e);
  tile.root.position.y += Math.sin(k * Math.PI) * tw.arc; // 弧线抬升
  tile.root.quaternion.slerpQuaternions(tw.fromQuat, tw.toQuat, e);
  tile.root.scale.setScalar(THREE.MathUtils.lerp(tw.fromScale, tw.toScale, e));

  // 假阴影跟随 x/z，随离桌高度变淡、变小（阴影材质每张牌独立，才能分别控制透明度）
  tile.shadow.position.set(tile.root.position.x, 0.011, tile.root.position.z);
  const lift = THREE.MathUtils.clamp(tile.root.position.y - 0.11, 0, 1.2);
  const shadowK = 1 - lift * 0.6;
  tile.shadow.scale.setScalar(shadowK);
  (tile.shadow.material as THREE.MeshBasicMaterial).opacity = 0.32 * shadowK;

  if (k >= 1) {
    const done = tw.done;
    tile.tween = null;
    done?.();
  }
}
```

### 8.2 运动语言

| 动作 | 动画设计 |
|---|---|
| 摸牌 | 牌从牌墙尾部沿弧线飞向手牌末尾；飞行中翻面（`slerpQuaternions`）；到位后轻微挤压回弹 |
| 打牌 | 从手牌起跳，弧线落向牌河；落桌瞬间 `scale.y 0.86 → 1` 回弹 0.12s + 小范围旋转回正 |
| 碰/杠/吃 | 相关牌同时从手牌/牌河错峰飞向副露区（`delay: i * 0.05`），到位后高亮 1 次；杠牌叠放 |
| 手牌重排 | 不硬切，用弹簧或 `lerp` 平滑让位，单张牌位置变化用 `current += (target - current) * (1 - exp(-k*dt))` |
| 选中 | 牌抬起 `0.08` 并轻微放大 `1.04`，描边发光；取消选中落回 |
| 和牌 | 镜头缓推到赢家手牌；手牌依次亮起/抬起；DOM 番种列表从右侧滑入；撒少量暖色粒子（≤ 60 个） |
| 相机 | `{ pos, target, fov }` 一起用 `smoother` 插值；持续 0.5–0.8s，避免晕 |

**节奏**：单张牌飞行 0.28–0.4s；整段动作不超过 0.8s；连续操作时允许新动画打断旧动画，但必须从当前位置接管，避免跳变。

### 8.3 自动取景 `fitCamera`

参考站做得很对的点：不手调相机，而是把需要全部入镜的世界坐标点投影到 NDC，迭代调整相机距离直到包围框落在安全区内。

```ts
function fitCamera(
  points: THREE.Vector3[],
  elev: number,
  fov: number,
  aspect: number,
  margin = 0.06,
) {
  const target = new THREE.Vector3();
  for (const p of points) target.add(p);
  target.multiplyScalar(1 / points.length);
  target.y = 0;

  const dir = new THREE.Vector3(0, Math.sin(elev), Math.cos(elev));
  const cam = new THREE.PerspectiveCamera(fov, aspect, 0.1, 80);
  let dist = 8;

  for (let iter = 0; iter < 12; iter++) {
    cam.position.copy(target).addScaledVector(dir, dist);
    cam.lookAt(target);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of points) {
      const v = p.clone().project(cam);
      minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
      minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y);
    }
    const k = Math.max(
      (maxX - minX) / (2 - 4 * margin),
      (maxY - minY) / (2 - 4 * margin),
    );
    dist *= THREE.MathUtils.lerp(1, k, 0.85);
  }
  return { pos: target.clone().addScaledVector(dir, dist), target, fov };
}
```

横竖屏切换、手牌数量变化（杠后 14 张变少）时，重新计算关键点并更新 `camGame` 即可。

### 8.4 动画与状态解耦

`AnimationDirector` 接收规则事件，把事件翻译成 `TileView` 的目标位姿和动画；场景层不回写规则状态。

```ts
director.on('tile-discarded', (e) => {
  const tile = views.get(e.tileId);
  if (!tile) return;
  const slot = layout.discardSlot(e.playerId, discardIndex[e.playerId]++);
  startTileTween(tile, slot, { dur: 0.32, arc: 0.55, done: () => bounceLand(tile) });
  audio.play('discard');
});
```

### 8.5 规则事件 → 3D 动作映射

| 规则事件（`miaoda-game-mcr-mahjong-rules`） | 3D 动作 |
|---|---|
| `tile-drawn`（source: wall / flower-replacement / kong-replacement） | 牌从牌墙/补牌位飞入；翻面；手牌重排；对应音效 |
| `tile-discarded` | 手牌 → 牌河弧线飞行；落桌回弹；更新牌河布局 |
| `flower-discarded` / `flower-replaced` | 花牌飞到桌角花牌区；补牌飞入手牌；补花动画队列 |
| `claim-window-opened` | 弹出 DOM 操作条 + 倒计时圈；可响应牌高亮；不阻塞已在进行动画 |
| `claim-response-submitted` | 操作条状态更新（可选择"跳过"） |
| `claim-resolved` | 碰/杠/吃/胡/无人响应 → 对应动画与副露区重排；无人响应则轮到下家摸牌 |
| `meld-declared` | 副露牌组飞向副露区并翻面；暗杠显示 4 张背面/仅自己可见牌面 |
| `hand-won` | 镜头推近 + 手牌高亮 + 番种明细面板 + 结算动效 |
| `hand-drawn` | 流局提示 + 牌墙清点动效 + 结算入口 |


## 9. 交互设计（触摸优先）

### 9.1 操作模型

- **点选 + 点目标**（主）：点手牌选中（抬牌 + 高亮），再点牌河/桌面目标落牌；点其他位置取消；
- **拖拽**（辅）：从手牌拖起，牌跟随手指/鼠标在桌面平面移动，松手在合法区域落牌，否则弹回手牌；
- **合法动作**：碰/杠/吃/胡按钮只从 `view.legalActions` 渲染；点按钮后才构造对应操作提交；
- **禁止误触**：`touch-action: none`，阻止双指缩放与长按菜单；`pointercancel` / `lostpointercapture` 时自动弹回；
- **点击热区**：触摸端每张牌加一个略大于牌面的不可见 `hitArea`（或按屏幕距离兜底），避免小牌难点中。

### 9.2 拾取与落点

```ts
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();

export function raycastTile(
  ev: PointerEvent,
  camera: THREE.Camera,
  canvas: HTMLCanvasElement,
  tiles: TileView[],
): TileView | null {
  const rect = canvas.getBoundingClientRect();
  ndc.set(
    ((ev.clientX - rect.left) / rect.width) * 2 - 1,
    -((ev.clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(ndc, camera);
  const meshes = tiles.map((t) => t.hitMesh);
  const hits = raycaster.intersectObjects(meshes, false);
  if (hits.length > 0) return hits[0].object.userData.tile as TileView;

  // 触摸兜底：屏幕空间 24–40px 内最近的手牌
  let best: TileView | null = null;
  let bestDist = 36;
  for (const tile of tiles) {
    const v = tile.root.position.clone().project(camera);
    const sx = (v.x + 1) / 2 * rect.width + rect.left;
    const sy = (1 - v.y) / 2 * rect.height + rect.top;
    const d = Math.hypot(sx - ev.clientX, sy - ev.clientY);
    if (d < bestDist) { bestDist = d; best = tile; }
  }
  return best;
}
```

拖拽落点用射线与桌面平面 `y = 0` 求交，再吸附到牌河格子中心；参考站在拖拽时显示半透明幽灵预览，这里同样做：

- 合法落点：显示绿色/琥珀色半透明牌影；
- 非法落点：不显示或显示红色淡影；
- 松手位置吸附到最近格，平滑补间过去。


## 10. 规则引擎接入

### 10.1 使用的规则库

本方案不自研麻将规则，和 [game-2d.md](game-2d.md) 第 6 节共用同一套选型，按运行位置分三种角色：

| 角色 | 库 | 形态 / 许可 | 说明 |
|---|---|---|---|
| 客户端离线权威引擎 | **miaoda-game-mcr-mahjong-rules** + **miaoda-game-mcr-mahjong-analysis-core** | 纯 TypeScript，MIT | 单局/16 局状态机、合法操作 `legalActions`、玩家安全视图、81 番算番、向听/有效牌、四家结算；直接跑在 WebView，无原生依赖；npm 精确锁版本（这两个包较年轻，必须配合黄金/差分测试） |
| 服务端权威引擎 | **gb-mahjong-js**（Node，内部封装 GB-Mahjong C++）或 **MahjongGB**（MIT） | Node / C++ | 联机模式最终算番与合法性判定在 [service.md](service.md) 服务端完成；客户端只消费结果 |
| 黄金校验基准 | **MahjongGB**（`ailab-pku/PyMahjongGB` 内 `mahjong-algorithm`） | C++，MIT | 把 `unit_test.cpp` 与真实牌例转成黄金用例，对 TS 引擎/服务端做差分测试 |

**不采用**：`agari`、`@kobalab/majiang-core`、`mahjong-calc` 等日本立直麻将规则库，规则体系不同（MCR ≠ 立直规则）。

### 10.2 接入约定

- **单机 / 离线**：直接使用上述纯 TS 规则库；
- **联机**：Node 服务端为唯一权威，客户端只收安全视图与 `legalActions`；本地引擎仅用于提示/预演，不得覆盖服务端结果；
- **视觉 ID 对齐**：Miaoda 物理牌 ID 形如 `5p:2`（面值 + 副本序号），直接作为 `Map<string, TileView>` 的 key，避免再编一套 ID 造成映射错位；
- **隐藏信息**：渲染层只接收 `projectMcrRoundEvents` 后的当前玩家可见事件；牌墙顺序、他家暗牌不进入 Three.js 数据层；
- **番名展示**：第三方库的番名与国标通用叫法可能不一致，UI 用稳定 `fanCode` 映射自维护的 81 番名称/番值表，不直接展示库返回文案；
- **状态恢复**：刷新/断线后用本地重放或服务端快照重建 `TileView` 位姿，不重播全部动画；动画队列清空后调用 `snapToLayout()`；
- **AI / 分析放 Worker**：算番、听牌、向听计算可能瞬间占用主线程，用 Web Worker 承载分析请求，主线程只保留渲染与输入。

### 10.3 8 番起胡与“牌型已成却只能吃”的排查约定

国标麻将（MCR）的合法和牌条件是 **非花牌番数 ≥ 8 番（8 番起胡）**，花牌只参与结算、不计入门槛。规则库的 `legalActions.claimOptions` / `selfDrawAnalysis` 只返回**当前合法**的操作：

- 形和但不足 8 番时，规则库**不会**给出 `win` 选项（`selfDrawAnalysis` 为 `null`），但仍会正常给出吃 / 碰 / 杠选项；
- 这是 MCR 规则本身，不是规则库漏算了和牌。典型例子：`234s 678s 789m` + 暗牌 `1m 2m 88p` 和 `3m`，牌型完整但只有约 4 番（平和、老少副、边张等组合），普通点和/自摸都低于 8 番门槛，只能吃；同一张牌若是抢杠和则叠加 8 番变为 12 番，可以胡。

**界面约定**：当玩家处于响应窗口、存在吃 / 碰 / 杠选项但没有胡选项时，客户端用 `analyzeMcrHand` 对“当前手牌 + 被响应的牌”做一次独立诊断：

- 返回 `below-minimum` → 在悬浮操作区顶部显示提示：`牌型已成，但番数不足 8 番起胡`；
- 返回可和（`ok: true`）但规则库没给胡选项 → 显示异常提示并记录局面，按规则引擎不一致问题排查，不能由 UI 私自造一个“胡”按钮；
- 未成和牌型 → 不额外提示。

**后续排查方案（防止规则库真的漏判）**：

1. 项目内置一致性审计脚本 `npm run audit:rules`（`mahjong-3d-web/scripts/audit-rules.mjs`）：
   - 内置上述“4 番不能胡、抢杠 12 番可胡”回归用例；
   - 用 `createMcrPlayerAdvice` 驱动随机对局，在每个响应窗口和自摸时，用 `analyzeMcrHand` 独立复核规则库给出的选项；
   - 若出现“独立分析已 ≥ 8 番，但规则库没有给出胡选项”，脚本直接失败并输出 seed / 玩家 / 手牌 / 副露 / 和牌张，便于复现；
   - 对“绝张 / 海底 / 杠上开花”等事件番导致的差异只记为 warning，人工抽查。
2. 提交记录必须锁定 `miaoda-game-mcr-mahjong-rules` / `analysis-core` 的精确版本；回归测试与版本号一起更新。
3. 需进一步加严时，用 `MahjongGB`（C++ 黄金基准，见 2D 方案 6.7）生成额外用例做三方差分（规则库 / analysis-core / MahjongGB），差异逐条归档。
4. 任何真实不一致都通过「初始 seed + 操作日志」生成最小复现，优先提交上游或在本地规则适配层隔离，禁止在界面层打补丁绕过规则库。

**房间对局设置：允许不足 8 番起胡（本地娱乐规则）**：

- 创建房间时提供“启用不足 8 番起胡的规则”开关（默认关闭 = 标准国标 8 番起胡），并附带圈风设置；
- 实现方式：用 `patch-package` 给 `analysis-core` 打最小补丁，将两处硬编码的 `8` 改为读取 `globalThis.__MCR_MIN_FAN_THRESHOLD__`（缺省仍为 8，不改标准行为），补丁保存在 `mahjong-3d-web/patches/`，`npm install` 自动应用；
- 客户端 `LocalGateway` 在新建房间/提交操作前根据房间设置写入阈值：标准模式 8，宽松模式 0；规则库据此计算番数、给出胡选项并结算，不在 UI 层绕过规则库；
- 宽松模式下 UI 顶部显示“不足8番可胡”标记；标准模式下“形似和牌但不足 8 番”仍显示解释提示；`npm run audit:rules` 同时回归验证宽松阈值下 4 番手牌可和并可正常结算。


## 11. 服务端同步接口预留

原方案只做了"联机时服务端权威、断线后重建"的概念性约定，没有定义具体接口。下面补齐可落地的客户端接口、传输抽象、消息时序与重连/快照约定，保证后续接入 [service.md](service.md) 服务端时**不需要改场景层和动画层**。

### 11.1 与 service.md 现有协议的映射

现有消息信封为 `{ type, seq, payload }`（见 service.md 第 3 节）。下面复用其消息类型，并标出为同步预留的追加字段：

| 方向 | 现有 type | 现有 payload | 3D 客户端用途 |
|---|---|---|---|
| C→S | `reconnect` | `{ roomId, playerId, token }` | 断线恢复；建议追加 `lastEventSeq`、`protocolVersion`、`rulesetVersion` |
| C→S | `action` | `{ roomId, action, tile }` | 提交牌局操作；建议追加 `clientActionId`、`baseEventSeq`，`tile` 统一改为物理牌 ID（如 `5p:2`） |
| S→C | `room_joined` | `{ roomId, playerId, token, players }` | 保存会话凭证到 `sessionStorage` |
| S→C | `player_view` | `{ roomId, view }` | 更新安全视图与 `legalActions`；建议 `view` 内带 `lastEventSeq`、`deadlineAt`、`rulesetId`、`rulesVersion`、`serverTime` |
| S→C | `action_result` | `{ roomId, ok, error? }` | 操作确认/拒绝；建议回带 `clientActionId`、`eventSeq` 与结构化 `error.code` |
| S→C | `game_event` | `{ roomId, event }` | 驱动 `AnimationDirector`；建议 `event` 带 `eventSeq`、`serverTime` |
| S→C | `room_state` | `{ roomId, state }` | 大厅状态/整局快照，重连或首次加入时重建全部视图 |
| S→C | `error` | `{ code, message }` | 错误展示与重连判断 |

> 表中"建议追加"均为**向后兼容的可选字段**，不改变现有字段语义；正式实现联机时需同步补进 service.md 的协议章节。

### 11.2 客户端统一接口（本地/远程同一套）

场景层不直接接触规则库或 WebSocket，只依赖 `GameGateway`：

```ts
// src/net/protocol.ts
import type {
  McrRoundEvent,
  McrRoundLegalActions,
  McrRoundPlayerView,
} from 'miaoda-game-mcr-mahjong-rules';

export const PROTOCOL_VERSION = 1;
export type RuleEvent = McrRoundEvent;

export interface ClientAction {
  clientActionId: string;   // crypto.randomUUID()，幂等键
  roundId: string;
  type: 'draw' | 'discard' | 'chi' | 'peng' | 'gang' | 'hu' | 'pass' | 'self-draw' | 'kong';
  tileId?: string;          // 物理牌 ID，如 '5p:2'
  option?: unknown;         // 吃/碰/杠选项，原样取自 legalActions
  baseEventSeq: number;     // 构造操作时基于的视图版本，用于冲突检测
}

export interface ActionResult {
  clientActionId: string;
  ok: boolean;
  error?: { code: string; message: string };
  eventSeq?: number;
}

export interface PlayerViewPayload {
  roomId: string;
  roundId: string;
  rulesetId: string;        // 如 'mcr-single-hand-v1'
  rulesVersion: string;     // 规则库与编译配置版本，不匹配拒绝入局
  lastEventSeq: number;
  deadlineAt?: number;      // 需要玩家响应的截止时间（服务器时钟）
  serverTime: number;
  view: McrRoundPlayerView;                    // 服务端按同一 JSON 结构序列化的安全视图
  legalActions: McrRoundLegalActions;          // 只读；UI 只能据此构造操作
}

export type ConnectionState =
  | { status: 'idle' }
  | { status: 'connecting' }
  | { status: 'connected'; rttMs?: number }
  | { status: 'reconnecting'; attempt: number; nextDelayMs: number }
  | { status: 'offline' };

export interface GameGateway {
  readonly mode: 'local' | 'remote';
  init(): Promise<void>;
  getView(): PlayerViewPayload | null;
  submit(action: ClientAction): Promise<ActionResult>;
  onView(cb: (view: PlayerViewPayload) => void): () => void;
  onEvent(cb: (event: RuleEvent) => void): () => void;
  onConnection(cb: (state: ConnectionState) => void): () => void;
  close(): void;
}
```

说明：

- `view`、`legalActions` 的实际类型直接使用 Miaoda 的 `McrRoundPlayerView` / `McrRoundLegalActions`，远程模式要求服务端按同一 JSON 结构序列化，避免两端各造一套协议类型；
- `RuleEvent` 复用 `McrRoundEvent`（`tile-drawn` / `tile-discarded` / `meld-declared` / `claim-window-opened` / `claim-resolved` / `hand-won` / `hand-drawn` 等）；
- **两个实现**：
  - `LocalGateway`：包装 `createMcrRound` / `createMcrRoundPlayerView` / `applyMcrRoundAction` / `projectMcrRoundEvents`，把同步引擎包成 Promise 接口，事件直接回调；
  - `RemoteGateway`：只做协议收发与类型转换，**不跑权威规则**；收到 `player_view`/`room_state` 更新视图，收到 `game_event` 转发给 `AnimationDirector`，收到 `action_result` 结束 pending；
- **`GameSession`** 是会话门面：根据模式装配 Gateway，统一管理 `pending`、输入锁、倒计时、重连和 `snapToLayout()`。

### 11.3 Transport 抽象

```ts
// src/net/Transport.ts
export interface Transport {
  connect(url: string): Promise<void>;
  close(code?: number, reason?: string): void;
  send(raw: string): void;
  onOpen(cb: () => void): () => void;
  onMessage(cb: (raw: string) => void): () => void;
  onClose(cb: (info: { code: number; reason: string; wasClean: boolean }) => void): () => void;
  onError(cb: (err: unknown) => void): () => void;
  readonly state: 'closed' | 'connecting' | 'open' | 'closing';
}
```

- 默认实现 `WebSocketTransport`；
- 预留替换：`MockTransport`（测试/回放）、WebRTC DataChannel、Capacitor 原生桥接、HTTP 长轮询降级；
- 约束：业务代码禁止直接 `new WebSocket`（可在 ESLint 里用 `no-restricted-globals` 拦住），所有网络都走 `Transport`。

### 11.4 操作确认与输入锁时序

```
用户操作
  → InputController（只能从当前 view.legalActions 构造 ClientAction）
  → GameSession.submit(action) → 进入 pending（按钮禁用 / 牌保持抬起）
  → RemoteGateway 发送 action（带 clientActionId、baseEventSeq）
  → service.md 服务端校验并 apply
  → S→C: action_result + game_event(eventSeq...)（可能分别到达）
  → 客户端按 clientActionId 结束 pending；按 eventSeq 排序、去重后交给 AnimationDirector
  → 动画队列播完 → 解锁输入，处理下一个动作
```

- **v1 不做规则预测**：牌面、牌河、副露的位置变化只由服务端确认的 `game_event` 驱动；选中抬牌/按钮高亮等纯视觉反馈可即时，避免"先动再回滚"的抽动。
- **幂等**：网络重试必须复用同一 `clientActionId`，服务端按它去重；`action_result` 必须回带 `clientActionId`。
- **过期操作**：服务端返回 `STALE_VIEW` 或 `ok: false` 时，客户端丢弃 pending 并请求 `resync`，不做本地猜测。
- **提交超时**：`submit()` 超时（建议 8s，可配置）只标记网络异常并提示重连，不自动重试非幂等操作；重连后先拉快照再决定。
- **倒计时**：`deadlineAt` 使用服务器时钟；客户端用 `serverTime - Date.now()` 估算并平滑时钟偏移；归零且 `canPass` 时自动发送 `pass`，最终是否超时以服务端为准。

### 11.5 重连、快照与事件续传

1. 连接断开：`Transport` 按指数退避 + 随机抖动重连（初始 1s、上限 30s，与 service.md 5.3 一致），UI 显示"重连中"并锁定输入；
2. 连接成功后发送 `reconnect { roomId, playerId, token, lastEventSeq, protocolVersion, rulesetVersion }`；
3. 服务端二选一：
   - **增量续传**（推荐）：事件日志仍保留时，按 `eventSeq` 补发遗漏的 `game_event`，再下发最新 `player_view`；
   - **全量快照**（兜底）：直接下发 `room_state` / `player_view`，客户端按快照重建；
4. 客户端 `StateSync` 收到快照后：
   - 清空 `AnimationDirector` 队列与 pending 操作；
   - 取消所有进行中的牌补间；
   - 以物理牌 ID 为 key 复用/创建/销毁 `TileView`；
   - 用 `snapToLayout()` 直接摆到快照位置（不重播整局动画）；
   - 恢复 `legalActions`、倒计时与行动方高亮；
   - 若积压事件需要表现，可 2x/4x 快放或直接跳到当前快照；
5. **版本握手**：`protocolVersion`、`rulesetId`、`rulesVersion` 任一不匹配 → 停止牌局渲染，提示"客户端/服务端版本不一致"并引导更新，拒绝带病同步；
6. **序号与去重**：信封 `seq` 用于连接级去重/乱序检测，`eventSeq` 用于牌局级单调事件序号；丢弃 `eventSeq <= lastEventSeq` 的重复事件，发现跳号则调用 `resync`。

**没有事件续传也能工作**：如果服务端一期只实现全量快照，客户端重连后直接走 `snapToLayout()` 即可；`eventSeq` 与增量续传是后续优化，不阻塞联机上线。

### 11.6 同步相关测试

- `MockTransport` 按脚本回放 `player_view` / `game_event` / `action_result` / `room_state`，断言状态机、输入锁与场景布局一致；
- 断线测试：在 claim window（碰/杠/吃/胡响应期）强制断开 → 重连 → 校验倒计时与 `legalActions` 恢复，且没有重复请求或重复动画；
- 幂等测试：重发同一 `clientActionId` 只产生一次状态变化；
- 快照一致性：全量快照推导的 view 与"旧快照 + 后序事件"推导的 view hash 相同；
- 版本测试：错误 `rulesetVersion` 必须被拒绝并给出明确提示；
- 延迟/乱序测试：人为延迟与乱序时，动画仍按 `eventSeq` 顺序播放，不出现幽灵操作。

### 11.7 主机模式：客户端开放端口作为局域网服务器

**结论**：本方案与"客户端开放端口作为局域网服务器"兼容，但主机端需要一套明确的生命周期和原生能力。总体原则是：**主机客户端 = 玩家之一 + 服务进程宿主**；主机自己的 3D 客户端也走同一套 WebSocket 协议入局，不另开一条"本地直连"捷径。

拓扑：

```
主机客户端设备（同一台手机/电脑）
├── 3D 客户端（GameSession → RemoteGateway → ws://127.0.0.1:<port>）
└── HostBridge ──▶ 本机服务（service.md：监听 0.0.0.0:<port>，房间/规则/快照）

客机 A/B/C：GameSession → RemoteGateway → ws://<主机局域网IP>:<port>
```

#### 宿主运行形态（选一种）

| 形态 | 能否监听端口 | 做法 | 推荐度 |
|---|---|---|---|
| **伴随 Node 服务**（同一设备上跑 service.md 原进程） | ✅ | 主机设备运行 Node.js ≥ 20 的 `server.js`，监听 `0.0.0.0:<port>`；主机客户端连接 `ws://127.0.0.1:<port>`，客机连接 `ws://<主机IP>:<port>` | **首选**：service.md 零改动，规则与快照逻辑完全复用 |
| **App 内嵌服务**（Capacitor App 自己就是服务器） | WebView 本身 ❌ | 用内嵌 Node 运行时（如 nodejs-mobile）或原生 WebSocket 服务插件 + `HostBridge` 暴露 start/stop；规则引擎需能跑在该运行时里 | 体验最好但原生工作量最高；Android 可用，iOS 受后台限制严格 |
| **桌面壳承载**（Electron / Tauri） | ✅ | 主进程/sidecar 启动 Node 服务，页面连接 loopback；打包和调试最省心 | 适合电脑做主机 |
| **纯浏览器 / PWA** | ❌ | 浏览器不能监听端口；只能单机离线（`LocalGateway`）或作为客机（`RemoteGateway`） | 不能当主机 |

> 如果你现在的 service 就是"某台客户端设备运行 Node 服务并开放端口"，那么属于第一行，**协议、规则、快照全部不用改**，只需按下面的 HostBridge/UI 流程把它接起来。

#### HostBridge 接口预留

```ts
// src/host/HostBridge.ts
export interface HostInfo {
  port: number;
  lanIps: string[];          // 局域网 IPv4，如 ['192.168.1.23']
  wsUrlForHost: string;      // ws://127.0.0.1:<port>
  wsUrlsForGuests: string[]; // ws://192.168.1.23:<port>
  roomId?: string;
}

export interface HostBridge {
  start(opts?: { port?: number; dataDir?: string }): Promise<HostInfo>;
  stop(): Promise<void>;
  getStatus(): Promise<{ running: boolean; info: HostInfo | null }>;
  onStatus(cb: (status: { running: boolean; info: HostInfo | null }) => void): () => void;
}
```

Capacitor 原生插件（若选择 App 内嵌服务）：

```ts
// 原生插件方法最小集
interface MahjongHostPlugin {
  startServer(options: { port?: number; dataDir: string }): Promise<{ port: number; lanIps: string[] }>;
  stopServer(): Promise<void>;
  getServerStatus(): Promise<{ running: boolean; port?: number; lanIps: string[] }>;
  addListener(
    eventName: 'serverState',
    listener: (state: { running: boolean; port?: number; lanIps: string[] }) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}
```

#### 主机启动与入局流程

1. 主机点击"创建局域网房间"：
   - 调 `HostBridge.start({ port, dataDir })`；
   - 服务尝试绑定 `0.0.0.0`，端口冲突时自动递增候选端口（如 8080 → 8081 → …）并回传实际端口；
   - 服务加载/新建房间，返回 `{ port, lanIps }`。
2. 主机 UI 展示：`局域网地址：192.168.1.23:8080`、4 位房间号、加入二维码（内容可编码 `ws://192.168.1.23:8080#roomId`），并提示"所有玩家需连接同一 Wi-Fi"。
3. 主机客户端用 `ws://127.0.0.1:<port>` 创建 `RemoteGateway` 并入局，走与客机完全相同的 `join_room` / `room_joined` 流程，拿到自己的 `playerId + token`。
4. 客机通过扫码/手输地址加入；若使用原生客户端还可启用 service.md 的 UDP 发现（纯浏览器不支持 UDP）。
5. 主机退出时弹确认：`HostBridge.stop()` 前先广播房间关闭/完成快照原子写入，再关闭监听；客机收到断线后进入重连提示。
6. 主机切到后台或锁屏：服务是否存活取决于宿主形态（见下），客户端只按第 11.5 节重连与恢复，不假设主机一直在线。

#### 主机 UI 与诊断

- 状态卡：服务运行中 / 已停止 / 端口占用 / 无局域网；
- 显示局域网 IP、端口、房间号、在线玩家与连接状态；
- 一键重新生成二维码（主机 Wi-Fi 切换或 IP 变化后）；
- 诊断提示：未连 Wi-Fi、AP 隔离/ guests 网络、电脑防火墙拦截入站、Android 电池优化、iOS 后台限制；
- "停止房间"需二次确认；主机转让/迁移 v1 不做，服务进程持续运行则房间保持。

#### 单一权威与安全

- **主机客户端在局域网模式不得用本地规则引擎判定牌局**；所有动作（包括主机玩家自己的操作）都必须发给本机服务，由服务端返回 `action_result` 与 `game_event` 后再播放动画；
- 本地规则引擎仅可用于单机离线模式和出牌提示，但不得覆盖服务端视图；
- 服务只面向局域网（不配置公网端口转发/DMZ）；入局需 `playerId + token` 校验，房间可选口令；
- 服务端校验每个 `action` 的来源是房间成员且处于其合法操作范围（`legalActions`），限速并拒绝格式错误消息；
- 客户端不缓存未脱敏的完整牌局状态，快照只保存在主机 App 沙盒 / 用户数据目录。

#### 平台注意事项

- **Android 当主机**：服务需运行在前台服务（Foreground Service）并持有 WakeLock，申请电池优化白名单；权限包含 `INTERNET`、`ACCESS_NETWORK_STATE`、`CHANGE_WIFI_MULTICAST_STATE`（UDP 发现可选）、`FOREGROUND_SERVICE`；Android 17+ 还需本地网络运行时权限（见 client.md）；通知栏常驻"麻将房间运行中"。
- **iOS 当主机**：App 进入后台会被系统挂起，WebSocket 服务随之中断；建议仅在前台主持房间，禁用自动锁屏（Idle Timer），并在 UI 明确提示；长时间对局推荐 Android 或桌面设备当主机；退出前写快照，重连宽限 30s（与 service.md 一致）。
- **端口与防火墙**：默认 8080，可配置；端口占用自动回退并显示实际端口；macOS/Windows 首次监听需允许入站网络；同一 Wi-Fi 的二层隔离（AP Isolation）会导致客机无法访问，UI 给出排查提示。
- **网络切换**：主机 Wi-Fi 切换会更换 LAN IP，但 loopback `127.0.0.1` 不受影响；主机 UI 刷新 IP/二维码，客机按退避策略重连新地址。
- **与 client.md 的关系**：Capacitor 纯 WebView 壳本身不能监听端口；"伴随 Node 服务"沿用 client.md 的部署方式；若要"一个 App 内同时是客户端和服务器"，必须增加 HostBridge 原生插件/内嵌 Node 运行时，这部分属于额外的原生工作。



## 12. 音频与反馈

- **音效清单**：摸牌（短滑）、打牌（清脆落桌）、碰/杠（较闷落桌 + 提示）、吃、和牌（短胜利音 + 番种揭示）、按钮点击、倒计时滴答；
- **实现**：Howler.js 加载 CC0 采样（freesound / 自录），或参考站 WebAudio 程序化合成 UI 声；音频必须在首次 `pointerdown` 解锁（iOS Safari / WKWebView 限制）；
- **立体感**：不做复杂空间音频；按事件类型给轻微左右声道/音量差异即可；
- **触觉**：Capacitor Haptics 可选，打牌/碰杠给轻震；Web 端不支持则忽略；
- **静音与音量**：右上角持久化开关；页面 `visibilitychange` 隐藏时暂停/恢复 AudioContext。


## 13. 性能与移动端适配

### 13.1 预算

| 指标 | 目标 |
|---|---|
| 帧率 | 中端手机 60fps 为优；低端/省电模式 30fps 可接受 |
| DPR | 上限 2；低端或高负载降级到 1.5 / 1.25 |
| 绘制调用 | ≤ 200；牌墙与背面朝上的牌优先用 `InstancedMesh` 合并 |
| 三角面 | ≤ 8–10 万 |
| 纹理 | 牌面图集 2048²、桌面 1024²、其他 ≤ 512²；总显存可控 |
| 阴影 | 默认无 shadowMap，仅假阴影；高画质档才开 1024 软阴影 |
| 动画对象 | 同屏补间对象 ≤ 40；粒子池化，最大 64–100 个 |
| 首屏加载 | JS gzip 目标 < 400KB（Three.js 视 tree-shaking 约 150–180KB gzip）；不下载模型 |

### 13.2 渲染策略

- `requestAnimationFrame` 主循环：`dt = Math.min(dt, 0.05)`，切后台暂停；没动画/没交互时可降频至 30fps 或"脏帧"渲染，省电发热；
- 所有牌共享牌身几何、牌身材质、面片几何与阴影几何；阴影材质按牌单独 clone，以便独立控制离桌时的透明度；
- **牌墙合并**：整副牌 136 张，开局 80+ 张在牌墙且都是牌背 → 用 `InstancedMesh` 画牌墙，摸牌时把该实例隐藏、从池里取一个 `TileView` 飞入；牌河/副露/手牌用普通 Mesh，保证交互和独立动画；
- 避免每帧 `new Vector3/Quaternion`，使用模块级临时对象；`dispose()` 释放几何/材质/纹理；
- 自适应质量：每 2 秒采样平均帧时间，超过阈值先降 DPR，再关粒子，再降到 30fps。

### 13.3 WebGL 稳定性

- 监听 `webglcontextlost`：`preventDefault()`、暂停音频、暂停动画，显示"正在恢复画面"；
- `CanvasTexture` 的源 Canvas 保留在内存（不要 `transferToImageBitmap` 后丢弃），上下文恢复后可重新上传纹理；
- 给 `renderer.getContext().isContextLost()` 做保护，避免恢复前调用 `render()` 报错；
- 入口检测 WebGL2/WebGL：不可用时显示 2D 降级页或提示（可跳转 game-2d 方案）。

### 13.4 Capacitor 适配

- 复用 [client.md](client.md) 的权限配置：iOS `NSLocalNetworkUsageDescription`、Android `usesCleartextTraffic` / 本地网络权限（按 targetSdk）；
- 页面铺满 `safe-area-inset-*`，HUD 不压刘海/手势条；
- WKWebView 的 WebGL 性能足够跑本方案；真机测试 iPhone 与中端 Android；
- 横竖屏切换触发 `resize()` + `fitCamera()`，重新计算布局，并立即渲染一帧（resize 后画布会清空，避免黑屏闪烁）。


## 14. 项目目录结构

```
mahjong-3d-web/
├── index.html
├── package.json
├── vite.config.ts
├── capacitor.config.ts
├── src/
│   ├── main.ts                  # 启动、装配、主循环
│   ├── config/
│   │   └── palette.ts           # 色板、尺寸、动画时长常量
│   ├── rules/
│   │   ├── localEngine.ts       # 包装 miaoda 规则库（createRound/view/apply）
│   │   ├── EventMapper.ts       # 规则事件 → AnimationDirector 指令
│   │   └── analysis.worker.ts   # 向听/算番分析 Worker（可选）
│   ├── net/
│   │   ├── protocol.ts          # 信封、ClientAction、PlayerView、GameGateway
│   │   ├── Transport.ts         # WebSocket 抽象 + MockTransport
│   │   ├── LocalGateway.ts      # 本地规则库 → GameGateway
│   │   ├── RemoteGateway.ts     # 服务端视图/事件 → GameGateway
│   │   ├── GameSession.ts       # pending、输入锁、重连、会话门面
│   │   ├── StateSync.ts         # 快照/续传、snapToLayout、事件去重排序
│   │   └── ReconnectPolicy.ts   # 指数退避 + 抖动
│   ├── host/
│   │   ├── HostBridge.ts        # 伴随 Node 服务 / Capacitor 原生插件：启停与状态
│   │   ├── HostController.ts    # 端口回退、IP/房间号/二维码、保活与生命周期
│   │   └── HostPanel.ts         # 主机 UI：服务状态、局域网地址、诊断提示
│   ├── game/
│   │   ├── TileViewModel.ts     # 纯数据牌视角模型
│   │   └── AnimationDirector.ts # 指令队列、并发控制、跳过/加速
│   ├── scene/
│   │   ├── Renderer.ts          # WebGLRenderer、resize、上下文丢失
│   │   ├── CameraRig.ts         # fitCamera、相机补间
│   │   ├── Lighting.ts          # 灯光 + PMREM 环境贴图
│   │   ├── SkyDome.ts           # 渐变天穹
│   │   ├── Table.ts             # 桌面、木框、风位装饰
│   │   ├── TileFactory.ts       # 共享几何/材质、牌面图集、TileView 构造
│   │   ├── TileView.ts          # 单张牌对象与补间
│   │   ├── LayoutService.ts     # 手牌/牌河/副露/牌墙槽位计算
│   │   └── assets/
│   │       ├── canvasTextures.ts# 木纹、绒布、阴影、牌背
│   │       └── tileAtlas.ts     # 34+8+1 牌面图集
│   ├── anim/
│   │   ├── tween.ts             # 缓动与 TileTween
│   │   └── spring.ts            # 手牌重排/选中抬牌
│   ├── input/
│   │   ├── Picker.ts            # Raycaster 拾取 + 平面落点
│   │   └── PointerController.ts # 点选/拖拽/取消
│   ├── audio/
│   │   └── AudioManager.ts
│   └── ui/
│       ├── Hud.ts               # 按钮、倒计时条、番种面板
│       └── styles.css
├── public/
│   ├── tiles/                   # 可选：CC0 SVG 牌面源
│   └── sounds/                  # CC0 音效
├── tests/
│   ├── rules/                   # 黄金用例（复用 game-2d 测试集）
│   ├── net/                     # MockTransport：协议/重连/幂等/快照一致性
│   ├── host/                    # HostBridge 启停、端口回退、loopback 入局
│   ├── visual/                  # Playwright 截图回归
│   └── e2e/                     # 点选/拖拽/响应窗口流程
└── ios/ android/                # Capacitor 生成
```


## 15. 分阶段里程碑（不以周为单位）

**阶段 1：画面质感打样**
1. 搭 Vite + TS + Three.js 工程，接入 `Renderer`、`CameraRig`、`fitCamera`。
2. 用程序化几何与 Canvas 贴图做出"一张牌 + 一块桌面 + 天穹 + 雾"。
3. 接入 Hemisphere + Key + Rim 灯光与 PMREM 环境贴图，调出参考站那种暖、润、有倒角高光的感觉。
4. 做 1 张牌的假阴影、选中抬起、飞入弧线动画；确认手机浏览器帧率。

**阶段 2：桌面与布局**
1. `TileFactory` 支持完整牌面图集与牌背；`LayoutService` 布局手牌、牌河、副露、牌墙。
2. 手牌 13+1 布局、他家和牌墙牌背；横竖屏自动取景。
3. 用随机假牌数据跑通"洗牌 → 发牌 → 摸一张 → 打一张"的纯表现 Demo。

**阶段 3：规则接入**
1. 接入 `GameSession` + `LocalGateway` / `miaoda-game-mcr-mahjong-rules`；建立 `Map<tileId, TileView>`。
2. `AnimationDirector` 订阅规则事件，完成摸牌、打牌、副露、和牌/流局的表现。
3. 输入只从 `legalActions` 生成；跑通单机一整局（可用 `advance` 快进测试）。
4. 预留 `RemoteGateway` + `Transport`，用 `MockTransport` 跑通 `player_view` / `game_event` / `action_result` 流程（不依赖真实服务端）。

**阶段 4：交互与操作体验**
1. 点选 + 拖拽两种操作模式、幽灵落点、非法操作弹回。
2. 碰/杠/吃/胡响应条与倒计时；抢杠、一炮多响的表现分支。
3. 和牌镜头、番种面板、结算动效与音效。

**阶段 5：性能与打包**
1. 牌墙 `InstancedMesh`、纹理/几何复用、粒子池化、DPR 自适应、30fps 省电策略。
2. WebGL 上下文丢失恢复、无 WebGL 降级、resize 黑屏修复。
3. Capacitor 打包 iOS/Android；按 client.md 配置权限，在真机上测试触摸与音频解锁。
4. Playwright 截图回归与确定性测试钩子固化。

**阶段 6：局域网主机模式**
1. `HostBridge` 接通伴随 Node 服务：启停 service.md、返回端口与局域网 IP、端口冲突自动回退。
2. 主机客户端用 `ws://127.0.0.1:<port>` 入局，客机扫码/输入 `主机IP:端口` 入局；主机与客机共用 `RemoteGateway`，主机播放本地规则引擎仅用于提示。
3. 主机 UI 展示房间号、二维码、在线玩家与网络诊断；验证 Android 前台保活、iOS 前台限制、切后台/断网重连与快照恢复。


## 16. 测试与验收

### 16.1 确定性测试钩子

参考站暴露 `window.__bp` 的做法非常值得抄：

```ts
// 仅开发/测试环境暴露
window.__game = {
  manual(v: boolean) { manualMode = v; },
  advance(seconds: number, fps = 60) {
    const steps = Math.max(1, Math.round(seconds * fps));
    for (let i = 0; i < steps; i++) tick(1 / fps);
    render();
  },
  render() { renderer.render(scene, camera); },
  snapshot() {
    return tiles.map((t) => ({
      id: t.id,
      x: +t.root.position.x.toFixed(3),
      y: +t.root.position.y.toFixed(3),
      z: +t.root.position.z.toFixed(3),
      visible: t.root.visible,
    }));
  },
};
```

用它做：
- **规则-表现一致性测试**：随机种子开局，执行固定动作序列，断言 `AnimationDirector` 结束后各牌位置/朝向符合 `LayoutService` 期望；
- **视觉回归**：Playwright 打开页面、调用 `advance()` 到指定状态后截图，和基线比对；
- **触摸流程**：模拟点选、拖拽、取消、响应窗口倒计时。

### 16.2 验收项

1. 商务级外观：主视角下牌体倒角有连续高光，桌面/牌面/天空色系统一，无"塑料薄片"感；
2. 4 家布局、横竖屏、刘海安全区都不裁切、不重叠；
3. 摸、打、碰、杠、吃、抢杠、一炮多响、和牌、流局均有完整动画且不阻塞下一次合法操作；
4. 任意时刻刷新/重连，能从规则状态直接恢复到正确的牌面布局；`MockTransport` 下的重连/幂等/乱序测试全部通过（见 11.6）；
5. 中端手机 60fps（或低画质 30fps 稳定），无内存持续增长，无 WebGL 上下文丢失后白屏；
6. 首次进入无需下载任何模型/贴图，首屏可快速交互；
7. 点击/拖拽命中准确，触摸误触率可接受（热区 + 屏幕最近兜底）；
8. 规则结果与 MahjongGB 黄金用例一致（复用 game-2d 测试集）；
9. 主机模式：主机客户端开放端口后，客机可通过局域网 IP/二维码加入，主机自己也作为玩家通过 loopback 入局；切后台、熄屏、端口冲突、断网重连均有明确提示且可从快照恢复（见 11.7）。


## 17. 风险与对策

| 风险 | 应对 |
|---|---|
| 风格化质感做成了"廉价塑料" | 严格执行：暖色低饱和色板 + 3 段倒角 + 低粗糙度 + PMREM 环境贴图 + 清漆材质；先做单牌对比调参再铺量 |
| Three.js 版本与参考资料（r128）API 差异 | 不照抄旧版渲染代码：只迁移设计思路（程序化贴图、挤出倒角、PMREM、假阴影、低 FOV、补间），按当前版本 API 重写；固定 Three.js 版本并锁 lockfile |
| Canvas 牌面图集在小尺寸下看不清 | 图集单格 ≥ 256×320，开启 `anisotropy` 与 mipmap；牌面元素留足边距；先真机验证 1x 屏幕可读性 |
| 手机发热/掉帧 | DPR 上限 2 + 自适应降级；无实时阴影；牌墙 InstancedMesh；粒子池化；空闲时降频/脏帧渲染 |
| WebGL 上下文丢失/黑屏 | 监听丢失事件并暂停；保留 Canvas 纹理源；恢复后重传；resize 后立即 `render()` 一帧 |
| 拖拽命中不准、误触 | 增大透明热区；屏幕空间最近点兜底；`setPointerCapture`；处理 `pointercancel` 自动弹回 |
| 规则与动画状态不一致 | 规则层是唯一权威；动画只由规则事件驱动；提供 `snapToLayout()` 在重连/快进后直接对齐 |
| 联机消息乱序/重复/过期操作 | 信封 `seq` + 牌局 `eventSeq` 去重排序；`clientActionId` 幂等；`baseEventSeq` 检测过期并触发 `resync`；按 11.6 做 MockTransport 测试 |
| 宿主客户端无法监听端口 | 纯 WebView 不能监听 TCP：优先用"伴随 Node 服务"（service.md 原样）；必须单 App 内承载时用 HostBridge + 内嵌 Node/原生 WS 插件；纯浏览器只能做客机或离线 |
| 手机当主机遇后台挂起/省电杀进程 | Android 用 Foreground Service + WakeLock + 电池白名单；iOS 明确仅前台主持并提示常亮屏；快照原子落盘 + 30s 重连宽限；长局建议桌面/Android 主机 |
| 主机 Wi-Fi 切换 / IP 变化 / AP 隔离 | Host UI 刷新 IP 与二维码并给排查提示；主机自连走 loopback 不受影响；客机按指数退避重连；v1 不做主机迁移 |
| 无物理导致"不够真" | 麻将牌是桌面滑动为主，脚本化弧线 + 弹簧 + 挤压回弹足够；不引入物理引擎，避免复杂度和性能负担 |
| iOS 音频/本地网络权限问题 | 首次点击解锁 AudioContext；按 client.md 配置 Info.plist 与 AndroidManifest；真机测试权限弹窗流程 |
| 牌面资产版权 | 牌面 SVG 用 CC0 的 `riichi-mahjong-tiles` 或自行绘制；音效选 CC0；保留许可说明 |


## 18. 与现有文档的关系

- [game-2d.md](game-2d.md)：2D 客户端的规则层、RuleAdapter、测试方案与本方案完全共用；本方案只是把 PixiJS 渲染替换为 Three.js 场景。
- [game-3d.md](game-3d.md)：Unity 方案仍可作为"高端/真物理"备选；本方案是新主推的轻量 Web 3D 路线。
- [service.md](service.md)：复用其现有 WebSocket 消息类型、安全视图、房间/重连/快照机制；第 11 节提出的 `eventSeq`、`clientActionId`、`baseEventSeq`、`deadlineAt`、`rulesetVersion`、`lastEventSeq` 等属于向后兼容的追加字段，联机实现时需同步补进 service.md 协议章节。本方案客户端只是新的表现层。
- [client.md](client.md)：Capacitor 权限、iOS 本地网络、Android 明文流量等配置直接沿用；其中"服务端不塞进 App"的结论仅针对纯 WebView 壳——本方案的主机模式以"伴随 Node 服务"为默认（与 client.md 兼容），若要单个 App 内直接开放端口，则按 11.7 增加 HostBridge 原生插件/内嵌 Node 运行时。


**总结**：参考站并没有用什么"高级引擎"，它的核心是 **Three.js r128 + 全程序化几何/贴图 + PMREM 环境反射 + 假阴影 + 手写补间动画 + 低 FOV 自动取景**。把同一套配方迁移到麻将：用倒角象牙牌体、青瓷桌面、暖木边框和程序化牌面图集做质感；用自研 `TileTween` / `Spring` 做摸打碰杠动画；用 `Raycaster + 平面求交` 做触摸交互；规则层直接复用已有的纯 TS MCR 规则库。这样一套代码就能跑浏览器与 iOS/Android，且不牺牲视觉高级感。
