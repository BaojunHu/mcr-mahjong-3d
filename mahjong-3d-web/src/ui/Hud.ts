import { WIND_CHARS } from '../config';
import { MOCK_SCENARIOS } from '../debug/mockScenarios';
import type { GameSnapshot, LobbyState, RoomSummary } from '../net/protocol';
import { faceLabel, normalizeFanName } from '../rules/faces';

export interface ActionTileIcon {
  src: string;
  alt: string;
}

export interface ActionButton {
  key: string;
  label: string;
  sublabel?: string;
  tiles?: ActionTileIcon[];
  tone?: 'primary' | 'ghost' | 'success' | 'amber' | 'danger' | 'win';
  disabled?: boolean;
  title?: string;
  onClick: () => void;
}

export interface TingHintView {
  face: string;
  src: string;
  fanText: string;
  remaining: number;
}

export interface HudUpdate {
  snapshot: GameSnapshot | null;
  selectedTileId: string | null;
  buttons: ActionButton[];
  hint: string;
  turnText: string;
  modeText: string;
  pending: boolean;
  anchor: { x: number; y: number };
  tingHints: TingHintView[];
  notice?: string;
}

export interface PortEntry {
  seq: number;
  type: string;
  summary: string;
  json: string;
}

export type RoomWind = 'E' | 'S' | 'W' | 'N';

export interface RoomFormSettings {
  allowBelowMinFan: boolean;
  roundWind: RoomWind;
}

export interface HudCallbacks {
  onNewRound: () => void;
  onCreateRoom: () => void;
  onStartRoom: (settings: RoomFormSettings) => void;
  onCancelRoomSettings: () => void;
  onLoadMock: (id: string) => void;
  onResumeBots: () => void;
  onToggleMute: () => void;
  onClearPort: () => void;
  onOpenLobby: () => void;
  onCloseLobby: () => void;
  onRefreshRooms: () => void;
  onJoinRoom: (roomId: string) => void;
  onReadyRoom: () => void;
  onLeaveRoom: () => void;
  onPlayerNameChange: (name: string) => void;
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
  private readonly pillRule: HTMLElement;
  private readonly pillTurn: HTMLElement;
  private readonly btnMute: HTMLButtonElement;
  private readonly btnPort: HTMLButtonElement;
  private readonly playerList: HTMLElement;
  private readonly tingHint: HTMLElement;
  private readonly tingList: HTMLElement;
  private readonly portPanel: HTMLElement;
  private readonly portStatus: HTMLElement;
  private readonly portLog: HTMLElement;
  private readonly hintText: HTMLElement;
  private readonly actionDock: HTMLElement;
  private readonly actionNotice: HTMLElement;
  private readonly actionRow: HTMLElement;
  private readonly modal: HTMLElement;
  private readonly modalTitle: HTMLElement;
  private readonly modalSubtitle: HTMLElement;
  private readonly modalTile: HTMLElement;
  private readonly fanList: HTMLElement;
  private readonly settleList: HTMLElement;
  private readonly modalAgain: HTMLButtonElement;
  private readonly toast: HTMLElement;
  private readonly roomModal: HTMLElement;
  private readonly roomTitle: HTMLElement;
  private readonly roomSub: HTMLElement;
  private readonly roomStartBtn: HTMLButtonElement;
  private readonly lobbyModal: HTMLElement;
  private readonly lobbyClose: HTMLButtonElement;
  private readonly lobbyStatus: HTMLElement;
  private readonly lobbyNameInput: HTMLInputElement;
  private readonly lobbyListView: HTMLElement;
  private readonly lobbyRoomView: HTMLElement;
  private readonly lobbyRoomList: HTMLElement;
  private readonly lobbyListCount: HTMLElement;
  private readonly lobbyRoomCode: HTMLElement;
  private readonly lobbyCopyBtn: HTMLButtonElement;
  private readonly lobbyRoomName: HTMLElement;
  private readonly lobbySeats: HTMLElement[] = [];
  private readonly lobbyRoomHint: HTMLElement;
  private readonly lobbyReadyBtn: HTMLButtonElement;
  private readonly mockModal: HTMLElement;
  private readonly pauseChip: HTMLButtonElement;
  private readonly roomBelowMin: HTMLInputElement;
  private readonly roomWindButtons: HTMLButtonElement[] = [];
  private roomWind: RoomWind = 'E';
  private toastTimer: number | null = null;
  private portOpen = window.innerWidth >= 1500;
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
    this.pillRule = el('span', 'pill rule', '8 番起胡');
    this.pillTurn = el('span', 'pill accent', '准备中');
    status.append(this.pillRound, this.pillWall, this.pillRule, this.pillTurn);

