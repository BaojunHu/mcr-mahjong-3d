import { PlayerGender, SystemSound, VoiceAction, VoiceKind, VoiceLine } from '../net/enums';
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
} as const;

/** 同时最多混音的音轨数，避免快速出牌时堆叠过多实例 */
const MAX_CONCURRENT = 8;
const AMBIENCE_VOLUME = 0.26;
const VOICE_VOLUME = 0.9;

export interface VoicePlayOptions {
  /** 延迟播放（毫秒） */
  delayMs?: number;
  /** 0~1，默认 VOICE_VOLUME */
  volume?: number;
}

/**
 * 语音/音效播放器：读取 /public/audio/voice 下的真实音频资源。
 * 浏览器要求首次用户交互后才能出声，因此 unlock() 之前只排队不播放。
 */
export class VoicePlayer {
  private muted = false;
  private unlocked = false;
  private ambience: HTMLAudioElement | null = null;
  private readonly live = new Set<HTMLAudioElement>();
  private readonly timers = new Set<number>();
  private readonly clipById = new Map<string, VoiceClip>(VOICE_CLIPS.map((clip) => [clip.id, clip]));

  /** 是否可以立即出声（已交互且未静音） */
  get ready(): boolean {
    return this.unlocked && !this.muted;
  }

  /** 首次用户交互后调用，接续之前在浏览器策略下被拒的播放 */
  unlock(): void {
    if (this.unlocked) return;
    this.unlocked = true;
    if (this.ambience) void this.ambience.play().catch(() => undefined);
  }

  setMuted(muted: boolean): void {
    console.log(
      '>>> voice.setMuted',
      JSON.stringify({
        from: this.muted,
        to: muted,
        unlocked: this.unlocked,
        hasAmbience: Boolean(this.ambience),
      }),
    );
    if (this.muted === muted) return;
    this.muted = muted;
    if (this.ambience) this.ambience.volume = muted ? 0 : AMBIENCE_VOLUME;
    if (muted) {
      this.clearTimers();
      for (const audio of this.live) audio.pause();
      this.live.clear();
      return;
    }
    if (this.ambience) void this.ambience.play().catch(() => undefined);
  }

  /** 进入房间：随机挑一条背景音乐循环播放 */
  startAmbience(): void {
    if (this.ambience) return;
    const candidates = AMBIENCE_CLIP_IDS.map((id) => this.clipById.get(id)).filter(
      (clip): clip is VoiceClip => Boolean(clip),
    );
    if (candidates.length === 0) return;
    const clip = candidates[Math.floor(Math.random() * candidates.length)];
    const audio = new Audio(voiceUrl(clip));
    audio.loop = true;
    audio.volume = this.muted ? 0 : AMBIENCE_VOLUME;
    this.ambience = audio;
    console.log(
      '>>> voice.startAmbience',
      JSON.stringify({ clipId: clip.id, unlocked: this.unlocked, muted: this.muted, volume: audio.volume }),
    );
    if (this.unlocked) {
      void audio.play().catch((err: unknown) => {
        console.log('>>> voice.startAmbience play failed', JSON.stringify({ message: String(err) }));
      });
    }
  }

  stopAmbience(): void {
    this.ambience?.pause();
    this.ambience = null;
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
    this.clearTimers();
    for (const audio of this.live) audio.pause();
    this.live.clear();
    this.stopAmbience();
  }

  private extraClip(id: string): VoiceClip | null {
    return this.clipById.get(id) ?? null;
  }

  private pickCall(filter: VoiceFilter, gender: PlayerGender): VoiceClip | null {
    const kind = gender === PlayerGender.Male ? VoiceKind.MaleCall : VoiceKind.FemaleCall;
    return pickVoice({ ...filter, kind }) ?? pickVoice(filter);
  }

  private playClip(clip: VoiceClip | null, options: VoicePlayOptions = {}): void {
    if (!clip || !this.ready) return;
    const { delayMs = 0, volume = VOICE_VOLUME } = options;
    if (delayMs > 0) {
      const timer = window.setTimeout(() => {
        this.timers.delete(timer);
        this.playClip(clip, { volume });
      }, delayMs);
      this.timers.add(timer);
      return;
    }
    if (this.live.size >= MAX_CONCURRENT) return;
    const audio = new Audio(voiceUrl(clip));
    audio.volume = Math.min(1, Math.max(0, volume));
    const release = (): void => {
      this.live.delete(audio);
    };
    audio.addEventListener('ended', release);
    audio.addEventListener('error', release);
    this.live.add(audio);
    void audio.play().catch(release);
  }

  private clearTimers(): void {
    for (const timer of this.timers) window.clearTimeout(timer);
    this.timers.clear();
  }
}
