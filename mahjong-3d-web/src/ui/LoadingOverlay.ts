import type { VoicePreloadProgress } from '../audio/voicePreloader';

export interface LoadingOverlayOptions {
  /** 资源加载完成后自动进入时回调（用于隐藏界面） */
  onEnter: () => void;
}

/**
 * 启动资源加载界面：展示语音资源下载百分比，加载完成后自动进入。
 */
export class LoadingOverlay {
  private readonly root: HTMLDivElement;
  private readonly sub: HTMLDivElement;
  private readonly fill: HTMLDivElement;
  private readonly percentText: HTMLDivElement;
  private readonly enter: () => void;
  private hiding = false;
  private entered = false;

  constructor(parent: HTMLElement, options: LoadingOverlayOptions) {
    const root = document.createElement('div');
    root.className = 'loading-overlay';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', '游戏资源加载中');

    const card = document.createElement('div');
    card.className = 'loading-card';

    const mark = document.createElement('div');
    mark.className = 'loading-mark';
    mark.textContent = '麻';

    const title = document.createElement('h1');
    title.className = 'loading-title';
    title.textContent = '国标麻将 · 3D';

    const sub = document.createElement('div');
    sub.className = 'loading-sub';
    sub.textContent = '正在加载语音资源…';

    const bar = document.createElement('div');
    bar.className = 'loading-bar';
    const fill = document.createElement('div');
    fill.className = 'loading-bar-fill';
    bar.append(fill);

    const percentText = document.createElement('div');
    percentText.className = 'loading-count';
    percentText.textContent = '0%';

    card.append(mark, title, sub, bar, percentText);
    root.append(card);
    parent.append(root);

    this.root = root;
    this.sub = sub;
    this.fill = fill;
    this.percentText = percentText;

    this.enter = () => {
      if (this.entered) return;
      this.entered = true;
      options.onEnter();
    };
  }

  setProgress(progress: VoicePreloadProgress): void {
    const percent = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 100;
    const clamped = Math.min(100, Math.max(0, percent));
    this.fill.style.width = `${clamped}%`;
    this.percentText.textContent = `${clamped}%`;
  }

  /** 预取结束：展示结果并自动进入游戏 */
  finish(progress: VoicePreloadProgress): void {
    this.setProgress(progress);
    this.sub.textContent = progress.failed > 0
      ? `语音资源已加载（${progress.failed} 条下载失败，将按需重试）`
      : '语音资源已就绪';
    // 短暂停留展示 100% 后自动进入
    window.setTimeout(() => this.enter(), 320);
  }

  hide(): void {
    if (this.hiding) return;
    this.hiding = true;
    this.root.classList.add('leaving');
    window.setTimeout(() => {
      this.root.classList.add('hidden');
    }, 280);
  }
}
