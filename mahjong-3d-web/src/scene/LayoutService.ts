import * as THREE from 'three';
import { TABLE, TILE } from '../config';
import { FlowerFace, MeldExposure, MeldKind, TileSpecialFace, TileZone } from '../net/enums';
import type { GameSnapshot } from '../net/protocol';
import { sortTiles } from '../rules/faces';
import type { TileTransform } from './TileView';

export { TileZone };

export interface TilePlacement extends TileTransform {
  id: string;
  faceKey: string;
  faceUp: boolean;
  zone: TileZone;
  ownerId: string;
}

export const VIEWER_DISCARD_ZONE = {
  xMin: -1.95,
  xMax: 1.95,
  zMin: 0.72,
  zMax: 2.96,
} as const;

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const X_AXIS = new THREE.Vector3(1, 0, 0);

const HAND_Z = 3.66;
const HAND_SPACING = 0.44;
const HAND_EXTRA_GAP = 0.15;
const HAND_TILT = 0.34;
const HAND_CENTER_Y =
  (TILE.h / 2) * Math.sin(HAND_TILT) + (TILE.d / 2) * Math.cos(HAND_TILT) + 0.008;

const RIVER_SCALE = 0.62;
const MELD_SCALE = 0.58;
const OTHER_HAND_SCALE = 0.72;
const FLOWER_SCALE = 0.52;
const FLOWER_INSET = 0.008;
const FLOWER_HALF_W = (TILE.w / 2) * FLOWER_SCALE;
const FLOWER_HALF_H = (TILE.h / 2) * FLOWER_SCALE;
const FLOWER_STEP = TILE.w * FLOWER_SCALE + 0.02;
const WALL_SCALE = 0.62;
const WALL_SIDES = 4;
const WALL_PER_SIDE = 7;
const WALL_LAYERS = 2;
const WALL_VISUAL_SLOTS = WALL_SIDES * WALL_PER_SIDE * WALL_LAYERS;

interface WallSlot {
  layer: number;
  side: number;
  index: number;
}

const WALL_SLOTS: WallSlot[] = (() => {
  const slots: WallSlot[] = [];
  for (let layer = 0; layer < WALL_LAYERS; layer++) {
    for (let side = 0; side < WALL_SIDES; side++) {
      for (let i = 0; i < WALL_PER_SIDE; i++) slots.push({ layer, side, index: i });
    }
  }
  return slots;
})();

function flattenY(): THREE.Quaternion {
  return new THREE.Quaternion().setFromAxisAngle(X_AXIS, -Math.PI / 2);
}

function makeQuat(yaw: number, rotX: number): THREE.Quaternion {
  const qY = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, yaw);
  const qX = new THREE.Quaternion().setFromAxisAngle(X_AXIS, rotX);
  return qY.multiply(qX);
}

export function localToWorld(yaw: number, x: number, z: number): [number, number] {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return [x * c + z * s, -x * s + z * c];
}

export function playerYaw(snapshot: GameSnapshot, playerId: string): number {
  const order = snapshot.view.playerOrder;
  const viewerIdx = order.indexOf(snapshot.viewerId);
  const idx = order.indexOf(playerId);
  if (idx < 0) return 0;
  const seat = (idx - Math.max(0, viewerIdx) + 4) % 4;
  return seat * Math.PI * 0.5;
}

function placement(
  id: string,
  faceKey: string,
  faceUp: boolean,
  zone: TileZone,
  ownerId: string,
  yaw: number,
  localX: number,
  y: number,
  localZ: number,
  scale: number,
  rotX: number,
): TilePlacement {
  const [wx, wz] = localToWorld(yaw, localX, localZ);
  return {
    id,
    faceKey,
    faceUp,
    zone,
    ownerId,
    position: new THREE.Vector3(wx, y, wz),
    quaternion: makeQuat(yaw, rotX),
    scale,
  };
}

function flatFaceUpY(scale: number): number {
  return (TILE.d / 2) * scale + 0.008;
}

