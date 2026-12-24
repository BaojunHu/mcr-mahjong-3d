const FORCE_LANDSCAPE_CLASS = 'force-landscape';

let initialized = false;
let cssFallbackEnabled = false;
let nativeLocked = false;
let gestureBound = false;

function isMobileDevice(): boolean {
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile|HarmonyOS|OpenHarmony/i.test(ua)) return true;
  if (navigator.maxTouchPoints > 1 && /Macintosh/i.test(ua)) return true;
  return window.matchMedia('(pointer: coarse)').matches && Math.min(window.innerWidth, window.innerHeight) <= 900;
}

function isIosDevice(): boolean {
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
}

function isPortrait(): boolean {
  return window.innerHeight >= window.innerWidth;
}

type OrientationLockFn = (orientation: 'landscape') => Promise<void>;

function getOrientationLock(): OrientationLockFn | null {
  if (typeof screen === 'undefined') return null;
  const orientation = screen.orientation as
    | (ScreenOrientation & { lock?: (orientation: 'landscape') => Promise<void> })
    | undefined;
  if (!orientation || typeof orientation.lock !== 'function') return null;
  return orientation.lock.bind(orientation);
}

function hasNativeOrientationLock(): boolean {
  return getOrientationLock() !== null;
}

export function isForcedLandscape(): boolean {
  return document.documentElement.classList.contains(FORCE_LANDSCAPE_CLASS);
}

function syncForceLandscape(): void {
  const shouldForce = cssFallbackEnabled && isMobileDevice() && isPortrait();
  const root = document.documentElement;
  if (root.classList.contains(FORCE_LANDSCAPE_CLASS) === shouldForce) return;
  root.classList.toggle(FORCE_LANDSCAPE_CLASS, shouldForce);
  // 旋转后画布尺寸与取景需要重新计算
  window.requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
}

function enableCssFallback(): void {
  cssFallbackEnabled = true;
  syncForceLandscape();
}

function disableCssFallback(): void {
  cssFallbackEnabled = false;
  syncForceLandscape();
}

async function tryLockNativeLandscape(): Promise<boolean> {
  const lock = getOrientationLock();
  if (!lock) return false;
  try {
    await lock('landscape');
    nativeLocked = true;
    disableCssFallback();
    return true;
  } catch {
    return false;
  }
}

async function tryEnterFullscreen(): Promise<void> {
  const root = document.documentElement;
  if (document.fullscreenElement || typeof root.requestFullscreen !== 'function') return;
  try {
    await root.requestFullscreen();
  } catch {
    // 浏览器拒绝全屏时继续使用 CSS 旋转兜底
  }
}

function bindFirstGesture(): void {
  if (gestureBound) return;
  gestureBound = true;
  const handler = (): void => {
    if (nativeLocked) {
      removeGestureListeners(handler);
      return;
    }
    if (!isPortrait() && !cssFallbackEnabled) return;
    void (async () => {
      await tryEnterFullscreen();
      const locked = await tryLockNativeLandscape();
      if (locked) {
        removeGestureListeners(handler);
      } else {
        enableCssFallback();
      }
    })();
  };
  window.addEventListener('pointerdown', handler, true);
  window.addEventListener('touchend', handler, true);
}

function removeGestureListeners(handler: () => void): void {
  window.removeEventListener('pointerdown', handler, true);
  window.removeEventListener('touchend', handler, true);
}

/** 禁止移动端缩放（捏合 / 多指 / 双击），避免缩放后触控坐标偏移导致点错牌。 */
export function initDisableZoom(): void {
  const prevent = (ev: Event): void => {
    ev.preventDefault();
  };
  // iOS Safari 捏合手势
  document.addEventListener('gesturestart', prevent, { passive: false });
  document.addEventListener('gesturechange', prevent, { passive: false });
  document.addEventListener('gestureend', prevent, { passive: false });
  // 部分安卓浏览器不触发 gesture 事件，直接拦截多指触摸
  document.addEventListener(
    'touchstart',
    (ev) => {
      if (ev.touches.length > 1) ev.preventDefault();
    },
    { passive: false },
  );
  document.addEventListener(
    'touchmove',
    (ev) => {
      if (ev.touches.length > 1) ev.preventDefault();
    },
    { passive: false },
  );
  // 双击放大
  document.addEventListener('dblclick', prevent, { passive: false });
}

/** 移动端自动横屏：优先原生方向锁定，不支持或被拒绝时使用 CSS 旋转兜底。 */
export function initMobileLandscape(): void {
  if (initialized) return;
  initialized = true;
  if (!isMobileDevice()) return;

  const syncOnOrientationChange = (): void => {
    if (cssFallbackEnabled) syncForceLandscape();
  };
  window.matchMedia('(orientation: portrait)').addEventListener?.('change', syncOnOrientationChange);
  window.addEventListener('orientationchange', syncOnOrientationChange);
  window.addEventListener('resize', syncOnOrientationChange);

  if (isIosDevice() || !hasNativeOrientationLock()) {
    enableCssFallback();
    return;
  }

  void tryLockNativeLandscape().then((locked) => {
    if (locked) return;
    if (isPortrait()) enableCssFallback();
    bindFirstGesture();
  });
}

export interface CanvasLocalPoint {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 将视口坐标换算为画布局部坐标（兼容 CSS 强制横屏旋转）。 */
export function viewportPointToCanvasLocal(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): CanvasLocalPoint {
  if (isForcedLandscape()) {
    return {
      x: clientY,
      y: window.innerWidth - clientX,
      width: canvas.clientWidth || window.innerHeight,
      height: canvas.clientHeight || window.innerWidth,
    };
  }
  const rect = canvas.getBoundingClientRect();
  return {
    x: clientX - rect.left,
    y: clientY - rect.top,
    width: rect.width,
    height: rect.height,
  };
}

export function canvasLocalSize(canvas: HTMLCanvasElement): { width: number; height: number } {
  if (isForcedLandscape()) {
    return {
      width: canvas.clientWidth || window.innerHeight,
      height: canvas.clientHeight || window.innerWidth,
    };
  }
  const rect = canvas.getBoundingClientRect();
  return { width: rect.width, height: rect.height };
}

/** 将画布局部坐标换算为视口坐标（用于测试定位与命中兜底）。 */
export function canvasLocalToViewportPoint(
  canvas: HTMLCanvasElement,
  localX: number,
  localY: number,
): { x: number; y: number } {
  if (isForcedLandscape()) {
    return { x: window.innerWidth - localY, y: localX };
  }
  const rect = canvas.getBoundingClientRect();
  return { x: rect.left + localX, y: rect.top + localY };
}
