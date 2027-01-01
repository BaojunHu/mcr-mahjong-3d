import type { McrPhysicalTile } from 'miaoda-game-mcr-mahjong-analysis-core';
import {
  MCR_RULESET_ID,
  applyMcrRoundAction,
  createMcrRound,
  createMcrRoundPlayerView,
} from 'miaoda-game-mcr-mahjong-rules';
import type {
  McrRoundPlayerView,
  McrRoundRejection,
  McrRoundState,
  McrWinResult,
} from 'miaoda-game-mcr-mahjong-rules';
import {
  PROTOCOL_VERSION,
  RULES_VERSION,
  toMcrRoundAction,
} from './protocol';
import type {
  ActionResult,
  ClientAction,
  ConnectionState,
  GameGateway,
  GameSnapshot,
  RuleEvent,
} from './protocol';
import { HUMAN_ID, PLAYER_ORDER } from '../config';
import { createUuid } from './randomId';
import {
  AppMode,
  BotLevel,
  ClaimKind,
  ClientActionType,
  ConnectionStatus,
  ErrorCode,
  FeltTheme,
  RoundPhase,
  RuleEventType,
  Wind,
} from './enums';
import { FLOWER_KEYS, isFlowerFace, parseTileId } from '../rules/faces';
import { applyFanGate, RELAXED_MIN_FAN, STANDARD_MIN_FAN } from '../rules/ruleGate';
import { allWinResults, applyTingToView, canDeclareTing } from '../rules/ting';
import { calcDealerTransition, planHandStart } from '../rules/windRound';

export interface LocalGatewayOptions {
  seed?: number;
  viewerId?: string;
  roundWind?: Wind;
  requireEightFan?: boolean;
  feltTheme?: FeltTheme;
}

export interface NewRoundOptions {
  seed?: number;
  roundWind?: Wind;
  requireEightFan?: boolean;
  feltTheme?: FeltTheme;
  /** true 表示开启新盘（重置风位与起始圈风）；false/缺省表示延续当前盘的换庄换圈流程 */
  resetMatch?: boolean;
  /** 快捷测试：每局随机天胡/地胡立即结算 */
  quickWin?: boolean;
}

/**
 * 本地规则权威：封装 miaoda-game-mcr-mahjong-rules。
 * 这里的输出结构（GameSnapshot / ClientAction）就是未来接入服务端时前端要上送/消费的契约。
 */
export class LocalGateway implements GameGateway {
  readonly mode = AppMode.Local;

  private state: McrRoundState;
  private snapshot: GameSnapshot | null = null;
  private roundId = '';
  private roomId = 'local-room';
  private roundCounter = 0;
  private lastEventSeq = 0;
  private initialWallCount = 0;
  private lastDiscard: { tileId: string; playerId: string } | null = null;
  private seed: number;
  private viewerId: string;
  private roundWind: Wind;
  private requireEightFan: boolean;
  private feltTheme: FeltTheme;
  private tingPlayers = new Set<string>();
  private startingRoundWind: Wind;
  private windOrder: string[] = [...PLAYER_ORDER];
  private dealerId: string = PLAYER_ORDER[0];
  private pendingDealerId: string = PLAYER_ORDER[0];
  private pendingRoundWind: Wind;
  private matchEnded = false;
  private windSwap = false;
  private quickWin = false;
  /** 快捷测试：自家每次摸牌都摸到花牌并补花，直到拿齐八只花 */
  private mockFlowerGift = false;
  private pendingWindSwap = false;
  private testWinKind: 'heavenly' | 'earthly' | undefined;

  private readonly snapshotHandlers = new Set<(s: GameSnapshot) => void>();
  private readonly eventHandlers = new Set<(e: RuleEvent) => void>();
  private readonly connectionHandlers = new Set<(s: ConnectionState) => void>();

  constructor(options: LocalGatewayOptions = {}) {
    this.seed = options.seed ?? 20261222;
    this.viewerId = options.viewerId ?? HUMAN_ID;
    this.startingRoundWind = options.roundWind ?? Wind.East;
    this.roundWind = this.startingRoundWind;
    this.pendingRoundWind = this.roundWind;
    this.requireEightFan = options.requireEightFan ?? false;
    this.feltTheme = options.feltTheme ?? FeltTheme.Indigo;
    applyFanGate(this.requireEightFan);
    this.state = this.createInitialState(this.seed);
    this.syncDerived();
  }

