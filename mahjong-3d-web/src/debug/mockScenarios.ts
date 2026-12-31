import { createMcrTileSet } from 'miaoda-game-mcr-mahjong-analysis-core';
import type { McrPhysicalTile } from 'miaoda-game-mcr-mahjong-analysis-core';
import { createMcrRound } from 'miaoda-game-mcr-mahjong-rules';
import type {
  McrDeclaredPhysicalMeld,
  McrRoundAction,
  McrRoundState,
} from 'miaoda-game-mcr-mahjong-rules';
import {
  ClaimWindowKind,
  ClientActionType,
  FlowerFace,
  MeldExposure,
  MeldKind,
  RoundPhase,
  Wind,
} from '../net/enums';

const PLAYER_IDS = ['p0', 'p1', 'p2', 'p3'] as const;
type Pid = (typeof PLAYER_IDS)[number];
const FLOWERS = new Set<string>(Object.values(FlowerFace));
const isStructure = (face: string): boolean => !FLOWERS.has(face);

class MockStateBuilder {
  private readonly pool: McrPhysicalTile[] = [...createMcrTileSet()];
  private readonly hands: Record<Pid, McrPhysicalTile[]> = { p0: [], p1: [], p2: [], p3: [] };
  private readonly melds: Record<Pid, McrDeclaredPhysicalMeld[]> = { p0: [], p1: [], p2: [], p3: [] };
  private readonly discardPile: McrPhysicalTile[] = [];

  take(face: string): McrPhysicalTile {
    const idx = this.pool.findIndex((t) => t.face === face);
    if (idx < 0) throw new Error(`mock: no tile left for ${face}`);
    return this.pool.splice(idx, 1)[0];
  }

  private takeStructure(): McrPhysicalTile {
    const idx = this.pool.findIndex((t) => isStructure(t.face));
    if (idx < 0) throw new Error('mock: no structure tile left');
    return this.pool.splice(idx, 1)[0];
  }

  addFaces(pid: Pid, faces: string[]): McrPhysicalTile[] {
    return faces.map((face) => {
      const tile = this.take(face);
      this.hands[pid].push(tile);
      return tile;
    });
  }

  addPung(pid: Pid, face: string, fromPlayerId: Pid): void {
    const tiles = [this.take(face), this.take(face), this.take(face)];
    this.melds[pid].push({
      kind: MeldKind.Pung,
      exposure: MeldExposure.Melded,
      tiles,
      claimedTileId: tiles[0].id,
      fromPlayerId,
    });
  }

  addChow(pid: Pid, faces: [string, string, string], fromPlayerId: Pid): void {
    const sorted = [...faces].sort((a, b) => Number(a[0]) - Number(b[0]));
    const tiles = sorted.map((face) => this.take(face));
    this.melds[pid].push({
      kind: MeldKind.Chow,
      exposure: MeldExposure.Melded,
      tiles: [tiles[0], tiles[1], tiles[2]],
      claimedTileId: tiles[1].id,
      fromPlayerId,
    });
  }

  addDiscard(face: string): McrPhysicalTile {
    const tile = this.take(face);
    this.discardPile.push(tile);
    return tile;
  }

  addFlowerToHand(pid: Pid, face: string): McrPhysicalTile {
    const tile = this.take(face);
    this.hands[pid].push(tile);
    return tile;
  }

  private fillHands(targets: Record<Pid, number>): void {
    for (const pid of PLAYER_IDS) {
      const have =
        this.hands[pid].filter((t) => isStructure(t.face)).length + this.melds[pid].length * 3;
      const need = targets[pid] - have;
      for (let i = 0; i < need; i++) this.hands[pid].push(this.takeStructure());
    }
  }

