/**
 * 服务端性能基准：用确定性随机数驱动完整对局，对比优化前后的服务端指标。
 *
 * 场景一 soloBot：1 真人 + 3 个 Hard 机器人，跑 3 局。
 *   关注：服务端每动作总耗时、机器人推进耗时、落盘次数、下发字节数。
 * 场景二 fourHuman：4 个真人连接同桌，跑 2 局（关闭机器人，纯服务端广播路径）。
 *   关注：每动作服务端耗时、四家视图广播字节数、落盘次数。
 *
 * 用法：npx tsx bench/bench-server.ts --label baseline
 */
import { performance } from 'node:perf_hooks';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FakeClock } from '../src/adapters/memory/fakeClock.js';
import { MemoryConnection } from '../src/adapters/memory/memoryConnection.js';
import { MemorySnapshotStore } from '../src/adapters/memory/memorySnapshotStore.js';
import { FileSnapshotStore } from '../src/adapters/fsSnapshotStore.js';
import { MahjongService } from '../src/core/mahjongService.js';
import { GameController, deriveDiscards } from '../src/core/gameController.js';
import type { ViewMeta } from '../src/core/gameController.js';
import { decideBotClaim, decideBotTurn } from '../src/core/bot.js';
import {
  BotLevel,
  ClientActionType,
  FeltTheme,
  ServerMessageType,
  Wind,
} from '../src/core/enums.js';
import { PROTOCOL_VERSION } from '../src/core/protocol.js';
import type {
  ClientEnvelope,
  PlayerViewPayload,
  RoomCreatedPayload,
  RoomJoinedPayload,
  ServerEnvelope,
} from '../src/core/protocol.js';
import type { SnapshotStore } from '../src/ports/snapshotStore.js';
import type { RoomSettings, RoomSnapshot } from '../src/core/types.js';
import { silentLogger } from '../src/ports/logger.js';
import type { McrRoundState } from 'miaoda-game-mcr-mahjong-rules';

/** 固定种子的伪随机数，保证前后两次基准跑出相同的牌局流程 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let clientSeq = 0;
function sendEnvelope(conn: MemoryConnection, type: string, payload: unknown): void {
  clientSeq += 1;
  const envelope: ClientEnvelope = { v: PROTOCOL_VERSION, type, seq: clientSeq, payload };
  conn.sendEnvelope(envelope);
}

/** 记录发给客户端的序列化字节数（与 WsConnection.send 中的 JSON.stringify 对齐） */
class BenchConnection extends MemoryConnection {
  bytes = 0;
  constructor(readonly tag: string) {
    super(tag);
  }
  override send(envelope: ServerEnvelope): void {
    if (!this.closed) this.bytes += JSON.stringify(envelope).length;
    super.send(envelope);
  }
}

class CountingSnapshotStore implements SnapshotStore {
  saves = 0;
  saveMs = 0;
  savedBytes = 0;
  lastSnapshot: RoomSnapshot | null = null;
  private readonly inner = new MemorySnapshotStore();

  async save(roomId: string, snapshot: RoomSnapshot): Promise<void> {
    this.saves += 1;
    const t0 = performance.now();
    this.savedBytes += JSON.stringify(snapshot).length;
    await this.inner.save(roomId, snapshot);
    this.lastSnapshot = snapshot;
    this.saveMs += performance.now() - t0;
  }
  load(roomId: string): Promise<RoomSnapshot | null> {
    return this.inner.load(roomId);
  }
  remove(roomId: string): Promise<void> {
    return this.inner.remove(roomId);
  }
  listRoomIds(): Promise<string[]> {
    return this.inner.listRoomIds();
  }
}

