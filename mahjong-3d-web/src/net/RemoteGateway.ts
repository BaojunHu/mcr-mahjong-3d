import {
  PROTOCOL_VERSION,
  type ActionResult,
  type ActionResultPayload,
  type ClientAction,
  type ClientEnvelope,
  type ConnectionState,
  type GameGateway,
  type GameSnapshot,
  type LobbyState,
  type RemoteErrorPayload,
  type RoomCreatedPayload,
  type RoomJoinedPayload,
  type RoomListPayload,
  type RoomStatePayload,
  type RuleEvent,
  type SessionIdentity,
} from './protocol';
import type { Transport } from './Transport';
import { getDeviceUserId } from './deviceId';
import {
  AppMode,
  BotLevel,
  ClientMessageType,
  ConnectionStatus,
  ErrorCode,
  FeltTheme,
  PlayerGender,
  ServerMessageType,
  TransportState,
  Wind,
} from './enums';

const ACTION_TIMEOUT_MS = 8000;

export interface RemoteGatewayCallbacks {
  onRoomList?: (rooms: RoomListPayload['rooms']) => void;
  onRoomState?: (state: LobbyState | null) => void;
  onJoined?: (info: { roomId: string; playerId: string; seat: number }) => void;
  onRoomLeft?: () => void;
  onServerError?: (error: RemoteErrorPayload) => void;
  onSessionReplaced?: () => void;
}

interface PendingAction {
  resolve: (result: ActionResult) => void;
  timer: number;
}

/**
 * 远程 Gateway：只负责协议收发、身份保存、重连与动作确认，不跑权威规则。
 * 服务端来自 mahjong-server，支持局域网或远程部署。
 */
export class RemoteGateway implements GameGateway {
  readonly mode = AppMode.Remote;

  private snapshot: GameSnapshot | null = null;
  private identity: SessionIdentity | null = null;
  private readonly userId = getDeviceUserId();
  private closing = false;
  private replaced = false;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private clientSeq = 0;

  private readonly snapshotHandlers = new Set<(s: GameSnapshot) => void>();
  private readonly eventHandlers = new Set<(e: RuleEvent) => void>();
  private readonly connectionHandlers = new Set<(s: ConnectionState) => void>();
  private readonly pending = new Map<string, PendingAction>();

  constructor(
    private readonly transport: Transport,
    private readonly url: string,
    private readonly callbacks: RemoteGatewayCallbacks = {},
  ) {}

  get roomId(): string {
    return this.identity?.roomId ?? '';
  }

  get playerId(): string {
    return this.identity?.playerId ?? '';
  }

  async init(): Promise<void> {
    this.transport.onMessage((raw) => this.onMessage(raw));
    this.transport.onClose((info) => this.onSocketClose(info.code));
    this.transport.onOpen(() => this.onSocketOpen());
    this.emitConnection({ status: ConnectionStatus.Connecting });
    try {
      await this.transport.connect(this.url);
    } catch {
      this.scheduleReconnect();
    }
  }

  getSnapshot(): GameSnapshot | null {
    return this.snapshot;
  }

  createRoom(input: {
    playerName: string;
    gender: PlayerGender;
    settings: {
      requireEightFan: boolean;
      roundWind: Wind;
      botLevel?: BotLevel;
      feltTheme?: FeltTheme;
      soundEnabled?: boolean;
    };
    name?: string;
  }): void {
    console.log(
      '>>> RemoteGateway.createRoom send',
      JSON.stringify({
        playerName: input.playerName,
        gender: input.gender,
        settings: input.settings,
        userId: this.userId,
      }),
    );
    this.send(ClientMessageType.CreateRoom, {
      name: input.name,
      playerName: input.playerName,
      gender: input.gender,
      settings: input.settings,
      userId: this.userId,
    });
  }

  joinRoom(roomId: string, playerName: string, gender: PlayerGender): void {
    this.send(ClientMessageType.JoinRoom, { roomId, playerName, gender, userId: this.userId });
  }

  startGame(): void {
    if (!this.identity) return;
    this.send(ClientMessageType.StartGame, { roomId: this.identity.roomId });
  }

