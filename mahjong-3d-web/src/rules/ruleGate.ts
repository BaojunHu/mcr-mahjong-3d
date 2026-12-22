export const STANDARD_MIN_FAN = 8;
export const RELAXED_MIN_FAN = 0;

interface FanGateGlobal {
  __MCR_MIN_FAN_THRESHOLD__?: number;
}

/**
 * 控制规则库（analysis-core，经 patch-package 打补丁）的起胡番数阈值：
 * - 标准国标：8 番起胡；
 * - 娱乐规则：允许不足 8 番起胡（阈值 0）。
 * 规则库读取 globalThis.__MCR_MIN_FAN_THRESHOLD__，默认缺省值仍为 8。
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
