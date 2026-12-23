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
import { parseTileId } from '../rules/faces';
import { applyFanGate, RELAXED_MIN_FAN, STANDARD_MIN_FAN } from '../rules/ruleGate';

export interface LocalGatewayOptions {
  seed?: number;
  viewerId?: string;
  roundWind?: 'E' | 'S' | 'W' | 'N';
  allowBelowMinFan?: boolean;
}

export interface NewRoundOptions {
  seed?: number;
  roundWind?: 'E' | 'S' | 'W' | 'N';
  allowBelowMinFan?: boolean;
}

/**
 * 本地规则权威：封装 miaoda-game-mcr-mahjong-rules。
 * 这里的输出结构（GameSnapshot / ClientAction）就是未来接入服务端时前端要上送/消费的契约。
 */
export class LocalGateway implements GameGateway {
  readonly mode = 'local' as const;

  private state: McrRoundState;
  private snapshot: GameSnapshot | null = null;
  private roundId = '';
  private roomId = 'local-room';
  private roundCounter = 0;
  private lastEventSeq = 0;
  private initialWallCount = 0;
  private lastDiscard: { tileId: string; playerId: string } | null = null;
  private seed: number;
  private readonly viewerId: string;
  private roundWind: 'E' | 'S' | 'W' | 'N';
  private allowBelowMinFan: boolean;

  private readonly snapshotHandlers = new Set<(s: GameSnapshot) => void>();
  private readonly eventHandlers = new Set<(e: RuleEvent) => void>();
  private readonly connectionHandlers = new Set<(s: ConnectionState) => void>();

  constructor(options: LocalGatewayOptions = {}) {
    this.seed = options.seed ?? 20261222;
    this.viewerId = options.viewerId ?? HUMAN_ID;
    this.roundWind = options.roundWind ?? 'E';
    this.allowBelowMinFan = options.allowBelowMinFan ?? false;
    applyFanGate(this.allowBelowMinFan);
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
  }

  async init(): Promise<void> {
    this.emitConnection({ status: 'connected' });
    this.emitSnapshot();
  }

  newRound(options?: number | NewRoundOptions): void {
    const opts: NewRoundOptions = typeof options === 'number' ? { seed: options } : options ?? {};
    this.seed = opts.seed ?? Math.floor(Math.random() * 0x7fffffff);
    if (opts.roundWind) this.roundWind = opts.roundWind;
    if (opts.allowBelowMinFan !== undefined) this.allowBelowMinFan = opts.allowBelowMinFan;
    applyFanGate(this.allowBelowMinFan);
    this.state = this.createInitialState(this.seed);
    this.syncDerived();
    this.emitSnapshot();
  }

  /** 调试/快捷测试：直接载入构造好的规则状态（跳过随机对局） */
  loadMockState(state: McrRoundState): void {
    applyFanGate(this.allowBelowMinFan);
    this.seed = state.initialSeed;
    this.roundWind = state.roundWind;
    this.state = state;
    this.syncDerived();
    this.emitSnapshot();
  }

  getSnapshot(): GameSnapshot | null {
    return this.snapshot;
  }

  /** 供本地机器人 / 自动流程读取某个玩家的合法操作（该玩家自己的安全视图）。 */
  getPlayerView(playerId: string): McrRoundPlayerView {
    return createMcrRoundPlayerView(this.state, playerId);
  }

  getState(): McrRoundState {
    return this.state;
  }

  close(): void {
    this.emitConnection({ status: 'offline' });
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
    applyFanGate(this.allowBelowMinFan);
    if (action.roundId !== this.roundId) {
      return {
        clientActionId: action.clientActionId,
        ok: false,
        error: { code: 'stale-round', message: '操作所属牌局已过期' },
      };
    }
    let result: { ok: true; state: McrRoundState; events: readonly RuleEvent[] } | { ok: false; rejection: McrRoundRejection };
    try {
      result = applyMcrRoundAction(this.state, toMcrRoundAction(action));
    } catch (err) {
      return {
        clientActionId: action.clientActionId,
        ok: false,
        error: { code: 'invalid-action', message: err instanceof Error ? err.message : String(err) },
      };
    }
    if (!result.ok) {
      return {
        clientActionId: action.clientActionId,
        ok: false,
        error: { code: result.rejection.code, message: result.rejection.message },
      };
    }

    this.state = result.state;
    for (const event of result.events) {
      this.lastEventSeq += 1;
      if (event.type === 'tile-discarded') {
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
    const view = createMcrRoundPlayerView(this.state, this.viewerId);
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
      initialWallCount: this.initialWallCount,
      lastDiscard: this.lastDiscard,
      roomSettings: {
        allowBelowMinFan: this.allowBelowMinFan,
        roundWind: this.roundWind,
        minFan: this.allowBelowMinFan ? RELAXED_MIN_FAN : STANDARD_MIN_FAN,
      },
    };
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
      if (action.type !== 'discard') continue;
      if (melded.has(action.tileId)) continue;
      const list = byPlayer[action.playerId] ?? (byPlayer[action.playerId] = []);
      list.push(parseTileId(action.tileId));
    }
    return byPlayer;
  }
}

/** 局域网 http 页面不是安全上下文，crypto.randomUUID 可能不可用，这里做逐级回退。 */
function createClientActionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function makeClientAction(
  input: Omit<ClientAction, 'clientActionId' | 'roundId' | 'baseEventSeq'>,
  snapshot: GameSnapshot,
): ClientAction {
  return {
    ...input,
    clientActionId: createClientActionId(),
    roundId: snapshot.roundId,
    baseEventSeq: snapshot.lastEventSeq,
  };
}

export const LOCAL_PROTOCOL_INFO = {
  protocolVersion: PROTOCOL_VERSION,
  ruleset: MCR_RULESET_ID,
  rulesVersion: RULES_VERSION,
} as const;
