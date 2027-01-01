import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { restoreMcrRoundState } from 'miaoda-game-mcr-mahjong-rules';
import type { McrRoundEvent, McrRoundState } from 'miaoda-game-mcr-mahjong-rules';
import type { Clock, TimerHandle } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { SnapshotStore } from '../ports/snapshotStore.js';
import { ServiceError } from './errors.js';
import { decideBotClaim, decideBotTurn } from './bot.js';
import {
  BotLevel,
  ClaimKind,
  ClientActionType,
  ErrorCode,
  FeltTheme,
  HandOutcome,
  PlayerGender,
  RoomStatus,
  RoundPhase,
  RuleEventType,
  ServerMessageType,
  WinMethod,
  Wind,
} from './enums.js';
import { GameController } from './gameController.js';
import type { ViewMeta } from './gameController.js';
import { allWinResults, effectiveWinResults } from './ting.js';
import type {
  ActionResultPayload,
  ClientAction,
  RoomCreatedPayload,
  ServerMessagePayloads,
} from './protocol.js';
import { DEFAULT_ROOM_SETTINGS, MAX_PLAYERS, SEAT_IDS } from './types.js';
import type {
  HandRecord,
  LobbyState,
  PersistedGame,
  PlayerPublic,
  PlayerRecord,
  RoomSettings,
  RoomSettingsInfo,
  RoomSnapshot,
  RoomSummary,
  ScoreboardState,
  SeatIndex,
  SeatPlayerId,
} from './types.js';

export interface OutboundMessage<K extends ServerMessageType = ServerMessageType> {
  type: K;
  payload: ServerMessagePayloads[K];
}

export interface RoomNotifier {
  roomListChanged(): void;
  send<K extends ServerMessageType>(
    roomId: string,
    playerId: SeatPlayerId,
    message: OutboundMessage<K>,
  ): void;
}

export interface RoomManagerDeps {
  clock: Clock;
  snapshots: SnapshotStore;
  logger: Logger;
  game: GameController;
  notifier: RoomNotifier;
  disconnectGraceMs: number;
  /** 开局后的断线宽限：手机息屏/切后台往往超过 30 秒，需要更长宽限避免被直接移出牌局 */
  activeDisconnectGraceMs?: number;
  /** 首次开局随机风向的洗牌函数（测试/嵌入可注入固定顺序） */
  shuffleInitialWindOrder?: (order: readonly SeatPlayerId[]) => SeatPlayerId[];
}

/** 开局后默认断线宽限：5 分钟，覆盖手机息屏/短暂切后台场景 */
export const DEFAULT_ACTIVE_DISCONNECT_GRACE_MS = 5 * 60_000;

interface RuntimeGame {
  roundId: string;
  seed: number;
  state: McrRoundState;
  eventSeq: number;
  /** 当前响应窗口开启时的事件序号，用于允许同一窗口内的并发响应 */
  claimWindowStartSeq: number | null;
  lastDiscard: { tileId: string; playerId: string } | null;
  initialWallCount: number;
  /** 本局已宣言听牌的玩家 */
  tingPlayers: Set<string>;
  /** 本局开局时是否执行了换风调座 */
  windSwap: boolean;
  /** 首次开局随机风向，客户端只播放换风动画不需要二次确认 */
  windReveal: boolean;
  /** 定风揭晓弹窗尚未回执关闭的真人座位；全部回执后才允许机器人行动 */
  windRevealPending: Set<SeatPlayerId> | null;
  /** 测试模式强制指定的和牌者（无则为 null） */
  testWinnerId: string | null;
}

interface RoomRuntime {
  id: string;
  name: string;
  hostPlayerId: SeatPlayerId;
  createdAt: number;
  status: RoomStatus;
  settings: RoomSettings;
  seed: number | null;
  players: Map<SeatPlayerId, PlayerRecord>;
  game: RuntimeGame | null;
  processedActions: Map<string, ActionResultPayload>;
  handNumber: number;
  scores: Record<string, number>;
  history: HandRecord[];
  botTimer: TimerHandle | null;
  /** 当前圈风 */
  roundWind: Wind;
  /** 当前庄家 */
  dealerId: SeatPlayerId;
  /** 四家固定风位顺序（东、南、西、北各对应的座位 id） */
  windOrder: SeatPlayerId[];
  /** 下一局待生效的庄家与圈风（每局结束后结算） */
  pendingDealerId: SeatPlayerId;
  pendingRoundWind: Wind;
  /** 北圈走完，整盘结束，等待下一盘开始时换风调座 */
  matchEnded: boolean;
  /** 换风调座阶段已点击二次确认的真人玩家 */
  windSwapConfirmed: Set<SeatPlayerId>;
}

function emptyScores(): Record<string, number> {
  return { p0: 0, p1: 0, p2: 0, p3: 0 };
}

function isClaimResponseAction(type: ClientAction['type']): boolean {
  return (
    type === ClientActionType.PassClaim ||
    type === ClientActionType.ClaimDiscard ||
    type === ClientActionType.ClaimAddedKongWin
  );
}

function botDelayFor(level: BotLevel): number {
  if (level === BotLevel.Hard) return 320;
  if (level === BotLevel.Normal) return 480;
  return 680;
}

/** 定风揭晓弹窗关闭回执的兜底等待上限（覆盖客户端最长翻牌动画约 5.7s，避免客户端未回执时机器人永久停摆） */
const WIND_REVEAL_FALLBACK_MS = 8000;

const ROOM_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_PROCESSED_ACTIONS = 256;
/** 新玩家入座顺序：东 → 西 → 南 → 北 */
const SEAT_JOIN_ORDER: readonly SeatIndex[] = [0, 2, 1, 3];

const WIND_SEQUENCE: readonly Wind[] = [Wind.East, Wind.South, Wind.West, Wind.North];

function isWindValue(value: unknown): value is Wind {
  return typeof value === 'string' && (WIND_SEQUENCE as readonly string[]).includes(value);
}

export interface DealerTransitionResult {
  pendingDealerId: SeatPlayerId;
  pendingRoundWind: Wind;
  matchEnded: boolean;
}

/** 每局结束后计算下一局庄家与圈风：庄家赢或流局连庄，庄家输则下家上庄；北家下庄后换圈或整盘结束。 */
export function calcDealerTransition(input: {
  windOrder: readonly SeatPlayerId[];
  dealerId: SeatPlayerId;
  roundWind: Wind;
  startingRoundWind: Wind;
  winnerId: string | null;
}): DealerTransitionResult {
  const { windOrder, dealerId, roundWind, startingRoundWind, winnerId } = input;
  if (winnerId === null || winnerId === dealerId) {
    return { pendingDealerId: dealerId, pendingRoundWind: roundWind, matchEnded: false };
  }
  const dealerIdx = Math.max(0, windOrder.indexOf(dealerId));
  if (dealerIdx < windOrder.length - 1) {
    return {
      pendingDealerId: windOrder[dealerIdx + 1] ?? windOrder[0],
      pendingRoundWind: roundWind,
      matchEnded: false,
    };
  }
  // 北家下庄：庄位完成一个东→南→西→北循环
  if (roundWind === Wind.North) {
    return {
      pendingDealerId: windOrder[0],
      pendingRoundWind: startingRoundWind,
      matchEnded: true,
    };
  }
  const windIdx = WIND_SEQUENCE.indexOf(roundWind);
  return {
    pendingDealerId: windOrder[0],
    pendingRoundWind: WIND_SEQUENCE[(windIdx + 1) % WIND_SEQUENCE.length] ?? Wind.East,
    matchEnded: false,
  };
}

export interface HandStartPlan {
  windOrder: SeatPlayerId[];
  dealerId: SeatPlayerId;
  roundWind: Wind;
  matchEnded: boolean;
  windSwap: boolean;
  pendingDealerId: SeatPlayerId;
  pendingRoundWind: Wind;
}

