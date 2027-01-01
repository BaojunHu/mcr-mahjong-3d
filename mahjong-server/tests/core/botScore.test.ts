import { describe, expect, it } from 'vitest';
import { decideBotClaim, decideBotTurn } from '../../src/core/bot.js';
import { BotLevel } from '../../src/core/enums.js';
import { PROTOCOL_VERSION } from '../../src/core/protocol.js';
import type { PlayerViewPayload, RoomCreatedPayload } from '../../src/core/protocol.js';
import {
  createTestContext,
  currentView,
  makeAction,
  payloadOf,
  send,
  startFourPlayerGame,
  submitAction,
} from '../helpers.js';

describe('设备用户标识与单房间约束', () => {
  it('同一 userId 新连接自动接管原座位，旧连接被关闭', () => {
    const ctx = createTestContext();
    const connA = ctx.pool.connect('a');
    send(connA, 'create_room', { playerName: '甲', userId: 'user-A' });
    const created = payloadOf(connA, 'room_created') as RoomCreatedPayload;
    expect(created.roomId).toBeTruthy();

    const connB = ctx.pool.connect('b');
    send(connB, 'identify', { userId: 'user-A' });
    const joined = payloadOf(connB, 'room_joined');
    expect(joined.playerId).toBe('p0');
    expect(joined.roomId).toBe(created.roomId);
    expect(connA.closed).toBe(true);
    expect(connA.closeInfo?.code).toBe(4001);
    expect(payloadOf(connB, 'room_state').state.players).toHaveLength(1);
  });

  it('同一 userId 不能同时在两个房间，离开后可再创建', () => {
    const ctx = createTestContext();
    const connA = ctx.pool.connect('a');
    send(connA, 'create_room', { playerName: '甲', userId: 'user-A' });
    const created = payloadOf(connA, 'room_created');
    const roomId = created.roomId;

    // 另一条连接用同一个 userId 另开房间，应被拒绝
    const connB = ctx.pool.connect('b');
    send(connB, 'create_room', { playerName: '甲2', userId: 'user-A' });
    expect(payloadOf(connB, 'error').code).toBe('ALREADY_IN_ROOM');

    // 房主离开单人房间：房间销毁，同一 userId 可重新创建
    send(connA, 'leave_room', { roomId });
    expect(payloadOf(connA, 'room_left').roomId).toBe(roomId);
    send(connA, 'create_room', { playerName: '甲', userId: 'user-A' });
    expect(payloadOf(connA, 'room_created').roomId).toBeTruthy();
  });

  it('同房间其他连接用相同 userId 加入会被拒绝', () => {
    const ctx = createTestContext();
    const connA = ctx.pool.connect('a');
    send(connA, 'create_room', { playerName: '甲', userId: 'same' });
    const roomId = payloadOf(connA, 'room_created').roomId;
    const connB = ctx.pool.connect('b');
    send(connB, 'join_room', { roomId, playerName: '甲2', userId: 'same' });
    expect(payloadOf(connB, 'error').code).toBe('ALREADY_IN_ROOM');
  });
});

