import { WIND_CHARS } from '../config';
import type { GameSnapshot } from '../net/protocol';
import { normalizeFanName } from '../rules/faces';

export interface ActionButton {
  key: string;
  label: string;
  sublabel?: string;
  tone?: 'primary' | 'ghost' | 'success' | 'amber' | 'danger';
  disabled?: boolean;
  title?: string;
  onClick: () => void;
}

export interface HudUpdate {
  snapshot: GameSnapshot | null;
  selectedTileId: string | null;
  buttons: ActionButton[];
  hint: string;
  turnText: string;
  modeText: string;
  pending: boolean;
}

export interface PortEntry {
  seq: number;
  type: string;
  summary: string;
  json: string;
}

export interface HudCallbacks {
  onNewRound: () => void;
  onToggleMute: () => void;
  onClearPort: () => void;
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

export class Hud {
  private readonly root: HTMLElement;
  private readonly callbacks: HudCallbacks;

  private readonly pillRound: HTMLElement;
  private readonly pillWall: HTMLElement;
  private readonly pillTurn: HTMLElement;
  private readonly btnMute: HTMLButtonElement;
  private readonly btnPort: HTMLButtonElement;
  private readonly btnNew: HTMLButtonElement;
  private readonly playerList: HTMLElement;
  private readonly portPanel: HTMLElement;
  private readonly portStatus: HTMLElement;
  private readonly portLog: HTMLElement;
  private readonly btnClearPort: HTMLButtonElement;
  private readonly hintText: HTMLElement;
  private readonly actionRow: HTMLElement;
  private readonly modal: HTMLElement;
  private readonly modalTitle: HTMLElement;
  private readonly modalSubtitle: HTMLElement;
  private readonly fanList: HTMLElement;
  private readonly settleList: HTMLElement;
  private readonly modalAgain: HTMLButtonElement;
  private readonly toast: HTMLElement;
  private toastTimer: number | null = null;
  private portOpen = true;
  private readonly playerRows = new Map<string, HTMLElement>();
  private resultVisible = false;

  constructor(root: HTMLElement, callbacks: HudCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.root.innerHTML = '';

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
    this.pillTurn = el('span', 'pill accent', '准备中');
    status.append(this.pillRound, this.pillWall, this.pillTurn);

    const topActions = el('div', 'top-actions');
    this.btnMute = el('button', 'btn ghost small', '音效 开');
    this.btnMute.type = 'button';
    this.btnMute.title = '开关音效';
    this.btnMute.addEventListener('click', () => this.callbacks.onToggleMute());
    this.btnPort = el('button', 'btn ghost small active', '数据端口');
    this.btnPort.type = 'button';
    this.btnPort.title = '查看前端上送口消息';
    this.btnPort.addEventListener('click', () => this.togglePort());
    this.btnNew = el('button', 'btn primary small', '新开一局');
    this.btnNew.type = 'button';
    this.btnNew.addEventListener('click', () => this.callbacks.onNewRound());
    topActions.append(this.btnMute, this.btnPort, this.btnNew);
    topbar.append(brand, status, topActions);
    this.root.append(topbar);

    // 左侧座位面板
    const players = el('aside', 'players panel');
    players.append(el('div', 'panel-title', '座位'));
    this.playerList = el('div', 'player-list');
    players.append(this.playerList);
    this.root.append(players);

    // 右侧数据端口面板
    this.portPanel = el('aside', 'port-panel panel');
    const portHead = el('div', 'panel-head');
    const portTitleWrap = el('div');
    portTitleWrap.append(el('h2', 'panel-h2', '数据端口'), el('p', 'panel-sub', '前端动作上送（无服务端）'));
    this.btnClearPort = el('button', 'btn ghost tiny', '清空');
    this.btnClearPort.type = 'button';
    this.btnClearPort.addEventListener('click', () => this.callbacks.onClearPort());
    portHead.append(portTitleWrap, this.btnClearPort);
    this.portStatus = el('div', 'port-status', '本地规则引擎 · 已连接');
    this.portLog = el('div', 'port-log');
    const portHint = el('div', 'port-hint');
    portHint.append('挂钩 window.mahjongPort.onSend(cb) 即可接管上送');
    this.portPanel.append(portHead, this.portStatus, this.portLog, portHint);
    this.root.append(this.portPanel);

    // 底部操作区
    const bottom = el('footer', 'bottom-bar');
    const hintRow = el('div', 'hint-row');
    this.hintText = el('span', 'hint-text', '');
    hintRow.append(this.hintText);
    this.actionRow = el('div', 'action-row');
    bottom.append(hintRow, this.actionRow);
    this.root.append(bottom);

    // 结果弹窗
    this.modal = el('div', 'modal-backdrop hidden');
    const card = el('div', 'result-card panel');
    const kicker = el('div', 'result-kicker', '本局结束');
    this.modalTitle = el('h2', 'result-title', '和牌');
    this.modalSubtitle = el('p', 'result-subtitle', '');
    this.fanList = el('div', 'fan-list');
    this.settleList = el('div', 'settle-list');
    this.modalAgain = el('button', 'btn primary result-again', '再来一局');
    this.modalAgain.type = 'button';
    this.modalAgain.addEventListener('click', () => {
      this.hideResult();
      this.callbacks.onNewRound();
    });
    card.append(kicker, this.modalTitle, this.modalSubtitle, this.fanList, this.settleList, this.modalAgain);
    this.modal.append(card);
    this.root.append(this.modal);

    this.toast = el('div', 'toast', '');
    this.root.append(this.toast);

    this.applyPortVisibility();
  }