/** 开局前计算本局庄家/圈风/换风调座。 */
export function planHandStart(input: {
  matchEnded: boolean;
  windOrder: readonly SeatPlayerId[];
  pendingDealerId: SeatPlayerId;
  pendingRoundWind: Wind;
  startingRoundWind: Wind;
  shuffle?: (order: readonly SeatPlayerId[]) => SeatPlayerId[];
}): HandStartPlan {
  if (input.matchEnded) {
    const shuffle = input.shuffle ?? shuffleWindOrder;
    const windOrder = shuffle(input.windOrder);
    return {
      windOrder,
      dealerId: windOrder[0],
      roundWind: input.startingRoundWind,
      matchEnded: false,
      windSwap: true,
      pendingDealerId: windOrder[0],
      pendingRoundWind: input.startingRoundWind,
    };
  }
  return {
    windOrder: [...input.windOrder],
    dealerId: input.pendingDealerId,
    roundWind: input.pendingRoundWind,
    matchEnded: false,
    windSwap: false,
    pendingDealerId: input.pendingDealerId,
    pendingRoundWind: input.pendingRoundWind,
  };
}

/** 换风调座：随机打乱四家固定风位顺序（至少保证风位发生变化）。 */
function shuffleWindOrder(order: readonly SeatPlayerId[]): SeatPlayerId[] {
  const next = [...order];
  for (let i = next.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [next[i], next[j]] = [next[j], next[i]];
  }
  if (next.length > 1 && next.every((id, index) => id === order[index])) {
    const first = next.shift();
    if (first) next.push(first);
  }
  return next;
}

/** 还原快照中的风位顺序；非法时回退为默认东南西北。 */
function normalizeWindOrder(value: unknown): SeatPlayerId[] {
  if (
    Array.isArray(value) &&
    value.length === SEAT_IDS.length &&
    SEAT_IDS.every((id) => value.includes(id))
  ) {
    return [...value] as SeatPlayerId[];
  }
  return [...SEAT_IDS];
}

export interface CreateRoomResult {
  room: RoomSummary;
  state: LobbyState;
  player: PlayerRecord;
}

export interface JoinRoomResult {
  room: RoomSummary;
  state: LobbyState;
  player: PlayerRecord;
}

export class RoomManager {
  private readonly rooms = new Map<string, RoomRuntime>();
  private readonly disconnectTimers = new Map<string, TimerHandle>();
  private writeChain: Promise<void> = Promise.resolve();
  /** 待落盘的房间集合（合并同一轮写入） */
  private readonly pendingPersistRooms = new Set<string>();
  private persistScheduled = false;

  constructor(private readonly deps: RoomManagerDeps) {}

  // ---------- 生命周期 ----------

  async start(): Promise<void> {
    const ids = await this.deps.snapshots.listRoomIds();
    for (const id of ids) {
      const snapshot = await this.deps.snapshots.load(id);
      if (!snapshot) continue;
      const room = this.restoreRoom(snapshot);
      if (room) {
        this.rooms.set(room.id, room);
        // 服务端重启后所有连接都已断开，给离线玩家一个重连宽限，超时则清理空房
        for (const player of room.players.values()) {
          this.scheduleDisconnectExpiry(room.id, player.id);
        }
      }
    }
  }

  async shutdown(): Promise<void> {
    for (const room of this.rooms.values()) {
      this.clearBotTimer(room);
      for (const player of room.players.values()) {
        this.cancelDisconnectTimer(room.id, player.id);
      }
      this.enqueuePersist(room);
    }
    await this.flush();
  }

  /** 保存队列刷完（测试与优雅退出用）。 */
  async flush(): Promise<void> {
    await this.writeChain;
  }

  // ---------- 房间操作 ----------

  createRoom(input: {
    name?: string;
    playerName: string;
    gender?: PlayerGender;
    settings?: Partial<RoomSettings>;
    seed?: number;
    userId?: string;
  }): RoomCreatedPayload {
    const id = this.generateRoomId();
    const settings: RoomSettings = {
      requireEightFan: input.settings?.requireEightFan ?? DEFAULT_ROOM_SETTINGS.requireEightFan,
      roundWind: input.settings?.roundWind ?? DEFAULT_ROOM_SETTINGS.roundWind,
      botLevel: input.settings?.botLevel ?? DEFAULT_ROOM_SETTINGS.botLevel,
      feltTheme: input.settings?.feltTheme ?? DEFAULT_ROOM_SETTINGS.feltTheme,
      soundEnabled: input.settings?.soundEnabled ?? DEFAULT_ROOM_SETTINGS.soundEnabled,
      testInstantWin: input.settings?.testInstantWin ?? DEFAULT_ROOM_SETTINGS.testInstantWin ?? false,
    };
    const userId = input.userId ?? `user-${randomUUID()}`;
    this.assertUserNotInRoom(userId);
    const player: PlayerRecord = {
      id: 'p0',
      name: input.playerName,
      gender: input.gender ?? PlayerGender.Male,
      userId,
      token: randomBytes(16).toString('hex'),
      seat: 0,
      connected: true,
      ready: false,
    };
    const room: RoomRuntime = {
      id,
      name: input.name?.trim() || `房间 ${id}`,
      hostPlayerId: 'p0',
      createdAt: this.deps.clock.now(),
      status: RoomStatus.Waiting,
      settings,
      seed: typeof input.seed === 'number' && Number.isFinite(input.seed) ? input.seed : null,
      players: new Map([['p0', player]]),
      game: null,
      processedActions: new Map(),
      handNumber: 0,
      scores: emptyScores(),
      history: [],
      botTimer: null,
      roundWind: settings.roundWind,
      dealerId: SEAT_IDS[0],
      windOrder: [...SEAT_IDS],
      pendingDealerId: SEAT_IDS[0],
      pendingRoundWind: settings.roundWind,
      matchEnded: false,
      windSwapConfirmed: new Set(),
    };
    this.rooms.set(id, room);
    this.enqueuePersist(room);
    this.deps.notifier.roomListChanged();
    return {
      roomId: id,
      playerId: player.id,
      token: player.token,
      seat: player.seat,
      room: this.toSummary(room),
      state: this.toLobbyState(room),
    };
  }

  joinRoom(input: {
    roomId: string;
    playerName: string;
    gender?: PlayerGender;
    userId?: string;
  }): JoinRoomResult {
    const room = this.requireRoom(input.roomId);
    if (room.status !== RoomStatus.Waiting) {
      throw new ServiceError(ErrorCode.RoomInProgress, '房间正在对局中，无法加入');
    }
    if (room.players.size >= MAX_PLAYERS) {
      throw new ServiceError(ErrorCode.RoomFull, '房间已满');
    }
    const userId = input.userId ?? `user-${randomUUID()}`;
    this.assertUserNotInRoom(userId);
    const seat = this.pickFreeSeat(room);
    if (seat === null) throw new ServiceError(ErrorCode.RoomFull, '房间已满');
    const player: PlayerRecord = {
      id: SEAT_IDS[seat],
      name: input.playerName,
      gender: input.gender ?? PlayerGender.Male,
      userId,
      token: randomBytes(16).toString('hex'),
      seat,
      connected: true,
      ready: false,
    };
    room.players.set(player.id, player);
    this.enqueuePersist(room);
    this.deps.notifier.roomListChanged();
    this.broadcastRoomState(room);
    return { room: this.toSummary(room), state: this.toLobbyState(room), player };
  }

  reconnect(roomId: string, playerId: string, token: string): JoinRoomResult {
    const room = this.requireRoom(roomId);
    const player = room.players.get(playerId as SeatPlayerId);
    if (!player || player.token !== token) {
      throw new ServiceError(ErrorCode.InvalidCredentials, '身份凭证无效');
    }
    this.cancelDisconnectTimer(room.id, player.id);
    player.connected = true;
    this.deps.notifier.roomListChanged();
    this.broadcastRoomState(room);
    return { room: this.toSummary(room), state: this.toLobbyState(room), player };
  }