  build(opts: {
    phase: RoundPhase;
    activePlayerId?: Pid;
    targets: Record<Pid, number>;
    claimWindow?: McrRoundState['claimWindow'];
    lastDrawnTileId?: string | null;
    pendingFlowerTileId?: string | null;
    drawResult?: McrRoundState['drawResult'];
    actionHistory?: McrRoundAction[];
    drewThisTurn?: boolean;
  }): McrRoundState {
    this.fillHands(opts.targets);
    const template = createMcrRound({ playerIds: [...PLAYER_IDS], seed: 12345, roundWind: Wind.East });
    const flowers: Record<Pid, McrPhysicalTile[]> = { p0: [], p1: [], p2: [], p3: [] };
    // 余下的花牌均匀放到 p1/p2/p3，避免单个座位堆成一条长列，同时不影响 p0 的算番
    const leftoverFlowers = this.pool.filter((t) => !isStructure(t.face));
    leftoverFlowers.forEach((tile, index) => {
      const receiver = (['p1', 'p2', 'p3'] as const)[index % 3];
      flowers[receiver].push(tile);
    });
    const remainingStructure = this.pool.filter((t) => isStructure(t.face));
    const emptyWall = Boolean(opts.drawResult);
    if (emptyWall) this.discardPile.push(...remainingStructure);

    const activePlayerId = opts.activePlayerId ?? 'p0';
    let lastDrawnTileId = opts.lastDrawnTileId ?? null;
    if (lastDrawnTileId === null && opts.phase === RoundPhase.Discard) {
      const firstStructure = this.hands[activePlayerId].find((t) => isStructure(t.face));
      lastDrawnTileId = firstStructure?.id ?? null;
    }

    return {
      ...template,
      hands: this.hands,
      melds: this.melds,
      flowers,
      discardPile: this.discardPile,
      wall: emptyWall ? [] : remainingStructure,
      phase: opts.phase,
      activePlayerId,
      lastDrawnTileId,
      drewThisTurn: opts.drewThisTurn ?? opts.phase === RoundPhase.Discard,
      turnSource: opts.phase === RoundPhase.Discard ? 'wall' : null,
      pendingFlowerTileId: opts.pendingFlowerTileId ?? null,
      claimWindow: opts.claimWindow ?? null,
      winResult: null,
      drawResult: opts.drawResult ?? null,
      actionHistory: opts.actionHistory ?? [],
    };
  }
}

function buildDiscardClaim(
  b: MockStateBuilder,
  discardFace: string,
  source: Pid,
  p0Hand: string[],
): McrRoundState {
  const discard = b.addDiscard(discardFace);
  b.addFaces('p0', p0Hand);
  return b.build({
    phase: RoundPhase.Claim,
    activePlayerId: source,
    targets: { p0: 13, p1: 13, p2: 13, p3: 13 },
    claimWindow: {
      kind: ClaimWindowKind.Discard,
      sourcePlayerId: source,
      tileId: discard.id,
      meldIndex: null,
      responses: {},
    },
    actionHistory: [{ type: ClientActionType.Discard, playerId: source, tileId: discard.id }],
  });
}

export enum MockScenarioId {
  QuickWind = 'quick-wind',
  ChiSingle = 'chi-single',
  Chi = 'chi',
  Pung = 'pung',
  ExposedKong = 'exposed-kong',
  ConcealedKong = 'concealed-kong',
  AddedKong = 'added-kong',
  RobbedKong = 'robbed-kong',
  Ting = 'ting',
  DeclareTing = 'declare-ting',
  OtherTing = 'other-ting',
  DiscardWin = 'discard-win',
  MultiWin = 'multi-win',
  MultiWinTriple = 'multi-win-triple',
  SelfDraw = 'self-draw',
  BelowEight = 'below-eight',
  DrawGame = 'draw-game',
  Flower = 'flower',
}

export interface MockScenarioInfo {
  id: MockScenarioId;
  label: string;
  description: string;
  /** 画面需要停留观察时暂停机器人/自动动作 */
  pauseBots?: boolean;
  /** 载入后模拟该玩家宣言听牌，用于验证其他家听字弹出动画 */
  declareTingPlayer?: string;
}

