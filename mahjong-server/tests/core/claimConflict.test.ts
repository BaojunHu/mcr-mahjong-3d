import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createMcrTileSet,
  isMcrFlowerTile,
  isMcrStructureTile,
  type McrPhysicalTile,
} from 'miaoda-game-mcr-mahjong-analysis-core';
import { createMcrRound, type McrClaimOption, type McrRoundState } from 'miaoda-game-mcr-mahjong-rules';
import { FakeClock } from '../../src/adapters/memory/fakeClock.js';
import { MemorySnapshotStore } from '../../src/adapters/memory/memorySnapshotStore.js';
import {
  ClaimKind,
  ClaimWindowKind,
  ClientActionType,
  MeldKind,
  RoomStatus,
  RoundPhase,
  ServerMessageType,
  Wind,
} from '../../src/core/enums.js';
import { applyFanGate } from '../../src/core/fanGate.js';
import { GameController } from '../../src/core/gameController.js';
import type { ActionResultPayload, ClientAction, PlayerViewPayload } from '../../src/core/protocol.js';
import { RoomManager, type RoomNotifier } from '../../src/core/roomManager.js';
import type { LobbyState, RoomSettings, SeatPlayerId } from '../../src/core/types.js';
import { silentLogger } from '../../src/ports/logger.js';

const PLAYER_IDS = ['p0', 'p1', 'p2', 'p3'] as const;
type SeatId = (typeof PLAYER_IDS)[number];

/**
 * 构造与线上事故一致的牌局：
 * - p0（我）：手里 2p3p，等着吃 4p；13 张
 * - p1（下家）：散牌，对 4p 无吃碰胡
 * - p2（对家）：听 4p（44p + 123m + 456m + 789s + 11s），另多一张 9m 待打出
 * - p3（上家）：散牌，牌墙顶放第三张 4p，随后摸到并打出
 */
function buildConflictState(): McrRoundState {
  const template = createMcrRound({
    playerIds: [...PLAYER_IDS],
    seed: 20261229,
    roundWind: Wind.East,
    dealerId: 'p0',
  });
  const pool = [...createMcrTileSet()];
  const take = (face: string): McrPhysicalTile => {
    const index = pool.findIndex((tile) => tile.face === face);
    if (index < 0) throw new Error(`构造牌局缺少 ${face}`);
    return pool.splice(index, 1)[0]!;
  };
  const takeAll = (faces: readonly string[]): McrPhysicalTile[] => faces.map(take);
  const hands: Record<SeatId, McrPhysicalTile[]> = {
    p0: takeAll(['2p', '3p', '1m', '9m', '1s', '9s', 'E', 'S', 'W', 'N', 'C', 'F', 'P']),
    p1: takeAll(['7m', '8m', '2p', '5p', '8p', '2s', '5s', '8s', 'E', 'F', 'P', 'C', 'S']),
    p2: takeAll(['4p', '4p', '1m', '2m', '3m', '4m', '5m', '6m', '7s', '8s', '9s', '1s', '1s', '9m']),
    p3: takeAll(['1p', '1p', '1p', '9p', '9p', '9p', '2s', '3s', '4s', 'E', 'E', 'S', 'S']),
  };
  const extraTile = hands.p2[hands.p2.length - 1]!;
  // 牌墙顶放第三张四筒，上家摸到后打出
  const flowTile = take('4p');
  const wall = [flowTile, ...pool.filter((tile) => isMcrStructureTile(tile.face))];
  const flowers: Record<SeatId, McrPhysicalTile[]> = { p0: [], p1: [], p2: [], p3: [] };
  pool
    .filter((tile) => isMcrFlowerTile(tile.face))
    .forEach((tile, index) => {
      flowers[index % 2 === 0 ? 'p1' : 'p3'].push(tile);
    });

  return {
    ...template,
    hands,
    flowers,
    melds: { p0: [], p1: [], p2: [], p3: [] },
    discardPile: [],
    wall,
    phase: RoundPhase.Discard,
    activePlayerId: 'p2',
    drewThisTurn: true,
    lastDrawnTileId: extraTile.id,
    turnSource: 'wall',
    pendingFlowerTileId: null,
    claimWindow: null,
    winResult: null,
    drawResult: null,
    actionHistory: [],
  };
}

