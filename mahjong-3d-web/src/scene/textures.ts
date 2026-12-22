import * as THREE from 'three';
import { ALL_FACE_KEYS, FLOWER_KEYS, isFlowerFace } from '../rules/faces';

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

const NUMERALS = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];

const PIPS: Record<number, Array<[number, number]>> = {
  1: [[0, 0]],
  2: [
    [0, -0.55],
    [0, 0.55],
  ],
  3: [
    [-0.55, -0.55],
    [0, 0],
    [0.55, 0.55],
  ],
  4: [
    [-0.5, -0.55],
    [0.5, -0.55],
    [-0.5, 0.55],
    [0.5, 0.55],
  ],
  5: [
    [-0.5, -0.55],
    [0.5, -0.55],
    [0, 0],
    [-0.5, 0.55],
    [0.5, 0.55],
  ],
  6: [
    [-0.5, -0.62],
    [0.5, -0.62],
    [-0.5, 0],
    [0.5, 0],
    [-0.5, 0.62],
    [0.5, 0.62],
  ],
  7: [
    [-0.5, -0.66],
    [0, -0.4],
    [0.5, -0.14],
    [-0.34, 0.3],
    [0.34, 0.3],
    [-0.34, 0.7],
    [0.34, 0.7],
  ],
  8: [
    [-0.48, -0.66],
    [0.48, -0.66],
    [-0.48, -0.22],
    [0.48, -0.22],
    [-0.48, 0.22],
    [0.48, 0.22],
    [-0.48, 0.66],
    [0.48, 0.66],
  ],
  9: [
    [-0.52, -0.62],
    [0, -0.62],
    [0.52, -0.62],
    [-0.52, 0],
    [0, 0],
    [0.52, 0],
    [-0.52, 0.62],
    [0, 0.62],
    [0.52, 0.62],
  ],
};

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
  const cx = w / 2;
  drawCenteredText(ctx, NUMERALS[num - 1], cx, h * 0.34, 118, '#2a4f6b', SERIF_FONT, 800);
  drawCenteredText(ctx, '萬', cx, h * 0.68, 132, '#b84535', SERIF_FONT, 900);
  // 装饰短线
  ctx.strokeStyle = 'rgba(70, 95, 110, 0.32)';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - 66, h * 0.51);
  ctx.lineTo(cx + 66, h * 0.51);
  ctx.stroke();
}

