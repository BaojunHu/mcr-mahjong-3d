export enum BotLevel {
  Easy = 'easy',
  Normal = 'normal',
  Hard = 'hard',
}

export enum RoomStatus {
  Waiting = 'waiting',
  Playing = 'playing',
  Finished = 'finished',
  /** 换风调座待所有真人确认 */
  WindSwap = 'wind_swap',
}

export enum Wind {
  East = 'E',
  South = 'S',
  West = 'W',
  North = 'N',
}

/** 玩家性别（决定使用男声还是女声语音包） */
export enum PlayerGender {
  Male = 'male',
  Female = 'female',
}

/** 牌桌桌布主题 */
export enum FeltTheme {
  Indigo = 'indigo',
  Ink = 'ink',
  Cinnabar = 'cinnabar',
}

export enum ClientActionType {
  Draw = 'draw',
  DrawReplacement = 'draw-replacement',
  ReplaceFlower = 'replace-flower',
  DiscardFlower = 'discard-flower',
  Discard = 'discard',
  ClaimDiscard = 'claim-discard',
  PassClaim = 'pass-claim',
  DeclareConcealedKong = 'declare-concealed-kong',
  DeclareAddedKong = 'declare-added-kong',
  DeclareSelfDraw = 'declare-self-draw',
  ClaimAddedKongWin = 'claim-added-kong-win',
  DeclareTing = 'declare-ting',
}

export enum RoundPhase {
  Discard = 'discard',
  Draw = 'draw',
  Replacement = 'replacement',
  Flower = 'flower',
  Claim = 'claim',
  Finished = 'finished',
}

export enum ClaimKind {
  Chow = 'chow',
  Pung = 'pung',
  Kong = 'kong',
  Win = 'win',
}

export enum MeldKind {
  Chow = 'chow',
  Pung = 'pung',
  Kong = 'kong',
}

/** 分析库 McrDeclaredMeld 的副露类型 */
export enum DeclaredMeldKind {
  Sequence = 'sequence',
  Triplet = 'triplet',
  Kong = 'kong',
}

/** 副露明暗（对应规则库副露 exposure 字符串字面量联合） */
export enum MeldExposure {
  Melded = 'melded',
  Concealed = 'concealed',
}

/** 回合来源（对应规则库 turnSource 字符串字面量联合） */
export enum TurnSource {
  Deal = 'deal',
  Wall = 'wall',
  FlowerReplacement = 'flower-replacement',
  KongReplacement = 'kong-replacement',
  Claim = 'claim',
}

/** 和牌来源（对应分析库 McrWinSource） */
export enum WinEventSource {
  Wall = 'wall',
  KongReplacement = 'kong-replacement',
  FlowerReplacement = 'flower-replacement',
  Discard = 'discard',
  RobbedKong = 'robbed-kong',
}

/** 番种明细来源（对应分析库 McrFanOccurrenceSource） */
export enum FanOccurrenceSource {
  Structure = 'structure',
  Context = 'context',
  Kong = 'kong',
  ConcealedSet = 'concealed-set',
  Wait = 'wait',
  Associated = 'associated',
  Simple = 'simple',
  Event = 'event',
  Flower = 'flower',
  NoFan = 'no-fan',
  Special = 'special',
}

export enum ClaimWindowKind {
  Discard = 'discard',
  AddedKong = 'added-kong',
}

export enum WinMethod {
  SelfDraw = 'self-draw',
  Discard = 'discard',
}

export enum HandOutcome {
  Win = 'win',
  Draw = 'draw',
}

export enum RuleEventType {
  TileDrawn = 'tile-drawn',
  TileDiscarded = 'tile-discarded',
  FlowerDiscarded = 'flower-discarded',
  FlowerReplaced = 'flower-replaced',
  ClaimWindowOpened = 'claim-window-opened',
  ClaimResponseSubmitted = 'claim-response-submitted',
  ClaimResolved = 'claim-resolved',
  MeldDeclared = 'meld-declared',
  HandWon = 'hand-won',
  HandDrawn = 'hand-drawn',
}

export enum ProgressAction {
  Draw = 'draw',
  Discard = 'discard',
}

export enum RejectionCode {
  NotActivePlayer = 'not-active-player',
}

export enum ErrorCode {
  BadMessage = 'BAD_MESSAGE',
  VersionMismatch = 'VERSION_MISMATCH',
  RoomNotFound = 'ROOM_NOT_FOUND',
  RoomFull = 'ROOM_FULL',
  RoomInProgress = 'ROOM_IN_PROGRESS',
  RoomNotReady = 'ROOM_NOT_READY',
  NotEnoughPlayers = 'NOT_ENOUGH_PLAYERS',
  AlreadyInRoom = 'ALREADY_IN_ROOM',
  NotInRoom = 'NOT_IN_ROOM',
  NotHost = 'NOT_HOST',
  PlayersNotReady = 'PLAYERS_NOT_READY',
  InvalidCredentials = 'INVALID_CREDENTIALS',
  NotYourTurn = 'NOT_YOUR_TURN',
  InvalidAction = 'INVALID_ACTION',
  GameNotStarted = 'GAME_NOT_STARTED',
  AlreadyStarted = 'ALREADY_STARTED',
  StaleView = 'STALE_VIEW',
  PlayerMismatch = 'PLAYER_MISMATCH',
  RateLimited = 'RATE_LIMITED',
  InternalError = 'INTERNAL_ERROR',
}

export enum ClientMessageType {
  Identify = 'identify',
  CreateRoom = 'create_room',
  JoinRoom = 'join_room',
  Reconnect = 'reconnect',
  LeaveRoom = 'leave_room',
  Ready = 'ready',
  StartGame = 'start_game',
  ConfirmWindSwap = 'confirm_wind_swap',
  WindRevealDone = 'wind_reveal_done',
  Action = 'action',
  ListRooms = 'list_rooms',
  Discover = 'discover',
  Resync = 'resync',
}

export enum ServerMessageType {
  RoomList = 'room_list',
  RoomCreated = 'room_created',
  RoomJoined = 'room_joined',
  RoomLeft = 'room_left',
  RoomState = 'room_state',
  PlayerView = 'player_view',
  ActionResult = 'action_result',
  GameEvent = 'game_event',
  Error = 'error',
}

export enum ServerMode {
  Lan = 'lan',
  Remote = 'remote',
}

export enum DiscoveryCommand {
  Discover = 'MAHJONG_DISCOVER',
}

export enum TileSuit {
  Characters = 'm',
  Dots = 'p',
  Bamboo = 's',
}

export enum FsErrorCode {
  NotExist = 'ENOENT',
}
