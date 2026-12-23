export const STANDARD_MIN_FAN = 8;
export const RELAXED_MIN_FAN = 0;

interface FanGateGlobal {
  __MCR_MIN_FAN_THRESHOLD__?: number;
}

/**
 * 对应 web 端的 ruleGate.ts：规则库通过 patch-package 读取全局阈值。
 * - `requireEightFan = true`：标准国标 8 番起胡（阈值 8，结算另计 8 分底分）；
 * - `requireEightFan = false`（默认）：不足 8 番也可和牌（阈值 0，结算不再计 8 分底分）。
 * 所有规则调用都是同步的，调用前设置即可，不会与其他房间的异步逻辑交叉。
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
