import { MCR_RULESET_ID } from 'miaoda-game-mcr-mahjong-rules';
import type { McrPhysicalTile } from 'miaoda-game-mcr-mahjong-analysis-core';
import type {
  McrClaimOption,
  McrRoundAction,
  McrRoundPlayerEvent,
  McrRoundPlayerView,
  McrWind,
} from 'miaoda-game-mcr-mahjong-rules';
import { z } from 'zod';
import {
  BotLevel,
  ClaimKind,
  ClientActionType,
  ClientMessageType,
  ErrorCode,
  FeltTheme,
  PlayerGender,
  MeldKind,
  ServerMessageType,
  Wind,
} from './enums.js';
import type {
  LobbyState,
  PlayerPublic,
  RoomSettings,
  RoomSettingsInfo,
  RoomSummary,
  ScoreboardState,
  SeatIndex,
  SeatPlayerId,
  WinningHandInfo,
} from './types.js';

export {
  BotLevel,
  ClaimKind,
  ClientActionType,
  ClientMessageType,
  ErrorCode,
  FeltTheme,
  MeldKind,
  ServerMessageType,
  Wind,
};

export const PROTOCOL_VERSION = 1;
export const RULES_VERSION = 'miaoda-mcr-0.3.1';

/** 与 web 端 src/net/protocol.ts 的 ClientAction 完全一致。 */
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

export interface RoomSettingsInfoPayload extends RoomSettingsInfo {}

export interface PlayerViewPayload {
  roomId: string;
  roundId: string;
  rulesetId: string;
  rulesVersion: string;
  lastEventSeq: number;
  serverTime: number;
  viewerId: string;
  view: McrRoundPlayerView;
  discardsByPlayer: Record<string, McrPhysicalTile[]>;
  /** 各玩家已补花的花牌（花牌为明牌，用于桌面花牌区展示牌面）。 */
  flowersByPlayer: Record<string, McrPhysicalTile[]>;
  initialWallCount: number;
  lastDiscard: { tileId: string; playerId: string } | null;
  roomSettings: RoomSettingsInfoPayload;
  scoreboard: ScoreboardState;
  /** 仅结算时提供：和牌者的完整牌组（暗手、副露、花牌）。 */
  winningHand?: WinningHandInfo | null;
  /** 仅结算时提供：一炮多响时全部和牌者的完整牌组。 */
  winningHands?: WinningHandInfo[] | null;
  /** 仅结算时提供：牌墙上尚未被取走的剩余牌（供终局亮牌展示）。 */
  remainingWall?: McrPhysicalTile[];
  /** 仅结算时提供：所有玩家的手牌（供终局翻开全部手牌）。 */
  revealedHands?: Record<string, McrPhysicalTile[]>;
  /** 本局已宣言听牌的玩家（听牌后动作受限且和牌 +1 番） */
  declaredTing: string[];
  /** 本局开局时执行了换风调座，前端需播放换风动画 */
  windSwap?: boolean;
  /** 首次开局随机风向：前端复用换风动画但不需确认 */
  windReveal?: boolean;
  /** 本局结束后满四圈整盘结束 */
  matchEnded?: boolean;
  /** 测试模式标记：天胡（庄家）/ 地胡（闲家） */
  testWinKind?: 'heavenly' | 'earthly';
}

/** 已按观看者裁剪的规则事件（隐藏信息置 null），附带牌局级递增序号。 */
export type ProjectedRuleEvent = McrRoundPlayerEvent & {
  eventSeq: number;
  serverTime: number;
};

export interface CreateRoomPayload {
  name?: string;
  playerName: string;
  /** 玩家性别，缺省按男生处理 */
  gender?: PlayerGender;
  settings?: Partial<RoomSettings>;
  seed?: number;
  userId?: string;
}

export interface JoinRoomPayload {
  roomId: string;
  playerName: string;
  /** 玩家性别，缺省按男生处理 */
  gender?: PlayerGender;
  userId?: string;
}

export interface IdentifyPayload {
  userId: string;
  lastEventSeq?: number;
  /** 客户端当前持有的房间身份（断线重连时携带，服务端据此判断会话是否仍有效） */
  roomId?: string;
  playerId?: string;
}

export interface StartGamePayload {
  roomId: string;
}

export interface ReconnectPayload {
  roomId: string;
  playerId: string;
  token: string;
  lastEventSeq?: number;
}

export interface LeaveRoomPayload {
  roomId: string;
}

export interface ReadyPayload {
  roomId: string;
  ready?: boolean;
}

export interface ConfirmWindSwapPayload {
  roomId: string;
}

export interface WindRevealDonePayload {
  roomId: string;
}

export interface ActionPayload {
  roomId: string;
  action: ClientAction;
}