/** 用固定脚本状态替代随机洗牌，其余逻辑走真实 GameController。 */
class ScriptedGameController extends GameController {
  constructor(
    clock: FakeClock,
    private readonly scripted: McrRoundState,
  ) {
    super(clock);
  }

  override createRound(
    settings: RoomSettings,
    _seed?: number,
    _options?: {
      dealerId?: string;
      playerOrder?: readonly string[];
      roundWind?: RoomSettings['roundWind'];
      testWinnerId?: string;
    },
  ): McrRoundState {
    applyFanGate(settings.requireEightFan);
    return structuredClone(this.scripted);
  }
}

interface SentMessage {
  type: ServerMessageType;
  payload: unknown;
}

interface ConflictHarness {
  roomId: string;
  view(playerId: SeatPlayerId): PlayerViewPayload;
  roomState(playerId: SeatPlayerId): LobbyState | null;
  submit(
    playerId: SeatPlayerId,
    type: ClientActionType,
    extra?: Omit<Partial<ClientAction>, 'clientActionId' | 'roundId' | 'playerId' | 'type'>,
  ): ActionResultPayload;
}

function startConflictRoom(state: McrRoundState = buildConflictState()): ConflictHarness {
  const clock = new FakeClock();
  const game = new ScriptedGameController(clock, state);
  const inbox = new Map<string, SentMessage[]>();
  const notifier: RoomNotifier = {
    roomListChanged: () => {},
    send: (_roomId, playerId, message) => {
      const list = inbox.get(playerId) ?? [];
      list.push({ type: message.type, payload: message.payload });
      inbox.set(playerId, list);
    },
  };
  const manager = new RoomManager({
    clock,
    snapshots: new MemorySnapshotStore(),
    logger: silentLogger,
    game,
    notifier,
    disconnectGraceMs: 30_000,
    shuffleInitialWindOrder: (order) => [...order],
  });
  const created = manager.createRoom({
    playerName: '我',
    seed: 1,
    settings: { requireEightFan: false, roundWind: Wind.East },
  });
  // 入座顺序：东(p0) → 西(p2) → 南(p1) → 北(p3)
  manager.joinRoom({ roomId: created.roomId, playerName: '对家' });
  manager.joinRoom({ roomId: created.roomId, playerName: '下家' });
  manager.joinRoom({ roomId: created.roomId, playerName: '上家' });
  for (const id of PLAYER_IDS) manager.setReady(created.roomId, id, true);
  manager.startGameByHost(created.roomId, 'p0');

  const lastPayload = (playerId: SeatPlayerId, type: ServerMessageType): unknown => {
    const messages = inbox.get(playerId) ?? [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (message && message.type === type) return message.payload;
    }
    return null;
  };

  const view = (playerId: SeatPlayerId): PlayerViewPayload => {
    const payload = lastPayload(playerId, ServerMessageType.PlayerView);
    if (!payload) throw new Error(`${playerId} 未收到 player_view`);
    return payload as PlayerViewPayload;
  };

  return {
    roomId: created.roomId,
    view,
    roomState: (playerId) => {
      const payload = lastPayload(playerId, ServerMessageType.RoomState);
      return payload ? (payload as { state: LobbyState }).state : null;
    },
    submit: (playerId, type, extra) => {
      const current = view(playerId);
      return manager.submitAction(created.roomId, playerId, {
        clientActionId: randomUUID(),
        roundId: current.roundId,
        playerId,
        type,
        baseEventSeq: current.lastEventSeq,
        ...extra,
      });
    },
  };
}

