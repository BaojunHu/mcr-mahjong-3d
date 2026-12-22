# 局域网国标麻将服务端技术文档

**版本**：1.0  
**运行环境**：Node.js >= 20（ES Modules）  
**部署形态**：单进程，运行于手机/电脑，局域网内可访问  
**核心职责**：房间管理、牌局状态机、番种计算、断线重连、对局快照持久化


## 1. 总体架构

```
┌─────────────────────────────────────────────────────────────┐
│                      服务端进程（Node.js）                    │
│                                                             │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────┐  │
│  │ WebSocket   │  │ UDP 发现     │  │ 房间管理器           │  │
│  │ 服务 (ws)   │  │ (dgram)     │  │ (rooms Map)         │  │
│  └──────┬──────┘  └──────┬──────┘  └──────────┬──────────┘  │
│         │                │                    │              │
│         └────────────────┴────────────────────┘              │
│                          │                                   │
│                    ┌─────▼─────┐                             │
│                    │ 牌局引擎   │                             │
│                    │ (状态机)   │                             │
│                    └─────┬─────┘                             │
│                          │                                   │
│                    ┌─────▼─────┐                             │
│                    │ 快照持久化 │                             │
│                    │ (原子写入) │                             │
│                    └───────────┘                             │
└─────────────────────────────────────────────────────────────┘
```

**通信协议**：WebSocket（主通道，JSON 消息）+ UDP 广播（局域网发现）  
**持久化**：每房间一个 JSON 快照文件，原子写入  
**并发模型**：单线程事件循环，房间内逻辑同步执行，无多线程竞争


## 2. 目录结构

```
mahjong-server/
├── package.json
├── server.js                 # 入口：启动 WS + UDP
├── src/
│   ├── roomManager.js        # 房间生命周期管理
│   ├── gameEngine.js         # 牌局状态机（发牌/摸打/吃碰杠/和牌）
│   ├── fanCalculator.js      # 番种计算（可调用 gb-mahjong-js）
│   ├── snapshot.js           # 原子写入/读取快照
│   ├── protocol.js           # 消息类型定义与校验
│   └── discovery.js          # UDP 局域网发现
├── data/
│   └── rooms/                # 快照文件存储目录
│       └── <roomId>.json
└── logs/
```


## 3. 消息协议

所有 WebSocket 消息为 JSON 文本帧，格式：

```json
{
  "type": "消息类型",
  "seq": 123,
  "payload": { }
}
```

### 3.1 客户端 → 服务端

| type | payload | 说明 |
|---|---|---|
| `discover` | `{}` | 请求房间列表（也可通过 UDP 发现） |
| `create_room` | `{ name, playerName }` | 新建房间，创建者自动成为房主 |
| `join_room` | `{ roomId, playerName }` | 加入指定房间 |
| `reconnect` | `{ roomId, playerId, token }` | 断线重连，恢复会话 |
| `leave_room` | `{ roomId }` | 主动离开房间 |
| `ready` | `{ roomId }` | 准备开始 |
| `action` | `{ roomId, action, tile }` | 牌局操作：`draw`/`discard`/`chi`/`peng`/`gang`/`hu`/`pass` |

### 3.2 服务端 → 客户端

| type | payload | 说明 |
|---|---|---|
| `room_list` | `{ rooms: [...] }` | 全量房间列表（连接时、变更时广播） |
| `room_created` | `{ roomId, room }` | 房间创建成功（仅创建者） |
| `room_joined` | `{ roomId, playerId, token, players }` | 加入成功，返回身份凭证 |
| `room_state` | `{ roomId, state }` | 牌局状态快照（重连/加入时下发） |
| `player_view` | `{ roomId, view }` | 该玩家可见的牌局视图（手牌+公共信息） |
| `action_result` | `{ roomId, ok, error? }` | 操作确认/拒绝 |
| `game_event` | `{ roomId, event }` | 牌局事件广播（摸牌/打牌/吃碰杠/和牌） |
| `error` | `{ code, message }` | 错误 |

### 3.3 身份凭证

加入房间时服务端生成 `playerId`（UUID）和 `token`（随机字符串）。客户端存入 `sessionStorage`，重连时携带。


## 4. 房间管理器（roomManager.js）

### 4.1 数据结构

```javascript
// rooms: Map<roomId, Room>
Room = {
  id: string,              // 4位短ID（字母数字）
  name: string,
  hostPlayerId: string,
  createdAt: number,
  maxPlayers: 4,
  status: 'waiting' | 'playing' | 'finished',
  players: Map<playerId, Player>,
  gameState: GameState | null,   // 牌局进行中时有值
  cleanupTimer: Timeout | null,  // 房间空闲清理定时器
}

Player = {
  id: string,
  name: string,
  token: string,
  seat: 0 | 1 | 2 | 3,     // 座位号
  connected: boolean,
  disconnectTimer: Timeout | null,  // 断线宽限定时器
}
```

