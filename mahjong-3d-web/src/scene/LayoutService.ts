import * as THREE from 'three';
import { DEFAULT_TING_MARKER_PLACEMENT, TABLE, TILE } from '../config';
import { FlowerFace, MeldExposure, MeldKind, TileSpecialFace, TileZone, TingMarkerPlacement } from '../net/enums';
import type { GameSnapshot } from '../net/protocol';
import { sortTiles } from '../rules/faces';
import type { TileTransform } from './TileView';

export { TileZone };

let tingMarkerPlacement: TingMarkerPlacement = DEFAULT_TING_MARKER_PLACEMENT;

/** 调试：设置打牌听牌提示菱形标识在牌体上的放置面；传 null 恢复默认（上面） */
export function setTingMarkerPlacement(placement: TingMarkerPlacement | null): void {
  tingMarkerPlacement = placement ?? DEFAULT_TING_MARKER_PLACEMENT;
}

/** 当前菱形标识放置面 */
export function getTingMarkerPlacement(): TingMarkerPlacement {
  return tingMarkerPlacement;
}

/** 菱形标识在牌体局部坐标系中的锚点：位于所选六面体面的中心并沿面法线向外浮出 */
export function tingMarkerAnchor(placement: TingMarkerPlacement): { x: number; y: number; z: number } {
  const offset = 0.2;
  const halfW = TILE.w / 2;
  const halfH = TILE.h / 2;
  const halfD = TILE.d / 2;
  switch (placement) {
    case TingMarkerPlacement.Front:
      return { x: 0, y: 0, z: halfD + offset };
    case TingMarkerPlacement.Back:
      return { x: 0, y: 0, z: -(halfD + offset) };
    case TingMarkerPlacement.Top:
      return { x: 0, y: halfH + offset, z: 0 };
    case TingMarkerPlacement.Bottom:
      return { x: 0, y: -(halfH + offset), z: 0 };
    case TingMarkerPlacement.Left:
      return { x: -(halfW + offset), y: 0, z: 0 };
    case TingMarkerPlacement.Right:
      return { x: halfW + offset, y: 0, z: 0 };
  }
}

export interface TilePlacement extends TileTransform {
  id: string;
  faceKey: string;
  faceUp: boolean;
  zone: TileZone;
  ownerId: string;
}

const CENTER_PLATE_SIZE_MIN_PERCENT = 80;
const CENTER_PLATE_SIZE_MAX_PERCENT = 200;
const CENTER_PLATE_SIZE_DEFAULT_PERCENT = 150;
let centerPlateSizePercent = CENTER_PLATE_SIZE_DEFAULT_PERCENT;

/** 调试：设置中央转盘大小百分比（80~200，100 为原始尺寸；默认 150）；传 null 恢复默认 */
export function setCenterPlateSizePercent(percent: number | null): void {
  if (percent === null || !Number.isFinite(percent)) {
    centerPlateSizePercent = CENTER_PLATE_SIZE_DEFAULT_PERCENT;
  } else {
    centerPlateSizePercent = THREE.MathUtils.clamp(
      percent,
      CENTER_PLATE_SIZE_MIN_PERCENT,
      CENTER_PLATE_SIZE_MAX_PERCENT,
    );
  }
}

/** 当前中央转盘大小百分比 */
export function getCenterPlateSizePercent(): number {
  return Math.round(centerPlateSizePercent);
}

/** 当前中央转盘边长（世界坐标） */
export function getCenterPlateWorldSize(): number {
  return TABLE.plateSize * (centerPlateSizePercent / 100);
}

export const VIEWER_DISCARD_ZONE = {
  xMin: -1.95,
  xMax: 1.95,
  zMin: 0.72,
  zMax: 2.96,
} as const;

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

// 牌桌中心的牌（牌河 / 副露 / 牌墙）统一放大 1.2 倍；镜头拉近后手牌缩回 0.8 倍，
// 让手牌与桌面中间的牌在屏幕上的观感更协调
const CENTER_TILE_BOOST = 1.2;
const HAND_REDUCE = 0.8;

// 移动端横屏为第一目标：镜头拉近后手牌不再单独放大，保持贴近屏幕下沿并正对镜头
// 手牌整体稍向桌沿外移，给放大后的牌墙留出径向空间（仍在桌布范围内）
const HAND_Z = 4.05;
const HAND_SCALE = 1.22 * HAND_REDUCE;
const HAND_SPACING = TILE.w * HAND_SCALE + 0.028;
const HAND_EXTRA_GAP = 0.16;
const HAND_TILT_DEFAULT_DEG = 75;
const HAND_TILT_DEFAULT = THREE.MathUtils.degToRad(HAND_TILT_DEFAULT_DEG);
/** 自家未公开手牌的抬起角度（弧度，越大越直立；0 为平放、90° 为完全竖立） */
let viewerHandTilt = HAND_TILT_DEFAULT;

