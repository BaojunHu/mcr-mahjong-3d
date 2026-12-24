import { analyzeMcrHandProgress } from 'miaoda-game-mcr-mahjong-analysis-core';
import type { McrDeclaredMeld, McrStructureTile, McrSuitedTile } from 'miaoda-game-mcr-mahjong-analysis-core';
import type { McrClaimOption, McrRoundPlayerView } from 'miaoda-game-mcr-mahjong-rules';
import {
  BotLevel,
  ClaimKind,
  ClaimWindowKind,
  ClientActionType,
  DeclaredMeldKind,
  MeldKind,
  ProgressAction,
  RoundPhase,
  TileSuit,
} from './enums.js';

export interface BotDecision {
  type: ClientActionType;
  tileId?: string;
  tileIds?: string[];
  meldIndex?: number;
  option?: McrClaimOption;
}

function faceOfTileId(tileId: string): string {
  const idx = tileId.lastIndexOf(':');
  return idx >= 0 ? tileId.slice(0, idx) : tileId;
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
      const otherRank = Number(other.slice(0, -1));
      const dist = Math.abs(otherRank - rank);
      if (dist === 1) score += 5;
      else if (dist === 2) score += 4;
    }
    if (rank >= 3 && rank <= 7) score += 1;
  }
  return score;
}

function chooseHeuristicDiscard(view: McrRoundPlayerView, randomize: boolean): string | null {
  const ids = view.legalActions.discardTileIds;
  if (!ids.length) return null;
  const handFaces = view.ownHand.map((t) => t.face as string);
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

function analysisMelds(view: McrRoundPlayerView): McrDeclaredMeld[] | null {
  const list = view.melds[view.viewerId] ?? [];
  const out: McrDeclaredMeld[] = [];
  for (const meld of list) {
    if (!('tiles' in meld)) return null;
    if (meld.kind === MeldKind.Chow) {
      const sorted = [...meld.tiles]
        .sort((a, b) => Number(a.face.slice(0, -1)) - Number(b.face.slice(0, -1)))
        .map((t) => t.face as McrStructureTile);
      if (sorted.length !== 3) return null;
      out.push({
        kind: DeclaredMeldKind.Sequence,
        tiles: [sorted[0], sorted[1], sorted[2]] as [McrSuitedTile, McrSuitedTile, McrSuitedTile],
      });
    } else if (meld.kind === MeldKind.Pung) {
      const face = meld.tiles[0]?.face as McrStructureTile | undefined;
      if (!face) return null;
      out.push({ kind: DeclaredMeldKind.Triplet, tile: face });
    } else if (meld.kind === MeldKind.Kong) {
      const face = meld.tiles[0]?.face as McrStructureTile | undefined;
      if (!face) return null;
      out.push({ kind: DeclaredMeldKind.Kong, tile: face, exposure: meld.exposure });
    }
  }
  return out;
}

function chooseProgressDiscard(view: McrRoundPlayerView, level: BotLevel): string | null {
  const ids = view.legalActions.discardTileIds;
  if (!ids.length) return null;
  const melds = analysisMelds(view);
  if (!melds) return chooseHeuristicDiscard(view, level === BotLevel.Easy);
  try {
    const result = analyzeMcrHandProgress({
      concealedTiles: view.ownHand.map((t) => t.face as McrStructureTile),
      declaredMelds: melds,
      visibleTiles: [],
    });
    if (result.ok && result.nextAction === ProgressAction.Discard && result.candidates.length > 0) {
      const pool =
        level === BotLevel.Normal && result.candidates.length > 1
          ? result.candidates.slice(0, 2)
          : result.candidates.slice(0, 1);
      const picked =
        level === BotLevel.Normal && Math.random() < 0.35 ? pool[pool.length - 1] : pool[0];
      const face = picked.discard as string;
      const matching = ids.find((id) => faceOfTileId(id) === face);
      if (matching) return matching;
      const bestFace = result.candidates[0].discard as string;
      const bestMatching = ids.find((id) => faceOfTileId(id) === bestFace);
      if (bestMatching) return bestMatching;
    }
  } catch {
    // 退回启发式
  }
  return chooseHeuristicDiscard(view, false);
}

function claimProbabilities(level: BotLevel): { kong: number; pung: number; chow: number } {
  if (level === BotLevel.Hard) return { kong: 1, pung: 0.85, chow: 0.55 };
  if (level === BotLevel.Normal) return { kong: 1, pung: 0.75, chow: 0.35 };
  return { kong: 0.62, pung: 0.38, chow: 0.2 };
}

export function decideBotClaim(view: McrRoundPlayerView, level: BotLevel): BotDecision | null {
  if (view.phase !== RoundPhase.Claim) return null;
  const la = view.legalActions;
  if (la.claimOptions.length > 0) {
    const win = la.claimOptions.find((option) => option.kind === ClaimKind.Win);
    if (win) {
      return {
        type:
          view.claimWindow?.kind === ClaimWindowKind.AddedKong
            ? ClientActionType.ClaimAddedKongWin
            : ClientActionType.ClaimDiscard,
        option: win,
      };
    }
    const probs = claimProbabilities(level);
    const kong = la.claimOptions.find((option) => option.kind === ClaimKind.Kong);
    if (kong && Math.random() < probs.kong) return { type: ClientActionType.ClaimDiscard, option: kong };
    const pung = la.claimOptions.find((option) => option.kind === ClaimKind.Pung);
    if (pung && Math.random() < probs.pung) return { type: ClientActionType.ClaimDiscard, option: pung };
    const chow = la.claimOptions.find((option) => option.kind === ClaimKind.Chow);
    if (chow && Math.random() < probs.chow) return { type: ClientActionType.ClaimDiscard, option: chow };
  }
  if (la.canPassClaim) return { type: ClientActionType.PassClaim };
  return null;
}

export function decideBotTurn(view: McrRoundPlayerView, level: BotLevel): BotDecision | null {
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
    const tileId =
      level === BotLevel.Easy
        ? chooseHeuristicDiscard(view, true)
        : chooseProgressDiscard(view, level);
    if (tileId) return { type: ClientActionType.Discard, tileId };
  }
  if (la.canDiscardFlower) return { type: ClientActionType.DiscardFlower };
  if (la.canPassClaim) return { type: ClientActionType.PassClaim };
  return null;
}
