import {
  analyzeMcrHand,
  analyzeMcrHandProgress,
  settleMcrWin,
  type McrDeclaredMeld,
  type McrHandAnalysis,
  type McrStructureTile,
} from 'miaoda-game-mcr-mahjong-analysis-core';
import type {
  McrClaimOption,
  McrRoundPlayerView,
  McrRoundState,
  McrWinResult,
} from 'miaoda-game-mcr-mahjong-rules';
import { createMcrRoundPlayerView } from 'miaoda-game-mcr-mahjong-rules';
import {
  ClaimKind,
  DeclaredMeldKind,
  FanOccurrenceSource,
  MeldKind,
  ProgressAction,
  RoundPhase,
  WinEventSource,
  WinMethod,
  Wind,
} from '../net/enums';

/** 主动听牌的和牌加成番数 */
export const TING_BONUS_FAN = 1;

const TING_OCCURRENCE = {
  key: 'house-ting',
  fanCode: 'mcr-ting',
  name: '听牌',
  points: TING_BONUS_FAN,
  source: FanOccurrenceSource.Simple,
  matchedGroups: [],
  matchedTiles: [],
} as const;

export function applyTingFanToAnalysis(analysis: McrHandAnalysis): McrHandAnalysis {
  const base = analysis as McrHandAnalysis & { occurrences?: readonly unknown[] };
  const occurrences = [...(base.occurrences ?? []), { ...TING_OCCURRENCE, matchedGroups: [], matchedTiles: [] }];
  return {
    ...analysis,
    nonFlowerTotal: analysis.nonFlowerTotal + TING_BONUS_FAN,
    total: analysis.total + TING_BONUS_FAN,
    occurrences,
  } as unknown as McrHandAnalysis;
}

export function isDeclaredTing(declared: readonly string[] | undefined, playerId: string): boolean {
  return Boolean(declared?.includes(playerId));
}

/** 若和牌者已听牌，补充「听牌 +1 番」并按新番数重算结算。 */
export function effectiveWinResult(
  win: McrWinResult,
  playerOrder: readonly string[],
  declaredTing: readonly string[] | undefined,
): McrWinResult {
  if (!isDeclaredTing(declaredTing, win.winnerId)) return win;
  const analysis = applyTingFanToAnalysis(win.analysis);
  const winner = playerOrder.indexOf(win.winnerId);
  const discarder = win.discarderId === null ? null : playerOrder.indexOf(win.discarderId);
  const settled = settleMcrWin({
    winner: winner as 0 | 1 | 2 | 3,
    winMethod: discarder === null ? WinMethod.SelfDraw : WinMethod.Discard,
    discarder: discarder === null ? null : (discarder as 0 | 1 | 2 | 3),
    nonFlowerFan: analysis.nonFlowerTotal,
    flowerPoints: analysis.flowerPoints,
  });
  if (!settled) return { ...win, analysis };
  return {
    ...win,
    analysis,
    settlement: {
      totalFan: settled.totalFan,
      deltas: Object.fromEntries(playerOrder.map((id, i) => [id, settled.deltas[i]])),
      payments: Object.fromEntries(playerOrder.map((id, i) => [id, settled.payments[i]])),
    },
  };
}

/** 为视图应用听牌规则：听牌者只保留胡/自摸并可摸切，其余玩家看到听牌加成后的和牌结果。 */
export function applyTingToView(
  view: McrRoundPlayerView,
  declaredTing: readonly string[] | undefined,
): McrRoundPlayerView {
  const declared = declaredTing ?? [];
  if (declared.length === 0) return view;
  const viewerTing = isDeclaredTing(declared, view.viewerId);
  const legal = view.legalActions;
  const winResult = view.winResult ? effectiveWinResult(view.winResult, view.playerOrder, declared) : null;
  if (!viewerTing) {
    return winResult === view.winResult ? view : { ...view, winResult };
  }
  const winClaims = legal.claimOptions
    .filter((option): option is Extract<McrClaimOption, { kind: `${ClaimKind.Win}` }> => option.kind === ClaimKind.Win)
    .map((option) => ({ ...option, analysis: applyTingFanToAnalysis(option.analysis) }));
  const drawn = view.lastDrawnTileId;
  const discardTileIds =
    drawn && legal.discardTileIds.includes(drawn) ? [drawn] : legal.discardTileIds.length === 1 ? legal.discardTileIds : [];
  return {
    ...view,
    winResult,
    legalActions: {
      ...legal,
      selfDrawAnalysis: legal.selfDrawAnalysis ? applyTingFanToAnalysis(legal.selfDrawAnalysis) : null,
      claimOptions: winClaims,
      concealedKongOptions: [],
      addedKongOptions: [],
      discardTileIds,
    },
  };
}

