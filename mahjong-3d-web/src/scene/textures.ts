import * as THREE from 'three';
import { ALL_FACE_KEYS, FLOWER_KEYS, isFlowerFace } from '../rules/faces';
import { TABLE, WIND_CHARS } from '../config';
import { FeltTheme, FlowerFace, HonorFace, TileSpecialFace, TileSuit, Wind } from '../net/enums';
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
const KAI_FONT = '"Kaiti SC", "STKaiti", "KaiTi", "SimKai", "Kaiti TC", serif';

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

const GLYPH_INK = '#2a211b';
const WAN_NUMERAL_COLOR = '#2d4a80';
const WAN_GLYPH_COLOR = '#a93d32';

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

function faceSeed(face: string): number {
  let hash = 2166136261;
  for (let i = 0; i < face.length; i++) {
    hash ^= face.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** 温润玉质牌面底纹：微透暖玉、淡云纹、细玉脉与柔和边缘过渡 */
function drawTileBase(ctx: CanvasRenderingContext2D, face: string, w: number, h: number): void {
  const rnd = mulberry32(faceSeed(face) ^ 0x9e3779b9);
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#f3f4e8');
  bg.addColorStop(0.52, '#e8ebd9');
  bg.addColorStop(1, '#d8e0ca');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // 左上柔光
  const light = ctx.createRadialGradient(w * 0.3, h * 0.22, 6, w * 0.3, h * 0.22, w * 1.02);
  light.addColorStop(0, 'rgba(255,255,255,0.5)');
  light.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, w, h);

  // 玉质云团
  const cloudTones = [
    'rgba(255,255,255,0.16)',
    'rgba(140,165,140,0.10)',
    'rgba(186,201,172,0.11)',
  ];
  for (let i = 0; i < 11; i++) {
    const cx = rnd() * w;
    const cy = rnd() * h;
    const r = (0.16 + rnd() * 0.32) * w;
    const cg = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    cg.addColorStop(0, cloudTones[i % 3]);
    cg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = cg;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  }

  // 细玉脉
  for (let i = 0; i < 6; i++) {
    const x0 = rnd() * w;
    const y0 = rnd() * h;
    ctx.strokeStyle = `rgba(110,140,118,${0.09 + rnd() * 0.08})`;
    ctx.lineWidth = 0.7 + rnd() * 1.1;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.bezierCurveTo(
      x0 + (rnd() - 0.5) * w * 0.3,
      y0 + h * 0.12 + rnd() * h * 0.18,
      x0 + (rnd() - 0.5) * w * 0.36,
      y0 + h * 0.28 + rnd() * h * 0.28,
      x0 + (rnd() - 0.5) * w * 0.24,
      y0 + h * 0.45 + rnd() * h * 0.3,
    );
    ctx.stroke();
  }

  // 细微纤维
  for (let i = 0; i < 14; i++) {
    ctx.strokeStyle = rnd() < 0.5 ? 'rgba(180,198,172,0.07)' : 'rgba(120,145,120,0.06)';
    ctx.lineWidth = 0.5 + rnd() * 0.9;
    const fx = rnd() * w;
    const fy = rnd() * h;
    const len = (0.12 + rnd() * 0.36) * h;
    const bend = (rnd() - 0.5) * w * 0.1;
    ctx.beginPath();
    ctx.moveTo(fx, fy);
    ctx.quadraticCurveTo(fx + bend, fy + len * 0.5, fx + (rnd() - 0.5) * w * 0.06, fy + len);
    ctx.stroke();
  }

  // 微透玉色纵向洗染
  const wash = ctx.createLinearGradient(0, 0, 0, h);
  wash.addColorStop(0, 'rgba(255,255,255,0.24)');
  wash.addColorStop(0.45, 'rgba(255,255,255,0)');
  wash.addColorStop(1, 'rgba(120,148,122,0.16)');
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, w, h);

  // 细颗粒
  for (let i = 0; i < 1700; i++) {
    ctx.fillStyle = rnd() < 0.5 ? 'rgba(100,120,98,0.07)' : 'rgba(255,255,255,0.12)';
    const size = 0.6 + rnd() * 1.5;
    ctx.fillRect(rnd() * w, rnd() * h, size, size);
  }

  // 底部温润暗影
  const bottom = ctx.createLinearGradient(0, h * 0.7, 0, h);
  bottom.addColorStop(0, 'rgba(0,0,0,0)');
  bottom.addColorStop(1, 'rgba(95,120,95,0.14)');
  ctx.fillStyle = bottom;
  ctx.fillRect(0, 0, w, h);

  // 四边包浆
  const ep = 'rgba(120,145,120,0.12)';
  const topEdge = ctx.createLinearGradient(0, 0, 0, 14);
  topEdge.addColorStop(0, ep);
  topEdge.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = topEdge;
  ctx.fillRect(0, 0, w, 14);
  const botEdge = ctx.createLinearGradient(0, h - 16, 0, h);
  botEdge.addColorStop(0, 'rgba(0,0,0,0)');
  botEdge.addColorStop(1, ep);
  ctx.fillStyle = botEdge;
  ctx.fillRect(0, h - 16, w, 16);
  const leftEdge = ctx.createLinearGradient(0, 0, 14, 0);
  leftEdge.addColorStop(0, ep);
  leftEdge.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = leftEdge;
  ctx.fillRect(0, 0, 14, h);
  const rightEdge = ctx.createLinearGradient(w - 14, 0, w, 0);
  rightEdge.addColorStop(0, 'rgba(0,0,0,0)');
  rightEdge.addColorStop(1, ep);
  ctx.fillStyle = rightEdge;
  ctx.fillRect(w - 14, 0, 14, h);
}

