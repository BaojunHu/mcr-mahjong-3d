# 精致 2D 国标麻将客户端技术方案

**目标**：用 Web 技术栈做一套视觉干净、动画流畅的 2D 国标麻将客户端，打包为 iPhone / Android App。不依赖 3D 模型和物理引擎，全部视觉产出由一个人可控。


## 1. 总体架构

```
┌─────────────────────────────────────────────────────────────┐
│                   Web 客户端（TypeScript）                    │
│                                                             │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────┐  │
│  │ 规则适配层   │  │ 状态管理     │  │ 渲染层               │  │
│  │ (复用MCR规则库)│→ │ (牌局状态)   │→ │ (Canvas/PixiJS)     │  │
│  └─────────────┘  └─────────────┘  └─────────────────────┘  │
│                                                             │
│  ┌─────────────────────────────────────────────────────┐    │
│  │ 动画层：Tween + 粒子 + 音效                           │    │
│  └─────────────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────────────┘
                              │
                    ┌─────────▼─────────┐
                    │ Capacitor 原生壳   │
                    │ (iOS / Android)   │
                    └───────────────────┘
```

**核心设计原则**：
- 规则逻辑与渲染完全分离，**规则计算复用社区成熟开源库，不自研 81 番判定**
- 牌局状态用不可变数据结构，每次操作生成新状态
- 渲染层只读状态，通过 Tween 驱动视觉过渡
- 所有视觉资产为 2D 贴图 + 矢量图形，无 3D 模型


## 2. 技术栈选型

| 项 | 选择 | 理由 |
|---|---|---|
| 语言 | **TypeScript** | 渲染、不可变状态与规则适配层的类型安全 |
| 渲染 | **PixiJS 8** | WebGL 2D 渲染，性能好，API 简洁，生态成熟 |
| 动画 | **GSAP**（或 PixiJS 内置 Ticker + 自写补间） | 时间轴控制精确，缓动函数丰富 |
| 打包 | **Capacitor 6** | Web 代码零改动打包 iOS/Android |
| 构建 | **Vite** | 启动快，HMR 体验好 |
| 音效 | **Howler.js** | 跨平台音频播放，支持移动端自动解锁 |
| 规则引擎 | **miaoda-game-mcr-mahjong-rules + miaoda-game-mcr-mahjong-analysis-core**（纯 TS，MIT） | 复用成熟国标规则库，浏览器 / Capacitor WebView 直接运行，不自研算番 |


## 3. 美术资产方案

### 3.1 牌面贴图

**来源**：`riichi-mahjong-tiles`（GitCode 镜像），**CC0 公共领域授权**，可商用、可修改、无需署名。

**内容**：万子 1-9、筒子 1-9、条子 1-9、字牌（东南西北中发白）、牌背、空白牌，共 34 张完整牌面。提供 **SVG 矢量源文件**和 600×800 PNG 导出。

**使用方式**：
- 直接用 SVG 导入 PixiJS（`@pixi/svg`），任意缩放不失真
- 或导出为 2x/3x PNG 适配高分屏
- 国标牌面图案与立直相同（万筒条+字牌），直接可用；如需调整配色，改 SVG 源文件即可

### 3.2 牌桌背景

**来源**：Poly Haven（CC0 贴图站）搜索 “wood table” 或 “felt”，下载 2K 贴图作为牌桌底图。或用 CSS 渐变 + 噪点纹理做简洁牌桌，不追求复杂场景。

### 3.3 UI 元素

按钮、边框、图标用 **SVG 手写**或从 **Lucide**（ISC 许可）等开源图标库选取。不需要美术团队，矢量图形用代码生成即可。

### 3.4 音效

**来源**：freesound.org 搜索 “mahjong tile”“card slide”“click”，筛选 CC0 授权。需要的基础音效：
- 摸牌（短促滑动声）
- 打牌（落桌清脆声）
- 碰/杠（稍重的落桌声 + 短促提示音）
- 和牌（胜利音效）


## 4. 渲染层设计（PixiJS）

### 4.1 场景结构

```
Stage
├── BackgroundLayer        # 牌桌背景
├── WallLayer              # 牌墙（剩余牌堆）
├── DiscardLayer           # 牌河（各玩家弃牌）
├── MeldLayer              # 副露区（吃碰杠）
├── HandLayer              # 当前玩家手牌
├── OtherHandsLayer        # 其他玩家手牌（牌背）
├── UILayer                # 按钮、提示、分数
└── EffectLayer            # 粒子、飘字特效
```

