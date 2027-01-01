import { analyzeMcrHandProgress, isMcrStructureTile } from 'miaoda-game-mcr-mahjong-analysis-core';
import type { McrDeclaredMeld, McrStructureTile, McrSuitedTile } from 'miaoda-game-mcr-mahjong-analysis-core';
import type { McrClaimOption, McrRoundPlayerView } from 'miaoda-game-mcr-mahjong-rules';
import {
  BotLevel,
  ClaimKind,
  ClaimWindowKind,
  ClientActionType,
  DeclaredMeldKind,
  MeldExposure,
  ProgressAction,
  RoundPhase,
  TileSuit,
  TurnSource,
} from '../net/enums';
import { faceLabel, parseTileId } from './faces';
import { toDeclaredMelds } from './ting';

export interface BotDecision {
  type: ClientActionType;
  tileId?: string;
  tileIds?: string[];
  meldIndex?: number;
  option?: McrClaimOption;
}

type ClaimOptionKind = McrClaimOption['kind'];

/** 向听不变时，吃碰后有效进张至少增加的张数才算有收益 */
const UKEIRE_GAIN_MIN = 3;
/** 牌墙剩余张数不少于该值时视为前期，副露门槛更严格（只在向听真正降低时才吃碰） */
const EARLY_GAME_WALL_MIN = 70;

interface ProgressEstimate {
  shanten: number;
  copies: number;
  /** 吃/碰后需要打牌时，所有并列最优的打牌牌面；杠为 null */
  bestDiscards: readonly McrStructureTile[] | null;
}

function faceOfTileId(tileId: string): string {
  return parseTileId(tileId).face;
}

function tileUsefulness(face: string, handFaces: string[]): number {
  let score = 0;
  const same = handFaces.filter((f) => f === face).length;
  score += Math.max(0, same - 1) * 12;

  const suit = face.slice(-1);
  if (suit === TileSuit.Characters || suit === TileSuit.Dots || suit === TileSuit.Bamboo) {
    const rank = Number(face.slice(0, -1));
    for (const other of handFaces) {
      if (other === face) continue;
      if (other.slice(-1) !== suit) continue;
      const orank = Number(other.slice(0, -1));
      const dist = Math.abs(orank - rank);
      if (dist === 1) score += 5;
      else if (dist === 2) score += 4;
    }
    if (rank >= 3 && rank <= 7) score += 1;
  }
  return score;
}

function chooseHeuristicDiscard(
  view: McrRoundPlayerView,
  randomize: boolean,
  forbiddenFace?: string | null,
): string | null {
  const allIds = view.legalActions.discardTileIds;
  if (!allIds.length) return null;
  const filtered = forbiddenFace
    ? allIds.filter((id) => faceOfTileId(id) !== forbiddenFace)
    : allIds;
  const ids = filtered.length > 0 ? filtered : allIds;
  const handFaces = view.ownHand.map((t) => t.face);
  let best = ids[0];
  let bestScore = Infinity;
  for (const id of ids) {
    const face = faceOfTileId(id);
    const score = tileUsefulness(face, handFaces) + (randomize ? Math.random() * 2.5 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = id;
    }
  }
  return best;
}

/** 收集牌河与其他玩家明副露的牌面；自己的副露通过 declaredMelds 传入，避免重复计数。 */
function collectVisibleTiles(
  view: McrRoundPlayerView,
  excludeTileId?: string | null,
): McrStructureTile[] {
  const out: McrStructureTile[] = [];
  const push = (tile: { id: string; face: string }) => {
    if (excludeTileId && tile.id === excludeTileId) return;
    if (isMcrStructureTile(tile.face)) out.push(tile.face);
  };
  for (const tile of view.discardPile) push(tile);
  for (const [playerId, melds] of Object.entries(view.melds)) {
    if (playerId === view.viewerId) continue;
    for (const meld of melds) {
      if (!('tiles' in meld)) continue;
      for (const tile of meld.tiles) push(tile);
    }
  }
  return out;
}

function concealedFaces(view: McrRoundPlayerView, excludeIds?: ReadonlySet<string>): McrStructureTile[] {
  const out: McrStructureTile[] = [];
  for (const tile of view.ownHand) {
    if (excludeIds?.has(tile.id)) continue;
    if (isMcrStructureTile(tile.face)) out.push(tile.face);
  }
  return out;
}

