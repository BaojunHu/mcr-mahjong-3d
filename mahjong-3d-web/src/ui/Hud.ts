import {
  DEFAULT_FELT_THEME,
  FELT_THEME_LABELS,
  FELT_THEME_ORDER,
  TING_MARKER_PLACEMENT_LABELS,
  TING_MARKER_PLACEMENT_OPTIONS,
  WIND_CHARS,
} from '../config';
import { MOCK_SCENARIOS } from '../debug/mockScenarios';
import { clearDebugLogs, debugLog, getDebugLogs, getDebugLogsText } from '../debug/debugLog';
import qrcode from 'qrcode-generator';
import type { GameSnapshot, LobbyState, RoomSummary, ScoreboardState } from '../net/protocol';
import type { MatchHistoryPlayer, MatchHistoryRecord } from '../game/matchHistory';
import {
  ActionSprite,
  ActionTone,
  AppMode,
  AppRoute,
  BotLevel,
  ConnectionStatus,
  FeltTheme,
  HandOutcome,
  PlayerGender,
  PlayerPresence,
  RoomStatus,
  RoundPhase,
  SystemSound,
  TingMarkerPlacement,
  ToastTone,
  VoiceDialect,
  Wind,
  WinMethod,
} from '../net/enums';
import { ACTION_SPRITE_ALT, ACTION_SPRITE_SRC } from './actionSprites';
import {
  copyNativeClipboard,
  getNativeLogsText,
  getNativeUpdateState,
  getNativeVersionInfo,
  installNativeUpdate,
  isNativeUpdateSupported,
  markNativeUpdatePromptShown,
  onNativeUpdateEvent,
  requestNativeUpdateCheck,
  resolveServerHttpOrigin,
  resolveShareUrl,
  saveNativeLogFile,
  type NativeUpdateState,
} from '../net/nativeHost';
import { PROTOCOL_VERSION, RULES_VERSION } from '../net/protocol';
import { getUiScale, isCompactUi } from './screenOrientation';
import { faceLabel, normalizeFanName } from '../rules/faces';
import { aggregateWinDeltas, allWinResults } from '../rules/ting';

/** 联机大厅每页房间数：矮屏 3 列 × 3 行正好一屏放下，房间再多也翻页而不是滚动 */
const LOBBY_PAGE_SIZE = 9;
/** 可选语音语种（通用音效不是人声语种，不放在选择项里） */
const VOICE_DIALECT_OPTIONS: ReadonlyArray<readonly [VoiceDialect, string]> = [
  [VoiceDialect.Mandarin, '普通话'],
  [VoiceDialect.Sichuan, '四川话'],
  [VoiceDialect.Cantonese, '广东话'],
  [VoiceDialect.Wuhan, '武汉话'],
  [VoiceDialect.Changsha, '长沙话'],
];
/** 首次进入等待房间页时加载层的最短展示时长（ms）与淡出时长（ms） */
const ROOM_LOADING_MIN_MS = 300;
const ROOM_LOADING_FADE_MS = 180;

/** 对局记录中的和牌者 id 集合（兼容单家与一炮多响） */
function historyWinnerIds(record: MatchHistoryRecord): Set<string> {
  if (record.winners && record.winners.length > 0) {
    return new Set(record.winners.map((winner) => winner.id));
  }
  return record.winnerId ? new Set([record.winnerId]) : new Set();
}

/** 对局记录的和牌摘要文本（一炮多响时列出全部和牌者与各自番数） */
function historyWinSummary(record: MatchHistoryRecord): string {
  if (record.winners && record.winners.length > 1) {
    return `${record.winners.map((winner) => winner.name).join('、')} 一炮多响 · ${record.winners
      .map((winner) => winner.totalFan)
      .join('/')} 番`;
  }
  const method = record.winMethod === WinMethod.SelfDraw ? '自摸' : '点和';
  return `${record.winnerName ?? '玩家'} ${method} · ${record.totalFan} 番`;
}

export interface ActionTileIcon {
  src: string;
  alt: string;
}

/** 结算画面「和牌牌组」展示用：一组牌的缩略图，highlight 标记和牌张 */
export interface ResultHandGroup {
  label: string;
  tiles: Array<{ src: string; alt: string; highlight?: boolean }>;
}

/** 剩余牌弹窗展示用：牌墙剩余牌（保持原始顺序） */
export interface RemainingWallTileIcon {
  face: string;
  alt: string;
  src: string;
}

export interface ActionButton {
  key: string;
  label: string;
  /** 使用精灵图替代文字 label 显示 */
  sprite?: ActionSprite;
  /** 只显示牌面缩略图（如多种吃法选项），不显示文字 */
  tileOnly?: boolean;
  sublabel?: string;
  tiles?: ActionTileIcon[];
  tone?: ActionTone;
  disabled?: boolean;
  title?: string;
  /** 鼠标悬浮在按钮上时触发，用于 3D 手牌预览 */
  onHoverChange?: (hovering: boolean) => void;
  onClick: () => void;
}

export interface TingHintView {
  face: string;
  src: string;
  fanText: string;
  remaining: number;
  /** 是否满足当前起胡番数（可宣言听牌） */
  qualified: boolean;
}

/** 打出一张即可听牌的手牌提示：记录该牌以及打出后可以和的牌 */
export interface TingDiscardHintView {
  tileId: string;
  waits: TingHintView[];
}

/** 对手听牌后挂在其座位一侧的小标识 */
export interface SeatTingMark {
  playerId: string;
  x: number;
  y: number;
}

export interface HudUpdate {
  snapshot: GameSnapshot | null;
  selectedTileId: string | null;
  buttons: ActionButton[];
  /** 吃法牌组选项：独立显示在自己手牌正上方 */
  tileButtons: ActionButton[];
  hint: string;
  turnText: string;
  modeText: string;
  pending: boolean;
  anchor: { x: number; y: number };
  /** 自己手牌行左右边界与上边缘 x/y 坐标（操作区靠右并超出牌组右侧） */
  handLeftX: number;
  handRightX: number;
  handTopY: number;
  /** 自己手牌行中心 y 坐标（与听牌按钮垂直对齐） */
  handRowY: number;
  /** 自己这侧牌桌右外边缘 x 坐标（听牌控件放在桌外边缘） */
  tableRightEdgeX: number;
  tingHints: TingHintView[];
  /** 打出一张即可听牌的手牌及对应可和牌张 */
  discardTingHints: TingDiscardHintView[];
  /** 当前选中手牌的屏幕锚点（本地画布坐标，用于定位听牌气泡） */
  discardTingAnchor: { x: number; y: number } | null;
  notice?: string;
  /** 当前是否轮到自己在出牌阶段（用于持续高亮轮次提示与底部提示条） */
  myTurn: boolean;
  /** 对手听牌标识的屏幕坐标 */
  seatTingMarks: SeatTingMark[];
}

export interface PortEntry {
  seq: number;
  type: string;
  summary: string;
  json: string;
}

export interface WindSwapEntry {
  wind: string;
  name: string;
  isDealer: boolean;
  /** 是否为当前玩家自己（弹窗中高亮显示） */
  isSelf?: boolean;
  /** 换风确认弹窗中该玩家是否已确认（机器人视为自动确认） */
  confirmed?: boolean;
}

export interface WindSwapConfirmOptions {
  entries: WindSwapEntry[];
  confirmedCount?: number;
  requiredCount?: number;
  selfConfirmed?: boolean;
  onConfirm?: () => void;
  /** 首次开局随机风向：只复用换风翻牌动画，不显示确认按钮，动画结束后自动收起 */
  revealOnly?: boolean;
  /** 首次随机定风弹窗关闭（自动收起或被替换/隐藏）后的回调 */
  onRevealClosed?: () => void;
}

interface WindSwapTileRefs {
  item: HTMLElement;
  flip: HTMLElement;
  front: HTMLElement;
  wind: string;
}

/** 换风弹窗：弹出后停留多久再开始翻牌（ms） */
const WIND_SWAP_HOLD_MS = 1000;
/** 换风弹窗：疯狂切换时每一步的间隔（ms） */
const WIND_SWAP_STEP_MS = 115;
/** 换风弹窗：各座位开始翻牌的错峰间隔（ms） */
const WIND_SWAP_STAGGER_MS = 80;
/** 首次开局换风揭晓动画结束后停留多久自动收起（ms） */
const WIND_SWAP_REVEAL_HOLD_MS = 2000;
const WIND_SWAP_CHAR_LIST: readonly Wind[] = [Wind.East, Wind.South, Wind.West, Wind.North];

export type RoomWind = Wind;

export interface RoomFormSettings {
  requireEightFan: boolean;
  roundWind: Wind;
  botLevel?: BotLevel;
  feltTheme: FeltTheme;
  /** 是否开启音效（默认关闭） */
  soundEnabled?: boolean;
  /** 本机语音语种（仅影响自己听到的语音） */
  voiceDialect?: VoiceDialect;
}

export interface HudCallbacks {
  onConfirmResult: () => void;
  onStartNextRound: () => void;
  onCreateRoom: () => void;
  onStartRoom: (settings: RoomFormSettings) => void;
  onCancelRoomSettings: () => void;
  onLoadMock: (id: string) => void;
  onResumeBots: () => void;
  onToggleMute: () => void;
  /** 打开个人设置（音效/桌布，仅影响自己） */
  onOpenPersonalSettings: () => void;
  onPersonalSoundChange: (enabled: boolean) => void;
  onPersonalFeltThemeChange: (theme: FeltTheme) => void;
  onClearPort: () => void;
  onOpenLobby: () => void;
  onCloseLobby: () => void;
  onRefreshRooms: () => void;
  onJoinRoom: (roomId: string) => void;
  onReadyRoom: () => void;
  onStartGame: () => void;
  onLeaveRoom: () => void;
  onPlayerNameChange: (name: string) => void;
  onPlayerGenderChange: (gender: PlayerGender) => void;
  onVoiceDialectChange: (dialect: VoiceDialect) => void;
  /** 调试：调整镜头视线与桌面的倾角（度）；传 null 恢复默认 */
  onCameraElevationChange: (deg: number | null) => void;
  /** 当前生效的视线与桌面倾角（度） */
  getCameraElevationDeg: () => number;
  /** 调试：调整自家未公开手牌的倾角（度）；传 null 恢复默认 */
  onHandTiltChange: (deg: number | null) => void;
  /** 当前自家未公开手牌倾角（度） */
  getHandTiltDeg: () => number;
  /** 调试：调整已打出牌的大小百分比（50~100，100 为 9 张 × 3 排的最大牌面）；传 null 恢复默认 */
  onRiverSizeChange: (percent: number | null) => void;
  /** 当前已打出牌大小百分比 */
  getRiverSizePercent: () => number;
  /** 调试：调整终局翻开牌（对局结束后桌心全部翻开的牌）大小百分比（50~200）；传 null 恢复默认 */
  onRevealSizeChange: (percent: number | null) => void;
  /** 当前终局翻开牌大小百分比 */
  getRevealSizePercent: () => number;
  /** 调试：调整中央转盘大小百分比（80~200，100 为原始尺寸）；传 null 恢复默认 */
  onCenterPlateSizeChange: (percent: number | null) => void;
  /** 当前中央转盘大小百分比 */
  getCenterPlateSizePercent: () => number;
  /** 调试：设置打牌听牌提示菱形标识在牌体（六面体）上的放置面；传 null 恢复默认 */
  onTingMarkerPlacementChange: (placement: TingMarkerPlacement | null) => void;
  /** 当前菱形标识放置位置 */
  getTingMarkerPlacement: () => TingMarkerPlacement;
  /** 界面音效（按钮点击 / 弹窗 / 记分板等） */
  onUiSound: (sound: SystemSound) => void;
  /** 打开最外层个人中心（对局记录） */
  onOpenPersonalCenter: () => void;
  /** 取某张牌面的缩略图（个人中心展示和牌牌组） */
  getTileThumbnail: (face: string) => string | undefined;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const ROLE_BY_INDEX = ['你', '下家', '对家', '上家'];
const TING_BULB_SVG = (id: string): string => `
  <svg class="ting-bulb" viewBox="0 0 64 64" aria-hidden="true">
    <defs>
      <radialGradient id="tingHalo-${id}" cx="50%" cy="44%" r="52%">
        <stop offset="0%" stop-color="#fffbd8" stop-opacity="0.95"/>
        <stop offset="42%" stop-color="#ffd869" stop-opacity="0.48"/>
        <stop offset="100%" stop-color="#ffb52e" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="tingGlass-${id}" cx="40%" cy="32%" r="68%">
        <stop offset="0%" stop-color="#fffef6"/>
        <stop offset="32%" stop-color="#fff4bd"/>
        <stop offset="68%" stop-color="#ffd35c"/>
        <stop offset="100%" stop-color="#ef9a1c"/>
      </radialGradient>
      <linearGradient id="tingBase-${id}" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#f6ead0"/>
        <stop offset="45%" stop-color="#b99d76"/>
        <stop offset="100%" stop-color="#6f5739"/>
      </linearGradient>
      <linearGradient id="tingFilament-${id}" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#fffdf0"/>
        <stop offset="100%" stop-color="#ffd35c"/>
      </linearGradient>
    </defs>
    <circle class="bulb-halo" cx="32" cy="29" r="30" fill="url(#tingHalo-${id})"/>
    <g class="bulb-rays" stroke="#ffcf5a" stroke-width="2.2" stroke-linecap="round">
      <path d="M32 3.5v5"/>
      <path d="M10.5 11l3.8 3.8"/>
      <path d="M53.5 11l-3.8 3.8"/>
      <path d="M4 29h5"/>
      <path d="M60 29h-5"/>
    </g>
    <path class="bulb-glass" d="M32 11c-9 0-16 6.8-16 15.2 0 5.1 2.5 9 5.4 11.7 1.5 1.4 2.5 3 2.9 5.1h15.4c.4-2.1 1.4-3.7 2.9-5.1 2.9-2.7 5.4-6.6 5.4-11.7C48 17.8 41 11 32 11Z" fill="url(#tingGlass-${id})" stroke="#b47616" stroke-width="1.5"/>
    <path d="M23 22.5c1.6-4 4.9-6.4 9-6.4" fill="none" stroke="#fffce9" stroke-width="2.2" stroke-linecap="round" opacity="0.8"/>
    <path class="bulb-filament" d="M25 34c1.4-6.3 4.4-6.3 5.8 0s4.4 6.3 5.8 0" fill="none" stroke="url(#tingFilament-${id})" stroke-width="2.3" stroke-linecap="round"/>
    <path d="M32 26v6.2" fill="none" stroke="#ffe07a" stroke-width="1.6" stroke-linecap="round"/>
    <rect x="24.6" y="43" width="14.8" height="3.4" rx="1.7" fill="url(#tingBase-${id})"/>
    <rect x="25.8" y="47" width="12.4" height="3" rx="1.5" fill="url(#tingBase-${id})"/>
    <rect x="27.3" y="50.6" width="9.4" height="2.8" rx="1.4" fill="#8b7050"/>
    <path d="M29.4 54.2h5.2" stroke="#6b5335" stroke-width="2" stroke-linecap="round"/>
  </svg>`;

function spriteImage(sprite: ActionSprite, className: string): HTMLImageElement {
  const img = new Image();
  img.src = ACTION_SPRITE_SRC[sprite];
  img.alt = ACTION_SPRITE_ALT[sprite];
  img.className = className;
  img.draggable = false;
  return img;
}

const BOT_LEVEL_LABELS: Record<BotLevel, string> = {
  [BotLevel.Easy]: '简单',
  [BotLevel.Normal]: '普通',
  [BotLevel.Hard]: '困难',
};

export class Hud {
  private readonly root: HTMLElement;
  private readonly callbacks: HudCallbacks;

  private readonly pillRound: HTMLElement;
  private readonly pillWall: HTMLElement;
  private readonly btnMute: HTMLButtonElement;
  private readonly btnPort: HTMLButtonElement;
  private readonly playerList: HTMLElement;
  private readonly tingHint: HTMLElement;
  private readonly tingList: HTMLElement;
  private readonly tingDock: HTMLElement;
  private readonly tingFab: HTMLButtonElement;
  private readonly tingFabCount: HTMLElement;
  private readonly discardTingBubble: HTMLElement;
  private readonly discardTingBubbleList: HTMLElement;
  private discardTingBubbleKey = '';
  private tingOpen = false;
  private tingHasHints = false;
  private tingHideTimer: number | null = null;
  private lastPointerType: 'mouse' | 'touch' = 'mouse';
  private readonly portPanel: HTMLElement;
  private readonly portStatus: HTMLElement;
  private readonly portLog: HTMLElement;
  private readonly turnCue: HTMLElement;
  private turnCueTimer: number | null = null;
  private readonly actionDock: HTMLElement;
  private readonly actionNotice: HTMLElement;
  private readonly actionRow: HTMLElement;
  /** 自己手牌行上边缘的屏幕 y 坐标（本地画布坐标），用于让操作区与听牌气泡跟随手牌 */
  private handTopY: number | null = null;
  private readonly tileDock: HTMLElement;
  private readonly tileRow: HTMLElement;
  private readonly modal: HTMLElement;
  private readonly modalKicker: HTMLElement;
  private readonly modalTitle: HTMLElement;
  private readonly modalTags: HTMLElement;
  private readonly modalBadgeValue: HTMLElement;
  private readonly modalBadgeLabel: HTMLElement;
  private readonly modalBadgeUnit: HTMLElement;
  private readonly resultTopFan: HTMLElement;
  private readonly resultTopFanName: HTMLElement;
  private readonly resultTopFanPts: HTMLElement;
  private readonly resultHandSec: HTMLElement;
  private readonly resultHandSub: HTMLElement;
  private readonly resultHandGroups: HTMLElement;
  private readonly fanSec: HTMLElement;
  private readonly fanSub: HTMLElement;
  private readonly fanList: HTMLElement;
  private readonly settleSec: HTMLElement;
  private readonly settleSub: HTMLElement;
  private readonly settleList: HTMLElement;
  private readonly drawEmpty: HTMLElement;
  private readonly modalAgain: HTMLButtonElement;
  private readonly modalRemaining: HTMLButtonElement;
  private readonly modalLeave: HTMLButtonElement;
  private readonly remainingModal: HTMLElement;
  private readonly remainingSub: HTMLElement;
  private readonly remainingGrid: HTMLElement;
  private readonly remainingEmpty: HTMLElement;
  private remainingTiles: RemainingWallTileIcon[] = [];
  private readonly btnLeaveMatch: HTMLButtonElement;
  private readonly confirmModal: HTMLElement;
  private readonly confirmTitle: HTMLElement;
  private readonly confirmMessage: HTMLElement;
  private readonly confirmOk: HTMLButtonElement;
  private readonly confirmCancel: HTMLButtonElement;
  private confirmOnOk: (() => void) | null = null;
  private confirmOnCancel: (() => void) | null = null;
  private readonly toast: HTMLElement;
  private readonly roomModal: HTMLElement;
  private readonly roomTitle: HTMLElement;
  private readonly roomSub: HTMLElement;
  private readonly roomStartBtn: HTMLButtonElement;
  private readonly personalModal: HTMLElement;
  private readonly personalSound: HTMLInputElement;
  private readonly personalFeltButtons: HTMLButtonElement[] = [];
  private personalFeltTheme: FeltTheme = DEFAULT_FELT_THEME;
  private readonly lobbyModal: HTMLElement;
  private readonly lobbyPersonal: HTMLButtonElement;
  private readonly lobbyClose: HTMLButtonElement;
  private readonly lobbyShare: HTMLButtonElement;
  private readonly lobbyLeave: HTMLButtonElement;
  private readonly lobbyStatus: HTMLElement;
  private readonly shareModal: HTMLElement;
  private readonly shareSub: HTMLElement;
  private readonly shareQrImg: HTMLImageElement;
  private readonly shareLink: HTMLElement;
  private readonly logsModal: HTMLElement;
  private readonly logsSub: HTMLElement;
  private readonly logsCopyBtn: HTMLButtonElement;
  private readonly logsDownloadBtn: HTMLButtonElement;
  private readonly logsSendBtn: HTMLButtonElement;
  /** 当前弹窗里展示/复制的分享地址（原生壳内为局域网地址，普通浏览器为当前页地址） */
  private shareUrl = '';
  private readonly lobbyNameInput: HTMLInputElement;
  private readonly lobbyListView: HTMLElement;
  private readonly lobbyRoomView: HTMLElement;
  private readonly lobbyRoomList: HTMLElement;
  private readonly lobbyListCount: HTMLElement;
  private readonly lobbyPager: HTMLElement;
  private readonly lobbyPagerLabel: HTMLElement;
  private readonly lobbyPagerPrev: HTMLButtonElement;
  private readonly lobbyPagerNext: HTMLButtonElement;
  private lobbyRooms: RoomSummary[] = [];
  private lobbyPageIndex = 0;
  private readonly roomLoadingOverlay: HTMLElement;
  private readonly roomLoadingRoom: HTMLElement;
  private lobbyRoomVisibleId: string | null = null;
  private roomLoadingPendingRender = false;
  private roomLoadingStartedAt = 0;
  private roomLoadingSequence = 0;
  private roomLoadingTimer: number | null = null;
  private roomLoadingFadeTimer: number | null = null;
  private roomPendingRender: { state: LobbyState; selfId: string | null } | null = null;
  private readonly lobbyRoomCode: HTMLElement;
  private readonly lobbyRoomName: HTMLElement;
  private readonly lobbyCenterEmblem: HTMLElement;
  private readonly lobbyCompass: HTMLElement;
  private readonly lobbyCenterActionBtn: HTMLButtonElement;
  private lobbyCenterAction: 'start' | 'ready' | 'none' = 'none';
  private readonly lobbyWaitTitle: HTMLElement;
  private readonly lobbyWaitSub: HTMLElement;
  private readonly lobbySeats: HTMLElement[] = [];
  private readonly lobbyRoomHint: HTMLElement;
  private readonly personalCenterPage: HTMLElement;
  private readonly pcBackBtn: HTMLButtonElement;
  private readonly pcAvatar: HTMLElement;
  private readonly pcName: HTMLElement;
  private readonly pcMeta: HTMLElement;
  private readonly pcStatGames: HTMLElement;
  private readonly pcStatWins: HTMLElement;
  private readonly pcStatMaxFan: HTMLElement;
  private readonly pcVersionEnv: HTMLElement;
  private readonly pcVersionName: HTMLElement;
  private readonly pcVersionMeta: HTMLElement;
  private readonly pcUpdateBtn: HTMLButtonElement;
  private readonly pcUpdateStatus: HTMLElement;
  private readonly updateModal: HTMLElement;
  private readonly updateTitle: HTMLElement;
  private readonly updateSub: HTMLElement;
  private readonly updateBody: HTMLElement;
  private readonly updateActions: HTMLElement;
  private nativeUpdateState: NativeUpdateState | null = null;
  private pcUpdatePollTimer: number | null = null;
  private readonly pcRecordCount: HTMLElement;
  private readonly pcPager: HTMLElement;
  private readonly pcPagerLabel: HTMLElement;
  private readonly pcPagerPrev: HTMLButtonElement;
  private readonly pcPagerNext: HTMLButtonElement;
  private readonly pcListView: HTMLElement;
  private readonly pcDetailView: HTMLElement;
  private readonly pcRecordList: HTMLElement;
  private readonly pcDetailStage: HTMLElement;
  private pcRecords: MatchHistoryRecord[] = [];
  private pcProfile: { playerName: string; playerGender: PlayerGender | null } = {
    playerName: '',
    playerGender: null,
  };
  private pcPageIndex = 0;
  private pcSelectedRecordId: string | null = null;
  private readonly hudClock: HTMLElement;
  private hudClockTimer: number | null = null;
  private readonly scoreModal: HTMLElement;
  private readonly scorePanel: HTMLElement;
  private readonly scoreSubtitle: HTMLElement;
  private readonly scoreHandCount: HTMLElement;
  private readonly scoreCoreEmblem: HTMLElement;
  private readonly scoreCoreLabel: HTMLElement;
  private readonly scoreCoreHands: HTMLElement;
  private readonly scoreColLeft: HTMLElement;
  private readonly scoreColRight: HTMLElement;
  private readonly scoreLogCols: HTMLElement;
  private readonly scoreLogBody: HTMLElement;
  private scoreSignature = '';
  private scoreHistoryLength = -1;
  private lastSnapshot: GameSnapshot | null = null;
  private readonly mockModal: HTMLElement;
  private readonly mockNote: HTMLElement;
  private readonly pauseChip: HTMLButtonElement;
  private readonly roomEightFan: HTMLInputElement;
  private readonly roomWindButtons: HTMLButtonElement[] = [];
  private readonly roomBotLevelButtons: HTMLButtonElement[] = [];
  private readonly roomFeltButtons: HTMLButtonElement[] = [];
  private readonly roomSound: HTMLInputElement;
  private readonly genderButtons: HTMLButtonElement[] = [];
  private readonly voiceDialectButtons: HTMLButtonElement[] = [];
  private readonly roomVoiceDialectButtons: HTMLButtonElement[] = [];
  private readonly personalVoiceDialectButtons: HTMLButtonElement[] = [];
  private playerGender: PlayerGender | null = null;
  private voiceDialect: VoiceDialect = VoiceDialect.Mandarin;
  private roomVoiceDialect: VoiceDialect = VoiceDialect.Mandarin;
  private roomWind: Wind = Wind.East;
  private roomBotLevel: BotLevel = BotLevel.Easy;
  private roomFeltTheme: FeltTheme = DEFAULT_FELT_THEME;
  private toastTimer: number | null = null;
  private portOpen = window.innerWidth >= 1500;
  private readonly playerRows = new Map<
    string,
    {
      row: HTMLElement;
      badge: HTMLElement;
      name: HTMLElement;
      dealerTag: HTMLElement;
      dot: HTMLElement;
      score: HTMLElement;
    }
  >();
  private playerRowsOrder = '';
  /** 左侧玩家列表状态点：按玩家 id 记录在线/离线/离开 */
  private playerPresence: Record<string, PlayerPresence> = {};
  private readonly seatTingMarks = new Map<string, HTMLElement>();
  /** 操作按钮渲染日志：上一次按钮 key 签名、渲染序号与连续相同 key 的重建次数（定位「听」字闪烁） */
  private lastActionButtonKeys = '';
  private actionRenderSeq = 0;
  private sameActionRenderCount = 0;
  private resultVisible = false;
  private resultCountFrame = 0;
  private readonly windSwapOverlay: HTMLElement;
  private windSwapTimers: number[] = [];
  /** 首次随机定风弹窗关闭回调：弹窗隐藏或被新内容替换时触发一次 */
  private windRevealClosedCallback: (() => void) | null = null;
  /** 首次随机定风弹窗当前是否处于展示状态（用于诊断日志） */
  private windRevealPopupOpen = false;
  private readonly tableNextBar: HTMLElement;
  private readonly tableRemainingBtn: HTMLButtonElement;
  private readonly tableNextBtn: HTMLButtonElement;
  private readonly menuBtn: HTMLButtonElement;
  private readonly menuDrawer: HTMLElement;
  private readonly menuScrim: HTMLElement;
  private readonly viewDebugToggleBtn: HTMLButtonElement;
  private readonly viewDebugPanel: HTMLElement;
  private readonly viewDebugSlider: HTMLInputElement;
  private readonly viewDebugValue: HTMLElement;
  private readonly viewDebugHandSlider: HTMLInputElement;
  private readonly viewDebugHandValue: HTMLElement;
  private readonly viewDebugRiverSlider: HTMLInputElement;
  private readonly viewDebugRiverValue: HTMLElement;
  private readonly viewDebugRevealSlider: HTMLInputElement;
  private readonly viewDebugRevealValue: HTMLElement;
  private readonly viewDebugPlateSlider: HTMLInputElement;
  private readonly viewDebugPlateValue: HTMLElement;
  private readonly viewDebugMarkerValue: HTMLElement;
  private readonly viewDebugMarkerButtons = new Map<TingMarkerPlacement, HTMLButtonElement>();
  private menuOpen = false;
  private currentRoute: AppRoute | null = null;

