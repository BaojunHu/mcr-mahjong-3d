import type { McrPhysicalTile } from 'miaoda-game-mcr-mahjong-analysis-core';
import type {
  McrClaimOption,
  McrRoundAction,
  McrRoundEvent,
  McrRoundPlayerEvent,
  McrRoundPlayerView,
} from 'miaoda-game-mcr-mahjong-rules';
import {
  AppMode,
  BotLevel,
  ClientActionType,
  ConnectionStatus,
  ErrorCode,
  FeltTheme,
  HandOutcome,
  PlayerGender,
  RoomStatus,
  Wind,
  WinMethod,
} from './enums';

export {
  AppMode,
  BotLevel,
  ClientActionType,
  ConnectionStatus,
  ErrorCode,
  FeltTheme,
  HandOutcome,
  RoomStatus,
  Wind,
  WinMethod,
};

export const PROTOCOL_VERSION = 1;
export const RULES_VERSION = 'miaoda-mcr-0.3.1';

/** 前端上送口的动作结构：后续接入服务端时原样序列化即可。 */
export interface ClientAction {
  clientActionId: string;
  roundId: string;
  type: ClientActionType;
  playerId: string;
  tileId?: string;
  tileIds?: string[];
  meldIndex?: number;
  option?: McrClaimOption;
  baseEventSeq: number;
}

export interface ActionResult {
  clientActionId: string;
  ok: boolean;
  error?: { code: ErrorCode; message: string };
  eventSeq?: number;
}

export interface RoomSettingsInfo {
  /** 是否启用 8 番起胡（默认关闭：不足 8 番也可和牌，且结算不计 8 分底分） */
  requireEightFan: boolean;
  roundWind: Wind;
  /** 机器人强度：简单 / 普通 / 困难 */
  botLevel?: BotLevel;
  /** 牌桌桌布主题 */
  feltTheme?: FeltTheme;
  /** 房间默认音效开关（创建房间时由房主设置，所有加入者默认继承） */
  soundEnabled: boolean;
  /** 当前房间的起胡番数阈值（8 番起胡为 8，否则为 0） */
  minFan: number;
}

export interface HandWinnerRecord {
  winnerId: string;
  totalFan: number;
}

export interface HandRecord {
  index: number;
  endedAt: number;
  outcome: HandOutcome;
  winnerId: string | null;
  /** 一炮多响：全部和牌者及各自番数，仅多响时存在 */
  winners?: HandWinnerRecord[];
  discarderId: string | null;
  winMethod: WinMethod | null;
  totalFan: number;
  deltas: Record<string, number>;
  scoresAfter: Record<string, number>;
}

export interface ScoreboardState {
  handNumber: number;
  scores: Record<string, number>;
  history: HandRecord[];
  names: Record<string, string>;
  bots: string[];
}

/** 结算时公开的和牌者牌组（暗手含和牌张）。 */
export interface WinningHandInfo {
  concealed: McrPhysicalTile[];
  winningTileId: string;
  melds: Array<{ kind: string; tiles: McrPhysicalTile[] }>;
  flowers?: McrPhysicalTile[];
}

export interface PlayerViewPayload {
  roomId: string;
  roundId: string;
  rulesetId: string;
  rulesVersion: string;
  lastEventSeq: number;
  deadlineAt?: number;
  serverTime: number;
  viewerId: string;
  view: McrRoundPlayerView;
  /** 牌河按玩家拆分，方便 3D 场景分区渲染；本地模式由规则状态推导。 */
  discardsByPlayer: Record<string, McrPhysicalTile[]>;
  /** 各玩家已补花的花牌（花牌为明牌，用于桌面花牌区展示牌面）。 */
  flowersByPlayer: Record<string, McrPhysicalTile[]>;
  /** 牌局开始时的牌墙数量，用于按比例渲染可视化牌墙。 */
  initialWallCount: number;
  /** 最近一张打出的牌（用于桌面指针标记）。 */
  lastDiscard?: { tileId: string; playerId: string } | null;
  /** 房间对局设置（本地模式必填，远程模式由服务端下发） */
  roomSettings?: RoomSettingsInfo;
  /** 累计记分板与每局历史（远程模式由服务端下发） */
  scoreboard?: ScoreboardState;
  /** 仅结算时提供：和牌者完整牌组（暗手、副露、花牌） */
  winningHand?: WinningHandInfo | null;
  /** 仅结算时提供：一炮多响时全部和牌者的完整牌组 */
  winningHands?: WinningHandInfo[] | null;
  /** 仅结算时提供：牌墙上尚未被取走的剩余牌（供终局亮牌展示） */
  remainingWall?: McrPhysicalTile[];
  /** 仅结算时提供：所有玩家的手牌（供终局翻开全部手牌） */
  revealedHands?: Record<string, McrPhysicalTile[]>;
  /** 本局已宣言听牌的玩家（听牌后动作受限且和牌 +1 番） */
  declaredTing?: string[];
  /** 本局开局时执行了换风调座，前端播放换风动画 */
  windSwap?: boolean;
  /** 首次开局随机风向：前端复用换风动画但不需确认 */
  windReveal?: boolean;
  /** 满四圈整盘结束 */
  matchEnded?: boolean;
  /** 测试模式标记：天胡（庄家）/ 地胡（闲家） */
  testWinKind?: 'heavenly' | 'earthly';
}

