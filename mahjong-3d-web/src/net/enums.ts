export enum BotLevel {
  /** 简单难度机器人 */
  Easy = 'easy',
  /** 普通难度机器人 */
  Normal = 'normal',
  /** 困难难度机器人 */
  Hard = 'hard',
}

export enum RoomStatus {
  /** 等待玩家加入或准备 */
  Waiting = 'waiting',
  /** 对局进行中 */
  Playing = 'playing',
  /** 本局已结束，等待下一局 */
  Finished = 'finished',
  /** 整盘结束后换风调座，等待所有真人玩家二次确认 */
  WindSwap = 'wind_swap',
}

/** 玩家头像列表状态点：在线（绿）/ 离线（红）/ 离开（灰） */
export enum PlayerPresence {
  /** 在房间内且连接正常 */
  Online = 'online',
  /** 仍在房间但连接断开 */
  Offline = 'offline',
  /** 已离开房间 */
  Left = 'left',
}

export enum Wind {
  /** 东风（东圈） */
  East = 'E',
  /** 南风（南圈） */
  South = 'S',
  /** 西风（西圈） */
  West = 'W',
  /** 北风（北圈） */
  North = 'N',
}

/** 玩家性别（决定使用男声还是女声语音包） */
export enum PlayerGender {
  /** 男生 */
  Male = 'male',
  /** 女生 */
  Female = 'female',
}

export enum ClientActionType {
  /** 摸牌 */
  Draw = 'draw',
  /** 杠后补牌 */
  DrawReplacement = 'draw-replacement',
  /** 补花摸牌 */
  ReplaceFlower = 'replace-flower',
  /** 打出花牌 */
  DiscardFlower = 'discard-flower',
  /** 打出一张手牌 */
  Discard = 'discard',
  /** 响应他人打出的牌（吃/碰/杠/胡） */
  ClaimDiscard = 'claim-discard',
  /** 放弃响应 */
  PassClaim = 'pass-claim',
  /** 暗杠 */
  DeclareConcealedKong = 'declare-concealed-kong',
  /** 加杠 */
  DeclareAddedKong = 'declare-added-kong',
  /** 自摸和牌 */
  DeclareSelfDraw = 'declare-self-draw',
  /** 抢杠和牌 */
  ClaimAddedKongWin = 'claim-added-kong-win',
  /** 宣言听牌（打出指定手牌并进入听牌状态） */
  DeclareTing = 'declare-ting',
}

export enum RoundPhase {
  /** 等待当前玩家出牌 */
  Discard = 'discard',
  /** 等待当前玩家摸牌 */
  Draw = 'draw',
  /** 等待杠后补牌 */
  Replacement = 'replacement',
  /** 等待处理花牌（补花/打花） */
  Flower = 'flower',
  /** 等待玩家响应打牌或加杠 */
  Claim = 'claim',
  /** 本局已结束 */
  Finished = 'finished',
}

export enum ClaimKind {
  /** 吃 */
  Chow = 'chow',
  /** 碰 */
  Pung = 'pung',
  /** 杠 */
  Kong = 'kong',
  /** 和牌 */
  Win = 'win',
}

export enum MeldKind {
  /** 顺子副露 */
  Chow = 'chow',
  /** 刻子副露 */
  Pung = 'pung',
  /** 杠子副露 */
  Kong = 'kong',
}

/** 分析库 McrDeclaredMeld 的副露类型 */
export enum DeclaredMeldKind {
  /** 顺子 */
  Sequence = 'sequence',
  /** 刻子 */
  Triplet = 'triplet',
  /** 杠子 */
  Kong = 'kong',
}

export enum MeldExposure {
  /** 明副露 */
  Melded = 'melded',
  /** 暗副露（暗杠） */
  Concealed = 'concealed',
}

export enum ClaimWindowKind {
  /** 打牌后的响应窗口 */
  Discard = 'discard',
  /** 加杠后的抢杠窗口 */
  AddedKong = 'added-kong',
}

/** 回合来源（对应规则库 turnSource 字符串字面量联合） */
export enum TurnSource {
  /** 开局发牌 */
  Deal = 'deal',
  /** 牌墙摸牌 */
  Wall = 'wall',
  /** 补花后补牌 */
  FlowerReplacement = 'flower-replacement',
  /** 杠后补牌 */
  KongReplacement = 'kong-replacement',
  /** 吃碰杠响应后获得回合 */
  Claim = 'claim',
}

export enum WinMethod {
  /** 自摸 */
  SelfDraw = 'self-draw',
  /** 点和（和他人打出的牌） */
  Discard = 'discard',
}

export enum HandOutcome {
  /** 有人和牌 */
  Win = 'win',
  /** 流局 */
  Draw = 'draw',
}