  setReady(ready = true): void {
    if (!this.identity) return;
    this.send(ClientMessageType.Ready, { roomId: this.identity.roomId, ready });
  }

  confirmWindSwap(): void {
    if (!this.identity) return;
    this.send(ClientMessageType.ConfirmWindSwap, { roomId: this.identity.roomId });
  }

  leaveRoom(): void {
    if (!this.identity) return;
    this.send(ClientMessageType.LeaveRoom, { roomId: this.identity.roomId });
  }

  listRooms(): void {
    this.send(ClientMessageType.ListRooms, {});
  }

  requestResync(): void {
    if (!this.identity) return;
    this.send(ClientMessageType.Resync, { roomId: this.identity.roomId });
  }

  submit(action: ClientAction): Promise<ActionResult> {
    const roomId = this.identity?.roomId;
    if (!roomId) {
      return Promise.resolve({
        clientActionId: action.clientActionId,
        ok: false,
        error: { code: ErrorCode.NotInRoom, message: '尚未加入房间' },
      });
    }
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        if (!this.pending.has(action.clientActionId)) return;
        this.pending.delete(action.clientActionId);
        resolve({
          clientActionId: action.clientActionId,
          ok: false,
          error: { code: ErrorCode.Timeout, message: '等待服务端确认超时' },
        });
      }, ACTION_TIMEOUT_MS);
      this.pending.set(action.clientActionId, { resolve, timer });
      this.send(ClientMessageType.Action, { roomId, action });
    });
  }

  onSnapshot(cb: (snapshot: GameSnapshot) => void): () => void {
    this.snapshotHandlers.add(cb);
    return () => this.snapshotHandlers.delete(cb);
  }

  onEvent(cb: (event: RuleEvent) => void): () => void {
    this.eventHandlers.add(cb);
    return () => this.eventHandlers.delete(cb);
  }

  onConnection(cb: (state: ConnectionState) => void): () => void {
    this.connectionHandlers.add(cb);
    return () => this.connectionHandlers.delete(cb);
  }

  close(): void {
    this.closing = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.rejectPending(ErrorCode.Offline, '连接已关闭');
    this.transport.close();
    this.emitConnection({ status: ConnectionStatus.Offline });
  }

  // ---------- 连接管理 ----------

  private send(type: ClientMessageType, payload: unknown): void {
    if (this.transport.state !== TransportState.Open) {
      this.callbacks.onServerError?.({
        code: ErrorCode.Disconnected,
        message: '尚未连接到服务端，请稍后再试',
        requestType: type,
      });
      return;
    }
    this.clientSeq += 1;
    const envelope: ClientEnvelope = {
      v: PROTOCOL_VERSION,
      type,
      seq: this.clientSeq,
      payload,
    };
    this.transport.send(JSON.stringify(envelope));
  }

  private onSocketOpen(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.replaced = false;
    this.reconnectAttempts = 0;
    this.emitConnection({ status: ConnectionStatus.Connected });
    this.send(ClientMessageType.Identify, {
      userId: this.userId,
      lastEventSeq: this.snapshot?.lastEventSeq,
    });
  }

  private onSocketClose(code: number): void {
    if (this.closing) {
      this.emitConnection({ status: ConnectionStatus.Offline });
      return;
    }
    this.rejectPending(ErrorCode.ConnectionLost, '连接已断开，正在重连');
    if (code === 4001) {
      this.replaced = true;
      this.emitConnection({ status: ConnectionStatus.Offline });
      this.callbacks.onSessionReplaced?.();
      return;
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.closing || this.replaced || this.reconnectTimer !== null) return;
    const attempt = this.reconnectAttempts;
    const base = Math.min(1000 * 2 ** attempt, 30_000);
    const jitter = Math.floor(Math.random() * Math.min(300, base * 0.2));
    const delay = base + jitter;
    this.reconnectAttempts += 1;
    this.emitConnection({
      status: ConnectionStatus.Reconnecting,
      attempt: attempt + 1,
      nextDelayMs: delay,
    });
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closing) return;
      void this.transport.connect(this.url).catch(() => {
        this.scheduleReconnect();
      });
    }, delay);
  }

  private emitConnection(state: ConnectionState): void {
    this.connectionHandlers.forEach((cb) => cb(state));
  }

  private setIdentity(roomId: string, playerId: string, token: string): void {
    this.identity = { roomId, playerId, token };
  }

  private clearIdentity(): void {
    this.identity = null;
    this.snapshot = null;
  }

  private rejectPending(code: ErrorCode, message: string): void {
    for (const [clientActionId, entry] of this.pending) {
      window.clearTimeout(entry.timer);
      entry.resolve({ clientActionId, ok: false, error: { code, message } });
    }
    this.pending.clear();
  }

  // ---------- 消息处理 ----------

  private onMessage(raw: string): void {
    let envelope: { v?: number; type?: string; payload?: unknown };
    try {
      envelope = JSON.parse(raw) as { v?: number; type?: string; payload?: unknown };
    } catch {
      return;
    }
    if (!envelope || typeof envelope.type !== 'string') return;
    const payload = (envelope.payload ?? {}) as Record<string, unknown>;

    switch (envelope.type) {
      case ServerMessageType.RoomList: {
        const list = payload as unknown as RoomListPayload;
        this.callbacks.onRoomList?.(list.rooms ?? []);
        return;
      }
      case ServerMessageType.RoomCreated: {
        const created = payload as unknown as RoomCreatedPayload;
        if (created.roomId && created.playerId && created.token) {
          this.setIdentity(created.roomId, created.playerId, created.token);
          this.callbacks.onJoined?.({
            roomId: created.roomId,
            playerId: created.playerId,
            seat: created.seat,
          });
        }
        return;
      }
      case ServerMessageType.RoomJoined: {
        const joined = payload as unknown as RoomJoinedPayload;
        if (joined.roomId && joined.playerId && joined.token) {
          this.setIdentity(joined.roomId, joined.playerId, joined.token);
          this.callbacks.onJoined?.({
            roomId: joined.roomId,
            playerId: joined.playerId,
            seat: joined.seat,
          });
        }
        return;
      }
      case ServerMessageType.RoomState: {
        const statePayload = payload as unknown as RoomStatePayload;
        console.log(
          '>>> RemoteGateway RoomState recv',
          JSON.stringify({
            roomId: statePayload.state?.roomId ?? null,
            status: statePayload.state?.status ?? null,
            settings: statePayload.state?.settings ?? null,
          }),
        );
        this.callbacks.onRoomState?.(statePayload.state ?? null);
        return;
      }
      case ServerMessageType.PlayerView: {
        this.snapshot = payload as unknown as GameSnapshot;
        this.snapshotHandlers.forEach((cb) => cb(this.snapshot!));
        return;
      }
      case ServerMessageType.GameEvent: {
        if ('event' in payload) {
          this.eventHandlers.forEach((cb) => cb(payload.event as RuleEvent));
        }
        return;
      }
      case ServerMessageType.ActionResult: {
        const result = payload as unknown as ActionResultPayload;
        const entry = this.pending.get(result.clientActionId);
        if (!entry) return;
        window.clearTimeout(entry.timer);
        this.pending.delete(result.clientActionId);
        entry.resolve(result);
        return;
      }
      case ServerMessageType.RoomLeft: {
        this.clearIdentity();
        this.callbacks.onRoomLeft?.();
        return;
      }
      case ServerMessageType.Error: {
        const error = payload as unknown as RemoteErrorPayload;
        this.handleServerError(error);
        return;
      }
      default:
        return;
    }
  }

  private handleServerError(error: RemoteErrorPayload): void {
    if (
      error.requestType === ClientMessageType.Reconnect &&
      (error.code === ErrorCode.InvalidCredentials || error.code === ErrorCode.RoomNotFound)
    ) {
      this.clearIdentity();
      this.callbacks.onRoomLeft?.();
    }
    if (error.requestType === ClientMessageType.Action) {
      this.rejectPending(error.code, error.message);
    }
    this.callbacks.onServerError?.(error);
  }
}
