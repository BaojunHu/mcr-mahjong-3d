import * as THREE from 'three';
import { COLORS, TABLE, TILE } from '../config';
import { FeltTheme, RoundPhase, TileSpecialFace, TileZone, Wind } from '../net/enums';
import type { GameSnapshot } from '../net/protocol';
import {
  buildRenderModel,
  getRevealSizePercent,
  getRiverSizePercent,
  getViewerHandTiltDeg,
  playAreaFramePoints,
  playerYaw,
  seatHandOrigin,
  seatSideTagAnchor,
  setRevealSizePercent,
  setRiverSizePercent,
  setViewerHandTiltDeg,
  VIEWER_DISCARD_ZONE,
  viewerHandCenter,
  viewerTableRightEdge,
  wallDrawOrigin,
} from './LayoutService';
import type { TilePlacement } from './LayoutService';
import { roundedRectShape, TileAssets, TileView } from './TileView';
import type { TileTransform } from './TileView';
import {
  canvasLocalSize,
  canvasLocalToViewportPoint,
  viewportPointToCanvasLocal,
} from '../ui/screenOrientation';
import {
  buildEnvironment,
  createCenterPlateTexture,
  createDropZoneTexture,
  createFeltTexture,
  createGlowTexture,
  createShadowTexture,
  createTileAtlas,
  createWoodTexture,
} from './textures';

export interface SceneInteraction {
  selectableIds: Set<string>;
  draggableIds: Set<string>;
  selectedId: string | null;
}

export interface SceneCallbacks {
  onTileTap?: (tileId: string) => void;
  onTableTap?: () => void;
  onDiscardDrop?: (tileId: string) => void;
}

const SEAT_WINDS: readonly Wind[] = [Wind.East, Wind.South, Wind.West, Wind.North];
const DEFAULT_CAMERA_ELEVATION_DEG = 40;
const DEFAULT_CAMERA_ELEVATION = THREE.MathUtils.degToRad(DEFAULT_CAMERA_ELEVATION_DEG);