export enum RuleEventType {
  /** 摸牌事件 */
  TileDrawn = 'tile-drawn',
  /** 打牌事件 */
  TileDiscarded = 'tile-discarded',
  /** 打出花牌事件 */
  FlowerDiscarded = 'flower-discarded',
  /** 补花事件 */
  FlowerReplaced = 'flower-replaced',
  /** 开启响应窗口 */
  ClaimWindowOpened = 'claim-window-opened',
  /** 提交响应 */
  ClaimResponseSubmitted = 'claim-response-submitted',
  /** 响应结算完成 */
  ClaimResolved = 'claim-resolved',
  /** 声明副露（吃/碰/杠） */
  MeldDeclared = 'meld-declared',
  /** 和牌 */
  HandWon = 'hand-won',
  /** 流局 */
  HandDrawn = 'hand-drawn',
}

export enum ProgressAction {
  /** 下一步为摸牌 */
  Draw = 'draw',
  /** 下一步为出牌 */
  Discard = 'discard',
}

export enum ErrorCode {
  /** 请求报文格式错误 */
  BadMessage = 'BAD_MESSAGE',
  /** 客户端与服务端协议版本不一致 */
  VersionMismatch = 'VERSION_MISMATCH',
  /** 房间不存在或已销毁 */
  RoomNotFound = 'ROOM_NOT_FOUND',
  /** 房间人数已满 */
  RoomFull = 'ROOM_FULL',
  /** 房间正在对局中 */
  RoomInProgress = 'ROOM_IN_PROGRESS',
  /** 房间尚未就绪 */
  RoomNotReady = 'ROOM_NOT_READY',
  /** 玩家人数不足 */
  NotEnoughPlayers = 'NOT_ENOUGH_PLAYERS',
  /** 用户已在其他房间中 */
  AlreadyInRoom = 'ALREADY_IN_ROOM',
  /** 用户不在房间中 */
  NotInRoom = 'NOT_IN_ROOM',
  /** 非房主无权操作 */
  NotHost = 'NOT_HOST',
  /** 仍有玩家未准备 */
  PlayersNotReady = 'PLAYERS_NOT_READY',
  /** 身份凭证无效 */
  InvalidCredentials = 'INVALID_CREDENTIALS',
  /** 未轮到当前玩家操作 */
  NotYourTurn = 'NOT_YOUR_TURN',
  /** 动作不符合规则 */
  InvalidAction = 'INVALID_ACTION',
  /** 对局尚未开始 */
  GameNotStarted = 'GAME_NOT_STARTED',
  /** 对局已经开始 */
  AlreadyStarted = 'ALREADY_STARTED',
  /** 客户端视图已过期 */
  StaleView = 'STALE_VIEW',
  /** 玩家身份与座位不匹配 */
  PlayerMismatch = 'PLAYER_MISMATCH',
  /** 请求过于频繁 */
  RateLimited = 'RATE_LIMITED',
  /** 服务端内部错误 */
  InternalError = 'INTERNAL_ERROR',
  /** 动作所属牌局已过期 */
  StaleRound = 'stale-round',
  /** 本地规则拒绝的动作 */
  LocalInvalidAction = 'invalid-action',
  /** 请求或操作超时 */
  Timeout = 'timeout',
  /** 连接已断开 */
  ConnectionLost = 'connection-lost',
  /** 当前处于离线状态 */
  Offline = 'offline',
  /** 尚未连接或已断开 */
  Disconnected = 'DISCONNECTED',
}

export enum ClientMessageType {
  /** 上报设备身份标识 */
  Identify = 'identify',
  /** 创建房间 */
  CreateRoom = 'create_room',
  /** 加入房间 */
  JoinRoom = 'join_room',
  /** 重连恢复对局 */
  Reconnect = 'reconnect',
  /** 离开房间 */
  LeaveRoom = 'leave_room',
  /** 切换准备状态 */
  Ready = 'ready',
  /** 房主开始对局 */
  StartGame = 'start_game',
  /** 确认换风调座（二次确认后进入新牌局） */
  ConfirmWindSwap = 'confirm_wind_swap',
  /** 首次开局随机定风弹窗关闭回执 */
  WindRevealDone = 'wind_reveal_done',
  /** 提交牌局动作 */
  Action = 'action',
  /** 请求房间列表 */
  ListRooms = 'list_rooms',
  /** 局域网发现服务端 */
  Discover = 'discover',
  /** 请求重新同步牌局状态 */
  Resync = 'resync',
}

