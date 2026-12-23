import * as THREE from 'three';
import { ALL_FACE_KEYS, FLOWER_KEYS, isFlowerFace } from '../rules/faces';
import { FlowerFace, HonorFace, TileSpecialFace, TileSuit } from '../net/enums';
import {
  BAMBOO_REF_H,
  BAMBOO_REF_W,
  BAMBOO_STROKE,
  EIGHT_LINK_A,
  EIGHT_LINK_B,
  ROOSTER_PARTS,
  STICK_EIGHT,
  STICK_EIGHT_W,
  STICK_LARGE,
  STICK_LARGE_W,
  STICK_SMALL,
  STICK_SMALL_W,
} from './bambooPaths';
import { HONOR_GLYPHS, WAN_GLYPH, WAN_NUMERALS, WHITE_DRAGON_PARTS } from './glyphPaths';
import { ONE_PETAL_PATH, ONE_QUADRANT_PATHS } from './dotsPaths';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

const SERIF_FONT = '"Songti SC", "STSong", "Noto Serif CJK SC", "Source Han Serif SC", "SimSun", serif';
const SANS_FONT = '"PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif';

function setFont(ctx: CanvasRenderingContext2D, size: number, weight: number | string = 700, family = SERIF_FONT): void {
  ctx.font = `${weight} ${size}px ${family}`;
}

function drawCenteredText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  color: string,
  family = SERIF_FONT,
  weight: number | string = 800,
): void {
  setFont(ctx, size, weight, family);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(70,45,25,0.16)';
  ctx.fillText(text, x + 3, y + 5);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

const GLYPH_INK = '#221815';
const WAN_NUMERAL_COLOR = '#2926a5';
const WAN_GLYPH_COLOR = '#d11228';

const WAN_GLYPH_2D = new Path2D(WAN_GLYPH);
const WAN_NUMERALS_2D = new Map<number, Path2D>(
  Object.entries(WAN_NUMERALS).map(([num, d]) => [Number(num), new Path2D(d)]),
);
const HONOR_GLYPH_PATHS = new Map<string, { color: string; path: Path2D }>(
  Object.entries(HONOR_GLYPHS).map(([key, part]) => [key, { color: part.color, path: new Path2D(part.d) }]),
);
const WHITE_DRAGON_2D = WHITE_DRAGON_PARTS.map((part) => ({ color: part.color, path: new Path2D(part.d) }));

function withSuitFrame(ctx: CanvasRenderingContext2D, w: number, h: number, draw: () => void): void {
  const scale = w / BAMBOO_REF_W;
  ctx.save();
  ctx.translate((w - BAMBOO_REF_W * scale) / 2, (h - BAMBOO_REF_H * scale) / 2);
  ctx.scale(scale, scale);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  draw();
  ctx.restore();
}

function drawGlyphPart(ctx: CanvasRenderingContext2D, path: Path2D, color: string): void {
  ctx.fillStyle = color;
  ctx.fill(path);
  ctx.strokeStyle = GLYPH_INK;
  ctx.lineWidth = BAMBOO_STROKE;
  ctx.stroke(path);
}

function drawTileBase(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#fffdf4');
  bg.addColorStop(0.55, '#fff7e6');
  bg.addColorStop(1, '#f1e2c6');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // 顶部柔光
  const sheen = ctx.createLinearGradient(0, 0, 0, h * 0.55);
  sheen.addColorStop(0, 'rgba(255,255,255,0.75)');
  sheen.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, w, h * 0.55);

  // 细边框
  roundRectPath(ctx, 13, 13, w - 26, h - 26, 28);
  ctx.lineWidth = 5;
  ctx.strokeStyle = 'rgba(132, 98, 62, 0.34)';
  ctx.stroke();
  roundRectPath(ctx, 22, 22, w - 44, h - 44, 22);
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = 'rgba(132, 98, 62, 0.2)';
  ctx.stroke();

  // 边缘细微倒角阴影
  const edge = ctx.createLinearGradient(0, h - 34, 0, h);
  edge.addColorStop(0, 'rgba(120,85,50,0)');
  edge.addColorStop(1, 'rgba(120,85,50,0.16)');
  ctx.fillStyle = edge;
  ctx.fillRect(0, h - 34, w, 34);
}

