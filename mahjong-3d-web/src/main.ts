import './styles.css';
import './ui/redesign.css';
import './ui/redesign-overlays.css';
import './ui/ink-theme.css';
import { AudioManager } from './audio/AudioManager';
import { preloadVoiceClips } from './audio/voicePreloader';
import { clearDebugLogs, debugLog } from './debug/debugLog';
import { initDebugViewport } from './debug/debugViewport';
import { MahjongSession } from './game/MahjongSession';
import { consumeNativeFreshStart, isNativeHostApp } from './net/nativeHost';
import { AppMode, ConnectionStatus, FeltTheme, RoundPhase, Wind } from './net/enums';
import {
  PROTOCOL_VERSION,
  RULES_VERSION,
  type ClientAction,
  type ClientEnvelope,
  type GameSnapshot,
  type LobbyState,
  type RoomSummary,
} from './net/protocol';
import type { Transport } from './net/Transport';
import { GameScene } from './scene/GameScene';
import { LoadingOverlay } from './ui/LoadingOverlay';
import type { Hud } from './ui/Hud';
import { initDisableZoom, initMobileLandscape, initUiScale } from './ui/screenOrientation';

interface MahjongPortApi {
  protocolVersion: number;
  rulesVersion: string;
  mode: AppMode;
  onSend(callback: (envelope: ClientEnvelope) => void): () => void;
  getOutbox(): readonly ClientEnvelope[];
  getSnapshot(): GameSnapshot | null;
  newRound(seed?: number): void;
  submitAction(action: Omit<ClientAction, 'clientActionId' | 'roundId' | 'baseEventSeq'>): Promise<void>;
  createRemoteGateway?: (transport: Transport, viewerId?: string) => unknown;
}

interface MahjongDebugApi {
  getSnapshot(): GameSnapshot | null;
  getOutbox(): readonly ClientEnvelope[];
  newRound(seed?: number): void;
  advance(seconds: number, fps?: number): void;
  render(): void;
  discardTile(tileId: string): void;
  getTileClientPosition(tileId: string): { x: number; y: number } | null;
  getTileIds(): string[];
  selectTile(tileId: string): void;
  startRoom(settings: { requireEightFan: boolean; roundWind: Wind; feltTheme?: FeltTheme }): void;
  loadMock(id: string): void;
  setBotsPaused(paused: boolean): void;
  /** 调试：设置镜头视线与桌面的倾角（度）；传 null 恢复默认 40° */
  setCameraElevationDeg(deg: number | null): void;
  getCameraElevationDeg(): number;
  /** 调试：设置自家未公开手牌的倾角（度，0 平放 ~ 90 竖立）；传 null 恢复默认 75° */
  setHandTiltDeg(deg: number | null): void;
  getHandTiltDeg(): number;
  /** 调试：设置已打出牌的大小百分比（50~100，100 为最大牌面）；传 null 恢复默认 100% */
  setRiverSizePercent(percent: number | null): void;
  getRiverSizePercent(): number;
  /** 调试：设置终局亮牌（对局结束后桌心全部翻开的牌）大小百分比（50~200）；传 null 恢复默认 100% */
  setRevealSizePercent(percent: number | null): void;
  getRevealSizePercent(): number;
  /** 调试：设置中央转盘大小百分比（80~200，100 为原始尺寸）；传 null 恢复默认 150% */
  setCenterPlateSizePercent(percent: number | null): void;
  getCenterPlateSizePercent(): number;
  openMock: () => void;
  openLobby: (options?: { playerName?: string; rooms?: RoomSummary[] }) => void;
  showLobbyRoom: (state: LobbyState) => void;
  getHud: () => Hud;
  openPersonalCenter: () => void;
}

declare global {
  interface Window {
    mahjongPort: MahjongPortApi;
    __mahjong: MahjongDebugApi;
  }
}