    const topActions = el('div', 'top-actions');
    const lobbyBtn = el('button', 'btn ghost small', '大厅');
    lobbyBtn.type = 'button';
    lobbyBtn.title = '查看联机房间列表 / 当前房间';
    lobbyBtn.addEventListener('click', () => this.callbacks.onOpenLobby());
    const mockBtn = el('button', 'btn ghost small mock-toggle', '快捷测试');
    mockBtn.type = 'button';
    mockBtn.title = '快捷构造吃 / 碰 / 杠 / 听 / 胡等测试局面';
    mockBtn.addEventListener('click', () => this.openMockModal());
    const debugLink = el('a', 'btn ghost small', '牌面检查');
    debugLink.href = './debug.html';
    debugLink.target = '_blank';
    debugLink.rel = 'noopener';
    debugLink.title = '打开全部牌面渲染检查页';
    this.btnMute = el('button', 'btn ghost small', '音效 开');
    this.btnMute.type = 'button';
    this.btnMute.title = '开关音效';
    this.btnMute.addEventListener('click', () => this.callbacks.onToggleMute());
    this.btnPort = el('button', 'btn ghost small', '数据端口');
    this.btnPort.type = 'button';
    this.btnPort.title = '查看前端上送口消息';
    this.btnPort.addEventListener('click', () => this.togglePort());
    const btnNew = el('button', 'btn primary small', '创建房间');
    btnNew.type = 'button';
    btnNew.title = '创建房间并设置对局规则';
    btnNew.addEventListener('click', () => this.callbacks.onCreateRoom());
    topActions.append(lobbyBtn, mockBtn, debugLink, this.btnMute, this.btnPort, btnNew);
    topbar.append(brand, status, topActions);
    this.root.append(topbar);

    // 听牌 / 可和牌提示
    this.tingHint = el('div', 'ting-hint panel hidden');
    const tingHead = el('div', 'ting-head');
    const tingBadge = el('span', 'ting-badge', '听');
    const tingTitles = el('div', 'ting-titles');
    tingTitles.append(el('span', 'ting-title', '可和牌张'), el('span', 'ting-sub', '听牌提示'));
    tingHead.append(tingBadge, tingTitles);
    this.tingList = el('div', 'ting-list');
    this.tingHint.append(tingHead, this.tingList);
    this.root.append(this.tingHint);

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
    const btnClearPort = el('button', 'btn ghost tiny', '清空');
    btnClearPort.type = 'button';
    btnClearPort.addEventListener('click', () => this.callbacks.onClearPort());
    portHead.append(portTitleWrap, btnClearPort);
    this.portStatus = el('div', 'port-status', '本地规则引擎 · 已连接');
    this.portLog = el('div', 'port-log');
    const portHint = el('div', 'port-hint', '挂钩 window.mahjongPort.onSend(cb) 即可接管上送');
    this.portPanel.append(portHead, this.portStatus, this.portLog, portHint);
    this.root.append(this.portPanel);

    // 底部提示
    const bottom = el('footer', 'bottom-bar');
    const hintRow = el('div', 'hint-row');
    this.hintText = el('span', 'hint-text', '');
    hintRow.append(this.hintText);
    bottom.append(hintRow);
    this.root.append(bottom);

    // 悬浮在自己手牌上方的操作区（吃碰杠胡 / 打出等）
    this.actionDock = el('div', 'action-dock hidden');
    this.actionNotice = el('div', 'action-notice hidden');
    this.actionRow = el('div', 'action-row');
    this.actionDock.append(this.actionNotice, this.actionRow);
    this.root.append(this.actionDock);