/** 对家打出多余的 9m，其他三家依次过牌，上家摸到并打出第三张四筒，打开四筒响应窗口。 */
function openFourDotsWindow(h: ConflictHarness): void {
  const p2 = h.view('p2');
  const extra = p2.view.ownHand.find((tile) => tile.face === '9m');
  expect(extra).toBeTruthy();
  const discarded = h.submit('p2', ClientActionType.Discard, { tileId: extra!.id });
  expect(discarded.ok).toBe(true);

  expect(h.submit('p0', ClientActionType.PassClaim).ok).toBe(true);
  expect(h.submit('p1', ClientActionType.PassClaim).ok).toBe(true);
  expect(h.submit('p3', ClientActionType.PassClaim).ok).toBe(true);

  expect(h.view('p3').view.phase).toBe(RoundPhase.Draw);
  expect(h.view('p3').view.activePlayerId).toBe('p3');
  const drawn = h.submit('p3', ClientActionType.Draw);
  expect(drawn.ok).toBe(true);
  const drawnTileId = h.view('p3').view.lastDrawnTileId;
  expect(drawnTileId).toBeTruthy();
  expect(h.view('p3').view.ownHand.find((tile) => tile.id === drawnTileId)?.face).toBe('4p');
  const flowDiscard = h.submit('p3', ClientActionType.Discard, { tileId: drawnTileId! });
  expect(flowDiscard.ok).toBe(true);
  expect(h.view('p0').view.phase).toBe(RoundPhase.Claim);
}