  findSeatByUserId(userId: string): { roomId: string; player: PlayerRecord } | null {
    for (const room of this.rooms.values()) {
      for (const player of room.players.values()) {
        if (player.userId === userId) return { roomId: room.id, player };
      }
    }
    return null;
  }

  /** 房主在人数不足 4 人时主动开局，空座位由机器人补齐。 */
  startGameByHost(roomId: string, playerId: string): void {
    const room = this.requireRoom(roomId);
    const player = this.requirePlayer(room, playerId);
    if (room.hostPlayerId !== player.id) {
      throw new ServiceError(ErrorCode.NotHost, '只有房主可以开始对局');
    }
    if (room.status === RoomStatus.Playing || room.status === RoomStatus.WindSwap) {
      throw new ServiceError(ErrorCode.AlreadyStarted, '牌局已经开始');
    }
    for (const other of room.players.values()) {
      if (other.id === room.hostPlayerId) continue;
      if (!other.ready) {
        throw new ServiceError(ErrorCode.PlayersNotReady, '还有玩家未准备');
      }
    }
    if (room.status === RoomStatus.Waiting && room.handNumber === 0) {
      // 等待房间首次开局：点击开始后随机风向，并通知客户端播放换风动画
      const shuffle = this.deps.shuffleInitialWindOrder ?? shuffleWindOrder;
      const windOrder = [...shuffle(room.windOrder)];
      room.windOrder = windOrder;
      room.dealerId = windOrder[0] ?? room.dealerId;
      room.pendingDealerId = room.dealerId;
      room.roundWind = room.settings.roundWind;
      room.pendingRoundWind = room.settings.roundWind;
      this.startRound(room, { windSwap: true, windReveal: true });
      return;
    }
    this.beginOrStartRound(room);
  }

  /** 换风调座弹窗二次确认；所有真人玩家确认后才正式进入新牌局。 */
  confirmWindSwap(roomId: string, playerId: string): void {
    const room = this.requireRoom(roomId);
    const player = this.requirePlayer(room, playerId);
    if (room.status !== RoomStatus.WindSwap) return;
    if (room.windSwapConfirmed.has(player.id)) return;
    room.windSwapConfirmed.add(player.id);
    this.maybeFinishWindSwap(room);
  }

  leaveRoom(roomId: string, playerId: string): void {
    const room = this.requireRoom(roomId);
    const player = room.players.get(playerId as SeatPlayerId);
    if (!player) throw new ServiceError(ErrorCode.NotInRoom, '你不在该房间中');
    this.removePlayer(room, player.id);
  }

  disconnect(roomId: string, playerId: string): void {
    const room = this.rooms.get(roomId);
    const player = room?.players.get(playerId as SeatPlayerId);
    if (!room || !player || !player.connected) return;
    player.connected = false;
    this.scheduleDisconnectExpiry(room.id, player.id);
    this.broadcastRoomState(room);
    this.deps.notifier.roomListChanged();
  }

  setReady(roomId: string, playerId: string, ready: boolean): void {
    const room = this.requireRoom(roomId);
    if (room.status === RoomStatus.Playing || room.status === RoomStatus.WindSwap) {
      throw new ServiceError(ErrorCode.AlreadyStarted, '牌局已经开始');
    }
    const player = this.requirePlayer(room, playerId);
    player.ready = ready;
    this.enqueuePersist(room);
    this.broadcastRoomState(room);
    this.tryStartRound(room);
  }

  /** 断线/离开后重新下发当前状态（直接走发送回调）。 */
  resync(roomId: string, playerId: string): void {
    const room = this.requireRoom(roomId);
    const player = this.requirePlayer(room, playerId);
    this.sendStateToPlayer(room, player);
  }

  /** 主动推送给某个玩家（重连成功后使用）。 */
  pushState(roomId: string, playerId: string): void {
    this.resync(roomId, playerId);
  }

  listRooms(): RoomSummary[] {
    // 房间是一次性的：只有开局前的等待房间允许被看到和加入，开局后的房间只能退出不能进入
    return Array.from(this.rooms.values())
      .filter((room) => room.status === RoomStatus.Waiting)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((room) => this.toSummary(room));
  }

  // ---------- 牌局动作 ----------

  submitAction(
    roomId: string,
    playerId: string,
    action: ClientAction,
    onAccepted?: (result: ActionResultPayload) => void,
  ): ActionResultPayload {
    const room = this.requireRoom(roomId);
    const player = this.requirePlayer(room, playerId);
    const base: ActionResultPayload = {
      roomId: room.id,
      clientActionId: action.clientActionId,
      ok: false,
    };

    const cached = room.processedActions.get(action.clientActionId);
    if (cached) return cached;

    if (action.playerId !== player.id) {
      return {
        ...base,
        error: { code: ErrorCode.PlayerMismatch, message: '动作玩家与当前会话不一致' },
      };
    }
    const game = room.game;
    if (!game) {
      return { ...base, error: { code: ErrorCode.GameNotStarted, message: '牌局尚未开始' } };
    }
    if (action.roundId !== game.roundId) {
      this.sendPlayerView(room, player);
      return { ...base, error: { code: ErrorCode.StaleView, message: '操作所属牌局已过期' } };
    }
    // 听牌宣言不针对具体牌张，由当前状态校验；打牌后响应窗口内其他玩家并发响应会推进
    // eventSeq，若按旧序号拒绝会导致「点了听却没生效」，因此「听」不做过期序号拦截。
    const staleAllowed =
      action.type === ClientActionType.DeclareTing ||
      (isClaimResponseAction(action.type) &&
        game.state.phase === RoundPhase.Claim &&
        game.claimWindowStartSeq !== null &&
        action.baseEventSeq >= game.claimWindowStartSeq);
    if (action.baseEventSeq < game.eventSeq && !staleAllowed) {
      this.sendPlayerView(room, player);
      return { ...base, error: { code: ErrorCode.StaleView, message: '操作基于旧版本视图，请重同步' } };
    }
    if (action.baseEventSeq > game.eventSeq) {
      return { ...base, error: { code: ErrorCode.InvalidAction, message: '操作版本超前于当前牌局' } };
    }
    if (room.status !== RoomStatus.Playing) {
      return { ...base, error: { code: ErrorCode.InvalidAction, message: '牌局已结束' } };
    }
    return this.applyValidatedAction(room, action, onAccepted);
  }

