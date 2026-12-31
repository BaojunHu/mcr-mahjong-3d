import {
  AudioContextState,
  PlayerGender,
  SystemSound,
  VoiceAction,
  VoiceDialect,
  VoiceKind,
  VoiceLine,
  WinMethod,
} from '../net/enums';
import type { AudioManager } from './AudioManager';
import { getPreloadedVoiceBuffer, releasePreloadedVoiceBuffer } from './voicePreloader';
import {
  VOICE_CLIPS,
  pickVoice,
  voiceCandidates,
  voiceUrl,
  type VoiceClip,
  type VoiceFace,
  type VoiceFilter,
} from './voiceLibrary';
import { debugLog } from '../debug/debugLog';

interface AmbienceTrack {
  readonly id: string;
  readonly url: string;
}

/** 语音库中当前背景音乐的编号（玩游戏中） */
const AMBIENCE_CLIP_ID = '05050';
/** 旧版语音资源目录：旧背景音乐已不在语音库清单中，文件仍保留在 public/audio/voice */
const LEGACY_VOICE_AUDIO_BASE = '/audio/voice/';
/** 修改前的两首背景音乐（玩游戏中 / 玩），文件名已改为英文 */
const LEGACY_AMBIENCE_FILES: ReadonlyArray<readonly [string, string]> = [
  ['p1_07_playingInGame', 'p1_07_playingInGame.mp3'],
  ['p1_15_play', 'p1_15_play.mp3'],
];

/** 清单里语义无法归入 SystemSound / VoiceAction 的单条音效 */
const EXTRA_CLIP_IDS = {
  /** 牌落桌面的轻响 */
  tileDrop: '05210',
  /** 和牌时的胜利音乐 */
  winJingle: '05580',
  /** 和牌后展示牌组的滑动声 */
  winningHandSlide: '05130',
  /** 表情「一闷棍」：非法操作提示 */
  bonk: '05250',
} as const;

/** 旧系统音语义在新语音库中的兜底音效编号 */
const SYSTEM_FALLBACK_IDS: Partial<Record<SystemSound, string>> = {
  [SystemSound.Achievement]: '05580',
  [SystemSound.Penalty]: '05220',
  [SystemSound.Badge]: '05430',
  [SystemSound.Rank]: '06050',
  [SystemSound.Ranking]: '06050',
  [SystemSound.Trade]: '05350',
  [SystemSound.Score]: '05350',
  [SystemSound.UiButton]: '05560',
};

/** 行动语音（自摸/胡）与胜利台词之间的停顿 */
const WIN_LINE_GAP_MS = 80;
/** 同一语种判定长语音为胜利台词所需的最小时长差 */
const WIN_LINE_MIN_GAP_MS = 400;

/** 同时最多混音的音轨数，避免快速出牌时堆叠过多实例 */
const MAX_CONCURRENT = 8;
const AMBIENCE_VOLUME = 0.26;
const VOICE_VOLUME = 0.9;

/** WebAudio 起播预留的调度提前量（秒） */
const START_LEAD_SEC = 0.005;

export interface VoicePlayOptions {
  /** 延迟播放（毫秒） */
  delayMs?: number;
  /** 0~1，默认 VOICE_VOLUME */
  volume?: number;
}

/**
 * 语音/音效播放器：优先走已解锁的 WebAudio（AudioContext.createBufferSource），
 * 避免移动端/微信 WebView 对 HTMLAudioElement.play() 的每次用户手势限制；
 * 无 AudioContext 环境回退为 HTMLAudioElement。
 */
export class VoicePlayer {
  private muted = false;
  private unlocked = false;
  private disposed = false;
  private voiceGain: GainNode | null = null;
  private readonly decoded = new Map<string, AudioBuffer>();
  private readonly decoding = new Map<string, Promise<AudioBuffer | null>>();
  private readonly liveSources = new Set<AudioBufferSourceNode>();
  private ambienceTrack: AmbienceTrack | null = null;
  private ambienceSource: AudioBufferSourceNode | null = null;
  private ambienceGain: GainNode | null = null;
  private ambienceRun = 0;
  /** 无 WebAudio 时的回退实例 */
  private legacyAmbience: HTMLAudioElement | null = null;
  private readonly legacyLive = new Set<HTMLAudioElement>();
  private readonly legacyTimers = new Set<number>();
  private readonly clipById = new Map<string, VoiceClip>(VOICE_CLIPS.map((clip) => [clip.id, clip]));
  private readonly ambienceTracks: readonly AmbienceTrack[];
  private dialect: VoiceDialect = VoiceDialect.Mandarin;