    // 结果弹窗
    this.modal = el('div', 'modal-backdrop hidden');
    const card = el('div', 'result-card panel');
    const modalHead = el('div', 'result-head');
    const titleWrap = el('div', 'result-title-wrap');
    titleWrap.append(el('div', 'result-kicker', '本局结束'));
    this.modalTitle = el('h2', 'result-title', '和牌');
    this.modalSubtitle = el('p', 'result-subtitle', '');
    titleWrap.append(this.modalTitle, this.modalSubtitle);
    this.modalTile = el('div', 'result-tile');
    modalHead.append(titleWrap, this.modalTile);
    this.fanList = el('div', 'fan-list');
    this.settleList = el('div', 'settle-list');
    this.modalAgain = el('button', 'btn primary result-again', '再来一局');
    this.modalAgain.type = 'button';
    this.modalAgain.addEventListener('click', () => {
      this.hideResult();
      this.callbacks.onNewRound();
    });
    card.append(modalHead, this.fanList, this.settleList, this.modalAgain);
    this.modal.append(card);
    this.root.append(this.modal);

    this.toast = el('div', 'toast', '');
    this.root.append(this.toast);

    // 创建房间 / 对局设置弹窗
    this.roomModal = el('div', 'modal-backdrop hidden room-modal');
    const roomCard = el('div', 'room-card panel');
    const roomHead = el('div', 'room-head');
    roomHead.append(el('div', 'result-kicker', 'ROOM SETUP'));
    this.roomTitle = el('h2', 'room-title', '创建房间');
    this.roomSub = el('p', 'room-subtitle', '配置本局对局设置，点击「开始对局」后生效');
    roomHead.append(this.roomTitle, this.roomSub);

    const settingList = el('div', 'room-settings');

    const ruleRow = el('div', 'setting-row');
    const ruleInfo = el('div', 'setting-info');
    ruleInfo.append(
      el('span', 'setting-name', '启用不足 8 番起胡的规则'),
      el('span', 'setting-desc', '关闭：按国标标准 8 番起胡；开启：牌型成立即可和牌，不足 8 番也允许（仅本地娱乐）。'),
    );
    const switchLabel = el('label', 'switch');
    this.roomBelowMin = el('input');
    this.roomBelowMin.type = 'checkbox';
    this.roomBelowMin.id = 'setting-below-min';
    const switchTrack = el('span', 'switch-track');
    switchTrack.append(el('span', 'switch-thumb'));
    switchLabel.append(this.roomBelowMin, switchTrack);
    ruleRow.append(ruleInfo, switchLabel);

    const windRow = el('div', 'setting-row');
    const windInfo = el('div', 'setting-info');
    windInfo.append(
      el('span', 'setting-name', '圈风'),
      el('span', 'setting-desc', '本局圈风，影响圈风刻等番种。'),
    );
    const windGroup = el('div', 'segmented');
    const winds: Array<[RoomWind, string]> = [
      ['E', '东'],
      ['S', '南'],
      ['W', '西'],
      ['N', '北'],
    ];
    for (const [value, label] of winds) {
      const btn = el('button', 'segmented-item', label);
      btn.type = 'button';
      btn.dataset.wind = value;
      btn.addEventListener('click', () => {
        this.roomWind = value;
        this.syncRoomWindButtons();
      });
      this.roomWindButtons.push(btn);
      windGroup.append(btn);
    }
    windRow.append(windInfo, windGroup);

    settingList.append(ruleRow, windRow);

    const roomActions = el('div', 'room-actions');
    const roomCancel = el('button', 'btn ghost', '取消');
    roomCancel.type = 'button';
    roomCancel.addEventListener('click', () => {
      this.hideRoomSettings();
      this.callbacks.onCancelRoomSettings();
    });
    this.roomStartBtn = el('button', 'btn primary', '开始对局');
    this.roomStartBtn.type = 'button';
    this.roomStartBtn.addEventListener('click', () => {
      const settings: RoomFormSettings = {
        allowBelowMinFan: this.roomBelowMin.checked,
        roundWind: this.roomWind,
      };
      this.hideRoomSettings();
      this.callbacks.onStartRoom(settings);
    });
    roomActions.append(roomCancel, this.roomStartBtn);

    roomCard.append(roomHead, settingList, roomActions);
    this.roomModal.append(roomCard);
    this.root.append(this.roomModal);

