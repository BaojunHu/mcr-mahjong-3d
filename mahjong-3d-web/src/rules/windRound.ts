import { Wind } from '../net/enums';

const WIND_SEQUENCE: readonly Wind[] = [Wind.East, Wind.South, Wind.West, Wind.North];

export interface DealerTransitionResult {
  pendingDealerId: string;
  pendingRoundWind: Wind;
  matchEnded: boolean;
}

/** 每局结束后计算下一局庄家与圈风：庄家赢或流局连庄，庄家输则下家上庄；北家下庄后换圈或整盘结束。 */
export function calcDealerTransition(input: {
  windOrder: readonly string[];
  dealerId: string;
  roundWind: Wind;
  startingRoundWind: Wind;
  winnerId: string | null;
}): DealerTransitionResult {
  const { windOrder, dealerId, roundWind, startingRoundWind, winnerId } = input;
  if (winnerId === null || winnerId === dealerId) {
    return { pendingDealerId: dealerId, pendingRoundWind: roundWind, matchEnded: false };
  }
  const dealerIdx = Math.max(0, windOrder.indexOf(dealerId));
  if (dealerIdx < windOrder.length - 1) {
    return {
      pendingDealerId: windOrder[dealerIdx + 1] ?? windOrder[0],
      pendingRoundWind: roundWind,
      matchEnded: false,
    };
  }
  // 北家下庄：庄位完成一个东→南→西→北循环
  if (roundWind === Wind.North) {
    return {
      pendingDealerId: windOrder[0],
      pendingRoundWind: startingRoundWind,
      matchEnded: true,
    };
  }
  const windIdx = WIND_SEQUENCE.indexOf(roundWind);
  return {
    pendingDealerId: windOrder[0],
    pendingRoundWind: WIND_SEQUENCE[(windIdx + 1) % WIND_SEQUENCE.length] ?? Wind.East,
    matchEnded: false,
  };
}

export interface HandStartPlan {
  windOrder: string[];
  dealerId: string;
  roundWind: Wind;
  matchEnded: boolean;
  windSwap: boolean;
  pendingDealerId: string;
  pendingRoundWind: Wind;
}

export interface HandStartPlanInput {
  matchEnded: boolean;
  windOrder: readonly string[];
  pendingDealerId: string;
  pendingRoundWind: Wind;
  startingRoundWind: Wind;
  shuffle?: (order: readonly string[]) => string[];
}

/** 开局前计算本局庄家/圈风/换风调座。 */
export function planHandStart(input: HandStartPlanInput): HandStartPlan {
  if (input.matchEnded) {
    const shuffle = input.shuffle ?? shuffleWindOrder;
    const windOrder = shuffle(input.windOrder);
    return {
      windOrder,
      dealerId: windOrder[0],
      roundWind: input.startingRoundWind,
      matchEnded: false,
      windSwap: true,
      pendingDealerId: windOrder[0],
      pendingRoundWind: input.startingRoundWind,
    };
  }
  return {
    windOrder: [...input.windOrder],
    dealerId: input.pendingDealerId,
    roundWind: input.pendingRoundWind,
    matchEnded: false,
    windSwap: false,
    pendingDealerId: input.pendingDealerId,
    pendingRoundWind: input.pendingRoundWind,
  };
}

/** 换风调座：随机打乱四家固定风位顺序（至少保证风位发生变化）。 */
export function shuffleWindOrder(order: readonly string[]): string[] {
  const next = [...order];
  for (let i = next.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]];
  }
  if (next.length > 1 && next.every((id, index) => id === order[index])) {
    const first = next.shift();
    if (first) next.push(first);
  }
  return next;
}
