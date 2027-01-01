import {
  applyMcrRoundAction,
  createMcrRound,
  createMcrRoundPlayerView,
  projectMcrRoundEvents,
} from 'miaoda-game-mcr-mahjong-rules';
import type { McrPhysicalTile } from 'miaoda-game-mcr-mahjong-analysis-core';
import type {
  McrRoundEvent,
  McrRoundPlayerView,
  McrRoundState,
  McrWinResult,
} from 'miaoda-game-mcr-mahjong-rules';
import type { Clock } from '../ports/clock.js';
import { applyFanGate } from './fanGate.js';
import { applyTingToView, canDeclareTing as canDeclareTingState, allWinResults, effectiveWinResults } from './ting.js';
import { ClientActionType, ErrorCode, RejectionCode, Wind } from './enums.js';
import { RULES_VERSION, toMcrRoundAction } from './protocol.js';
import type { ClientAction, PlayerViewPayload, ProjectedRuleEvent } from './protocol.js';
import { SEAT_IDS } from './types.js';
import type { RoomSettings, ScoreboardState, WinningHandInfo } from './types.js';

export interface ViewMeta {
  roomId: string;
  roundId: string;
  eventSeq: number;
  initialWallCount: number;
  lastDiscard: { tileId: string; playerId: string } | null;
  scoreboard: ScoreboardState;
  /** 本局已宣言听牌的玩家 */
  tingPlayers?: readonly string[];
  /** 本局开局时执行了换风调座 */
  windSwap?: boolean;
  /** 首次开局随机风向，前端只播放换风动画 */
  windReveal?: boolean;
  /** 尚未关闭定风揭晓弹窗的座位：仅这些玩家收到的视图带 windReveal 标记 */
  windRevealPending?: ReadonlySet<string> | null;
  /** 满四圈整盘结束 */
  matchEnded?: boolean;
  /** 测试模式标记：天胡（庄家）/ 地胡（闲家） */
  testWinKind?: 'heavenly' | 'earthly';
}

export interface ApplyActionSuccess {
  ok: true;
  state: McrRoundState;
  events: readonly McrRoundEvent[];
}

export interface ApplyActionFailure {
  ok: false;
  code: ErrorCode;
  message: string;
}

export type ApplyActionResult = ApplyActionSuccess | ApplyActionFailure;

/** 同一牌局状态下不随观察者变化的共享视图数据，一次广播内只计算一份。 */
export interface SharedViewData {
  finished: boolean;
  discardsByPlayer: Record<string, McrPhysicalTile[]>;
  flowersByPlayer: Record<string, McrPhysicalTile[]>;
  winningHand: WinningHandInfo | null;
  /** 一炮多响：全部和牌者的牌组，仅多响时存在 */
  winningHands?: WinningHandInfo[];
  /** 已听牌时的和牌加成结果；无需计算时为 undefined */
  effectiveWinResults?: McrWinResult[];
  remainingWall?: McrPhysicalTile[];
  revealedHands?: Record<string, McrPhysicalTile[]>;
}

export function buildSharedViewData(
  state: McrRoundState,
  declaredTing?: readonly string[],
): SharedViewData {
  const finished = Boolean(state.winResult || state.drawResult);
  const winResults = allWinResults(state);
  const shared: SharedViewData = {
    finished,
    discardsByPlayer: deriveDiscards(state),
    flowersByPlayer: deriveFlowers(state),
    winningHand: buildWinningHand(state, winResults[0] ?? null),
    ...(winResults.length > 1
      ? {
          winningHands: winResults
            .map((win) => buildWinningHand(state, win))
            .filter((hand): hand is WinningHandInfo => Boolean(hand)),
        }
      : {}),
  };
  if (finished) {
    if (winResults.length > 0 && declaredTing && declaredTing.length > 0) {
      shared.effectiveWinResults = effectiveWinResults(
        winResults,
        state.playerOrder,
        declaredTing,
      );
    }
    shared.remainingWall = state.wall.map((tile) => ({ ...tile }));
    shared.revealedHands = buildRevealedHands(state);
  }
  return shared;
}

/** 唯一接触规则库的地方，与 web 端 LocalGateway 使用同一套数据契约。 */
export class GameController {
  constructor(private readonly clock: Clock) {}