    // 联机大厅 / 等待房间（全屏页面）
    this.lobbyModal = el('div', 'lobby-page hidden');
    const lobbyShell = el('div', 'lobby-shell');
    const lobbyTop = el('header', 'lobby-top');
    const lobbyBrand = el('div', 'lobby-brand');
    lobbyBrand.append(el('span', 'lobby-brand-mark', '麻'));
    const lobbyBrandText = el('div', 'lobby-brand-text');
    lobbyBrandText.append(
      el('h2', 'lobby-title', '联机大厅'),
      el('p', 'lobby-sub', '国标麻将 · 四人牌桌'),
    );
    lobbyBrand.append(lobbyBrandText);
    this.lobbyStatus = el('div', 'lobby-status', '正在连接服务端…');
    this.lobbyClose = el('button', 'btn ghost small lobby-close', '返回牌桌');
    this.lobbyClose.type = 'button';
    this.lobbyClose.addEventListener('click', () => this.callbacks.onCloseLobby());
    lobbyTop.append(lobbyBrand, this.lobbyStatus, this.lobbyClose);

    // 列表视图：左侧开桌与身份，右侧开放牌桌
    const listView = el('div', 'lobby-grid');
    const side = el('aside', 'lobby-side');
    const nameWrap = el('label', 'lobby-name-field');
    nameWrap.append(el('span', 'lobby-field-label', '你的昵称'));
    this.lobbyNameInput = el('input', 'lobby-name-input');
    this.lobbyNameInput.type = 'text';
    this.lobbyNameInput.maxLength = 24;
    this.lobbyNameInput.placeholder = '输入玩家昵称';
    this.lobbyNameInput.addEventListener('input', () => {
      this.callbacks.onPlayerNameChange(this.lobbyNameInput.value.trim());
    });
    nameWrap.append(this.lobbyNameInput);

    const createCard = el('div', 'lobby-create-card');
    createCard.append(
      el('h3', 'lobby-side-title', '开一桌新牌'),
      el('p', 'lobby-side-text', '配置起胡番数与圈风，开桌后其他设备会在右侧列表看到。'),
    );
    const lobbyCreate = el('button', 'btn primary lobby-create-btn', '创建房间');
    lobbyCreate.type = 'button';
    lobbyCreate.addEventListener('click', () => {
      this.hideLobby();
      this.callbacks.onCreateRoom();
    });
    const lobbyRefresh = el('button', 'btn ghost lobby-refresh-btn', '刷新房间列表');
    lobbyRefresh.type = 'button';
    lobbyRefresh.addEventListener('click', () => this.callbacks.onRefreshRooms());
    createCard.append(lobbyCreate, lobbyRefresh);
    side.append(nameWrap, createCard);

    const main = el('section', 'lobby-main');
    const listHead = el('div', 'lobby-list-head');
    const listTitleWrap = el('div', 'lobby-list-title-wrap');
    listTitleWrap.append(el('h3', 'lobby-list-title', '房间列表'));
    this.lobbyListCount = el('span', 'lobby-list-count', '');
    listTitleWrap.append(this.lobbyListCount);
    listHead.append(listTitleWrap, el('span', 'lobby-list-hint', '选一张空位牌桌加入'));
    this.lobbyRoomList = el('div', 'lobby-room-list');
    main.append(listHead, this.lobbyRoomList);
    listView.append(side, main);
    this.lobbyListView = listView;

    // 等待视图：一张四人牌桌，四个座位围绕房间号
    const roomView = el('div', 'lobby-wait-view hidden');
    const waitCard = el('section', 'lobby-wait-card');
    const table = el('div', 'lobby-table');
    for (let seat = 0; seat < 4; seat += 1) {
      const seatEl = el('div', `lobby-seat seat-${seat}`);
      this.lobbySeats.push(seatEl);
    }
    const center = el('div', 'lobby-table-center');
    center.append(el('span', 'lobby-code-label', '房间号'));
    this.lobbyRoomCode = el('strong', 'lobby-table-code', '----');
    this.lobbyCopyBtn = el('button', 'lobby-copy-btn', '复制房间号');
    this.lobbyCopyBtn.type = 'button';
    this.lobbyCopyBtn.addEventListener('click', () => this.copyRoomCode());
    this.lobbyRoomName = el('span', 'lobby-table-room-name', '');
    center.append(this.lobbyRoomCode, this.lobbyCopyBtn, this.lobbyRoomName);
    table.append(this.lobbySeats[2], this.lobbySeats[1], center, this.lobbySeats[0], this.lobbySeats[3]);