export interface ResyncPayload {
  roomId: string;
}

export type ClientMessage =
  | { type: ClientMessageType.Identify; payload: IdentifyPayload }
  | { type: ClientMessageType.CreateRoom; payload: CreateRoomPayload }
  | { type: ClientMessageType.JoinRoom; payload: JoinRoomPayload }
  | { type: ClientMessageType.Reconnect; payload: ReconnectPayload }
  | { type: ClientMessageType.LeaveRoom; payload: LeaveRoomPayload }
  | { type: ClientMessageType.Ready; payload: ReadyPayload }
  | { type: ClientMessageType.StartGame; payload: StartGamePayload }
  | { type: ClientMessageType.ConfirmWindSwap; payload: ConfirmWindSwapPayload }
  | { type: ClientMessageType.WindRevealDone; payload: WindRevealDonePayload }
  | { type: ClientMessageType.Action; payload: ActionPayload }
  | { type: ClientMessageType.ListRooms; payload: Record<string, never> }
  | { type: ClientMessageType.Discover; payload: Record<string, never> }
  | { type: ClientMessageType.Resync; payload: ResyncPayload };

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

export interface RoomCreatedPayload {
  roomId: string;
  playerId: SeatPlayerId;
  token: string;
  seat: SeatIndex;
  room: RoomSummary;
  state: LobbyState;
}

export interface RoomJoinedPayload {
  roomId: string;
  playerId: SeatPlayerId;
  token: string;
  seat: SeatIndex;
  hostPlayerId: SeatPlayerId;
  status: LobbyState['status'];
  settings: RoomSettingsInfo;
  players: PlayerPublic[];
  room: RoomSummary;
}

export interface RoomStatePayload {
  roomId: string;
  state: LobbyState;
}

export interface GameEventPayload {
  roomId: string;
  event: ProjectedRuleEvent;
}

export interface ActionResultPayload extends ActionResult {
  roomId: string;
}

export interface ErrorMessagePayload {
  code: ErrorCode;
  message: string;
  requestType?: string;
}

export interface RoomListPayload {
  rooms: RoomSummary[];
}

export interface ServerMessagePayloads {
  room_list: RoomListPayload;
  room_created: RoomCreatedPayload;
  room_joined: RoomJoinedPayload;
  room_left: { roomId: string };
  room_state: RoomStatePayload;
  player_view: PlayerViewPayload;
  action_result: ActionResultPayload;
  game_event: GameEventPayload;
  error: ErrorMessagePayload;
}

// ---------- zod 校验（只做入站边界校验） ----------

const windSchema = z.nativeEnum(Wind) satisfies z.ZodType<McrWind>;
const botLevelSchema = z.nativeEnum(BotLevel) satisfies z.ZodType<BotLevel>;
const feltThemeSchema = z.nativeEnum(FeltTheme) satisfies z.ZodType<FeltTheme>;
const genderSchema = z.nativeEnum(PlayerGender) satisfies z.ZodType<PlayerGender>;

const roomSettingsSchema = z
  .object({
    requireEightFan: z.boolean().optional(),
    roundWind: windSchema.optional(),
    botLevel: botLevelSchema.optional(),
    feltTheme: feltThemeSchema.optional(),
    soundEnabled: z.boolean().optional(),
    testInstantWin: z.boolean().optional(),
  })
  .strict();

const roomIdSchema = z.string().min(1).max(16);
const tokenSchema = z.string().min(8).max(128);
const playerIdSchema = z.string().min(1).max(16);
const roundIdSchema = z.string().min(1).max(128);
const clientActionIdSchema = z.string().min(1).max(128);

const meldClaimOptionSchema = z.object({
  kind: z.enum([ClaimKind.Chow, ClaimKind.Pung, ClaimKind.Kong]),
  handTileIds: z.array(z.string()).min(1),
});

const winClaimOptionSchema = z.object({
  kind: z.literal(ClaimKind.Win),
  handTileIds: z.array(z.string()).length(0),
  analysis: z.unknown(),
});

const claimOptionSchema = z.union([meldClaimOptionSchema, winClaimOptionSchema]);

const actionBase = {
  clientActionId: clientActionIdSchema,
  roundId: roundIdSchema,
  playerId: playerIdSchema,
  baseEventSeq: z.number().int().nonnegative(),
};

const simpleAction = (type: ClientActionType) => z.object({ ...actionBase, type: z.literal(type) });