  /** 联机大厅水墨主题动态背景：飘落墨点红瓣、山水视差与点击墨晕 */
  private startLobbyInkFx(host: HTMLElement): void {
    const bg = el('div', 'ink-lobby-bg');
    bg.setAttribute('aria-hidden', 'true');
    bg.innerHTML = `
      <i class="ink-wash w1"></i><i class="ink-wash w2"></i><i class="ink-wash w3"></i><i class="ink-wash w4"></i>
      <span class="ink-mist"></span>
      <svg class="ink-mountains" viewBox="0 0 1440 420" preserveAspectRatio="none">
        <g data-depth="0.4"><path d="M0 330 L120 240 L210 290 L330 180 L460 300 L580 230 L700 320 L840 190 L960 290 L1080 210 L1210 310 L1320 250 L1440 320 L1440 420 L0 420 Z" fill="rgba(64,86,78,.18)"/></g>
        <g data-depth="0.8"><path d="M0 380 L140 320 L260 356 L400 280 L540 366 L690 310 L820 372 L980 296 L1120 360 L1260 314 L1440 372 L1440 420 L0 420 Z" fill="rgba(42,52,46,.22)"/></g>
        <g data-depth="1.2"><path d="M0 420 L180 372 L340 398 L520 350 L700 402 L900 360 L1080 398 L1260 362 L1440 404 L1440 420 Z" fill="rgba(30,36,32,.3)"/></g>
      </svg>`;
    const canvas = document.createElement('canvas');
    canvas.className = 'ink-lobby-fx';
    bg.append(canvas);
    host.prepend(bg);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const DPR = Math.min((window.devicePixelRatio || 1) * getUiScale(), 2.5);
    let width = 0;
    let height = 0;
    const petals = Array.from({ length: 34 }, (_, i) => {
      const red = i % 5 === 0;
      return {
        fx: Math.random(),
        fy: Math.random(),
        r: 2 + Math.random() * 4,
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 0.02,
        vy: 0.12 + Math.random() * 0.32,
        vx: (Math.random() - 0.5) * 0.25,
        sway: Math.random() * Math.PI * 2,
        ss: 0.01 + Math.random() * 0.02,
        color: red ? [180, 59, 44] : [48, 44, 38],
        alpha: 0.18 + Math.random() * 0.28,
      };
    });
    let last = performance.now();
    const tick = (now: number): void => {
      if (host.classList.contains('hidden')) {
        // 大厅隐藏时不再按屏幕刷新率空转，低频轮询等待重新显示
        window.setTimeout(() => window.requestAnimationFrame(tick), 250);
        return;
      }
      window.requestAnimationFrame(tick);
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (w <= 0 || h <= 0) return;
      if (w !== width || h !== height) {
        width = w;
        height = h;
        canvas.width = Math.round(width * DPR);
        canvas.height = Math.round(height * DPR);
        ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      }
      const dt = Math.min(32, now - last) / 16.67;
      last = now;
      ctx.clearRect(0, 0, width, height);
      for (const p of petals) {
        p.sway += p.ss * dt;
        p.fx += ((p.vx + Math.sin(p.sway) * 0.35) * dt) / width;
        p.fy += (p.vy * dt) / height;
        p.rot += p.vr * dt;
        if (p.fy > 1.02) {
          p.fy = -0.02;
          p.fx = Math.random();
        }
        if (p.fx < -0.02) p.fx = 1.02;
        if (p.fx > 1.02) p.fx = -0.02;
        ctx.save();
        ctx.translate(p.fx * width, p.fy * height);
        ctx.rotate(p.rot);
        ctx.fillStyle = `rgba(${p.color[0]},${p.color[1]},${p.color[2]},${p.alpha})`;
        ctx.beginPath();
        ctx.ellipse(0, 0, p.r, p.r * 0.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    };
    window.requestAnimationFrame(tick);

    const groups = Array.from(bg.querySelectorAll<SVGGElement>('.ink-mountains g'));
    host.addEventListener('pointermove', (ev) => {
      const rect = host.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = (ev.clientX - rect.left) / rect.width - 0.5;
      const ny = (ev.clientY - rect.top) / rect.height - 0.5;
      for (const g of groups) {
        const depth = Number(g.dataset.depth ?? 1);
        g.style.transform = `translate(${(-nx * 18 * depth).toFixed(1)}px, ${(-ny * 6 * depth).toFixed(1)}px)`;
      }
    });
    host.addEventListener('pointerdown', (ev) => {
      const rect = host.getBoundingClientRect();
      const uiScale = getUiScale();
      const ripple = el('span', 'ink-ripple');
      ripple.style.left = `${(ev.clientX - rect.left) / uiScale}px`;
      ripple.style.top = `${(ev.clientY - rect.top) / uiScale}px`;
      host.append(ripple);
      window.setTimeout(() => ripple.remove(), 820);
    });
  }

  constructor(root: HTMLElement, callbacks: HudCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.root.innerHTML = '';

    // 统一界面点击音：所有按钮按下时播放一次（牌桌画布上的点击不计入）
    this.root.addEventListener('pointerdown', (ev) => {
      const target = ev.target instanceof Element ? ev.target.closest('button') : null;
      if (!target || (target as HTMLButtonElement).disabled) return;
      this.callbacks.onUiSound(SystemSound.UiClick);
    });

    // 视口/横竖屏尺寸变化时重新适配当前打开的弹窗，保证一屏完整展示且不出现滚动条
    window.addEventListener('resize', () => this.refitOpenDialogs());

    // 顶栏
    const topbar = el('header', 'topbar panel');
    const brand = el('div', 'brand');
    const mark = el('span', 'brand-mark', '麻');
    const brandText = el('div', 'brand-text');
    const title = el('h1', 'brand-title');
    title.append('国标麻将', el('em', 'brand-em', '3D'));
    const sub = el('p', 'brand-sub', 'MCR · 81 番');
    brandText.append(title, sub);
    brand.append(mark, brandText);

    const status = el('div', 'top-status');
    this.pillRound = el('span', 'pill', '圈风 东');
    this.pillWall = el('span', 'pill', '牌墙 89');
    status.append(this.pillRound, this.pillWall);

    // 左上角返回按钮：离开牌桌
    const backBtn = el('button', 'hud-fab back-fab', '');
    backBtn.type = 'button';
    backBtn.title = '离开牌桌';
    backBtn.setAttribute('aria-label', '离开牌桌');
    backBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    backBtn.addEventListener('click', () => this.callbacks.onLeaveRoom());

    // 抽屉式主菜单：低频入口全部收进抽屉，顶栏只保留菜单按钮、状态与记分入口
    const lobbyBtn = el('button', 'menu-item', '联机大厅');
    lobbyBtn.type = 'button';
    lobbyBtn.title = '查看联机房间列表 / 当前房间';
    lobbyBtn.addEventListener('click', () => {
      this.closeMenu();
      this.callbacks.onOpenLobby();
    });
    const personalCenterBtn = el('button', 'menu-item', '个人中心');
    personalCenterBtn.type = 'button';
    personalCenterBtn.title = '查看个人资料、对局记录与版本更新';
    personalCenterBtn.addEventListener('click', () => {
      this.closeMenu();
      this.callbacks.onOpenPersonalCenter();
    });
    const mockBtn = el('button', 'menu-item', '快捷测试');
    mockBtn.type = 'button';
    mockBtn.title = '快捷构造吃 / 碰 / 杠 / 听 / 胡等测试局面';
    mockBtn.addEventListener('click', () => {
      this.closeMenu();
      this.openMockModal();
    });
    const personalBtn = el('button', 'menu-item', '个人设置');
    personalBtn.type = 'button';
    personalBtn.title = '个人设置：音效与桌布，仅对自己生效';
    personalBtn.addEventListener('click', () => {
      this.closeMenu();
      this.callbacks.onOpenPersonalSettings();
    });
    this.viewDebugToggleBtn = el('button', 'menu-item', '视角调整');
    this.viewDebugToggleBtn.type = 'button';
    this.viewDebugToggleBtn.title = '调整镜头视线、手牌、牌河、翻开牌与中央转盘大小';
    this.viewDebugToggleBtn.addEventListener('click', () => {
      this.closeMenu();
      this.toggleViewDebug();
    });
    this.btnMute = el('button', 'menu-item', '音效 开');
    this.btnMute.type = 'button';
    this.btnMute.title = '开关音效';
    this.btnMute.addEventListener('click', () => this.callbacks.onToggleMute());
    this.btnPort = el('button', 'menu-item port-toggle', '数据端口');
    this.btnPort.type = 'button';
    this.btnPort.title = '查看前端上送口消息';
    this.btnPort.addEventListener('click', () => {
      this.closeMenu();
      this.togglePort();
    });
    const btnLogs = el('button', 'menu-item logs-btn', '日志');
    btnLogs.type = 'button';
    btnLogs.title = '查看、复制、下载或发送运行日志';
    btnLogs.addEventListener('click', () => {
      this.closeMenu();
      this.openLogsModal();
    });
    this.btnLeaveMatch = el('button', 'menu-item danger hidden leave-match-btn', '离开对局');
    this.btnLeaveMatch.type = 'button';
    this.btnLeaveMatch.title = '离开当前对局并退出房间';
    this.btnLeaveMatch.addEventListener('click', () => {
      this.closeMenu();
      this.callbacks.onLeaveRoom();
    });
    const btnNew = el('button', 'menu-item primary', '创建房间');
    btnNew.type = 'button';
    btnNew.title = '创建房间并设置对局规则';
    btnNew.addEventListener('click', () => {
      this.closeMenu();
      this.callbacks.onCreateRoom();
    });

    this.menuBtn = el('button', 'hud-fab menu-fab', '');
    this.menuBtn.type = 'button';
    this.menuBtn.title = '菜单';
    this.menuBtn.setAttribute('aria-label', '打开菜单');
    this.menuBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    this.menuBtn.addEventListener('click', () => this.toggleMenu());
    topbar.append(backBtn, brand, status);
    this.root.append(topbar);
    const topRight = el('div', 'hud-top-right');
    this.hudClock = el('span', 'pill hud-clock', '');
    this.hudClock.title = '当前本地时间（24 小时制）';
    this.hudClock.setAttribute('aria-label', '本地时间');
    this.syncHudClock();
    this.startHudClock();
    topRight.append(this.hudClock, this.menuBtn);
    this.root.append(topRight);

    this.menuScrim = el('div', 'menu-scrim hidden');
    this.menuScrim.addEventListener('click', () => this.closeMenu());
    this.root.append(this.menuScrim);

    this.menuDrawer = el('aside', 'menu-drawer hidden');
    this.menuDrawer.setAttribute('aria-label', '主菜单');
    const menuHead = el('div', 'menu-head');
    menuHead.append(el('span', 'menu-title', '菜单'));
    const menuClose = el('button', 'menu-close', '');
    menuClose.type = 'button';
    menuClose.setAttribute('aria-label', '关闭菜单');
    menuClose.innerHTML =
      '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    menuClose.addEventListener('click', () => this.closeMenu());
    menuHead.append(menuClose);
    const menuBody = el('div', 'menu-body');
    const groupPlay = el('section', 'menu-group');
    groupPlay.append(el('h3', 'menu-group-title', '对局'), btnNew, this.btnLeaveMatch);
    const groupSystem = el('section', 'menu-group');
    groupSystem.append(
      el('h3', 'menu-group-title', '房间与系统'),
      lobbyBtn,
      personalCenterBtn,
      personalBtn,
      this.btnMute,
      mockBtn,
      this.viewDebugToggleBtn,
      this.btnPort,
      btnLogs,
    );
    menuBody.append(groupPlay, groupSystem);
    this.menuDrawer.append(menuHead, menuBody);
    this.root.append(this.menuDrawer);

    // 视角调整浮层：实时调整镜头倾角、手牌倾角、牌河/翻开牌大小与中央转盘大小
    this.viewDebugPanel = el('div', 'view-debug-panel panel hidden');
    const viewDebugBar = el('div', 'view-debug-bar');
    viewDebugBar.append(el('span', 'view-debug-title', '视角调整'));
    const viewDebugClose = el('button', 'view-debug-close', '');
    viewDebugClose.type = 'button';
    viewDebugClose.title = '关闭视角调整';
    viewDebugClose.setAttribute('aria-label', '关闭视角调整');
    viewDebugClose.innerHTML =
      '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    viewDebugClose.addEventListener('click', () => this.closeViewDebug());
    viewDebugBar.append(viewDebugClose);
    const viewDebugHead = el('div', 'view-debug-head');
    this.viewDebugValue = el('span', 'view-debug-value', '');
    viewDebugHead.append(el('span', 'view-debug-label', '视线 · 桌面倾角'), this.viewDebugValue);
    this.viewDebugSlider = document.createElement('input');
    this.viewDebugSlider.className = 'view-debug-slider';
    this.viewDebugSlider.type = 'range';
    this.viewDebugSlider.min = '30';
    this.viewDebugSlider.max = '80';
    this.viewDebugSlider.step = '1';
    this.viewDebugSlider.value = '40';
    this.viewDebugSlider.setAttribute('aria-label', '视线与桌面的倾角');
    this.viewDebugSlider.addEventListener('input', () => {
      const deg = Number(this.viewDebugSlider.value);
      this.viewDebugValue.textContent = `${deg}°`;
      this.callbacks.onCameraElevationChange(deg);
    });
    const handDebugHead = el('div', 'view-debug-head');
    this.viewDebugHandValue = el('span', 'view-debug-value', '');
    handDebugHead.append(el('span', 'view-debug-label', '手牌倾角'), this.viewDebugHandValue);
    this.viewDebugHandSlider = document.createElement('input');
    this.viewDebugHandSlider.className = 'view-debug-slider';
    this.viewDebugHandSlider.type = 'range';
    this.viewDebugHandSlider.min = '0';
    this.viewDebugHandSlider.max = '90';
    this.viewDebugHandSlider.step = '1';
    this.viewDebugHandSlider.value = '75';
    this.viewDebugHandSlider.setAttribute('aria-label', '自家未公开手牌倾角');
    this.viewDebugHandSlider.addEventListener('input', () => {
      const deg = Number(this.viewDebugHandSlider.value);
      this.viewDebugHandValue.textContent = `${deg}°`;
      this.callbacks.onHandTiltChange(deg);
    });
    const riverDebugHead = el('div', 'view-debug-head');
    this.viewDebugRiverValue = el('span', 'view-debug-value', '');
    riverDebugHead.append(el('span', 'view-debug-label', '已出牌大小'), this.viewDebugRiverValue);
    this.viewDebugRiverSlider = document.createElement('input');
    this.viewDebugRiverSlider.className = 'view-debug-slider';
    this.viewDebugRiverSlider.type = 'range';
    this.viewDebugRiverSlider.min = '50';
    this.viewDebugRiverSlider.max = '100';
    this.viewDebugRiverSlider.step = '1';
    this.viewDebugRiverSlider.value = '100';
    this.viewDebugRiverSlider.setAttribute('aria-label', '已打出牌的大小百分比');
    this.viewDebugRiverSlider.addEventListener('input', () => {
      const percent = Number(this.viewDebugRiverSlider.value);
      this.viewDebugRiverValue.textContent = `${percent}%`;
      this.callbacks.onRiverSizeChange(percent);
    });
    const revealDebugHead = el('div', 'view-debug-head');
    this.viewDebugRevealValue = el('span', 'view-debug-value', '');
    revealDebugHead.append(el('span', 'view-debug-label', '翻开牌大小'), this.viewDebugRevealValue);
    this.viewDebugRevealSlider = document.createElement('input');
    this.viewDebugRevealSlider.className = 'view-debug-slider';
    this.viewDebugRevealSlider.type = 'range';
    this.viewDebugRevealSlider.min = '50';
    this.viewDebugRevealSlider.max = '200';
    this.viewDebugRevealSlider.step = '1';
    this.viewDebugRevealSlider.value = '100';
    this.viewDebugRevealSlider.setAttribute('aria-label', '对局结束后全部翻开牌的大小百分比');
    this.viewDebugRevealSlider.addEventListener('input', () => {
      const percent = Number(this.viewDebugRevealSlider.value);
      this.viewDebugRevealValue.textContent = `${percent}%`;
      this.callbacks.onRevealSizeChange(percent);
    });
    const plateDebugHead = el('div', 'view-debug-head');
    this.viewDebugPlateValue = el('span', 'view-debug-value', '');
    plateDebugHead.append(el('span', 'view-debug-label', '转盘大小'), this.viewDebugPlateValue);
    this.viewDebugPlateSlider = document.createElement('input');
    this.viewDebugPlateSlider.className = 'view-debug-slider';
    this.viewDebugPlateSlider.type = 'range';
    this.viewDebugPlateSlider.min = '80';
    this.viewDebugPlateSlider.max = '200';
    this.viewDebugPlateSlider.step = '1';
    this.viewDebugPlateSlider.value = '150';
    this.viewDebugPlateSlider.setAttribute('aria-label', '中央转盘大小百分比');
    this.viewDebugPlateSlider.addEventListener('input', () => {
      const percent = Number(this.viewDebugPlateSlider.value);
      this.viewDebugPlateValue.textContent = `${percent}%`;
      this.callbacks.onCenterPlateSizeChange(percent);
    });
    const markerDebugHead = el('div', 'view-debug-head');
    this.viewDebugMarkerValue = el('span', 'view-debug-value', '');
    markerDebugHead.append(el('span', 'view-debug-label', '菱形位置'), this.viewDebugMarkerValue);
    const markerDebugGrid = el('div', 'view-debug-marker-grid');
    for (const placement of TING_MARKER_PLACEMENT_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'view-debug-marker-btn';
      btn.textContent = TING_MARKER_PLACEMENT_LABELS[placement];
      btn.title = `菱形放在牌体${TING_MARKER_PLACEMENT_LABELS[placement]}`;
      btn.addEventListener('click', () => {
        this.callbacks.onTingMarkerPlacementChange(placement);
        this.syncViewDebugSliders();
      });
      this.viewDebugMarkerButtons.set(placement, btn);
      markerDebugGrid.append(btn);
    }
    const viewDebugFoot = el('div', 'view-debug-foot');
    viewDebugFoot.append(el('span', 'view-debug-hint', '手牌 0° 平放 · 90° 竖立'));
    const viewDebugAuto = el('button', 'view-debug-auto', '默认');
    viewDebugAuto.type = 'button';
    viewDebugAuto.title = '恢复视角 40°、手牌 75°、转盘 150%、默认牌河与翻开牌大小、菱形上面';
    viewDebugAuto.addEventListener('click', () => {
      this.callbacks.onCameraElevationChange(null);
      this.callbacks.onHandTiltChange(null);
      this.callbacks.onRiverSizeChange(null);
      this.callbacks.onRevealSizeChange(null);
      this.callbacks.onCenterPlateSizeChange(null);
      this.callbacks.onTingMarkerPlacementChange(null);
      this.syncViewDebugSliders();
    });
    viewDebugFoot.append(viewDebugAuto);
    this.viewDebugPanel.append(
      viewDebugBar,
      viewDebugHead,
      this.viewDebugSlider,
      handDebugHead,
      this.viewDebugHandSlider,
      riverDebugHead,
      this.viewDebugRiverSlider,
      revealDebugHead,
      this.viewDebugRevealSlider,
      plateDebugHead,
      this.viewDebugPlateSlider,
      markerDebugHead,
      markerDebugGrid,
      viewDebugFoot,
    );
    this.root.append(this.viewDebugPanel);

    // 听牌 / 可和牌提示（牌桌右侧灯泡提示）
    this.tingDock = el('div', 'ting-dock');
    this.root.append(this.tingDock);
    this.tingHint = el('div', 'ting-hint panel hidden');
    const tingHead = el('div', 'ting-head');
    const tingBadge = el('span', 'ting-badge', '');
    tingBadge.innerHTML = TING_BULB_SVG('badge');
    const tingTitles = el('div', 'ting-titles');
    tingTitles.append(el('span', 'ting-title', '可和牌张'), el('span', 'ting-sub', '听牌提示'));
    tingHead.append(tingBadge, tingTitles);
    this.tingList = el('div', 'ting-list');
    this.tingHint.append(tingHead, this.tingList);
    this.tingHint.addEventListener('mouseenter', () => this.cancelTingHide());
    this.tingHint.addEventListener('mouseleave', () => this.scheduleTingHide());
    this.tingDock.append(this.tingHint);

    this.tingFab = el('button', 'ting-fab hidden', '');
    this.tingFab.type = 'button';
    this.tingFab.title = '听牌提示';
    this.tingFab.setAttribute('aria-label', '查看听牌提示');
    this.tingFab.innerHTML = TING_BULB_SVG('fab');
    this.tingFabCount = el('span', 'ting-fab-count', '');
    this.tingFab.append(this.tingFabCount);
    this.tingFab.addEventListener('pointerdown', (ev) => {
      this.lastPointerType = ev.pointerType === 'mouse' ? 'mouse' : 'touch';
    });
    this.tingFab.addEventListener('mouseenter', () => {
      if (!this.tingHasHints) return;
      this.cancelTingHide();
      this.tingOpen = true;
      this.syncTingVisibility();
    });
    this.tingFab.addEventListener('mouseleave', () => this.scheduleTingHide());
    this.tingFab.addEventListener('click', () => {
      if (!this.tingHasHints) return;
      if (this.lastPointerType === 'mouse') {
        this.cancelTingHide();
        this.tingOpen = true;
      } else {
        this.tingOpen = !this.tingOpen;
      }
      this.syncTingVisibility();
    });
    this.tingDock.append(this.tingFab);

    // 点击可打牌听牌的手牌后弹出的听牌大气泡（横向排列可和牌张，牌下方展示番数）
    this.discardTingBubble = el('div', 'discard-ting-bubble hidden');
    this.discardTingBubble.setAttribute('role', 'status');
    this.discardTingBubble.setAttribute('aria-live', 'polite');
    this.discardTingBubbleList = el('div', 'dtb-list');
    this.discardTingBubble.append(el('span', 'dtb-seal', '听'), this.discardTingBubbleList);
    this.root.append(this.discardTingBubble);

    // 左侧座位面板
    const players = el('aside', 'players panel');
    const playersHead = el('div', 'panel-title players-head');
    playersHead.append(el('span', 'players-title', '座位'));
    const scoreBtn = el('button', 'btn ghost tiny score-toggle', '记分板');
    scoreBtn.type = 'button';
    scoreBtn.title = '查看累计得分与每局记录';
    scoreBtn.addEventListener('click', () => this.openScoreboard());
    playersHead.append(scoreBtn);
    players.append(playersHead);
    this.playerList = el('div', 'player-list');
    players.append(this.playerList);
    this.root.append(players);

    // 右侧数据端口面板
    this.portPanel = el('aside', 'port-panel panel');
    const portHead = el('div', 'panel-head');
    const portTitleWrap = el('div');
    portTitleWrap.append(el('h2', 'panel-h2', '数据端口'), el('p', 'panel-sub', '前端动作上送（无服务端）'));
    const portActions = el('div', 'panel-head-actions');
    const btnCopyPort = el('button', 'btn ghost tiny', '复制');
    btnCopyPort.type = 'button';
    btnCopyPort.title = '复制当前数据端口消息';
    btnCopyPort.addEventListener('click', () => void this.copyPortEntries());
    const btnClearPort = el('button', 'btn ghost tiny', '清空');
    btnClearPort.type = 'button';
    btnClearPort.addEventListener('click', () => this.callbacks.onClearPort());
    const btnClosePort = el('button', 'btn ghost tiny', '关闭');
    btnClosePort.type = 'button';
    btnClosePort.title = '关闭数据端口';
    btnClosePort.addEventListener('click', () => this.setPortOpen(false));
    portActions.append(btnCopyPort, btnClearPort, btnClosePort);
    portHead.append(portTitleWrap, portActions);
    this.portStatus = el('div', 'port-status', '本地规则引擎 · 已连接');
    this.portLog = el('div', 'port-log');
    const portHint = el('div', 'port-hint', '挂钩 window.mahjongPort.onSend(cb) 即可接管上送');
    this.portPanel.append(portHead, this.portStatus, this.portLog, portHint);
    this.root.append(this.portPanel);

    // 轮到自己出牌时的醒目动画提示（从底部弹出、漂浮在自己手牌下方，纯视觉不拦截点击）
    this.turnCue = el('div', 'turn-cue hidden');
    this.turnCue.setAttribute('aria-live', 'polite');
    const cueGlow = el('span', 'turn-cue-glow');
    const cueCard = el('div', 'turn-cue-card');
    cueCard.append(
      el('strong', 'turn-cue-title', '轮到你出牌'),
      el('span', 'turn-cue-sub', '点击手牌选中 · 再点一次打出'),
    );
    this.turnCue.append(cueGlow, cueCard);
    this.root.append(this.turnCue);

    // 悬浮在自己手牌上方的操作区（吃碰杠胡 / 打出等）
    this.actionDock = el('div', 'action-dock hidden');
    this.actionNotice = el('div', 'action-notice hidden');
    this.actionRow = el('div', 'action-row');
    this.actionDock.append(this.actionNotice, this.actionRow);
    this.root.append(this.actionDock);

    // 吃法牌组选项：独立保持在手牌正上方
    this.tileDock = el('div', 'tile-dock hidden');
    this.tileRow = el('div', 'tile-row');
    this.tileDock.append(this.tileRow);
    this.root.append(this.tileDock);

    // 结果弹窗（方案一 · 鎏金庆功）
    this.modal = el('div', 'modal-backdrop result-backdrop hidden');
    const card = el('div', 'rc-a');

    // 顶部主视觉：墨绿底 + 鎏金光环 + 总番数徽章
    const hero = el('div', 'a-hero');
    hero.append(el('div', 'a-rays'), el('div', 'a-glow'));
    const modalHead = el('div', 'a-head');
    const kicker = el('div', 'a-kicker');
    kicker.append(el('i'));
    this.modalKicker = el('span', '', '本局结束');
    kicker.append(this.modalKicker);
    this.modalTitle = el('h2', 'a-title', '和牌');
    this.modalTags = el('div', 'a-tags');
    modalHead.append(kicker, this.modalTitle, this.modalTags);

    const badge = el('div', 'a-badge');
    badge.innerHTML =
      '<svg class="a-badge-ring" viewBox="0 0 140 140" aria-hidden="true">' +
      '<circle cx="70" cy="70" r="65" fill="none" stroke="rgba(245,197,107,.42)" stroke-width="1.4" stroke-dasharray="3 6"/>' +
      '<circle cx="70" cy="70" r="56" fill="none" stroke="rgba(245,197,107,.28)" stroke-width="5" stroke-linecap="round" stroke-dasharray="232 120" transform="rotate(-90 70 70)"/>' +
      '</svg>';
    const disc = el('div', 'a-badge-disc');
    this.modalBadgeValue = el('span', 'a-badge-value', '0');
    this.modalBadgeLabel = el('span', 'a-badge-label', '总番数');
    this.modalBadgeUnit = el('span', 'a-badge-unit', '番');
    disc.append(this.modalBadgeLabel, this.modalBadgeValue, this.modalBadgeUnit);
    badge.append(disc);

    // 超过 8 番的单个大番种：水墨纸笺 + 毛笔大字，额外醒目展示在 hero 区域
    this.resultTopFan = el('div', 'a-topfan hidden');
    this.resultTopFan.innerHTML =
      '<svg class="a-topfan-brush" viewBox="0 0 240 64" preserveAspectRatio="none" aria-hidden="true">' +
      '<path class="a-topfan-wash" d="M6 33 C34 8 92 2 148 8 C192 13 224 24 236 36 C214 54 164 62 112 59 C62 57 20 49 6 33 Z"/>' +
      '<path class="a-topfan-stroke" pathLength="1" d="M12 56 C46 51 92 52 136 55 C170 57 198 54 224 48"/>' +
      '<circle class="a-topfan-drop" cx="224" cy="58" r="2.2"/>' +
      '<circle class="a-topfan-drop" cx="232" cy="53" r="1.3"/>' +
      '</svg>' +
      '<div class="a-topfan-inner">' +
      '<span class="a-topfan-label">最高番种</span>' +
      '<div class="a-topfan-main">' +
      '<strong class="a-topfan-name"></strong>' +
      '<span class="a-topfan-pts"><b></b><i>番</i></span>' +
      '</div>' +
      '</div>';
    this.resultTopFanName = this.resultTopFan.querySelector<HTMLElement>('.a-topfan-name')!;
    this.resultTopFanPts = this.resultTopFan.querySelector<HTMLElement>('.a-topfan-pts b')!;
    hero.append(modalHead, badge, this.resultTopFan);

    const body = el('div', 'a-body');

    // 和牌牌组（暗手 + 副露 + 花牌）
    this.resultHandSec = el('section', 'a-sec');
    const handHead = el('div', 'a-sec-head');
    this.resultHandSub = el('span', 'a-sec-sub', '');
    handHead.append(el('span', 'a-sec-title', '和牌牌组'), this.resultHandSub);
    this.resultHandGroups = el('div', 'a-hand');
    this.resultHandSec.append(handHead, this.resultHandGroups);

    // 番种明细
    this.fanSec = el('section', 'a-sec');
    const fanHead = el('div', 'a-sec-head');
    this.fanSub = el('span', 'a-sec-sub', '');
    fanHead.append(el('span', 'a-sec-title', '番种明细'), this.fanSub);
    this.fanList = el('div', 'a-fans');
    this.fanSec.append(fanHead, this.fanList);

    // 结算
    this.settleSec = el('section', 'a-sec');
    const settleHead = el('div', 'a-sec-head');
    this.settleSub = el('span', 'a-sec-sub', '');
    settleHead.append(el('span', 'a-sec-title', '结算'), this.settleSub);
    this.settleList = el('div', 'a-settle');
    this.settleSec.append(settleHead, this.settleList);

    // 流局占位
    this.drawEmpty = el('div', 'a-empty');
    this.drawEmpty.append('牌墙摸完，本局无人和牌', el('br'), '本局不计算番种与分数');

    this.modalAgain = el('button', 'rc-btn a-primary', '确认');
    this.modalAgain.type = 'button';
    this.modalAgain.addEventListener('click', () => {
      this.callbacks.onConfirmResult();
    });
    this.modalRemaining = el('button', 'rc-btn a-ghost modal-remaining-btn', '查看剩余牌');
    this.modalRemaining.type = 'button';
    this.modalRemaining.addEventListener('click', () => this.openRemainingModal());
    this.modalLeave = el('button', 'rc-btn a-ghost', '离开房间');
    this.modalLeave.type = 'button';
    this.modalLeave.addEventListener('click', () => {
      this.callbacks.onLeaveRoom();
    });
    const resultActions = el('div', 'a-actions');
    resultActions.append(this.modalAgain, this.modalRemaining, this.modalLeave);

    const resultScroll = el('div', 'a-scroll');
    resultScroll.append(this.drawEmpty, this.resultHandSec, this.fanSec, this.settleSec);
    body.append(resultScroll, resultActions);
    card.append(hero, body);
    this.modal.append(card);
    this.root.append(this.modal);

    this.toast = el('div', 'toast', '');
    this.root.append(this.toast);

    // 换风调座动画层
    this.windSwapOverlay = el('div', 'wind-swap-overlay hidden');
    this.root.append(this.windSwapOverlay);

    // 本地模式结算关闭后的底部「开始」按钮
    this.tableNextBar = el('div', 'table-next-bar hidden');
    this.tableRemainingBtn = el('button', 'table-remaining-btn', '查看剩余牌');
    this.tableRemainingBtn.type = 'button';
    this.tableRemainingBtn.addEventListener('click', () => this.openRemainingModal());
    this.tableNextBtn = el('button', 'btn primary table-next-btn', '开始');
    this.tableNextBtn.type = 'button';
    this.tableNextBtn.addEventListener('click', () => this.callbacks.onStartNextRound());
    this.tableNextBar.append(this.tableRemainingBtn, this.tableNextBtn);
    this.root.append(this.tableNextBar);

    // 创建房间 / 对局设置弹窗
    this.roomModal = el('div', 'modal-backdrop hidden room-modal');
    const roomCard = el('div', 'room-card panel');
    const roomHead = el('div', 'room-head');
    roomHead.append(el('div', 'result-kicker', 'ROOM SETUP'));
    this.roomTitle = el('h2', 'room-title', '创建房间');
    this.roomSub = el('p', 'room-subtitle', '配置本局对局设置，点击「开始对局」后生效');
    roomHead.append(this.roomTitle, this.roomSub);

    const settingList = el('div', 'room-settings');

    const ruleRow = el('div', 'setting-row');
    const ruleInfo = el('div', 'setting-info');
    ruleInfo.append(
      el('span', 'setting-name', '8 番起胡'),
      el('span', 'setting-desc', '关闭（默认）：不足 8 番也可和牌，结算不计 8 分底分；开启：按国标 8 番起胡，结算含 8 分底分。'),
    );
    const switchLabel = el('label', 'switch');
    this.roomEightFan = el('input');
    this.roomEightFan.type = 'checkbox';
    this.roomEightFan.id = 'setting-eight-fan';
    const switchTrack = el('span', 'switch-track');
    switchTrack.append(el('span', 'switch-thumb'));
    switchLabel.append(this.roomEightFan, switchTrack);
    ruleRow.append(ruleInfo, switchLabel);

    const windRow = el('div', 'setting-row');
    const windInfo = el('div', 'setting-info');
    windInfo.append(
      el('span', 'setting-name', '圈风'),
      el('span', 'setting-desc', '本局圈风，影响圈风刻等番种。'),
    );
    const windGroup = el('div', 'segmented');
    const winds: Array<[Wind, string]> = [
      [Wind.East, '东'],
      [Wind.South, '南'],
      [Wind.West, '西'],
      [Wind.North, '北'],
    ];
    for (const [value, label] of winds) {
      const btn = el('button', 'segmented-item', label);
      btn.type = 'button';
      btn.dataset.wind = value;
      btn.addEventListener('click', () => {
        this.roomWind = value;
        this.syncRoomWindButtons();
      });
      this.roomWindButtons.push(btn);
      windGroup.append(btn);
    }
    windRow.append(windInfo, windGroup);

    const botRow = el('div', 'setting-row');
    const botInfo = el('div', 'setting-info');
    botInfo.append(
      el('span', 'setting-name', '机器人等级'),
      el('span', 'setting-desc', '人数不足时用机器人补齐空位；默认最低等级。'),
    );
    const botGroup = el('div', 'segmented');
    const botLevels: Array<[BotLevel, string]> = [
      [BotLevel.Easy, '简单'],
      [BotLevel.Normal, '普通'],
      [BotLevel.Hard, '困难'],
    ];
    for (const [value, label] of botLevels) {
      const btn = el('button', 'segmented-item', label);
      btn.type = 'button';
      btn.dataset.botLevel = value;
      btn.addEventListener('click', () => {
        this.roomBotLevel = value;
        this.syncRoomBotLevelButtons();
      });
      this.roomBotLevelButtons.push(btn);
      botGroup.append(btn);
    }
    botRow.append(botInfo, botGroup);

    const feltRow = el('div', 'setting-row');
    const feltInfo = el('div', 'setting-info');
    feltInfo.append(
      el('span', 'setting-name', '桌布质感'),
      el('span', 'setting-desc', '本房间的桌布主题，房间内所有玩家同步显示。'),
    );
    const feltGroup = el('div', 'segmented');
    for (const value of FELT_THEME_ORDER) {
      const btn = el('button', 'segmented-item', FELT_THEME_LABELS[value]);
      btn.type = 'button';
      btn.dataset.feltTheme = value;
      btn.addEventListener('click', () => {
        this.roomFeltTheme = value;
        this.syncRoomFeltButtons();
      });
      this.roomFeltButtons.push(btn);
      feltGroup.append(btn);
    }
    feltRow.append(feltInfo, feltGroup);

    const soundRow = el('div', 'setting-row');
    const soundInfo = el('div', 'setting-info');
    soundInfo.append(
      el('span', 'setting-name', '音效'),
      el('span', 'setting-desc', '默认关闭；开启后播放背景音乐、叫牌语音与操作音效。'),
    );
    const soundSwitch = el('label', 'switch');
    this.roomSound = el('input');
    this.roomSound.type = 'checkbox';
    this.roomSound.id = 'setting-sound';
    const soundTrack = el('span', 'switch-track');
    soundTrack.append(el('span', 'switch-thumb'));
    soundSwitch.append(this.roomSound, soundTrack);
    soundRow.append(soundInfo, soundSwitch);

    const voiceRow = el('div', 'setting-row voice-row');
    const voiceInfo = el('div', 'setting-info');
    voiceInfo.append(
      el('span', 'setting-name', '语音语种'),
      el('span', 'setting-desc', '选择本机播放的方言语音，只影响自己，不会改动房间配置。'),
    );
    const voiceGroup = el('div', 'segmented');
    for (const [value, label] of VOICE_DIALECT_OPTIONS) {
      const btn = el('button', 'segmented-item', label);
      btn.type = 'button';
      btn.dataset.voiceDialect = value;
      btn.addEventListener('click', () => {
        this.roomVoiceDialect = value;
        this.syncVoiceDialectButtons();
      });
      this.roomVoiceDialectButtons.push(btn);
      voiceGroup.append(btn);
    }
    voiceRow.append(voiceInfo, voiceGroup);

    settingList.append(ruleRow, windRow, botRow, feltRow, soundRow, voiceRow);

    const roomActions = el('div', 'room-actions');
    const roomCancel = el('button', 'btn ghost', '取消');
    roomCancel.type = 'button';
    roomCancel.addEventListener('click', () => {
      this.hideRoomSettings();
      this.callbacks.onCancelRoomSettings();
    });
    this.roomStartBtn = el('button', 'btn primary', '开始对局');
    this.roomStartBtn.type = 'button';
    this.roomStartBtn.addEventListener('click', () => {
      const settings: RoomFormSettings = {
        requireEightFan: this.roomEightFan.checked,
        roundWind: this.roomWind,
        botLevel: this.roomBotLevel,
        feltTheme: this.roomFeltTheme,
        soundEnabled: this.roomSound.checked,
        voiceDialect: this.roomVoiceDialect,
      };
      this.hideRoomSettings();
      this.callbacks.onStartRoom(settings);
    });
    roomActions.append(roomCancel, this.roomStartBtn);

    roomCard.append(roomHead, settingList, roomActions);
    this.roomModal.append(roomCard);
    this.root.append(this.roomModal);

    // 个人设置弹窗（房间内）：音效与桌布只影响当前玩家
    this.personalModal = el('div', 'modal-backdrop hidden personal-modal');
    const personalCard = el('div', 'room-card panel');
    const personalHead = el('div', 'room-head');
    personalHead.append(
      el('div', 'result-kicker', 'PERSONAL SETTINGS'),
      el('h2', 'room-title', '个人设置'),
      el(
        'p',
        'room-subtitle',
        '房间创建时的配置会作为所有人的默认值；这里的修改只影响你自己，不会改动房间配置或其他人。',
      ),
    );
    const personalList = el('div', 'room-settings');

    const personalSoundRow = el('div', 'setting-row');
    const personalSoundInfo = el('div', 'setting-info');
    personalSoundInfo.append(
      el('span', 'setting-name', '音效'),
      el('span', 'setting-desc', '默认跟随房间配置；单独切换后仅本机生效。'),
    );
    const personalSoundSwitch = el('label', 'switch');
    this.personalSound = el('input');
    this.personalSound.type = 'checkbox';
    this.personalSound.id = 'personal-sound';
    this.personalSound.addEventListener('change', () => {
      this.callbacks.onPersonalSoundChange(this.personalSound.checked);
    });
    const personalSoundTrack = el('span', 'switch-track');
    personalSoundTrack.append(el('span', 'switch-thumb'));
    personalSoundSwitch.append(this.personalSound, personalSoundTrack);
    personalSoundRow.append(personalSoundInfo, personalSoundSwitch);

    const personalVoiceRow = el('div', 'setting-row');
    const personalVoiceInfo = el('div', 'setting-info');
    personalVoiceInfo.append(
      el('span', 'setting-name', '语音语种'),
      el('span', 'setting-desc', '选择本机播放的方言语音，只影响自己。'),
    );
    const personalVoiceGroup = el('div', 'segmented');
    for (const [value, label] of VOICE_DIALECT_OPTIONS) {
      const btn = el('button', 'segmented-item', label);
      btn.type = 'button';
      btn.dataset.voiceDialect = value;
      btn.addEventListener('click', () => {
        if (this.voiceDialect === value) return;
        this.voiceDialect = value;
        this.syncVoiceDialectButtons();
        this.callbacks.onVoiceDialectChange(value);
      });
      this.personalVoiceDialectButtons.push(btn);
      personalVoiceGroup.append(btn);
    }
    personalVoiceRow.append(personalVoiceInfo, personalVoiceGroup);

    const personalFeltRow = el('div', 'setting-row');
    const personalFeltInfo = el('div', 'setting-info');
    personalFeltInfo.append(
      el('span', 'setting-name', '桌布质感'),
      el('span', 'setting-desc', '默认跟随房间配置；单独切换后仅本机显示。'),
    );
    const personalFeltGroup = el('div', 'segmented');
    for (const value of FELT_THEME_ORDER) {
      const btn = el('button', 'segmented-item', FELT_THEME_LABELS[value]);
      btn.type = 'button';
      btn.dataset.personalFeltTheme = value;
      btn.addEventListener('click', () => {
        this.setPersonalFeltTheme(value);
        this.callbacks.onPersonalFeltThemeChange(value);
      });
      this.personalFeltButtons.push(btn);
      personalFeltGroup.append(btn);
    }
    personalFeltRow.append(personalFeltInfo, personalFeltGroup);
    personalList.append(personalSoundRow, personalVoiceRow, personalFeltRow);

    const personalActions = el('div', 'room-actions');
    const personalMock = el('button', 'btn ghost personal-mock-btn', '快捷测试');
    personalMock.type = 'button';
    personalMock.title = '快捷构造吃 / 碰 / 杠 / 听 / 胡等测试局面';
    personalMock.addEventListener('click', () => {
      this.hidePersonalSettings();
      this.openMockModal();
    });
    const personalDone = el('button', 'btn primary', '完成');
    personalDone.type = 'button';
    personalDone.addEventListener('click', () => this.hidePersonalSettings());
    personalActions.append(personalMock, personalDone);
    personalCard.append(personalHead, personalList, personalActions);
    this.personalModal.append(personalCard);
    this.root.append(this.personalModal);

    // 二次确认弹窗（离开对局 / 离开房间等危险操作）
    this.confirmModal = el('div', 'modal-backdrop hidden confirm-modal');
    const confirmCard = el('div', 'room-card confirm-card panel');
    const confirmHead = el('div', 'room-head');
    confirmHead.append(el('div', 'result-kicker', 'CONFIRM'));
    this.confirmTitle = el('h2', 'room-title', '离开对局？');
    this.confirmMessage = el('p', 'room-subtitle', '');
    confirmHead.append(this.confirmTitle, this.confirmMessage);
    const confirmActions = el('div', 'room-actions');
    this.confirmCancel = el('button', 'btn ghost', '取消');
    this.confirmCancel.type = 'button';
    this.confirmCancel.addEventListener('click', () => {
      const cb = this.confirmOnCancel;
      this.hideConfirm();
      cb?.();
    });
    this.confirmOk = el('button', 'btn danger', '确认离开');
    this.confirmOk.type = 'button';
    this.confirmOk.addEventListener('click', () => {
      const cb = this.confirmOnOk;
      this.hideConfirm();
      cb?.();
    });
    confirmActions.append(this.confirmCancel, this.confirmOk);
    confirmCard.append(confirmHead, confirmActions);
    this.confirmModal.append(confirmCard);
    this.root.append(this.confirmModal);

    // 联机大厅 / 等待房间（全屏页面）
    this.lobbyModal = el('div', 'lobby-page hidden');
    this.startLobbyInkFx(this.lobbyModal);
    const lobbyShell = el('div', 'lobby-shell');
    const lobbyTop = el('header', 'lobby-top');
    const lobbyBrand = el('div', 'lobby-brand');
    lobbyBrand.append(el('span', 'lobby-brand-mark', '麻'));
    const lobbyBrandText = el('div', 'lobby-brand-text');
    lobbyBrandText.append(
      el('h2', 'lobby-title', '联机大厅'),
      el('p', 'lobby-sub', '国标麻将 · 四人牌桌'),
    );
    lobbyBrand.append(lobbyBrandText);
    this.lobbyStatus = el('div', 'lobby-status', '正在连接服务端…');
    this.lobbyStatus.title = '点击复制调试日志';
    this.lobbyStatus.addEventListener('click', () => void this.copyDebugLogs());
    this.lobbyPersonal = el('button', 'btn ghost small lobby-personal', '个人中心');
    this.lobbyPersonal.type = 'button';
    this.lobbyPersonal.title = '查看个人资料与历史对局记录';
    this.lobbyPersonal.addEventListener('click', () => this.callbacks.onOpenPersonalCenter());
    this.lobbyShare = el('button', 'btn ghost small lobby-share hidden', '分享');
    this.lobbyShare.type = 'button';
    this.lobbyShare.title = '复制当前页面链接并显示二维码';
    this.lobbyShare.addEventListener('click', () => this.shareCurrentPage());
    this.lobbyLeave = el('button', 'btn ghost small lobby-leave hidden', '离开房间');
    this.lobbyLeave.type = 'button';
    this.lobbyLeave.title = '离开当前房间';
    this.lobbyLeave.addEventListener('click', () => this.callbacks.onLeaveRoom());
    this.lobbyClose = el('button', 'btn ghost small lobby-close hidden', '返回牌桌');
    this.lobbyClose.type = 'button';
    this.lobbyClose.addEventListener('click', () => this.callbacks.onCloseLobby());
    lobbyTop.append(lobbyBrand, this.lobbyPersonal, this.lobbyShare, this.lobbyLeave, this.lobbyClose);

    // 列表视图：左侧开桌与身份，右侧开放牌桌
    const listView = el('div', 'lobby-grid');
    const side = el('aside', 'lobby-side');
    const sideHead = el('div', 'lobby-side-head');
    sideHead.append(
      el('div', 'lobby-side-eyebrow', 'PLAYER PROFILE'),
      el('h2', 'lobby-side-heading', '你的身份'),
    );
    const nameWrap = el('label', 'lobby-name-field');
    nameWrap.append(el('span', 'lobby-field-label', '你的昵称（必填）'));
    this.lobbyNameInput = el('input', 'lobby-name-input');
    this.lobbyNameInput.type = 'text';
    this.lobbyNameInput.maxLength = 24;
    this.lobbyNameInput.required = true;
    this.lobbyNameInput.placeholder = '输入昵称';
    this.lobbyNameInput.addEventListener('input', () => {
      this.callbacks.onPlayerNameChange(this.lobbyNameInput.value.trim());
    });
    nameWrap.append(this.lobbyNameInput);

    const createCard = el('div', 'lobby-create-card');
    createCard.append(
      el('h3', 'lobby-side-title', '开一桌新牌'),
      el('p', 'lobby-side-text', '配置起胡番数与圈风，开桌后其他设备会在右侧列表看到。'),
    );
    const lobbyCreate = el('button', 'btn primary lobby-create-btn', '创建房间');
    lobbyCreate.type = 'button';
    lobbyCreate.addEventListener('click', () => {
      if (!this.lobbyNameInput.value.trim()) {
        this.showToast('请输入昵称后再创建房间', ToastTone.Error);
        return;
      }
      if (!this.playerGender) {
        this.showToast('请先选择性别后再创建房间', ToastTone.Error);
        return;
      }
      this.callbacks.onCreateRoom();
    });
    const lobbyRefresh = el('button', 'btn ghost lobby-refresh-btn', '刷新房间列表');
    lobbyRefresh.type = 'button';
    lobbyRefresh.addEventListener('click', () => this.callbacks.onRefreshRooms());
    createCard.append(lobbyCreate, lobbyRefresh);
    side.append(sideHead, nameWrap, this.buildGenderField(), this.buildVoiceDialectField(), createCard);

    const main = el('section', 'lobby-main');
    const listHead = el('div', 'lobby-list-head');
    const listTitleWrap = el('div', 'lobby-list-title-wrap');
    listTitleWrap.append(el('h3', 'lobby-list-title', '房间列表'));
    this.lobbyListCount = el('span', 'lobby-list-count', '');
    listTitleWrap.append(this.lobbyListCount);
    this.lobbyPager = el('div', 'lobby-pager hidden');
    this.lobbyPagerPrev = el('button', 'btn ghost small lobby-pager-btn', '上一页');
    this.lobbyPagerPrev.type = 'button';
    this.lobbyPagerPrev.addEventListener('click', () => this.turnLobbyPage(-1));
    this.lobbyPagerLabel = el('span', 'lobby-pager-label', '');
    this.lobbyPagerNext = el('button', 'btn ghost small lobby-pager-btn', '下一页');
    this.lobbyPagerNext.type = 'button';
    this.lobbyPagerNext.addEventListener('click', () => this.turnLobbyPage(1));
    this.lobbyPager.append(this.lobbyPagerPrev, this.lobbyPagerLabel, this.lobbyPagerNext);
    listHead.append(listTitleWrap, el('span', 'lobby-list-hint', '选一张空位牌桌加入'), this.lobbyPager);
    this.lobbyRoomList = el('div', 'lobby-room-list');
    main.append(listHead, this.lobbyRoomList);
    listView.append(side, main);
    this.lobbyListView = listView;

    // 等待视图：一张四人牌桌，四个座位围绕房间号
    const roomView = el('div', 'lobby-wait-view hidden');
    const waitHead = el('div', 'lobby-wait-head');
    this.lobbyWaitTitle = el('h2', 'lobby-wait-title', '');
    this.lobbyWaitSub = el('p', 'lobby-wait-sub', '');
    waitHead.append(this.lobbyWaitTitle, this.lobbyWaitSub);
    const waitCard = el('section', 'lobby-wait-card');
    const arena = el('div', 'lobby-arena');
    const leftCol = el('div', 'lobby-side-col left');
    const rightCol = el('div', 'lobby-side-col right');
    const compass = el('div', 'lobby-compass');
    const tableDecor = el('div', 'lobby-table-decor');
    tableDecor.setAttribute('aria-hidden', 'true');
    tableDecor.innerHTML =
      '<i class="lobby-table-ticks"></i><i class="lobby-table-aura"></i><i class="lobby-table-disc"></i>';
    for (let seat = 0; seat < 4; seat += 1) {
      const seatEl = el('div', `lobby-seat seat-${seat}`);
      this.lobbySeats.push(seatEl);
    }
    const center = el('div', 'lobby-table-center');
    this.lobbyCenterEmblem = el('span', 'lobby-center-emblem', '東');
    center.append(this.lobbyCenterEmblem, el('span', 'lobby-code-label', '房间号'));
    this.lobbyRoomCode = el('strong', 'lobby-table-code', '----');
    this.lobbyCenterActionBtn = el('button', 'lobby-center-action hidden', '开始');
    this.lobbyCenterActionBtn.type = 'button';
    this.lobbyRoomName = el('span', 'lobby-table-room-name', '');
    center.append(this.lobbyRoomCode, this.lobbyCenterActionBtn, this.lobbyRoomName);
    compass.append(tableDecor, center);
    this.lobbyCompass = compass;
    this.lobbyCompass.addEventListener('click', () => this.triggerLobbyCenterAction());
    // 东风位(0)在左上角，按顺时针依次为南(右上)、西(右下)、北(左下)
    leftCol.append(this.lobbySeats[0], this.lobbySeats[3]);
    rightCol.append(this.lobbySeats[1], this.lobbySeats[2]);
    arena.append(leftCol, compass, rightCol);

    const waitFooter = el('div', 'lobby-wait-footer');
    this.lobbyRoomHint = el('p', 'lobby-room-hint', '');
    waitFooter.append(this.lobbyRoomHint);
    waitCard.append(arena, waitFooter);
    roomView.append(waitHead, waitCard);
    this.lobbyRoomView = roomView;

    lobbyShell.append(lobbyTop, this.lobbyListView, this.lobbyRoomView);
    // 连接状态胶囊放在大厅/等待房间页右下角
    // 进入等待房间页的轻量加载层：首次渲染房间页前先绘制，最短展示 300ms 后淡出
    this.roomLoadingOverlay = el('div', 'room-loading-overlay hidden');
    this.roomLoadingOverlay.setAttribute('role', 'status');
    this.roomLoadingOverlay.setAttribute('aria-live', 'polite');
    const roomLoadingCard = el('div', 'room-loading-card');
    const roomLoadingSeal = el('span', 'room-loading-seal', '麻');
    this.roomLoadingRoom = el('p', 'room-loading-room', '');
    const roomLoadingBar = el('div', 'room-loading-bar');
    roomLoadingBar.setAttribute('aria-hidden', 'true');
    roomLoadingCard.append(
      roomLoadingSeal,
      el('h3', 'room-loading-title', '正在进入房间'),
      this.roomLoadingRoom,
      roomLoadingBar,
      el('p', 'room-loading-hint', '正在布置牌桌与座位…'),
    );
    this.roomLoadingOverlay.append(roomLoadingCard);
    this.lobbyModal.append(lobbyShell, this.lobbyStatus, this.roomLoadingOverlay);
    this.root.append(this.lobbyModal);

    // 个人中心（最外层）：个人资料 + 对局记录列表 / 详情
    this.personalCenterPage = el('div', 'lobby-page personal-page hidden');
    this.startLobbyInkFx(this.personalCenterPage);
    const pcShell = el('div', 'lobby-shell');
    const pcTop = el('header', 'lobby-top');
    const pcBrand = el('div', 'lobby-brand');
    pcBrand.append(el('span', 'lobby-brand-mark', '录'));
    const pcBrandText = el('div', 'lobby-brand-text');
    pcBrandText.append(
      el('h2', 'lobby-title', '个人中心'),
      el('p', 'lobby-sub', 'PERSONAL CENTER · 对局记录'),
    );
    pcBrand.append(pcBrandText);
    this.pcBackBtn = el('button', 'btn ghost small pc-back', '返回大厅');
    this.pcBackBtn.type = 'button';
    this.pcBackBtn.addEventListener('click', () => this.closePersonalCenter());
    pcTop.append(pcBrand, this.pcBackBtn);

    const pcGrid = el('div', 'pc-grid');
    const pcProfile = el('aside', 'lobby-side pc-profile');
    this.pcAvatar = el('span', 'pc-avatar', '麻');
    this.pcName = el('strong', 'pc-name', '未设置昵称');
    this.pcMeta = el('span', 'pc-meta', '');
    const pcIdentity = el('div', 'pc-identity');
    pcIdentity.append(this.pcName, this.pcMeta);
    const pcProfileHead = el('div', 'pc-profile-head');
    pcProfileHead.append(this.pcAvatar, pcIdentity);
    const pcStats = el('div', 'pc-stats');
    const statGames = el('div', 'pc-stat');
    this.pcStatGames = el('strong', 'pc-stat-value', '0');
    statGames.append(this.pcStatGames, el('span', 'pc-stat-label', '对局'));
    const statWins = el('div', 'pc-stat');
    this.pcStatWins = el('strong', 'pc-stat-value', '0');
    statWins.append(this.pcStatWins, el('span', 'pc-stat-label', '和牌'));
    const statMaxFan = el('div', 'pc-stat');
    this.pcStatMaxFan = el('strong', 'pc-stat-value', '0');
    statMaxFan.append(this.pcStatMaxFan, el('span', 'pc-stat-label', '最高番'));
    pcStats.append(statGames, statWins, statMaxFan);
    const pcVersion = el('div', 'pc-version');
    const pcVersionHead = el('div', 'pc-version-head');
    this.pcVersionEnv = el('span', 'pc-version-env', '');
    pcVersionHead.append(el('span', 'pc-version-label', '版本信息'), this.pcVersionEnv);
    this.pcVersionName = el('strong', 'pc-version-name', '');
    this.pcVersionMeta = el('span', 'pc-version-meta', '');
    const pcVersionRow = el('div', 'pc-version-row');
    pcVersionRow.append(this.pcVersionName, this.pcVersionMeta);
    this.pcUpdateBtn = el('button', 'btn ghost small pc-update-btn', '检查版本更新');
    this.pcUpdateBtn.type = 'button';
    this.pcUpdateBtn.title = '检查是否有新版本';
    this.pcUpdateBtn.addEventListener('click', () => this.handlePcCheckUpdate());
    this.pcUpdateStatus = el('p', 'pc-version-status', '');
    pcVersion.append(pcVersionHead, pcVersionRow, this.pcUpdateBtn, this.pcUpdateStatus);
    const pcNote = el(
      'p',
      'pc-note',
      '每局结算后自动记录开局时间、同桌玩家与和牌牌面；记录保存在本机，仅当前设备可见。',
    );
    pcProfile.append(pcProfileHead, pcStats, pcVersion, pcNote);

    const pcMain = el('section', 'lobby-main pc-main');
    this.pcListView = el('div', 'pc-list-view');
    const pcListHead = el('div', 'lobby-list-head');
    const pcTitleWrap = el('div', 'lobby-list-title-wrap');
    pcTitleWrap.append(el('h3', 'lobby-list-title', '对局记录'));
    this.pcRecordCount = el('span', 'lobby-list-count', '');
    pcTitleWrap.append(this.pcRecordCount);
    this.pcPager = el('div', 'lobby-pager hidden');
    this.pcPagerPrev = el('button', 'btn ghost small lobby-pager-btn pc-pager-btn', '上一页');
    this.pcPagerPrev.type = 'button';
    this.pcPagerPrev.addEventListener('click', () => this.turnPersonalPage(-1));
    this.pcPagerLabel = el('span', 'lobby-pager-label', '');
    this.pcPagerNext = el('button', 'btn ghost small lobby-pager-btn pc-pager-btn', '下一页');
    this.pcPagerNext.type = 'button';
    this.pcPagerNext.addEventListener('click', () => this.turnPersonalPage(1));
    this.pcPager.append(this.pcPagerPrev, this.pcPagerLabel, this.pcPagerNext);
    pcListHead.append(
      pcTitleWrap,
      el('span', 'lobby-list-hint', '点击一条记录查看对局玩家与和牌牌面'),
      this.pcPager,
    );
    this.pcRecordList = el('div', 'pc-record-list');
    this.pcListView.append(pcListHead, this.pcRecordList);

    this.pcDetailView = el('div', 'pc-detail-view hidden');
    const pcDetailHead = el('div', 'lobby-list-head pc-detail-head');
    pcDetailHead.append(el('h3', 'lobby-list-title', '对局详情'));
    const pcDetailBack = el('button', 'btn ghost small pc-detail-back', '返回列表');
    pcDetailBack.type = 'button';
    pcDetailBack.addEventListener('click', () => {
      this.pcSelectedRecordId = null;
      this.pcDetailView.classList.add('hidden');
      this.pcListView.classList.remove('hidden');
    });
    pcDetailHead.append(pcDetailBack);
    this.pcDetailStage = el('div', 'pc-detail-stage');
    this.pcDetailView.append(pcDetailHead, this.pcDetailStage);
    pcMain.append(this.pcListView, this.pcDetailView);

    pcGrid.append(pcProfile, pcMain);
    pcShell.append(pcTop, pcGrid);
    this.personalCenterPage.append(pcShell);
    this.root.append(this.personalCenterPage);

    // 累计记分板弹窗：风盘战报（左 6 席位罗盘 / 右 4 宽松可滚动流水）
    this.scoreModal = el('div', 'modal-backdrop hidden score-modal');
    this.scorePanel = el('div', 'sb-panel');
    this.scorePanel.setAttribute('aria-label', '风盘战报');
    const sbWash1 = el('i', 'sb-p-wash p1');
    sbWash1.setAttribute('aria-hidden', 'true');
    const sbWash2 = el('i', 'sb-p-wash p2');
    sbWash2.setAttribute('aria-hidden', 'true');
    const sbSweep = el('i', 'sb-sweep');
    sbSweep.setAttribute('aria-hidden', 'true');

    const sbHead = el('header', 'sb-head');
    const sbBrand = el('div', 'sb-brand');
    const sbTitles = el('div', 'sb-titles');
    sbTitles.append(
      el('div', 'sb-kicker', 'MATCH REPORT · 牌局战报'),
      el('h1', 'sb-h1', '风盘战报'),
    );
    this.scoreSubtitle = el('div', 'sb-sub', '');
    sbTitles.append(this.scoreSubtitle);
    sbBrand.append(el('span', 'sb-seal', '战报'), sbTitles);
    const sbHeadSide = el('div', 'sb-head-side');
    const sbPill = el('span', 'sb-pill');
    this.scoreHandCount = el('b', '', '0');
    sbPill.append('已结 ', this.scoreHandCount, ' 局 · 四家零和');
    const sbCloseTop = el('button', 'sb-btn sb-btn-ghost', '收起');
    sbCloseTop.type = 'button';
    sbCloseTop.addEventListener('click', () => this.hideScoreboard());
    sbHeadSide.append(sbPill, sbCloseTop);
    sbHead.append(sbBrand, sbHeadSide);

    const sbContent = el('div', 'sb-content');
    const sbArena = el('section', 'sb-arena');
    sbArena.setAttribute('aria-label', '四家累计');
    this.scoreColLeft = el('div', 'sb-side-col left');
    this.scoreColRight = el('div', 'sb-side-col right');
    const sbCompass = el('div', 'sb-compass');
    sbCompass.setAttribute('aria-hidden', 'true');
    sbCompass.append(
      el('i', 'sb-compass-orbit'),
      el('i', 'sb-compass-ticks'),
      el('i', 'sb-compass-aura'),
      el('i', 'sb-compass-disc'),
    );
    const sbCore = el('div', 'sb-core');
    this.scoreCoreEmblem = el('span', 'sb-core-emblem', '東');
    this.scoreCoreLabel = el('span', 'sb-core-label', '东风圈 · 已战');
    const sbCoreNum = el('strong', 'sb-core-num');
    this.scoreCoreHands = el('span', '', '0');
    sbCoreNum.append(this.scoreCoreHands, el('small', '', '局'));
    sbCore.append(
      this.scoreCoreEmblem,
      this.scoreCoreLabel,
      sbCoreNum,
      el('span', 'sb-core-sub', '四家零和 · 累计得分'),
    );
    sbCompass.append(sbCore);
    sbArena.append(this.scoreColLeft, sbCompass, this.scoreColRight);

    const sbLog = el('aside', 'sb-log');
    sbLog.setAttribute('aria-label', '对局流水');
    const sbLogHead = el('div', 'sb-log-head');
    sbLogHead.append(el('h2', 'sb-log-title', '对局战报'), el('span', 'sb-log-hint', '最新在前 · 上下滚动'));
    this.scoreLogCols = el('div', 'sb-log-cols');
    this.scoreLogBody = el('div', 'sb-log-body');
    sbLog.append(sbLogHead, this.scoreLogCols, this.scoreLogBody);
    sbContent.append(sbArena, sbLog);

    const sbFoot = el('footer', 'sb-foot');
    const sbFootNote = el('span', 'sb-foot-note');
    const makeLegend = (dotClass: string, text: string): HTMLElement => {
      const item = el('span', 'sb-legend-item');
      item.append(el('i', `sb-lg-dot ${dotClass}`), text);
      return item;
    };
    sbFootNote.append(
      makeLegend('win', '朱砂记胜'),
      makeLegend('lose', '青黛记负'),
      el('span', 'optional', '悬停席位可高亮右侧得分列'),
    );
    const sbFootRight = el('span', 'sb-foot-right');
    const sbCloseBtn = el('button', 'sb-btn sb-btn-primary', '合上战报');
    sbCloseBtn.type = 'button';
    sbCloseBtn.addEventListener('click', () => this.hideScoreboard());
    sbFootRight.append(sbCloseBtn);
    sbFoot.append(sbFootNote, sbFootRight);

    // 弹窗内金色浮尘：静态 DOM，显示弹窗时动画自动启动
    const sbMotes: HTMLElement[] = [];
    for (let i = 0; i < 12; i += 1) {
      const mote = el('i', 'sb-mote');
      mote.setAttribute('aria-hidden', 'true');
      const size = 2 + Math.random() * 3;
      mote.style.left = `${4 + Math.random() * 92}%`;
      mote.style.width = `${size}px`;
      mote.style.height = `${size}px`;
      mote.style.opacity = String(0.25 + Math.random() * 0.35);
      mote.style.setProperty('--drift', `${(Math.random() * 60 - 30).toFixed(0)}px`);
      mote.style.animationDuration = `${12 + Math.random() * 10}s`;
      mote.style.animationDelay = `${-Math.random() * 20}s`;
      sbMotes.push(mote);
    }
    this.scorePanel.append(sbWash1, sbWash2, sbSweep, sbHead, sbContent, sbFoot, ...sbMotes);
    this.scoreModal.append(this.scorePanel);
    this.root.append(this.scoreModal);

    // 快捷测试（Mock 交互场景）弹窗
    this.mockModal = el('div', 'modal-backdrop hidden mock-modal');
    const mockCard = el('div', 'mock-card panel');
    const mockHead = el('div', 'mock-head');
    mockHead.append(
      el('div', 'result-kicker', 'MOCK LAB'),
      el('h2', 'room-title', '快捷测试'),
      el('p', 'room-subtitle', '一键构造吃、碰、杠、听、胡等局面，验证牌面按钮、悬浮提示与动画'),
    );
    const mockGrid = el('div', 'mock-grid');
    for (const scenario of MOCK_SCENARIOS) {
      const item = el('button', 'mock-item');
      item.type = 'button';
      item.dataset.mockId = scenario.id;
      item.append(
        el('span', 'mock-item-label', scenario.label),
        el('span', 'mock-item-desc', scenario.description),
      );
      item.addEventListener('click', () => {
        this.hideMockModal();
        this.callbacks.onLoadMock(scenario.id);
      });
      mockGrid.append(item);
    }
    const mockFoot = el('div', 'mock-foot');
    this.mockNote = el(
      'span',
      'mock-note',
      '提示：部分局面会暂停自动对手（如听牌/补花），点右下角「继续」恢复；不影响当前房间的 8 番设置。',
    );
    mockFoot.append(this.mockNote);
    const mockClose = el('button', 'btn ghost', '关闭');
    mockClose.type = 'button';
    mockClose.addEventListener('click', () => this.hideMockModal());
    mockFoot.append(mockClose);
    mockCard.append(mockHead, mockGrid, mockFoot);
    this.mockModal.append(mockCard);
    this.root.append(this.mockModal);

    // 剩余牌弹窗：按牌墙原始顺序展示全部未翻开的剩余牌
    this.remainingModal = el('div', 'modal-backdrop remaining-modal hidden');
    const remainingCard = el('div', 'remaining-card panel');
    const remainingHead = el('div', 'remaining-head');
    this.remainingSub = el('p', 'room-subtitle', '');
    remainingHead.append(
      el('div', 'result-kicker', 'REMAINING WALL'),
      el('h2', 'room-title', '剩余牌'),
      this.remainingSub,
    );
    this.remainingGrid = el('div', 'remaining-grid');
    this.remainingEmpty = el('div', 'remaining-empty hidden', '牌墙已摸完，无剩余牌');
    const remainingFoot = el('div', 'remaining-foot');
    remainingFoot.append(el('span', 'remaining-note', '按实际摸牌顺序排列'));
    const remainingClose = el('button', 'btn primary remaining-close', '关闭');
    remainingClose.type = 'button';
    remainingClose.addEventListener('click', () => this.hideRemainingModal());
    remainingFoot.append(remainingClose);
    remainingCard.append(remainingHead, this.remainingGrid, this.remainingEmpty, remainingFoot);
    this.remainingModal.append(remainingCard);
    this.root.append(this.remainingModal);

    // 分享房间弹窗：当前页面链接的二维码
    this.shareModal = el('div', 'modal-backdrop hidden share-modal');
    const shareCard = el('div', 'share-card panel');
    const shareHead = el('div', 'share-head');
    this.shareSub = el('p', 'room-subtitle', '');
    shareHead.append(
      el('div', 'result-kicker', 'SHARE ROOM'),
      el('h2', 'room-title', '分享房间'),
      this.shareSub,
    );
    const shareQrWrap = el('div', 'share-qr');
    this.shareQrImg = new Image();
    this.shareQrImg.className = 'share-qr-img';
    this.shareQrImg.alt = '当前页面二维码';
    this.shareQrImg.draggable = false;
    shareQrWrap.append(this.shareQrImg);
    this.shareLink = el('p', 'share-link', '');
    const shareActions = el('div', 'share-actions');
    const shareCopy = el('button', 'btn ghost share-copy', '复制链接');
    shareCopy.type = 'button';
    shareCopy.addEventListener('click', () => void this.copyUrl(this.shareUrl || window.location.href));
    const shareClose = el('button', 'btn primary share-close', '关闭');
    shareClose.type = 'button';
    shareClose.addEventListener('click', () => this.hideShareModal());
    shareActions.append(shareCopy, shareClose);
    shareCard.append(shareHead, shareQrWrap, this.shareLink, shareActions);
    this.shareModal.append(shareCard);
    this.root.append(this.shareModal);

    // 日志弹窗：复制 / 下载 / 发送日志
    this.logsModal = el('div', 'modal-backdrop hidden logs-modal');
    const logsCard = el('div', 'logs-card panel');
    const logsHead = el('div', 'logs-head');
    const logsHeadText = el('div', 'logs-head-text');
    this.logsSub = el('p', 'room-subtitle', '');
    logsHeadText.append(
      el('div', 'result-kicker', 'DEBUG LOGS'),
      el('h2', 'room-title', '日志'),
      this.logsSub,
    );
    const logsClose = el('button', 'logs-close');
    logsClose.type = 'button';
    logsClose.title = '关闭日志弹窗';
    logsClose.setAttribute('aria-label', '关闭日志弹窗');
    logsClose.innerHTML =
      '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    logsClose.addEventListener('click', () => this.hideLogsModal());
    logsHead.append(logsHeadText, logsClose);
    const logsActions = el('div', 'logs-actions');
    this.logsCopyBtn = el('button', 'btn primary logs-copy', '复制');
    this.logsCopyBtn.type = 'button';
    this.logsCopyBtn.addEventListener('click', () => {
      void this.copyDebugLogs().then((copied) => {
        this.logsSub.textContent = copied ? '日志已复制到剪贴板' : '复制失败，可改用下载日志';
      });
    });
    this.logsDownloadBtn = el('button', 'btn ghost logs-download', '下载日志');
    this.logsDownloadBtn.type = 'button';
    this.logsDownloadBtn.addEventListener('click', () => this.downloadDebugLogs());
    this.logsSendBtn = el('button', 'btn ghost logs-send', '发送日志');
    this.logsSendBtn.type = 'button';
    this.logsSendBtn.addEventListener('click', () => void this.sendDebugLogs());
    const logsClearBtn = el('button', 'btn ghost logs-clear', '清空日志');
    logsClearBtn.type = 'button';
    logsClearBtn.title = '清空本机调试日志';
    logsClearBtn.addEventListener('click', () => {
      const cleared = getDebugLogs().length;
      clearDebugLogs();
      this.logsSub.textContent = cleared > 0 ? `已清空 ${cleared} 条日志` : '暂无日志';
      this.showToast(cleared > 0 ? `已清空 ${cleared} 条日志` : '暂无日志可清空', ToastTone.Info);
    });
    logsActions.append(this.logsCopyBtn, this.logsDownloadBtn, this.logsSendBtn, logsClearBtn);
    const logsNote = el('p', 'logs-note', '日志仅包含本机运行信息；发送后可在服务端 /api/client-logs 查看');
    logsCard.append(logsHead, logsActions, logsNote);
    this.logsModal.append(logsCard);
    this.root.append(this.logsModal);

    // 版本更新提示弹窗：发现新版本 / 已是最新 / 检查或下载失败，均提供复制日志与下载日志
    this.updateModal = el('div', 'modal-backdrop hidden update-modal');
    const updateCard = el('div', 'logs-card update-card panel');
    const updateHead = el('div', 'logs-head');
    const updateHeadText = el('div', 'logs-head-text');
    this.updateTitle = el('h2', 'room-title', '版本更新');
    this.updateSub = el('p', 'room-subtitle', '');
    updateHeadText.append(el('div', 'result-kicker', 'VERSION UPDATE'), this.updateTitle, this.updateSub);
    const updateClose = el('button', 'logs-close');
    updateClose.type = 'button';
    updateClose.title = '关闭版本更新弹窗';
    updateClose.setAttribute('aria-label', '关闭版本更新弹窗');
    updateClose.innerHTML =
      '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    updateClose.addEventListener('click', () => this.hideUpdateModal());
    updateHead.append(updateHeadText, updateClose);
    this.updateBody = el('div', 'update-body');
    this.updateActions = el('div', 'update-actions');
    updateCard.append(updateHead, this.updateBody, this.updateActions);
    this.updateModal.append(updateCard);
    this.root.append(this.updateModal);

    this.pauseChip = el('button', 'pause-chip hidden', '已暂停自动动作 · 点击继续');
    this.pauseChip.type = 'button';
    this.pauseChip.addEventListener('click', () => this.callbacks.onResumeBots());
    this.root.append(this.pauseChip);

    // 移动端记分板入口（座位面板在窄屏下隐藏）
    const scoreFab = el('button', 'score-fab', '');
    scoreFab.type = 'button';
    scoreFab.title = '查看累计得分与每局记录';
    scoreFab.setAttribute('aria-label', '记分板');
    scoreFab.innerHTML =
      '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 20V10M12 20V4M19 20v-7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg><span>记分</span>';
    scoreFab.addEventListener('click', () => this.openScoreboard());
    topRight.append(scoreFab);

    this.applyPortVisibility();
    this.setupNativeUpdate();
  }

  private syncMenu(): void {
    this.menuDrawer.classList.toggle('hidden', !this.menuOpen);
    this.menuScrim.classList.toggle('hidden', !this.menuOpen);
    this.menuBtn.classList.toggle('active', this.menuOpen);
    this.menuBtn.setAttribute('aria-expanded', this.menuOpen ? 'true' : 'false');
    if (this.menuOpen) this.fitMenuDrawer();
  }

  toggleMenu(): void {
    this.menuOpen = !this.menuOpen;
    this.syncMenu();
  }

  closeMenu(): void {
    if (!this.menuOpen) return;
    this.menuOpen = false;
    this.syncMenu();
  }

  isMenuOpen(): boolean {
    return this.menuOpen;
  }

  private toggleViewDebug(): void {
    const willShow = this.viewDebugPanel.classList.contains('hidden');
    this.viewDebugPanel.classList.toggle('hidden', !willShow);
    this.viewDebugToggleBtn.classList.toggle('active', willShow);
    if (willShow) this.syncViewDebugSliders();
  }

  private closeViewDebug(): void {
    if (this.viewDebugPanel.classList.contains('hidden')) return;
    this.viewDebugPanel.classList.add('hidden');
    this.viewDebugToggleBtn.classList.remove('active');
  }

  private syncViewDebugSliders(): void {
    const deg = Math.max(30, Math.min(80, Math.round(this.callbacks.getCameraElevationDeg())));
    this.viewDebugSlider.value = String(deg);
    this.viewDebugValue.textContent = `${deg}°`;
    const handDeg = Math.max(0, Math.min(90, Math.round(this.callbacks.getHandTiltDeg())));
    this.viewDebugHandSlider.value = String(handDeg);
    this.viewDebugHandValue.textContent = `${handDeg}°`;
    const riverPercent = Math.max(50, Math.min(100, Math.round(this.callbacks.getRiverSizePercent())));
    this.viewDebugRiverSlider.value = String(riverPercent);
    this.viewDebugRiverValue.textContent = `${riverPercent}%`;
    const revealPercent = Math.max(50, Math.min(200, Math.round(this.callbacks.getRevealSizePercent())));
    this.viewDebugRevealSlider.value = String(revealPercent);
    this.viewDebugRevealValue.textContent = `${revealPercent}%`;
    const platePercent = Math.max(80, Math.min(200, Math.round(this.callbacks.getCenterPlateSizePercent())));
    this.viewDebugPlateSlider.value = String(platePercent);
    this.viewDebugPlateValue.textContent = `${platePercent}%`;
    const markerPlacement = this.callbacks.getTingMarkerPlacement();
    this.viewDebugMarkerValue.textContent = TING_MARKER_PLACEMENT_LABELS[markerPlacement] ?? '';
    for (const [placement, btn] of this.viewDebugMarkerButtons) {
      btn.classList.toggle('active', placement === markerPlacement);
    }
  }

  /** 读取弹窗容器可用于放置卡片的内部尺寸 */
  private modalContentSize(host: HTMLElement): { width: number; height: number } {
    const style = getComputedStyle(host);
    const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    return {
      width: Math.max(0, host.clientWidth - padX),
      height: Math.max(0, host.clientHeight - padY),
    };
  }

  /** 弹窗内容超过可视区域时整体等比缩放兜底，确保无滚动条且内容不被裁切 */
  private applyFitScale(card: HTMLElement | null, availWidth: number, availHeight: number): void {
    if (!card || availWidth <= 0 || availHeight <= 0) return;
    card.style.removeProperty('--fit-scale');
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    if (width <= 0 || height <= 0) return;
    const scale = Math.min(1, availWidth / width, availHeight / height);
    if (scale < 0.995) {
      card.style.setProperty('--fit-scale', String(Math.floor(scale * 1000) / 1000));
    }
  }

  private fitModalCard(card: HTMLElement | null): void {
    if (!card) return;
    const host = card.parentElement;
    if (!host || host.classList.contains('hidden')) return;
    const { width, height } = this.modalContentSize(host);
    this.applyFitScale(card, width, height);
  }

  private fitMenuDrawer(): void {
    if (!this.menuOpen) return;
    this.applyFitScale(this.menuDrawer, this.root.clientWidth, this.root.clientHeight);
  }

  private refitOpenDialogs(): void {
    this.fitMenuDrawer();
    const targets: Array<[HTMLElement, string]> = [
      [this.roomModal, '.room-card'],
      [this.personalModal, '.room-card'],
      [this.confirmModal, '.room-card'],
      [this.mockModal, '.mock-card'],
      [this.remainingModal, '.remaining-card'],
      [this.logsModal, '.logs-card'],
      [this.updateModal, '.update-card'],
      [this.modal, '.rc-a'],
      [this.windSwapOverlay, '.wind-swap-card'],
    ];
    for (const [modal, selector] of targets) {
      if (modal.classList.contains('hidden')) continue;
      this.fitModalCard(modal.querySelector<HTMLElement>(selector));
    }
    if (!this.scoreModal.classList.contains('hidden')) this.fitScoreboardPanel();
    if (!this.lobbyModal.classList.contains('hidden')) this.renderLobbyRooms();
    if (this.isPersonalCenterOpen()) this.renderPersonalCenter();
  }

  openMockModal(): void {
    this.mockModal.classList.remove('hidden');
    this.fitModalCard(this.mockModal.querySelector<HTMLElement>('.mock-card'));
  }

  hideMockModal(): void {
    this.mockModal.classList.add('hidden');
  }

  setBotsPaused(paused: boolean): void {
    this.pauseChip.classList.toggle('hidden', !paused);
    this.root.classList.toggle('bots-paused', paused);
  }

  private syncRoomWindButtons(): void {
    for (const btn of this.roomWindButtons) {
      btn.classList.toggle('active', btn.dataset.wind === this.roomWind);
    }
  }

  private syncRoomBotLevelButtons(): void {
    for (const btn of this.roomBotLevelButtons) {
      btn.classList.toggle('active', btn.dataset.botLevel === this.roomBotLevel);
    }
  }

  private syncRoomFeltButtons(): void {
    for (const btn of this.roomFeltButtons) {
      btn.classList.toggle('active', btn.dataset.feltTheme === this.roomFeltTheme);
    }
  }

  openRoomSettings(settings: RoomFormSettings): void {
    this.roomWind = settings.roundWind;
    this.roomBotLevel = settings.botLevel ?? BotLevel.Easy;
    this.roomFeltTheme = settings.feltTheme ?? DEFAULT_FELT_THEME;
    this.roomVoiceDialect = settings.voiceDialect ?? this.voiceDialect;
    this.roomEightFan.checked = settings.requireEightFan;
    this.roomSound.checked = Boolean(settings.soundEnabled);
    this.syncRoomWindButtons();
    this.syncRoomBotLevelButtons();
    this.syncRoomFeltButtons();
    this.syncVoiceDialectButtons();
    this.roomModal.classList.remove('hidden');
    this.fitModalCard(this.roomModal.querySelector<HTMLElement>('.room-card'));
  }

  hideRoomSettings(): void {
    this.roomModal.classList.add('hidden');
  }

  isRoomSettingsOpen(): boolean {
    return !this.roomModal.classList.contains('hidden');
  }

  showPersonalSettings(settings: {
    soundEnabled: boolean;
    feltTheme: FeltTheme;
    voiceDialect?: VoiceDialect;
  }): void {
    this.personalSound.checked = settings.soundEnabled;
    if (settings.voiceDialect) this.voiceDialect = settings.voiceDialect;
    this.syncVoiceDialectButtons();
    this.setPersonalFeltTheme(settings.feltTheme);
    this.personalModal.classList.remove('hidden');
    this.fitModalCard(this.personalModal.querySelector<HTMLElement>('.room-card'));
  }

  hidePersonalSettings(): void {
    this.personalModal.classList.add('hidden');
  }

  isPersonalSettingsOpen(): boolean {
    return !this.personalModal.classList.contains('hidden');
  }

  setPersonalSoundEnabled(enabled: boolean): void {
    this.personalSound.checked = enabled;
  }

  setPersonalFeltTheme(theme: FeltTheme): void {
    this.personalFeltTheme = theme;
    for (const btn of this.personalFeltButtons) {
      btn.classList.toggle('active', btn.dataset.personalFeltTheme === this.personalFeltTheme);
    }
  }

  configureRoomModal(mode: AppMode): void {
    this.modalLeave.classList.remove('hidden');
    this.modalAgain.textContent = '确认';
    if (mode === AppMode.Remote) {
      this.roomTitle.textContent = '创建联机房间';
      this.roomSub.textContent = '配置对局设置并创建房间，其他设备可在房间列表中选择加入';
      this.roomStartBtn.textContent = '创建房间';
    } else {
      this.roomTitle.textContent = '创建房间';
      this.roomSub.textContent = '配置本局对局设置，点击「开始对局」后生效';
      this.roomStartBtn.textContent = '开始对局';
    }
  }

  setLeaveMatchVisible(visible: boolean): void {
    this.btnLeaveMatch.classList.toggle('hidden', !visible);
  }

  showConfirm(options: {
    title: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
    danger?: boolean;
    onConfirm: () => void;
    onCancel?: () => void;
  }): void {
    this.confirmTitle.textContent = options.title;
    this.confirmMessage.textContent = options.message;
    this.confirmOk.textContent = options.confirmLabel ?? '确认';
    this.confirmOk.classList.toggle('danger', options.danger !== false);
    this.confirmOk.classList.toggle('primary', options.danger === false);
    this.confirmCancel.textContent = options.cancelLabel ?? '取消';
    this.confirmOnOk = options.onConfirm;
    this.confirmOnCancel = options.onCancel ?? null;
    this.confirmModal.classList.remove('hidden');
    this.fitModalCard(this.confirmModal.querySelector<HTMLElement>('.room-card'));
  }

  hideConfirm(): void {
    this.confirmModal.classList.add('hidden');
    this.confirmOnOk = null;
    this.confirmOnCancel = null;
  }

  /** 性别选择：不预设默认值，必须由玩家主动选择（决定语音音色） */
  private buildGenderField(): HTMLElement {
    const field = el('div', 'lobby-gender-field');
    field.append(el('span', 'lobby-field-label', '性别（必选，决定语音音色）'), this.buildGenderGroup());
    return field;
  }

  private buildGenderGroup(): HTMLElement {
    const group = el('div', 'gender-seg');
    group.addEventListener('animationend', () => group.classList.remove('shake'));
    for (const gender of [PlayerGender.Male, PlayerGender.Female]) {
      const button = el('button', 'gender-chip', gender === PlayerGender.Male ? '男生' : '女生');
      button.type = 'button';
      button.dataset.gender = gender;
      button.addEventListener('click', () => this.selectGender(gender));
      this.genderButtons.push(button);
      group.append(button);
    }
    this.syncGenderButtons();
    return group;
  }

  /** 大厅里的语音语种选择（进入房间前可修改，仅本机生效） */
  private buildVoiceDialectField(): HTMLElement {
    const field = el('div', 'lobby-voice-field');
    field.append(el('span', 'lobby-field-label', '语音语种（仅本机）'));
    const group = el('div', 'gender-seg voice-seg');
    for (const [value, label] of VOICE_DIALECT_OPTIONS) {
      const button = el('button', 'gender-chip', label);
      button.type = 'button';
      button.dataset.voiceDialect = value;
      button.addEventListener('click', () => this.selectVoiceDialect(value));
      this.voiceDialectButtons.push(button);
      group.append(button);
    }
    this.syncVoiceDialectButtons();
    field.append(group);
    return field;
  }

  private selectVoiceDialect(dialect: VoiceDialect): void {
    if (this.voiceDialect === dialect) return;
    this.voiceDialect = dialect;
    this.syncVoiceDialectButtons();
    this.callbacks.onVoiceDialectChange(dialect);
  }

  private syncVoiceDialectButtons(): void {
    const sync = (buttons: readonly HTMLButtonElement[], expected: VoiceDialect) => {
      for (const button of buttons) {
        const active = button.dataset.voiceDialect === expected;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
      }
    };
    sync(this.voiceDialectButtons, this.voiceDialect);
    sync(this.personalVoiceDialectButtons, this.voiceDialect);
    sync(this.roomVoiceDialectButtons, this.roomVoiceDialect);
  }

  setVoiceDialect(dialect: VoiceDialect): void {
    this.voiceDialect = dialect;
    this.syncVoiceDialectButtons();
  }

  private selectGender(gender: PlayerGender): void {
    if (this.playerGender === gender) return;
    this.playerGender = gender;
    this.syncGenderButtons();
    this.callbacks.onPlayerGenderChange(gender);
  }

  private syncGenderButtons(): void {
    for (const button of this.genderButtons) {
      const active = this.playerGender !== null && button.dataset.gender === this.playerGender;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  setPlayerGender(gender: PlayerGender | null): void {
    this.playerGender = gender;
    this.syncGenderButtons();
  }

  setPlayerName(name: string): void {
    if (document.activeElement !== this.lobbyNameInput) this.lobbyNameInput.value = name;
  }

  getPlayerName(): string {
    return this.lobbyNameInput.value.trim();
  }

  setLobbyConnection(text: string, state: ConnectionStatus = ConnectionStatus.Offline): void {
    this.lobbyStatus.textContent = text;
    this.lobbyStatus.classList.toggle('connected', state === ConnectionStatus.Connected);
    this.lobbyStatus.classList.toggle('offline', state === ConnectionStatus.Offline);
    debugLog('lobby-status', `${text} (${state})`);
  }

  setLobbyRooms(rooms: RoomSummary[]): void {
    this.lobbyRooms = rooms;
    this.lobbyListCount.textContent = rooms.length ? `${rooms.length} 张牌桌` : '';
    this.renderLobbyRooms();
  }

  /** 大厅每页房间数：窄屏/极矮屏按可放下行数收缩，房间再多也翻页而不是出现滚动条 */
  private lobbyPageSize(): number {
    const width = this.root.clientWidth || window.innerWidth;
    const height = this.root.clientHeight || window.innerHeight;
    if (width <= 520) return 3;
    return height <= 370 ? 6 : LOBBY_PAGE_SIZE;
  }

  private turnLobbyPage(delta: number): void {
    const pageSize = this.lobbyPageSize();
    const pageCount = Math.max(1, Math.ceil(this.lobbyRooms.length / pageSize));
    const next = Math.min(Math.max(0, this.lobbyPageIndex + delta), pageCount - 1);
    if (next === this.lobbyPageIndex) return;
    this.lobbyPageIndex = next;
    this.renderLobbyRooms();
  }

  private renderLobbyRooms(): void {
    const rooms = this.lobbyRooms;
    this.lobbyRoomList.innerHTML = '';
    if (rooms.length === 0) {
      this.lobbyRoomList.classList.remove('sparse');
      this.lobbyPager.classList.add('hidden');
      const empty = el('div', 'lobby-empty');
      empty.append(
        el('strong', 'lobby-empty-title', '还没有开着的牌桌'),
        el('span', 'lobby-empty-desc', '在左侧创建一张牌桌，其他设备刷新列表后即可加入。'),
      );
      this.lobbyRoomList.append(empty);
      return;
    }
    const pageSize = this.lobbyPageSize();
    const pageCount = Math.ceil(rooms.length / pageSize);
    this.lobbyPageIndex = Math.min(Math.max(0, this.lobbyPageIndex), pageCount - 1);
    this.lobbyPager.classList.toggle('hidden', pageCount <= 1);
    this.lobbyPagerLabel.textContent = `${this.lobbyPageIndex + 1}/${pageCount}`;
    this.lobbyPagerPrev.disabled = this.lobbyPageIndex <= 0;
    this.lobbyPagerNext.disabled = this.lobbyPageIndex >= pageCount - 1;
    const pageRooms = rooms.slice(this.lobbyPageIndex * pageSize, (this.lobbyPageIndex + 1) * pageSize);
    this.lobbyRoomList.classList.toggle('sparse', pageRooms.length <= 2);
    const watermarkChars = ['東', '發', '中', '南', '西', '北'];
    pageRooms.forEach((room, roomIndex) => {
      const card = el('article', 'lobby-room-card');
      const watermark = el(
        'span',
        'lobby-room-wm',
        watermarkChars[(this.lobbyPageIndex * pageSize + roomIndex) % watermarkChars.length],
      );
      watermark.setAttribute('aria-hidden', 'true');
      const head = el('div', 'lobby-room-card-head');
      head.append(el('h4', 'lobby-room-name', room.name));
      const statusText =
        room.status === RoomStatus.Playing
          ? '对局中'
          : room.status === RoomStatus.WindSwap
            ? '换风确认'
            : room.status === RoomStatus.Finished
              ? '已结束'
              : '等待中';
      head.append(el('span', `lobby-room-badge ${room.status}`, statusText));

      const codeRow = el('div', 'lobby-room-code-row');
      codeRow.append(
        el('span', 'lobby-room-code-note', '房间号'),
        el('span', 'lobby-room-code', room.id),
      );

      const occupancy = el('div', 'lobby-room-occupancy');
      const seats = el('div', 'lobby-room-seats');
      for (let seat = 0; seat < room.maxPlayers; seat += 1) {
        seats.append(el('span', `lobby-seat-pip${seat < room.playerCount ? ' filled' : ''}`));
      }
      occupancy.append(seats, el('span', 'lobby-room-seat-count', `${room.playerCount}/${room.maxPlayers} 人`));

      const joinBtn = el('button', 'btn primary lobby-join-btn', '加入牌桌');
      joinBtn.type = 'button';
      const joinable = room.status === RoomStatus.Waiting && room.playerCount < room.maxPlayers;
      joinBtn.disabled = !joinable;
      joinBtn.textContent =
        room.status === RoomStatus.Playing
          ? '对局中'
          : room.status === RoomStatus.WindSwap
            ? '换风确认中'
            : room.playerCount >= room.maxPlayers
              ? '已满员'
              : '加入牌桌';
      joinBtn.addEventListener('click', () => this.callbacks.onJoinRoom(room.id));

      card.append(watermark, head, codeRow, occupancy, joinBtn);
      this.lobbyRoomList.append(card);
    });
  }

  private triggerLobbyCenterAction(): void {
    if (this.lobbyCenterAction === 'start' && !this.lobbyCenterActionBtn.disabled) {
      this.callbacks.onStartGame();
      return;
    }
    if (this.lobbyCenterAction === 'ready' && !this.lobbyCenterActionBtn.disabled) {
      this.callbacks.onReadyRoom();
    }
  }

  setRoute(route: AppRoute): void {
    // 只在路由真正变化时关闭抽屉：联机 start() 期间会在连接完成后重复
    // setRoute(Lobby)，若每次都关闭会把玩家刚打开的菜单误关掉
    if (this.currentRoute !== route) {
      this.currentRoute = route;
      this.closeMenu();
    }
    this.root.classList.toggle('route-lobby', route === AppRoute.Lobby);
    document.getElementById('app')?.classList.toggle('route-lobby', route === AppRoute.Lobby);
  }

  setLobbyCloseVisible(visible: boolean): void {
    this.lobbyClose.classList.toggle('hidden', !visible);
  }

  setLobbyLeaveVisible(visible: boolean): void {
    this.lobbyLeave.classList.toggle('hidden', !visible);
  }

  openLobby(): void {
    this.cancelRoomLoading();
    this.lobbyRoomVisibleId = null;
    this.personalCenterPage.classList.add('hidden');
    this.lobbyPersonal.classList.remove('hidden');
    this.lobbyClose.classList.add('hidden');
    this.lobbyLeave.classList.add('hidden');
    this.lobbyShare.classList.add('hidden');
    if (this.lobbyPageIndex !== 0) {
      this.lobbyPageIndex = 0;
      if (this.lobbyRooms.length > 0) this.renderLobbyRooms();
    }
    this.lobbyModal.classList.remove('hidden');
    this.lobbyListView.classList.remove('hidden');
    this.lobbyRoomView.classList.add('hidden');
  }

  private cancelRoomLoading(): void {
    this.roomLoadingSequence += 1;
    if (this.roomLoadingTimer !== null) {
      window.clearTimeout(this.roomLoadingTimer);
      this.roomLoadingTimer = null;
    }
    if (this.roomLoadingFadeTimer !== null) {
      window.clearTimeout(this.roomLoadingFadeTimer);
      this.roomLoadingFadeTimer = null;
    }
    this.roomLoadingPendingRender = false;
    this.roomPendingRender = null;
    this.roomLoadingOverlay.classList.add('hidden');
    this.roomLoadingOverlay.classList.remove('leaving');
  }

  private roomLoadingLabel(state: LobbyState): string {
    return state.name ? `${state.name} · 房间号 ${state.roomId}` : `房间号 ${state.roomId}`;
  }

  /** 首次进入等待房间：先绘制加载层，下一帧再渲染房间内容，并至少展示 300ms 遮住首帧卡顿 */
  private beginRoomLoading(state: LobbyState, selfId: string | null): void {
    this.cancelRoomLoading();
    this.lobbyRoomVisibleId = null;
    this.roomLoadingPendingRender = true;
    this.roomPendingRender = { state, selfId };
    this.roomLoadingRoom.textContent = this.roomLoadingLabel(state);
    this.roomLoadingStartedAt = performance.now();
    this.lobbyModal.classList.remove('hidden');
    this.roomLoadingOverlay.classList.remove('hidden', 'leaving');
    const sequence = ++this.roomLoadingSequence;
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (sequence !== this.roomLoadingSequence) return;
        const pending = this.roomPendingRender;
        if (!pending) return;
        this.renderLobbyRoom(pending.state, pending.selfId);
        this.roomLoadingPendingRender = false;
        const elapsed = performance.now() - this.roomLoadingStartedAt;
        const wait = Math.max(0, ROOM_LOADING_MIN_MS - elapsed);
        this.roomLoadingTimer = window.setTimeout(() => {
          this.roomLoadingTimer = null;
          if (sequence !== this.roomLoadingSequence) return;
          this.roomLoadingOverlay.classList.add('leaving');
          this.roomLoadingFadeTimer = window.setTimeout(() => {
            this.roomLoadingFadeTimer = null;
            if (sequence !== this.roomLoadingSequence) return;
            this.roomLoadingOverlay.classList.add('hidden');
            this.roomLoadingOverlay.classList.remove('leaving');
          }, ROOM_LOADING_FADE_MS);
        }, wait);
      });
    });
  }