  private createInitialState(seed: number, testWinnerId?: string): McrRoundState {
    return createMcrRound({
      playerIds: [...this.windOrder] as [string, string, string, string],
      seed,
      roundWind: this.roundWind,
      dealerId: this.dealerId,
      ...(testWinnerId ? { testWinnerId } : {}),
    });
  }

  private syncDerived(): void {
    this.roundCounter += 1;
    this.roundId = `round-${this.seed}-${this.roundCounter}`;
    this.lastEventSeq = 0;
    this.initialWallCount = this.state.wall.length;
    this.lastDiscard = null;
    this.tingPlayers.clear();
  }

  async init(): Promise<void> {
    this.emitConnection({ status: ConnectionStatus.Connected });
    this.emitSnapshot();
  }

  newRound(options?: number | NewRoundOptions): void {
    const opts: NewRoundOptions = typeof options === 'number' ? { seed: options } : options ?? {};
    this.seed = opts.seed ?? Math.floor(Math.random() * 0x7fffffff);
    if (opts.requireEightFan !== undefined) this.requireEightFan = opts.requireEightFan;
    if (opts.feltTheme) this.feltTheme = opts.feltTheme;
    applyFanGate(this.requireEightFan);
    if (opts.resetMatch) {
      if (opts.roundWind) this.startingRoundWind = opts.roundWind;
      this.windOrder = [...PLAYER_ORDER];
      this.dealerId = this.windOrder[0];
      this.roundWind = this.startingRoundWind;
      this.pendingDealerId = this.dealerId;
      this.pendingRoundWind = this.roundWind;
      this.matchEnded = false;
      this.windSwap = false;
      this.pendingWindSwap = false;
      this.quickWin = Boolean(opts.quickWin);
    } else if (this.pendingWindSwap) {
      // 已提前完成换风调座并经由弹窗确认，直接按新顺序开局
      this.pendingWindSwap = false;
      this.windSwap = true;
      this.pendingDealerId = this.dealerId;
      this.pendingRoundWind = this.roundWind;
    } else {
      const plan = planHandStart({
        matchEnded: this.matchEnded,
        windOrder: this.windOrder,
        pendingDealerId: this.pendingDealerId,
        pendingRoundWind: this.pendingRoundWind,
        startingRoundWind: this.startingRoundWind,
      });
      this.windOrder = plan.windOrder;
      this.dealerId = plan.dealerId;
      this.roundWind = plan.roundWind;
      this.pendingDealerId = plan.pendingDealerId;
      this.pendingRoundWind = plan.pendingRoundWind;
      this.matchEnded = plan.matchEnded;
      this.windSwap = plan.windSwap;
    }
    this.testWinKind = undefined;
    this.mockFlowerGift = false;
    let testWinnerId: string | undefined;
    if (this.quickWin) {
      if (Math.random() < 0.5) {
        testWinnerId = this.dealerId;
      } else {
        const others = this.windOrder.filter((id) => id !== this.dealerId);
        testWinnerId = others[Math.floor(Math.random() * others.length)] ?? this.dealerId;
      }
    }
    this.state = this.createInitialState(this.seed, testWinnerId);
    this.syncDerived();
    if (testWinnerId) {
      this.resolveQuickWin(testWinnerId);
    } else {
      this.emitSnapshot();
    }
  }

  /** 整盘结束后准备换风调座：随机重排风位并进入待确认状态，返回新顺序供弹窗展示。 */
  prepareWindSwap(): { windOrder: string[]; dealerId: string } | null {
    if (!this.matchEnded) return null;
    const plan = planHandStart({
      matchEnded: true,
      windOrder: this.windOrder,
      pendingDealerId: this.pendingDealerId,
      pendingRoundWind: this.pendingRoundWind,
      startingRoundWind: this.startingRoundWind,
    });
    this.windOrder = plan.windOrder;
    this.dealerId = plan.dealerId;
    this.roundWind = plan.roundWind;
    this.pendingDealerId = plan.pendingDealerId;
    this.pendingRoundWind = plan.pendingRoundWind;
    this.matchEnded = false;
    this.windSwap = true;
    this.pendingWindSwap = true;
    return { windOrder: [...plan.windOrder], dealerId: plan.dealerId };
  }