const clientActionSchema = z.union([
  simpleAction(ClientActionType.Draw),
  simpleAction(ClientActionType.DrawReplacement),
  simpleAction(ClientActionType.ReplaceFlower),
  simpleAction(ClientActionType.DiscardFlower),
  simpleAction(ClientActionType.PassClaim),
  simpleAction(ClientActionType.DeclareSelfDraw),
  simpleAction(ClientActionType.DeclareTing),
  z.object({ ...actionBase, type: z.literal(ClientActionType.Discard), tileId: z.string().min(1) }),
  z.object({ ...actionBase, type: z.literal(ClientActionType.ClaimDiscard), option: claimOptionSchema }),
  z.object({
    ...actionBase,
    type: z.literal(ClientActionType.DeclareConcealedKong),
    tileIds: z.array(z.string().min(1)).min(1),
  }),
  z.object({
    ...actionBase,
    type: z.literal(ClientActionType.DeclareAddedKong),
    tileId: z.string().min(1),
    meldIndex: z.number().int().nonnegative(),
  }),
  z.object({
    ...actionBase,
    type: z.literal(ClientActionType.ClaimAddedKongWin),
    option: winClaimOptionSchema,
  }),
]);

const emptyPayload = z.object({}).strict().optional().default({});

const payloadSchemas = {
  [ClientMessageType.Identify]: z.object({
    userId: z.string().min(1).max(64),
    lastEventSeq: z.number().int().nonnegative().optional(),
    roomId: roomIdSchema.optional(),
    playerId: playerIdSchema.optional(),
  }),
  [ClientMessageType.CreateRoom]: z.object({
    name: z.string().trim().max(48).optional(),
    playerName: z.string().trim().min(1).max(24),
    gender: genderSchema.optional(),
    settings: roomSettingsSchema.optional(),
    seed: z.number().finite().optional(),
    userId: z.string().min(1).max(64).optional(),
  }),  [ClientMessageType.JoinRoom]: z.object({
    roomId: roomIdSchema,
    playerName: z.string().trim().min(1).max(24),
    gender: genderSchema.optional(),
    userId: z.string().min(1).max(64).optional(),
  }),
  [ClientMessageType.Reconnect]: z.object({
    roomId: roomIdSchema,
    playerId: playerIdSchema,
    token: tokenSchema,
    lastEventSeq: z.number().int().nonnegative().optional(),
  }),
  [ClientMessageType.LeaveRoom]: z.object({ roomId: roomIdSchema }),
  [ClientMessageType.Ready]: z.object({
    roomId: roomIdSchema,
    ready: z.boolean().optional(),
  }),
  [ClientMessageType.StartGame]: z.object({ roomId: roomIdSchema }),
  [ClientMessageType.ConfirmWindSwap]: z.object({ roomId: roomIdSchema }),
  [ClientMessageType.WindRevealDone]: z.object({ roomId: roomIdSchema }),
  [ClientMessageType.Action]: z.object({
    roomId: roomIdSchema,
    action: clientActionSchema,
  }),
  [ClientMessageType.ListRooms]: emptyPayload,
  [ClientMessageType.Discover]: emptyPayload,
  [ClientMessageType.Resync]: z.object({ roomId: roomIdSchema }),
} as const;

const payloadSchemaMap: Record<string, z.ZodTypeAny> = payloadSchemas;

const envelopeSchema = z.object({
  v: z.number().int(),
  type: z.string().min(1).max(64),
  seq: z.number().int().nonnegative().optional(),
  payload: z.unknown().optional(),
});

export type ParseClientMessageResult =
  | { ok: true; envelope: ClientEnvelope; message: ClientMessage }
  | { ok: false; code: ErrorCode; message: string; requestType?: string };

export function parseClientMessage(raw: string): ParseClientMessageResult {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, code: ErrorCode.BadMessage, message: '消息不是合法 JSON' };
  }

  const envelope = envelopeSchema.safeParse(json);
  if (!envelope.success) {
    return { ok: false, code: ErrorCode.BadMessage, message: '消息信封格式不正确' };
  }

  const { v, type, seq, payload } = envelope.data;
  if (v !== PROTOCOL_VERSION) {
    return {
      ok: false,
      code: ErrorCode.VersionMismatch,
      message: `协议版本不匹配：服务端 v${PROTOCOL_VERSION}，客户端 v${v}`,
      requestType: type,
    };
  }

  const schema = payloadSchemaMap[type];
  if (!schema) {
    return {
      ok: false,
      code: ErrorCode.BadMessage,
      message: `未知消息类型：${type}`,
      requestType: type,
    };
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? ` (${issue.path.join('.')})` : '';
    return {
      ok: false,
      code: ErrorCode.BadMessage,
      message: `消息载荷不合法${where}：${issue?.message ?? 'unknown'}`,
      requestType: type,
    };
  }

  return {
    ok: true,
    envelope: { v, type, seq: seq ?? 0, payload: parsed.data },
    message: {
      type: type as ClientMessage['type'],
      payload: parsed.data,
    } as ClientMessage,
  };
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

export { MCR_RULESET_ID };