  showLobbyRoom(state: LobbyState, selfId: string | null): void {
    // 房间页已渲染过：玩家加入/准备等后续状态更新直接刷新，不再重复闪加载层
    if (this.lobbyRoomVisibleId === state.roomId) {
      this.renderLobbyRoom(state, selfId);
      return;
    }
    // 首次渲染尚未执行：记录最新状态，等加载层绘制后再渲染
    if (this.roomLoadingPendingRender) {
      this.roomPendingRender = { state, selfId };
      this.roomLoadingRoom.textContent = this.roomLoadingLabel(state);
      return;
    }
    this.beginRoomLoading(state, selfId);
  }

  private renderLobbyRoom(state: LobbyState, selfId: string | null): void {
    this.lobbyRoomVisibleId = state.roomId;
    // 仅对局进行中可「返回牌桌」；其余状态（等待/本局结束/换风）显示「离开房间」
    const playing = state.status === RoomStatus.Playing;
    this.personalCenterPage.classList.add('hidden');
    this.lobbyPersonal.classList.add('hidden');
    this.lobbyClose.classList.toggle('hidden', !playing);
    this.lobbyLeave.classList.remove('hidden');
    this.lobbyShare.classList.remove('hidden');
    this.lobbyModal.classList.remove('hidden');
    this.lobbyListView.classList.add('hidden');
    this.lobbyRoomView.classList.remove('hidden');
    this.lobbyRoomCode.textContent = state.roomId;
    const windOrder = state.windOrder ?? [];
    const windsAssigned = windOrder.length === 4;
    const roundWindChar = WIND_CHARS[state.roundWind ?? state.settings.roundWind] ?? '东';
    this.lobbyRoomName.textContent = !windsAssigned
      ? `${state.name} · 等待开局`
      : state.matchEnded
        ? `${state.name} · 整盘结束`
        : `${state.name} · ${roundWindChar}风圈`;
    this.lobbyWaitTitle.textContent = this.lobbyRoomName.textContent;
    this.lobbyCenterEmblem.textContent = !windsAssigned
      ? '待'
      : roundWindChar === '东'
        ? '東'
        : roundWindChar;

    // 首次开局前不展示默认风向：按物理座位显示玩家，风向与庄家等待房主点击开始后随机揭晓
    const positionLabels = windsAssigned
      ? ['东风位', '南风位', '西风位', '北风位']
      : ['一号位', '二号位', '三号位', '四号位'];
    for (let seat = 0; seat < 4; seat += 1) {
      const seatEl = this.lobbySeats[seat];
      const occupantId = windsAssigned ? windOrder[seat] : null;
      const player = occupantId
        ? state.players.find((item) => item.id === occupantId)
        : state.players.find((item) => item.seat === seat);
      const isDealer = windsAssigned && Boolean(player && state.dealerId === player.id);
      seatEl.className = `lobby-seat seat-${seat}${player ? ' filled' : ''}${player && !player.connected ? ' offline' : ''}${isDealer ? ' dealer' : ''}${player && player.id === selfId ? ' self' : ''}`;
      seatEl.innerHTML = '';
      const posEl = el('span', 'lobby-seat-position', positionLabels[seat]);
      if (isDealer) posEl.append(el('span', 'lobby-dealer-tag', '庄'));
      seatEl.append(
        el('span', 'lobby-seat-wind', windsAssigned ? positionLabels[seat].charAt(0) : String(seat + 1)),
        posEl,
      );
      if (player) {
        const playerWrap = el('div', 'lobby-seat-player');
        const name = `${player.name}${player.id === state.hostPlayerId ? ' · 房主' : ''}`;
        playerWrap.append(el('strong', 'lobby-seat-name', name));
        const stateText = !player.connected ? '离线' : player.ready ? '已准备' : '未准备';
        playerWrap.append(el('span', `lobby-seat-status${player.ready ? ' ready' : ''}`, stateText));
        seatEl.append(playerWrap);
        if (player.id === selfId) seatEl.append(el('span', 'lobby-you-tag', '你'));
      } else {
        seatEl.append(el('span', 'lobby-seat-empty', '等待入座'));
      }
    }

    const self = selfId ? state.players.find((player) => player.id === selfId) : undefined;
    const isHost = Boolean(self && self.id === state.hostPlayerId);
    const humanCount = state.players.length;
    const botLabel = BOT_LEVEL_LABELS[state.settings.botLevel ?? BotLevel.Easy];
    const windText = windsAssigned ? `${roundWindChar}风圈` : '等待开局';
    const initialWaiting = state.status === RoomStatus.Waiting && !windsAssigned;
    const allOthersReady = state.players.every((player) => player.id === state.hostPlayerId || player.ready);
    // 开始 / 准备统一放进中央圆盘：单真人房主、等待房间房主显示「开始」；其余等待玩家显示「准备」
    const singleHuman = humanCount <= 1;
    const canStart =
      (singleHuman || initialWaiting) &&
      isHost &&
      state.status !== RoomStatus.Playing &&
      state.status !== RoomStatus.WindSwap;
    const showReady =
      !singleHuman &&
      state.status !== RoomStatus.Playing &&
      state.status !== RoomStatus.WindSwap &&
      Boolean(self);
    this.lobbyCenterAction = 'none';
    if (canStart) {
      this.lobbyCenterAction = 'start';
      this.lobbyCenterActionBtn.textContent = '开始';
      const blocked = initialWaiting && !singleHuman && !allOthersReady;
      this.lobbyCenterActionBtn.disabled = blocked;
      this.lobbyCenterActionBtn.title = blocked
        ? '等待其他玩家准备'
        : initialWaiting
          ? singleHuman
            ? '随机定风并由机器人补齐开始对局'
            : '全员已准备，随机定风并开始对局'
          : state.status === RoomStatus.Finished
            ? state.matchEnded
              ? '开始新一盘（换风调座）'
              : '开始下一局（补机器人）'
            : '开始对局（补机器人）';
    } else if (showReady && self) {
      this.lobbyCenterAction = 'ready';
      this.lobbyCenterActionBtn.textContent = self.ready ? '已准备' : '准备';
      this.lobbyCenterActionBtn.disabled = self.ready;
      this.lobbyCenterActionBtn.title = self.ready ? '已准备，等待其他玩家' : '准备';
    }
    this.lobbyCenterActionBtn.classList.toggle('hidden', this.lobbyCenterAction === 'none');
    this.lobbyCompass.classList.toggle(
      'actionable',
      this.lobbyCenterAction !== 'none' && !this.lobbyCenterActionBtn.disabled,
    );

    if (state.status === RoomStatus.Playing) {
      this.lobbyRoomHint.textContent = '对局进行中，点击「返回牌桌」查看牌局。';
    } else if (state.status === RoomStatus.WindSwap) {
      this.lobbyRoomHint.textContent = '换风调座，等待所有真人玩家在弹窗中确认…';
    } else if (initialWaiting) {
      if (singleHuman) {
        this.lobbyRoomHint.textContent = isHost
          ? `已入座 1/4；点击圆盘「开始」随机定风并由机器人（${botLabel}）补齐`
          : '已入座 1/4；等待房主开始对局…';
      } else if (isHost) {
        this.lobbyRoomHint.textContent = allOthersReady
          ? `已入座 ${humanCount}/4；全员已准备，点击圆盘「开始」随机定风并开局`
          : `已入座 ${humanCount}/4；等待其他玩家准备后点击圆盘「开始」`;
      } else if (self?.ready) {
        this.lobbyRoomHint.textContent = '已准备 · 等待房主点击「开始」';
      } else {
        this.lobbyRoomHint.textContent = `已入座 ${humanCount}/4；点击圆盘「准备」，全员准备后由房主点击「开始」，空位由机器人（${botLabel}）补齐`;
      }
    } else if (singleHuman) {
      if (!isHost) {
        this.lobbyRoomHint.textContent = `已入座 1/4；${windText} · 等待房主开始对局…`;
      } else if (state.status === RoomStatus.Finished) {
        this.lobbyRoomHint.textContent = state.matchEnded
          ? `整盘结束 · ${windText}；点击圆盘「开始」开启新一盘（将随机换风调座）`
          : `${windText} · 本局结束，点击圆盘「开始」继续`;
      } else {
        this.lobbyRoomHint.textContent = `已入座 1/4；${windText} · 点击圆盘「开始」由机器人（${botLabel}）补齐`;
      }
    } else if (!self) {
      this.lobbyRoomHint.textContent = '正在确认你的座位…';
    } else if (self.ready) {
      this.lobbyRoomHint.textContent =
        state.status === RoomStatus.Finished
          ? '等待其他真人玩家准备…（机器人自动准备，全员真人准备后自动开启）'
          : '等待其他真人玩家准备…（机器人自动准备，全员真人准备后自动开局）';
    } else if (state.status === RoomStatus.Finished) {
      this.lobbyRoomHint.textContent = state.matchEnded
        ? `整盘结束 · ${windText}；点击圆盘「准备」，全部真人准备后自动开启新一盘（将随机换风调座）`
        : `${windText} · 本局结束，点击圆盘「准备」，全部真人准备后自动进入下一局`;
    } else {
      this.lobbyRoomHint.textContent = `已入座 ${humanCount}/4；${windText} · 点击圆盘「准备」，全员真人准备后自动开局，空位由机器人（${botLabel}）自动补齐`;
    }
    this.lobbyWaitSub.textContent =
      state.status === RoomStatus.Playing
        ? '对局进行中 · 点击「返回牌桌」查看牌局'
        : state.status === RoomStatus.WindSwap
          ? '换风调座 · 等待所有真人确认'
          : initialWaiting
            ? isHost
              ? allOthersReady
                ? '全员已准备 · 点击「开始」随机定风'
                : '等待其他玩家准备…'
              : self?.ready
                ? '已准备 · 等待房主开始'
                : '等待其他真人玩家准备…'
            : state.status === RoomStatus.Finished
              ? state.matchEnded
                ? '整盘结束 · 等待开启新一盘'
                : '本局结束 · 等待开启下一局'
              : self
                ? self.ready
                  ? '已准备 · 等待其他真人玩家'
                  : '等待其他真人玩家准备…'
                : '正在确认你的座位…';
  }