  /** 调试/快捷测试：直接载入构造好的规则状态（跳过随机对局） */
  loadMockState(state: McrRoundState, initialTingPlayers: readonly string[] = []): void {
    applyFanGate(this.requireEightFan);
    this.seed = state.initialSeed;
    this.startingRoundWind = state.roundWind as Wind;
    this.roundWind = this.startingRoundWind;
    this.windOrder = [...PLAYER_ORDER];
    this.dealerId = this.windOrder[0];
    this.pendingDealerId = this.dealerId;
    this.pendingRoundWind = this.roundWind;
    this.matchEnded = false;
    this.windSwap = false;
    this.pendingWindSwap = false;
    this.quickWin = false;
    this.mockFlowerGift = true;
    this.testWinKind = undefined;
    this.state = state;
    this.syncDerived();
    for (const playerId of initialTingPlayers) {
      if (this.state.playerOrder.includes(playerId)) this.tingPlayers.add(playerId);
    }
    this.emitSnapshot();
  }

  getSnapshot(): GameSnapshot | null {
    return this.snapshot;
  }

  /** 供本地机器人 / 自动流程读取某个玩家的合法操作（该玩家自己的安全视图）。 */
  getPlayerView(playerId: string): McrRoundPlayerView {
    const view = createMcrRoundPlayerView(this.state, playerId);
    const withTing = applyTingToView(view, [...this.tingPlayers]);
    // 快捷测试：自家拿齐八只花前其他家不能和牌，避免测试流程被提前结束
    if (
      this.mockFlowerGift &&
      playerId !== this.viewerId &&
      (this.state.flowers[this.viewerId]?.length ?? 0) < FLOWER_KEYS.length
    ) {
      return withoutWinOptions(withTing);
    }
    return withTing;
  }

  /** 调试/快捷测试：直接让指定玩家进入已宣言听牌状态 */
  debugDeclareTing(playerId: string): void {
    if (!this.state.playerOrder.includes(playerId)) return;
    this.tingPlayers.add(playerId);
    this.emitSnapshot();
  }

  getState(): McrRoundState {
    return this.state;
  }

  close(): void {
    this.emitConnection({ status: ConnectionStatus.Offline });
  }

  onSnapshot(cb: (snapshot: GameSnapshot) => void): () => void {
    this.snapshotHandlers.add(cb);
    return () => this.snapshotHandlers.delete(cb);
  }

  onEvent(cb: (event: RuleEvent) => void): () => void {
    this.eventHandlers.add(cb);
    return () => this.eventHandlers.delete(cb);
  }

  onConnection(cb: (state: ConnectionState) => void): () => void {
    this.connectionHandlers.add(cb);
    return () => this.connectionHandlers.delete(cb);
  }

  private emitConnection(state: ConnectionState): void {
    this.connectionHandlers.forEach((cb) => cb(state));
  }