### 4.2 牌精灵（TileSprite）

每张牌是一个 `Container`，包含：
- 牌面 `Sprite`（贴图）
- 牌背 `Sprite`（牌背贴图）
- 选中高亮 `Graphics`（可选）

```typescript
class TileSprite extends Container {
  private face: Sprite;
  private back: Sprite;
  private tileId: number;

  constructor(tileId: number, faceTexture: Texture, backTexture: Texture) {
    super();
    this.tileId = tileId;
    this.face = new Sprite(faceTexture);
    this.back = new Sprite(backTexture);
    this.addChild(this.face, this.back);
    this.setFaceUp(false);
  }

  setFaceUp(up: boolean) {
    this.face.visible = up;
    this.back.visible = !up;
  }
}
```

### 4.3 手牌布局

当前玩家手牌横向排列，摸到的牌与手牌之间留小间隙：

```typescript
function layoutHand(tiles: TileSprite[], startX: number, y: number, gap: number) {
  tiles.forEach((tile, i) => {
    tile.x = startX + i * (tile.width + gap);
    tile.y = y;
  });
}
```

其他玩家手牌用牌背小尺寸显示在屏幕边缘，只显示数量。


## 5. 动画设计（GSAP）

### 5.1 摸牌动画

```typescript
function animateDraw(tile: TileSprite, fromX: number, fromY: number, toX: number, toY: number) {
  tile.x = fromX;
  tile.y = fromY;
  tile.setFaceUp(false);

  gsap.to(tile, {
    x: toX,
    y: toY,
    duration: 0.35,
    ease: 'power2.out',
    onComplete: () => tile.setFaceUp(true),
  });
}
```

### 5.2 打牌动画

```typescript
function animateDiscard(tile: TileSprite, toX: number, toY: number) {
  gsap.to(tile, {
    x: toX,
    y: toY,
    duration: 0.3,
    ease: 'power2.in',
    onComplete: () => {
      // 落桌轻微缩放反馈
      gsap.fromTo(tile.scale, { x: 1.05, y: 0.95 }, { x: 1, y: 1, duration: 0.15 });
    },
  });
}
```

### 5.3 碰/杠动画

三张/四张牌同时飞向副露区，带轻微旋转和错峰：

```typescript
function animatePeng(tiles: TileSprite[], targetX: number, targetY: number) {
  tiles.forEach((tile, i) => {
    gsap.to(tile, {
      x: targetX + i * 40,
      y: targetY,
      rotation: 0,
      duration: 0.4,
      delay: i * 0.05,
      ease: 'back.out(1.7)',
    });
  });
}
```

### 5.4 和牌特效

- 手牌整体高亮（`tint` 或叠加发光 Sprite）
- 屏幕中央飘出“和牌”文字 + 番种列表
- 粒子特效（PixiJS 粒子或简单 Graphics 扩散圆）

### 5.5 动画与状态解耦

所有动画由状态变化触发，动画本身不修改状态：

```typescript
// 状态变更 → 触发动画
state.on('tileDiscarded', (playerIndex, tile) => {
  const sprite = findTileSprite(tile.id);
  animateDiscard(sprite, discardPosition.x, discardPosition.y);
});
```


## 6. 国标麻将规则引擎（复用成熟开源库，不自研算番）

国标麻将即 **MCR（Mahjong Competition Rules，国际麻将竞赛规则）**：81 个番种、8 番起胡、五大计番原则（不重复、不拆移、不得相同、就高不就低、套算一次）。规则层不再手写，直接复用社区成熟库；客户端只保留一层薄的 `RuleAdapter` 做数据与事件映射。

### 6.1 能力边界

| 能力 | 是否由规则库提供 | 说明 |
|---|---|---|
| 和牌判断、手牌分解、81 番算番 | ✅ | 含番种互斥与 8 番起胡判定 |
| 向听数、听牌、有效牌、舍牌建议 | ✅ | 用于听牌提示、托管、复盘 |
| 牌局状态机（发牌、摸打、吃碰杠、抢杠、花牌补花、一炮多响、结算） | 部分提供 | 纯 TS 库已提供完整状态机与安全视图；MahjongGB 只提供算番/向听，流程需自写 |
| 动画、渲染、音效、交互 | ❌ | 本方案第 4、5 节，属于客户端职责 |

