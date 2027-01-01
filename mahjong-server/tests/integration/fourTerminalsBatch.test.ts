import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { MemorySnapshotStore } from '../../src/adapters/memory/memorySnapshotStore.js';
import {
  ClaimKind,
  ClaimWindowKind,
  ClientActionType,
  ClientMessageType,
  ErrorCode,
  RoomStatus,
  RoundPhase,
  ServerMessageType,
  ServerMode,
  Wind,
} from '../../src/core/enums.js';
import { PROTOCOL_VERSION } from '../../src/core/protocol.js';
import type {
  ActionResultPayload,
  ClientAction,
  ErrorMessagePayload,
  PlayerViewPayload,
  RoomCreatedPayload,
  RoomJoinedPayload,
  RoomListPayload,
  ServerEnvelope,
  ServerMessagePayloads,
} from '../../src/core/protocol.js';
import type { LobbyState, SeatPlayerId } from '../../src/core/types.js';
import { silentLogger } from '../../src/ports/logger.js';
import { createMahjongServer, type MahjongServer } from '../../src/runtime/createMahjongServer.js';

type ActionInput = Pick<ClientAction, 'type'> &
  Partial<
    Pick<
      ClientAction,
      'clientActionId' | 'roundId' | 'playerId' | 'baseEventSeq' | 'tileId' | 'tileIds' | 'meldIndex' | 'option'
    >
  >;

class WsTerminal {
  readonly envelopes: ServerEnvelope[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  private readonly ws: WebSocket;
  private readonly listeners = new Set<() => void>();
  private seq = 0;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('error', () => {});
    ws.on('message', (data) => {
      try {
        this.envelopes.push(JSON.parse(data.toString()) as ServerEnvelope);
      } catch {
        return;
      }
      for (const listener of [...this.listeners]) listener();
    });
    this.closed = new Promise((resolve) => {
      ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
    });
  }

  static connect(url: string): Promise<WsTerminal> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const onOpen = () => {
        ws.off('error', onError);
        resolve(new WsTerminal(ws));
      };
      const onError = (err: Error) => {
        ws.off('open', onOpen);
        reject(err);
      };
      ws.once('open', onOpen);
      ws.once('error', onError);
    });
  }

  send(type: ClientMessageType, payload: unknown): void {
    this.seq += 1;
    this.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type, seq: this.seq, payload }));
  }

  sendRaw(raw: string): void {
    this.ws.send(raw);
  }

  close(code = 1000, reason = 'test-close'): void {
    try {
      this.ws.close(code, reason);
    } catch {
      // ignore
    }
  }

  latest<K extends keyof ServerMessagePayloads>(type: K): ServerMessagePayloads[K] | null {
    for (let index = this.envelopes.length - 1; index >= 0; index -= 1) {
      const envelope = this.envelopes[index]!;
      if (envelope.type === type) return envelope.payload as ServerMessagePayloads[K];
    }
    return null;
  }

  all<K extends keyof ServerMessagePayloads>(type: K): ServerMessagePayloads[K][] {
    return this.envelopes
      .filter((envelope) => envelope.type === type)
      .map((envelope) => envelope.payload as ServerMessagePayloads[K]);
  }

  errors(): ErrorMessagePayload[] {
    return this.all(ServerMessageType.Error);
  }

  waitUntil<T>(
    predicate: () => T | null | undefined | false,
    description: string,
    timeoutMs = 8000,
  ): Promise<T> {
    const immediate = predicate();
    if (immediate) return Promise.resolve(immediate);
    return new Promise<T>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.listeners.delete(check);
      };
      const check = () => {
        const value = predicate();
        if (!value) return;
        cleanup();
        resolve(value);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`等待超时：${description}`));
      }, timeoutMs);
      this.listeners.add(check);
    });
  }

  waitForCount<K extends keyof ServerMessagePayloads>(
    type: K,
    count: number,
    timeoutMs = 8000,
  ): Promise<ServerMessagePayloads[K]> {
    return this.waitUntil(() => {
      const list = this.all(type);
      return list.length >= count ? list[list.length - 1]! : null;
    }, `${String(type)} 第 ${count} 条消息`, timeoutMs);
  }
}

interface SeatTerminal {
  terminal: WsTerminal;
  playerId: string;
  token: string;
  seat: number;
  name: string;
}

const servers: MahjongServer[] = [];
const allTerminals: WsTerminal[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const terminal of allTerminals) terminal.close();
  allTerminals.length = 0;
  for (const server of servers) await server.stop().catch(() => {});
  servers.length = 0;
  for (const dir of tempDirs) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  tempDirs.length = 0;
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startTestServer(options?: {
  snapshotDir?: string;
  snapshotStore?: MemorySnapshotStore;
  staticDir?: string;
  clientLogDir?: string;
  disconnectGraceMs?: number;
  activeDisconnectGraceMs?: number;
  initialWindShuffle?: (order: readonly SeatPlayerId[]) => SeatPlayerId[];
}): Promise<{ server: MahjongServer; wsUrl: string; httpBase: string }> {
  const server = createMahjongServer({
    mode: ServerMode.Remote,
    host: '127.0.0.1',
    port: 0,
    ...(options?.snapshotStore
      ? { snapshotStore: options.snapshotStore }
      : options?.snapshotDir
        ? { snapshotDir: options.snapshotDir }
        : { snapshotStore: new MemorySnapshotStore() }),
    ...(options?.staticDir ? { staticDir: options.staticDir } : {}),
    ...(options?.clientLogDir ? { clientLogDir: options.clientLogDir } : {}),
    logger: silentLogger,
    heartbeatIntervalMs: 0,
    disconnectGraceMs: options?.disconnectGraceMs ?? 30_000,
    ...(typeof options?.activeDisconnectGraceMs === 'number'
      ? { activeDisconnectGraceMs: options.activeDisconnectGraceMs }
      : {}),
    // 默认固定首次开局风向，依赖固定庄家/种子的牌局用例才能稳定复现
    shuffleInitialWindOrder: options?.initialWindShuffle ?? ((order) => [...order]),
  });
  servers.push(server);
  const address = await server.start();
  return {
    server,
    wsUrl: `ws://127.0.0.1:${address.port}`,
    httpBase: `http://127.0.0.1:${address.port}`,
  };
}

async function connectTerminal(wsUrl: string): Promise<WsTerminal> {
  const terminal = await WsTerminal.connect(wsUrl);
  allTerminals.push(terminal);
  await terminal.waitUntil(() => terminal.latest(ServerMessageType.RoomList), '初始 room_list');
  return terminal;
}