  hideLobby(): void {
    this.cancelRoomLoading();
    this.lobbyRoomVisibleId = null;
    this.lobbyModal.classList.add('hidden');
    this.personalCenterPage.classList.add('hidden');
    this.pcSelectedRecordId = null;
  }

  isLobbyOpen(): boolean {
    return !this.lobbyModal.classList.contains('hidden');
  }

  private syncHudClock(): void {
    const now = new Date();
    this.hudClock.textContent = `${this.pad2(now.getHours())}:${this.pad2(now.getMinutes())}:${this.pad2(now.getSeconds())}`;
  }

  private startHudClock(): void {
    if (this.hudClockTimer !== null) return;
    const tick = (): void => {
      this.syncHudClock();
      this.hudClockTimer = window.setTimeout(tick, Math.max(50, 1000 - (Date.now() % 1000)));
    };
    this.hudClockTimer = window.setTimeout(tick, Math.max(50, 1000 - (Date.now() % 1000)));
  }

  private pad2(value: number): string {
    return String(value).padStart(2, '0');
  }

  private formatPcTime(ts: number): string {
    const d = new Date(ts);
    return `${this.pad2(d.getHours())}:${this.pad2(d.getMinutes())}`;
  }

  private formatPcDate(ts: number): string {
    const d = new Date(ts);
    return `${this.pad2(d.getMonth() + 1)}-${this.pad2(d.getDate())}`;
  }

