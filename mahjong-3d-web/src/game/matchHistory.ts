import { AppMode, HandOutcome, WinMethod, Wind } from '../net/enums';

const MATCH_HISTORY_STORAGE_KEY = 'mahjong3d.matchHistory.v1';
/** 最多保留的对局记录条数（最新在前） */
const MATCH_HISTORY_LIMIT = 80;

export interface MatchHistoryTile {
  face: string;
  /** 是否为和牌张（高亮显示） */
  highlight?: boolean;
}

export interface MatchHistoryHandGroup {
  label: string;
  tiles: MatchHistoryTile[];
}

export interface MatchHistoryFan {
  name: string;
  points: number;
  count: number;
}

export interface MatchHistoryPlayer {
  id: string;
  name: string;
  isSelf: boolean;
  isBot: boolean;
  wind: Wind;
  delta: number;
}

/** 一炮多响时的一位和牌者摘要 */
export interface MatchHistoryWinner {
  id: string;
  name: string;
  totalFan: number;
}

/** 个人中心「对局记录」单条数据：一局从开局到结算的完整摘要 */
export interface MatchHistoryRecord {
  /** 以 roundId 去重 */
  id: string;
  roundId: string;
  mode: AppMode;
  roomName?: string;
  roundWind: Wind;
  handNumber: number;
  /** 开局时间（本地时间戳，ms） */
  startedAt: number;
  /** 结算时间（本地时间戳，ms） */
  endedAt: number;
  outcome: HandOutcome;
  winnerId: string | null;
  winnerName: string | null;
  /** 一炮多响：全部和牌者，仅多响时存在 */
  winners?: MatchHistoryWinner[];
  winMethod: WinMethod | null;
  discarderId: string | null;
  discarderName: string | null;
  totalFan: number;
  players: MatchHistoryPlayer[];
  handGroups: MatchHistoryHandGroup[];
  fans: MatchHistoryFan[];
  matchEnded?: boolean;
}

function isRecord(value: unknown): value is MatchHistoryRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<MatchHistoryRecord>;
  return (
    typeof record.id === 'string' &&
    typeof record.roundId === 'string' &&
    typeof record.startedAt === 'number' &&
    typeof record.endedAt === 'number' &&
    Array.isArray(record.players) &&
    Array.isArray(record.handGroups) &&
    Array.isArray(record.fans)
  );
}

export function loadMatchHistory(): MatchHistoryRecord[] {
  try {
    const raw = window.localStorage.getItem(MATCH_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isRecord).slice(0, MATCH_HISTORY_LIMIT);
  } catch {
    return [];
  }
}

function saveMatchHistory(records: MatchHistoryRecord[]): void {
  try {
    window.localStorage.setItem(MATCH_HISTORY_STORAGE_KEY, JSON.stringify(records.slice(0, MATCH_HISTORY_LIMIT)));
  } catch {
    // 存储空间不足或被禁用时忽略：个人中心记录只是本机附加数据
  }
}

/** 写入一条已完成的对局记录；同一局重复调用只保留一条 */
export function appendMatchHistory(record: MatchHistoryRecord): void {
  const records = loadMatchHistory();
  if (records.some((item) => item.id === record.id)) return;
  records.unshift(record);
  saveMatchHistory(records);
}
