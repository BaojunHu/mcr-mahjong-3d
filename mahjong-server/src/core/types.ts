import type { McrRoundState, McrWind } from 'miaoda-game-mcr-mahjong-rules';

export type SeatIndex = 0 | 1 | 2 | 3;
export const SEAT_IDS = ['p0', 'p1', 'p2', 'p3'] as const;
export type SeatPlayerId = (typeof SEAT_IDS)[number];
export const MAX_PLAYERS = 4;

export interface RoomSettings {
  allowBelowMinFan: boolean;
  roundWind: McrWind;
}

export interface RoomSettingsInfo extends RoomSettings {
  minFan: number;
}

export const DEFAULT_ROOM_SETTINGS: RoomSettings = {
  allowBelowMinFan: false,
  roundWind: 'E',
};

export type RoomStatus = 'waiting' | 'playing' | 'finished';

export interface PlayerRecord {
  id: SeatPlayerId;
  name: string;
  token: string;
  seat: SeatIndex;
  connected: boolean;
  ready: boolean;
}

export interface PersistedPlayer {
  id: SeatPlayerId;
  name: string;
  token: string;
  seat: SeatIndex;
  ready: boolean;
}

export interface PersistedGame {
  roundId: string;
  seed: number;
  state: McrRoundState;
  eventSeq: number;
  lastDiscard: { tileId: string; playerId: string } | null;
  initialWallCount: number;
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
}

export interface RoomSummary {
  id: string;
  name: string;
  playerCount: number;
  maxPlayers: number;
  status: RoomStatus;
  createdAt: number;
}
