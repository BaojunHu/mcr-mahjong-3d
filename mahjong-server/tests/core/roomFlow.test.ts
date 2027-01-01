import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/adapters/memory/fakeClock.js';
import { MemorySnapshotStore } from '../../src/adapters/memory/memorySnapshotStore.js';
import { GameController } from '../../src/core/gameController.js';
import { ClaimKind, ClientActionType } from '../../src/core/enums.js';
import { PROTOCOL_VERSION } from '../../src/core/protocol.js';
import type { RoomJoinedPayload } from '../../src/core/protocol.js';
import {
  allPayloadsOf,
  createAndJoinFour,
  createTestContext,
  currentView,
  makeAction,
  payloadOf,
  send,
  startFourPlayerGame,
  submitAction,
} from '../helpers.js';

describe('房间与牌局流程', () => {
  it('4 人加入并准备后自动开局，玩家视图互相隔离', () => {
    const ctx = createTestContext();
    const setup = startFourPlayerGame(ctx, { seed: 20261222 });
    const { identities, roomId } = setup;

    expect(identities.map((i) => i.playerId)).toEqual(['p0', 'p2', 'p1', 'p3']);
    expect(identities.map((i) => i.seat)).toEqual([0, 2, 1, 3]);
    expect(new Set(identities.map((i) => i.token)).size).toBe(4);

    const views = identities.map((identity) => currentView(identity.conn));
    for (let i = 0; i < 4; i += 1) {
      expect(views[i].viewerId).toBe(identities[i].playerId);
      expect(views[i].roomId).toBe(roomId);
      expect(views[i].view.rulesetId).toBe('mcr-single-hand-v1');
      expect(views[i].roomSettings).toEqual({
        requireEightFan: false,
        roundWind: 'E',
        botLevel: 'easy',
        feltTheme: 'indigo',
        soundEnabled: false,
        minFan: 0,
      });
      expect([...views[i].view.playerOrder]).toEqual(['p0', 'p1', 'p2', 'p3']);
    }

    // 庄家 p0 14 张，其余 13 张
    expect(views[0].view.ownHand).toHaveLength(14);
    for (let i = 1; i < 4; i += 1) {
      expect(views[i].view.ownHand).toHaveLength(13);
      expect(views[i].view.otherHandCounts.p0).toBe(14);
    }

    // 别人的手牌物理 ID 不得出现在自己的视图里
    const p0HandIds = views[0].view.ownHand.map((tile) => tile.id);
    const p1Json = JSON.stringify(views[1]);
    for (const tileId of p0HandIds) {
      expect(p1Json).not.toContain(`"${tileId}"`);
    }

    const lobby = payloadOf(identities[0].conn, 'room_state');
    expect(lobby.state.status).toBe('playing');
  });

  it('新玩家按东、西、南、北座位顺序依次入座', () => {
    const ctx = createTestContext();
    const setup = createAndJoinFour(ctx);
    const { roomId, identities } = setup;
    expect(identities.map((identity) => [identity.playerId, identity.seat])).toEqual([
      ['p0', 0],
      ['p2', 2],
      ['p1', 1],
      ['p3', 3],
    ]);

    // 西位离开后，下一位加入者补入第一个空位（西位）
    send(identities[1].conn, 'leave_room', { roomId });
    const next = ctx.pool.connect('client-5');
    send(next, 'join_room', { roomId, playerName: '新玩家' });
    const joined = payloadOf(next, 'room_joined');
    expect(joined.playerId).toBe('p2');
    expect(joined.seat).toBe(2);
    expect(joined.players.map((p) => p.id)).toEqual(['p0', 'p1', 'p2', 'p3']);
  });

  it('8番起胡设置随房间保存并下发', () => {
    const ctx = createTestContext();
    const setup = startFourPlayerGame(ctx, { requireEightFan: true });
    const view = currentView(setup.identities[0].conn);
    expect(view.roomSettings.requireEightFan).toBe(true);
    expect(view.roomSettings.minFan).toBe(8);
  });

  it('动作确认、事件序号、幂等与过期/越权校验', () => {
    const ctx = createTestContext();
    const setup = startFourPlayerGame(ctx, { seed: 20261222 });
    const { roomId, identities } = setup;
    const [p0, p1] = identities;
    const initialView = currentView(p0.conn);
    expect(initialView.view.phase).toBe('discard');
    const tileId = initialView.view.legalActions.discardTileIds[0];
    expect(tileId).toBeTruthy();

    const discard = makeAction(initialView, { type: 'discard', tileId });
    const result = submitAction(p0.conn, roomId, discard);
    expect(result.ok).toBe(true);
    expect(result.eventSeq).toBeGreaterThan(0);

    // 事件广播到所有玩家，序号单调
    for (const identity of identities) {
      const events = allPayloadsOf(identity.conn, 'game_event');
      expect(events.length).toBe(result.eventSeq);
      const seqs = events.map((payload) => payload.event.eventSeq);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
      expect(seqs[seqs.length - 1]).toBe(result.eventSeq);
      const discarded = events.find((payload) => payload.event.type === 'tile-discarded');
      expect(discarded?.event).toMatchObject({ type: 'tile-discarded', playerId: 'p0', tileId });
    }

    const p1View = currentView(p1.conn);
    expect(p1View.lastEventSeq).toBe(result.eventSeq);
    expect(p1View.lastDiscard).toEqual({ tileId, playerId: 'p0' });
    expect(p1View.discardsByPlayer.p0.map((tile) => tile.id)).toContain(tileId);

    // 幂等：重发同一 clientActionId 不重复生效
    const eventCountBefore = p0.conn.messagesOfType('game_event').length;
    const duplicate = submitAction(p0.conn, roomId, discard);
    expect(duplicate.ok).toBe(true);
    expect(duplicate.eventSeq).toBe(result.eventSeq);
    expect(p0.conn.messagesOfType('game_event').length).toBe(eventCountBefore);

    // 过期视图
    const staleAction = makeAction(initialView, {
      type: 'discard',
      tileId,
      baseEventSeq: 0,
    });
    const stale = submitAction(p0.conn, roomId, staleAction);
    expect(stale.ok).toBe(false);
    expect(stale.error?.code).toBe('STALE_VIEW');

    // 冒充他人身份
    const mismatched = submitAction(
      p1.conn,
      roomId,
      makeAction(currentView(p1.conn), { type: 'pass-claim', playerId: 'p0' }),
    );
    expect(mismatched.ok).toBe(false);
    expect(mismatched.error?.code).toBe('PLAYER_MISMATCH');

    // 牌局 ID 不匹配
    const wrongRound = submitAction(
      p0.conn,
      roomId,
      makeAction(currentView(p0.conn), { type: 'draw', roundId: 'round-other' }),
    );
    expect(wrongRound.ok).toBe(false);
    expect(wrongRound.error?.code).toBe('STALE_VIEW');

    // 引擎拒绝：非当前操作玩家
    const notYourTurn = submitAction(
      p1.conn,
      roomId,
      makeAction(currentView(p1.conn), { type: 'discard', tileId: '1m:0' }),
    );
    expect(notYourTurn.ok).toBe(false);
    expect(['NOT_YOUR_TURN', 'INVALID_ACTION']).toContain(notYourTurn.error?.code);
  });

  it('响应窗口内并发响应不会因他人响应推进序号而被拒绝', () => {
    const ctx = createTestContext();
    const setup = startFourPlayerGame(ctx, { seed: 20261222 });
    const { roomId, identities } = setup;
    const [p0, p1, p2] = identities;
    const initial = currentView(p0.conn);
    const tileId = initial.view.legalActions.discardTileIds[0];
    const discarded = submitAction(
      p0.conn,
      roomId,
      makeAction(initial, { type: ClientActionType.Discard, tileId }),
    );
    expect(discarded.ok).toBe(true);

    // 两人都基于同一个响应窗口快照回应；p1 先回应推进 eventSeq 后，p2 仍应被接受
    const p1View = currentView(p1.conn);
    const p2View = currentView(p2.conn);
    expect(p1View.view.phase).toBe('claim');
    expect(p2View.view.phase).toBe('claim');
    expect(p1View.view.legalActions.canPassClaim).toBe(true);
    expect(p2View.view.legalActions.canPassClaim).toBe(true);

    const pass1 = submitAction(p1.conn, roomId, makeAction(p1View, { type: ClientActionType.PassClaim }));
    expect(pass1.ok).toBe(true);
    const pass2 = submitAction(p2.conn, roomId, makeAction(p2View, { type: ClientActionType.PassClaim }));
    expect(pass2.ok).toBe(true);
  });

  it('打牌响应窗口内点「听」不会因他人响应推进序号被拒绝', () => {
    const ctx = createTestContext();
    // seed 295：庄家 p0 打出 6s:2 后手牌听牌
    const setup = startFourPlayerGame(ctx, { seed: 295 });
    const { roomId, identities } = setup;
    const p0 = identities.find((identity) => identity.playerId === 'p0')!;
    const p1 = identities.find((identity) => identity.playerId === 'p1')!;

    const initial = currentView(p0.conn);
    const windowStartSeq = initial.lastEventSeq;
    const discarded = submitAction(
      p0.conn,
      roomId,
      makeAction(initial, { type: ClientActionType.Discard, tileId: '6s:2' }),
    );
    expect(discarded.ok).toBe(true);
    expect(discarded.eventSeq).toBe(windowStartSeq + 2);

    // 其他玩家先响应，推进 eventSeq
    const pass = submitAction(
      p1.conn,
      roomId,
      makeAction(currentView(p1.conn), { type: ClientActionType.PassClaim }),
    );
    expect(pass.ok).toBe(true);
    expect(pass.eventSeq).toBe(discarded.eventSeq! + 1);

    // 打牌者仍基于响应窗口刚开启时的快照（旧序号）点「听」，应被接受
    const ting = submitAction(p0.conn, roomId, {
      ...makeAction(currentView(p0.conn), { type: ClientActionType.DeclareTing }),
      baseEventSeq: discarded.eventSeq!,
    });
    expect(ting.ok).toBe(true);
    expect(currentView(p0.conn).declaredTing).toContain('p0');
  });

  it('已选择碰的玩家在响应窗口内不能宣言听牌', () => {
    const ctx = createTestContext();
    // seed 5：庄家 p0 可打出 8m:1，对家 p2 手中有两张 8m 可碰
    const setup = startFourPlayerGame(ctx, { seed: 5 });
    const { roomId, identities } = setup;
    const p0 = identities.find((identity) => identity.playerId === 'p0')!;
    const p2 = identities.find((identity) => identity.playerId === 'p2')!;

    const initial = currentView(p0.conn);
    const discarded = submitAction(
      p0.conn,
      roomId,
      makeAction(initial, { type: ClientActionType.Discard, tileId: '8m:1' }),
    );
    expect(discarded.ok).toBe(true);

    const p2View = currentView(p2.conn);
    const pung = p2View.view.legalActions.claimOptions.find((option) => option.kind === ClaimKind.Pung);
    expect(pung).toBeTruthy();
    const claimed = submitAction(
      p2.conn,
      roomId,
      makeAction(p2View, { type: ClientActionType.ClaimDiscard, option: pung }),
    );
    expect(claimed.ok).toBe(true);

    // 等待其他玩家响应期间，已选碰的玩家不能宣言听牌
    const ting = submitAction(p2.conn, roomId, {
      ...makeAction(currentView(p2.conn), { type: ClientActionType.DeclareTing }),
      baseEventSeq: discarded.eventSeq!,
    });
    expect(ting.ok).toBe(false);
    expect(ting.error?.code).toBe('INVALID_ACTION');
    expect(ting.error?.message).toBe('已响应本次出牌，不能宣言听牌');
    expect(currentView(p2.conn).declaredTing).not.toContain('p2');
  });

  it('事件投影按观看者隐藏私密信息', () => {
    const clock = new FakeClock();
    const game = new GameController(clock);
    const rawEvent = {
      type: 'tile-drawn' as const,
      playerId: 'p1',
      tileId: '5p:1',
      source: 'wall' as const,
    };
    const forP0 = game.projectEvent(rawEvent, 'p0', 7);
    const forP1 = game.projectEvent(rawEvent, 'p1', 7);
    expect(forP0.type).toBe('tile-drawn');
    expect(forP1.type).toBe('tile-drawn');
    if (forP0.type !== 'tile-drawn' || forP1.type !== 'tile-drawn') throw new Error('unexpected event');
    expect(forP0.tileId).toBeNull();
    expect(forP1.tileId).toBe('5p:1');
    expect(forP0.eventSeq).toBe(7);
    expect(forP0.serverTime).toBe(clock.now());
  });

  it('断线宽限内可重连并恢复自己的视图', () => {
    const ctx = createTestContext({ graceMs: 30_000 });
    const setup = startFourPlayerGame(ctx, { seed: 20261222 });
    const { roomId, identities } = setup;
    const p1 = identities.find((identity) => identity.playerId === 'p1')!;
    const handBefore = currentView(p1.conn).view.ownHand.map((tile) => tile.id);

    p1.conn.close(1000, 'network drop');
    const hostState = payloadOf(identities[0].conn, 'room_state');
    expect(hostState.state.players.find((p) => p.id === 'p1')?.connected).toBe(false);

    ctx.clock.advance(10_000);

    const reconnected = ctx.pool.connect('client-p1-again');
    send(reconnected, 'reconnect', {
      roomId,
      playerId: p1.playerId,
      token: p1.token,
    });
    const joined = payloadOf(reconnected, 'room_joined') as RoomJoinedPayload;
    expect(joined.playerId).toBe('p1');
    const view = currentView(reconnected);
    expect(view.viewerId).toBe('p1');
    expect(view.view.ownHand.map((tile) => tile.id)).toEqual(handBefore);

    // 重连后取消宽限定时器，到期不会被移除
    ctx.clock.advance(35_000);
    const after = payloadOf(identities[0].conn, 'room_state');
    expect(after.state.players.some((p) => p.id === 'p1')).toBe(true);
    expect(after.state.players.find((p) => p.id === 'p1')?.connected).toBe(true);
  });

  it('宽限期满后移除断线玩家', () => {
    const ctx = createTestContext({ graceMs: 30_000 });
    const setup = createAndJoinFour(ctx);
    const p1 = setup.identities.find((identity) => identity.playerId === 'p1')!;
    p1.conn.close(1000, 'gone');
    ctx.clock.advance(29_999);
    expect(
      payloadOf(setup.host, 'room_state').state.players.some((p) => p.id === 'p1'),
    ).toBe(true);
    ctx.clock.advance(1);
    const state = payloadOf(setup.host, 'room_state');
    expect(state.state.players.map((p) => p.id)).toEqual(['p0', 'p2', 'p3']);
    expect(state.state.hostPlayerId).toBe('p0');
  });

  it('单人房间对局中主动离开会销毁房间并释放用户', () => {
    const ctx = createTestContext();
    const host = ctx.pool.connect('solo-host');
    send(host, 'create_room', {
      playerName: '房主',
      userId: 'solo-user',
      seed: 20261222,
      settings: { requireEightFan: false, roundWind: 'E', botLevel: 'easy' },
    });
    const created = payloadOf(host, 'room_created');
    send(host, 'start_game', { roomId: created.roomId });
    expect(currentView(host).view.phase).toBe('discard');

    send(host, 'leave_room', { roomId: created.roomId });
    expect(payloadOf(host, 'room_left').roomId).toBe(created.roomId);

    // 房间无其他真人 → 销毁，不再出现在房间列表
    send(host, 'list_rooms', {});
    expect(payloadOf(host, 'room_list').rooms.map((room) => room.id)).not.toContain(created.roomId);
    expect(ctx.service.roomManager.listRooms()).toHaveLength(0);

    // 同一用户可再次创建房间，不再报 ALREADY_IN_ROOM
    send(host, 'create_room', { playerName: '房主', userId: 'solo-user' });
    expect(payloadOf(host, 'room_created').roomId).toBeTruthy();
  });

  it('开局后的断线宽限长于等待房间，避免息屏/切后台被立即移出牌局', () => {
    const ctx = createTestContext({ graceMs: 30_000, activeGraceMs: 300_000 });
    const setup = startFourPlayerGame(ctx, { seed: 20261222 });
    const leaver = setup.identities[2];
    leaver.conn.close(1000, 'screen off');
    ctx.clock.advance(30_000);
    // 超过等待房间宽限仍保留在牌局中
    const afterGrace = payloadOf(setup.host, 'room_state');
    expect(afterGrace.state.players.some((p) => p.id === leaver.playerId)).toBe(true);
    expect(afterGrace.state.status).toBe('playing');
    // 宽限内重连可恢复原座位
    const back = ctx.pool.connect('leaver-back');
    send(back, 'reconnect', {
      roomId: setup.roomId,
      playerId: leaver.playerId,
      token: leaver.token,
    });
    expect(currentView(back).viewerId).toBe(leaver.playerId);
  });

  it('座位已被清理后携带旧房间身份重连会收到明确错误', () => {
    const ctx = createTestContext({ graceMs: 30_000 });
    const setup = startFourPlayerGame(ctx, { seed: 20261222 });
    const leaver = setup.identities[2];
    leaver.conn.close(1000, 'gone');
    ctx.clock.advance(30_000);
    expect(payloadOf(setup.host, 'room_state').state.players.some((p) => p.id === leaver.playerId)).toBe(false);

    const reconnected = ctx.pool.connect('leaver-stale');
    send(reconnected, 'identify', {
      userId: 'stale-user',
      roomId: setup.roomId,
      playerId: leaver.playerId,
    });
    const error = payloadOf(reconnected, 'error');
    expect(error.code).toBe('NOT_IN_ROOM');
    expect(error.requestType).toBe('identify');
  });

  it('对局中玩家永久离场会中止当前牌局，房间保持进行中且不允许加入', () => {
    const ctx = createTestContext({ graceMs: 30_000 });
    const setup = startFourPlayerGame(ctx);
    const leaver = setup.identities[2];
    leaver.conn.close(1000, 'gone');
    ctx.clock.advance(30_000);
    const state = payloadOf(setup.host, 'room_state');
    expect(state.state.status).toBe('finished');
    expect(state.state.players).toHaveLength(3);
    expect(state.state.players.every((p) => !p.ready)).toBe(true);

    // 开局后的房间只能退出不能进入：不出现在大厅列表，新玩家无法加入
    send(setup.host, 'list_rooms', {});
    expect(payloadOf(setup.host, 'room_list').rooms.map((room) => room.id)).not.toContain(setup.roomId);
    const newcomer = ctx.pool.connect('newcomer');
    send(newcomer, 'join_room', { roomId: setup.roomId, playerName: '新玩家' });
    expect(payloadOf(newcomer, 'error').code).toBe('ROOM_IN_PROGRESS');

    // 剩余真人全部准备后可在牌桌上直接开启下一局
    for (const identity of setup.identities.filter((item) => item.playerId !== leaver.playerId)) {
      send(identity.conn, 'ready', { roomId: setup.roomId });
    }
    expect(payloadOf(setup.host, 'room_state').state.status).toBe('playing');
    expect(currentView(setup.host).view.phase).not.toBe('finished');
  });

  it('快照持久化后重启服务端可重连恢复牌局', async () => {
    const clock = new FakeClock();
    const snapshots = ctxSnapshots();
    const ctx1 = createTestContext({ clock, snapshots });
    const setup = startFourPlayerGame(ctx1, { seed: 20261222 });
    const p0 = setup.identities.find((identity) => identity.playerId === 'p0')!;
    const p1 = setup.identities.find((identity) => identity.playerId === 'p1')!;
    const initial = currentView(p0.conn);
    const tileId = initial.view.legalActions.discardTileIds[0];
    const result = submitAction(
      p0.conn,
      setup.roomId,
      makeAction(initial, { type: 'discard', tileId }),
    );
    expect(result.ok).toBe(true);
    const viewBeforeRestart = currentView(p0.conn);
    await ctx1.service.roomManager.flush();
    expect(await snapshots.load(setup.roomId)).not.toBeNull();
    await ctx1.service.shutdown();

    const ctx2 = createTestContext({ clock, snapshots });
    await ctx2.service.start();
    const conn = ctx2.pool.connect('after-restart');
    send(conn, 'list_rooms', {});
    const rooms = payloadOf(conn, 'room_list').rooms;
    // 对局进行中的房间不再展示在大厅列表中，但快照仍在，原玩家可重连恢复牌局
    expect(rooms.map((room) => room.id)).not.toContain(setup.roomId);

    send(conn, 'reconnect', {
      roomId: setup.roomId,
      playerId: p0.playerId,
      token: p0.token,
    });
    const viewAfter = currentView(conn);
    expect(viewAfter.viewerId).toBe('p0');
    expect(viewAfter.lastEventSeq).toBe(result.eventSeq);
    expect(viewAfter.view.ownHand.map((tile) => tile.id)).toEqual(
      viewBeforeRestart.view.ownHand.map((tile) => tile.id),
    );
    // 另一名玩家的凭证仍可恢复
    const conn1 = ctx2.pool.connect('after-restart-p1');
    send(conn1, 'reconnect', {
      roomId: setup.roomId,
      playerId: p1.playerId,
      token: p1.token,
    });
    expect(currentView(conn1).viewerId).toBe('p1');
    await ctx2.service.shutdown();
  });
});

