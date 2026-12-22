# 3D 国标麻将客户端技术方案（无服务端）

**目标**：用 Unity + 3DMahjong 动作框架 + 免费可商用资产，做出“动作流畅、逻辑正确、视觉干净”的 3D 麻将客户端。不追求欢乐麻将级别的美术质感，但摸牌、打牌、碰杠的动画手感要到位。


## 1. 总体架构

```
┌─────────────────────────────────────────────────────────────┐
│                    Unity 客户端（C#）                         │
│                                                             │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────┐  │
│  │ 规则层       │  │ 消息总线     │  │ 麻将机（动作层）     │  │
│  │ (流程+GB插件)│→ │ (命令分发)   │→ │ (摸/打/碰/杠动画)   │  │
│  └─────────────┘  └─────────────┘  └─────────────────────┘  │
│                                                             │
│  ┌─────────────────────────────────────────────────────┐    │
│  │ 渲染层：牌模型 + 牌桌 + 光照 + 粒子特效               │    │
│  └─────────────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────────────┘
```

**核心设计原则**（来自 3DMahjong 的架构）：
- 麻将机上的动作（摸牌、打牌、整理牌）与具体麻将规则**完全解耦**
- 规则层只负责“判定合法操作”和“生成动作命令”
- 命令通过消息总线驱动麻将机执行动画
- 动作命令可录制、可重放


## 2. 引擎与框架选型

| 项 | 选择 | 理由 |
|---|---|---|
| 引擎 | **Unity 2022 LTS** | 3D 渲染管线成熟，Asset Store 资源丰富，C# 生态完善 |
| 动作框架 | **3DMahjong**（参考架构） | 命令驱动、动作解耦，直接借鉴其麻将机抽象 |
| 渲染管线 | **URP** | 移动端性能友好，Shader Graph 可做牌面质感 |
| 物理 | **Unity 内置 PhysX** | 麻将牌碰撞、推牌手感需要物理反馈 |
| 动画 | **Animator + Timeline + DOTween** | 摸牌飞入、打牌落桌用 DOTween 补间；牌墙坍塌用物理 |
| 规则引擎 | **MahjongGB C++ 核心（MIT，原生插件）** | 复用成熟开源算番/和牌/向听，不把 81 番翻译成 C# |


## 3. 美术资产方案（无美术团队）

### 3.1 牌模型

**来源**：Meshy AI 的 Mahjong 3D 模型库，CC0 授权，可商用无需署名。

**规格要求**：
- 格式：FBX 或 GLB（Unity 直接导入）
- 面数：单张牌 **200-500 三角面**（144 张同屏约 3-7 万面，移动端可承受）
- 贴图：PBR（Albedo + Normal + Roughness），2K 以内

**需要补的牌**：Meshy 的现成麻将资产可能只覆盖部分花色。万子、筒子、条子、字牌共 34 种牌面，需要检查覆盖度，缺失的用同一模型换贴图解决。

### 3.2 牌面贴图

**来源**：`riichi-mahjong-tiles`（GitCode 镜像），**CC0 公共领域授权**，可商用、可修改、无需署名。

**内容**：万子 1-9、筒子 1-9、条子 1-9、字牌（东南西北中发白）、牌背、空白牌，共 34 张完整牌面。提供 SVG 矢量源文件和 600×800 PNG 导出。

**注意**：这是立直麻将牌面风格（日式配色）。国标麻将牌面图案相同（万筒条+字牌），可以直接使用。如果希望更“国标”风格，用 SVG 源文件改配色即可。

### 3.3 牌桌与场景

**来源**：Unity Asset Store 搜索 “Mahjong Table” 或 “Card Table”，筛选 **Free** 或 **CC0** 授权。或者用 Unity 内置的 Cube/Plane 搭一个简单牌桌，重点放在牌本身。

**务实做法**：牌桌用纯色材质 + 简单木纹贴图（可从 Poly Haven 等 CC0 贴图站获取），不追求复杂场景。


## 4. 动作框架（核心）

### 4.1 命令驱动架构

借鉴 3DMahjong 的设计：