  constructor(private readonly audio: AudioManager) {
    this.ambienceTracks = this.resolveAmbienceTracks();
  }

  /** 背景音乐候选：当前语音库「玩游戏中」+ 旧版两首「玩游戏中」「玩」，播完一首后随机换下一首 */
  private resolveAmbienceTracks(): AmbienceTrack[] {
    const tracks: AmbienceTrack[] = [];
    const current = this.clipById.get(AMBIENCE_CLIP_ID);
    if (current) tracks.push({ id: current.id, url: voiceUrl(current) });
    for (const [id, file] of LEGACY_AMBIENCE_FILES) {
      tracks.push({ id, url: `${LEGACY_VOICE_AUDIO_BASE}${encodeURIComponent(file)}` });
    }
    return tracks;
  }

  /** 切换选用的语种（仅影响之后的播放） */
  setDialect(dialect: VoiceDialect): void {
    if (this.dialect === dialect) return;
    this.dialect = dialect;
    debugLog('voice.dialect', { dialect });
  }

  /** 是否可以立即出声（已交互且未静音） */
  get ready(): boolean {
    return this.unlocked && !this.muted && !this.disposed;
  }

  /** 首次用户交互后调用：解锁 WebAudio 并接续等待中的背景音乐 */
  unlock(): void {
    const first = !this.unlocked;
    this.unlocked = true;
    if (!first) return;
    this.syncGain();
    if (this.ambienceTrack && !this.ambienceSource) void this.startAmbiencePlayback(this.ambienceTrack);
  }

  setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    this.syncGain();
    if (muted) {
      this.stopAllLive();
      this.stopAmbienceSource();
      this.legacyAmbience?.pause();
      return;
    }
    if (this.ambienceTrack && this.unlocked) void this.startAmbiencePlayback(this.ambienceTrack);
  }

  /** 进入房间：从全部背景音乐中随机挑一首开始播放，播完后自动随机换下一首 */
  startAmbience(): void {
    if (this.ambienceTrack) return;
    if (this.ambienceTracks.length === 0) return;
    const track = this.ambienceTracks[Math.floor(Math.random() * this.ambienceTracks.length)];
    if (!track) return;
    this.ambienceTrack = track;
    if (this.unlocked && !this.muted) void this.startAmbiencePlayback(track);
  }

  /** 当前曲目播完后，从其余背景音乐中随机挑选下一首（只有一首候选时循环自身） */
  private pickNextAmbienceTrack(current: AmbienceTrack): AmbienceTrack | null {
    const others = this.ambienceTracks.filter((track) => track.id !== current.id);
    const pool = others.length > 0 ? others : this.ambienceTracks;
    if (pool.length === 0) return null;
    return pool[Math.floor(Math.random() * pool.length)] ?? null;
  }

  private advanceAmbience(current: AmbienceTrack): void {
    const next = this.pickNextAmbienceTrack(current);
    if (!next) return;
    this.ambienceTrack = next;
    if (this.unlocked && !this.muted) void this.startAmbiencePlayback(next);
  }

  stopAmbience(): void {
    this.ambienceTrack = null;
    this.ambienceRun += 1;
    this.stopAmbienceSource();
    if (this.legacyAmbience) {
      this.legacyAmbience.pause();
      this.legacyAmbience = null;
    }
  }

  playSystem(sound: SystemSound, options: VoicePlayOptions = {}): void {
    const clip = pickVoice({ sound }) ?? this.extraClip(SYSTEM_FALLBACK_IDS[sound]);
    this.playClip(clip, options);
  }

  /** 出牌时喊牌面（男/女声叫牌） */
  playFace(face: string, gender: PlayerGender, options: VoicePlayOptions = {}): void {
    this.playClip(this.pickCall({ face: face as VoiceFace }, gender), options);
  }

  /** 吃 / 碰 / 杠 / 胡 / 听 / 补花 */
  playAction(action: VoiceAction, gender: PlayerGender, options: VoicePlayOptions = {}): void {
    this.playClip(this.pickCall({ action }, gender), options);
  }

  /**
   * 和牌宣言：先喊行动语音（自摸 / 胡），再播「不好意思我胡了」等长胜利台词
   */
  playWinDeclare(method: WinMethod, gender: PlayerGender, options: VoicePlayOptions = {}): void {
    const kind = gender === PlayerGender.Male ? VoiceKind.MaleCall : VoiceKind.FemaleCall;
    const callAction = method === WinMethod.SelfDraw ? VoiceAction.SelfDraw : VoiceAction.Win;
    const callCandidates = this.candidatesFromTiers({ action: callAction }, kind);
    const line = this.pickWinLine(kind);

    let call: VoiceClip | null = null;
    if (callCandidates.length > 0) {
      if (method === WinMethod.SelfDraw) {
        call = callCandidates[Math.floor(Math.random() * callCandidates.length)] ?? null;
      } else {
        // 胡：优先喊短促的行动语音，长语音作为随后播放的胜利台词
        call = [...callCandidates].sort((a, b) => a.durationMs - b.durationMs)[0] ?? null;
      }
    }

    if (!call) {
      this.playClip(line, options);
      return;
    }

    this.playClip(call, options);
    if (line && line.id !== call.id) {
      const delayMs = (options.delayMs ?? 0) + call.durationMs + WIN_LINE_GAP_MS;
      this.playClip(line, { ...options, delayMs });
    }
    debugLog('voice.winDeclare', {
      method,
      gender,
      dialect: this.dialect,
      callId: call.id,
      lineId: line && line.id !== call.id ? line.id : null,
    });
  }

  /** 闲聊 / 催促 / 再来一局 / 告别 / 招呼 / 夸赞 / 断线吐槽 */
  playLine(line: VoiceLine, gender: PlayerGender, options: VoicePlayOptions = {}): void {
    const preferred = gender === PlayerGender.Male ? VoiceKind.MaleLine : VoiceKind.FemaleLine;
    this.playClip(this.pickByDialect({ line }, preferred), options);
  }

  playTileDrop(options: VoicePlayOptions = {}): void {
    this.playClip(this.extraClip(EXTRA_CLIP_IDS.tileDrop), { volume: 0.5, ...options });
  }

  playWinJingle(options: VoicePlayOptions = {}): void {
    this.playClip(this.extraClip(EXTRA_CLIP_IDS.winJingle), { volume: 0.45, ...options });
  }

  playWinningHandSlide(options: VoicePlayOptions = {}): void {
    this.playClip(this.extraClip(EXTRA_CLIP_IDS.winningHandSlide), { volume: 0.5, ...options });
  }

  /** 非法操作提示（表情「一闷棍」） */
  playBonk(options: VoicePlayOptions = {}): void {
    this.playClip(this.extraClip(EXTRA_CLIP_IDS.bonk), { volume: 0.7, ...options });
  }

  dispose(): void {
    this.disposed = true;
    this.ambienceRun += 1;
    this.stopAllLive();
    this.stopAmbience();
    this.voiceGain?.disconnect();
    this.voiceGain = null;
    this.decoded.clear();
    this.decoding.clear();
  }

  private extraClip(id: string | undefined): VoiceClip | null {
    if (!id) return null;
    return this.clipById.get(id) ?? null;
  }

  /** 按 当前语种 → 普通话 → 任意语种 的优先级生成候选分层 */
  private candidateTiers(filter: VoiceFilter, preferredKind?: VoiceKind): readonly (readonly VoiceClip[])[] {
    const dialects =
      this.dialect === VoiceDialect.Mandarin
        ? [this.dialect]
        : [this.dialect, VoiceDialect.Mandarin];
    const tiers: VoiceFilter[] = [];
    for (const dialect of dialects) {
      if (preferredKind) tiers.push({ ...filter, kind: preferredKind, dialect });
      tiers.push({ ...filter, dialect });
    }
    if (preferredKind) tiers.push({ ...filter, kind: preferredKind });
    tiers.push(filter);
    return tiers.map((item) => voiceCandidates(item));
  }

  private pickByDialect(filter: VoiceFilter, preferredKind?: VoiceKind): VoiceClip | null {
    for (const list of this.candidateTiers(filter, preferredKind)) {
      if (list.length > 0) {
        return list[Math.floor(Math.random() * list.length)] ?? null;
      }
    }
    return null;
  }

  private candidatesFromTiers(filter: VoiceFilter, preferredKind?: VoiceKind): readonly VoiceClip[] {
    for (const list of this.candidateTiers(filter, preferredKind)) {
      if (list.length > 0) return list;
    }
    return [];
  }

  private pickCall(filter: VoiceFilter, gender: PlayerGender): VoiceClip | null {
    const kind = gender === PlayerGender.Male ? VoiceKind.MaleCall : VoiceKind.FemaleCall;
    return this.pickByDialect(filter, kind) ?? this.pickByDialect(filter);
  }

  /** 从当前语种的「胡」语音里取较长的一条作为胜利台词（普通话为「不好意思我胡了」） */
  private pickWinLine(kind: VoiceKind): VoiceClip | null {
    const candidates = this.candidatesFromTiers({ action: VoiceAction.Win }, kind);
    if (candidates.length <= 1) return null;
    const sorted = [...candidates].sort((a, b) => a.durationMs - b.durationMs);
    const shortest = sorted[0];
    const longest = sorted[sorted.length - 1];
    if (!shortest || !longest) return null;
    if (this.dialect === VoiceDialect.Mandarin) return longest;
    return longest.durationMs - shortest.durationMs >= WIN_LINE_MIN_GAP_MS ? longest : null;
  }

  private ensureVoiceGain(ctx: AudioContext): GainNode {
    if (this.voiceGain && this.voiceGain.context === ctx) return this.voiceGain;
    const gain = ctx.createGain();
    gain.gain.value = this.muted ? 0 : 1;
    gain.connect(ctx.destination);
    this.voiceGain = gain;
    return gain;
  }

  private syncGain(): void {
    const ctx = this.audio.getContext();
    if (!ctx || !this.voiceGain) return;
    this.voiceGain.gain.setTargetAtTime(this.muted ? 0 : 1, ctx.currentTime, 0.02);
  }

  private stopAllLive(): void {
    for (const source of this.liveSources) {
      try {
        source.stop();
      } catch {
        // 未启动或已停止时忽略
      }
    }
    this.liveSources.clear();
    for (const audio of this.legacyLive) audio.pause();
    this.legacyLive.clear();
    for (const timer of this.legacyTimers) window.clearTimeout(timer);
    this.legacyTimers.clear();
  }

  /** 读取/解码语音缓冲：短语音解码后常驻缓存；背景音乐不缓存以减少内存占用 */
  private loadBuffer(ctx: AudioContext, id: string, url: string, cache: boolean): Promise<AudioBuffer | null> {
    if (cache) {
      const cached = this.decoded.get(id);
      if (cached) return Promise.resolve(cached);
    }
    const pending = this.decoding.get(id);
    if (pending) return pending;
    const task = this.decodeClip(ctx, id, url, cache).finally(() => {
      this.decoding.delete(id);
    });
    this.decoding.set(id, task);
    return task;
  }

  private async decodeClip(ctx: AudioContext, id: string, url: string, cache: boolean): Promise<AudioBuffer | null> {
    try {
      const preloaded = getPreloadedVoiceBuffer(id);
      let raw = preloaded;
      if (!raw) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        raw = await res.arrayBuffer();
      }
      // decodeAudioData 会 detach 传入的 ArrayBuffer，复制一份再解码，保留原件避免解码失败后重试失败
      const buffer = await ctx.decodeAudioData(raw.slice(0));
      if (cache) {
        this.decoded.set(id, buffer);
        // 解码结果已常驻缓存，原始压缩字节不再需要，及时释放降低常驻内存
        if (preloaded) releasePreloadedVoiceBuffer(id);
      }
      return buffer;
    } catch {
      return null;
    }
  }

  private async startAmbiencePlayback(track: AmbienceTrack): Promise<void> {
    const ctx = this.audio.getContext();
    if (!ctx) {
      this.startLegacyAmbience(track);
      return;
    }
    if (this.ambienceSource) return;
    const run = ++this.ambienceRun;
    const buffer = await this.loadBuffer(ctx, track.id, track.url, false);
    if (
      !buffer ||
      this.disposed ||
      this.muted ||
      run !== this.ambienceRun ||
      this.ambienceTrack?.id !== track.id
    ) {
      return;
    }
    if (ctx.state === AudioContextState.Suspended) void ctx.resume();
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    // 单曲播完不循环同一首，结束后随机切换下一首背景音乐
    source.loop = false;
    const gain = ctx.createGain();
    gain.gain.value = AMBIENCE_VOLUME;
    source.connect(gain);
    gain.connect(this.ensureVoiceGain(ctx));
    source.onended = () => {
      if (this.ambienceSource !== source) return;
      this.ambienceSource = null;
      try {
        source.disconnect();
      } catch {
        // ignore
      }
      if (this.ambienceGain === gain) {
        gain.disconnect();
        this.ambienceGain = null;
      }
      if (
        this.disposed ||
        this.muted ||
        run !== this.ambienceRun ||
        this.ambienceTrack?.id !== track.id
      ) {
        return;
      }
      this.advanceAmbience(track);
    };
    source.start();
    this.ambienceSource = source;
    this.ambienceGain = gain;
  }

  private stopAmbienceSource(): void {
    if (this.ambienceSource) {
      try {
        this.ambienceSource.stop();
      } catch {
        // ignore
      }
      this.ambienceSource.disconnect();
      this.ambienceSource = null;
    }
    if (this.ambienceGain) {
      this.ambienceGain.disconnect();
      this.ambienceGain = null;
    }
  }

  private startLegacyAmbience(track: AmbienceTrack): void {
    if (this.legacyAmbience) return;
    const audio = new Audio(track.url);
    audio.loop = false;
    audio.volume = this.muted ? 0 : AMBIENCE_VOLUME;
    this.legacyAmbience = audio;
    audio.addEventListener('ended', () => {
      if (this.legacyAmbience !== audio) return;
      this.legacyAmbience = null;
      if (this.disposed || this.muted || this.ambienceTrack?.id !== track.id) return;
      this.advanceAmbience(track);
    });
    void audio.play().catch(() => {});
  }

  private playClip(clip: VoiceClip | null, options: VoicePlayOptions = {}): void {
    if (!clip) return;
    if (!this.ready) return;
    const { delayMs = 0, volume = VOICE_VOLUME } = options;
    const ctx = this.audio.getContext();
    if (!ctx) {
      this.playClipLegacy(clip, volume, delayMs);
      return;
    }
    if (this.liveSources.size >= MAX_CONCURRENT) return;
    const callTime = performance.now();
    void this.playClipWithWebAudio(ctx, clip, volume, delayMs, callTime);
  }

  private async playClipWithWebAudio(
    ctx: AudioContext,
    clip: VoiceClip,
    volume: number,
    delayMs: number,
    callTime: number,
  ): Promise<void> {
    const buffer = await this.loadBuffer(ctx, clip.id, voiceUrl(clip), true);
    if (!buffer) {
      this.playClipLegacy(clip, volume, delayMs);
      return;
    }
    if (!this.ready) return;
    if (this.liveSources.size >= MAX_CONCURRENT) return;
    if (ctx.state === AudioContextState.Suspended) void ctx.resume();
    const elapsedMs = performance.now() - callTime;
    const remainingSec = Math.max(0, delayMs - elapsedMs) / 1000;
    const when = ctx.currentTime + remainingSec + START_LEAD_SEC;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = Math.min(1, Math.max(0, volume));
    source.connect(gain);
    gain.connect(this.ensureVoiceGain(ctx));
    this.liveSources.add(source);
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      this.liveSources.delete(source);
      try {
        source.disconnect();
        gain.disconnect();
      } catch {
        // ignore
      }
    };
    source.onended = () => release();
    try {
      source.start(when);
    } catch {
      release();
    }
  }

  /** 无 WebAudio 环境的回退：HTMLAudioElement（可能受移动端自动播放策略限制） */
  private playClipLegacy(clip: VoiceClip, volume: number, delayMs: number): void {
    if (delayMs > 0) {
      const timer = window.setTimeout(() => {
        this.legacyTimers.delete(timer);
        this.playClipLegacy(clip, volume, 0);
      }, delayMs);
      this.legacyTimers.add(timer);
      return;
    }
    if (this.legacyLive.size >= MAX_CONCURRENT) return;
    const audio = new Audio(voiceUrl(clip));
    audio.volume = Math.min(1, Math.max(0, volume));
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      this.legacyLive.delete(audio);
    };
    audio.addEventListener('ended', release);
    audio.addEventListener('error', release);
    this.legacyLive.add(audio);
    const attempt = audio.play();
    if (!attempt) return;
    void attempt.then(() => {}).catch(release);
  }
}