  async submit(action: ClientAction): Promise<ActionResult> {
    // 确保规则库阈值与当前房间设置一致（新建房间后、或跨页面调试后）
    applyFanGate(this.requireEightFan);
    if (action.roundId !== this.roundId) {
      return {
        clientActionId: action.clientActionId,
        ok: false,
        error: { code: ErrorCode.StaleRound, message: '操作所属牌局已过期' },
      };
    }
    const actingTing = this.tingPlayers.has(action.playerId);
    const invalid = (message: string): ActionResult => ({
      clientActionId: action.clientActionId,
      ok: false,
      error: { code: ErrorCode.LocalInvalidAction, message },
    });
    if (action.type === ClientActionType.DeclareTing) {
      if (actingTing) return invalid('已宣言听牌');
      // 已选择吃/碰/杠/胡时不能宣言听牌，避免副露生效后已听牌却无刚摸的牌可出
      if (this.state.claimWindow?.responses[action.playerId]) return invalid('已响应本次出牌，不能宣言听牌');
      if (!canDeclareTing(this.state, action.playerId)) return invalid('当前不能宣言听牌');
      this.tingPlayers.add(action.playerId);
      this.emitSnapshot();
      return { clientActionId: action.clientActionId, ok: true, eventSeq: this.lastEventSeq };
    }
    if (actingTing) {
      if (
        action.type === ClientActionType.DeclareConcealedKong ||
        action.type === ClientActionType.DeclareAddedKong
      ) {
        return invalid('已听牌，不能吃碰杠');
      }
      if (action.type === ClientActionType.ClaimDiscard && action.option?.kind !== ClaimKind.Win) {
        return invalid('已听牌，只能和牌');
      }
      if (
        action.type === ClientActionType.Discard &&
        action.tileId !== this.state.lastDrawnTileId
      ) {
        return invalid('已听牌，只能打出刚摸的牌');
      }
    }
    // 快捷测试：自家摸牌前把牌墙里的花牌换到队首，摸到花补牌时会从队尾摸回被换下的牌，
    // 保证自家每次摸牌都补到一只花，直到拿齐八只花
    if (
      this.mockFlowerGift &&
      action.type === ClientActionType.Draw &&
      action.playerId === this.viewerId &&
      this.state.activePlayerId === action.playerId &&
      this.state.phase === RoundPhase.Draw &&
      !this.state.drewThisTurn
    ) {
      this.giftFlowerBeforeDraw();
    }
    let result: { ok: true; state: McrRoundState; events: readonly RuleEvent[] } | { ok: false; rejection: McrRoundRejection };
    try {
      result = applyMcrRoundAction(this.state, toMcrRoundAction(action));
    } catch (err) {
      return {
        clientActionId: action.clientActionId,
        ok: false,
        error: { code: ErrorCode.LocalInvalidAction, message: err instanceof Error ? err.message : String(err) },
      };
    }
    if (!result.ok) {
      return {
        clientActionId: action.clientActionId,
        ok: false,
        error: { code: ErrorCode.LocalInvalidAction, message: result.rejection.message },
      };
    }

    const previousPhase = this.state.phase;
    this.commitEngineResult(result);
    if (this.state.phase === RoundPhase.Finished && previousPhase !== RoundPhase.Finished) {
      this.updateDealerTransition();
    }
    this.emitSnapshot();
    return { clientActionId: action.clientActionId, ok: true, eventSeq: this.lastEventSeq };
  }

  /** 快捷测试：把牌墙中的一只花牌换到队首，被换下的队首牌放到队尾供随后的补花补回 */
  private giftFlowerBeforeDraw(): void {
    const wall = [...this.state.wall];
    const flowerIndex = wall.findIndex((tile) => isFlowerFace(tile.face));
    if (flowerIndex <= 0) return;
    const [flower] = wall.splice(flowerIndex, 1);
    const [first] = wall.splice(0, 1);
    if (!flower || !first) return;
    wall.unshift(flower);
    wall.push(first);
    this.state = { ...this.state, wall };
  }

  private commitEngineResult(result: { state: McrRoundState; events: readonly RuleEvent[] }): void {
    this.state = result.state;
    for (const event of result.events) {
      this.lastEventSeq += 1;
      if (event.type === RuleEventType.TileDiscarded) {
        this.lastDiscard = { tileId: event.tileId, playerId: event.playerId };
      }
      this.emitEvent(event);
    }
  }

  /** 每局结束后记录下一局的换庄/换圈/整盘结束结果。 */
  private updateDealerTransition(): void {
    const wins = allWinResults(this.state);
    const winnerId =
      wins.length === 0
        ? null
        : wins.some((win) => win.winnerId === this.dealerId)
          ? this.dealerId
          : wins[0]!.winnerId;
    const next = calcDealerTransition({
      windOrder: this.windOrder,
      dealerId: this.dealerId,
      roundWind: this.roundWind,
      startingRoundWind: this.startingRoundWind,
      winnerId,
    });
    this.pendingDealerId = next.pendingDealerId;
    this.pendingRoundWind = next.pendingRoundWind;
    this.matchEnded = next.matchEnded;
  }

