import type { McrPhysicalTile } from 'miaoda-game-mcr-mahjong-analysis-core';
import type {
  McrClaimOption,
  McrRoundAction,
  McrRoundEvent,
  McrRoundPlayerEvent,
  McrRoundPlayerView,
} from 'miaoda-game-mcr-mahjong-rules';

export const PROTOCOL_VERSION = 1;
export const RULES_VERSION = 'miaoda-mcr-0.3.1';

export type ClientActionType =
  | 'draw'
  | 'draw-replacement'
  | 'replace-flower'
  | 'discard-flower'
  | 'discard'
  | 'claim-discard'
  | 'pass-claim'
  | 'declare-concealed-kong'
  | 'declare-added-kong'
  | 'declare-self-draw'
  | 'claim-added-kong-win';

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
  error?: { code: string; message: string };
  eventSeq?: number;
}

export interface RoomSettingsInfo {
  /** 是否启用“不足 8 番也可和牌”的宽松规则 */
  allowBelowMinFan: boolean;
  roundWind: 'E' | 'S' | 'W' | 'N';
  /** 当前房间的起胡番数阈值（标准 8，宽松 0） */
  minFan: number;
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
  /** 牌局开始时的牌墙数量，用于按比例渲染可视化牌墙。 */
  initialWallCount: number;
  /** 最近一张打出的牌（用于桌面指针标记）。 */
  lastDiscard?: { tileId: string; playerId: string } | null;
  /** 房间对局设置（本地模式必填，远程模式由服务端下发） */
  roomSettings?: RoomSettingsInfo;
}

export type GameSnapshot = PlayerViewPayload;
export type RuleEvent = (McrRoundEvent | McrRoundPlayerEvent) & {
  eventSeq?: number;
  serverTime?: number;
};

export type RoomStatus = 'waiting' | 'playing' | 'finished';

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
  code: string;
  message: string;
  requestType?: string;
}

export interface SessionIdentity {
  roomId: string;
  playerId: string;
  token: string;
}

export type ConnectionState =
  | { status: 'idle' }
  | { status: 'connecting' }
  | { status: 'connected'; rttMs?: number }
  | { status: 'reconnecting'; attempt: number; nextDelayMs: number }
  | { status: 'offline' };

export interface GameGateway {
  readonly mode: 'local' | 'remote';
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
    case 'draw':
      return { type: 'draw', playerId };
    case 'draw-replacement':
      return { type: 'draw-replacement', playerId };
    case 'replace-flower':
      return { type: 'replace-flower', playerId };
    case 'discard-flower':
      return { type: 'discard-flower', playerId };
    case 'discard':
      if (!action.tileId) throw new Error('discard 缺少 tileId');
      return { type: 'discard', playerId, tileId: action.tileId };
    case 'claim-discard':
      if (!action.option) throw new Error('claim-discard 缺少 option');
      return { type: 'claim-discard', playerId, option: action.option };
    case 'pass-claim':
      return { type: 'pass-claim', playerId };
    case 'declare-concealed-kong':
      if (!action.tileIds?.length) throw new Error('declare-concealed-kong 缺少 tileIds');
      return { type: 'declare-concealed-kong', playerId, tileIds: action.tileIds };
    case 'declare-added-kong':
      if (!action.tileId || action.meldIndex === undefined) {
        throw new Error('declare-added-kong 缺少 meldIndex/tileId');
      }
      return { type: 'declare-added-kong', playerId, meldIndex: action.meldIndex, tileId: action.tileId };
    case 'declare-self-draw':
      return { type: 'declare-self-draw', playerId };
    case 'claim-added-kong-win':
      if (!action.option) throw new Error('claim-added-kong-win 缺少 option');
      return {
        type: 'claim-added-kong-win',
        playerId,
        option: action.option as Extract<McrClaimOption, { kind: 'win' }>,
      };
  }
}