  private formatPcFullDateTime(ts: number): string {
    const d = new Date(ts);
    return `${d.getFullYear()}-${this.pad2(d.getMonth() + 1)}-${this.pad2(d.getDate())} ${this.pad2(d.getHours())}:${this.pad2(d.getMinutes())}:${this.pad2(d.getSeconds())}`;
  }

  openPersonalCenter(data: {
    records: MatchHistoryRecord[];
    playerName: string;
    playerGender: PlayerGender | null;
  }): void {
    this.pcRecords = data.records;
    this.pcProfile = { playerName: data.playerName, playerGender: data.playerGender };
    this.pcPageIndex = 0;
    this.pcSelectedRecordId = null;
    this.pcDetailView.classList.add('hidden');
    this.pcListView.classList.remove('hidden');
    this.pcBackBtn.textContent = this.currentRoute === AppRoute.Game ? '返回牌桌' : '返回大厅';
    this.personalCenterPage.classList.remove('hidden');
    this.nativeUpdateState = getNativeUpdateState() ?? this.nativeUpdateState;
    this.renderPersonalCenter();
  }

  closePersonalCenter(): void {
    if (this.personalCenterPage.classList.contains('hidden')) return;
    this.personalCenterPage.classList.add('hidden');
    this.pcSelectedRecordId = null;
  }

  isPersonalCenterOpen(): boolean {
    return !this.personalCenterPage.classList.contains('hidden');
  }

  /** 初始化原生更新事件监听，并在启动时恢复原生已完成的检查结果（避免事件早于 Web 就绪丢失） */
  private setupNativeUpdate(): void {
    onNativeUpdateEvent((state) => this.handleNativeUpdateState(state, false));
    const initial = getNativeUpdateState();
    if (initial) {
      debugLog('update.state.init', {
        status: initial.status,
        stage: initial.stage ?? null,
        trigger: initial.trigger ?? null,
        attempt: initial.attempt ?? null,
        promptShown: Boolean(initial.promptShown),
        latest: initial.latestVersionName ?? null,
      });
      this.handleNativeUpdateState(initial, true);
    }
    this.renderPersonalVersion();
  }

  private handleNativeUpdateState(state: NativeUpdateState, fromBoot: boolean): void {
    this.nativeUpdateState = state;
    if (state.status !== 'checking' && this.pcUpdatePollTimer !== null) {
      window.clearTimeout(this.pcUpdatePollTimer);
      this.pcUpdatePollTimer = null;
    }
    debugLog('update.state', {
      fromBoot,
      event: state.event ?? null,
      status: state.status,
      stage: state.stage ?? null,
      trigger: state.trigger ?? null,
      attempt: state.attempt ?? null,
      current: state.currentVersionName ?? null,
      latest: state.latestVersionName ?? null,
      errorType: state.errorType ?? null,
      httpStatus: state.httpStatus ?? 0,
      elapsedMs: state.elapsedMs ?? null,
      progress: state.progress ?? null,
      promptShown: Boolean(state.promptShown),
      message: state.message ?? null,
    });
    this.renderPersonalVersion();
    const stage = state.stage ?? 'check';
    if (state.status === 'available') {
      if (!state.promptShown) {
        markNativeUpdatePromptShown();
        this.showUpdateAvailableModal(state);
      }
      return;
    }
    if (state.status === 'up_to_date') {
      if (!fromBoot && state.trigger === 'manual') this.showUpdateResultModal(state);
      return;
    }
    if (state.status === 'failed') {
      if (!fromBoot && (state.trigger === 'manual' || stage !== 'check')) {
        this.showUpdateFailedModal(state);
      }
      return;
    }
    if (state.status === 'downloading' || state.status === 'installing' || state.status === 'permission') {
      this.hideUpdateModal();
    }
  }

  private updateVersionSummary(state: NativeUpdateState | null): string {
    const info = getNativeVersionInfo();
    const currentName = state?.currentVersionName || info?.versionName || '';
    const currentCode = state?.currentVersionCode ?? info?.versionCode ?? 0;
    if (currentName) return `当前版本 ${currentName}（${currentCode}）`;
    return '当前版本未知';
  }

  private showUpdateAvailableModal(state: NativeUpdateState): void {
    const debugBuild = Boolean(state.debuggable);
    const latestName = state.latestVersionName || String(state.latestVersionCode ?? '');
    const sub = `${this.updateVersionSummary(state)} → 最新版本 ${latestName}（${state.latestVersionCode ?? 0}）`;
    const notes = state.latestNotes?.trim() || '检测到新版本，建议更新以获得最新体验。';
    this.showUpdateModal({
      key: `available:${state.attempt ?? 0}`,
      title: '发现新版本',
      sub,
      body: notes,
      note: debugBuild
        ? '当前为调试包，仅提示不自动安装。'
        : '更新包将自动下载并校验签名，随后拉起系统安装。',
      actions: debugBuild
        ? [
            { label: '知道了', style: 'primary', onClick: () => this.hideUpdateModal() },
            { label: '复制日志', style: 'ghost', onClick: () => void this.copyDebugLogs() },
            { label: '下载日志', style: 'ghost', onClick: () => this.downloadDebugLogs() },
          ]
        : [
            { label: '立即更新', style: 'primary', onClick: () => this.handleInstallUpdateClick() },
            {
              label: '稍后',
              style: 'ghost',
              onClick: () => {
                debugLog('update.later.click', { attempt: state.attempt ?? null });
                this.hideUpdateModal();
              },
            },
            { label: '复制日志', style: 'ghost', onClick: () => void this.copyDebugLogs() },
            { label: '下载日志', style: 'ghost', onClick: () => this.downloadDebugLogs() },
          ],
    });
  }

  private showUpdateResultModal(state: NativeUpdateState): void {
    const latestName = state.latestVersionName || state.currentVersionName || '';
    this.showUpdateModal({
      key: `up_to_date:${state.attempt ?? 0}`,
      title: '已是最新版本',
      sub: this.updateVersionSummary(state),
      body: state.message?.trim() || `当前版本 ${latestName} 已是最新版本。`,
      note: '点击复制或下载日志可保存本次检查记录。',
      actions: [
        { label: '确定', style: 'primary', onClick: () => this.hideUpdateModal() },
        { label: '复制日志', style: 'ghost', onClick: () => void this.copyDebugLogs() },
        { label: '下载日志', style: 'ghost', onClick: () => this.downloadDebugLogs() },
      ],
    });
  }

  private showUpdateFailedModal(state: NativeUpdateState): void {
    const stage = state.stage ?? 'check';
    const isCheckStage = stage === 'check';
    const title = isCheckStage ? '检查更新失败' : '更新失败';
    const message = state.message?.trim() || (isCheckStage ? '检查更新失败，请稍后重试' : '更新失败，请稍后重试');
    this.showUpdateModal({
      key: `failed:${state.attempt ?? 0}:${stage}:${state.errorType ?? ''}`,
      title,
      sub: this.updateVersionSummary(state),
      body: message,
      note: `错误类型：${state.errorType || 'unknown'}${state.httpStatus ? ` · HTTP ${state.httpStatus}` : ''}${state.elapsedMs ? ` · 耗时 ${Math.round(state.elapsedMs)}ms` : ''}`,
      actions: [
        {
          label: '重试',
          style: 'primary',
          onClick: () => {
            this.hideUpdateModal();
            if (isCheckStage) this.handlePcCheckUpdate(true);
            else this.handleInstallUpdateClick();
          },
        },
        { label: '关闭', style: 'ghost', onClick: () => this.hideUpdateModal() },
        { label: '复制日志', style: 'ghost', onClick: () => void this.copyDebugLogs() },
        { label: '下载日志', style: 'ghost', onClick: () => this.downloadDebugLogs() },
      ],
    });
  }

  private showUpdateModal(options: {
    key: string;
    title: string;
    sub: string;
    body: string;
    note?: string;
    actions: Array<{ label: string; style: 'primary' | 'ghost'; onClick: () => void }>;
  }): void {
    debugLog('update.modal.show', { key: options.key, title: options.title });
    this.updateTitle.textContent = options.title;
    this.updateSub.textContent = options.sub;
    this.updateBody.replaceChildren();
    this.updateBody.append(el('p', 'update-message', options.body));
    if (options.note) this.updateBody.append(el('p', 'update-note', options.note));
    this.updateActions.replaceChildren();
    for (const action of options.actions) {
      const btn = el('button', `btn ${action.style} update-action-btn`, action.label);
      btn.type = 'button';
      btn.addEventListener('click', action.onClick);
      this.updateActions.append(btn);
    }
    this.updateModal.classList.remove('hidden');
    this.fitModalCard(this.updateModal.querySelector<HTMLElement>('.update-card'));
  }

  hideUpdateModal(): void {
    this.updateModal.classList.add('hidden');
  }

  private handlePcCheckUpdate(fromRetry = false): void {
    if (!isNativeUpdateSupported()) {
      debugLog('update.check.unsupported', { href: window.location.href });
      this.showToast('当前为网页版，仅 APP 支持检查版本更新', ToastTone.Info);
      return;
    }
    debugLog('update.check.click', { fromRetry });
    this.pcUpdateBtn.disabled = true;
    this.pcUpdateStatus.textContent = '正在检查更新…';
    requestNativeUpdateCheck();
    if (this.pcUpdatePollTimer !== null) window.clearTimeout(this.pcUpdatePollTimer);
    this.pcUpdatePollTimer = window.setTimeout(() => {
      this.pcUpdatePollTimer = null;
      const latest = getNativeUpdateState();
      if (latest) this.nativeUpdateState = latest;
      if (latest?.status === 'checking') {
        debugLog('update.check.webTimeout', { elapsedMs: 25000 });
        this.showUpdateFailedModal({
          ...latest,
          status: 'failed',
          stage: 'check',
          trigger: 'manual',
          errorType: 'timeout',
          message: '检查更新超时，请检查网络后重试',
        });
      } else {
        this.renderPersonalVersion();
      }
    }, 25000);
  }