  /** 快捷测试：随机天胡/地胡立即走真实规则动作完成本局。 */
  private resolveQuickWin(winnerId: string): void {
    this.testWinKind = winnerId === this.dealerId ? 'heavenly' : 'earthly';
    const step = (input: Omit<ClientAction, 'clientActionId' | 'roundId' | 'baseEventSeq'>): boolean => {
      const action: ClientAction = {
        ...input,
        clientActionId: createUuid(),
        roundId: this.roundId,
        baseEventSeq: this.lastEventSeq,
      };
      const result = applyMcrRoundAction(this.state, toMcrRoundAction(action));
      if (!result.ok) return false;
      this.commitEngineResult(result);
      return true;
    };
    let ok = false;
    if (winnerId === this.dealerId) {
      ok = step({ type: ClientActionType.DeclareSelfDraw, playerId: winnerId });
    } else {
      const dealerHand = this.state.hands[this.dealerId] ?? [];
      const discardTile = dealerHand.find((tile) => tile.face === '1m');
      if (discardTile && step({ type: ClientActionType.Discard, playerId: this.dealerId, tileId: discardTile.id })) {
        const winnerView = createMcrRoundPlayerView(this.state, winnerId);
        const winOption = winnerView.legalActions.claimOptions.find((option) => option.kind === ClaimKind.Win);
        if (winOption) {
          for (const id of this.windOrder) {
            if (id === this.dealerId || id === winnerId) continue;
            step({ type: ClientActionType.PassClaim, playerId: id });
          }
          ok = step({ type: ClientActionType.ClaimDiscard, playerId: winnerId, option: winOption });
        }
      }
    }
    if (ok && this.state.phase === RoundPhase.Finished) this.updateDealerTransition();
    this.emitSnapshot();
  }

  private emitSnapshot(): void {
    this.snapshot = this.buildSnapshot();
    this.snapshotHandlers.forEach((cb) => cb(this.snapshot!));
  }

  private emitEvent(event: RuleEvent): void {
    this.eventHandlers.forEach((cb) => cb(event));
  }

  private buildSnapshot(): GameSnapshot {
    const declaredTing = [...this.tingPlayers];
    const finished = Boolean(this.state.winResult || this.state.drawResult);
    const baseView = applyTingToView(createMcrRoundPlayerView(this.state, this.viewerId), declaredTing);
    // 本局结束后公开所有副露（含暗杠牌面），供前端终局翻开全部手牌
    const view = finished ? { ...baseView, melds: this.buildRevealedMelds() } : baseView;
    const winResults = allWinResults(this.state);
    const winningHands = winResults
      .map((win) => this.buildWinningHand(win))
      .filter((hand): hand is NonNullable<GameSnapshot['winningHand']> => Boolean(hand));
    return {
      roomId: this.roomId,
      roundId: this.roundId,
      rulesetId: view.rulesetId || MCR_RULESET_ID,
      rulesVersion: RULES_VERSION,
      lastEventSeq: this.lastEventSeq,
      serverTime: Date.now(),
      viewerId: this.viewerId,
      view,
      discardsByPlayer: this.deriveDiscards(),
      flowersByPlayer: this.deriveFlowers(),
      initialWallCount: this.initialWallCount,
      lastDiscard: this.lastDiscard,
      roomSettings: {
        requireEightFan: this.requireEightFan,
        roundWind: this.roundWind,
        botLevel: BotLevel.Easy,
        feltTheme: this.feltTheme,
        soundEnabled: false,
        minFan: this.requireEightFan ? STANDARD_MIN_FAN : RELAXED_MIN_FAN,
      },
      declaredTing,
      winningHand: winningHands[0] ?? null,
      ...(winningHands.length > 1 ? { winningHands } : {}),
      ...(finished
        ? {
            remainingWall: this.state.wall.map((tile) => ({ ...tile })),
            revealedHands: this.buildRevealedHands(),
          }
        : {}),
      windSwap: this.windSwap,
      matchEnded: this.matchEnded,
      ...(this.testWinKind ? { testWinKind: this.testWinKind } : {}),
    };
  }

