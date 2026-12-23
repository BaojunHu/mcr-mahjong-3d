import { afterEach, describe, expect, it } from 'vitest';
import { settleMcrWin } from 'miaoda-game-mcr-mahjong-analysis-core';
import { applyFanGate } from '../../src/core/fanGate.js';

describe('起胡门槛与结算底分', () => {
  afterEach(() => {
    // 恢复默认：8 番起胡关闭（不足 8 番可胡，且不计 8 分底分）
    applyFanGate(false);
  });

  it('默认（不足8番可胡）：4 番自摸三家各付 4 分，不含 8 分底分', () => {
    applyFanGate(false);
    const result = settleMcrWin({
      winner: 0,
      winMethod: 'self-draw',
      discarder: null,
      nonFlowerFan: 4,
      flowerPoints: 0,
    });
    expect(result).not.toBeNull();
    expect(result?.totalFan).toBe(4);
    expect(result?.payments).toEqual([0, 4, 4, 4]);
    expect(result?.deltas).toEqual([12, -4, -4, -4]);
  });

  it('默认（不足8番可胡）：4 番点炮仅点炮者付 4 分', () => {
    applyFanGate(false);
    const result = settleMcrWin({
      winner: 0,
      winMethod: 'discard',
      discarder: 1,
      nonFlowerFan: 4,
      flowerPoints: 0,
    });
    expect(result?.payments).toEqual([0, 4, 0, 0]);
    expect(result?.deltas).toEqual([4, -4, 0, 0]);
  });

  it('默认（不足8番可胡）：花牌番数仍计入结算', () => {
    applyFanGate(false);
    const result = settleMcrWin({
      winner: 2,
      winMethod: 'self-draw',
      discarder: null,
      nonFlowerFan: 4,
      flowerPoints: 2,
    });
    expect(result?.totalFan).toBe(6);
    expect(result?.payments).toEqual([6, 6, 0, 6]);
    expect(result?.deltas).toEqual([-6, -6, 18, -6]);
  });

  it('开启 8 番起胡：不足 8 番不能和牌，达到 8 番按国标另加 8 分底分', () => {
    applyFanGate(true);
    expect(
      settleMcrWin({
        winner: 0,
        winMethod: 'self-draw',
        discarder: null,
        nonFlowerFan: 4,
        flowerPoints: 0,
      }),
    ).toBeNull();

    const result = settleMcrWin({
      winner: 0,
      winMethod: 'self-draw',
      discarder: null,
      nonFlowerFan: 8,
      flowerPoints: 0,
    });
    expect(result?.totalFan).toBe(8);
    expect(result?.payments).toEqual([0, 16, 16, 16]);
    expect(result?.deltas).toEqual([48, -16, -16, -16]);
  });

  it('开启 8 番起胡：点炮时非点炮者只付 8 分底分', () => {
    applyFanGate(true);
    const result = settleMcrWin({
      winner: 3,
      winMethod: 'discard',
      discarder: 1,
      nonFlowerFan: 8,
      flowerPoints: 0,
    });
    expect(result?.payments).toEqual([8, 16, 8, 0]);
    expect(result?.deltas).toEqual([-8, -16, -8, 32]);
  });
});