  private handleInstallUpdateClick(): void {
    const state = this.nativeUpdateState;
    debugLog('update.install.click', {
      attempt: state?.attempt ?? null,
      latest: state?.latestVersionName ?? null,
      stage: state?.stage ?? null,
    });
    this.hideUpdateModal();
    if (!installNativeUpdate()) {
      debugLog('update.install.rejected', { attempt: state?.attempt ?? null });
      this.showToast('当前没有可安装的更新，请重新检查更新', ToastTone.Error);
    }
  }

  private describeUpdateStatus(state: NativeUpdateState | null): string {
    if (!isNativeUpdateSupported()) return '仅 APP 支持自动更新检查';
    if (!state) return '点击检查是否有新版本';
    switch (state.status) {
      case 'checking':
        return `正在检查更新…（${state.trigger === 'auto' ? '启动自动检查' : '手动检查'}）`;
      case 'up_to_date':
        return `已是最新版本${state.latestVersionName ? `（${state.latestVersionName}）` : ''}`;
      case 'available':
        return `发现新版本 ${state.latestVersionName ?? ''}${state.currentVersionName ? `（当前 ${state.currentVersionName}）` : ''}`;
      case 'downloading':
        return `正在下载更新…${typeof state.progress === 'number' && state.progress >= 0 ? ` ${state.progress}%` : ''}`;
      case 'installing':
        return '下载完成，正在安装…';
      case 'permission':
        return '等待授予安装未知应用权限…';
      case 'failed':
        return `${state.stage === 'check' ? '上次检查失败' : '上次更新失败'}：${state.message || '请重试'}`;
      default:
        return '点击检查是否有新版本';
    }
  }

  private renderPersonalVersion(): void {
    const info = getNativeVersionInfo();
    const state = getNativeUpdateState() ?? this.nativeUpdateState;
    this.nativeUpdateState = state;
    if (info) {
      this.pcVersionEnv.textContent = info.debuggable ? 'APP · 调试包' : 'APP';
      this.pcVersionName.textContent = `v${info.versionName}（${info.versionCode}）`;
      this.pcVersionMeta.textContent = `SDK ${info.sdkInt}`;
    } else {
      this.pcVersionEnv.textContent = '网页版';
      this.pcVersionName.textContent = `协议 v${PROTOCOL_VERSION}`;
      this.pcVersionMeta.textContent = `规则 ${RULES_VERSION}`;
    }
    const busy =
      state?.status === 'checking' ||
      state?.status === 'downloading' ||
      state?.status === 'installing' ||
      state?.status === 'permission';
    this.pcUpdateBtn.disabled = !isNativeUpdateSupported() || Boolean(busy);
    this.pcUpdateBtn.textContent =
      state?.status === 'checking'
        ? '正在检查…'
        : state?.status === 'downloading'
          ? '正在下载…'
          : state?.status === 'installing'
            ? '正在安装…'
            : '检查版本更新';
    this.pcUpdateStatus.textContent = this.describeUpdateStatus(state);
  }

  private personalPageSize(): number {
    const width = this.root.clientWidth || window.innerWidth;
    const height = this.root.clientHeight || window.innerHeight;
    if (width <= 1000 || height <= 660) return height <= 480 ? 4 : 6;
    return 6;
  }

  private updatePersonalProfile(): void {
    const name = this.pcProfile.playerName.trim();
    this.pcAvatar.textContent = name ? name.charAt(0).toUpperCase() : '麻';
    this.pcName.textContent = name || '未设置昵称';
    this.pcName.title = name || '未设置昵称';
    const genderLabel =
      this.pcProfile.playerGender === PlayerGender.Female
        ? '女生'
        : this.pcProfile.playerGender === PlayerGender.Male
          ? '男生'
          : '未选择性别';
    this.pcMeta.textContent = `本地玩家 · ${genderLabel}`;
    let wins = 0;
    let maxFan = 0;
    for (const record of this.pcRecords) {
      if (record.outcome !== HandOutcome.Win) continue;
      const self = record.players.find((player) => player.isSelf);
      if (!self || !historyWinnerIds(record).has(self.id)) continue;
      wins += 1;
      const selfWinner = record.winners?.find((winner) => winner.id === self.id);
      const fan = selfWinner ? selfWinner.totalFan : record.totalFan;
      if (fan > maxFan) maxFan = fan;
    }
    this.pcStatGames.textContent = String(this.pcRecords.length);
    this.pcStatWins.textContent = String(wins);
    this.pcStatMaxFan.textContent = String(maxFan);
  }

  private renderPersonalCenter(): void {
    if (this.personalCenterPage.classList.contains('hidden')) return;
    this.updatePersonalProfile();
    this.renderPersonalVersion();
    const records = this.pcRecords;
    const pageSize = this.personalPageSize();
    const pageCount = Math.max(1, Math.ceil(records.length / pageSize));
    this.pcPageIndex = Math.min(Math.max(0, this.pcPageIndex), pageCount - 1);
    this.pcRecordCount.textContent = records.length > 0 ? `${records.length} 局` : '';
    this.pcPager.classList.toggle('hidden', pageCount <= 1);
    this.pcPagerLabel.textContent = `${this.pcPageIndex + 1}/${pageCount}`;
    this.pcPagerPrev.disabled = this.pcPageIndex <= 0;
    this.pcPagerNext.disabled = this.pcPageIndex >= pageCount - 1;
    this.renderPersonalRecords();
    const selected = this.pcSelectedRecordId
      ? records.find((record) => record.id === this.pcSelectedRecordId) ?? null
      : null;
    if (selected) {
      this.pcSelectedRecordId = selected.id;
      this.pcListView.classList.add('hidden');
      this.pcDetailView.classList.remove('hidden');
      this.renderPersonalDetail(selected);
    } else {
      this.pcSelectedRecordId = null;
      this.pcDetailView.classList.add('hidden');
      this.pcListView.classList.remove('hidden');
      this.fitPersonalDetail();
    }
  }

  private turnPersonalPage(delta: number): void {
    const pageSize = this.personalPageSize();
    const pageCount = Math.max(1, Math.ceil(this.pcRecords.length / pageSize));
    const next = Math.min(Math.max(0, this.pcPageIndex + delta), pageCount - 1);
    if (next === this.pcPageIndex) return;
    this.pcPageIndex = next;
    this.renderPersonalRecords();
  }

  private renderPersonalRecords(): void {
    const list = this.pcRecordList;
    list.replaceChildren();
    if (this.pcRecords.length === 0) {
      const empty = el('div', 'pc-empty');
      empty.append(
        el('strong', 'pc-empty-title', '还没有对局记录'),
        el('span', 'pc-empty-desc', '完成任意一局麻将对战后，这里会自动记录开局时间、同桌玩家与和牌牌面。'),
      );
      list.append(empty);
      return;
    }
    const pageSize = this.personalPageSize();
    const pageRecords = this.pcRecords.slice(
      this.pcPageIndex * pageSize,
      (this.pcPageIndex + 1) * pageSize,
    );
    pageRecords.forEach((record, index) => {
      const card = el('button', 'pc-record');
      card.type = 'button';
      card.style.setProperty('--i', String(index));
      const isDraw = record.outcome === HandOutcome.Draw;
      card.append(el('span', `pc-rec-seal ${isDraw ? 'draw' : 'win'}`, isDraw ? '流' : '和'));
      const main = el('span', 'pc-rec-main');
      const top = el('span', 'pc-rec-top');
      top.append(
        el('b', 'pc-rec-time', this.formatPcTime(record.startedAt)),
        el('span', 'pc-rec-date', this.formatPcDate(record.startedAt)),
        el('span', 'pc-rec-tag', `${WIND_CHARS[record.roundWind] ?? '东'}圈 · 第 ${record.handNumber} 局`),
      );
      const playerNames = record.players.map((player) => player.name).join('、');
      const resultText = isDraw ? '荒牌流局' : historyWinSummary(record);
      main.append(
        top,
        el('span', 'pc-rec-players', `同桌：${playerNames}`),
        el('span', `pc-rec-result${isDraw ? ' is-draw' : ''}`, resultText),
      );
      card.append(main, el('span', 'pc-rec-arrow', '›'));
      card.title = `开局 ${this.formatPcFullDateTime(record.startedAt)} · 点击查看详情`;
      card.addEventListener('click', () => {
        this.pcSelectedRecordId = record.id;
        this.pcListView.classList.add('hidden');
        this.pcDetailView.classList.remove('hidden');
        this.renderPersonalDetail(record);
      });
      list.append(card);
    });
  }

  private renderPersonalDetail(record: MatchHistoryRecord): void {
    const isDraw = record.outcome === HandOutcome.Draw;
    const card = el('div', 'pc-detail-card');
    const head = el('div', 'pc-d-head');
    head.append(el('span', `pc-d-seal ${isDraw ? 'draw' : 'win'}`, isDraw ? '流' : '和'));
    const headMain = el('div', 'pc-d-head-main');
    const titleRow = el('div', 'pc-d-title-row');
    titleRow.append(
      el('strong', 'pc-d-title', `${this.formatPcTime(record.startedAt)} 开局`),
      el('span', 'pc-d-date', this.formatPcDate(record.startedAt)),
    );
    const tags = el('div', 'pc-d-tags');
    const multiWin = Boolean(record.winners && record.winners.length > 1);
    tags.append(
      el('span', 'pc-d-tag', `${WIND_CHARS[record.roundWind] ?? '东'}风圈 · 第 ${record.handNumber} 局`),
      el(
        'span',
        `pc-d-tag${isDraw ? '' : ' is-hot'}`,
        isDraw
          ? '荒牌流局'
          : multiWin
            ? `一炮多响 · ${record.winners!.map((winner) => winner.totalFan).join('/')} 番`
            : `${record.winMethod === WinMethod.SelfDraw ? '自摸' : '点和'} · ${record.totalFan} 番`,
      ),
    );
    if (record.roomName) tags.append(el('span', 'pc-d-tag', record.roomName));
    if (record.matchEnded) tags.append(el('span', 'pc-d-tag is-hot', '整盘结束'));
    headMain.append(titleRow, tags);
    head.append(headMain, el('span', 'pc-d-time-note', `结束 ${this.formatPcTime(record.endedAt)}`));
    card.append(head);

    const body = el('div', 'pc-d-body');
    const playersSec = el('section', 'pc-d-sec pc-d-players');
    playersSec.append(el('h4', 'pc-d-sec-title', '对局玩家'));
    const playersBox = el('div', 'pc-d-player-list');
    record.players.forEach((player) => {
      playersBox.append(this.buildPersonalPlayerRow(record, player));
    });
    playersSec.append(playersBox);
    body.append(playersSec);

    const handSec = el('section', 'pc-d-sec pc-d-hand');
    const handTotal = record.handGroups.reduce((sum, group) => sum + group.tiles.length, 0);
    const handHead = el('div', 'pc-d-sec-head');
    handHead.append(
      el('h4', 'pc-d-sec-title', isDraw ? '本局结果' : '胡的什么牌'),
      el('span', 'pc-d-sec-sub', isDraw ? '' : `共 ${handTotal} 张`),
    );
    handSec.append(handHead);
    if (isDraw) {
      handSec.append(el('div', 'pc-d-draw', '牌墙摸完，本局无人和牌，四家不输不赢。'));
    } else {
      const groupsBox = el('div', 'pc-d-hgroups');
      record.handGroups.forEach((group) => {
        const row = el('div', 'pc-d-hgroup');
        row.append(el('span', 'pc-d-hlabel', group.label));
        const tiles = el('div', 'pc-d-htiles');
        group.tiles.forEach((tile) => {
          const wrap = el('span', `pc-d-tile${tile.highlight ? ' win' : ''}`);
          const src = this.callbacks.getTileThumbnail(tile.face);
          if (src) {
            const img = new Image();
            img.src = src;
            img.alt = faceLabel(tile.face);
            img.className = 'pc-d-tile-img';
            img.draggable = false;
            wrap.append(img);
          } else {
            wrap.append(el('span', 'pc-d-tile-fallback', faceLabel(tile.face)));
          }
          wrap.title = tile.highlight ? `${faceLabel(tile.face)}（和牌张）` : faceLabel(tile.face);
          if (tile.highlight) wrap.append(el('i', 'pc-d-winmark', '和'));
          tiles.append(wrap);
        });
        row.append(tiles);
        groupsBox.append(row);
      });
      handSec.append(groupsBox);
      if (record.fans.length > 0) {
        const fanBox = el('div', 'pc-d-fans');
        fanBox.append(el('span', 'pc-d-fans-title', '番种'));
        const chips = el('div', 'pc-d-fan-chips');
        record.fans.forEach((fan) => {
          const chip = el('span', `pc-d-fan${fan.points >= 4 ? ' hi' : ''}`);
          chip.append(fan.name);
          if (fan.count > 1) chip.append(el('em', '', `×${fan.count}`));
          chip.append(el('b', '', `${fan.points * fan.count}番`));
          chips.append(chip);
        });
        fanBox.append(chips);
        handSec.append(fanBox);
      }
    }
    body.append(handSec);
    card.append(body);

    const foot = el('div', 'pc-d-foot');
    const resultText = isDraw
      ? '流局 · 无人和牌'
      : multiWin
        ? `${record.discarderName ?? '放炮者'} 放炮 · ${record.winners!.map((winner) => winner.name).join('、')} 一炮多响`
        : record.winMethod === WinMethod.Discard && record.discarderName
          ? `${record.discarderName} 放炮 · ${record.winnerName ?? '玩家'} 点和`
          : `${record.winnerName ?? '玩家'} 自摸`;
    foot.append(el('span', 'pc-d-foot-result', resultText));
    if (!isDraw && record.winMethod === WinMethod.SelfDraw) {
      foot.append(el('span', 'pc-d-foot-note', '三家共付'));
    }
    foot.append(
      el('span', 'pc-d-foot-time', `开局 ${this.formatPcFullDateTime(record.startedAt)}`),
    );
    card.append(foot);

    this.pcDetailStage.replaceChildren(card);
    this.fitPersonalDetail();
  }

  private buildPersonalPlayerRow(record: MatchHistoryRecord, player: MatchHistoryPlayer): HTMLElement {
    const isWinner = historyWinnerIds(record).has(player.id);
    const row = el(
      'div',
      `pc-d-player${isWinner ? ' is-winner' : ''}${player.isSelf ? ' is-self' : ''}`,
    );
    row.append(el('span', 'pc-d-wind', WIND_CHARS[player.wind] ?? '东'));
    const nameWrap = el('span', 'pc-d-pname');
    nameWrap.append(player.name);
    if (player.isSelf) nameWrap.append(el('i', 'pc-d-ptag you', '你'));
    if (player.isBot) nameWrap.append(el('i', 'pc-d-ptag bot', '电脑'));
    if (isWinner) nameWrap.append(el('i', 'pc-d-ptag win', '和'));
    const deltaTone = player.delta > 0 ? 'plus' : player.delta < 0 ? 'minus' : 'zero';
    const deltaText =
      player.delta === 0 ? '±0' : player.delta > 0 ? `+${player.delta}` : `${player.delta}`;
    row.append(nameWrap, el('span', `pc-d-delta ${deltaTone}`, deltaText));
    return row;
  }

  private fitPersonalDetail(): void {
    if (this.pcDetailView.classList.contains('hidden')) return;
    const card = this.pcDetailStage.querySelector<HTMLElement>('.pc-detail-card');
    if (!card) return;
    this.applyFitScale(card, this.pcDetailStage.clientWidth, this.pcDetailStage.clientHeight);
  }

  openScoreboard(): void {
    const snap = this.lastSnapshot;
    if (!snap || !snap.scoreboard) {
      this.showToast('记分板将在联机对局开始后显示', ToastTone.Info);
      return;
    }
    // 先显示再渲染，布局计算才能拿到真实可用尺寸
    this.scoreModal.classList.remove('hidden');
    this.renderScoreboard(snap, true);
    this.fitScoreboardPanel();
    this.logScoreboardLayout();
    this.callbacks.onUiSound(SystemSound.Ranking);
  }

  /** 记录记分板打开时的视口与面板尺寸，便于排查不同机型 / 网页缩放下的弹窗比例异常 */
  private logScoreboardLayout(): void {
    const root = document.documentElement;
    const rootStyle = getComputedStyle(root);
    const panelStyle = getComputedStyle(this.scorePanel);
    const modalStyle = getComputedStyle(this.scoreModal);
    const vv = window.visualViewport;
    const fontSizeOf = (selector: string): string => {
      const node = this.scorePanel.querySelector<HTMLElement>(selector);
      return node ? getComputedStyle(node).fontSize : '';
    };
    const kicker = this.scorePanel.querySelector<HTMLElement>('.sb-kicker');
    debugLog('scoreboard.layout', {
      inner: [window.innerWidth, window.innerHeight],
      visual: vv ? [Math.round(vv.width), Math.round(vv.height), Number(vv.scale.toFixed(3))] : null,
      rootClass: root.className,
      uiScale: rootStyle.getPropertyValue('--ui-scale').trim(),
      ui: [this.root.clientWidth, this.root.clientHeight],
      modalPad: [modalStyle.paddingLeft, modalStyle.paddingTop, modalStyle.paddingBottom],
      panel: [this.scorePanel.offsetWidth, this.scorePanel.offsetHeight],
      fitScale: panelStyle.getPropertyValue('--fit-scale').trim() || '1',
      fonts: [fontSizeOf('.sb-h1'), fontSizeOf('.sb-name'), fontSizeOf('.sb-total'), fontSizeOf('.sb-out-main')],
      compact: kicker ? getComputedStyle(kicker).display === 'none' : null,
      mediaCompact: window.matchMedia('(max-height: 520px), (max-width: 960px)').matches,
    });
  }

  hideScoreboard(): void {
    this.scoreModal.classList.add('hidden');
    delete this.scorePanel.dataset.focus;
  }

  private fitScoreboardPanel(): void {
    this.fitModalCard(this.scorePanel);
  }

  /** 个人累计走势小折线（纯数值 SVG，名字和标题均由外部文本节点渲染） */
  private scoreSparkSvg(values: number[], color: string): string {
    const w = 90;
    const h = 30;
    const pad = 3;
    const series = values.length > 1 ? values : [values[0] ?? 0, values[0] ?? 0];
    const min = Math.min(...series);
    const max = Math.max(...series);
    const span = Math.max(1, max - min);
    const points = series.map((value, index) => [
      pad + (index / (series.length - 1)) * (w - pad * 2),
      pad + (1 - (value - min) / span) * (h - pad * 2 - 4) + 2,
    ]);
    const line = points
      .map(([x, y], index) => `${index ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`)
      .join(' ');
    const area = `${line} L${(w - pad).toFixed(1)},${h - 1} L${pad},${h - 1} Z`;
    const [ex, ey] = points[points.length - 1];
    return `<svg class="sb-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
      <path class="area" d="${area}" fill="${color}" opacity=".1"/>
      <path class="line" pathLength="1" d="${line}" fill="none" stroke="${color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" opacity=".85"/>
      <circle class="dot" cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="2.4" fill="${color}"/>
    </svg>`;
  }

  /** 局数中文写法：用于流水行左侧的书法数字 */
  private scoreCnNumber(n: number): string {
    const cn = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
    if (n <= 0 || n >= 100) return String(n);
    if (n <= 10) return n === 10 ? '十' : cn[n];
    if (n < 20) return `十${cn[n - 10]}`;
    return `${cn[Math.floor(n / 10)]}十${n % 10 ? cn[n % 10] : ''}`;
  }

  /** 打开记分板时累计分从 0 滚动到最终值（减少动效偏好下跳过） */
  private animateScoreTotals(): void {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const nodes = Array.from(this.scorePanel.querySelectorAll<HTMLElement>('.sb-total'));
    if (nodes.length === 0) return;
    const items = nodes.map((node) => ({
      node,
      target: Number(node.dataset.target ?? '0'),
      raw: node.textContent ?? '0',
    }));
    const startAt = performance.now();
    const duration = 900;
    const step = (now: number): void => {
      const p = Math.min(1, (now - startAt) / duration);
      const ease = 1 - Math.pow(1 - p, 3);
      for (const item of items) {
        const value = Math.round(item.target * ease);
        item.node.textContent = `${value > 0 ? '+' : ''}${value}`;
      }
      if (p < 1) {
        requestAnimationFrame(step);
      } else {
        for (const item of items) item.node.textContent = item.raw;
      }
    };
    requestAnimationFrame(step);
  }

  private renderScoreboard(snap: GameSnapshot, animate = false): void {
    const sb: ScoreboardState | undefined = snap.scoreboard;
    if (!sb) return;
    const order = ['p0', 'p1', 'p2', 'p3'];
    const colors = ['#c24534', '#3f7a68', '#b58a45', '#5c7392'];
    const displayName = (id: string | null): string => {
      if (!id) return '—';
      return sb.names[id] ?? id;
    };
    const lastRecord = sb.history[sb.history.length - 1];
    const signature = [
      sb.handNumber,
      snap.viewerId,
      String(snap.view.roundWind),
      sb.bots.join(','),
      order.map((id) => `${id}:${sb.names[id] ?? ''}:${sb.scores[id] ?? 0}`).join('|'),
      `${sb.history.length}:${lastRecord?.endedAt ?? 0}:${lastRecord?.index ?? 0}`,
    ].join('~');
    if (!animate && signature === this.scoreSignature) {
      this.fitScoreboardPanel();
      return;
    }
    const prevHistoryLength = this.scoreHistoryLength;
    const prevScrollTop = this.scoreLogBody.scrollTop;
    this.scoreSignature = signature;
    this.scoreHistoryLength = sb.history.length;

    const roundWindChar = WIND_CHARS[snap.view.roundWind] ?? '东';
    this.scoreSubtitle.textContent = `${roundWindChar}风圈 · 第 ${Math.max(1, sb.handNumber)} 局 · 累计得分`;
    this.scoreHandCount.textContent = String(sb.history.length);
    this.scoreCoreEmblem.textContent = roundWindChar === '东' ? '東' : roundWindChar;
    this.scoreCoreLabel.textContent = `${roundWindChar}风圈 · 已战`;
    this.scoreCoreHands.textContent = String(Math.max(1, sb.handNumber));

    const totals: Record<string, number> = {};
    const running: Record<string, number[]> = {};
    const wins: Record<string, number> = {};
    for (const id of order) {
      totals[id] = sb.scores[id] ?? 0;
      running[id] = [0];
      wins[id] = 0;
    }
    for (const id of order) {
      let current = 0;
      for (const record of sb.history) {
        const delta = record.deltas[id] ?? 0;
        if (delta > 0) wins[id] += 1;
        current += delta;
        running[id].push(current);
      }
    }
    const ranked = [...order].sort((a, b) => totals[b] - totals[a] || order.indexOf(a) - order.indexOf(b));
    const rankOf = (id: string): number => ranked.indexOf(id);
    const rankCn = ['壹', '贰', '叁', '肆'];
    const showLead = sb.history.length > 0;

    const buildSeat = (id: string, seatIndex: number): HTMLElement => {
      const idx = order.indexOf(id);
      const rankIdx = rankOf(id);
      const lead = showLead && rankIdx === 0;
      const isSelf = id === snap.viewerId;
      const isBot = sb.bots.includes(id);
      const total = totals[id] ?? 0;
      const color = colors[idx] ?? colors[0];
      const tone = total > 0 ? 'plus' : total < 0 ? 'minus' : 'zero';
      const seat = el('article', `sb-seat${lead ? ' lead' : ''}${isSelf ? ' self' : ''}`);
      seat.dataset.pid = id;
      seat.style.setProperty('--pc', color);
      seat.style.setProperty('--i', String(seatIndex));

      const top = el('div', 'sb-seat-top');
      const seatId = el('div', 'sb-seat-id');
      seatId.append(el('span', 'sb-rank-seal', rankCn[rankIdx] ?? String(rankIdx + 1)));
      seatId.append(el('span', 'sb-name', displayName(id)));
      if (isSelf) seatId.append(el('span', 'sb-tag you', '你'));
      if (isBot) seatId.append(el('span', 'sb-tag bot', '电脑'));
      if (lead) seatId.append(el('span', 'sb-crown', '魁首'));
      const totalEl = el('span', `sb-total ${tone}`, `${total > 0 ? '+' : ''}${total}`);
      totalEl.dataset.target = String(total);
      top.append(seatId, totalEl);

      const bottom = el('div', 'sb-seat-bot');
      const meta = el('span', 'sb-meta');
      meta.append('和牌 ', el('b', '', String(wins[id] ?? 0)), ' 次 · ');
      if (sb.history.length === 0) {
        meta.append('尚无对局');
      } else {
        const lastDelta = lastRecord?.deltas[id] ?? 0;
        const lastTone = lastDelta > 0 ? 'up' : lastDelta < 0 ? 'down' : '';
        meta.append(el('span', lastTone, `上局 ${lastDelta > 0 ? `+${lastDelta}` : `${lastDelta}`}`));
      }
      const sparkHost = el('div');
      sparkHost.innerHTML = this.scoreSparkSvg(running[id] ?? [0], color);
      const spark = sparkHost.firstElementChild;
      if (spark) bottom.append(meta, spark);
      else bottom.append(meta);
      seat.append(top, bottom);
      return seat;
    };

    // 席位落位：左上/左下 / 右上/右下（四席环绕罗盘）
    const leftIds = [order[0], order[2]];
    const rightIds = [order[3], order[1]];
    this.scoreColLeft.replaceChildren(...leftIds.map((id, i) => buildSeat(id, i)));
    this.scoreColRight.replaceChildren(...rightIds.map((id, i) => buildSeat(id, i + 2)));

    // 对局流水表头
    this.scoreLogCols.replaceChildren();
    this.scoreLogCols.append(el('div', 'c-round', '局'), el('div', 'c-out', '局情'));
    for (const id of order) {
      const idx = order.indexOf(id);
      const head = el('div', `c-p${id === snap.viewerId ? ' you' : ''}`);
      head.style.setProperty('--pc', colors[idx] ?? colors[0]);
      head.append(el('i'), displayName(id));
      this.scoreLogCols.append(head);
    }

    // 对局流水行（最新在前，宽松可滚动）
    this.scoreLogBody.replaceChildren();
    if (sb.history.length === 0) {
      this.scoreLogBody.append(el('div', 'sb-empty', '还没有已结算的牌局'));
    } else {
      const list = [...sb.history].reverse();
      list.forEach((record, rowIdx) => {
        const latest = rowIdx === 0;
        const isDraw = record.outcome === HandOutcome.Draw;
        const row = el('div', `sb-row${latest ? ' latest' : ''}`);
        row.style.setProperty('--d', String(rowIdx));
        const round = el('div', 'sb-round');
        round.append(el('span', '', this.scoreCnNumber(record.index)));
        if (latest) round.append(el('em', 'sb-new-seal', '新'));

        const out = el('div', 'sb-out');
        out.append(el('span', `sb-out-seal ${isDraw ? 'draw' : 'win'}`, isDraw ? '流' : '和'));
        const outText = el('div', 'sb-out-text');
        const main = el('span', 'sb-out-main');
        let subText = '四家不输不赢';
        if (isDraw) {
          main.textContent = '荒牌流局';
        } else if (record.winners && record.winners.length > 1) {
          const names = record.winners.map((winner) => displayName(winner.winnerId)).join('、');
          const fans = record.winners.map((winner) => winner.totalFan).join('/');
          main.append(el('b', '', names), ` 一炮多响 · ${fans} 番`);
          subText = record.discarderId ? `${displayName(record.discarderId)} 出牌` : '一炮多响';
        } else {
          const winnerName = displayName(record.winnerId);
          const method = record.winMethod === WinMethod.SelfDraw ? '自摸' : '点和';
          main.append(el('b', '', winnerName), ` ${method} · ${record.totalFan} 番`);
          subText =
            record.winMethod === WinMethod.Discard && record.discarderId
              ? `${displayName(record.discarderId)} 出牌`
              : '三家共付';
        }
        outText.append(main, el('span', 'sb-out-sub', subText));
        out.append(outText);
        row.append(round, out);
        for (const id of order) {
          const delta = record.deltas[id] ?? 0;
          const tone = delta > 0 ? 'win' : delta < 0 ? 'lose' : 'zero';
          const deltaText = delta === 0 ? '·' : delta > 0 ? `+${delta}` : `${delta}`;
          const cell = el('div', `sb-d ${tone}`, deltaText);
          cell.dataset.pid = id;
          cell.title = `${displayName(id)}：${delta === 0 ? '不输不赢' : delta > 0 ? `+${delta}` : `${delta}`}`;
          row.append(cell);
        }
        this.scoreLogBody.append(row);
      });
    }

    // 悬停席位：高亮右侧对局流水中该玩家的得分列
    const logDeltas = Array.from(this.scoreLogBody.querySelectorAll<HTMLElement>('.sb-d'));
    for (const seat of Array.from(this.scorePanel.querySelectorAll<HTMLElement>('.sb-seat'))) {
      const pid = seat.dataset.pid ?? '';
      seat.addEventListener('mouseenter', () => {
        this.scorePanel.dataset.focus = pid;
        for (const cell of logDeltas) cell.classList.toggle('is-focus', cell.dataset.pid === pid);
      });
      seat.addEventListener('mouseleave', () => {
        delete this.scorePanel.dataset.focus;
        for (const cell of logDeltas) cell.classList.remove('is-focus');
      });
    }

    // 滚动位置：首次打开或新增一局回到顶部，其余刷新保持当前位置
    const keepScroll = !animate && prevHistoryLength === sb.history.length;
    this.scoreLogBody.scrollTop = keepScroll ? prevScrollTop : 0;

    if (animate) this.animateScoreTotals();
  }

