import { isNativeHostApp } from '../net/nativeHost';

const FORCE_LANDSCAPE_CLASS = 'force-landscape';
/** 页面被缩小（visualViewport.scale < 1）时的补偿标记，见 styles.css 中 html.page-zoom-comp #ui */
const PAGE_ZOOM_COMP_CLASS = 'page-zoom-comp';
/** 认为页面处于 1:1 未缩放状态的容差 */
const PAGE_SCALE_TOLERANCE = 0.02;
/** 移动端矮屏（手机横屏 / 竖屏旋转后短边 ≤ 480）时挂在 html 上的紧凑 UI 标记 */
const COMPACT_UI_CLASS = 'compact-ui';
/** 触发紧凑 UI 的短边阈值（px）：覆盖 360~430 高的主流手机横屏，不影响平板/桌面 */
const COMPACT_SHORT_SIDE_LIMIT = 480;
/** 桌面端 UI 设计基准分辨率：高分屏 / 2K / 4K 按比例整体放大界面，避免文字越来越小 */
const DESIGN_VIEW_WIDTH = 1440;
const DESIGN_VIEW_HEIGHT = 810;
const UI_SCALE_MAX = 4;

let initialized = false;
let uiScaleInitialized = false;
let uiScale = 1;
let cssFallbackEnabled = false;
let nativeLocked = false;
let gestureBound = false;
let touchScrollBound = false;

/** 触摸拖动开始滚动的最小位移（px），小于该值仍按点击处理 */
const TOUCH_SCROLL_DRAG_THRESHOLD = 6;
/** 惯性滚动每帧衰减系数 */
const TOUCH_SCROLL_FRICTION = 0.94;
/** 惯性滚动停止阈值（px/帧） */
const TOUCH_SCROLL_MIN_VELOCITY = 0.4;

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

/** 当前页面缩放系数：iOS Safari 网页缩放 / 自动缩小时 visualViewport.scale 会小于 1 */
function getPageScale(): number {
  const scale = window.visualViewport?.scale;
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) return 1;
  return scale;
}

/** 页面被整体缩小时的补偿倍数（1 表示无需补偿）；只补偿缩小，放大属于用户临时手势 */
function getZoomCompensation(): number {
  const scale = getPageScale();
  if (scale >= 1 - PAGE_SCALE_TOLERANCE) return 1;
  return Math.min(UI_SCALE_MAX, 1 / scale);
}