```csharp
// 命令基类
public abstract class MahjongCommand {
    public abstract void Execute(MahjongMachine machine);
}

// 具体命令
public class DrawTileCommand : MahjongCommand {
    public int PlayerIndex;
    public Tile Tile;
    public override void Execute(MahjongMachine machine) {
        machine.AnimateDraw(PlayerIndex, Tile);
    }
}

public class DiscardTileCommand : MahjongCommand {
    public int PlayerIndex;
    public Tile Tile;
    public override void Execute(MahjongMachine machine) {
        machine.AnimateDiscard(PlayerIndex, Tile);
    }
}

public class PengCommand : MahjongCommand {
    public int PlayerIndex;
    public Tile Tile;
    public override void Execute(MahjongMachine machine) {
        machine.AnimatePeng(PlayerIndex, Tile);
    }
}
```

### 4.2 麻将机（动作执行层）

```csharp
public class MahjongMachine : MonoBehaviour {
    public void AnimateDraw(int playerIndex, Tile tile) {
        // 1. 从牌墙取牌
        // 2. DOTween 飞入该玩家手牌区
        // 3. 播放摸牌音效
    }

    public void AnimateDiscard(int playerIndex, Tile tile) {
        // 1. 从手牌区移除
        // 2. DOTween 飞入牌河
        // 3. 播放打牌音效 + 落桌物理
    }

    public void AnimatePeng(int playerIndex, Tile tile) {
        // 1. 从牌河取牌
        // 2. 三张牌飞入副露区
        // 3. 播放碰牌音效 + 粒子特效
    }
}
```

### 4.3 规则适配层（国标）

规则层不直接操作动画，只生成命令：

```csharp
public class GuoBiaoRuleAdapter {
    public List<MahjongCommand> OnPlayerAction(PlayerAction action) {
        var commands = new List<MahjongCommand>();

        if (action.Type == ActionType.Discard) {
            commands.Add(new DiscardTileCommand {
                PlayerIndex = action.PlayerIndex,
                Tile = action.Tile
            });
            // 检查其他玩家是否可以吃碰杠胡
            // 生成对应的提示命令或自动执行命令
        }

        return commands;
    }
}
```

### 4.4 消息总线

用 C# 事件或轻量级 Pub/Sub 实现命令分发：

```csharp
public static class MessageBus {
    public static event Action<MahjongCommand> OnCommand;

    public static void Publish(MahjongCommand cmd) {
        OnCommand?.Invoke(cmd);
    }
}

// 麻将机订阅
void Start() {
    MessageBus.OnCommand += ExecuteCommand;
}

void ExecuteCommand(MahjongCommand cmd) {
    cmd.Execute(this);
}
```


## 5. 物理手感调校

麻将牌的“质感”很大程度来自物理反馈。Unity 内置 PhysX 的默认参数不适合麻将，需要调校。

**参考参数**（来自社区 AB 测试经验，起步值）：

| 参数 | 建议值 | 效果 |
|---|---|---|
| Mass | 0.035 | 有沉坠感但不飞出桌面 |
| Linear Damping | 0.32 | 水平滑行快速衰减 |
| Angular Damping | 0.65 | 抑制旋转“陀螺效应” |
| Bounce Threshold | 0.2 | 低速碰撞不反弹，减少抖动 |
| Friction | 0.85 | 牌堆不整体滑移 |
| Restitution | 0.18 | 轻微回弹，接近真实牌落桌 |

**调校方法**：在 Unity 中建一个测试场景，放几张牌，手动调整 Rigidbody 和 Physics Material 参数，观察落桌、碰撞、推牌效果，直到“看起来像真的麻将牌”。


## 6. 动画实现细节

### 6.1 摸牌动画

- 牌从牌墙位置 **DOTween** 飞入玩家手牌区（0.3-0.5 秒）
- 飞行路径加轻微弧线（`DOTweenPath` 或 `Ease.OutQuad`）
- 到达后触发手牌重新排列（其他牌让位）

### 6.2 打牌动画

- 牌从手牌区飞出，落向牌河
- 落桌时启用 Rigidbody，让物理引擎处理最后一下弹跳
- 音效与落地帧对齐

### 6.3 碰/杠动画

