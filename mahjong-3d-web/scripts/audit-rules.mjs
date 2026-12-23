#!/usr/bin/env node
/**
 * 规则一致性审计：
 * 用 analysis-core 的 analyzeMcrHand 独立复核 rules 库给出的「可和 / 不可和」选项，
 * 重点排查两类问题：
 *   1) 牌型已成且达到 8 番，但规则库 claimOptions / selfDrawAnalysis 没有给出胡；
 *   2) 8 番门槛边界：形似和牌但不足 8 番时，规则库正确地只给吃/碰/杠（这属于规则，不是 bug）。
 *
 * 运行：npm run audit:rules
 * 可选环境变量：AUDIT_SEEDS=12 AUDIT_STEPS=900
 */
import * as rules from 'miaoda-game-mcr-mahjong-rules';
import { analyzeMcrHand, settleMcrWin } from 'miaoda-game-mcr-mahjong-analysis-core';

const SEEDS = Number(process.env.AUDIT_SEEDS ?? 6);
const MAX_STEPS = Number(process.env.AUDIT_STEPS ?? 700);

function parseId(id) {
  const idx = id.lastIndexOf(':');
  return { face: idx >= 0 ? id.slice(0, idx) : id, copy: Number(idx >= 0 ? id.slice(idx + 1) : 0) };
}

function sameDeltas(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length && actual.every((v, i) => v === expected[i]);
}

function faceRank(face) {
  const suit = face.slice(-1);
  if (suit === 'm') return Number(face[0]);
  if (suit === 'p') return 20 + Number(face[0]);
  if (suit === 's') return 40 + Number(face[0]);
  return 100;
}

function getDeclaredMelds(view, pid) {
  const list = view.melds[pid] ?? [];
  const out = [];
  for (const meld of list) {
    if (!('tiles' in meld)) return null; // 对手/自己的暗杠在安全视图里没有牌面，跳过该玩家
    if (meld.kind === 'chow') {
      const faces = meld.tiles.map((t) => t.face).sort((a, b) => faceRank(a) - faceRank(b));
      if (faces.length !== 3) return null;
      out.push({ kind: 'sequence', tiles: [faces[0], faces[1], faces[2]] });
    } else if (meld.kind === 'pung') {
      out.push({ kind: 'triplet', tile: meld.tiles[0].face });
    } else if (meld.kind === 'kong') {
      out.push({ kind: 'kong', tile: meld.tiles[0].face, exposure: meld.exposure });
    }
  }
  return out;
}