    const waitFooter = el('div', 'lobby-wait-footer');
    this.lobbyRoomHint = el('p', 'lobby-room-hint', '');
    const waitActions = el('div', 'lobby-room-actions');
    this.lobbyReadyBtn = el('button', 'btn primary lobby-ready-btn', '准备');
    this.lobbyReadyBtn.type = 'button';
    this.lobbyReadyBtn.addEventListener('click', () => this.callbacks.onReadyRoom());
    const leaveBtn = el('button', 'btn ghost', '离开房间');
    leaveBtn.type = 'button';
    leaveBtn.addEventListener('click', () => this.callbacks.onLeaveRoom());
    waitActions.append(this.lobbyReadyBtn, leaveBtn);
    waitFooter.append(this.lobbyRoomHint, waitActions);
    waitCard.append(table, waitFooter);
    roomView.append(waitCard);
    this.lobbyRoomView = roomView;

    lobbyShell.append(lobbyTop, this.lobbyListView, this.lobbyRoomView);
    this.lobbyModal.append(lobbyShell);
    this.root.append(this.lobbyModal);

    // 快捷测试（Mock 交互场景）弹窗
    this.mockModal = el('div', 'modal-backdrop hidden mock-modal');
    const mockCard = el('div', 'mock-card panel');
    const mockHead = el('div', 'mock-head');
    mockHead.append(
      el('div', 'result-kicker', 'MOCK LAB'),
      el('h2', 'room-title', '快捷测试'),
      el('p', 'room-subtitle', '一键构造吃、碰、杠、听、胡等局面，验证牌面按钮、悬浮提示与动画'),
    );
    const mockGrid = el('div', 'mock-grid');
    for (const scenario of MOCK_SCENARIOS) {
      const item = el('button', 'mock-item');
      item.type = 'button';
      item.dataset.mockId = scenario.id;
      item.append(
        el('span', 'mock-item-label', scenario.label),
        el('span', 'mock-item-desc', scenario.description),
      );
      item.addEventListener('click', () => {
        this.hideMockModal();
        this.callbacks.onLoadMock(scenario.id);
      });
      mockGrid.append(item);
    }
    const mockFoot = el('div', 'mock-foot');
    mockFoot.append(
      el(
        'span',
        'mock-note',
        '提示：部分局面会暂停自动对手（如听牌/补花），点右下角「继续」恢复；不影响当前房间的 8 番设置。',
      ),
    );
    const mockClose = el('button', 'btn ghost', '关闭');
    mockClose.type = 'button';
    mockClose.addEventListener('click', () => this.hideMockModal());
    mockFoot.append(mockClose);
    mockCard.append(mockHead, mockGrid, mockFoot);
    this.mockModal.append(mockCard);
    this.root.append(this.mockModal);

    this.pauseChip = el('button', 'pause-chip hidden', '已暂停自动动作 · 点击继续');
    this.pauseChip.type = 'button';
    this.pauseChip.addEventListener('click', () => this.callbacks.onResumeBots());
    this.root.append(this.pauseChip);