export type GameSnapshot = PlayerViewPayload;
export type RuleEvent = (McrRoundEvent | McrRoundPlayerEvent) & {
  eventSeq?: number;
  serverTime?: number;
};

export interface RoomSummary {
  id: string;
  name: string;
  playerCount: number;
  maxPlayers: number;
  status: RoomStatus;
  createdAt: number;
}

export interface LobbyPlayer {
  id: string;
  name: string;
  /** 玩家性别，决定语音音色 */
  gender: PlayerGender;
  seat: number;
  connected: boolean;
  ready: boolean;
}

export interface LobbyState {
  roomId: string;
  name: string;
  hostPlayerId: string;
  status: RoomStatus;
  createdAt: number;
  settings: RoomSettingsInfo;
  players: LobbyPlayer[];
  handNumber?: number;
  scores?: Record<string, number>;
  /** 当前圈风 */
  roundWind?: Wind;
  /** 当前庄家 */
  dealerId?: string;
  /** 四家固定风位顺序（东、南、西、北） */
  windOrder?: string[];
  /** 满四圈整盘结束，等待开启新一盘 */
  matchEnded?: boolean;
  /** 换风调座待确认状态（仅 status 为 wind_swap 时存在） */
  windSwap?: {
    confirmedIds: string[];
    requiredIds: string[];
  };
}

export interface RoomListPayload {
  rooms: RoomSummary[];
}

export interface RoomCreatedPayload {
  roomId: string;
  playerId: string;
  token: string;
  seat: number;
  room: RoomSummary;
}

export interface RoomJoinedPayload {
  roomId: string;
  playerId: string;
  token: string;
  seat: number;
  hostPlayerId: string;
  status: RoomStatus;
  settings: RoomSettingsInfo;
  players: LobbyPlayer[];
  room: RoomSummary;
}

export interface RoomStatePayload {
  roomId: string;
  state: LobbyState;
}

export interface GameEventPayload {
  roomId: string;
  event: RuleEvent;
}

export interface ActionResultPayload extends ActionResult {
  roomId?: string;
}

export interface RemoteErrorPayload {
  code: ErrorCode;
  message: string;
  requestType?: string;
}

export interface SessionIdentity {
  roomId: string;
  playerId: string;
  token: string;
}

export type ConnectionState =
  | { status: ConnectionStatus.Idle }
  | { status: ConnectionStatus.Connecting }
  | { status: ConnectionStatus.Connected; rttMs?: number }
  | { status: ConnectionStatus.Reconnecting; attempt: number; nextDelayMs: number }
  | { status: ConnectionStatus.Offline };

export interface GameGateway {
  readonly mode: AppMode;
  init(): Promise<void>;
  getSnapshot(): GameSnapshot | null;
  submit(action: ClientAction): Promise<ActionResult>;
  onSnapshot(cb: (snapshot: GameSnapshot) => void): () => void;
  onEvent(cb: (event: RuleEvent) => void): () => void;
  onConnection(cb: (state: ConnectionState) => void): () => void;
  close(): void;
}

export interface ClientEnvelope<T = unknown> {
  v: number;
  type: string;
  seq: number;
  payload: T;
}

export interface ServerEnvelope<T = unknown> {
  v: number;
  type: string;
  seq: number;
  payload: T;
}

/** 将前端 ClientAction 转为规则引擎要求的 McrRoundAction。 */
export function toMcrRoundAction(action: ClientAction): McrRoundAction {
  const playerId = action.playerId;
  switch (action.type) {
    case ClientActionType.Draw:
      return { type: ClientActionType.Draw, playerId };
    case ClientActionType.DrawReplacement:
      return { type: ClientActionType.DrawReplacement, playerId };
    case ClientActionType.ReplaceFlower:
      return { type: ClientActionType.ReplaceFlower, playerId };
    case ClientActionType.DiscardFlower:
      return { type: ClientActionType.DiscardFlower, playerId };
    case ClientActionType.Discard:
      if (!action.tileId) throw new Error('discard 缺少 tileId');
      return { type: ClientActionType.Discard, playerId, tileId: action.tileId };
    case ClientActionType.ClaimDiscard:
      if (!action.option) throw new Error('claim-discard 缺少 option');
      return { type: ClientActionType.ClaimDiscard, playerId, option: action.option };
    case ClientActionType.PassClaim:
      return { type: ClientActionType.PassClaim, playerId };
    case ClientActionType.DeclareConcealedKong:
      if (!action.tileIds?.length) throw new Error('declare-concealed-kong 缺少 tileIds');
      return { type: ClientActionType.DeclareConcealedKong, playerId, tileIds: action.tileIds };
    case ClientActionType.DeclareAddedKong:
      if (!action.tileId || action.meldIndex === undefined) {
        throw new Error('declare-added-kong 缺少 meldIndex/tileId');
      }
      return {
        type: ClientActionType.DeclareAddedKong,
        playerId,
        meldIndex: action.meldIndex,
        tileId: action.tileId,
      };
    case ClientActionType.DeclareSelfDraw:
      return { type: ClientActionType.DeclareSelfDraw, playerId };
    case ClientActionType.ClaimAddedKongWin:
      if (!action.option) throw new Error('claim-added-kong-win 缺少 option');
      return {
        type: ClientActionType.ClaimAddedKongWin,
        playerId,
        option: action.option as Extract<McrClaimOption, { kind: 'win' }>,
      };
    case ClientActionType.DeclareTing:
      throw new Error('declare-ting 不进入规则引擎，应由应用层处理');
  }
}