async function createRoomAndJoin(
  wsUrl: string,
  options?: { seed?: number; requireEightFan?: boolean; testInstantWin?: boolean; start?: boolean },
): Promise<{ roomId: string; seats: SeatTerminal[]; terminals: WsTerminal[]; host: SeatTerminal }> {
  const terminals = await Promise.all([0, 1, 2, 3].map(() => connectTerminal(wsUrl)));
  const hostTerminal = terminals[0]!;
  hostTerminal.send(ClientMessageType.CreateRoom, {
    playerName: '玩家1',
    seed: options?.seed ?? 20261222,
    settings: {
      requireEightFan: options?.requireEightFan ?? false,
      roundWind: Wind.East,
      ...(options?.testInstantWin ? { testInstantWin: true } : {}),
    },
  });
  const created = await hostTerminal.waitUntil(
    () => hostTerminal.latest(ServerMessageType.RoomCreated),
    'room_created',
  );
  const createdPayload = created as RoomCreatedPayload;
  const roomId = createdPayload.roomId;
  const seats: SeatTerminal[] = [
    {
      terminal: hostTerminal,
      playerId: createdPayload.playerId,
      token: createdPayload.token,
      seat: createdPayload.seat,
      name: '玩家1',
    },
  ];

  for (let index = 1; index < 4; index += 1) {
    const terminal = terminals[index]!;
    const name = `玩家${index + 1}`;
    terminal.send(ClientMessageType.JoinRoom, { roomId, playerName: name });
    const joined = (await terminal.waitUntil(
      () => terminal.latest(ServerMessageType.RoomJoined),
      `${name} room_joined`,
    )) as RoomJoinedPayload;
    seats.push({
      terminal,
      playerId: joined.playerId,
      token: joined.token,
      seat: joined.seat,
      name,
    });
  }

  if (options?.start) {
    for (const terminal of terminals) terminal.send(ClientMessageType.Ready, { roomId });
    // 等所有 ready 消息落库后再由房主开始，避免跨连接到达顺序导致 PLAYERS_NOT_READY
    await hostTerminal.waitUntil(() => {
      const state = latestState(hostTerminal);
      return state && state.players.length === 4 && state.players.every((player) => player.ready)
        ? state
        : null;
    }, '四终端全部准备完成');
    hostTerminal.send(ClientMessageType.StartGame, { roomId });
    await Promise.all(
      terminals.map((terminal) =>
        terminal.waitUntil(() => {
          const view = latestView(terminal);
          return view && view.roomId === roomId ? view : null;
        }, '初始 player_view'),
      ),
    );
  }

  return { roomId, seats, terminals, host: seats[0]! };
}

function latestView(terminal: WsTerminal): PlayerViewPayload | null {
  return terminal.latest(ServerMessageType.PlayerView);
}

function latestState(terminal: WsTerminal): LobbyState | null {
  return terminal.latest(ServerMessageType.RoomState)?.state ?? null;
}

function seatByPlayerId(seats: SeatTerminal[], playerId: string): SeatTerminal {
  const found = seats.find((seat) => seat.playerId === playerId);
  if (!found) throw new Error(`未找到座位 ${playerId}`);
  return found;
}

function findActionResult(terminal: WsTerminal, clientActionId: string): ActionResultPayload | null {
  for (let index = terminal.envelopes.length - 1; index >= 0; index -= 1) {
    const envelope = terminal.envelopes[index]!;
    if (envelope.type !== ServerMessageType.ActionResult) continue;
    const payload = envelope.payload as ActionResultPayload;
    if (payload.clientActionId === clientActionId) return payload;
  }
  return null;
}

async function waitAllViewsAtLeast(
  terminals: WsTerminal[],
  roundId: string,
  eventSeq: number,
): Promise<void> {
  await Promise.all(
    terminals.map((terminal) =>
      terminal.waitUntil(() => {
        const view = latestView(terminal);
        return view && view.roundId === roundId && view.lastEventSeq >= eventSeq ? view : null;
      }, `player_view 同步到 eventSeq=${eventSeq}`),
    ),
  );
}

async function submitAction(
  terminals: WsTerminal[],
  actor: WsTerminal,
  input: ActionInput,
  options?: { waitSync?: boolean },
): Promise<ActionResultPayload> {
  const view = latestView(actor);
  if (!view) throw new Error('当前终端还没有 player_view');
  const action: ClientAction = {
    clientActionId: input.clientActionId ?? randomUUID(),
    roundId: input.roundId ?? view.roundId,
    playerId: input.playerId ?? view.viewerId,
    baseEventSeq: input.baseEventSeq ?? view.lastEventSeq,
    type: input.type,
    tileId: input.tileId,
    tileIds: input.tileIds,
    meldIndex: input.meldIndex,
    option: input.option,
  };
  actor.send(ClientMessageType.Action, { roomId: view.roomId, action });
  const result = await actor.waitUntil(
    () => findActionResult(actor, action.clientActionId),
    `action_result ${action.type} ${action.clientActionId}`,
  );
  if (
    options?.waitSync !== false &&
    result.ok &&
    typeof result.eventSeq === 'number' &&
    result.eventSeq > view.lastEventSeq
  ) {
    await waitAllViewsAtLeast(terminals, view.roundId, result.eventSeq);
  }
  return result;
}