function handCenterY(tilt = viewerHandTilt): number {
  return (TILE.h / 2) * HAND_SCALE * Math.sin(tilt) + (TILE.d / 2) * HAND_SCALE * Math.cos(tilt) + 0.008;
}

/** 调试：设置自家未公开手牌的角度（度，0 平放 ~ 90 竖立）；传 null 恢复默认 75° */
export function setViewerHandTiltDeg(deg: number | null): void {
  if (deg === null || !Number.isFinite(deg)) {
    viewerHandTilt = HAND_TILT_DEFAULT;
  } else {
    viewerHandTilt = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(deg, 0, 90));
  }
}

/** 当前自家未公开手牌抬起角度（度） */
export function getViewerHandTiltDeg(): number {
  return Math.round(THREE.MathUtils.radToDeg(viewerHandTilt));
}

// 副露平放正面朝上，直接接在未公开手牌右侧，底部（靠手一侧）与手牌底部对齐
const MELD_SCALE = 0.82;
const MELD_SPACING = TILE.w * MELD_SCALE + 0.015;
const MELD_GROUP_GAP = 0.08;
const HAND_MELD_GAP = 0.18;
const MELD_HALF_H = (TILE.h / 2) * MELD_SCALE;

// 对手手牌保持原比例；牌背平放在桌沿，镜头拉近后自然变大
const OTHER_HAND_SCALE = 1.05;
const OTHER_HAND_GAP = 0.035;
const OTHER_HAND_Z = HAND_Z - 0.06;

// 副露牌的底部边缘与对应手牌最靠手一侧的边缘对齐在同一水平线上
function meldRowZViewer(tilt = viewerHandTilt): number {
  return (
    HAND_Z +
    (TILE.h / 2) * HAND_SCALE * Math.cos(tilt) -
    (TILE.d / 2) * HAND_SCALE * Math.sin(tilt) -
    MELD_HALF_H
  );
}
const MELD_ROW_Z_OTHER = OTHER_HAND_Z + (TILE.h / 2) * OTHER_HAND_SCALE - MELD_HALF_H;
// 花牌尺寸为手牌的 75%，平放在桌面上
const FLOWER_SCALE = HAND_SCALE * 0.75;
const FLOWER_INSET = 0.008;
const FLOWER_HALF_W = (TILE.w / 2) * FLOWER_SCALE;
const FLOWER_HALF_H = (TILE.h / 2) * FLOWER_SCALE;
const FLOWER_HALF_D = (TILE.d / 2) * FLOWER_SCALE;
const FLOWER_STEP = TILE.w * FLOWER_SCALE + 0.02;
const FLOWER_LAYER_STEP = TILE.d * FLOWER_SCALE + 0.002;
/** 花牌区：紧贴各自手牌左侧（随整行手牌左边缘定位），底座 2 张并排，超过 2 张逐层向上堆叠（最多 2×4=8 张） */
const OWN_FLOWER_COLUMNS = 2;
const OWN_FLOWER_MAX_LAYERS = 4;
const OWN_FLOWER_HAND_GAP = 0.06;
// 牌墙放大 1.2 倍并外移到牌河与手牌之间（靠近各家手牌）；牌长边指向桌心（竖放），
// 同时与手牌留出一段可见的间隔
const WALL_SCALE = 0.62 * CENTER_TILE_BOOST;
const WALL_RADIAL_DEPTH = TILE.h * WALL_SCALE;
const HAND_INNER_Z_REF = OTHER_HAND_Z - (TILE.h / 2) * OTHER_HAND_SCALE;
const WALL_HAND_GAP = 0.215;
const WALL_OUTER_Z = HAND_INNER_Z_REF - WALL_HAND_GAP;
const WALL_INNER_Z = WALL_OUTER_Z - WALL_RADIAL_DEPTH;
const WALL_RING_Z = (WALL_INNER_Z + WALL_OUTER_Z) / 2;
// 整副麻将 144 张（含 8 张花牌）垒成围合牌桌的方形牌墙：每边 18 墩、每墩上下两层。
// 牌墙从骰子决定的缺口处开始，沿摸牌方向连续收进，不再按四家各自堆一摞。
const WALL_SIDES = 4;
const WALL_STACKS_PER_SIDE = 18;
const WALL_STACKS = WALL_SIDES * WALL_STACKS_PER_SIDE;
const WALL_LAYERS = 2;
const WALL_CAPACITY = WALL_STACKS * WALL_LAYERS;
const WALL_TILE_WIDTH = TILE.w * WALL_SCALE;
// 牌墙沿桌边铺到转角外沿，四角相邻两边的端牌轻微相抵，围合成连续一圈
const WALL_SIDE_HALF = WALL_RING_Z - WALL_TILE_WIDTH / 2;
const WALL_STACK_STEP = (WALL_SIDE_HALF * 2) / WALL_STACKS_PER_SIDE;