export enum ServerMessageType {
  /** 房间列表 */
  RoomList = 'room_list',
  /** 创建房间结果 */
  RoomCreated = 'room_created',
  /** 加入房间结果 */
  RoomJoined = 'room_joined',
  /** 离开房间通知 */
  RoomLeft = 'room_left',
  /** 等待房间状态 */
  RoomState = 'room_state',
  /** 玩家牌局视图 */
  PlayerView = 'player_view',
  /** 动作执行结果 */
  ActionResult = 'action_result',
  /** 牌局规则事件 */
  GameEvent = 'game_event',
  /** 服务端错误 */
  Error = 'error',
}

export enum AppMode {
  /** 本地单机规则模式 */
  Local = 'local',
  /** 联机服务端模式 */
  Remote = 'remote',
}

export enum AppRoute {
  /** 联机大厅路由 */
  Lobby = 'lobby',
  /** 牌桌路由 */
  Game = 'game',
}

export enum ConnectionStatus {
  /** 尚未开始连接 */
  Idle = 'idle',
  /** 正在连接 */
  Connecting = 'connecting',
  /** 已连接 */
  Connected = 'connected',
  /** 正在重连 */
  Reconnecting = 'reconnecting',
  /** 离线 */
  Offline = 'offline',
}

export enum TransportState {
  /** 连接已关闭 */
  Closed = 'closed',
  /** 连接中 */
  Connecting = 'connecting',
  /** 连接已打开 */
  Open = 'open',
  /** 正在关闭 */
  Closing = 'closing',
}

export enum AudioCue {
  /** 选中牌音效 */
  Select = 'select',
  /** 摸牌/补牌音效 */
  Draw = 'draw',
  /** 打牌音效 */
  Discard = 'discard',
  /** 吃/碰/杠音效 */
  Meld = 'meld',
  /** 和牌音效 */
  Win = 'win',
  /** 过牌音效 */
  Pass = 'pass',
  /** 错误提示音效 */
  Error = 'error',
  /** 配牌/开局音效 */
  Deal = 'deal',
}

/** 语音包分类（人工确认后的声音类型） */
export enum VoiceKind {
  /** 男生叫牌 */
  MaleCall = 'male-call',
  /** 女生叫牌 */
  FemaleCall = 'female-call',
  /** 男生台词 */
  MaleLine = 'male-line',
  /** 女生台词 */
  FemaleLine = 'female-line',
  /** 系统音 */
  System = 'system',
  /** 音效 */
  Sfx = 'sfx',
  /** 其他 */
  Other = 'other',
  /** 未分类 */
  Untyped = 'untyped',
}

/** 叫牌动作（吃碰杠胡之外还包含自摸/听牌/补花/流局） */
export enum VoiceAction {
  Chow = 'chow',
  Pung = 'pung',
  Kong = 'kong',
  Win = 'win',
  SelfDraw = 'self-draw',
  Ting = 'ting',
  ReplaceFlower = 'replace-flower',
  DrawHand = 'draw-hand',
}

/** 台词子类 */
export enum VoiceLine {
  /** 听牌宣言 */
  DeclareTing = 'declare-ting',
  /** 催人快打 */
  Hurry = 'hurry',
  /** 再来一局 */
  Rematch = 'rematch',
  /** 离开/告别 */
  Leave = 'leave',
  /** 打招呼 */
  Greet = 'greet',
  /** 夸赞 */
  Praise = 'praise',
  /** 断线吐槽 */
  Disconnect = 'disconnect',
  /** 闲聊/其他台词 */
  Chat = 'chat',
}

/** 系统音语义 */
export enum SystemSound {
  Shuffle = 'shuffle',
  Dice = 'dice',
  RoundStart = 'round-start',
  Ranking = 'ranking',
  Achievement = 'achievement',
  Penalty = 'penalty',
  Trade = 'trade',
  Tray = 'tray',
  UiButton = 'ui-button',
  UiSelect = 'ui-select',
  UiSort = 'ui-sort',
  Timer = 'timer',
  UiClick = 'ui-click',
  GameOver = 'game-over',
  Score = 'score',
  Badge = 'badge',
  Rank = 'rank',
  Unknown = 'unknown',
}

/** 语音库语种（含通用音效） */
export enum VoiceDialect {
  Mandarin = 'mandarin',
  Sichuan = 'sichuan',
  Cantonese = 'cantonese',
  Wuhan = 'wuhan',
  Changsha = 'changsha',
  Sfx = 'sfx',
}

export enum TileSuit {
  /** 万子 */
  Characters = 'm',
  /** 筒子 */
  Dots = 'p',
  /** 条子 */
  Bamboo = 's',
}

export enum HonorFace {
  /** 东风 */
  East = 'E',
  /** 南风 */
  South = 'S',
  /** 西风 */
  West = 'W',
  /** 北风 */
  North = 'N',
  /** 红中 */
  Red = 'C',
  /** 发财 */
  Green = 'F',
  /** 白板 */
  White = 'P',
}