export function buildRenderModel(snapshot: GameSnapshot, selectedTileId: string | null): TilePlacement[] {
  const placements: TilePlacement[] = [];
  const view = snapshot.view;
  const viewerId = view.viewerId;
  const order = view.playerOrder;

  for (const playerId of order) {
    const yaw = playerYaw(snapshot, playerId);
    const isViewer = playerId === viewerId;

    // 手牌
    if (isViewer) {
      const sorted = sortTiles(view.ownHand);
      const drawnId = view.lastDrawnTileId;
      let hand = sorted;
      let hasDrawnAtEnd = false;
      if (drawnId) {
        const drawn = sorted.find((t) => t.id === drawnId);
        if (drawn) {
          hand = sorted.filter((t) => t.id !== drawnId);
          hand.push(drawn);
          hasDrawnAtEnd = true;
        }
      }
      const n = hand.length;
      const gap = hasDrawnAtEnd ? HAND_EXTRA_GAP : 0;
      const total = TILE.w + Math.max(0, n - 1) * HAND_SPACING + gap;
      const startX = -total / 2 + TILE.w / 2;
      hand.forEach((tile, i) => {
        const extra = hasDrawnAtEnd && i === n - 1 ? gap : 0;
        const localX = startX + i * HAND_SPACING + extra;
        const selected = tile.id === selectedTileId;
        const y = HAND_CENTER_Y + (selected ? 0.14 : 0);
        const p = placement(
          tile.id,
          tile.face,
          true,
          TileZone.Hand,
          playerId,
          yaw,
          localX,
          y,
          HAND_Z,
          selected ? 1.06 : 1,
          -Math.PI / 2 + HAND_TILT,
        );
        placements.push(p);
      });
    } else {
      const count = view.otherHandCounts[playerId] ?? 0;
      const spacing = TILE.w * OTHER_HAND_SCALE + 0.035;
      const startX = -((count - 1) * spacing) / 2;
      const y = flatFaceUpY(OTHER_HAND_SCALE);
      for (let i = 0; i < count; i++) {
        placements.push(
          placement(
            `other:${playerId}:${i}`,
            TileSpecialFace.Back,
            false,
            TileZone.OtherHand,
            playerId,
            yaw,
            startX + i * spacing,
            y,
            HAND_Z - 0.06,
            OTHER_HAND_SCALE,
            Math.PI / 2,
          ),
        );
      }
    }

    // 花牌区：水平平放在各家桌角，花色正对当前观看玩家，沿横桌沿横向排列
    const [cornerXDir, cornerZDir] = localToWorld(yaw, -1, 1);
    const flowerX = (i: number): number =>
      cornerXDir * (TABLE.feltSize / 2 - FLOWER_HALF_W - FLOWER_INSET - i * FLOWER_STEP);
    const flowerZ = cornerZDir * (TABLE.feltSize / 2 - FLOWER_HALF_H - FLOWER_INSET);
    const flatY = flatFaceUpY(FLOWER_SCALE);
    const flowerOrder = Object.values(FlowerFace);
    const sortFlowers = <T extends { face: string }>(flowers: readonly T[]): T[] =>
      [...flowers].sort((a, b) => flowerOrder.indexOf(a.face as FlowerFace) - flowerOrder.indexOf(b.face as FlowerFace));
    if (isViewer) {
      sortFlowers(view.ownFlowers).forEach((flower, i) => {
        placements.push(
          placement(
            flower.id,
            flower.face,
            true,
            TileZone.Flower,
            playerId,
            0,
            flowerX(i),
            flatY,
            flowerZ,
            FLOWER_SCALE,
            -Math.PI / 2,
          ),
        );
      });
    } else {
      const known = snapshot.flowersByPlayer?.[playerId];
      const flowers = known
        ? sortFlowers(known)
        : Array.from({ length: view.otherFlowerCounts[playerId] ?? 0 }, (_, i) => ({
            id: `otherflower:${playerId}:${i}`,
            face: TileSpecialFace.Back as string,
          }));
      flowers.forEach((flower, i) => {
        const faceUp = flower.face !== TileSpecialFace.Back;
        placements.push(
          placement(
            flower.id,
            flower.face,
            faceUp,
            TileZone.Flower,
            playerId,
            0,
            flowerX(i),
            flatY,
            flowerZ,
            FLOWER_SCALE,
            faceUp ? -Math.PI / 2 : Math.PI / 2,
          ),
        );
      });
    }

    // 牌河
    const discards = snapshot.discardsByPlayer[playerId] ?? [];
    const riverY = flatFaceUpY(RIVER_SCALE);
    discards.forEach((tile, i) => {
      const col = i % 6;
      const row = Math.floor(i / 6);
      const localX = (col - 2.5) * 0.288;
      const localZ = 1.5 + row * 0.37;
      placements.push(
        placement(
          tile.id,
          tile.face,
          true,
          TileZone.River,
          playerId,
          yaw,
          localX,
          riverY,
          localZ,
          RIVER_SCALE,
          -Math.PI / 2,
        ),
      );
    });

    // 副露区
    const meldList = view.melds[playerId] ?? [];
    if (meldList.length > 0) {
      const groups: Array<Array<{ id: string; faceKey: string; faceUp: boolean }>> = [];
      meldList.forEach((meld, mi) => {
        if ('tiles' in meld) {
          const hide = meld.exposure === MeldExposure.Concealed && !isViewer;
          const tilesForDisplay = meld.kind === MeldKind.Chow ? sortTiles(meld.tiles) : meld.tiles;
          groups.push(
            tilesForDisplay.map((tile) => ({
              id: tile.id,
              faceKey: hide ? TileSpecialFace.Back : tile.face,
              faceUp: !hide,
            })),
          );
        } else {
          const specs: Array<{ id: string; faceKey: string; faceUp: boolean }> = [];
          for (let k = 0; k < meld.tileCount; k++) {
            specs.push({ id: `ck:${playerId}:${mi}:${k}`, faceKey: TileSpecialFace.Back, faceUp: false });
          }
          groups.push(specs);
        }
      });
      const spacing = TILE.w * MELD_SCALE + 0.015;
      const groupGap = 0.15;
      const totalTiles = groups.reduce((n, g) => n + g.length, 0);
      const totalWidth = totalTiles * spacing + Math.max(0, groups.length - 1) * groupGap;
      let cursor = -totalWidth / 2;
      const y = flatFaceUpY(MELD_SCALE);
      for (const group of groups) {
        for (const spec of group) {
          const localX = cursor + spacing / 2;
          cursor += spacing;
          placements.push(
            placement(
              spec.id,
              spec.faceKey,
              spec.faceUp,
              TileZone.Meld,
              playerId,
              yaw,
              localX,
              y,
              3.02,
              MELD_SCALE,
              spec.faceUp ? -Math.PI / 2 : Math.PI / 2,
            ),
          );
        }
        cursor += groupGap;
      }
    }
  }

  // 牌墙：终局亮牌时把剩余牌全部正面铺到桌心；对局中按剩余张数比例显示装饰牌墙
  const remainingWall = snapshot.remainingWall;
  if (remainingWall) {
    const REVEAL_MAX_SIZE = 2.46;
    const REVEAL_MAX_TILE_SCALE = 0.7;
    const REVEAL_CELL_FILL = 0.92;
    // 保持牌墙原始数组顺序：state.wall 队首即下一张摸牌（普通摸牌 shift 取队首），
    // 因此按行从左到右、从上到下铺开就是即将发生的摸牌顺序，不能按花色排序。
    const tiles = remainingWall;
    const n = tiles.length;
    if (n > 0) {
      const cols = Math.max(1, Math.min(n, Math.ceil(Math.sqrt(n * 1.38))));
      const rows = Math.ceil(n / cols);
      const cellW = REVEAL_MAX_SIZE / cols;
      const cellH = REVEAL_MAX_SIZE / rows;
      const tileScale = Math.min(
        REVEAL_MAX_TILE_SCALE,
        (cellW * REVEAL_CELL_FILL) / TILE.w,
        (cellH * REVEAL_CELL_FILL) / TILE.h,
      );
      const revealY = flatFaceUpY(tileScale);
      tiles.forEach((tile, index) => {
        const row = Math.floor(index / cols);
        const col = index % cols;
        const rowCount = row === rows - 1 ? n - row * cols : cols;
        const localX = -((rowCount - 1) * cellW) / 2 + col * cellW;
        const localZ = -REVEAL_MAX_SIZE / 2 + (row + 0.5) * cellH;
        placements.push(
          placement(
            `reveal:${tile.id}`,
            tile.face,
            true,
            TileZone.Wall,
            'wall',
            0,
            localX,
            revealY,
            localZ,
            tileScale,
            -Math.PI / 2,
          ),
        );
      });
    }
  } else {
    const wallRatio =
      snapshot.initialWallCount > 0
        ? THREE.MathUtils.clamp(view.wallCount / snapshot.initialWallCount, 0, 1)
        : 0;
    const visibleWallCount = Math.ceil(wallRatio * WALL_VISUAL_SLOTS);
    const wallBaseY = (TILE.d / 2) * WALL_SCALE + 0.008;
    const wallLayerStep = TILE.d * WALL_SCALE + 0.002;
    for (let s = 0; s < Math.min(visibleWallCount, WALL_SLOTS.length); s++) {
      const slot = WALL_SLOTS[s];
      const yaw = slot.side * (Math.PI / 2);
      const localX = (slot.index - 3) * 0.272;
      const localZ = 0.96;
      const y = wallBaseY + slot.layer * wallLayerStep;
      placements.push(
        placement(
          `wall:${s}`,
          TileSpecialFace.Back,
          false,
          TileZone.Wall,
          'wall',
          yaw,
          localX,
          y,
          localZ,
          WALL_SCALE,
          Math.PI / 2,
        ),
      );
    }
  }

  return placements;
}