// 牌河：固定 3 排等宽槽位，每排至少 9 张（容量 ≥ 27 = 单家理论上限，含极端吃碰情况）。
// 100% 是“每排 9 张 × 3 排”刚好贴到牌墙允许位置时的最大牌面；牌缩小时每排可放的张数自动变多。
// 同一大小下槽位固定不变，新牌按顺序占下一个槽位；被吃碰杠拿走的牌由后面的牌依次补位。
const RIVER_ROWS = 3;
const RIVER_MIN_COLS = 9;
const RIVER_COL_GAP = 0.012;
const RIVER_ROW_GAP = 0.001;
const RIVER_CORNER_GAP = 0.004;
const RIVER_PLATE_GAP = 0.05;
const RIVER_MAX_OUTER_Z = WALL_INNER_Z - 0.03;
const RIVER_SIZE_MIN_PERCENT = 50;
const RIVER_SIZE_MAX_PERCENT = 100;
const RIVER_SIZE_DEFAULT_PERCENT = 100;
let riverSizePercent = RIVER_SIZE_DEFAULT_PERCENT;

/** 调试：设置已打出牌（牌河）的大小百分比（50~100，100 为默认最大牌面）；传 null 恢复默认 */
export function setRiverSizePercent(percent: number | null): void {
  if (percent === null || !Number.isFinite(percent)) {
    riverSizePercent = RIVER_SIZE_DEFAULT_PERCENT;
  } else {
    riverSizePercent = THREE.MathUtils.clamp(percent, RIVER_SIZE_MIN_PERCENT, RIVER_SIZE_MAX_PERCENT);
  }
}

/** 当前已打出牌大小百分比 */
export function getRiverSizePercent(): number {
  return Math.round(riverSizePercent);
}

interface RiverLayout {
  scale: number;
  cols: number;
  rows: number;
  stepX: number;
  stepZ: number;
  startZ: number;
}

// 第一行（最靠中央风向盘的一排）满足 Zs >= Xo + halfHeight，避免四家牌河在对角互相压牌
function riverGridStartZ(scale: number, cols: number): number {
  const halfW = (TILE.w * scale) / 2;
  const halfH = (TILE.h * scale) / 2;
  const xOuter = ((cols - 1) / 2) * (TILE.w * scale + RIVER_COL_GAP) + halfW;
  return Math.max(xOuter + halfH + RIVER_CORNER_GAP, halfH + getCenterPlateWorldSize() / 2 + RIVER_PLATE_GAP);
}

function riverGridOuterZ(scale: number, cols: number): number {
  const halfH = (TILE.h * scale) / 2;
  const stepZ = TILE.h * scale + RIVER_ROW_GAP;
  return riverGridStartZ(scale, cols) + (RIVER_ROWS - 1) * stepZ + halfH;
}

function riverGridFits(scale: number, cols: number): boolean {
  return riverGridOuterZ(scale, cols) <= RIVER_MAX_OUTER_Z + 1e-9;
}

// 100% 基准：现行间距下每排 9 张 × 3 排刚好放满时的最大牌面
const RIVER_BASE_SCALE = (() => {
  let lo = 0.2;
  let hi = 2;
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    if (riverGridFits(mid, RIVER_MIN_COLS)) lo = mid;
    else hi = mid;
  }
  return lo;
})();

function currentRiverLayout(): RiverLayout {
  const scale = RIVER_BASE_SCALE * (riverSizePercent / 100);
  let cols = RIVER_MIN_COLS;
  while (riverGridFits(scale, cols + 1)) cols += 1;
  const cellW = TILE.w * scale;
  const cellH = TILE.h * scale;
  return {
    scale,
    cols,
    rows: RIVER_ROWS,
    stepX: cellW + RIVER_COL_GAP,
    stepZ: cellH + RIVER_ROW_GAP,
    startZ: riverGridStartZ(scale, cols),
  };
}

// 终局亮牌（对局结束后在桌心翻开的剩余牌）：固定每排 9 张，牌面大小由百分比控制（100% 基准 0.7），
// 按桌心可用区域（半宽 REVEAL_AREA_HALF）计算最多能放几排，超出上限的牌不在桌面显示
const REVEAL_COLS = 9;
const REVEAL_COL_GAP = 0.012;
const REVEAL_ROW_GAP = 0.001;
const REVEAL_AREA_HALF = 1.47;
const REVEAL_BASE_TILE_SCALE = 0.7;
const REVEAL_SIZE_MIN_PERCENT = 50;
const REVEAL_SIZE_MAX_PERCENT = 200;
const REVEAL_SIZE_DEFAULT_PERCENT = 100;
let revealSizePercent = REVEAL_SIZE_DEFAULT_PERCENT;

