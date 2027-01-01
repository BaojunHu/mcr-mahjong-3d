import type { McrPhysicalTile } from 'miaoda-game-mcr-mahjong-analysis-core';
import type { McrRoundState } from 'miaoda-game-mcr-mahjong-rules';
import { BotLevel, FeltTheme, HandOutcome, PlayerGender, RoomStatus, WinMethod, Wind } from './enums.js';

/** 结算时公开的和牌者牌组（暗手含和牌张）。 */
export interface WinningHandInfo {
  concealed: McrPhysicalTile[];
  winningTileId: string;
  melds: Array<{ kind: string; tiles: McrPhysicalTile[] }>;
  flowers: McrPhysicalTile[];
}

export type SeatIndex = 0 | 1 | 2 | 3;
export const SEAT_IDS = ['p0', 'p1', 'p2', 'p3'] as const;
export type SeatPlayerId = (typeof SEAT_IDS)[number];
export const MAX_PLAYERS = 4;

export interface RoomSettings {
  /** 是否启用 8 番起胡（默认关闭：不足 8 番也可和牌，且结算不计 8 分底分） */
  requireEightFan: boolean;
  roundWind: Wind;
  botLevel: BotLevel;
  feltTheme: FeltTheme;
  /** 房间默认音效开关：创建房间时由房主设置，作为所有加入者的默认值 */
  soundEnabled: boolean;
  /** 测试模式：每局随机天胡/地胡立即结算，用于快速验证换庄、换圈与换风 */
  testInstantWin?: boolean;
}

export interface RoomSettingsInfo extends RoomSettings {
  minFan: number;
}

export const DEFAULT_ROOM_SETTINGS: RoomSettings = {
  requireEightFan: false,
  roundWind: Wind.East,
  botLevel: BotLevel.Easy,
  feltTheme: FeltTheme.Indigo,
  soundEnabled: false,
};

export interface PlayerRecord {
  id: SeatPlayerId;
  name: string;
  /** 玩家性别，决定语音音色 */
  gender: PlayerGender;
  userId: string;
  token: string;
  seat: SeatIndex;
  connected: boolean;
  ready: boolean;
}

export interface PersistedPlayer {
  id: SeatPlayerId;
  name: string;
  /** 旧快照没有该字段，恢复时按男生处理 */
  gender?: PlayerGender;
  userId?: string;
  token: string;
  seat: SeatIndex;
  ready: boolean;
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

export interface PersistedGame {
  roundId: string;
  seed: number;
  state: McrRoundState;
  eventSeq: number;
  lastDiscard: { tileId: string; playerId: string } | null;
  initialWallCount: number;
  /** 已宣言听牌的玩家（旧快照缺省为空） */
  tingPlayers?: string[];
  /** 本局开局时是否执行了换风调座（用于前端播放换风动画） */
  windSwap?: boolean;
  /** 首次开局随机风向，前端播放换风动画后直接进入牌局 */
  windReveal?: boolean;
  /** 测试模式强制和牌者（用于还原牌局快照） */
  testWinnerId?: string | null;
}

export interface RoomSnapshot {
  version: 1;
  room: {
    id: string;
    name: string;
    hostPlayerId: SeatPlayerId;
    createdAt: number;
    status: RoomStatus;
    settings: RoomSettings;
    seed: number | null;
    handNumber?: number;
    scores?: Record<string, number>;
    history?: HandRecord[];
    roundWind?: Wind;
    dealerId?: SeatPlayerId;
    windOrder?: SeatPlayerId[];
    pendingDealerId?: SeatPlayerId;
    pendingRoundWind?: Wind;
    matchEnded?: boolean;
    /** 换风调座阶段已二次确认的真人玩家 */
    windSwapConfirmed?: SeatPlayerId[];
  };
  players: PersistedPlayer[];
  game: PersistedGame | null;
}

export interface PlayerPublic {
  id: SeatPlayerId;
  name: string;
  gender: PlayerGender;
  seat: SeatIndex;
  connected: boolean;
  ready: boolean;
}

export interface LobbyState {
  roomId: string;
  name: string;
  hostPlayerId: SeatPlayerId;
  status: RoomStatus;
  createdAt: number;
  settings: RoomSettingsInfo;
  players: PlayerPublic[];
  handNumber: number;
  scores: Record<string, number>;
  /** 当前圈风（东→南→西→北） */
  roundWind: Wind;
  /** 当前庄家 */
  dealerId: SeatPlayerId;
  /** 四家固定风位顺序（东、南、西、北各对应的玩家/座位 id） */
  windOrder: SeatPlayerId[];
  /** 满四圈整盘结束，等待开启新一盘 */
  matchEnded: boolean;
  /** 换风调座待确认状态（仅 status 为 wind_swap 时存在） */
  windSwap?: {
    confirmedIds: SeatPlayerId[];
    requiredIds: SeatPlayerId[];
  };
}

export interface RoomSummary {
  id: string;
  name: string;
  playerCount: number;
  maxPlayers: number;
  status: RoomStatus;
  createdAt: number;
}

export { BotLevel, FeltTheme, RoomStatus, Wind };

