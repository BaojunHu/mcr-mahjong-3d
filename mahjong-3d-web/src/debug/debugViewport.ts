import { isNativeHostApp } from '../net/nativeHost';
import { debugLog } from './debugLog';

interface SystemBarsPlugin {
  hide?: (options?: { bar?: string }) => Promise<void>;
}

function getSystemBarsPlugin(): SystemBarsPlugin | null {
  const plugin = window.Capacitor?.Plugins?.SystemBars;
  if (plugin && typeof plugin.hide === 'function') return plugin;
  return null;
}

/** 读取浏览器解析后的 env(safe-area-inset-*)，用于判断白边是否来自原生安全区内边距 */
function measureSafeAreaEnv(): Record<string, number> {
  const probe = document.createElement('div');
  probe.style.position = 'fixed';
  probe.style.visibility = 'hidden';
  probe.style.pointerEvents = 'none';
  probe.style.padding =
    'env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
  document.body.append(probe);
  const style = window.getComputedStyle(probe);
  const result = {
    top: Math.round(Number.parseFloat(style.paddingTop) || 0),
    right: Math.round(Number.parseFloat(style.paddingRight) || 0),
    bottom: Math.round(Number.parseFloat(style.paddingBottom) || 0),
    left: Math.round(Number.parseFloat(style.paddingLeft) || 0),
  };
  probe.remove();
  return result;
}

function readSafeAreaCssVars(): Record<string, string> {
  const style = window.getComputedStyle(document.documentElement);
  return {
    top: style.getPropertyValue('--safe-area-inset-top').trim(),
    right: style.getPropertyValue('--safe-area-inset-right').trim(),
    bottom: style.getPropertyValue('--safe-area-inset-bottom').trim(),
    left: style.getPropertyValue('--safe-area-inset-left').trim(),
  };
}

export function logViewport(reason: string): void {
  const root = document.documentElement;
  const orientation = window.screen.orientation;
  debugLog('viewport', {
    reason,
    inner: [window.innerWidth, window.innerHeight],
    outer: [window.outerWidth, window.outerHeight],
    screen: [window.screen.width, window.screen.height],
    avail: [window.screen.availWidth, window.screen.availHeight],
    docClient: [root.clientWidth, root.clientHeight],
    visual: window.visualViewport
      ? [Math.round(window.visualViewport.width), Math.round(window.visualViewport.height)]
      : null,
    dpr: window.devicePixelRatio,
    orientation: orientation ? `${orientation.type}@${orientation.angle}` : null,
    safeEnv: measureSafeAreaEnv(),
    safeCssVars: readSafeAreaCssVars(),
    rootClass: root.className,
    native: isNativeHostApp(),
  });
}

/** 尝试在原生壳内隐藏系统状态栏/导航栏，让 WebView 真正铺满屏幕，消除原生安全区内边距造成的白边 */
function hideSystemBars(reason: string): void {
  if (!isNativeHostApp()) return;
  const plugin = getSystemBarsPlugin();
  if (!plugin?.hide) {
    debugLog('systemBars', { reason, available: false });
    return;
  }
  void plugin
    .hide({ bar: '' })
    .then(() => {
      debugLog('systemBars', { reason, hidden: true });
      window.setTimeout(() => logViewport('after-hide-bars'), 300);
    })
    .catch((err: unknown) => {
      debugLog('systemBars', { reason, hidden: false, error: String(err) });
    });
}

/** 启动时记录壳环境信息与视口尺寸，并在 App 壳内尝试全屏沉浸 */
export function initDebugViewport(): void {
  debugLog('boot', {
    native: isNativeHostApp(),
    platform: window.Capacitor?.getPlatform?.(),
    systemBarsPlugin: Boolean(getSystemBarsPlugin()),
    ua: navigator.userAgent,
    href: window.location.href,
  });
  logViewport('init');
  hideSystemBars('init');

  let timer = 0;
  const scheduleViewportLog = (reason: string): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => logViewport(reason), 250);
  };

  window.addEventListener('resize', () => scheduleViewportLog('resize'));
  window.addEventListener('orientationchange', () => scheduleViewportLog('orientationchange'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    scheduleViewportLog('visibility-visible');
    hideSystemBars('visibility-visible');
  });
  window.addEventListener('error', (ev) => {
    debugLog('window-error', { message: ev.message, source: ev.filename, line: ev.lineno });
  });
  window.addEventListener('unhandledrejection', (ev) => {
    debugLog('unhandledrejection', {
      reason: ev.reason instanceof Error ? ev.reason.message : String(ev.reason),
    });
  });
}