    this.applyPortVisibility();
  }

  openMockModal(): void {
    this.mockModal.classList.remove('hidden');
  }

  hideMockModal(): void {
    this.mockModal.classList.add('hidden');
  }

  setBotsPaused(paused: boolean): void {
    this.pauseChip.classList.toggle('hidden', !paused);
  }

  private syncRoomWindButtons(): void {
    for (const btn of this.roomWindButtons) {
      btn.classList.toggle('active', btn.dataset.wind === this.roomWind);
    }
  }

  openRoomSettings(settings: RoomFormSettings): void {
    this.roomWind = settings.roundWind;
    this.roomBelowMin.checked = settings.allowBelowMinFan;
    this.syncRoomWindButtons();
    this.roomModal.classList.remove('hidden');
  }

  hideRoomSettings(): void {
    this.roomModal.classList.add('hidden');
  }

  isRoomSettingsOpen(): boolean {
    return !this.roomModal.classList.contains('hidden');
  }

  configureRoomModal(mode: 'local' | 'remote'): void {
    if (mode === 'remote') {
      this.roomTitle.textContent = '创建联机房间';
      this.roomSub.textContent = '配置对局设置并创建房间，其他设备可在房间列表中选择加入';
      this.roomStartBtn.textContent = '创建房间';
    } else {
      this.roomTitle.textContent = '创建房间';
      this.roomSub.textContent = '配置本局对局设置，点击「开始对局」后生效';
      this.roomStartBtn.textContent = '开始对局';
    }
  }

  setPlayerName(name: string): void {
    if (document.activeElement !== this.lobbyNameInput) this.lobbyNameInput.value = name;
  }

  getPlayerName(): string {
    return this.lobbyNameInput.value.trim();
  }

  setLobbyConnection(text: string, state: 'connected' | 'reconnecting' | 'offline' = 'offline'): void {
    this.lobbyStatus.textContent = text;
    this.lobbyStatus.classList.toggle('connected', state === 'connected');
    this.lobbyStatus.classList.toggle('offline', state === 'offline');
  }

  setLobbyRooms(rooms: RoomSummary[]): void {
    this.lobbyListCount.textContent = rooms.length ? `${rooms.length} 张牌桌` : '';
    this.lobbyRoomList.innerHTML = '';
    if (rooms.length === 0) {
      const empty = el('div', 'lobby-empty');
      empty.append(
        el('strong', 'lobby-empty-title', '还没有开着的牌桌'),
        el('span', 'lobby-empty-desc', '在左侧创建一张牌桌，其他设备刷新列表后即可加入。'),
      );
      this.lobbyRoomList.append(empty);
      return;
    }
    for (const room of rooms) {
      const card = el('article', 'lobby-room-card');
      const head = el('div', 'lobby-room-card-head');
      head.append(el('h4', 'lobby-room-name', room.name));
      const statusText = room.status === 'playing' ? '对局中' : room.status === 'finished' ? '已结束' : '等待中';
      head.append(el('span', `lobby-room-badge ${room.status}`, statusText));

      const codeRow = el('div', 'lobby-room-code-row');
      codeRow.append(
        el('span', 'lobby-room-code-note', '房间号'),
        el('span', 'lobby-room-code', room.id),
      );

      const occupancy = el('div', 'lobby-room-occupancy');
      const seats = el('div', 'lobby-room-seats');
      for (let seat = 0; seat < room.maxPlayers; seat += 1) {
        seats.append(el('span', `lobby-seat-pip${seat < room.playerCount ? ' filled' : ''}`));
      }
      occupancy.append(seats, el('span', 'lobby-room-seat-count', `${room.playerCount}/${room.maxPlayers} 人`));

      const joinBtn = el('button', 'btn primary lobby-join-btn', '加入牌桌');
      joinBtn.type = 'button';
      const joinable = room.status === 'waiting' && room.playerCount < room.maxPlayers;
      joinBtn.disabled = !joinable;
      joinBtn.textContent =
        room.status === 'playing' ? '对局中' : room.playerCount >= room.maxPlayers ? '已满员' : '加入牌桌';
      joinBtn.addEventListener('click', () => this.callbacks.onJoinRoom(room.id));

      card.append(head, codeRow, occupancy, joinBtn);
      this.lobbyRoomList.append(card);
    }
  }

  private copyRoomCode(): void {
    const code = this.lobbyRoomCode.textContent?.trim() ?? '';
    if (!code || code === '----') return;
    const done = (): void => this.showToast(`已复制房间号 ${code}`);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(code)
        .then(done)
        .catch(() => this.showToast(`房间号：${code}`));
    } else {
      this.showToast(`房间号：${code}`);
    }
  }

  setRoute(route: 'lobby' | 'game'): void {
    this.root.classList.toggle('route-lobby', route === 'lobby');
    document.getElementById('app')?.classList.toggle('route-lobby', route === 'lobby');
  }

  setLobbyCloseVisible(visible: boolean): void {
    this.lobbyClose.classList.toggle('hidden', !visible);
  }

  openLobby(): void {
    this.lobbyModal.classList.remove('hidden');
    this.lobbyListView.classList.remove('hidden');
    this.lobbyRoomView.classList.add('hidden');
  }

  showLobbyRoom(state: LobbyState, selfId: string | null): void {
    this.lobbyModal.classList.remove('hidden');
    this.lobbyListView.classList.add('hidden');
    this.lobbyRoomView.classList.remove('hidden');
    this.lobbyRoomCode.textContent = state.roomId;
    this.lobbyRoomName.textContent = state.name;

    const positionLabels = ['东位', '南位', '西位', '北位'];
    for (let seat = 0; seat < 4; seat += 1) {
      const seatEl = this.lobbySeats[seat];
      const player = state.players.find((item) => item.seat === seat);
      seatEl.className = `lobby-seat seat-${seat}${player ? ' filled' : ''}${player && !player.connected ? ' offline' : ''}`;
      seatEl.innerHTML = '';
      seatEl.append(el('span', 'lobby-seat-position', positionLabels[seat]));
      if (player) {
        const playerWrap = el('div', 'lobby-seat-player');
        const name = `${player.name}${player.id === state.hostPlayerId ? ' · 房主' : ''}`;
        playerWrap.append(el('strong', 'lobby-seat-name', name));
        const stateText = !player.connected ? '离线' : player.ready ? '已准备' : '未准备';
        playerWrap.append(el('span', `lobby-seat-status${player.ready ? ' ready' : ''}`, stateText));
        seatEl.append(playerWrap);
        if (player.id === selfId) seatEl.append(el('span', 'lobby-you-tag', '你'));
      } else {
        seatEl.append(el('span', 'lobby-seat-empty', '等待入座'));
      }
    }

    const self = selfId ? state.players.find((player) => player.id === selfId) : undefined;
    if (state.status === 'playing') {
      this.lobbyReadyBtn.disabled = true;
      this.lobbyReadyBtn.textContent = '对局中';
      this.lobbyRoomHint.textContent = '对局进行中，点击右上角「返回牌桌」查看牌局。';
    } else if (!self) {
      this.lobbyReadyBtn.disabled = true;
      this.lobbyReadyBtn.textContent = '准备';
      this.lobbyRoomHint.textContent = '正在确认你的座位…';
    } else if (self.ready) {
      this.lobbyReadyBtn.disabled = true;
      this.lobbyReadyBtn.textContent = '已准备';
      this.lobbyRoomHint.textContent =
        state.status === 'finished' ? '等待其他玩家准备下一局…' : '等待其他玩家准备…';
    } else {
      this.lobbyReadyBtn.disabled = false;
      this.lobbyReadyBtn.textContent = '准备';
      this.lobbyRoomHint.textContent =
        state.status === 'finished'
          ? `本局已结束，已入座 ${state.players.length}/4，全部准备后开始下一局`
          : `已入座 ${state.players.length}/4，全部准备后自动开局`;
    }
  }

  hideLobby(): void {
    this.lobbyModal.classList.add('hidden');
  }

  isLobbyOpen(): boolean {
    return !this.lobbyModal.classList.contains('hidden');
  }

  update(update: HudUpdate): void {
    const snap = update.snapshot;
    if (!snap) return;
    const view = snap.view;
    this.pillRound.textContent = `圈风 ${WIND_CHARS[view.roundWind] ?? '东'}`;
    this.pillWall.textContent = `牌墙 ${view.wallCount}`;
    const allowBelow = Boolean(snap.roomSettings?.allowBelowMinFan);
    this.pillRule.textContent = allowBelow ? '不足8番可胡' : '8 番起胡';
    this.pillRule.classList.toggle('relaxed', allowBelow);
    this.pillTurn.textContent = update.turnText;
    this.pillTurn.classList.toggle('thinking', update.pending);
    if (this.portStatus.dataset.mode !== update.modeText) {
      this.portStatus.dataset.mode = update.modeText;
      this.portStatus.textContent = update.modeText;
    }
    this.hintText.textContent = update.hint;

    this.setActionAnchor(update.anchor.x, update.anchor.y);
    this.renderPlayers(snap);
    this.renderButtons(update.buttons, update.pending);
    if (update.notice) {
      this.actionNotice.textContent = update.notice;
      this.actionNotice.classList.remove('hidden');
    } else {
      this.actionNotice.textContent = '';
      this.actionNotice.classList.add('hidden');
    }
    const showDock = update.buttons.length > 0 || update.pending || Boolean(update.notice);
    this.actionDock.classList.toggle('hidden', !showDock);
    this.renderTingHints(update.tingHints);
  }

  setActionAnchor(x: number, y: number): void {
    const maxX = Math.max(60, window.innerWidth - 60);
    const clampedX = Math.min(maxX, Math.max(60, x));
    const clampedY = Math.min(window.innerHeight - 96, Math.max(116, y));
    this.actionDock.style.left = `${clampedX}px`;
    this.actionDock.style.top = `${clampedY}px`;
  }

  private renderPlayers(snap: GameSnapshot): void {
    const view = snap.view;
    const order = view.playerOrder;
    const dealerIdx = Math.max(0, order.indexOf(view.dealerId));
    const viewerIdx = Math.max(0, order.indexOf(view.viewerId));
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
      const rel = (i - viewerIdx + 4) % 4;
      const role = pid === view.viewerId ? '你' : ROLE_BY_INDEX[rel] ?? `玩家${rel + 1}`;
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
    const show = buttons.length > 0 || pending;
    this.actionDock.classList.toggle('hidden', !show);
    if (buttons.length === 0) {
      if (pending) {
        this.actionRow.append(el('span', 'thinking-chip', '等待确认…'));
      }
      return;
    }
    for (const b of buttons) {
      const btn = el('button', `btn ${b.tone ?? 'ghost'} action-btn${b.tiles?.length ? ' has-tiles' : ''}`);
      btn.type = 'button';
      if (b.title) btn.title = b.title;
      if (b.tiles?.length) {
        const strip = el('div', 'btn-tiles');
        for (const tile of b.tiles) {
          const img = new Image();
          img.src = tile.src;
          img.alt = tile.alt;
          img.className = 'tile-thumb';
          img.draggable = false;
          strip.append(img);
        }
        btn.append(strip);
      }
      const textWrap = el('span', 'btn-text');
      textWrap.append(el('span', 'btn-main', b.label));
      if (b.sublabel) textWrap.append(el('span', 'btn-sub', b.sublabel));
      btn.append(textWrap);
      btn.disabled = Boolean(b.disabled) || pending;
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (!btn.disabled) b.onClick();
      });
      this.actionRow.append(btn);
    }
  }

  private renderTingHints(hints: TingHintView[]): void {
    if (!hints.length) {
      this.tingHint.classList.add('hidden');
      this.tingList.innerHTML = '';
      return;
    }
    this.tingHint.classList.remove('hidden');
    this.tingList.innerHTML = '';
    for (const hint of hints) {
      const item = el('div', 'ting-item');
      const img = new Image();
      img.src = hint.src;
      img.alt = faceLabel(hint.face);
      img.className = 'ting-tile';
      img.draggable = false;
      const meta = el('div', 'ting-meta');
      meta.append(el('span', 'ting-fan', hint.fanText), el('span', 'ting-remain', `余 ${hint.remaining} 张`));
      item.append(img, meta);
      this.tingList.append(item);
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

  showResult(snap: GameSnapshot, winTileSrc?: string): void {
    if (this.resultVisible) return;
    const view = snap.view;
    const win = view.winResult;
    const draw = view.drawResult;
    if (!win && !draw) return;
    this.resultVisible = true;
    this.fanList.innerHTML = '';
    this.settleList.innerHTML = '';
    this.modalTile.innerHTML = '';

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
      const flowerNote =
        typeof nonFlower === 'number' && totalFan !== nonFlower ? `（牌型 ${nonFlower} + 花牌 ${totalFan - nonFlower}）` : '';
      this.modalSubtitle.textContent = `${methodText} · 共 ${totalFan} 番${flowerNote}`;

      if (winTileSrc) {
        const img = new Image();
        img.src = winTileSrc;
        img.alt = `和牌张 ${faceLabel(win.winningTile.face)}`;
        img.className = 'result-tile-img';
        const label = el('span', 'result-tile-label', '和牌张');
        this.modalTile.append(label, img);
      }

      const grouped = new Map<string, { name: string; points: number; count: number }>();
      for (const occ of analysis.occurrences ?? []) {
        const key = `${occ.fanCode ?? occ.name}:${occ.name}`;
        const existing = grouped.get(key);
        if (existing) existing.count += 1;
        else grouped.set(key, { name: normalizeFanName(occ.name), points: occ.points, count: 1 });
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
        row.append(el('span', `settle-value ${delta > 0 ? 'plus' : delta < 0 ? 'minus' : ''}`, delta > 0 ? `+${delta}` : `${delta}`));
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
