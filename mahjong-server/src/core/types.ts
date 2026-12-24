import type { McrRoundState } from 'miaoda-game-mcr-mahjong-rules';
import { BotLevel, FeltTheme, HandOutcome, RoomStatus, WinMethod, Wind } from './enums.js';

export type SeatIndex = 0 | 1 | 2 | 3;
export const SEAT_IDS = ['p0', 'p1', 'p2', 'p3'] as const;
export type SeatPlayerId = (typeof SEAT_IDS)[number];
export const MAX_PLAYERS = 4;

export interface RoomSettings {
  allowBelowMinFan: boolean;
  roundWind: Wind;
  botLevel: BotLevel;
  feltTheme: FeltTheme;
}

export interface RoomSettingsInfo extends RoomSettings {
  minFan: number;
}

export const DEFAULT_ROOM_SETTINGS: RoomSettings = {
  allowBelowMinFan: false,
  roundWind: Wind.East,
  botLevel: BotLevel.Easy,
  feltTheme: FeltTheme.Indigo,
};

export interface PlayerRecord {
  id: SeatPlayerId;
  name: string;
  userId: string;
  token: string;
  seat: SeatIndex;
  connected: boolean;
  ready: boolean;
}

export interface PersistedPlayer {
  id: SeatPlayerId;
  name: string;
  userId?: string;
  token: string;
  seat: SeatIndex;
  ready: boolean;
}

export interface HandRecord {
  index: number;
  endedAt: number;
  outcome: HandOutcome;
  winnerId: string | null;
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
  };
  players: PersistedPlayer[];
  game: PersistedGame | null;
}

export interface PlayerPublic {
  id: SeatPlayerId;
  name: string;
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