function drawWan(ctx: CanvasRenderingContext2D, num: number, w: number, h: number): void {
  withSuitFrame(ctx, w, h, () => {
    const numeral = WAN_NUMERALS_2D.get(num);
    if (numeral) drawGlyphPart(ctx, numeral, WAN_NUMERAL_COLOR);
    drawGlyphPart(ctx, WAN_GLYPH_2D, WAN_GLYPH_COLOR);
  });
}

const DOT_GREEN = '#26795b';
const DOT_RED = '#a93d32';
const DOT_BLUE = '#2e5485';
const DOT_INK = '#2a211b';
const DOT_ONE_BLUE = '#2a4d87';
const DOT_ONE_GREEN = '#23805f';
const DOT_ONE_RED = '#b23d35';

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

const BAMBOO_GREEN = '#26795b';
const BAMBOO_RED = '#a93d32';
const BAMBOO_BLUE = '#2e5485';
const BAMBOO_INK = '#2a211b';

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
  grad.addColorStop(0, '#4a9282');
  grad.addColorStop(0.5, '#347767');
  grad.addColorStop(1, '#225548');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // 柔光
  const glow = ctx.createRadialGradient(w * 0.35, h * 0.28, 8, w * 0.5, h * 0.5, w * 0.75);
  glow.addColorStop(0, 'rgba(255,255,255,0.17)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  // 金线边框
  roundRectPath(ctx, 16, 16, w - 32, h - 32, 28);
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#d9bd80';
  ctx.stroke();
  roundRectPath(ctx, 29, 29, w - 58, h - 58, 20);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(224,194,129,0.56)';
  ctx.stroke();

  // 中央纹样
  const cx = w / 2;
  const cy = h / 2;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = 'rgba(224,194,129,0.7)';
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
  ctx.fillStyle = 'rgba(224,194,129,0.15)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(224,194,129,0.8)';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();

  // 四角小点
  ctx.fillStyle = 'rgba(224,194,129,0.55)';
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
  drawTileBase(ctx, face, w, h);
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
  /** 每个牌面的 dataURL 缩略图，按需生成并缓存，避免启动时一次性编码全部牌面 PNG */
  thumbnails: {
    get(face: string): string | undefined;
  };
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

  // 缩略图按需从同一张图集裁剪生成，首次请求某个牌面时才编码 PNG
  const thumbW = 192;
  const thumbH = 256;
  let thumbCanvas: HTMLCanvasElement | null = null;
  const thumbnailCache = new Map<string, string>();
  const thumbnails = {
    get(face: string): string | undefined {
      const cached = thumbnailCache.get(face);
      if (cached) return cached;
      const index = indexByFace.get(face);
      if (index === undefined) return undefined;
      if (!thumbCanvas) thumbCanvas = makeCanvas(thumbW, thumbH);
      const thumbCtx = thumbCanvas.getContext('2d');
      if (!thumbCtx) return undefined;
      const col = index % cols;
      const row = Math.floor(index / cols);
      thumbCtx.clearRect(0, 0, thumbW, thumbH);
      thumbCtx.drawImage(canvas, col * cellW, row * cellH, cellW, cellH, 0, 0, thumbW, thumbH);
      const url = thumbCanvas.toDataURL('image/png');
      thumbnailCache.set(face, url);
      return url;
    },
  };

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

interface FeltThemeStyle {
  base: [string, string, string];
  dark: string;
  light: string;
  accent: string;
  patternAlpha: number;
  goldAlpha: number;
}

const FELT_STYLES: Record<FeltTheme, FeltThemeStyle> = {
  [FeltTheme.Indigo]: {
    base: ['#3d7089', '#2b5a71', '#173647'],
    dark: '#0f2430',
    light: '#dcf0f6',
    accent: '#e2bd76',
    patternAlpha: 0.24,
    goldAlpha: 0.8,
  },
  [FeltTheme.Ink]: {
    base: ['#3f6659', '#26463d', '#0f211c'],
    dark: '#07110e',
    light: '#d2ecdf',
    accent: '#d2ad6f',
    patternAlpha: 0.18,
    goldAlpha: 0.72,
  },
  [FeltTheme.Cinnabar]: {
    base: ['#a84b3e', '#7e302b', '#501d1b'],
    dark: '#2a0c0c',
    light: '#ffe9d4',
    accent: '#e8c17c',
    patternAlpha: 0.22,
    goldAlpha: 0.8,
  },
};

function feltHexA(hex: string, alpha: number): string {
  const v = hex.replace('#', '');
  const n = parseInt(v.length === 3 ? v.split('').map((c) => c + c).join('') : v, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function drawFeltCloud(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  color: string,
  alpha: number,
  rotation = 0,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotation);
  ctx.scale(scale, scale);
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.arc(-19, 2, 14, Math.PI * 0.05, Math.PI * 1.55);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(3, -5, 19, Math.PI * 0.72, Math.PI * 2.02);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(27, 3, 12, Math.PI * 1.16, Math.PI * 2.55);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-33, 13);
  ctx.bezierCurveTo(-10, 20, 16, 19, 39, 11);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(-4, 6, 7, Math.PI * 0.2, Math.PI * 1.5);
  ctx.stroke();
  ctx.restore();
}

function drawFeltFret(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  color: string,
  alpha: number,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineCap = 'square';
  const s = size;
  ctx.beginPath();
  ctx.moveTo(0, s);
  ctx.lineTo(0, 0);
  ctx.lineTo(s, 0);
  ctx.lineTo(s, s * 0.78);
  ctx.lineTo(s * 0.24, s * 0.78);
  ctx.lineTo(s * 0.24, s * 0.24);
  ctx.lineTo(s * 0.72, s * 0.24);
  ctx.lineTo(s * 0.72, s * 0.54);
  ctx.lineTo(s * 0.48, s * 0.54);
  ctx.stroke();
  ctx.restore();
}

function drawFeltPatterns(ctx: CanvasRenderingContext2D, theme: FeltTheme, style: FeltThemeStyle, w: number, h: number): void {
  const k = w / 1024;
  const rnd = mulberry32(theme.charCodeAt(0) * 997 + 31);
  const { accent, patternAlpha, goldAlpha, light } = style;
  if (theme === FeltTheme.Indigo) {
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 7; col++) {
        drawFeltCloud(
          ctx,
          w * (0.06 + col * 0.14 + (row % 2) * 0.07),
          h * (0.07 + row * 0.145),
          1.1 * k,
          accent,
          patternAlpha * (0.55 + rnd() * 0.45),
          (row % 2 ? -1 : 1) * 0.22 + 0.12,
        );
      }
    }
    ctx.save();
    ctx.strokeStyle = light;
    ctx.globalAlpha = 0.055;
    ctx.lineWidth = 1.2 * k;
    for (let x = -w; x < w * 2; x += w * 0.052) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + w, h);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x - w, h);
      ctx.stroke();
    }
    ctx.restore();
  } else if (theme === FeltTheme.Ink) {
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.2;
    ctx.lineWidth = 2 * k;
    for (let r = w * 0.055; r <= w * 0.34; r += w * 0.056) {
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.strokeStyle = light;
    ctx.globalAlpha = 0.11;
    for (let r = w * 0.083; r <= w * 0.34; r += w * 0.056) {
      ctx.setLineDash([3 * k, 16 * k]);
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();
    for (let i = 0; i < 40; i++) {
      const a = (i / 40) * Math.PI * 2;
      drawFeltFret(
        ctx,
        w / 2 + Math.cos(a) * w * 0.31,
        h / 2 + Math.sin(a) * w * 0.31,
        18 * k,
        accent,
        goldAlpha * 0.6,
      );
    }
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 5; col++) {
        drawFeltCloud(
          ctx,
          w * (0.12 + col * 0.19),
          h * (0.14 + row * 0.18),
          1.35 * k,
          light,
          patternAlpha * 0.55,
          0.1,
        );
      }
    }
  } else {
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.14;
    ctx.lineWidth = 1.5 * k;
    for (let j = -3; j < 18; j++) {
      for (let i = -3; i < 18; i++) {
        const cx = i * (w * 0.082) + (j % 2 ? w * 0.041 : 0);
        const cy = j * (h * 0.105);
        ctx.beginPath();
        ctx.moveTo(cx, cy - h * 0.028);
        ctx.lineTo(cx + w * 0.025, cy);
        ctx.lineTo(cx, cy + h * 0.028);
        ctx.lineTo(cx - w * 0.025, cy);
        ctx.closePath();
        ctx.stroke();
      }
    }
    ctx.restore();
    for (let row = 0; row < 6; row++) {
      for (let col = 0; col < 6; col++) {
        drawFeltCloud(
          ctx,
          w * (0.08 + col * 0.17 + (row % 2) * 0.085),
          h * (0.1 + row * 0.165),
          1.25 * k,
          accent,
          patternAlpha * (0.55 + rnd() * 0.45),
          row % 2 ? 0.15 : -0.12,
        );
      }
    }
  }
}

