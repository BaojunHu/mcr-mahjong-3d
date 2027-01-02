import { getNativeLogsText, getNativeUpdateState } from '../net/nativeHost';

const STORAGE_KEY = 'mahjong_debug_logs';
const MAX_LINES = 600;
const PERSIST_DELAY_MS = 250;

let lines: string[] | null = null;
let persistTimer: number | null = null;

function loadLines(): string[] {
  if (lines) return lines;
  lines = [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return lines;
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      lines = parsed.filter((item): item is string => typeof item === 'string');
      if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
    }
  } catch {
    lines = [];
  }
  return lines;
}

function persist(list: string[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // 忽略隐私模式或存储空间不足导致的写入失败
  }
}

/** 合并高频日志的落盘写入，避免对局中每条日志都同步写 localStorage 造成卡顿 */
function schedulePersist(): void {
  if (persistTimer !== null) return;
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    persist(loadLines());
  }, PERSIST_DELAY_MS);
}

/** 立即把内存日志写入 localStorage（页面隐藏/关闭前调用） */
export function flushDebugLogs(): void {
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
    persistTimer = null;
  }
  persist(loadLines());
}

function formatData(data: unknown): string {
  if (data === undefined) return '';
  if (typeof data === 'string') return data;
  if (data instanceof Error) return `${data.name}: ${data.message}`;
  try {
    return JSON.stringify(data);
  } catch {
    return String(data);
  }
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

function timestamp(): string {
  const now = new Date();
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
}

function formatDateTime(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 清空调试日志：页面每次启动时调用 */
export function clearDebugLogs(): void {
  lines = [];
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

/** 写入一条调试日志，同时持久化到 localStorage，便于在牌桌菜单或大厅状态胶囊一键复制 */
export function debugLog(tag: string, data?: unknown): void {
  const list = loadLines();
  const detail = formatData(data);
  const line = `[${timestamp()}] ${tag}${detail ? ` ${detail}` : ''}`;
  list.push(line);
  if (list.length > MAX_LINES) {
    list.splice(0, list.length - MAX_LINES);
  }
  lines = list;
  schedulePersist();
  try {
    window.MahjongHost?.log?.(line);
  } catch {
    // 原生桥仅 App 壳存在，Web / 浏览器环境忽略
  }
}

export function getDebugLogs(): string[] {
  return [...loadLines()];
}

/** 复制给开发者排查用的完整日志文本：附带环境信息、原生日志与更新检查当前状态 */
export function getDebugLogsText(): string {
  const list = loadLines();
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode') === 'local' ? 'local' : 'remote';
  const header = [
    `=== 麻将调试日志 ${formatDateTime(new Date())} | ${list.length} 条 ===`,
    `url: ${window.location.href}`,
    `mode: ${mode} | viewport: ${window.innerWidth}x${window.innerHeight} dpr=${window.devicePixelRatio || 1}`,
    `ua: ${navigator.userAgent}`,
    '---',
  ];
  const lines = [...header, ...(list.length > 0 ? list : ['（暂无调试日志）'])];
  const nativeLogs = getNativeLogsText();
  if (nativeLogs.trim()) {
    lines.push('', '=== 原生 APP 日志 ===', nativeLogs.trimEnd());
  }
  const updateState = getNativeUpdateState();
  if (updateState) {
    lines.push(
      '',
      '=== 更新检查当前状态 ===',
      JSON.stringify(updateState),
      updateState.status === 'checking'
        ? '（检查仍在进行中：网络超时/完成结果将在原生日志中继续追加，请等待检查结束后再复制一次）'
        : '',
    );
  }
  return lines.filter((line, index) => line !== '' || index === 0 || lines[index - 1] !== '').join('\n');
}

declare global {
  interface Window {
    debugLog?: typeof debugLog;
  }
}

window.debugLog = debugLog;

// 页面隐藏/关闭前把防抖中的日志落盘，保证下次启动仍能保留上一段现场
window.addEventListener('pagehide', flushDebugLogs);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushDebugLogs();
});
