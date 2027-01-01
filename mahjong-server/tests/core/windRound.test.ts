import { describe, expect, it } from 'vitest';
import { decideBotClaim, decideBotTurn } from '../../src/core/bot.js';
import { BotLevel, Wind } from '../../src/core/enums.js';
import type { PlayerViewPayload } from '../../src/core/protocol.js';
import type { SeatPlayerId } from '../../src/core/types.js';
import {
  calcDealerTransition,
  planHandStart,
} from '../../src/core/roomManager.js';
import {
  createTestContext,
  currentView,
  makeAction,
  payloadOf,
  send,
  submitAction,
  type TestContext,
} from '../helpers.js';

const ORDER = ['p0', 'p1', 'p2', 'p3'] as const;

/** 单真人房：由真人按机器人策略自动完成一整局。 */
function playSingleHand(ctx: TestContext, host: ReturnType<TestContext['pool']['connect']>, roomId: string): PlayerViewPayload {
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
  expect(guard).toBeLessThan(4000);
  return currentView(host);
}

describe('换庄 / 换圈 / 换风调座', () => {
  it('庄家赢或流局连庄，圈风不变', () => {
    expect(
      calcDealerTransition({
        windOrder: ORDER,
        dealerId: 'p1',
        roundWind: Wind.South,
        startingRoundWind: Wind.East,
        winnerId: 'p1',
      }),
    ).toEqual({ pendingDealerId: 'p1', pendingRoundWind: Wind.South, matchEnded: false });

    expect(
      calcDealerTransition({
        windOrder: ORDER,
        dealerId: 'p2',
        roundWind: Wind.East,
        startingRoundWind: Wind.East,
        winnerId: null,
      }),
    ).toEqual({ pendingDealerId: 'p2', pendingRoundWind: Wind.East, matchEnded: false });
  });

  it('庄家输则下家上庄，风位不变、圈风不变', () => {
    expect(
      calcDealerTransition({
        windOrder: ORDER,
        dealerId: 'p0',
        roundWind: Wind.East,
        startingRoundWind: Wind.East,
        winnerId: 'p2',
      }),
    ).toEqual({ pendingDealerId: 'p1', pendingRoundWind: Wind.East, matchEnded: false });

    expect(
      calcDealerTransition({
        windOrder: ORDER,
        dealerId: 'p2',
        roundWind: Wind.East,
        startingRoundWind: Wind.East,
        winnerId: 'p0',
      }),
    ).toEqual({ pendingDealerId: 'p3', pendingRoundWind: Wind.East, matchEnded: false });
  });

  it('北家下庄后圈风升一档，庄家回到东位', () => {
    expect(
      calcDealerTransition({
        windOrder: ORDER,
        dealerId: 'p3',
        roundWind: Wind.East,
        startingRoundWind: Wind.East,
        winnerId: 'p1',
      }),
    ).toEqual({ pendingDealerId: 'p0', pendingRoundWind: Wind.South, matchEnded: false });

    expect(
      calcDealerTransition({
        windOrder: ORDER,
        dealerId: 'p3',
        roundWind: Wind.West,
        startingRoundWind: Wind.East,
        winnerId: 'p1',
      }),
    ).toEqual({ pendingDealerId: 'p0', pendingRoundWind: Wind.North, matchEnded: false });
  });

  it('北圈北家下庄后整盘结束，起始圈风以房间选择为准', () => {
    expect(
      calcDealerTransition({
        windOrder: ORDER,
        dealerId: 'p3',
        roundWind: Wind.North,
        startingRoundWind: Wind.East,
        winnerId: 'p0',
      }),
    ).toEqual({ pendingDealerId: 'p0', pendingRoundWind: Wind.East, matchEnded: true });

    // 起始圈风选南风圈：走南→西→北后整盘结束，下一盘仍从南风圈开始
    expect(
      calcDealerTransition({
        windOrder: ORDER,
        dealerId: 'p3',
        roundWind: Wind.North,
        startingRoundWind: Wind.South,
        winnerId: 'p0',
      }),
    ).toEqual({ pendingDealerId: 'p0', pendingRoundWind: Wind.South, matchEnded: true });
    expect(
      calcDealerTransition({
        windOrder: ORDER,
        dealerId: 'p3',
        roundWind: Wind.South,
        startingRoundWind: Wind.South,
        winnerId: 'p0',
      }),
    ).toEqual({ pendingDealerId: 'p0', pendingRoundWind: Wind.West, matchEnded: false });
  });

  it('换风调座后的风位顺序按新顺序决定下家与北家', () => {
    const shuffled = ['p2', 'p0', 'p3', 'p1'] as const;
    expect(
      calcDealerTransition({
        windOrder: shuffled,
        dealerId: 'p0',
        roundWind: Wind.East,
        startingRoundWind: Wind.East,
        winnerId: 'p1',
      }),
    ).toEqual({ pendingDealerId: 'p3', pendingRoundWind: Wind.East, matchEnded: false });
    expect(
      calcDealerTransition({
        windOrder: shuffled,
        dealerId: 'p1',
        roundWind: Wind.East,
        startingRoundWind: Wind.East,
        winnerId: 'p0',
      }),
    ).toEqual({ pendingDealerId: 'p2', pendingRoundWind: Wind.South, matchEnded: false });
  });

  it('普通开局沿用待生效庄家与圈风；整盘结束后开局换风调座并重置圈风', () => {
    expect(
      planHandStart({
        matchEnded: false,
        windOrder: ORDER,
        pendingDealerId: 'p2',
        pendingRoundWind: Wind.South,
        startingRoundWind: Wind.East,
      }),
    ).toEqual({
      windOrder: [...ORDER],
      dealerId: 'p2',
      roundWind: Wind.South,
      matchEnded: false,
      windSwap: false,
      pendingDealerId: 'p2',
      pendingRoundWind: Wind.South,
    });

    expect(
      planHandStart({
        matchEnded: true,
        windOrder: ORDER,
        pendingDealerId: 'p0',
        pendingRoundWind: Wind.East,
        startingRoundWind: Wind.South,
        shuffle: (order) => [...order].reverse(),
      }),
    ).toEqual({
      windOrder: ['p3', 'p2', 'p1', 'p0'],
      dealerId: 'p3',
      roundWind: Wind.South,
      matchEnded: false,
      windSwap: true,
      pendingDealerId: 'p3',
      pendingRoundWind: Wind.South,
    });
  });

  it('单人房：准备不会自动开局，需主动开始；开局圈风取房间设定', () => {
    const ctx = createTestContext();
    const host = ctx.pool.connect('solo');
    send(host, 'create_room', {
      playerName: '房主',
      seed: 20261222,
      settings: { requireEightFan: false, roundWind: 'S', botLevel: 'easy' },
    });
    const created = payloadOf(host, 'room_created');
    const roomId = created.roomId;
    const lobby = payloadOf(host, 'room_state').state;
    expect(lobby.roundWind).toBe(Wind.South);
    expect(lobby.dealerId).toBe('p0');
    // 首次开局前不展示默认风向
    expect(lobby.windOrder).toEqual([]);
    expect(lobby.matchEnded).toBe(false);

    send(host, 'ready', { roomId });
    expect(payloadOf(host, 'room_state').state.status).toBe('waiting');

    send(host, 'start_game', { roomId });
    const view = currentView(host);
    expect(view.view.roundWind).toBe(Wind.South);
    expect(view.view.dealerId).toBe('p0');
    expect([...view.view.playerOrder]).toEqual(['p0', 'p1', 'p2', 'p3']);
    expect(view.windSwap).toBe(true);
    expect(view.windReveal).toBe(true);
  });

  it('定风揭晓按座位回执：弹窗关闭回执后重连不再重播定风动画', () => {
    const ctx = createTestContext();
    const host = ctx.pool.connect('solo');
    send(host, 'create_room', {
      playerName: '房主',
      seed: 20261222,
      settings: { requireEightFan: false, roundWind: 'E', botLevel: 'easy' },
    });
    const created = payloadOf(host, 'room_created');
    const roomId = created.roomId;
    send(host, 'start_game', { roomId });
    expect(currentView(host).windReveal).toBe(true);

    // 弹窗尚未关闭时重连：仍需播放定风动画
    host.close(1000, 'reload');
    const first = ctx.pool.connect('reload-1');
    send(first, 'reconnect', { roomId, playerId: created.playerId, token: created.token });
    expect(currentView(first).windReveal).toBe(true);

    // 回执关闭弹窗后重连：不再携带 windReveal，避免在已推进的牌局上重播定风动画
    send(first, 'wind_reveal_done', { roomId });
    first.close(1000, 'reload-again');
    const second = ctx.pool.connect('reload-2');
    send(second, 'reconnect', { roomId, playerId: created.playerId, token: created.token });
    const view = currentView(second);
    expect(view.viewerId).toBe('p0');
    expect(view.windReveal).toBeUndefined();
  });

  it('两个真人 + 机器人：真人全部准备后仍需房主点击开始', () => {
    const ctx = createTestContext();
    const host = ctx.pool.connect('solo-host');
    const guest = ctx.pool.connect('guest');
    send(host, 'create_room', {
      playerName: '房主',
      seed: 20261222,
      settings: { requireEightFan: false, roundWind: 'E', botLevel: 'easy' },
    });
    const roomId = payloadOf(host, 'room_created').roomId;
    send(guest, 'join_room', { roomId, playerName: '客人' });

    send(host, 'ready', { roomId });
    expect(payloadOf(host, 'room_state').state.status).toBe('waiting');
    send(guest, 'ready', { roomId });
    // 全员准备后不自动开局
    expect(payloadOf(host, 'room_state').state.status).toBe('waiting');
    send(host, 'start_game', { roomId });
    expect(payloadOf(host, 'room_state').state.status).toBe('playing');
    expect(currentView(host).view.phase).not.toBe('finished');
  });

  it('测试模式：随机天胡/地胡快速结算，可跑完整盘并触发换风调座', () => {
    const ctx = createTestContext();
    const host = ctx.pool.connect('fast-host');
    send(host, 'create_room', {
      playerName: '测试员',
      seed: 20261225,
      settings: { requireEightFan: false, roundWind: 'E', botLevel: 'easy', testInstantWin: true },
    });
    const roomId = payloadOf(host, 'room_created').roomId;
    send(host, 'start_game', { roomId });

    const seenWinds = new Set<Wind>();
    const seenDealers = new Set<string>();
    let hands = 0;
    let current = currentView(host);
    let dealer = current.view.dealerId as SeatPlayerId;
    let roundWind = current.view.roundWind as Wind;
    let windOrder = [...current.view.playerOrder] as SeatPlayerId[];
    let matchEnded = false;

    while (hands < 400) {
      hands += 1;
      const view = current;
      expect(view.view.phase).toBe('finished');
      expect(view.view.winResult).toBeTruthy();
      const winnerId = view.view.winResult!.winnerId;
      expect(view.view.dealerId).toBe(dealer);
      expect(view.view.roundWind).toBe(roundWind);
      expect([...view.view.playerOrder]).toEqual(windOrder);
      expect(view.testWinKind).toBe(winnerId === dealer ? 'heavenly' : 'earthly');
      expect(view.view.winResult!.winMethod).toBe(winnerId === dealer ? 'self-draw' : 'discard');
      expect(view.view.winResult!.settlement.totalFan).toBeGreaterThanOrEqual(88);
      seenWinds.add(roundWind);
      seenDealers.add(dealer);

      const lobby = payloadOf(host, 'room_state').state;
      expect(lobby.status).toBe('finished');
      if (lobby.matchEnded) {
        matchEnded = true;
        break;
      }

      const expected = calcDealerTransition({
        windOrder,
        dealerId: dealer,
        roundWind,
        startingRoundWind: Wind.East,
        winnerId,
      });
      send(host, 'start_game', { roomId });
      current = currentView(host);
      expect(current.view.dealerId).toBe(expected.pendingDealerId);
      expect(current.view.roundWind).toBe(expected.pendingRoundWind);
      expect([...current.view.playerOrder]).toEqual(windOrder);
      expect(current.windSwap).toBeUndefined();
      dealer = expected.pendingDealerId;
      roundWind = expected.pendingRoundWind;
    }

    expect(hands).toBeLessThan(400);
    expect(matchEnded).toBe(true);
    expect([...seenWinds].sort()).toEqual([Wind.East, Wind.South, Wind.West, Wind.North].sort());
    expect(seenDealers.size).toBe(4);
    expect(payloadOf(host, 'room_state').state.handNumber).toBe(hands);

    // 整盘结束后点开始：先进入换风调座二次确认阶段，不立即进入牌局
    send(host, 'start_game', { roomId });
    const winding = payloadOf(host, 'room_state').state;
    expect(winding.status).toBe('wind_swap');
    expect(winding.matchEnded).toBe(false);
    expect(winding.windSwap?.requiredIds).toEqual(['p0']);
    expect(winding.windSwap?.confirmedIds).toEqual([]);
    expect(winding.roundWind).toBe(Wind.East);
    const shuffled = [...winding.windOrder];
    expect(shuffled).toHaveLength(4);
    expect(new Set(shuffled).size).toBe(4);
    expect(shuffled).not.toEqual(['p0', 'p1', 'p2', 'p3']);
    expect(winding.dealerId).toBe(shuffled[0]);
    expect(winding.handNumber).toBe(hands);
    expect(currentView(host).view.phase).toBe('finished');

    // 唯一真人二次确认后才正式开局
    send(host, 'confirm_wind_swap', { roomId });
    const fresh = currentView(host);
    expect(fresh.view.phase).toBe('finished');
    expect(fresh.windSwap).toBe(true);
    expect(fresh.view.roundWind).toBe(Wind.East);
    expect([...fresh.view.playerOrder]).toEqual(shuffled);
    expect(fresh.view.dealerId).toBe(shuffled[0]);
    expect(payloadOf(host, 'room_state').state.status).toBe('finished');
    expect(payloadOf(host, 'room_state').state.handNumber).toBe(hands + 1);
  });

  it('测试模式：多个真人整盘结束后需所有真人确认换风调座才进入新盘', () => {
    const ctx = createTestContext();
    const host = ctx.pool.connect('multi-host');
    const guest = ctx.pool.connect('multi-guest');
    send(host, 'create_room', {
      playerName: '房主',
      seed: 13579,
      settings: { requireEightFan: false, roundWind: 'E', botLevel: 'easy', testInstantWin: true },
    });
    const roomId = payloadOf(host, 'room_created').roomId;
    send(guest, 'join_room', { roomId, playerName: '客人' });

    // 两个真人准备后由房主点击开始，之后不断准备把整盘打完
    send(host, 'ready', { roomId });
    send(guest, 'ready', { roomId });
    expect(payloadOf(host, 'room_state').state.status).toBe('waiting');
    send(host, 'start_game', { roomId });
    let guard = 0;
    let winding = false;
    while (guard < 500) {
      guard += 1;
      const state = payloadOf(host, 'room_state').state;
      if (state.status === 'wind_swap') {
        winding = true;
        break;
      }
      if (state.status === 'finished' && state.matchEnded) {
        send(host, 'ready', { roomId });
        send(guest, 'ready', { roomId });
      } else if (state.status === 'finished') {
        send(host, 'ready', { roomId });
        send(guest, 'ready', { roomId });
      } else {
        break;
      }
    }
    expect(winding).toBe(true);
    const pending = payloadOf(host, 'room_state').state;
    const humanIds = pending.players.map((p) => p.id).sort();
    expect([...pending.windSwap!.requiredIds].sort()).toEqual(humanIds);
    expect(pending.windSwap!.confirmedIds).toEqual([]);

    // 只有房主确认时仍停留在换风确认阶段
    send(host, 'confirm_wind_swap', { roomId });
    const half = payloadOf(host, 'room_state').state;
    expect(half.status).toBe('wind_swap');
    expect(half.windSwap?.confirmedIds).toEqual(['p0']);
    expect(half.handNumber).toBe(pending.handNumber);

    // 第二个真人确认后才正式进入新牌局
    send(guest, 'confirm_wind_swap', { roomId });
    expect(payloadOf(host, 'room_state').state.status).toBe('finished');
    expect(payloadOf(host, 'room_state').state.handNumber).toBe(pending.handNumber + 1);
    expect(currentView(guest).windSwap).toBe(true);
  });

  it('对局结束后下一局开局时应用换庄/换圈结果，风位顺序保持不变', () => {
    const ctx = createTestContext();
    const host = ctx.pool.connect('solo-host');
    send(host, 'create_room', {
      playerName: '单人',
      seed: 24680,
      settings: { requireEightFan: false, roundWind: 'E', botLevel: 'easy' },
    });
    const roomId = payloadOf(host, 'room_created').roomId;
    send(host, 'start_game', { roomId });
    send(host, 'wind_reveal_done', { roomId });

    const first = playSingleHand(ctx, host, roomId);
    const record = first.scoreboard.history[0]!;
    const winnerId = record.outcome === 'win' ? record.winnerId : null;
    const expected = calcDealerTransition({
      windOrder: ORDER,
      dealerId: 'p0',
      roundWind: Wind.East,
      startingRoundWind: Wind.East,
      winnerId,
    });

    // 唯一真人需要主动点开始下一局
    send(host, 'ready', { roomId });
    expect(payloadOf(host, 'room_state').state.status).toBe('finished');
    send(host, 'start_game', { roomId });

    const second = currentView(host);
    expect(second.view.phase).not.toBe('finished');
    expect(second.view.dealerId).toBe(expected.pendingDealerId);
    expect(second.view.roundWind).toBe(expected.pendingRoundWind);
    expect([...second.view.playerOrder]).toEqual(['p0', 'p1', 'p2', 'p3']);
    expect(second.scoreboard.history).toHaveLength(1);
  });
});