/** 吃/碰刚完成后本回合需要打牌时，返回刚吃/碰进来的牌面。 */
function claimedFaceThisTurn(view: McrRoundPlayerView): string | null {
  if (view.turnSource !== TurnSource.Claim || view.phase !== RoundPhase.Discard) return null;
  const melds = view.melds[view.viewerId] ?? [];
  for (let i = melds.length - 1; i >= 0; i -= 1) {
    const meld = melds[i];
    if (!('tiles' in meld) || !meld.claimedTileId) continue;
    const claimed = meld.tiles.find((tile) => tile.id === meld.claimedTileId);
    return claimed ? claimed.face : null;
  }
  return null;
}

/** 当前手牌（未吃碰）的向听与有效进张，作为「过」的基准。 */
function baselineProgress(view: McrRoundPlayerView, melds: McrDeclaredMeld[]): ProgressEstimate | null {
  try {
    const result = analyzeMcrHandProgress({
      concealedTiles: concealedFaces(view),
      declaredMelds: melds,
      visibleTiles: collectVisibleTiles(view),
    });
    if (!result.ok || result.nextAction !== ProgressAction.Draw) return null;
    return { shanten: result.shanten, copies: result.totalRemainingCopies, bestDiscards: null };
  } catch {
    return null;
  }
}

/** 模拟执行一次吃/碰/杠后的向听、进张与最优打牌。 */
function simulateClaim(
  view: McrRoundPlayerView,
  option: McrClaimOption,
  melds: McrDeclaredMeld[],
  claimedFace: McrStructureTile,
  claimedTileId: string | null,
): ProgressEstimate | null {
  const usedIds = new Set<string>(option.handTileIds);
  const handFaces = concealedFaces(view, usedIds);
  const usedFaces = option.handTileIds.map((id) => faceOfTileId(id));
  if (usedFaces.some((face) => !isMcrStructureTile(face))) return null;

  let meld: McrDeclaredMeld;
  if (option.kind === ClaimKind.Chow) {
    const tiles = [...(usedFaces as McrStructureTile[]), claimedFace].sort(
      (a, b) => Number(a.slice(0, -1)) - Number(b.slice(0, -1)),
    );
    if (tiles.length !== 3) return null;
    meld = {
      kind: DeclaredMeldKind.Sequence,
      tiles: [tiles[0], tiles[1], tiles[2]] as [McrSuitedTile, McrSuitedTile, McrSuitedTile],
    };
  } else if (option.kind === ClaimKind.Pung) {
    meld = { kind: DeclaredMeldKind.Triplet, tile: claimedFace };
  } else {
    meld = { kind: DeclaredMeldKind.Kong, tile: claimedFace, exposure: MeldExposure.Melded };
  }

  try {
    const result = analyzeMcrHandProgress({
      concealedTiles: handFaces,
      declaredMelds: [...melds, meld],
      visibleTiles: collectVisibleTiles(view, claimedTileId),
    });
    if (!result.ok) return null;
    if (option.kind === ClaimKind.Kong) {
      if (result.nextAction !== ProgressAction.Draw) return null;
      return { shanten: result.shanten, copies: result.totalRemainingCopies, bestDiscards: null };
    }
    if (result.nextAction !== ProgressAction.Discard || result.candidates.length === 0) return null;
    const best = result.candidates[0];
    return {
      shanten: best.shanten,
      copies: best.totalRemainingCopies,
      bestDiscards: result.bestDiscards,
    };
  } catch {
    return null;
  }
}

/** 判断吃/碰/杠相对「过」是否有收益：向听不倒退，且要么降低向听，要么进张明显增加。 */
function isClaimBeneficial(
  sim: ProgressEstimate,
  baseline: ProgressEstimate,
  kind: ClaimOptionKind,
  earlyGame: boolean,
): boolean {
  if (sim.shanten > baseline.shanten) return false;
  if (kind === ClaimKind.Kong) return true;
  if (sim.shanten < baseline.shanten) return true;
  // 向听不变：前期不开门；中后期要求进张明显变多
  if (earlyGame) return false;
  return sim.copies - baseline.copies >= UKEIRE_GAIN_MIN;
}

