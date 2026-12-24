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