- 三张/四张牌从牌河和手牌区**同时**飞向副露区
- 飞行过程中轻微旋转（`DOTween` 的 `DOLocalRotate`）
- 到达后播放一个短促的粒子特效（Unity 内置 Particle System 即可）

### 6.4 牌墙坍塌（可选，后续迭代）

- 牌墙的牌用 Rigidbody 堆叠
- 摸牌时移除顶部牌，物理引擎自然让剩余牌坍塌
- 需要调高 `Default Solver Iterations` 减少抖动


## 7. 国标麻将规则引擎集成（复用 MahjongGB，不自研 81 番）

### 7.1 结论与边界

- **不自研 81 番与和牌分解**：使用 **MahjongGB** 的 C++ 核心（MIT，`ailab-pku/PyMahjongGB` 仓库内 `MahjongGB/mahjong-algorithm`），通过 Unity 原生插件调用。
- 修正原方案“目前没有成熟开源国标 C# 库，所以要自己写”的结论：确实没有成熟的纯 C# 国标规则库，但 **MahjongGB 的 C++ 核心可直接编译为 iOS 静态库 / Android `.so`**（只依赖标准 C++ 头文件，不使用第三方容器），无需把 81 番翻译成 C#。

| 能力 | 提供方 |
|---|---|
| 81 番算番、和牌分解、番种互斥、向听/听牌/有效牌 | MahjongGB 原生插件 |
| 牌局流程状态机（发牌、摸打、吃碰杠、抢杠、花牌补花、一炮多响、8 番门槛、结算） | C# `GuoBiaoGameFlow` 自写（流程简单，且便于与 Unity 生命周期同步） |
| 动作播放、物理、特效 | `MahjongMachine` + DOTween + PhysX（第 4–6 节） |

### 7.2 不采用的方案

| 方案 | 结论 |
|---|---|
| 纯 C# 重写 81 番 | 不推荐：番种互斥、不拆移、就高不就低等细节多，重写风险高、难验证 |
| `gb-mahjong-js` / `miaoda-game-mcr-*`（TS） | 面向 Node/Web，不能直接作为 Unity 主逻辑；仅在服务端或 WebView 方案中使用 |
| 社区零散 C# MCR 仓库 | 无成熟算番与测试覆盖，不能作为权威规则源 |
| `agari` 等 Rust 立直麻将库 | 规则体系不同，不适用 |

### 7.3 原生插件构建

```
Native/MahjongGB/                    # 固定 commit 的上游 mahjong-algorithm（MIT）
├── fan_calculator.cpp / .h          # 81 番算番、和牌分解
├── shanten.cpp / .h                 # 向听、听牌、有效牌
├── stringify.cpp / .h               # 牌字符串转换（调试/测试可选）
├── tile.h / standard_tiles.h
├── unit_test.cpp                    # 上游用例 → Unity EditMode / CI 黄金测试
└── mj_bridge.h / mj_bridge.cpp      # 新增的稳定 C ABI 桥接
```

- **Android**：NDK + CMake 编译 `fan_calculator.cpp`、`shanten.cpp`（及可选的 `stringify.cpp`）为 `libmahjonggb.so`，产出 `arm64-v8a`（真机）和 `x86_64`（模拟器），放入 `Assets/Plugins/Android/libs/<abi>/`。
- **iOS**：编译为静态库并封装成 `libmahjonggb.xcframework`（真机 arm64 + 模拟器），放入 `Assets/Plugins/iOS/`，在 Unity 导入设置中仅勾选 iOS。
- **C ABI 桥接**：`hand_tiles_t` 内含 `intptr_t` 与定长数组，直接 P/Invoke 容易受 ABI、结构体对齐和 C++ 符号修饰影响。新增 `mj_bridge.cpp`，用 `extern "C"` 暴露扁平接口，内部组装 `calculate_param_t` 后调用 `calculate_fan`：