### 4.2 房间创建

```javascript
function createRoom(name, hostPlayerName) {
  const roomId = generateShortId(); // 如 "A3F7"
  const playerId = crypto.randomUUID();
  const token = crypto.randomBytes(16).toString('hex');

  const room = {
    id: roomId,
    name: name || `房间 ${roomId}`,
    hostPlayerId: playerId,
    createdAt: Date.now(),
    maxPlayers: 4,
    status: 'waiting',
    players: new Map(),
    gameState: null,
    cleanupTimer: null,
  };

  room.players.set(playerId, {
    id: playerId,
    name: hostPlayerName,
    token,
    seat: 0,
    connected: true,
    disconnectTimer: null,
  });

  rooms.set(roomId, room);
  broadcastRoomList();
  return { roomId, playerId, token };
}
```

### 4.3 房间列表广播

```javascript
function broadcastRoomList() {
  const list = Array.from(rooms.values())
    .filter(r => r.status !== 'finished')
    .map(r => ({
      id: r.id,
      name: r.name,
      playerCount: r.players.size,
      maxPlayers: r.maxPlayers,
      status: r.status,
      createdAt: r.createdAt,
    }));

  const msg = JSON.stringify({ type: 'room_list', payload: { rooms: list } });
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(msg);
    }
  });
}
```

**触发时机**：房间创建、玩家加入/离开、房间销毁、玩家断线/重连。


## 5. 断线重连机制

### 5.1 服务端：延迟清理

客户端 WebSocket 关闭时，**不立即移除玩家**，而是启动宽限定时器。

```javascript
// 在 ws.on('close') 中
function handleDisconnect(ws) {
  const { roomId, playerId } = ws.session || {};
  if (!roomId || !playerId) return;

  const room = rooms.get(roomId);
  if (!room) return;

  const player = room.players.get(playerId);
  if (!player) return;

  player.connected = false;

  // 启动 30 秒宽限
  player.disconnectTimer = setTimeout(() => {
    // 宽限期满仍未重连 → 真正移除
    room.players.delete(playerId);
    if (room.players.size === 0) {
      destroyRoom(roomId);
    } else {
      if (room.hostPlayerId === playerId) {
        // 转移房主
        room.hostPlayerId = room.players.keys().next().value;
      }
      broadcastRoomList();
    }
  }, 30000);

  broadcastRoomList();
}
```

### 5.2 服务端：重连处理

```javascript
function handleReconnect(ws, payload) {
  const { roomId, playerId, token } = payload;
  const room = rooms.get(roomId);

  if (!room) {
    sendError(ws, 'ROOM_NOT_FOUND', '房间不存在或已销毁');
    return;
  }

  const player = room.players.get(playerId);
  if (!player || player.token !== token) {
    sendError(ws, 'INVALID_CREDENTIALS', '身份凭证无效');
    return;
  }

  // 取消清理定时器
  if (player.disconnectTimer) {
    clearTimeout(player.disconnectTimer);
    player.disconnectTimer = null;
  }

  player.connected = true;
  ws.session = { roomId, playerId };

  // 下发该玩家的牌局视图
  if (room.gameState) {
    const view = buildPlayerView(room.gameState, playerId);
    send(ws, 'player_view', { roomId, view });
  } else {
    send(ws, 'room_state', { roomId, state: buildLobbyState(room) });
  }

  broadcastRoomList();
}
```

### 5.3 客户端：自动重连（伪代码）

```javascript
let reconnectAttempts = 0;
const MAX_BACKOFF = 30000;

function connect() {
  ws = new WebSocket(`ws://${host}:${port}`);

  ws.onclose = () => {
    const delay = Math.min(1000 * Math.pow(2, reconnectAttempts), MAX_BACKOFF);
    reconnectAttempts++;
    setTimeout(connect, delay);
  };

  ws.onopen = () => {
    reconnectAttempts = 0;
    const saved = sessionStorage.getItem('mahjong_session');
    if (saved) {
      const { roomId, playerId, token } = JSON.parse(saved);
      send({ type: 'reconnect', payload: { roomId, playerId, token } });
    }
  };
}
```

**退避策略**：指数退避，初始 1s，最大 30s，带随机抖动防止多客户端同时重连冲击。


## 6. 对局快照持久化

### 6.1 原子写入（核心）

直接 `fs.writeFile` 存在半截文件风险：进程在“截断旧文件”和“写入新内容”之间被杀，会留下无法解析的残缺 JSON。必须用**临时文件 + fsync + rename**。

```javascript
// snapshot.js
import fs from 'node:fs/promises';
import path from 'node:path';

