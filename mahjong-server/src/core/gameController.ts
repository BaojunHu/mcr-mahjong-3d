import {
  applyMcrRoundAction,
  createMcrRound,
  createMcrRoundPlayerView,
  projectMcrRoundEvents,
} from 'miaoda-game-mcr-mahjong-rules';
import type { McrPhysicalTile } from 'miaoda-game-mcr-mahjong-analysis-core';
import type {
  McrRoundEvent,
  McrRoundState,
} from 'miaoda-game-mcr-mahjong-rules';
import type { Clock } from '../ports/clock.js';
import { applyFanGate } from './fanGate.js';
import { applyTingToView, canDeclareTing as canDeclareTingState } from './ting.js';
import { ClientActionType, ErrorCode, RejectionCode } from './enums.js';
import { RULES_VERSION, toMcrRoundAction } from './protocol.js';
import type { ClientAction, PlayerViewPayload, ProjectedRuleEvent } from './protocol.js';
import { SEAT_IDS } from './types.js';
import type { McrRoundPlayerView } from 'miaoda-game-mcr-mahjong-rules';
import type { RoomSettings, ScoreboardState } from './types.js';

export interface ViewMeta {
  roomId: string;
  roundId: string;
  eventSeq: number;
  initialWallCount: number;
  lastDiscard: { tileId: string; playerId: string } | null;
  scoreboard: ScoreboardState;
  /** 本局已宣言听牌的玩家 */
  tingPlayers?: readonly string[];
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

/** 唯一接触规则库的地方，与 web 端 LocalGateway 使用同一套数据契约。 */
export class GameController {
  constructor(private readonly clock: Clock) {}

  createRound(settings: RoomSettings, seed?: number): McrRoundState {
    applyFanGate(settings.allowBelowMinFan);
    return createMcrRound({
      playerIds: [...SEAT_IDS],
      seed: seed ?? randomSeed(),
      roundWind: settings.roundWind,
    });
  }

  applyAction(state: McrRoundState, settings: RoomSettings, action: ClientAction): ApplyActionResult {
    applyFanGate(settings.allowBelowMinFan);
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
    applyFanGate(settings.allowBelowMinFan);
    return canDeclareTingState(state, playerId);
  }

  /** 供服务端机器人读取某个座位的合法动作安全视图。 */
  playerView(state: McrRoundState, viewerId: string, settings: RoomSettings): McrRoundPlayerView {
    applyFanGate(settings.allowBelowMinFan);
    return createMcrRoundPlayerView(state, viewerId);
  }

  buildView(
    state: McrRoundState,
    viewerId: string,
    settings: RoomSettings,
    meta: ViewMeta,
  ): PlayerViewPayload {
    applyFanGate(settings.allowBelowMinFan);
    const view = applyTingToView(createMcrRoundPlayerView(state, viewerId), meta.tingPlayers);
    // rulesetId 在两个包里都是 'mcr-single-hand-v1'，这里直接沿用视图字段。
    const rulesetId = String(view.rulesetId);
    return {
      roomId: meta.roomId,
      roundId: meta.roundId,
      rulesetId,
      rulesVersion: RULES_VERSION,
      lastEventSeq: meta.eventSeq,
      serverTime: this.clock.now(),
      viewerId,
      view,
      discardsByPlayer: deriveDiscards(state),
      flowersByPlayer: deriveFlowers(state),
      initialWallCount: meta.initialWallCount,
      lastDiscard: meta.lastDiscard,
      roomSettings: {
        allowBelowMinFan: settings.allowBelowMinFan,
        roundWind: settings.roundWind,
        botLevel: settings.botLevel,
        feltTheme: settings.feltTheme,
        minFan: settings.allowBelowMinFan ? 0 : 8,
      },
      scoreboard: meta.scoreboard,
      declaredTing: [...(meta.tingPlayers ?? [])],
    };
  }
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