  /** 应用一个已通过会话与基础校验的动作（真人动作与机器人动作共用同一路径）。 */
  private applyValidatedAction(
    room: RoomRuntime,
    action: ClientAction,
    onAccepted?: (result: ActionResultPayload) => void,
  ): ActionResultPayload {
    const game = room.game;
    const base: ActionResultPayload = {
      roomId: room.id,
      clientActionId: action.clientActionId,
      ok: false,
    };
    if (!game) {
      return { ...base, error: { code: ErrorCode.GameNotStarted, message: '牌局尚未开始' } };
    }
    const actingTing = game.tingPlayers.has(action.playerId);
    if (action.type === ClientActionType.DeclareTing) {
      if (actingTing) {
        return { ...base, error: { code: ErrorCode.InvalidAction, message: '已宣言听牌' } };
      }
      // 已在当前响应窗口选择吃/碰/杠/胡的玩家不能再宣言听牌：
      // 否则副露生效后会以已听牌身份进入出牌阶段且无刚摸的牌，导致无法出牌而卡死对局。
      if (game.state.claimWindow?.responses[action.playerId]) {
        return { ...base, error: { code: ErrorCode.InvalidAction, message: '已响应本次出牌，不能宣言听牌' } };
      }
      if (!this.deps.game.canDeclareTing(game.state, room.settings, action.playerId)) {
        return { ...base, error: { code: ErrorCode.InvalidAction, message: '当前不能宣言听牌' } };
      }
      game.tingPlayers.add(action.playerId);
      const actionResult: ActionResultPayload = {
        roomId: room.id,
        clientActionId: action.clientActionId,
        ok: true,
        eventSeq: game.eventSeq,
      };
      room.processedActions.set(action.clientActionId, actionResult);
      if (room.processedActions.size > MAX_PROCESSED_ACTIONS) {
        const oldest = room.processedActions.keys().next().value;
        if (oldest !== undefined) room.processedActions.delete(oldest);
      }
      onAccepted?.(actionResult);
      this.broadcastPlayerViews(room);
      this.enqueuePersist(room);
      return actionResult;
    }
    if (actingTing) {
      if (
        action.type === ClientActionType.DeclareConcealedKong ||
        action.type === ClientActionType.DeclareAddedKong
      ) {
        return { ...base, error: { code: ErrorCode.InvalidAction, message: '已听牌，不能吃碰杠' } };
      }
      if (
        action.type === ClientActionType.ClaimDiscard &&
        action.option?.kind !== ClaimKind.Win
      ) {
        return { ...base, error: { code: ErrorCode.InvalidAction, message: '已听牌，只能和牌' } };
      }
      if (
        action.type === ClientActionType.Discard &&
        action.tileId !== game.state.lastDrawnTileId
      ) {
        return { ...base, error: { code: ErrorCode.InvalidAction, message: '已听牌，只能打出刚摸的牌' } };
      }
    }
    const result = this.deps.game.applyAction(game.state, room.settings, action);
    if (!result.ok) {
      return { ...base, error: { code: result.code, message: result.message } };
    }

    game.state = result.state;
    const rawEvents: readonly McrRoundEvent[] = result.events;
    for (const rawEvent of rawEvents) {
      game.eventSeq += 1;
      if (rawEvent.type === RuleEventType.TileDiscarded) {
        game.lastDiscard = { tileId: rawEvent.tileId, playerId: rawEvent.playerId };
      }
      if (rawEvent.type === RuleEventType.ClaimWindowOpened) {
        game.claimWindowStartSeq = game.eventSeq;
      }
      for (const p of room.players.values()) {
        if (!p.connected) continue;
        const event = this.deps.game.projectEvent(rawEvent, p.id, game.eventSeq);
        this.deps.notifier.send(room.id, p.id, {
          type: ServerMessageType.GameEvent,
          payload: { roomId: room.id, event },
        });
      }
    }
    if (game.state.phase !== RoundPhase.Claim) {
      game.claimWindowStartSeq = null;
    }

    const actionResult: ActionResultPayload = {
      roomId: room.id,
      clientActionId: action.clientActionId,
      ok: true,
      eventSeq: game.eventSeq,
    };
    room.processedActions.set(action.clientActionId, actionResult);
    if (room.processedActions.size > MAX_PROCESSED_ACTIONS) {
      const oldest = room.processedActions.keys().next().value;
      if (oldest !== undefined) room.processedActions.delete(oldest);
    }
    // 先给操作者回执，再广播事件与视图
    onAccepted?.(actionResult);

    if (game.state.phase === RoundPhase.Finished) {
      room.status = RoomStatus.Finished;
      for (const p of room.players.values()) p.ready = false;
      this.recordHandResult(room);
    }

    this.broadcastPlayerViews(room);
    if (room.status === RoomStatus.Finished) {
      this.broadcastRoomState(room);
      this.deps.notifier.roomListChanged();
    } else if (room.players.size < MAX_PLAYERS) {
      this.scheduleBotStep(room);
    }
    this.enqueuePersist(room);
    return actionResult;
  }

  private recordHandResult(room: RoomRuntime): void {
    const game = room.game;
    if (!game) return;
    const deltas = emptyScores();
    const wins = effectiveWinResults(
      allWinResults(game.state),
      game.state.playerOrder,
      [...game.tingPlayers],
    );
    if (wins.length > 0) {
      for (const win of wins) {
        for (const id of SEAT_IDS) {
          const delta = win.settlement.deltas[id];
          if (typeof delta === 'number') deltas[id] = (deltas[id] ?? 0) + delta;
        }
      }
      for (const id of SEAT_IDS) {
        room.scores[id] = (room.scores[id] ?? 0) + deltas[id];
      }
      const primary = wins[0]!;
      const dealerWon = wins.some((win) => win.winnerId === room.dealerId);
      room.history.push({
        index: room.handNumber,
        endedAt: this.deps.clock.now(),
        outcome: HandOutcome.Win,
        winnerId: primary.winnerId,
        ...(wins.length > 1
          ? {
              winners: wins.map((win) => ({
                winnerId: win.winnerId,
                totalFan: win.settlement.totalFan,
              })),
            }
          : {}),
        discarderId: primary.discarderId,
        winMethod: primary.winMethod as WinMethod,
        totalFan: primary.settlement.totalFan,
        deltas,
        scoresAfter: { ...room.scores },
      });
      this.advanceDealerState(room, dealerWon ? room.dealerId : primary.winnerId);
      return;
    }
    room.history.push({
      index: room.handNumber,
      endedAt: this.deps.clock.now(),
      outcome: HandOutcome.Draw,
      winnerId: null,
      discarderId: null,
      winMethod: null,
      totalFan: 0,
      deltas,
      scoresAfter: { ...room.scores },
    });
    this.advanceDealerState(room, null);
  }

  /** 每局结束结算下一局庄家与圈风。 */
  private advanceDealerState(room: RoomRuntime, winnerId: string | null): void {
    const next = calcDealerTransition({
      windOrder: room.windOrder,
      dealerId: room.dealerId,
      roundWind: room.roundWind,
      startingRoundWind: room.settings.roundWind,
      winnerId,
    });
    room.pendingDealerId = next.pendingDealerId;
    room.pendingRoundWind = next.pendingRoundWind;
    room.matchEnded = next.matchEnded;
  }

  // ---------- 内部：开局与机器人 ----------

  private tryStartRound(room: RoomRuntime): void {
    if (room.status === RoomStatus.Playing || room.status === RoomStatus.WindSwap) return;
    // 等待房间首次开局不再因全员准备自动开始，必须由房主点击开始
    if (room.status === RoomStatus.Waiting) return;
    // 只有 1 个真人（其余机器人）时不自动开局，需真人主动点击开始
    if (room.players.size <= 1) return;
    for (const player of room.players.values()) {
      if (!player.ready) return;
    }
    this.beginOrStartRound(room);
  }

  /** 开局入口：满四圈整盘结束后先进入换风调座确认阶段，其余情况直接开局。 */
  private beginOrStartRound(room: RoomRuntime): void {
    if (room.matchEnded) {
      this.beginWindSwap(room);
      return;
    }
    this.startRound(room);
  }

  /** 随机换风调座并等待所有真人玩家二次确认，确认完成前不进入牌局。 */
  private beginWindSwap(room: RoomRuntime): void {
    const plan = planHandStart({
      matchEnded: true,
      windOrder: room.windOrder,
      pendingDealerId: room.pendingDealerId,
      pendingRoundWind: room.pendingRoundWind,
      startingRoundWind: room.settings.roundWind,
    });
    room.windOrder = plan.windOrder;
    room.dealerId = plan.dealerId;
    room.roundWind = plan.roundWind;
    room.matchEnded = false;
    room.pendingDealerId = plan.pendingDealerId;
    room.pendingRoundWind = plan.pendingRoundWind;
    room.status = RoomStatus.WindSwap;
    room.windSwapConfirmed = new Set();
    for (const player of room.players.values()) player.ready = false;
    this.enqueuePersist(room);
    this.deps.notifier.roomListChanged();
    this.broadcastRoomState(room);
  }

