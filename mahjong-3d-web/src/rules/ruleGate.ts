export const STANDARD_MIN_FAN = 8;
export const RELAXED_MIN_FAN = 0;

interface FanGateGlobal {
  __MCR_MIN_FAN_THRESHOLD__?: number;
}

/**
 * 控制规则库（analysis-core，经 patch-package 打补丁）的起胡番数与结算底分：
 * - `requireEightFan = true`：标准国标 8 番起胡（阈值 8，结算另计 8 分底分）；
 * - `requireEightFan = false`（默认）：不足 8 番也可和牌（阈值 0，结算不再计 8 分底分）。
 * 规则库读取 globalThis.__MCR_MIN_FAN_THRESHOLD__，默认缺省值仍为 8。
 */
export function applyFanGate(requireEightFan: boolean): void {
  (globalThis as FanGateGlobal).__MCR_MIN_FAN_THRESHOLD__ = requireEightFan
    ? STANDARD_MIN_FAN
    : RELAXED_MIN_FAN;
}

export function currentMinFan(): number {
  const value = (globalThis as FanGateGlobal).__MCR_MIN_FAN_THRESHOLD__;
  return typeof value === 'number' ? value : STANDARD_MIN_FAN;
}