  createRound(
    settings: RoomSettings,
    seed?: number,
    options?: {
      dealerId?: string;
      playerOrder?: readonly string[];
      roundWind?: RoomSettings['roundWind'];
      testWinnerId?: string;
    },
  ): McrRoundState {
    applyFanGate(settings.requireEightFan);
    const playerIds = [...(options?.playerOrder ?? SEAT_IDS)] as [string, string, string, string];
    return createMcrRound({
      playerIds,
      seed: seed ?? randomSeed(),
      roundWind: options?.roundWind ?? settings.roundWind,
      ...(options?.dealerId ? { dealerId: options.dealerId } : {}),
      ...(options?.testWinnerId ? { testWinnerId: options.testWinnerId } : {}),
    });
  }

  applyAction(state: McrRoundState, settings: RoomSettings, action: ClientAction): ApplyActionResult {
    applyFanGate(settings.requireEightFan);
    let result: ReturnType<typeof applyMcrRoundAction>;
    try {
      result = applyMcrRoundAction(state, toMcrRoundAction(action));
    } catch (err) {
      return {
        ok: false,
        code: ErrorCode.InvalidAction,
        message: err instanceof Error ? err.message : String(err),
      };
    }
    if (!result.ok) {
      const code =
        result.rejection.code === RejectionCode.NotActivePlayer
          ? ErrorCode.NotYourTurn
          : ErrorCode.InvalidAction;
      return { ok: false, code, message: result.rejection.message };
    }
    return { ok: true, state: result.state, events: result.events };
  }

  projectEvent(rawEvent: McrRoundEvent, viewerId: string, eventSeq: number): ProjectedRuleEvent {
    const projected = projectMcrRoundEvents([rawEvent], viewerId)[0];
    if (!projected) throw new Error('事件投影失败');
    return {
      ...projected,
      eventSeq,
      serverTime: this.clock.now(),
    };
  }

  /** 校验玩家当前能否宣言听牌。 */
  canDeclareTing(state: McrRoundState, settings: RoomSettings, playerId: string): boolean {
    applyFanGate(settings.requireEightFan);
    return canDeclareTingState(state, playerId);
  }

  /** 供服务端机器人读取某个座位的合法动作安全视图。 */
  playerView(state: McrRoundState, viewerId: string, settings: RoomSettings): McrRoundPlayerView {
    applyFanGate(settings.requireEightFan);
    return createMcrRoundPlayerView(state, viewerId);
  }

  buildView(
    state: McrRoundState,
    viewerId: string,
    settings: RoomSettings,
    meta: ViewMeta,
    shared?: SharedViewData,
  ): PlayerViewPayload {
    applyFanGate(settings.requireEightFan);
    const sharedData = shared ?? buildSharedViewData(state, meta.tingPlayers);
    const finished = sharedData.finished;
    const baseView = applyTingToView(
      createMcrRoundPlayerView(state, viewerId),
      meta.tingPlayers,
      sharedData.effectiveWinResults,
    );
    // 本局结束后公开所有副露（含暗杠牌面），供前端终局翻开全部手牌
    const view = finished
      ? {
          ...baseView,
          melds: Object.fromEntries(
            state.playerOrder.map((id) => [
              id,
              (state.melds[id] ?? []).map((meld) => ({
                kind: meld.kind,
                exposure: meld.exposure,
                tiles: meld.tiles.map((tile) => ({ ...tile })),
                claimedTileId: meld.claimedTileId,
                fromPlayerId: meld.fromPlayerId,
              })),
            ]),
          ),
        }
      : baseView;
    // rulesetId 在两个包里都是 'mcr-single-hand-v1'，这里直接沿用视图字段。
    const rulesetId = String(view.rulesetId);
    // 定风揭晓标记按座位下发：已回执关闭弹窗的玩家重连/刷新时不再重播定风动画
    const showWindReveal =
      Boolean(meta.windReveal) && Boolean(meta.windRevealPending?.has(viewerId));
    return {
      roomId: meta.roomId,
      roundId: meta.roundId,
      rulesetId,
      rulesVersion: RULES_VERSION,
      lastEventSeq: meta.eventSeq,
      serverTime: this.clock.now(),
      viewerId,
      view,
      discardsByPlayer: sharedData.discardsByPlayer,
      flowersByPlayer: sharedData.flowersByPlayer,
      initialWallCount: meta.initialWallCount,
      lastDiscard: meta.lastDiscard,
      roomSettings: {
        requireEightFan: settings.requireEightFan,
        roundWind: state.roundWind as Wind,
        botLevel: settings.botLevel,
        feltTheme: settings.feltTheme,
        soundEnabled: settings.soundEnabled,
        minFan: settings.requireEightFan ? 8 : 0,
      },
      scoreboard: meta.scoreboard,
      declaredTing: [...(meta.tingPlayers ?? [])],
      winningHand: sharedData.winningHand,
      ...(sharedData.winningHands ? { winningHands: sharedData.winningHands } : {}),
      ...(finished
        ? {
            remainingWall: sharedData.remainingWall,
            revealedHands: sharedData.revealedHands,
          }
        : {}),
      ...(meta.windSwap ? { windSwap: true } : {}),
      ...(showWindReveal ? { windReveal: true } : {}),
      ...(meta.matchEnded ? { matchEnded: true } : {}),
      ...(meta.testWinKind ? { testWinKind: meta.testWinKind } : {}),
    };
  }