  private maybeFinishWindSwap(room: RoomRuntime): void {
    if (room.status !== RoomStatus.WindSwap) return;
    for (const player of room.players.values()) {
      if (!room.windSwapConfirmed.has(player.id)) {
        this.enqueuePersist(room);
        this.broadcastRoomState(room);
        return;
      }
    }
    this.startRound(room, { windSwap: true });
  }

  private startRound(room: RoomRuntime, options?: { windSwap?: boolean; windReveal?: boolean }): void {
    this.clearBotTimer(room);
    for (const player of room.players.values()) player.ready = false;
    room.windSwapConfirmed.clear();
    room.processedActions.clear();
    room.handNumber = room.history.length + 1;
    const plan = planHandStart({
      matchEnded: room.matchEnded,
      windOrder: room.windOrder,
      pendingDealerId: room.pendingDealerId,
      pendingRoundWind: room.pendingRoundWind,
      startingRoundWind: room.settings.roundWind,
    });
    room.windOrder = plan.windOrder;
    room.dealerId = plan.dealerId;
    room.roundWind = plan.roundWind;
    room.matchEnded = plan.matchEnded;
    room.pendingDealerId = plan.pendingDealerId;
    room.pendingRoundWind = plan.pendingRoundWind;
    const windSwap = options?.windSwap ?? plan.windSwap;
    const testWinnerId = room.settings.testInstantWin ? this.pickTestWinner(room) : null;
    const state = this.deps.game.createRound(room.settings, room.seed ?? undefined, {
      dealerId: room.dealerId,
      playerOrder: room.windOrder,
      roundWind: room.roundWind,
      ...(testWinnerId ? { testWinnerId } : {}),
    });
    room.status = RoomStatus.Playing;
    const windReveal = options?.windReveal ?? false;
    const windRevealPending = new Set<SeatPlayerId>();
    if (windReveal) {
      // 记录尚未关闭定风弹窗的在线真人：用于延后机器人行动，并在重连时判断是否还需要播放定风动画
      for (const player of room.players.values()) {
        if (player.connected) windRevealPending.add(player.id);
      }
    }
    room.game = {
      roundId: `round-${randomUUID()}`,
      seed: room.seed ?? state.initialSeed,
      state,
      eventSeq: 0,
      claimWindowStartSeq: null,
      lastDiscard: null,
      initialWallCount: state.wall.length,
      tingPlayers: new Set(),
      windSwap,
      windReveal,
      windRevealPending: windRevealPending.size > 0 ? windRevealPending : null,
      testWinnerId,
    };
    if (windReveal) {
      this.deps.logger.info('首次随机定风开局', {
        roomId: room.id,
        roundId: room.game.roundId,
        handNumber: room.handNumber,
        players: [...room.players.values()].map((p) => `${p.id}:${p.connected ? 'online' : 'offline'}`),
        bots: SEAT_IDS.filter((id) => !room.players.has(id)),
        pending: room.game.windRevealPending ? [...room.game.windRevealPending] : [],
        fallbackMs: WIND_REVEAL_FALLBACK_MS,
      });
    }
    // 开局后断线宽限切换为更长的活跃牌局宽限：重排此前等待房间阶段启动的短定时器
    for (const player of room.players.values()) {
      if (!player.connected) this.scheduleDisconnectExpiry(room.id, player.id);
    }
    if (testWinnerId) {
      this.resolveTestInstantWin(room, testWinnerId);
      return;
    }
    this.enqueuePersist(room);
    this.deps.notifier.roomListChanged();
    this.broadcastRoomState(room);
    this.broadcastPlayerViews(room);
    if (room.players.size < MAX_PLAYERS) {
      // 首次随机定风需等各真人客户端定风弹窗关闭后再开始机器人行动
      if (this.isWindRevealPending(room)) {
        this.scheduleBotStep(room, WIND_REVEAL_FALLBACK_MS);
      } else {
        this.scheduleBotStep(room);
      }
    }
  }

  /** 测试模式随机决定本局结果：一半概率庄家天胡（连庄），一半概率随机闲家地胡（下家上庄）。 */
  private pickTestWinner(room: RoomRuntime): string {
    if (randomInt(2) === 0) return room.dealerId;
    const others = room.windOrder.filter((id) => id !== room.dealerId);
    return others[randomInt(others.length)] ?? room.dealerId;
  }

  private buildTestAction(
    room: RoomRuntime,
    playerId: string,
    type: ClientActionType,
    extra?: Partial<Pick<ClientAction, 'tileId' | 'option'>>,
  ): ClientAction {
    const game = room.game;
    if (!game) throw new ServiceError(ErrorCode.InternalError, '牌局不存在');
    return {
      clientActionId: `test-${randomUUID()}`,
      roundId: game.roundId,
      playerId,
      baseEventSeq: game.eventSeq,
      type,
      ...extra,
    };
  }

  /** 测试模式：开局立即按天胡 / 地胡结算（真实走规则动作与结算流程）。 */
  private resolveTestInstantWin(room: RoomRuntime, winnerId: string): void {
    const game = room.game;
    if (!game) return;
    this.clearBotTimer(room);
    if (winnerId === room.dealerId) {
      const result = this.applyValidatedAction(
        room,
        this.buildTestAction(room, winnerId, ClientActionType.DeclareSelfDraw),
      );
      this.clearBotTimer(room);
      if (!result.ok) {
        this.deps.logger.error('测试模式天胡动作失败', { roomId: room.id, error: result.error?.message });
      }
      return;
    }
    const dealerHand = game.state.hands[room.dealerId] ?? [];
    const discardTile = dealerHand.find((tile) => tile.face === '1m');
    if (!discardTile) {
      this.deps.logger.error('测试模式缺少地胡弃牌', { roomId: room.id });
      return;
    }
    this.applyValidatedAction(
      room,
      this.buildTestAction(room, room.dealerId, ClientActionType.Discard, { tileId: discardTile.id }),
    );
    this.clearBotTimer(room);
    if (!room.game || room.game.state.phase !== RoundPhase.Claim) return;
    const winnerView = this.deps.game.playerView(room.game.state, winnerId, room.settings);
    const winOption = winnerView.legalActions.claimOptions.find((option) => option.kind === ClaimKind.Win);
    if (!winOption) {
      this.deps.logger.error('测试模式地胡无可和牌选项', { roomId: room.id, winnerId });
      return;
    }
    for (const id of room.windOrder) {
      if (id === room.dealerId || id === winnerId) continue;
      this.applyValidatedAction(room, this.buildTestAction(room, id, ClientActionType.PassClaim));
      this.clearBotTimer(room);
    }
    this.applyValidatedAction(
      room,
      this.buildTestAction(room, winnerId, ClientActionType.ClaimDiscard, { option: winOption }),
    );
    this.clearBotTimer(room);
  }

  private clearBotTimer(room: RoomRuntime): void {
    if (!room.botTimer) return;
    this.deps.clock.clearTimeout(room.botTimer);
    room.botTimer = null;
  }

  private isWindRevealPending(room: RoomRuntime): boolean {
    const pending = room.game?.windRevealPending;
    return Boolean(pending && pending.size > 0);
  }