### 6.2 选型对比

| 库 | 语言 / 形态 | 能力 | 许可 | 成熟度与注意点 | 定位 |
|---|---|---|---|---|---|
| **miaoda-game-mcr-mahjong-rules + miaoda-game-mcr-mahjong-analysis-core** | 纯 TypeScript，零依赖，浏览器可用 | 单局与 16 局状态机、合法操作、玩家安全视图、重放恢复、81 番算番、向听/有效牌/舍牌建议、四家结算 | MIT | 能力强但**年轻**：v0.3.x（2026-08 发布，截至调研时周下载约 90，npm 元数据无公开仓库链接），必须锁死精确版本并做契约测试 | **2D 客户端首选**：WebView / 浏览器直接运行 |
| **MahjongGB**（`ailab-pku/PyMahjongGB` 内 `mahjong-algorithm`） | C++ 核心（无第三方依赖）+ Python 绑定 | 81 番算番、和牌分解、向听/听牌/有效牌，自带 `unit_test.cpp` | MIT | 成熟：Botzone 国标麻将竞赛常用，2016–2023 持续维护；可编译为 iOS/Android 原生库或 WASM | **权威基准**：黄金测试集来源，离线兜底 / WASM 方案 |
| **gb-mahjong-js** | Node.js + 本地 C++ bridge（封装 GB-Mahjong） | 算番、听牌、和牌、向听 | MIT | 仅 Node 环境可直接用，依赖本机二进制；不可直接在 WebView 里跑 | **Node 服务端**（见 `service.md`）可用 |
| （排除）agari、@kobalab/majiang-core、mahjong-calc 等 | Rust / TS | 日本立直麻将 | — | 规则体系不同 | **不可用于国标 / MCR** |

### 6.3 集成架构与双模式

```
UI / 输入 ──▶ RuleAdapter ──┬──▶ 本地权威引擎（miaoda TS：rules + analysis）
                            ├──▶ 联机模式：Node 服务端权威（gb-mahjong-js / MahjongGB）
                            └──▶ 校验引擎：MahjongGB（WASM），仅 CI 差分测试

规则动作 / 事件 ──▶ GameState（不可变） ──▶ 渲染与动画（第 4、5 节）
```

- **单机 / 离线模式**：TS 规则引擎直接跑在 Capacitor WebView 内，状态保存在客户端内存或本地存档。`McrRoundState` 含牌墙顺序与所有手牌，只能存在于引擎内部，不得直接传给视图层。
- **联机模式**：权威状态在 Node 服务端（见 `service.md`）。客户端只接收与 `McrRoundPlayerView` 同构的安全视图（自己的手牌、公开副露与牌河、他家手牌数量、`legalActions`），本地引擎仅用于出牌提示与预判，最终结果以服务端为准，避免双权威不一致。
- **输入约束**：所有操作参数（如 `tileId`、`claim option`）必须原样取自当前玩家的 `legalActions`，不要自己重建或重排物理牌 ID。

```typescript
import {
  createMcrRound,
  createMcrRoundPlayerView,
  applyMcrRoundAction,
  projectMcrRoundEvents,
} from 'miaoda-game-mcr-mahjong-rules';

let state = createMcrRound({
  playerIds: ['p0', 'p1', 'p2', 'p3'],
  seed: 20261221,
  roundWind: 'E',
});

const viewerId = state.activePlayerId;
const view = createMcrRoundPlayerView(state, viewerId);

const result = applyMcrRoundAction(state, {
  type: 'discard',
  playerId: viewerId,
  tileId: view.legalActions.discardTileIds[0],
});

if (result.ok) {
  state = result.state;
  // 只把对当前玩家可见的事件交给动画层（隐藏他家摸牌牌面）
  const visibleEvents = projectMcrRoundEvents(result.events, viewerId);
  // visibleEvents → 第 5 节的动画触发函数
}
```

### 6.4 RuleAdapter 适配层

第三方库不能散落在组件中，统一收口到 `src/rules/`：

