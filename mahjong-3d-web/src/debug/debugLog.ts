/**
 * 调试日志落盘：`debugLog(tag, data)` 统一输出 `>>> 标签 {json}`，
 * 同时打印到控制台并追加写入 localStorage（key: mahjong3d.debugLogs.v1）。
 * 页面默认不调用；后续排查移动端等无控制台环境时，直接调用即可在浏览器存储中查看。
 */

const STORAGE_KEY = 'mahjong3d.debugLogs.v1';
const MAX_ENTRIES = 1500;
const MAX_TOTAL_CHARS = 400_000;

function safeStringify(data: unknown): string {
  if (data === undefined) return '';
  try {
    return JSON.stringify(data);
  } catch {
    try {
      return String(data);
    } catch {
      return '[unserializable]';
    }
  }
}

export function debugLog(tag: string, data?: unknown): void {
  const json = safeStringify(data);
  const line = json ? `>>> ${tag} ${json}` : `>>> ${tag}`;
  console.log(line);
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const entries = raw ? raw.split('\n') : [];
    entries.push(line);
    let totalChars = entries.reduce((sum, entry) => sum + entry.length + 1, 0);
    while ((entries.length > MAX_ENTRIES || totalChars > MAX_TOTAL_CHARS) && entries.length > 1) {
      const removed = entries.shift();
      if (removed === undefined) break;
      totalChars -= removed.length + 1;
    }
    window.localStorage.setItem(STORAGE_KEY, entries.join('\n'));
  } catch {
    // 隐私模式或配额不足时忽略
  }
}