```cpp
// mj_bridge.h（C ABI）
#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    const unsigned char* standing;   // 立牌 tile_t: 0x11..0x47
    int standingCount;
    const unsigned short* packs;     // pack_t 编码
    int packCount;
    unsigned char winTile;
    int flowerCount;
    int winFlag;                     // WIN_FLAG_* 位掩码
    int seatWind;                    // 0..3 东南西北
    int prevalentWind;
} MjCalcFanInput;

// 返回值：总番（含花牌）；<0 为错误码（张数错误 / 同牌超过 4 张 / 未和牌）
int mj_calc_fan(const MjCalcFanInput* input, unsigned short* fanTableOut);

// 返回值：向听数；<0 为错误码
int mj_shanten(const unsigned char* standing, int standingCount,
               const unsigned short* packs, int packCount);

#ifdef __cplusplus
}
#endif
```

```csharp
// Assets/Scripts/Rules/MahjongNative.cs
using System;
using System.Runtime.InteropServices;

public static class MahjongNative
{
    private const string Lib = "mahjonggb";

    [StructLayout(LayoutKind.Sequential)]
    private struct MjCalcFanInput
    {
        public IntPtr standing;
        public int standingCount;
        public IntPtr packs;
        public int packCount;
        public byte winTile;
        public int flowerCount;
        public int winFlag;
        public int seatWind;
        public int prevalentWind;
    }

    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)]
    private static extern int mj_calc_fan(ref MjCalcFanInput input, [Out] ushort[] fanTable);

    public static int CalcFan(
        byte[] standing, ushort[] packs, byte winTile, int flowerCount,
        int winFlag, int seatWind, int prevalentWind, ushort[] fanTable)
    {
        var hStanding = GCHandle.Alloc(standing, GCHandleType.Pinned);
        var hPacks = GCHandle.Alloc(packs, GCHandleType.Pinned);
        try
        {
            var input = new MjCalcFanInput
            {
                standing = hStanding.AddrOfPinnedObject(),
                standingCount = standing.Length,
                packs = hPacks.AddrOfPinnedObject(),
                packCount = packs.Length,
                winTile = winTile,
                flowerCount = flowerCount,
                winFlag = winFlag,
                seatWind = seatWind,
                prevalentWind = prevalentWind,
            };
            return mj_calc_fan(ref input, fanTable);
        }
        finally
        {
            hStanding.Free();
            hPacks.Free();
        }
    }
}
```

- **编译宏即规则口径**：`fan_calculator.h` 中的 `DISTINGUISH_PURE_SHIFTED_CHOWS`（是否细分一色四步高）、`SUPPORT_BLESSINGS`（是否计天和/地和人）、`SUPPORT_CONCEALED_KONG_AND_MELDED_KONG`（明暗杠）、`KNITTED_STRAIGHT_BODY_WITH_ECS`、`NINE_GATES_WHEN_BLESSING_OF_HEAVEN` 会改变可计番种或番值。项目 fork 一份核心并固定宏配置，与规则说明、测试用例一起版本化，不能随上游默认值漂移。

### 7.4 数据模型映射

| 客户端（C#） | MahjongGB | 说明 |
|---|---|---|
| 牌 `TileId` 0–33 | `tile_t`（uint8） | 万 `0x11`–`0x19`、条 `0x21`–`0x29`、筒 `0x31`–`0x39`、字牌 `0x41`–`0x47`（东南西北中发白）；花牌 `0x51`–`0x58` |
| 副露 / 杠 | `pack_t`（uint16） | 用 `make_pack(offer, type, tile)` 生成；`PACK_TYPE_CHOW / PUNG / KONG`；顺子 `tile` 为中间张；暗杠也放入 `fixed_packs`；加杠用 `promote_pung_to_kong` |
| 手牌 | `hand_tiles_t` | `fixed_packs[5]` + `pack_count` + `standing_tiles[13]` + `tile_count`，满足 `3 × 副露数 + 立牌数 = 13` |
| 算番输入 | `calculate_param_t` | 含手牌、和牌张、花牌数、`win_flag`、圈风、门风；`win_flag` 用 `WIN_FLAG_DISCARD / SELF_DRAWN / LAST_TILE / KONG_INVOLVED / WALL_LAST / INITIAL` 位掩码组合 |
| 算番输出 | `fan_table_t` + 返回值 | `fan_table[fan_t]` 为该番种出现次数；返回值为总番（含花牌）。**非花牌番数 = 总番 − 花牌数**，用于 8 番起胡门槛 |

