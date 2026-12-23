import type { McrClaimOption, McrRoundPlayerView } from 'miaoda-game-mcr-mahjong-rules';
import { ClaimKind, ClaimWindowKind, ClientActionType, RoundPhase, TileSuit } from '../net/enums';
import { faceLabel, parseTileId } from './faces';

export interface BotDecision {
  type: ClientActionType;
  tileId?: string;
  tileIds?: string[];
  meldIndex?: number;
  option?: McrClaimOption;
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
  } else {
    score += 0;
  }
  return score;
}

export function chooseBotDiscard(view: McrRoundPlayerView): string | null {
  const ids = view.legalActions.discardTileIds;
  if (!ids.length) return null;
  const handFaces = view.ownHand.map((t) => t.face);
  let best = ids[0];
  let bestScore = Infinity;
  for (const id of ids) {
    const face = parseTileId(id).face;
    const score = tileUsefulness(face, handFaces) + Math.random() * 2.5;
    if (score < bestScore) {
      bestScore = score;
      best = id;
    }
  }
  return best;
}

/** 处于 claim 响应期时，机器人的决策。 */
export function decideBotClaim(view: McrRoundPlayerView): BotDecision | null {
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
    const kong = la.claimOptions.find((option) => option.kind === ClaimKind.Kong);
    if (kong && Math.random() < 0.62) return { type: ClientActionType.ClaimDiscard, option: kong };
    const pung = la.claimOptions.find((option) => option.kind === ClaimKind.Pung);
    if (pung && Math.random() < 0.38) return { type: ClientActionType.ClaimDiscard, option: pung };
    const chow = la.claimOptions.find((option) => option.kind === ClaimKind.Chow);
    if (chow && Math.random() < 0.2) return { type: ClientActionType.ClaimDiscard, option: chow };
  }
  if (la.canPassClaim) return { type: ClientActionType.PassClaim };
  return null;
}

export function decideBotTurn(view: McrRoundPlayerView): BotDecision | null {
  if (view.phase === RoundPhase.Finished) return null;
  const la = view.legalActions;

  if (la.canReplaceFlower) return { type: ClientActionType.ReplaceFlower };
  if (la.canDrawReplacement) return { type: ClientActionType.DrawReplacement };
  if (la.canDraw) return { type: ClientActionType.Draw };

  if (la.selfDrawAnalysis) return { type: ClientActionType.DeclareSelfDraw };

  if (la.concealedKongOptions.length > 0 && Math.random() < 0.14) {
    const option = la.concealedKongOptions[0];
    return { type: ClientActionType.DeclareConcealedKong, tileIds: [...option.tileIds] };
  }
  if (la.addedKongOptions.length > 0 && Math.random() < 0.2) {
    const option = la.addedKongOptions[0];
    return {
      type: ClientActionType.DeclareAddedKong,
      meldIndex: option.meldIndex,
      tileId: option.tileId,
    };
  }

  if (la.discardTileIds.length > 0) {
    const tileId = chooseBotDiscard(view);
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