  /** 客户端定风揭晓弹窗关闭回执：所有在线真人回执后立即放行机器人行动。 */
  confirmWindRevealDone(roomId: string, playerId: SeatPlayerId): void {
    const room = this.rooms.get(roomId);
    if (!room) {
      this.deps.logger.warn('定风回执忽略：房间不存在', { roomId, playerId });
      return;
    }
    if (room.status !== RoomStatus.Playing) {
      this.deps.logger.info('定风回执忽略：房间不在对局中', { roomId, playerId, status: room.status });
      return;
    }
    const game = room.game;
    if (!game) {
      this.deps.logger.info('定风回执忽略：牌局不存在', { roomId, playerId });
      return;
    }
    const pending = game.windRevealPending;
    if (!pending) {
      this.deps.logger.info('定风回执忽略：当前牌局无需等待定风', {
        roomId,
        playerId,
        roundId: game.roundId,
        windReveal: game.windReveal,
      });
      return;
    }
    if (!pending.delete(playerId)) {
      this.deps.logger.warn('定风回执忽略：座位不在等待列表', {
        roomId,
        playerId,
        roundId: game.roundId,
        pending: [...pending],
      });
      return;
    }
    this.deps.logger.info('收到定风弹窗关闭回执', {
      roomId,
      roundId: game.roundId,
      playerId,
      remaining: [...pending],
    });
    if (pending.size > 0) return;
    game.windRevealPending = null;
    const hasBots = room.players.size < MAX_PLAYERS;
    this.deps.logger.info(hasBots ? '定风回执已齐，放行机器人' : '定风回执已齐', {
      roomId,
      roundId: game.roundId,
    });
    this.clearBotTimer(room);
    if (hasBots) this.scheduleBotStep(room);
  }

  private scheduleBotStep(room: RoomRuntime, delayMs?: number): void {
    if (!room.game || room.status !== RoomStatus.Playing) return;
    if (room.players.size >= MAX_PLAYERS) return;
    const windRevealRound = room.game.windReveal;
    if (room.botTimer) {
      if (windRevealRound) {
        this.deps.logger.info('机器人已有待执行定时器，跳过调度', {
          roomId: room.id,
          roundId: room.game.roundId,
          delayMs: delayMs ?? null,
          pending: room.game.windRevealPending ? [...room.game.windRevealPending] : [],
        });
      }
      return;
    }
    // 未指定兜底延迟时，定风弹窗未关闭前不调度机器人
    if (delayMs === undefined && this.isWindRevealPending(room)) {
      this.deps.logger.info('定风弹窗未关闭，暂不调度机器人', {
        roomId: room.id,
        roundId: room.game.roundId,
        pending: room.game.windRevealPending ? [...room.game.windRevealPending] : [],
      });
      return;
    }
    const delay = delayMs ?? botDelayFor(room.settings.botLevel);
    if (windRevealRound) {
      this.deps.logger.info('调度机器人行动', {
        roomId: room.id,
        roundId: room.game.roundId,
        delay,
        fallback: delayMs !== undefined,
        pending: room.game.windRevealPending ? [...room.game.windRevealPending] : [],
      });
    }
    room.botTimer = this.deps.clock.setTimeout(() => {
      room.botTimer = null;
      if (this.isWindRevealPending(room)) {
        // 兜底：超时仍未收到全部回执，直接放行机器人
        this.deps.logger.warn('定风弹窗回执超时，兜底放行机器人', {
          roomId: room.id,
          roundId: room.game?.roundId ?? null,
          pending: room.game?.windRevealPending ? [...room.game.windRevealPending] : [],
        });
        if (room.game) room.game.windRevealPending = null;
      }
      this.runBotStep(room);
    }, delay);
  }

  private runBotStep(room: RoomRuntime): void {
    if (!room.game || room.status !== RoomStatus.Playing) return;
    const game = room.game;
    const state = game.state;
    const botSeats = SEAT_IDS.filter((id) => !room.players.has(id));
    if (botSeats.length === 0) return;

    let action: ClientAction | null = null;
    if (state.phase === RoundPhase.Claim) {
      for (const botId of botSeats) {
        const view = this.deps.game.playerView(state, botId, room.settings);
        if (view.phase !== RoundPhase.Claim) continue;
        const la = view.legalActions;
        if (la.claimOptions.length === 0 && !la.canPassClaim) continue;
        const decision = decideBotClaim(view, room.settings.botLevel);
        if (!decision) continue;
        action = this.buildBotAction(room, botId, decision);
        break;
      }
    } else if (botSeats.includes(state.activePlayerId as SeatPlayerId)) {
      const botId = state.activePlayerId as SeatPlayerId;
      const view = this.deps.game.playerView(state, botId, room.settings);
      const decision = decideBotTurn(view, room.settings.botLevel);
      if (decision) action = this.buildBotAction(room, botId, decision);
    }

    if (!action) return;
    if (game.windReveal) {
      this.deps.logger.info('机器人执行动作', {
        roomId: room.id,
        roundId: game.roundId,
        playerId: action.playerId,
        type: action.type,
        pending: game.windRevealPending ? [...game.windRevealPending] : [],
      });
    }
    this.applyValidatedAction(room, action);
  }

  private buildBotAction(
    room: RoomRuntime,
    botId: SeatPlayerId,
    decision: {
      type: ClientAction['type'];
      tileId?: string;
      tileIds?: string[];
      meldIndex?: number;
      option?: ClientAction['option'];
    },
  ): ClientAction {
    const game = room.game;
    if (!game) throw new ServiceError(ErrorCode.InternalError, '牌局不存在');
    return {
      clientActionId: `bot-${randomUUID()}`,
      roundId: game.roundId,
      playerId: botId,
      baseEventSeq: game.eventSeq,
      type: decision.type,
      tileId: decision.tileId,
      tileIds: decision.tileIds,
      meldIndex: decision.meldIndex,
      option: decision.option,
    };
  }

  // ---------- 内部：玩家移除与清理 ----------

  private disconnectGraceFor(room: RoomRuntime): number {
    if (room.status === RoomStatus.Waiting) return this.deps.disconnectGraceMs;
    return Math.max(
      this.deps.disconnectGraceMs,
      this.deps.activeDisconnectGraceMs ?? this.deps.disconnectGraceMs,
    );
  }

  private scheduleDisconnectExpiry(roomId: string, playerId: SeatPlayerId): void {
    this.cancelDisconnectTimer(roomId, playerId);
    const key = this.timerKey(roomId, playerId);
    const room = this.rooms.get(roomId);
    const graceMs = room ? this.disconnectGraceFor(room) : this.deps.disconnectGraceMs;
    const handle = this.deps.clock.setTimeout(() => {
      this.disconnectTimers.delete(key);
      const room = this.rooms.get(roomId);
      const player = room?.players.get(playerId);
      if (!room || !player || player.connected) return;
      this.deps.logger.info('断线宽限到期，移除玩家', { roomId, playerId });
      this.removePlayer(room, playerId);
    }, graceMs);
    this.disconnectTimers.set(key, handle);
  }

  private cancelDisconnectTimer(roomId: string, playerId: SeatPlayerId): void {
    const key = this.timerKey(roomId, playerId);
    const handle = this.disconnectTimers.get(key);
    if (!handle) return;
    this.deps.clock.clearTimeout(handle);
    this.disconnectTimers.delete(key);
  }

  private timerKey(roomId: string, playerId: SeatPlayerId): string {
    return `${roomId}:${playerId}`;
  }

  private removePlayer(room: RoomRuntime, playerId: SeatPlayerId): void {
    this.cancelDisconnectTimer(room.id, playerId);
    room.players.delete(playerId);

    if (room.players.size === 0) {
      this.destroyRoom(room);
      return;
    }

    if (room.status === RoomStatus.WindSwap) {
      room.windSwapConfirmed.delete(playerId);
      if (!room.players.has(room.hostPlayerId)) {
        room.hostPlayerId = this.firstPlayerBySeat(room).id;
      }
      const allConfirmed = Array.from(room.players.values()).every((p) => room.windSwapConfirmed.has(p.id));
      if (allConfirmed) this.startRound(room, { windSwap: true });
      else {
        this.enqueuePersist(room);
        this.deps.notifier.roomListChanged();
        this.broadcastRoomState(room);
      }
      return;
    }

    if (room.game && room.status === RoomStatus.Playing) {
      // 对局中有人离场：中止当前牌局，但房间保持进行中（不再回到等待房间，也不允许新玩家加入），
      // 剩余玩家留在牌桌上重新准备下一局。
      this.clearBotTimer(room);
      room.game = null;
      room.processedActions.clear();
      room.status = RoomStatus.Finished;
      for (const p of room.players.values()) p.ready = false;
    }
    // 对局已结束（结算阶段）有人离场：保留已结束的牌局与 Finished 状态，剩余玩家仍可留在牌桌查看终局。
    if (!room.players.has(room.hostPlayerId)) {
      room.hostPlayerId = this.firstPlayerBySeat(room).id;
    }

    this.enqueuePersist(room);
    this.deps.notifier.roomListChanged();
    this.broadcastRoomState(room);
    // 有人离开后剩余玩家若已全部准备，直接进入下一局
    this.tryStartRound(room);
  }