function seatWindOf(view, pid) {
  const order = view.playerOrder;
  const dealerIdx = Math.max(0, order.indexOf(view.dealerId));
  const idx = Math.max(0, order.indexOf(pid));
  return ['E', 'S', 'W', 'N'][(idx - dealerIdx + 4) % 4];
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- 已知回归用例：截图里的那手牌 ----------
function runKnownRegression() {
  const known = {
    concealedTilesBeforeWin: ['1m', '2m', '8p', '8p'],
    declaredMelds: [
      { kind: 'sequence', tiles: ['2s', '3s', '4s'] },
      { kind: 'sequence', tiles: ['7m', '8m', '9m'] },
      { kind: 'sequence', tiles: ['6s', '7s', '8s'] },
    ],
    winningTile: '3m',
    roundWind: 'E',
    seatWind: 'S',
  };
  const discard = analyzeMcrHand({ ...known, event: { source: 'discard' } });
  const robbedKong = analyzeMcrHand({ ...known, event: { source: 'robbed-kong' } });
  const wall = analyzeMcrHand({ ...known, event: { source: 'wall' } });

  const baseFan = robbedKong.ok ? robbedKong.analysis.total - 8 : null;
  console.log(
    `[known-case] 点和(普通出牌)=${discard.ok ? `可胡 ${discard.analysis.total} 番` : `${discard.reason}`}` +
      `；自摸=${wall.ok ? `可胡 ${wall.analysis.total} 番` : wall.reason}` +
      `；抢杠=${robbedKong.ok ? `可胡 ${robbedKong.analysis.total} 番` : robbedKong.reason}` +
      `${baseFan !== null ? `；基础番数≈${baseFan} 番` : ''}`,
  );

  if (discard.ok || wall.ok) {
    throw new Error('known-case: 4 番手牌不应在普通点和/自摸时通过 8 番门槛');
  }
  if (discard.reason !== 'below-minimum' || wall.reason !== 'below-minimum') {
    throw new Error('known-case: 预期失败原因为 below-minimum');
  }
  if (!robbedKong.ok) {
    throw new Error('known-case: 抢杠和应叠加 8 番并通过门槛');
  }

  // 验证 patch-package 补丁：放宽阈值后同一手牌（4 番）应可和并可结算
  globalThis.__MCR_MIN_FAN_THRESHOLD__ = 0;
  try {
    const relaxed = analyzeMcrHand({ ...known, event: { source: 'discard' } });
    if (!relaxed.ok || relaxed.analysis.total !== 4) {
      throw new Error('relaxed-gate: 放宽 8 番门槛后同一手牌应返回 4 番可和');
    }
    const settle = settleMcrWin({
      winner: 0,
      winMethod: 'discard',
      discarder: 1,
      nonFlowerFan: relaxed.analysis.nonFlowerTotal,
      flowerPoints: relaxed.analysis.flowerPoints,
    });
    if (!settle || settle.totalFan !== 4) {
      throw new Error('relaxed-gate: 放宽门槛后 4 番手牌应能正常结算');
    }
    // 放弃 8 分底分后，4 番点炮：仅点炮者付 4 分，其余两家不输不赢
    if (!sameDeltas(settle.deltas, [4, -4, 0, 0])) {
      throw new Error(`relaxed-gate: 4 番点炮结算不应含 8 分底分，实际 deltas=${JSON.stringify(settle.deltas)}`);
    }
    console.log('[known-case] 放宽 8 番门槛（4 番可胡、不计 8 分底分）：点炮结算 +4 / -4 / 0 / 0');
  } finally {
    globalThis.__MCR_MIN_FAN_THRESHOLD__ = 8;
  }
}

function auditSeed(seed, stats) {
  const rnd = mulberry32(seed * 9973 + 7);
  let state = rules.createMcrRound({ playerIds: ['p0', 'p1', 'p2', 'p3'], seed, roundWind: 'E' });

  for (let step = 0; step < MAX_STEPS; step++) {
    if (state.phase === 'finished') return;

    if (state.phase === 'claim') {
      // 凡是还处于“等待响应”的玩家都做一次独立复核
      for (const pid of state.playerOrder) {
        const view = rules.createMcrRoundPlayerView(state, pid);
        if (view.phase !== 'claim') continue;
        const la = view.legalActions;
        const pending = la.canPassClaim || la.claimOptions.length > 0;
        if (!pending) continue;
        const cw = view.claimWindow;
        if (!cw || !cw.tileId) continue;
        const claimedFace = parseId(cw.tileId).face;
        if (!/^\d+[mps]$|^[ESWNCFP]$/.test(claimedFace)) continue;
        const melds = getDeclaredMelds(view, pid);
        if (!melds) continue;
        if (view.ownHand.length !== 13 - 3 * melds.length) continue;

        const hasWin = la.claimOptions.some((o) => o.kind === 'win');
        const source = cw.kind === 'added-kong' ? 'robbed-kong' : 'discard';
        let res;
        try {
          res = analyzeMcrHand({
            concealedTilesBeforeWin: view.ownHand.map((t) => t.face),
            declaredMelds: melds,
            winningTile: claimedFace,
            roundWind: view.roundWind,
            seatWind: seatWindOf(view, pid),
            event: { source, flowerCount: view.ownFlowers.length },
          });
        } catch (err) {
          stats.errors.push({ seed, pid, step, message: err instanceof Error ? err.message : String(err) });
          continue;
        }
        stats.claimChecks += 1;
        if (res.ok) {
          if (hasWin) stats.legalWinClaims += 1;
          else {
            stats.mismatches.push({
              type: 'missing-win-option',
              seed,
              step,
              pid,
              source,
              total: res.analysis.total,
              hand: view.ownHand.map((t) => t.face),
              claimed: cw.tileId,
              melds,
            });
          }
        } else if (res.reason === 'below-minimum') {
          stats.belowMinimumClaims += 1;
          if (hasWin) {
            // 规则库可能计入了绝张/海底/杠上开花等事件番，这里仅记录待复核
            stats.warnings.push({
              type: 'engine-win-below-min-baseline',
              seed,
              step,
              pid,
              claimed: cw.tileId,
            });
          }
        } else if (res.reason === 'not-winning') {
          if (hasWin) {
            stats.warnings.push({
              type: 'engine-win-baseline-not-winning',
              seed,
              step,
              pid,
              claimed: cw.tileId,
            });
          }
        } else if (hasWin) {
          stats.warnings.push({ type: 'engine-win-other-reason', seed, step, pid, reason: res.reason });
        }
      }

      // 选择一个响应动作推进模拟（优先 pass，30% 尝试非胡的吃碰杠）
      let action = null;
      for (const pid of state.playerOrder) {
        const view = rules.createMcrRoundPlayerView(state, pid);
        if (view.phase !== 'claim') continue;
        const la = view.legalActions;
        if (!la.canPassClaim && la.claimOptions.length === 0) continue;
        if (la.claimOptions.length > 0 && rnd() < 0.3) {
          const nonWin = la.claimOptions.filter((o) => o.kind !== 'win');
          if (nonWin.length > 0) {
            const pick = nonWin[Math.floor(rnd() * nonWin.length)];
            action = { type: 'claim-discard', playerId: pid, option: pick };
          }
        }
        if (!action && la.canPassClaim) action = { type: 'pass-claim', playerId: pid };
        if (action) break;
      }
      if (!action) return;
      const applied = rules.applyMcrRoundAction(state, action);
      if (!applied.ok) return;
      state = applied.state;
      continue;
    }

    const active = state.activePlayerId;
    const view = rules.createMcrRoundPlayerView(state, active);
    const la = view.legalActions;

    // 自摸/荣和门槛复核
    if (view.phase === 'discard' && view.lastDrawnTileId) {
      const melds = getDeclaredMelds(view, active);
      if (melds && view.ownHand.length === 14 - 3 * melds.length) {
        const winFace = parseId(view.lastDrawnTileId).face;
        const before = view.ownHand.filter((t) => t.id !== view.lastDrawnTileId).map((t) => t.face);
        let res;
        try {
          res = analyzeMcrHand({
            concealedTilesBeforeWin: before,
            declaredMelds: melds,
            winningTile: winFace,
            roundWind: view.roundWind,
            seatWind: seatWindOf(view, active),
            event: { source: 'wall', flowerCount: view.ownFlowers.length },
          });
        } catch (err) {
          stats.errors.push({ seed, pid: active, step, message: err instanceof Error ? err.message : String(err) });
          res = null;
        }
        if (res) {
          stats.selfDrawChecks += 1;
          const hasSelfDraw = Boolean(la.selfDrawAnalysis);
          if (res.ok) {
            if (hasSelfDraw) stats.legalSelfDraws += 1;
            else {
              stats.mismatches.push({
                type: 'missing-self-draw',
                seed,
                step,
                pid: active,
                total: res.analysis.total,
                hand: view.ownHand.map((t) => t.face),
                melds,
              });
            }
          } else if (res.reason === 'below-minimum') {
            stats.belowMinimumSelfDraws += 1;
          }
        }
      }
    }

    let action = null;
    if (la.canReplaceFlower) action = { type: 'replace-flower', playerId: active };
    else if (la.canDrawReplacement) action = { type: 'draw-replacement', playerId: active };
    else if (la.canDraw) action = { type: 'draw', playerId: active };
    else if (la.selfDrawAnalysis) action = { type: 'declare-self-draw', playerId: active };
    else if (la.discardTileIds.length > 0) {
      let tileId = null;
      if (rnd() < 0.9) {
        try {
          const adv = rules.createMcrPlayerAdvice(view);
          if (adv.ok && adv.advice.discardCandidates.length > 0) {
            const top = adv.advice.discardCandidates.slice(0, 3);
            const pick = top[Math.floor(rnd() * top.length)];
            if (la.discardTileIds.includes(pick.tileId)) tileId = pick.tileId;
          }
        } catch {
          // 回退到随机出牌
        }
      }
      if (!tileId) tileId = la.discardTileIds[Math.floor(rnd() * la.discardTileIds.length)];
      action = { type: 'discard', playerId: active, tileId };
    } else if (la.canDiscardFlower) action = { type: 'discard-flower', playerId: active };
    else action = null;

    if (!action) return;
    const applied = rules.applyMcrRoundAction(state, action);
    if (!applied.ok) return;
    state = applied.state;
  }
}

function main() {
  runKnownRegression();

  const stats = {
    claimChecks: 0,
    belowMinimumClaims: 0,
    legalWinClaims: 0,
    selfDrawChecks: 0,
    belowMinimumSelfDraws: 0,
    legalSelfDraws: 0,
    mismatches: [],
    warnings: [],
    errors: [],
  };

  for (let seed = 1; seed <= SEEDS; seed++) auditSeed(seed, stats);

  console.log(
    `[audit] seeds=${SEEDS} claimChecks=${stats.claimChecks} belowMinClaims=${stats.belowMinimumClaims} legalWinClaims=${stats.legalWinClaims} ` +
      `selfDrawChecks=${stats.selfDrawChecks} belowMinSelfDraws=${stats.belowMinimumSelfDraws} legalSelfDraws=${stats.legalSelfDraws}`,
  );
  if (stats.warnings.length) {
    console.log(`[audit] warnings=${stats.warnings.length}（多为绝张/海底等事件番导致，可人工抽查）`);
    console.log(JSON.stringify(stats.warnings.slice(0, 5), null, 2));
  }
  if (stats.errors.length) {
    console.log(`[audit] errors=${stats.errors.length}`);
    console.log(JSON.stringify(stats.errors.slice(0, 5), null, 2));
  }
  if (stats.mismatches.length) {
    console.error(`[audit] FAIL: mismatches=${stats.mismatches.length}`);
    console.error(JSON.stringify(stats.mismatches.slice(0, 5), null, 2));
    process.exitCode = 1;
  } else {
    console.log('[audit] PASS: 未发现“达到 8 番但未给出胡选项”的不一致。');
  }
}

main();