  update(update: HudUpdate): void {
    const snap = update.snapshot;
    if (!snap) return;
    const view = snap.view;
    this.pillRound.textContent = `圈风 ${WIND_CHARS[view.roundWind] ?? '东'}`;
    this.pillWall.textContent = `牌墙 ${view.wallCount}`;
    this.pillTurn.textContent = update.turnText;
    this.pillTurn.classList.toggle('thinking', update.pending);
    if (this.portStatus.dataset.mode !== update.modeText) {
      this.portStatus.dataset.mode = update.modeText;
      this.portStatus.textContent = update.modeText;
    }
    this.hintText.textContent = update.hint;

    this.renderPlayers(snap);
    this.renderButtons(update.buttons, update.pending);
  }

  private renderPlayers(snap: GameSnapshot): void {
    const view = snap.view;
    const order = view.playerOrder;
    const dealerIdx = Math.max(0, order.indexOf(view.dealerId));
    const winds = ['E', 'S', 'W', 'N'];
    if (this.playerRows.size === 0) {
      order.forEach((pid) => {
        const row = el('div', 'player-row');
        const badge = el('span', 'wind-badge', '东');
        const info = el('div', 'player-info');
        const name = el('span', 'player-name');
        const meta = el('span', 'player-meta');
        info.append(name, meta);
        const score = el('span', 'player-score');
        row.append(badge, info, score);
        this.playerList.append(row);
        this.playerRows.set(pid, row);
      });
    }
    order.forEach((pid, i) => {
      const row = this.playerRows.get(pid);
      if (!row) return;
      const badge = row.querySelector('.wind-badge') as HTMLElement;
      const name = row.querySelector('.player-name') as HTMLElement;
      const meta = row.querySelector('.player-meta') as HTMLElement;
      badge.textContent = WIND_CHARS[winds[(i - dealerIdx + 4) % 4]] ?? '东';
      const role = pid === view.viewerId ? '你' : ROLE_BY_INDEX[i] ?? `玩家${i + 1}`;
      name.textContent = role;
      const isViewer = pid === view.viewerId;
      const handCount = isViewer ? view.ownHand.length : (view.otherHandCounts[pid] ?? 0);
      const meldCount = (view.melds[pid] ?? []).length;
      const flowerCount = isViewer ? view.ownFlowers.length : (view.otherFlowerCounts[pid] ?? 0);
      const pieces = [`手牌 ${handCount}`, `副露 ${meldCount}`];
      if (flowerCount > 0) pieces.push(`花 ${flowerCount}`);
      meta.textContent = pieces.join(' · ');
      const active = pid === view.activePlayerId && view.phase !== 'finished';
      row.classList.toggle('active', active);
      badge.classList.toggle('viewer', isViewer);
      const scoreEl = row.querySelector('.player-score') as HTMLElement;
      const delta = view.winResult?.settlement.deltas[pid];
      if (typeof delta === 'number') {
        scoreEl.textContent = delta > 0 ? `+${delta}` : `${delta}`;
        scoreEl.className = `player-score ${delta > 0 ? 'plus' : delta < 0 ? 'minus' : ''}`;
      } else {
        scoreEl.textContent = '';
        scoreEl.className = 'player-score';
      }
    });
  }

