import {
  analyzeMcrHand,
  analyzeMcrHandProgress,
  type McrPhysicalTile,
  type McrStructureTile,
} from 'miaoda-game-mcr-mahjong-analysis-core';
import type { McrClaimOption } from 'miaoda-game-mcr-mahjong-rules';
import {
  DEFAULT_FELT_THEME,
  DEFAULT_SERVER_PORT,
  HUMAN_ID as FALLBACK_PLAYER_ID,
  WIND_CHARS,
  parseFeltThemeInput,
} from '../config';
import { AudioManager } from '../audio/AudioManager';
import { VoicePlayer } from '../audio/VoicePlayer';
import { debugLog } from '../debug/debugLog';
import { DataPort } from '../net/DataPort';
import { LocalGateway, makeClientAction } from '../net/LocalGateway';
import { RemoteGateway } from '../net/RemoteGateway';
import { isNativeHostApp } from '../net/nativeHost';
import { WebSocketTransport } from '../net/Transport';
import { parseRoute, routeHash, AppRoute } from '../router';
import {
  ActionSource,
  ActionSprite,
  ActionTone,
  AnalysisRejectReason,
  AppMode,
  AudioCue,
  BotLevel,
  ClaimKind,
  ClaimWindowKind,
  ClientActionType,
  ConnectionStatus,
  ErrorCode,
  FeltTheme,
  HandOutcome,
  MeldKind,
  PlayerGender,
  PlayerPresence,
  ProgressAction,
  RoomStatus,
  RoundPhase,
  RuleEventType,
  SystemSound,
  ToastTone,
  VoiceAction,
  VoiceDialect,
  VoiceLine,
  WinEventSource,
  WinMethod,
  Wind,
  isBotLevel,
  isVoiceDialect,
  isWind,
} from '../net/enums';
import {
  PROTOCOL_VERSION,
  RULES_VERSION,
  type ClientAction,
  type ConnectionState,
  type GameGateway,
  type GameSnapshot,
  type LobbyState,
  type RemoteErrorPayload,
  type RuleEvent,
} from '../net/protocol';
import { decideBotClaim, decideBotTurn, describeDecision } from '../rules/bot';
import { describeClaimOption, faceLabel, isFlowerFace, normalizeFanName, parseTileId, sortTiles } from '../rules/faces';
import { applyFanGate } from '../rules/ruleGate';
import {
  aggregateWinDeltas,
  allWinResults,
  isTingPhaseAllowed,
  TING_BONUS_FAN,
  toDeclaredMelds,
} from '../rules/ting';
import { GameScene } from '../scene/GameScene';
import { MockScenarioId, buildMockScenario, findMockScenario } from '../debug/mockScenarios';
import {
  appendMatchHistory,
  loadMatchHistory,
  type MatchHistoryFan,
  type MatchHistoryHandGroup,
  type MatchHistoryPlayer,
  type MatchHistoryRecord,
} from './matchHistory';
import {
  Hud,
  type ActionButton,
  type HudUpdate,
  type ResultHandGroup,
  type RoomFormSettings,
  type SeatTingMark,
  type TingDiscardHintView,
  type TingHintView,
  type WindSwapEntry,
} from '../ui/Hud';

type HumanActionInput = Omit<ClientAction, 'clientActionId' | 'roundId' | 'baseEventSeq'>;

interface RoomSettingsState {
  requireEightFan: boolean;
  roundWind: Wind;
  botLevel: BotLevel;
  feltTheme: FeltTheme;
  /** 是否开启音效，默认关闭 */
  soundEnabled: boolean;
  /** 本机语音语种，默认普通话 */
  voiceDialect: VoiceDialect;
}

const SETTINGS_STORAGE_KEY = 'mahjong3d.roomSettings.v1';
const PLAYER_NAME_STORAGE_KEY = 'mahjong3d.playerName.confirmed.v1';
const PLAYER_GENDER_STORAGE_KEY = 'mahjong3d.playerGender.v1';
const LEGACY_PLAYER_NAME_STORAGE_KEYS = ['mahjong3d.playerName.v1', 'mahjong3d.playerName.v2'];

const REMOTE_ERROR_TEXT: Partial<Record<ErrorCode, string>> = {
  [ErrorCode.RoomFull]: '房间已满',
  [ErrorCode.RoomNotFound]: '房间不存在或已销毁',
  [ErrorCode.RoomInProgress]: '房间正在对局中，暂时无法加入',
  [ErrorCode.AlreadyInRoom]: '你已在房间中，请先离开当前房间',
  [ErrorCode.NotHost]: '只有房主可以开始对局',
  [ErrorCode.PlayersNotReady]: '还有玩家未准备',
  [ErrorCode.InvalidCredentials]: '身份凭证已失效，请重新加入房间',
  [ErrorCode.VersionMismatch]: '客户端与服务端版本不一致',
  [ErrorCode.BadMessage]: '请求格式不正确',
  [ErrorCode.InternalError]: '服务端内部错误',
  [ErrorCode.Disconnected]: '尚未连接到服务端，请稍后再试',
};

function resolveServerUrl(): string {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get('server');
  if (fromQuery) return fromQuery;
  // 原生 App 壳内置本机服务端：页面来自本地资源（https://localhost），固定连回环地址
  if (isNativeHostApp()) return `ws://127.0.0.1:${DEFAULT_SERVER_PORT}`;
  if (window.location.protocol === 'https:') return `wss://${window.location.host}`;
  const host = window.location.hostname || '127.0.0.1';
  return `ws://${host}:${DEFAULT_SERVER_PORT}`;
}

function loadPlayerName(): string {
  try {
    const saved = window.localStorage.getItem(PLAYER_NAME_STORAGE_KEY);
    if (saved && saved.trim()) return saved.trim();
  } catch {
    // ignore storage errors
  }
  return '';
}