/** 设置终局亮牌（对局结束后桌心全部翻开的牌）大小百分比（50~200，100 为默认）；传 null 恢复默认 */
export function setRevealSizePercent(percent: number | null): void {
  if (percent === null || !Number.isFinite(percent)) {
    revealSizePercent = REVEAL_SIZE_DEFAULT_PERCENT;
  } else {
    revealSizePercent = THREE.MathUtils.clamp(percent, REVEAL_SIZE_MIN_PERCENT, REVEAL_SIZE_MAX_PERCENT);
  }
}

/** 当前终局亮牌大小百分比 */
export function getRevealSizePercent(): number {
  return Math.round(revealSizePercent);
}

export interface WallDiceRoll {
  /** 两颗骰子的点数（各 1~6） */
  dice: [number, number];
  /** 两颗骰子的点数和（2~12） */
  sum: number;
  /**
   * 牌墙缺口所在起点（0..71 的墩序号，按四边连续编号）：
   * 从庄家那一侧的起点沿摸牌方向数骰子点数和墩，数到哪一墩就从那里破墙；
   * 缺口之后按 direction 的方向依次摸牌，摸走的牌从缺口端连续收进。
   */
  breakStack: number;
  /** 摸牌方向：+1 表示沿牌墙连续编号方向依次前进 */
  direction: 1 | -1;
}

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** 由局号确定性地摇出两颗骰子并决定牌墙缺口：同一局所有端一致，重连或刷新不会跳变 */
export function rollWallDice(snapshot: GameSnapshot): WallDiceRoll {
  const hash = hashString(`${snapshot.roundId}:${snapshot.view.dealerId}`);
  const dice: [number, number] = [1 + (hash % 6), 1 + (Math.floor(hash / 6) % 6)];
  const sum = dice[0] + dice[1];
  const order = snapshot.view.playerOrder;
  const viewerIdx = Math.max(0, order.indexOf(snapshot.viewerId));
  const dealerIdx = Math.max(0, order.indexOf(snapshot.view.dealerId));
  const dealerSeat = (dealerIdx - viewerIdx + 4) % 4;
  const breakStack = (dealerSeat * WALL_STACKS_PER_SIDE + sum) % WALL_STACKS;
  return { dice, sum, breakStack, direction: 1 };
}

function flattenY(): THREE.Quaternion {
  return new THREE.Quaternion().setFromAxisAngle(X_AXIS, -Math.PI / 2);
}