describe('吃 / 碰 / 胡 冲突场景（四筒）', () => {
  it('对家打牌后旧快照点听生效；我吃四筒、对家只能胡四筒，最终对家和牌不卡死', () => {
    const h = startConflictRoom();
    const p2HandBefore = h.view('p2').view.ownHand;
    const extra = p2HandBefore.find((tile) => tile.face === '9m');
    expect(extra).toBeTruthy();

    // 1. 对家打出多余的 9m，打开响应窗口
    const discarded = h.submit('p2', ClientActionType.Discard, { tileId: extra!.id });
    expect(discarded.ok).toBe(true);
    const windowStartSeq = discarded.eventSeq!;

    // 2. 我家自动过牌先推进 eventSeq（模拟并发响应）
    const pass0 = h.submit('p0', ClientActionType.PassClaim);
    expect(pass0.ok).toBe(true);
    expect(pass0.eventSeq).toBe(windowStartSeq + 1);

    // 3. 对家仍用窗口刚开启时的旧快照点「听」：修复前会被 STALE_VIEW 拒绝导致听牌未生效
    const ting = h.submit('p2', ClientActionType.DeclareTing, { baseEventSeq: windowStartSeq });
    expect(ting.ok).toBe(true);
    expect(h.view('p2').declaredTing).toContain('p2');

    // 4. 余下两家过牌，响应窗口结算，轮到上家摸牌
    expect(h.submit('p1', ClientActionType.PassClaim).ok).toBe(true);
    expect(h.submit('p3', ClientActionType.PassClaim).ok).toBe(true);
    expect(h.view('p3').view.phase).toBe(RoundPhase.Draw);
    expect(h.view('p3').view.activePlayerId).toBe('p3');

    // 5. 上家摸到第三张四筒并打出
    const drawn = h.submit('p3', ClientActionType.Draw);
    expect(drawn.ok).toBe(true);
    const drawnTileId = h.view('p3').view.lastDrawnTileId;
    expect(drawnTileId).toBeTruthy();
    expect(h.view('p3').view.ownHand.find((tile) => tile.id === drawnTileId)?.face).toBe('4p');
    expect(h.submit('p3', ClientActionType.Discard, { tileId: drawnTileId! }).ok).toBe(true);

    // 6. 听四筒的对家视图里只剩「胡」，不再出现「碰」
    const p2Claim = h.view('p2');
    expect(p2Claim.view.phase).toBe(RoundPhase.Claim);
    expect(p2Claim.view.claimWindow?.tileId).toBe(drawnTileId);
    expect(p2Claim.view.legalActions.claimOptions.map((option) => option.kind)).toEqual([ClaimKind.Win]);

    // 即使对家误触/伪造「碰四筒」，服务端也以已听牌拒绝，不会结算成碰
    const p2FourDots = p2Claim.view.ownHand.filter((tile) => tile.face === '4p').map((tile) => tile.id);
    expect(p2FourDots).toHaveLength(2);
    const forgedPung = h.submit('p2', ClientActionType.ClaimDiscard, {
      option: { kind: ClaimKind.Pung, handTileIds: p2FourDots },
    });
    expect(forgedPung.ok).toBe(false);
    expect(forgedPung.error?.code).toBe('INVALID_ACTION');
    expect(forgedPung.error?.message).toBe('已听牌，只能和牌');

    // 7. 我先点吃四筒，对家点胡四筒，下家过牌：吃与胡并存时胡优先
    const p0Claim = h.view('p0');
    const chow = p0Claim.view.legalActions.claimOptions.find((option) => option.kind === ClaimKind.Chow);
    expect(chow).toBeTruthy();
    expect(h.submit('p0', ClientActionType.ClaimDiscard, { option: chow }).ok).toBe(true);

    const winOption = h.view('p2').view.legalActions.claimOptions.find((option) => option.kind === ClaimKind.Win);
    expect(winOption).toBeTruthy();
    expect(h.submit('p2', ClientActionType.ClaimDiscard, { option: winOption }).ok).toBe(true);
    expect(h.submit('p1', ClientActionType.PassClaim).ok).toBe(true);

    // 8. 对家点炮和牌，听牌 +1 番生效，牌局正常结束
    const finished = h.view('p0');
    expect(finished.view.phase).toBe(RoundPhase.Finished);
    expect(finished.view.winResult?.winnerId).toBe('p2');
    expect(finished.view.winResult?.discarderId).toBe('p3');
    expect(finished.declaredTing).toContain('p2');
    const analysis = finished.view.winResult?.analysis as unknown as
      | { occurrences?: Array<{ name: string }> }
      | undefined;
    expect(analysis?.occurrences?.some((occurrence) => occurrence.name === '听牌')).toBe(true);
    expect(h.roomState('p0')?.status).toBe(RoomStatus.Finished);
  });

  it('对家听牌未生效时会看到「碰」选项；已选碰后不能再点听，碰四筒后可正常出牌不卡死', () => {
    const h = startConflictRoom();
    openFourDotsWindow(h);

    // 1. 未进入听牌状态时，对家确实同时有「胡」和「碰」（这就是事故里触发碰四筒的前置条件）
    const p2Options = h.view('p2').view.legalActions.claimOptions;
    expect(p2Options.some((option) => option.kind === ClaimKind.Win)).toBe(true);
    expect(p2Options.some((option) => option.kind === ClaimKind.Pung)).toBe(true);

    // 2. 我点吃四筒，对家误触点碰四筒
    const chow = h.view('p0').view.legalActions.claimOptions.find((option) => option.kind === ClaimKind.Chow);
    expect(chow).toBeTruthy();
    expect(h.submit('p0', ClientActionType.ClaimDiscard, { option: chow }).ok).toBe(true);
    const pung = h.view('p2').view.legalActions.claimOptions.find((option) => option.kind === ClaimKind.Pung);
    expect(pung).toBeTruthy();
    expect(h.submit('p2', ClientActionType.ClaimDiscard, { option: pung }).ok).toBe(true);

    // 3. 等待其他家响应期间对家再点「听」：修复前会成功登记，随后碰生效导致无法出牌卡死
    const ting = h.submit('p2', ClientActionType.DeclareTing);
    expect(ting.ok).toBe(false);
    expect(ting.error?.code).toBe('INVALID_ACTION');
    expect(ting.error?.message).toBe('已响应本次出牌，不能宣言听牌');
    expect(h.view('p2').declaredTing).not.toContain('p2');

    // 4. 下家过牌：碰优先于吃，对家碰四筒生效并取得出牌权
    expect(h.submit('p1', ClientActionType.PassClaim).ok).toBe(true);
    const afterPung = h.view('p2');
    expect(afterPung.view.phase).toBe(RoundPhase.Discard);
    expect(afterPung.view.activePlayerId).toBe('p2');
    expect(afterPung.declaredTing).not.toContain('p2');
    const melds = afterPung.view.melds.p2 ?? [];
    expect(melds).toHaveLength(1);
    const meld = melds[0]!;
    expect(meld.kind).toBe(MeldKind.Pung);
    expect('tiles' in meld && meld.tiles.map((tile) => tile.face)).toEqual(['4p', '4p', '4p']);

    // 5. 碰后虽无刚摸的牌，但对家未被标记听牌，仍可正常选牌打出，对局继续
    const discardIds = afterPung.view.legalActions.discardTileIds;
    expect(discardIds).toHaveLength(11);
    const discardedTileId = discardIds[0]!;
    expect(h.submit('p2', ClientActionType.Discard, { tileId: discardedTileId }).ok).toBe(true);
    const afterDiscard = h.view('p0');
    expect(afterDiscard.view.phase).toBe(RoundPhase.Claim);
    expect(afterDiscard.view.claimWindow?.sourcePlayerId).toBe('p2');
    expect(afterDiscard.view.claimWindow?.tileId).toBe(discardedTileId);

    // 其余三家过牌后轮到上家摸牌，对局正常继续
    expect(h.submit('p0', ClientActionType.PassClaim).ok).toBe(true);
    expect(h.submit('p1', ClientActionType.PassClaim).ok).toBe(true);
    expect(h.submit('p3', ClientActionType.PassClaim).ok).toBe(true);
    const next = h.view('p0');
    expect(next.view.activePlayerId).toBe('p3');
    expect(next.view.phase).toBe(RoundPhase.Draw);
  });
});