/** 各档位对「有收益副露」的出手意愿（简单档保留随机犯错，普通/困难档按收益出手） */
function claimWillingness(level: BotLevel, kind: ClaimOptionKind): number {
  if (level === BotLevel.Easy) {
    if (kind === ClaimKind.Kong) return 0.62;
    if (kind === ClaimKind.Pung) return 0.38;
    return 0.2;
  }
  return 1;
}

function claimKindPriority(kind: ClaimOptionKind): number {
  if (kind === ClaimKind.Kong) return 2;
  if (kind === ClaimKind.Pung) return 1;
  return 0;
}

function chooseBestClaim(view: McrRoundPlayerView, level: BotLevel): McrClaimOption | null {
  const claimedTileId = view.claimWindow?.tileId ?? null;
  const claimedTile = claimedTileId
    ? view.discardPile.find((tile) => tile.id === claimedTileId)
    : undefined;
  if (!claimedTile || !isMcrStructureTile(claimedTile.face)) return null;
  const claimedFace = claimedTile.face;
  const melds = toDeclaredMelds(view, view.viewerId);
  if (!melds) return null;
  const baseline = baselineProgress(view, melds);
  if (!baseline) return null;
  const earlyGame = view.wallCount >= EARLY_GAME_WALL_MIN;

  const evaluated: Array<{
    option: McrClaimOption;
    kind: ClaimOptionKind;
    sim: ProgressEstimate;
  }> = [];
  for (const option of view.legalActions.claimOptions) {
    if (option.kind === ClaimKind.Win) continue;
    const sim = simulateClaim(view, option, melds, claimedFace, claimedTileId);
    if (!sim) continue;
    // 硬约束：吃/碰后最优打牌里包含刚吃碰进来的同面牌，说明这次副露没有意义
    if (option.kind !== ClaimKind.Kong && sim.bestDiscards?.includes(claimedFace)) {
      continue;
    }
    if (!isClaimBeneficial(sim, baseline, option.kind, earlyGame)) continue;
    evaluated.push({ option, kind: option.kind, sim });
  }
  if (evaluated.length === 0) return null;

  evaluated.sort(
    (a, b) =>
      a.sim.shanten - b.sim.shanten ||
      b.sim.copies - a.sim.copies ||
      claimKindPriority(b.kind) - claimKindPriority(a.kind),
  );
  // 普通档偶尔取次优选项，避免每步都完全一致
  if (level === BotLevel.Normal && evaluated.length > 1 && Math.random() < 0.25) {
    return evaluated[1].option;
  }
  for (const item of evaluated) {
    if (Math.random() < claimWillingness(level, item.kind)) return item.option;
  }
  return null;
}

function chooseProgressDiscard(
  view: McrRoundPlayerView,
  level: BotLevel,
  forbiddenFace?: string | null,
): string | null {
  const ids = view.legalActions.discardTileIds;
  if (!ids.length) return null;
  const melds = toDeclaredMelds(view, view.viewerId);
  if (!melds) return chooseHeuristicDiscard(view, level === BotLevel.Easy, forbiddenFace);
  try {
    const result = analyzeMcrHandProgress({
      concealedTiles: concealedFaces(view),
      declaredMelds: melds,
      visibleTiles: collectVisibleTiles(view),
    });
    if (result.ok && result.nextAction === ProgressAction.Discard && result.candidates.length > 0) {
      let candidates = result.candidates;
      if (forbiddenFace) {
        const filtered = candidates.filter((candidate) => candidate.discard !== forbiddenFace);
        if (filtered.length > 0) candidates = filtered;
      }
      const pool =
        level === BotLevel.Normal && candidates.length > 1
          ? candidates.slice(0, 2)
          : candidates.slice(0, 1);
      const picked =
        level === BotLevel.Normal && Math.random() < 0.35 ? pool[pool.length - 1] : pool[0];
      const face = picked.discard as string;
      const matching = ids.find((id) => faceOfTileId(id) === face);
      if (matching) return matching;
      const bestFace = candidates[0].discard as string;
      const bestMatching = ids.find((id) => faceOfTileId(id) === bestFace);
      if (bestMatching) return bestMatching;
    }
  } catch {
    // 退回启发式
  }
  return chooseHeuristicDiscard(view, false, forbiddenFace);
}