function makeQuat(yaw: number, rotX: number, spinZ = 0): THREE.Quaternion {
  const qY = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, yaw);
  const qX = new THREE.Quaternion().setFromAxisAngle(X_AXIS, rotX);
  if (spinZ === 0) return qY.multiply(qX);
  const qZ = new THREE.Quaternion().setFromAxisAngle(Z_AXIS, spinZ);
  return qY.multiply(qX).multiply(qZ);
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
  spinZ = 0,
): TilePlacement {
  const [wx, wz] = localToWorld(yaw, localX, localZ);
  return {
    id,
    faceKey,
    faceUp,
    zone,
    ownerId,
    position: new THREE.Vector3(wx, y, wz),
    quaternion: makeQuat(yaw, rotX, spinZ),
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
  const riverLayout = currentRiverLayout();
  const riverCapacity = riverLayout.cols * riverLayout.rows;
  /** 终局公开：本局结束后翻开剩余牌墙、全部手牌与暗杠 */
  const revealMode = snapshot.remainingWall !== undefined || snapshot.revealedHands !== undefined;

  for (const playerId of order) {
    const yaw = playerYaw(snapshot, playerId);
    const isViewer = playerId === viewerId;

    // 手牌 + 副露排成同一行：整体居中，未公开手牌不再单独强制居中
    const meldList = view.melds[playerId] ?? [];
    const meldGroups: Array<Array<{ id: string; faceKey: string; faceUp: boolean }>> = [];
    meldList.forEach((meld, mi) => {
      if ('tiles' in meld) {
        const hide = !revealMode && meld.exposure === MeldExposure.Concealed && !isViewer;
        const tilesForDisplay = meld.kind === MeldKind.Chow ? sortTiles(meld.tiles) : meld.tiles;
        meldGroups.push(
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
        meldGroups.push(specs);
      }
    });
    const meldTileWidth = TILE.w * MELD_SCALE;
    const groupWidth = (size: number): number => (size > 0 ? meldTileWidth + (size - 1) * MELD_SPACING : 0);
    const meldBlockWidth =
      meldGroups.reduce((sum, group) => sum + groupWidth(group.length), 0) +
      Math.max(0, meldGroups.length - 1) * MELD_GROUP_GAP;

    let viewerHand: Array<{ id: string; face: string }> = [];
    let hasDrawnAtEnd = false;
    let handBlockWidth = 0;
    let otherHandCount = 0;
    let otherHandFaces: string[] = [];
    const otherTileWidth = TILE.w * OTHER_HAND_SCALE;
    const otherSpacing = otherTileWidth + OTHER_HAND_GAP;
    if (isViewer) {
      const sorted = sortTiles(view.ownHand);
      const drawnId = view.lastDrawnTileId;
      viewerHand = sorted;
      if (drawnId) {
        const drawn = sorted.find((t) => t.id === drawnId);
        if (drawn) {
          viewerHand = sorted.filter((t) => t.id !== drawnId);
          viewerHand.push(drawn);
          hasDrawnAtEnd = true;
        }
      }
      // 手牌区永远为即将摸到的牌预留一个位置（摸牌位），摸牌时已有手牌位置不变，无需左移让位动画
      const slotCount = viewerHand.length > 0 ? viewerHand.length + (hasDrawnAtEnd ? 0 : 1) : 0;
      handBlockWidth =
        slotCount > 0 ? TILE.w * HAND_SCALE + (slotCount - 1) * HAND_SPACING + HAND_EXTRA_GAP : 0;
    } else {
      const revealed = revealMode ? snapshot.revealedHands?.[playerId] : undefined;
      if (revealed && revealed.length > 0) {
        otherHandFaces = sortTiles(revealed).map((tile) => tile.face);
        otherHandCount = otherHandFaces.length;
      } else {
        otherHandCount = view.otherHandCounts[playerId] ?? 0;
      }
      // 其他家手牌同样永远为即将摸到的牌预留一个末尾位置：按「基础手牌数（13 - 3×副露数）+ 1 个摸牌位」
      // 计算槽位，摸牌后正好填入预留位，已有手牌位置不变，不再左右跳动
      const baseHandCount = Math.max(0, 13 - 3 * meldList.length);
      const otherSlotCount = otherHandCount > 0 ? Math.max(otherHandCount, baseHandCount + 1) : 0;
      handBlockWidth =
        otherSlotCount > 0 ? otherTileWidth + (otherSlotCount - 1) * otherSpacing : 0;
    }
    const handMeldGap = handBlockWidth > 0 && meldGroups.length > 0 ? HAND_MELD_GAP : 0;
    const rowLeft = -(handBlockWidth + handMeldGap + meldBlockWidth) / 2;

    if (isViewer) {
      const tileWidth = TILE.w * HAND_SCALE;
      const startX = rowLeft + tileWidth / 2;
      for (let i = 0; i < viewerHand.length; i++) {
        const tile = viewerHand[i];
        const extra = hasDrawnAtEnd && i === viewerHand.length - 1 ? HAND_EXTRA_GAP : 0;
        const localX = startX + i * HAND_SPACING + extra;
        const selected = tile.id === selectedTileId;
        const y = handCenterY() + (selected ? 0.16 : 0);
        placements.push(
          placement(
            tile.id,
            tile.face,
            true,
            TileZone.Hand,
            playerId,
            yaw,
            localX,
            y,
            HAND_Z,
            selected ? HAND_SCALE + 0.06 : HAND_SCALE,
            -Math.PI / 2 + viewerHandTilt,
          ),
        );
      }
    } else {
      const startX = rowLeft + (otherHandCount > 0 ? otherTileWidth / 2 : 0);
      const y = flatFaceUpY(OTHER_HAND_SCALE);
      for (let i = 0; i < otherHandCount; i++) {
        const revealedFace = otherHandFaces[i];
        const faceUp = Boolean(revealedFace);
        placements.push(
          placement(
            `other:${playerId}:${i}`,
            revealedFace ?? TileSpecialFace.Back,
            faceUp,
            TileZone.OtherHand,
            playerId,
            yaw,
            startX + i * otherSpacing,
            y,
            OTHER_HAND_Z,
            OTHER_HAND_SCALE,
            faceUp ? -Math.PI / 2 : Math.PI / 2,
          ),
        );
      }
    }

    // 花牌区：与手牌同尺寸水平平放，紧贴各自手牌左侧（随整行左边缘定位，避免与手牌重叠），
    // 底座 2 张并排，超过 2 张逐层向上堆叠，不再向牌墙方向延伸，避免融入牌墙
    const flowerLocalZ = TABLE.feltSize / 2 - FLOWER_HALF_H - FLOWER_INSET;
    const flatY = flatFaceUpY(FLOWER_SCALE);
    const flowerOrder = Object.values(FlowerFace);
    const sortFlowers = <T extends { face: string }>(flowers: readonly T[]): T[] =>
      [...flowers].sort((a, b) => flowerOrder.indexOf(a.face as FlowerFace) - flowerOrder.indexOf(b.face as FlowerFace));
    const flowerBaseRightX = rowLeft - OWN_FLOWER_HAND_GAP - FLOWER_HALF_W;
    const flowerPlacement = (
      id: string,
      face: string,
      faceUp: boolean,
      index: number,
      flowerYaw: number,
    ): TilePlacement => {
      const column = index % OWN_FLOWER_COLUMNS;
      const layer = Math.floor(index / OWN_FLOWER_COLUMNS);
      return placement(
        id,
        face,
        faceUp,
        TileZone.Flower,
        playerId,
        flowerYaw,
        flowerBaseRightX - column * FLOWER_STEP,
        flatY + layer * FLOWER_LAYER_STEP,
        flowerLocalZ,
        FLOWER_SCALE,
        faceUp ? -Math.PI / 2 : Math.PI / 2,
      );
    };
    if (isViewer) {
      sortFlowers(view.ownFlowers).forEach((flower, i) => {
        placements.push(flowerPlacement(flower.id, flower.face, true, i, 0));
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
        placements.push(flowerPlacement(flower.id, flower.face, faceUp, i, yaw));
      });
    }

    // 牌河：固定 3 排等宽槽位，按行优先从靠中央一排开始占位；
    // 已摆好的牌不随新牌变化，被认领的牌由后面的牌依次补位
    const discards = snapshot.discardsByPlayer[playerId] ?? [];
    const riverY = flatFaceUpY(riverLayout.scale);
    discards.forEach((tile, i) => {
      const slot = Math.min(i, riverCapacity - 1);
      const row = Math.floor(slot / riverLayout.cols);
      const col = slot % riverLayout.cols;
      const localX = (col - (riverLayout.cols - 1) / 2) * riverLayout.stepX;
      const localZ = riverLayout.startZ + row * riverLayout.stepZ;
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
          riverLayout.scale,
          -Math.PI / 2,
        ),
      );
    });

    // 副露区：紧挨未公开手牌右侧平放正面朝上（暗杠未公开方仍以牌背朝上），底部与手牌底部对齐
    if (meldGroups.length > 0) {
      const y = flatFaceUpY(MELD_SCALE);
      const localZ = isViewer ? meldRowZViewer() : MELD_ROW_Z_OTHER;
      let cursor = rowLeft + handBlockWidth + handMeldGap;
      for (const group of meldGroups) {
        const width = groupWidth(group.length);
        const firstCenterX = cursor + meldTileWidth / 2;
        group.forEach((spec, tileIndex) => {
          const localX = firstCenterX + tileIndex * MELD_SPACING;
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
              localZ,
              MELD_SCALE,
              spec.faceUp ? -Math.PI / 2 : Math.PI / 2,
            ),
          );
        });
        cursor += width + MELD_GROUP_GAP;
      }
    }
  }

  // 牌墙：终局亮牌时把剩余牌按每排 9 张铺到桌心，放不下的部分不在桌面显示；对局中显示装饰牌墙
  const remainingWall = snapshot.remainingWall;
  if (remainingWall) {
    const revealScale = REVEAL_BASE_TILE_SCALE * (revealSizePercent / 100);
    const tileW = TILE.w * revealScale;
    const tileH = TILE.h * revealScale;
    const stepX = tileW + REVEAL_COL_GAP;
    const stepZ = tileH + REVEAL_ROW_GAP;
    const maxRows = Math.max(
      1,
      Math.floor((REVEAL_AREA_HALF * 2 + REVEAL_ROW_GAP + 1e-9) / (tileH + REVEAL_ROW_GAP)),
    );
    const maxCount = REVEAL_COLS * maxRows;
    // 保持牌墙原始数组顺序：state.wall 队首即下一张摸牌（普通摸牌 shift 取队首），
    // 因此按行从左到右、从上到下铺开就是即将发生的摸牌顺序，不能按花色排序。
    const tiles = remainingWall.slice(0, maxCount);
    const n = tiles.length;
    if (n > 0) {
      const rowsUsed = Math.ceil(n / REVEAL_COLS);
      const revealY = flatFaceUpY(revealScale);
      tiles.forEach((tile, index) => {
        const row = Math.floor(index / REVEAL_COLS);
        const col = index % REVEAL_COLS;
        const localX = (col - (REVEAL_COLS - 1) / 2) * stepX;
        const localZ = (row - (rowsUsed - 1) / 2) * stepZ;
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
            revealScale,
            -Math.PI / 2,
          ),
        );
      });
    }
  } else {
    // 对局中牌墙：围合牌桌的连续方形牌墙，骰子决定的缺口之后依次码放剩余牌；
    // 每次摸牌都从缺口一侧收进（t 从 gapTiles 开始），剩下的牌保持原有位置不动
    const remaining = THREE.MathUtils.clamp(Math.round(view.wallCount), 0, WALL_CAPACITY);
    if (remaining > 0) {
      const roll = rollWallDice(snapshot);
      const gapTiles = WALL_CAPACITY - remaining;
      const wallBaseY = (TILE.d / 2) * WALL_SCALE + 0.008;
      const wallLayerStep = TILE.d * WALL_SCALE + 0.002;
      for (let t = gapTiles; t < WALL_CAPACITY; t += 1) {
        const stack = Math.floor(t / WALL_LAYERS);
        // 每一墩先被摸走顶层的牌、再摸走底层的牌：t 偶数剩顶层，t 奇数剩底层
        const isTop = t % WALL_LAYERS === 0;
        const layer = isTop ? 1 : 0;
        const ring =
          (((roll.breakStack + roll.direction * stack) % WALL_STACKS) + WALL_STACKS) % WALL_STACKS;
        const side = Math.floor(ring / WALL_STACKS_PER_SIDE);
        const index = ring % WALL_STACKS_PER_SIDE;
        const yaw = side * (Math.PI / 2);
        const localX = -WALL_SIDE_HALF + WALL_STACK_STEP * (index + 0.5);
        const y = wallBaseY + layer * wallLayerStep;
        placements.push(
          placement(
            `wall:${ring}:${isTop ? 't' : 'b'}`,
            TileSpecialFace.Back,
            false,
            TileZone.Wall,
            'wall',
            yaw,
            localX,
            y,
            WALL_RING_Z,
            WALL_SCALE,
            Math.PI / 2,
          ),
        );
      }
    }
  }

  return placements;
}