function drawWan(ctx: CanvasRenderingContext2D, num: number, w: number, h: number): void {
  withSuitFrame(ctx, w, h, () => {
    const numeral = WAN_NUMERALS_2D.get(num);
    if (numeral) drawGlyphPart(ctx, numeral, WAN_NUMERAL_COLOR);
    drawGlyphPart(ctx, WAN_GLYPH_2D, WAN_GLYPH_COLOR);
  });
}

const DOT_GREEN = '#21983a';
const DOT_RED = '#d11228';
const DOT_BLUE = '#1f489b';
const DOT_INK = '#221815';
const DOT_ONE_BLUE = '#1a449a';
const DOT_ONE_GREEN = '#179e4b';
const DOT_ONE_RED = '#e51e28';

/** 单个饼子由外环、中环、圆心三层同心圆组成，比例为外半径的固定占比 */
const DOT_R0 = 0.134;
const DOT_R1 = 0.311;
const DOT_R2 = 0.484;
const DOT_R3 = 0.672;

const DOT_CX = BAMBOO_REF_W / 2;
const DOT_CY = BAMBOO_REF_H / 2;

interface DotSpec {
  x: number;
  y: number;
  r: number;
  color: string;
}

function dot(x: number, y: number, r: number, color: string): DotSpec {
  return { x, y, r, color };
}

/**
 * 饼子牌面布局（坐标单位为牌面英寸）。
 * 2 条状竖排（上蓝下绿）；3 斜排（蓝红绿）；4 四角（绿蓝蓝绿）；
 * 5 四角 + 中红；6 上 2 绿 + 下 4 红；7 上 3 斜排绿 + 下 4 红；
 * 8 2×4 全蓝；9 3×3（上蓝、中红、下绿）。
 */
const DOT_LAYOUTS: Record<number, DotSpec[]> = {
  2: [dot(DOT_CX, 0.476, 0.232, DOT_BLUE), dot(DOT_CX, 1.079, 0.232, DOT_GREEN)],
  3: [
    dot(0.401, 0.443, 0.175, DOT_BLUE),
    dot(DOT_CX, DOT_CY, 0.175, DOT_RED),
    dot(0.78, 1.112, 0.175, DOT_GREEN),
  ],
  4: [
    dot(0.402, 0.445, 0.149, DOT_GREEN),
    dot(0.779, 0.445, 0.149, DOT_BLUE),
    dot(0.402, 1.11, 0.149, DOT_BLUE),
    dot(0.779, 1.11, 0.149, DOT_GREEN),
  ],
  5: [
    dot(0.402, 0.445, 0.149, DOT_GREEN),
    dot(0.779, 0.445, 0.149, DOT_BLUE),
    dot(DOT_CX, DOT_CY, 0.149, DOT_RED),
    dot(0.402, 1.11, 0.149, DOT_BLUE),
    dot(0.779, 1.11, 0.149, DOT_GREEN),
  ],
  6: [
    dot(0.439, 0.365, 0.149, DOT_GREEN),
    dot(0.742, 0.365, 0.149, DOT_GREEN),
    dot(0.439, 0.913, 0.149, DOT_RED),
    dot(0.742, 0.913, 0.149, DOT_RED),
    dot(0.439, 1.19, 0.149, DOT_RED),
    dot(0.742, 1.19, 0.149, DOT_RED),
  ],
  7: [
    dot(0.326, 0.368, 0.166, DOT_GREEN),
    dot(0.588, 0.481, 0.166, DOT_GREEN),
    dot(0.856, 0.576, 0.166, DOT_GREEN),
    dot(0.435, 0.912, 0.147, DOT_RED),
    dot(0.736, 0.912, 0.147, DOT_RED),
    dot(0.435, 1.187, 0.147, DOT_RED),
    dot(0.736, 1.187, 0.147, DOT_RED),
  ],
  8: [0.378, 0.644, 0.911, 1.177].flatMap((y) => [
    dot(0.435, y, 0.147, DOT_BLUE),
    dot(0.746, y, 0.147, DOT_BLUE),
  ]),
  9: [0.373, DOT_CY, 1.182].flatMap((y, row) => {
    const color = row === 0 ? DOT_BLUE : row === 1 ? DOT_RED : DOT_GREEN;
    return [0.333, 0.591, 0.848].map((x) => dot(x, y, 0.147, color));
  }),
};