const DATA_DIR = path.resolve('./data/rooms');

export async function saveSnapshot(roomId, state) {
  await fs.mkdir(DATA_DIR, { recursive: true });

  const target = path.join(DATA_DIR, `${roomId}.json`);
  const tmp = path.join(DATA_DIR, `.${roomId}.json.${process.pid}.${Date.now()}.tmp`);

  const text = JSON.stringify(state, null, 2);

  let handle;
  try {
    handle = await fs.open(tmp, 'w', 0o600);
    await handle.writeFile(text, 'utf8');
    await handle.sync();          // 强制刷盘，确保数据落到物理存储
    await handle.close();
    handle = undefined;

    await fs.rename(tmp, target); // 同分区 rename 是原子操作
  } catch (err) {
    if (handle) await handle.close().catch(() => {});
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}
```

**关键点**：
- 临时文件必须与目标文件**同目录**（同文件系统），否则 `rename` 可能退化为复制+删除，失去原子性。
- `handle.sync()` 不可省略，否则断电后可能读到空文件（元数据落盘但数据还在页缓存）。
- 临时文件名带 `pid` 和 `Date.now()`，避免多进程/并发写冲突。

### 6.2 读取与损坏兜底

```javascript
export async function loadSnapshot(roomId) {
  const target = path.join(DATA_DIR, `${roomId}.json`);
  try {
    const text = await fs.readFile(target, 'utf8');
    return JSON.parse(text);
  } catch (err) {
    if (err.code === 'ENOENT') return null; // 文件不存在，正常

    // JSON 解析失败或读取错误 → 备份损坏文件，从空状态启动
    const backup = `${target}.corrupt.${Date.now()}`;
    await fs.rename(target, backup).catch(() => {});
    console.error(`快照损坏，已备份至 ${backup}`);
    return null;
  }
}
```

**原则**：不尝试修复损坏的 JSON，直接备份后从空状态恢复。

### 6.3 写入时机

| 事件 | 是否写入快照 |
|---|---|
| 房间创建 | 是（初始状态） |
| 玩家加入/离开 | 是 |
| 摸牌 | 是 |
| 打牌 | 是 |
| 吃/碰/杠 | 是 |
| 和牌/流局 | 是（标记 finished） |
| 心跳/纯连接状态变化 | 否 |

麻将状态极小（单房间 JSON 通常 < 10KB），每次状态变更写文件的开销可忽略。


## 7. 牌局引擎（gameEngine.js）概要

### 7.1 状态结构

```javascript
GameState = {
  roomId: string,
  phase: 'dealing' | 'playing' | 'finished',
  wall: Tile[],              // 牌墙（剩余牌）
  players: [{
    playerId: string,
    hand: Tile[],            // 手牌（仅服务端持有完整信息）
    melds: Meld[],           // 副露（吃碰杠）
    discards: Tile[],        // 牌河
    score: number,
  }],
  currentPlayerIndex: 0 | 1 | 2 | 3,
  lastAction: { type, playerId, tile } | null,
  turnCount: number,
}
```

### 7.2 玩家视图隔离

**关键安全原则**：服务端永远不向客户端发送其他玩家的手牌。

```javascript
function buildPlayerView(gameState, playerId) {
  const playerIndex = gameState.players.findIndex(p => p.playerId === playerId);
  const me = gameState.players[playerIndex];

  return {
    phase: gameState.phase,
    currentPlayerIndex: gameState.currentPlayerIndex,
    wallCount: gameState.wall.length,
    myHand: me.hand,
    myMelds: me.melds,
    myDiscards: me.discards,
    others: gameState.players.map((p, i) => ({
      playerId: p.playerId,
      handCount: p.hand.length,      // 只给数量，不给内容
      melds: p.melds,                // 副露是公开信息
      discards: p.discards,          // 牌河是公开信息
      score: p.score,
    })),
  };
}
```

### 7.3 番种计算

可调用开源库 `gb-mahjong-js`（国标麻将 Node.js 库，提供手牌解析、听牌计算、和牌判断与算番）。

```javascript
import { Fan, Handtiles } from 'gb-mahjong-js';

function calculateFan(handString) {
  const handtiles = new Handtiles();
  handtiles.StringToHandtiles(handString);
  const fan = new Fan();
  fan.CountFan(handtiles);
  return fan.tot_fan_res;
}
```

若该库的 C++ bridge 在目标环境（手机）不可用，可参考 `mahjong-algorithm` 的 C++ 实现改写为纯 JS。


## 8. UDP 局域网发现（discovery.js）

### 8.1 服务端监听

```javascript
import dgram from 'node:dgram';

const DISCOVERY_PORT = 41234;

export function startDiscovery(wsPort) {
  const socket = dgram.createSocket('udp4');

  socket.on('message', (msg, rinfo) => {
    if (msg.toString() === 'MAHJONG_DISCOVER') {
      const reply = JSON.stringify({
        wsPort,
        name: '国标麻将服务器',
      });
      socket.send(reply, rinfo.port, rinfo.address);
    }
  });

  socket.bind(DISCOVERY_PORT, () => {
    console.log(`UDP 发现监听 :${DISCOVERY_PORT}`);
  });
}
```

### 8.2 客户端探测（前端）

```javascript
function discoverServer() {
  return new Promise((resolve) => {
    // 浏览器无法直接发 UDP，需通过服务端代理或手动输入 IP
    // 若客户端是原生 App/Node.js，可用 dgram 发送广播
    // Web 客户端方案：默认连接当前页面 host，或用户手动输入 IP
  });
}
```

**说明**：纯浏览器客户端无法直接发送 UDP 广播。局域网发现对 Web 客户端的作用有限，实际方案是：
- 服务端启动时打印局域网 IP（如 `http://192.168.1.100:8080`）。
- 玩家在浏览器手动输入该地址，或通过二维码/剪贴板分享。
- UDP 发现主要服务于**原生客户端**（Android/iOS App 或 Node.js 客户端）。


## 9. 心跳与连接健康检测

### 9.1 服务端心跳

```javascript
const HEARTBEAT_INTERVAL = 30000; // 30s
const HEARTBEAT_TIMEOUT = 10000;  // 10s 无 pong 判定离线

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
});

const heartbeatTimer = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) {
      ws.terminate(); // 触发 close 事件，走断线流程
      return;
    }
    ws.isAlive = false;
    ws.ping();
  });
}, HEARTBEAT_INTERVAL);
```

**依据**：WebSocket 协议层 ping/pong 是检测半开连接的标准手段。若客户端在超时窗口内未回 pong，判定连接已失效。

### 9.2 客户端响应

浏览器原生 `WebSocket` 自动回复 pong 帧，无需前端代码干预。原生客户端（如 `ws` 库）同样自动处理。


## 10. 错误码

| code | 含义 |
|---|---|
| `ROOM_NOT_FOUND` | 房间不存在或已销毁 |
| `ROOM_FULL` | 房间已满（4人） |
| `INVALID_CREDENTIALS` | 重连凭证无效 |
| `NOT_YOUR_TURN` | 非当前回合玩家操作 |
| `INVALID_ACTION` | 操作不合法（如无牌可吃） |
| `GAME_NOT_STARTED` | 牌局未开始 |
| `ALREADY_IN_ROOM` | 已在其他房间中 |
| `RATE_LIMITED` | 操作过于频繁 |


## 11. 启动流程

```javascript
// server.js
import { WebSocketServer } from 'ws';
import { startDiscovery } from './src/discovery.js';
import { handleConnection } from './src/roomManager.js';

const WS_PORT = 8080;

const wss = new WebSocketServer({ port: WS_PORT, host: '0.0.0.0' });
wss.on('connection', handleConnection);

startDiscovery(WS_PORT);

console.log(`麻将服务端启动`);
console.log(`WebSocket: ws://0.0.0.0:${WS_PORT}`);
console.log(`局域网访问: http://<本机IP>:${WS_PORT}`);
```

**手机部署注意**：Android 需将 Node.js 运行环境加入电池优化白名单，或使用前台服务保活；Termux 中可运行 `termux-wake-lock` 阻止休眠挂起。


## 12. 关键设计决策汇总

| 决策 | 选择 | 理由 |
|---|---|---|
| 服务端语言 | Node.js + ES Modules | 与前端同语言，WebSocket 生态成熟，手机可运行 |
| 房间列表 | 内存 Map + WebSocket 广播 | 局域网规模小，无需数据库 |
| 断线宽限 | 30 秒延迟清理 | 覆盖手机息屏/Wi-Fi 闪断场景 |
| 快照写入 | 临时文件 + fsync + rename | 避免半截 JSON，进程崩溃不丢状态 |
| 手牌隔离 | 服务端持有完整状态，下发玩家视图 | 防止客户端作弊 |
| 番种计算 | `gb-mahjong-js` 或改写 C++ 算法 | 国标 81 番规则复杂，复用已有实现 |
| 心跳 | WebSocket 协议层 ping/pong | 标准方案，浏览器自动响应 |
| UDP 发现 | 仅原生客户端使用 | 浏览器无法发 UDP 广播 |