export function toDeclaredMelds(view: McrRoundPlayerView, playerId: string): McrDeclaredMeld[] | null {
  const list = view.melds[playerId] ?? [];
  const out: McrDeclaredMeld[] = [];
  for (const meld of list) {
    if (!('tiles' in meld)) return null;
    if (meld.kind === MeldKind.Chow) {
      const faces = meld.tiles.map((t) => t.face).sort();
      if (faces.length !== 3) return null;
      out.push({ kind: DeclaredMeldKind.Sequence, tiles: faces } as unknown as McrDeclaredMeld);
    } else if (meld.kind === MeldKind.Pung) {
      const face = meld.tiles[0]?.face;
      if (!face) return null;
      out.push({ kind: DeclaredMeldKind.Triplet, tile: face as McrStructureTile } as unknown as McrDeclaredMeld);
    } else {
      const face = meld.tiles[0]?.face;
      if (!face) return null;
      out.push({
        kind: DeclaredMeldKind.Kong,
        tile: face as McrStructureTile,
        exposure: meld.exposure,
      } as unknown as McrDeclaredMeld);
    }
  }
  return out;
}

function seatWindOf(view: McrRoundPlayerView): Wind {
  const order = view.playerOrder;
  const dealerIdx = Math.max(0, order.indexOf(view.dealerId));
  const viewerIdx = Math.max(0, order.indexOf(view.viewerId));
  const winds = [Wind.East, Wind.South, Wind.West, Wind.North] as const;
  return winds[(viewerIdx - dealerIdx + 4) % 4];
}

export function isTingPhaseAllowed(view: McrRoundPlayerView): boolean {
  if (view.winResult || view.drawResult || view.phase === RoundPhase.Finished) return false;
  // 自己处于摸牌 / 补牌 / 出牌阶段时，手牌尚未打出或已摸入新牌，不提供听牌宣言
  if (view.viewerId === view.activePlayerId && view.phase !== RoundPhase.Claim) return false;
  return true;
}

interface TingEvaluation {
  melds: McrDeclaredMeld[];
  concealedFaces: McrStructureTile[];
  waits: readonly { tile: McrStructureTile; resultingShanten: number }[];
}

function evaluateTing(view: McrRoundPlayerView): TingEvaluation | null {
  if (!isTingPhaseAllowed(view)) return null;
  const melds = toDeclaredMelds(view, view.viewerId);
  if (!melds) return null;
  const expected = 13 - 3 * melds.length;
  if (view.ownHand.length !== expected) return null;
  const concealedFaces = view.ownHand.map((t) => t.face as McrStructureTile);
  try {
    const progress = analyzeMcrHandProgress({ concealedTiles: concealedFaces, declaredMelds: melds });
    if (!progress.ok || progress.nextAction !== ProgressAction.Draw || progress.shanten !== 0) return null;
    const waits = progress.effectiveTiles.filter((t) => t.resultingShanten === -1);
    if (waits.length === 0) return null;
    return { melds, concealedFaces, waits };
  } catch {
    return null;
  }
}

/** 当前手牌是否处于等待状态（听牌型，且处于已出牌后的等待时机）。 */
export function isWaitingHandForTing(view: McrRoundPlayerView): boolean {
  return evaluateTing(view) !== null;
}

/** 是否存在至少一张满足当前起胡番数的可和牌张。 */
export function hasQualifiedTingWait(view: McrRoundPlayerView): boolean {
  const info = evaluateTing(view);
  if (!info) return false;
  const seatWind = seatWindOf(view);
  for (const wait of info.waits) {
    for (const source of [WinEventSource.Discard, WinEventSource.Wall] as const) {
      const result = analyzeMcrHand({
        concealedTilesBeforeWin: info.concealedFaces,
        declaredMelds: info.melds,
        winningTile: wait.tile,
        roundWind: view.roundWind as Wind,
        seatWind,
        event: { source, flowerCount: view.ownFlowers.length },
      });
      if (result.ok) return true;
    }
  }
  return false;
}

/** 校验玩家能否在当前时机宣言听牌（需调用前已 applyFanGate 设置起胡阈值）。 */
export function canDeclareTing(state: McrRoundState, playerId: string): boolean {
  try {
    const view = createMcrRoundPlayerView(state, playerId);
    return hasQualifiedTingWait(view);
  } catch {
    return false;
  }
}