/** 其他玩家手牌行靠屏幕上方的末端外侧坐标（用于对手听牌小标识的屏幕定位） */
export function seatSideTagAnchor(snapshot: GameSnapshot, playerId: string): THREE.Vector3 {
  const yaw = playerYaw(snapshot, playerId);
  const count = snapshot.view.otherHandCounts[playerId] ?? 0;
  const spacing = TILE.w * OTHER_HAND_SCALE + 0.035;
  const halfSpan = (Math.max(0, count - 1) * spacing + TILE.w * OTHER_HAND_SCALE) / 2;
  const margin = 0.3;
  const plus = localToWorld(yaw, halfSpan + margin, HAND_Z);
  const minus = localToWorld(yaw, -(halfSpan + margin), HAND_Z);
  const [wx, wz] = plus[1] <= minus[1] ? plus : minus;
  return new THREE.Vector3(wx, 0.32, wz);
}

export function seatHandOrigin(snapshot: GameSnapshot, playerId: string): THREE.Vector3 {
  const yaw = playerYaw(snapshot, playerId);
  const [x, z] = localToWorld(yaw, 0, HAND_Z - 0.2);
  return new THREE.Vector3(x, 0.36, z);
}

/** 自己手牌行中心的 3D 坐标（用于 HUD 与手牌水平齐平对齐）。 */
export function viewerHandCenter(): THREE.Vector3 {
  return new THREE.Vector3(0, HAND_CENTER_Y, HAND_Z);
}

/** 自己手牌这一侧的牌桌右外边缘 3D 坐标（含木框与倒角，用于把听牌控件放在桌子外边缘）。 */
export function viewerTableRightEdge(): THREE.Vector3 {
  return new THREE.Vector3(TABLE.half + 0.16, 0.02, HAND_Z);
}

export function wallDrawOrigin(): THREE.Vector3 {
  return new THREE.Vector3(0, 0.55, 1.25);
}

export { flattenY };
