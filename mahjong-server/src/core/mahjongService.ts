import type { Clock } from '../ports/clock.js';
import type { Connection, ConnectionHandler } from '../ports/connection.js';
import type { Logger } from '../ports/logger.js';
import type { SnapshotStore } from '../ports/snapshotStore.js';
import { ServiceError, toErrorPayload } from './errors.js';
import { ClientMessageType, ErrorCode, ServerMessageType } from './enums.js';
import { GameController } from './gameController.js';
import {
  PROTOCOL_VERSION,
  parseClientMessage,
  type ClientMessage,
  type ErrorMessagePayload,
  type RoomJoinedPayload,
  type ServerEnvelope,
} from './protocol.js';
import { RoomManager, type OutboundMessage } from './roomManager.js';
import type { LobbyState, PlayerRecord, RoomSummary, SeatPlayerId } from './types.js';

export interface MahjongServiceDeps {
  clock: Clock;
  snapshots: SnapshotStore;
  logger: Logger;
  disconnectGraceMs: number;
  activeDisconnectGraceMs?: number;
  /** 首次开局随机风向洗牌（测试/嵌入可注入固定顺序） */
  shuffleInitialWindOrder?: (order: readonly SeatPlayerId[]) => SeatPlayerId[];
}

interface Session {
  roomId: string;
  playerId: SeatPlayerId;
}

interface ConnectionRecord {
  conn: Connection;
  userId: string | null;
  session: Session | null;
}

/**
 * 核心门面：只处理连接与协议消息，不关心底层监听方式。
 * 由传输适配器（ws / 测试内存流）把连接交给它。
 */
export class MahjongService implements ConnectionHandler {
  readonly roomManager: RoomManager;
  private readonly connections = new Map<string, ConnectionRecord>();
  private readonly playerConnections = new Map<string, string>();
  private readonly game: GameController;
  private serverSeq = 0;

  constructor(private readonly deps: MahjongServiceDeps) {
    this.game = new GameController(deps.clock);
    this.roomManager = new RoomManager({
      clock: deps.clock,
      snapshots: deps.snapshots,
      logger: deps.logger,
      game: this.game,
      disconnectGraceMs: deps.disconnectGraceMs,
      ...(typeof deps.activeDisconnectGraceMs === 'number'
        ? { activeDisconnectGraceMs: deps.activeDisconnectGraceMs }
        : {}),
      ...(deps.shuffleInitialWindOrder
        ? { shuffleInitialWindOrder: deps.shuffleInitialWindOrder }
        : {}),
      notifier: {
        roomListChanged: () => this.broadcastRoomList(),
        send: (roomId, playerId, message) => this.sendToPlayer(roomId, playerId, message),
      },
    });
  }

  async start(): Promise<void> {
    await this.roomManager.start();
  }

  async shutdown(): Promise<void> {
    for (const record of this.connections.values()) {
      record.session = null;
      record.conn.close(1001, 'server shutdown');
    }
    this.connections.clear();
    this.playerConnections.clear();
    await this.roomManager.shutdown();
  }

  // ---------- ConnectionHandler ----------

  onConnection(conn: Connection): void {
    const record: ConnectionRecord = { conn, userId: null, session: null };
    this.connections.set(conn.id, record);
    conn.onMessage((raw) => this.handleRawMessage(conn.id, raw));
    conn.onClose(() => this.handleDisconnect(conn.id));
    this.sendOutbound(record, {
      type: ServerMessageType.RoomList,
      payload: { rooms: this.roomManager.listRooms() },
    });
  }

  // ---------- 消息入口 ----------

  handleRawMessage(connId: string, raw: string): void {
    const record = this.connections.get(connId);
    if (!record) return;

    const parsed = parseClientMessage(raw);
    if (!parsed.ok) {
      this.sendError(record, {
        code: parsed.code,
        message: parsed.message,
        requestType: parsed.requestType,
      });
      return;
    }

    try {
      this.dispatch(record, parsed.message);
    } catch (err) {
      if (err instanceof ServiceError) {
        this.sendError(record, {
          code: err.code,
          message: err.message,
          requestType: parsed.message.type,
        });
        return;
      }
      this.deps.logger.error('处理消息异常', {
        type: parsed.message.type,
        err: err instanceof Error ? err.stack ?? err.message : String(err),
      });
      const payload = toErrorPayload(err);
      this.sendError(record, {
        code: payload.code,
        message: payload.message,
        requestType: parsed.message.type,
      });
    }
  }