/** 其他玩家手牌行正中间上方的坐标（用于对手听牌小标识的屏幕定位） */
export function seatSideTagAnchor(snapshot: GameSnapshot, playerId: string): THREE.Vector3 {
  const yaw = playerYaw(snapshot, playerId);
  const count = snapshot.view.otherHandCounts[playerId] ?? 0;
  const otherTileWidth = TILE.w * OTHER_HAND_SCALE;
  const otherSpacing = otherTileWidth + OTHER_HAND_GAP;
  const handBlockWidth = count > 0 ? otherTileWidth + (count - 1) * otherSpacing : 0;
  // 手牌与副露排成同一行且整体居中，手牌块中心需扣除右侧副露占用的宽度
  const meldList = snapshot.view.melds[playerId] ?? [];
  const meldTileWidth = TILE.w * MELD_SCALE;
  const groupWidth = (size: number): number =>
    size > 0 ? meldTileWidth + (size - 1) * MELD_SPACING : 0;
  let meldBlockWidth = 0;
  let meldGroupCount = 0;
  for (const meld of meldList) {
    const size = 'tiles' in meld ? meld.tiles.length : meld.tileCount;
    if (size <= 0) continue;
    meldBlockWidth += groupWidth(size);
    meldGroupCount += 1;
  }
  if (meldGroupCount > 1) meldBlockWidth += (meldGroupCount - 1) * MELD_GROUP_GAP;
  const handMeldGap = handBlockWidth > 0 && meldGroupCount > 0 ? HAND_MELD_GAP : 0;
  const rowLeft = -(handBlockWidth + handMeldGap + meldBlockWidth) / 2;
  const handCenterX = rowLeft + handBlockWidth / 2;
  const [wx, wz] = localToWorld(yaw, handCenterX, OTHER_HAND_Z);
  return new THREE.Vector3(wx, 0.32, wz);
}

