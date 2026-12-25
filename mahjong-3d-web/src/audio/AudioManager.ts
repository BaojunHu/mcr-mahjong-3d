import { AudioContextState, AudioCue, AudioFilterType, AudioWave } from '../net/enums';

export type SoundName = AudioCue;

/** 轻量 WebAudio 音效：不加载任何外部音频文件，首次交互解锁。 */
export class AudioManager {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private muted = false;

  unlock(): void {
    if (this.ctx) {
      this.resumeIfSuspended(this.ctx);
      return;
    }
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    try {
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.42;
      this.master.connect(this.ctx.destination);
      this.resumeIfSuspended(this.ctx);
    } catch {
      this.ctx = null;
      this.master = null;
    }
  }

  /** 共享的 WebAudio 上下文（合成音效与语音共用，须先 unlock） */
  getContext(): AudioContext | null {
    return this.ctx;
  }

  private resumeIfSuspended(ctx: AudioContext): void {
    if (ctx.state !== AudioContextState.Suspended) return;
    void ctx.resume().catch(() => {});
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(muted ? 0 : 0.42, this.ctx.currentTime, 0.02);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  private tone(freq: number, dur: number, type: AudioWave, gainValue: number, delay = 0, glideTo?: number): void {
    if (!this.ctx || !this.master || this.muted) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (glideTo) osc.frequency.exponentialRampToValueAtTime(glideTo, t0 + dur);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, gainValue), t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  private noise(dur: number, filterFreq: number, gainValue: number, delay = 0, q = 1): void {
    if (!this.ctx || !this.master || this.muted) return;
    const t0 = this.ctx.currentTime + delay;
    const sampleRate = this.ctx.sampleRate;
    const length = Math.max(1, Math.floor(sampleRate * dur));
    const buffer = this.ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = AudioFilterType.Bandpass;
    filter.frequency.value = filterFreq;
    filter.Q.value = q;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(gainValue, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  play(name: AudioCue): void {
    if (!this.ctx) return;
    switch (name) {
      case AudioCue.Select:
        this.tone(660, 0.07, AudioWave.Sine, 0.07);
        break;
      case AudioCue.Draw:
        this.noise(0.13, 1800, 0.09);
        this.tone(420, 0.08, AudioWave.Sine, 0.035, 0.01, 520);
        break;
      case AudioCue.Discard:
        this.noise(0.09, 1400, 0.18, 0, 1.2);
        this.tone(180, 0.1, AudioWave.Triangle, 0.12, 0, 120);
        break;
      case AudioCue.Meld:
        this.noise(0.11, 1000, 0.16);
        this.tone(220, 0.12, AudioWave.Triangle, 0.1, 0.01, 140);
        this.tone(330, 0.1, AudioWave.Sine, 0.05, 0.05);
        break;
      case AudioCue.Win:
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
          this.tone(f, 0.35, AudioWave.Sine, 0.08, i * 0.09),
        );
        this.tone(523.25, 0.6, AudioWave.Triangle, 0.035, 0.36);
        break;
      case AudioCue.Pass:
        this.tone(300, 0.06, AudioWave.Sine, 0.03);
        break;
      case AudioCue.Error:
        this.tone(170, 0.16, AudioWave.Sawtooth, 0.05, 0, 120);
        break;
      case AudioCue.Deal:
        this.noise(0.08, 1600, 0.06);
        break;
    }
  }
}