export const MOCK_SCENARIOS: readonly MockScenarioInfo[] = [
  {
    id: MockScenarioId.QuickWind,
    label: '快速换风 / 换圈',
    description: '每局随机天胡/地胡立即结算；结算点「确认」关闭弹窗，再点下方「开始」快速推进换庄、换圈，满四圈后随机换风调座（需本地模式）',
  },
  {
    id: MockScenarioId.ChiSingle,
    label: '吃 · 只有一种吃法',
    description: '他家打出 3条，手牌只有 1条2条：仅 123条 一种吃法；悬浮吃字可预览浮牌',
  },
  {
    id: MockScenarioId.Chi,
    label: '吃 · 多种吃法',
    description: '他家打出 3条，共有 3 种吃法：点「吃」展开选择，可取消或指定吃法',
  },
  { id: MockScenarioId.Pung, label: '碰', description: '他家打出 5筒，手牌两张 5筒可碰' },
  { id: MockScenarioId.ExposedKong, label: '明杠', description: '他家打出 5筒，手牌三张 5筒：同时出现碰 / 杠' },
  { id: MockScenarioId.ConcealedKong, label: '暗杠', description: '轮到你出牌，手牌四张 5筒可暗杠' },
  { id: MockScenarioId.AddedKong, label: '加杠', description: '已有明刻 5筒，手里第 4 张 5筒可加杠' },
  { id: MockScenarioId.RobbedKong, label: '抢杠胡', description: '他家加杠 3万，你的清一色可抢杠和' },
  { id: MockScenarioId.Ting, label: '听牌提示', description: '你已听 1筒 / 3筒，悬浮右侧电灯泡查看听牌提示（已暂停自动动作）', pauseBots: true },
  { id: MockScenarioId.DeclareTing, label: '听牌（点听）', description: '已打完牌且手牌听牌：点右侧「听」宣言听牌 +1 番（已暂停自动动作）', pauseBots: true },
  {
    id: MockScenarioId.OtherTing,
    label: '其他家听牌',
    description: '对家宣言听牌，观察对家方向弹出的「听」字动画（已暂停自动动作）',
    pauseBots: true,
    declareTingPlayer: 'p2',
  },
  { id: MockScenarioId.DiscardWin, label: '胡（点炮）', description: '他家打出 7万，你的清一色可点和' },
  {
    id: MockScenarioId.MultiWin,
    label: '一炮多响',
    description: '上家打出 7万，你和对家同时可点和：点「胡」后两家一起和牌',
  },
  {
    id: MockScenarioId.MultiWinTriple,
    label: '一炮多响 · 三家胡',
    description: '上家打出 7万，你、下家、对家三家同时可点和：点「胡」后三家一起和牌',
  },
  { id: MockScenarioId.SelfDraw, label: '胡（自摸）', description: '轮到你出牌，清一色自摸和牌' },
  { id: MockScenarioId.BelowEight, label: '不足8番形似胡', description: '牌型已成但只有 4 番：开启「8 番起胡」时只给吃+解释；默认关闭时可胡并只按 4 番结算' },
  { id: MockScenarioId.DrawGame, label: '流局', description: '牌墙摸完，直接展示流局结算' },
  { id: MockScenarioId.Flower, label: '补花', description: '轮到你补花（已暂停自动动作，点「继续」执行）', pauseBots: true },
];

const MOCK_SCENARIO_BY_ID = new Map<string, MockScenarioInfo>(
  MOCK_SCENARIOS.map((scenario) => [scenario.id, scenario]),
);

export function findMockScenario(id: string): MockScenarioInfo | undefined {
  return MOCK_SCENARIO_BY_ID.get(id);
}

