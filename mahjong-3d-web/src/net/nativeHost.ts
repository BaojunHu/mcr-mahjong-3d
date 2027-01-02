import { DEFAULT_SERVER_PORT } from '../config';

interface CapacitorPlugin {
  hide?: (options?: { bar?: string }) => Promise<void>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: Record<string, CapacitorPlugin>;
}

declare global {
  interface Window {
    Capacitor?: CapacitorGlobal;
  }
}

interface NativeHostInfo {
  port?: number;
  lanIps?: string[];
}

export interface NativeVersionInfo {
  versionName: string;
  versionCode: number;
  debuggable: boolean;
  sdkInt: number;
  packageName?: string;
}

export interface NativeUpdateState {
  event?: string;
  status: string;
  stage?: string;
  trigger?: string;
  attempt?: number;
  currentVersionCode?: number;
  currentVersionName?: string;
  latestVersionCode?: number;
  latestVersionName?: string;
  latestNotes?: string;
  apkUrl?: string;
  message?: string;
  errorType?: string;
  httpStatus?: number;
  elapsedMs?: number;
  progress?: number;
  promptShown?: boolean;
  debuggable?: boolean;
  sdkInt?: number;
  updatedAt?: number;
}

export interface NativeHostBridge {
  log?: (message: string) => void;
  splashReady?: () => void;
  getNativeLogs?: () => string;
  consumeFreshStart?: () => boolean;
  getVersionInfo?: () => string;
  getUpdateState?: () => string;
  checkForUpdate?: () => void;
  installUpdate?: () => boolean;
  markUpdatePromptShown?: () => void;
  copyToClipboard?: (text: string) => boolean;
  saveLogFile?: (content: string, filename: string) => string;
}

declare global {
  interface Window {
    MahjongHost?: NativeHostBridge;
    __mahjongOnUpdateEvent?: (raw: string) => void;
  }
}

const nativeUpdateListeners = new Set<(state: NativeUpdateState) => void>();
let nativeUpdateEventBound = false;