/** 构造一炮多响牌局：上家 p3 打出 7m，p0 与对家 p2 同时可点和（均为清一色）。 */
function buildMultiWinState(): McrRoundState {
  const template = createMcrRound({
    playerIds: [...PLAYER_IDS],
    seed: 20261231,
    roundWind: Wind.East,
    dealerId: 'p0',
  });
  const pool = [...createMcrTileSet()];
  const take = (face: string): McrPhysicalTile => {
    const index = pool.findIndex((tile) => tile.face === face);
    if (index < 0) throw new Error(`构造一炮多响牌局缺少 ${face}`);
    return pool.splice(index, 1)[0]!;
  };
  const takeAll = (faces: readonly string[]): McrPhysicalTile[] => faces.map(take);
  const makePung = (face: string, from: SeatId) => {
    const tiles = takeAll([face, face, face]);
    return {
      kind: MeldKind.Pung,
      exposure: 'melded' as const,
      tiles,
      claimedTileId: tiles[0]!.id,
      fromPlayerId: from,
    };
  };
  const melds = {
    p0: [makePung('8m', 'p2'), makePung('9m', 'p3')],
    p1: [],
    p2: [makePung('1m', 'p0'), makePung('2m', 'p3')],
    p3: [],
  };
  const discard = take('7m');
  const hands: Record<SeatId, McrPhysicalTile[]> = {
    p0: takeAll(['1m', '2m', '3m', '4m', '5m', '6m', '7m']),
    p1: [],
    p2: takeAll(['3m', '4m', '5m', '6m', '7m', '7m', '8m']),
    p3: [],
  };
  const takeStructure = (): McrPhysicalTile => {
    const index = pool.findIndex((tile) => isMcrStructureTile(tile.face));
    if (index < 0) throw new Error('构造一炮多响牌局余牌不足');
    return pool.splice(index, 1)[0]!;
  };
  for (const seat of ['p1', 'p3'] as const) {
    while (hands[seat].length < 13) hands[seat].push(takeStructure());
  }
  const flowers: Record<SeatId, McrPhysicalTile[]> = { p0: [], p1: [], p2: [], p3: [] };
  pool
    .filter((tile) => isMcrFlowerTile(tile.face))
    .forEach((tile, index) => {
      flowers[index % 2 === 0 ? 'p1' : 'p3'].push(tile);
    });
  const wall = pool.filter((tile) => isMcrStructureTile(tile.face));
  return {
    ...template,
    hands,
    flowers,
    melds,
    discardPile: [discard],
    wall,
    phase: RoundPhase.Claim,
    activePlayerId: 'p3',
    drewThisTurn: false,
    lastDrawnTileId: null,
    turnSource: null,
    pendingFlowerTileId: null,
    claimWindow: {
      kind: ClaimWindowKind.Discard,
      sourcePlayerId: 'p3',
      tileId: discard.id,
      meldIndex: null,
      responses: {},
    },
    winResult: null,
    drawResult: null,
    actionHistory: [{ type: ClientActionType.Discard, playerId: 'p3', tileId: discard.id }],
  };
}

