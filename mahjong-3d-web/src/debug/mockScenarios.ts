import { createMcrTileSet } from 'miaoda-game-mcr-mahjong-analysis-core';
import type { McrPhysicalTile } from 'miaoda-game-mcr-mahjong-analysis-core';
import { createMcrRound } from 'miaoda-game-mcr-mahjong-rules';
import type {
  McrDeclaredPhysicalMeld,
  McrRoundAction,
  McrRoundState,
} from 'miaoda-game-mcr-mahjong-rules';

const PLAYER_IDS = ['p0', 'p1', 'p2', 'p3'] as const;
type Pid = (typeof PLAYER_IDS)[number];
const FLOWERS = new Set([
  'spring',
  'summer',
  'autumn',
  'winter',
  'plum',
  'orchid',
  'chrysanthemum',
  'bamboo',
]);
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
      kind: 'pung',
      exposure: 'melded',
      tiles,
      claimedTileId: tiles[0].id,
      fromPlayerId,
    });
  }

  addChow(pid: Pid, faces: [string, string, string], fromPlayerId: Pid): void {
    const sorted = [...faces].sort((a, b) => Number(a[0]) - Number(b[0]));
    const tiles = sorted.map((face) => this.take(face));
    this.melds[pid].push({
      kind: 'chow',
      exposure: 'melded',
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
    phase: McrRoundState['phase'];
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
    const template = createMcrRound({ playerIds: [...PLAYER_IDS], seed: 12345, roundWind: 'E' });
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
    if (lastDrawnTileId === null && opts.phase === 'discard') {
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
      drewThisTurn: opts.drewThisTurn ?? opts.phase === 'discard',
      turnSource: opts.phase === 'discard' ? 'wall' : null,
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
    phase: 'claim',
    activePlayerId: source,
    targets: { p0: 13, p1: 13, p2: 13, p3: 13 },
    claimWindow: {
      kind: 'discard',
      sourcePlayerId: source,
      tileId: discard.id,
      meldIndex: null,
      responses: {},
    },
    actionHistory: [{ type: 'discard', playerId: source, tileId: discard.id }],
  });
}

export type MockScenarioId =
  | 'chi'
  | 'pung'
  | 'exposed-kong'
  | 'concealed-kong'
  | 'added-kong'
  | 'robbed-kong'
  | 'ting'
  | 'discard-win'
  | 'self-draw'
  | 'below-eight'
  | 'draw-game'
  | 'flower';

export interface MockScenarioInfo {
  id: MockScenarioId;
  label: string;
  description: string;
  /** 画面需要停留观察时暂停机器人/自动动作 */
  pauseBots?: boolean;
}

export const MOCK_SCENARIOS: readonly MockScenarioInfo[] = [
  { id: 'chi', label: '吃', description: '下家（上家位）打出 3条，可吃 3 种顺子（验证去重与牌面）' },
  { id: 'pung', label: '碰', description: '他家打出 5筒，手牌两张 5筒可碰' },
  { id: 'exposed-kong', label: '明杠', description: '他家打出 5筒，手牌三张 5筒：同时出现碰 / 杠' },
  { id: 'concealed-kong', label: '暗杠', description: '轮到你出牌，手牌四张 5筒可暗杠' },
  { id: 'added-kong', label: '加杠', description: '已有明刻 5筒，手里第 4 张 5筒可加杠' },
  { id: 'robbed-kong', label: '抢杠胡', description: '他家加杠 3万，你的清一色可抢杠和' },
  { id: 'ting', label: '听牌提示', description: '你已听 1筒 / 3筒，查看听牌提示面板（已暂停自动动作）', pauseBots: true },
  { id: 'discard-win', label: '胡（点炮）', description: '他家打出 7万，你的清一色可点和' },
  { id: 'self-draw', label: '胡（自摸）', description: '轮到你出牌，清一色自摸和牌' },
  { id: 'below-eight', label: '不足8番形似胡', description: '牌型已成但只有 4 番：标准模式只给吃+解释；宽松模式可胡' },
  { id: 'draw-game', label: '流局', description: '牌墙摸完，直接展示流局结算' },
  { id: 'flower', label: '补花', description: '轮到你补花（已暂停自动动作，点「继续」执行）', pauseBots: true },
];

export function findMockScenario(id: string): MockScenarioInfo | undefined {
  return MOCK_SCENARIOS.find((s) => s.id === id);
}

export function buildMockScenario(id: MockScenarioId): McrRoundState {
  const b = new MockStateBuilder();
  switch (id) {
    case 'chi':
      return buildDiscardClaim(
        b,
        '3s',
        'p3',
        ['1s', '2s', '4s', '5s', '1m', '9m', 'E', 'S', 'W', 'N', 'C', 'F', 'P'],
      );
    case 'pung':
      return buildDiscardClaim(
        b,
        '5p',
        'p1',
        ['5p', '5p', '1m', '9m', '1s', '9s', 'E', 'S', 'W', 'N', 'C', 'F', 'P'],
      );
    case 'exposed-kong':
      return buildDiscardClaim(
        b,
        '5p',
        'p1',
        ['5p', '5p', '5p', '1m', '9m', '1s', '9s', 'E', 'S', 'W', 'N', 'C', 'F'],
      );
    case 'concealed-kong': {
      b.addFaces('p0', ['5p', '5p', '5p', '5p', '1m', '9m', '1s', '9s', 'E', 'S', 'W', 'N', 'C', 'F']);
      return b.build({
        phase: 'discard',
        activePlayerId: 'p0',
        targets: { p0: 14, p1: 13, p2: 13, p3: 13 },
      });
    }
    case 'added-kong': {
      b.addPung('p0', '5p', 'p1');
      b.addFaces('p0', ['5p', '1m', '9m', '1s', '9s', 'E', 'S', 'W', 'N', 'C', 'F']);
      return b.build({
        phase: 'discard',
        activePlayerId: 'p0',
        targets: { p0: 14, p1: 13, p2: 13, p3: 13 },
      });
    }
    case 'robbed-kong': {
      b.addPung('p0', '1m', 'p2');
      b.addPung('p0', '9m', 'p3');
      b.addFaces('p0', ['1m', '2m', '4m', '5m', '6m', '7m', '7m']);
      b.addPung('p1', '3m', 'p2');
      const fourth = b.addFaces('p1', ['3m'])[0];
      return b.build({
        phase: 'claim',
        activePlayerId: 'p1',
        targets: { p0: 13, p1: 14, p2: 13, p3: 13 },
        claimWindow: {
          kind: 'added-kong',
          sourcePlayerId: 'p1',
          tileId: fourth.id,
          meldIndex: 0,
          responses: {},
        },
      });
    }
    case 'ting': {
      b.addFaces('p0', ['1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', '1p', '1p', '3p', '3p']);
      return b.build({
        phase: 'draw',
        activePlayerId: 'p1',
        targets: { p0: 13, p1: 13, p2: 13, p3: 13 },
      });
    }
    case 'discard-win': {
      b.addPung('p0', '1m', 'p2');
      b.addPung('p0', '9m', 'p3');
      return buildDiscardClaim(b, '7m', 'p1', ['2m', '3m', '4m', '5m', '6m', '7m', '7m']);
    }
    case 'self-draw': {
      b.addPung('p0', '1m', 'p2');
      b.addPung('p0', '9m', 'p3');
      b.addFaces('p0', ['2m', '3m', '4m', '5m', '6m', '7m', '7m']);
      const winTile = b.addFaces('p0', ['7m'])[0];
      return b.build({
        phase: 'discard',
        activePlayerId: 'p0',
        targets: { p0: 14, p1: 13, p2: 13, p3: 13 },
        lastDrawnTileId: winTile.id,
      });
    }
    case 'below-eight': {
      b.addChow('p0', ['2s', '3s', '4s'], 'p2');
      b.addChow('p0', ['7m', '8m', '9m'], 'p3');
      b.addChow('p0', ['6s', '7s', '8s'], 'p1');
      return buildDiscardClaim(b, '3m', 'p3', ['1m', '2m', '8p', '8p']);
    }
    case 'draw-game': {
      return b.build({
        phase: 'finished',
        activePlayerId: 'p0',
        targets: { p0: 13, p1: 13, p2: 13, p3: 13 },
        drawResult: { reason: 'wall-exhausted' },
      });
    }
    case 'flower': {
      const flower = b.addFlowerToHand('p0', 'spring');
      b.addFaces('p0', ['1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', '1p', '2p', '3p', 'E']);
      return b.build({
        phase: 'flower',
        activePlayerId: 'p0',
        targets: { p0: 13, p1: 13, p2: 13, p3: 13 },
        pendingFlowerTileId: flower.id,
        drewThisTurn: true,
      });
    }
  }
}
