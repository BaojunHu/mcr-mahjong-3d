import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { MemorySnapshotStore } from '../../src/adapters/memory/memorySnapshotStore.js';
import {
  PROTOCOL_VERSION,
  type ActionResultPayload,
  type GameEventPayload,
  type PlayerViewPayload,
  type RoomCreatedPayload,
  type RoomJoinedPayload,
  type ServerEnvelope,
} from '../../src/core/protocol.js';
import { ServerMode } from '../../src/core/enums.js';
import { silentLogger } from '../../src/ports/logger.js';
import { createMahjongServer, type MahjongServer } from '../../src/runtime/createMahjongServer.js';

class WsTestClient {
  private readonly envelopes: ServerEnvelope[] = [];
  private readonly matched = new Set<number>();
  private readonly waiters: Array<{
    type: string;
    predicate?: (envelope: ServerEnvelope) => boolean;
    resolve: (envelope: ServerEnvelope) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  private seq = 0;

  private constructor(private readonly ws: WebSocket) {
    ws.on('message', (data) => {
      const envelope = JSON.parse(data.toString()) as ServerEnvelope;
      this.envelopes.push(envelope);
      this.flush();
    });
  }

  static connect(url: string): Promise<WsTestClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.once('open', () => resolve(new WsTestClient(ws)));
      ws.once('error', (err) => reject(err));
    });
  }

  send(type: string, payload: unknown): void {
    this.seq += 1;
    this.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type, seq: this.seq, payload }));
  }

  waitFor<K extends string>(
    type: K,
    predicate?: (envelope: ServerEnvelope) => boolean,
    timeoutMs = 4000,
  ): Promise<ServerEnvelope> {
    const existingIndex = this.envelopes.findIndex(
      (envelope, index) =>
        !this.matched.has(index) && envelope.type === type && (!predicate || predicate(envelope)),
    );
    if (existingIndex >= 0) {
      this.matched.add(existingIndex);
      return Promise.resolve(this.envelopes[existingIndex]);
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        type,
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(new Error(`等待 ${type} 超时`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  close(): void {
    this.ws.close();
  }

  private flush(): void {
    for (let index = 0; index < this.envelopes.length; index += 1) {
      if (this.matched.has(index)) continue;
      const envelope = this.envelopes[index];
      const waiterIndex = this.waiters.findIndex(
        (waiter) => waiter.type === envelope.type && (!waiter.predicate || waiter.predicate(envelope)),
      );
      if (waiterIndex < 0) continue;
      const [waiter] = this.waiters.splice(waiterIndex, 1);
      clearTimeout(waiter.timer);
      this.matched.add(index);
      waiter.resolve(envelope);
    }
  }
}

describe('WebSocket 集成', () => {
  let server: MahjongServer | null = null;
  const clients: WsTestClient[] = [];

  afterEach(async () => {
    for (const client of clients) client.close();
    clients.length = 0;
    if (server) {
      await server.stop();
      server = null;
    }
  });

  it('真实 ws：4 人建房、加入、准备、开局并完成一次出牌', async () => {
    server = createMahjongServer({
      mode: ServerMode.Remote,
      host: '127.0.0.1',
      port: 0,
      snapshotStore: new MemorySnapshotStore(),
      logger: silentLogger,
      heartbeatIntervalMs: 0,
      disconnectGraceMs: 5000,
      shuffleInitialWindOrder: (order) => [...order],
    });
    const address = await server.start();
    const url = `ws://127.0.0.1:${address.port}`;

    for (let i = 0; i < 4; i += 1) {
      const client = await WsTestClient.connect(url);
      clients.push(client);
      await client.waitFor('room_list');
    }

    clients[0].send('create_room', { playerName: '房主', seed: 20261222 });
    const createdEnvelope = await clients[0].waitFor('room_created');
    const created = createdEnvelope.payload as RoomCreatedPayload;
    const roomId = created.roomId;

    const joinOrder = ['p0', 'p2', 'p1', 'p3'];
    for (let i = 1; i < 4; i += 1) {
      clients[i].send('join_room', { roomId, playerName: `玩家${i + 1}` });
      const joined = (await clients[i].waitFor('room_joined')).payload as RoomJoinedPayload;
      expect(joined.playerId).toBe(joinOrder[i]);
    }

    for (const client of clients) client.send('ready', { roomId });
    // 等所有 ready 落库后再由房主点击开始
    await clients[0].waitFor(
      'room_state',
      (envelope) => {
        const payload = envelope.payload as { state?: { players?: Array<{ ready: boolean }> } };
        return Boolean(payload.state?.players?.every((player) => player.ready));
      },
    );
    clients[0].send('start_game', { roomId });
    const viewEnvelopes = await Promise.all(clients.map((client) => client.waitFor('player_view')));
    const views = viewEnvelopes.map((envelope) => envelope.payload as PlayerViewPayload);
    expect(views.map((view) => view.viewerId)).toEqual(joinOrder);

    const view0 = views[0];
    const tileId = view0.view.legalActions.discardTileIds[0];
    clients[0].send('action', {
      roomId,
      action: {
        clientActionId: 'ws-action-1',
        roundId: view0.roundId,
        type: 'discard',
        playerId: 'p0',
        tileId,
        baseEventSeq: view0.lastEventSeq,
      },
    });

    const ackEnvelope = await clients[0].waitFor(
      'action_result',
      (envelope) => (envelope.payload as ActionResultPayload).clientActionId === 'ws-action-1',
    );
    const ack = ackEnvelope.payload as ActionResultPayload;
    expect(ack.ok).toBe(true);
    expect(ack.eventSeq).toBeGreaterThan(0);

    const eventEnvelope = await clients[1].waitFor(
      'game_event',
      (envelope) => (envelope.payload as GameEventPayload).event.type === 'tile-discarded',
    );
    const event = (eventEnvelope.payload as GameEventPayload).event;
    expect(event).toMatchObject({ type: 'tile-discarded', playerId: 'p0', tileId });

    // 非法 JSON 返回错误而不是断开
    sendRaw(clients[2], '{oops');
    const errorEnvelope = await clients[2].waitFor('error');
    expect((errorEnvelope.payload as { code: string }).code).toBe('BAD_MESSAGE');
  });
});

function sendRaw(client: WsTestClient, raw: string): void {
  // 通过私有 ws 发送原始字符串；测试内仅用于验证协议容错
  const internals = client as unknown as { ws: WebSocket; seq: number };
  internals.seq += 1;
  internals.ws.send(raw);
}
