import type { McrPhysicalTile, McrTileFace } from 'miaoda-game-mcr-mahjong-analysis-core';
import type { McrClaimOption } from 'miaoda-game-mcr-mahjong-rules';

export const FLOWER_KEYS = [
  'spring',
  'summer',
  'autumn',
  'winter',
  'plum',
  'orchid',
  'chrysanthemum',
  'bamboo',
] as const;

export const STRUCTURE_KEYS = [
  ...Array.from({ length: 9 }, (_, i) => `${i + 1}m`),
  ...Array.from({ length: 9 }, (_, i) => `${i + 1}p`),
  ...Array.from({ length: 9 }, (_, i) => `${i + 1}s`),
  'E',
  'S',
  'W',
  'N',
  'C',
  'F',
  'P',
] as const;

export const ALL_FACE_KEYS = [...STRUCTURE_KEYS, ...FLOWER_KEYS, 'back'] as const;

const FACE_LABELS: Record<string, string> = {
  E: '东',
  S: '南',
  W: '西',
  N: '北',
  C: '中',
  F: '发',
  P: '白',
  spring: '春',
  summer: '夏',
  autumn: '秋',
  winter: '冬',
  plum: '梅',
  orchid: '兰',
  chrysanthemum: '菊',
  bamboo: '竹',
  back: '牌背',
};

export function faceLabel(face: string): string {
  if (FACE_LABELS[face]) return FACE_LABELS[face];
  const suit = face.slice(-1);
  const num = face.slice(0, -1);
  const suitName = suit === 'm' ? '万' : suit === 'p' ? '筒' : suit === 's' ? '条' : '';
  return `${num}${suitName}`;
}

export function parseTileId(id: string): McrPhysicalTile {
  const idx = id.lastIndexOf(':');
  const face = (idx >= 0 ? id.slice(0, idx) : id) as McrTileFace;
  const copy = Number(idx >= 0 ? id.slice(idx + 1) : 0);
  return { id, face, copy: (copy === 0 || copy === 1 || copy === 2 || copy === 3 ? copy : 0) as 0 | 1 | 2 | 3 };
}

export function isFlowerFace(face: string): boolean {
  return (FLOWER_KEYS as readonly string[]).includes(face);
}

const SUIT_ORDER: Record<string, number> = { m: 0, p: 1, s: 2 };
const HONOR_ORDER: Record<string, number> = { E: 0, S: 1, W: 2, N: 3, C: 4, F: 5, P: 6 };

function faceSortRank(face: string): number {
  const suit = face.slice(-1);
  if (suit === 'm' || suit === 'p' || suit === 's') {
    return SUIT_ORDER[suit] * 100 + Number(face.slice(0, -1));
  }
  if (face in HONOR_ORDER) return 300 + HONOR_ORDER[face];
  const fi = (FLOWER_KEYS as readonly string[]).indexOf(face);
  return 400 + (fi < 0 ? 99 : fi);
}

export function sortTiles(tiles: readonly McrPhysicalTile[]): McrPhysicalTile[] {
  return [...tiles].sort((a, b) => {
    const diff = faceSortRank(a.face) - faceSortRank(b.face);
    if (diff !== 0) return diff;
    return a.copy - b.copy;
  });
}

export function normalizeFanName(name: string): string {
  if (name === '四风会') return '大四喜';
  if (name === '小四风会') return '小四喜';
  return name;
}

export function describeClaimOption(option: McrClaimOption, claimedTileId: string): string {
  if (option.kind === 'win') return '和牌';
  const label = option.kind === 'chow' ? '吃' : option.kind === 'pung' ? '碰' : '杠';
  const tiles = [claimedTileId, ...option.handTileIds].map((id) => faceLabel(parseTileId(id).face));
  return `${label} ${tiles.join(' ')}`;
}

export function describeTileId(tileId: string | undefined): string {
  if (!tileId) return '';
  return faceLabel(parseTileId(tileId).face);
}
