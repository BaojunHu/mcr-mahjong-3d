import { FeltTheme, TingMarkerPlacement, Wind } from './net/enums';

export const COLORS = {
  horizon: '#f6ecdb',
  zenith: '#6fbade',
  felt: '#a9d3c2',
  feltDark: '#7fae9c',
  wood: '#c98f5a',
  woodDark: '#8f5f3d',
  ivory: '#fff7e8',
  ink: '#2f2a24',
  inkSoft: '#6b5a4b',
  accent: '#ff7a5c',
  amber: '#ffb347',
  success: '#38b27d',
  shadow: '#6a4a33',
  panel: '#fffaf1',
} as const;

export const TABLE = {
  half: 4.5,
  size: 9,
  feltSize: 8.78,
  plateSize: 1.32,
} as const;

export const TILE = {
  w: 0.42,
  h: 0.58,
  d: 0.22,
  corner: 0.07,
  bevel: 0.024,
} as const;

export const PLAYER_NAMES: Record<string, string> = {
  p0: '你',
  p1: '下家',
  p2: '对家',
  p3: '上家',
};

export const WIND_CHARS: Record<string, string> = {
  [Wind.East]: '东',
  [Wind.South]: '南',
  [Wind.West]: '西',
  [Wind.North]: '北',
};

export const FELT_THEME_ORDER: readonly FeltTheme[] = [
  FeltTheme.Indigo,
  FeltTheme.Ink,
  FeltTheme.Cinnabar,
];

export const FELT_THEME_LABELS: Record<FeltTheme, string> = {
  [FeltTheme.Indigo]: '黛蓝',
  [FeltTheme.Ink]: '墨玉',
  [FeltTheme.Cinnabar]: '朱砂',
};

export const DEFAULT_FELT_THEME = FeltTheme.Indigo;

/** 解析 B/C/D（对应黛蓝 / 墨玉 / 朱砂）或完整枚举值。 */
export function parseFeltThemeInput(raw: string | null | undefined): FeltTheme | null {
  if (!raw) return null;
  const value = raw.trim().toLowerCase();
  if (value === 'b' || value === FeltTheme.Indigo) return FeltTheme.Indigo;
  if (value === 'c' || value === FeltTheme.Ink) return FeltTheme.Ink;
  if (value === 'd' || value === FeltTheme.Cinnabar) return FeltTheme.Cinnabar;
  return null;
}

export const HUMAN_ID = 'p0';
export const PLAYER_ORDER = ['p0', 'p1', 'p2', 'p3'] as const;
export const INITIAL_WALL_COUNT_FALLBACK = 89;

/** 默认 WebSocket 端口，需与服务端 DEFAULT_WS_PORT 保持一致 */
export const DEFAULT_SERVER_PORT = 9527;

/** 打牌听牌提示菱形标识在牌体（六面体）上的全部可选面 */
export const TING_MARKER_PLACEMENT_OPTIONS: readonly TingMarkerPlacement[] = [
  TingMarkerPlacement.Front,
  TingMarkerPlacement.Back,
  TingMarkerPlacement.Top,
  TingMarkerPlacement.Bottom,
  TingMarkerPlacement.Left,
  TingMarkerPlacement.Right,
];

export const TING_MARKER_PLACEMENT_LABELS: Record<TingMarkerPlacement, string> = {
  [TingMarkerPlacement.Front]: '正面',
  [TingMarkerPlacement.Back]: '背面',
  [TingMarkerPlacement.Top]: '上面',
  [TingMarkerPlacement.Bottom]: '下面',
  [TingMarkerPlacement.Left]: '左侧',
  [TingMarkerPlacement.Right]: '右侧',
};

export const DEFAULT_TING_MARKER_PLACEMENT = TingMarkerPlacement.Top;