describe('人数不足补机器人', () => {
  it('单人房主可直接开局，空位由机器人参与，房主出牌后机器人自动行动', () => {
    const ctx = createTestContext();
    const host = ctx.pool.connect('host');
    send(host, 'create_room', {
      playerName: '房主',
      userId: 'host-user',
      seed: 20261222,
      settings: { requireEightFan: false, roundWind: 'E', botLevel: 'easy' },
    });
    const created = payloadOf(host, 'room_created');
    send(host, 'start_game', { roomId: created.roomId });
    send(host, 'wind_reveal_done', { roomId: created.roomId });
    const initial = currentView(host);
    expect(initial.viewerId).toBe('p0');
    expect(initial.view.phase).toBe('discard');
    expect(initial.view.ownHand).toHaveLength(14);
    expect(initial.scoreboard.bots).toEqual(['p1', 'p2', 'p3']);
    expect(initial.scoreboard.names.p1).toBe('电脑2');

    const tileId = initial.view.legalActions.discardTileIds[0];
    const result = submitAction(
      host,
      created.roomId,
      makeAction(initial, { type: 'discard', tileId }),
    );
    expect(result.ok).toBe(true);

    // 推进时钟让机器人完成动作
    const seqBefore = currentView(host).lastEventSeq;
    for (let i = 0; i < 3; i += 1) ctx.clock.advance(800);
    const after = currentView(host);
    expect(after.lastEventSeq).toBeGreaterThan(seqBefore);
  });

  it('首次随机定风：真人回执定风弹窗关闭前机器人不会开始行动', () => {
    const ctx = createTestContext();
    const host = ctx.pool.connect('host');
    send(host, 'create_room', {
      playerName: '房主',
      userId: 'host-user',
      seed: 20261222,
      settings: { requireEightFan: false, roundWind: 'E', botLevel: 'easy' },
    });
    const created = payloadOf(host, 'room_created');
    const roomId = created.roomId;
    send(host, 'start_game', { roomId });
    const initial = currentView(host);
    expect(initial.windReveal).toBe(true);
    const tileId = initial.view.legalActions.discardTileIds[0];
    const result = submitAction(host, roomId, makeAction(initial, { type: 'discard', tileId }));
    expect(result.ok).toBe(true);
    const seqAfterDiscard = currentView(host).lastEventSeq;

    // 弹窗尚未关闭：推进时钟机器人也不行动
    ctx.clock.advance(3000);
    expect(currentView(host).lastEventSeq).toBe(seqAfterDiscard);

    // 客户端回执弹窗关闭后机器人恢复行动
    send(host, 'wind_reveal_done', { roomId });
    ctx.clock.advance(800);
    expect(currentView(host).lastEventSeq).toBeGreaterThan(seqAfterDiscard);
  });

  it('首次随机定风：客户端迟迟未回执时超时兜底放行机器人', () => {
    const ctx = createTestContext();
    const host = ctx.pool.connect('host');
    send(host, 'create_room', {
      playerName: '房主',
      userId: 'host-user',
      seed: 20261222,
      settings: { requireEightFan: false, roundWind: 'E', botLevel: 'easy' },
    });
    const created = payloadOf(host, 'room_created');
    const roomId = created.roomId;
    send(host, 'start_game', { roomId });
    const initial = currentView(host);
    const tileId = initial.view.legalActions.discardTileIds[0];
    const result = submitAction(host, roomId, makeAction(initial, { type: 'discard', tileId }));
    expect(result.ok).toBe(true);
    const seqAfterDiscard = currentView(host).lastEventSeq;

    ctx.clock.advance(3000);
    expect(currentView(host).lastEventSeq).toBe(seqAfterDiscard);

    // 超过兜底等待上限后自动放行，避免机器人永久停摆
    ctx.clock.advance(6000);
    expect(currentView(host).lastEventSeq).toBeGreaterThan(seqAfterDiscard);
  });

  it('非房主不能开始，有玩家未准备时房主不能开始', () => {
    const ctx = createTestContext();
    const host = ctx.pool.connect('host');
    send(host, 'create_room', { playerName: '房主', userId: 'host' });
    const roomId = payloadOf(host, 'room_created').roomId;
    const guest = ctx.pool.connect('guest');
    send(guest, 'join_room', { roomId, playerName: '客', userId: 'guest' });

    send(guest, 'start_game', { roomId });
    expect(payloadOf(guest, 'error').code).toBe('NOT_HOST');

    send(host, 'start_game', { roomId });
    expect(payloadOf(host, 'error').code).toBe('PLAYERS_NOT_READY');

    send(guest, 'ready', { roomId });
    send(host, 'start_game', { roomId });
    expect(currentView(host).scoreboard.bots).toEqual(['p1', 'p3']);
    expect(currentView(guest).viewerId).toBe('p2');
  });

  it('单真人 + 机器人可打完整局，并记录累计记分与每局历史', () => {
    const ctx = createTestContext();
    const host = ctx.pool.connect('host');
    send(host, 'create_room', {
      playerName: '单人',
      userId: 'solo',
      seed: 13579,
      settings: { requireEightFan: false, roundWind: 'E', botLevel: 'easy' },
    });
    const created = payloadOf(host, 'room_created');
    const roomId = created.roomId;
    send(host, 'start_game', { roomId });
    send(host, 'wind_reveal_done', { roomId });

    let guard = 0;
    while (guard < 4000) {
      guard += 1;
      const view = currentView(host);
      if (view.view.phase === 'finished' || view.view.winResult || view.view.drawResult) break;
      if (view.view.phase === 'claim') {
        const la = view.view.legalActions;
        if (la.claimOptions.length > 0 || la.canPassClaim) {
          const decision = decideBotClaim(view.view, BotLevel.Easy);
          if (decision) {
            submitAction(
              host,
              roomId,
              makeAction(view, {
                type: decision.type,
                tileId: decision.tileId,
                tileIds: decision.tileIds,
                meldIndex: decision.meldIndex,
                option: decision.option,
              }),
            );
            continue;
          }
        }
      } else if (view.view.activePlayerId === view.viewerId) {
        const decision = decideBotTurn(view.view, BotLevel.Easy);
        if (decision) {
          submitAction(
            host,
            roomId,
            makeAction(view, {
              type: decision.type,
              tileId: decision.tileId,
              tileIds: decision.tileIds,
              meldIndex: decision.meldIndex,
              option: decision.option,
            }),
          );
          continue;
        }
      }
      ctx.clock.advance(900);
    }

    const finalView: PlayerViewPayload = currentView(host);
    expect(guard).toBeLessThan(4000);
    expect(finalView.view.phase).toBe('finished');
    expect(finalView.scoreboard.history).toHaveLength(1);
    const record = finalView.scoreboard.history[0];
    expect(record.index).toBe(1);
    expect(['win', 'draw']).toContain(record.outcome);
    const deltas = ['p0', 'p1', 'p2', 'p3'].map((id) => record.deltas[id] ?? 0);
    expect(deltas.reduce((sum, value) => sum + value, 0)).toBe(0);
    for (const id of ['p0', 'p1', 'p2', 'p3']) {
      expect(finalView.scoreboard.scores[id]).toBe(record.deltas[id] ?? 0);
    }
    if (record.outcome === 'draw') {
      expect(deltas).toEqual([0, 0, 0, 0]);
      expect(finalView.scoreboard.history[0].totalFan).toBe(0);
      expect(finalView.winningHand ?? null).toBeNull();
    } else {
      expect(record.totalFan).toBeGreaterThan(0);
      // 结算时公开和牌者牌组：暗手含和牌张 + 副露，总计不少于 14 张实体牌
      const winningHand = finalView.winningHand;
      expect(winningHand).toBeTruthy();
      expect(winningHand?.concealed.some((tile) => tile.id === winningHand.winningTileId)).toBe(true);
      const totalTiles =
        (winningHand?.concealed.length ?? 0) +
        (winningHand?.melds.reduce((sum, meld) => sum + meld.tiles.length, 0) ?? 0);
      expect(totalTiles).toBeGreaterThanOrEqual(14);
    }
    // 本局结束后公开所有玩家的手牌，供前端翻开全部手牌
    expect(finalView.revealedHands).toBeTruthy();
    for (const id of ['p0', 'p1', 'p2', 'p3']) {
      const expectedCount =
        id === finalView.viewerId
          ? finalView.view.ownHand.length
          : finalView.view.otherHandCounts[id];
      expect(finalView.revealedHands?.[id]).toHaveLength(expectedCount);
    }
    expect(payloadOf(host, 'room_state').state.status).toBe('finished');
  });
});

describe('四真人流程保持可用', () => {
  it('四真人全部准备自动开局，scoreboard 无机器人', () => {
    const ctx = createTestContext();
    const setup = startFourPlayerGame(ctx);
    const view = currentView(setup.identities[0].conn);
    expect(view.scoreboard.bots).toEqual([]);
    expect(view.scoreboard.scores).toEqual({ p0: 0, p1: 0, p2: 0, p3: 0 });
    expect(view.scoreboard.history).toEqual([]);
    expect(PROTOCOL_VERSION).toBe(1);
  });
});
