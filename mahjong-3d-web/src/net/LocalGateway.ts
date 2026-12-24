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
  RuleEventType,
  Wind,
} from './enums';
import { parseTileId } from '../rules/faces';
import { applyFanGate, RELAXED_MIN_FAN, STANDARD_MIN_FAN } from '../rules/ruleGate';
import { applyTingToView, canDeclareTing } from '../rules/ting';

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

  private readonly snapshotHandlers = new Set<(s: GameSnapshot) => void>();
  private readonly eventHandlers = new Set<(e: RuleEvent) => void>();
  private readonly connectionHandlers = new Set<(s: ConnectionState) => void>();

  constructor(options: LocalGatewayOptions = {}) {
    this.seed = options.seed ?? 20261222;
    this.viewerId = options.viewerId ?? HUMAN_ID;
    this.roundWind = options.roundWind ?? Wind.East;
    this.requireEightFan = options.requireEightFan ?? false;
    this.feltTheme = options.feltTheme ?? FeltTheme.Indigo;
    applyFanGate(this.requireEightFan);
    this.state = this.createInitialState(this.seed);
    this.syncDerived();
  }

  private createInitialState(seed: number): McrRoundState {
    return createMcrRound({
      playerIds: [...PLAYER_ORDER],
      seed,
      roundWind: this.roundWind,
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
    if (opts.roundWind) this.roundWind = opts.roundWind;
    if (opts.requireEightFan !== undefined) this.requireEightFan = opts.requireEightFan;
    if (opts.feltTheme) this.feltTheme = opts.feltTheme;
    applyFanGate(this.requireEightFan);
    this.state = this.createInitialState(this.seed);
    this.syncDerived();
    this.emitSnapshot();
  }

  /** 调试/快捷测试：直接载入构造好的规则状态（跳过随机对局） */
  loadMockState(state: McrRoundState): void {
    applyFanGate(this.requireEightFan);
    this.seed = state.initialSeed;
    this.roundWind = state.roundWind as Wind;
    this.state = state;
    this.syncDerived();
    this.emitSnapshot();
  }

  getSnapshot(): GameSnapshot | null {
    return this.snapshot;
  }

  /** 供本地机器人 / 自动流程读取某个玩家的合法操作（该玩家自己的安全视图）。 */
  getPlayerView(playerId: string): McrRoundPlayerView {
    const view = createMcrRoundPlayerView(this.state, playerId);
    return applyTingToView(view, [...this.tingPlayers]);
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

    this.state = result.state;
    for (const event of result.events) {
      this.lastEventSeq += 1;
      if (event.type === RuleEventType.TileDiscarded) {
        this.lastDiscard = { tileId: event.tileId, playerId: event.playerId };
      }
      this.emitEvent(event);
    }
    this.emitSnapshot();
    return { clientActionId: action.clientActionId, ok: true, eventSeq: this.lastEventSeq };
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
    const view = applyTingToView(createMcrRoundPlayerView(this.state, this.viewerId), declaredTing);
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
        minFan: this.requireEightFan ? STANDARD_MIN_FAN : RELAXED_MIN_FAN,
      },
      declaredTing,
      winningHand: this.buildWinningHand(),
    };
  }

  private buildWinningHand(): GameSnapshot['winningHand'] {
    const win = this.state.winResult;
    if (!win) return null;
    return {
      concealed: (this.state.hands[win.winnerId] ?? []).map((tile) => ({ ...tile })),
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
