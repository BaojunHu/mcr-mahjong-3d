/**
 * 语音资源预取：打开页面时把常用短音效下载为 ArrayBuffer。
 * 仅负责下载与缓存原始数据，解码与播放由 VoicePlayer 走 WebAudio 完成。
 */
import { VoiceKind } from '../net/enums';
import { VOICE_CLIPS, voiceUrl, type VoiceClip } from './voiceLibrary';

export interface VoicePreloadProgress {
  /** 清单内语音总数 */
  total: number;
  /** 已结束（成功 + 失败）数量 */
  done: number;
  /** 下载成功数量 */
  loaded: number;
  /** 下载失败数量 */
  failed: number;
  /** 已下载字节数 */
  bytes: number;
}

const FETCH_CONCURRENCY = 6;
const FETCH_TIMEOUT_MS = 15_000;

const rawByClipId = new Map<string, ArrayBuffer>();
let preloadPromise: Promise<VoicePreloadProgress> | null = null;

/** 预取缓存中的原始音频数据；未预取或预取失败时返回 null（播放时会再按需 fetch） */
export function getPreloadedVoiceBuffer(clipId: string): ArrayBuffer | null {
  return rawByClipId.get(clipId) ?? null;
}

/** 解码成功后释放原始字节，解码后的 AudioBuffer 已由 VoicePlayer 缓存 */
export function releasePreloadedVoiceBuffer(clipId: string): void {
  rawByClipId.delete(clipId);
}

function fetchWithTimeout(url: string): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  return fetch(url, { signal: controller.signal }).finally(() => window.clearTimeout(timer));
}

/** 仅预取短系统音效（<=3s），长语音、背景音乐与各语种叫牌在首次播放时按需加载 */
const PRELOAD_MAX_SFX_MS = 3000;
const PRELOAD_CLIPS: readonly VoiceClip[] = VOICE_CLIPS.filter(
  (clip) => clip.kind === VoiceKind.Sfx && clip.durationMs <= PRELOAD_MAX_SFX_MS,
);

/** 下载清单内全部语音；重复调用返回同一个任务 */
export function preloadVoiceClips(onProgress?: (progress: VoicePreloadProgress) => void): Promise<VoicePreloadProgress> {
  if (preloadPromise) return preloadPromise;
  const total = PRELOAD_CLIPS.length;
  const progress: VoicePreloadProgress = { total, done: 0, loaded: 0, failed: 0, bytes: 0 };
  const queue: VoiceClip[] = [...PRELOAD_CLIPS];

  const worker = async (): Promise<void> => {
    for (;;) {
      const clip = queue.shift();
      if (!clip) return;
      const url = voiceUrl(clip);
      try {
        const res = await fetchWithTimeout(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        rawByClipId.set(clip.id, buf);
        progress.loaded += 1;
        progress.bytes += buf.byteLength;
      } catch {
        progress.failed += 1;
      }
      progress.done += 1;
      onProgress?.({ ...progress });
    }
  };

  preloadPromise = Promise.all(
    Array.from({ length: Math.min(FETCH_CONCURRENCY, Math.max(1, total)) }, () => worker()),
  ).then(() => ({ ...progress }));
  return preloadPromise;
}