  private destroyRoom(room: RoomRuntime): void {
    this.rooms.delete(room.id);
    this.clearBotTimer(room);
    for (const player of room.players.values()) {
      this.cancelDisconnectTimer(room.id, player.id);
    }
    this.writeChain = this.writeChain
      .then(() => this.deps.snapshots.remove(room.id))
      .catch((err: unknown) => {
        this.deps.logger.error('删除房间快照失败', { roomId: room.id, err: String(err) });
      });
    this.deps.notifier.roomListChanged();
  }

  private firstPlayerBySeat(room: Pick<RoomRuntime, 'players'>): PlayerRecord {
    let first: PlayerRecord | null = null;
    for (const player of room.players.values()) {
      if (!first || player.seat < first.seat) first = player;
    }
    if (!first) throw new ServiceError(ErrorCode.InternalError, '房间内没有玩家');
    return first;
  }

  private firstPlayerIdOf(players: Map<SeatPlayerId, PlayerRecord>): SeatPlayerId {
    return this.firstPlayerBySeat({ players }).id;
  }

  // ---------- 内部：发送与序列化 ----------

  private sendStateToPlayer(room: RoomRuntime, player: PlayerRecord): void {
    if (!player.connected) return;
    // 换风调座阶段仍保留上一局终局牌桌，同时下发房间状态用于展示确认弹窗
    if (room.game) this.sendPlayerView(room, player);
    if (!room.game || room.status === RoomStatus.WindSwap) this.sendRoomState(room, player);
  }

  private viewMetaFor(room: RoomRuntime, game: RuntimeGame, scoreboard: ScoreboardState): ViewMeta {
    return {
      roomId: room.id,
      roundId: game.roundId,
      eventSeq: game.eventSeq,
      initialWallCount: game.initialWallCount,
      lastDiscard: game.lastDiscard,
      scoreboard,
      tingPlayers: [...game.tingPlayers],
      windSwap: game.windSwap,
      windReveal: game.windReveal,
      windRevealPending: game.windRevealPending,
      matchEnded: room.matchEnded,
      ...(game.testWinnerId
        ? {
            testWinKind:
              game.testWinnerId === game.state.dealerId ? ('heavenly' as const) : ('earthly' as const),
          }
        : {}),
    };
  }

  /** 广播牌局视图：共享视图数据只构建一次，避免每家重复计算弃牌/花牌/结算信息。 */
  private broadcastPlayerViews(room: RoomRuntime): void {
    const game = room.game;
    if (!game) return;
    const recipients = [...room.players.values()].filter((player) => player.connected);
    if (recipients.length === 0) return;
    const meta = this.viewMetaFor(room, game, this.toScoreboard(room));
    const views = this.deps.game.buildViews(
      game.state,
      recipients.map((player) => player.id),
      room.settings,
      meta,
    );
    for (const player of recipients) {
      const view = views[player.id];
      if (!view) continue;
      this.deps.notifier.send(room.id, player.id, {
        type: ServerMessageType.PlayerView,
        payload: view,
      });
    }
  }

  private sendPlayerView(room: RoomRuntime, player: PlayerRecord): void {
    const game = room.game;
    if (!game) return;
    const view = this.deps.game.buildView(
      game.state,
      player.id,
      room.settings,
      this.viewMetaFor(room, game, this.toScoreboard(room)),
    );
    this.deps.notifier.send(room.id, player.id, {
      type: ServerMessageType.PlayerView,
      payload: view,
    });
  }

  private toScoreboard(room: RoomRuntime): ScoreboardState {
    const names: Record<string, string> = {};
    const bots: string[] = [];
    SEAT_IDS.forEach((id, seat) => {
      const human = room.players.get(id);
      if (human) {
        names[id] = human.name;
      } else {
        names[id] = `电脑${seat + 1}`;
        bots.push(id);
      }
    });
    return {
      handNumber: room.handNumber,
      scores: { ...room.scores },
      // 对局记录只追加不修改，浅拷贝即可隔离数组本身，避免每家视图深拷贝整盘历史
      history: room.history.slice(),
      names,
      bots,
    };
  }

  private broadcastRoomState(room: RoomRuntime): void {
    for (const player of room.players.values()) {
      if (player.connected) this.sendRoomState(room, player);
    }
  }

  private sendRoomState(room: RoomRuntime, player: PlayerRecord): void {
    this.deps.notifier.send(room.id, player.id, {
      type: ServerMessageType.RoomState,
      payload: { roomId: room.id, state: this.toLobbyState(room) },
    });
  }

  private toSummary(room: RoomRuntime): RoomSummary {
    return {
      id: room.id,
      name: room.name,
      playerCount: room.players.size,
      maxPlayers: MAX_PLAYERS,
      status: room.status,
      createdAt: room.createdAt,
    };
  }

  private toLobbyState(room: RoomRuntime): LobbyState {
    return {
      roomId: room.id,
      name: room.name,
      hostPlayerId: room.hostPlayerId,
      status: room.status,
      createdAt: room.createdAt,
      settings: this.settingsInfo(room.settings),
      players: Array.from(room.players.values())
        .sort((a, b) => a.seat - b.seat)
        .map((player) => this.toPublicPlayer(player)),
      handNumber: room.handNumber,
      scores: { ...room.scores },
      roundWind: room.roundWind,
      dealerId: room.dealerId,
      // 首次开局前不展示默认风向，等待房主点击开始后随机分配
      windOrder: room.handNumber > 0 ? [...room.windOrder] : [],
      matchEnded: room.matchEnded,
      ...(room.status === RoomStatus.WindSwap
        ? {
            windSwap: {
              confirmedIds: [...room.windSwapConfirmed],
              requiredIds: [...room.players.keys()],
            },
          }
        : {}),
    };
  }

  private settingsInfo(settings: RoomSettings): RoomSettingsInfo {
    const info: RoomSettingsInfo = { ...settings, minFan: settings.requireEightFan ? 8 : 0 };
    return info;
  }

  private toPublicPlayer(player: PlayerRecord): PlayerPublic {
    return {
      id: player.id,
      name: player.name,
      gender: player.gender,
      seat: player.seat,
      connected: player.connected,
      ready: player.ready,
    };
  }

  /**
   * 快照落盘合并：同一轮事件循环内的多次变更只保留房间标记，
   * 真正写盘时再取最新状态，避免每个动作都序列化+fsync 一次。
   */
  private enqueuePersist(room: RoomRuntime): void {
    this.pendingPersistRooms.add(room.id);
    if (this.persistScheduled) return;
    this.persistScheduled = true;
    this.writeChain = this.writeChain
      .then(async () => {
        this.persistScheduled = false;
        const roomIds = [...this.pendingPersistRooms];
        this.pendingPersistRooms.clear();
        for (const roomId of roomIds) {
          const current = this.rooms.get(roomId);
          if (!current) continue;
          try {
            await this.deps.snapshots.save(roomId, this.toSnapshot(current));
          } catch (err: unknown) {
            this.deps.logger.error('写入房间快照失败', { roomId, err: String(err) });
          }
        }
      })
      .catch((err: unknown) => {
        this.deps.logger.error('写入房间快照失败', { err: String(err) });
      });
  }

