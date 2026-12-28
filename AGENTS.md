# AI Agent 开发约定

## 领域常量必须使用枚举（enum）

本项目中所有具有固定取值集合的领域常量，**禁止在业务代码里硬编码字符串字面量**，必须使用 `enum` 枚举成员。

- 前端枚举统一维护在 `mahjong-3d-web/src/net/enums.ts`
- 服务端枚举统一维护在 `mahjong-server/src/core/enums.ts`
- `ClientActionType`、`RoundPhase`、`ClaimKind`、`MeldKind`、`ErrorCode` 等协议枚举，前后端必须保持同名同值同步修改
- 第三方包只提供字符串字面量联合类型（如 `'sequence' | 'triplet' | 'kong'`、`'discard' | 'wall'`）时，也要在本地 `enums.ts` 中定义对应枚举（如 `DeclaredMeldKind`、`WinEventSource`），业务代码使用枚举成员，不允许直接写字符串

### 错误示例

```ts
option.kind === 'win';
out.push({ kind: 'sequence', tiles: faces });
event: { source: 'discard' };
if (state.phase !== 'discard') return false;
```

### 正确示例

```ts
option.kind === ClaimKind.Win;
out.push({ kind: DeclaredMeldKind.Sequence, tiles: faces });
event: { source: WinEventSource.Discard };
if (state.phase !== RoundPhase.Discard) return false;
```

仅 UI className、端口日志展示文案、玩家可见中文文本等非领域判别值可以保留字符串。

## 原生 APP 逻辑必须打日志

Android 原生壳层（`app/android` 下的 Java 代码）的所有关键逻辑都必须补充日志，方便在真机/模拟器上及时排查问题，**禁止静默吞异常或无日志地跳过关键分支**。

- 统一使用 `NativeLog.log(tag, message)` 记录日志，日志会在 Debug 包的摇一摇调试弹窗中提供「复制 APP 日志」入口
- Web 侧 `debugLog()` 会通过 `MahjongHost` 桥转发到原生日志，涉及启动时序、WebView 生命周期等跨端流程时两边都要记录
- 至少覆盖以下场景：
  - 生命周期与启动流程：`onCreate` 关键阶段、启动屏安装/保活/退出、`onNewIntent`、`onDestroy`
  - WebView 相关：桥接注入、`onPageStarted / onPageCommitVisible / onPageLoaded / onReceivedError`、调试地址切换与恢复内置页面
  - 自动更新：检查开始/结束、请求地址、HTTP 状态与重定向、清单字段、版本比较结果、下载与校验、签名比对、权限申请与拉起安装、跳过/超时/失败原因
  - 权限与其他原生能力：局域网权限、安装未知应用权限、传感器/摇一摇触发等
  - 异常分支：`catch` 中必须记录异常类型与消息（不要仅返回 null/false 或静默回退）
- 日志要包含定位所需的关键上下文（版本号、是否 Debug 包、分支结果、URL/状态码、耗时或阶段标识等），但不要打印密钥、密码、签名文件内容等敏感信息
- 新增或修改原生逻辑时，同步检查日志是否完整，确保通过摇一摇复制日志能还原完整执行链路
