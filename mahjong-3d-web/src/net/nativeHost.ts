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
