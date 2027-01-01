import { randomUUID } from 'node:crypto';
import { FakeClock } from '../src/adapters/memory/fakeClock.js';
import { MemoryConnection, MemoryClientPool } from '../src/adapters/memory/memoryConnection.js';
import { MemorySnapshotStore } from '../src/adapters/memory/memorySnapshotStore.js';
import { MahjongService } from '../src/core/mahjongService.js';
import { PROTOCOL_VERSION } from '../src/core/protocol.js';
import type {
  ActionResultPayload,
  ClientAction,
  ClientActionType,
  ClientEnvelope,
  PlayerViewPayload,
  RoomCreatedPayload,
  RoomJoinedPayload,
  ServerMessagePayloads,
} from '../src/core/protocol.js';
import type { RoomSummary } from '../src/core/types.js';
import { silentLogger } from '../src/ports/logger.js';

let clientSeq = 0;

export function send(conn: MemoryConnection, type: string, payload: unknown): void {
  clientSeq += 1;
  const envelope: ClientEnvelope = { v: PROTOCOL_VERSION, type, seq: clientSeq, payload };
  conn.sendEnvelope(envelope);
}

export function payloadOf<K extends keyof ServerMessagePayloads>(
  conn: MemoryConnection,
  type: K,
): ServerMessagePayloads[K] {
  const envelope = conn.lastOfType(type as string);
  if (!envelope) throw new Error(`connection ${conn.id} has no ${String(type)} message`);
  return envelope.payload as ServerMessagePayloads[K];
}

export function allPayloadsOf<K extends keyof ServerMessagePayloads>(
  conn: MemoryConnection,
  type: K,
): ServerMessagePayloads[K][] {
  return conn
    .messagesOfType(type as string)
    .map((envelope) => envelope.payload as ServerMessagePayloads[K]);
}

export interface TestContext {
  clock: FakeClock;
  snapshots: MemorySnapshotStore;
  service: MahjongService;
  pool: MemoryClientPool;
}

export function createTestContext(options?: {
  graceMs?: number;
  activeGraceMs?: number;
  snapshots?: MemorySnapshotStore;
  clock?: FakeClock;
}): TestContext {
  const clock = options?.clock ?? new FakeClock();
  const snapshots = options?.snapshots ?? new MemorySnapshotStore();
  const service = new MahjongService({
    clock,
    snapshots,
    logger: silentLogger,
    disconnectGraceMs: options?.graceMs ?? 30_000,
    ...(typeof options?.activeGraceMs === 'number'
      ? { activeDisconnectGraceMs: options.activeGraceMs }
      : {}),
    // 固定首次开局风向，保证依赖庄家/座位顺序的旧用例可复现
    shuffleInitialWindOrder: (order) => [...order],
  });
  const pool = new MemoryClientPool(service);
  return { clock, snapshots, service, pool };
}

export interface Identity {
  conn: MemoryConnection;
  playerId: 'p0' | 'p1' | 'p2' | 'p3';
  token: string;
  seat: 0 | 1 | 2 | 3;
}

export interface FourPlayerSetup {
  roomId: string;
  identities: Identity[];
  connections: MemoryConnection[];
  host: MemoryConnection;
}

export function createAndJoinFour(
  ctx: TestContext,
  options?: { seed?: number; requireEightFan?: boolean; roomName?: string },
): FourPlayerSetup {
  const connections = [0, 1, 2, 3].map((i) => ctx.pool.connect(`client-${i + 1}`));
  const host = connections[0];
  send(host, 'create_room', {
    name: options?.roomName,
    playerName: '玩家1',
    seed: options?.seed ?? 20261222,
    settings: { requireEightFan: options?.requireEightFan ?? false, roundWind: 'E' },
  });
  const created = payloadOf(host, 'room_created') as RoomCreatedPayload;
  const roomId = created.roomId;
  const identities: Identity[] = [
    { conn: host, playerId: created.playerId, token: created.token, seat: created.seat },
  ];

  for (let i = 1; i < 4; i += 1) {
    const conn = connections[i];
    send(conn, 'join_room', { roomId, playerName: `玩家${i + 1}` });
    const joined = payloadOf(conn, 'room_joined') as RoomJoinedPayload;
    identities.push({
      conn,
      playerId: joined.playerId,
      token: joined.token,
      seat: joined.seat,
    });
  }

  return { roomId, identities, connections, host };
}

export function startFourPlayerGame(
  ctx: TestContext,
  options?: { seed?: number; requireEightFan?: boolean },
): FourPlayerSetup {
  const setup = createAndJoinFour(ctx, options);
  for (const conn of setup.connections) {
    send(conn, 'ready', { roomId: setup.roomId });
  }
  // 等待房间全员准备后不再自动开局，需房主点击开始
  send(setup.host, 'start_game', { roomId: setup.roomId });
  return setup;
}

export function currentView(conn: MemoryConnection): PlayerViewPayload {
  return payloadOf(conn, 'player_view');
}

export function makeAction(
  view: PlayerViewPayload,
  input: Omit<ClientAction, 'clientActionId' | 'roundId' | 'playerId' | 'baseEventSeq' | 'type'> & {
    type: ClientActionType | `${ClientActionType}` | string;
    clientActionId?: string;
    roundId?: string;
    playerId?: string;
    baseEventSeq?: number;
  },
): ClientAction {
  return {
    clientActionId: input.clientActionId ?? randomUUID(),
    roundId: input.roundId ?? view.roundId,
    playerId: input.playerId ?? view.viewerId,
    baseEventSeq: input.baseEventSeq ?? view.lastEventSeq,
    type: input.type as ClientActionType,
    tileId: input.tileId,
    tileIds: input.tileIds,
    meldIndex: input.meldIndex,
    option: input.option,
  };
}

export function submitAction(
  conn: MemoryConnection,
  roomId: string,
  action: ClientAction,
): ActionResultPayload {
  const before = conn.messagesOfType('action_result').length;
  send(conn, 'action', { roomId, action });
  const results = conn.messagesOfType('action_result');
  if (results.length <= before) throw new Error('missing action_result');
  return results[results.length - 1].payload as ActionResultPayload;
}

export function roomListRooms(conn: MemoryConnection): RoomSummary[] {
  const list = payloadOf(conn, 'room_list') as ServerMessagePayloads['room_list'];
  return list.rooms;
}
