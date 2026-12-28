const STORAGE_KEY = 'mahjong_debug_logs';
const MAX_LINES = 500;

let lines: string[] | null = null;

function loadLines(): string[] {
  if (lines) return lines;
  lines = [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return lines;
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      lines = parsed.filter((item): item is string => typeof item === 'string');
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

/** 清空调试日志：页面每次启动时调用 */
export function clearDebugLogs(): void {
  lines = [];
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

/** 写入一条调试日志，同时持久化到 localStorage，便于在大厅状态胶囊上一键复制 */
export function debugLog(tag: string, data?: unknown): void {
  const list = loadLines();
  const detail = formatData(data);
  const line = `[${timestamp()}] ${tag}${detail ? ` ${detail}` : ''}`;
  list.push(line);
  if (list.length > MAX_LINES) {
    list.splice(0, list.length - MAX_LINES);
  }
  lines = list;
  persist(list);
  try {
    window.MahjongHost?.log?.(line);
  } catch {
    // 原生桥仅 App 壳存在，Web / 浏览器环境忽略
  }
}

export function getDebugLogs(): string[] {
  return [...loadLines()];
}

export function getDebugLogsText(): string {
  const list = loadLines();
  return list.length > 0 ? list.join('\n') : '（暂无调试日志）';
}

declare global {
  interface Window {
    debugLog?: typeof debugLog;
    MahjongHost?: {
      log?: (message: string) => void;
      splashReady?: () => void;
    };
  }
}

window.debugLog = debugLog;