  /** 一次为多个观察者构建视图，共享不随观察者变化的数据（弃牌/花牌/结算信息等）。 */
  buildViews(
    state: McrRoundState,
    viewerIds: readonly string[],
    settings: RoomSettings,
    meta: ViewMeta,
  ): Record<string, PlayerViewPayload> {
    applyFanGate(settings.requireEightFan);
    const shared = buildSharedViewData(state, meta.tingPlayers);
    const views: Record<string, PlayerViewPayload> = {};
    for (const viewerId of viewerIds) {
      views[viewerId] = this.buildView(state, viewerId, settings, meta, shared);
    }
    return views;
  }
}

/** 结算时构造和牌者牌组：暗手（含和牌张）+ 副露 + 花牌，供前端结算画面展示。 */
export function buildWinningHand(
  state: McrRoundState,
  win: McrWinResult | null = state.winResult,
): WinningHandInfo | null {
  if (!win) return null;
  const hand = state.hands[win.winnerId] ?? [];
  const concealed = hand.map((tile) => ({ ...tile }));
  // 一炮多响时实体和牌张只归属最近的一家，其余赢家把和牌张补进暗手用于展示
  if (!concealed.some((tile) => tile.id === win.winningTile.id)) {
    concealed.push({ ...win.winningTile });
  }
  const melds = state.melds[win.winnerId] ?? [];
  return {
    concealed,
    winningTileId: win.winningTile.id,
    melds: melds.map((meld) => ({
      kind: meld.kind,
      tiles: meld.tiles.map((tile) => ({ ...tile })),
    })),
    flowers: (state.flowers[win.winnerId] ?? []).map((tile) => ({ ...tile })),
  };
}

/** 终局公开：所有玩家手牌的完整牌面，供前端翻开全部手牌。 */
export function buildRevealedHands(state: McrRoundState): Record<string, McrPhysicalTile[]> {
  const hands: Record<string, McrPhysicalTile[]> = {};
  for (const playerId of state.playerOrder) {
    hands[playerId] = (state.hands[playerId] ?? []).map((tile) => ({ ...tile }));
  }
  return hands;
}

export function deriveFlowers(state: McrRoundState): Record<string, McrPhysicalTile[]> {
  const byPlayer: Record<string, McrPhysicalTile[]> = {};
  for (const playerId of state.playerOrder) {
    byPlayer[playerId] = [...(state.flowers[playerId] ?? [])];
  }
  return byPlayer;
}

export function deriveDiscards(state: McrRoundState): Record<string, McrPhysicalTile[]> {
  const melded = new Set<string>();
  const melds = state.melds as unknown as Record<
    string,
    readonly { tiles?: readonly McrPhysicalTile[] }[]
  >;
  for (const list of Object.values(melds)) {
    for (const meld of list) {
      for (const tile of meld.tiles ?? []) melded.add(tile.id);
    }
  }

  const byPlayer: Record<string, McrPhysicalTile[]> = {};
  for (const playerId of state.playerOrder) byPlayer[playerId] = [];
  for (const action of state.actionHistory) {
    if (action.type !== ClientActionType.Discard) continue;
    if (melded.has(action.tileId)) continue;
    const list = byPlayer[action.playerId] ?? (byPlayer[action.playerId] = []);
    list.push(parseTileIdSafe(action.tileId));
  }
  return byPlayer;
}

/** 物理牌 ID 形如 `5p:2`；与 web 端 rules/faces.ts 的 parseTileId 保持一致。 */
function parseTileIdSafe(tileId: string): McrPhysicalTile {
  const idx = tileId.lastIndexOf(':');
  const face = (idx >= 0 ? tileId.slice(0, idx) : tileId) as McrPhysicalTile['face'];
  const copy = Number(idx >= 0 ? tileId.slice(idx + 1) : 0);
  return {
    id: tileId,
    face,
    copy: (copy === 0 || copy === 1 || copy === 2 || copy === 3 ? copy : 0) as 0 | 1 | 2 | 3,
  };
}

function randomSeed(): number {
  return Math.floor(Math.random() * 0x7fffffff);
}