  private buildRevealedHands(): Record<string, McrPhysicalTile[]> {
    const hands: Record<string, McrPhysicalTile[]> = {};
    for (const playerId of this.state.playerOrder) {
      hands[playerId] = (this.state.hands[playerId] ?? []).map((tile) => ({ ...tile }));
    }
    return hands;
  }

  private buildRevealedMelds(): McrRoundPlayerView['melds'] {
    return Object.fromEntries(
      this.state.playerOrder.map((id) => [
        id,
        (this.state.melds[id] ?? []).map((meld) => ({
          kind: meld.kind,
          exposure: meld.exposure,
          tiles: meld.tiles.map((tile) => ({ ...tile })),
          claimedTileId: meld.claimedTileId,
          fromPlayerId: meld.fromPlayerId,
        })),
      ]),
    );
  }

  private buildWinningHand(win: McrWinResult | null = this.state.winResult): GameSnapshot['winningHand'] {
    if (!win) return null;
    const concealed = (this.state.hands[win.winnerId] ?? []).map((tile) => ({ ...tile }));
    // 一炮多响时实体和牌张只归属最近的一家，其余赢家把和牌张补进暗手用于展示
    if (!concealed.some((tile) => tile.id === win.winningTile.id)) {
      concealed.push({ ...win.winningTile });
    }
    return {
      concealed,
      winningTileId: win.winningTile.id,
      melds: (this.state.melds[win.winnerId] ?? []).map((meld) => ({
        kind: meld.kind,
        tiles: meld.tiles.map((tile) => ({ ...tile })),
      })),
      flowers: (this.state.flowers[win.winnerId] ?? []).map((tile) => ({ ...tile })),
    };
  }

  private deriveFlowers(): Record<string, McrPhysicalTile[]> {
    const byPlayer: Record<string, McrPhysicalTile[]> = {};
    for (const playerId of this.state.playerOrder) {
      byPlayer[playerId] = [...(this.state.flowers[playerId] ?? [])];
    }
    return byPlayer;
  }

  private deriveDiscards(): Record<string, McrPhysicalTile[]> {
    const melded = new Set<string>();
    const melds = this.state.melds as unknown as Record<
      string,
      readonly { tiles?: readonly McrPhysicalTile[] }[]
    >;
    for (const list of Object.values(melds)) {
      for (const meld of list) {
        for (const tile of meld.tiles ?? []) melded.add(tile.id);
      }
    }

    const byPlayer: Record<string, McrPhysicalTile[]> = {};
    for (const playerId of this.state.playerOrder) byPlayer[playerId] = [];

    for (const action of this.state.actionHistory) {
      if (action.type !== ClientActionType.Discard) continue;
      if (melded.has(action.tileId)) continue;
      const list = byPlayer[action.playerId] ?? (byPlayer[action.playerId] = []);
      list.push(parseTileId(action.tileId));
    }
    return byPlayer;
  }
}

/** 去掉视图中的和牌选项（自摸、点炮、抢杠），让快捷测试中的其他家暂不和牌 */
function withoutWinOptions(view: McrRoundPlayerView): McrRoundPlayerView {
  const la = view.legalActions;
  const hasWinClaim = la.claimOptions.some((option) => option.kind === ClaimKind.Win);
  if (!la.selfDrawAnalysis && !hasWinClaim) return view;
  return {
    ...view,
    legalActions: {
      ...la,
      selfDrawAnalysis: null,
      claimOptions: la.claimOptions.filter((option) => option.kind !== ClaimKind.Win),
    },
  };
}

export function makeClientAction(
  input: Omit<ClientAction, 'clientActionId' | 'roundId' | 'baseEventSeq'>,
  snapshot: GameSnapshot,
): ClientAction {
  return {
    ...input,
    clientActionId: createUuid(),
    roundId: snapshot.roundId,
    baseEventSeq: snapshot.lastEventSeq,
  };
}

export const LOCAL_PROTOCOL_INFO = {
  protocolVersion: PROTOCOL_VERSION,
  ruleset: MCR_RULESET_ID,
  rulesVersion: RULES_VERSION,
} as const;
