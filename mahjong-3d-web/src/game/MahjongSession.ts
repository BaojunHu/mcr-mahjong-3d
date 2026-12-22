import {
  analyzeMcrHand,
  analyzeMcrHandProgress,
  type McrDeclaredMeld,
  type McrStructureTile,
} from 'miaoda-game-mcr-mahjong-analysis-core';
import type { McrClaimOption } from 'miaoda-game-mcr-mahjong-rules';
import { HUMAN_ID, PLAYER_NAMES, WIND_CHARS } from '../config';
import { AudioManager } from '../audio/AudioManager';
import { DataPort } from '../net/DataPort';
import { LocalGateway, makeClientAction } from '../net/LocalGateway';
import {
  PROTOCOL_VERSION,
  RULES_VERSION,
  type ClientAction,
  type ClientActionType,
  type GameSnapshot,
  type RuleEvent,
} from '../net/protocol';
import { decideBotClaim, decideBotTurn, describeDecision } from '../rules/bot';
import { describeClaimOption, faceLabel, isFlowerFace, parseTileId, sortTiles } from '../rules/faces';
import { GameScene } from '../scene/GameScene';
import { buildMockScenario, findMockScenario } from '../debug/mockScenarios';
import { Hud, type ActionButton, type HudUpdate, type RoomFormSettings, type TingHintView } from '../ui/Hud';

type HumanActionInput = Omit<ClientAction, 'clientActionId' | 'roundId' | 'baseEventSeq'>;

interface RoomSettingsState {
  allowBelowMinFan: boolean;
  roundWind: 'E' | 'S' | 'W' | 'N';
}

const SETTINGS_STORAGE_KEY = 'mahjong3d.roomSettings.v1';

interface PlannedStep {
  input: HumanActionInput;
  delayMs: number;
  source: 'bot' | 'auto';
}

const ROLE_BY_REL = ['你', '下家', '对家', '上家'];