  private renderButtons(buttons: ActionButton[], pending: boolean): void {
    this.actionRow.innerHTML = '';
    if (buttons.length === 0) {
      if (pending) {
        const ghost = el('span', 'thinking-chip', '等待确认…');
        this.actionRow.append(ghost);
      }
      return;
    }
    for (const b of buttons) {
      const btn = el('button', `btn ${b.tone ?? 'ghost'} action-btn`);
      btn.type = 'button';
      if (b.title) btn.title = b.title;
      const main = el('span', 'btn-main', b.label);
      btn.append(main);
      if (b.sublabel) btn.append(el('span', 'btn-sub', b.sublabel));
      btn.disabled = Boolean(b.disabled) || pending;
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (!btn.disabled) b.onClick();
      });
      this.actionRow.append(btn);
    }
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
  }

  setPortStatus(text: string): void {
    this.portStatus.dataset.mode = text;
    this.portStatus.textContent = text;
  }

  showToast(message: string, tone: 'info' | 'error' = 'info'): void {
    this.toast.textContent = message;
    this.toast.classList.toggle('error', tone === 'error');
    this.toast.classList.add('show');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toast.classList.remove('show');
    }, 2600);
  }

  showResult(snap: GameSnapshot): void {
    if (this.resultVisible) return;
    const view = snap.view;
    const win = view.winResult;
    const draw = view.drawResult;
    if (!win && !draw) return;
    this.resultVisible = true;
    this.fanList.innerHTML = '';
    this.settleList.innerHTML = '';

    const order = view.playerOrder;
    const viewerIdx = order.indexOf(view.viewerId);

    if (win) {
      const winnerRole = win.winnerId === view.viewerId ? '你' : ROLE_BY_INDEX[(order.indexOf(win.winnerId) - viewerIdx + 4) % 4];
      const discarderRole =
        win.discarderId === null
          ? null
          : win.discarderId === view.viewerId
            ? '你'
            : ROLE_BY_INDEX[(order.indexOf(win.discarderId) - viewerIdx + 4) % 4];
      this.modalTitle.textContent = `${winnerRole} 和牌`;
      const methodText = win.winMethod === 'self-draw' ? '自摸' : discarderRole ? `点和 · ${discarderRole} 出牌` : '点和';
      const analysis = win.analysis as unknown as {
        total?: number;
        nonFlowerTotal?: number;
        flowerPoints?: number;
        occurrences?: Array<{ fanCode?: string; name: string; points: number }>;
      };
      const totalFan = analysis.total ?? win.settlement.totalFan;
      const nonFlower = analysis.nonFlowerTotal;
      this.modalSubtitle.textContent = `${methodText} · 共 ${totalFan} 番${typeof nonFlower === 'number' && totalFan !== nonFlower ? `（牌型 ${nonFlower} + 花牌 ${totalFan - nonFlower}）` : ''}`;

      const grouped = new Map<string, { name: string; points: number; count: number }>();
      for (const occ of analysis.occurrences ?? []) {
        const key = `${occ.fanCode ?? occ.name}:${occ.name}`;
        const existing = grouped.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          grouped.set(key, { name: normalizeFanName(occ.name), points: occ.points, count: 1 });
        }
      }
      const rows = [...grouped.values()].sort((a, b) => b.points * b.count - a.points * a.count);
      if (rows.length === 0) {
        this.fanList.append(el('div', 'empty-fans', '无番种明细'));
      } else {
        for (const row of rows) {
          const item = el('div', 'fan-item');
          const left = el('div', 'fan-name');
          left.append(el('span', 'fan-label', row.name));
          if (row.count > 1) left.append(el('span', 'fan-count', `× ${row.count}`));
          const right = el('span', 'fan-points', `${row.points * row.count} 番`);
          item.append(left, right);
          this.fanList.append(item);
        }
      }
    } else {
      this.modalTitle.textContent = '流局';
      this.modalSubtitle.textContent = '牌墙摸完，本局无人和牌';
      this.fanList.append(el('div', 'empty-fans', '本局不计算番种与分数'));
    }

    if (win) {
      for (const pid of order) {
        const delta = win.settlement.deltas[pid] ?? 0;
        const row = el('div', 'settle-item');
        const role = pid === view.viewerId ? '你' : ROLE_BY_INDEX[(order.indexOf(pid) - viewerIdx + 4) % 4];
        row.append(el('span', 'settle-name', role));
        const value = el('span', `settle-value ${delta > 0 ? 'plus' : delta < 0 ? 'minus' : ''}`, delta > 0 ? `+${delta}` : `${delta}`);
        row.append(value);
        this.settleList.append(row);
      }
    }

    this.modal.classList.remove('hidden');
  }

  hideResult(): void {
    this.resultVisible = false;
    this.modal.classList.add('hidden');
  }
}
