import * as THREE from 'three';
import { TILE } from '../config';
import { TileSpecialFace } from '../net/enums';
import type { TileAtlas } from './textures';

export interface TileTransform {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  scale: number;
}

interface TweenState {
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromQuat: THREE.Quaternion;
  toQuat: THREE.Quaternion;
  fromScale: number;
  toScale: number;
  t: number;
  dur: number;
  delay: number;
  arc: number;
  onDone?: () => void;
}

export interface AnimateOptions {
  duration?: number;
  delay?: number;
  arc?: number;
  onDone?: () => void;
}

const easeSmooth = (k: number): number => k * k * (3 - 2 * k);

function roundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

export function createTileBodyGeometry(): THREE.BufferGeometry {
  const depth = TILE.d - TILE.bevel * 2;
  const geo = new THREE.ExtrudeGeometry(roundedRectShape(TILE.w, TILE.h, TILE.corner), {
    depth,
    bevelEnabled: true,
    bevelThickness: TILE.bevel,
    bevelSize: TILE.bevel,
    bevelSegments: 3,
    curveSegments: 6,
  });
  geo.translate(0, 0, -depth / 2);
  geo.computeVertexNormals();
  return geo;
}

function makeFaceGeometry(atlas: TileAtlas, face: string): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(TILE.w - 0.018, TILE.h - 0.018);
  const index = atlas.indexByFace.get(face) ?? atlas.indexByFace.get(TileSpecialFace.Back) ?? 0;
  const col = index % atlas.cols;
  const row = Math.floor(index / atlas.cols);
  const u0 = col / atlas.cols;
  const u1 = (col + 1) / atlas.cols;
  const v1 = 1 - row / atlas.rows;
  const v0 = 1 - (row + 1) / atlas.rows;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const quad = [u0, v1, u1, v1, u0, v0, u1, v0];
  for (let i = 0; i < 4; i++) uv.setXY(i, quad[i * 2], quad[i * 2 + 1]);
  uv.needsUpdate = true;
  return geo;
}

export class TileAssets {
  readonly bodyGeometry: THREE.BufferGeometry;
  readonly bodyMaterial: THREE.MeshStandardMaterial;
  readonly faceMaterial: THREE.MeshStandardMaterial;
  readonly atlas: TileAtlas;
  readonly shadowGeometry: THREE.BufferGeometry;
  readonly shadowTexture: THREE.Texture;
  readonly shadowMaterial: THREE.MeshBasicMaterial;
  readonly faceGeometries = new Map<string, THREE.BufferGeometry>();
  readonly backGeometry: THREE.BufferGeometry;
  private dimBodyMaterial: THREE.MeshStandardMaterial | null = null;
  private dimFaceMaterial: THREE.MeshStandardMaterial | null = null;

  constructor(atlas: TileAtlas, shadowTexture: THREE.Texture) {
    this.atlas = atlas;
    this.shadowTexture = shadowTexture;
    this.bodyGeometry = createTileBodyGeometry();
    this.bodyMaterial = new THREE.MeshPhysicalMaterial({
      color: '#e7ead9',
      roughness: 0.46,
      metalness: 0,
      envMapIntensity: 0.3,
      clearcoat: 0.2,
      clearcoatRoughness: 0.62,
    });
    this.faceMaterial = new THREE.MeshStandardMaterial({
      map: atlas.texture,
      roughness: 0.5,
      metalness: 0,
      envMapIntensity: 0.24,
    });
    this.backGeometry = makeFaceGeometry(atlas, TileSpecialFace.Back);
    this.backGeometry.rotateY(Math.PI);
    this.shadowGeometry = new THREE.PlaneGeometry(TILE.w * 1.32, TILE.h * 1.32);
    this.shadowGeometry.rotateX(-Math.PI / 2);
    // 所有牌的落影共用一份材质，避免每张牌克隆一份材质增加状态切换与内存
    this.shadowMaterial = new THREE.MeshBasicMaterial({
      map: shadowTexture,
      transparent: true,
      depthWrite: false,
      opacity: 0.7,
      color: 0xffffff,
    });
  }