export class GameScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;

  private readonly canvas: HTMLCanvasElement;
  private readonly tilesGroup: THREE.Group;
  private readonly shadowParent: THREE.Group;
  private readonly assets: TileAssets;
  private readonly views = new Map<string, TileView>();
  private readonly targets = new Map<string, TileTransform>();
  private readonly placements = new Map<string, TilePlacement>();

  private snapshot: GameSnapshot | null = null;
  private interaction: SceneInteraction = {
    selectableIds: new Set(),
    draggableIds: new Set(),
    selectedId: null,
  };
  private callbacks: SceneCallbacks = {};
  /** 调试用：覆盖镜头视线与桌面的倾角（弧度）；null 表示随屏幕比例自动 */
  private cameraElevationOverride: number | null = null;

  private selectionRing: THREE.Mesh;
  private selectionRingMat: THREE.MeshBasicMaterial;
  private dropHint: THREE.Mesh;
  private dropHintMat: THREE.MeshBasicMaterial;

  private readonly discardMarker: THREE.Group;
  private readonly discardCone: THREE.Mesh;
  private readonly discardRing: THREE.Mesh;
  private readonly discardRingMat: THREE.MeshBasicMaterial;
  private markerTileId: string | null = null;
  private markerPop = 0;

  private previewTileIds: string[] = [];

  private centerMat: THREE.MeshStandardMaterial;
  private centerPlateBody: THREE.Mesh | null = null;
  private centerPlateSurface: THREE.Mesh | null = null;
  private centerKey = '';
  private feltMaterial: THREE.MeshStandardMaterial | null = null;
  private feltTheme: FeltTheme = FeltTheme.Indigo;
  /** 玩家个人桌布覆盖（仅本机生效）；为空时跟随房间配置 */
  private feltThemeOverride: FeltTheme | null = null;
  private feltKey = '';
  private feltLabels: Array<string | null> = [null, null, null, null];

  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private pointerDown: {
    pointerId: number;
    x: number;
    y: number;
    tileId: string | null;
    dragging: boolean;
  } | null = null;
  private drag: {
    tileId: string;
    view: TileView;
    home: TileTransform;
  } | null = null;

  private lastTime = performance.now();
  private elapsed = 0;
  private disposed = false;
  private resizeObserver: ResizeObserver | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.setClearColor(COLORS.horizon, 1);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(COLORS.horizon);
    this.scene.fog = new THREE.Fog(COLORS.horizon, 15, 38);

    this.camera = new THREE.PerspectiveCamera(34, 1, 0.1, 90);

    const env = buildEnvironment(this.renderer);
    this.scene.environment = env;

    this.buildLights();
    this.buildSkyAndFloor();
    this.buildTable();

    const atlas = createTileAtlas();
    const shadowTexture = createShadowTexture();
    this.assets = new TileAssets(atlas, shadowTexture);

    this.tilesGroup = new THREE.Group();
    this.tilesGroup.name = 'tiles';
    this.shadowParent = new THREE.Group();
    this.shadowParent.name = 'tile-shadows';
    this.scene.add(this.shadowParent, this.tilesGroup);

    // 选中光环
    const glowTexture = createGlowTexture();
    this.selectionRingMat = new THREE.MeshBasicMaterial({
      map: glowTexture,
      transparent: true,
      depthWrite: false,
      opacity: 0.9,
    });
    this.selectionRing = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.84), this.selectionRingMat);
    this.selectionRing.rotation.x = -Math.PI / 2;
    this.selectionRing.position.y = 0.019;
    this.selectionRing.renderOrder = 3;
    this.selectionRing.visible = false;
    this.scene.add(this.selectionRing);

    // 出牌区提示
    const dropTexture = createDropZoneTexture();
    this.dropHintMat = new THREE.MeshBasicMaterial({
      map: dropTexture,
      transparent: true,
      depthWrite: false,
      opacity: 0.0,
    });
    this.dropHint = new THREE.Mesh(new THREE.PlaneGeometry(3.55, 2.28), this.dropHintMat);
    this.dropHint.rotation.x = -Math.PI / 2;
    this.dropHint.position.set(0, 0.017, 1.86);
    this.dropHint.renderOrder = 2;
    this.dropHint.visible = false;
    this.scene.add(this.dropHint);

    // 最近打出牌的悬浮圆锥指针 + 地面光环
    this.discardMarker = new THREE.Group();
    this.discardMarker.visible = false;
    const coneGeo = new THREE.ConeGeometry(0.115, 0.3, 24);
    coneGeo.rotateX(Math.PI);
    const coneMat = new THREE.MeshStandardMaterial({
      color: '#ffb347',
      emissive: '#ff8a4c',
      emissiveIntensity: 0.6,
      roughness: 0.3,
      metalness: 0.15,
      envMapIntensity: 0.7,
    });
    this.discardCone = new THREE.Mesh(coneGeo, coneMat);
    this.discardCone.position.y = 0.9;
    this.discardCone.renderOrder = 5;
    this.discardRingMat = new THREE.MeshBasicMaterial({
      map: createGlowTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.8,
      color: '#ffd08a',
    });
    this.discardRing = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.92), this.discardRingMat);
    this.discardRing.rotation.x = -Math.PI / 2;
    this.discardRing.position.y = 0.021;
    this.discardRing.renderOrder = 4;
    this.discardMarker.add(this.discardCone, this.discardRing);
    this.scene.add(this.discardMarker);

    // 中央方形风向盘
    this.centerMat = new THREE.MeshStandardMaterial({
      roughness: 0.5,
      metalness: 0.04,
      envMapIntensity: 0.35,
      transparent: true,
      alphaTest: 0.02,
    });
    const plateSize = TABLE.plateSize;
    const plateShape = roundedRectShape(plateSize, plateSize, 0.1);
    const plateGeo = new THREE.ExtrudeGeometry(plateShape, {
      depth: 0.032,
      bevelEnabled: true,
      bevelThickness: 0.01,
      bevelSize: 0.01,
      bevelSegments: 2,
      curveSegments: 10,
    });
    plateGeo.rotateX(-Math.PI / 2);
    const plateBody = new THREE.Mesh(
      plateGeo,
      new THREE.MeshStandardMaterial({
        color: '#cbd4c0',
        roughness: 0.55,
        metalness: 0.02,
        envMapIntensity: 0.25,
      }),
    );
    plateBody.position.y = 0.018;
    plateBody.renderOrder = 0;
    this.scene.add(plateBody);
    this.centerPlateBody = plateBody;
    const centerPlate = new THREE.Mesh(new THREE.PlaneGeometry(plateSize, plateSize), this.centerMat);
    centerPlate.rotation.x = -Math.PI / 2;
    centerPlate.position.set(0, 0.066, 0);
    centerPlate.renderOrder = 1;
    this.scene.add(centerPlate);
    this.centerPlateSurface = centerPlate;

    this.bindPointer();
    this.bindResize();
    this.resize();
    requestAnimationFrame(this.frame);
  }

  private buildLights(): void {
    const hemi = new THREE.HemisphereLight('#fffaf0', '#a8c8b8', 0.55);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight('#fff0d8', 1.35);
    key.position.set(-4, 8, 5);
    this.scene.add(key);

    const rim = new THREE.DirectionalLight('#d8ecff', 0.45);
    rim.position.set(5, 4, -6);
    this.scene.add(rim);

    const fill = new THREE.DirectionalLight('#ffe9d2', 0.28);
    fill.position.set(0.5, 5, 8);
    this.scene.add(fill);
  }

  private buildSkyAndFloor(): void {
    const skyGeo = new THREE.SphereGeometry(62, 32, 16);
    const horizon = new THREE.Color(COLORS.horizon);
    const zenith = new THREE.Color(COLORS.zenith);
    const colors: number[] = [];
    const pos = skyGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) / 62;
      const c = horizon.clone().lerp(zenith, Math.pow(Math.max(0, y), 0.55));
      colors.push(c.r, c.g, c.b);
    }
    skyGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    const sky = new THREE.Mesh(
      skyGeo,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.BackSide,
        fog: false,
        depthWrite: false,
      }),
    );
    sky.renderOrder = -10;
    this.scene.add(sky);

    const floorMat = new THREE.MeshStandardMaterial({
      color: '#d2e9e1',
      roughness: 1,
      metalness: 0,
      envMapIntensity: 0.15,
    });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(90, 90), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.42;
    this.scene.add(floor);

    // 桌底柔和接触阴影
    const shadowTex = createShadowTexture();
    const tableShadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.55,
    });
    const tableShadow = new THREE.Mesh(new THREE.PlaneGeometry(11.2, 11.2), tableShadowMat);
    tableShadow.rotation.x = -Math.PI / 2;
    tableShadow.position.y = -0.411;
    tableShadow.renderOrder = 0;
    this.scene.add(tableShadow);
  }

  private buildTable(): void {
    const woodTex = createWoodTexture();
    woodTex.repeat.set(0.22, 0.22);
    const woodMat = new THREE.MeshStandardMaterial({
      map: woodTex,
      roughness: 0.58,
      metalness: 0.02,
      envMapIntensity: 0.4,
    });

    const slabShape = roundedRectShape(TABLE.size + 0.18, TABLE.size + 0.18, 0.3);
    const slab = new THREE.ExtrudeGeometry(slabShape, {
      depth: 0.3,
      bevelEnabled: true,
      bevelThickness: 0.05,
      bevelSize: 0.055,
      bevelSegments: 4,
      curveSegments: 8,
    });
    slab.rotateX(-Math.PI / 2);
    slab.translate(0, -0.345, 0);
    const slabMesh = new THREE.Mesh(slab, woodMat);
    slabMesh.receiveShadow = false;
    this.scene.add(slabMesh);

    const feltTex = createFeltTexture(this.feltTheme);
    const feltMat = new THREE.MeshStandardMaterial({
      map: feltTex,
      roughness: 0.93,
      metalness: 0,
      envMapIntensity: 0.2,
    });
    this.feltMaterial = feltMat;
    const felt = new THREE.Mesh(new THREE.PlaneGeometry(TABLE.feltSize, TABLE.feltSize), feltMat);
    felt.rotation.x = -Math.PI / 2;
    felt.position.y = 0.012;
    this.scene.add(felt);

    // 桌角金属饰件
    const metalMat = new THREE.MeshStandardMaterial({
      color: '#d9b47b',
      metalness: 0.72,
      roughness: 0.32,
      envMapIntensity: 0.9,
    });
    const half = TABLE.size / 2 - 0.05;
    const cornerGeo = new THREE.CylinderGeometry(0.11, 0.13, 0.07, 24);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const stud = new THREE.Mesh(cornerGeo, metalMat);
        stud.position.set(sx * half, 0.035, sz * half);
        this.scene.add(stud);
      }
    }
  }

  private bindResize(): void {
    window.addEventListener('resize', this.resize);
    window.addEventListener('orientationchange', this.resize);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.canvas.parentElement ?? document.body);
    }
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  private onVisibility = (): void => {
    if (!document.hidden) this.lastTime = performance.now();
  };

  private resize = (): void => {
    const el = this.canvas.parentElement ?? document.body;
    const w = Math.max(1, el.clientWidth || window.innerWidth);
    const h = Math.max(1, el.clientHeight || window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.fitCamera();
    this.renderer.render(this.scene, this.camera);
  };

  /** 调试：覆盖视线与桌面倾角（度）；传 null 恢复默认 40° */
  setCameraElevationDeg(deg: number | null): void {
    if (deg === null || !Number.isFinite(deg)) {
      this.cameraElevationOverride = null;
    } else {
      this.cameraElevationOverride = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(deg, 25, 85));
    }
    this.fitCamera();
  }

  /** 当前生效的视线与桌面倾角（度） */
  getCameraElevationDeg(): number {
    const rad = this.cameraElevationOverride ?? DEFAULT_CAMERA_ELEVATION;
    return Math.round(THREE.MathUtils.radToDeg(rad));
  }

  /** 调试：调整自家未公开手牌的倾角（度）；传 null 恢复默认 */
  setHandTiltDeg(deg: number | null): void {
    setViewerHandTiltDeg(deg);
    if (this.snapshot) this.applySnapshot(this.snapshot, this.interaction, false);
    this.fitCamera();
  }

  /** 当前自家未公开手牌倾角（度） */
  getHandTiltDeg(): number {
    return getViewerHandTiltDeg();
  }

  /** 调试：动态调整已打出牌（牌河）大小百分比（50~100，100 为最大牌面）；传 null 恢复默认 100% */
  setRiverSizePercent(percent: number | null): void {
    setRiverSizePercent(percent);
    if (this.snapshot) this.applySnapshot(this.snapshot, this.interaction, false);
  }

  /** 当前已打出牌大小百分比 */
  getRiverSizePercent(): number {
    return getRiverSizePercent();
  }

  /** 调试：调整终局亮牌（对局结束后桌心全部翻开的牌）大小百分比（50~200）；传 null 恢复默认 100% */
  setRevealSizePercent(percent: number | null): void {
    setRevealSizePercent(percent);
    if (this.snapshot) this.applySnapshot(this.snapshot, this.interaction, false);
  }

  /** 当前终局亮牌大小百分比 */
  getRevealSizePercent(): number {
    return getRevealSizePercent();
  }

  private fitCamera(): void {
    const aspect = this.camera.aspect;
    const portrait = aspect < 0.82;
    // 默认 40° 视线倾角；只框住四家手牌，手牌角度/镜头角度变化时实时重新取景
    const fov = portrait ? 42 : 40;
    const elev = this.cameraElevationOverride ?? DEFAULT_CAMERA_ELEVATION;
    const points = playAreaFramePoints();
    const target = new THREE.Vector3(0, 0, 0.15);
    const dir = new THREE.Vector3(0, Math.sin(elev), Math.cos(elev));
    const cam = new THREE.PerspectiveCamera(fov, aspect, 0.1, 90);
    const v = new THREE.Vector3();
    const right = new THREE.Vector3();
    const up = new THREE.Vector3();
    let dist = 12;

    // 预留 UI 遮挡区：底部提示条、左右安全边距；顶部允许对家手牌贴边少量出屏，
    // 以保证对家外侧的桌子远端边完全不可见
    const marginLeft = portrait ? 0.06 : 0.022;
    const marginRight = portrait ? 0.06 : 0.022;
    const marginTop = portrait ? 0.1 : -0.02;
    const marginBottom = portrait ? 0.07 : 0.045;
    const safeMinX = -1 + 2 * marginLeft;
    const safeMaxX = 1 - 2 * marginRight;
    const safeMinY = -1 + 2 * marginBottom;
    const safeMaxY = 1 - 2 * marginTop;

    for (let iter = 0; iter < 24; iter++) {
      cam.position.copy(target).addScaledVector(dir, dist);
      cam.lookAt(target);
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of points) {
        v.copy(p).project(cam);
        minX = Math.min(minX, v.x);
        maxX = Math.max(maxX, v.x);
        minY = Math.min(minY, v.y);
        maxY = Math.max(maxY, v.y);
      }
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const k = Math.max(
        (maxX - minX) / (safeMaxX - safeMinX),
        (maxY - minY) / (safeMaxY - safeMinY),
      );
      const safeCx = (safeMinX + safeMaxX) / 2;
      const safeCy = (safeMinY + safeMaxY) / 2;
      const halfH = Math.tan((fov * Math.PI) / 360) * dist;
      const halfW = halfH * aspect;
      right.setFromMatrixColumn(cam.matrixWorld, 0);
      up.setFromMatrixColumn(cam.matrixWorld, 1);
      target.addScaledVector(right, (cx - safeCx) * halfW);
      target.addScaledVector(up, (cy - safeCy) * halfH);
      dist *= THREE.MathUtils.lerp(1, Math.max(0.02, k), 0.85);
    }

    cam.position.copy(target).addScaledVector(dir, dist);
    cam.lookAt(target);
    this.camera.fov = fov;
    this.camera.position.copy(cam.position);
    this.camera.lookAt(target);
    this.camera.near = 0.1;
    this.camera.far = 90;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();

    // 雾距随相机距离调整：取景更远时避免整个牌桌被雾洗白
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.near = Math.max(10, dist * 0.96);
      this.scene.fog.far = Math.max(36, dist * 2.55);
    }
  }

  /** 设置/清除玩家个人桌布覆盖：设置后快照里的房间桌布不再覆盖本机显示 */
  setFeltThemeOverride(theme: FeltTheme | null): void {
    this.feltThemeOverride = theme;
    if (theme !== null) {
      this.setFeltTheme(theme);
      return;
    }
    const roomTheme = this.snapshot?.roomSettings?.feltTheme;
    if (roomTheme) this.setFeltTheme(roomTheme);
  }

  /** 切换桌布质感主题（供预览与实际对局使用） */
  setFeltTheme(theme: FeltTheme): void {
    if (this.feltTheme === theme) return;
    this.feltTheme = theme;
    this.refreshFeltTexture();
  }

  /** 重新生成桌布贴图（含压印昵称），仅在主题或昵称变化时触发 */
  private refreshFeltTexture(): void {
    const material = this.feltMaterial;
    if (!material) return;
    const key = `${this.feltTheme}:${this.feltLabels.join('\u0001')}`;
    if (key === this.feltKey) return;
    this.feltKey = key;
    const next = createFeltTexture(this.feltTheme, this.feltLabels);
    const old = material.map;
    material.map = next;
    material.needsUpdate = true;
    old?.dispose();
  }

  setCallbacks(callbacks: SceneCallbacks): void {
    this.callbacks = callbacks;
  }

  applySnapshot(snapshot: GameSnapshot, interaction: SceneInteraction, animate = true): void {
    this.snapshot = snapshot;
    this.interaction = interaction;
    this.clearClaimPreview();

    if (this.drag) this.cancelDrag();

    const model = buildRenderModel(snapshot, interaction.selectedId);
    const nextIds = new Set<string>();
    const revealMode = snapshot.remainingWall !== undefined;
    if (this.centerPlateBody) this.centerPlateBody.visible = !revealMode;
    if (this.centerPlateSurface) this.centerPlateSurface.visible = !revealMode;
    const revealMaxRadius = model.reduce((max, p) => {
      if (p.zone !== TileZone.Wall || !p.faceUp) return max;
      return Math.max(max, Math.hypot(p.position.x, p.position.z));
    }, 0);
    const faceDownQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);

    for (const p of model) {
      nextIds.add(p.id);
      this.placements.set(p.id, p);
      let view = this.views.get(p.id);
      const target: TileTransform = {
        position: p.position.clone(),
        quaternion: p.quaternion.clone(),
        scale: p.scale,
      };

      if (!view) {
        if (p.zone === TileZone.Wall && p.faceUp) {
          // 终局亮牌：剩余牌从背面朝上翻到正面
          view = new TileView(p.id, this.assets, TileSpecialFace.Back, false, this.shadowParent);
          this.views.set(p.id, view);
          this.tilesGroup.add(view.root);
          if (animate) {
            const order = revealMaxRadius > 0 ? Math.hypot(p.position.x, p.position.z) / revealMaxRadius : 0;
            view.snap({
              position: target.position.clone(),
              quaternion: faceDownQuat.clone(),
              scale: target.scale,
            });
            view.revealTo(p.faceKey, target, {
              duration: 0.46,
              delay: 0.04 + order * 0.34,
              arc: 0.16,
            });
          } else {
            view.setFace(p.faceKey, true);
            view.snap(target);
          }
          this.targets.set(p.id, target);
          continue;
        }
        view = new TileView(p.id, this.assets, p.faceKey, p.faceUp, this.shadowParent);
        this.views.set(p.id, view);
        this.tilesGroup.add(view.root);
        const origin = this.originFor(p);
        if (animate && p.zone !== TileZone.Wall) {
          view.root.position.copy(origin);
          view.root.quaternion.copy(p.quaternion);
          view.root.scale.setScalar(p.scale * 0.74);
          const dist = origin.distanceTo(p.position);
          view.animateTo(target, {
            duration: 0.36,
            arc: THREE.MathUtils.clamp(dist * 0.13, 0.18, 0.58),
            delay: p.zone === TileZone.River ? 0.02 : 0,
          });
        } else {
          view.snap(target);
        }
      } else {
        view.setFace(p.faceKey, p.faceUp);
        const prev = this.targets.get(p.id);
        const changed =
          !prev ||
          prev.position.distanceToSquared(target.position) > 1e-6 ||
          prev.quaternion.angleTo(target.quaternion) > 0.002 ||
          Math.abs(prev.scale - target.scale) > 0.002;
        if (changed) {
          if (animate) {
            const dist = view.root.position.distanceTo(target.position);
            view.animateTo(target, {
              duration: p.zone === TileZone.Hand ? 0.26 : 0.34,
              arc: THREE.MathUtils.clamp(dist * 0.1, 0.08, 0.4),
            });
          } else {
            view.snap(target);
          }
        }
      }
      this.targets.set(p.id, target);
    }

    // 回收不再出现的牌
    for (const [id, view] of [...this.views]) {
      if (!nextIds.has(id)) {
        view.dispose();
        this.views.delete(id);
        this.targets.delete(id);
        this.placements.delete(id);
      }
    }

    const viewerDeclaredTing = Boolean(snapshot.declaredTing?.includes(snapshot.viewerId));
    for (const [id, view] of this.views) {
      const placement = this.placements.get(id);
      view.setDimmed(viewerDeclaredTing && placement?.zone === TileZone.Hand);
    }

    this.updateFelt(snapshot);
    this.updateCenter(snapshot);
    this.updateDiscardMarker(snapshot);
    this.updateSelectionAndHint();
  }

  /** 悬浮预览：浮起指定手牌（传空数组取消） */
  setClaimPreview(tileIds: readonly string[]): void {
    const next = [...new Set(tileIds)].filter((id) => this.views.has(id));
    const same =
      next.length === this.previewTileIds.length && next.every((id, index) => id === this.previewTileIds[index]);
    if (same) return;
    const nextSet = new Set(next);
    for (const id of this.previewTileIds) {
      if (nextSet.has(id)) continue;
      const view = this.views.get(id);
      const base = this.targets.get(id);
      if (view && base) view.animateTo(base, { duration: 0.22, arc: 0.04 });
    }
    this.previewTileIds = next;
    next.forEach((id) => {
      const view = this.views.get(id);
      const base = this.targets.get(id);
      if (!view || !base) return;
      const raised: TileTransform = {
        position: base.position.clone().add(new THREE.Vector3(0, 0.28, 0)),
        quaternion: base.quaternion.clone(),
        scale: base.scale * 1.05,
      };
      view.cancelTween();
      view.animateTo(raised, { duration: 0.22, arc: 0.06 });
    });
  }

  clearClaimPreview(): void {
    if (this.previewTileIds.length === 0) return;
    this.setClaimPreview([]);
  }

  private updateDiscardMarker(snapshot: GameSnapshot): void {
    const last = snapshot.lastDiscard;
    const finished = Boolean(snapshot.view.winResult || snapshot.view.drawResult);
    if (!last || finished) {
      this.discardMarker.visible = false;
      this.markerTileId = null;
      return;
    }
    const placement = this.placements.get(last.tileId);
    if (!placement) {
      this.discardMarker.visible = false;
      return;
    }
    if (this.markerTileId !== last.tileId) {
      this.markerTileId = last.tileId;
      this.markerPop = 0;
    }
    this.discardMarker.position.set(placement.position.x, 0, placement.position.z);
    this.discardMarker.rotation.y = playerYaw(snapshot, last.playerId);
    this.discardMarker.visible = true;
  }

  private originFor(p: TilePlacement): THREE.Vector3 {
    if (p.zone === TileZone.Hand) return wallDrawOrigin();
    if (p.zone === TileZone.OtherHand) return wallDrawOrigin();
    if (p.zone === TileZone.Flower) return wallDrawOrigin();
    if (p.zone === TileZone.River && this.snapshot) {
      return seatHandOrigin(this.snapshot, p.ownerId);
    }
    if (p.zone === TileZone.Meld && this.snapshot) {
      return seatHandOrigin(this.snapshot, p.ownerId);
    }
    return p.position.clone();
  }

  private updateCenter(snapshot: GameSnapshot): void {
    const view = snapshot.view;
    const order = view.playerOrder;
    const viewerIdx = Math.max(0, order.indexOf(view.viewerId));
    const dealerIdx = Math.max(0, order.indexOf(view.dealerId));
    // 门风固定按牌桌风位顺序（东、南、西、北），不随庄家变化
    const viewerWind = SEAT_WINDS[viewerIdx] ?? Wind.East;
    const dealerWind = SEAT_WINDS[dealerIdx] ?? Wind.East;
    const activeIdx = order.indexOf(view.activePlayerId);
    const activeWind =
      view.phase !== RoundPhase.Finished && activeIdx >= 0 ? SEAT_WINDS[activeIdx] ?? null : null;
    const key = `${viewerWind}:${activeWind ?? ''}:${dealerWind}`;
    if (key === this.centerKey) return;
    this.centerKey = key;
    const old = this.centerMat.map;
    if (old) old.dispose();
    const tex = createCenterPlateTexture(viewerWind, activeWind, dealerWind);
    this.centerMat.map = tex;
    this.centerMat.needsUpdate = true;
  }

  /** 将各座位昵称压印进桌布贴图，昵称变化时才重新生成 */
  private updateFelt(snapshot: GameSnapshot): void {
    const view = snapshot.view;
    const order = view.playerOrder;
    const viewerIdx = Math.max(0, order.indexOf(view.viewerId));
    const roleByRel = ['你', '下家', '对家', '上家'];
    const labels: Array<string | null> = [null, null, null, null];
    for (let i = 0; i < Math.min(order.length, 4); i += 1) {
      const pid = order[i];
      const rel = (i - viewerIdx + 4) % 4;
      const role = pid === view.viewerId ? '你' : roleByRel[rel] ?? `玩家${i + 1}`;
      const playerName = snapshot.scoreboard?.names[pid]?.trim();
      labels[rel] = playerName || role;
    }
    const theme = this.feltThemeOverride ?? snapshot.roomSettings?.feltTheme ?? this.feltTheme;
    const themeChanged = theme !== this.feltTheme;
    const labelsChanged = labels.some((label, idx) => label !== this.feltLabels[idx]);
    if (!themeChanged && !labelsChanged) return;
    this.feltTheme = theme;
    this.feltLabels = labels;
    this.refreshFeltTexture();
  }

  private updateSelectionAndHint(): void {
    const selectedId = this.interaction.selectedId;
    const placement = selectedId ? this.placements.get(selectedId) : null;
    if (placement && !this.drag) {
      this.selectionRing.visible = true;
      this.selectionRing.position.set(placement.position.x, 0.019, placement.position.z);
      const yaw = this.snapshot ? playerYaw(this.snapshot, placement.ownerId) : 0;
      this.selectionRing.rotation.set(-Math.PI / 2, 0, -yaw);
    } else {
      this.selectionRing.visible = false;
    }
    const canShowDrop =
      this.interaction.draggableIds.size > 0 && (selectedId !== null || this.drag !== null);
    this.dropHint.visible = canShowDrop;
    if (canShowDrop) this.dropHintMat.opacity = 0.9;
  }

  private clientToNdc(clientX: number, clientY: number): void {
    const local = viewportPointToCanvasLocal(this.canvas, clientX, clientY);
    this.pointer.set(
      (local.x / local.width) * 2 - 1,
      -(local.y / local.height) * 2 + 1,
    );
  }

  private rayAt(clientX: number, clientY: number): THREE.Raycaster {
    this.clientToNdc(clientX, clientY);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    return this.raycaster;
  }

  private rayToGround(clientX: number, clientY: number, y: number): THREE.Vector3 | null {
    const ray = this.rayAt(clientX, clientY).ray;
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -y);
    const out = new THREE.Vector3();
    return ray.intersectPlane(plane, out);
  }

  private pickTile(clientX: number, clientY: number): string | null {
    const meshes: THREE.Mesh[] = [];
    for (const id of this.interaction.selectableIds) {
      const view = this.views.get(id);
      if (!view) continue;
      for (const mesh of view.hitMeshes) {
        if (mesh.visible && mesh.parent?.visible !== false) meshes.push(mesh);
      }
    }
    if (meshes.length) {
      const hits = this.rayAt(clientX, clientY).intersectObjects(meshes, false);
      if (hits.length > 0) {
        const id = hits[0].object.userData.tileId as string | undefined;
        if (id) return id;
      }
    }
    // 屏幕空间兜底：触摸时更容易点中小牌
    const localSize = canvasLocalSize(this.canvas);
    let best: string | null = null;
    let bestDist = 34;
    const v = new THREE.Vector3();
    for (const id of this.interaction.selectableIds) {
      const view = this.views.get(id);
      if (!view) continue;
      v.copy(view.root.position).project(this.camera);
      const localX = ((v.x + 1) / 2) * localSize.width;
      const localY = ((1 - v.y) / 2) * localSize.height;
      const point = canvasLocalToViewportPoint(this.canvas, localX, localY);
      const d = Math.hypot(point.x - clientX, point.y - clientY);
      if (d < bestDist) {
        bestDist = d;
        best = id;
      }
    }
    return best;
  }

  private bindPointer(): void {
    this.canvas.style.touchAction = 'none';
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerCancel);
    this.canvas.addEventListener('lostpointercapture', this.onPointerCancel);
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private onPointerDown = (ev: PointerEvent): void => {
    if (ev.button !== undefined && ev.button > 0) return;
    if (!ev.isPrimary) return;
    if (this.pointerDown) return;
    const tileId = this.pickTile(ev.clientX, ev.clientY);
    this.pointerDown = {
      pointerId: ev.pointerId,
      x: ev.clientX,
      y: ev.clientY,
      tileId,
      dragging: false,
    };
    try {
      this.canvas.setPointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
    ev.preventDefault();
  };

  private onPointerMove = (ev: PointerEvent): void => {
    const down = this.pointerDown;
    if (!down || down.pointerId !== ev.pointerId) {
      const hit = this.pickTile(ev.clientX, ev.clientY);
      this.canvas.style.cursor = hit ? 'pointer' : 'default';
      return;
    }
    if (!down.dragging) {
      const moved = Math.hypot(ev.clientX - down.x, ev.clientY - down.y);
      if (moved > 7 && down.tileId && this.interaction.draggableIds.has(down.tileId)) {
        const view = this.views.get(down.tileId);
        const target = this.targets.get(down.tileId);
        if (view && target) {
          down.dragging = true;
          view.cancelTween();
          view.dragging = true;
          this.drag = {
            tileId: down.tileId,
            view,
            home: {
              position: target.position.clone(),
              quaternion: target.quaternion.clone(),
              scale: target.scale,
            },
          };
          this.selectionRing.visible = false;
          this.dropHint.visible = true;
          this.dropHintMat.opacity = 0.9;
          this.canvas.style.cursor = 'grabbing';
        }
      }
    }
    if (this.drag) {
      const hit = this.rayToGround(ev.clientX, ev.clientY, 0.44);
      if (hit) {
        this.drag.view.root.position.set(hit.x, 0.44, hit.z);
        this.drag.view.root.quaternion.copy(this.drag.home.quaternion);
        this.drag.view.root.scale.setScalar(this.drag.home.scale * 1.04);
      }
      ev.preventDefault();
    }
  };

  private onPointerUp = (ev: PointerEvent): void => {
    const down = this.pointerDown;
    if (!down || down.pointerId !== ev.pointerId) return;
    this.pointerDown = null;

    if (this.drag) {
      const drag = this.drag;
      const tileId = drag.tileId;
      this.drag = null;
      drag.view.dragging = false;
      this.canvas.style.cursor = 'default';
      if (drag.view.root.visible) {
        const ground = this.rayToGround(ev.clientX, ev.clientY, 0.05);
        const inZone =
          ground &&
          ground.x >= VIEWER_DISCARD_ZONE.xMin &&
          ground.x <= VIEWER_DISCARD_ZONE.xMax &&
          ground.z >= VIEWER_DISCARD_ZONE.zMin &&
          ground.z <= VIEWER_DISCARD_ZONE.zMax;
        if (inZone && this.interaction.draggableIds.has(tileId)) {
          this.dropHint.visible = false;
          this.callbacks.onDiscardDrop?.(tileId);
          return;
        }
      }
      // 非法落点：回弹
      drag.view.animateTo(drag.home, { duration: 0.22, arc: 0.12 });
      this.updateSelectionAndHint();
      return;
    }

    const moved = Math.hypot(ev.clientX - down.x, ev.clientY - down.y);
    if (moved <= 7) {
      if (down.tileId) this.callbacks.onTileTap?.(down.tileId);
      else this.callbacks.onTableTap?.();
    }
  };

  private onPointerCancel = (ev: PointerEvent): void => {
    const down = this.pointerDown;
    if (!down || down.pointerId !== ev.pointerId) return;
    this.pointerDown = null;
    this.cancelDrag();
  };

  private cancelDrag(): void {
    if (!this.drag) return;
    const drag = this.drag;
    this.drag = null;
    drag.view.dragging = false;
    drag.view.animateTo(drag.home, { duration: 0.2, arc: 0.1 });
    this.canvas.style.cursor = 'default';
    this.updateSelectionAndHint();
  }

  /** 手牌被选中后从外部触发拖拽取消等辅助操作 */
  setSelected(id: string | null): void {
    this.interaction = { ...this.interaction, selectedId: id };
    this.updateSelectionAndHint();
  }

  private frame = (now: number): void => {
    if (this.disposed) return;
    requestAnimationFrame(this.frame);
    const dt = Math.min(Math.max((now - this.lastTime) / 1000, 0), 0.05);
    this.lastTime = now;
    if (document.hidden) return;
    this.elapsed += dt;

    for (const view of this.views.values()) view.update(dt);

    if (this.selectionRing.visible) {
      const pulse = 0.72 + Math.sin(this.elapsed * 4.2) * 0.18;
      this.selectionRingMat.opacity = pulse;
      const s = 1 + Math.sin(this.elapsed * 3.1) * 0.025;
      this.selectionRing.scale.setScalar(s);
    }
    if (this.dropHint.visible) {
      this.dropHintMat.opacity = 0.72 + Math.sin(this.elapsed * 3.2) * 0.16;
    }
    this.updateDiscardMarkerAnimation(dt);

    this.renderer.render(this.scene, this.camera);
  };

  private updateDiscardMarkerAnimation(dt: number): void {
    if (!this.discardMarker.visible) return;
    this.markerPop = Math.min(1, this.markerPop + dt * 3.2);
    const drop = 1 - Math.pow(1 - this.markerPop, 3);
    this.discardCone.position.y = 0.78 + (1 - drop) * 0.6 + Math.sin(this.elapsed * 3) * 0.055;
    this.discardCone.rotation.z = Math.sin(this.elapsed * 5.2) * 0.2 * (1 - this.markerPop * 0.45);
    this.discardCone.rotation.y = Math.sin(this.elapsed * 2.7) * 0.45;
    this.discardRingMat.opacity = 0.58 + Math.sin(this.elapsed * 3.4) * 0.18 + (1 - drop) * 0.22;
    const s = 0.95 + Math.sin(this.elapsed * 3.4) * 0.055 + (1 - drop) * 0.22;
    this.discardRing.scale.setScalar(s);
  }

  /** 测试与自动化用的确定性推进 */
  advance(seconds: number, fps = 60): void {
    const steps = Math.max(1, Math.round(seconds * fps));
    for (let i = 0; i < steps; i++) {
      for (const view of this.views.values()) view.update(1 / fps);
      this.elapsed += 1 / fps;
      this.updateDiscardMarkerAnimation(1 / fps);
    }
    this.renderer.render(this.scene, this.camera);
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  getTileIds(): string[] {
    return [...this.views.keys()];
  }

  getPlacements(): TilePlacement[] {
    return [...this.placements.values()];
  }

  takeScreenshotDataUrl(): string {
    this.renderer.render(this.scene, this.camera);
    return this.canvas.toDataURL('image/png');
  }

  /** 测试/调试用：把某张牌的屏幕坐标返回出来 */
  getTileClientPosition(tileId: string): { x: number; y: number } | null {
    const view = this.views.get(tileId);
    if (!view) return null;
    const v = view.root.position.clone().project(this.camera);
    const size = canvasLocalSize(this.canvas);
    return canvasLocalToViewportPoint(
      this.canvas,
      ((v.x + 1) / 2) * size.width,
      ((1 - v.y) / 2) * size.height,
    );
  }

  /** 返回某个牌面的 dataURL 缩略图（与 3D 牌面同一张图集） */
  getFaceThumbnail(face: string): string | undefined {
    return this.assets.atlas.thumbnails.get(face);
  }

  /** 自己手牌上方的屏幕锚点，用于悬浮操作卡 */
  getHandAnchorPosition(): { x: number; y: number } {
    const v = new THREE.Vector3(0, 0.12, 2.78).project(this.camera);
    const size = canvasLocalSize(this.canvas);
    return {
      x: ((v.x + 1) / 2) * size.width,
      y: ((1 - v.y) / 2) * size.height,
    };
  }

  /** 自己手牌行中心的屏幕坐标（本地画布坐标），用于右侧听牌按钮与手牌齐平。 */
  getHandRowPosition(): { x: number; y: number } {
    const v = viewerHandCenter().project(this.camera);
    const size = canvasLocalSize(this.canvas);
    return {
      x: ((v.x + 1) / 2) * size.width,
      y: ((1 - v.y) / 2) * size.height,
    };
  }

  /** 自己手牌行左右边界与上边缘屏幕坐标（本地画布坐标），用于操作区摆放。 */
  getHandRowBounds(): { left: number; right: number; top: number } {
    const size = canvasLocalSize(this.canvas);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    const half = TILE.w / 2;
    const topLeft = new THREE.Vector3(-half, TILE.h / 2, TILE.d / 2);
    const topRight = new THREE.Vector3(half, TILE.h / 2, TILE.d / 2);
    for (const placement of this.placements.values()) {
      if (placement.zone !== TileZone.Hand) continue;
      const left = placement.position.clone();
      left.x -= half;
      const right = placement.position.clone();
      right.x += half;
      left.project(this.camera);
      right.project(this.camera);
      const lx = ((left.x + 1) / 2) * size.width;
      const rx = ((right.x + 1) / 2) * size.width;
      minX = Math.min(minX, lx, rx);
      maxX = Math.max(maxX, lx, rx);
      for (const corner of [topLeft, topRight]) {
        const world = corner.clone().applyQuaternion(placement.quaternion).add(placement.position);
        world.project(this.camera);
        const cy = ((1 - world.y) / 2) * size.height;
        minY = Math.min(minY, cy);
      }
    }
    if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minY)) {
      const center = this.getHandRowPosition();
      return { left: center.x, right: center.x, top: center.y };
    }
    return { left: minX, right: maxX, top: minY };
  }

  /** 自己这侧牌桌右外边缘的屏幕坐标（本地画布坐标），用于将听牌控件放在桌外边缘。 */
  getTableRightEdgePosition(): { x: number; y: number } {
    const v = viewerTableRightEdge().project(this.camera);
    const size = canvasLocalSize(this.canvas);
    return {
      x: ((v.x + 1) / 2) * size.width,
      y: ((1 - v.y) / 2) * size.height,
    };
  }

  /** 其他玩家座位一侧的屏幕坐标（对手手牌行远端外侧，用于挂听牌小标识） */
  getSeatTagPosition(playerId: string): { x: number; y: number } | null {
    if (!this.snapshot) return null;
    const v = seatSideTagAnchor(this.snapshot, playerId).project(this.camera);
    const size = canvasLocalSize(this.canvas);
    return {
      x: ((v.x + 1) / 2) * size.width,
      y: ((1 - v.y) / 2) * size.height,
    };
  }

  dispose(): void {
    this.disposed = true;
    window.removeEventListener('resize', this.resize);
    window.removeEventListener('orientationchange', this.resize);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.resizeObserver?.disconnect();
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerCancel);
    this.canvas.removeEventListener('lostpointercapture', this.onPointerCancel);
    for (const view of this.views.values()) view.dispose();
    this.views.clear();
    this.assets.dispose();
    this.renderer.dispose();
  }
}