export function seatHandOrigin(snapshot: GameSnapshot, playerId: string): THREE.Vector3 {
  const yaw = playerYaw(snapshot, playerId);
  const [x, z] = localToWorld(yaw, 0, HAND_Z - 0.2);
  return new THREE.Vector3(x, 0.36, z);
}

/** 自己手牌行中心的 3D 坐标（用于 HUD 与手牌水平齐平对齐）。 */
export function viewerHandCenter(): THREE.Vector3 {
  return new THREE.Vector3(0, handCenterY(), HAND_Z);
}

/** 自己手牌这一侧的牌桌右外边缘 3D 坐标（含木框与倒角，用于把听牌控件放在桌子外边缘）。 */
export function viewerTableRightEdge(): THREE.Vector3 {
  return new THREE.Vector3(TABLE.half + 0.16, 0.02, HAND_Z);
}

export function wallDrawOrigin(snapshot?: GameSnapshot): THREE.Vector3 {
  if (!snapshot) return new THREE.Vector3(0, 0.55, 1.25);
  const roll = rollWallDice(snapshot);
  const remaining = THREE.MathUtils.clamp(Math.round(snapshot.view.wallCount), 0, WALL_CAPACITY);
  const gapTiles = WALL_CAPACITY - remaining;
  // 刚摸走的那张牌位于缺口前沿（gapTiles - 1），摸牌动画从该墩位置飞出
  const stack = THREE.MathUtils.clamp(
    Math.floor(Math.max(0, gapTiles - 1) / WALL_LAYERS),
    0,
    WALL_STACKS - 1,
  );
  const ring = (((roll.breakStack + roll.direction * stack) % WALL_STACKS) + WALL_STACKS) % WALL_STACKS;
  const side = Math.floor(ring / WALL_STACKS_PER_SIDE);
  const index = ring % WALL_STACKS_PER_SIDE;
  const yaw = side * (Math.PI / 2);
  const localX = -WALL_SIDE_HALF + WALL_STACK_STEP * (index + 0.5);
  const [wx, wz] = localToWorld(yaw, localX, WALL_RING_Z);
  return new THREE.Vector3(wx, 0.5, wz);
}