  faceGeometry(face: string): THREE.BufferGeometry {
    let geo = this.faceGeometries.get(face);
    if (!geo) {
      geo = makeFaceGeometry(this.atlas, face);
      this.faceGeometries.set(face, geo);
    }
    return geo;
  }

  /** 听牌置灰材质：全局共享，按需创建 */
  dimMaterials(): { body: THREE.MeshStandardMaterial; face: THREE.MeshStandardMaterial } {
    if (!this.dimBodyMaterial) {
      this.dimBodyMaterial = this.bodyMaterial.clone();
      this.dimBodyMaterial.color.set('#807c75');
      this.dimBodyMaterial.roughness = 0.74;
      this.dimFaceMaterial = this.faceMaterial.clone();
      this.dimFaceMaterial.color.set('#7d7d7d');
      this.dimFaceMaterial.roughness = 0.7;
    }
    return { body: this.dimBodyMaterial, face: this.dimFaceMaterial! };
  }

  dispose(): void {
    this.bodyGeometry.dispose();
    this.bodyMaterial.dispose();
    this.faceMaterial.dispose();
    this.backGeometry.dispose();
    this.shadowGeometry.dispose();
    this.shadowMaterial.dispose();
    this.dimBodyMaterial?.dispose();
    this.dimFaceMaterial?.dispose();
    for (const geo of this.faceGeometries.values()) geo.dispose();
    this.faceGeometries.clear();
  }
}

const ZERO_SHADOW_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);
const SHADOW_Y = 0.015;

/**
 * 全部牌的落影共用一次实例化绘制：静态牌数量上百张，逐张 Mesh 会产生上百次 draw call。
 * 每张牌只更新自己的实例矩阵（位置 + 缩放），视觉与共享透明材质方案一致。
 */
export class TileShadowBatch {
  readonly mesh: THREE.InstancedMesh;
  private readonly capacity: number;
  private readonly freeSlots: number[] = [];
  private nextSlot = 0;
  private readonly matrix = new THREE.Matrix4();