function showFatal(message: string): void {
  const app = document.getElementById('app');
  if (!app) return;
  app.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'fatal-card';
  box.textContent = message;
  app.append(box);
}

// 原生 APP 每次冷启动清空上一次运行的 Web 日志，保证复制出来的都是本次启动后的最新现场；
// 浏览器环境保留上一次运行日志（最多 600 行），便于页面重载后仍可排查。
if (consumeNativeFreshStart()) {
  clearDebugLogs();
}
initDebugViewport();
initMobileLandscape();
initUiScale();
initDisableZoom();
debugLog('app', 'module loaded');

const appRoot = document.getElementById('app');
/** 原生套壳（含旧版 Capacitor 注入时序差异）通过原生桥判断，Web 加载层默认从 50% 接续原生启动层 */
const nativeShell =
  isNativeHostApp() || typeof window.MahjongHost !== 'undefined';
const initialOverlayPercent = nativeShell ? 50 : 0;
let loadingOverlay: LoadingOverlay | null = null;
if (appRoot) {
  loadingOverlay = new LoadingOverlay(appRoot, {
    initialPercent: initialOverlayPercent,
    onEnter: () => loadingOverlay?.hide(),
  });
  debugLog('overlay', `created initial=${initialOverlayPercent}% nativeShell=${nativeShell}`);
} else {
  debugLog('overlay', 'missing #app');
}

let scene!: GameScene;
let session!: MahjongSession;

function notifyNativeSplashReady(): void {
  debugLog('splash', 'web loading overlay painted, hide native overlay');
  try {
    window.MahjongHost?.splashReady?.();
  } catch {
    // 原生桥仅 App 壳存在
  }
}

/** Web 初始化完成并真正绘制出加载层后，再通知原生淡出启动层，保证无缝衔接 */
function scheduleNativeSplashRelease(): void {
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    notifyNativeSplashReady();
  };
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      window.setTimeout(release, 120);
    });
  });
  window.setTimeout(release, 500);
}