| 适配事项 | 做法 |
|---|---|
| 牌编码 | 客户端内部牌编号 ↔ 引擎物理牌 ID（如 `5p:2`）或 MahjongGB `tile_t`（万 `0x11`–`0x19`、条 `0x21`–`0x29`、筒 `0x31`–`0x39`、字牌 `0x41`–`0x47`、花牌 `0x51`–`0x58`） |
| 事件映射 | 引擎事件 `tile-drawn` / `tile-discarded` / `meld-declared` / `claim-window-opened` / `claim-resolved` / `hand-won` / `hand-drawn` → 客户端动画事件 |
| 番名规范化 | 第三方番名与通用叫法不一致（如该库用“四风会 / 小四风会”，国标通用叫法为“大四喜 / 小四喜”）；UI 用稳定 `fanCode` + 自维护的 81 番名称/分值表，不直接展示第三方文案 |
| 规则口径 | 明确 8 番起胡门槛不含花牌；花牌 1 番/张仅参与结算；绝张、杠上开花、抢杠、海底/妙手回春等通过引擎事件映射到对应标志 |
| 版本锁定 | `package.json` 使用精确版本（不加 `^`），提交 lockfile；封装接口只暴露 `createRound / getPlayerView / applyAction / analyzeHand / settle`，便于日后整体替换 |

### 6.5 服务端与校验引擎

- 联机模式下，服务端可直接用 `gb-mahjong-js`（Node 可用）或编译 MahjongGB 原生模块作为权威算番器。
- 客户端 CI 中把 MahjongGB 的 `unit_test.cpp` 用例与真实牌例转成黄金测试集，对 TS 引擎做差分校验：总番、番种集合、8 番门槛、结算零和必须一致。可选将 MahjongGB 编译为 WASM 作为 CI 里的独立参照实现。
- MahjongGB 的编译宏会影响规则口径（如是否细分一色四步高、是否计天地人和、是否启用明暗杠等）。项目需固定 fork / commit 与宏配置，并在规则说明和测试中锁定，不能随上游默认值漂移。

### 6.6 需自写的最小部分

- `RuleAdapter` 与牌编码转换。
- 联机模式下的超时托管（引擎不带时钟，超时由宿主提交 `pass-claim`）、断线重连快照（`restoreMcrRoundState` / `replayMcrRound`）、房间与座位管理。
- UI 展示、音效、动画映射；这些与规则计算解耦，可独立迭代。

### 6.7 测试与验收

1. **黄金用例**：覆盖高频番种（平和、碰碰和、清一色、七对、十三幺等）、特殊牌型（全不靠、组合龙、七星不靠）、番种互斥、边/坎/单钓、绝张、杠上开花、抢杠等。
2. **差分测试**：随机生成大量手牌与动作序列，TS 引擎 vs MahjongGB / 服务端算番器比对；总番与番种集合一致（番名差异走映射表），差异必须逐条归档。
3. **状态机重放**：状态 JSON 序列化 → `restoreMcrRoundState` / `replayMcrRound` 结果一致；非法操作被拒绝且不改变状态。
4. **安全视图**：断言玩家视图不包含牌墙顺序、他家暗牌；UI 快照测试只展示该玩家可见信息。
5. **边界**：7 番不能胡、8 番可胡；花牌不计入 8 番门槛；结算四家分数零和。
6. **性能**：算番/向听在主线程造成掉帧前移入 Web Worker，动画帧率不受影响。


## 7. 项目目录结构

```
mahjong-2d/
├── index.html
├── package.json
├── vite.config.ts
├── capacitor.config.ts
├── src/
│   ├── main.ts                 # 入口
│   ├── game/
│   │   ├── Tile.ts             # 牌数据结构
│   │   └── GameState.ts        # 客户端渲染状态（只读）
│   ├── rules/
│   │   ├── RuleAdapter.ts      # 规则库统一入口（联机/离线切换）
│   │   ├── tileCodec.ts        # 牌编码与物理牌 ID 映射
│   │   ├── fanCatalog.ts       # 81 番 code/中文名/番值表
│   │   ├── EventMapper.ts      # 规则事件 → 动画事件
│   │   └── engine/             # 规则库依赖与封装（锁版本）
│   ├── render/
│   │   ├── Scene.ts            # PixiJS 场景初始化
│   │   ├── TileSprite.ts       # 牌精灵
│   │   ├── HandLayout.ts       # 手牌布局
│   │   └── EffectLayer.ts      # 粒子/飘字
│   ├── anim/
│   │   └── Animations.ts       # GSAP 动画函数
│   ├── audio/
│   │   └── SoundManager.ts     # Howler.js 音效
│   └── ui/
│       └── HUD.ts              # 按钮、提示
├── public/
│   ├── tiles/                  # 牌面 SVG/PNG
│   ├── sounds/                 # 音效
│   └── table-bg.png            # 牌桌背景
├── tests/
│   └── rules/                  # 黄金用例、重放测试、差分测试
└── ios/ android/               # Capacitor 生成
```


