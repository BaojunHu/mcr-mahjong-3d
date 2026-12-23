import type { McrPhysicalTile, McrTileFace } from 'miaoda-game-mcr-mahjong-analysis-core';
import type { McrClaimOption } from 'miaoda-game-mcr-mahjong-rules';
import {
  ClaimKind,
  FanDisplayName,
  FlowerFace,
  HonorFace,
  TileSpecialFace,
  TileSuit,
} from '../net/enums';

export const FLOWER_KEYS = Object.values(FlowerFace) as readonly FlowerFace[];

export const STRUCTURE_KEYS = [
  ...Array.from({ length: 9 }, (_, i) => `${i + 1}${TileSuit.Characters}`),
  ...Array.from({ length: 9 }, (_, i) => `${i + 1}${TileSuit.Dots}`),
  ...Array.from({ length: 9 }, (_, i) => `${i + 1}${TileSuit.Bamboo}`),
  ...Object.values(HonorFace),
] as const;

export const ALL_FACE_KEYS = [...STRUCTURE_KEYS, ...FLOWER_KEYS, TileSpecialFace.Back] as const;

const FACE_LABELS: Record<string, string> = {
  [HonorFace.East]: '东',
  [HonorFace.South]: '南',
  [HonorFace.West]: '西',
  [HonorFace.North]: '北',
  [HonorFace.Red]: '中',
  [HonorFace.Green]: '发',
  [HonorFace.White]: '白',
  [FlowerFace.Spring]: '春',
  [FlowerFace.Summer]: '夏',
  [FlowerFace.Autumn]: '秋',
  [FlowerFace.Winter]: '冬',
  [FlowerFace.Plum]: '梅',
  [FlowerFace.Orchid]: '兰',
  [FlowerFace.Chrysanthemum]: '菊',
  [FlowerFace.Bamboo]: '竹',
  [TileSpecialFace.Back]: '牌背',
};

const SUIT_LABELS = new Map<string, string>([
  [TileSuit.Characters, '万'],
  [TileSuit.Dots, '筒'],
  [TileSuit.Bamboo, '条'],
]);

const CLAIM_LABELS = new Map<string, string>([
  [ClaimKind.Chow, '吃'],
  [ClaimKind.Pung, '碰'],
  [ClaimKind.Kong, '杠'],
]);

export function faceLabel(face: string): string {
  if (FACE_LABELS[face]) return FACE_LABELS[face];
  const suit = face.slice(-1);
  const num = face.slice(0, -1);
  const suitName = SUIT_LABELS.get(suit) ?? '';
  return `${num}${suitName}`;
}

export function parseTileId(id: string): McrPhysicalTile {
  const idx = id.lastIndexOf(':');
  const face = (idx >= 0 ? id.slice(0, idx) : id) as McrTileFace;
  const copy = Number(idx >= 0 ? id.slice(idx + 1) : 0);
  return { id, face, copy: (copy === 0 || copy === 1 || copy === 2 || copy === 3 ? copy : 0) as 0 | 1 | 2 | 3 };
}

const FLOWER_FACE_SET = new Set<string>(FLOWER_KEYS);

export function isFlowerFace(face: string): boolean {
  return FLOWER_FACE_SET.has(face);
}

const SUIT_ORDER = new Map<string, number>([
  [TileSuit.Characters, 0],
  [TileSuit.Dots, 1],
  [TileSuit.Bamboo, 2],
]);
const HONOR_ORDER = new Map<string, number>([
  [HonorFace.East, 0],
  [HonorFace.South, 1],
  [HonorFace.West, 2],
  [HonorFace.North, 3],
  [HonorFace.Red, 4],
  [HonorFace.Green, 5],
  [HonorFace.White, 6],
]);

function faceSortRank(face: string): number {
  const suit = face.slice(-1);
  if (SUIT_ORDER.has(suit)) {
    return (SUIT_ORDER.get(suit) ?? 0) * 100 + Number(face.slice(0, -1));
  }
  const honorRank = HONOR_ORDER.get(face);
  if (honorRank !== undefined) return 300 + honorRank;
  const fi = FLOWER_KEYS.indexOf(face as FlowerFace);
  return 400 + (fi < 0 ? 99 : fi);
}

export function sortTiles(tiles: readonly McrPhysicalTile[]): McrPhysicalTile[] {
  return [...tiles].sort((a, b) => {
    const diff = faceSortRank(a.face) - faceSortRank(b.face);
    if (diff !== 0) return diff;
    return a.copy - b.copy;
  });
}

const FAN_NAME_ALIASES = new Map<string, string>([
  [FanDisplayName.FourWindsLegacy, FanDisplayName.FourWinds],
  [FanDisplayName.SmallFourWindsLegacy, FanDisplayName.SmallFourWinds],
]);

export function normalizeFanName(name: string): string {
  return FAN_NAME_ALIASES.get(name) ?? name;
}

export function describeClaimOption(option: McrClaimOption, claimedTileId: string): string {
  if (option.kind === ClaimKind.Win) return '和牌';
  const label = CLAIM_LABELS.get(option.kind) ?? '';
  const tiles = [claimedTileId, ...option.handTileIds].map((id) => faceLabel(parseTileId(id).face));
  return `${label} ${tiles.join(' ')}`;
}

export function describeTileId(tileId: string | undefined): string {
  if (!tileId) return '';
  return faceLabel(parseTileId(tileId).face);
}