  constructor(assets: TileAssets, capacity = 512) {
    this.capacity = capacity;
    this.mesh = new THREE.InstancedMesh(assets.shadowGeometry, assets.shadowMaterial, capacity);
    this.mesh.name = 'tile-shadows';
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // 实例分布在牌桌各处，且初始包含未使用的零矩阵槽位，避免视锥误裁剪
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    for (let i = 0; i < capacity; i += 1) {
      this.mesh.setMatrixAt(i, ZERO_SHADOW_MATRIX);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  allocate(): number {
    const slot = this.freeSlots.pop() ?? this.nextSlot++;
    if (slot >= this.capacity) {
      throw new Error('牌影实例槽位不足');
    }
    return slot;
  }

  update(slot: number, x: number, z: number, scale: number): void {
    this.matrix.makeScale(scale, 1, scale);
    this.matrix.setPosition(x, SHADOW_Y, z);
    this.mesh.setMatrixAt(slot, this.matrix);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  release(slot: number): void {
    this.mesh.setMatrixAt(slot, ZERO_SHADOW_MATRIX);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.freeSlots.push(slot);
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.dispose();
  }
}

export interface TingMarkerAssets {
  diamondGeometry: THREE.BufferGeometry;
  diamondMaterial: THREE.MeshPhysicalMaterial;
  outlineMaterial: THREE.MeshBasicMaterial;
  sparkleTexture: THREE.Texture;
  haloTexture: THREE.Texture;
}

const TING_DIAMOND_SCALE_XZ = 0.62;
const TING_DIAMOND_SCALE_Y = 1.55;

interface TingSparkleSeed {
  x: number;
  y: number;
  z: number;
  size: number;
  speed: number;
  phase: number;
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
}

export function createTingMarkerAssets(sparkleTexture: THREE.Texture, haloTexture: THREE.Texture): TingMarkerAssets {
  return {
    diamondGeometry: new THREE.OctahedronGeometry(0.08, 0),
    diamondMaterial: new THREE.MeshPhysicalMaterial({
      color: '#f6c24c',
      emissive: '#a85c08',
      emissiveIntensity: 0.22,
      metalness: 0.28,
      roughness: 0.34,
      clearcoat: 0.35,
      clearcoatRoughness: 0.2,
      envMapIntensity: 0.8,
      flatShading: true,
      transparent: false,
      opacity: 1,
      depthTest: false,
    }),
    outlineMaterial: new THREE.MeshBasicMaterial({
      color: '#3b2409',
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
    }),
    sparkleTexture,
    haloTexture,
  };
}

export function disposeTingMarkerAssets(assets: TingMarkerAssets): void {
  assets.diamondGeometry.dispose();
  assets.diamondMaterial.dispose();
  assets.outlineMaterial.dispose();
  assets.sparkleTexture.dispose();
  assets.haloTexture.dispose();
}

/** 打出一张即可听牌的手牌上的细长立体菱形标识（挂在牌视图根节点下随牌移动） */
export class TingDiscardMarker {
  readonly group: THREE.Group;
  private readonly diamond: THREE.Mesh;
  private readonly haloMaterial: THREE.SpriteMaterial;
  private readonly glow: THREE.Sprite;
  private readonly glowMaterial: THREE.SpriteMaterial;
  private readonly sparkles: TingSparkleSeed[] = [];
  private readonly phase: number;
  private readonly basePosition = new THREE.Vector3();
  private age = 0;

  constructor(assets: TingMarkerAssets, phase: number) {
    this.phase = phase;
    this.group = new THREE.Group();
    this.group.name = 'ting-discard-marker';
    this.group.scale.setScalar(0.001);

    // 柔和底托 + 偏移投影：轻量阴影避免菱形与背景融为一体，同时不过度发黑
    this.haloMaterial = new THREE.SpriteMaterial({
      map: assets.haloTexture,
      color: '#1a1007',
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      toneMapped: false,
    });
    const halo = new THREE.Sprite(this.haloMaterial);
    halo.position.set(0, 0, -0.014);
    halo.scale.setScalar(0.34);
    halo.renderOrder = 4;
    this.group.add(halo);
    const castShadow = new THREE.Sprite(this.haloMaterial);
    castShadow.position.set(0.022, -0.038, -0.018);
    castShadow.scale.setScalar(0.22);
    castShadow.renderOrder = 3;
    this.group.add(castShadow);

    // 深色描边轮廓，让菱形看起来更实心、不透明
    const outline = new THREE.Mesh(assets.diamondGeometry, assets.outlineMaterial);
    outline.scale.set(
      TING_DIAMOND_SCALE_XZ * 1.22,
      TING_DIAMOND_SCALE_Y * 1.16,
      TING_DIAMOND_SCALE_XZ * 1.22,
    );
    outline.renderOrder = 5;
    this.group.add(outline);

    this.diamond = new THREE.Mesh(assets.diamondGeometry, assets.diamondMaterial);
    this.diamond.scale.set(TING_DIAMOND_SCALE_XZ, TING_DIAMOND_SCALE_Y, TING_DIAMOND_SCALE_XZ);
    this.diamond.renderOrder = 6;
    this.group.add(this.diamond);

    // 柔和光晕（低透明度，只做轻微呼吸，不抢眼）
    this.glowMaterial = new THREE.SpriteMaterial({
      map: assets.sparkleTexture,
      color: '#ffe6b0',
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.glow = new THREE.Sprite(this.glowMaterial);
    this.glow.position.set(0, 0, 0.012);
    this.glow.scale.setScalar(0.32);
    this.glow.renderOrder = 7;
    this.group.add(this.glow);

    // 少量柔和星芒，在菱形尖端轻微闪烁
    const seeds = [
      { x: 0.036, y: 0.122, z: 0.03, size: 0.12, speed: 1.9, phase: 0.3 },
      { x: -0.03, y: -0.098, z: 0.03, size: 0.09, speed: 2.4, phase: 2.1 },
    ];
    for (const seed of seeds) {
      const material = new THREE.SpriteMaterial({
        map: assets.sparkleTexture,
        color: '#fff3cc',
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      });
      const sprite = new THREE.Sprite(material);
      sprite.position.set(seed.x, seed.y, seed.z);
      sprite.scale.setScalar(seed.size);
      sprite.renderOrder = 8;
      this.group.add(sprite);
      this.sparkles.push({ ...seed, sprite, material });
    }
  }

  setBasePosition(x: number, y: number, z: number): void {
    this.basePosition.set(x, y, z);
    this.group.position.copy(this.basePosition);
  }

  update(dt: number, elapsed: number): void {
    this.age = Math.min(0.3, this.age + dt);
    const k = this.age / 0.3;
    const c1 = 1.70158;
    const c3 = c1 + 1;
    const pop = k >= 1 ? 1 : 1 + c3 * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2);
    const t = elapsed + this.phase;
    this.group.scale.setScalar(Math.max(0.001, pop));
    this.group.position.set(
      this.basePosition.x,
      this.basePosition.y,
      this.basePosition.z + Math.sin(t * 1.7) * 0.012,
    );
    this.diamond.rotation.y = t * 0.85;
    this.diamond.rotation.x = Math.sin(t * 1.1) * 0.07;

    this.glowMaterial.opacity = 0.24 + Math.sin(t * 1.8) * 0.09;
    this.glow.scale.setScalar(0.3 + Math.sin(t * 1.6) * 0.025);
    this.glowMaterial.rotation = t * 0.25;

    for (const s of this.sparkles) {
      const wave = Math.sin(t * s.speed + s.phase);
      const twinkle = Math.max(0, wave);
      const pulse = twinkle * twinkle * twinkle;
      s.material.opacity = 0.08 + pulse * 0.5;
      s.sprite.scale.setScalar(s.size * (0.55 + pulse * 0.55));
      s.material.rotation = t * 0.7 + s.phase;
    }
  }

  dispose(): void {
    this.group.removeFromParent();
    this.haloMaterial.dispose();
    this.glowMaterial.dispose();
    for (const s of this.sparkles) s.material.dispose();
    this.sparkles.length = 0;
  }
}

export class TileView {
  readonly id: string;
  readonly root: THREE.Group;
  readonly hitMeshes: THREE.Mesh[];

  private readonly body: THREE.Mesh;
  private readonly faceMesh: THREE.Mesh;
  private readonly backMesh: THREE.Mesh;
  private readonly assets: TileAssets;
  private readonly shadowBatch: TileShadowBatch;
  private readonly shadowSlot: number;

  private tween: TweenState | null = null;
  private flipFaceKey: string | null = null;
  private faceKey = '';
  private dimmed = false;
  dragging = false;

  constructor(id: string, assets: TileAssets, faceKey: string, faceUp: boolean, shadowBatch: TileShadowBatch) {
    this.id = id;
    this.assets = assets;
    this.shadowBatch = shadowBatch;
    this.shadowSlot = shadowBatch.allocate();
    this.root = new THREE.Group();
    this.root.name = `tile:${id}`;

    this.body = new THREE.Mesh(assets.bodyGeometry, assets.bodyMaterial);
    this.body.userData.tileId = id;

    this.faceMesh = new THREE.Mesh(assets.faceGeometry(faceKey), assets.faceMaterial);
    this.faceMesh.position.z = TILE.d / 2 + 0.004;
    this.faceMesh.userData.tileId = id;

    this.backMesh = new THREE.Mesh(assets.backGeometry, assets.faceMaterial);
    this.backMesh.position.z = -TILE.d / 2 - 0.004;
    this.backMesh.userData.tileId = id;

    this.root.add(this.body, this.faceMesh, this.backMesh);
    this.hitMeshes = [this.body, this.faceMesh, this.backMesh];

    this.setFace(faceKey, faceUp);
    this.syncShadow();
  }

  setFace(faceKey: string, faceUp: boolean): void {
    if (faceKey !== this.faceKey) {
      this.faceKey = faceKey;
      this.faceMesh.geometry = this.assets.faceGeometry(faceKey);
    }
    this.faceMesh.visible = faceUp;
    this.backMesh.visible = !faceUp;
  }

  /** 切换置灰状态（用于已听牌后手牌禁用表现） */
  setDimmed(dimmed: boolean): void {
    if (this.dimmed === dimmed) return;
    this.dimmed = dimmed;
    if (dimmed) {
      const dim = this.assets.dimMaterials();
      this.body.material = dim.body;
      this.faceMesh.material = dim.face;
      this.backMesh.material = dim.face;
    } else {
      this.body.material = this.assets.bodyMaterial;
      this.faceMesh.material = this.assets.faceMaterial;
      this.backMesh.material = this.assets.faceMaterial;
    }
  }

  snap(target: TileTransform): void {
    this.tween = null;
    this.flipFaceKey = null;
    this.root.position.copy(target.position);
    this.root.quaternion.copy(target.quaternion);
    this.root.scale.setScalar(target.scale);
    this.syncShadow();
  }

  /** 翻牌亮牌：当前背面朝上，翻转为正面朝上（过半时切换为真实牌面） */
  revealTo(faceKey: string, target: TileTransform, opts: AnimateOptions = {}): void {
    this.flipFaceKey = faceKey;
    this.tween = {
      fromPos: this.root.position.clone(),
      toPos: target.position.clone(),
      fromQuat: this.root.quaternion.clone(),
      toQuat: target.quaternion.clone(),
      fromScale: this.root.scale.x || 0.001,
      toScale: target.scale,
      t: 0,
      dur: opts.duration ?? 0.42,
      delay: opts.delay ?? 0,
      arc: opts.arc ?? 0.14,
      onDone: opts.onDone,
    };
  }

  animateTo(target: TileTransform, opts: AnimateOptions = {}): void {
    const duration = opts.duration ?? 0.34;
    this.flipFaceKey = null;
    this.tween = {
      fromPos: this.root.position.clone(),
      toPos: target.position.clone(),
      fromQuat: this.root.quaternion.clone(),
      toQuat: target.quaternion.clone(),
      fromScale: this.root.scale.x || 0.001,
      toScale: target.scale,
      t: 0,
      dur: duration,
      delay: opts.delay ?? 0,
      arc: opts.arc ?? 0.35,
      onDone: opts.onDone,
    };
  }

  cancelTween(): void {
    this.tween = null;
  }

  /** 推进补间；返回是否仍在播放动画（静止牌无需每帧调用） */
  update(dt: number): boolean {
    const tw = this.tween;
    if (!tw) return false;
    if (tw.delay > 0) {
      tw.delay -= dt;
      this.syncShadow();
      return true;
    }
    tw.t = Math.min(tw.t + dt, tw.dur);
    const k = tw.t / tw.dur;
    if (this.flipFaceKey && k >= 0.5) {
      const faceKey = this.flipFaceKey;
      this.flipFaceKey = null;
      this.setFace(faceKey, true);
    }
    const e = easeSmooth(k);
    this.root.position.lerpVectors(tw.fromPos, tw.toPos, e);
    this.root.position.y += Math.sin(k * Math.PI) * tw.arc;
    this.root.quaternion.slerpQuaternions(tw.fromQuat, tw.toQuat, e);
    const s = THREE.MathUtils.lerp(tw.fromScale, tw.toScale, e);
    this.root.scale.setScalar(Math.max(0.001, s));
    if (k >= 1) {
      this.root.position.copy(tw.toPos);
      this.root.quaternion.copy(tw.toQuat);
      this.root.scale.setScalar(tw.toScale);
      const done = tw.onDone;
      this.tween = null;
      done?.();
    }
    this.syncShadow();
    return this.tween !== null;
  }

  isAnimating(): boolean {
    return this.tween !== null;
  }

  /** 同步落影位置与大小（共享实例化绘制下仅更新自身实例矩阵） */
  syncShadow(): void {
    const p = this.root.position;
    const lift = THREE.MathUtils.clamp(p.y - 0.1, 0, 1.4);
    const scaleBase = this.root.scale.x || 1;
    const s = scaleBase * (1 + lift * 0.24);
    this.shadowBatch.update(this.shadowSlot, p.x, p.z, s);
  }

  dispose(): void {
    this.root.removeFromParent();
    this.shadowBatch.release(this.shadowSlot);
  }
}

export { roundedRectShape };