`fan_t` 枚举索引受编译宏影响，`FanCatalog.cs` 必须与 fork 构建保持一致（建议由脚本从 `fan_calculator.h` 生成，或在单测中断言枚举长度与番值表一致）。

### 7.5 C# 牌局流程（GuoBiaoGameFlow）

- 只做流程，不碰动画：洗牌（随机种子可回放）、发牌、补花、摸打、吃碰杠响应窗口、抢杠、一炮多响、8 番起胡校验、算番与四家零和结算。
- 每次状态变更产出一条命令（第 4 节 `MahjongCommand`），经 `MessageBus` 发给 `MahjongMachine` 执行动画；规则层不直接操作 DOTween / Rigidbody。
- 和牌时调用 `MahjongNative.CalcFan`，用 `fan_table` 生成番种明细；中文番名建议由 C# `FanCatalog.cs` 维护，避免依赖原生侧字符串。
- 无服务端模式下牌墙与全部手牌都在本地：存档采用「初始种子 + 操作日志」重放恢复，不缓存算番结果，防止规则修复后旧档结果不一致。

### 7.6 测试与验收

1. 将 MahjongGB 上游 `unit_test.cpp` 用例移植为 Unity EditMode 测试，断言原生调用返回的总番与番种计数一致。
2. 覆盖 81 番常见与边界牌例：番种互斥、8 番门槛、花牌不计门槛、绝张/杠上开花/抢杠和/海底捞月/妙手回春的 `win_flag` 映射。
3. 随机牌局仿真：校验操作合法性、状态重放一致、四家结算零和。
4. 原生插件平台冒烟：iOS 真机/模拟器、Android arm64/x86_64 各跑一次 `mj_calc_fan` / `mj_shanten`，并检查导出符号与 ABI。


## 8. 项目目录结构

```
Mahjong3D/
├── Native/
│   └── MahjongGB/                     # 固定 commit 的上游 mahjong-algorithm（MIT）
│       ├── fan_calculator.cpp / .h    # 81 番算番、和牌分解
│       ├── shanten.cpp / .h           # 向听、听牌、有效牌
│       ├── tile.h / standard_tiles.h
│       ├── stringify.cpp / .h
│       ├── unit_test.cpp              # 黄金用例来源
│       └── mj_bridge.h / .cpp         # C ABI 桥接
├── Assets/
│   ├── Plugins/
│   │   ├── Android/libs/{arm64-v8a,x86_64}/libmahjonggb.so
│   │   └── iOS/libmahjonggb.xcframework
│   ├── Scripts/
│   │   ├── Core/
│   │   │   ├── MahjongMachine.cs      # 动作执行层
│   │   │   ├── MessageBus.cs          # 命令总线
│   │   │   └── CommandTypes.cs        # 命令定义
│   │   ├── Rules/
│   │   │   ├── GuoBiaoRuleAdapter.cs  # 规则流程 + 生成动作命令
│   │   │   ├── GuoBiaoGameFlow.cs     # 牌局状态机（摸打/吃碰杠/响应/结算）
│   │   │   ├── MahjongNative.cs       # MahjongGB P/Invoke
│   │   │   ├── TileCodec.cs           # 牌编码 ↔ tile_t / pack_t
│   │   │   ├── FanCatalog.cs          # 81 番 code/中文名/番值
│   │   │   └── Tile.cs                # 牌数据结构
│   │   ├── UI/
│   │   │   └── GameHUD.cs             # 操作按钮、提示
│   │   └── Utils/
│   │       └── DOTweenSetup.cs
│   ├── Tests/
│   │   └── Rules/                     # EditMode：unit_test.cpp 移植 + 牌局重放
│   ├── Models/
│   │   └── Tiles/                     # 牌模型 FBX
│   ├── Textures/
│   │   └── TileFaces/                 # 牌面 PNG/SVG
│   ├── Materials/
│   │   └── TileMaterial.mat
│   ├── Scenes/
│   │   └── GameScene.unity
│   └── Prefabs/
│       ├── TilePrefab.prefab
│       └── TablePrefab.prefab
├── Packages/
└── ProjectSettings/
```


