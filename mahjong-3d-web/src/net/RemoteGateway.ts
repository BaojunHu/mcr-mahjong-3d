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

const SESSION_KEY = 'mahjong3d.session.v1';
const ACTION_TIMEOUT_MS = 8000;

export interface RemoteGatewayCallbacks {
  onRoomList?: (rooms: RoomListPayload['rooms']) => void;
  onRoomState?: (state: LobbyState | null) => void;
  onJoined?: (info: { roomId: string; playerId: string; seat: number }) => void;
  onRoomLeft?: () => void;
  onServerError?: (error: RemoteErrorPayload) => void;
}

interface PendingAction {
  resolve: (result: ActionResult) => void;
  timer: number;
}

function loadIdentity(): SessionIdentity | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SessionIdentity>;
    if (
      typeof parsed.roomId === 'string' &&
      typeof parsed.playerId === 'string' &&
      typeof parsed.token === 'string'
    ) {
      return { roomId: parsed.roomId, playerId: parsed.playerId, token: parsed.token };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function saveIdentity(identity: SessionIdentity | null): void {
  try {
    if (identity) window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(identity));
    else window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore storage errors
  }
}

/**
 * 远程 Gateway：只负责协议收发、身份保存、重连与动作确认，不跑权威规则。
 * 服务端来自 mahjong-server，支持局域网或远程部署。
 */
export class RemoteGateway implements GameGateway {
  readonly mode = 'remote' as const;

  private snapshot: GameSnapshot | null = null;
  private identity: SessionIdentity | null = loadIdentity();
  private closing = false;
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
    this.transport.onClose(() => this.onSocketClose());
    this.transport.onOpen(() => this.onSocketOpen());
    this.emitConnection({ status: 'connecting' });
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
    settings: { allowBelowMinFan: boolean; roundWind: 'E' | 'S' | 'W' | 'N' };
    name?: string;
  }): void {
    this.send('create_room', {
      name: input.name,
      playerName: input.playerName,
      settings: input.settings,
    });
  }

  joinRoom(roomId: string, playerName: string): void {
    this.send('join_room', { roomId, playerName });
  }

  setReady(ready = true): void {
    if (!this.identity) return;
    this.send('ready', { roomId: this.identity.roomId, ready });
  }

  leaveRoom(): void {
    if (!this.identity) return;
    this.send('leave_room', { roomId: this.identity.roomId });
  }

  listRooms(): void {
    this.send('list_rooms', {});
  }

  requestResync(): void {
    if (!this.identity) return;
    this.send('resync', { roomId: this.identity.roomId });
  }

  submit(action: ClientAction): Promise<ActionResult> {
    const roomId = this.identity?.roomId;
    if (!roomId) {
      return Promise.resolve({
        clientActionId: action.clientActionId,
        ok: false,
        error: { code: 'NOT_IN_ROOM', message: '尚未加入房间' },
      });
    }
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        if (!this.pending.has(action.clientActionId)) return;
        this.pending.delete(action.clientActionId);
        resolve({
          clientActionId: action.clientActionId,
          ok: false,
          error: { code: 'timeout', message: '等待服务端确认超时' },
        });
      }, ACTION_TIMEOUT_MS);
      this.pending.set(action.clientActionId, { resolve, timer });
      this.send('action', { roomId, action });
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
    this.rejectPending('offline', '连接已关闭');
    this.transport.close();
    this.emitConnection({ status: 'offline' });
  }

  // ---------- 连接管理 ----------

  private send(type: string, payload: unknown): void {
    if (this.transport.state !== 'open') {
      this.callbacks.onServerError?.({
        code: 'DISCONNECTED',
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
    this.reconnectAttempts = 0;
    this.emitConnection({ status: 'connected' });
    if (this.identity) {
      this.send('reconnect', {
        roomId: this.identity.roomId,
        playerId: this.identity.playerId,
        token: this.identity.token,
        lastEventSeq: this.snapshot?.lastEventSeq,
      });
    }
  }

  private onSocketClose(): void {
    if (this.closing) {
      this.emitConnection({ status: 'offline' });
      return;
    }
    this.rejectPending('connection-lost', '连接已断开，正在重连');
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.closing || this.reconnectTimer !== null) return;
    const attempt = this.reconnectAttempts;
    const base = Math.min(1000 * 2 ** attempt, 30_000);
    const jitter = Math.floor(Math.random() * Math.min(300, base * 0.2));
    const delay = base + jitter;
    this.reconnectAttempts += 1;
    this.emitConnection({ status: 'reconnecting', attempt: attempt + 1, nextDelayMs: delay });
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
    saveIdentity(this.identity);
  }

  private clearIdentity(): void {
    this.identity = null;
    this.snapshot = null;
    saveIdentity(null);
  }

  private rejectPending(code: string, message: string): void {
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
      case 'room_list': {
        const list = payload as unknown as RoomListPayload;
        this.callbacks.onRoomList?.(list.rooms ?? []);
        return;
      }
      case 'room_created': {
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
      case 'room_joined': {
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
      case 'room_state': {
        const statePayload = payload as unknown as RoomStatePayload;
        this.callbacks.onRoomState?.(statePayload.state ?? null);
        return;
      }
      case 'player_view': {
        this.snapshot = payload as unknown as GameSnapshot;
        this.snapshotHandlers.forEach((cb) => cb(this.snapshot!));
        return;
      }
      case 'game_event': {
        if ('event' in payload) {
          this.eventHandlers.forEach((cb) => cb(payload.event as RuleEvent));
        }
        return;
      }
      case 'action_result': {
        const result = payload as unknown as ActionResultPayload;
        const entry = this.pending.get(result.clientActionId);
        if (!entry) return;
        window.clearTimeout(entry.timer);
        this.pending.delete(result.clientActionId);
        entry.resolve(result);
        return;
      }
      case 'room_left': {
        this.clearIdentity();
        this.callbacks.onRoomLeft?.();
        return;
      }
      case 'error': {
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
      error.requestType === 'reconnect' &&
      (error.code === 'INVALID_CREDENTIALS' || error.code === 'ROOM_NOT_FOUND')
    ) {
      this.clearIdentity();
      this.callbacks.onRoomLeft?.();
    }
    if (error.requestType === 'action') {
      this.rejectPending(error.code, error.message);
    }
    this.callbacks.onServerError?.(error);
  }
}