const FELT_NAME_RADIUS = 2.25;

function drawPressedFeltName(
  ctx: CanvasRenderingContext2D,
  label: string,
  style: FeltThemeStyle,
  k: number,
  pxPerWorld: number,
): void {
  const maxWidth = Math.round(2.14 * pxPerWorld);
  const baseSize = Math.round(50 * k);
  const minSize = Math.round(28 * k);
  let fontSize = baseSize;
  let shown = label;
  ctx.save();
  ctx.font = `600 ${fontSize}px ${KAI_FONT}`;
  while (fontSize > minSize && ctx.measureText(shown).width > maxWidth) {
    fontSize -= 2;
    ctx.font = `600 ${fontSize}px ${KAI_FONT}`;
  }
  if (ctx.measureText(shown).width > maxWidth) {
    while (shown.length > 1 && ctx.measureText(`${shown}…`).width > maxWidth) {
      shown = shown.slice(0, -1);
    }
    shown = `${shown}…`;
  }
  const textW = ctx.measureText(shown).width;
  ctx.restore();

  const font = `600 ${fontSize}px ${KAI_FONT}`;
  const pad = Math.round(24 * k);
  const pw = Math.max(16, Math.ceil(textW + pad * 2));
  const ph = Math.ceil(fontSize * 1.55);

  // 1. 文字蒙版（只用于柔和接触阴影，与参考 Demo 的 textMask 一致）
  const mask = makeCanvas(pw, ph);
  const mg = mask.getContext('2d')!;
  mg.clearRect(0, 0, pw, ph);
  mg.font = font;
  mg.textAlign = 'center';
  mg.textBaseline = 'middle';
  mg.fillStyle = '#ffffff';
  mg.fillText(shown, pw / 2, ph / 2);

  // 2. 文字主体层：实色文字 → source-atop 压入 48% 桌布肌理 → 18% 噪点
  const patch = makeCanvas(pw, ph);
  const pg = patch.getContext('2d')!;
  pg.clearRect(0, 0, pw, ph);
  pg.font = font;
  pg.textAlign = 'center';
  pg.textBaseline = 'middle';
  pg.fillStyle = style.light;
  pg.fillText(shown, pw / 2, ph / 2);

  pg.save();
  pg.globalCompositeOperation = 'source-atop';

  // 48% 桌布底：与参考代码里 drawImage(fabric) 的位置对应
  pg.globalAlpha = 0.48;
  const fabricBg = pg.createLinearGradient(0, 0, pw, ph);
  fabricBg.addColorStop(0, style.base[0]);
  fabricBg.addColorStop(0.5, style.base[1]);
  fabricBg.addColorStop(1, style.base[2]);
  pg.fillStyle = fabricBg;
  pg.fillRect(0, 0, pw, ph);

  // 织物经纬
  const weaveStep = Math.max(2, Math.round(4.5 * k));
  pg.lineWidth = Math.max(1, 0.9 * k);
  for (let x = 0; x < pw; x += weaveStep) {
    pg.strokeStyle = feltHexA(x % (weaveStep * 2) === 0 ? style.light : style.dark, 0.16);
    pg.beginPath();
    pg.moveTo(x, 0);
    pg.lineTo(x, ph);
    pg.stroke();
  }
  for (let y = 0; y < ph; y += weaveStep) {
    pg.strokeStyle = feltHexA(y % (weaveStep * 2) === 0 ? style.light : style.dark, 0.16);
    pg.beginPath();
    pg.moveTo(0, y);
    pg.lineTo(pw, y);
    pg.stroke();
  }

  // 18% 像素噪点，同样只落在文字内
  pg.globalAlpha = 0.18;
  const noise = makeCanvas(pw, ph);
  const ng = noise.getContext('2d')!;
  const noiseImg = ng.createImageData(pw, ph);
  const nrnd = mulberry32(label.length * 131 + 77);
  for (let i = 0; i < noiseImg.data.length; i += 4) {
    const v = Math.floor(nrnd() * 255);
    noiseImg.data[i] = v;
    noiseImg.data[i + 1] = v;
    noiseImg.data[i + 2] = v;
    noiseImg.data[i + 3] = 255;
  }
  ng.putImageData(noiseImg, 0, 0);
  pg.drawImage(noise, 0, 0);
  pg.restore();

  // 3. 接触阴影：模糊蒙版向右下偏移，与 Demo 的 blur + (3, 5) 对应
  const shadowBlur = Math.max(2, fontSize * 0.038);
  ctx.save();
  ctx.globalAlpha = 0.42;
  ctx.filter = `blur(${shadowBlur.toFixed(1)}px)`;
  ctx.drawImage(
    mask,
    -pw / 2 + fontSize * 0.028,
    -ph / 2 + fontSize * 0.047,
  );
  ctx.restore();

  // 4. 带布纹/噪点的文字主体
  ctx.drawImage(patch, -pw / 2, -ph / 2);

  // 5. 边缘压暗：multiply 黑色描边
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = 0.22;
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = Math.max(1, fontSize * 0.015);
  ctx.strokeStyle = '#000000';
  ctx.strokeText(shown, 0, 0);
  ctx.restore();
}