function drawDot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, rank: number): void {
  const primary = rank === 1 || rank === 5 ? '#b84636' : rank % 2 === 0 ? '#2f6a8c' : '#2f7b6c';
  const dark = rank === 1 || rank === 5 ? '#873124' : rank % 2 === 0 ? '#214d68' : '#1f5b50';
  const accent = rank === 1 || rank === 5 ? '#d49a3a' : '#2f7b6c';

  ctx.save();
  ctx.fillStyle = 'rgba(75, 48, 25, 0.16)';
  ctx.beginPath();
  ctx.arc(x + 2, y + 4, r, 0, Math.PI * 2);
  ctx.fill();

  const g = ctx.createRadialGradient(x - r * 0.28, y - r * 0.32, r * 0.1, x, y, r);
  g.addColorStop(0, primary);
  g.addColorStop(0.72, primary);
  g.addColorStop(1, dark);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();

  // 外圈浅色环
  ctx.strokeStyle = 'rgba(255, 246, 226, 0.68)';
  ctx.lineWidth = Math.max(2, r * 0.12);
  ctx.beginPath();
  ctx.arc(x, y, r * 0.78, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = '#fff8ea';
  ctx.beginPath();
  ctx.arc(x, y, r * 0.56, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.28, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.beginPath();
  ctx.arc(x - r * 0.22, y - r * 0.26, r * 0.14, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawPips(ctx: CanvasRenderingContext2D, num: number, w: number, h: number): void {
  const cx = w / 2;
  const cy = h / 2 + 2;
  const pts = PIPS[num];
  if (num === 1) {
    drawDot(ctx, cx, cy, 68, 1);
    return;
  }
  const rx = 66;
  const ry = 108;
  const r = num === 7 ? 21 : num <= 4 ? 32 : num <= 6 ? 28 : 24;
  for (const [px, py] of pts) drawDot(ctx, cx + px * rx, cy + py * ry, r, num);
}

function drawBambooStick(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  stickH: number,
  stickW: number,
  accentRed: boolean,
): void {
  const primary = accentRed ? '#b84636' : '#2f8f6b';
  const dark = accentRed ? '#86301f' : '#1f6650';
  const light = accentRed ? '#dc7560' : '#63b494';

  ctx.save();
  ctx.fillStyle = 'rgba(70, 48, 25, 0.14)';
  roundRectPath(ctx, x - stickW / 2 + 2, y - stickH / 2 + 4, stickW, stickH, stickW / 2);
  ctx.fill();

  const g = ctx.createLinearGradient(x - stickW / 2, 0, x + stickW / 2, 0);
  g.addColorStop(0, dark);
  g.addColorStop(0.35, light);
  g.addColorStop(0.65, primary);
  g.addColorStop(1, dark);
  ctx.fillStyle = g;
  roundRectPath(ctx, x - stickW / 2, y - stickH / 2, stickW, stickH, stickW / 2);
  ctx.fill();

  // 竹节
  ctx.strokeStyle = 'rgba(16, 60, 44, 0.5)';
  ctx.lineWidth = Math.max(2, stickH * 0.014);
  const nodes = 2;
  for (let i = 1; i <= nodes; i++) {
    const ny = y - stickH / 2 + (stickH * i) / (nodes + 1);
    ctx.beginPath();
    ctx.moveTo(x - stickW / 2 + 2, ny);
    ctx.lineTo(x + stickW / 2 - 2, ny);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.beginPath();
    ctx.moveTo(x - stickW / 2 + 3, ny + 3);
    ctx.lineTo(x + stickW / 2 - 3, ny + 3);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(16, 60, 44, 0.5)';
  }

  // 高光
  ctx.fillStyle = 'rgba(255,255,255,0.34)';
  roundRectPath(ctx, x - stickW * 0.26, y - stickH * 0.42, stickW * 0.16, stickH * 0.5, stickW * 0.08);
  ctx.fill();
  ctx.restore();
}

interface BambooStickSpec {
  dx: number;
  dy: number;
  h: number;
  w: number;
  red?: boolean;
}

/**
 * 条子牌面布局。
 * 1 条：幺鸡/凤鸟（保持大竹叶造型）；
 * 2 条：中列上下两根；3 条：三个竖条排成一行；
 * 4 条：四角；5 条：四角 + 中短；6 条：两行三列；
 * 7 条：上 1（红）+ 中 3 + 下 3；8 条：两行四列；9 条：三行三列（中列红）。
 */
const BAMBOO_LAYOUTS: Record<number, BambooStickSpec[]> = {
  1: [],
  2: [
    { dx: 0, dy: -54, h: 96, w: 32 },
    { dx: 0, dy: 54, h: 96, w: 32 },
  ],
  3: [
    { dx: -74, dy: 0, h: 168, w: 32 },
    { dx: 0, dy: 0, h: 168, w: 32 },
    { dx: 74, dy: 0, h: 168, w: 32 },
  ],
  4: [
    { dx: -44, dy: -48, h: 88, w: 28 },
    { dx: 44, dy: -48, h: 88, w: 28 },
    { dx: -44, dy: 48, h: 88, w: 28 },
    { dx: 44, dy: 48, h: 88, w: 28 },
  ],
  5: [
    { dx: -50, dy: -50, h: 82, w: 28 },
    { dx: 50, dy: -50, h: 82, w: 28 },
    { dx: 0, dy: 0, h: 70, w: 28, red: true },
    { dx: -50, dy: 50, h: 82, w: 28 },
    { dx: 50, dy: 50, h: 82, w: 28 },
  ],
  6: [
    { dx: -62, dy: -44, h: 88, w: 27 },
    { dx: 0, dy: -44, h: 88, w: 27 },
    { dx: 62, dy: -44, h: 88, w: 27 },
    { dx: -62, dy: 44, h: 88, w: 27 },
    { dx: 0, dy: 44, h: 88, w: 27 },
    { dx: 62, dy: 44, h: 88, w: 27 },
  ],
  7: [
    { dx: 0, dy: -82, h: 48, w: 26, red: true },
    { dx: -64, dy: -22, h: 84, w: 27 },
    { dx: 0, dy: -22, h: 84, w: 27 },
    { dx: 64, dy: -22, h: 84, w: 27 },
    { dx: -64, dy: 54, h: 68, w: 27 },
    { dx: 0, dy: 54, h: 68, w: 27 },
    { dx: 64, dy: 54, h: 68, w: 27 },
  ],
  8: [
    { dx: -78, dy: -42, h: 86, w: 21 },
    { dx: -26, dy: -42, h: 86, w: 21 },
    { dx: 26, dy: -42, h: 86, w: 21 },
    { dx: 78, dy: -42, h: 86, w: 21 },
    { dx: -78, dy: 42, h: 86, w: 21 },
    { dx: -26, dy: 42, h: 86, w: 21 },
    { dx: 26, dy: 42, h: 86, w: 21 },
    { dx: 78, dy: 42, h: 86, w: 21 },
  ],
  9: [
    { dx: -62, dy: -66, h: 70, w: 24 },
    { dx: 0, dy: -66, h: 70, w: 24, red: true },
    { dx: 62, dy: -66, h: 70, w: 24 },
    { dx: -62, dy: 0, h: 70, w: 24 },
    { dx: 0, dy: 0, h: 70, w: 24, red: true },
    { dx: 62, dy: 0, h: 70, w: 24 },
    { dx: -62, dy: 66, h: 70, w: 24 },
    { dx: 0, dy: 66, h: 70, w: 24, red: true },
    { dx: 62, dy: 66, h: 70, w: 24 },
  ],
};

function drawBamboo(ctx: CanvasRenderingContext2D, num: number, w: number, h: number): void {
  const cx = w / 2;
  const cy = h / 2 + 2;
  if (num === 1) {
    drawBambooStick(ctx, cx, cy, 188, 46, true);
    // 幺鸡的叶饰
    ctx.fillStyle = '#2f8f6b';
    ctx.beginPath();
    ctx.ellipse(cx - 26, cy - 56, 22, 9, -0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(cx + 26, cy - 56, 22, 9, 0.5, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const sticks = BAMBOO_LAYOUTS[num] ?? [];
  for (const stick of sticks) {
    drawBambooStick(ctx, cx + stick.dx, cy + stick.dy, stick.h, stick.w, Boolean(stick.red));
  }
}

const HONOR_GLYPHS: Record<string, { glyph: string; color: string }> = {
  E: { glyph: '東', color: '#2d587d' },
  S: { glyph: '南', color: '#2d587d' },
  W: { glyph: '西', color: '#2d587d' },
  N: { glyph: '北', color: '#2d587d' },
  C: { glyph: '中', color: '#b83f30' },
  F: { glyph: '發', color: '#2c8763' },
};

function drawHonor(ctx: CanvasRenderingContext2D, face: string, w: number, h: number): void {
  const cx = w / 2;
  const cy = h / 2;
  if (face === 'P') {
    roundRectPath(ctx, 58, 64, w - 116, h - 128, 22);
    ctx.lineWidth = 10;
    ctx.strokeStyle = '#2f6a8c';
    ctx.stroke();
    roundRectPath(ctx, 76, 82, w - 152, h - 164, 14);
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(47,106,140,0.55)';
    ctx.stroke();
    for (const [dx, dy] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ]) {
      ctx.fillStyle = 'rgba(47,106,140,0.75)';
      ctx.beginPath();
      ctx.arc(cx + dx * 62, cy + dy * 92, 8, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }
  const info = HONOR_GLYPHS[face];
  if (!info) return;
  // 外框角饰
  const corners: Array<[number, number, number, number]> = [
    [34, 46, 1, 1],
    [w - 34, 46, -1, 1],
    [34, h - 46, 1, -1],
    [w - 34, h - 46, -1, -1],
  ];
  ctx.strokeStyle = 'rgba(132, 98, 62, 0.37)';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  for (const [x, y, sx, sy] of corners) {
    ctx.beginPath();
    ctx.moveTo(x + sx * 34, y);
    ctx.lineTo(x, y);
    ctx.lineTo(x, y + sy * 34);
    ctx.stroke();
  }
  drawCenteredText(ctx, info.glyph, cx, cy + 4, 172, info.color, SERIF_FONT, 900);
}

const FLOWER_INFO: Record<string, { glyph: string; color: string; index: number }> = {
  spring: { glyph: '春', color: '#b85a6c', index: 1 },
  summer: { glyph: '夏', color: '#2f8f6b', index: 2 },
  autumn: { glyph: '秋', color: '#b5792f', index: 3 },
  winter: { glyph: '冬', color: '#346b95', index: 4 },
  plum: { glyph: '梅', color: '#b84658', index: 5 },
  orchid: { glyph: '蘭', color: '#4c7f6f', index: 6 },
  chrysanthemum: { glyph: '菊', color: '#b78a2f', index: 7 },
  bamboo: { glyph: '竹', color: '#2f8f6b', index: 8 },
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

function drawFaceCell(ctx: CanvasRenderingContext2D, face: string, w: number, h: number): void {
  drawTileBase(ctx, w, h);
  if (face === 'back') {
    drawBack(ctx, w, h);
    return;
  }
  if (isFlowerFace(face)) {
    drawFlower(ctx, face, w, h);
    return;
  }
  if (face === 'E' || face === 'S' || face === 'W' || face === 'N' || face === 'C' || face === 'F' || face === 'P') {
    drawHonor(ctx, face, w, h);
    return;
  }
  const suit = face.slice(-1);
  const num = Number(face.slice(0, -1));
  if (suit === 'm') drawWan(ctx, num, w, h);
  else if (suit === 'p') drawPips(ctx, num, w, h);
  else if (suit === 's') drawBamboo(ctx, num, w, h);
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
  ctx.fillText(role, 138, h / 2 + 2);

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