let actionSeq = 0;
function makeAction(
  view: PlayerViewPayload,
  type: string,
  extra?: {
    tileId?: string;
    tileIds?: string[];
    meldIndex?: number;
    option?: unknown;
  },
): Record<string, unknown> {
  actionSeq += 1;
  return {
    clientActionId: `bench-action-${actionSeq}`,
    roundId: view.roundId,
    playerId: view.viewerId,
    baseEventSeq: view.lastEventSeq,
    type,
    ...(extra ?? {}),
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function round(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

const HARD_SETTINGS: RoomSettings = {
  requireEightFan: false,
  roundWind: Wind.East,
  botLevel: BotLevel.Hard,
  feltTheme: FeltTheme.Indigo,
  soundEnabled: false,
};

/** 用同一套机器人逻辑替真人做决定（不计入服务端耗时） */
function decideForView(view: PlayerViewPayload): { type: string } & Record<string, unknown> | null {
  const v = view.view;
  if (v.phase === 'finished' || v.winResult || v.drawResult) return null;
  if (v.phase === 'claim') {
    const la = v.legalActions;
    if (la.claimOptions.length > 0 || la.canPassClaim) {
      const d = decideBotClaim(v, BotLevel.Hard);
      if (d) {
        return {
          type: d.type,
          tileId: d.tileId,
          tileIds: d.tileIds,
          meldIndex: d.meldIndex,
          option: d.option,
        };
      }
    }
    return null;
  }
  if (v.activePlayerId !== v.viewerId) return null;
  const d = decideBotTurn(v, BotLevel.Hard);
  if (!d) return null;
  return {
    type: d.type,
    tileId: d.tileId,
    tileIds: d.tileIds,
    meldIndex: d.meldIndex,
    option: d.option,
  };
}

interface CapturedViewArgs {
  state: McrRoundState | null;
  settings: RoomSettings | null;
  meta: ViewMeta | null;
  claimState: McrRoundState | null;
}

interface ScenarioMetrics {
  scenario: string;
  handsCompleted: number;
  actions: number;
  workMs: number;
  msPerAction: number;
  totalBytes: number;
  bytesPerAction: number;
  persistSaves: number;
  persistSavesPerAction: number;
  lastView: PlayerViewPayload | null;
  lastSnapshot: RoomSnapshot | null;
  captured: CapturedViewArgs;
  sub?: Record<string, number>;
}

function installViewCapture(captured: CapturedViewArgs): () => void {
  const proto = GameController.prototype as unknown as {
    buildView: GameController['buildView'];
  };
  const original = proto.buildView;
  proto.buildView = function patched(
    this: GameController,
    state: McrRoundState,
    viewerId: string,
    settings: RoomSettings,
    meta: ViewMeta,
  ) {
    captured.state = state;
    captured.settings = settings;
    captured.meta = meta;
    if (!captured.claimState && state.phase === 'claim') captured.claimState = state;
    return original.call(this, state, viewerId, settings, meta);
  };
  return () => {
    proto.buildView = original;
  };
}

interface RunOptions {
  hands: number;
  seedBase: number;
  /** 0 表示 1 真人 + 3 机器人；4 表示 4 真人连接 */
  humans: 1 | 4;
}

async function runScenario(options: RunOptions): Promise<ScenarioMetrics> {
  const clock = new FakeClock(1_700_000_000_000);
  const store = new CountingSnapshotStore();
  const service = new MahjongService({
    clock,
    snapshots: store,
    logger: silentLogger,
    disconnectGraceMs: 30_000,
  });
  const captured: CapturedViewArgs = {
    state: null,
    settings: null,
    meta: null,
    claimState: null,
  };
  const restoreCapture = installViewCapture(captured);

  const conns: BenchConnection[] = [];
  const views = new Map<string, PlayerViewPayload>();
  for (let i = 0; i < options.humans; i += 1) {
    const conn = new BenchConnection(`bench-${i}`);
    conn.attach(service);
    conns.push(conn);
  }

  let workMs = 0;
  let handsCompleted = 0;
  let actions = 0;
  let humanSubmitMs = 0;
  let botAdvanceMs = 0;
  let flushMs = 0;

  const refreshViews = (): void => {
    for (const conn of conns) {
      const payload = conn.lastOfType(ServerMessageType.PlayerView)?.payload as
        | PlayerViewPayload
        | undefined;
      if (payload) views.set(payload.viewerId, payload);
    }
  };

  try {
    sendEnvelope(conns[0], 'create_room', {
      name: 'bench',
      playerName: 'bench0',
      userId: 'bench-user-0',
      seed: options.seedBase,
      settings: { ...HARD_SETTINGS, botLevel: options.humans === 1 ? BotLevel.Hard : BotLevel.Easy },
    });
    const created = conns[0].lastOfType('room_created')?.payload as RoomCreatedPayload | undefined;
    if (!created) throw new Error('创建房间失败');
    const roomId = created.roomId;

    for (let i = 1; i < options.humans; i += 1) {
      sendEnvelope(conns[i], 'join_room', {
        roomId,
        playerName: `bench${i}`,
        userId: `bench-user-${i}`,
      });
      const joined = conns[i].lastOfType('room_joined')?.payload as RoomJoinedPayload | undefined;
      if (!joined) throw new Error('加入房间失败');
    }

    const bytesBefore = conns.reduce((sum, c) => sum + c.bytes, 0);
    const viewsBefore = conns[0].messagesOfType(ServerMessageType.PlayerView).length;
    for (let i = 1; i < options.humans; i += 1) {
      sendEnvelope(conns[i], 'ready', { roomId });
    }

    for (let hand = 0; hand < options.hands; hand += 1) {
      let t0 = performance.now();
      if (options.humans === 1) {
        sendEnvelope(conns[0], 'start_game', { roomId });
      } else if (hand > 0) {
        // 结算后全部真人重新准备进入下一局
        for (const conn of conns) sendEnvelope(conn, 'ready', { roomId });
      }
      workMs += performance.now() - t0;

      let guard = 0;
      while (guard < 8000) {
        guard += 1;
        refreshViews();
        if ([...views.values()].every((v) => v.view.phase === 'finished')) break;

        let acted = false;
        for (const conn of conns) {
          const own = conn.lastOfType(ServerMessageType.PlayerView)?.payload as
            | PlayerViewPayload
            | undefined;
          if (!own) continue;
          const decision = decideForView(own);
          if (!decision) continue;
          const { type, ...rest } = decision;
          t0 = performance.now();
          sendEnvelope(conn, 'action', {
            roomId,
            action: makeAction(own, type, rest),
          });
          const dt = performance.now() - t0;
          workMs += dt;
          if (options.humans === 4) humanSubmitMs += dt;
          acted = true;
          // 每次提交后重新读取最新视图，继续由下一个可行动玩家操作
          break;
        }
        if (acted) continue;
        if (options.humans === 1) {
          t0 = performance.now();
          clock.advance(900);
          const dt = performance.now() - t0;
          workMs += dt;
          botAdvanceMs += dt;
        } else {
          // 4 真人不应出现无人可行动但未结束的僵局
          throw new Error(`四真人流程僵持（guard=${guard}，phase=${[...views.values()][0]?.view.phase}）`);
        }
      }

      const finished = [...views.values()].every((v) => v.view.phase === 'finished');
      if (!finished) throw new Error(`第 ${hand + 1} 局未完成`);
      handsCompleted += 1;

      t0 = performance.now();
      await service.roomManager.flush();
      const dt = performance.now() - t0;
      workMs += dt;
      flushMs += dt;
    }

    const totalBytes = conns.reduce((sum, c) => sum + c.bytes, 0) - bytesBefore;
    actions = conns[0].messagesOfType(ServerMessageType.PlayerView).length - viewsBefore - options.hands;

    const lastView =
      (views.get([...views.keys()][0]) as PlayerViewPayload | undefined) ?? null;
    return {
      scenario: options.humans === 1 ? 'soloBot' : 'fourHuman',
      handsCompleted,
      actions,
      workMs,
      msPerAction: actions > 0 ? workMs / actions : 0,
      totalBytes,
      bytesPerAction: actions > 0 ? totalBytes / actions : 0,
      persistSaves: store.saves,
      persistSavesPerAction: actions > 0 ? store.saves / actions : 0,
      lastView,
      lastSnapshot: store.lastSnapshot,
      captured,
      sub: {
        humanSubmitMs,
        botAdvanceMs,
        flushMs,
      },
    };
  } finally {
    restoreCapture();
    await service.shutdown().catch(() => {});
  }
}

async function benchFileSnapshot(snapshot: RoomSnapshot): Promise<{
  iterations: number;
  fileBytes: number;
  avgSaveMs: number;
  compactStringifyBytes: number;
  prettyStringifyBytes: number;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mahjong-bench-'));
  const store = new FileSnapshotStore(dir);
  const iterations = 12;
  let saveMs = 0;
  for (let i = 0; i < iterations; i += 1) {
    const s = performance.now();
    await store.save('BENCH1', snapshot);
    saveMs += performance.now() - s;
  }
  const fileText = await fs.readFile(path.join(dir, 'BENCH1.json'), 'utf8');
  const compact = JSON.stringify(snapshot);
  const pretty = JSON.stringify(snapshot, null, 2);
  await fs.rm(dir, { recursive: true, force: true });
  return {
    iterations,
    fileBytes: Buffer.byteLength(fileText, 'utf8'),
    avgSaveMs: saveMs / iterations,
    compactStringifyBytes: Buffer.byteLength(compact, 'utf8'),
    prettyStringifyBytes: Buffer.byteLength(pretty, 'utf8'),
  };
}

function benchDeriveDiscards(state: McrRoundState, iterations = 4000): { usPerCall: number } {
  const t0 = performance.now();
  for (let i = 0; i < iterations; i += 1) deriveDiscards(state);
  return { usPerCall: ((performance.now() - t0) * 1000) / iterations };
}

function benchBuildViews(
  controller: GameController,
  state: McrRoundState,
  settings: RoomSettings,
  meta: ViewMeta,
  iterations = 150,
): { msPerBroadcast: number; batchApi: boolean } {
  const viewers = ['p0', 'p1', 'p2', 'p3'] as const;
  const batch = (
    controller as unknown as {
      buildViews?: (
        s: McrRoundState,
        ids: readonly string[],
        st: RoomSettings,
        m: ViewMeta,
      ) => Record<string, unknown>;
    }
  ).buildViews;
  const t0 = performance.now();
  for (let i = 0; i < iterations; i += 1) {
    if (typeof batch === 'function') {
      batch.call(controller, state, viewers, settings, meta);
    } else {
      for (const viewer of viewers) controller.buildView(state, viewer, settings, meta);
    }
  }
  return {
    msPerBroadcast: (performance.now() - t0) / iterations,
    batchApi: typeof batch === 'function',
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let label = 'run';
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--label' && args[i + 1]) label = args[i + 1];
  }

  const origRandom = Math.random;
  const runs: Record<string, ScenarioMetrics[]> = { soloBot: [], fourHuman: [] };
  try {
    for (let run = 0; run < 3; run += 1) {
      Math.random = mulberry32(20261230 + run);
      const solo = await runScenario({ hands: 3, seedBase: 20261222 + run, humans: 1 });
      runs.soloBot.push(solo);
      Math.random = mulberry32(20261230 + run);
      const four = await runScenario({ hands: 2, seedBase: 30261222 + run, humans: 4 });
      runs.fourHuman.push(four);
    }
  } finally {
    Math.random = origRandom;
  }

  const summarize = (list: ScenarioMetrics[]) => ({
    runs: list.length,
    avgActions: round(list.reduce((s, r) => s + r.actions, 0) / list.length, 1),
    avgMsPerAction: round(list.reduce((s, r) => s + r.msPerAction, 0) / list.length, 3),
    medianMsPerAction: round(median(list.map((r) => r.msPerAction)), 3),
    avgBytesPerAction: round(list.reduce((s, r) => s + r.bytesPerAction, 0) / list.length, 0),
    avgPersistSaves: round(list.reduce((s, r) => s + r.persistSaves, 0) / list.length, 1),
    avgPersistSavesPerAction: round(
      list.reduce((s, r) => s + r.persistSavesPerAction, 0) / list.length,
      4,
    ),
    avgHumanSubmitMs: round(list.reduce((s, r) => s + (r.sub?.humanSubmitMs ?? 0), 0) / list.length, 1),
    avgBotAdvanceMs: round(list.reduce((s, r) => s + (r.sub?.botAdvanceMs ?? 0), 0) / list.length, 1),
    avgFlushMs: round(list.reduce((s, r) => s + (r.sub?.flushMs ?? 0), 0) / list.length, 1),
  });

  const micro: Record<string, unknown> = {};
  const firstRun = runs.fourHuman[0];
  const captured = firstRun?.captured;
  if (captured?.state) {
    micro.deriveDiscards = benchDeriveDiscards(captured.state);
  }
  if (captured?.state && captured.settings && captured.meta) {
    const controller = new GameController({ now: () => 1_700_000_000_000 });
    micro.buildViews = benchBuildViews(
      controller, 
      captured.state,
      captured.settings,
      captured.meta,
    );
  }
  const snapshot = firstRun?.lastSnapshot;
  if (snapshot) {
    micro.fileSnapshot = await benchFileSnapshot(snapshot);
  }
  const sampleView = firstRun?.lastView;
  if (sampleView) {
    micro.viewJsonBytes = Buffer.byteLength(JSON.stringify(sampleView), 'utf8');
  }

  const result = {
    label,
    timestamp: new Date().toISOString(),
    summary: {
      soloBot: summarize(runs.soloBot),
      fourHuman: summarize(runs.fourHuman),
    },
    micro,
    raw: {
      soloBot: runs.soloBot.map((r) => ({
        actions: r.actions,
        workMs: round(r.workMs, 1),
        msPerAction: round(r.msPerAction, 3),
        bytesPerAction: r.bytesPerAction,
        persistSaves: r.persistSaves,
        sub: r.sub,
      })),
      fourHuman: runs.fourHuman.map((r) => ({
        actions: r.actions,
        workMs: round(r.workMs, 1),
        msPerAction: round(r.msPerAction, 3),
        bytesPerAction: r.bytesPerAction,
        persistSaves: r.persistSaves,
        sub: r.sub,
      })),
    },
  };

  const outDir = path.resolve('bench/results');
  await fs.mkdir(outDir, { recursive: true });
  const outFile = path.join(outDir, `${label}.json`);
  await fs.writeFile(outFile, JSON.stringify(result, null, 2), 'utf8');
  console.log(JSON.stringify(result, null, 2));
  console.log(`\n结果已写入 ${outFile}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