  private toSnapshot(room: RoomRuntime): RoomSnapshot {
    const game: PersistedGame | null = room.game
      ? {
          roundId: room.game.roundId,
          seed: room.game.seed,
          state: room.game.state,
          eventSeq: room.game.eventSeq,
          lastDiscard: room.game.lastDiscard,
          initialWallCount: room.game.initialWallCount,
          tingPlayers: [...room.game.tingPlayers],
          windSwap: room.game.windSwap,
          windReveal: room.game.windReveal,
          testWinnerId: room.game.testWinnerId,
        }
      : null;
    return {
      version: 1,
      room: {
        id: room.id,
        name: room.name,
        hostPlayerId: room.hostPlayerId,
        createdAt: room.createdAt,
        status: room.status,
        settings: room.settings,
        seed: room.seed,
        handNumber: room.handNumber,
        scores: { ...room.scores },
        history: room.history.slice(),
        roundWind: room.roundWind,
        dealerId: room.dealerId,
        windOrder: [...room.windOrder],
        pendingDealerId: room.pendingDealerId,
        pendingRoundWind: room.pendingRoundWind,
        matchEnded: room.matchEnded,
        windSwapConfirmed: [...room.windSwapConfirmed],
      },
      players: Array.from(room.players.values()).map((player) => ({
        id: player.id,
        name: player.name,
        gender: player.gender,
        userId: player.userId,
        token: player.token,
        seat: player.seat,
        ready: player.ready,
      })),
      game,
    };
  }

  private restoreRoom(snapshot: RoomSnapshot): RoomRuntime | null {
    if (!snapshot || snapshot.version !== 1) return null;
    const { room: meta, players, game } = snapshot;
    if (!meta || !Array.isArray(players) || players.length === 0) return null;

    let restoredGame: RuntimeGame | null = null;
    if (game) {
      const restored = restoreMcrRoundState(game.state);
      if (!restored.ok) {
        this.deps.logger.warn('房间快照牌局校验失败，忽略该房间', {
          roomId: meta.id,
          issues: restored.issues.map((issue) => issue.code),
        });
        return null;
      }
      restoredGame = {
        roundId: game.roundId,
        seed: game.seed,
        state: restored.state,
        eventSeq: game.eventSeq,
        claimWindowStartSeq: restored.state.phase === RoundPhase.Claim ? game.eventSeq : null,
        lastDiscard: game.lastDiscard,
        initialWallCount: game.initialWallCount,
        tingPlayers: new Set(game.tingPlayers ?? []),
        windSwap: Boolean(game.windSwap),
        windReveal: Boolean(game.windReveal),
        windRevealPending: null,
        testWinnerId: typeof game.testWinnerId === 'string' ? game.testWinnerId : null,
      };
    }

    const playerMap = new Map<SeatPlayerId, PlayerRecord>();
    for (const p of players) {
      if (!SEAT_IDS.includes(p.id)) continue;
      if (p.seat !== SEAT_IDS.indexOf(p.id)) continue;
      playerMap.set(p.id, {
        id: p.id,
        name: p.name,
        gender: p.gender ?? PlayerGender.Male,
        userId: p.userId ?? `legacy-${meta.id}-${p.id}`,
        token: p.token,
        seat: p.seat,
        connected: false,
        ready: p.ready,
      });
    }
    if (playerMap.size === 0) return null;
    const fallbackHost = this.firstPlayerIdOf(playerMap);
    const restoredScores = emptyScores();
    for (const id of SEAT_IDS) {
      const value = meta.scores?.[id];
      if (typeof value === 'number' && Number.isFinite(value)) restoredScores[id] = value;
    }

    let windOrder = meta.windOrder ? normalizeWindOrder(meta.windOrder) : [...SEAT_IDS];
    if (!meta.windOrder && restoredGame) windOrder = normalizeWindOrder(restoredGame.state.playerOrder);
    let roundWind: Wind = meta.settings.roundWind;
    if (isWindValue(meta.roundWind)) roundWind = meta.roundWind;
    else if (restoredGame && isWindValue(restoredGame.state.roundWind)) roundWind = restoredGame.state.roundWind;
    let dealerId: SeatPlayerId = windOrder[0];
    if (restoredGame && windOrder.includes(restoredGame.state.dealerId as SeatPlayerId)) {
      dealerId = restoredGame.state.dealerId as SeatPlayerId;
    }
    if (typeof meta.dealerId === 'string' && windOrder.includes(meta.dealerId as SeatPlayerId)) {
      dealerId = meta.dealerId as SeatPlayerId;
    }
    const pendingDealerId =
      typeof meta.pendingDealerId === 'string' && windOrder.includes(meta.pendingDealerId as SeatPlayerId)
        ? (meta.pendingDealerId as SeatPlayerId)
        : dealerId;
    const pendingRoundWind = isWindValue(meta.pendingRoundWind) ? meta.pendingRoundWind : roundWind;

    return {
      id: meta.id,
      name: meta.name,
      hostPlayerId: playerMap.has(meta.hostPlayerId) ? meta.hostPlayerId : fallbackHost,
      createdAt: meta.createdAt,
      status: meta.status,
      settings: {
        requireEightFan: meta.settings.requireEightFan ?? false,
        roundWind: meta.settings.roundWind,
        botLevel: meta.settings.botLevel ?? DEFAULT_ROOM_SETTINGS.botLevel,
        feltTheme: meta.settings.feltTheme ?? FeltTheme.Indigo,
        soundEnabled: meta.settings.soundEnabled ?? DEFAULT_ROOM_SETTINGS.soundEnabled,
        testInstantWin: meta.settings.testInstantWin ?? false,
      },
      seed: meta.seed,
      players: playerMap,
      game: restoredGame,
      processedActions: new Map(),
      handNumber: meta.handNumber ?? 0,
      scores: restoredScores,
      history: Array.isArray(meta.history) ? meta.history : [],
      botTimer: null,
      roundWind,
      dealerId,
      windOrder,
      pendingDealerId,
      pendingRoundWind,
      matchEnded: Boolean(meta.matchEnded),
      windSwapConfirmed: new Set(
        Array.isArray(meta.windSwapConfirmed)
          ? meta.windSwapConfirmed.filter((id): id is SeatPlayerId => SEAT_IDS.includes(id) && playerMap.has(id))
          : [],
      ),
    };
  }

  private assertUserNotInRoom(userId: string): void {
    const existing = this.findSeatByUserId(userId);
    if (existing) {
      throw new ServiceError(ErrorCode.AlreadyInRoom, `该用户已在房间 ${existing.roomId} 中`);
    }
  }

  private requireRoom(roomId: string): RoomRuntime {
    const room = this.rooms.get(roomId);
    if (!room) throw new ServiceError(ErrorCode.RoomNotFound, '房间不存在或已销毁');
    return room;
  }

  private requirePlayer(room: RoomRuntime, playerId: string): PlayerRecord {
    const player = room.players.get(playerId as SeatPlayerId);
    if (!player) throw new ServiceError(ErrorCode.NotInRoom, '你不在该房间中');
    return player;
  }

  private pickFreeSeat(room: RoomRuntime): SeatIndex | null {
    for (const seat of SEAT_JOIN_ORDER) {
      const id = SEAT_IDS[seat];
      if (!room.players.has(id)) return seat;
    }
    return null;
  }

  private generateRoomId(): string {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      let id = '';
      for (let i = 0; i < 4; i += 1) {
        id += ROOM_ID_ALPHABET[randomInt(ROOM_ID_ALPHABET.length)];
      }
      if (!this.rooms.has(id)) return id;
    }
    throw new ServiceError(ErrorCode.InternalError, '无法生成唯一房间号');
  }
}