function ensureNativeUpdateEventBridge(): void {
  if (nativeUpdateEventBound) return;
  nativeUpdateEventBound = true;
  window.__mahjongOnUpdateEvent = (raw: string) => {
    let parsed: unknown;
    try {
      parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    const state = parsed as NativeUpdateState;
    for (const listener of [...nativeUpdateListeners]) {
      try {
        listener(state);
      } catch {
        // 单个监听器异常不影响其他监听器
      }
    }
  };
}

/** 订阅原生更新检查/下载事件；返回取消订阅函数 */
export function onNativeUpdateEvent(listener: (state: NativeUpdateState) => void): () => void {
  ensureNativeUpdateEventBridge();
  nativeUpdateListeners.add(listener);
  return () => nativeUpdateListeners.delete(listener);
}

/** 原生 APP 冷启动后首次调用返回 true，用于清空上一次运行保留的 Web 日志 */
export function consumeNativeFreshStart(): boolean {
  try {
    return Boolean(window.MahjongHost?.consumeFreshStart?.());
  } catch {
    return false;
  }
}

/** 原生侧日志（不含 Web debugLog 转发行，避免重复） */
export function getNativeLogsText(): string {
  try {
    return window.MahjongHost?.getNativeLogs?.() ?? '';
  } catch {
    return '';
  }
}

export function getNativeVersionInfo(): NativeVersionInfo | null {
  try {
    const raw = window.MahjongHost?.getVersionInfo?.();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<NativeVersionInfo>;
    if (typeof parsed.versionName !== 'string') return null;
    return {
      versionName: parsed.versionName,
      versionCode: typeof parsed.versionCode === 'number' ? parsed.versionCode : 0,
      debuggable: Boolean(parsed.debuggable),
      sdkInt: typeof parsed.sdkInt === 'number' ? parsed.sdkInt : 0,
      packageName: typeof parsed.packageName === 'string' ? parsed.packageName : undefined,
    };
  } catch {
    return null;
  }
}

export function getNativeUpdateState(): NativeUpdateState | null {
  try {
    const raw = window.MahjongHost?.getUpdateState?.();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<NativeUpdateState>;
    if (typeof parsed.status !== 'string' || parsed.status === 'idle') return null;
    return parsed as NativeUpdateState;
  } catch {
    return null;
  }
}

export function isNativeUpdateSupported(): boolean {
  return typeof window.MahjongHost?.checkForUpdate === 'function';
}

export function requestNativeUpdateCheck(): boolean {
  try {
    if (!window.MahjongHost?.checkForUpdate) return false;
    window.MahjongHost.checkForUpdate();
    return true;
  } catch {
    return false;
  }
}

export function installNativeUpdate(): boolean {
  try {
    return Boolean(window.MahjongHost?.installUpdate?.());
  } catch {
    return false;
  }
}

export function markNativeUpdatePromptShown(): void {
  try {
    window.MahjongHost?.markUpdatePromptShown?.();
  } catch {
    // 原生桥异常不影响页面
  }
}

export function copyNativeClipboard(text: string): boolean | null {
  try {
    if (!window.MahjongHost?.copyToClipboard) return null;
    return Boolean(window.MahjongHost.copyToClipboard(text));
  } catch {
    return null;
  }
}

export function saveNativeLogFile(
  content: string,
  filename: string,
): { ok: boolean; location?: string; error?: string } | null {
  try {
    if (!window.MahjongHost?.saveLogFile) return null;
    const raw = window.MahjongHost.saveLogFile(content, filename);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { ok?: boolean; location?: string; error?: string };
    return {
      ok: Boolean(parsed.ok),
      location: typeof parsed.location === 'string' ? parsed.location : undefined,
      error: typeof parsed.error === 'string' ? parsed.error : undefined,
    };
  } catch {
    return null;
  }
}

/** 是否运行在 Android Capacitor 原生壳内（原生壳内置了本机 Node 服务端） */
export function isNativeHostApp(): boolean {
  const cap = window.Capacitor;
  if (!cap) return false;
  if (typeof cap.isNativePlatform === 'function') return cap.isNativePlatform();
  return typeof cap.getPlatform === 'function' && cap.getPlatform() !== 'web';
}

/** 原生壳内本机服务端地址（WebView 页面来自本地静态资源，固定连回环地址） */
export function nativeLocalServerOrigin(): string {
  return `http://127.0.0.1:${DEFAULT_SERVER_PORT}`;
}

/** 解析服务端 HTTP 地址（日志上传等接口用），与 WebSocket 地址解析规则保持一致 */
export function resolveServerHttpOrigin(): string {
  if (isNativeHostApp()) return nativeLocalServerOrigin();
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get('server');
  if (fromQuery) {
    try {
      const parsed = new URL(fromQuery);
      const protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
      return `${protocol}//${parsed.host}`;
    } catch {
      // 非法 server 参数时回退到当前页面主机
    }
  }
  if (window.location.protocol === 'https:') return `https://${window.location.host}`;
  const host = window.location.hostname || '127.0.0.1';
  return `http://${host}:${DEFAULT_SERVER_PORT}`;
}

async function fetchNativeHostInfo(): Promise<NativeHostInfo> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`${nativeLocalServerOrigin()}/api/host-info`, {
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as NativeHostInfo;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * 分享链接解析：原生壳内当前页面是 localhost，客机无法访问，
 * 需要向本机服务端查询局域网 IP 并替换为 http://<主机IP>:<端口>/#...；
 * 普通浏览器环境直接返回当前地址。
 */
export async function resolveShareUrl(href: string): Promise<string> {
  if (!isNativeHostApp()) return href;

  let info: NativeHostInfo;
  try {
    info = await fetchNativeHostInfo();
  } catch {
    throw new Error('本机服务尚未就绪，请稍后再试');
  }

  const lanIp = info.lanIps?.find((ip) => Boolean(ip));
  if (!lanIp) {
    throw new Error('未检测到局域网地址，请先连接 Wi-Fi 或开启手机热点');
  }

  const port = info.port ?? DEFAULT_SERVER_PORT;
  const current = new URL(href);
  const hash = current.hash && current.hash !== '#' ? current.hash : '#/lobby';
  return `http://${lanIp}:${port}/${hash}`;
}