function ctxSnapshots(): MemorySnapshotStore {
  return new MemorySnapshotStore();
}

describe('协议边界与错误码', () => {
  it('非法 JSON、版本不匹配、缺字段都会被拒绝', () => {
    const ctx = createTestContext();
    const conn = ctx.pool.connect();

    conn.sendRaw('not-json');
    expect(payloadOf(conn, 'error').code).toBe('BAD_MESSAGE');

    conn.sendEnvelope({ v: 99, type: 'list_rooms', seq: 1, payload: {} });
    expect(payloadOf(conn, 'error').code).toBe('VERSION_MISMATCH');

    conn.sendEnvelope({ v: PROTOCOL_VERSION, type: 'create_room', seq: 2, payload: {} });
    expect(payloadOf(conn, 'error').code).toBe('BAD_MESSAGE');
  });

  it('重复入房、房间不存在、房间已满、凭证错误', () => {
    const ctx = createTestContext();
    const connections = [0, 1, 2, 3, 4].map((i) => ctx.pool.connect(`c-${i}`));

    send(connections[0], 'create_room', { playerName: '甲' });
    const created = payloadOf(connections[0], 'room_created');
    const roomId = created.roomId;

    send(connections[0], 'create_room', { playerName: '甲' });
    expect(payloadOf(connections[0], 'error').code).toBe('ALREADY_IN_ROOM');

    send(connections[1], 'join_room', { roomId: 'ZZZZ', playerName: '乙' });
    expect(payloadOf(connections[1], 'error').code).toBe('ROOM_NOT_FOUND');

    for (let i = 1; i < 4; i += 1) {
      send(connections[i], 'join_room', { roomId, playerName: `玩家${i}` });
    }
    expect(payloadOf(connections[3], 'room_joined').playerId).toBe('p3');

    send(connections[4], 'join_room', { roomId, playerName: '第五人' });
    expect(payloadOf(connections[4], 'error').code).toBe('ROOM_FULL');

    send(connections[4], 'reconnect', { roomId, playerId: 'p0', token: 'wrong-token-value' });
    expect(payloadOf(connections[4], 'error').code).toBe('INVALID_CREDENTIALS');
  });

  it('未开局时提交动作返回 GAME_NOT_STARTED 确认', () => {
    const ctx = createTestContext();
    const conn = ctx.pool.connect();
    send(conn, 'create_room', { playerName: '甲' });
    const created = payloadOf(conn, 'room_created');
    const result = submitAction(conn, created.roomId, {
      clientActionId: 'a-1',
      roundId: 'round-x',
      type: ClientActionType.Draw,
      playerId: created.playerId,
      baseEventSeq: 0,
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('GAME_NOT_STARTED');
  });

  it('替换旧连接后，旧连接被关闭', () => {
    const ctx = createTestContext();
    const setup = startFourPlayerGame(ctx);
    const p1 = setup.identities.find((identity) => identity.playerId === 'p1')!;
    const replacement = ctx.pool.connect('p1-replacement');
    send(replacement, 'reconnect', {
      roomId: setup.roomId,
      playerId: p1.playerId,
      token: p1.token,
    });
    expect(p1.conn.closed).toBe(true);
    expect(p1.conn.closeInfo?.code).toBe(4001);
    expect(currentView(replacement).viewerId).toBe('p1');
  });
});