function savePlayerName(name: string): void {
  try {
    const trimmed = name.trim();
    if (trimmed) {
      window.localStorage.setItem(PLAYER_NAME_STORAGE_KEY, trimmed);
      for (const key of LEGACY_PLAYER_NAME_STORAGE_KEYS) window.localStorage.removeItem(key);
    } else {
      window.localStorage.removeItem(PLAYER_NAME_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

/** 性别决定语音音色，未选择时返回 null（不预设默认值） */
function loadPlayerGender(): PlayerGender | null {
  try {
    const saved = window.localStorage.getItem(PLAYER_GENDER_STORAGE_KEY);
    if (saved === PlayerGender.Female) return PlayerGender.Female;
    if (saved === PlayerGender.Male) return PlayerGender.Male;
  } catch {
    // ignore storage errors
  }
  return null;
}

function savePlayerGender(gender: PlayerGender): void {
  try {
    window.localStorage.setItem(PLAYER_GENDER_STORAGE_KEY, gender);
  } catch {
    // ignore storage errors
  }
}

interface PlannedStep {
  input: HumanActionInput;
  delayMs: number;
  source: ActionSource;
}

const ROLE_BY_REL = ['你', '下家', '对家', '上家'];

/** 轮到自己出牌后：闹钟提醒 / 催促台词的等待时长 */
const TURN_ALERT_MS = 8000;
const TURN_HURRY_MS = 16000;
/** 自己和牌达到该番数时播放「夸赞」台词 */
const PRAISE_FAN = 16;
/** 结算弹窗达到该番数时播放「成就」音效 */
const ACHIEVEMENT_FAN = 24;
/** 无性别信息时按座位交替的男女声（0 下家 / 1 对家 / 2 上家） */
const SEAT_GENDERS: readonly PlayerGender[] = [PlayerGender.Male, PlayerGender.Female];

function roleLabel(snapshot: GameSnapshot, playerId: string): string {
  const view = snapshot.view;
  const order = view.playerOrder;
  const vi = order.indexOf(view.viewerId);
  const pi = order.indexOf(playerId);
  const rel = (pi - vi + 4) % 4;
  const playerName = snapshot.scoreboard?.names[playerId]?.trim();
  if (playerId === view.viewerId) return playerName ? `${playerName}（你）` : '你';
  const role = ROLE_BY_REL[rel] ?? `玩家${rel}`;
  return playerName && playerName !== role ? `${playerName}（${role}）` : role;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export class MahjongSession {
  readonly mode: AppMode;
  readonly gateway: GameGateway;
  readonly scene: GameScene;
  readonly audio: AudioManager;
  readonly hud: Hud;
  readonly port: DataPort;

  private readonly localGateway: LocalGateway | null = null;
  private readonly remoteGateway: RemoteGateway | null = null;
  private snapshot: GameSnapshot | null = null;
  private selectedTileId: string | null = null;
  /** 联机对局中有人离开导致本局中止：保留牌桌画面供查看，不自动切回房间 */
  private roundAborted = false;
  private pending = false;
  private pumping = false;
  private pumpAgain = false;
  private roundToken = 0;
  /** 已从事件/动作回执观察到的最新事件序号，快照追平前不允许继续排自动动作 */
  private requiredSnapshotEventSeq = 0;
  private resultTimer: number | null = null;
  private resultRoundId: string | null = null;
  /** 联机结算弹窗已点「确认」的牌局：确认后留在牌桌显示准备/开始按钮 */
  private tableResultConfirmedRoundId: string | null = null;
  private lastSnapshotRoundId: string | null = null;
  /** 联机首次随机定风弹窗展示中的牌局：弹窗关闭前不自动提交机械动作，并回执服务端放行机器人 */
  private windRevealRoundId: string | null = null;
  /** 牌桌准备/开始按钮上次记录的显示决策，避免重复刷日志 */
  private lastTableNextLogKey = '';
  /** 「听」按钮显示状态上次记录，仅在变化时写日志，避免刷屏 */
  private lastTingDeclareLogKey = '';
  private lobbyState: LobbyState | null = null;
  private currentRoute: AppRoute = AppRoute.Lobby;
  private playerName = loadPlayerName();
  private playerGender: PlayerGender | null = loadPlayerGender();
  private muted = true;
  private disposed = false;
  private tingCacheKey = '';
  private tingCache: TingHintView[] = [];
  private discardTingCacheKey = '';
  private discardTingTileIds = new Set<string>();
  private discardTingWaitsByFace = new Map<string, Array<{ face: string; remaining: number }>>();
  private discardTingHintsByTileId = new Map<string, TingHintView[]>();
  private tingSubmitPending = false;
  private seenTingPlayers = new Set<string>();
  /** 已播放过和牌庆功音乐的牌局，避免一炮多响重复播放 */
  private winJingleRoundId: string | null = null;
  private chiMenuOpen = false;
  private chiClaimKey = '';
  private botsPaused = false;
  private readonly voice: VoicePlayer;
  private turnWatchKey = '';
  private turnWatchTimers: number[] = [];
  /** 快捷测试：依次宣言听牌的定时器，切换局面/开新局/销毁时清理 */
  private mockTingTimers: number[] = [];
  private settings: RoomSettingsState = this.loadSettings();
  /** 当前所在房间下发的默认表现配置（音效/桌布） */
  private roomDefaults: { soundEnabled: boolean; feltTheme: FeltTheme } | null = null;
  private roomDefaultsRoomId: string | null = null;
  /** 进入房间后玩家个人的本地覆盖（不写回房间、不影响他人）；离开房间时清空 */
  private soundOverride: boolean | null = null;
  private feltOverride: FeltTheme | null = null;
  /** 每一局首次见到快照时的本地时间，用于个人中心「对局记录」展示开局时间 */
  private roundStartedAt = new Map<string, number>();
  /** 已经写入个人中心历史的本局 roundId，避免终局后重复写入 */
  private recordedHistoryRoundIds = new Set<string>();
  /** 已宣言听牌后保留的听牌提示：对局结束前灯泡与提示始终可见 */
  private declaredTingHints: TingHintView[] = [];

  constructor(scene: GameScene, audio: AudioManager, hudRoot: HTMLElement) {
    this.scene = scene;
    this.audio = audio;
    this.voice = new VoicePlayer(audio);
    this.voice.setDialect(this.settings.voiceDialect);
    this.port = new DataPort();
    const params = new URLSearchParams(window.location.search);
    this.mode = params.get('mode') === AppMode.Local ? AppMode.Local : AppMode.Remote;

    if (this.mode === AppMode.Local) {
      const local = new LocalGateway({
        seed: Math.floor(Math.random() * 0x7fffffff),
        roundWind: this.settings.roundWind,
        requireEightFan: this.settings.requireEightFan,
        feltTheme: this.settings.feltTheme,
      });
      this.localGateway = local;
      this.gateway = local;
    } else {
      const remote = new RemoteGateway(new WebSocketTransport(), resolveServerUrl(), {
        onRoomList: (rooms) => this.hud.setLobbyRooms(rooms),
        onRoomState: (state) => this.onRemoteRoomState(state),
        onJoined: () => this.onRemoteJoined(),
        onRoomLeft: () => this.onRemoteRoomLeft(),
        onServerError: (error) => this.onRemoteError(error),
        onSessionReplaced: () =>
          this.hud.showToast('该用户已在其他标签页或设备进入，当前页面已断开', ToastTone.Error),
      });
      this.remoteGateway = remote;
      this.gateway = remote;
    }

    this.hud = new Hud(hudRoot, {
      onConfirmResult: () => this.confirmResult(),
      onStartNextRound: () => this.handleTableNextAction(),
      onCreateRoom: () => this.onClickCreateRoom(),
      onStartRoom: (settings) => this.handleStartRoom(settings),
      onCancelRoomSettings: () => this.handleRoomSettingsCancelled(),
      onLoadMock: (id) => this.loadMock(id),
      onResumeBots: () => this.setBotsPaused(false),
      onToggleMute: () => this.toggleMute(),
      onOpenPersonalSettings: () => this.openPersonalSettings(),
      onPersonalSoundChange: (enabled) => this.setPersonalSound(enabled),
      onPersonalFeltThemeChange: (theme) => this.setPersonalFeltTheme(theme),
      onClearPort: () => this.clearPort(),
      onOpenLobby: () => this.openLobby(),
      onCloseLobby: () => this.closeLobby(),
      onRefreshRooms: () => this.remoteGateway?.listRooms(),
      onJoinRoom: (roomId) => this.joinRoom(roomId),
      onReadyRoom: () => this.remoteGateway?.setReady(true),
      onStartGame: () => this.remoteGateway?.startGame(),
      onLeaveRoom: () => this.requestLeaveRoom(),
      onPlayerNameChange: (name) => this.onPlayerNameChange(name),
      onPlayerGenderChange: (gender) => this.onPlayerGenderChange(gender),
      onVoiceDialectChange: (dialect) => this.setVoiceDialect(dialect),
      onCameraElevationChange: (deg) => this.scene.setCameraElevationDeg(deg),
      getCameraElevationDeg: () => this.scene.getCameraElevationDeg(),
      onHandTiltChange: (deg) => this.scene.setHandTiltDeg(deg),
      getHandTiltDeg: () => this.scene.getHandTiltDeg(),
      onRiverSizeChange: (percent) => this.scene.setRiverSizePercent(percent),
      getRiverSizePercent: () => this.scene.getRiverSizePercent(),
      onRevealSizeChange: (percent) => this.scene.setRevealSizePercent(percent),
      getRevealSizePercent: () => this.scene.getRevealSizePercent(),
      onCenterPlateSizeChange: (percent) => this.scene.setCenterPlateSizePercent(percent),
      getCenterPlateSizePercent: () => this.scene.getCenterPlateSizePercent(),
      onTingMarkerPlacementChange: (placement) => this.scene.setTingMarkerPlacement(placement),
      getTingMarkerPlacement: () => this.scene.getTingMarkerPlacement(),
      onUiSound: (sound) => this.voice.playSystem(sound),
      onOpenPersonalCenter: () => this.openPersonalCenter(),
      getTileThumbnail: (face) => this.scene.getFaceThumbnail(face),
    });
    this.hud.configureRoomModal(this.mode);
    this.hud.setPlayerName(this.playerName);
    this.hud.setPlayerGender(this.playerGender);
    this.hud.setVoiceDialect(this.settings.voiceDialect);
    this.applySoundEnabled(this.settings.soundEnabled);
    this.applyEffectiveFeltTheme();

    this.scene.setCallbacks({
      onTileTap: (tileId) => this.handleTileTap(tileId),
      onTableTap: () => this.handleTableTap(),
      onDiscardDrop: (tileId) => this.handleDiscardDrop(tileId),
    });

    this.gateway.onSnapshot((snap) => this.onSnapshot(snap));
    this.gateway.onEvent((event) => this.onRuleEvent(event));
    this.gateway.onConnection((state) => this.onConnectionState(state));
    window.addEventListener('resize', this.handleViewportResize);
    window.addEventListener('orientationchange', this.handleViewportResize);
    window.addEventListener('popstate', this.handleRouteEvent);
    window.addEventListener('hashchange', this.handleRouteEvent);
    document.addEventListener('visibilitychange', this.handlePageVisibilityChange);
    window.addEventListener('online', this.handleNetworkOnline);
  }

  /** 息屏/切后台恢复或网络恢复：立即重连，避免等待退避定时器期间超过断线宽限 */
  private hiddenAt: number | null = null;
  private handlePageVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') {
      this.hiddenAt = Date.now();
      debugLog('page.hidden', {
        roomId: this.remoteGateway?.roomId ?? null,
        playerId: this.remoteGateway?.playerId ?? null,
        route: this.currentRoute,
      });
      return;
    }
    const hiddenMs = this.hiddenAt === null ? 0 : Date.now() - this.hiddenAt;
    this.hiddenAt = null;
    debugLog('page.visible', {
      hiddenMs,
      roomId: this.remoteGateway?.roomId ?? null,
      playerId: this.remoteGateway?.playerId ?? null,
      route: this.currentRoute,
    });
    this.remoteGateway?.reconnectNow(hiddenMs >= 15_000);
  };

  private handleNetworkOnline = (): void => {
    debugLog('page.online', {
      roomId: this.remoteGateway?.roomId ?? null,
      playerId: this.remoteGateway?.playerId ?? null,
    });
    this.remoteGateway?.reconnectNow();
  };

  private handleRouteEvent = (): void => {
    const target = parseRoute();
    debugLog('route.event', {
      target,
      hash: window.location.hash,
      currentRoute: this.currentRoute,
      roomId: this.remoteGateway?.roomId ?? null,
    });
    if (
      this.mode === AppMode.Remote &&
      this.remoteGateway?.roomId &&
      this.currentRoute === AppRoute.Game &&
      target === AppRoute.Lobby
    ) {
      // 浏览器返回键：对局中退回大厅视为“离开对局”，先恢复地址再做二次确认
      if (window.location.hash !== routeHash(AppRoute.Game)) {
        window.history.pushState(null, '', routeHash(AppRoute.Game));
      }
      this.requestLeaveRoom();
      return;
    }
    this.applyRoute(target);
  };

  private goRoute(route: AppRoute, replace = false): void {
    const target = routeHash(route);
    debugLog('route.go', {
      from: this.currentRoute,
      to: route,
      replace,
      hash: window.location.hash,
      hasSnapshot: Boolean(this.snapshot),
      roomId: this.remoteGateway?.roomId ?? null,
    });
    if (window.location.hash !== target) {
      if (replace) window.history.replaceState(null, '', target);
      else window.history.pushState(null, '', target);
    }
    this.applyRoute(route);
  }

  private applyRoute(route: AppRoute): void {
    if (this.mode === AppMode.Local) {
      this.currentRoute = AppRoute.Game;
      this.hud.setRoute(AppRoute.Game);
      this.hud.setLeaveMatchVisible(false);
      return;
    }
    if (route === AppRoute.Game && !this.snapshot) {
      this.currentRoute = AppRoute.Lobby;
      this.goRoute(AppRoute.Lobby, true);
      return;
    }
    this.currentRoute = route;
    this.hud.setRoute(route);
    this.hud.setLeaveMatchVisible(route === AppRoute.Game && Boolean(this.remoteGateway?.roomId));
    if (route === AppRoute.Game) {
      this.hud.hideLobby();
      this.syncTableNextAction();
      return;
    }
    this.hud.hideTableNextAction();
    const inRoom = Boolean(this.remoteGateway?.roomId);
    // 房间只在开局前的等待阶段展示；开局后房间只能退出不能进入，大厅只显示房间列表
    if (this.lobbyState && inRoom && this.lobbyState.status === RoomStatus.Waiting) {
      this.hud.showLobbyRoom(this.lobbyState, this.remoteGateway!.playerId);
      return;
    }
    this.hud.openLobby();
    this.hud.setLobbyCloseVisible(inRoom && Boolean(this.snapshot));
    this.hud.setLobbyLeaveVisible(inRoom && !this.snapshot);
    this.remoteGateway?.listRooms();
  }

  private closeLobby(): void {
    if (this.mode === AppMode.Remote && this.snapshot) this.goRoute(AppRoute.Game);
  }

  /** 离开房间/对局统一入口：先二次确认，再真正发送离开请求。 */
  private requestLeaveRoom(): void {
    debugLog('leave.request', {
      mode: this.mode,
      roomId: this.remoteGateway?.roomId ?? null,
      status: this.lobbyState?.status ?? null,
      route: this.currentRoute,
      roundId: this.snapshot?.roundId ?? null,
    });
    if (this.mode === AppMode.Local) {
      this.hud.hideResult();
      this.hud.hideTableNextAction();
      this.openRoomSettings();
      return;
    }
    const gateway = this.remoteGateway;
    if (!gateway || !gateway.roomId) return;
    const status = this.lobbyState?.status;
    // 房间一旦开局即视为对局进行中（含结算等待准备、换风调座），离开直接回大厅房间列表
    const inProgress = status ? status !== RoomStatus.Waiting : this.currentRoute === AppRoute.Game;
    this.hud.showConfirm({
      title: inProgress ? '离开对局？' : '离开房间？',
      message: inProgress
        ? '确认离开当前对局吗？离开后将退出房间并返回大厅；如果房间内没有其他真人，房间会被销毁。'
        : '确认离开当前房间吗？如果房间内没有其他玩家，房间会被销毁。',
      confirmLabel: inProgress ? '确认离开对局' : '确认离开',
      cancelLabel: '取消',
      danger: true,
      onConfirm: () => this.leaveRemoteRoom(),
    });
  }

  private leaveRemoteRoom(): void {
    this.remoteGateway?.leaveRoom();
  }

  private handleRoomSettingsCancelled(): void {
    if (this.mode === AppMode.Remote && this.currentRoute === AppRoute.Lobby) {
      this.applyRoute(AppRoute.Lobby);
    }
  }

  private selfId(): string {
    return this.snapshot?.viewerId ?? FALLBACK_PLAYER_ID;
  }

  private onPlayerNameChange(name: string): void {
    this.playerName = name;
    savePlayerName(name);
  }

  private onPlayerGenderChange(gender: PlayerGender): void {
    this.playerGender = gender;
    savePlayerGender(gender);
  }

  /** 修改本机语音语种：实时生效并写入本地偏好（不随房间同步给其他玩家） */
  private setVoiceDialect(dialect: VoiceDialect): void {
    this.settings.voiceDialect = dialect;
    this.saveSettings();
    this.voice.setDialect(dialect);
    this.hud.setVoiceDialect(dialect);
  }

  /** 校验大厅里填写的昵称/性别，缺失时只弹 toast；通过后写入缓存供建房/加入使用 */
  private requirePlayerProfile(): { name: string; gender: PlayerGender } | null {
    const name = (this.hud.getPlayerName() || this.playerName).trim().slice(0, 24);
    if (!name) {
      this.hud.showToast('请输入昵称后再继续', ToastTone.Error);
      return null;
    }
    if (!this.playerGender) {
      this.hud.showToast('请先选择性别后再继续', ToastTone.Error);
      return null;
    }
    this.playerName = name;
    savePlayerName(name);
    return { name, gender: this.playerGender };
  }

  private onClickCreateRoom(): void {
    if (this.mode === AppMode.Remote && this.remoteGateway?.roomId) {
      this.hud.showToast('你已在房间中，请先离开当前房间', ToastTone.Error);
      return;
    }
    if (this.mode === AppMode.Remote) {
      if (!this.requirePlayerProfile()) return;
      this.hud.hideLobby();
      this.openRoomSettings();
      return;
    }
    this.openRoomSettings();
  }

  private openLobby(): void {
    if (this.mode === AppMode.Local) {
      this.hud.showToast('当前为单机模式，添加 ?mode=local 可切换', ToastTone.Info);
      return;
    }
    this.goRoute(AppRoute.Lobby);
    this.remoteGateway?.listRooms();
  }

  private joinRoom(roomId: string): void {
    const gateway = this.remoteGateway;
    if (this.mode !== AppMode.Remote || !gateway) return;
    if (gateway.roomId) {
      this.hud.showToast('你已在房间中，请先离开当前房间', ToastTone.Error);
      return;
    }
    const profile = this.requirePlayerProfile();
    if (!profile) return;
    gateway.joinRoom(roomId, profile.name, profile.gender);
  }

  private onRemoteRoomState(state: LobbyState | null): void {
    const prevPlayers = this.lobbyState?.players ?? null;
    this.lobbyState = state;
    if (!state || this.mode !== AppMode.Remote) return;
    debugLog('session.roomState', {
      status: state.status,
      host: state.hostPlayerId,
      selfId: this.remoteGateway?.playerId ?? null,
      handNumber: state.handNumber ?? null,
      matchEnded: Boolean(state.matchEnded),
      players: state.players.map((p) => ({ id: p.id, ready: p.ready, connected: p.connected })),
      route: this.currentRoute,
      snapshotRoundId: this.snapshot?.roundId ?? null,
      snapshotPhase: this.snapshot?.view.phase ?? null,
      windRevealRoundId: this.windRevealRoundId,
    });
    this.applyRemoteRoomDefaults(state);
    if (this.snapshot) this.hud.setPlayerPresence(this.buildPlayerPresence());
    const selfId = this.remoteGateway?.playerId ?? null;
    // 上一份房间状态里有、现在没有的玩家，即刚刚离开房间
    const leftNames = prevPlayers
      ? prevPlayers
          .filter((player) => player.id !== selfId && !state.players.some((item) => item.id === player.id))
          .map((player) => player.name)
      : [];
    if (state.status === RoomStatus.WindSwap) {
      // 换风调座属于对局进行中：留在牌桌弹窗确认，不再回到等待房间
      debugLog('session.roomState.windSwap', {
        confirmed: state.windSwap?.confirmedIds ?? [],
        required: state.windSwap?.requiredIds ?? [],
        hasSnapshot: Boolean(this.snapshot),
      });
      this.hud.hideTableNextAction();
      this.hud.hideRemainingModal();
      if (this.snapshot) {
        if (this.currentRoute !== AppRoute.Game) this.goRoute(AppRoute.Game);
        else this.hud.hideLobby();
        this.showRemoteWindSwapConfirm(state, selfId);
      }
      this.notifyPlayersLeft(leftNames);
      return;
    }
    // 首次随机定风揭晓弹窗在牌局进行中自行收起，不随房间状态刷新提前关闭
    if (state.status !== RoomStatus.Playing || this.windRevealRoundId === null) {
      this.hud.hideWindSwapConfirm(`room-state:${state.status}`);
    } else {
      debugLog('session.roomState.windRevealHold', {
        status: state.status,
        roundId: this.windRevealRoundId,
      });
    }
    if (state.status === RoomStatus.Waiting) {
      // 仅开局前的等待房间：进入/创建房间后展示等待房间页面
      this.notifyPlayersLeft(leftNames);
      this.goRoute(AppRoute.Lobby);
    } else if (state.status === RoomStatus.Playing) {
      if (this.currentRoute === AppRoute.Game) this.hud.hideLobby();
      this.notifyPlayersLeft(leftNames);
    } else if (state.status === RoomStatus.Finished) {
      const snap = this.snapshot;
      const roundDone =
        !snap ||
        this.roundAborted ||
        Boolean(snap.view.winResult || snap.view.drawResult) ||
        snap.view.phase === RoundPhase.Finished;
      debugLog('session.roomState.finished', {
        roundDone,
        roundAborted: this.roundAborted,
        leftNames,
        snapshotRoundId: snap?.roundId ?? null,
        snapshotPhase: snap?.view.phase ?? null,
        hasWinResult: Boolean(snap?.view.winResult),
        hasDrawResult: Boolean(snap?.view.drawResult),
      });
      if (!roundDone) {
        // 对局中有人离开：服务端中止本局，牌桌保留供剩余玩家查看并可在牌桌上重新准备
        this.markRoundAborted(leftNames);
      } else {
        this.notifyPlayersLeft(leftNames);
      }
    }
    if (this.currentRoute === AppRoute.Lobby && state.status !== RoomStatus.Waiting) {
      const inRoom = Boolean(this.remoteGateway?.roomId);
      this.hud.setLobbyCloseVisible(inRoom && Boolean(this.snapshot));
      this.hud.setLobbyLeaveVisible(inRoom && !this.snapshot);
    }
    this.syncTableNextAction();
  }

  /** 有玩家离开房间时弹出醒目提示：xxx离开了 */
  private notifyPlayersLeft(names: readonly string[]): void {
    if (names.length === 0) return;
    this.hud.showToast(`${names.join('、')}离开了`, ToastTone.Alert);
  }

  /** 联机首次开局随机定风：复用牌桌换风翻牌动画，只做揭晓不等待确认 */
  private showRemoteWindReveal(snap: GameSnapshot): void {
    const names = snap.scoreboard?.names ?? {};
    const selfId = snap.viewerId;
    const roundId = snap.roundId;
    const entries = this.buildWindSwapEntries(
      snap.view.playerOrder,
      snap.view.dealerId,
      (pid, index) => names[pid]?.trim() || (pid === selfId ? '你' : `电脑${index + 1}`),
      undefined,
      selfId,
    );
    this.windRevealRoundId = roundId;
    debugLog('session.windReveal.show', {
      roundId,
      viewerId: selfId,
      dealerId: snap.view.dealerId,
      order: snap.view.playerOrder,
      entries: entries.map((entry) => `${entry.wind}:${entry.name}`),
      roomId: this.remoteGateway?.roomId ?? null,
      playerId: this.remoteGateway?.playerId ?? null,
    });
    this.hud.showWindSwapConfirm({
      entries,
      revealOnly: true,
      onRevealClosed: () => {
        debugLog('session.windReveal.popupClosed', {
          roundId,
          activeRoundId: this.windRevealRoundId,
        });
        if (this.windRevealRoundId !== roundId) return;
        this.windRevealRoundId = null;
        debugLog('session.windReveal.closed', { roundId });
        this.remoteGateway?.windRevealDone();
        this.queuePump();
      },
    });
  }

  /** 联机换风调座：展示新风向并等待所有真人玩家二次确认 */
  private showRemoteWindSwapConfirm(state: LobbyState, selfId: string | null): void {
    const pending = state.windSwap;
    if (!pending) return;
    const order = state.windOrder ?? [FALLBACK_PLAYER_ID, 'p1', 'p2', 'p3'];
    const confirmed = new Set(pending.confirmedIds);
    const required = new Set(pending.requiredIds);
    const names = new Map(state.players.map((player) => [player.id, player.name]));
    const entries = this.buildWindSwapEntries(
      order,
      state.dealerId ?? order[0],
      (pid, index) => names.get(pid) ?? this.snapshot?.scoreboard?.names[pid] ?? `电脑${index + 1}`,
      (pid) => !required.has(pid) || confirmed.has(pid),
      selfId,
    );
    const selfConfirmed = selfId ? confirmed.has(selfId) : true;
    this.hud.showWindSwapConfirm({
      entries,
      confirmedCount: confirmed.size,
      requiredCount: required.size,
      selfConfirmed,
      onConfirm: () => this.remoteGateway?.confirmWindSwap(),
    });
  }

  private buildWindSwapEntries(
    order: readonly string[],
    dealerId: string,
    nameOf: (pid: string, index: number) => string,
    confirmedOf?: (pid: string) => boolean,
    selfId?: string | null,
  ): WindSwapEntry[] {
    const winds = [Wind.East, Wind.South, Wind.West, Wind.North];
    return order.map((pid, index) => ({
      wind: WIND_CHARS[winds[index] ?? Wind.East] ?? '东',
      name: nameOf(pid, index),
      isDealer: pid === dealerId,
      isSelf: Boolean(selfId) && pid === selfId,
      ...(confirmedOf ? { confirmed: confirmedOf(pid) } : {}),
    }));
  }

  private onRemoteJoined(): void {
    debugLog('session.joined', {
      roomId: this.remoteGateway?.roomId ?? null,
      playerId: this.remoteGateway?.playerId ?? null,
      route: this.currentRoute,
    });
    this.hud.hideRoomSettings();
    this.voice.startAmbience(this.snapshot?.roundId ?? this.remoteGateway?.roomId ?? '');
  }

  private onRemoteRoomLeft(): void {
    debugLog('session.roomLeft', {
      snapshotRoomId: this.snapshot?.roomId ?? null,
      snapshotRoundId: this.snapshot?.roundId ?? null,
      lastLobbyStatus: this.lobbyState?.status ?? null,
      route: this.currentRoute,
      tableConfirmedRoundId: this.tableResultConfirmedRoundId,
    });
    this.lobbyState = null;
    this.snapshot = null;
    this.clearMockTingTimers();
    this.roundAborted = false;
    this.lastSnapshotRoundId = null;
    this.tableResultConfirmedRoundId = null;
    this.lastTableNextLogKey = '';
    this.requiredSnapshotEventSeq = 0;
    this.selectedTileId = null;
    this.pending = false;
    this.roundToken += 1;
    this.voice.stopAmbience();
    this.clearTurnWatch();
    if (this.resultTimer !== null) {
      window.clearTimeout(this.resultTimer);
      this.resultTimer = null;
    }
    this.windRevealRoundId = null;
    this.hud.hideConfirm();
    this.hud.hideResult();
    this.hud.hideTableNextAction();
    this.hud.hideWindSwapConfirm();
    this.hud.hidePersonalSettings();
    this.scene.setFeltThemeOverride(null);
    this.applySoundEnabled(this.settings.soundEnabled);
    this.applyEffectiveFeltTheme();
    this.goRoute(AppRoute.Lobby);
    this.remoteGateway?.listRooms();
  }

  private onRemoteError(error: RemoteErrorPayload): void {
    const message = REMOTE_ERROR_TEXT[error.code] ?? error.message;
    debugLog('session.remoteError', {
      code: error.code,
      message,
      requestType: error.requestType ?? null,
      route: this.currentRoute,
      lobbyStatus: this.lobbyState?.status ?? null,
      roundId: this.snapshot?.roundId ?? null,
    });
    this.hud.showToast(message, ToastTone.Error);
    // 准备/开始请求被服务端拒绝时，按当前房间状态还原牌桌按钮
    this.syncTableNextAction();
  }

  private onConnectionState(state: ConnectionState): void {
    if (this.mode === AppMode.Local) {
      if (state.status === ConnectionStatus.Connected) this.hud.setPortStatus('本地规则引擎 · 已连接');
      return;
    }
    debugLog('session.connection', {
      status: state.status,
      attempt: state.status === ConnectionStatus.Reconnecting ? state.attempt : null,
      roomId: this.remoteGateway?.roomId ?? null,
      playerId: this.remoteGateway?.playerId ?? null,
    });
    if (state.status === ConnectionStatus.Connected) {
      this.hud.setPortStatus('联机服务端 · 已连接');
      this.hud.setLobbyConnection('已连接服务端', ConnectionStatus.Connected);
      this.remoteGateway?.listRooms();
      return;
    }
    if (state.status === ConnectionStatus.Connecting) {
      this.hud.setPortStatus('联机服务端 · 连接中…');
      this.hud.setLobbyConnection('正在连接服务端…', ConnectionStatus.Reconnecting);
      return;
    }
    if (state.status === ConnectionStatus.Reconnecting) {
      this.hud.setPortStatus('联机服务端 · 重连中…');
      this.hud.setLobbyConnection(
        `连接断开，正在重连（第 ${state.attempt} 次）…`,
        ConnectionStatus.Reconnecting,
      );
      return;
    }
    this.hud.setPortStatus('联机服务端 · 离线');
    this.hud.setLobbyConnection('未连接服务端', ConnectionStatus.Offline);
  }

  private handleViewportResize = (): void => {
    const anchor = this.scene.getHandAnchorPosition();
    const bounds = this.scene.getHandRowBounds();
    this.hud.setActionAnchor(anchor.x, anchor.y, bounds.right, bounds.left, bounds.top);
    this.hud.setTileDockAnchor(anchor.x, anchor.y);
    this.hud.setTingDockPosition(
      this.scene.getHandRowPosition().y,
      this.scene.getTableRightEdgePosition().x,
    );
    this.hud.setSeatTingMarks(this.buildSeatTingMarks());
    const selectedAnchor = this.selectedTileId
      ? this.scene.getTileCanvasPosition(this.selectedTileId)
      : null;
    this.hud.repositionDiscardTingBubble(selectedAnchor?.x ?? null);
  };

  /** 其他已宣言听牌的对手：计算其座位一侧的小标识屏幕坐标 */
  private buildSeatTingMarks(): SeatTingMark[] {
    const snap = this.snapshot;
    if (!snap || this.isFinished()) return [];
    const declared = snap.declaredTing ?? [];
    if (declared.length === 0) return [];
    const selfId = this.selfId();
    const marks: SeatTingMark[] = [];
    for (const pid of declared) {
      if (pid === selfId) continue;
      const pos = this.scene.getSeatTagPosition(pid);
      if (!pos) continue;
      marks.push({ playerId: pid, x: pos.x, y: pos.y });
    }
    return marks;
  };

  private thumbForFace(face: string): string {
    return this.scene.getFaceThumbnail(face) ?? '';
  }

  private tileIcons(faces: string[]): Array<{ src: string; alt: string }> {
    return faces.map((face) => ({ src: this.thumbForFace(face), alt: faceLabel(face) }));
  }

  private claimFaces(option: McrClaimOption, claimedFace: string | undefined): string[] {
    if (option.kind === ClaimKind.Win) {
      return claimedFace ? [claimedFace] : [];
    }
    const faces = [
      ...(claimedFace ? [claimedFace] : []),
      ...option.handTileIds.map((id) => parseTileId(id).face),
    ];
    return sortTiles(faces.map((face) => parseTileId(`${face}:0`))).map((t) => t.face);
  }

  private resolveClaimedFace(snap: GameSnapshot): string | undefined {
    const cw = snap.view.claimWindow;
    if (!cw) return undefined;
    if (cw.tileId) return parseTileId(cw.tileId).face;
    if (cw.kind === ClaimWindowKind.AddedKong) {
      // 他家加杠的牌面对非杠家隐藏；若该玩家只有一个明刻，则可推知其杠牌牌面
      const pungs = (snap.view.melds[cw.sourcePlayerId] ?? []).filter(
        (meld): meld is Extract<typeof meld, { tiles: unknown }> =>
          'tiles' in meld && meld.kind === MeldKind.Pung,
      );
      if (pungs.length === 1) return pungs[0].tiles[0]?.face;
    }
    return undefined;
  }

  private loadSettings(): RoomSettingsState {
    const fromQuery = parseFeltThemeInput(new URLSearchParams(window.location.search).get('felt'));
    try {
      const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          requireEightFan?: unknown;
          roundWind?: unknown;
          botLevel?: unknown;
          feltTheme?: unknown;
          soundEnabled?: unknown;
          voiceDialect?: unknown;
        };
        const roundWind = isWind(parsed.roundWind) ? parsed.roundWind : Wind.East;
        const botLevel: BotLevel = isBotLevel(parsed.botLevel) ? parsed.botLevel : BotLevel.Easy;
        const feltTheme =
          fromQuery ?? parseFeltThemeInput(typeof parsed.feltTheme === 'string' ? parsed.feltTheme : null);
        return {
          requireEightFan: Boolean(parsed.requireEightFan),
          roundWind,
          botLevel,
          feltTheme: feltTheme ?? DEFAULT_FELT_THEME,
          soundEnabled: Boolean(parsed.soundEnabled),
          voiceDialect: isVoiceDialect(parsed.voiceDialect)
            ? parsed.voiceDialect
            : VoiceDialect.Mandarin,
        };
      }
    } catch {
      // ignore storage errors
    }
    return {
      requireEightFan: false,
      roundWind: Wind.East,
      botLevel: BotLevel.Easy,
      feltTheme: fromQuery ?? DEFAULT_FELT_THEME,
      soundEnabled: false,
      voiceDialect: VoiceDialect.Mandarin,
    };
  }

  private saveSettings(): void {
    try {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // ignore storage errors
    }
  }

  private openRoomSettings(): void {
    this.hud.openRoomSettings({ ...this.settings });
  }

  startRoom(settings: RoomFormSettings): void {
    this.handleStartRoom(settings);
  }

  private handleStartRoom(settings: RoomFormSettings): void {
    this.settings = {
      requireEightFan: settings.requireEightFan,
      roundWind: settings.roundWind,
      botLevel: settings.botLevel ?? BotLevel.Easy,
      feltTheme: settings.feltTheme,
      soundEnabled: settings.soundEnabled ?? false,
      voiceDialect: settings.voiceDialect ?? this.settings.voiceDialect,
    };
    this.saveSettings();
    this.voice.setDialect(this.settings.voiceDialect);
    this.hud.setVoiceDialect(this.settings.voiceDialect);
    this.applyEffectiveSound();
    this.applyEffectiveFeltTheme();
    this.hud.hideRoomSettings();
    if (this.mode === AppMode.Remote) {
      const profile = this.requirePlayerProfile();
      if (!profile) return;
      const payloadSettings = {
        requireEightFan: settings.requireEightFan,
        roundWind: settings.roundWind,
        botLevel: settings.botLevel ?? BotLevel.Easy,
        feltTheme: settings.feltTheme,
        soundEnabled: settings.soundEnabled ?? false,
      };
      this.remoteGateway?.createRoom({
        playerName: profile.name,
        gender: profile.gender,
        settings: payloadSettings,
      });
      return;
    }
    this.startNewRound(undefined, this.settings, { resetMatch: true });
  }

  async start(): Promise<void> {
    debugLog('session.start', {
      mode: this.mode,
      href: window.location.href,
      hash: window.location.hash,
      native: isNativeHostApp(),
    });
    this.roundToken += 1;
    if (this.mode === AppMode.Remote) {
      this.currentRoute = AppRoute.Lobby;
      this.hud.setRoute(AppRoute.Lobby);
      this.hud.openLobby();
      this.hud.setLobbyCloseVisible(false);
      this.hud.setLobbyConnection('正在连接服务端…', ConnectionStatus.Reconnecting);
      await this.gateway.init();
      this.hud.setPlayerName(this.playerName);
      this.hud.setPlayerGender(this.playerGender);
      if (!window.location.hash || window.location.hash === '#') {
        window.history.replaceState(null, '', routeHash(AppRoute.Lobby));
      }
      this.applyRoute(parseRoute());
      return;
    }
    this.goRoute(AppRoute.Game, true);
    await this.gateway.init();
    const mockId = this.consumeGlobalMockParam();
    if (mockId) {
      this.loadMock(mockId);
      return;
    }
    this.logRoundInit();
    this.hud.openRoomSettings({ ...this.settings });
    this.queuePump();
  }

  /** 单机模式启动时消费 ?mock=<场景>（联机/移动端快捷测试跳转带入），并从地址栏清掉 */
  private consumeGlobalMockParam(): string | null {
    const url = new URL(window.location.href);
    const raw = url.searchParams.get('mock');
    if (!raw) return null;
    url.searchParams.delete('mock');
    window.history.replaceState(null, '', url.toString());
    return findMockScenario(raw) ? raw : null;
  }

  getSnapshot(): GameSnapshot | null {
    return this.snapshot;
  }

  /** 进入房间时应用房间配置提供的默认表现（音效/桌布）；同一房间内保留玩家个人覆盖 */
  private applyRemoteRoomDefaults(state: LobbyState): void {
    if (this.roomDefaultsRoomId !== state.roomId) {
      this.roomDefaultsRoomId = state.roomId;
      this.soundOverride = null;
      this.feltOverride = null;
    }
    this.roomDefaults = {
      soundEnabled: Boolean(state.settings.soundEnabled),
      feltTheme: state.settings.feltTheme ?? this.settings.feltTheme,
    };
    this.applyEffectiveSound();
    this.applyEffectiveFeltTheme();
  }

  private applyEffectiveSound(): void {
    const enabled = this.soundOverride ?? this.roomDefaults?.soundEnabled ?? this.settings.soundEnabled;
    this.applySoundEnabled(enabled);
  }

  private applyEffectiveFeltTheme(): void {
    const theme = this.feltOverride ?? this.roomDefaults?.feltTheme ?? this.settings.feltTheme;
    this.scene.setFeltThemeOverride(this.feltOverride);
    this.scene.setFeltTheme(theme);
    this.hud.setPersonalFeltTheme(theme);
  }

  private openPersonalSettings(): void {
    if (this.currentRoute !== AppRoute.Game) return;
    const soundEnabled = this.soundOverride ?? this.roomDefaults?.soundEnabled ?? this.settings.soundEnabled;
    const feltTheme = this.feltOverride ?? this.roomDefaults?.feltTheme ?? this.settings.feltTheme;
    this.hud.showPersonalSettings({
      soundEnabled,
      feltTheme,
      voiceDialect: this.settings.voiceDialect,
    });
  }

  /** 个人音效切换：房间内仅本机覆盖，房间外写入本地偏好 */
  private setPersonalSound(enabled: boolean): void {
    if (this.mode === AppMode.Remote && this.roomDefaults) {
      this.soundOverride = enabled;
    } else {
      this.settings.soundEnabled = enabled;
      this.saveSettings();
    }
    this.applyEffectiveSound();
  }

  /** 个人桌布切换：房间内仅本机显示，房间外写入本地偏好 */
  private setPersonalFeltTheme(theme: FeltTheme): void {
    if (this.mode === AppMode.Remote && this.roomDefaults) {
      this.feltOverride = theme;
    } else {
      this.settings.feltTheme = theme;
      this.saveSettings();
    }
    this.applyEffectiveFeltTheme();
  }


  toggleMute(): void {
    this.setPersonalSound(this.muted);
  }

  /** 音效开关统一入口：同时控制合成音效、语音与背景音乐（默认关闭） */
  private applySoundEnabled(enabled: boolean): void {
    this.muted = !enabled;
    this.audio.setMuted(this.muted);
    this.voice.setMuted(this.muted);
    this.hud.setMuted(this.muted);
  }

  /** 浏览器要求首次用户交互后才能出声：同时解锁合成音效与语音资源 */
  unlockAudio(): void {
    this.audio.unlock();
    this.voice.unlock();
  }

  /** 开局音效：洗牌 → 掷骰 → 对局开始播报，并按本局牌局号确定全桌统一的背景音乐 */
  private playRoundIntro(): void {
    this.audio.play(AudioCue.Deal);
    this.voice.startAmbience(this.snapshot?.roundId ?? '');
    this.voice.playSystem(SystemSound.Shuffle);
    this.voice.playSystem(SystemSound.Dice, { delayMs: 420, volume: 0.5 });
    this.voice.playSystem(SystemSound.RoundStart, { delayMs: 900 });
  }

  private clearPort(): void {
    this.hud.clearPort();
  }

  newRound(seed?: number): void {
    if (this.mode === AppMode.Remote) {
      this.confirmResult();
      return;
    }
    this.hud.hideTableNextAction();
    this.startNewRound(seed, this.settings);
  }

  /** 结算弹窗点「确认」：只关闭弹窗，留在牌桌并显示「准备 / 开始」按钮（联机与本地一致） */
  private confirmResult(): void {
    const snap = this.snapshot;
    debugLog('result.confirm', {
      mode: this.mode,
      roundId: snap?.roundId ?? null,
      viewerId: snap?.viewerId ?? null,
      route: this.currentRoute,
      lobbyStatus: this.lobbyState?.status ?? null,
      players: this.lobbyState?.players.map((p) => ({ id: p.id, ready: p.ready })) ?? null,
    });
    this.hud.hideResult();
    if (this.resultTimer !== null) {
      window.clearTimeout(this.resultTimer);
      this.resultTimer = null;
    }
    if (this.mode === AppMode.Remote) {
      this.roundToken += 1;
      this.pending = false;
      if (snap) this.tableResultConfirmedRoundId = snap.roundId;
      this.syncTableNextAction();
      return;
    }
    this.hud.showTableNextAction('开始');
  }

  /** 联机对局中有人离开导致本局中止：冻结牌桌并提示，留在牌桌查看已有牌面，可在牌桌上重新准备下一局 */
  private markRoundAborted(leftNames: readonly string[] = []): void {
    if (this.roundAborted) return;
    this.roundAborted = true;
    this.roundToken += 1;
    this.pending = false;
    this.selectedTileId = null;
    this.tingCacheKey = '';
    this.tingCache = [];
    debugLog('round.aborted', {
      leftNames,
      roundId: this.snapshot?.roundId ?? null,
      viewerId: this.snapshot?.viewerId ?? null,
      route: this.currentRoute,
    });
    const who = leftNames.length > 0 ? `${leftNames.join('、')}离开了` : '有玩家离开';
    this.hud.showToast(`${who}，本局已中止`, ToastTone.Alert);
    this.hud.hideRemainingModal();
    this.syncScene(false);
    this.syncHud();
  }

  /** 牌桌准备/开始按钮显示决策日志：仅在决策变化时写入，避免刷屏 */
  private logTableNextDecision(visible: boolean, reason: string, data: Record<string, unknown> = {}): void {
    const key = `${visible}:${reason}:${JSON.stringify(data)}`;
    if (key === this.lastTableNextLogKey) return;
    this.lastTableNextLogKey = key;
    debugLog('table.next', { visible, reason, ...data });
  }

  /** 联机结算确认/中止后：按当前房间状态在牌桌上显示「准备 / 开始」按钮 */
  private syncTableNextAction(): void {
    if (this.mode !== AppMode.Remote) return;
    const snap = this.snapshot;
    const state = this.lobbyState;
    const gateway = this.remoteGateway;
    if (
      !snap ||
      !state ||
      !gateway ||
      this.currentRoute !== AppRoute.Game ||
      state.status !== RoomStatus.Finished
    ) {
      this.logTableNextDecision(false, 'missing-context', {
        hasSnap: Boolean(snap),
        hasState: Boolean(state),
        hasGateway: Boolean(gateway),
        route: this.currentRoute,
        status: state?.status ?? null,
      });
      this.hud.hideTableNextAction();
      return;
    }
    const roundDone =
      this.roundAborted ||
      Boolean(snap.view.winResult || snap.view.drawResult) ||
      snap.view.phase === RoundPhase.Finished;
    if (!roundDone) {
      this.logTableNextDecision(false, 'round-not-done', {
        roundId: snap.roundId,
        phase: snap.view.phase,
        roundAborted: this.roundAborted,
      });
      this.hud.hideTableNextAction();
      return;
    }
    // 结算弹窗确认前先看完结算，确认后再在牌桌上显示准备按钮
    if (!this.roundAborted && this.tableResultConfirmedRoundId !== snap.roundId) {
      this.logTableNextDecision(false, 'result-not-confirmed', {
        roundId: snap.roundId,
        confirmedRoundId: this.tableResultConfirmedRoundId,
      });
      this.hud.hideTableNextAction();
      return;
    }
    const self = state.players.find((player) => player.id === gateway.playerId);
    if (!self) {
      this.logTableNextDecision(false, 'self-not-found', {
        selfId: gateway.playerId,
        players: state.players.map((p) => p.id),
      });
      this.hud.hideTableNextAction();
      return;
    }
    // 仅正常终局快照才带 remainingWall；本局中止时隐藏「查看剩余牌」，避免展示空/过期数据
    const showRemaining = snap.remainingWall !== undefined;
    if (state.players.length <= 1) {
      const isHost = state.hostPlayerId === self.id;
      this.logTableNextDecision(true, 'show', {
        label: isHost ? '开始' : '等待房主开始',
        disabled: !isHost,
        showRemaining,
        roundId: snap.roundId,
        players: state.players.length,
        selfReady: self.ready,
        host: state.hostPlayerId,
      });
      this.hud.showTableNextAction(isHost ? '开始' : '等待房主开始', !isHost, { showRemaining });
      return;
    }
    const label = self.ready ? '已准备' : '准备';
    this.logTableNextDecision(true, 'show', {
      label,
      disabled: self.ready,
      showRemaining,
      roundId: snap.roundId,
      players: state.players.length,
      selfReady: self.ready,
      host: state.hostPlayerId,
    });
    this.hud.showTableNextAction(label, self.ready, { showRemaining });
  }

  /** 牌桌底部「准备 / 开始」按钮：联机向服务端发送准备或开始请求，本地进入下一局 */
  private handleTableNextAction(): void {
    if (this.mode !== AppMode.Remote) {
      this.startNextLocalRound();
      return;
    }
    const gateway = this.remoteGateway;
    const state = this.lobbyState;
    const self = state?.players.find((player) => player.id === gateway?.playerId);
    debugLog('table.next.click', {
      hasGateway: Boolean(gateway),
      status: state?.status ?? null,
      players: state?.players.map((p) => ({ id: p.id, ready: p.ready })) ?? null,
      selfId: gateway?.playerId ?? null,
      selfReady: self?.ready ?? null,
      roundId: this.snapshot?.roundId ?? null,
      route: this.currentRoute,
    });
    if (!gateway || !state || state.status !== RoomStatus.Finished) return;
    if (!self) return;
    const showRemaining = this.snapshot?.remainingWall !== undefined;
    if (state.players.length <= 1) {
      if (state.hostPlayerId !== self.id) return;
      this.hud.showTableNextAction('开始中…', true, { showRemaining });
      gateway.startGame();
      return;
    }
    if (self.ready) return;
    this.hud.showTableNextAction('已准备', true, { showRemaining });
    gateway.setReady(true);
  }

  /** 左侧玩家列表状态点：在线（绿）/ 离线（红）/ 离开（灰） */
  private buildPlayerPresence(): Record<string, PlayerPresence> {
    const presences: Record<string, PlayerPresence> = {};
    const snap = this.snapshot;
    const view = snap?.view;
    if (!snap || !view) return presences;
    const bots = new Set(snap.scoreboard?.bots ?? []);
    const members = new Map((this.lobbyState?.players ?? []).map((player) => [player.id, player]));
    for (const pid of view.playerOrder) {
      if (this.mode === AppMode.Local || bots.has(pid) || members.size === 0) {
        presences[pid] = PlayerPresence.Online;
        continue;
      }
      const member = members.get(pid);
      if (!member) presences[pid] = PlayerPresence.Left;
      else if (!member.connected) presences[pid] = PlayerPresence.Offline;
      else presences[pid] = PlayerPresence.Online;
    }
    return presences;
  }

  /** 本地模式点击「开始」：进入下一局（唯一真人主动开始） */
  private startNextLocalRound(): void {
    if (this.mode !== AppMode.Local) return;
    this.hud.hideTableNextAction();
    this.startNewRound(undefined, this.settings);
  }

  private startNewRound(
    seed: number | undefined,
    settings: RoomSettingsState,
    options?: { resetMatch?: boolean; quickWin?: boolean },
  ): void {
    const local = this.localGateway;
    if (!local) return;
    this.clearMockTingTimers();
    // 本地模式整盘结束：先弹换风调座确认弹窗，玩家二次确认后再真正开始新盘
    if (!options?.resetMatch && local.getSnapshot()?.matchEnded) {
      const plan = local.prepareWindSwap();
      if (plan) {
        this.roundToken += 1;
        if (this.resultTimer !== null) {
          window.clearTimeout(this.resultTimer);
          this.resultTimer = null;
        }
        this.resultRoundId = null;
        this.selectedTileId = null;
        this.pending = false;
        this.pumpAgain = false;
        this.hud.hideResult();
        this.hud.hideTableNextAction();
        const selfId = this.selfId();
        const names = this.snapshot?.scoreboard?.names ?? {};
        const entries = this.buildWindSwapEntries(
          plan.windOrder,
          plan.dealerId,
          (pid, index) => names[pid]?.trim() || (pid === selfId ? '你' : `电脑${index + 1}`),
          (pid) => pid !== selfId,
          selfId,
        );
        this.hud.showWindSwapConfirm({
          entries,
          confirmedCount: 0,
          requiredCount: 1,
          selfConfirmed: false,
          onConfirm: () => {
            this.hud.hideWindSwapConfirm();
            this.startNewRound(undefined, settings);
          },
        });
        return;
      }
    }
    this.roundToken += 1;
    if (this.resultTimer !== null) {
      window.clearTimeout(this.resultTimer);
      this.resultTimer = null;
    }
    this.resultRoundId = null;
    this.selectedTileId = null;
    this.pending = false;
    this.pumpAgain = false;
    this.botsPaused = false;
    this.hud.setBotsPaused(false);
    this.hud.hideResult();
    this.hud.hideTableNextAction();
    this.hud.hideWindSwapConfirm();
    this.scene.setFeltTheme(settings.feltTheme);
    local.newRound({
      seed,
      roundWind: settings.roundWind,
      requireEightFan: settings.requireEightFan,
      feltTheme: settings.feltTheme,
      ...(options?.resetMatch ? { resetMatch: true } : {}),
      ...(options?.quickWin ? { quickWin: true } : {}),
    });
    this.playRoundIntro();
    this.logRoundInit();
    this.queuePump();
  }

  /** 快捷测试：直接载入指定的 Mock 局面（吃/碰/杠/听/胡等） */
  loadMock(id: string): void {
    const scenario = findMockScenario(id);
    if (!scenario) return;
    const local = this.localGateway;
    if (!local) {
      // 联机模式（含移动端默认入口）无法直接载入 Mock：切到单机模式并带上 mock 参数，重新进入后自动载入该局面
      const url = new URL(window.location.href);
      url.searchParams.set('mode', AppMode.Local);
      url.searchParams.set('mock', scenario.id);
      window.location.assign(url.toString());
      return;
    }
    this.clearMockTingTimers();
    if (scenario.id === MockScenarioId.QuickWind) {
      this.startQuickWindTest();
      return;
    }
    this.roundToken += 1;
    if (this.resultTimer !== null) {
      window.clearTimeout(this.resultTimer);
      this.resultTimer = null;
    }
    this.resultRoundId = null;
    this.selectedTileId = null;
    this.pending = false;
    this.pumpAgain = false;
    this.hud.hideResult();
    this.hud.hideTableNextAction();
    this.hud.hideWindSwapConfirm();
    this.hud.hideRoomSettings();
    this.audio.play(AudioCue.Deal);
    const hasTingSequence = Boolean(scenario.declareTingSequence?.length);
    this.botsPaused = Boolean(scenario.pauseBots) || hasTingSequence;
    this.hud.setBotsPaused(this.botsPaused);
    local.loadMockState(buildMockScenario(scenario.id), scenario.initialDeclaredTing ?? []);
    if (scenario.declareTingPlayer) {
      local.debugDeclareTing(scenario.declareTingPlayer);
    }
    if (scenario.declareTingSequence?.length) {
      this.scheduleMockTingDeclarations(scenario.declareTingSequence, Boolean(scenario.resumeAfterDeclareTing));
    }
    const env = this.port.emit('mock_scenario', {
      id: scenario.id,
      label: scenario.label,
      pauseBots: this.botsPaused,
      tingSequence: scenario.declareTingSequence ?? null,
    });
    this.hud.appendPortEntry({
      seq: env.seq,
      type: 'mock_scenario',
      summary: `[Mock] ${scenario.label} · ${scenario.description}`,
      json: JSON.stringify({ v: env.v, type: env.type, seq: env.seq, payload: env.payload }),
    });
    this.queuePump();
  }

  /** 快捷测试：按顺序依次宣言听牌，全部完成后可选择恢复自动动作让牌局自然进行 */
  private scheduleMockTingDeclarations(players: readonly string[], resumeAfter: boolean): void {
    this.clearMockTingTimers();
    const intervalMs = 900;
    players.forEach((playerId, index) => {
      const timer = window.setTimeout(() => {
        this.mockTingTimers = this.mockTingTimers.filter((item) => item !== timer);
        const local = this.localGateway;
        if (!local || this.disposed) return;
        local.debugDeclareTing(playerId);
        if (index === players.length - 1 && resumeAfter) this.setBotsPaused(false);
      }, intervalMs * (index + 1));
      this.mockTingTimers.push(timer);
    });
  }

  private clearMockTingTimers(): void {
    for (const timer of this.mockTingTimers) window.clearTimeout(timer);
    this.mockTingTimers = [];
  }

  /** 快捷测试：开启快速换庄/换圈测试（每局随机天胡/地胡立即结算）。 */
  private startQuickWindTest(): void {
    const local = this.localGateway;
    const scenario = findMockScenario(MockScenarioId.QuickWind);
    if (!local || !scenario) return;
    this.startNewRound(undefined, this.settings, { resetMatch: true, quickWin: true });
    if (local.getSnapshot()?.view.phase !== RoundPhase.Finished) {
      this.hud.showToast('快速测试规则未生效，请刷新页面或重启开发服务器后再试', ToastTone.Info);
    }
    const env = this.port.emit('mock_scenario', {
      id: scenario.id,
      label: scenario.label,
      quickWin: true,
    });
    this.hud.appendPortEntry({
      seq: env.seq,
      type: 'mock_scenario',
      summary: `[快捷测试] ${scenario.label} · 每局随机天胡/地胡立即结算`,
      json: JSON.stringify({ v: env.v, type: env.type, seq: env.seq, payload: env.payload }),
    });
  }

  setBotsPaused(paused: boolean): void {
    if (this.botsPaused === paused) return;
    this.botsPaused = paused;
    this.hud.setBotsPaused(paused);
    if (!paused) this.queuePump();
  }

  private logRoundInit(): void {
    const snap = this.snapshot;
    if (!snap) return;
    const requireEight = Boolean(snap.roomSettings?.requireEightFan);
    const env = this.port.emit('round_init', {
      roomId: snap.roomId,
      roundId: snap.roundId,
      rulesetId: snap.rulesetId,
      rulesVersion: snap.rulesVersion,
      viewerId: snap.viewerId,
      roomSettings: snap.roomSettings,
    });
    this.hud.appendPortEntry({
      seq: env.seq,
      type: 'round_init',
      summary: `新开牌局 · ${snap.viewerId} 视角 · ${snap.rulesetId} · ${requireEight ? '8番起胡' : '不足8番可胡'}`,
      json: JSON.stringify({ v: env.v, type: env.type, seq: env.seq, payload: env.payload }),
    });
  }

  private onSnapshot(snap: GameSnapshot): void {
    const roundChanged = snap.roundId !== this.lastSnapshotRoundId;
    if (roundChanged) {
      debugLog('round.start', {
        roundId: snap.roundId,
        viewerId: snap.viewerId,
        phase: snap.view.phase,
        active: snap.view.activePlayerId,
        handNumber: snap.scoreboard?.handNumber ?? null,
        wallCount: snap.view.wallCount,
        windSwap: Boolean(snap.windSwap),
        windReveal: Boolean(snap.windReveal),
        matchEnded: Boolean(snap.matchEnded),
        names: snap.scoreboard?.names ?? null,
        bots: snap.scoreboard?.bots ?? null,
      });
      this.requiredSnapshotEventSeq = 0;
      this.roundAborted = false;
      this.tableResultConfirmedRoundId = null;
      this.declaredTingHints = [];
      this.discardTingCacheKey = '';
      this.discardTingTileIds = new Set();
      this.discardTingWaitsByFace = new Map();
      this.discardTingHintsByTileId = new Map();
      this.lastTableNextLogKey = '';
      this.markRoundStarted(snap.roundId);
    }
    this.lastSnapshotRoundId = snap.roundId;
    this.snapshot = snap;
    if (!roundChanged && this.windRevealRoundId === snap.roundId) {
      // 定风弹窗仍展示期间收到的状态更新：若 eventSeq 增长说明已有玩家/机器人动作发生
      debugLog('session.windReveal.snapshotWhileOpen', {
        roundId: snap.roundId,
        eventSeq: snap.lastEventSeq,
        phase: snap.view.phase,
        active: snap.view.activePlayerId,
        lastDiscard: snap.lastDiscard ?? null,
        discards: Object.fromEntries(
          Object.entries(snap.discardsByPlayer ?? {}).map(([pid, list]) => [pid, list.length]),
        ),
      });
    }
    if (roundChanged && this.mode === AppMode.Remote) {
      this.roundToken += 1;
      if (this.resultTimer !== null) {
        window.clearTimeout(this.resultTimer);
        this.resultTimer = null;
      }
      this.resultRoundId = null;
      this.selectedTileId = null;
      this.pending = false;
      this.pumpAgain = false;
      this.hud.hideResult();
      this.hud.hideLobby();
      this.playRoundIntro();
    }
    if (roundChanged) {
      this.windRevealRoundId = null;
      this.hud.hideTableNextAction();
      this.hud.hideWindSwapConfirm();
    }
    if (roundChanged && this.mode === AppMode.Remote) {
      this.logRoundInit();
      this.goRoute(AppRoute.Game);
      if (snap.windReveal) {
        if (snap.lastEventSeq === 0) {
          this.showRemoteWindReveal(snap);
        } else {
          // 牌局已推进后重连/刷新：不再重播定风揭晓动画，直接回执关闭避免阻塞
          debugLog('session.windReveal.skipReplay', {
            roundId: snap.roundId,
            eventSeq: snap.lastEventSeq,
            phase: snap.view.phase,
            active: snap.view.activePlayerId,
          });
          this.remoteGateway?.windRevealDone();
        }
      }
      // 换风调座阶段重连：恢复终局牌桌的同时补弹换风确认
      if (this.lobbyState?.status === RoomStatus.WindSwap) {
        this.showRemoteWindSwapConfirm(this.lobbyState, this.remoteGateway?.playerId ?? null);
      }
    }
    const view = snap.view;
    if (view.winResult || view.drawResult) {
      const wins = allWinResults(view);
      debugLog('round.finished', {
        roundId: snap.roundId,
        viewerId: snap.viewerId,
        phase: view.phase,
        active: view.activePlayerId,
        wins: wins.map((win) => ({
          winnerId: win.winnerId,
          method: win.winMethod,
          fan: win.settlement.totalFan,
          discarderId: win.discarderId,
        })),
        draw: view.drawResult ? { reason: view.drawResult.reason } : null,
        remainingWall: snap.remainingWall?.length ?? null,
        revealedHands: snap.revealedHands ? Object.keys(snap.revealedHands) : null,
        matchEnded: Boolean(snap.matchEnded),
        declaredTing: snap.declaredTing ?? [],
      });
      this.recordMatchHistory(snap);
    }
    const declaredTing = snap.declaredTing ?? [];
    if (roundChanged) {
      this.seenTingPlayers = new Set(declaredTing);
    } else {
      for (const pid of declaredTing) {
        if (this.seenTingPlayers.has(pid)) continue;
        this.seenTingPlayers.add(pid);
        debugLog('ting.seat.declared', {
          roundId: snap.roundId,
          eventSeq: snap.lastEventSeq,
          playerId: pid,
          viewerId: snap.viewerId,
        });
        this.playSeatBurst(ActionSprite.Ting, pid);
        this.voice.playAction(VoiceAction.Ting, this.genderOf(pid), { delayMs: 200 });
      }
    }
    const claimWindow = view.claimWindow;
    const claimKey = `${snap.roundId}:${claimWindow?.kind ?? ''}:${claimWindow?.tileId ?? ''}:${claimWindow?.sourcePlayerId ?? ''}`;
    if (claimKey !== this.chiClaimKey) {
      this.chiClaimKey = claimKey;
      this.chiMenuOpen = false;
    }
    const humanCanDiscard =
      view.phase === RoundPhase.Discard &&
      view.activePlayerId === this.selfId() &&
      !view.winResult &&
      !view.drawResult;
    if (humanCanDiscard) {
      if (this.selectedTileId && !view.ownHand.some((t) => t.id === this.selectedTileId)) {
        this.selectedTileId = null;
      }
    } else {
      this.selectedTileId = null;
    }

    this.syncScene(true);
    this.syncHud();

    if (view.winResult || view.drawResult) {
      this.scheduleResult(snap);
    } else if (!this.pending) {
      this.queuePump();
    }
  }

  private markRoundStarted(roundId: string): void {
    if (!this.roundStartedAt.has(roundId)) this.roundStartedAt.set(roundId, Date.now());
    while (this.roundStartedAt.size > 32) {
      const oldest = this.roundStartedAt.keys().next().value;
      if (oldest === undefined) break;
      this.roundStartedAt.delete(oldest);
    }
  }

  private historyPlayerName(snap: GameSnapshot, pid: string): string {
    const view = snap.view;
    const fromScoreboard = snap.scoreboard?.names[pid]?.trim();
    if (fromScoreboard) return fromScoreboard;
    if (pid === view.viewerId) return this.playerName.trim() || '你';
    const index = view.playerOrder.indexOf(pid);
    if (this.mode === AppMode.Local) return `电脑${Math.max(1, index)}`;
    const viewerIdx = Math.max(0, view.playerOrder.indexOf(view.viewerId));
    const rel = ((index >= 0 ? index : 0) - viewerIdx + 4) % 4;
    return ROLE_BY_REL[rel] ?? pid;
  }

  /** 一局结算时把对局摘要写入本机历史，供大厅「个人中心」查看 */
  private recordMatchHistory(snap: GameSnapshot): void {
    if (this.recordedHistoryRoundIds.has(snap.roundId)) return;
    const view = snap.view;
    const wins = allWinResults(view);
    const draw = view.drawResult;
    if (wins.length === 0 && !draw) return;
    this.recordedHistoryRoundIds.add(snap.roundId);
    const endedAt = Date.now();
    const startedAt = this.roundStartedAt.get(snap.roundId) ?? endedAt;
    const order = view.playerOrder;
    const winds: readonly Wind[] = [Wind.East, Wind.South, Wind.West, Wind.North];
    const bots = new Set(snap.scoreboard?.bots ?? []);
    const names: Record<string, string> = {};
    for (const pid of order) names[pid] = this.historyPlayerName(snap, pid);
    const deltas = wins.length > 0 ? aggregateWinDeltas(wins) : {};
    const players: MatchHistoryPlayer[] = order.map((pid, index) => ({
      id: pid,
      name: names[pid] ?? pid,
      isSelf: pid === view.viewerId,
      isBot: bots.has(pid) || (this.mode === AppMode.Local && pid !== view.viewerId),
      wind: winds[index % winds.length] ?? Wind.East,
      delta: deltas[pid] ?? 0,
    }));

    const handGroups: MatchHistoryHandGroup[] = [];
    const hands = snap.winningHands?.length
      ? snap.winningHands
      : snap.winningHand
        ? [snap.winningHand]
        : [];
    const multi = wins.length > 1;
    if (wins.length > 0) {
      hands.forEach((hand, handIndex) => {
        const winnerId = wins[handIndex]?.winnerId;
        const prefix = multi && winnerId ? `${names[winnerId] ?? winnerId} · ` : '';
        const concealed = sortTiles(hand.concealed).map((tile) => ({
          face: tile.face,
          ...(tile.id === hand.winningTileId ? { highlight: true } : {}),
        }));
        if (concealed.length > 0) handGroups.push({ label: `${prefix}暗手`, tiles: concealed });
        hand.melds.forEach((meld, index) => {
          const kindLabel = meld.kind === MeldKind.Kong ? '杠' : meld.kind === MeldKind.Pung ? '碰' : '吃';
          handGroups.push({
            label: `${prefix}副露 ${index + 1} · ${kindLabel}`,
            tiles: sortTiles(meld.tiles).map((tile) => ({ face: tile.face })),
          });
        });
        if (hand.flowers?.length) {
          handGroups.push({
            label: `${prefix}花牌`,
            tiles: hand.flowers.map((tile) => ({ face: tile.face })),
          });
        }
      });
    }

    const groupedFans = new Map<string, MatchHistoryFan>();
    for (const win of wins) {
      const analysis = win.analysis as unknown as {
        occurrences?: Array<{ fanCode?: string; name: string; points: number }>;
      };
      for (const occ of analysis.occurrences ?? []) {
        const key = `${occ.fanCode ?? occ.name}:${occ.name}`;
        const existing = groupedFans.get(key);
        if (existing) existing.count += 1;
        else groupedFans.set(key, { name: normalizeFanName(occ.name), points: occ.points, count: 1 });
      }
    }
    const fans = [...groupedFans.values()].sort((a, b) => b.points * b.count - a.points * a.count);

    const primary = wins[0];
    const primaryAnalysis = primary?.analysis as unknown as { total?: number } | undefined;
    const record: MatchHistoryRecord = {
      id: snap.roundId,
      roundId: snap.roundId,
      mode: this.mode,
      ...(this.lobbyState?.name ? { roomName: this.lobbyState.name } : {}),
      roundWind: view.roundWind as Wind,
      handNumber: snap.scoreboard?.handNumber ?? 1,
      startedAt,
      endedAt,
      outcome: wins.length > 0 ? HandOutcome.Win : HandOutcome.Draw,
      winnerId: primary?.winnerId ?? null,
      winnerName: primary ? names[primary.winnerId] ?? primary.winnerId : null,
      ...(wins.length > 1
        ? {
            winners: wins.map((win) => ({
              id: win.winnerId,
              name: names[win.winnerId] ?? win.winnerId,
              totalFan: win.settlement.totalFan,
            })),
          }
        : {}),
      winMethod: primary ? (primary.winMethod as WinMethod) : null,
      discarderId: primary?.discarderId ?? null,
      discarderName: primary?.discarderId ? names[primary.discarderId] ?? primary.discarderId : null,
      totalFan: primaryAnalysis?.total ?? primary?.settlement.totalFan ?? 0,
      players,
      handGroups,
      fans,
      ...(snap.matchEnded ? { matchEnded: true } : {}),
    };
    appendMatchHistory(record);
  }

  /** 打开最外层大厅的个人中心，读取本机保存的对局记录 */
  openPersonalCenter(): void {
    this.hud.openPersonalCenter({
      records: loadMatchHistory(),
      playerName: this.playerName.trim() || this.hud.getPlayerName().trim(),
      playerGender: this.playerGender,
    });
  }

  private scheduleResult(snap: GameSnapshot): void {
    if (this.resultRoundId === snap.roundId) return;
    this.resultRoundId = snap.roundId;
    const wins = allWinResults(snap.view);
    const isWin = wins.length > 0;
    const primary = wins[0];
    const winnerId = primary?.winnerId ?? null;
    debugLog('result.schedule', {
      roundId: snap.roundId,
      viewerId: snap.viewerId,
      wins: wins.map((win) => ({ winnerId: win.winnerId, fan: win.settlement.totalFan })),
      draw: Boolean(snap.view.drawResult),
      remainingWall: snap.remainingWall?.length ?? null,
    });
    const summary = isWin
      ? wins.length > 1
        ? `${wins.map((win) => roleLabel(snap, win.winnerId)).join('、')} 一炮多响 · ${wins.map((win) => win.settlement.totalFan).join('/')} 番`
        : `${winnerId ? roleLabel(snap, winnerId) : '玩家'} 和牌 · ${primary?.settlement.totalFan ?? 0} 番`
      : '流局';
    const env = this.port.emit('hand_finished', {
      roundId: snap.roundId,
      winnerId,
      ...(wins.length > 1
        ? {
            winners: wins.map((win) => ({
              winnerId: win.winnerId,
              totalFan: win.settlement.totalFan,
            })),
          }
        : {}),
      winMethod: primary?.winMethod ?? null,
      totalFan: primary?.settlement.totalFan ?? null,
      deltas: isWin ? aggregateWinDeltas(wins) : null,
      drawReason: snap.view.drawResult?.reason ?? null,
    });
    this.hud.appendPortEntry({
      seq: env.seq,
      type: 'hand_finished',
      summary,
      json: JSON.stringify({ v: env.v, type: env.type, seq: env.seq, payload: env.payload }),
    });
    this.audio.play(isWin ? AudioCue.Win : AudioCue.Pass);
    this.playHandEndLines(snap);
    if (this.resultTimer !== null) window.clearTimeout(this.resultTimer);
    this.resultTimer = window.setTimeout(() => {
      this.resultTimer = null;
      const sameRound = this.snapshot?.roundId === snap.roundId;
      debugLog('result.timer', {
        roundId: snap.roundId,
        sameRound,
        currentRoundId: this.snapshot?.roundId ?? null,
      });
      if (sameRound) {
        const winTileFace = snap.view.winResult?.winningTile.face;
        this.playResultSound(snap);
        this.hud.showResult(
          snap,
          winTileFace ? this.thumbForFace(winTileFace) : undefined,
          this.buildResultHandGroups(snap),
          (snap.remainingWall ?? []).map((tile) => ({
            face: tile.face,
            alt: faceLabel(tile.face),
            src: this.thumbForFace(tile.face),
          })),
        );
      }
    }, 720);
  }

  /** 局末台词：自己和出高番牌时夸赞一句 */
  private playHandEndLines(snap: GameSnapshot): void {
    const selfWin = allWinResults(snap.view).find((win) => win.winnerId === this.selfId());
    if (!selfWin) return;
    if (selfWin.settlement.totalFan < PRAISE_FAN) return;
    this.voice.playLine(VoiceLine.Praise, this.selfGender(), { delayMs: 1100 });
  }

  /** 结算弹窗音效：大牌成就 / 自己扣分 / 分数滚动 */
  private playResultSound(snap: GameSnapshot): void {
    const wins = allWinResults(snap.view);
    this.voice.playWinningHandSlide({ delayMs: 120 });
    if (wins.length === 0) {
      this.voice.playSystem(SystemSound.GameOver, { delayMs: 240, volume: 0.5 });
      return;
    }
    const selfId = this.selfId();
    const delta = aggregateWinDeltas(wins)[selfId] ?? 0;
    const selfWin = wins.find((win) => win.winnerId === selfId);
    if (selfWin && selfWin.settlement.totalFan >= ACHIEVEMENT_FAN) {
      this.voice.playSystem(SystemSound.Achievement, { delayMs: 240 });
    } else if (delta < 0) {
      this.voice.playSystem(SystemSound.Penalty, { delayMs: 240 });
    } else {
      this.voice.playSystem(SystemSound.GameOver, { delayMs: 240, volume: 0.5 });
    }
  }

  /** 把结算公开的和牌牌组转换为缩略图分组：暗手（含和牌张）、副露、花牌。 */
  private buildResultHandGroups(snap: GameSnapshot): ResultHandGroup[] {
    const wins = allWinResults(snap.view);
    const hands = snap.winningHands?.length
      ? snap.winningHands
      : snap.winningHand
        ? [snap.winningHand]
        : [];
    if (hands.length === 0) return [];
    const multi = wins.length > 1;
    const selfIndex = wins.findIndex((win) => win.winnerId === snap.view.viewerId);
    // 一炮多响：结算只展示自己胡的那副牌，不展示其他赢家的牌
    const visibleHands = multi
      ? selfIndex >= 0 && hands[selfIndex]
        ? [{ hand: hands[selfIndex]!, winnerId: wins[selfIndex]!.winnerId }]
        : []
      : hands.map((hand, index) => ({ hand, winnerId: wins[index]?.winnerId }));
    const groups: ResultHandGroup[] = [];
    const tileIcon = (tile: McrPhysicalTile, highlight = false) => ({
      src: this.thumbForFace(tile.face),
      alt: faceLabel(tile.face),
      highlight,
    });
    visibleHands.forEach(({ hand, winnerId }) => {
      const prefix = multi && winnerId ? `${roleLabel(snap, winnerId)} · ` : '';
      const concealed = sortTiles(hand.concealed).map((tile) => tileIcon(tile, tile.id === hand.winningTileId));
      if (concealed.length > 0) groups.push({ label: `${prefix}暗手`, tiles: concealed });
      hand.melds.forEach((meld, index) => {
        const kindLabel = meld.kind === MeldKind.Kong ? '杠' : meld.kind === MeldKind.Pung ? '碰' : '吃';
        groups.push({
          label: `${prefix}副露 ${index + 1} · ${kindLabel}`,
          tiles: sortTiles(meld.tiles).map((tile) => tileIcon(tile)),
        });
      });
      if (hand.flowers?.length) {
        groups.push({
          label: `${prefix}花牌`,
          tiles: hand.flowers.map((tile) => ({ src: this.thumbForFace(tile.face), alt: faceLabel(tile.face) })),
        });
      }
    });
    return groups;
  }

  private onRuleEvent(event: RuleEvent): void {
    if (typeof event.eventSeq === 'number') {
      this.requiredSnapshotEventSeq = Math.max(this.requiredSnapshotEventSeq, event.eventSeq);
    }
    switch (event.type) {
      case RuleEventType.TileDrawn:
        this.audio.play(AudioCue.Draw);
        // 摸牌是暗手动作，只有自己摸牌时才补一声牌进托盘的滑动声
        if (event.playerId === this.selfId()) this.voice.playSystem(SystemSound.Tray, { volume: 0.32 });
        break;
      case RuleEventType.TileDiscarded:
        this.audio.play(AudioCue.Discard);
        this.playDiscardCall(event.playerId, event.tileId);
        break;
      case RuleEventType.MeldDeclared:
        this.audio.play(AudioCue.Meld);
        this.playSeatBurst(MELD_BURST_SPRITE[event.kind as MeldKind], event.playerId);
        this.voice.playAction(MELD_VOICE_ACTION[event.kind as MeldKind], this.genderOf(event.playerId));
        break;
      case RuleEventType.FlowerReplaced:
        this.audio.play(AudioCue.Draw);
        this.voice.playAction(VoiceAction.ReplaceFlower, this.genderOf(event.playerId));
        break;
      case RuleEventType.HandWon:
        debugLog('event.handWon', {
          winnerId: event.result.winnerId,
          method: event.result.winMethod,
          discarderId: event.result.discarderId ?? null,
          fan: event.result.settlement.totalFan,
          eventSeq: event.eventSeq ?? null,
        });
        this.audio.play(AudioCue.Win);
        this.playSeatBurst(ActionSprite.Win, event.result.winnerId);
        this.voice.playWinDeclare(
          event.result.winMethod as WinMethod,
          this.genderOf(event.result.winnerId),
        );
        // 一炮多响会连续收到多个 hand-won 事件：每个赢家都喊胡，但庆功音乐每局只播一次
        if (this.winJingleRoundId !== (this.snapshot?.roundId ?? null)) {
          this.winJingleRoundId = this.snapshot?.roundId ?? null;
          this.voice.playWinJingle({ delayMs: 260 });
        }
        break;
      case RuleEventType.HandDrawn:
        debugLog('event.handDrawn', { eventSeq: event.eventSeq ?? null });
        this.audio.play(AudioCue.Pass);
        break;
      default:
        break;
    }
  }

  /** 出牌喊牌：按玩家性别播放牌面语音，并叠加一张牌落桌的轻响 */
  private playDiscardCall(playerId: string, tileId: string): void {
    const face = parseTileId(tileId).face;
    const gender = this.genderOf(playerId);
    if (!isFlowerFace(face)) this.voice.playFace(face, gender);
    this.voice.playTileDrop({ delayMs: 60 });
  }

  /** 自己的语音音色：正常流程必须选过性别，未选只可能来自调试入口，回退男声 */
  private selfGender(): PlayerGender {
    return this.playerGender ?? PlayerGender.Male;
  }

  /** 玩家语音音色：自己用设置里的性别，联机其他玩家用大厅下发的性别，本地机器人按座位交替 */
  private genderOf(playerId: string): PlayerGender {
    if (playerId === this.selfId()) return this.selfGender();
    const fromLobby = this.lobbyState?.players.find((player) => player.id === playerId)?.gender;
    if (fromLobby) return fromLobby;
    const seat = this.snapshot?.view.playerOrder.indexOf(playerId) ?? 0;
    return SEAT_GENDERS[Math.max(0, seat - 1) % SEAT_GENDERS.length] ?? PlayerGender.Male;
  }

  /** 按玩家相对座位播放操作字牌弹出动画（自己/下家/对家/上家） */
  private playSeatBurst(sprite: ActionSprite, playerId: string): void {
    const view = this.snapshot?.view;
    if (!view) return;
    const viewerIdx = view.playerOrder.indexOf(view.viewerId);
    const playerIdx = view.playerOrder.indexOf(playerId);
    if (viewerIdx < 0 || playerIdx < 0) return;
    this.hud.playActionBurst(sprite, (playerIdx - viewerIdx + 4) % 4);
  }

  private isFinished(): boolean {
    if (this.roundAborted) return true;
    const view = this.snapshot?.view;
    return !view || Boolean(view.winResult || view.drawResult) || view.phase === RoundPhase.Finished;
  }

  private queuePump(): void {
    if (this.disposed) return;
    if (this.pumping) {
      this.pumpAgain = true;
      return;
    }
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.disposed) return;
    this.pumping = true;
    const token = this.roundToken;
    try {
      let guard = 0;
      while (guard < 6000) {
        guard += 1;
        if (token !== this.roundToken || this.disposed) break;
        if (this.isFinished()) break;
        if (this.pending) break;
        const plannedSnapshot = this.snapshot;
        const plannedRoundId = plannedSnapshot?.roundId ?? null;
        const plannedEventSeq = plannedSnapshot?.lastEventSeq ?? null;
        const step = this.planNextStep();
        if (!step) break;
        if (step.delayMs > 0) await sleep(step.delayMs);
        if (token !== this.roundToken || this.disposed) break;
        if (this.pending) break;
        const currentSnapshot = this.snapshot;
        const snapshotChanged =
          (currentSnapshot?.roundId ?? null) !== plannedRoundId ||
          (currentSnapshot?.lastEventSeq ?? null) !== plannedEventSeq;
        const waitingForEventSeq =
          this.mode === AppMode.Remote &&
          (!currentSnapshot || currentSnapshot.lastEventSeq < this.requiredSnapshotEventSeq);
        if (snapshotChanged || waitingForEventSeq) {
          continue;
        }
        await this.executeAction(step.input, step.source);
      }
    } finally {
      this.pumping = false;
      if (this.pumpAgain) {
        this.pumpAgain = false;
        if (!this.disposed && this.snapshot && !this.isFinished() && !this.pending) {
          void this.pump();
        }
      }
    }
  }

  private planNextStep(): PlannedStep | null {
    if (this.mode === AppMode.Remote) return this.planRemoteSelfStep();
    if (this.botsPaused) return null;
    const snap = this.snapshot;
    if (!snap) return null;
    const local = this.localGateway;
    if (!local) return null;
    const view = snap.view;
    if (view.winResult || view.drawResult || view.phase === RoundPhase.Finished) return null;
    const la = view.legalActions;

    if (view.phase === RoundPhase.Claim) {
      if (la.claimOptions.length > 0) return null; // 等待玩家选择吃碰杠胡或过
      if (la.canPassClaim) {
        return { input: { type: ClientActionType.PassClaim, playerId: this.selfId() }, delayMs: 0, source: ActionSource.Auto };
      }
      for (const pid of view.playerOrder) {
        if (pid === this.selfId()) continue;
        const pv = local.getPlayerView(pid);
        if (pv.phase !== RoundPhase.Claim) continue;
        const decision = decideBotClaim(pv, this.settings.botLevel);
        if (!decision) continue;
        const input = { ...decision, playerId: pid } as HumanActionInput;
        return {
          input,
          delayMs: decision.type === ClientActionType.PassClaim ? 0 : 460,
          source: ActionSource.Bot,
        };
      }
      return null;
    }

    if (view.activePlayerId === this.selfId()) {
      if (la.canReplaceFlower) {
        return { input: { type: ClientActionType.ReplaceFlower, playerId: this.selfId() }, delayMs: 220, source: ActionSource.Auto };
      }
      if (la.canDrawReplacement) {
        return { input: { type: ClientActionType.DrawReplacement, playerId: this.selfId() }, delayMs: 240, source: ActionSource.Auto };
      }
      if (la.canDraw) {
        return { input: { type: ClientActionType.Draw, playerId: this.selfId() }, delayMs: 230, source: ActionSource.Auto };
      }
      if (view.phase === RoundPhase.Flower && la.canDiscardFlower) {
        return { input: { type: ClientActionType.DiscardFlower, playerId: this.selfId() }, delayMs: 220, source: ActionSource.Auto };
      }
      if (snap.declaredTing?.includes(this.selfId())) {
        if (la.selfDrawAnalysis) return null; // 已听牌：等待玩家点击「自摸」
        const drawn = view.lastDrawnTileId;
        if (view.phase === RoundPhase.Discard && drawn && la.discardTileIds.includes(drawn)) {
          return { input: { type: ClientActionType.Discard, playerId: this.selfId(), tileId: drawn }, delayMs: 280, source: ActionSource.Auto };
        }
        return null;
      }
      if (la.selfDrawAnalysis && la.discardTileIds.length === 0) {
        return { input: { type: ClientActionType.DeclareSelfDraw, playerId: this.selfId() }, delayMs: 320, source: ActionSource.Auto };
      }
      if (la.canPassClaim) {
        return { input: { type: ClientActionType.PassClaim, playerId: this.selfId() }, delayMs: 0, source: ActionSource.Auto };
      }
      return null;
    }

    const active = view.activePlayerId;
    const bv = local.getPlayerView(active);
    const decision = decideBotTurn(bv, this.settings.botLevel);
    if (!decision) return null;
    const input = { ...decision, playerId: active } as HumanActionInput;
    let delayMs = 380;
    if (
      decision.type === ClientActionType.Draw ||
      decision.type === ClientActionType.DrawReplacement ||
      decision.type === ClientActionType.ReplaceFlower
    ) {
      delayMs = 240;
    } else if (decision.type === ClientActionType.Discard) {
      delayMs = 430;
    } else if (decision.type === ClientActionType.DeclareSelfDraw) {
      delayMs = 520;
    } else if (decision.type === ClientActionType.PassClaim) {
      delayMs = 0;
    }
    return { input, delayMs, source: ActionSource.Bot };
  }

  /** 联机模式只自动提交自己座位的机械动作（摸牌/补花/过），绝不代打其他玩家。 */
  private planRemoteSelfStep(): PlannedStep | null {
    const snap = this.snapshot;
    if (!snap) return null;
    // 首次随机定风弹窗关闭前不自动提交摸牌等机械动作
    if (this.windRevealRoundId === snap.roundId) return null;
    if (snap.lastEventSeq < this.requiredSnapshotEventSeq) return null;
    const view = snap.view;
    if (view.winResult || view.drawResult || view.phase === RoundPhase.Finished) return null;
    const la = view.legalActions;
    const selfId = view.viewerId;

    if (view.phase === RoundPhase.Claim) {
      if (la.claimOptions.length > 0) return null;
      if (la.canPassClaim) {
        return { input: { type: ClientActionType.PassClaim, playerId: selfId }, delayMs: 0, source: ActionSource.Auto };
      }
      return null;
    }
    if (view.activePlayerId !== selfId) return null;

    if (la.canReplaceFlower) {
      return { input: { type: ClientActionType.ReplaceFlower, playerId: selfId }, delayMs: 180, source: ActionSource.Auto };
    }
    if (la.canDrawReplacement) {
      return { input: { type: ClientActionType.DrawReplacement, playerId: selfId }, delayMs: 180, source: ActionSource.Auto };
    }
    if (la.canDraw) {
      return { input: { type: ClientActionType.Draw, playerId: selfId }, delayMs: 180, source: ActionSource.Auto };
    }
    if (view.phase === RoundPhase.Flower && la.canDiscardFlower) {
      return { input: { type: ClientActionType.DiscardFlower, playerId: selfId }, delayMs: 180, source: ActionSource.Auto };
    }
    if (snap.declaredTing?.includes(selfId)) {
      if (la.selfDrawAnalysis) return null; // 已听牌：等待玩家点击「自摸」
      const drawn = view.lastDrawnTileId;
      if (view.phase === RoundPhase.Discard && drawn && la.discardTileIds.includes(drawn)) {
        return { input: { type: ClientActionType.Discard, playerId: selfId, tileId: drawn }, delayMs: 240, source: ActionSource.Auto };
      }
      return null;
    }
    if (la.selfDrawAnalysis && la.discardTileIds.length === 0) {
      return { input: { type: ClientActionType.DeclareSelfDraw, playerId: selfId }, delayMs: 240, source: ActionSource.Auto };
    }
    if (la.canPassClaim) {
      return { input: { type: ClientActionType.PassClaim, playerId: selfId }, delayMs: 0, source: ActionSource.Auto };
    }
    return null;
  }

  private async executeAction(input: HumanActionInput, source: ActionSource): Promise<boolean> {
    if (!this.snapshot) return false;
    const action = makeClientAction(input, this.snapshot);
    if (this.windRevealRoundId === action.roundId) {
      debugLog('session.windReveal.actionDuringOpen', {
        roundId: action.roundId,
        type: action.type,
        playerId: action.playerId,
        source,
      });
    }
    this.logAction(action, source);
    const result = await this.gateway.submit(action);
    if (
      result.ok &&
      typeof result.eventSeq === 'number' &&
      action.roundId === this.snapshot?.roundId
    ) {
      this.requiredSnapshotEventSeq = Math.max(this.requiredSnapshotEventSeq, result.eventSeq);
    }
    if (!result.ok) {
      debugLog('action.failed', {
        type: input.type,
        playerId: input.playerId,
        roundId: action.roundId,
        code: result.error?.code ?? null,
        message: result.error?.message ?? null,
        roundAborted: this.roundAborted,
      });
    }
    if (!result.ok && !this.roundAborted) {
      this.hud.showToast(result.error?.message ? `操作失败：${result.error.message}` : '操作未被规则允许', ToastTone.Error);
      this.audio.play(AudioCue.Error);
      this.voice.playBonk();
    }
    return result.ok;
  }

  private logAction(action: ClientAction, source: ActionSource): void {
    const snap = this.snapshot;
    if (!snap) return;
    const previewAction = {
      ...action,
      option:
        action.option && action.option.kind === ClaimKind.Win
          ? { kind: ClaimKind.Win, analysis: { total: action.option.analysis.total } }
          : action.option,
    };
    const env = this.port.emit('action', {
      roomId: snap.roomId,
      roundId: action.roundId,
      baseEventSeq: action.baseEventSeq,
      action,
    });
    const role = roleLabel(snap, action.playerId);
    const summary = `[${role}] ${describeAction(action)}${source === ActionSource.Human ? '' : ` · ${source === ActionSource.Bot ? '自动' : '托管'}`}`;
    this.hud.appendPortEntry({
      seq: env.seq,
      type: 'action',
      summary,
      json: JSON.stringify({
        v: env.v,
        type: 'action',
        seq: env.seq,
        payload: {
          roomId: snap.roomId,
          roundId: action.roundId,
          baseEventSeq: action.baseEventSeq,
          action: previewAction,
        },
      }),
    });
  }

  private hoverPreview(tileIds: readonly string[]): Pick<ActionButton, 'onHoverChange'> {
    const ids = [...tileIds];
    return {
      onHoverChange: (hovering: boolean) => {
        if (hovering) this.scene.setClaimPreview(ids);
        else this.scene.clearClaimPreview();
      },
    };
  }

  private declareTing(): void {
    debugLog('ting.declare.click', {
      roundId: this.snapshot?.roundId ?? null,
      eventSeq: this.snapshot?.lastEventSeq ?? null,
      pending: this.pending,
      finished: this.isFinished(),
      tingSubmitPending: this.tingSubmitPending,
      claimResponded: Boolean(this.snapshot?.view.claimWindow?.hasResponded),
    });
    if (!this.snapshot || this.pending || this.isFinished() || this.tingSubmitPending) return;
    if (this.snapshot.view.claimWindow?.hasResponded) return;
    this.tingSubmitPending = true;
    void this.submitHumanAction({ type: ClientActionType.DeclareTing, playerId: this.selfId() }).finally(() => {
      this.tingSubmitPending = false;
      if (this.snapshot) this.syncHud();
    });
  }

  private handleTileTap(tileId: string): void {
    if (!this.snapshot || this.pending || this.isFinished()) return;
    const view = this.snapshot.view;
    const canDiscard =
      view.phase === RoundPhase.Discard &&
      view.activePlayerId === this.selfId() &&
      view.legalActions.discardTileIds.includes(tileId);
    if (!canDiscard) return;
    if (this.selectedTileId === tileId) {
      // 第二次点击已选中的牌：直接打出
      this.selectedTileId = null;
      void this.submitHumanAction({ type: ClientActionType.Discard, playerId: this.selfId(), tileId });
      return;
    }
    this.selectedTileId = tileId;
    this.audio.play(AudioCue.Select);
    this.voice.playSystem(SystemSound.UiSelect);
    this.syncScene(true);
    this.syncHud();
  }

  private handleTableTap(): void {
    if (!this.snapshot || this.pending) return;
    if (this.selectedTileId) {
      const view = this.snapshot.view;
      if (
        view.phase === RoundPhase.Discard &&
        view.activePlayerId === this.selfId() &&
        view.legalActions.discardTileIds.includes(this.selectedTileId)
      ) {
        void this.submitHumanAction({ type: ClientActionType.Discard, playerId: this.selfId(), tileId: this.selectedTileId });
      }
    }
  }

  private handleDiscardDrop(tileId: string): void {
    if (!this.snapshot || this.pending) return;
    const view = this.snapshot.view;
    if (
      view.phase !== RoundPhase.Discard ||
      view.activePlayerId !== this.selfId() ||
      !view.legalActions.discardTileIds.includes(tileId)
    ) {
      return;
    }
    this.selectedTileId = null;
    void this.submitHumanAction({ type: ClientActionType.Discard, playerId: this.selfId(), tileId });
  }

  private discardSelected(): void {
    if (!this.snapshot || this.pending || !this.selectedTileId) return;
    const view = this.snapshot.view;
    if (
      view.phase === RoundPhase.Discard &&
      view.activePlayerId === this.selfId() &&
      view.legalActions.discardTileIds.includes(this.selectedTileId)
    ) {
      void this.submitHumanAction({ type: ClientActionType.Discard, playerId: this.selfId(), tileId: this.selectedTileId });
    }
  }

  private submitClaim(option: McrClaimOption): void {
    const snap = this.snapshot;
    if (!snap) return;
    const type: ClientActionType =
      option.kind === ClaimKind.Win && snap.view.claimWindow?.kind === ClaimWindowKind.AddedKong
        ? ClientActionType.ClaimAddedKongWin
        : ClientActionType.ClaimDiscard;
    void this.submitHumanAction({ type, playerId: this.selfId(), option });
  }

  private passClaim(): void {
    void this.submitHumanAction({ type: ClientActionType.PassClaim, playerId: this.selfId() });
  }

  private async submitHumanAction(input: HumanActionInput): Promise<void> {
    if (this.pending || this.isFinished()) {
      debugLog('action.blocked', {
        type: input.type,
        pending: this.pending,
        finished: this.isFinished(),
        roundId: this.snapshot?.roundId ?? null,
        roundAborted: this.roundAborted,
        route: this.currentRoute,
      });
      return;
    }
    if (
      this.mode === AppMode.Remote &&
      this.snapshot &&
      this.snapshot.lastEventSeq < this.requiredSnapshotEventSeq
    ) {
      debugLog('action.blocked.sync', {
        type: input.type,
        lastEventSeq: this.snapshot.lastEventSeq,
        requiredEventSeq: this.requiredSnapshotEventSeq,
        roundId: this.snapshot.roundId,
      });
      return;
    }
    this.pending = true;
    this.scene.clearClaimPreview();
    const wasDiscard =
      input.type === ClientActionType.Discard ||
      input.type === ClientActionType.ClaimDiscard ||
      input.type === ClientActionType.ClaimAddedKongWin ||
      input.type === ClientActionType.PassClaim;
    if (wasDiscard) this.selectedTileId = null;
    this.syncScene(false);
    this.syncHud();
    try {
      const ok = await this.executeAction(input, ActionSource.Human);
      if (ok && input.type === ClientActionType.DeclareTing) {
        this.hud.showToast(`已宣言听牌 · 和牌 +${TING_BONUS_FAN} 番`);
      }
    } finally {
      this.pending = false;
      if (this.snapshot) {
        this.syncScene(true);
        this.syncHud();
      }
      this.queuePump();
    }
  }

  private syncScene(animate: boolean): void {
    const snap = this.snapshot;
    if (!snap) return;
    const view = snap.view;
    const selfDeclared = Boolean(snap.declaredTing?.includes(this.selfId()));
    const canDiscard =
      !this.roundAborted &&
      view.phase === RoundPhase.Discard &&
      view.activePlayerId === this.selfId() &&
      !view.winResult &&
      !view.drawResult &&
      !selfDeclared;
    const discardable = new Set<string>(canDiscard ? view.legalActions.discardTileIds : []);
    const discardTingIds = this.pending ? new Set<string>() : this.getDiscardTingIds(snap);
    this.scene.applySnapshot(
      snap,
      {
        selectableIds: discardable,
        draggableIds: new Set(discardable),
        selectedId: this.selectedTileId,
        discardTingIds,
      },
      animate,
    );
  }

  private syncHud(): void {
    const snap = this.snapshot;
    if (!snap) return;
    const view = snap.view;
    const la = view.legalActions;
    const finished = this.isFinished();
    const buttons: ActionButton[] = [];
    const tileButtons: ActionButton[] = [];
    let hint = '';
    let turnText = '';
    let notice = '';
    applyFanGate(Boolean(snap.roomSettings?.requireEightFan));
    const selfId = this.selfId();
    const selfDeclared = Boolean(snap.declaredTing?.includes(selfId));

    const humanClaim =
      view.phase === RoundPhase.Claim && la.claimOptions.length > 0 && !finished;

    if (finished) {
      const matchEnded = Boolean(snap.matchEnded);
      turnText = this.roundAborted ? '本局中止' : matchEnded ? '整盘结束' : '本局结束';
      hint = this.roundAborted
        ? '有玩家离开，本局已中止；可在牌桌上点击「开始 / 准备」开启新一局'
        : matchEnded
          ? '整盘结束 · 点击「确认」关闭结算后，再点击「开始 / 准备」开启新一盘（换风调座）'
          : '点击「确认」关闭结算后，再点击「开始 / 准备」进入下一局';
    } else if (humanClaim) {
      turnText = '请响应';
      hint = selfDeclared
        ? '已听牌 · 点击「胡」和牌，或点击「过」'
        : this.chiMenuOpen
          ? '选择一种吃法，或点击「取消」'
          : '点击手牌上方的操作字选择吃 / 碰 / 杠 / 胡，或点击「过」';
      if (!la.claimOptions.some((o) => o.kind === ClaimKind.Win)) {
        notice = this.computeClaimNotice(snap);
      }
      const claimedFace = this.resolveClaimedFace(snap);
      const options = [...la.claimOptions].sort((a, b) => rankClaim(a) - rankClaim(b));
      const seen = new Set<string>();
      const chowOptions: Array<{ option: McrClaimOption; faces: string[] }> = [];
      options.forEach((option, index) => {
        const faces = this.claimFaces(option, claimedFace);
        const dedupeKey = `${option.kind}:${faces.join(',')}`;
        if (seen.has(dedupeKey)) return;
        seen.add(dedupeKey);
        if (option.kind === ClaimKind.Chow) {
          chowOptions.push({ option, faces });
          return;
        }
        const label =
          option.kind === ClaimKind.Win ? '胡' : option.kind === ClaimKind.Kong ? '杠' : '碰';
        const tone =
          option.kind === ClaimKind.Win
            ? ActionTone.Win
            : option.kind === ClaimKind.Kong
              ? ActionTone.Danger
              : ActionTone.Amber;
        const sprite =
          option.kind === ClaimKind.Win
            ? ActionSprite.Win
            : option.kind === ClaimKind.Kong
              ? ActionSprite.Kong
              : ActionSprite.Pung;
        buttons.push({
          key: `claim-${option.kind}-${index}`,
          label,
          sprite,
          tone,
          ...(option.kind === ClaimKind.Win ? {} : this.hoverPreview(option.handTileIds)),
          onClick: () => this.submitClaim(option),
        });
      });
      if (chowOptions.length === 1) {
        const entry = chowOptions[0];
        buttons.push({
          key: 'claim-chow-0',
          label: '吃',
          sprite: ActionSprite.Chi,
          tone: ActionTone.Primary,
          ...this.hoverPreview(entry.option.handTileIds),
          onClick: () => this.submitClaim(entry.option),
        });
      } else if (chowOptions.length > 1) {
        if (!this.chiMenuOpen) {
          buttons.push({
            key: 'open-chi-menu',
            label: '吃',
            sprite: ActionSprite.Chi,
            tone: ActionTone.Primary,
            onClick: () => {
              this.chiMenuOpen = true;
              this.syncHud();
            },
          });
        } else {
          chowOptions.forEach((entry, index) => {
            tileButtons.push({
              key: `chi-option-${index}`,
              label: `吃 ${entry.faces.map(faceLabel).join(' ')}`,
              tileOnly: true,
              tiles: this.tileIcons(entry.faces),
              tone: ActionTone.Primary,
              ...this.hoverPreview(entry.option.handTileIds),
              onClick: () => {
                this.chiMenuOpen = false;
                this.submitClaim(entry.option);
              },
            });
          });
          buttons.push({
            key: 'cancel-chi',
            label: '取消',
            sprite: ActionSprite.Cancel,
            tone: ActionTone.Ghost,
            onClick: () => {
              this.chiMenuOpen = false;
              this.scene.clearClaimPreview();
              this.syncHud();
            },
          });
        }
      }
      if (la.canPassClaim) {
        buttons.push({
          key: 'pass-claim',
          label: '过',
          sprite: ActionSprite.Pass,
          tone: ActionTone.Ghost,
          onClick: () => this.passClaim(),
        });
      }
    } else if (view.phase === RoundPhase.Claim) {
      turnText = selfDeclared ? '已听牌' : '等待响应';
      hint = selfDeclared
        ? '已听牌 · 等待响应结果…'
        : la.canPassClaim
          ? '等待其他玩家响应…'
          : '等待响应结果…';
    } else if (view.activePlayerId === this.selfId()) {
      if (
        view.phase === RoundPhase.Draw ||
        view.phase === RoundPhase.Replacement ||
        view.phase === RoundPhase.Flower
      ) {
        turnText = selfDeclared ? '已听牌 · 摸牌中' : '轮到你摸牌';
        hint = selfDeclared ? '已听牌 · 摸什么打什么' : '正在摸牌 / 补花…';
      } else {
        const selected = this.selectedTileId;
        const selectedFace = selected ? parseTileId(selected).face : null;
        if (selfDeclared) {
          turnText = '已听牌';
          hint = la.selfDrawAnalysis ? '已听牌 · 点击「自摸」和牌' : '已听牌 · 摸什么打什么';
        } else {
          turnText = selectedFace ? `已选 ${faceLabel(selectedFace)}` : '轮到你出牌';
          hint = selected
            ? '再次点击该牌、点击「打出」或把牌拖到出牌区'
            : '点击手牌选中，再点一次直接打出（也可拖到出牌区）';
        }
        if (!selfDeclared && selected && selectedFace) {
          buttons.push({
            key: 'discard',
            label: '打出',
            tiles: this.tileIcons([selectedFace]),
            tone: ActionTone.Primary,
            disabled: !la.discardTileIds.includes(selected),
            onClick: () => this.discardSelected(),
          });
        }
        if (la.selfDrawAnalysis) {
          buttons.push({
            key: 'self-draw',
            label: '自摸',
            sprite: ActionSprite.Win,
            tone: ActionTone.Win,
            onClick: () => {
              void this.submitHumanAction({ type: ClientActionType.DeclareSelfDraw, playerId: this.selfId() });
            },
          });
        }
        if (!selfDeclared) {
          la.concealedKongOptions.forEach((opt, idx) => {
            buttons.push({
              key: `concealed-kong-${idx}`,
              label: '暗杠',
              sprite: ActionSprite.Kong,
              tone: ActionTone.Amber,
              ...this.hoverPreview(opt.tileIds),
              onClick: () => {
                void this.submitHumanAction({
                  type: ClientActionType.DeclareConcealedKong,
                  playerId: this.selfId(),
                  tileIds: [...opt.tileIds],
                });
              },
            });
          });
          la.addedKongOptions.forEach((opt, idx) => {
            const melds = view.melds[this.selfId()] ?? [];
            const meld = melds[opt.meldIndex];
            const meldIds = meld && 'tiles' in meld ? meld.tiles.map((tile) => tile.id) : [];
            buttons.push({
              key: `added-kong-${idx}`,
              label: '加杠',
              sprite: ActionSprite.Kong,
              tone: ActionTone.Amber,
              ...this.hoverPreview([opt.tileId, ...meldIds]),
              onClick: () => {
                void this.submitHumanAction({
                  type: ClientActionType.DeclareAddedKong,
                  playerId: this.selfId(),
                  meldIndex: opt.meldIndex,
                  tileId: opt.tileId,
                });
              },
            });
          });
        }
      }
    } else {
      turnText = selfDeclared ? '已听牌' : `等待 ${roleLabel(snap, view.activePlayerId)}`;
      hint = selfDeclared
        ? `已听牌 · 等待 ${roleLabel(snap, view.activePlayerId)} 行动…`
        : `等待 ${roleLabel(snap, view.activePlayerId)} 行动…`;
    }

    const roundWind = WIND_CHARS[view.roundWind] ?? '东';
    const requireEight = Boolean(snap.roomSettings?.requireEightFan);
    const engineLabel = this.mode === AppMode.Remote ? '联机服务端' : '本地规则引擎';
    const modeText = `${engineLabel} · ${snap.rulesetId} · 圈风${roundWind} · ${requireEight ? '8番起胡' : '不足8番可胡'}`;
    const tingHints = this.getTingHints(snap);
    const selectedTileId = this.selectedTileId;
    const discardTingWaits =
      !this.pending && selectedTileId && this.getDiscardTingIds(snap).has(selectedTileId)
        ? this.getDiscardTingWaits(snap, selectedTileId)
        : [];
    const discardTingHints: TingDiscardHintView[] =
      selectedTileId && discardTingWaits.length > 0
        ? [{ tileId: selectedTileId, waits: discardTingWaits }]
        : [];
    const discardTingAnchor =
      selectedTileId && discardTingHints.length > 0
        ? this.scene.getTileCanvasPosition(selectedTileId)
        : null;
    const handBounds = this.scene.getHandRowBounds();
    const myDiscardTurn =
      !finished &&
      !selfDeclared &&
      view.phase === RoundPhase.Discard &&
      view.activePlayerId === selfId;
    // 响应窗口里只要没有可选的吃碰杠胡，仍保持「听」按钮常驻（响应已提交时仅禁用），
    // 避免每次别家出牌时「听」字反复消失/重建造成闪烁。
    const waitingTing = isTingPhaseAllowed(view) && tingHints.length > 0;
    const tingDisabled = Boolean(view.claimWindow?.hasResponded);
    const actionVisible = buttons.length > 0 || tileButtons.length > 0 || this.pending || Boolean(notice);
    const showTingDeclare =
      !finished &&
      !selfDeclared &&
      !actionVisible &&
      !this.tingSubmitPending &&
      waitingTing &&
      tingHints.some((hint) => hint.qualified);
    const tingDeclareLogKey = `${showTingDeclare}:${snap.roundId}`;
    if (tingDeclareLogKey !== this.lastTingDeclareLogKey) {
      this.lastTingDeclareLogKey = tingDeclareLogKey;
      debugLog('ting.declare.visibility', {
        show: showTingDeclare,
        roundId: snap.roundId,
        eventSeq: snap.lastEventSeq,
        phase: view.phase,
        active: view.activePlayerId,
        selfId,
        selfDeclared,
        waitingTing,
        claimResponded: Boolean(view.claimWindow?.hasResponded),
        disabled: tingDisabled,
        hints: tingHints.length,
        qualified: tingHints.filter((hint) => hint.qualified).length,
        actionVisible,
        pending: this.pending,
        tingSubmitPending: this.tingSubmitPending,
      });
    }
    if (showTingDeclare) {
      // 「听」与吃 / 碰 / 杠 / 胡 共用操作按钮区，位置保持一致
      buttons.push({
        key: 'declare-ting',
        label: '听',
        sprite: ActionSprite.Ting,
        tone: ActionTone.Primary,
        title: '宣言听牌，和牌 +1 番',
        disabled: tingDisabled,
        onClick: () => this.declareTing(),
      });
    }
    const update: HudUpdate = {
      snapshot: snap,
      selectedTileId: this.selectedTileId,
      buttons,
      tileButtons,
      hint,
      turnText: this.pending ? '正在提交…' : turnText,
      modeText,
      pending: this.pending,
      anchor: this.scene.getHandAnchorPosition(),
      handLeftX: handBounds.left,
      handRightX: handBounds.right,
      handTopY: handBounds.top,
      handRowY: this.scene.getHandRowPosition().y,
      tableRightEdgeX: this.scene.getTableRightEdgePosition().x,
      tingHints,
      discardTingHints,
      discardTingAnchor,
      notice,
      myTurn: myDiscardTurn,
      seatTingMarks: this.buildSeatTingMarks(),
    };
    this.hud.setPlayerPresence(this.buildPlayerPresence());
    this.hud.update(update);
    this.syncTurnWatch(`${snap.roundId}:${snap.lastEventSeq}`, myDiscardTurn);
  }

  /** 轮到自己出牌时开始计时：先弹「轮到你出牌」动画提示，久未操作再响闹钟、播催促台词 */
  private syncTurnWatch(key: string, waiting: boolean): void {
    if (!waiting) {
      this.hud.hideTurnCue();
      if (!this.turnWatchKey) return;
      this.turnWatchKey = '';
      this.clearTurnWatch();
      return;
    }
    if (key === this.turnWatchKey) return;
    this.turnWatchKey = key;
    this.clearTurnWatch();
    this.hud.showTurnCue();
    this.turnWatchTimers = [
      window.setTimeout(() => this.voice.playSystem(SystemSound.Timer), TURN_ALERT_MS),
      window.setTimeout(() => this.voice.playLine(VoiceLine.Hurry, this.selfGender()), TURN_HURRY_MS),
    ];
  }

  private clearTurnWatch(): void {
    for (const timer of this.turnWatchTimers) window.clearTimeout(timer);
    this.turnWatchTimers = [];
  }

  /**
   * 判断“当前吃/碰/杠的这张牌，是否本来能让手牌成和牌型但不满足 8 番起胡”。
   * 规则库只返回合法的可和选项（≥8 番），这里额外做解释性诊断，避免玩家误以为漏掉了“胡”。
   */
  private computeClaimNotice(snap: GameSnapshot): string {
    const view = snap.view;
    const windowInfo = view.claimWindow;
    if (!windowInfo) return '';
    const claimedFace = this.resolveClaimedFace(snap);
    if (!claimedFace || isFlowerFace(claimedFace)) return '';
    const melds = toDeclaredMelds(view, this.selfId());
    if (!melds) return '';
    const expected = 13 - 3 * melds.length;
    if (view.ownHand.length !== expected) return '';

    const order = view.playerOrder;
    const viewerIdx = Math.max(0, order.indexOf(view.viewerId));
    const winds = [Wind.East, Wind.South, Wind.West, Wind.North] as const;
    // 门风固定按牌桌风位顺序（playerOrder 第 0~3 位 = 东、南、西、北），不随庄家变化
    const seatWind = winds[viewerIdx] ?? Wind.East;
    const source =
      windowInfo.kind === ClaimWindowKind.AddedKong ? WinEventSource.RobbedKong : WinEventSource.Discard;
    try {
      const res = analyzeMcrHand({
        concealedTilesBeforeWin: view.ownHand.map((t) => t.face as McrStructureTile),
        declaredMelds: melds,
        winningTile: claimedFace as McrStructureTile,
        roundWind: view.roundWind as Wind,
        seatWind,
        event: { source, flowerCount: view.ownFlowers.length },
      });
      if (res.ok) {
        return '检测到可和牌牌型但规则库未给出「胡」选项，请保留局面反馈排查';
      }
      if (res.reason === AnalysisRejectReason.BelowMinimum) {
        return source === WinEventSource.RobbedKong
          ? '牌型已成，但不足 8 番起胡（仅抢杠可按当前番数判断）'
          : '牌型已成，但番数不足 8 番起胡，所以只能选择吃 / 碰 / 杠或过';
      }
    } catch {
      // 忽略诊断异常，不影响正常操作
    }
    return '';
  }

  private getTingHints(snap: GameSnapshot): TingHintView[] {
    const view = snap.view;
    if (this.roundAborted || view.phase === RoundPhase.Finished || view.winResult || view.drawResult) {
      this.declaredTingHints = [];
      return [];
    }
    const key = `${snap.roundId}:${snap.lastEventSeq}:${snap.declaredTing?.join(',') ?? ''}:${view.ownHand.map((t) => t.id).join(',')}:${view.ownFlowers.length}`;
    if (key !== this.tingCacheKey) {
      this.tingCacheKey = key;
      this.tingCache = this.computeTingHints(snap);
    }
    const selfDeclared = Boolean(snap.declaredTing?.includes(this.selfId()));
    if (selfDeclared) {
      // 已宣言听牌：手牌固定不再变化，即使摸牌后短暂变成 14 张也要保留灯泡与听牌提示直到本局结束
      if (this.tingCache.length > 0) this.declaredTingHints = this.tingCache;
      return this.tingCache.length > 0 ? this.tingCache : this.declaredTingHints;
    }
    this.declaredTingHints = [];
    return this.tingCache;
  }

  private computeTingHints(snap: GameSnapshot): TingHintView[] {
    const view = snap.view;
    if (view.winResult || view.drawResult) return [];
    applyFanGate(Boolean(snap.roomSettings?.requireEightFan));
    const selfDeclared = Boolean(snap.declaredTing?.includes(this.selfId()));
    const humanMelds = toDeclaredMelds(view, this.selfId());
    if (!humanMelds) return [];
    const expected = 13 - 3 * humanMelds.length;
    const concealed = [...view.ownHand];
    if (selfDeclared && concealed.length === expected + 1) {
      // 已听牌后摸入的牌会被自动打出，计算听牌提示时按未摸牌前的 13 张手牌判断
      const drawnIdx = view.lastDrawnTileId
        ? concealed.findIndex((tile) => tile.id === view.lastDrawnTileId)
        : -1;
      if (drawnIdx >= 0) concealed.splice(drawnIdx, 1);
    }
    if (concealed.length !== expected) return [];

    const visible: McrStructureTile[] = [];
    const pushVisible = (face: string): void => {
      if (!isFlowerFace(face)) visible.push(face as McrStructureTile);
    };
    for (const t of view.discardPile) pushVisible(t.face);
    for (const pid of view.playerOrder) {
      if (pid === this.selfId()) continue;
      for (const meld of view.melds[pid] ?? []) {
        if ('tiles' in meld) {
          for (const t of meld.tiles) pushVisible(t.face);
        }
      }
    }

    const concealedFaces = concealed.map((t) => t.face as McrStructureTile);
    try {
      const progress = analyzeMcrHandProgress({
        concealedTiles: concealedFaces,
        declaredMelds: humanMelds,
        visibleTiles: visible,
      });
      if (!progress.ok || progress.nextAction !== ProgressAction.Draw || progress.shanten !== 0) return [];
      const waits = progress.effectiveTiles.filter((t) => t.resultingShanten === -1);
      if (!waits.length) return [];

      const order = view.playerOrder;
      const viewerIdx = Math.max(0, order.indexOf(view.viewerId));
      const winds = [Wind.East, Wind.South, Wind.West, Wind.North] as const;
      const seatWind = winds[viewerIdx] ?? Wind.East;

      return waits.map((w) => {
        let fanText = '未成 8 番';
        let qualified = false;
        try {
          const analysis = analyzeMcrHand({
            concealedTilesBeforeWin: concealedFaces,
            declaredMelds: humanMelds,
            winningTile: w.tile,
            roundWind: view.roundWind as Wind,
            seatWind,
            event: { source: WinEventSource.Discard, flowerCount: view.ownFlowers.length },
          });
          if (analysis.ok) {
            qualified = true;
            const bonus = selfDeclared ? TING_BONUS_FAN : 0;
            fanText = `${analysis.analysis.total + bonus} 番`;
          }
        } catch {
          // 忽略算番异常，保留基础提示
        }
        const face = w.tile as string;
        return {
          face,
          src: this.thumbForFace(face),
          fanText,
          remaining: w.remainingCopies,
          qualified,
        };
      });
    } catch {
      return [];
    }
  }

  /** 打出一张即可听牌的手牌 ID 集合：仅在轮到自己出牌且手牌数为 13 - 3×副露 + 1 时计算 */
  private getDiscardTingIds(snap: GameSnapshot): Set<string> {
    this.syncDiscardTingCache(snap);
    return new Set(this.discardTingTileIds);
  }

  /** 某张可打出即听牌的手牌对应的可和牌张与番数（仅点击选中时按需算番，避免整手牌全量算番） */
  private getDiscardTingWaits(snap: GameSnapshot, tileId: string): TingHintView[] {
    this.syncDiscardTingCache(snap);
    if (!this.discardTingTileIds.has(tileId)) return [];
    const cached = this.discardTingHintsByTileId.get(tileId);
    if (cached) return cached;
    const view = snap.view;
    const tile = view.ownHand.find((item) => item.id === tileId);
    if (!tile) return [];
    const waits = this.discardTingWaitsByFace.get(tile.face);
    if (!waits || waits.length === 0) return [];
    const melds = toDeclaredMelds(view, this.selfId());
    if (!melds) return [];
    applyFanGate(Boolean(snap.roomSettings?.requireEightFan));
    const concealedFaces = view.ownHand
      .filter((item) => item.id !== tileId)
      .map((item) => item.face as McrStructureTile);
    const order = view.playerOrder;
    const viewerIdx = Math.max(0, order.indexOf(view.viewerId));
    const winds = [Wind.East, Wind.South, Wind.West, Wind.North] as const;
    const seatWind = winds[viewerIdx] ?? Wind.East;
    const hints: TingHintView[] = waits.map((wait) => {
      let fanText = '未成 8 番';
      let qualified = false;
      try {
        const analysis = analyzeMcrHand({
          concealedTilesBeforeWin: concealedFaces,
          declaredMelds: melds,
          winningTile: wait.face as McrStructureTile,
          roundWind: view.roundWind as Wind,
          seatWind,
          event: { source: WinEventSource.Discard, flowerCount: view.ownFlowers.length },
        });
        if (analysis.ok) {
          qualified = true;
          fanText = `${analysis.analysis.total} 番`;
        }
      } catch {
        // 忽略算番异常，保留基础提示
      }
      return {
        face: wait.face,
        src: this.thumbForFace(wait.face),
        fanText,
        remaining: wait.remaining,
        qualified,
      };
    });
    this.discardTingHintsByTileId.set(tileId, hints);
    return hints;
  }

  private syncDiscardTingCache(snap: GameSnapshot): void {
    const view = snap.view;
    const selfId = this.selfId();
    const selfDeclared = Boolean(snap.declaredTing?.includes(selfId));
    if (
      this.roundAborted ||
      this.isFinished() ||
      view.winResult ||
      view.drawResult ||
      selfDeclared ||
      view.phase !== RoundPhase.Discard ||
      view.activePlayerId !== selfId
    ) {
      this.discardTingCacheKey = '';
      this.discardTingTileIds = new Set();
      this.discardTingWaitsByFace = new Map();
      this.discardTingHintsByTileId = new Map();
      return;
    }
    const key = [
      snap.roundId,
      snap.lastEventSeq,
      selfId,
      view.viewerId,
      view.ownHand.map((tile) => `${tile.id}:${tile.face}`).join(','),
      view.ownFlowers.length,
      JSON.stringify(view.melds[selfId] ?? []),
      view.legalActions.discardTileIds.join(','),
      view.roundWind,
      view.playerOrder.join(','),
      snap.roomSettings?.requireEightFan ? '1' : '0',
    ].join('|');
    if (key === this.discardTingCacheKey) return;
    this.discardTingCacheKey = key;
    this.discardTingTileIds = new Set();
    this.discardTingWaitsByFace = new Map();
    this.discardTingHintsByTileId = new Map();
    this.computeDiscardTingAnalysis(snap);
  }

  private computeDiscardTingAnalysis(snap: GameSnapshot): void {
    const view = snap.view;
    const requireEight = Boolean(snap.roomSettings?.requireEightFan);
    applyFanGate(requireEight);
    const selfId = this.selfId();
    const melds = toDeclaredMelds(view, selfId);
    if (!melds) return;
    const expected = 13 - 3 * melds.length;
    const hand = view.ownHand;
    if (hand.length !== expected + 1) return;
    const discardIds = new Set(view.legalActions.discardTileIds);
    if (discardIds.size === 0) return;

    const visible: McrStructureTile[] = [];
    const pushVisible = (face: string): void => {
      if (!isFlowerFace(face)) visible.push(face as McrStructureTile);
    };
    for (const tile of view.discardPile) pushVisible(tile.face);
    for (const pid of view.playerOrder) {
      if (pid === selfId) continue;
      for (const meld of view.melds[pid] ?? []) {
        if ('tiles' in meld) {
          for (const tile of meld.tiles) pushVisible(tile.face);
        }
      }
    }

    const order = view.playerOrder;
    const viewerIdx = Math.max(0, order.indexOf(view.viewerId));
    const winds = [Wind.East, Wind.South, Wind.West, Wind.North] as const;
    const seatWind = winds[viewerIdx] ?? Wind.East;

    // 相同牌面的不同张打出后结果一致，按牌面缓存避免重复分析
    const qualifiedByFace = new Map<string, boolean>();
    for (const tile of hand) {
      if (!discardIds.has(tile.id)) continue;
      let qualified = qualifiedByFace.get(tile.face);
      if (qualified === undefined) {
        const concealedFaces = hand
          .filter((t) => t.id !== tile.id)
          .map((t) => t.face as McrStructureTile);
        const visibleAfter = [...visible, tile.face as McrStructureTile];
        let waits: Array<{ face: string; remaining: number }> = [];
        qualified = false;
        try {
          const progress = analyzeMcrHandProgress({
            concealedTiles: concealedFaces,
            declaredMelds: melds,
            visibleTiles: visibleAfter,
          });
          if (progress.ok && progress.nextAction === ProgressAction.Draw && progress.shanten === 0) {
            waits = progress.effectiveTiles
              .filter((t) => t.resultingShanten === -1)
              .map((t) => ({ face: t.tile as string, remaining: t.remainingCopies }));
          }
        } catch {
          waits = [];
        }
        if (waits.length > 0) {
          this.discardTingWaitsByFace.set(tile.face, waits);
          if (!requireEight) {
            qualified = true;
          } else {
            for (const wait of waits) {
              try {
                const analysis = analyzeMcrHand({
                  concealedTilesBeforeWin: concealedFaces,
                  declaredMelds: melds,
                  winningTile: wait.face as McrStructureTile,
                  roundWind: view.roundWind as Wind,
                  seatWind,
                  event: { source: WinEventSource.Discard, flowerCount: view.ownFlowers.length },
                });
                if (analysis.ok) {
                  qualified = true;
                  break;
                }
              } catch {
                // 忽略算番异常，继续检查其余可和牌张
              }
            }
          }
        }
        qualifiedByFace.set(tile.face, qualified);
      }
      if (qualified) this.discardTingTileIds.add(tile.id);
    }
  }

  /** 供自动化/测试直接提交操作（仍走同一套端口与规则校验） */
  async debugSubmit(input: HumanActionInput): Promise<void> {
    await this.submitHumanAction(input);
  }

  /** 供自动化/测试直接打出某张手牌（仍受合法操作列表约束） */
  debugDiscard(tileId: string): void {
    if (!this.snapshot || this.pending) return;
    const view = this.snapshot.view;
    if (
      view.phase === RoundPhase.Discard &&
      view.activePlayerId === this.selfId() &&
      view.legalActions.discardTileIds.includes(tileId)
    ) {
      this.selectedTileId = null;
      void this.submitHumanAction({ type: ClientActionType.Discard, playerId: this.selfId(), tileId });
    }
  }

  dispose(): void {
    debugLog('session.dispose', {
      roomId: this.remoteGateway?.roomId ?? null,
      roundId: this.snapshot?.roundId ?? null,
      route: this.currentRoute,
    });
    this.disposed = true;
    window.removeEventListener('resize', this.handleViewportResize);
    window.removeEventListener('orientationchange', this.handleViewportResize);
    window.removeEventListener('popstate', this.handleRouteEvent);
    window.removeEventListener('hashchange', this.handleRouteEvent);
    document.removeEventListener('visibilitychange', this.handlePageVisibilityChange);
    window.removeEventListener('online', this.handleNetworkOnline);
    if (this.resultTimer !== null) window.clearTimeout(this.resultTimer);
    this.clearMockTingTimers();
    this.clearTurnWatch();
    this.voice.dispose();
    this.gateway.close();
  }
}