export function buildMockScenario(id: MockScenarioId): McrRoundState {
  const b = new MockStateBuilder();
  switch (id) {
    case MockScenarioId.QuickWind:
    case MockScenarioId.ChiSingle:
      return buildDiscardClaim(
        b,
        '3s',
        'p3',
        ['1s', '2s', '1m', '4m', '7m', '2p', '5p', '8p', 'E', 'S', 'W', 'N', 'C'],
      );
    case MockScenarioId.Chi:
      return buildDiscardClaim(
        b,
        '3s',
        'p3',
        ['1s', '2s', '4s', '5s', '1m', '9m', 'E', 'S', 'W', 'N', 'C', 'F', 'P'],
      );
    case MockScenarioId.OtherTing: {
      b.addFaces('p0', ['1m', '4m', '7m', '2p', '5p', '8p', '1s', '4s', '7s', 'E', 'S', 'W', 'N']);
      return b.build({
        phase: RoundPhase.Draw,
        activePlayerId: 'p1',
        targets: { p0: 13, p1: 13, p2: 13, p3: 13 },
      });
    }
    case MockScenarioId.Pung:
      return buildDiscardClaim(
        b,
        '5p',
        'p1',
        ['5p', '5p', '1m', '9m', '1s', '9s', 'E', 'S', 'W', 'N', 'C', 'F', 'P'],
      );
    case MockScenarioId.ExposedKong:
      return buildDiscardClaim(
        b,
        '5p',
        'p1',
        ['5p', '5p', '5p', '1m', '9m', '1s', '9s', 'E', 'S', 'W', 'N', 'C', 'F'],
      );
    case MockScenarioId.ConcealedKong: {
      b.addFaces('p0', ['5p', '5p', '5p', '5p', '1m', '9m', '1s', '9s', 'E', 'S', 'W', 'N', 'C', 'F']);
      return b.build({
        phase: RoundPhase.Discard,
        activePlayerId: 'p0',
        targets: { p0: 14, p1: 13, p2: 13, p3: 13 },
      });
    }
    case MockScenarioId.AddedKong: {
      b.addPung('p0', '5p', 'p1');
      b.addFaces('p0', ['5p', '1m', '9m', '1s', '9s', 'E', 'S', 'W', 'N', 'C', 'F']);
      return b.build({
        phase: RoundPhase.Discard,
        activePlayerId: 'p0',
        targets: { p0: 14, p1: 13, p2: 13, p3: 13 },
      });
    }
    case MockScenarioId.RobbedKong: {
      b.addPung('p0', '1m', 'p2');
      b.addPung('p0', '9m', 'p3');
      b.addFaces('p0', ['1m', '2m', '4m', '5m', '6m', '7m', '7m']);
      b.addPung('p1', '3m', 'p2');
      const fourth = b.addFaces('p1', ['3m'])[0];
      return b.build({
        phase: RoundPhase.Claim,
        activePlayerId: 'p1',
        targets: { p0: 13, p1: 14, p2: 13, p3: 13 },
        claimWindow: {
          kind: ClaimWindowKind.AddedKong,
          sourcePlayerId: 'p1',
          tileId: fourth.id,
          meldIndex: 0,
          responses: {},
        },
      });
    }
    case MockScenarioId.Ting: {
      b.addFaces('p0', ['1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', '1p', '1p', '3p', '3p']);
      return b.build({
        phase: RoundPhase.Draw,
        activePlayerId: 'p1',
        targets: { p0: 13, p1: 13, p2: 13, p3: 13 },
      });
    }
    case MockScenarioId.DeclareTing: {
      b.addFaces('p0', ['1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', '1p', '1p', '3p', '3p']);
      return b.build({
        phase: RoundPhase.Draw,
        activePlayerId: 'p1',
        targets: { p0: 13, p1: 13, p2: 13, p3: 13 },
      });
    }
    case MockScenarioId.DiscardWin: {
      b.addPung('p0', '1m', 'p2');
      b.addPung('p0', '9m', 'p3');
      return buildDiscardClaim(b, '7m', 'p1', ['2m', '3m', '4m', '5m', '6m', '7m', '7m']);
    }
    case MockScenarioId.MultiWin: {
      // p0 与 p2 同时听 7m 清一色：上家 p3 打出 7m 触发一炮多响
      b.addPung('p0', '8m', 'p2');
      b.addPung('p0', '9m', 'p3');
      b.addPung('p2', '1m', 'p0');
      b.addPung('p2', '2m', 'p3');
      const discard = b.addDiscard('7m');
      b.addFaces('p0', ['1m', '2m', '3m', '4m', '5m', '6m', '7m']);
      b.addFaces('p2', ['3m', '4m', '5m', '6m', '7m', '7m', '8m']);
      return b.build({
        phase: RoundPhase.Claim,
        activePlayerId: 'p3',
        targets: { p0: 13, p1: 13, p2: 13, p3: 13 },
        claimWindow: {
          kind: ClaimWindowKind.Discard,
          sourcePlayerId: 'p3',
          tileId: discard.id,
          meldIndex: null,
          responses: {},
        },
        actionHistory: [{ type: ClientActionType.Discard, playerId: 'p3', tileId: discard.id }],
      });
    }
    case MockScenarioId.MultiWinTriple: {
      // p0 / p1 / p2 三家同时听 7m（混一色 + 碰碰胡）：上家 p3 打出 7m 触发三家一炮多响
      b.addPung('p0', '1m', 'p2');
      b.addPung('p0', '9m', 'p3');
      b.addFaces('p0', ['E', 'E', 'E', 'S', 'S', 'S', '7m']);
      b.addPung('p1', '1p', 'p0');
      b.addPung('p1', '9p', 'p3');
      b.addFaces('p1', ['W', 'W', 'W', 'N', 'N', 'N', '7m']);
      b.addPung('p2', '1s', 'p0');
      b.addPung('p2', '9s', 'p1');
      b.addFaces('p2', ['C', 'C', 'C', 'F', 'F', 'F', '7m']);
      const discard = b.addDiscard('7m');
      return b.build({
        phase: RoundPhase.Claim,
        activePlayerId: 'p3',
        targets: { p0: 13, p1: 13, p2: 13, p3: 13 },
        claimWindow: {
          kind: ClaimWindowKind.Discard,
          sourcePlayerId: 'p3',
          tileId: discard.id,
          meldIndex: null,
          responses: {},
        },
        actionHistory: [{ type: ClientActionType.Discard, playerId: 'p3', tileId: discard.id }],
      });
    }
    case MockScenarioId.SelfDraw: {
      b.addPung('p0', '1m', 'p2');
      b.addPung('p0', '9m', 'p3');
      b.addFaces('p0', ['2m', '3m', '4m', '5m', '6m', '7m', '7m']);
      const winTile = b.addFaces('p0', ['7m'])[0];
      return b.build({
        phase: RoundPhase.Discard,
        activePlayerId: 'p0',
        targets: { p0: 14, p1: 13, p2: 13, p3: 13 },
        lastDrawnTileId: winTile.id,
      });
    }
    case MockScenarioId.BelowEight: {
      b.addChow('p0', ['2s', '3s', '4s'], 'p2');
      b.addChow('p0', ['7m', '8m', '9m'], 'p3');
      b.addChow('p0', ['6s', '7s', '8s'], 'p1');
      return buildDiscardClaim(b, '3m', 'p3', ['1m', '2m', '8p', '8p']);
    }
    case MockScenarioId.DrawGame: {
      return b.build({
        phase: RoundPhase.Finished,
        activePlayerId: 'p0',
        targets: { p0: 13, p1: 13, p2: 13, p3: 13 },
        drawResult: { reason: 'wall-exhausted' },
      });
    }
    case MockScenarioId.Flower: {
      const flower = b.addFlowerToHand('p0', 'spring');
      b.addFaces('p0', ['1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', '1p', '2p', '3p', 'E']);
      return b.build({
        phase: RoundPhase.Flower,
        activePlayerId: 'p0',
        targets: { p0: 13, p1: 13, p2: 13, p3: 13 },
        pendingFlowerTileId: flower.id,
        drewThisTurn: true,
      });
    }
  }
}
