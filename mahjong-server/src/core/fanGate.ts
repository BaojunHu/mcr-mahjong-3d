export const STANDARD_MIN_FAN = 8;
export const RELAXED_MIN_FAN = 0;

interface FanGateGlobal {
  __MCR_MIN_FAN_THRESHOLD__?: number;
}

/**
 * 对应 web 端的 ruleGate.ts：规则库通过 patch-package 读取全局阈值。
 * 所有规则调用都是同步的，调用前设置即可，不会与其他房间的异步逻辑交叉。
 */
export function applyFanGate(allowBelowMinFan: boolean): void {
  (globalThis as FanGateGlobal).__MCR_MIN_FAN_THRESHOLD__ = allowBelowMinFan
    ? RELAXED_MIN_FAN
    : STANDARD_MIN_FAN;
}

export function currentMinFan(): number {
  const value = (globalThis as FanGateGlobal).__MCR_MIN_FAN_THRESHOLD__;
  return typeof value === 'number' ? value : STANDARD_MIN_FAN;
}