export enum FlowerFace {
  /** 春 */
  Spring = 'spring',
  /** 夏 */
  Summer = 'summer',
  /** 秋 */
  Autumn = 'autumn',
  /** 冬 */
  Winter = 'winter',
  /** 梅 */
  Plum = 'plum',
  /** 兰 */
  Orchid = 'orchid',
  /** 菊 */
  Chrysanthemum = 'chrysanthemum',
  /** 竹 */
  Bamboo = 'bamboo',
}

export enum TileSpecialFace {
  /** 牌背 */
  Back = 'back',
}

export enum TileZone {
  /** 自己的手牌区 */
  Hand = 'hand',
  /** 牌墙区 */
  Wall = 'wall',
  /** 牌河区 */
  River = 'river',
  /** 副露区 */
  Meld = 'meld',
  /** 其他玩家手牌区 */
  OtherHand = 'otherHand',
  /** 花牌区 */
  Flower = 'flower',
}

/** 打出一张即可听牌时，立体菱形标识放在牌体（六面体）的哪一面 */
export enum TingMarkerPlacement {
  /** 正面（牌面） */
  Front = 'front',
  /** 背面（牌背） */
  Back = 'back',
  /** 上面 */
  Top = 'top',
  /** 下面 */
  Bottom = 'bottom',
  /** 左侧面 */
  Left = 'left',
  /** 右侧面 */
  Right = 'right',
}

export enum WinEventSource {
  /** 摸牌自摸（牌墙） */
  Wall = 'wall',
  /** 杠后补牌自摸 */
  KongReplacement = 'kong-replacement',
  /** 补花后补牌自摸 */
  FlowerReplacement = 'flower-replacement',
  /** 和他人打出的牌（点炮） */
  Discard = 'discard',
  /** 抢杠和牌 */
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

export enum AnalysisRejectReason {
  /** 不足起胡番数 */
  BelowMinimum = 'below-minimum',
}

export enum AudioContextState {
  /** 音频上下文挂起 */
  Suspended = 'suspended',
}

export enum AudioWave {
  /** 正弦波 */
  Sine = 'sine',
  /** 三角波 */
  Triangle = 'triangle',
  /** 锯齿波 */
  Sawtooth = 'sawtooth',
}

export enum AudioFilterType {
  /** 带通滤波 */
  Bandpass = 'bandpass',
}

export enum ActionSource {
  /** 玩家手动操作 */
  Human = 'human',
  /** 机器人操作 */
  Bot = 'bot',
  /** 自动流程操作 */
  Auto = 'auto',
}

/** 操作按钮精灵图资源标识 */
export enum ActionSprite {
  Chi = 'chi',
  Pung = 'pung',
  Kong = 'kong',
  Win = 'win',
  Pass = 'pass',
  Cancel = 'cancel',
  Ting = 'ting',
  Ink = 'ink',
}

/** 牌桌桌布主题 */
export enum FeltTheme {
  /** 黛蓝锦绒（默认） */
  Indigo = 'indigo',
  /** 松烟墨玉 */
  Ink = 'ink',
  /** 朱砂宫绒 */
  Cinnabar = 'cinnabar',
}

export enum ToastTone {
  /** 普通提示 */
  Info = 'info',
  /** 错误提示 */
  Error = 'error',
  /** 醒目标识提示（玩家离开等需要立即注意的提示） */
  Alert = 'alert',
}

export enum FanDisplayName {
  /** 旧称“四风会” */
  FourWindsLegacy = '四风会',
  /** 规范化名称“大四喜” */
  FourWinds = '大四喜',
  /** 旧称“小四风会” */
  SmallFourWindsLegacy = '小四风会',
  /** 规范化名称“小四喜” */
  SmallFourWinds = '小四喜',
}

export enum ActionTone {
  /** 主操作按钮 */
  Primary = 'primary',
  /** 次要/幽灵按钮 */
  Ghost = 'ghost',
  /** 成功状态按钮 */
  Success = 'success',
  /** 警示/强调按钮 */
  Amber = 'amber',
  /** 危险操作按钮 */
  Danger = 'danger',
  /** 和牌操作按钮 */
  Win = 'win',
}

export function isWind(value: unknown): value is Wind {
  return typeof value === 'string' && (Object.values(Wind) as string[]).includes(value);
}

export function isBotLevel(value: unknown): value is BotLevel {
  return typeof value === 'string' && (Object.values(BotLevel) as string[]).includes(value);
}

export function isVoiceDialect(value: unknown): value is VoiceDialect {
  return typeof value === 'string' && (Object.values(VoiceDialect) as string[]).includes(value);
}