describe('一炮多响（多家同时和同一张弃牌）', () => {
  it('p0 与对家 p2 同时点和 7m：两家都算和牌、分别结算、记分汇总', () => {
    const h = startConflictRoom(buildMultiWinState());
    const p0View = h.view('p0');
    const p2View = h.view('p2');
    expect(p0View.view.phase).toBe(RoundPhase.Claim);
    expect(p2View.view.phase).toBe(RoundPhase.Claim);
    const p0Win = p0View.view.legalActions.claimOptions.find((option) => option.kind === ClaimKind.Win);
    const p2Win = p2View.view.legalActions.claimOptions.find((option) => option.kind === ClaimKind.Win);
    expect(p0Win).toBeTruthy();
    expect(p2Win).toBeTruthy();

    expect(h.submit('p0', ClientActionType.ClaimDiscard, { option: p0Win }).ok).toBe(true);
    expect(h.submit('p1', ClientActionType.PassClaim).ok).toBe(true);
    expect(h.submit('p2', ClientActionType.ClaimDiscard, { option: p2Win }).ok).toBe(true);

    const finished = h.view('p0');
    expect(finished.view.phase).toBe(RoundPhase.Finished);
    const results = finished.view.winResults;
    expect(results).toHaveLength(2);
    expect(results?.map((result) => result.winnerId)).toEqual(['p0', 'p2']);
    expect(finished.view.winResult?.winnerId).toBe('p0');
    expect(results?.every((result) => result.discarderId === 'p3' && result.winMethod === 'discard')).toBe(true);
    expect(finished.winningHands).toHaveLength(2);
    expect(finished.winningHands?.every((hand) => hand.concealed.length === 8)).toBe(true);
    expect(finished.winningHand?.concealed).toHaveLength(8);

    // 两家分别与放炮者 p3 结算，分数汇总后仍为零和
    const expectedDeltas: Record<SeatId, number> = { p0: 0, p1: 0, p2: 0, p3: 0 };
    for (const result of results ?? []) {
      expect(result.settlement.totalFan).toBeGreaterThanOrEqual(8);
      for (const id of PLAYER_IDS) expectedDeltas[id] += result.settlement.deltas[id] ?? 0;
    }
    expect(expectedDeltas.p0).toBeGreaterThan(0);
    expect(expectedDeltas.p2).toBeGreaterThan(0);
    expect(expectedDeltas.p3).toBe(-(expectedDeltas.p0 + expectedDeltas.p2));
    expect(expectedDeltas.p1).toBe(0);
    expect(Object.values(expectedDeltas).reduce((sum, value) => sum + value, 0)).toBe(0);

    const roomState = h.roomState('p0');
    expect(roomState?.status).toBe(RoomStatus.Finished);
    expect(roomState?.scores.p0).toBe(expectedDeltas.p0);
    expect(roomState?.scores.p2).toBe(expectedDeltas.p2);
    expect(roomState?.scores.p3).toBe(expectedDeltas.p3);
  });
});

