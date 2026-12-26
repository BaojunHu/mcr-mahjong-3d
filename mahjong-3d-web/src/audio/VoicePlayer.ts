import { AudioContextState, PlayerGender, SystemSound, VoiceAction, VoiceKind, VoiceLine } from '../net/enums';
import type { AudioManager } from './AudioManager';
import { getPreloadedVoiceBuffer } from './voicePreloader';
import {
  VOICE_CLIPS,
  pickVoice,
  voiceUrl,
  type VoiceClip,
  type VoiceFace,
  type VoiceFilter,
} from './voiceManifest';

/** 进入房间后随机播放的背景音乐（玩游戏中 / 玩） */
const AMBIENCE_CLIP_IDS: readonly string[] = ['p1_07_玩游戏中', 'p1_15_玩'];

/** 清单里语义无法归入 SystemSound / VoiceAction 的单条音效 */
const EXTRA_CLIP_IDS = {
  /** 牌落桌面的轻响 */
  tileDrop: 'p1_05_给',
  /** 和牌时的胜利音乐 */
  winJingle: 'p1_03_win',
  /** 和牌后展示牌组的滑动声 */
  winningHandSlide: 'p1_12_向下',
  /** 表情「一闷棍」：非法操作提示 */
  bonk: 'p1_55_蓝',
  /** 男生胡牌台词（男声，清单中归类为 MaleLine） */
  maleWin: 'p1_13_hu',
} as const;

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
  private ambienceClip: VoiceClip | null = null;
  private ambienceSource: AudioBufferSourceNode | null = null;
  private ambienceGain: GainNode | null = null;
  private ambienceRun = 0;
  /** 无 WebAudio 时的回退实例 */
  private legacyAmbience: HTMLAudioElement | null = null;
  private readonly legacyLive = new Set<HTMLAudioElement>();
  private readonly legacyTimers = new Set<number>();
  private readonly clipById = new Map<string, VoiceClip>(VOICE_CLIPS.map((clip) => [clip.id, clip]));

  constructor(private readonly audio: AudioManager) {}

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
    if (this.ambienceClip && !this.ambienceSource) void this.startAmbiencePlayback(this.ambienceClip);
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
    if (this.ambienceClip && this.unlocked) void this.startAmbiencePlayback(this.ambienceClip);
  }

  /** 进入房间：随机挑一条背景音乐循环播放 */
  startAmbience(): void {
    if (this.ambienceClip) return;
    const candidates = AMBIENCE_CLIP_IDS.map((id) => this.clipById.get(id)).filter(
      (clip): clip is VoiceClip => Boolean(clip),
    );
    if (candidates.length === 0) return;
    const clip = candidates[Math.floor(Math.random() * candidates.length)];
    if (!clip) return;
    this.ambienceClip = clip;
    if (this.unlocked && !this.muted) void this.startAmbiencePlayback(clip);
  }

  stopAmbience(): void {
    this.ambienceClip = null;
    this.ambienceRun += 1;
    this.stopAmbienceSource();
    if (this.legacyAmbience) {
      this.legacyAmbience.pause();
      this.legacyAmbience = null;
    }
  }

  playSystem(sound: SystemSound, options: VoicePlayOptions = {}): void {
    this.playClip(pickVoice({ sound }), options);
  }

  /** 出牌时喊牌面（男/女声叫牌） */
  playFace(face: string, gender: PlayerGender, options: VoicePlayOptions = {}): void {
    this.playClip(this.pickCall({ face: face as VoiceFace }, gender), options);
  }

  /** 吃 / 碰 / 杠 / 胡 / 听 / 补花 */
  playAction(action: VoiceAction, gender: PlayerGender, options: VoicePlayOptions = {}): void {
    // 和牌喊话清单里只有女声（p1_02_g 胡），男声使用男生胡牌台词，避免男角色听到女声
    if (action === VoiceAction.Win && gender === PlayerGender.Male) {
      const maleWin = this.extraClip(EXTRA_CLIP_IDS.maleWin) ?? this.pickCall({ action }, gender);
      this.playClip(maleWin, options);
      return;
    }
    this.playClip(this.pickCall({ action }, gender), options);
  }

  /** 闲聊 / 催促 / 再来一局 / 告别 / 招呼 / 夸赞 / 断线吐槽 */
  playLine(line: VoiceLine, gender: PlayerGender, options: VoicePlayOptions = {}): void {
    const preferred = gender === PlayerGender.Male ? VoiceKind.MaleLine : VoiceKind.FemaleLine;
    this.playClip(pickVoice({ line, kind: preferred }) ?? pickVoice({ line }), options);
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

  private extraClip(id: string): VoiceClip | null {
    return this.clipById.get(id) ?? null;
  }

  private pickCall(filter: VoiceFilter, gender: PlayerGender): VoiceClip | null {
    const kind = gender === PlayerGender.Male ? VoiceKind.MaleCall : VoiceKind.FemaleCall;
    return pickVoice({ ...filter, kind }) ?? pickVoice(filter);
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
  private loadBuffer(ctx: AudioContext, clip: VoiceClip, cache: boolean): Promise<AudioBuffer | null> {
    if (cache) {
      const cached = this.decoded.get(clip.id);
      if (cached) return Promise.resolve(cached);
    }
    const pending = this.decoding.get(clip.id);
    if (pending) return pending;
    const task = this.decodeClip(ctx, clip, cache).finally(() => {
      this.decoding.delete(clip.id);
    });
    this.decoding.set(clip.id, task);
    return task;
  }

  private async decodeClip(ctx: AudioContext, clip: VoiceClip, cache: boolean): Promise<AudioBuffer | null> {
    const url = voiceUrl(clip);
    try {
      const preloaded = getPreloadedVoiceBuffer(clip.id);
      let raw = preloaded;
      if (!raw) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        raw = await res.arrayBuffer();
      }
      // decodeAudioData 会 detach 传入的 ArrayBuffer，这里复制一份，保留预取原件供后续复用
      const buffer = await ctx.decodeAudioData(raw.slice(0));
      if (cache) this.decoded.set(clip.id, buffer);
      return buffer;
    } catch {
      return null;
    }
  }

  private async startAmbiencePlayback(clip: VoiceClip): Promise<void> {
    const ctx = this.audio.getContext();
    if (!ctx) {
      this.startLegacyAmbience(clip);
      return;
    }
    if (this.ambienceSource) return;
    const run = ++this.ambienceRun;
    const buffer = await this.loadBuffer(ctx, clip, false);
    if (
      !buffer ||
      this.disposed ||
      this.muted ||
      run !== this.ambienceRun ||
      this.ambienceClip?.id !== clip.id
    ) {
      return;
    }
    if (ctx.state === AudioContextState.Suspended) void ctx.resume();
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = AMBIENCE_VOLUME;
    source.connect(gain);
    gain.connect(this.ensureVoiceGain(ctx));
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

  private startLegacyAmbience(clip: VoiceClip): void {
    if (this.legacyAmbience) return;
    const audio = new Audio(voiceUrl(clip));
    audio.loop = true;
    audio.volume = this.muted ? 0 : AMBIENCE_VOLUME;
    this.legacyAmbience = audio;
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
    const buffer = await this.loadBuffer(ctx, clip, true);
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