  update(update: HudUpdate): void {
    const snap = update.snapshot;
    if (!snap) return;
    this.lastSnapshot = snap;
    if (!this.scoreModal.classList.contains('hidden')) this.renderScoreboard(snap);
    const view = snap.view;
    this.pillRound.textContent = `${WIND_CHARS[view.roundWind] ?? '东'}风圈`;
    this.pillWall.textContent = `牌墙 ${view.wallCount}`;
    if (this.portStatus.dataset.mode !== update.modeText) {
      this.portStatus.dataset.mode = update.modeText;
      this.portStatus.textContent = update.modeText;
    }

    this.setActionAnchor(update.anchor.x, update.anchor.y, update.handRightX, update.handLeftX, update.handTopY);
    this.setTileDockAnchor(update.anchor.x, update.anchor.y);
    this.setTingDockPosition(update.handRowY, update.tableRightEdgeX);
    this.renderPlayers(snap);
    this.setSeatTingMarks(update.seatTingMarks);
    this.renderButtons(update.buttons, update.pending);
    this.renderTileButtons(update.tileButtons, update.pending);
    if (update.notice) {
      this.actionNotice.textContent = update.notice;
      this.actionNotice.classList.remove('hidden');
    } else {
      this.actionNotice.textContent = '';
      this.actionNotice.classList.add('hidden');
    }
    const showDock = update.buttons.length > 0 || update.pending || Boolean(update.notice);
    this.actionDock.classList.toggle('hidden', !showDock);
    this.tileDock.classList.toggle('hidden', update.tileButtons.length === 0);
    this.renderTingHints(update.tingHints);
    this.renderDiscardTingBubble(update.discardTingHints, update.selectedTileId, update.discardTingAnchor);
  }

  /** 轮到自己出牌：从屏幕底部弹出「轮到你出牌」提示并在手牌下方漂浮（约 2.6 秒后淡出） */
  showTurnCue(): void {
    if (this.turnCueTimer !== null) {
      window.clearTimeout(this.turnCueTimer);
      this.turnCueTimer = null;
    }
    this.turnCue.classList.remove('hidden', 'show');
    // 强制重排，保证连续两次轮到自己时动画都能从头播放
    void this.turnCue.offsetWidth;
    this.turnCue.classList.add('show');
    this.turnCueTimer = window.setTimeout(() => {
      this.turnCueTimer = null;
      this.turnCue.classList.remove('show');
      this.turnCue.classList.add('hidden');
    }, 2700);
  }

  /** 结束本轮出牌提示：离开出牌阶段或已打出牌时立即收起动画 */
  hideTurnCue(): void {
    if (this.turnCueTimer !== null) {
      window.clearTimeout(this.turnCueTimer);
      this.turnCueTimer = null;
    }
    this.turnCue.classList.remove('show');
    this.turnCue.classList.add('hidden');
  }

  setActionAnchor(
    x: number,
    y: number,
    handRightX?: number,
    handLeftX?: number,
    handTopY?: number,
  ): void {
    const uiScale = getUiScale();
    x /= uiScale;
    y /= uiScale;
    const width = this.root.clientWidth || window.innerWidth / uiScale;
    const height = this.root.clientHeight || window.innerHeight / uiScale;
    const rawHandTop = typeof handTopY === 'number' && Number.isFinite(handTopY) ? handTopY : null;
    this.handTopY = rawHandTop;
    const anchorY = rawHandTop !== null ? rawHandTop / uiScale : y;
    const clampedY = Math.min(height - 40, Math.max(110, anchorY));
    this.actionDock.style.top = `${clampedY}px`;
    if (typeof handRightX === 'number' && Number.isFinite(handRightX)) {
      const right = handRightX / uiScale;
      const left =
        typeof handLeftX === 'number' && Number.isFinite(handLeftX) ? handLeftX / uiScale : null;
      const handWidth = left !== null ? Math.max(0, right - left) : 220;
      const overhang = Math.max(64, Math.min(210, handWidth * 0.24));
      const rightEdgeX = right + overhang;
      this.actionDock.style.left = 'auto';
      this.actionDock.style.right = `${Math.max(8, width - rightEdgeX)}px`;
    } else {
      const maxX = Math.max(60, width - 60);
      const clampedX = Math.min(maxX, Math.max(60, x));
      this.actionDock.style.left = `${clampedX}px`;
      this.actionDock.style.right = 'auto';
    }
  }

  setTileDockAnchor(x: number, y: number): void {
    const uiScale = getUiScale();
    x /= uiScale;
    y /= uiScale;
    const width = this.root.clientWidth || window.innerWidth / uiScale;
    const height = this.root.clientHeight || window.innerHeight / uiScale;
    const clampedX = Math.min(Math.max(60, width - 60), Math.max(60, x));
    const clampedY = Math.min(height - 96, Math.max(116, y));
    this.tileDock.style.left = `${clampedX}px`;
    this.tileDock.style.top = `${clampedY}px`;
  }

  /** 让右侧听牌控件与自己的手牌行水平齐平，并放在牌桌右外边缘之外。 */
  setTingDockPosition(handRowY: number, tableRightEdgeX: number): void {
    const uiScale = getUiScale();
    handRowY /= uiScale;
    tableRightEdgeX /= uiScale;
    const width = this.root.clientWidth || window.innerWidth / uiScale;
    const height = this.root.clientHeight || window.innerHeight / uiScale;
    if (isCompactUi()) {
      // 手机横屏：听牌控件固定在右侧竖排操作列
      this.tingDock.style.top = '46%';
      this.tingDock.style.right = '8px';
      this.tingDock.style.left = 'auto';
      return;
    }
    const clampedY = Math.min(height - 46, Math.max(100, handRowY));
    this.tingDock.style.top = `${clampedY}px`;
    if (Number.isFinite(tableRightEdgeX)) {
      const dockWidth = this.tingDock.offsetWidth || 92;
      const gap = 10;
      const right = Math.max(8, width - tableRightEdgeX - gap - dockWidth);
      this.tingDock.style.right = `${right}px`;
    }
  }

  /** 更新左侧玩家列表的在线状态点（在线 / 离线 / 离开） */
  setPlayerPresence(presence: Record<string, PlayerPresence>): void {
    const prev = this.playerPresence;
    const keys = Object.keys(presence);
    if (
      keys.length === Object.keys(prev).length &&
      keys.every((key) => prev[key] === presence[key])
    ) {
      return;
    }
    this.playerPresence = presence;
    if (this.lastSnapshot) this.renderPlayers(this.lastSnapshot);
  }

  private playerPresenceLabel(presence: PlayerPresence): string {
    switch (presence) {
      case PlayerPresence.Offline:
        return '离线';
      case PlayerPresence.Left:
        return '离开';
      default:
        return '在线';
    }
  }

  private renderPlayers(snap: GameSnapshot): void {
    const view = snap.view;
    const order = view.playerOrder;
    const winds = [Wind.East, Wind.South, Wind.West, Wind.North];
    const orderKey = order.join(',');
    if (this.playerRowsOrder !== orderKey) {
      this.playerRowsOrder = orderKey;
      this.playerRows.clear();
      this.playerList.innerHTML = '';
      order.forEach((pid) => {
        const row = el('div', 'player-row');
        const badge = el('span', 'wind-badge', '东');
        const info = el('div', 'player-info');
        const dot = el('span', 'presence-dot');
        const nameWrap = el('div', 'player-name-row');
        const name = el('span', 'player-name');
        const dealerTag = el('span', 'dealer-badge hidden', '庄');
        nameWrap.append(name, dealerTag);
        info.append(dot, nameWrap);
        const score = el('span', 'player-score');
        row.append(badge, info, score);
        this.playerList.append(row);
        this.playerRows.set(pid, { row, badge, name, dealerTag, dot, score });
      });
    }
    const winDeltas =
      allWinResults(view).length > 0 ? aggregateWinDeltas(allWinResults(view)) : null;
    order.forEach((pid, i) => {
      const refs = this.playerRows.get(pid);
      if (!refs) return;
      const { row, badge, name, dealerTag, dot, score: scoreEl } = refs;
      const presence = this.playerPresence[pid] ?? PlayerPresence.Online;
      dot.className = `presence-dot ${presence}`;
      dot.title = this.playerPresenceLabel(presence);
      dot.setAttribute('aria-label', this.playerPresenceLabel(presence));
      badge.textContent = WIND_CHARS[winds[i]] ?? '东';
      dealerTag.classList.toggle('hidden', pid !== view.dealerId);
      const playerName = snap.scoreboard?.names[pid]?.trim() ?? '';
      name.textContent = playerName;
      name.title = playerName;
      name.hidden = playerName.length === 0;
      const isViewer = pid === view.viewerId;
      const active = pid === view.activePlayerId && view.phase !== RoundPhase.Finished;
      row.classList.toggle('active', active);
      badge.classList.toggle('viewer', isViewer);
      const totalScore = snap.scoreboard?.scores[pid];
      if (typeof totalScore === 'number') {
        scoreEl.textContent = totalScore > 0 ? `+${totalScore}` : `${totalScore}`;
        scoreEl.className = `player-score ${totalScore > 0 ? 'plus' : totalScore < 0 ? 'minus' : ''}`;
      } else {
        const delta = winDeltas?.[pid];
        if (typeof delta === 'number') {
          scoreEl.textContent = delta > 0 ? `+${delta}` : `${delta}`;
          scoreEl.className = `player-score ${delta > 0 ? 'plus' : delta < 0 ? 'minus' : ''}`;
        } else {
          scoreEl.textContent = '';
          scoreEl.className = 'player-score';
        }
      }
    });
  }