function roleLabel(snapshot: GameSnapshot, playerId: string): string {
  const view = snapshot.view;
  if (playerId === view.viewerId) return '你';
  const order = view.playerOrder;
  const vi = order.indexOf(view.viewerId);
  const pi = order.indexOf(playerId);
  const rel = (pi - vi + 4) % 4;
  return PLAYER_NAMES[playerId] ?? ROLE_BY_REL[rel] ?? `玩家${rel}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export class MahjongSession {
  readonly gateway: LocalGateway;
  readonly scene: GameScene;
  readonly audio: AudioManager;
  readonly hud: Hud;
  readonly port: DataPort;

  private snapshot: GameSnapshot | null = null;
  private selectedTileId: string | null = null;
  private pending = false;
  private pumping = false;
  private pumpAgain = false;
  private roundToken = 0;
  private resultTimer: number | null = null;
  private resultRoundId: string | null = null;
  private muted = false;
  private disposed = false;
  private tingCacheKey = '';
  private tingCache: TingHintView[] = [];
  private botsPaused = false;
  private settings: RoomSettingsState = this.loadSettings();

  constructor(scene: GameScene, audio: AudioManager, hudRoot: HTMLElement) {
    this.scene = scene;
    this.audio = audio;
    this.port = new DataPort();
    this.gateway = new LocalGateway({
      seed: Math.floor(Math.random() * 0x7fffffff),
      roundWind: this.settings.roundWind,
      allowBelowMinFan: this.settings.allowBelowMinFan,
    });
    this.hud = new Hud(hudRoot, {
      onNewRound: () => this.newRound(),
      onCreateRoom: () => this.openRoomSettings(),
      onStartRoom: (settings) => this.startRoom(settings),
      onLoadMock: (id) => this.loadMock(id),
      onResumeBots: () => this.setBotsPaused(false),
      onToggleMute: () => this.toggleMute(),
      onClearPort: () => this.clearPort(),
    });

    this.scene.setCallbacks({
      onTileTap: (tileId) => this.handleTileTap(tileId),
      onTableTap: () => this.handleTableTap(),
      onDiscardDrop: (tileId) => this.handleDiscardDrop(tileId),
    });

    this.gateway.onSnapshot((snap) => this.onSnapshot(snap));
    this.gateway.onEvent((event) => this.onRuleEvent(event));
    window.addEventListener('resize', this.handleViewportResize);
    window.addEventListener('orientationchange', this.handleViewportResize);
  }

  private handleViewportResize = (): void => {
    const anchor = this.scene.getHandAnchorPosition();
    this.hud.setActionAnchor(anchor.x, anchor.y);
  };

  private thumbForFace(face: string): string {
    return this.scene.getFaceThumbnail(face) ?? '';
  }

  private tileIcons(faces: string[]): Array<{ src: string; alt: string }> {
    return faces.map((face) => ({ src: this.thumbForFace(face), alt: faceLabel(face) }));
  }

  private claimFaces(option: McrClaimOption, claimedFace: string | undefined): string[] {
    if (option.kind === 'win') {
      return claimedFace ? [claimedFace] : [];
    }
    const faces = [
      ...(claimedFace ? [claimedFace] : []),
      ...option.handTileIds.map((id) => parseTileId(id).face),
    ];
    return sortTiles(faces.map((face) => parseTileId(`${face}:0`))).map((t) => t.face);
  }

  private resolveClaimedFace(snap: GameSnapshot): string | undefined {
    const cw = snap.view.claimWindow;
    if (!cw) return undefined;
    if (cw.tileId) return parseTileId(cw.tileId).face;
    if (cw.kind === 'added-kong') {
      // 他家加杠的牌面对非杠家隐藏；若该玩家只有一个明刻，则可推知其杠牌牌面
      const pungs = (snap.view.melds[cw.sourcePlayerId] ?? []).filter(
        (meld): meld is Extract<typeof meld, { tiles: unknown }> =>
          'tiles' in meld && meld.kind === 'pung',
      );
      if (pungs.length === 1) return pungs[0].tiles[0]?.face;
    }
    return undefined;
  }

  private loadSettings(): RoomSettingsState {
    try {
      const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<RoomSettingsState>;
        const roundWind =
          parsed.roundWind === 'E' || parsed.roundWind === 'S' || parsed.roundWind === 'W' || parsed.roundWind === 'N'
            ? parsed.roundWind
            : 'E';
        return { allowBelowMinFan: Boolean(parsed.allowBelowMinFan), roundWind };
      }
    } catch {
      // ignore storage errors
    }
    return { allowBelowMinFan: false, roundWind: 'E' };
  }

  private saveSettings(): void {
    try {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // ignore storage errors
    }
  }

  private openRoomSettings(): void {
    this.hud.openRoomSettings({ ...this.settings });
  }

  startRoom(settings: RoomFormSettings): void {
    this.settings = {
      allowBelowMinFan: settings.allowBelowMinFan,
      roundWind: settings.roundWind,
    };
    this.saveSettings();
    this.hud.hideRoomSettings();
    this.startNewRound(undefined, this.settings);
  }

  async start(): Promise<void> {
    this.roundToken += 1;
    this.gateway.onConnection((state) => {
      if (state.status === 'connected') {
        this.hud.setPortStatus(`本地规则引擎 · 已连接`);
      }
    });
    await this.gateway.init();
    this.logRoundInit();
    this.hud.openRoomSettings({ ...this.settings });
    this.queuePump();
  }

  getSnapshot(): GameSnapshot | null {
    return this.snapshot;
  }

  toggleMute(): void {
    this.muted = !this.muted;
    this.audio.setMuted(this.muted);
    this.hud.setMuted(this.muted);
  }

  private clearPort(): void {
    this.hud.clearPort();
  }

  newRound(seed?: number): void {
    this.startNewRound(seed, this.settings);
  }

  private startNewRound(seed: number | undefined, settings: RoomSettingsState): void {
    this.roundToken += 1;
    if (this.resultTimer !== null) {
      window.clearTimeout(this.resultTimer);
      this.resultTimer = null;
    }
    this.resultRoundId = null;
    this.selectedTileId = null;
    this.pending = false;
    this.pumpAgain = false;
    this.botsPaused = false;
    this.hud.setBotsPaused(false);
    this.hud.hideResult();
    this.audio.play('deal');
    this.gateway.newRound({
      seed,
      roundWind: settings.roundWind,
      allowBelowMinFan: settings.allowBelowMinFan,
    });
    this.logRoundInit();
    this.queuePump();
  }

  /** 快捷测试：直接载入指定的 Mock 局面（吃/碰/杠/听/胡等） */
  loadMock(id: string): void {
    const scenario = findMockScenario(id);
    if (!scenario) return;
    this.roundToken += 1;
    if (this.resultTimer !== null) {
      window.clearTimeout(this.resultTimer);
      this.resultTimer = null;
    }
    this.resultRoundId = null;
    this.selectedTileId = null;
    this.pending = false;
    this.pumpAgain = false;
    this.hud.hideResult();
    this.hud.hideRoomSettings();
    this.audio.play('deal');
    this.botsPaused = Boolean(scenario.pauseBots);
    this.hud.setBotsPaused(this.botsPaused);
    this.gateway.loadMockState(buildMockScenario(scenario.id));
    const env = this.port.emit('mock_scenario', {
      id: scenario.id,
      label: scenario.label,
      pauseBots: this.botsPaused,
    });
    this.hud.appendPortEntry({
      seq: env.seq,
      type: 'mock_scenario',
      summary: `[Mock] ${scenario.label} · ${scenario.description}`,
      json: JSON.stringify({ v: env.v, type: env.type, seq: env.seq, payload: env.payload }),
    });
    this.queuePump();
  }

  setBotsPaused(paused: boolean): void {
    if (this.botsPaused === paused) return;
    this.botsPaused = paused;
    this.hud.setBotsPaused(paused);
    if (!paused) this.queuePump();
  }

  private logRoundInit(): void {
    const snap = this.snapshot;
    if (!snap) return;
    const allowBelow = Boolean(snap.roomSettings?.allowBelowMinFan);
    const env = this.port.emit('round_init', {
      roomId: snap.roomId,
      roundId: snap.roundId,
      rulesetId: snap.rulesetId,
      rulesVersion: snap.rulesVersion,
      viewerId: snap.viewerId,
      roomSettings: snap.roomSettings,
    });
    this.hud.appendPortEntry({
      seq: env.seq,
      type: 'round_init',
      summary: `新开牌局 · ${snap.viewerId} 视角 · ${snap.rulesetId} · ${allowBelow ? '不足8番可胡' : '8番起胡'}`,
      json: JSON.stringify({ v: env.v, type: env.type, seq: env.seq, payload: env.payload }),
    });
  }

  private onSnapshot(snap: GameSnapshot): void {
    this.snapshot = snap;
    const view = snap.view;
    const humanCanDiscard =
      view.phase === 'discard' &&
      view.activePlayerId === HUMAN_ID &&
      !view.winResult &&
      !view.drawResult;
    if (humanCanDiscard) {
      if (this.selectedTileId && !view.ownHand.some((t) => t.id === this.selectedTileId)) {
        this.selectedTileId = null;
      }
    } else {
      this.selectedTileId = null;
    }

    this.syncScene(true);
    this.syncHud();

    if (view.winResult || view.drawResult) {
      this.scheduleResult(snap);
    } else if (!this.pending) {
      this.queuePump();
    }
  }

  private scheduleResult(snap: GameSnapshot): void {
    if (this.resultRoundId === snap.roundId) return;
    this.resultRoundId = snap.roundId;
    const isWin = Boolean(snap.view.winResult);
    const winnerId = snap.view.winResult?.winnerId ?? null;
    const summary = isWin
      ? `${winnerId ? roleLabel(snap, winnerId) : '玩家'} 和牌 · ${snap.view.winResult?.settlement.totalFan ?? 0} 番`
      : '流局';
    const env = this.port.emit('hand_finished', {
      roundId: snap.roundId,
      winnerId,
      winMethod: snap.view.winResult?.winMethod ?? null,
      totalFan: snap.view.winResult?.settlement.totalFan ?? null,
      deltas: snap.view.winResult?.settlement.deltas ?? null,
      drawReason: snap.view.drawResult?.reason ?? null,
    });
    this.hud.appendPortEntry({
      seq: env.seq,
      type: 'hand_finished',
      summary,
      json: JSON.stringify({ v: env.v, type: env.type, seq: env.seq, payload: env.payload }),
    });
    this.audio.play(isWin ? 'win' : 'pass');
    if (this.resultTimer !== null) window.clearTimeout(this.resultTimer);
    this.resultTimer = window.setTimeout(() => {
      this.resultTimer = null;
      if (this.snapshot?.roundId === snap.roundId) {
        const winTileFace = snap.view.winResult?.winningTile.face;
        this.hud.showResult(snap, winTileFace ? this.thumbForFace(winTileFace) : undefined);
      }
    }, 720);
  }

  private onRuleEvent(event: RuleEvent): void {
    switch (event.type) {
      case 'tile-drawn':
        this.audio.play('draw');
        break;
      case 'tile-discarded':
        this.audio.play('discard');
        break;
      case 'meld-declared':
        this.audio.play('meld');
        break;
      case 'flower-replaced':
        this.audio.play('draw');
        break;
      case 'hand-won':
        this.audio.play('win');
        break;
      case 'hand-drawn':
        this.audio.play('pass');
        break;
      default:
        break;
    }
  }

  private isFinished(): boolean {
    const view = this.snapshot?.view;
    return !view || Boolean(view.winResult || view.drawResult) || view.phase === 'finished';
  }

  private queuePump(): void {
    if (this.disposed) return;
    if (this.pumping) {
      this.pumpAgain = true;
      return;
    }
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.disposed) return;
    this.pumping = true;
    const token = this.roundToken;
    try {
      let guard = 0;
      while (guard < 6000) {
        guard += 1;
        if (token !== this.roundToken || this.disposed) break;
        if (this.isFinished()) break;
        if (this.pending) break;
        const step = this.planNextStep();
        if (!step) break;
        if (step.delayMs > 0) await sleep(step.delayMs);
        if (token !== this.roundToken || this.disposed) break;
        if (this.pending) break;
        await this.executeAction(step.input, step.source);
      }
    } finally {
      this.pumping = false;
      if (this.pumpAgain) {
        this.pumpAgain = false;
        if (!this.disposed && this.snapshot && !this.isFinished() && !this.pending) {
          void this.pump();
        }
      }
    }
  }

  private planNextStep(): PlannedStep | null {
    if (this.botsPaused) return null;
    const snap = this.snapshot;
    if (!snap) return null;
    const view = snap.view;
    if (view.winResult || view.drawResult || view.phase === 'finished') return null;
    const la = view.legalActions;

    if (view.phase === 'claim') {
      if (la.claimOptions.length > 0) return null; // 等待玩家选择吃碰杠胡或过
      if (la.canPassClaim) {
        return { input: { type: 'pass-claim', playerId: HUMAN_ID }, delayMs: 0, source: 'auto' };
      }
      for (const pid of view.playerOrder) {
        if (pid === HUMAN_ID) continue;
        const pv = this.gateway.getPlayerView(pid);
        if (pv.phase !== 'claim') continue;
        const decision = decideBotClaim(pv);
        if (!decision) continue;
        const input = { ...decision, playerId: pid } as HumanActionInput;
        return {
          input,
          delayMs: decision.type === 'pass-claim' ? 0 : 460,
          source: 'bot',
        };
      }
      return null;
    }

    if (view.activePlayerId === HUMAN_ID) {
      if (la.canReplaceFlower) {
        return { input: { type: 'replace-flower', playerId: HUMAN_ID }, delayMs: 220, source: 'auto' };
      }
      if (la.canDrawReplacement) {
        return { input: { type: 'draw-replacement', playerId: HUMAN_ID }, delayMs: 240, source: 'auto' };
      }
      if (la.canDraw) {
        return { input: { type: 'draw', playerId: HUMAN_ID }, delayMs: 230, source: 'auto' };
      }
      if (view.phase === 'flower' && la.canDiscardFlower) {
        return { input: { type: 'discard-flower', playerId: HUMAN_ID }, delayMs: 220, source: 'auto' };
      }
      if (la.selfDrawAnalysis && la.discardTileIds.length === 0) {
        return { input: { type: 'declare-self-draw', playerId: HUMAN_ID }, delayMs: 320, source: 'auto' };
      }
      if (la.canPassClaim) {
        return { input: { type: 'pass-claim', playerId: HUMAN_ID }, delayMs: 0, source: 'auto' };
      }
      return null;
    }

    const active = view.activePlayerId;
    const bv = this.gateway.getPlayerView(active);
    const decision = decideBotTurn(bv);
    if (!decision) return null;
    const input = { ...decision, playerId: active } as HumanActionInput;
    let delayMs = 380;
    if (decision.type === 'draw' || decision.type === 'draw-replacement' || decision.type === 'replace-flower') {
      delayMs = 240;
    } else if (decision.type === 'discard') {
      delayMs = 430;
    } else if (decision.type === 'declare-self-draw') {
      delayMs = 520;
    } else if (decision.type === 'pass-claim') {
      delayMs = 0;
    }
    return { input, delayMs, source: 'bot' };
  }

  private async executeAction(input: HumanActionInput, source: 'human' | 'bot' | 'auto'): Promise<void> {
    if (!this.snapshot) return;
    const action = makeClientAction(input, this.snapshot);
    this.logAction(action, source);
    const result = await this.gateway.submit(action);
    if (!result.ok) {
      this.hud.showToast(result.error?.message ? `操作失败：${result.error.message}` : '操作未被规则允许', 'error');
      this.audio.play('error');
    }
  }

  private logAction(action: ClientAction, source: 'human' | 'bot' | 'auto'): void {
    const snap = this.snapshot;
    if (!snap) return;
    const previewAction = {
      ...action,
      option:
        action.option && action.option.kind === 'win'
          ? { kind: 'win', analysis: { total: action.option.analysis.total } }
          : action.option,
    };
    const env = this.port.emit('action', {
      roomId: snap.roomId,
      roundId: action.roundId,
      baseEventSeq: action.baseEventSeq,
      action,
    });
    const role = roleLabel(snap, action.playerId);
    const summary = `[${role}] ${describeAction(action)}${source === 'human' ? '' : ` · ${source === 'bot' ? '自动' : '托管'}`}`;
    this.hud.appendPortEntry({
      seq: env.seq,
      type: 'action',
      summary,
      json: JSON.stringify({
        v: env.v,
        type: 'action',
        seq: env.seq,
        payload: {
          roomId: snap.roomId,
          roundId: action.roundId,
          baseEventSeq: action.baseEventSeq,
          action: previewAction,
        },
      }),
    });
  }

  private handleTileTap(tileId: string): void {
    if (!this.snapshot || this.pending || this.isFinished()) return;
    const view = this.snapshot.view;
    const canDiscard =
      view.phase === 'discard' &&
      view.activePlayerId === HUMAN_ID &&
      view.legalActions.discardTileIds.includes(tileId);
    if (!canDiscard) return;
    if (this.selectedTileId === tileId) {
      // 第二次点击已选中的牌：直接打出
      this.selectedTileId = null;
      void this.submitHumanAction({ type: 'discard', playerId: HUMAN_ID, tileId });
      return;
    }
    this.selectedTileId = tileId;
    this.audio.play('select');
    this.syncScene(true);
    this.syncHud();
  }

  private handleTableTap(): void {
    if (!this.snapshot || this.pending) return;
    if (this.selectedTileId) {
      const view = this.snapshot.view;
      if (
        view.phase === 'discard' &&
        view.activePlayerId === HUMAN_ID &&
        view.legalActions.discardTileIds.includes(this.selectedTileId)
      ) {
        void this.submitHumanAction({ type: 'discard', playerId: HUMAN_ID, tileId: this.selectedTileId });
      }
    }
  }

  private handleDiscardDrop(tileId: string): void {
    if (!this.snapshot || this.pending) return;
    const view = this.snapshot.view;
    if (
      view.phase !== 'discard' ||
      view.activePlayerId !== HUMAN_ID ||
      !view.legalActions.discardTileIds.includes(tileId)
    ) {
      return;
    }
    this.selectedTileId = null;
    void this.submitHumanAction({ type: 'discard', playerId: HUMAN_ID, tileId });
  }

  private discardSelected(): void {
    if (!this.snapshot || this.pending || !this.selectedTileId) return;
    const view = this.snapshot.view;
    if (
      view.phase === 'discard' &&
      view.activePlayerId === HUMAN_ID &&
      view.legalActions.discardTileIds.includes(this.selectedTileId)
    ) {
      void this.submitHumanAction({ type: 'discard', playerId: HUMAN_ID, tileId: this.selectedTileId });
    }
  }

  private submitClaim(option: McrClaimOption): void {
    const snap = this.snapshot;
    if (!snap) return;
    const type: ClientActionType =
      option.kind === 'win' && snap.view.claimWindow?.kind === 'added-kong'
        ? 'claim-added-kong-win'
        : 'claim-discard';
    void this.submitHumanAction({ type, playerId: HUMAN_ID, option });
  }

  private passClaim(): void {
    void this.submitHumanAction({ type: 'pass-claim', playerId: HUMAN_ID });
  }

  private async submitHumanAction(input: HumanActionInput): Promise<void> {
    if (this.pending || this.isFinished()) return;
    this.pending = true;
    const wasDiscard = input.type === 'discard' || input.type.startsWith('claim') || input.type === 'pass-claim';
    if (wasDiscard) this.selectedTileId = null;
    this.syncScene(false);
    this.syncHud();
    try {
      await this.executeAction(input, 'human');
    } finally {
      this.pending = false;
      if (this.snapshot) {
        this.syncScene(true);
        this.syncHud();
      }
      this.queuePump();
    }
  }

  private syncScene(animate: boolean): void {
    const snap = this.snapshot;
    if (!snap) return;
    const view = snap.view;
    const canDiscard =
      view.phase === 'discard' &&
      view.activePlayerId === HUMAN_ID &&
      !view.winResult &&
      !view.drawResult;
    const discardable = new Set<string>(canDiscard ? view.legalActions.discardTileIds : []);
    this.scene.applySnapshot(
      snap,
      {
        selectableIds: discardable,
        draggableIds: new Set(discardable),
        selectedId: this.selectedTileId,
      },
      animate,
    );
  }

  private syncHud(): void {
    const snap = this.snapshot;
    if (!snap) return;
    const view = snap.view;
    const la = view.legalActions;
    const finished = this.isFinished();
    const buttons: ActionButton[] = [];
    let hint = '';
    let turnText = '';
    let notice = '';

    const humanClaim =
      view.phase === 'claim' && la.claimOptions.length > 0 && !finished;

    if (finished) {
      turnText = '本局结束';
      hint = '点击「再来一局」或右上角「新开一局」继续';
    } else if (humanClaim) {
      turnText = '请响应';
      hint = '点击手牌上方的牌型选择吃 / 碰 / 杠 / 胡，或点击「过」';
      if (!la.claimOptions.some((o) => o.kind === 'win')) {
        notice = this.computeClaimNotice(snap);
      }
      const claimedFace = this.resolveClaimedFace(snap);
      const options = [...la.claimOptions].sort((a, b) => rankClaim(a) - rankClaim(b));
      const seen = new Set<string>();
      options.forEach((option, index) => {
        const faces = this.claimFaces(option, claimedFace);
        const dedupeKey = `${option.kind}:${faces.join(',')}`;
        if (seen.has(dedupeKey)) return;
        seen.add(dedupeKey);
        const label =
          option.kind === 'win'
            ? '胡'
            : option.kind === 'kong'
              ? '杠'
              : option.kind === 'pung'
                ? '碰'
                : '吃';
        const tone =
          option.kind === 'win'
            ? 'win'
            : option.kind === 'kong'
              ? 'danger'
              : option.kind === 'pung'
                ? 'amber'
                : 'primary';
        const sub =
          option.kind === 'win'
            ? `${option.analysis.total} 番`
            : option.kind === 'chow'
              ? '顺子'
              : option.kind === 'pung'
                ? '刻子'
                : '杠';
        buttons.push({
          key: `claim-${option.kind}-${index}`,
          label,
          sublabel: sub,
          tiles: this.tileIcons(faces),
          tone,
          onClick: () => this.submitClaim(option),
        });
      });
      if (la.canPassClaim) {
        buttons.push({
          key: 'pass-claim',
          label: '过',
          tone: 'ghost',
          onClick: () => this.passClaim(),
        });
      }
    } else if (view.phase === 'claim') {
      turnText = '等待响应';
      hint = la.canPassClaim ? '等待其他玩家响应…' : '等待响应结果…';
    } else if (view.activePlayerId === HUMAN_ID) {
      if (view.phase === 'draw' || view.phase === 'replacement' || view.phase === 'flower') {
        turnText = '轮到你摸牌';
        hint = '正在摸牌 / 补花…';
      } else {
        const selected = this.selectedTileId;
        const selectedFace = selected ? parseTileId(selected).face : null;
        turnText = selectedFace ? `已选 ${faceLabel(selectedFace)}` : '轮到你出牌';
        hint = selected
          ? '再次点击该牌、点击「打出」或把牌拖到出牌区'
          : '点击手牌选中，再点一次直接打出（也可拖到出牌区）';
        if (selected && selectedFace) {
          buttons.push({
            key: 'discard',
            label: '打出',
            tiles: this.tileIcons([selectedFace]),
            tone: 'primary',
            disabled: !la.discardTileIds.includes(selected),
            onClick: () => this.discardSelected(),
          });
        }
        if (la.selfDrawAnalysis) {
          const winTileId = view.lastDrawnTileId ?? selected;
          const winFace = winTileId ? parseTileId(winTileId).face : undefined;
          buttons.push({
            key: 'self-draw',
            label: '自摸',
            sublabel: `${la.selfDrawAnalysis.total} 番`,
            tiles: winFace ? this.tileIcons([winFace]) : undefined,
            tone: 'win',
            onClick: () => {
              void this.submitHumanAction({ type: 'declare-self-draw', playerId: HUMAN_ID });
            },
          });
        }
        la.concealedKongOptions.forEach((opt, idx) => {
          const faces = opt.tileIds.map((id) => parseTileId(id).face);
          buttons.push({
            key: `concealed-kong-${idx}`,
            label: '暗杠',
            sublabel: faces[0] ? faceLabel(faces[0]) : '',
            tiles: this.tileIcons(faces),
            tone: 'amber',
            onClick: () => {
              void this.submitHumanAction({
                type: 'declare-concealed-kong',
                playerId: HUMAN_ID,
                tileIds: [...opt.tileIds],
              });
            },
          });
        });
        la.addedKongOptions.forEach((opt, idx) => {
          const face = parseTileId(opt.tileId).face;
          buttons.push({
            key: `added-kong-${idx}`,
            label: '加杠',
            sublabel: faceLabel(face),
            tiles: this.tileIcons([face, face, face, face]),
            tone: 'amber',
            onClick: () => {
              void this.submitHumanAction({
                type: 'declare-added-kong',
                playerId: HUMAN_ID,
                meldIndex: opt.meldIndex,
                tileId: opt.tileId,
              });
            },
          });
        });
        if (la.canDiscardFlower) {
          const flowerFace = view.pendingFlowerTileId ? parseTileId(view.pendingFlowerTileId).face : undefined;
          buttons.push({
            key: 'discard-flower',
            label: '打花',
            tiles: flowerFace ? this.tileIcons([flowerFace]) : undefined,
            tone: 'ghost',
            onClick: () => {
              void this.submitHumanAction({ type: 'discard-flower', playerId: HUMAN_ID });
            },
          });
        }
      }
    } else {
      turnText = `等待 ${roleLabel(snap, view.activePlayerId)}`;
      hint = `等待 ${roleLabel(snap, view.activePlayerId)} 行动…`;
    }

    const roundWind = WIND_CHARS[view.roundWind] ?? '东';
    const allowBelow = Boolean(snap.roomSettings?.allowBelowMinFan);
    const modeText = `本地规则引擎 · ${snap.rulesetId} · 圈风${roundWind} · ${allowBelow ? '不足8番可胡' : '8番起胡'}`;
    const update: HudUpdate = {
      snapshot: snap,
      selectedTileId: this.selectedTileId,
      buttons,
      hint,
      turnText: this.pending ? '正在提交…' : turnText,
      modeText,
      pending: this.pending,
      anchor: this.scene.getHandAnchorPosition(),
      tingHints: this.getTingHints(snap),
      notice,
    };
    this.hud.update(update);
  }

  /**
   * 判断“当前吃/碰/杠的这张牌，是否本来能让手牌成和牌型但不满足 8 番起胡”。
   * 规则库只返回合法的可和选项（≥8 番），这里额外做解释性诊断，避免玩家误以为漏掉了“胡”。
   */
  private computeClaimNotice(snap: GameSnapshot): string {
    const view = snap.view;
    const windowInfo = view.claimWindow;
    if (!windowInfo) return '';
    const claimedFace = this.resolveClaimedFace(snap);
    if (!claimedFace || isFlowerFace(claimedFace)) return '';
    const melds = this.analysisMelds(view, HUMAN_ID);
    if (!melds) return '';
    const expected = 13 - 3 * melds.length;
    if (view.ownHand.length !== expected) return '';

    const order = view.playerOrder;
    const dealerIdx = Math.max(0, order.indexOf(view.dealerId));
    const viewerIdx = Math.max(0, order.indexOf(view.viewerId));
    const winds = ['E', 'S', 'W', 'N'] as const;
    const seatWind = winds[(viewerIdx - dealerIdx + 4) % 4];
    const source = windowInfo.kind === 'added-kong' ? 'robbed-kong' : 'discard';
    try {
      const res = analyzeMcrHand({
        concealedTilesBeforeWin: view.ownHand.map((t) => t.face as McrStructureTile),
        declaredMelds: melds,
        winningTile: claimedFace as McrStructureTile,
        roundWind: view.roundWind as 'E' | 'S' | 'W' | 'N',
        seatWind,
        event: { source, flowerCount: view.ownFlowers.length },
      });
      if (res.ok) {
        return '检测到可和牌牌型但规则库未给出「胡」选项，请保留局面反馈排查';
      }
      if (res.reason === 'below-minimum') {
        return source === 'robbed-kong'
          ? '牌型已成，但不足 8 番起胡（仅抢杠可按当前番数判断）'
          : '牌型已成，但番数不足 8 番起胡，所以只能选择吃 / 碰 / 杠或过';
      }
    } catch {
      // 忽略诊断异常，不影响正常操作
    }
    return '';
  }

  private getTingHints(snap: GameSnapshot): TingHintView[] {
    const view = snap.view;
    // 响应窗口期间优先展示吃/碰/杠/胡浮动卡，避免听牌面板抢注意力
    if (view.phase === 'claim' || view.phase === 'finished' || view.winResult || view.drawResult) {
      return [];
    }
    const key = `${snap.roundId}:${snap.lastEventSeq}:${view.ownHand.map((t) => t.id).join(',')}:${view.ownFlowers.length}`;
    if (key === this.tingCacheKey) return this.tingCache;
    this.tingCacheKey = key;
    this.tingCache = this.computeTingHints(snap);
    return this.tingCache;
  }

  private analysisMelds(view: GameSnapshot['view'], playerId: string): McrDeclaredMeld[] | null {
    const list = view.melds[playerId] ?? [];
    const out: McrDeclaredMeld[] = [];
    for (const meld of list) {
      if (!('tiles' in meld)) return null;
      if (meld.kind === 'chow') {
        const sorted = sortTiles(meld.tiles).map((t) => t.face);
        if (sorted.length !== 3) return null;
        out.push({ kind: 'sequence', tiles: [sorted[0], sorted[1], sorted[2]] } as McrDeclaredMeld);
      } else if (meld.kind === 'pung') {
        const face = meld.tiles[0]?.face;
        if (!face) return null;
        out.push({ kind: 'triplet', tile: face as McrStructureTile });
      } else if (meld.kind === 'kong') {
        const face = meld.tiles[0]?.face;
        if (!face) return null;
        out.push({ kind: 'kong', tile: face as McrStructureTile, exposure: meld.exposure });
      }
    }
    return out;
  }

  private computeTingHints(snap: GameSnapshot): TingHintView[] {
    const view = snap.view;
    if (view.winResult || view.drawResult) return [];
    const humanMelds = this.analysisMelds(view, HUMAN_ID);
    if (!humanMelds) return [];
    const concealed = view.ownHand;
    const expected = 13 - 3 * humanMelds.length;
    if (concealed.length !== expected) return [];

    const visible: McrStructureTile[] = [];
    const pushVisible = (face: string): void => {
      if (!isFlowerFace(face)) visible.push(face as McrStructureTile);
    };
    for (const t of view.discardPile) pushVisible(t.face);
    for (const pid of view.playerOrder) {
      if (pid === HUMAN_ID) continue;
      for (const meld of view.melds[pid] ?? []) {
        if ('tiles' in meld) {
          for (const t of meld.tiles) pushVisible(t.face);
        }
      }
    }

    const concealedFaces = concealed.map((t) => t.face as McrStructureTile);
    try {
      const progress = analyzeMcrHandProgress({
        concealedTiles: concealedFaces,
        declaredMelds: humanMelds,
        visibleTiles: visible,
      });
      if (!progress.ok || progress.nextAction !== 'draw' || progress.shanten !== 0) return [];
      const waits = progress.effectiveTiles.filter((t) => t.resultingShanten === -1);
      if (!waits.length) return [];

      const order = view.playerOrder;
      const dealerIdx = Math.max(0, order.indexOf(view.dealerId));
      const viewerIdx = Math.max(0, order.indexOf(view.viewerId));
      const winds = ['E', 'S', 'W', 'N'] as const;
      const seatWind = winds[(viewerIdx - dealerIdx + 4) % 4];

      return waits.map((w) => {
        let fanText = '未成 8 番';
        try {
          const analysis = analyzeMcrHand({
            concealedTilesBeforeWin: concealedFaces,
            declaredMelds: humanMelds,
            winningTile: w.tile,
            roundWind: view.roundWind as 'E' | 'S' | 'W' | 'N',
            seatWind,
            event: { source: 'discard', flowerCount: view.ownFlowers.length },
          });
          if (analysis.ok) fanText = `${analysis.analysis.total} 番`;
        } catch {
          // 忽略算番异常，保留基础提示
        }
        const face = w.tile as string;
        return {
          face,
          src: this.thumbForFace(face),
          fanText,
          remaining: w.remainingCopies,
        };
      });
    } catch {
      return [];
    }
  }

  /** 供自动化/测试直接提交操作（仍走同一套端口与规则校验） */
  async debugSubmit(input: HumanActionInput): Promise<void> {
    await this.submitHumanAction(input);
  }

  /** 供自动化/测试直接打出某张手牌（仍受合法操作列表约束） */
  debugDiscard(tileId: string): void {
    if (!this.snapshot || this.pending) return;
    const view = this.snapshot.view;
    if (
      view.phase === 'discard' &&
      view.activePlayerId === HUMAN_ID &&
      view.legalActions.discardTileIds.includes(tileId)
    ) {
      this.selectedTileId = null;
      void this.submitHumanAction({ type: 'discard', playerId: HUMAN_ID, tileId });
    }
  }

  dispose(): void {
    this.disposed = true;
    window.removeEventListener('resize', this.handleViewportResize);
    window.removeEventListener('orientationchange', this.handleViewportResize);
    if (this.resultTimer !== null) window.clearTimeout(this.resultTimer);
    this.gateway.close();
  }
}

function rankClaim(option: McrClaimOption): number {
  if (option.kind === 'win') return 0;
  if (option.kind === 'kong') return 1;
  if (option.kind === 'pung') return 2;
  return 3;
}

function describeAction(action: ClientAction): string {
  switch (action.type) {
    case 'draw':
      return '摸牌';
    case 'draw-replacement':
      return '补牌';
    case 'replace-flower':
      return '补花';
    case 'discard-flower':
      return '打花';
    case 'discard':
      return `出牌 ${action.tileId ? faceLabel(parseTileId(action.tileId).face) : ''}`;
    case 'pass-claim':
      return '过';
    case 'claim-discard':
      return action.option ? describeClaimOption(action.option, action.option.handTileIds[0] ?? '') : '响应';
    case 'claim-added-kong-win':
      return '抢杠和牌';
    case 'declare-concealed-kong':
      return '暗杠';
    case 'declare-added-kong':
      return '加杠';
    case 'declare-self-draw':
      return '自摸和牌';
    default:
      return '操作';
  }
}

export { describeDecision, PROTOCOL_VERSION, RULES_VERSION };