const ONE_PETAL_PATH_2D = new Path2D(ONE_PETAL_PATH);
const ONE_QUADRANT_PATHS_2D = ONE_QUADRANT_PATHS.map((d) => new Path2D(d));

function drawRing(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rInner: number,
  rOuter: number,
  color: string,
): void {
  ctx.beginPath();
  ctx.arc(x, y, rOuter, 0, Math.PI * 2, false);
  ctx.arc(x, y, rInner, 0, Math.PI * 2, true);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.stroke();
}

function drawPipDot(ctx: CanvasRenderingContext2D, spec: DotSpec): void {
  const { x, y, r, color } = spec;
  drawRing(ctx, x, y, r * DOT_R3, r, color);
  drawRing(ctx, x, y, r * DOT_R1, r * DOT_R2, color);
  ctx.beginPath();
  ctx.arc(x, y, r * DOT_R0, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.stroke();
}

/** 一筒：蓝色外环 + 16 片绿色花瓣环 + 红色十字圆心 */
function drawOnePip(ctx: CanvasRenderingContext2D): void {
  const cx = DOT_CX;
  const cy = DOT_CY;
  ctx.lineWidth = BAMBOO_STROKE;
  ctx.strokeStyle = DOT_INK;

  drawRing(ctx, cx, cy, 0.3635, 0.4005, DOT_ONE_BLUE);

  ctx.strokeStyle = DOT_ONE_GREEN;
  ctx.lineWidth = 0.0292;
  ctx.save();
  ctx.translate(cx, cy);
  for (let i = 0; i < 16; i++) {
    ctx.save();
    ctx.rotate((-Math.PI / 8) * i);
    ctx.stroke(ONE_PETAL_PATH_2D);
    ctx.restore();
  }
  ctx.beginPath();
  ctx.arc(0, 0, 0.1955, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  ctx.lineWidth = BAMBOO_STROKE;
  ctx.strokeStyle = DOT_INK;
  ctx.fillStyle = DOT_ONE_RED;
  ctx.save();
  ctx.translate(cx, cy);
  for (const path of ONE_QUADRANT_PATHS_2D) {
    ctx.fill(path);
    ctx.stroke(path);
  }
  ctx.restore();
  drawRing(ctx, cx, cy, 0.1465, 0.1695, DOT_ONE_RED);
}

function drawPips(ctx: CanvasRenderingContext2D, num: number, w: number, h: number): void {
  const scale = w / BAMBOO_REF_W;
  ctx.save();
  ctx.translate((w - BAMBOO_REF_W * scale) / 2, (h - BAMBOO_REF_H * scale) / 2);
  ctx.scale(scale, scale);
  ctx.lineWidth = BAMBOO_STROKE;
  ctx.strokeStyle = DOT_INK;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (num === 1) {
    drawOnePip(ctx);
    ctx.restore();
    return;
  }
  for (const spec of DOT_LAYOUTS[num] ?? []) drawPipDot(ctx, spec);
  ctx.restore();
}

const BAMBOO_GREEN = '#21983a';
const BAMBOO_RED = '#d11228';
const BAMBOO_BLUE = '#1f489b';
const BAMBOO_INK = '#221815';

enum StickTemplate {
  Large = 'large',
  Small = 'small',
  Eight = 'eight',
}

interface BambooStickSpec {
  x: number;
  y: number;
  color: string;
  kind: StickTemplate;
}

const STICK_PATHS: Record<StickTemplate, Path2D> = {
  [StickTemplate.Large]: new Path2D(STICK_LARGE),
  [StickTemplate.Small]: new Path2D(STICK_SMALL),
  [StickTemplate.Eight]: new Path2D(STICK_EIGHT),
};
const EIGHT_LINK_PATHS = [new Path2D(EIGHT_LINK_A), new Path2D(EIGHT_LINK_B)];
const ROOSTER_PATHS = ROOSTER_PARTS.map((part) => ({ color: part.color, path: new Path2D(part.d) }));

function stick(x: number, y: number, color = BAMBOO_GREEN, kind: StickTemplate = StickTemplate.Large): BambooStickSpec {
  return { x, y, color, kind };
}

const BAMBOO_CX = BAMBOO_REF_W / 2;
const BAMBOO_CY = BAMBOO_REF_H / 2;

/** 以牌面中线为基准排列大竹节 */
function largeColumn(offset: number): number {
  return BAMBOO_CX + offset - STICK_LARGE_W / 2;
}

/** 七条 / 九条共用的 3×3 小竹节网格 */
const SMALL_COLS = [-0.267, 0, 0.267].map((offset) => BAMBOO_CX + offset - STICK_SMALL_W / 2);
const SMALL_ROWS = [0.167, 0.583, 0.999];

/**
 * 条子牌面布局（坐标单位为牌面英寸）。
 * 1 条：幺鸡；2 条：上下双节；3 条：上 1 下 2；4 条：2×2；
 * 5 条：四角 + 中间红节；6 条：2×3；7 条：上 1 红 + 两行各 3（中列蓝）；
 * 8 条：上下各一组 W/M 连竹；9 条：3×3（中列红）。
 */
const BAMBOO_LAYOUTS: Record<number, BambooStickSpec[]> = {
  2: [stick(largeColumn(0), 0.163), stick(largeColumn(0), 0.802)],
  3: [
    stick(largeColumn(0), 0.156),
    stick(largeColumn(-0.2775), 0.809),
    stick(largeColumn(0.2775), 0.809),
  ],
  4: [
    stick(largeColumn(-0.1975), 0.161),
    stick(largeColumn(0.1975), 0.161),
    stick(largeColumn(-0.1975), 0.804),
    stick(largeColumn(0.1975), 0.804),
  ],
  5: [
    stick(largeColumn(-0.275), BAMBOO_CY - 0.3215 - 0.2945),
    stick(largeColumn(0.275), BAMBOO_CY - 0.3215 - 0.2945),
    stick(largeColumn(0), BAMBOO_CY - 0.2945, BAMBOO_RED),
    stick(largeColumn(-0.275), BAMBOO_CY + 0.3215 - 0.2945),
    stick(largeColumn(0.275), BAMBOO_CY + 0.3215 - 0.2945),
  ],
  6: [
    stick(largeColumn(-0.272), 0.16),
    stick(largeColumn(0), 0.16),
    stick(largeColumn(0.272), 0.16),
    stick(largeColumn(-0.272), 0.805),
    stick(largeColumn(0), 0.805),
    stick(largeColumn(0.272), 0.805),
  ],
  7: [
    stick(SMALL_COLS[1], SMALL_ROWS[0], BAMBOO_RED, StickTemplate.Small),
    ...SMALL_ROWS.slice(1).flatMap((y) => [
      stick(SMALL_COLS[0], y, BAMBOO_GREEN, StickTemplate.Small),
      stick(SMALL_COLS[1], y, BAMBOO_BLUE, StickTemplate.Small),
      stick(SMALL_COLS[2], y, BAMBOO_GREEN, StickTemplate.Small),
    ]),
  ],
  8: [],
  9: SMALL_ROWS.flatMap((y) => [
    stick(SMALL_COLS[0], y, BAMBOO_GREEN, StickTemplate.Small),
    stick(SMALL_COLS[1], y, BAMBOO_RED, StickTemplate.Small),
    stick(SMALL_COLS[2], y, BAMBOO_GREEN, StickTemplate.Small),
  ]),
};

function fillAndStroke(ctx: CanvasRenderingContext2D, path: Path2D, color: string): void {
  ctx.fillStyle = color;
  ctx.fill(path);
  ctx.stroke(path);
}

function drawBambooStick(ctx: CanvasRenderingContext2D, spec: BambooStickSpec): void {
  ctx.save();
  ctx.translate(spec.x, spec.y);
  fillAndStroke(ctx, STICK_PATHS[spec.kind], spec.color);
  ctx.restore();
}

function drawBamboo(ctx: CanvasRenderingContext2D, num: number, w: number, h: number): void {
  const scale = w / BAMBOO_REF_W;
  ctx.save();
  ctx.translate((w - BAMBOO_REF_W * scale) / 2, (h - BAMBOO_REF_H * scale) / 2);
  ctx.scale(scale, scale);
  ctx.lineWidth = BAMBOO_STROKE;
  ctx.strokeStyle = BAMBOO_INK;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (num === 1) {
    // 幺鸡：红色冠羽 + 蓝色主体与细节
    for (const part of ROOSTER_PATHS) fillAndStroke(ctx, part.path, part.color);
    ctx.restore();
    return;
  }

  if (num === 8) {
    // 上下两组连竹：下半部分为上半部分关于牌面水平中线的镜像
    for (const path of EIGHT_LINK_PATHS) fillAndStroke(ctx, path, BAMBOO_GREEN);
    ctx.save();
    ctx.translate(0, BAMBOO_REF_H);
    ctx.scale(1, -1);
    for (const path of EIGHT_LINK_PATHS) fillAndStroke(ctx, path, BAMBOO_GREEN);
    ctx.restore();
    const side = 0.277;
    const left = BAMBOO_CX - side - STICK_EIGHT_W / 2;
    const right = BAMBOO_CX + side - STICK_EIGHT_W / 2;
    for (const y of [0.163, 0.806]) {
      drawBambooStick(ctx, stick(left, y, BAMBOO_GREEN, StickTemplate.Eight));
      drawBambooStick(ctx, stick(right, y, BAMBOO_GREEN, StickTemplate.Eight));
    }
    ctx.restore();
    return;
  }

  for (const spec of BAMBOO_LAYOUTS[num] ?? []) drawBambooStick(ctx, spec);
  ctx.restore();
}

function drawHonor(ctx: CanvasRenderingContext2D, face: string, w: number, h: number): void {
  withSuitFrame(ctx, w, h, () => {
    if (face === HonorFace.White) {
      for (const part of WHITE_DRAGON_2D) drawGlyphPart(ctx, part.path, part.color);
      return;
    }
    const part = HONOR_GLYPH_PATHS.get(face);
    if (part) drawGlyphPart(ctx, part.path, part.color);
  });
}

const FLOWER_INFO: Record<string, { glyph: string; color: string; index: number }> = {
  [FlowerFace.Spring]: { glyph: '春', color: '#b85a6c', index: 1 },
  [FlowerFace.Summer]: { glyph: '夏', color: '#2f8f6b', index: 2 },
  [FlowerFace.Autumn]: { glyph: '秋', color: '#b5792f', index: 3 },
  [FlowerFace.Winter]: { glyph: '冬', color: '#346b95', index: 4 },
  [FlowerFace.Plum]: { glyph: '梅', color: '#b84658', index: 5 },
  [FlowerFace.Orchid]: { glyph: '蘭', color: '#4c7f6f', index: 6 },
  [FlowerFace.Chrysanthemum]: { glyph: '菊', color: '#b78a2f', index: 7 },
  [FlowerFace.Bamboo]: { glyph: '竹', color: '#2f8f6b', index: 8 },
};

function drawFlower(ctx: CanvasRenderingContext2D, face: string, w: number, h: number): void {
  const info = FLOWER_INFO[face];
  if (!info) return;
  // 花牌角标
  ctx.save();
  ctx.fillStyle = info.color;
  ctx.beginPath();
  ctx.arc(56, 56, 26, 0, Math.PI * 2);
  ctx.fill();
  drawCenteredText(ctx, String(info.index), 56, 57, 30, '#fff8ea', SANS_FONT, 800);
  ctx.restore();
  drawCenteredText(ctx, info.glyph, w / 2, h * 0.55, 168, info.color, SERIF_FONT, 900);
  // 装饰小花
  ctx.save();
  ctx.translate(w - 62, 62);
  ctx.fillStyle = 'rgba(184, 90, 108, 0.45)';
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    ctx.beginPath();
    ctx.ellipse(Math.cos(a) * 15, Math.sin(a) * 15, 10, 6, a, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(212, 154, 58, 0.9)';
  ctx.beginPath();
  ctx.arc(0, 0, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawBack(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, '#3c9182');
  grad.addColorStop(0.5, '#2f7d70');
  grad.addColorStop(1, '#226458');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // 柔光
  const glow = ctx.createRadialGradient(w * 0.35, h * 0.28, 10, w * 0.5, h * 0.5, w * 0.75);
  glow.addColorStop(0, 'rgba(255,255,255,0.2)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  // 金色边框
  roundRectPath(ctx, 16, 16, w - 32, h - 32, 28);
  ctx.lineWidth = 7;
  ctx.strokeStyle = '#e5c98d';
  ctx.stroke();
  roundRectPath(ctx, 29, 29, w - 58, h - 58, 20);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(229,201,141,0.6)';
  ctx.stroke();

  // 中央纹样
  const cx = w / 2;
  const cy = h / 2;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = 'rgba(229,201,141,0.75)';
  ctx.lineWidth = 4;
  for (let i = 0; i < 2; i++) {
    const R = i === 0 ? 58 : 84;
    ctx.beginPath();
    for (let j = 0; j < 8; j++) {
      const a = (j / 8) * Math.PI * 2 + Math.PI / 8;
      const px = Math.cos(a) * R;
      const py = Math.sin(a) * R;
      if (j === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
  }
  ctx.rotate(Math.PI / 4);
  roundRectPath(ctx, -34, -34, 68, 68, 12);
  ctx.fillStyle = 'rgba(229,201,141,0.16)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(229,201,141,0.85)';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();

  // 四角小点
  ctx.fillStyle = 'rgba(229,201,141,0.6)';
  for (const [x, y] of [
    [44, 44],
    [w - 44, 44],
    [44, h - 44],
    [w - 44, h - 44],
  ]) {
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
  }
}

const HONOR_FACE_SET = new Set<string>(Object.values(HonorFace));

function drawFaceCell(ctx: CanvasRenderingContext2D, face: string, w: number, h: number): void {
  drawTileBase(ctx, w, h);
  if (face === TileSpecialFace.Back) {
    drawBack(ctx, w, h);
    return;
  }
  if (isFlowerFace(face)) {
    drawFlower(ctx, face, w, h);
    return;
  }
  if (HONOR_FACE_SET.has(face)) {
    drawHonor(ctx, face, w, h);
    return;
  }
  const suit = face.slice(-1);
  const num = Number(face.slice(0, -1));
  if (suit === TileSuit.Characters) drawWan(ctx, num, w, h);
  else if (suit === TileSuit.Dots) drawPips(ctx, num, w, h);
  else if (suit === TileSuit.Bamboo) drawBamboo(ctx, num, w, h);
}

export interface TileAtlas {
  texture: THREE.CanvasTexture;
  indexByFace: Map<string, number>;
  cols: number;
  rows: number;
  /** 每个牌面的 dataURL 缩略图，用于 DOM 提示卡与调试页面 */
  thumbnails: Map<string, string>;
}

export function createTileAtlas(): TileAtlas {
  const size = 2048;
  const cols = 8;
  const rows = 6;
  const cellW = size / cols;
  const cellH = size / rows;
  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d')!;

  const indexByFace = new Map<string, number>();
  ALL_FACE_KEYS.forEach((face, index) => {
    indexByFace.set(face, index);
    const col = index % cols;
    const row = Math.floor(index / cols);
    ctx.save();
    ctx.translate(col * cellW, row * cellH);
    // 轻微裁切，避免相邻格子渗色
    ctx.beginPath();
    ctx.rect(0, 0, cellW, cellH);
    ctx.clip();
    drawFaceCell(ctx, face, cellW, cellH);
    ctx.restore();
  });

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;

  // 生成缩略图：与 3D 牌面共享同一张图集，保证 UI 与 3D 画面完全一致
  const thumbW = 192;
  const thumbH = 256;
  const thumbCanvas = makeCanvas(thumbW, thumbH);
  const thumbCtx = thumbCanvas.getContext('2d')!;
  const thumbnails = new Map<string, string>();
  ALL_FACE_KEYS.forEach((face, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    thumbCtx.clearRect(0, 0, thumbW, thumbH);
    thumbCtx.drawImage(canvas, col * cellW, row * cellH, cellW, cellH, 0, 0, thumbW, thumbH);
    thumbnails.set(face, thumbCanvas.toDataURL('image/png'));
  });

  return { texture, indexByFace, cols, rows, thumbnails };
}

export function createWoodTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 512;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d')!;
  const rnd = mulberry32(11);

  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#d09a66');
  bg.addColorStop(0.5, '#c48b58');
  bg.addColorStop(1, '#b87f4e');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  for (let i = 0; i < 260; i++) {
    const y = rnd() * h;
    const x = rnd() * w;
    const len = 40 + rnd() * 220;
    const dark = rnd() < 0.55;
    ctx.strokeStyle = dark
      ? `rgba(96, 58, 30, ${0.06 + rnd() * 0.12})`
      : `rgba(255, 224, 178, ${0.05 + rnd() * 0.1})`;
    ctx.lineWidth = 0.7 + rnd() * 2.2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.bezierCurveTo(x + len * 0.3, y - 4 - rnd() * 5, x + len * 0.7, y + 4 + rnd() * 5, x + len, y + (rnd() - 0.5) * 8);
    ctx.stroke();
  }
  // 木结
  for (let k = 0; k < 3; k++) {
    const cx = 70 + rnd() * (w - 140);
    const cy = 70 + rnd() * (h - 140);
    for (let r = 4; r < 26; r += 4) {
      ctx.strokeStyle = `rgba(84, 52, 26, ${0.16})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(cx, cy, r * 1.6, r * 0.72, rnd() * 0.3, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 8;
  return texture;
}

export function createFeltTexture(): THREE.CanvasTexture {
  const w = 1024;
  const h = 1024;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d')!;
  const rnd = mulberry32(23);

  const base = ctx.createRadialGradient(w * 0.5, h * 0.46, 60, w * 0.5, h * 0.5, w * 0.72);
  base.addColorStop(0, '#b7dccf');
  base.addColorStop(0.55, '#a9d3c2');
  base.addColorStop(1, '#90bfac');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);

  // 细织物纹理
  for (let i = 0; i < 13000; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const light = rnd() < 0.5;
    ctx.fillStyle = light ? 'rgba(255,255,255,0.1)' : 'rgba(40, 95, 78, 0.08)';
    ctx.fillRect(x, y, 1 + rnd() * 2, 1 + rnd() * 2);
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.045)';
  ctx.lineWidth = 1;
  for (let i = 0; i < w; i += 6) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, h);
    ctx.stroke();
  }
  for (let i = 0; i < h; i += 6) {
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(w, i);
    ctx.stroke();
  }

  // 边框
  roundRectPath(ctx, 10, 10, w - 20, h - 20, 34);
  ctx.lineWidth = 14;
  ctx.strokeStyle = 'rgba(82, 132, 112, 0.55)';
  ctx.stroke();
  roundRectPath(ctx, 28, 28, w - 56, h - 56, 26);
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(229, 201, 141, 0.72)';
  ctx.stroke();
  roundRectPath(ctx, 42, 42, w - 84, h - 84, 20);
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = 'rgba(47, 95, 82, 0.35)';
  ctx.stroke();

  // 四角纹饰
  ctx.save();
  ctx.strokeStyle = 'rgba(229, 201, 141, 0.45)';
  ctx.lineWidth = 3;
  const corners: Array<[number, number, number, number]> = [
    [68, 68, 1, 1],
    [w - 68, 68, -1, 1],
    [68, h - 68, 1, -1],
    [w - 68, h - 68, -1, -1],
  ];
  for (const [cx, cy, sx, sy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx + sx * 46, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + sy * 46);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + sx * 18, cy + sy * 18, 6, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(229, 201, 141, 0.55)';
    ctx.fill();
  }
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

export function createShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, size * 0.08, size / 2, size / 2, size * 0.5);
  g.addColorStop(0, 'rgba(74, 52, 34, 0.5)');
  g.addColorStop(0.45, 'rgba(74, 52, 34, 0.3)');
  g.addColorStop(1, 'rgba(74, 52, 34, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createGlowTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 352;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.shadowColor = 'rgba(255, 170, 60, 0.95)';
  ctx.shadowBlur = 26;
  roundRectPath(ctx, 24, 24, w - 48, h - 48, 34);
  ctx.lineWidth = 10;
  ctx.strokeStyle = 'rgba(255, 186, 96, 0.95)';
  ctx.stroke();
  roundRectPath(ctx, 24, 24, w - 48, h - 48, 34);
  ctx.fillStyle = 'rgba(255, 186, 96, 0.08)';
  ctx.fill();
  ctx.restore();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

export function createDropZoneTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 360;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  roundRectPath(ctx, 18, 18, w - 36, h - 36, 30);
  ctx.fillStyle = 'rgba(255, 198, 112, 0.08)';
  ctx.fill();
  ctx.setLineDash([16, 12]);
  ctx.lineWidth = 6;
  ctx.strokeStyle = 'rgba(255, 190, 96, 0.72)';
  ctx.stroke();
  ctx.setLineDash([]);
  // 中央箭头/文字
  setFont(ctx, 34, 700, SANS_FONT);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255, 228, 190, 0.72)';
  ctx.fillText('出 牌 区', w / 2, h / 2);
  ctx.restore();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createCenterTexture(roundWindLabel: string, wallCount: number): THREE.CanvasTexture {
  const size = 512;
  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  const cx = size / 2;
  const cy = size / 2;

  // 底盘
  const disc = ctx.createRadialGradient(cx - 40, cy - 50, 20, cx, cy, 240);
  disc.addColorStop(0, '#fffdf4');
  disc.addColorStop(0.72, '#f4e5cb');
  disc.addColorStop(1, '#d9bd96');
  ctx.fillStyle = disc;
  ctx.beginPath();
  ctx.arc(cx, cy, 236, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#3b7d70';
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.arc(cx, cy, 222, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(201, 154, 82, 0.9)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(cx, cy, 196, 0, Math.PI * 2);
  ctx.stroke();

  // 内圈装饰
  ctx.fillStyle = 'rgba(47, 95, 82, 0.86)';
  ctx.font = `600 30px ${SANS_FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('圈 风', cx, cy - 120);

  drawCenteredText(ctx, roundWindLabel, cx, cy + 4, 156, '#b84535', SERIF_FONT, 900);

  ctx.fillStyle = 'rgba(47, 95, 82, 0.82)';
  ctx.font = `600 28px ${SANS_FONT}`;
  ctx.fillText(`牌墙 · ${wallCount}`, cx, cy + 132);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

export function createPlaqueTexture(role: string, windLabel: string): THREE.CanvasTexture {
  const w = 512;
  const h = 148;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);
  roundRectPath(ctx, 8, 10, w - 16, h - 20, 48);
  ctx.fillStyle = 'rgba(255, 250, 240, 0.94)';
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = 'rgba(61, 118, 104, 0.75)';
  ctx.stroke();

  // 左侧风徽
  ctx.fillStyle = '#3b7d70';
  ctx.beginPath();
  ctx.arc(76, h / 2, 40, 0, Math.PI * 2);
  ctx.fill();
  drawCenteredText(ctx, windLabel, 76, h / 2 + 2, 44, '#fff8e8', SERIF_FONT, 800);

  setFont(ctx, 48, 700, SANS_FONT);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#3a2c22';
  const maxTextWidth = w - 138 - 18;
  let fontSize = 48;
  let label = role;
  while (fontSize > 24 && ctx.measureText(label).width > maxTextWidth) {
    fontSize -= 2;
    setFont(ctx, fontSize, 700, SANS_FONT);
  }
  if (ctx.measureText(label).width > maxTextWidth) {
    while (label.length > 1 && ctx.measureText(`${label}…`).width > maxTextWidth) {
      label = label.slice(0, -1);
    }
    label = `${label}…`;
  }
  ctx.fillText(label, 138, h / 2 + 2);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

export function buildEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();

  const domeGeo = new THREE.SphereGeometry(10, 24, 12);
  const colors: number[] = [];
  const pos = domeGeo.attributes.position;
  const top = new THREE.Color('#dff1ff');
  const horizon = new THREE.Color('#fff4e4');
  const ground = new THREE.Color('#b99d7b');
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) / 10;
    if (y > 0) c.copy(horizon).lerp(top, Math.pow(y, 0.6));
    else c.copy(horizon).lerp(ground, Math.pow(-y, 0.5));
    colors.push(c.r, c.g, c.b);
  }
  domeGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  envScene.add(
    new THREE.Mesh(
      domeGeo,
      new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide }),
    ),
  );

  const cards: Array<[number, number, number, number, number, number]> = [
    [-5, 6, 4, 5, 3, 0xfff4e2],
    [6, 4, -3, 3, 4, 0xdff1ff],
    [0, 8, -6, 7, 2, 0xffffff],
  ];
  for (const [x, y, z, w, h, color] of cards) {
    const card = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
    );
    card.position.set(x, y, z);
    card.lookAt(0, 0, 0);
    envScene.add(card);
  }

  const envRT = pmrem.fromScene(envScene, 0.04);
  pmrem.dispose();
  envScene.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      const mat = o.material as THREE.Material;
      mat.dispose();
    }
  });
  return envRT.texture;
}

export { FLOWER_KEYS };