## 8. 起步顺序

**第 1 周：渲染基础**
1. `npm create vite@latest mahjong-2d -- --template vanilla-ts`，安装 `pixi.js`、`gsap`、`howler`，以及规则库 `miaoda-game-mcr-mahjong-rules`、`miaoda-game-mcr-mahjong-analysis-core`（精确锁版本）。
2. 下载 `riichi-mahjong-tiles` 的 SVG/PNG，放入 `public/tiles/`。
3. 在 PixiJS 中渲染一张牌，验证贴图加载和缩放。
4. 渲染一整副手牌（14 张），实现横向布局。

**第 2 周：动画与交互**
1. 用 GSAP 实现摸牌飞入、打牌落桌动画。
2. 实现点击牌选中/取消选中（`pointerdown` 事件）。
3. 实现碰/杠动画（多牌错峰飞入）。
4. 加基础音效（摸牌、打牌）。

**第 3 周：规则接入与状态联动**
1. 封装 `RuleAdapter`：`createMcrRound`、`createMcrRoundPlayerView`、`applyMcrRoundAction` 及牌编码转换。
2. 接入规则事件流，把 `tile-drawn` / `tile-discarded` / `meld-declared` / `claim-resolved` 映射为动画事件。
3. 只从 `legalActions` 构造操作，跑通单人模拟一局（摸、打、碰、杠、胡）。

**第 4 周：番种展示与打包**
1. 接入 `analysis-core`：展示和牌番种明细、8 番起胡校验与四家结算；UI 使用 `fanCatalog.ts` 映射番名。
2. 导入 MahjongGB `unit_test.cpp` 用例做黄金测试与差分校验（见 6.7）。
3. 加 HUD（摸牌/打牌/碰/杠/胡按钮）。
4. `npx cap init`，`npx cap add ios` / `android`，配置本地网络权限（如需要），真机测试动画流畅度。


## 9. 关键风险与应对

| 风险 | 应对 |
|---|---|
| SVG 在 PixiJS 中渲染性能不佳 | 预导出 2x/3x PNG，运行时用 PNG |
| GSAP 在移动端掉帧 | 限制同时动画数量；用 `will-change` 和图层分离；必要时降级为 CSS transition |
| 第三方规则库版本漂移或停更（0.x） | 精确锁版本 + `RuleAdapter` 隔离 + 黄金/差分测试；保留 MahjongGB（WASM 或服务端）作为兜底 |
| 第三方番名/规则口径与国标通用叫法不一致 | UI 用 `fanCode` 映射自维护的 81 番表；固定 MahjongGB 编译宏并用测试锁定 8 番门槛、花牌不计门槛等边界 |
| 联机双权威导致结果不一致 | 以服务端为唯一权威，客户端本地引擎只做提示；客户端只消费安全视图与 `legalActions` |
| 算番/向听造成主线程掉帧 | 复杂分析移入 Web Worker，动画层与规则层通过事件解耦 |
| Capacitor 打包后音频不播放 | Howler.js 需要用户首次点击后解锁音频；在启动页加“点击开始” |
| 牌面贴图授权问题 | `riichi-mahjong-tiles` 是 CC0，可放心商用；Poly Haven 贴图也是 CC0 |


**总结**：这套方案的全部视觉产出是 **SVG/PNG 贴图 + GSAP 补间动画 + 少量粒子特效**，牌面/牌桌/音效均用 CC0 素材，一个人完全可控。**规则层直接复用成熟开源库（2D 客户端用纯 TS 的 MCR 规则与分析引擎，服务端用 `gb-mahjong-js`，CI 用 MahjongGB 做黄金校验）**，不再自研 81 番；主要精力放在 `RuleAdapter` 接入、动画调校和真机体验上。渲染层用 PixiJS 的 2D 能力足够支撑“干净、流畅、不寒酸”的视觉目标。