function bootApp(): void {
  const bootStartedAt = performance.now();
  const canvas = document.getElementById('scene') as HTMLCanvasElement | null;
  const uiRoot = document.getElementById('ui') as HTMLElement | null;
  if (!canvas || !uiRoot) {
    throw new Error('页面缺少 #scene 或 #ui 容器');
  }

  const sceneStartedAt = performance.now();
  try {
    scene = new GameScene(canvas);
  } catch (err) {
    showFatal(
      `无法初始化 WebGL 3D 场景：${err instanceof Error ? err.message : String(err)}。请使用支持 WebGL2 的现代浏览器。`,
    );
    throw err;
  }
  debugLog('boot', `GameScene init ${Math.round(performance.now() - sceneStartedAt)}ms`);

  const audio = new AudioManager();
  const sessionStartedAt = performance.now();
  session = new MahjongSession(scene, audio, uiRoot);
  debugLog('boot', `MahjongSession init ${Math.round(performance.now() - sessionStartedAt)}ms`);

  debugLog('boot', `scene & session ready in ${Math.round(performance.now() - bootStartedAt)}ms`);

  window.addEventListener('pointerdown', (ev) => {
    if (ev.isTrusted) session.unlockAudio();
  });

  window.mahjongPort = {
    protocolVersion: PROTOCOL_VERSION,
    rulesVersion: RULES_VERSION,
    mode: session.mode,
    onSend: (callback) => session.port.onSend(callback),
    getOutbox: () => session.port.getOutbox(),
    getSnapshot: () => session.getSnapshot(),
    newRound: (seed) => session.newRound(seed),
    submitAction: (action) => session.debugSubmit(action),
  };

  window.__mahjong = {
    getSnapshot: () => session.getSnapshot(),
    getOutbox: () => session.port.getOutbox(),
    newRound: (seed) => session.newRound(seed),
    advance: (seconds, fps) => scene.advance(seconds, fps),
    render: () => scene.render(),
    discardTile: (tileId) => session.debugDiscard(tileId),
    getTileClientPosition: (tileId) => scene.getTileClientPosition(tileId),
    getTileIds: () => scene.getTileIds(),
    startRoom: (settings) => session.startRoom({ ...settings, feltTheme: settings.feltTheme ?? FeltTheme.Indigo }),
    loadMock: (id) => session.loadMock(id),
    setBotsPaused: (paused) => session.setBotsPaused(paused),
    setCameraElevationDeg: (deg) => scene.setCameraElevationDeg(deg),
    getCameraElevationDeg: () => scene.getCameraElevationDeg(),
    setHandTiltDeg: (deg) => scene.setHandTiltDeg(deg),
    getHandTiltDeg: () => scene.getHandTiltDeg(),
    setRiverSizePercent: (percent) => scene.setRiverSizePercent(percent),
    getRiverSizePercent: () => scene.getRiverSizePercent(),
    setRevealSizePercent: (percent) => scene.setRevealSizePercent(percent),
    getRevealSizePercent: () => scene.getRevealSizePercent(),
    setCenterPlateSizePercent: (percent) => scene.setCenterPlateSizePercent(percent),
    getCenterPlateSizePercent: () => scene.getCenterPlateSizePercent(),
    openMock: () => session.hud.openMockModal(),
    openLobby: (options = {}) => {
      if (options.playerName) session.hud.setPlayerName(options.playerName);
      session.hud.openLobby();
      session.hud.setLobbyConnection('已连接', ConnectionStatus.Connected);
      session.hud.setLobbyRooms(options.rooms ?? []);
    },
    showLobbyRoom: (state) => session.hud.showLobbyRoom(state, state.hostPlayerId),
    getHud: () => session.hud,
    openPersonalCenter: () => session.openPersonalCenter(),
    selectTile: (tileId) => {
      const snap = session.getSnapshot();
      const view = snap?.view;
      if (!view) return;
      const discardable = view.legalActions.discardTileIds;
      if (view.phase === RoundPhase.Discard && view.activePlayerId === view.viewerId && discardable.includes(tileId)) {
        const pos = scene.getTileClientPosition(tileId);
        if (pos) {
          canvas.dispatchEvent(
            new PointerEvent('pointerdown', {
              clientX: pos.x,
              clientY: pos.y,
              pointerId: 1,
              pointerType: 'mouse',
              isPrimary: true,
              bubbles: true,
              button: 0,
            }),
          );
          canvas.dispatchEvent(
            new PointerEvent('pointerup', {
              clientX: pos.x,
              clientY: pos.y,
              pointerId: 1,
              pointerType: 'mouse',
              isPrimary: true,
              bubbles: true,
              button: 0,
            }),
          );
        }
      }
    },
  };

  if (loadingOverlay) {
    const overlay = loadingOverlay;
    debugLog('overlay', 'scene ready, enter game; preload short sfx in background');
    // 首屏不再等待语音预取：短音效后台预取，其余语音首次播放时按需加载
    void preloadVoiceClips().then((progress) => {
      debugLog(
        'voice.preload',
        `done loaded=${progress.loaded}/${progress.total} failed=${progress.failed} bytes=${progress.bytes}`,
      );
    });
    overlay.finish({ total: 1, done: 1, loaded: 1, failed: 0, bytes: 0 });
  }

  void session.start();
  scheduleNativeSplashRelease();
}

// 等待加载层至少完成一次真实绘制后再开始重初始化，避免主线程阻塞导致白屏
function scheduleBoot(): void {
  let started = false;
  const start = (): void => {
    if (started) return;
    started = true;
    debugLog('boot', 'overlay painted, start init');
    window.setTimeout(bootApp, 16);
  };
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      window.setTimeout(start, 60);
    });
  });
  window.setTimeout(start, 400);
}

scheduleBoot();

export { session, scene };