function drawFeltNames(
  ctx: CanvasRenderingContext2D,
  style: FeltThemeStyle,
  w: number,
  h: number,
  seatLabels?: readonly (string | null | undefined)[],
): void {
  if (!seatLabels || seatLabels.length === 0) return;
  if (!seatLabels.some((label) => label && label.trim())) return;
  const k = w / 1024;
  const pxPerWorld = w / TABLE.feltSize;
  const radius = FELT_NAME_RADIUS * pxPerWorld;
  const cx = w / 2;
  const cy = h / 2;
  // 四个座位的昵称都保持水平正对当前观看玩家，避免左右/对家方向文字倒置
  const seats = [
    { x: cx, y: cy + radius },
    { x: cx + radius, y: cy },
    { x: cx, y: cy - radius },
    { x: cx - radius, y: cy },
  ];
  for (let rel = 0; rel < 4; rel += 1) {
    const raw = seatLabels[rel];
    if (!raw) continue;
    const label = raw.trim();
    if (!label) continue;
    const seat = seats[rel];
    ctx.save();
    ctx.translate(seat.x, seat.y);
    drawPressedFeltName(ctx, label, style, k, pxPerWorld);
    ctx.restore();
  }
}

/** 顶层统一布纹薄罩：让压印昵称与桌布经纬、噪点、光泽彻底融在一起 */
function applyFabricVeil(
  ctx: CanvasRenderingContext2D,
  theme: FeltTheme,
  w: number,
  h: number,
): void {
  const k = w / 1024;
  const step = Math.max(2, Math.round(7 * k));
  ctx.save();
  ctx.lineWidth = Math.max(1, k);
  for (let i = 0; i < w; i += step) {
    ctx.strokeStyle = 'rgba(255,255,255,0.026)';
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, h);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,0.028)';
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(w, i);
    ctx.stroke();
  }
  ctx.restore();

  const tile = 256;
  const noise = makeCanvas(tile, tile);
  const ng = noise.getContext('2d')!;
  const img = ng.createImageData(tile, tile);
  const rnd = mulberry32(theme.length * 977 + 41);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.floor(rnd() * 255);
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ng.putImageData(img, 0, 0);
  const pattern = ctx.createPattern(noise, 'repeat');
  if (pattern) {
    ctx.save();
    ctx.globalCompositeOperation = 'overlay';
    ctx.globalAlpha = 0.14;
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }
}