/** 副露类型 → 弹出字牌精灵 */
const MELD_BURST_SPRITE: Record<MeldKind, ActionSprite> = {
  [MeldKind.Chow]: ActionSprite.Chi,
  [MeldKind.Pung]: ActionSprite.Pung,
  [MeldKind.Kong]: ActionSprite.Kong,
};

/** 副露类型 → 叫牌语音 */
const MELD_VOICE_ACTION: Record<MeldKind, VoiceAction> = {
  [MeldKind.Chow]: VoiceAction.Chow,
  [MeldKind.Pung]: VoiceAction.Pung,
  [MeldKind.Kong]: VoiceAction.Kong,
};

function rankClaim(option: McrClaimOption): number {
  if (option.kind === ClaimKind.Win) return 0;
  if (option.kind === ClaimKind.Kong) return 1;
  if (option.kind === ClaimKind.Pung) return 2;
  return 3;
}

function describeAction(action: ClientAction): string {
  switch (action.type) {
    case ClientActionType.Draw:
      return '摸牌';
    case ClientActionType.DrawReplacement:
      return '补牌';
    case ClientActionType.ReplaceFlower:
      return '补花';
    case ClientActionType.DiscardFlower:
      return '打花';
    case ClientActionType.Discard:
      return `出牌 ${action.tileId ? faceLabel(parseTileId(action.tileId).face) : ''}`;
    case ClientActionType.PassClaim:
      return '过';
    case ClientActionType.ClaimDiscard:
      return action.option ? describeClaimOption(action.option, action.option.handTileIds[0] ?? '') : '响应';
    case ClientActionType.ClaimAddedKongWin:
      return '抢杠和牌';
    case ClientActionType.DeclareConcealedKong:
      return '暗杠';
    case ClientActionType.DeclareAddedKong:
      return '加杠';
    case ClientActionType.DeclareSelfDraw:
      return '自摸和牌';
    case ClientActionType.DeclareTing:
      return '宣言听牌';
    default:
      return '操作';
  }
}

export { describeDecision, PROTOCOL_VERSION, RULES_VERSION };