/** 真实可视视口尺寸（CSS px）：页面被缩小时 innerWidth/Height 是被放大的布局视口，需乘以缩放系数还原 */
export function getEffectiveViewport(): { width: number; height: number } {
  const scale = Math.min(1, getPageScale());
  return { width: window.innerWidth * scale, height: window.innerHeight * scale };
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

export function isCompactUi(): boolean {
  return document.documentElement.classList.contains(COMPACT_UI_CLASS);
}

/** 当前 UI 整体缩放系数（高分屏按基准分辨率等比放大，低分/手机屏保持 1）。 */
export function getUiScale(): number {
  return uiScale;
}

function computeUiScale(): number {
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (!w || !h) return 1;
  const { width: effW, height: effH } = getEffectiveViewport();
  const designScale = Math.min(
    UI_SCALE_MAX,
    Math.max(1, Math.min(effW / DESIGN_VIEW_WIDTH, effH / DESIGN_VIEW_HEIGHT)),
  );
  return designScale * getZoomCompensation();
}

/** 同步 UI 缩放：以 1440×810 为基准，分辨率越高界面与字号整体等比放大；页面被缩小时按比例补偿。 */
function syncUiScale(dispatchOnChange = true): void {
  const next = computeUiScale();
  const root = document.documentElement;
  const compensated = getZoomCompensation() > 1 + 0.001;
  // page-zoom-comp 用 transform 补偿页面缩小，与桌面端 ui-scaled（zoom）互斥
  const uiScaled = !compensated && next > 1.001;
  const changed =
    Math.abs(next - uiScale) > 0.001 ||
    root.classList.contains('ui-scaled') !== uiScaled ||
    root.classList.contains(PAGE_ZOOM_COMP_CLASS) !== compensated;
  uiScale = next;
  root.style.setProperty('--ui-scale', next.toFixed(4));
  root.classList.toggle('ui-scaled', uiScaled);
  root.classList.toggle(PAGE_ZOOM_COMP_CLASS, compensated);
  if (changed && dispatchOnChange) {
    window.requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }
}

export function initUiScale(): void {
  if (uiScaleInitialized) return;
  uiScaleInitialized = true;
  syncUiScale();
  window.addEventListener('resize', () => syncUiScale());
  window.addEventListener('orientationchange', () => syncUiScale());
  window.visualViewport?.addEventListener('resize', () => syncUiScale());
}

/** 同步移动端紧凑 UI 标记：手机竖屏（CSS 旋转兜底）与手机横屏都按短边判定。 */
function syncCompactUi(): void {
  const { width, height } = getEffectiveViewport();
  const shortSide = Math.min(width, height);
  const compact = isMobileDevice() && shortSide <= COMPACT_SHORT_SIDE_LIMIT;
  const root = document.documentElement;
  const changed = root.classList.contains(COMPACT_UI_CLASS) !== compact;
  if (changed) root.classList.toggle(COMPACT_UI_CLASS, compact);
  syncUiScale(changed);
  if (!changed) return;
  // 紧凑样式会改变 HUD 高度，取景与 3D 点击区域需要重新计算
  window.requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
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

/** 强制横屏下浏览器不会把旋转后的触控滑动映射到滚动容器（Chromium 实测 scrollTop 恒为 0），这里手动接管纵向滚动。 */
function bindForceLandscapeScroll(): void {
  if (touchScrollBound) return;
  touchScrollBound = true;

  interface DragState {
    scroller: HTMLElement;
    startX: number;
    startTop: number;
    lastX: number;
    lastTime: number;
    velocity: number;
    dragging: boolean;
  }

  let active: DragState | null = null;
  let momentumFrame = 0;
  let suppressClick = false;

  const stopMomentum = (): void => {
    if (momentumFrame) window.cancelAnimationFrame(momentumFrame);
    momentumFrame = 0;
  };

  const isScrollableY = (el: Element): el is HTMLElement => {
    if (!(el instanceof HTMLElement)) return false;
    const style = window.getComputedStyle(el);
    const scrollable = style.overflowY === 'auto' || style.overflowY === 'scroll';
    return scrollable && el.scrollHeight > el.clientHeight + 1;
  };

  const findScrollable = (target: EventTarget | null): HTMLElement | null => {
    let el = target instanceof Element ? target : null;
    while (el && el !== document.documentElement) {
      if (isScrollableY(el)) return el;
      el = el.parentElement;
    }
    return null;
  };

  const onTouchStart = (ev: TouchEvent): void => {
    if (!isForcedLandscape() || ev.touches.length !== 1) {
      active = null;
      return;
    }
    stopMomentum();
    const scroller = findScrollable(ev.target);
    if (!scroller) {
      active = null;
      return;
    }
    const touch = ev.touches[0];
    active = {
      scroller,
      startX: touch.clientX,
      startTop: scroller.scrollTop,
      lastX: touch.clientX,
      lastTime: performance.now(),
      velocity: 0,
      dragging: false,
    };
  };

  const onTouchMove = (ev: TouchEvent): void => {
    if (!active || !isForcedLandscape() || ev.touches.length !== 1) return;
    const touch = ev.touches[0];
    // 应用整体 rotate(90deg) 后：物理屏向右滑 = 应用内向上滑 = 内容向下滚动
    const deltaX = touch.clientX - active.startX;
    if (!active.dragging) {
      if (Math.abs(deltaX) < TOUCH_SCROLL_DRAG_THRESHOLD) return;
      active.dragging = true;
      suppressClick = true;
    }
    ev.preventDefault();
    const now = performance.now();
    const elapsed = Math.max(1, now - active.lastTime);
    // 页面缩小补偿（ui-scale）下，手指位移是布局 px，需要换算成滚动容器的逻辑 px
    const uiScale = getUiScale();
    active.velocity = (((touch.clientX - active.lastX) / elapsed) * 16) / uiScale;
    active.lastX = touch.clientX;
    active.lastTime = now;
    active.scroller.scrollTop = active.startTop + deltaX / uiScale;
  };

  const onTouchEnd = (): void => {
    if (!active) return;
    const { dragging, velocity, scroller } = active;
    active = null;
    if (!dragging) return;
    window.setTimeout(() => {
      suppressClick = false;
    }, 80);
    let speed = velocity;
    if (Math.abs(speed) < TOUCH_SCROLL_MIN_VELOCITY) return;
    const step = (): void => {
      speed *= TOUCH_SCROLL_FRICTION;
      if (Math.abs(speed) < TOUCH_SCROLL_MIN_VELOCITY) {
        momentumFrame = 0;
        return;
      }
      const before = scroller.scrollTop;
      scroller.scrollTop = before + speed;
      if (scroller.scrollTop === before) {
        momentumFrame = 0;
        return;
      }
      momentumFrame = window.requestAnimationFrame(step);
    };
    momentumFrame = window.requestAnimationFrame(step);
  };

  const onClickCapture = (ev: MouseEvent): void => {
    if (!suppressClick) return;
    suppressClick = false;
    ev.stopPropagation();
    ev.preventDefault();
  };

  document.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
  document.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
  document.addEventListener('touchend', onTouchEnd, { passive: true, capture: true });
  document.addEventListener('touchcancel', onTouchEnd, { passive: true, capture: true });
  document.addEventListener('click', onClickCapture, true);
}

/** 移动端自动横屏：优先原生方向锁定，不支持或被拒绝时使用 CSS 旋转兜底。 */
export function initMobileLandscape(): void {
  if (initialized) return;
  initialized = true;
  syncCompactUi();
  window.addEventListener('resize', syncCompactUi);
  window.addEventListener('orientationchange', syncCompactUi);
  window.visualViewport?.addEventListener('resize', syncCompactUi);
  if (!isMobileDevice()) return;
  bindForceLandscapeScroll();

  const syncOnOrientationChange = (): void => {
    if (cssFallbackEnabled) syncForceLandscape();
  };
  window.matchMedia('(orientation: portrait)').addEventListener?.('change', syncOnOrientationChange);
  window.addEventListener('orientationchange', syncOnOrientationChange);
  window.addEventListener('resize', syncOnOrientationChange);

  // 原生壳已在 AndroidManifest 声明 sensorLandscape，窗口本身就是真横屏，输入法等系统窗口方向随之正确；
  // 仅在系统忽略方向限制（如大屏设备）实际仍为竖屏时，才启用 CSS 旋转兜底
  if (isNativeHostApp()) {
    const enableFallbackIfPortrait = (): void => {
      if (cssFallbackEnabled || !isPortrait()) return;
      enableCssFallback();
    };
    enableFallbackIfPortrait();
    window.matchMedia('(orientation: portrait)').addEventListener?.('change', enableFallbackIfPortrait);
    window.addEventListener('orientationchange', enableFallbackIfPortrait);
    window.addEventListener('resize', enableFallbackIfPortrait);
    return;
  }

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