export function createFeltTexture(
  theme: FeltTheme = FeltTheme.Indigo,
  seatLabels?: readonly (string | null | undefined)[],
): THREE.CanvasTexture {
  const w = 2048;
  const h = 2048;
  const k = w / 1024;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d')!;
  const rnd = mulberry32(23 + theme.length * 17);
  const style = FELT_STYLES[theme];

  const base = ctx.createRadialGradient(w * 0.46, h * 0.42, 50 * k, w * 0.5, h * 0.52, w * 0.72);
  base.addColorStop(0, style.base[0]);
  base.addColorStop(0.55, style.base[1]);
  base.addColorStop(1, style.base[2]);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);

  const wash = ctx.createLinearGradient(0, 0, w, h);
  wash.addColorStop(0, 'rgba(255,255,255,0.08)');
  wash.addColorStop(0.38, 'rgba(255,255,255,0)');
  wash.addColorStop(0.72, 'rgba(0,0,0,0.06)');
  wash.addColorStop(1, 'rgba(0,0,0,0.16)');
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, w, h);

  // 织物经纬与绒面细颗粒
  const weaveStep = Math.round(7 * k);
  ctx.strokeStyle = 'rgba(255,255,255,0.04)';
  ctx.lineWidth = Math.max(1, k);
  for (let i = 0; i < w; i += weaveStep) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, h);
    ctx.stroke();
  }
  for (let i = 0; i < h; i += weaveStep) {
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(w, i);
    ctx.stroke();
  }
  const img = ctx.getImageData(0, 0, w, h);
  const data = img.data;
  const amp = theme === FeltTheme.Ink ? 9 : 13;
  for (let i = 0; i < data.length; i += 4) {
    const n = (rnd() - 0.5) * amp;
    data[i] = Math.max(0, Math.min(255, data[i] + n));
    data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + n));
    data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + n));
  }
  ctx.putImageData(img, 0, 0);
  for (let i = 0; i < 16000; i++) {
    ctx.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.055)';
    ctx.fillRect(rnd() * w, rnd() * h, (1 + rnd() * 1.8) * k, (1 + rnd() * 1.6) * k);
  }

  drawFeltPatterns(ctx, theme, style, w, h);

  // 把玩家昵称压印进桌布
  drawFeltNames(ctx, style, w, h, seatLabels);

  // 顶层薄罩：布纹与噪点覆盖昵称，统一质感
  applyFabricVeil(ctx, theme, w, h);

  const sheen = ctx.createLinearGradient(0, 0, w, h);
  sheen.addColorStop(0, 'rgba(255,255,255,0.12)');
  sheen.addColorStop(0.25, 'rgba(255,255,255,0.03)');
  sheen.addColorStop(0.55, 'rgba(255,255,255,0)');
  sheen.addColorStop(0.78, 'rgba(0,0,0,0.05)');
  sheen.addColorStop(1, 'rgba(0,0,0,0.13)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, w, h);

  const spot = ctx.createRadialGradient(w * 0.5, h * 0.44, 50 * k, w * 0.5, h * 0.5, 540 * k);
  spot.addColorStop(0, `rgba(255,255,255,${theme === FeltTheme.Ink ? 0.1 : 0.12})`);
  spot.addColorStop(0.45, 'rgba(255,255,255,0.025)');
  spot.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = spot;
  ctx.fillRect(0, 0, w, h);

  const vignette = ctx.createRadialGradient(w / 2, h / 2, w * 0.28, w / 2, h / 2, w * 0.7);
  vignette.addColorStop(0, 'rgba(0,0,0,0)');
  vignette.addColorStop(0.72, feltHexA(style.dark, 0.08));
  vignette.addColorStop(1, feltHexA(style.dark, 0.52));
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, w, h);

  // 双层包边与四角纹饰
  roundRectPath(ctx, 10 * k, 10 * k, w - 20 * k, h - 20 * k, 34 * k);
  ctx.lineWidth = 14 * k;
  ctx.strokeStyle = feltHexA(style.dark, 0.45);
  ctx.stroke();
  roundRectPath(ctx, 28 * k, 28 * k, w - 56 * k, h - 56 * k, 26 * k);
  ctx.lineWidth = 3 * k;
  ctx.strokeStyle = feltHexA(style.accent, style.goldAlpha);
  ctx.stroke();
  roundRectPath(ctx, 42 * k, 42 * k, w - 84 * k, h - 84 * k, 20 * k);
  ctx.lineWidth = 1.4 * k;
  ctx.strokeStyle = feltHexA(style.light, 0.22);
  ctx.stroke();

  ctx.save();
  ctx.strokeStyle = feltHexA(style.accent, style.goldAlpha * 0.85);
  ctx.lineWidth = 3 * k;
  const corners: Array<[number, number, number, number]> = [
    [68 * k, 68 * k, 1, 1],
    [w - 68 * k, 68 * k, -1, 1],
    [68 * k, h - 68 * k, 1, -1],
    [w - 68 * k, h - 68 * k, -1, -1],
  ];
  for (const [cx, cy, sx, sy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx + sx * 46 * k, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + sy * 46 * k);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx + sx * 18 * k, cy + sy * 10 * k);
    ctx.lineTo(cx + sx * 18 * k, cy + sy * 18 * k);
    ctx.lineTo(cx + sx * 10 * k, cy + sy * 18 * k);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + sx * 32 * k, cy + sy * 32 * k, 5 * k, 0, Math.PI * 2);
    ctx.fillStyle = feltHexA(style.accent, style.goldAlpha * 0.7);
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
  const g = ctx.createRadialGradient(size / 2, size / 2, size * 0.1, size / 2, size / 2, size * 0.5);
  g.addColorStop(0, 'rgba(10,18,17,0.62)');
  g.addColorStop(0.28, 'rgba(10,18,17,0.46)');
  g.addColorStop(0.58, 'rgba(10,18,17,0.17)');
  g.addColorStop(1, 'rgba(10,18,17,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** 场景空气光尘 / 柔光光晕贴图（径向渐变，可作 Points 精灵或地面光晕） */
export function createMoteTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.22, 'rgba(255,246,226,0.88)');
  g.addColorStop(0.52, 'rgba(255,236,204,0.26)');
  g.addColorStop(1, 'rgba(255,236,204,0)');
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