export function chooseBotDiscard(view: McrRoundPlayerView, level: BotLevel = BotLevel.Easy): string | null {
  const forbiddenFace = claimedFaceThisTurn(view);
  if (level === BotLevel.Easy) return chooseHeuristicDiscard(view, true, forbiddenFace);
  return chooseProgressDiscard(view, level, forbiddenFace);
}

/** 处于 claim 响应期时，机器人的决策。 */
export function decideBotClaim(view: McrRoundPlayerView, level: BotLevel = BotLevel.Easy): BotDecision | null {
  if (view.phase !== RoundPhase.Claim) return null;
  const la = view.legalActions;
  if (la.claimOptions.length > 0) {
    const win = la.claimOptions.find((option) => option.kind === ClaimKind.Win);
    if (win) {
      const type: ClientActionType =
        view.claimWindow?.kind === ClaimWindowKind.AddedKong
          ? ClientActionType.ClaimAddedKongWin
          : ClientActionType.ClaimDiscard;
      return { type, option: win };
    }
    const choice = chooseBestClaim(view, level);
    if (choice) return { type: ClientActionType.ClaimDiscard, option: choice };
  }
  if (la.canPassClaim) return { type: ClientActionType.PassClaim };
  return null;
}

export function decideBotTurn(view: McrRoundPlayerView, level: BotLevel = BotLevel.Easy): BotDecision | null {
  if (view.phase === RoundPhase.Finished) return null;
  const la = view.legalActions;

  if (la.canReplaceFlower) return { type: ClientActionType.ReplaceFlower };
  if (la.canDrawReplacement) return { type: ClientActionType.DrawReplacement };
  if (la.canDraw) return { type: ClientActionType.Draw };

  if (la.selfDrawAnalysis) return { type: ClientActionType.DeclareSelfDraw };

  const kongProb = level === BotLevel.Hard ? 0.9 : level === BotLevel.Normal ? 0.45 : 0.14;
  const addedKongProb = level === BotLevel.Hard ? 0.9 : level === BotLevel.Normal ? 0.5 : 0.2;
  if (la.concealedKongOptions.length > 0 && Math.random() < kongProb) {
    const option = la.concealedKongOptions[0];
    return { type: ClientActionType.DeclareConcealedKong, tileIds: [...option.tileIds] };
  }
  if (la.addedKongOptions.length > 0 && Math.random() < addedKongProb) {
    const option = la.addedKongOptions[0];
    return {
      type: ClientActionType.DeclareAddedKong,
      meldIndex: option.meldIndex,
      tileId: option.tileId,
    };
  }

  if (la.discardTileIds.length > 0) {
    const tileId = chooseBotDiscard(view, level);
    if (tileId) return { type: ClientActionType.Discard, tileId };
  }
  if (la.canDiscardFlower) return { type: ClientActionType.DiscardFlower };
  if (la.canPassClaim) return { type: ClientActionType.PassClaim };
  return null;
}

export function describeDecision(decision: BotDecision): string {
  switch (decision.type) {
    case ClientActionType.Discard:
      return `出牌 ${decision.tileId ? faceLabel(parseTileId(decision.tileId).face) : ''}`;
    case ClientActionType.ClaimDiscard:
      return decision.option
        ? `${
            decision.option.kind === ClaimKind.Win
              ? '和牌'
              : decision.option.kind === ClaimKind.Chow
                ? '吃'
                : decision.option.kind === ClaimKind.Pung
                  ? '碰'
                  : '杠'
          }`
        : '吃碰杠';
    case ClientActionType.PassClaim:
      return '过';
    case ClientActionType.Draw:
      return '摸牌';
    case ClientActionType.DrawReplacement:
      return '补牌';
    case ClientActionType.ReplaceFlower:
      return '补花';
    case ClientActionType.DiscardFlower:
      return '打花';
    case ClientActionType.DeclareSelfDraw:
      return '自摸和牌';
    case ClientActionType.DeclareConcealedKong:
      return '暗杠';
    case ClientActionType.DeclareAddedKong:
      return '加杠';
    default:
      return decision.type;
  }
}
