import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { restoreMcrRoundState } from 'miaoda-game-mcr-mahjong-rules';
import type { McrRoundEvent, McrRoundState } from 'miaoda-game-mcr-mahjong-rules';
import type { Clock, TimerHandle } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { SnapshotStore } from '../ports/snapshotStore.js';
import { ServiceError } from './errors.js';
import { GameController } from './gameController.js';
import type {
  ActionResultPayload,
  ClientAction,
  RoomCreatedPayload,
  ServerMessagePayloads,
  ServerMessageType,
} from './protocol.js';
import { DEFAULT_ROOM_SETTINGS, MAX_PLAYERS, SEAT_IDS } from './types.js';
import type {
  LobbyState,
  PersistedGame,
  PlayerPublic,
  PlayerRecord,
  RoomSettings,
  RoomSettingsInfo,
  RoomSnapshot,
  RoomStatus,
  RoomSummary,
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
}

interface RuntimeGame {
  roundId: string;
  seed: number;
  state: McrRoundState;
  eventSeq: number;
  lastDiscard: { tileId: string; playerId: string } | null;
  initialWallCount: number;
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
}

const ROOM_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_PROCESSED_ACTIONS = 256;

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

  constructor(private readonly deps: RoomManagerDeps) {}

  // ---------- 生命周期 ----------

  async start(): Promise<void> {
    const ids = await this.deps.snapshots.listRoomIds();
    for (const id of ids) {
      const snapshot = await this.deps.snapshots.load(id);
      if (!snapshot) continue;
      const room = this.restoreRoom(snapshot);
      if (room) this.rooms.set(room.id, room);
    }
  }

  async shutdown(): Promise<void> {
    for (const room of this.rooms.values()) {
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
    settings?: Partial<RoomSettings>;
    seed?: number;
  }): RoomCreatedPayload {
    const id = this.generateRoomId();
    const settings: RoomSettings = {
      allowBelowMinFan: input.settings?.allowBelowMinFan ?? DEFAULT_ROOM_SETTINGS.allowBelowMinFan,
      roundWind: input.settings?.roundWind ?? DEFAULT_ROOM_SETTINGS.roundWind,
    };
    const player: PlayerRecord = {
      id: 'p0',
      name: input.playerName,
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
      status: 'waiting',
      settings,
      seed: typeof input.seed === 'number' && Number.isFinite(input.seed) ? input.seed : null,
      players: new Map([['p0', player]]),
      game: null,
      processedActions: new Map(),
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

  joinRoom(roomId: string, playerName: string): JoinRoomResult {
    const room = this.requireRoom(roomId);
    if (room.status !== 'waiting') {
      throw new ServiceError('ROOM_IN_PROGRESS', '房间正在对局中，无法加入');
    }
    if (room.players.size >= MAX_PLAYERS) {
      throw new ServiceError('ROOM_FULL', '房间已满');
    }
    const seat = this.pickFreeSeat(room);
    if (seat === null) throw new ServiceError('ROOM_FULL', '房间已满');
    const player: PlayerRecord = {
      id: SEAT_IDS[seat],
      name: playerName,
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
      throw new ServiceError('INVALID_CREDENTIALS', '身份凭证无效');
    }
    this.cancelDisconnectTimer(room.id, player.id);
    player.connected = true;
    this.deps.notifier.roomListChanged();
    this.broadcastRoomState(room);
    return { room: this.toSummary(room), state: this.toLobbyState(room), player };
  }

  leaveRoom(roomId: string, playerId: string): void {
    const room = this.requireRoom(roomId);
    const player = room.players.get(playerId as SeatPlayerId);
    if (!player) throw new ServiceError('NOT_IN_ROOM', '你不在该房间中');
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
    if (room.status === 'playing') {
      throw new ServiceError('ALREADY_STARTED', '牌局已经开始');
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
    return Array.from(this.rooms.values())
      .filter((room) => room.status !== 'finished')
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
      return { ...base, error: { code: 'PLAYER_MISMATCH', message: '动作玩家与当前会话不一致' } };
    }
    const game = room.game;
    if (!game) {
      return { ...base, error: { code: 'GAME_NOT_STARTED', message: '牌局尚未开始' } };
    }
    if (action.roundId !== game.roundId) {
      this.sendPlayerView(room, player);
      return { ...base, error: { code: 'STALE_VIEW', message: '操作所属牌局已过期' } };
    }
    if (action.baseEventSeq < game.eventSeq) {
      this.sendPlayerView(room, player);
      return { ...base, error: { code: 'STALE_VIEW', message: '操作基于旧版本视图，请重同步' } };
    }
    if (action.baseEventSeq > game.eventSeq) {
      return { ...base, error: { code: 'INVALID_ACTION', message: '操作版本超前于当前牌局' } };
    }

    const result = this.deps.game.applyAction(game.state, room.settings, action);
    if (!result.ok) {
      return { ...base, error: { code: result.code, message: result.message } };
    }

    game.state = result.state;
    const rawEvents: readonly McrRoundEvent[] = result.events;
    for (const rawEvent of rawEvents) {
      game.eventSeq += 1;
      if (rawEvent.type === 'tile-discarded') {
        game.lastDiscard = { tileId: rawEvent.tileId, playerId: rawEvent.playerId };
      }
      for (const p of room.players.values()) {
        if (!p.connected) continue;
        const event = this.deps.game.projectEvent(rawEvent, p.id, game.eventSeq);
        this.deps.notifier.send(room.id, p.id, {
          type: 'game_event',
          payload: { roomId: room.id, event },
        });
      }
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

    if (game.state.phase === 'finished') {
      room.status = 'finished';
      for (const p of room.players.values()) p.ready = false;
    }

    for (const p of room.players.values()) {
      if (p.connected) this.sendPlayerView(room, p);
    }
    if (room.status === 'finished') {
      this.broadcastRoomState(room);
      this.deps.notifier.roomListChanged();
    }
    this.enqueuePersist(room);
    return actionResult;
  }

  // ---------- 内部：开局 ----------

  private tryStartRound(room: RoomRuntime): void {
    if (room.status === 'playing') return;
    if (room.players.size !== MAX_PLAYERS) return;
    for (const player of room.players.values()) {
      if (!player.ready) return;
    }
    this.startRound(room);
  }

  private startRound(room: RoomRuntime): void {
    for (const player of room.players.values()) player.ready = false;
    room.processedActions.clear();
    const state = this.deps.game.createRound(room.settings, room.seed ?? undefined);
    room.status = 'playing';
    room.game = {
      roundId: `round-${randomUUID()}`,
      seed: room.seed ?? state.initialSeed,
      state,
      eventSeq: 0,
      lastDiscard: null,
      initialWallCount: state.wall.length,
    };
    this.enqueuePersist(room);
    this.deps.notifier.roomListChanged();
    this.broadcastRoomState(room);
    for (const player of room.players.values()) {
      if (player.connected) this.sendPlayerView(room, player);
    }
  }

  // ---------- 内部：玩家移除与清理 ----------

  private scheduleDisconnectExpiry(roomId: string, playerId: SeatPlayerId): void {
    this.cancelDisconnectTimer(roomId, playerId);
    const key = this.timerKey(roomId, playerId);
    const handle = this.deps.clock.setTimeout(() => {
      this.disconnectTimers.delete(key);
      const room = this.rooms.get(roomId);
      const player = room?.players.get(playerId);
      if (!room || !player || player.connected) return;
      this.deps.logger.info('断线宽限到期，移除玩家', { roomId, playerId });
      this.removePlayer(room, playerId);
    }, this.deps.disconnectGraceMs);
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

    if (room.game && room.status !== 'waiting') {
      // 对局中有人离场：中止当前牌局，房间回到等待状态，剩余玩家可重新准备。
      room.game = null;
      room.processedActions.clear();
      room.status = 'waiting';
      for (const p of room.players.values()) p.ready = false;
    }
    if (!room.players.has(room.hostPlayerId)) {
      room.hostPlayerId = this.firstPlayerBySeat(room).id;
    }

    this.enqueuePersist(room);
    this.deps.notifier.roomListChanged();
    this.broadcastRoomState(room);
  }

  private destroyRoom(room: RoomRuntime): void {
    this.rooms.delete(room.id);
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
    if (!first) throw new ServiceError('INTERNAL_ERROR', '房间内没有玩家');
    return first;
  }

  private firstPlayerIdOf(players: Map<SeatPlayerId, PlayerRecord>): SeatPlayerId {
    return this.firstPlayerBySeat({ players }).id;
  }

  // ---------- 内部：发送与序列化 ----------

  private sendStateToPlayer(room: RoomRuntime, player: PlayerRecord): void {
    if (!player.connected) return;
    if (room.game) this.sendPlayerView(room, player);
    else this.sendRoomState(room, player);
  }

  private sendPlayerView(room: RoomRuntime, player: PlayerRecord): void {
    const game = room.game;
    if (!game) return;
    const view = this.deps.game.buildView(game.state, player.id, room.settings, {
      roomId: room.id,
      roundId: game.roundId,
      eventSeq: game.eventSeq,
      initialWallCount: game.initialWallCount,
      lastDiscard: game.lastDiscard,
    });
    this.deps.notifier.send(room.id, player.id, { type: 'player_view', payload: view });
  }

  private broadcastRoomState(room: RoomRuntime): void {
    for (const player of room.players.values()) {
      if (player.connected) this.sendRoomState(room, player);
    }
  }

  private sendRoomState(room: RoomRuntime, player: PlayerRecord): void {
    this.deps.notifier.send(room.id, player.id, {
      type: 'room_state',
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
    };
  }

  private settingsInfo(settings: RoomSettings): RoomSettingsInfo {
    return { ...settings, minFan: settings.allowBelowMinFan ? 0 : 8 };
  }

  private toPublicPlayer(player: PlayerRecord): PlayerPublic {
    return {
      id: player.id,
      name: player.name,
      seat: player.seat,
      connected: player.connected,
      ready: player.ready,
    };
  }

  private enqueuePersist(room: RoomRuntime): void {
    const snapshot = this.toSnapshot(room);
    this.writeChain = this.writeChain
      .then(() => this.deps.snapshots.save(room.id, snapshot))
      .catch((err: unknown) => {
        this.deps.logger.error('写入房间快照失败', { roomId: room.id, err: String(err) });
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
      },
      players: Array.from(room.players.values()).map((player) => ({
        id: player.id,
        name: player.name,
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
        lastDiscard: game.lastDiscard,
        initialWallCount: game.initialWallCount,
      };
    }

    const playerMap = new Map<SeatPlayerId, PlayerRecord>();
    for (const p of players) {
      if (!SEAT_IDS.includes(p.id)) continue;
      if (p.seat !== SEAT_IDS.indexOf(p.id)) continue;
      playerMap.set(p.id, {
        id: p.id,
        name: p.name,
        token: p.token,
        seat: p.seat,
        connected: false,
        ready: p.ready,
      });
    }
    if (playerMap.size === 0) return null;
    const fallbackHost = this.firstPlayerIdOf(playerMap);

    return {
      id: meta.id,
      name: meta.name,
      hostPlayerId: playerMap.has(meta.hostPlayerId) ? meta.hostPlayerId : fallbackHost,
      createdAt: meta.createdAt,
      status: meta.status,
      settings: meta.settings,
      seed: meta.seed,
      players: playerMap,
      game: restoredGame,
      processedActions: new Map(),
    };
  }

  private requireRoom(roomId: string): RoomRuntime {
    const room = this.rooms.get(roomId);
    if (!room) throw new ServiceError('ROOM_NOT_FOUND', '房间不存在或已销毁');
    return room;
  }

  private requirePlayer(room: RoomRuntime, playerId: string): PlayerRecord {
    const player = room.players.get(playerId as SeatPlayerId);
    if (!player) throw new ServiceError('NOT_IN_ROOM', '你不在该房间中');
    return player;
  }

  private pickFreeSeat(room: RoomRuntime): SeatIndex | null {
    for (let seat = 0; seat < MAX_PLAYERS; seat += 1) {
      const id = SEAT_IDS[seat];
      if (!room.players.has(id)) return seat as SeatIndex;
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
    throw new ServiceError('INTERNAL_ERROR', '无法生成唯一房间号');
  }
}