## 9. 起步顺序

**第 1 周：环境与资产**
1. 安装 Unity 2022 LTS，创建 3D URP 项目。
2. 从 Meshy 下载麻将 3D 模型（FBX），从 `riichi-mahjong-tiles` 下载牌面 PNG。
3. 在 Unity 中组装一张牌：模型 + 牌面贴图 + Rigidbody + Box Collider。
4. 搭一个简单牌桌（Plane + 木纹材质），放几张牌测试物理落桌效果。

**第 2 周：动作框架**
1. 拉下 3DMahjong 源码，读懂 `MahjongMachine` 和命令类的设计。
2. 在自己的项目中实现简化版：`DrawTileCommand`、`DiscardTileCommand`。
3. 用 DOTween 实现摸牌飞入、打牌落桌的基础动画。
4. 调物理参数，让牌落桌有“沉坠感”。

**第 3 周：规则引擎与集成**
1. 拉取 `ailab-pku/PyMahjongGB` 的 `mahjong-algorithm`，写 `mj_bridge.cpp`，编译 Android `.so` 与 iOS `.xcframework`，跑通 `mj_calc_fan` / `mj_shanten`。
2. 实现 `TileCodec`、`MahjongNative`、`GuoBiaoGameFlow` 简化版：洗牌、摸牌、打牌、碰。
3. 把规则流程生成的命令通过 `MessageBus` 发给 `MahjongMachine`。
4. 跑通一个“单人模拟”：程序自动生成命令，麻将机执行动画。

**第 4 周：完整规则与交互**
1. 补齐 `GuoBiaoGameFlow`：吃/杠/抢杠/一炮多响、花牌补花、8 番起胡门槛、四家结算，以及绝张/杠上开花等 `win_flag` 映射。
2. 移植 `unit_test.cpp` 用例为 Unity EditMode 测试，并加随机牌局重放测试。
3. 加 UI 按钮（摸牌、打牌、碰、杠、胡）与番种明细展示；玩家点击触发规则层。
4. 加音效（摸牌、打牌、碰牌），从 freesound.org 找 CC0 音效；测试完整一局流程。


## 10. 关键风险与应对

| 风险 | 应对 |
|---|---|
| Meshy 模型不覆盖全部 34 种牌面 | 用同一模型换贴图；或从 `riichi-mahjong-tiles` 的 SVG 导出 PNG 贴到模型上 |
| 物理参数调不出“欢乐麻将手感” | 接受“接近真实牌”而非“接近欢乐麻将”；物理是辅助，动画曲线才是主力 |
| 3DMahjong 代码太老（2019）无法直接编译 | 只借鉴架构思路，不直接复制代码；用 Unity 2022 重新实现 |
| 番种计算遗漏 | 直接复用 MahjongGB（MIT），不自研 81 番；用上游 `unit_test.cpp` 与真实牌例做回归测试 |
| 原生插件跨平台编译 / ABI 不一致 | 只暴露 C ABI 桥接（`mj_bridge.h`），不直接导出 C++ 符号；iOS 用 xcframework、Android 覆盖 arm64 + x86_64；真机跑冒烟测试 |
| 第三方规则库编译宏口径与国标表述不一致 | 固定 fork commit 与编译宏（是否细分一色四步高、是否计天地人和等），在 `FanCatalog` 和测试中锁定 8 番门槛、花牌不计门槛等边界 |
| 流程状态机与算番职责混淆 | 算番/向听全交给 MahjongGB；C# 只写 `GuoBiaoGameFlow` 流程与命令生成，避免重复实现番种判定 |
| 移动端性能不足 | 牌模型控制在 500 面以内；关闭实时阴影，用烘焙光照；粒子特效限制数量 |


**总结**：这套方案的核心是**用 3DMahjong 的命令驱动架构做骨架，用 CC0 免费资产做皮肉，用 MahjongGB（MIT）原生插件做规则大脑，用 DOTween + PhysX 调手感**。你不需要会美术，也不需要手写 81 番；主要精力放在物理参数、动画曲线和 `GuoBiaoGameFlow` 流程联调上——这是“像不像麻将”的关键，也是唯一需要手工打磨的部分。