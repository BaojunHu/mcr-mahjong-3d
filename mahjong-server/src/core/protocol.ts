import { MCR_RULESET_ID } from 'miaoda-game-mcr-mahjong-rules';
import type { McrPhysicalTile } from 'miaoda-game-mcr-mahjong-analysis-core';
import type {
  McrClaimOption,
  McrRoundPlayerEvent,
  McrRoundPlayerView,
  McrWind,
} from 'miaoda-game-mcr-mahjong-rules';
import { z } from 'zod';
import type { ErrorCode } from './errors.js';
import type {
  LobbyState,
  PlayerPublic,
  RoomSettings,
  RoomSettingsInfo,
  RoomSummary,
  SeatIndex,
  SeatPlayerId,
} from './types.js';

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
  error?: { code: string; message: string };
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
  initialWallCount: number;
  lastDiscard: { tileId: string; playerId: string } | null;
  roomSettings: RoomSettingsInfoPayload;
}

/** 已按观看者裁剪的规则事件（隐藏信息置 null），附带牌局级递增序号。 */
export type ProjectedRuleEvent = McrRoundPlayerEvent & {
  eventSeq: number;
  serverTime: number;
};

export interface CreateRoomPayload {
  name?: string;
  playerName: string;
  settings?: Partial<RoomSettings>;
  seed?: number;
}

export interface JoinRoomPayload {
  roomId: string;
  playerName: string;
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

export interface ActionPayload {
  roomId: string;
  action: ClientAction;
}

export interface ResyncPayload {
  roomId: string;
}

export type ClientMessage =
  | { type: 'create_room'; payload: CreateRoomPayload }
  | { type: 'join_room'; payload: JoinRoomPayload }
  | { type: 'reconnect'; payload: ReconnectPayload }
  | { type: 'leave_room'; payload: LeaveRoomPayload }
  | { type: 'ready'; payload: ReadyPayload }
  | { type: 'action'; payload: ActionPayload }
  | { type: 'list_rooms'; payload: Record<string, never> }
  | { type: 'discover'; payload: Record<string, never> }
  | { type: 'resync'; payload: ResyncPayload };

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

export type ServerMessageType = keyof ServerMessagePayloads;

// ---------- zod 校验（只做入站边界校验） ----------

const windSchema = z.enum(['E', 'S', 'W', 'N']) satisfies z.ZodType<McrWind>;

const roomSettingsSchema = z
  .object({
    allowBelowMinFan: z.boolean().optional(),
    roundWind: windSchema.optional(),
  })
  .strict();

const roomIdSchema = z.string().min(1).max(16);
const tokenSchema = z.string().min(8).max(128);
const playerIdSchema = z.string().min(1).max(16);
const roundIdSchema = z.string().min(1).max(128);
const clientActionIdSchema = z.string().min(1).max(128);

const meldClaimOptionSchema = z.object({
  kind: z.enum(['chow', 'pung', 'kong']),
  handTileIds: z.array(z.string()).min(1),
});

const winClaimOptionSchema = z.object({
  kind: z.literal('win'),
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
  simpleAction('draw'),
  simpleAction('draw-replacement'),
  simpleAction('replace-flower'),
  simpleAction('discard-flower'),
  simpleAction('pass-claim'),
  simpleAction('declare-self-draw'),
  z.object({ ...actionBase, type: z.literal('discard'), tileId: z.string().min(1) }),
  z.object({ ...actionBase, type: z.literal('claim-discard'), option: claimOptionSchema }),
  z.object({
    ...actionBase,
    type: z.literal('declare-concealed-kong'),
    tileIds: z.array(z.string().min(1)).min(1),
  }),
  z.object({
    ...actionBase,
    type: z.literal('declare-added-kong'),
    tileId: z.string().min(1),
    meldIndex: z.number().int().nonnegative(),
  }),
  z.object({
    ...actionBase,
    type: z.literal('claim-added-kong-win'),
    option: winClaimOptionSchema,
  }),
]);

const emptyPayload = z.object({}).strict().optional().default({});

const payloadSchemas = {
  create_room: z.object({
    name: z.string().trim().max(48).optional(),
    playerName: z.string().trim().min(1).max(24),
    settings: roomSettingsSchema.optional(),
    seed: z.number().finite().optional(),
  }),
  join_room: z.object({
    roomId: roomIdSchema,
    playerName: z.string().trim().min(1).max(24),
  }),
  reconnect: z.object({
    roomId: roomIdSchema,
    playerId: playerIdSchema,
    token: tokenSchema,
    lastEventSeq: z.number().int().nonnegative().optional(),
  }),
  leave_room: z.object({ roomId: roomIdSchema }),
  ready: z.object({
    roomId: roomIdSchema,
    ready: z.boolean().optional(),
  }),
  action: z.object({
    roomId: roomIdSchema,
    action: clientActionSchema,
  }),
  list_rooms: emptyPayload,
  discover: emptyPayload,
  resync: z.object({ roomId: roomIdSchema }),
} as const;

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
    return { ok: false, code: 'BAD_MESSAGE', message: '消息不是合法 JSON' };
  }

  const envelope = envelopeSchema.safeParse(json);
  if (!envelope.success) {
    return { ok: false, code: 'BAD_MESSAGE', message: '消息信封格式不正确' };
  }

  const { v, type, seq, payload } = envelope.data;
  if (v !== PROTOCOL_VERSION) {
    return {
      ok: false,
      code: 'VERSION_MISMATCH',
      message: `协议版本不匹配：服务端 v${PROTOCOL_VERSION}，客户端 v${v}`,
      requestType: type,
    };
  }

  const schema = payloadSchemas[type as keyof typeof payloadSchemas];
  if (!schema) {
    return {
      ok: false,
      code: 'BAD_MESSAGE',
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
      code: 'BAD_MESSAGE',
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
export function toMcrRoundAction(action: ClientAction) {
  const playerId = action.playerId;
  switch (action.type) {
    case 'draw':
      return { type: 'draw' as const, playerId };
    case 'draw-replacement':
      return { type: 'draw-replacement' as const, playerId };
    case 'replace-flower':
      return { type: 'replace-flower' as const, playerId };
    case 'discard-flower':
      return { type: 'discard-flower' as const, playerId };
    case 'discard':
      if (!action.tileId) throw new Error('discard 缺少 tileId');
      return { type: 'discard' as const, playerId, tileId: action.tileId };
    case 'claim-discard':
      if (!action.option) throw new Error('claim-discard 缺少 option');
      return { type: 'claim-discard' as const, playerId, option: action.option };
    case 'pass-claim':
      return { type: 'pass-claim' as const, playerId };
    case 'declare-concealed-kong':
      if (!action.tileIds?.length) throw new Error('declare-concealed-kong 缺少 tileIds');
      return { type: 'declare-concealed-kong' as const, playerId, tileIds: action.tileIds };
    case 'declare-added-kong':
      if (!action.tileId || action.meldIndex === undefined) {
        throw new Error('declare-added-kong 缺少 meldIndex/tileId');
      }
      return {
        type: 'declare-added-kong' as const,
        playerId,
        meldIndex: action.meldIndex,
        tileId: action.tileId,
      };
    case 'declare-self-draw':
      return { type: 'declare-self-draw' as const, playerId };
    case 'claim-added-kong-win':
      if (!action.option) throw new Error('claim-added-kong-win 缺少 option');
      return {
        type: 'claim-added-kong-win' as const,
        playerId,
        option: action.option as Extract<McrClaimOption, { kind: 'win' }>,
      };
  }
}

export { MCR_RULESET_ID };