/** 菱形标识的柔和星芒贴图（中心亮核 + 四芒星，用于轻微闪光特效） */
export function createSparkleTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  const cx = size / 2;
  const cy = size / 2;
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, size / 2);
  glow.addColorStop(0, 'rgba(255,252,236,1)');
  glow.addColorStop(0.18, 'rgba(255,236,170,0.72)');
  glow.addColorStop(0.45, 'rgba(255,210,110,0.2)');
  glow.addColorStop(1, 'rgba(255,210,110,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, size, size);
  const drawRay = (angle: number, length: number, width: number): void => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    const grad = ctx.createLinearGradient(0, 0, length, 0);
    grad.addColorStop(0, 'rgba(255,255,246,1)');
    grad.addColorStop(0.55, 'rgba(255,238,180,0.75)');
    grad.addColorStop(1, 'rgba(255,220,130,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, -width);
    ctx.quadraticCurveTo(length * 0.4, -width * 0.24, length, 0);
    ctx.quadraticCurveTo(length * 0.4, width * 0.24, 0, width);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };
  drawRay(0, size * 0.46, 4.6);
  drawRay(Math.PI / 2, size * 0.46, 4.6);
  drawRay(Math.PI / 4, size * 0.22, 2.6);
  drawRay(-Math.PI / 4, size * 0.22, 2.6);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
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

const CENTER_WIND_ORDER: readonly Wind[] = [Wind.East, Wind.South, Wind.West, Wind.North];
const CENTER_SIDE_ORDER = ['bottom', 'right', 'top', 'left'] as const;
type CenterSide = (typeof CENTER_SIDE_ORDER)[number];

function centerSideOfWind(wind: Wind, viewerWind: Wind): CenterSide {
  const rel = (CENTER_WIND_ORDER.indexOf(wind) - CENTER_WIND_ORDER.indexOf(viewerWind) + 4) % 4;
  return CENTER_SIDE_ORDER[rel];
}

/** 中央方形风向盘：对角线分成四份，标注东南西北，高亮当前出牌方向并标识庄家 */
export function createCenterPlateTexture(
  viewerWind: Wind,
  activeWind: Wind | null = null,
  dealerWind: Wind | null = null,
): THREE.CanvasTexture {
  const size = 512;
  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  const cx = size / 2;
  const cy = size / 2;
  const pad = 8;
  const cornerR = 46;

  // 盘体
  roundRectPath(ctx, pad, pad, size - pad * 2, size - pad * 2, cornerR);
  const plateGrad = ctx.createRadialGradient(cx - 55, cy - 75, 30, cx, cy, 330);
  plateGrad.addColorStop(0, '#f5f5e9');
  plateGrad.addColorStop(0.55, '#e8ebda');
  plateGrad.addColorStop(1, '#cfd8c4');
  ctx.fillStyle = plateGrad;
  ctx.fill();

  // 盘内温润颗粒
  ctx.save();
  roundRectPath(ctx, pad, pad, size - pad * 2, size - pad * 2, cornerR);
  ctx.clip();
  const rnd = mulberry32(0x517cc1b7);
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = rnd() < 0.5 ? 'rgba(100,120,98,0.05)' : 'rgba(255,255,255,0.1)';
    const sz = 0.8 + rnd() * 2;
    ctx.fillRect(rnd() * size, rnd() * size, sz, sz);
  }
  ctx.restore();

  // 盘沿：墨绿粗边 + 金线
  roundRectPath(ctx, 16, 16, size - 32, size - 32, 42);
  ctx.lineWidth = 10;
  ctx.strokeStyle = '#315f56';
  ctx.stroke();
  roundRectPath(ctx, 27, 27, size - 54, size - 54, 36);
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = 'rgba(201,164,95,0.92)';
  ctx.stroke();

  // 对角线四区
  const inset = 44;
  const left = inset;
  const top = inset;
  const right = size - inset;
  const bottom = size - inset;
  const activeSide = activeWind ? centerSideOfWind(activeWind, viewerWind) : null;

  const triangleFor = (side: CenterSide): Array<[number, number]> => {
    switch (side) {
      case 'top':
        return [
          [left, top],
          [right, top],
          [cx, cy],
        ];
      case 'right':
        return [
          [right, top],
          [right, bottom],
          [cx, cy],
        ];
      case 'bottom':
        return [
          [right, bottom],
          [left, bottom],
          [cx, cy],
        ];
      case 'left':
        return [
          [left, bottom],
          [left, top],
          [cx, cy],
        ];
    }
  };

  if (activeSide) {
    const pts = triangleFor(activeSide);
    const outerMid: Record<CenterSide, [number, number]> = {
      top: [cx, top],
      right: [right, cy],
      bottom: [cx, bottom],
      left: [left, cy],
    };
    const [ox, oy] = outerMid[activeSide];
    ctx.save();
    roundRectPath(ctx, 32, 32, size - 64, size - 64, 34);
    ctx.clip();
    const glow = ctx.createLinearGradient(cx, cy, ox, oy);
    glow.addColorStop(0, 'rgba(232,193,112,0.18)');
    glow.addColorStop(0.55, 'rgba(232,193,112,0.5)');
    glow.addColorStop(1, 'rgba(240,196,104,0.9)');
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.lineTo(pts[1][0], pts[1][1]);
    ctx.lineTo(pts[2][0], pts[2][1]);
    ctx.closePath();
    ctx.fillStyle = glow;
    ctx.fill();
    ctx.restore();
  }

  // 分割线
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#2f5a52';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(left, top);
  ctx.lineTo(right, bottom);
  ctx.moveTo(right, top);
  ctx.lineTo(left, bottom);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(201,164,95,0.5)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(left + 6, top + 6);
  ctx.lineTo(right - 6, bottom - 6);
  ctx.moveTo(right - 6, top + 6);
  ctx.lineTo(left + 6, bottom - 6);
  ctx.stroke();
  ctx.restore();

  // 四方风字
  const labelPos: Record<CenterSide, [number, number]> = {
    top: [cx, cy - 138],
    right: [cx + 136, cy + 2],
    bottom: [cx, cy + 144],
    left: [cx - 136, cy + 2],
  };
  const viewerIdx = CENTER_WIND_ORDER.indexOf(viewerWind);
  for (const side of CENTER_SIDE_ORDER) {
    const sideWind = CENTER_WIND_ORDER[(viewerIdx + CENTER_SIDE_ORDER.indexOf(side)) % 4];
    const label = WIND_CHARS[sideWind] ?? '';
    const [lx, ly] = labelPos[side];
    const isActive = activeSide === side;
    ctx.save();
    ctx.font = `900 ${isActive ? 104 : 96}px ${SERIF_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // 压印高光与暗边
    ctx.fillStyle = isActive ? 'rgba(255,247,220,0.55)' : 'rgba(255,255,255,0.38)';
    ctx.fillText(label, lx + 1.5, ly + 2.5);
    ctx.fillStyle = isActive ? '#7b2818' : '#2e4a43';
    ctx.fillText(label, lx, ly);
    ctx.restore();
  }

  // 庄家标识：在庄家对应风字旁盖一枚「庄」印
  if (dealerWind) {
    const dealerSide = centerSideOfWind(dealerWind, viewerWind);
    const [lx, ly] = labelPos[dealerSide];
    const badgeOffset: Record<CenterSide, [number, number]> = {
      top: [68, -16],
      right: [0, 52],
      bottom: [68, 16],
      left: [0, -52],
    };
    const [bx, by] = [lx + badgeOffset[dealerSide][0], ly + badgeOffset[dealerSide][1]];
    ctx.save();
    ctx.beginPath();
    ctx.arc(bx, by, 25, 0, Math.PI * 2);
    ctx.fillStyle = '#b8362a';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#f5d78e';
    ctx.stroke();
    ctx.fillStyle = '#fff6de';
    ctx.font = `900 30px ${SERIF_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('庄', bx, by + 1);
    ctx.restore();
  }

  // 当前方向菱形指示
  if (activeSide) {
    const marker: Record<CenterSide, [number, number]> = {
      top: [cx, top + 16],
      right: [right - 16, cy],
      bottom: [cx, bottom - 16],
      left: [left + 16, cy],
    };
    const [mx, my] = marker[activeSide];
    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(Math.PI / 4);
    ctx.shadowColor = 'rgba(255,190,80,0.95)';
    ctx.shadowBlur = 16;
    ctx.fillStyle = '#ffdf9e';
    ctx.strokeStyle = '#8a5a1f';
    ctx.lineWidth = 2;
    const ms = 9;
    ctx.fillRect(-ms, -ms, ms * 2, ms * 2);
    ctx.strokeRect(-ms, -ms, ms * 2, ms * 2);
    ctx.restore();
  }

  // 中心小菱形
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.PI / 4);
  const ds = 19;
  ctx.fillStyle = '#d8b470';
  ctx.strokeStyle = '#2f5a52';
  ctx.lineWidth = 3.5;
  ctx.fillRect(-ds, -ds, ds * 2, ds * 2);
  ctx.strokeRect(-ds, -ds, ds * 2, ds * 2);
  ctx.fillStyle = '#f6efd9';
  ctx.fillRect(-ds * 0.4, -ds * 0.4, ds * 0.8, ds * 0.8);
  ctx.restore();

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

const DICE_PIP_LAYOUTS: Record<number, ReadonlyArray<readonly [number, number]>> = {
  1: [[64, 64]],
  2: [[37, 37], [91, 91]],
  3: [[35, 35], [64, 64], [93, 93]],
  4: [[37, 37], [91, 37], [37, 91], [91, 91]],
  5: [[35, 35], [93, 35], [64, 64], [35, 93], [93, 93]],
  6: [[37, 30], [91, 30], [37, 64], [91, 64], [37, 98], [91, 98]],
};

/** 骰子单面贴图：象牙底 + 墨点（一点与四点为朱红，贴合中式骰子） */
export function createDicePipTexture(value: number): THREE.CanvasTexture {
  const size = 128;
  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  const face = ctx.createLinearGradient(0, 0, size, size);
  face.addColorStop(0, '#fffaf0');
  face.addColorStop(0.55, '#f4e8d2');
  face.addColorStop(1, '#e4d2b3');
  roundRectPath(ctx, 3, 3, size - 6, size - 6, 22);
  ctx.fillStyle = face;
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = 'rgba(108, 84, 58, 0.55)';
  ctx.stroke();
  const pips = DICE_PIP_LAYOUTS[value] ?? [];
  const ink = value === 1 || value === 4 ? '#b22a1c' : '#2b251e';
  const radius = value === 1 ? 17 : 13;
  for (const [x, y] of pips) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = ink;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x - radius * 0.3, y - radius * 0.3, radius * 0.26, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
    ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** 远景飞鸟：水墨剪影（双翼上扬的远雁 / 飞燕），用于背景层动画 */
export function createSceneryBirdTexture(): THREE.CanvasTexture {
  const w = 160;
  const h = 96;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.fillStyle = '#2b2822';
  // 左翼
  ctx.beginPath();
  ctx.moveTo(-2, 3);
  ctx.bezierCurveTo(-20, -13, -42, -27, -68, -25);
  ctx.bezierCurveTo(-48, -17, -28, -4, -6, 14);
  ctx.closePath();
  ctx.fill();
  // 右翼
  ctx.beginPath();
  ctx.moveTo(2, 3);
  ctx.bezierCurveTo(20, -13, 42, -27, 68, -25);
  ctx.bezierCurveTo(48, -17, 28, -4, 6, 14);
  ctx.closePath();
  ctx.fill();
  // 身体与燕尾
  ctx.beginPath();
  ctx.ellipse(0, 6, 6.5, 11, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-5, 14);
  ctx.lineTo(-11, 30);
  ctx.lineTo(-1, 21);
  ctx.lineTo(0, 17);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(5, 14);
  ctx.lineTo(11, 30);
  ctx.lineTo(1, 21);
  ctx.lineTo(0, 17);
  ctx.closePath();
  ctx.fill();
  // 头与喙
  ctx.beginPath();
  ctx.ellipse(0, -5, 5, 4.6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(4, -5);
  ctx.lineTo(12, -4);
  ctx.lineTo(4, -2);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

export { FLOWER_KEYS };