  private dispatch(record: ConnectionRecord, message: ClientMessage): void {
    switch (message.type) {
      case ClientMessageType.Identify: {
        const userId = message.payload.userId;
        if (record.userId && record.userId !== userId) {
          throw new ServiceError(ErrorCode.InvalidAction, '身份标识不一致');
        }
        record.userId = userId;
        const found = this.roomManager.findSeatByUserId(userId);
        if (found) {
          const res = this.roomManager.reconnect(found.roomId, found.player.id, found.player.token);
          this.resumeSeat(record, found.roomId, res);
          return;
        }
        // 客户端携带旧房间身份重连但座位已被清理（断线宽限到期/房间销毁）：
        // 必须明确告知，否则客户端会停留在过期的对局界面且所有操作都被拒绝
        if (message.payload.roomId || message.payload.playerId) {
          this.sendError(record, {
            code: ErrorCode.NotInRoom,
            message: '你已离开房间或房间已结束，请重新加入',
            requestType: ClientMessageType.Identify,
          });
        }
        return;
      }
      case ClientMessageType.CreateRoom: {
        this.assertNoSession(record);
        const userId = message.payload.userId ?? record.userId ?? undefined;
        if (userId) record.userId = userId;
        const res = this.roomManager.createRoom({
          ...message.payload,
          userId,
        });
        this.bind(record, res.roomId, res.playerId);
        this.sendOutbound(record, { type: ServerMessageType.RoomCreated, payload: res });
        this.sendOutbound(record, {
          type: ServerMessageType.RoomState,
          payload: { roomId: res.roomId, state: res.state },
        });
        return;
      }
      case ClientMessageType.JoinRoom: {
        this.assertNoSession(record);
        const userId = message.payload.userId ?? record.userId ?? undefined;
        if (userId) record.userId = userId;
        const res = this.roomManager.joinRoom({
          roomId: message.payload.roomId,
          playerName: message.payload.playerName,
          gender: message.payload.gender,
          userId,
        });
        this.bind(record, message.payload.roomId, res.player.id);
        this.sendOutbound(record, {
          type: ServerMessageType.RoomJoined,
          payload: this.buildJoinedPayload(message.payload.roomId, res.player, res.state, res.room),
        });
        this.sendOutbound(record, {
          type: ServerMessageType.RoomState,
          payload: { roomId: message.payload.roomId, state: res.state },
        });
        return;
      }
      case ClientMessageType.Reconnect: {
        const res = this.roomManager.reconnect(
          message.payload.roomId,
          message.payload.playerId,
          message.payload.token,
        );
        this.resumeSeat(record, message.payload.roomId, res);
        return;
      }
      case ClientMessageType.LeaveRoom: {
        const session = this.requireSession(record);
        if (session.roomId !== message.payload.roomId) {
          throw new ServiceError(ErrorCode.NotInRoom, '你不在该房间中');
        }
        this.roomManager.leaveRoom(session.roomId, session.playerId);
        this.unbind(record);
        this.sendOutbound(record, { type: ServerMessageType.RoomLeft, payload: { roomId: message.payload.roomId } });
        return;
      }
      case ClientMessageType.Ready: {
        const session = this.requireSession(record);
        if (session.roomId !== message.payload.roomId) {
          throw new ServiceError(ErrorCode.NotInRoom, '你不在该房间中');
        }
        this.roomManager.setReady(session.roomId, session.playerId, message.payload.ready ?? true);
        return;
      }
      case ClientMessageType.StartGame: {
        const session = this.requireSession(record);
        if (session.roomId !== message.payload.roomId) {
          throw new ServiceError(ErrorCode.NotInRoom, '你不在该房间中');
        }
        this.roomManager.startGameByHost(session.roomId, session.playerId);
        return;
      }
      case ClientMessageType.ConfirmWindSwap: {
        const session = this.requireSession(record);
        if (session.roomId !== message.payload.roomId) {
          throw new ServiceError(ErrorCode.NotInRoom, '你不在该房间中');
        }
        this.roomManager.confirmWindSwap(session.roomId, session.playerId);
        return;
      }
      case ClientMessageType.WindRevealDone: {
        const session = this.requireSession(record);
        if (session.roomId !== message.payload.roomId) {
          throw new ServiceError(ErrorCode.NotInRoom, '你不在该房间中');
        }
        this.roomManager.confirmWindRevealDone(session.roomId, session.playerId);
        return;
      }
      case ClientMessageType.Action: {
        const session = this.requireSession(record);
        if (session.roomId !== message.payload.roomId) {
          throw new ServiceError(ErrorCode.NotInRoom, '你不在该房间中');
        }
        let acceptedSent = false;
        const result = this.roomManager.submitAction(
          session.roomId,
          session.playerId,
          message.payload.action,
          (accepted) => {
            acceptedSent = true;
            this.sendOutbound(record, { type: ServerMessageType.ActionResult, payload: accepted });
          },
        );
        if (!acceptedSent) {
          this.sendOutbound(record, { type: ServerMessageType.ActionResult, payload: result });
        }
        return;
      }
      case ClientMessageType.ListRooms:
      case ClientMessageType.Discover: {
        this.sendOutbound(record, {
          type: ServerMessageType.RoomList,
          payload: { rooms: this.roomManager.listRooms() },
        });
        return;
      }
      case ClientMessageType.Resync: {
        const session = this.requireSession(record);
        if (session.roomId !== message.payload.roomId) {
          throw new ServiceError(ErrorCode.NotInRoom, '你不在该房间中');
        }
        this.roomManager.resync(session.roomId, session.playerId);
        return;
      }
      default: {
        const exhaustive: never = message;
        throw new ServiceError(ErrorCode.BadMessage, `未知消息类型：${String(exhaustive)}`);
      }
    }
  }