/** 构造三家一炮多响牌局：上家 p3 打出 7m，p0 / p1 / p2 三家同时可点和（均为混一色 + 碰碰胡）。 */
function buildTripleWinState(): McrRoundState {
  const template = createMcrRound({
    playerIds: [...PLAYER_IDS],
    seed: 20261232,
    roundWind: Wind.East,
    dealerId: 'p0',
  });
  const pool = [...createMcrTileSet()];
  const take = (face: string): McrPhysicalTile => {
    const index = pool.findIndex((tile) => tile.face === face);
    if (index < 0) throw new Error(`构造三家一炮多响牌局缺少 ${face}`);
    return pool.splice(index, 1)[0]!;
  };
  const takeAll = (faces: readonly string[]): McrPhysicalTile[] => faces.map(take);
  const makePung = (face: string, from: SeatId) => {
    const tiles = takeAll([face, face, face]);
    return {
      kind: MeldKind.Pung,
      exposure: 'melded' as const,
      tiles,
      claimedTileId: tiles[0]!.id,
      fromPlayerId: from,
    };
  };
  const melds = {
    p0: [makePung('1m', 'p2'), makePung('9m', 'p3')],
    p1: [makePung('1p', 'p0'), makePung('9p', 'p3')],
    p2: [makePung('1s', 'p0'), makePung('9s', 'p1')],
    p3: [],
  };
  const discard = take('7m');
  const hands: Record<SeatId, McrPhysicalTile[]> = {
    p0: takeAll(['E', 'E', 'E', 'S', 'S', 'S', '7m']),
    p1: takeAll(['W', 'W', 'W', 'N', 'N', 'N', '7m']),
    p2: takeAll(['C', 'C', 'C', 'F', 'F', 'F', '7m']),
    p3: [],
  };
  const takeStructure = (): McrPhysicalTile => {
    const index = pool.findIndex((tile) => isMcrStructureTile(tile.face));
    if (index < 0) throw new Error('构造三家一炮多响牌局余牌不足');
    return pool.splice(index, 1)[0]!;
  };
  while (hands.p3.length < 13) hands.p3.push(takeStructure());
  const flowers: Record<SeatId, McrPhysicalTile[]> = { p0: [], p1: [], p2: [], p3: [] };
  pool
    .filter((tile) => isMcrFlowerTile(tile.face))
    .forEach((tile, index) => {
      flowers[index % 2 === 0 ? 'p1' : 'p3'].push(tile);
    });
  const wall = pool.filter((tile) => isMcrStructureTile(tile.face));
  return {
    ...template,
    hands,
    flowers,
    melds,
    discardPile: [discard],
    wall,
    phase: RoundPhase.Claim,
    activePlayerId: 'p3',
    drewThisTurn: false,
    lastDrawnTileId: null,
    turnSource: null,
    pendingFlowerTileId: null,
    claimWindow: {
      kind: ClaimWindowKind.Discard,
      sourcePlayerId: 'p3',
      tileId: discard.id,
      meldIndex: null,
      responses: {},
    },
    winResult: null,
    drawResult: null,
    actionHistory: [{ type: ClientActionType.Discard, playerId: 'p3', tileId: discard.id }],
  };
}

describe('一炮多响（三家同时和同一张弃牌）', () => {
  it('p0 / p1 / p2 三家同时点和 7m：三家都算和牌、分别结算、记分汇总', () => {
    const h = startConflictRoom(buildTripleWinState());
    const claims: Array<{ id: SeatId; option: McrClaimOption }> = [];
    for (const id of ['p0', 'p1', 'p2'] as const) {
      const view = h.view(id).view;
      expect(view.phase).toBe(RoundPhase.Claim);
      const option = view.legalActions.claimOptions.find((item) => item.kind === ClaimKind.Win);
      expect(option).toBeTruthy();
      claims.push({ id, option });
    }
    for (const { id, option } of claims) {
      expect(h.submit(id, ClientActionType.ClaimDiscard, { option }).ok).toBe(true);
    }

    const finished = h.view('p3');
    expect(finished.view.phase).toBe(RoundPhase.Finished);
    const results = finished.view.winResults;
    expect(results).toHaveLength(3);
    expect(results?.map((result) => result.winnerId)).toEqual(['p0', 'p1', 'p2']);
    expect(finished.winningHands).toHaveLength(3);
    expect(finished.winningHands?.every((hand) => hand.concealed.length === 8)).toBe(true);

    // 三家分别与放炮者 p3 结算，分数汇总后仍为零和
    const expectedDeltas: Record<SeatId, number> = { p0: 0, p1: 0, p2: 0, p3: 0 };
    for (const result of results ?? []) {
      expect(result.settlement.totalFan).toBeGreaterThanOrEqual(8);
      for (const id of PLAYER_IDS) expectedDeltas[id] += result.settlement.deltas[id] ?? 0;
    }
    expect(expectedDeltas.p0).toBeGreaterThan(0);
    expect(expectedDeltas.p1).toBeGreaterThan(0);
    expect(expectedDeltas.p2).toBeGreaterThan(0);
    expect(expectedDeltas.p3).toBe(-(expectedDeltas.p0 + expectedDeltas.p1 + expectedDeltas.p2));

    const roomState = h.roomState('p3');
    expect(roomState?.status).toBe(RoomStatus.Finished);
    expect(roomState?.scores.p0).toBe(expectedDeltas.p0);
    expect(roomState?.scores.p1).toBe(expectedDeltas.p1);
    expect(roomState?.scores.p2).toBe(expectedDeltas.p2);
    expect(roomState?.scores.p3).toBe(expectedDeltas.p3);
  });
});
