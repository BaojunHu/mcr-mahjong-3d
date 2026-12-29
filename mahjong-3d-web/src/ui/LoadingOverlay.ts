import type { VoicePreloadProgress } from '../audio/voicePreloader';
import { debugLog } from '../debug/debugLog';

export interface LoadingOverlayOptions {
  /** 资源加载完成后自动进入时回调（用于隐藏界面） */
  onEnter: () => void;
  /** 初始进度百分比：原生壳启动层已展示前 50%，Web 加载层从该进度接续 */
  initialPercent?: number;
}

/**
 * 启动资源加载界面：方案 A 水墨牌匾（横屏）。
 * 宣纸底 + 朱红「麻」印章 + 宋体标题 + 四风落款，原生启动屏退出后无缝衔接。
 */
export class LoadingOverlay {
  private readonly root: HTMLDivElement;
  private readonly sub: HTMLDivElement;
  private readonly fill: HTMLDivElement;
  private readonly percentText: HTMLDivElement;
  private readonly basePercent: number;
  private readonly enter: () => void;
  private hiding = false;
  private entered = false;

  constructor(parent: HTMLElement, options: LoadingOverlayOptions) {
    const root = document.createElement('div');
    root.className = 'loading-overlay';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', '游戏资源加载中');

    const winds = document.createElement('div');
    winds.className = 'loading-winds';
    winds.setAttribute('aria-hidden', 'true');
    for (const wind of ['東', '南', '西', '北']) {
      const item = document.createElement('span');
      item.textContent = wind;
      winds.append(item);
    }

    const card = document.createElement('div');
    card.className = 'loading-card';

    const brand = document.createElement('div');
    brand.className = 'loading-brand';

    const mark = document.createElement('div');
    mark.className = 'loading-mark';
    mark.textContent = '麻';

    const copy = document.createElement('div');
    copy.className = 'loading-copy';

    const title = document.createElement('h1');
    title.className = 'loading-title';
    title.textContent = '国标麻将';

    const rule = document.createElement('div');
    rule.className = 'loading-rule';

    const tagline = document.createElement('div');
    tagline.className = 'loading-tagline';
    tagline.textContent = '国标四人牌桌 · 东南西北';

    const progress = document.createElement('div');
    progress.className = 'loading-progress';
    const bar = document.createElement('div');
    bar.className = 'loading-bar';
    const fill = document.createElement('div');
    fill.className = 'loading-bar-fill';
    bar.append(fill);
    const percentText = document.createElement('div');
    percentText.className = 'loading-count';
    percentText.textContent = '0%';
    progress.append(bar, percentText);

    const sub = document.createElement('div');
    sub.className = 'loading-sub';
    sub.textContent = '正在加载语音资源…';

    copy.append(title, rule, tagline, progress, sub);
    brand.append(mark, copy);
    card.append(brand);
    root.append(winds, card);
    parent.append(root);
    this.root = root;
    this.sub = sub;
    this.fill = fill;
    this.percentText = percentText;
    this.basePercent = Math.min(50, Math.max(0, Math.round(options.initialPercent ?? 0)));
    this.renderPercent(this.basePercent);

    this.enter = () => {
      if (this.entered) return;
      this.entered = true;
      options.onEnter();
    };
  }

  private renderPercent(percent: number): void {
    const clamped = Math.min(100, Math.max(0, Math.round(percent)));
    this.fill.style.width = `${clamped}%`;
    this.percentText.textContent = `${clamped}%`;
  }

  setProgress(progress: VoicePreloadProgress): void {
    const rawPercent = progress.total > 0 ? (progress.done / progress.total) * 100 : 100;
    const clampedRaw = Math.min(100, Math.max(0, rawPercent));
    // 原生壳场景下前 50% 已由原生启动层展示，Web 侧只推进剩余 50% 进度
    this.renderPercent(this.basePercent + ((100 - this.basePercent) * clampedRaw) / 100);
  }

  /** 预取结束：展示结果并自动进入游戏 */
  finish(progress: VoicePreloadProgress): void {
    this.setProgress(progress);
    this.sub.textContent =
      progress.failed > 0
        ? `语音资源已加载（${progress.failed} 条下载失败，将按需重试）`
        : '语音资源已就绪';
    debugLog('overlay', `preload finish done=${progress.done}/${progress.total} failed=${progress.failed}`);
    // 短暂停留展示 100% 后自动进入
    window.setTimeout(() => this.enter(), 320);
  }

  hide(): void {
    if (this.hiding) return;
    this.hiding = true;
    debugLog('overlay', 'hide');
    this.root.classList.add('leaving');
    window.setTimeout(() => {
      this.root.classList.add('hidden');
    }, 280);
  }
}