  // ---------- 连接关闭 ----------

  private handleDisconnect(connId: string): void {
    const record = this.connections.get(connId);
    if (!record) return;
    this.connections.delete(connId);
    const session = record.session;
    if (!session) return;
    this.unbind(record);
    this.roomManager.disconnect(session.roomId, session.playerId);
  }

  // ---------- 会话绑定 ----------

  private resumeSeat(
    record: ConnectionRecord,
    roomId: string,
    res: { player: PlayerRecord; state: LobbyState; room: RoomSummary },
  ): void {
    const targetKey = this.playerKey(roomId, res.player.id);
    const oldConnId = this.playerConnections.get(targetKey);
    if (oldConnId && oldConnId !== record.conn.id) {
      const old = this.connections.get(oldConnId);
      if (old) {
        old.session = null;
        old.conn.close(4001, 'session replaced');
      }
    }
    if (record.session) {
      if (record.session.roomId !== roomId || record.session.playerId !== res.player.id) {
        throw new ServiceError(ErrorCode.AlreadyInRoom, '当前连接已绑定其他房间身份');
      }
    } else {
      this.bind(record, roomId, res.player.id);
    }
    this.sendOutbound(record, {
      type: ServerMessageType.RoomJoined,
      payload: this.buildJoinedPayload(roomId, res.player, res.state, res.room),
    });
    this.sendOutbound(record, {
      type: ServerMessageType.RoomState,
      payload: { roomId, state: res.state },
    });
    this.roomManager.pushState(roomId, res.player.id);
  }

  private bind(record: ConnectionRecord, roomId: string, playerId: SeatPlayerId): void {
    record.session = { roomId, playerId };
    this.playerConnections.set(this.playerKey(roomId, playerId), record.conn.id);
  }

  private unbind(record: ConnectionRecord): void {
    const session = record.session;
    if (!session) return;
    const key = this.playerKey(session.roomId, session.playerId);
    if (this.playerConnections.get(key) === record.conn.id) {
      this.playerConnections.delete(key);
    }
    record.session = null;
  }

  private playerKey(roomId: string, playerId: string): string {
    return `${roomId}:${playerId}`;
  }

  private assertNoSession(record: ConnectionRecord): void {
    if (record.session) throw new ServiceError(ErrorCode.AlreadyInRoom, '你已经在房间中，请先离开');
  }

  private requireSession(record: ConnectionRecord): Session {
    if (!record.session) throw new ServiceError(ErrorCode.NotInRoom, '你还没有加入任何房间');
    return record.session;
  }

  // ---------- 发送 ----------

  private sendOutbound(record: ConnectionRecord, message: OutboundMessage): void {
    this.serverSeq += 1;
    const envelope: ServerEnvelope = {
      v: PROTOCOL_VERSION,
      type: message.type,
      seq: this.serverSeq,
      payload: message.payload,
    };
    record.conn.send(envelope);
  }

  private sendError(record: ConnectionRecord, payload: ErrorMessagePayload): void {
    this.sendOutbound(record, { type: ServerMessageType.Error, payload });
  }

  private sendToPlayer<K extends ServerMessageType>(
    roomId: string,
    playerId: SeatPlayerId,
    message: OutboundMessage<K>,
  ): void {
    const connId = this.playerConnections.get(this.playerKey(roomId, playerId));
    if (!connId) return;
    const record = this.connections.get(connId);
    if (!record) return;
    this.sendOutbound(record, message);
  }

  private broadcastRoomList(): void {
    const rooms = this.roomManager.listRooms();
    for (const record of this.connections.values()) {
      this.sendOutbound(record, { type: ServerMessageType.RoomList, payload: { rooms } });
    }
  }

  private buildJoinedPayload(
    roomId: string,
    player: PlayerRecord,
    state: LobbyState,
    room: RoomSummary,
  ): RoomJoinedPayload {
    return {
      roomId,
      playerId: player.id,
      token: player.token,
      seat: player.seat,
      hostPlayerId: state.hostPlayerId,
      status: state.status,
      settings: state.settings,
      players: state.players,
      room,
    };
  }
}