/** 自动打完整局：能摸就摸、能补花就补花、能自摸就和，否则按合法列表第一张出牌；响应窗口只点和牌，其余过 */
async function autoPlayRound(
  terminals: WsTerminal[],
  options?: { maxSteps?: number; timeoutMs?: number },
): Promise<PlayerViewPayload> {
  const maxSteps = options?.maxSteps ?? 1200;
  const timeoutMs = options?.timeoutMs ?? 20_000;
  const startedAt = Date.now();
  const respondedClaims = new Map<string, Set<string>>();
  let idleTicks = 0;
  let steps = 0;

  while (steps < maxSteps) {
    if (Date.now() - startedAt > timeoutMs) {
      const views = terminals.map((terminal) => latestView(terminal));
      throw new Error(
        `自动对局超时：${JSON.stringify(
          views.map((view) => ({
            viewer: view?.viewerId,
            phase: view?.view.phase,
            active: view?.view.activePlayerId,
            eventSeq: view?.lastEventSeq,
            hand: view?.view.ownHand.length,
            legal: view?.view.legalActions
              ? {
                  canDraw: view.view.legalActions.canDraw,
                  canDrawReplacement: view.view.legalActions.canDrawReplacement,
                  canReplaceFlower: view.view.legalActions.canReplaceFlower,
                  discard: view.view.legalActions.discardTileIds.length,
                  pass: view.view.legalActions.canPassClaim,
                  claims: view.view.legalActions.claimOptions.map((option) => option.kind),
                }
              : null,
          })),
        )}`,
      );
    }

    const views = terminals.map((terminal) => latestView(terminal));
    if (views.some((view) => !view)) {
      await sleep(10);
      continue;
    }
    const first = views[0]!;
    if (first.view.phase === RoundPhase.Finished) {
      await Promise.all(
        terminals.map((terminal) =>
          terminal.waitUntil(() => {
            const view = latestView(terminal);
            return view && view.roundId === first.roundId && view.view.phase === RoundPhase.Finished
              ? view
              : null;
          }, '四终端同步到 finished'),
        ),
      );
      return latestView(terminals[0]!)!;
    }

    const claimCandidates = views.filter(
      (view) =>
        view!.view.phase === RoundPhase.Claim &&
        (view!.view.legalActions.canPassClaim || view!.view.legalActions.claimOptions.length > 0),
    ) as PlayerViewPayload[];
    if (claimCandidates.length > 0) {
      const windowView = claimCandidates[0]!;
      const windowKey = [
        windowView.roundId,
        windowView.view.claimWindow?.kind ?? '',
        windowView.view.claimWindow?.sourcePlayerId ?? windowView.lastDiscard?.playerId ?? '',
        windowView.view.claimWindow?.tileId ?? windowView.lastDiscard?.tileId ?? '',
      ].join('|');
      const responded = respondedClaims.get(windowKey) ?? new Set<string>();
      respondedClaims.set(windowKey, responded);
      const actionable = claimCandidates.find((view) => !responded.has(view.viewerId));
      if (!actionable) {
        await sleep(10);
        continue;
      }
      const la = actionable.view.legalActions;
      const winOption = la.claimOptions.find((option) => option.kind === ClaimKind.Win);
      const actor = terminals.find((terminal) => latestView(terminal)?.viewerId === actionable.viewerId);
      if (!actor) throw new Error(`找不到终端 ${actionable.viewerId}`);
      let input: ActionInput;
      if (winOption) {
        input = {
          type:
            actionable.view.claimWindow?.kind === ClaimWindowKind.AddedKong
              ? ClientActionType.ClaimAddedKongWin
              : ClientActionType.ClaimDiscard,
          option: winOption,
        };
      } else if (la.canPassClaim) {
        input = { type: ClientActionType.PassClaim };
      } else {
        responded.add(actionable.viewerId);
        continue;
      }
      const result = await submitAction(terminals, actor, input);
      if (!result.ok) {
        throw new Error(
          `自动响应失败：${actionable.viewerId} ${input.type} ${result.error?.code} ${result.error?.message}`,
        );
      }
      responded.add(actionable.viewerId);
      steps += 1;
      continue;
    }

    const turnView = views.find((view) => {
      const la = view!.view.legalActions;
      return (
        la.canReplaceFlower ||
        la.canDrawReplacement ||
        la.canDraw ||
        Boolean(la.selfDrawAnalysis) ||
        la.discardTileIds.length > 0 ||
        la.canDiscardFlower
      );
    }) as PlayerViewPayload | undefined;
    if (!turnView) {
      idleTicks += 1;
      if (idleTicks > 120) {
        throw new Error(`自动对局无可用动作：${JSON.stringify(views.map((view) => ({
          viewer: view?.viewerId,
          phase: view?.view.phase,
          active: view?.view.activePlayerId,
          eventSeq: view?.lastEventSeq,
        })))}`);
      }
      await sleep(10);
      continue;
    }
    idleTicks = 0;
    const la = turnView.view.legalActions;
    let input: ActionInput;
    if (la.canReplaceFlower) input = { type: ClientActionType.ReplaceFlower };
    else if (la.canDrawReplacement) input = { type: ClientActionType.DrawReplacement };
    else if (la.canDraw) input = { type: ClientActionType.Draw };
    else if (la.selfDrawAnalysis) input = { type: ClientActionType.DeclareSelfDraw };
    else if (la.discardTileIds.length > 0) {
      input = { type: ClientActionType.Discard, tileId: la.discardTileIds[0]! };
    } else input = { type: ClientActionType.DiscardFlower };

    const actor = terminals.find((terminal) => latestView(terminal)?.viewerId === turnView.viewerId);
    if (!actor) throw new Error(`找不到终端 ${turnView.viewerId}`);
    const result = await submitAction(terminals, actor, input);
    if (!result.ok) {
      throw new Error(
        `自动动作失败：${turnView.viewerId} ${input.type} ${result.error?.code} ${result.error?.message} phase=${turnView.view.phase}`,
      );
    }
    steps += 1;
  }
  throw new Error('自动对局超过最大步数');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readyAndWaitNextRound(
  terminals: WsTerminal[],
  roomId: string,
  previousRoundId: string,
): Promise<PlayerViewPayload[]> {
  for (const terminal of terminals) terminal.send(ClientMessageType.Ready, { roomId });
  return Promise.all(
    terminals.map((terminal) =>
      terminal.waitUntil(() => {
        const view = latestView(terminal);
        return view && view.roundId !== previousRoundId && view.view.phase !== RoundPhase.Finished
          ? view
          : null;
      }, '下一局 player_view'),
    ),
  );
}

describe('四终端联机麻将批量场景', () => {
  it('四终端建房、入座、准备开局、手牌隔离与大厅一次性房间规则', async () => {
    const { wsUrl } = await startTestServer();
    const { roomId, seats, terminals } = await createRoomAndJoin(wsUrl, { seed: 20261222 });

    expect(seats.map((seat) => seat.playerId)).toEqual(['p0', 'p2', 'p1', 'p3']);
    expect(seats.map((seat) => seat.seat)).toEqual([0, 2, 1, 3]);
    expect(new Set(seats.map((seat) => seat.token)).size).toBe(4);

    // 等待房间在大厅可见
    const host = seats[0]!.terminal;
    host.send(ClientMessageType.ListRooms, {});
    const waitingList = (await host.waitUntil(
      () => {
        const list = host.latest(ServerMessageType.RoomList);
        return list?.rooms.some((room) => room.id === roomId) ? list : null;
      },
      '大厅显示等待房间',
    )) as RoomListPayload;
    expect(waitingList.rooms.find((room) => room.id === roomId)?.status).toBe(RoomStatus.Waiting);

    // 第五个终端无法挤进满员房间
    const fifth = await connectTerminal(wsUrl);
    fifth.send(ClientMessageType.JoinRoom, { roomId, playerName: '第五人' });
    const fullError = await fifth.waitUntil(
      () => fifth.errors().find((error) => error.code === ErrorCode.RoomFull),
      'ROOM_FULL',
    );
    expect(fullError.requestType).toBe(ClientMessageType.JoinRoom);

    for (const terminal of terminals) terminal.send(ClientMessageType.Ready, { roomId });
    await host.waitUntil(() => {
      const state = latestState(host);
      return state && state.players.every((player) => player.ready) ? state : null;
    }, '四终端全部准备完成');
    // 全员准备后不自动开局，需房主点击开始
    await sleep(80);
    expect(latestState(host)?.status).toBe(RoomStatus.Waiting);
    host.send(ClientMessageType.StartGame, { roomId });
    const views = await Promise.all(
      terminals.map((terminal) =>
        terminal.waitUntil(() => {
          const view = latestView(terminal);
          return view && view.roomId === roomId && view.view.phase !== RoundPhase.Finished
            ? view
            : null;
        }, '开局 player_view'),
      ),
    );

    expect(views.map((view) => view.viewerId)).toEqual(['p0', 'p2', 'p1', 'p3']);
    expect(views.map((view) => view.view.ownHand.length).sort((a, b) => b - a)).toEqual([14, 13, 13, 13]);
    for (const view of views) {
      expect(view.view.playerOrder).toEqual(['p0', 'p1', 'p2', 'p3']);
      expect(view.view.phase).toBe(RoundPhase.Discard);
      expect(view.view.activePlayerId).toBe('p0');
    }
    // 任意终端都不能看到其他终端的手牌物理 ID
    for (let i = 0; i < views.length; i += 1) {
      const ownIds = views[i]!.view.ownHand.map((tile) => tile.id);
      for (let j = 0; j < views.length; j += 1) {
        if (i === j) continue;
        const serialized = JSON.stringify(views[j]);
        for (const tileId of ownIds) {
          expect(serialized).not.toContain(`"${tileId}"`);
        }
      }
    }

    // 开局后房间从大厅列表消失，新玩家不能加入
    host.send(ClientMessageType.ListRooms, {});
    await host.waitUntil(
      () => {
        const list = host.latest(ServerMessageType.RoomList);
        return list && !list.rooms.some((room) => room.id === roomId) ? list : null;
      },
      '大厅不再展示进行中房间',
    );
    const newcomer = await connectTerminal(wsUrl);
    newcomer.send(ClientMessageType.JoinRoom, { roomId, playerName: '新玩家' });
    const inProgress = await newcomer.waitUntil(
      () => newcomer.errors().find((error) => error.code === ErrorCode.RoomInProgress),
      'ROOM_IN_PROGRESS',
    );
    expect(inProgress.code).toBe(ErrorCode.RoomInProgress);
  });

  it('四终端自动连打三局：终局快照、剩余牌/亮牌、准备后新局快照干净且无错误', async () => {
    const { wsUrl } = await startTestServer();
    const { roomId, terminals } = await createRoomAndJoin(wsUrl, {
      seed: 20261222,
      start: true,
    });

    for (let roundIndex = 1; roundIndex <= 3; roundIndex += 1) {
      const eventStartCounts = terminals.map(
        (terminal) => terminal.all(ServerMessageType.GameEvent).length,
      );
      const finished = await autoPlayRound(terminals);
      expect(finished.view.phase).toBe(RoundPhase.Finished);
      expect(Boolean(finished.view.winResult || finished.view.drawResult)).toBe(true);
      expect(Array.isArray(finished.remainingWall)).toBe(true);
      expect(finished.revealedHands).toBeTruthy();
      expect(Object.keys(finished.revealedHands ?? {}).sort()).toEqual(['p0', 'p1', 'p2', 'p3']);
      if (finished.view.winResult) {
        expect(finished.winningHands?.length ?? 0).toBeGreaterThanOrEqual(1);
      }
      const scoreSum = Object.values(finished.scoreboard.scores).reduce((sum, score) => sum + score, 0);
      expect(scoreSum).toBe(0);

      // 四个终端的终局视图一致，本局事件序号单调且最后一条等于视图序号
      const finishedViews = terminals.map((terminal) => latestView(terminal)!);
      for (const view of finishedViews) {
        expect(view.roundId).toBe(finished.roundId);
        expect(view.view.phase).toBe(RoundPhase.Finished);
        expect(Array.isArray(view.remainingWall)).toBe(true);
      }
      for (let index = 0; index < terminals.length; index += 1) {
        const terminal = terminals[index]!;
        const events = terminal
          .all(ServerMessageType.GameEvent)
          .slice(eventStartCounts[index]!);
        const seqs = events.map((payload) => payload.event.eventSeq);
        expect(seqs.length).toBeGreaterThan(0);
        expect(seqs[0]).toBe(1);
        expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
        expect(seqs[seqs.length - 1]).toBe(latestView(terminal)!.lastEventSeq);
        expect(terminal.errors()).toEqual([]);
      }

      // 全部确认准备后开启下一局：新局不再携带上一局剩余牌/亮牌数据
      const nextViews = await readyAndWaitNextRound(terminals, roomId, finished.roundId);
      for (const view of nextViews) {
        expect(view.roundId).not.toBe(finished.roundId);
        expect(view.remainingWall).toBeUndefined();
        expect(view.revealedHands).toBeUndefined();
        expect(view.winningHands).toBeUndefined();
        expect(view.view.phase).not.toBe(RoundPhase.Finished);
      }
      expect(nextViews.map((view) => view.view.ownHand.length).sort((a, b) => b - a)).toEqual([
        14, 13, 13, 13,
      ]);
      await Promise.all(
        terminals.map((terminal) =>
          terminal.waitUntil(() => {
            const state = latestState(terminal);
            return state && state.status === RoomStatus.Playing ? state : null;
          }, '下一局 room_state playing'),
        ),
      );
      expect(nextViews[0]!.roundId).not.toBe(finished.roundId);
    }
  });

  it('四终端响应窗口：越权、过期、幂等、并发过牌与非法 JSON 容错', async () => {
    const { wsUrl } = await startTestServer();
    const { roomId, seats } = await createRoomAndJoin(wsUrl, { seed: 20261222, start: true });
    const terminals = seats.map((seat) => seat.terminal);
    const p0 = seatByPlayerId(seats, 'p0').terminal;
    const p1 = seatByPlayerId(seats, 'p1').terminal;
    const p2 = seatByPlayerId(seats, 'p2').terminal;
    const p3 = seatByPlayerId(seats, 'p3').terminal;

    const initial = latestView(p0)!;
    const tileId = initial.view.legalActions.discardTileIds[0]!;

    // 非当前操作玩家出牌被拒
    const notTurn = await submitAction(terminals, p1, {
      type: ClientActionType.Discard,
      tileId: '1m:0',
    });
    expect(notTurn.ok).toBe(false);
    expect([ErrorCode.NotYourTurn, ErrorCode.InvalidAction]).toContain(notTurn.error?.code);

    // 冒充他人身份被拒
    const forged = await submitAction(terminals, p1, {
      type: ClientActionType.Discard,
      playerId: 'p0',
      tileId,
    });
    expect(forged.ok).toBe(false);
    expect(forged.error?.code).toBe(ErrorCode.PlayerMismatch);

    // 正常出牌
    const clientActionId = `ws-discard-${randomUUID()}`;
    const discarded = await submitAction(terminals, p0, {
      type: ClientActionType.Discard,
      tileId,
      clientActionId,
    });
    expect(discarded.ok).toBe(true);
    expect(discarded.eventSeq).toBeGreaterThan(0);

    // 幂等：重复发送同一 clientActionId 不重复生效、不新增事件
    const eventsBefore = p0.all(ServerMessageType.GameEvent).length;
    const duplicate = await submitAction(terminals, p0, {
      type: ClientActionType.Discard,
      tileId,
      clientActionId,
    });
    expect(duplicate.ok).toBe(true);
    expect(duplicate.eventSeq).toBe(discarded.eventSeq);
    await sleep(80);
    expect(p0.all(ServerMessageType.GameEvent).length).toBe(eventsBefore);

    // 过期快照被拒
    const stale = await submitAction(terminals, p0, {
      type: ClientActionType.Discard,
      tileId,
      baseEventSeq: 0,
    });
    expect(stale.ok).toBe(false);
    expect(stale.error?.code).toBe(ErrorCode.StaleView);

    // 响应窗口：p1、p2 基于同一旧快照并发过牌都应被接受
    const p1View = latestView(p1)!;
    const p2View = latestView(p2)!;
    expect(p1View.view.phase).toBe(RoundPhase.Claim);
    expect(p2View.view.phase).toBe(RoundPhase.Claim);
    expect(p1View.view.legalActions.canPassClaim).toBe(true);
    expect(p2View.view.legalActions.canPassClaim).toBe(true);
    const pass1Id = `pass-${randomUUID()}`;
    const pass2Id = `pass-${randomUUID()}`;
    const baseSeq = p1View.lastEventSeq;
    p1.send(ClientMessageType.Action, {
      roomId,
      action: {
        clientActionId: pass1Id,
        roundId: p1View.roundId,
        playerId: 'p1',
        baseEventSeq: baseSeq,
        type: ClientActionType.PassClaim,
      },
    });
    p2.send(ClientMessageType.Action, {
      roomId,
      action: {
        clientActionId: pass2Id,
        roundId: p2View.roundId,
        playerId: 'p2',
        baseEventSeq: baseSeq,
        type: ClientActionType.PassClaim,
      },
    });
    const [pass1, pass2] = await Promise.all([
      p1.waitUntil(() => findActionResult(p1, pass1Id), 'p1 pass ack'),
      p2.waitUntil(() => findActionResult(p2, pass2Id), 'p2 pass ack'),
    ]);
    expect(pass1.ok).toBe(true);
    expect(pass2.ok).toBe(true);
    await waitAllViewsAtLeast(
      terminals,
      p1View.roundId,
      Math.max(pass1.eventSeq ?? 0, pass2.eventSeq ?? 0),
    );
    const p3Pass = await submitAction(terminals, p3, { type: ClientActionType.PassClaim });
    expect(p3Pass.ok).toBe(true);
    await Promise.all(
      terminals.map((terminal) =>
        terminal.waitUntil(() => {
          const view = latestView(terminal);
          return view && view.view.phase !== RoundPhase.Claim ? view : null;
        }, '响应窗口结束'),
      ),
    );

    // 非法 JSON 返回 BAD_MESSAGE，连接保持可用
    const roomListsBefore = p3.all(ServerMessageType.RoomList).length;
    p3.sendRaw('{oops');
    const badMessage = await p3.waitUntil(
      () => p3.errors().find((error) => error.code === ErrorCode.BadMessage),
      'BAD_MESSAGE',
    );
    expect(badMessage.code).toBe(ErrorCode.BadMessage);
    p3.send(ClientMessageType.ListRooms, {});
    await p3.waitForCount(ServerMessageType.RoomList, roomListsBefore + 1);
  });

  it('四终端碰牌流程：选择碰后不能听、碰生效后正常出牌且不卡死', async () => {
    const { wsUrl } = await startTestServer();
    const { roomId, seats } = await createRoomAndJoin(wsUrl, { seed: 5, start: true });
    const terminals = seats.map((seat) => seat.terminal);
    const p0 = seatByPlayerId(seats, 'p0').terminal;
    const p1 = seatByPlayerId(seats, 'p1').terminal;
    const p2 = seatByPlayerId(seats, 'p2').terminal;
    const p3 = seatByPlayerId(seats, 'p3').terminal;

    const initial = latestView(p0)!;
    expect(initial.view.legalActions.discardTileIds).toContain('8m:1');
    const discarded = await submitAction(terminals, p0, {
      type: ClientActionType.Discard,
      tileId: '8m:1',
    });
    expect(discarded.ok).toBe(true);

    const p2View = latestView(p2)!;
    const pung = p2View.view.legalActions.claimOptions.find((option) => option.kind === ClaimKind.Pung);
    expect(pung).toBeTruthy();
    const claimed = await submitAction(terminals, p2, {
      type: ClientActionType.ClaimDiscard,
      option: pung,
    });
    expect(claimed.ok).toBe(true);

    // 已选碰后不能再宣言听牌
    const ting = await submitAction(terminals, p2, {
      type: ClientActionType.DeclareTing,
      baseEventSeq: discarded.eventSeq,
    });
    expect(ting.ok).toBe(false);
    expect(ting.error?.code).toBe(ErrorCode.InvalidAction);
    expect(latestView(p2)!.declaredTing).not.toContain('p2');

    for (const terminal of [p1, p3]) {
      const view = latestView(terminal)!;
      if (view.view.phase !== RoundPhase.Claim) continue;
      const pass = await submitAction(terminals, terminal, { type: ClientActionType.PassClaim });
      expect(pass.ok).toBe(true);
    }
    await Promise.all(
      terminals.map((terminal) =>
        terminal.waitUntil(() => {
          const view = latestView(terminal);
          return view && view.view.phase === RoundPhase.Discard && view.view.activePlayerId === 'p2'
            ? view
            : null;
        }, '碰生效轮到 p2 出牌'),
      ),
    );
    const afterPung = latestView(p2)!;
    expect(afterPung.view.phase).toBe(RoundPhase.Discard);
    expect(afterPung.view.activePlayerId).toBe('p2');
    expect(afterPung.view.melds.p2 ?? []).toHaveLength(1);
    expect(afterPung.view.legalActions.discardTileIds).toHaveLength(11);

    const nextDiscard = afterPung.view.legalActions.discardTileIds[0]!;
    const discarded2 = await submitAction(terminals, p2, {
      type: ClientActionType.Discard,
      tileId: nextDiscard,
    });
    expect(discarded2.ok).toBe(true);
    expect(latestView(p0)!.view.phase).toBe(RoundPhase.Claim);
    expect(latestView(p0)!.view.claimWindow?.sourcePlayerId).toBe('p2');
    expect(latestView(p0)!.view.claimWindow?.tileId).toBe(nextDiscard);

    // 其余三家过牌后轮到上家摸牌
    for (const terminal of [p0, p1, p3]) {
      const view = latestView(terminal)!;
      if (view.view.phase !== RoundPhase.Claim) continue;
      const result = await submitAction(terminals, terminal, { type: ClientActionType.PassClaim });
      expect(result.ok).toBe(true);
    }
    await Promise.all(
      terminals.map((terminal) =>
        terminal.waitUntil(() => {
          const view = latestView(terminal);
          return view && view.view.activePlayerId === 'p3' && view.view.phase === RoundPhase.Draw
            ? view
            : null;
        }, '轮到上家摸牌'),
      ),
    );
    expect(roomId).toBeTruthy();
  });

  it('四终端听牌：打牌响应窗口内用旧快照点听仍生效', async () => {
    const { wsUrl } = await startTestServer();
    const { seats } = await createRoomAndJoin(wsUrl, { seed: 295, start: true });
    const terminals = seats.map((seat) => seat.terminal);
    const p0 = seatByPlayerId(seats, 'p0').terminal;
    const p1 = seatByPlayerId(seats, 'p1').terminal;

    const discarded = await submitAction(terminals, p0, {
      type: ClientActionType.Discard,
      tileId: '6s:2',
    });
    expect(discarded.ok).toBe(true);
    const windowSeq = discarded.eventSeq!;
    const pass = await submitAction(terminals, p1, { type: ClientActionType.PassClaim });
    expect(pass.ok).toBe(true);
    expect(pass.eventSeq).toBe(windowSeq + 1);

    const ting = await submitAction(terminals, p0, {
      type: ClientActionType.DeclareTing,
      baseEventSeq: windowSeq,
    });
    expect(ting.ok).toBe(true);
    expect(latestView(p0)!.declaredTing).toContain('p0');
  });

  it('四终端断线重连：宽限内恢复手牌、宽限后离场中止并可重新准备开局', async () => {
    const { wsUrl } = await startTestServer({
      disconnectGraceMs: 200,
      activeDisconnectGraceMs: 600,
    });
    const { roomId, seats } = await createRoomAndJoin(wsUrl, { seed: 20261222, start: true });
    const host = seatByPlayerId(seats, 'p0').terminal;
    const p1Seat = seatByPlayerId(seats, 'p1');
    const p3Seat = seatByPlayerId(seats, 'p3');

    const p1HandBefore = latestView(p1Seat.terminal)!.view.ownHand.map((tile) => tile.id);
    const roundId = latestView(host)!.roundId;
    p1Seat.terminal.close(1000, 'screen-off');
    await host.waitUntil(() => {
      const state = latestState(host);
      return state?.players.find((player) => player.id === 'p1')?.connected === false
        ? state
        : null;
    }, 'p1 断线状态');

    // 宽限内新终端携带凭证重连
    const reconnectedTerminal = await connectTerminal(wsUrl);
    reconnectedTerminal.send(ClientMessageType.Reconnect, {
      roomId,
      playerId: p1Seat.playerId,
      token: p1Seat.token,
    });
    const restored = await reconnectedTerminal.waitUntil(() => {
      const view = latestView(reconnectedTerminal);
      return view && view.viewerId === 'p1' && view.roundId === roundId ? view : null;
    }, 'p1 重连恢复视图');
    expect(restored.view.ownHand.map((tile) => tile.id)).toEqual(p1HandBefore);
    await host.waitUntil(() => {
      const state = latestState(host);
      return state?.players.find((player) => player.id === 'p1')?.connected === true
        ? state
        : null;
    }, 'p1 恢复 connected');
    // 重连后取消宽限定时器，到期也不会被移除
    await sleep(750);
    expect(latestState(host)!.players.some((player) => player.id === 'p1')).toBe(true);
    expect(latestState(host)!.status).toBe(RoomStatus.Playing);

    // 另一名玩家断线且超过宽限：本局中止，房间保持进行中
    const activeTerminals = [
      host,
      reconnectedTerminal,
      seatByPlayerId(seats, 'p2').terminal,
    ];
    p3Seat.terminal.close(1000, 'gone');
    await host.waitUntil(() => {
      const state = latestState(host);
      return state && state.status === RoomStatus.Finished && !state.players.some((player) => player.id === 'p3')
        ? state
        : null;
    }, 'p3 宽限到期被移除', 4000);
    const afterRemove = latestState(host)!;
    expect(afterRemove.players.map((player) => player.id)).toEqual(['p0', 'p1', 'p2']);
    expect(afterRemove.players.every((player) => !player.ready)).toBe(true);
    await Promise.all(
      activeTerminals.map((terminal) =>
        terminal.waitUntil(() => {
          const state = latestState(terminal);
          return state && state.status === RoomStatus.Finished ? state : null;
        }, '剩余终端收到本局中止状态'),
      ),
    );

    // 进行中房间不可加入
    const newcomer = await connectTerminal(wsUrl);
    newcomer.send(ClientMessageType.JoinRoom, { roomId, playerName: '新玩家' });
    const joinError = await newcomer.waitUntil(
      () => newcomer.errors().find((error) => error.code === ErrorCode.RoomInProgress),
      'ROOM_IN_PROGRESS',
    );
    expect(joinError.code).toBe(ErrorCode.RoomInProgress);

    // 携带已被清理的旧身份 identify 会收到明确 NOT_IN_ROOM
    const staleTerminal = await connectTerminal(wsUrl);
    staleTerminal.send(ClientMessageType.Identify, {
      userId: 'stale-user',
      roomId,
      playerId: p3Seat.playerId,
    });
    const staleError = await staleTerminal.waitUntil(
      () =>
        staleTerminal.errors().find((error) => error.code === ErrorCode.NotInRoom) ?? null,
      'identify NOT_IN_ROOM',
    );
    expect(staleError.requestType).toBe(ClientMessageType.Identify);

    // 剩余 3 人全部准备后，由机器人补位开启新局
    for (const terminal of activeTerminals) terminal.send(ClientMessageType.Ready, { roomId });
    const nextViews = await Promise.all(
      activeTerminals.map((terminal) =>
        terminal.waitUntil(() => {
          const view = latestView(terminal);
          return view && view.roundId !== roundId && view.view.phase !== RoundPhase.Finished
            ? view
            : null;
        }, '三人重新开局 player_view'),
      ),
    );
    expect(nextViews.map((view) => view.viewerId).sort()).toEqual(['p0', 'p1', 'p2']);
    for (const view of nextViews) {
      expect(view.scoreboard.bots).toContain('p3');
    }
    expect(latestState(host)!.status).toBe(RoomStatus.Playing);
  });

  it('等待房间离场补位、房主转移与剩余玩家带机器人开局', async () => {
    const { wsUrl } = await startTestServer();
    const { roomId, seats } = await createRoomAndJoin(wsUrl);
    const p0Seat = seatByPlayerId(seats, 'p0');
    const p2Seat = seatByPlayerId(seats, 'p2');
    const p1Seat = seatByPlayerId(seats, 'p1');
    const p3Seat = seatByPlayerId(seats, 'p3');

    p2Seat.terminal.send(ClientMessageType.LeaveRoom, { roomId });
    await p2Seat.terminal.waitUntil(
      () => p2Seat.terminal.latest(ServerMessageType.RoomLeft),
      'p2 room_left',
    );
    await p0Seat.terminal.waitUntil(() => {
      const state = latestState(p0Seat.terminal);
      return state && state.players.length === 3 && !state.players.some((player) => player.id === 'p2')
        ? state
        : null;
    }, 'p2 离开后的 room_state');

    // 新玩家补入空出的西位
    const replacement = await connectTerminal(wsUrl);
    replacement.send(ClientMessageType.JoinRoom, { roomId, playerName: '补位玩家' });
    const joined = (await replacement.waitUntil(
      () => replacement.latest(ServerMessageType.RoomJoined),
      '补位 room_joined',
    )) as RoomJoinedPayload;
    expect(joined.playerId).toBe('p2');
    expect(joined.seat).toBe(2);
    await p0Seat.terminal.waitUntil(() => {
      const state = latestState(p0Seat.terminal);
      return state && state.players.some((player) => player.id === 'p2') ? state : null;
    }, '补位后的 room_state');

    // 房主离开等待房间：房主顺延到剩余座位最靠前的玩家
    p0Seat.terminal.send(ClientMessageType.LeaveRoom, { roomId });
    await p0Seat.terminal.waitUntil(
      () => p0Seat.terminal.latest(ServerMessageType.RoomLeft),
      '房主 room_left',
    );
    const remaining = [p1Seat.terminal, p3Seat.terminal, replacement];
    await Promise.all(
      remaining.map((terminal) =>
        terminal.waitUntil(() => {
          const state = latestState(terminal);
          return state && state.hostPlayerId === 'p1' && state.players.length === 3
            ? state
            : null;
        }, '房主转移为 p1'),
      ),
    );

    for (const terminal of remaining) terminal.send(ClientMessageType.Ready, { roomId });
    await p1Seat.terminal.waitUntil(() => {
      const state = latestState(p1Seat.terminal);
      return state && state.players.every((player) => player.ready) ? state : null;
    }, '剩余玩家全部准备完成');
    await sleep(80);
    expect(latestState(p1Seat.terminal)?.status).toBe(RoomStatus.Waiting);
    // 新房主点击开始后由机器人补齐空位
    p1Seat.terminal.send(ClientMessageType.StartGame, { roomId });
    const views = await Promise.all(
      remaining.map((terminal) =>
        terminal.waitUntil(() => {
          const view = latestView(terminal);
          return view && view.view.phase !== RoundPhase.Finished ? view : null;
        }, '剩余玩家开局'),
      ),
    );
    expect(views.map((view) => view.viewerId).sort()).toEqual(['p1', 'p2', 'p3']);
    for (const view of views) {
      expect(view.scoreboard.bots).toContain('p0');
    }
  });

  it('满四圈整盘、换风调座确认与风位变化（四终端）', async () => {
    const { wsUrl } = await startTestServer();
    const { roomId, seats } = await createRoomAndJoin(wsUrl, {
      seed: 20261222,
      testInstantWin: true,
      start: true,
    });
    const terminals = seats.map((seat) => seat.terminal);
    const host = seats[0]!.terminal;

    let currentRoundId = latestView(host)!.roundId;
    let windOrderBeforeSwap: string[] = [];
    let reachedWindSwap = false;
    for (let hand = 1; hand <= 120; hand += 1) {
      const finishedViews = await Promise.all(
        terminals.map((terminal) =>
          terminal.waitUntil(() => {
            const view = latestView(terminal);
            return view &&
              view.roundId === currentRoundId &&
              view.view.phase === RoundPhase.Finished
              ? view
              : null;
          }, `第 ${hand} 局立即结算`),
        ),
      );
      expect(finishedViews[0]!.view.winResult).toBeTruthy();
      expect(Array.isArray(finishedViews[0]!.remainingWall)).toBe(true);
      const handNumber = finishedViews[0]!.scoreboard.handNumber;
      const scoreSum = Object.values(finishedViews[0]!.scoreboard.scores).reduce(
        (sum, score) => sum + score,
        0,
      );
      expect(scoreSum).toBe(0);
      const finishedState = await host.waitUntil(() => {
        const state = latestState(host);
        return state &&
          state.status === RoomStatus.Finished &&
          state.handNumber === handNumber
          ? state
          : null;
      }, `第 ${hand} 局 room_state finished`);
      const matchEnded = finishedState.matchEnded;
      windOrderBeforeSwap = finishedState.windOrder;

      for (const terminal of terminals) terminal.send(ClientMessageType.Ready, { roomId });

      if (matchEnded) {
        const windState = await host.waitUntil(() => {
          const state = latestState(host);
          return state?.status === RoomStatus.WindSwap ? state : null;
        }, `第 ${hand} 局后进入换风调座`);
        reachedWindSwap = true;
        expect(windState.windSwap?.requiredIds.length).toBe(4);
        expect(windState.windSwap?.confirmedIds.length).toBe(0);

        // 先确认 3 人，仍停留在换风确认阶段
        for (const terminal of terminals.slice(0, 3)) {
          terminal.send(ClientMessageType.ConfirmWindSwap, { roomId });
        }
        await host.waitUntil(() => {
          const state = latestState(host);
          return state?.status === RoomStatus.WindSwap && state.windSwap?.confirmedIds.length === 3
            ? state
            : null;
        }, '三人确认换风');
        expect(latestState(host)!.status).toBe(RoomStatus.WindSwap);

        // 最后一人确认后开启新盘，风位变化且本局带 windSwap 标记
        terminals[3]!.send(ClientMessageType.ConfirmWindSwap, { roomId });
        const swappedViews = await Promise.all(
          terminals.map((terminal) =>
            terminal.waitUntil(() => {
              const view = latestView(terminal);
              return view &&
                view.roundId !== currentRoundId &&
                view.windSwap === true &&
                view.view.phase === RoundPhase.Finished
                ? view
                : null;
            }, '换风后新盘 player_view'),
          ),
        );
        const postSwapState = await host.waitUntil(() => {
          const states = host.all(ServerMessageType.RoomState).map((payload) => payload.state);
          for (let index = states.length - 1; index >= 0; index -= 1) {
            const state = states[index]!;
            if (state.handNumber > handNumber) return state;
          }
          return null;
        }, '换风后新盘 room_state');
        expect(postSwapState.windOrder).not.toEqual(windOrderBeforeSwap);
        expect(postSwapState.dealerId).toBe(postSwapState.windOrder[0]);
        expect(swappedViews.every((view) => view.windSwap === true)).toBe(true);
        break;
      }

      // 未到整盘结束：等待下一局立即结算完成
      currentRoundId = await host.waitUntil(() => {
        const view = latestView(host);
        return view && view.roundId !== currentRoundId && view.view.phase === RoundPhase.Finished
          ? view.roundId
          : null;
      }, `第 ${hand + 1} 局开始`);
    }
    expect(reachedWindSwap).toBe(true);
  }, 30_000);

  it('服务端重启后四终端凭旧凭证重连恢复牌局并继续打完本局', async () => {
    const snapshotDir = await makeTempDir('mcr-restart-snap-');
    const first = await startTestServer({ snapshotDir });
    const setup = await createRoomAndJoin(first.wsUrl, { seed: 20261222, start: true });
    const p0 = seatByPlayerId(setup.seats, 'p0').terminal;
    const initial = latestView(p0)!;
    const discarded = await submitAction(setup.terminals, p0, {
      type: ClientActionType.Discard,
      tileId: initial.view.legalActions.discardTileIds[0]!,
    });
    expect(discarded.ok).toBe(true);
    const beforeRestart = setup.terminals.map((terminal) => latestView(terminal)!);
    const credentials = setup.seats.map((seat) => ({
      playerId: seat.playerId,
      token: seat.token,
      handIds: latestView(seat.terminal)!.view.ownHand.map((tile) => tile.id),
      lastEventSeq: latestView(seat.terminal)!.lastEventSeq,
    }));
    await first.server.service.roomManager.flush();
    for (const terminal of setup.terminals) terminal.close();
    await first.server.stop();

    const second = await startTestServer({ snapshotDir });
    const restoredTerminals: WsTerminal[] = [];
    for (const credential of credentials) {
      const terminal = await connectTerminal(second.wsUrl);
      restoredTerminals.push(terminal);
      terminal.send(ClientMessageType.Reconnect, {
        roomId: setup.roomId,
        playerId: credential.playerId,
        token: credential.token,
      });
      const view = await terminal.waitUntil(() => {
        const current = latestView(terminal);
        return current && current.viewerId === credential.playerId ? current : null;
      }, `重启后恢复 ${credential.playerId}`);
      expect(view.roundId).toBe(beforeRestart[0]!.roundId);
      expect(view.view.ownHand.map((tile) => tile.id)).toEqual(credential.handIds);
      expect(view.lastEventSeq).toBe(credential.lastEventSeq);
    }
    expect(latestState(restoredTerminals[0]!)?.status).toBe(RoomStatus.Playing);

    const finished = await autoPlayRound(restoredTerminals);
    expect(finished.view.phase).toBe(RoundPhase.Finished);
    expect(Boolean(finished.view.winResult || finished.view.drawResult)).toBe(true);
  }, 30_000);

  it('等待房间：全员准备不自动开局，房主点击开始后随机风向并触发换风揭晓', async () => {
    const { wsUrl } = await startTestServer({
      initialWindShuffle: () => ['p2', 'p0', 'p3', 'p1'],
    });
    const { roomId, seats } = await createRoomAndJoin(wsUrl);
    const terminals = seats.map((seat) => seat.terminal);
    const host = seatByPlayerId(seats, 'p0').terminal;
    const guest = seatByPlayerId(seats, 'p2').terminal;

    const waitingState = latestState(host)!;
    expect(waitingState.status).toBe(RoomStatus.Waiting);
    expect(waitingState.windOrder).toEqual([]);
    expect(waitingState.handNumber).toBe(0);

    // 非房主不能开始
    guest.send(ClientMessageType.StartGame, { roomId });
    const notHost = await guest.waitUntil(
      () => guest.errors().find((error) => error.code === ErrorCode.NotHost) ?? null,
      'NOT_HOST',
    );
    expect(notHost.requestType).toBe(ClientMessageType.StartGame);

    // 还有玩家未准备时房主不能开始
    host.send(ClientMessageType.StartGame, { roomId });
    const notReady = await host.waitUntil(
      () => host.errors().find((error) => error.code === ErrorCode.PlayersNotReady) ?? null,
      'PLAYERS_NOT_READY',
    );
    expect(notReady.requestType).toBe(ClientMessageType.StartGame);

    // 全员准备后仍停留在等待房间，不会自动开局
    for (const terminal of terminals) terminal.send(ClientMessageType.Ready, { roomId });
    await Promise.all(
      terminals.map((terminal) =>
        terminal.waitUntil(() => {
          const state = latestState(terminal);
          return state && state.players.every((player) => player.ready) ? state : null;
        }, '全员已准备'),
      ),
    );
    await sleep(120);
    expect(latestState(host)!.status).toBe(RoomStatus.Waiting);
    expect(terminals.every((terminal) => latestView(terminal) === null)).toBe(true);

    // 房主点击开始后按随机风向开局，并带 windSwap + windReveal 标记供客户端播放换风动画
    host.send(ClientMessageType.StartGame, { roomId });
    const views = await Promise.all(
      terminals.map((terminal) =>
        terminal.waitUntil(() => {
          const view = latestView(terminal);
          return view && view.roomId === roomId && view.view.phase !== RoundPhase.Finished
            ? view
            : null;
        }, '房主开始后的 player_view'),
      ),
    );
    const startedState = await host.waitUntil(() => {
      const state = latestState(host);
      return state && state.status === RoomStatus.Playing ? state : null;
    }, '房主开始后的 room_state');
    expect(startedState.windOrder).toEqual(['p2', 'p0', 'p3', 'p1']);
    expect(startedState.dealerId).toBe('p2');
    expect(startedState.handNumber).toBe(1);
    for (const view of views) {
      expect(view.view.playerOrder).toEqual(['p2', 'p0', 'p3', 'p1']);
      expect(view.view.dealerId).toBe('p2');
      expect(view.windSwap).toBe(true);
      expect(view.windReveal).toBe(true);
      expect(view.view.ownHand).toHaveLength(view.viewerId === 'p2' ? 14 : 13);
    }
  });

  it('四终端上传日志到服务端并可通过 /api/client-logs 查看', async () => {
    const clientLogDir = await makeTempDir('mcr-client-logs-');
    const { httpBase } = await startTestServer({ clientLogDir });
    const uploads = await Promise.all(
      ['p0', 'p1', 'p2', 'p3'].map(async (playerId, index) => {
        const response = await fetch(`${httpBase}/api/client-logs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            logs: `[12:00:0${index}.000] test.log ${playerId} 四终端日志`,
            meta: { playerId, roomId: 'ROOM1', route: 'game' },
          }),
        });
        expect(response.status).toBe(200);
        return (await response.json()) as { ok: boolean; id: string; url: string };
      }),
    );
    expect(uploads.every((item) => item.ok && item.id)).toBe(true);
    expect(new Set(uploads.map((item) => item.id)).size).toBe(4);

    const listResponse = await fetch(`${httpBase}/api/client-logs?format=json`);
    expect(listResponse.status).toBe(200);
    const list = (await listResponse.json()) as {
      ok: boolean;
      count: number;
      logs: Array<{ id: string; size: number; url: string }>;
    };
    expect(list.ok).toBe(true);
    expect(list.count).toBe(4);
    expect(list.logs.map((item) => item.id).sort()).toEqual(uploads.map((item) => item.id).sort());

    const html = await (await fetch(`${httpBase}/api/client-logs`)).text();
    expect(html).toContain('客户端日志');
    for (const upload of uploads) expect(html).toContain(upload.id);

    const single = await fetch(`${httpBase}/api/client-logs/${uploads[0]!.id}`);
    expect(single.status).toBe(200);
    const text = await single.text();
    expect(text).toContain('四终端日志');
    expect(text).toContain('"roomId":"ROOM1"');
    expect(text).toContain('"playerId":"p0"');

    const download = await fetch(`${httpBase}/api/client-logs/${uploads[0]!.id}?download=1`);
    expect(download.headers.get('content-disposition')).toContain('attachment');
    const badId = await fetch(`${httpBase}/api/client-logs/..%2Fevil`);
    expect(badId.status).toBe(400);
    const empty = await fetch(`${httpBase}/api/client-logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ logs: '   ' }),
    });
    expect(empty.status).toBe(400);
    const hostInfo = await fetch(`${httpBase}/api/host-info`);
    expect(hostInfo.status).toBe(200);
    const hostInfoPayload = (await hostInfo.json()) as { port: number; urls: string[] };
    expect(hostInfoPayload.port).toBe(Number(new URL(httpBase).port));
    expect(Array.isArray(hostInfoPayload.urls)).toBe(true);
  });
});
