import type { McrClaimOption, McrRoundPlayerView } from 'miaoda-game-mcr-mahjong-rules';
import type { ClientActionType } from '../net/protocol';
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
  if (suit === 'm' || suit === 'p' || suit === 's') {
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
  if (view.phase !== 'claim') return null;
  const la = view.legalActions;
  if (la.claimOptions.length > 0) {
    const win = la.claimOptions.find((o) => o.kind === 'win');
    if (win) {
      const type: ClientActionType =
        view.claimWindow?.kind === 'added-kong' ? 'claim-added-kong-win' : 'claim-discard';
      return { type, option: win };
    }
    const kong = la.claimOptions.find((o) => o.kind === 'kong');
    if (kong && Math.random() < 0.62) return { type: 'claim-discard', option: kong };
    const pung = la.claimOptions.find((o) => o.kind === 'pung');
    if (pung && Math.random() < 0.38) return { type: 'claim-discard', option: pung };
    const chow = la.claimOptions.find((o) => o.kind === 'chow');
    if (chow && Math.random() < 0.2) return { type: 'claim-discard', option: chow };
  }
  if (la.canPassClaim) return { type: 'pass-claim' };
  return null;
}

/** 轮到机器人自己的回合时的决策。 */
export function decideBotTurn(view: McrRoundPlayerView): BotDecision | null {
  if (view.phase === 'finished') return null;
  const la = view.legalActions;

  if (la.canReplaceFlower) return { type: 'replace-flower' };
  if (la.canDrawReplacement) return { type: 'draw-replacement' };
  if (la.canDraw) return { type: 'draw' };

  if (la.selfDrawAnalysis) return { type: 'declare-self-draw' };

  if (la.concealedKongOptions.length > 0 && Math.random() < 0.14) {
    const opt = la.concealedKongOptions[0];
    return { type: 'declare-concealed-kong', tileIds: [...opt.tileIds] };
  }
  if (la.addedKongOptions.length > 0 && Math.random() < 0.2) {
    const opt = la.addedKongOptions[0];
    return { type: 'declare-added-kong', meldIndex: opt.meldIndex, tileId: opt.tileId };
  }

  if (la.discardTileIds.length > 0) {
    const tileId = chooseBotDiscard(view);
    if (tileId) return { type: 'discard', tileId };
  }
  if (la.canDiscardFlower) return { type: 'discard-flower' };
  if (la.canPassClaim) return { type: 'pass-claim' };
  return null;
}

export function describeDecision(decision: BotDecision): string {
  switch (decision.type) {
    case 'discard':
      return `出牌 ${decision.tileId ? faceLabel(parseTileId(decision.tileId).face) : ''}`;
    case 'claim-discard':
      return decision.option ? `${decision.option.kind === 'win' ? '和牌' : decision.option.kind === 'chow' ? '吃' : decision.option.kind === 'pung' ? '碰' : '杠'}` : '吃碰杠';
    case 'pass-claim':
      return '过';
    case 'draw':
      return '摸牌';
    case 'draw-replacement':
      return '补牌';
    case 'replace-flower':
      return '补花';
    case 'discard-flower':
      return '打花';
    case 'declare-self-draw':
      return '自摸和牌';
    case 'declare-concealed-kong':
      return '暗杠';
    case 'declare-added-kong':
      return '加杠';
    default:
      return decision.type;
  }
}