/** 镜头取景用的可玩区域边界点：框住四家手牌与自家花牌区（固定按最多 8 张预留），让桌子近端/远端边留在视口外 */
export function playAreaFramePoints(): THREE.Vector3[] {
  const maxHandTiles = 14;
  const handHalfWidth = (TILE.w * HAND_SCALE + (maxHandTiles - 1) * HAND_SPACING + HAND_EXTRA_GAP) / 2;
  const tilt = viewerHandTilt;
  const sinTilt = Math.sin(tilt);
  const cosTilt = Math.cos(tilt);
  const centerY = handCenterY(tilt);
  const halfH = (TILE.h / 2) * HAND_SCALE;
  const halfD = (TILE.d / 2) * HAND_SCALE;
  // 自己手牌矩形绕 X 轴倾斜后的 4 个截面角点，在 y-z 平面上的投影（含最外张与摸牌间隔的最大宽度）
  const points: THREE.Vector3[] = [];
  for (const localY of [-halfH, halfH]) {
    for (const localZ of [-halfD, halfD]) {
      const worldY = centerY + localY * sinTilt + localZ * cosTilt;
      const worldZ = HAND_Z - localY * cosTilt + localZ * sinTilt;
      points.push(new THREE.Vector3(-handHalfWidth, worldY, worldZ));
      points.push(new THREE.Vector3(handHalfWidth, worldY, worldZ));
    }
  }
  // 自家花牌区固定按最多 8 张（2 列并排 × 4 层向上堆叠）预留取景，镜头不随花牌逐张/逐层增加而变化；
  // 右侧同步加入镜像点保持取景左右对称，避免镜头横向偏移导致一侧桌角被裁切
  const flowerLeftX = -(handHalfWidth + OWN_FLOWER_HAND_GAP + 2 * FLOWER_HALF_W + FLOWER_STEP);
  const flowerZMin = TABLE.feltSize / 2 - 2 * FLOWER_HALF_H - FLOWER_INSET;
  const flowerZMax = TABLE.feltSize / 2 - FLOWER_INSET;
  const flowerTopY = flatFaceUpY(FLOWER_SCALE) + (OWN_FLOWER_MAX_LAYERS - 1) * FLOWER_LAYER_STEP + FLOWER_HALF_D;
  for (const y of [0, flowerTopY]) {
    for (const z of [flowerZMin, flowerZMax]) {
      points.push(new THREE.Vector3(flowerLeftX, y, z));
      points.push(new THREE.Vector3(-flowerLeftX, y, z));
    }
  }

  // 其他家手牌按最多 14 个槽位（13 张 + 1 个摸牌预留位）取景
  const otherHalfWidth = ((14 - 1) * (TILE.w * OTHER_HAND_SCALE + OTHER_HAND_GAP) + TILE.w * OTHER_HAND_SCALE) / 2;
  const otherCenter = HAND_Z - 0.06;
  const otherHalfDepth = (TILE.h / 2) * OTHER_HAND_SCALE;
  const otherOuter = otherCenter + otherHalfDepth;
  const otherInner = otherCenter - otherHalfDepth;
  const otherTopY = TILE.d * OTHER_HAND_SCALE + 0.008;
  const otherLowY = 0.02;
  // 对家手牌
  points.push(
    new THREE.Vector3(-otherHalfWidth, otherTopY, -otherOuter),
    new THREE.Vector3(otherHalfWidth, otherTopY, -otherOuter),
    new THREE.Vector3(-otherHalfWidth, otherLowY, -otherInner),
    new THREE.Vector3(otherHalfWidth, otherLowY, -otherInner),
  );
  // 上家 / 下家手牌
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      points.push(
        new THREE.Vector3(sx * otherOuter, otherTopY, sz * otherHalfWidth),
        new THREE.Vector3(sx * otherInner, otherLowY, sz * otherHalfWidth),
      );
    }
  }
  return points;
}

export { flattenY };
