import { Wind } from './net/enums';

export const COLORS = {
  horizon: '#e9f6f0',
  zenith: '#74bfe8',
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

export const HUMAN_ID = 'p0';
export const PLAYER_ORDER = ['p0', 'p1', 'p2', 'p3'] as const;
export const INITIAL_WALL_COUNT_FALLBACK = 89;