  private createActionButton(b: ActionButton, pending: boolean, animateIn = true): HTMLButtonElement {
    const btn = el(
      'button',
      `btn ${b.tone ?? ActionTone.Ghost} action-btn${animateIn ? '' : ' no-enter'}${b.tiles?.length ? ' has-tiles' : ''}${b.sprite ? ' has-sprite' : ''}${b.tileOnly ? ' tile-only' : ''}`,
    );
    btn.type = 'button';
    btn.dataset.key = b.key;
    if (b.title) btn.title = b.title;
    if (b.tiles?.length) {
      const strip = el('div', 'btn-tiles');
      for (const tile of b.tiles) {
        const img = new Image();
        img.src = tile.src;
        img.alt = tile.alt;
        img.className = 'tile-thumb';
        img.draggable = false;
        strip.append(img);
      }
      btn.append(strip);
    }
    if (b.sprite) {
      const spriteWrap = el('span', 'btn-sprite-wrap');
      spriteWrap.append(spriteImage(b.sprite, 'action-sprite'));
      btn.append(spriteWrap);
      btn.setAttribute('aria-label', b.label);
      if (!btn.title) btn.title = b.label;
    } else if (!b.tileOnly) {
      const textWrap = el('span', 'btn-text');
      textWrap.append(el('span', 'btn-main', b.label));
      if (b.sublabel) textWrap.append(el('span', 'btn-sub', b.sublabel));
      btn.append(textWrap);
    } else {
      btn.setAttribute('aria-label', b.label);
      if (!btn.title) btn.title = b.label;
    }
    btn.disabled = Boolean(b.disabled) || pending;
    if (b.onHoverChange) {
      btn.addEventListener('mouseenter', () => b.onHoverChange?.(true));
      btn.addEventListener('mouseleave', () => b.onHoverChange?.(false));
    }
    btn.addEventListener('pointerdown', () => {
      if (btn.disabled) return;
      btn.classList.remove('hit');
      void btn.offsetWidth;
      btn.classList.add('hit');
    });
    btn.addEventListener('animationend', (ev) => {
      if (ev.animationName === 'spriteHit') btn.classList.remove('hit');
    });
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (!btn.disabled) b.onClick();
    });
    return btn;
  }

  private renderButtons(buttons: ActionButton[], pending: boolean): void {
    const keys = buttons.map((b) => b.key);
    const keySignature = keys.join('|');
    const hasTing = keys.includes('declare-ting');
    const prevHasTing = this.lastActionButtonKeys.split('|').includes('declare-ting');
    const sameKeys = keySignature === this.lastActionButtonKeys;
    this.sameActionRenderCount = sameKeys ? this.sameActionRenderCount + 1 : 0;
    this.actionRenderSeq += 1;
    const existing = this.actionRow.firstElementChild;
    const reusableTing =
      sameKeys &&
      buttons.length === 1 &&
      buttons[0]?.key === 'declare-ting' &&
      existing instanceof HTMLButtonElement &&
      existing.dataset.key === 'declare-ting';
    if (hasTing || prevHasTing) {
      const repeat = this.sameActionRenderCount;
      // 相同按钮集合不再重建 DOM/重播入场动画，避免「听」字反复淡入闪烁
      if (!sameKeys || repeat <= 5 || repeat % 10 === 0) {
        debugLog('hud.actionButtons', {
          keys,
          hasTing,
          prevHasTing,
          sameKeys,
          repeat,
          renderSeq: this.actionRenderSeq,
          rebuilt: !reusableTing,
          reused: reusableTing,
          animateIn: !sameKeys,
          pending,
          roundId: this.lastSnapshot?.roundId ?? null,
          eventSeq: this.lastSnapshot?.lastEventSeq ?? null,
          phase: this.lastSnapshot?.view.phase ?? null,
          active: this.lastSnapshot?.view.activePlayerId ?? null,
        });
      }
    }
    this.lastActionButtonKeys = keySignature;
    const show = buttons.length > 0 || pending;
    this.actionDock.classList.toggle('hidden', !show);
    if (reusableTing && buttons[0] && existing instanceof HTMLButtonElement) {
      existing.disabled = Boolean(buttons[0].disabled) || pending;
      return;
    }
    this.actionRow.innerHTML = '';
    if (buttons.length === 0) {
      if (pending) {
        this.actionRow.append(el('span', 'thinking-chip', '等待确认…'));
      }
      return;
    }
    for (const b of buttons) {
      this.actionRow.append(this.createActionButton(b, pending, !sameKeys));
    }
  }

  private renderTileButtons(buttons: ActionButton[], pending: boolean): void {
    this.tileRow.innerHTML = '';
    if (buttons.length === 0) return;
    for (const b of buttons) {
      this.tileRow.append(this.createActionButton(b, pending));
    }
  }

  private renderTingHints(hints: TingHintView[]): void {
    if (!hints.length) {
      this.tingHasHints = false;
      this.tingOpen = false;
      this.cancelTingHide();
      this.tingFab.classList.add('hidden');
      this.tingList.innerHTML = '';
      this.syncTingVisibility();
      return;
    }
    this.tingHasHints = true;
    this.tingFab.classList.remove('hidden');
    this.tingFabCount.textContent = String(hints.length);
    this.tingList.innerHTML = '';
    for (const hint of hints) {
      const item = el('div', 'ting-item');
      const img = new Image();
      img.src = hint.src;
      img.alt = faceLabel(hint.face);
      img.className = 'ting-tile';
      img.draggable = false;
      const meta = el('div', 'ting-meta');
      meta.append(el('span', 'ting-fan', hint.fanText), el('span', 'ting-remain', `余 ${hint.remaining} 张`));
      item.append(img, meta);
      this.tingList.append(item);
    }
    this.syncTingVisibility();
  }

  private cancelTingHide(): void {
    if (this.tingHideTimer !== null) {
      window.clearTimeout(this.tingHideTimer);
      this.tingHideTimer = null;
    }
  }

  private scheduleTingHide(): void {
    this.cancelTingHide();
    this.tingHideTimer = window.setTimeout(() => {
      this.tingHideTimer = null;
      this.tingOpen = false;
      this.syncTingVisibility();
    }, 160);
  }

  private syncTingVisibility(): void {
    const show = this.tingHasHints && this.tingOpen;
    this.tingHint.classList.toggle('hidden', !show);
    this.tingFab.classList.toggle('active', show);
  }

  /** 点击打牌听牌的手牌后展示大气泡：横向排列可和牌张，牌下方显示胡的番数 */
  private renderDiscardTingBubble(
    hints: TingDiscardHintView[],
    selectedTileId: string | null,
    anchor: { x: number; y: number } | null,
  ): void {
    const hint = selectedTileId ? hints.find((h) => h.tileId === selectedTileId) : undefined;
    if (!hint || !anchor || hint.waits.length === 0) {
      this.discardTingBubble.classList.add('hidden');
      this.discardTingBubble.classList.remove('bubble-pop');
      this.discardTingBubbleKey = '';
      return;
    }
    const key = `${hint.tileId}:${hint.waits
      .map((w) => `${w.face}:${w.fanText}:${w.qualified ? 1 : 0}`)
      .join(',')}`;
    const changed = key !== this.discardTingBubbleKey;
    if (changed) {
      this.discardTingBubbleKey = key;
      this.discardTingBubbleList.innerHTML = '';
      this.discardTingBubble.classList.toggle('many', hint.waits.length > 8);
      for (const wait of hint.waits) {
        const item = el('div', `dtb-item${wait.qualified ? '' : ' unqualified'}`);
        const img = new Image();
        img.src = wait.src;
        img.alt = faceLabel(wait.face);
        img.className = 'dtb-tile';
        img.draggable = false;
        const meta = el('div', 'dtb-meta');
        meta.append(
          el('span', 'dtb-fan', wait.fanText),
          el('span', 'dtb-remain', `余 ${wait.remaining} 张`),
        );
        item.title = `${faceLabel(wait.face)} · ${wait.fanText} · 余 ${wait.remaining} 张`;
        item.append(img, meta);
        this.discardTingBubbleList.append(item);
      }
    }
    const wasHidden = this.discardTingBubble.classList.contains('hidden');
    this.discardTingBubble.classList.remove('hidden');
    if (wasHidden || changed) {
      this.discardTingBubble.classList.remove('bubble-pop');
      void this.discardTingBubble.offsetWidth;
      this.discardTingBubble.classList.add('bubble-pop');
    }
    this.positionDiscardTingBubble(anchor.x);
  }

  /** 窗口尺寸变化时重新定位听牌气泡 */
  repositionDiscardTingBubble(anchorCanvasX: number | null): void {
    if (this.discardTingBubble.classList.contains('hidden')) return;
    this.positionDiscardTingBubble(anchorCanvasX);
  }

  private positionDiscardTingBubble(anchorCanvasX: number | null): void {
    const uiScale = getUiScale();
    const width = this.root.clientWidth || window.innerWidth / uiScale;
    const height = this.root.clientHeight || window.innerHeight / uiScale;
    const margin = 12;
    const bubbleW = this.discardTingBubble.offsetWidth || 240;
    const bubbleH = this.discardTingBubble.offsetHeight || 110;
    const anchorX = (anchorCanvasX ?? (width * uiScale) / 2) / uiScale;
    const half = Math.min(bubbleW / 2, Math.max(0, width / 2 - margin));
    const minCenter = half + margin;
    const maxCenter = Math.max(minCenter, width - half - margin);
    let center = Math.min(Math.max(anchorX, minCenter), maxCenter);
    const handTop = this.handTopY !== null ? this.handTopY / uiScale : null;
    const dockVisible = !this.actionDock.classList.contains('hidden');
    const dockHeight = dockVisible ? this.actionDock.offsetHeight : 0;
    const dockGap = 8;
    let bubbleBottomEdge: number;
    if (handTop !== null) {
      // 优先与操作区处于同一水平带（底边贴近手牌上沿），让气泡尽量低；
      // 若与居中的操作按钮横向重叠，则平移到按钮左侧或右侧，避免互相遮挡。
      let placed = false;
      if (dockVisible) {
        const dockCenter = width / 2;
        const dockHalf = (this.actionDock.offsetWidth || 0) / 2;
        const clearance = 8;
        const overlapsDock = Math.abs(center - dockCenter) < half + dockHalf + clearance;
        if (!overlapsDock) {
          placed = true;
        } else {
          const rightCenter = dockCenter + dockHalf + clearance + half;
          const leftCenter = dockCenter - dockHalf - clearance - half;
          const rightFits = rightCenter + half <= width - margin;
          const leftFits = leftCenter - half >= margin;
          if (rightFits && leftFits) {
            center =
              Math.abs(center - rightCenter) <= Math.abs(center - leftCenter) ? rightCenter : leftCenter;
            placed = true;
          } else if (rightFits) {
            center = rightCenter;
            placed = true;
          } else if (leftFits) {
            center = leftCenter;
            placed = true;
          }
        }
      } else {
        placed = true;
      }
      bubbleBottomEdge = placed ? handTop - 10 : handTop - dockGap - dockHeight - 10;
    } else {
      bubbleBottomEdge = height * 0.53;
    }
    const minTop = 56;
    let bottomPx = height - bubbleBottomEdge;
    if (height - bottomPx - bubbleH < minTop) {
      bottomPx = height - minTop - bubbleH;
    }
    this.discardTingBubble.style.left = `${center}px`;
    this.discardTingBubble.style.bottom = `${Math.max(8, Math.min(height - 8, bottomPx))}px`;
    const arrowX = Math.max(-(bubbleW / 2 - 22), Math.min(bubbleW / 2 - 22, anchorX - center));
    this.discardTingBubble.style.setProperty('--dtb-arrow-x', `${arrowX}px`);
  }

  /** 更新对手听牌小标识：只保留当前仍在听牌的对手 */
  setSeatTingMarks(marks: SeatTingMark[]): void {
    const active = new Set<string>();
    const uiScale = getUiScale();
    const added: string[] = [];
    const removed: string[] = [];
    for (const mark of marks) {
      active.add(mark.playerId);
      let tag = this.seatTingMarks.get(mark.playerId);
      if (!tag) {
        tag = el('span', 'seat-ting-mark');
        tag.append(spriteImage(ActionSprite.Ting, 'seat-ting-mark-img'));
        tag.setAttribute('aria-label', '已听牌');
        this.root.append(tag);
        this.seatTingMarks.set(mark.playerId, tag);
        added.push(mark.playerId);
      }
      tag.style.left = `${mark.x / uiScale}px`;
      tag.style.top = `${mark.y / uiScale}px`;
    }
    for (const [pid, tag] of [...this.seatTingMarks]) {
      if (active.has(pid)) continue;
      tag.remove();
      this.seatTingMarks.delete(pid);
      removed.push(pid);
    }
    if (added.length > 0 || removed.length > 0) {
      debugLog('hud.seatTingMarks', {
        added,
        removed,
        active: [...active],
        count: this.seatTingMarks.size,
        roundId: this.lastSnapshot?.roundId ?? null,
        eventSeq: this.lastSnapshot?.lastEventSeq ?? null,
      });
    }
  }

  /** 播放某位玩家操作（吃/碰/杠/胡/听）时的字牌弹出动画（按相对座位方向定位） */
  playActionBurst(sprite: ActionSprite, relativeSeat: number): void {
    debugLog('hud.actionBurst', {
      sprite,
      relativeSeat,
      roundId: this.lastSnapshot?.roundId ?? null,
      eventSeq: this.lastSnapshot?.lastEventSeq ?? null,
    });
    const seatClass =
      relativeSeat === 0
        ? 'seat-self'
        : relativeSeat === 1
          ? 'seat-right'
          : relativeSeat === 2
            ? 'seat-opposite'
            : 'seat-left';
    const burst = el('div', `action-burst action-burst-${sprite} ${seatClass}`);
    burst.append(spriteImage(sprite, 'action-burst-img'));
    this.root.append(burst);
    window.setTimeout(() => burst.remove(), sprite === ActionSprite.Win ? 1500 : 1300);
  }

  appendPortEntry(entry: PortEntry): void {
    const item = el('div', 'port-entry');
    const head = el('div', 'port-entry-head');
    head.append(el('span', 'port-badge', `#${entry.seq}`), el('span', 'port-type', entry.type));
    const summary = el('div', 'port-summary', entry.summary);
    const code = el('code', 'port-json', entry.json);
    item.append(head, summary, code);
    this.portLog.prepend(item);
    while (this.portLog.children.length > 28) {
      const last = this.portLog.lastElementChild;
      if (last) last.remove();
    }
  }

  clearPort(): void {
    this.portLog.innerHTML = '';
  }

  /** 复制数据端口当前展示的全部消息（按界面顺序：最新在前） */
  private async copyPortEntries(): Promise<void> {
    const entries = Array.from(this.portLog.querySelectorAll<HTMLElement>('.port-entry'));
    if (entries.length === 0) {
      this.showToast('数据端口暂无消息可复制', ToastTone.Info);
      return;
    }
    const text = entries
      .map((item) => {
        const seq = item.querySelector('.port-badge')?.textContent ?? '';
        const type = item.querySelector('.port-type')?.textContent ?? '';
        const summary = item.querySelector('.port-summary')?.textContent ?? '';
        const json = item.querySelector('.port-json')?.textContent ?? '';
        return `${seq} ${type} ${summary}\n${json}`.trim();
      })
      .join('\n\n');
    const copied = await this.copyText(text);
    this.showToast(
      copied ? `已复制 ${entries.length} 条端口消息` : '复制端口消息失败',
      copied ? ToastTone.Info : ToastTone.Error,
    );
  }

  private togglePort(): void {
    this.portOpen = !this.portOpen;
    this.applyPortVisibility();
  }

  private applyPortVisibility(): void {
    this.portPanel.classList.toggle('collapsed', !this.portOpen);
    this.btnPort.classList.toggle('active', this.portOpen);
  }

  setPortOpen(open: boolean): void {
    this.portOpen = open;
    this.applyPortVisibility();
  }

  setMuted(muted: boolean): void {
    this.btnMute.textContent = muted ? '音效 关' : '音效 开';
    this.btnMute.classList.toggle('off', muted);
    this.personalSound.checked = !muted;
  }

  setPortStatus(text: string): void {
    this.portStatus.dataset.mode = text;
    this.portStatus.textContent = text;
  }

  showToast(message: string, tone: ToastTone = ToastTone.Info): void {
    if (tone !== ToastTone.Info) debugLog('ui.toast', { tone, message });
    this.toast.textContent = message;
    this.toast.classList.toggle('error', tone === ToastTone.Error);
    this.toast.classList.toggle('alert', tone === ToastTone.Alert);
    this.toast.classList.add('show');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    const duration = tone === ToastTone.Alert ? 2000 : 2600;
    this.toastTimer = window.setTimeout(() => {
      this.toast.classList.remove('show');
    }, duration);
  }

  /** 座位称呼：有昵称时只显示昵称，本地模式无昵称时退回座位称呼。 */
  private seatName(snap: GameSnapshot, pid: string): string {
    const view = snap.view;
    const order = view.playerOrder;
    const viewerIdx = order.indexOf(view.viewerId);
    const idx = order.indexOf(pid);
    const rel = ((idx >= 0 ? idx : 0) - (viewerIdx >= 0 ? viewerIdx : 0) + 4) % 4;
    const role = pid === view.viewerId ? '你' : ROLE_BY_INDEX[rel] ?? `玩家${rel}`;
    const nickname = snap.scoreboard?.names[pid]?.trim();
    return nickname || role;
  }

  showResult(
    snap: GameSnapshot,
    _winTileSrc?: string,
    handGroups: ResultHandGroup[] = [],
    remainingTiles: RemainingWallTileIcon[] = [],
  ): void {
    if (this.resultVisible) {
      debugLog('ui.result.show.skipped', { roundId: snap.roundId, reason: 'already-visible' });
      return;
    }
    const view = snap.view;
    const wins = allWinResults(view);
    const win = wins[0] ?? null;
    const draw = view.drawResult;
    if (!win && !draw) {
      debugLog('ui.result.show.skipped', {
        roundId: snap.roundId,
        phase: view.phase,
        hasWinResult: Boolean(view.winResult),
        winResults: view.winResults?.length ?? 0,
        hasDrawResult: Boolean(view.drawResult),
      });
      return;
    }
    debugLog('ui.result.show', {
      roundId: snap.roundId,
      viewerId: snap.viewerId,
      wins: wins.length,
      draw: Boolean(draw),
      remainingTiles: remainingTiles.length,
      handGroups: handGroups.length,
    });
    this.resultVisible = true;
    this.remainingTiles = remainingTiles;
    this.modalRemaining.title = `牌墙剩余 ${remainingTiles.length} 张`;
    this.tableRemainingBtn.title = `牌墙剩余 ${remainingTiles.length} 张`;
    this.hideRemainingModal();

    this.fanList.innerHTML = '';
    this.settleList.innerHTML = '';
    this.resultHandGroups.innerHTML = '';
    this.modalTags.innerHTML = '';
    this.resultTopFan.classList.add('hidden');
    this.modalBadgeLabel.textContent = '总番数';
    this.modalBadgeUnit.textContent = '番';

    const order = view.playerOrder;
    this.modal.classList.toggle('is-draw', !win);

    // 默认收起和牌专属分区；流局只展示占位说明
    this.resultHandSec.classList.add('hidden');
    this.fanSec.classList.add('hidden');
    this.settleSec.classList.add('hidden');
    this.drawEmpty.classList.add('hidden');

    if (win) {
      const multi = wins.length > 1;
      const winnerNames = wins.map((item) => this.seatName(snap, item.winnerId));
      const winnerIds = new Set(wins.map((item) => item.winnerId));
      const deltas = aggregateWinDeltas(wins);

      type FanOccurrence = { fanCode?: string; name: string; points: number };
      type WinAnalysis = {
        total?: number;
        nonFlowerTotal?: number;
        flowerPoints?: number;
        occurrences?: Array<FanOccurrence>;
      };
      const analyses = wins.map(
        (item) => item.analysis as unknown as WinAnalysis,
      );
      const selfWinIndex = wins.findIndex((item) => item.winnerId === view.viewerId);
      // a-hero 始终按当前玩家视角展示单家和牌信息：自己胡了展示自己，未胡则展示首位和牌者
      const heroIndex = selfWinIndex >= 0 ? selfWinIndex : 0;
      const heroWin = wins[heroIndex]!;
      const heroAnalysis = analyses[heroIndex];
      const heroName = winnerNames[heroIndex]!;
      const heroDeltas = heroWin.settlement.deltas;
      const discarderId = heroWin.discarderId;
      const discarderLabel = discarderId === null ? null : this.seatName(snap, discarderId);
      const isSelfDraw = heroWin.winMethod === WinMethod.SelfDraw;
      const methodLabel = isSelfDraw ? '自摸' : '点炮';
      this.modalKicker.textContent = `本局结束 · ${methodLabel}`;
      this.modalTitle.textContent = `${heroName} 和牌`;

      // 单个番种超过 8 番时，取番数最大的一个额外展示在水墨 hero 区域
      let topFan: { name: string; points: number } | null = null;
      for (const occ of heroAnalysis?.occurrences ?? []) {
        if (occ.points <= 8) continue;
        if (!topFan || occ.points > topFan.points) {
          topFan = { name: normalizeFanName(occ.name), points: occ.points };
        }
      }
      if (topFan) {
        this.resultTopFanName.textContent = topFan.name;
        this.resultTopFanPts.textContent = String(topFan.points);
        this.resultTopFan.classList.remove('hidden');
      }

      // 顶部标签：和牌方式 / 牌型与花牌构成 / 付分说明
      const totalFan = heroAnalysis?.total ?? heroWin.settlement.totalFan;
      const nonFlower = heroAnalysis?.nonFlowerTotal;
      this.modalTags.append(el('span', 'a-tag is-hot', methodLabel));
      if (typeof nonFlower === 'number' && totalFan !== nonFlower) {
        this.modalTags.append(el('span', 'a-tag', `牌型 ${nonFlower} + 花牌 ${totalFan - nonFlower}`));
      }
      if (isSelfDraw) {
        const payers = order.filter((pid) => pid !== heroWin.winnerId);
        const pays = payers.map((pid) => Math.max(0, -(heroDeltas[pid] ?? 0)));
        const same = pays.every((p) => p === pays[0]);
        this.modalTags.append(
          el('span', 'a-tag', same ? `三家各付 ${pays[0] ?? 0} 分` : `三家共付 ${pays.reduce((s, p) => s + p, 0)} 分`),
        );
        this.settleSub.textContent = same ? '自摸 · 三家各付' : '自摸 · 按番结算';
      } else {
        const pay = discarderId ? Math.max(0, -(heroDeltas[discarderId] ?? 0)) : 0;
        this.modalTags.append(el('span', 'a-tag', `放炮者付 ${pay} 分`));
        this.settleSub.textContent = multi
          ? discarderLabel
            ? `一炮多响 · ${discarderLabel} 放炮`
            : '一炮多响'
          : discarderLabel
            ? `点炮 · ${discarderLabel} 放炮`
            : '点炮';
      }

      // 总番数徽章（滚动数字由 runResultCounts 驱动）
      this.modalBadgeValue.dataset.count = String(totalFan);
      this.modalBadgeValue.dataset.delay = '430';
      this.modalBadgeValue.dataset.dur = '760';
      this.modalBadgeValue.textContent = '0';

      // 和牌牌组：暗手 + 副露 + 花牌，和牌张高亮
      if (handGroups.length > 0) {
        const totalTiles = handGroups.reduce((sum, group) => sum + group.tiles.length, 0);
        this.resultHandSub.textContent = `共 ${totalTiles} 张`;
        let seq = 0;
        for (const group of handGroups) {
          const groupEl = el('div', 'a-hgroup');
          groupEl.append(el('span', 'a-hlabel', group.label));
          const strip = el('div', 'a-htiles');
          for (const tile of group.tiles) {
            const wrap = el('span', `a-tile-wrap${tile.highlight ? ' win' : ''}`);
            wrap.style.setProperty('--i', String(seq++));
            const img = new Image();
            img.src = tile.src;
            img.alt = tile.alt;
            img.className = 'a-tile';
            img.draggable = false;
            wrap.append(img);
            if (tile.highlight) wrap.append(el('span', 'a-winmark', '和'));
            wrap.title = tile.highlight ? `${tile.alt}（和牌张）` : tile.alt;
            strip.append(wrap);
          }
          groupEl.append(strip);
          this.resultHandGroups.append(groupEl);
        }
        this.resultHandSec.classList.remove('hidden');
      }

      // 番种明细：一炮多响只展示自己胡牌的番种，不展示其他赢家的明细
      const fanSections = multi
        ? selfWinIndex >= 0
          ? [
              {
                label: winnerNames[selfWinIndex] ?? this.seatName(snap, wins[selfWinIndex]!.winnerId),
                totalFan: analyses[selfWinIndex]?.total ?? wins[selfWinIndex]!.settlement.totalFan,
                occurrences: analyses[selfWinIndex]?.occurrences ?? [],
              },
            ]
          : []
        : [
            {
              label: winnerNames[0] ?? '',
              totalFan: analyses[0]?.total ?? win.settlement.totalFan,
              occurrences: analyses[0]?.occurrences ?? [],
            },
          ];
      if (fanSections.length > 0) {
        this.fanSub.textContent = `合计 ${fanSections[0]?.totalFan ?? 0} 番`;
        for (const section of fanSections) {
          if (multi) this.fanList.append(el('div', 'a-fan-winner', section.label));
          const grouped = new Map<string, { name: string; points: number; count: number }>();
          for (const occ of section.occurrences) {
            const key = `${occ.fanCode ?? occ.name}:${occ.name}`;
            const existing = grouped.get(key);
            if (existing) existing.count += 1;
            else grouped.set(key, { name: normalizeFanName(occ.name), points: occ.points, count: 1 });
          }
          const rows = [...grouped.values()].sort((a, b) => b.points * b.count - a.points * a.count);
          if (rows.length === 0) {
            this.fanList.append(el('div', 'a-empty', '无番种明细'));
          } else {
            rows.forEach((row, index) => {
              const tier = row.points >= 4 ? 't-hi' : row.points >= 2 ? 't-mid' : 't-low';
              const chip = el('span', `a-fan ${tier}`);
              chip.style.setProperty('--i', String(index));
              const nameWrap = el('span', '', row.name);
              if (row.count > 1) nameWrap.append(el('em', '', `×${row.count}`));
              chip.append(nameWrap, el('span', 'a-fan-pts', `${row.points * row.count} 番`));
              this.fanList.append(chip);
            });
          }
        }
        this.fanSec.classList.remove('hidden');
      }

      // 结算四家：一炮多响时各家与放炮者分别结算后汇总
      let idx = 0;
      for (const pid of order) {
        const delta = deltas[pid] ?? 0;
        const isWinner = winnerIds.has(pid);
        const cardEl = el('div', `a-scard${isWinner ? ' is-winner' : ''}`);
        cardEl.style.setProperty('--i', String(idx));
        if (isWinner) cardEl.append(el('span', 'a-crown', '和牌'));
        cardEl.append(el('span', 'a-sname', this.seatName(snap, pid)));
        const tone = delta > 0 ? 'plus' : delta < 0 ? 'minus' : 'zero';
        const value = el('span', `a-sval ${tone}`, delta === 0 ? '0' : delta > 0 ? '+0' : '-0');
        if (delta !== 0) {
          value.dataset.count = String(Math.abs(delta));
          value.dataset.prefix = delta > 0 ? '+' : '-';
          value.dataset.delay = String(760 + idx * 90);
          value.dataset.dur = '700';
        }
        cardEl.append(value);
        this.settleList.append(cardEl);
        idx += 1;
      }
      this.settleSec.classList.remove('hidden');
    } else {
      this.modalKicker.textContent = '本局结束 · 流局';
      this.modalTitle.textContent = '流局';
      this.modalTags.append(el('span', 'a-tag', '牌墙摸完'), el('span', 'a-tag', '无人和牌'));
      this.modalBadgeValue.removeAttribute('data-count');
      this.modalBadgeValue.textContent = '0';
      this.drawEmpty.classList.remove('hidden');
    }

    if (snap.matchEnded) this.modalTags.append(el('span', 'a-tag is-hot', '整盘结束'));
    if (snap.testWinKind) {
      this.modalTags.append(
        el('span', 'a-tag is-hot', snap.testWinKind === 'heavenly' ? '测试 · 天胡' : '测试 · 地胡'),
      );
    }
    this.modal.classList.remove('hidden');
    this.fitModalCard(this.modal.querySelector<HTMLElement>('.rc-a'));
    this.callbacks.onUiSound(SystemSound.UiButton);
    this.runResultCounts();
  }

  /** 结算数字滚动：按 data-count / data-prefix / data-delay / data-dur 递增到目标值 */
  private runResultCounts(): void {
    if (this.resultCountFrame) {
      cancelAnimationFrame(this.resultCountFrame);
      this.resultCountFrame = 0;
    }
    const nodes = Array.from(this.modal.querySelectorAll<HTMLElement>('[data-count]'));
    if (nodes.length === 0) return;
    const items = nodes.map((node) => ({
      node,
      target: Number(node.dataset.count || '0'),
      prefix: node.dataset.prefix || '',
      delay: Number(node.dataset.delay || '0'),
      dur: Math.max(1, Number(node.dataset.dur || '600')),
    }));
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      for (const item of items) item.node.textContent = `${item.prefix}${item.target}`;
      return;
    }
    const start = performance.now();
    const tick = (now: number): void => {
      let running = false;
      for (const item of items) {
        const t = Math.min(1, Math.max(0, (now - start - item.delay) / item.dur));
        const eased = 1 - Math.pow(1 - t, 3);
        item.node.textContent = `${item.prefix}${Math.round(item.target * eased)}`;
        if (t < 1) running = true;
      }
      this.resultCountFrame = running ? requestAnimationFrame(tick) : 0;
    };
    this.resultCountFrame = requestAnimationFrame(tick);
  }

  hideResult(): void {
    if (this.resultVisible) debugLog('ui.result.hide');
    this.resultVisible = false;
    if (this.resultCountFrame) {
      cancelAnimationFrame(this.resultCountFrame);
      this.resultCountFrame = 0;
    }
    this.modal.classList.add('hidden');
    // 新一局开始 / 离开房间时结算弹窗会关闭，同时收起从结算或牌桌打开的剩余牌弹窗，
    // 避免新局已经开局但剩余牌弹窗仍盖在牌桌上
    this.hideRemainingModal();
  }

  /** 换风调座二次确认弹窗：展示新风向，等待所有真人玩家确认后才进入牌局 */
  showWindSwapConfirm(options: WindSwapConfirmOptions): void {
    if (options.entries.length === 0) return;
    this.clearWindSwapTimers();
    // 旧弹窗被新内容替换时，旧的定风揭晓流程视为已关闭
    this.fireWindRevealClosed();
    const alreadyOpen = !this.windSwapOverlay.classList.contains('hidden');
    const animate = !alreadyOpen;
    this.windSwapOverlay.innerHTML = '';
    const revealOnly = Boolean(options.revealOnly);
    this.windRevealClosedCallback = revealOnly ? options.onRevealClosed ?? null : null;
    this.windRevealPopupOpen = revealOnly;
    debugLog('ui.windSwap.show', {
      revealOnly,
      alreadyOpen,
      animate,
      entries: options.entries.length,
      hasRevealCallback: Boolean(options.onRevealClosed),
    });
    const card = el('div', `wind-swap-card${animate ? '' : ' wind-swap-card-static'}`);
    card.append(
      el('div', 'wind-swap-kicker', revealOnly ? '随机定风' : '换风调座'),
      el('h3', 'wind-swap-title', revealOnly ? '风向已随机分配' : '风向已重新分配'),
    );
    const row = el('div', 'wind-swap-row');
    const tiles: WindSwapTileRefs[] = [];
    options.entries.forEach((entry, index) => {
      const item = el('div', `wind-swap-item${entry.isSelf ? ' is-self' : ''}`);
      item.style.setProperty('--i', String(index));
      // 第一行：风向牌（可 3D 翻面，弹窗打开时先盖牌背）；第二行：玩家昵称
      const flip = el('div', `wind-swap-flip${animate ? ' is-flipped' : ''}`);
      const inner = el('div', 'wind-swap-flip-inner');
      const front = el('span', 'wind-swap-char wind-swap-char-front', entry.wind);
      const back = el('span', 'wind-swap-char wind-swap-char-back', '风');
      inner.append(front, back);
      flip.append(inner);
      item.append(flip, el('span', 'wind-swap-name', entry.name));
      if (entry.isDealer) item.append(el('span', 'wind-swap-dealer', '庄'));
      if (entry.isSelf) item.append(el('span', 'wind-swap-self-tag', '自己'));
      if (entry.confirmed !== undefined) {
        item.append(
          el(
            'span',
            `wind-swap-status${entry.confirmed ? ' is-confirmed' : ''}`,
            entry.confirmed ? '已确认' : '待确认',
          ),
        );
      }
      row.append(item);
      tiles.push({ item, flip, front, wind: entry.wind });
    });
    card.append(row);
    let confirmBtn: HTMLButtonElement | null = null;
    if (revealOnly) {
      card.append(el('p', 'wind-swap-note', '风向已随机分配，即将开始对局'));
    } else {
      const actions = el('div', 'wind-swap-actions');
      confirmBtn = el('button', 'btn primary wind-swap-confirm-btn');
      confirmBtn.type = 'button';
      if (options.selfConfirmed) {
        confirmBtn.textContent = `等待其他真人确认（${options.confirmedCount}/${options.requiredCount}）`;
        confirmBtn.disabled = true;
      } else {
        confirmBtn.textContent = '确认';
        // 翻牌揭晓前先禁用，等风向翻开后再允许确认
        confirmBtn.disabled = animate;
        confirmBtn.addEventListener('click', () => {
          if (confirmBtn) confirmBtn.disabled = true;
          options.onConfirm?.();
        });
      }
      actions.append(confirmBtn);
      card.append(
        actions,
        el('p', 'wind-swap-note', `已确认 ${options.confirmedCount}/${options.requiredCount}，全部真人确认后进入牌局`),
      );
    }
    this.windSwapOverlay.append(card);
    this.windSwapOverlay.classList.remove('hidden');
    this.fitModalCard(card);
    if (animate) {
      this.runWindSwapFlip(tiles, () => {
        if (revealOnly) {
          debugLog('ui.windReveal.settled', { tiles: tiles.length, holdMs: WIND_SWAP_REVEAL_HOLD_MS });
          this.windSwapTimers.push(
            window.setTimeout(() => {
              debugLog('ui.windReveal.autoHideTimer', { holdMs: WIND_SWAP_REVEAL_HOLD_MS });
              this.hideWindSwapConfirm('reveal-timer');
            }, WIND_SWAP_REVEAL_HOLD_MS),
          );
          return;
        }
        if (confirmBtn && !options.selfConfirmed) confirmBtn.disabled = false;
      });
    } else if (revealOnly) {
      debugLog('ui.windReveal.autoHideTimer.scheduled', { holdMs: WIND_SWAP_REVEAL_HOLD_MS });
      this.windSwapTimers.push(
        window.setTimeout(() => {
          debugLog('ui.windReveal.autoHideTimer', { holdMs: WIND_SWAP_REVEAL_HOLD_MS });
          this.hideWindSwapConfirm('reveal-timer');
        }, WIND_SWAP_REVEAL_HOLD_MS),
      );
    }
    if (!alreadyOpen) this.callbacks.onUiSound(SystemSound.UiButton);
  }

  /** 换风弹窗翻牌动画：停留 1 秒 → 来回快速切换 10~20 次 → 翻开真正的风向 */
  private runWindSwapFlip(tiles: WindSwapTileRefs[], onSettled: () => void): void {
    let settledCount = 0;
    tiles.forEach((tile, index) => {
      // 10~20 次切换（取偶数）：偶数次后停在牌背，最后一次翻开即为定风
      const rapidFlips = 10 + Math.floor(Math.random() * 6) * 2;
      let shown = 0;
      const step = (): void => {
        if (shown >= rapidFlips) {
          const settleTimer = window.setTimeout(() => {
            tile.front.textContent = tile.wind;
            tile.flip.classList.remove('is-flipped');
            tile.item.classList.add('is-revealed');
            // 每张牌翻动次数随机，必须等所有座位都翻开后再通知
            settledCount += 1;
            if (settledCount === tiles.length) onSettled();
          }, WIND_SWAP_STEP_MS + 50);
          this.windSwapTimers.push(settleTimer);
          return;
        }
        if (shown % 2 === 0) {
          const pickWind = WIND_SWAP_CHAR_LIST[Math.floor(Math.random() * WIND_SWAP_CHAR_LIST.length)] ?? Wind.East;
          tile.front.textContent = WIND_CHARS[pickWind] ?? '东';
          tile.flip.classList.remove('is-flipped');
        } else {
          tile.flip.classList.add('is-flipped');
        }
        shown += 1;
        this.windSwapTimers.push(window.setTimeout(step, WIND_SWAP_STEP_MS));
      };
      this.windSwapTimers.push(
        window.setTimeout(step, WIND_SWAP_HOLD_MS + index * WIND_SWAP_STAGGER_MS),
      );
    });
  }

  private clearWindSwapTimers(): void {
    for (const timer of this.windSwapTimers) window.clearTimeout(timer);
    this.windSwapTimers = [];
  }

  hideWindSwapConfirm(reason = 'external'): void {
    this.clearWindSwapTimers();
    const wasOpen = !this.windSwapOverlay.classList.contains('hidden');
    const revealOpen = this.windRevealPopupOpen;
    if (wasOpen) {
      this.windSwapOverlay.classList.add('hidden');
      this.windSwapOverlay.innerHTML = '';
    }
    if (wasOpen || revealOpen) {
      debugLog('ui.windSwap.hide', {
        reason,
        wasOpen,
        revealOpen,
        hasRevealCallback: Boolean(this.windRevealClosedCallback),
      });
    }
    this.windRevealPopupOpen = false;
    this.fireWindRevealClosed();
  }

  private fireWindRevealClosed(): void {
    const callback = this.windRevealClosedCallback;
    this.windRevealClosedCallback = null;
    this.windRevealPopupOpen = false;
    if (!callback) return;
    debugLog('ui.windReveal.fireClosed');
    callback();
  }

  /** 结算弹窗关闭后，在牌桌下方显示「开始 / 准备」按钮（联机与本地共用） */
  showTableNextAction(label: string, disabled = false, options?: { showRemaining?: boolean }): void {
    this.tableNextBtn.textContent = label;
    this.tableNextBtn.disabled = disabled;
    // 本局中止等没有终局剩余牌数据的场景不展示「查看剩余牌」，避免弹出上一局/空数据
    this.tableRemainingBtn.classList.toggle('hidden', options?.showRemaining === false);
    this.tableNextBar.classList.remove('hidden');
  }

  hideTableNextAction(): void {
    this.tableNextBar.classList.add('hidden');
  }

  /** 剩余牌弹窗：按牌墙原始顺序展示全部未翻开的剩余牌（带序号与剩余数量） */
  openRemainingModal(): void {
    debugLog('ui.remaining.open', {
      tiles: this.remainingTiles.length,
      lastRoundId: this.lastSnapshot?.roundId ?? null,
    });
    this.renderRemainingModal();
    this.remainingModal.classList.remove('hidden');
    this.fitModalCard(this.remainingModal.querySelector<HTMLElement>('.remaining-card'));
  }

  hideRemainingModal(): void {
    const wasOpen = !this.remainingModal.classList.contains('hidden');
    this.remainingModal.classList.add('hidden');
    if (wasOpen) debugLog('ui.remaining.close');
  }

  isRemainingModalOpen(): boolean {
    return !this.remainingModal.classList.contains('hidden');
  }

  /** 分享当前页面：复制链接到剪贴板并弹出当前页面二维码 */
  private shareCurrentPage(): void {
    void this.openShareModal();
  }

  private async openShareModal(): Promise<void> {
    let url: string;
    try {
      url = await resolveShareUrl(window.location.href);
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : '无法获取分享地址，请检查网络连接', ToastTone.Error);
      return;
    }
    this.shareUrl = url;
    this.shareSub.textContent = '正在复制链接…';
    this.renderShareQr(url);
    this.shareModal.classList.remove('hidden');
    this.fitModalCard(this.shareModal.querySelector<HTMLElement>('.share-card'));
    void this.copyUrl(url);
  }

  hideShareModal(): void {
    this.shareModal.classList.add('hidden');
  }

  /** 复制分享链接到剪贴板（非安全上下文自动降级 execCommand），结果写入弹窗副标题 */
  private async copyUrl(url: string): Promise<boolean> {
    const copied = await this.copyText(url);
    this.shareSub.textContent = copied
      ? '链接已复制到剪贴板，扫码即可打开当前页面'
      : '请使用手机扫描二维码，或点击下方「复制链接」';
    this.showToast(
      copied ? '链接已复制到剪贴板' : '复制失败，请手动复制链接',
      copied ? ToastTone.Info : ToastTone.Error,
    );
    return copied;
  }

  /** 牌桌菜单 / 大厅状态胶囊 / 更新弹窗：复制完整调试日志（Web + 原生 APP + 更新状态） */
  private async copyDebugLogs(): Promise<boolean> {
    debugLog('logs.copy.click', { route: this.currentRoute ?? null });
    const logs = getDebugLogs();
    const nativeLogs = getNativeLogsText().split('\n').filter((line) => line.trim()).length;
    const text = getDebugLogsText();
    const copied = await this.copyText(text);
    debugLog('logs.copy.result', { copied, count: logs.length, nativeCount: nativeLogs, chars: text.length });
    const detail =
      nativeLogs > 0
        ? `Web ${logs.length} 条 · APP ${nativeLogs} 条`
        : `${logs.length} 条`;
    this.showToast(
      copied ? `调试日志已复制（${detail}），可发送给开发者排查` : '复制日志失败，请重试',
      copied ? ToastTone.Info : ToastTone.Error,
    );
    return copied;
  }

  private openLogsModal(): void {
    debugLog('logs.modal.open', { route: this.currentRoute ?? null });
    const count = getDebugLogs().length;
    const nativeCount = getNativeLogsText().split('\n').filter((line) => line.trim()).length;
    this.logsSub.textContent =
      nativeCount > 0
        ? `共 ${count} 条（Web）+ ${nativeCount} 条（APP）· 可复制、下载或发送给开发者排查`
        : `共 ${count} 条 · 可复制、下载或发送给开发者排查`;
    this.logsModal.classList.remove('hidden');
    this.fitModalCard(this.logsModal.querySelector<HTMLElement>('.logs-card'));
  }

  private hideLogsModal(): void {
    this.logsModal.classList.add('hidden');
  }

  /** 下载日志文件：APP 内通过原生桥保存到系统下载目录，浏览器使用 Blob 下载 */
  private downloadDebugLogs(): void {
    debugLog('logs.download.click', { route: this.currentRoute ?? null });
    const logs = getDebugLogs();
    const text = getDebugLogsText();
    const stamp = new Date()
      .toISOString()
      .replace(/[-:T]/g, '')
      .slice(0, 14);
    const filename = `mahjong-log-${stamp}.txt`;
    const nativeResult = saveNativeLogFile(text, filename);
    if (nativeResult) {
      if (nativeResult.ok) {
        const location = nativeResult.location || filename;
        debugLog('logs.download.result', {
          ok: true,
          native: true,
          count: logs.length,
          chars: text.length,
          filename,
          location,
        });
        this.logsSub.textContent = `日志已保存到：${location}`;
        this.showToast(`日志已保存到 ${location}`, ToastTone.Info);
      } else {
        const message = nativeResult.error || '保存失败';
        debugLog('logs.download.result', { ok: false, native: true, error: message });
        this.logsSub.textContent = `保存失败：${message}`;
        this.showToast(`保存日志失败：${message}`, ToastTone.Error);
      }
      return;
    }
    try {
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.style.display = 'none';
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      debugLog('logs.download.result', { ok: true, count: logs.length, chars: text.length, filename });
      this.logsSub.textContent = `已开始下载 ${filename}`;
      this.showToast(`日志已开始下载（${logs.length} 条）`, ToastTone.Info);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      debugLog('logs.download.result', { ok: false, error: message });
      this.logsSub.textContent = `下载失败：${message}`;
      this.showToast('下载日志失败，可改用复制或发送', ToastTone.Error);
    }
  }

  /** 发送日志到服务端 /api/client-logs，服务端可通过 /api/client-logs 查看 */
  private async sendDebugLogs(): Promise<void> {
    debugLog('logs.send.click', { route: this.currentRoute ?? null });
    const logs = getDebugLogs();
    const text = getDebugLogsText();
    const origin = resolveServerHttpOrigin();
    const snapshot = this.lastSnapshot;
    const meta = {
      route: this.currentRoute ?? null,
      roomId: snapshot?.roomId ?? null,
      viewerId: snapshot?.viewerId ?? null,
      href: window.location.href,
      sentAt: new Date().toISOString(),
    };
    this.logsSendBtn.disabled = true;
    this.logsSub.textContent = '正在发送日志…';
    try {
      const res = await fetch(`${origin}/api/client-logs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ logs: text, meta }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json().catch(() => null)) as { id?: string } | null;
      debugLog('logs.send.result', {
        ok: true,
        count: logs.length,
        chars: text.length,
        id: data?.id ?? null,
      });
      this.logsSub.textContent = data?.id ? `已发送到服务器 · 编号 ${data.id}` : '已发送到服务器';
      this.showToast('日志已发送到服务器', ToastTone.Info);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      debugLog('logs.send.result', {
        ok: false,
        count: logs.length,
        chars: text.length,
        error: message,
        origin,
      });
      this.logsSub.textContent = `发送失败：${message}，可改用复制或下载`;
      this.showToast('发送日志失败，可改用复制或下载', ToastTone.Error);
    } finally {
      this.logsSendBtn.disabled = false;
    }
  }

  private async copyText(text: string): Promise<boolean> {
    const nativeCopied = copyNativeClipboard(text);
    if (nativeCopied !== null) {
      debugLog('copy.native', { ok: nativeCopied, chars: text.length });
      return nativeCopied;
    }
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (err) {
        debugLog('copy.clipboard.failed', {
          err: err instanceof Error ? err.message : String(err),
          secure: window.isSecureContext,
        });
        // 降级到 execCommand
      }
    }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      document.body.append(area);
      area.focus();
      area.select();
      area.setSelectionRange(0, text.length);
      const copied = document.execCommand('copy');
      area.remove();
      if (!copied) debugLog('copy.execCommand.failed', { length: text.length });
      return copied;
    } catch (err) {
      debugLog('copy.execCommand.error', {
        err: err instanceof Error ? err.message : String(err),
        length: text.length,
      });
      return false;
    }
  }

  /** 生成分享链接的二维码 */
  private renderShareQr(url: string): void {
    this.shareLink.textContent = url;
    try {
      const qr = qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      this.shareQrImg.src = qr.createDataURL(8, 2);
    } catch {
      this.shareQrImg.removeAttribute('src');
    }
  }

  private renderRemainingModal(): void {
    const total = this.remainingTiles.length;
    this.remainingSub.textContent = `牌墙剩余 ${total} 张 · 按原始顺序展示全部未翻开的牌`;
    this.remainingGrid.innerHTML = '';
    this.remainingGrid.classList.toggle('hidden', total === 0);
    this.remainingEmpty.classList.toggle('hidden', total > 0);
    if (total === 0) return;
    const cols = Math.min(total, 20, Math.max(1, Math.ceil(Math.sqrt(total * 4.2))));
    this.remainingGrid.style.setProperty('--cols', String(cols));
    this.remainingTiles.forEach((tile) => {
      const cell = el('div', 'remaining-tile');
      const img = new Image();
      img.src = tile.src;
      img.alt = tile.alt;
      img.className = 'remaining-tile-img';
      img.draggable = false;
      cell.append(img);
      cell.title = tile.alt;
      this.remainingGrid.append(cell);
    });
  }
}
