import * as THREE from 'three';
import { COLORS, TABLE, TILE } from '../config';
import { debugLog } from '../debug/debugLog';
import { FeltTheme, RoundPhase, TileSpecialFace, TileZone, TingMarkerPlacement, Wind } from '../net/enums';
import type { GameSnapshot } from '../net/protocol';
import {
  buildRenderModel,
  getCenterPlateSizePercent,
  getCenterPlateWorldSize,
  getRevealSizePercent,
  getRiverSizePercent,
  getTingMarkerPlacement,
  getViewerHandTiltDeg,
  playAreaFramePoints,
  playerYaw,
  rollWallDice,
  seatHandOrigin,
  seatSideTagAnchor,
  setCenterPlateSizePercent,
  setRevealSizePercent,
  setRiverSizePercent,
  setTingMarkerPlacement,
  setViewerHandTiltDeg,
  tingMarkerAnchor,
  VIEWER_DISCARD_ZONE,
  viewerHandCenter,
  viewerTableRightEdge,
  wallDrawOrigin,
} from './LayoutService';
import type { TilePlacement } from './LayoutService';
import {
  createTingMarkerAssets,
  disposeTingMarkerAssets,
  roundedRectShape,
  TileAssets,
  TileShadowBatch,
  TileView,
  TingDiscardMarker,
} from './TileView';
import type { TileTransform, TingMarkerAssets } from './TileView';
import {
  canvasLocalSize,
  canvasLocalToViewportPoint,
  viewportPointToCanvasLocal,
} from '../ui/screenOrientation';
import {
  buildEnvironment,
  createCenterPlateTexture,
  createDicePipTexture,
  createDropZoneTexture,
  createFeltTexture,
  createGlowTexture,
  createMoteTexture,
  createSceneryBirdTexture,
  createShadowTexture,
  createSparkleTexture,
  createTileAtlas,
  createWoodTexture,
} from './textures';

export interface SceneInteraction {
  selectableIds: Set<string>;
  draggableIds: Set<string>;
  selectedId: string | null;
  /** 打出一张即可听牌的手牌 ID（牌面显示立体菱形闪光标识） */
  discardTingIds?: ReadonlySet<string>;
}

export interface SceneCallbacks {
  onTileTap?: (tileId: string) => void;
  onTableTap?: () => void;
  onDiscardDrop?: (tileId: string) => void;
}

const SEAT_WINDS: readonly Wind[] = [Wind.East, Wind.South, Wind.West, Wind.North];
const EMPTY_ID_SET: ReadonlySet<string> = new Set<string>();
const DEFAULT_CAMERA_ELEVATION_DEG = 40;
const DEFAULT_CAMERA_ELEVATION = THREE.MathUtils.degToRad(DEFAULT_CAMERA_ELEVATION_DEG);

/** 各桌布主题对应的动态氛围色 */
interface SceneMood {
  sweep: string;
  aura: string;
  moteA: string;
  moteB: string;
}

const SCENE_MOODS: Record<FeltTheme, SceneMood> = {
  [FeltTheme.Indigo]: {
    sweep: '#e2bd76',
    aura: '#8fd8e6',
    moteA: '#ffe4b2',
    moteB: '#a9ede2',
  },
  [FeltTheme.Ink]: {
    sweep: '#d8b97c',
    aura: '#e6c98f',
    moteA: '#ffe9be',
    moteB: '#b9e6c9',
  },
  [FeltTheme.Cinnabar]: {
    sweep: '#f3c57d',
    aura: '#e9a37a',
    moteA: '#ffe0b0',
    moteB: '#ffb9a6',
  },
};

const AMBIENT_MOTE_COUNT = 54;
const AMBIENT_MOTE_HEIGHT = 5.2;

/** 有动画/交互时的帧间隔上限（约 60fps，避免 120/180Hz 屏幕过度渲染） */
const ACTIVE_FRAME_INTERVAL_MS = 1000 / 60;
/** 完全静止后环境氛围降频到的帧间隔（约 15fps，缓慢云雾/光尘无需 30fps 持续绘制） */
const IDLE_FRAME_INTERVAL_MS = 1000 / 15;
/** 无交互/无动画持续多久后进入低帧率模式（快照触发后无补间不再长时间保持 60fps） */
const IDLE_DELAY_MS = 250;
/** 移动端像素比上限：DPR 3 设备封顶到 2 仍会产生过多像素，限制到 1.5 降低填充压力 */
const MOBILE_MAX_PIXEL_RATIO = 1.5;
const DESKTOP_MAX_PIXEL_RATIO = 2;

function resolvePixelRatio(): number {
  const dpr = window.devicePixelRatio || 1;
  const coarsePointer = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const mobileUa = /iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent);
  return Math.min(dpr, coarsePointer || mobileUa ? MOBILE_MAX_PIXEL_RATIO : DESKTOP_MAX_PIXEL_RATIO);
}
/** 悬浮命中的节流间隔 */
const HOVER_PICK_INTERVAL_MS = 50;
/** 性能诊断日志聚合窗口（毫秒） */
const PERF_LOG_INTERVAL_MS = 2000;
/** 性能日志默认关闭，避免持续刷日志挤占排查日志；需要时在地址栏加 ?perf=1 开启 */
const PERF_LOG_ENABLED = new URLSearchParams(window.location.search).has('perf');
/** 活动状态下超过该间隔视为掉帧 */
const PERF_LONG_FRAME_MS = 25;

function roundMs(value: number): number {
  return Math.round(value * 10) / 10;
}

const SCENERY_ASPECT = 16 / 9;
const BIRD_ASPECT = 160 / 96;

interface BackdropBird {
  mesh: THREE.Mesh;
  dir: 1 | -1;
  y: number;
  amp: number;
  phase: number;
  speed: number;
  flapSpeed: number;
  size: number;
}

/** 远景飞鸟编队：远近两层，部分在主峰之后、部分在山前，形成纵深 */
const BACKDROP_BIRDS: ReadonlyArray<{
  dir: 1 | -1;
  y: number;
  amp: number;
  phase: number;
  speed: number;
  flapSpeed: number;
  size: number;
  opacity: number;
  behind: boolean;
}> = [
  { dir: 1, y: 0.855, amp: 0.016, phase: 0.2, speed: 0.041, flapSpeed: 3.6, size: 0.05, opacity: 0.62, behind: true },
  { dir: 1, y: 0.83, amp: 0.018, phase: 0.55, speed: 0.046, flapSpeed: 4.1, size: 0.04, opacity: 0.5, behind: true },
  { dir: 1, y: 0.885, amp: 0.012, phase: 0.34, speed: 0.038, flapSpeed: 3.2, size: 0.032, opacity: 0.45, behind: true },
  { dir: -1, y: 0.82, amp: 0.018, phase: 1.1, speed: 0.034, flapSpeed: 3.8, size: 0.048, opacity: 0.68, behind: false },
  { dir: -1, y: 0.87, amp: 0.014, phase: 1.45, speed: 0.039, flapSpeed: 4.3, size: 0.038, opacity: 0.56, behind: false },
  { dir: 1, y: 0.835, amp: 0.02, phase: 0.78, speed: 0.052, flapSpeed: 4.6, size: 0.062, opacity: 0.78, behind: false },
  { dir: 1, y: 0.878, amp: 0.014, phase: 0.95, speed: 0.048, flapSpeed: 4.9, size: 0.046, opacity: 0.66, behind: false },
  { dir: -1, y: 0.848, amp: 0.016, phase: 1.7, speed: 0.043, flapSpeed: 4.4, size: 0.055, opacity: 0.72, behind: false },
];

export class GameScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;

  private readonly canvas: HTMLCanvasElement;
  private readonly tilesGroup: THREE.Group;
  private readonly shadowBatch: TileShadowBatch;
  private readonly assets: TileAssets;
  private readonly views = new Map<string, TileView>();
  private readonly targets = new Map<string, TileTransform>();
  private readonly placements = new Map<string, TilePlacement>();
  private readonly tingMarkers = new Map<string, TingDiscardMarker>();
  private tingMarkerAssets: TingMarkerAssets | null = null;
  private tingMarkerPhaseSeq = 0;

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
  private centerPlateWorldSize = 0;
  private centerKey = '';
  private feltMaterial: THREE.MeshStandardMaterial | null = null;
  private feltTheme: FeltTheme = FeltTheme.Indigo;
  /** 玩家个人桌布覆盖（仅本机生效）；为空时跟随房间配置 */
  private feltThemeOverride: FeltTheme | null = null;
  private feltKey = '';
  private feltLabels: Array<string | null> = [null, null, null, null];

  /** 桌面骰子：由局号确定性摇出的两颗骰子，决定牌墙缺口并展示给玩家 */
  private diceGroup: THREE.Group | null = null;
  private readonly diceMeshes: THREE.Mesh[] = [];
  private diceFaceMats: Array<THREE.MeshStandardMaterial | null> = [];
  private diceRoundKey = '';
  private diceShakeStart = -100;

  private floorMat: THREE.ShaderMaterial | null = null;

  /** 牌桌后方的水墨山海背景：独立正交场景叠加在 3D 牌桌之后，便于分层视差与飞鸟 */
  private backdropScene: THREE.Scene | null = null;
  private backdropCamera: THREE.OrthographicCamera | null = null;
  private backdropUnitGeo: THREE.PlaneGeometry | null = null;
  private backdropSky: THREE.Mesh | null = null;
  private backdropFarMountain: THREE.Mesh | null = null;
  private backdropMountain: THREE.Mesh | null = null;
  private backdropMountainTex: THREE.Texture | null = null;
  private backdropFadeMat: THREE.ShaderMaterial | null = null;
  private backdropFade: THREE.Mesh | null = null;
  private backdropMist: THREE.Mesh | null = null;
  private backdropMistMat: THREE.ShaderMaterial | null = null;
  private backdropBirds: BackdropBird[] = [];
  private backdropAnchors = { skyX: 0, skyY: 0, mtnX: 0, mtnY: 0, farX: 0, farY: 0 };
  private feltSweepMat: THREE.ShaderMaterial | null = null;
  private tableAuraMat: THREE.MeshBasicMaterial | null = null;
  private ambientMotes: THREE.Points | null = null;
  private ambientMoteGeom: THREE.BufferGeometry | null = null;
  private ambientMoteSeeds: Array<{
    x: number;
    z: number;
    y0: number;
    speed: number;
    phase: number;
    sway: number;
    swaySpeed: number;
  }> = [];
  private keyLight: THREE.DirectionalLight | null = null;
  private rimLight: THREE.DirectionalLight | null = null;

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
  private rafId: number | null = null;
  private idleTimer: number | null = null;
  private lastRenderAt = 0;
  private lastActivityAt = 0;
  private lastHoverPickAt = 0;
  /** 性能诊断：按固定窗口聚合实际渲染帧间隔、JS 耗时与绘制统计 */
  private perfWindowStart = 0;
  private perfActiveFrames = 0;
  private perfIdleFrames = 0;
  private perfActiveGapSum = 0;
  private perfActiveGapCount = 0;
  private perfMaxGapMs = 0;
  private perfLongFrames = 0;
  private perfWorkSum = 0;
  private perfMaxWorkMs = 0;
  private perfLastFrameStart = 0;
  private perfLastFrameIdle = false;
  private lastResizeLogKey = '';
  /** 当前仍在播放补间的牌，静止牌不再每帧遍历更新落影 */
  private readonly activeViews = new Set<TileView>();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(resolvePixelRatio());
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.setClearColor(COLORS.horizon, 1);
    this.renderer.autoClear = false;
    // 手动重置绘制统计，确保背景与主场景两个 pass 的 draw call 都被累计
    this.renderer.info.autoReset = false;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(COLORS.horizon, 15, 38);

    this.camera = new THREE.PerspectiveCamera(34, 1, 0.1, 90);

    const env = buildEnvironment(this.renderer);
    this.scene.environment = env;

    this.buildLights();
    this.buildSceneryBackdrop();
    this.buildSkyAndFloor();
    this.buildTable();
    this.buildDice();

    const atlas = createTileAtlas();
    const shadowTexture = createShadowTexture();
    this.assets = new TileAssets(atlas, shadowTexture);

    this.tilesGroup = new THREE.Group();
    this.tilesGroup.name = 'tiles';
    this.shadowBatch = new TileShadowBatch(this.assets);
    this.scene.add(this.shadowBatch.mesh, this.tilesGroup);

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
    const plateSize = getCenterPlateWorldSize();
    this.centerPlateWorldSize = plateSize;
    const plateGeo = this.buildCenterPlateGeometry(plateSize);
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
    this.canvas.addEventListener('webglcontextlost', this.onContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    this.resize();
    this.logPerfDevice();
    this.lastActivityAt = performance.now();
    this.rafId = requestAnimationFrame(this.frame);
  }

  private buildCenterPlateGeometry(plateSize: number): THREE.ExtrudeGeometry {
    const cornerRadius = Math.max(0.08, (plateSize / TABLE.plateSize) * 0.1);
    const plateShape = roundedRectShape(plateSize, plateSize, cornerRadius);
    const plateGeo = new THREE.ExtrudeGeometry(plateShape, {
      depth: 0.032,
      bevelEnabled: true,
      bevelThickness: 0.01,
      bevelSize: 0.01,
      bevelSegments: 2,
      curveSegments: 10,
    });
    plateGeo.rotateX(-Math.PI / 2);
    return plateGeo;
  }

  private applyCenterPlateSize(): void {
    const size = getCenterPlateWorldSize();
    if (Math.abs(size - this.centerPlateWorldSize) < 1e-6) return;
    this.centerPlateWorldSize = size;
    if (this.centerPlateBody) {
      this.centerPlateBody.geometry.dispose();
      this.centerPlateBody.geometry = this.buildCenterPlateGeometry(size);
    }
    if (this.centerPlateSurface) {
      this.centerPlateSurface.geometry.dispose();
      this.centerPlateSurface.geometry = new THREE.PlaneGeometry(size, size);
    }
  }

  private buildLights(): void {
    const hemi = new THREE.HemisphereLight('#fff9ec', '#b4cebe', 0.58);
    this.scene.add(hemi);

    this.keyLight = new THREE.DirectionalLight('#fff0d8', 1.35);
    this.keyLight.position.set(-4, 8, 5);
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight('#d8ecff', 0.45);
    this.rimLight.position.set(5, 4, -6);
    this.scene.add(this.rimLight);

    const fill = new THREE.DirectionalLight('#ffe9d2', 0.28);
    fill.position.set(0.5, 5, 8);
    this.scene.add(fill);
  }

  private buildSceneryBackdrop(): void {
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1.6, 1.6, 1, -1, 0, 10);
    camera.position.z = 5;
    this.backdropScene = scene;
    this.backdropCamera = camera;

    const geo = new THREE.PlaneGeometry(1, 1);
    this.backdropUnitGeo = geo;
    const loader = new THREE.TextureLoader();

    // 远层底图：金色晨雾与远山剪影，铺满全屏并缓慢漂移
    const skyMat = new THREE.MeshBasicMaterial({
      color: '#f1e0ba',
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      fog: false,
    });
    const sky = new THREE.Mesh(geo, skyMat);
    sky.renderOrder = 0;
    scene.add(sky);
    this.backdropSky = sky;
    loader.load(
      '/scenery/backdrop-sky.jpg',
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        skyMat.map = tex;
        skyMat.color.set('#ffffff');
        skyMat.needsUpdate = true;
        debugLog('scene', 'backdrop sky loaded');
      },
      undefined,
      () => debugLog('scene', 'backdrop sky load failed'),
    );

    // 远山层：复用山水图层并镜像淡化成雾气远山，叠在主峰之后
    const farMat = new THREE.MeshBasicMaterial({
      color: '#d7dcc9',
      transparent: true,
      opacity: 0.44,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      fog: false,
      side: THREE.DoubleSide,
    });
    const farMountain = new THREE.Mesh(geo, farMat);
    farMountain.renderOrder = 1;
    farMountain.visible = false;
    scene.add(farMountain);
    this.backdropFarMountain = farMountain;

    // 近景主山峰：千里江山图透明图层
    const mountainMat = new THREE.MeshBasicMaterial({
      color: '#f8f6ec',
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      fog: false,
      side: THREE.DoubleSide,
    });
    const mountain = new THREE.Mesh(geo, mountainMat);
    mountain.renderOrder = 3;
    mountain.visible = false;
    scene.add(mountain);
    this.backdropMountain = mountain;
    loader.load(
      '/scenery/qianli-mountains.png',
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        tex.wrapS = THREE.MirroredRepeatWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        this.backdropMountainTex = tex;
        mountainMat.map = tex;
        mountainMat.needsUpdate = true;
        farMat.map = tex;
        farMat.needsUpdate = true;
        mountain.visible = true;
        farMountain.visible = true;
        this.layoutBackdrop();
        debugLog('scene', 'qianli mountains loaded');
      },
      undefined,
      () => debugLog('scene', 'qianli mountains load failed'),
    );

    // 山脚暖黄渐变遮罩：下实上虚，顶部边界做不规则起伏，避免出现横平竖直的直线
    const fadeMat = new THREE.ShaderMaterial({
      uniforms: { uSeamV: { value: 0.25 }, uTime: { value: 0 } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uSeamV;
        uniform float uTime;
        varying vec2 vUv;
        void main() {
          float x = vUv.x;
          float wobble = (
            sin(x * 13.0 + 0.6 + uTime * 0.02) * 0.62
            + sin(x * 29.0 + 2.0 - uTime * 0.03) * 0.38
          ) * 0.055;
          float solidBand = 0.065;
          float up = clamp((vUv.y - uSeamV - solidBand - wobble) / max(1.0 - uSeamV - solidBand, 0.0001), 0.0, 1.0);
          float down = clamp((uSeamV - vUv.y) / max(uSeamV, 0.0001), 0.0, 1.0);
          float upAlpha = pow(1.0 - smoothstep(0.0, 1.0, up), 1.15);
          float downAlpha = 1.0 - smoothstep(0.0, 0.92, down);
          // 越往上雾气越薄，同时带不规则的云絮断续感
          float wisp = 0.72 + 0.28 * sin(x * 21.0 + up * 6.5 + sin(x * 7.0 + 1.2) * 2.1);
          float breakup = mix(1.0, wisp, smoothstep(0.0, 0.28, up));
          vec3 col = mix(vec3(0.933, 0.882, 0.698), vec3(0.957, 0.922, 0.82), up);
          gl_FragColor = vec4(col, upAlpha * downAlpha * breakup * 0.97);
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.backdropFadeMat = fadeMat;
    const fade = new THREE.Mesh(geo, fadeMat);
    fade.renderOrder = 4;
    scene.add(fade);
    this.backdropFade = fade;

    // 山间流动雾带：多层分形噪声 + 域扭曲，形成自然起伏的云雾，避免规整条纹
    const mistMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uAspect: { value: 1.6 } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uAspect;
        varying vec2 vUv;

        float hash21(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float noise2(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
        }
        float fbm2(vec2 p) {
          float v = 0.0;
          float amp = 0.5;
          float norm = 0.0;
          mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
          for (int i = 0; i < 3; i++) {
            v += amp * noise2(p);
            norm += amp;
            p = rot * p * 2.03;
            amp *= 0.5;
          }
          return v / norm;
        }
        void main() {
          float t = uTime * 0.022;
          vec2 p = vec2(vUv.x * uAspect * 2.1, vUv.y * 2.6);
          // 域扭曲：让云带边缘像被风吹散一样自然蜿蜒
          float warpX = fbm2(p * 1.35 + vec2(t * 1.1, 1.7));
          float warpY = fbm2(p * 1.35 + vec2(3.4, t * 0.8));
          vec2 warped = p + vec2(warpX - 0.5, warpY - 0.5) * vec2(2.1, 1.25);
          float cloud = fbm2(warped + vec2(t * 1.5, t * 0.35));
          float detail = noise2(warped * 2.2 - vec2(t * 1.1, 0.6));
          float body = smoothstep(0.36, 0.7, cloud) * (0.62 + 0.38 * detail);
          float env = smoothstep(0.34, 0.6, vUv.y) * smoothstep(1.0, 0.74, vUv.y);
          float alpha = body * env * 0.62;
          vec3 col = mix(vec3(0.95, 0.92, 0.84), vec3(1.0, 0.99, 0.95), smoothstep(0.4, 0.8, cloud));
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.backdropMistMat = mistMat;
    const mist = new THREE.Mesh(geo, mistMat);
    mist.renderOrder = 5;
    scene.add(mist);
    this.backdropMist = mist;

    // 远处飞鸟：纸质剪影，随雾气分层飞过
    const birdTex = createSceneryBirdTexture();
    BACKDROP_BIRDS.forEach((spec) => {
      const mat = new THREE.MeshBasicMaterial({
        map: birdTex,
        color: '#3a342b',
        transparent: true,
        opacity: spec.opacity,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        fog: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = spec.behind ? 2 : 6;
      scene.add(mesh);
      this.backdropBirds.push({
        mesh,
        dir: spec.dir,
        y: spec.y,
        amp: spec.amp,
        phase: spec.phase,
        speed: spec.speed,
        flapSpeed: spec.flapSpeed,
        size: spec.size,
      });
    });
  }

  /** 依据当前画幅比例摆放远景底图、山峦叠层与雾带 */
  private layoutBackdrop(): void {
    const cam = this.backdropCamera;
    if (!cam) return;
    const aspect = this.camera.aspect;
    cam.left = -aspect;
    cam.right = aspect;
    cam.top = 1;
    cam.bottom = -1;
    cam.updateProjectionMatrix();

    // 底图：cover 铺满并留出缓慢视差移动余量
    const skyScale = 1.16;
    let sw: number;
    let sh: number;
    if (aspect >= SCENERY_ASPECT) {
      sw = 2 * aspect * skyScale;
      sh = sw / SCENERY_ASPECT;
    } else {
      sh = 2 * skyScale;
      sw = sh * SCENERY_ASPECT;
    }
    this.backdropSky?.scale.set(sw, sh, 1);
    this.backdropAnchors.skyX = 0;
    this.backdropAnchors.skyY = 0;

    // 远山长卷：横向镜像平铺成绵延群山，缩小尺度并露出整条山脊，营造远景纵深
    const landscape = aspect >= 0.95;
    let mw: number;
    let mh: number;
    let bottom: number;
    let repeats: number;
    if (landscape) {
      mw = 2 * aspect * 1.14;
      repeats = Math.max(2, Math.round(mw / 1.85));
      mh = mw / repeats / SCENERY_ASPECT;
      // 宽屏时牌桌更贴近屏幕上沿，山脊略抬高一些，保证远景天际线露在桌后
      const peakTarget = aspect > 1.45 ? 0.97 : 0.94;
      bottom = peakTarget - mh * 0.8;
    } else {
      mw = 2 * aspect * 1.32;
      repeats = 1;
      mh = mw / SCENERY_ASPECT;
      bottom = 0.9 - mh * 0.8;
    }
    if (this.backdropMountainTex) {
      this.backdropMountainTex.repeat.set(repeats, 1);
    }
    const mtnY = bottom + mh / 2;
    this.backdropMountain?.scale.set(mw, mh, 1);
    this.backdropMountain?.position.set(0, mtnY, 0);
    this.backdropAnchors.mtnX = 0;
    this.backdropAnchors.mtnY = mtnY;

    const fmw = mw * 0.8;
    const fmh = fmw / repeats / SCENERY_ASPECT;
    const fBottom = bottom + mh * 0.03;
    const farY = fBottom + fmh / 2;
    this.backdropFarMountain?.scale.set(-fmw, fmh, 1);
    this.backdropFarMountain?.position.set(0, farY, 0);
    this.backdropAnchors.farX = 0;
    this.backdropAnchors.farY = farY;

    // 山脚渐变遮罩：以山水图层底边为实色中线，向上虚化、向下短距离收口
    const fadeMargin = 0.16;
    const fadeHeight = Math.max(0.36, mh * 0.46);
    const fadeBottom = bottom - fadeMargin;
    const fadeTotal = fadeMargin + fadeHeight;
    this.backdropFade?.scale.set(2 * aspect * 1.06, fadeTotal, 1);
    this.backdropFade?.position.set(0, fadeBottom + fadeTotal / 2, 0);
    if (this.backdropFadeMat) {
      this.backdropFadeMat.uniforms.uSeamV.value = fadeMargin / fadeTotal;
    }

    this.backdropMist?.scale.set(2 * aspect, 2, 1);
    if (this.backdropMistMat) this.backdropMistMat.uniforms.uAspect.value = aspect;

    // 地面边缘渐隐：竖屏相机更远，留出更宽的雾气过渡带，让牌桌柔和融入山水
    if (this.floorMat) {
      const wide = THREE.MathUtils.clamp((aspect - 0.75) / 0.7, 0, 1);
      this.floorMat.uniforms.uFadeStart.value = THREE.MathUtils.lerp(8.5, 4.6, wide);
      this.floorMat.uniforms.uFadeEnd.value = THREE.MathUtils.lerp(14.8, 8.2, wide);
    }
  }

  /** 每帧推进远景视差、流动雾带与飞鸟 */
  private updateBackdrop(t: number): void {
    if (!this.backdropScene) return;
    const aspect = this.camera.aspect;
    const anchors = this.backdropAnchors;
    const wide = Math.max(0.85, Math.min(aspect, 2));

    if (this.backdropSky) {
      this.backdropSky.position.x = anchors.skyX + Math.sin(t * 0.045) * 0.055 * wide;
      this.backdropSky.position.y = anchors.skyY + Math.sin(t * 0.032 + 0.8) * 0.02;
    }
    if (this.backdropMountain) {
      this.backdropMountain.position.x = anchors.mtnX + Math.sin(t * 0.07 + 0.4) * 0.09 * wide;
      this.backdropMountain.position.y = anchors.mtnY + Math.sin(t * 0.05 + 1.7) * 0.016;
    }
    if (this.backdropFarMountain) {
      this.backdropFarMountain.position.x = anchors.farX + Math.sin(t * 0.05 + 2.1) * 0.05 * wide;
      this.backdropFarMountain.position.y = anchors.farY + Math.sin(t * 0.038 + 0.2) * 0.011;
    }
    if (this.backdropMistMat) this.backdropMistMat.uniforms.uTime.value = t;
    if (this.backdropFadeMat) this.backdropFadeMat.uniforms.uTime.value = t;

    for (const bird of this.backdropBirds) {
      const range = 2.9;
      const raw = (((t * bird.speed + bird.phase) % range) + range) % range;
      const nx = raw - range / 2;
      bird.mesh.position.x = nx * aspect;
      bird.mesh.position.y = bird.y + Math.sin(t * bird.flapSpeed * 0.32 + bird.phase * 6.5) * bird.amp;
      const flap = 0.58 + 0.42 * Math.sin(t * bird.flapSpeed + bird.phase * 9.0);
      bird.mesh.scale.set(bird.dir * bird.size * BIRD_ASPECT, bird.size * flap, 1);
    }
  }

  private renderFrame(): void {
    this.renderer.info.reset();
    this.renderer.clear();
    if (this.backdropScene && this.backdropCamera) {
      this.renderer.render(this.backdropScene, this.backdropCamera);
      this.renderer.clearDepth();
    }
    this.renderer.render(this.scene, this.camera);
  }

  private buildSkyAndFloor(): void {
    // 流动云海地面：柔和渐变 + 缓慢漂移的墨色/霞光晕染与涟漪
    const floorMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uHorizon: { value: new THREE.Color('#f2e3c2') },
        uMistA: { value: new THREE.Color('#d6e8da') },
        uMistB: { value: new THREE.Color('#f2ddbc') },
        uAurora: { value: new THREE.Color('#96e0d0') },
        uFadeStart: { value: 8.5 },
        uFadeEnd: { value: 14.5 },
      },
      vertexShader: `
        varying vec2 vWorld;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uHorizon;
        uniform vec3 uMistA;
        uniform vec3 uMistB;
        uniform vec3 uAurora;
        uniform float uFadeStart;
        uniform float uFadeEnd;
        varying vec2 vWorld;
        void main() {
          float r = length(vWorld);
          vec2 p = vWorld * 0.16;
          float t = uTime * 0.045;

          // 近桌底色：玉青与暖霞随方位缓慢变化
          vec2 dir = vWorld / max(r, 0.0001);
          float nearTone = 0.45 + 0.25 * sin(dir.x * dir.y * 4.0 + t * 3.0);
          vec3 nearCol = mix(uMistA, uMistB, nearTone);
          vec3 col = mix(nearCol, uHorizon, smoothstep(7.0, 22.0, r));

          // 大块流动薄雾
          float w1 = sin(p.x * 1.6 + t * 1.8) * cos(p.y * 1.7 - t * 1.1);
          float w2 = sin(p.y * 1.4 + p.x * 0.9 - t * 1.3 + sin(p.x * 1.2 + t * 0.7) * 1.2);
          float nearFade = smoothstep(24.0, 6.0, r);
          col = mix(col, uMistA, smoothstep(0.35, 0.95, w1) * 0.36 * nearFade);
          col = mix(col, uMistB, smoothstep(0.45, 0.98, w2) * 0.3 * nearFade);
          col = mix(col, uAurora, smoothstep(0.6, 1.0, w1 * w2 * 1.4) * 0.16 * nearFade);

          // 从牌桌向外扩散的柔和水波
          float ripple = sin(r * 1.15 - uTime * 0.85) * 0.5 + 0.5;
          float ripple2 = ripple * ripple;
          float rippleGlow = ripple2 * ripple2 * ripple2;
          col += vec3(1.0, 0.97, 0.9) * rippleGlow * 0.045 * smoothstep(18.0, 3.0, r);

          // 远处融入地平线暖雾，并在牌桌外圈渐隐，露出后方的山水远景
          col = mix(col, uHorizon, smoothstep(20.0, 40.0, r));
          float fade = 1.0 - smoothstep(uFadeStart, uFadeEnd, r);

          gl_FragColor = vec4(col, fade);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
    });
    this.floorMat = floorMat;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(90, 90), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.42;
    floor.renderOrder = -2;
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

    // 桌周呼吸光晕（随主题色与时间缓慢明暗）
    this.tableAuraMat = new THREE.MeshBasicMaterial({
      map: createMoteTexture(),
      color: SCENE_MOODS[this.feltTheme].aura,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      opacity: 0.18,
    });
    const tableAura = new THREE.Mesh(new THREE.PlaneGeometry(16, 16), this.tableAuraMat);
    tableAura.rotation.x = -Math.PI / 2;
    tableAura.position.y = -0.405;
    tableAura.renderOrder = 1;
    this.scene.add(tableAura);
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

    this.buildFeltSweep();
    this.buildAmbientMotes();
    this.applySceneMood();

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

  /** 两颗象牙骰子摆在中央转盘靠近自己一侧的桌布上，开局时先摇晃再定住点数 */
  private buildDice(): void {
    const pipTextures = new Map<number, THREE.Texture>();
    for (let value = 1; value <= 6; value += 1) pipTextures.set(value, createDicePipTexture(value));
    this.diceFaceMats = Array.from({ length: 7 }, (_, value) => {
      if (value < 1) return null;
      return new THREE.MeshStandardMaterial({
        map: pipTextures.get(value) ?? null,
        roughness: 0.58,
        metalness: 0.02,
        envMapIntensity: 0.38,
      });
    });
    const group = new THREE.Group();
    group.name = 'dice';
    const size = 0.22;
    const geometry = new THREE.BoxGeometry(size, size, size);
    const positions: Array<[number, number, number]> = [
      [-1.08, 1.2, 0.32],
      [1.02, 1.34, -0.24],
    ];
    positions.forEach(([x, z, yaw]) => {
      const mesh = new THREE.Mesh(geometry, this.diceMaterials(1));
      mesh.position.set(x, size / 2 + 0.018, z);
      mesh.rotation.y = yaw;
      mesh.visible = false;
      group.add(mesh);
      this.diceMeshes.push(mesh);
    });
    group.visible = false;
    this.scene.add(group);
    this.diceGroup = group;
  }

  /** BoxGeometry 面顺序 +x/-x/+y/-y/+z/-z：顶面显示 value，对面点数和为 7 */
  private diceMaterials(value: number): THREE.Material[] {
    const mat = (v: number): THREE.Material =>
      this.diceFaceMats[v] ?? new THREE.MeshStandardMaterial({ color: '#f4e8d2' });
    return [mat(3), mat(4), mat(value), mat(7 - value), mat(2), mat(5)];
  }

  private updateDice(snapshot: GameSnapshot, revealMode: boolean): void {
    const group = this.diceGroup;
    if (!group) return;
    if (revealMode) {
      group.visible = false;
      return;
    }
    group.visible = true;
    if (this.diceRoundKey === snapshot.roundId) return;
    this.diceRoundKey = snapshot.roundId;
    const roll = rollWallDice(snapshot);
    this.diceShakeStart = this.elapsed;
    this.diceMeshes.forEach((mesh, index) => {
      mesh.material = this.diceMaterials(roll.dice[index] ?? 1);
      mesh.visible = true;
    });
  }

  /** 骰子摇晃：开局短暂跳动翻滚后定住，静止时顶面稳定显示点数 */
  private updateDiceAnimation(): void {
    const group = this.diceGroup;
    if (!group || !group.visible) return;
    const elapsed = this.elapsed - this.diceShakeStart;
    const shakeDuration = 0.9;
    const baseYaw = [0.32, -0.24];
    this.diceMeshes.forEach((mesh, index) => {
      const yaw = baseYaw[index] ?? 0;
      if (elapsed >= 0 && elapsed < shakeDuration) {
        const decay = 1 - elapsed / shakeDuration;
        mesh.rotation.set(
          Math.sin(elapsed * 17 + index * 1.7) * 0.9 * decay,
          yaw + Math.sin(elapsed * 13 + index) * 1.3 * decay,
          Math.cos(elapsed * 15 + index * 0.9) * 0.9 * decay,
        );
        mesh.position.y = 0.128 + Math.abs(Math.sin(elapsed * 16 + index)) * 0.16 * decay;
      } else {
        mesh.rotation.set(0, yaw, 0);
        mesh.position.y = 0.128;
      }
    });
  }

  /** 桌布表面流光：低透明度加色光带缓慢扫过，像阳光/水波掠过绒面 */
  private buildFeltSweep(): void {
    const sweepMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uColor: { value: new THREE.Color(SCENE_MOODS[this.feltTheme].sweep) },
        uOpacity: { value: 0.78 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          vec2 p = vUv * vec2(3.0, 3.0);
          float t = uTime * 0.06;
          float w1 = sin(p.x * 2.6 + t * 2.4 + sin(p.y * 2.1 - t * 1.6) * 1.5);
          float w2 = sin(p.y * 3.1 - t * 1.9 + sin(p.x * 2.4 + t * 1.2) * 1.3);
          float caustic = smoothstep(0.78, 1.0, w1 * 0.5 + 0.5) + smoothstep(0.82, 1.0, w2 * 0.5 + 0.5) * 0.75;
          float sweep = smoothstep(0.55, 1.0, sin((p.x + p.y) * 1.1 - t * 2.0) * 0.5 + 0.5) * 0.55;
          float edge = smoothstep(0.0, 0.14, vUv.x) * smoothstep(1.0, 0.86, vUv.x)
            * smoothstep(0.0, 0.14, vUv.y) * smoothstep(1.0, 0.86, vUv.y);
          float a = (caustic * 0.2 + sweep * 0.17) * uOpacity * edge;
          gl_FragColor = vec4(uColor, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.feltSweepMat = sweepMat;
    const sweep = new THREE.Mesh(new THREE.PlaneGeometry(TABLE.feltSize, TABLE.feltSize), sweepMat);
    sweep.rotation.x = -Math.PI / 2;
    sweep.position.y = 0.0142;
    sweep.renderOrder = 1;
    this.scene.add(sweep);
  }

  /** 空中浮动的金粉光尘：缓慢上升并左右轻摆 */
  private buildAmbientMotes(): void {
    const positions = new Float32Array(AMBIENT_MOTE_COUNT * 3);
    const colors = new Float32Array(AMBIENT_MOTE_COUNT * 3);
    const palette = [
      new THREE.Color(SCENE_MOODS[this.feltTheme].moteA),
      new THREE.Color(SCENE_MOODS[this.feltTheme].moteB),
      new THREE.Color('#fff6e4'),
    ];
    let seed = 20261227;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    this.ambientMoteSeeds = [];
    for (let i = 0; i < AMBIENT_MOTE_COUNT; i += 1) {
      const angle = rand() * Math.PI * 2;
      const radius = 1.4 + rand() * 5.4;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius * 0.86;
      const y0 = rand() * AMBIENT_MOTE_HEIGHT;
      const speed = 0.12 + rand() * 0.26;
      const phase = rand() * Math.PI * 2;
      const sway = 0.22 + rand() * 0.5;
      const swaySpeed = 0.32 + rand() * 0.6;
      this.ambientMoteSeeds.push({ x, z, y0, speed, phase, sway, swaySpeed });
      positions[i * 3] = x;
      positions[i * 3 + 1] = y0;
      positions[i * 3 + 2] = z;
      const c = palette[i % palette.length];
      const mix = 0.35 + rand() * 0.35;
      colors[i * 3] = c.r * mix;
      colors[i * 3 + 1] = c.g * mix;
      colors[i * 3 + 2] = c.b * mix;
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.ambientMoteGeom = geom;
    const mat = new THREE.PointsMaterial({
      map: createMoteTexture(),
      size: 0.16,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexColors: true,
      fog: false,
    });
    this.ambientMotes = new THREE.Points(geom, mat);
    this.ambientMotes.renderOrder = 7;
    this.scene.add(this.ambientMotes);
  }

  /** 切换桌布主题时同步流光/光晕等氛围色 */
  private applySceneMood(): void {
    const mood = SCENE_MOODS[this.feltTheme];
    if (this.feltSweepMat) this.feltSweepMat.uniforms.uColor.value.set(mood.sweep);
    if (this.tableAuraMat) this.tableAuraMat.color.set(mood.aura);
  }

  /** 每帧更新天幕云霞、桌布流光、光尘与呼吸光晕 */
  private updateSceneAmbience(): void {
    const t = this.elapsed;
    this.updateDiceAnimation();
    if (this.floorMat) this.floorMat.uniforms.uTime.value = t;
    if (this.feltSweepMat) this.feltSweepMat.uniforms.uTime.value = t;
    const geom = this.ambientMoteGeom;
    if (geom) {
      const pos = geom.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < this.ambientMoteSeeds.length; i += 1) {
        const m = this.ambientMoteSeeds[i];
        const y = ((m.y0 + t * m.speed) % AMBIENT_MOTE_HEIGHT) + 0.12;
        const x = m.x + Math.sin(t * m.swaySpeed + m.phase) * m.sway;
        const z = m.z + Math.cos(t * m.swaySpeed * 0.8 + m.phase) * m.sway * 0.7;
        pos.setXYZ(i, x, y, z);
      }
      pos.needsUpdate = true;
    }
    if (this.ambientMotes) {
      const mat = this.ambientMotes.material as THREE.PointsMaterial;
      mat.opacity = 0.6 + Math.sin(t * 0.8) * 0.1;
    }
    if (this.tableAuraMat) {
      this.tableAuraMat.opacity = 0.17 + Math.sin(t * 0.9) * 0.05;
    }
    if (this.keyLight) this.keyLight.intensity = 1.35 + Math.sin(t * 0.8) * 0.05;
    if (this.rimLight) this.rimLight.intensity = 0.45 + Math.sin(t * 1.1 + 1.2) * 0.08;
    this.updateBackdrop(t);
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
    debugLog('perf.visibility', document.hidden ? 'hidden' : 'visible');
    if (document.hidden) {
      if (this.idleTimer !== null) {
        window.clearTimeout(this.idleTimer);
        this.idleTimer = null;
      }
      return;
    }
    this.lastTime = performance.now();
    this.lastRenderAt = 0;
    if (this.rafId === null && this.idleTimer === null && !this.disposed) {
      this.rafId = requestAnimationFrame(this.frame);
    }
  };

  private resize = (): void => {
    const el = this.canvas.parentElement ?? document.body;
    const w = Math.max(1, el.clientWidth || window.innerWidth);
    const h = Math.max(1, el.clientHeight || window.innerHeight);
    this.renderer.setPixelRatio(resolvePixelRatio());
    this.renderer.setSize(w, h, false);
    const resizeKey = `${w}x${h}@${this.renderer.getPixelRatio()}`;
    if (resizeKey !== this.lastResizeLogKey) {
      this.lastResizeLogKey = resizeKey;
      debugLog('perf.resize', {
        css: `${w}x${h}`,
        canvas: `${this.canvas.width}x${this.canvas.height}`,
        pixelRatio: this.renderer.getPixelRatio(),
        windowDpr: window.devicePixelRatio,
        screen: `${window.screen.width}x${window.screen.height}`,
      });
    }
    this.camera.aspect = w / h;
    this.fitCamera();
    this.layoutBackdrop();
    this.lastActivityAt = performance.now();
    this.lastRenderAt = performance.now();
    this.renderFrame();
  };

  /** 页面启动时记录一次设备、WebGL 与像素比信息，便于定位机型相关卡顿 */
  private logPerfDevice(): void {
    const gl = this.renderer.getContext();
    let gpu = 'unknown';
    let vendor = 'unknown';
    try {
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      if (debugInfo) {
        gpu = String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) ?? 'unknown');
        vendor = String(gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) ?? 'unknown');
      } else {
        gpu = String(gl.getParameter(gl.RENDERER) ?? 'unknown');
        vendor = String(gl.getParameter(gl.VENDOR) ?? 'unknown');
      }
    } catch {
      // 部分 WebView 禁用调试扩展，保留 unknown
    }
    const navigatorWithMemory = navigator as Navigator & { deviceMemory?: number };
    debugLog('perf.device', {
      ua: navigator.userAgent,
      platform: navigator.platform,
      pixelRatio: this.renderer.getPixelRatio(),
      windowDpr: window.devicePixelRatio,
      screen: `${window.screen.width}x${window.screen.height}`,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      canvas: `${this.canvas.width}x${this.canvas.height}`,
      cores: navigator.hardwareConcurrency ?? null,
      deviceMemoryGb: navigatorWithMemory.deviceMemory ?? null,
      webgl: gl.getParameter(gl.VERSION),
      glsl: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      gpu,
      vendor,
      nativeHost: Boolean(window.MahjongHost),
      standalone: window.matchMedia?.('(display-mode: standalone)').matches ?? false,
      reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    });
  }

  /** 聚合每个窗口内的真实渲染帧间隔、JS 耗时与绘制统计，按固定周期写入日志 */
  private recordPerfFrame(frameStart: number, frameEnd: number, idle: boolean): void {
    if (this.perfWindowStart === 0) this.perfWindowStart = frameEnd;
    if (idle) {
      this.perfIdleFrames += 1;
    } else {
      this.perfActiveFrames += 1;
      if (this.perfLastFrameStart > 0 && !this.perfLastFrameIdle) {
        const gap = frameStart - this.perfLastFrameStart;
        if (gap > 0) {
          this.perfActiveGapSum += gap;
          this.perfActiveGapCount += 1;
          if (gap > this.perfMaxGapMs) this.perfMaxGapMs = gap;
          if (gap > PERF_LONG_FRAME_MS) this.perfLongFrames += 1;
        }
      }
    }
    const workMs = Math.max(0, frameEnd - frameStart);
    this.perfWorkSum += workMs;
    if (workMs > this.perfMaxWorkMs) this.perfMaxWorkMs = workMs;
    this.perfLastFrameStart = frameStart;
    this.perfLastFrameIdle = idle;

    const windowMs = frameEnd - this.perfWindowStart;
    if (windowMs < PERF_LOG_INTERVAL_MS) return;

    const frames = this.perfActiveFrames + this.perfIdleFrames;
    if (PERF_LOG_ENABLED) {
      const info = this.renderer.info;
      const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
      debugLog('perf.scene', {
        windowMs: Math.round(windowMs),
        fps: frames > 0 ? roundMs((frames * 1000) / windowMs) : 0,
        activeFrames: this.perfActiveFrames,
        idleFrames: this.perfIdleFrames,
        activeGapAvgMs: this.perfActiveGapCount > 0 ? roundMs(this.perfActiveGapSum / this.perfActiveGapCount) : null,
        activeGapMaxMs: this.perfActiveGapCount > 0 ? roundMs(this.perfMaxGapMs) : null,
        longFrames: this.perfLongFrames,
        workAvgMs: frames > 0 ? roundMs(this.perfWorkSum / frames) : 0,
        workMaxMs: roundMs(this.perfMaxWorkMs),
        drawCalls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
        pixelRatio: this.renderer.getPixelRatio(),
        canvas: `${this.canvas.width}x${this.canvas.height}`,
        activeViews: this.activeViews.size,
        heapMB: memory ? roundMs(memory.usedJSHeapSize / 1048576) : null,
      });
    }

    this.perfWindowStart = frameEnd;
    this.perfActiveFrames = 0;
    this.perfIdleFrames = 0;
    this.perfActiveGapSum = 0;
    this.perfActiveGapCount = 0;
    this.perfMaxGapMs = 0;
    this.perfLongFrames = 0;
    this.perfWorkSum = 0;
    this.perfMaxWorkMs = 0;
    this.perfLastFrameStart = 0;
    this.perfLastFrameIdle = false;
  }

  private onContextLost = (): void => {
    debugLog('perf.webgl', 'context lost');
  };

  private onContextRestored = (): void => {
    debugLog('perf.webgl', 'context restored');
    this.lastActivityAt = performance.now();
    this.lastRenderAt = 0;
    this.renderFrame();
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

  /** 调试：调整中央转盘大小百分比（80~200，100 为原始尺寸）；传 null 恢复默认 150% */
  setCenterPlateSizePercent(percent: number | null): void {
    setCenterPlateSizePercent(percent);
    this.applyCenterPlateSize();
    if (this.snapshot) this.applySnapshot(this.snapshot, this.interaction, false);
  }

  /** 当前中央转盘大小百分比 */
  getCenterPlateSizePercent(): number {
    return getCenterPlateSizePercent();
  }

  /** 调试：设置打牌听牌提示菱形标识在牌体上的放置面；传 null 恢复默认（上面） */
  setTingMarkerPlacement(placement: TingMarkerPlacement | null): void {
    setTingMarkerPlacement(placement);
    this.refreshTingMarkerPositions();
  }

  /** 当前菱形标识放置位置 */
  getTingMarkerPlacement(): TingMarkerPlacement {
    return getTingMarkerPlacement();
  }

  private fitCamera(): void {
    const aspect = this.camera.aspect;
    const portrait = aspect < 0.82;
    // 默认 40° 视线倾角；框住四家手牌与自家花牌区（固定按最多 8 张预留），手牌角度/镜头角度变化时实时重新取景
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
    cam.fov = fov;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();

    // 横屏时把镜头略微上移，让玩家一侧的黄色桌沿（木板内沿）裁出屏幕底部，同时保证手牌与花牌仍完整可见
    if (!portrait) {
      const forward = new THREE.Vector3();
      const rimRef = new THREE.Vector3(0, 0, TABLE.half);
      const RIM_TOP_LIMIT = -1.01;
      const CONTENT_BOTTOM_LIMIT = -0.985;
      for (let step = 0; step < 4; step += 1) {
        const rimY = rimRef.clone().project(cam).y;
        if (rimY <= RIM_TOP_LIMIT) break;
        let contentMinY = Infinity;
        for (const p of points) contentMinY = Math.min(contentMinY, p.clone().project(cam).y);
        const shiftNdc = Math.min(rimY - RIM_TOP_LIMIT, contentMinY - CONTENT_BOTTOM_LIMIT);
        if (shiftNdc <= 0.0005) break;
        forward.copy(target).sub(cam.position).normalize();
        up.setFromMatrixColumn(cam.matrixWorld, 1);
        const depth = rimRef.clone().sub(cam.position).dot(forward);
        const worldShift = shiftNdc * depth * Math.tan((fov * Math.PI) / 360);
        cam.position.addScaledVector(up, worldShift);
        target.addScaledVector(up, worldShift);
        cam.lookAt(target);
        cam.updateMatrixWorld();
      }
    }

    // 雾距随相机距离调整：取景更远时避免整个牌桌被雾洗白
    const finalDist = cam.position.distanceTo(target);
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.near = Math.max(10, finalDist * 0.96);
      this.scene.fog.far = Math.max(36, finalDist * 2.55);
    }

    this.camera.fov = fov;
    this.camera.position.copy(cam.position);
    this.camera.lookAt(target);
    this.camera.near = 0.1;
    this.camera.far = 90;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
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
    this.applySceneMood();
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
    this.markActivity();
    this.clearClaimPreview();

    if (this.drag) this.cancelDrag();

    const model = buildRenderModel(snapshot, interaction.selectedId);
    // 先回收本快照不再出现的牌并释放牌影实例槽位，避免换局时新旧牌同时占用导致槽位不足
    const modelIds = new Set(model.map((p) => p.id));
    for (const [id, view] of [...this.views]) {
      if (modelIds.has(id)) continue;
      this.removeTingMarker(id);
      view.dispose();
      this.activeViews.delete(view);
      this.views.delete(id);
      this.targets.delete(id);
      this.placements.delete(id);
    }
    const revealMode = snapshot.remainingWall !== undefined || snapshot.revealedHands !== undefined;
    if (this.centerPlateBody) this.centerPlateBody.visible = !revealMode;
    if (this.centerPlateSurface) this.centerPlateSurface.visible = !revealMode;
    const revealMaxRadius = model.reduce((max, p) => {
      if (p.zone !== TileZone.Wall || !p.faceUp) return max;
      return Math.max(max, Math.hypot(p.position.x, p.position.z));
    }, 0);
    const faceDownQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);

    for (const p of model) {
      const prevPlacement = this.placements.get(p.id);
      this.placements.set(p.id, p);
      let view = this.views.get(p.id);
      const prevTarget = view ? this.targets.get(p.id) : undefined;
      const moved =
        !prevTarget ||
        prevTarget.position.distanceToSquared(p.position) > 1e-6 ||
        prevTarget.quaternion.angleTo(p.quaternion) > 0.002 ||
        Math.abs(prevTarget.scale - p.scale) > 0.002;
      // 绝大多数牌没有移动：复用上一帧目标位姿，避免每次快照克隆上百个向量/四元数
      const target: TileTransform =
        !moved && prevTarget
          ? prevTarget
          : {
              position: p.position.clone(),
              quaternion: p.quaternion.clone(),
              scale: p.scale,
            };

      if (!view) {
        if (p.zone === TileZone.Wall && p.faceUp) {
          // 终局亮牌：剩余牌从背面朝上翻到正面
          view = new TileView(p.id, this.assets, TileSpecialFace.Back, false, this.shadowBatch);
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
            this.activeViews.add(view);
          } else {
            view.setFace(p.faceKey, true);
            view.snap(target);
          }
          this.targets.set(p.id, target);
          continue;
        }
        view = new TileView(p.id, this.assets, p.faceKey, p.faceUp, this.shadowBatch);
        this.views.set(p.id, view);
        this.tilesGroup.add(view.root);
        const origin = this.originFor(p);
        // 终局翻开的对手手牌直接竖起到位，不放从牌墙飞入的入场动画
        const revealInPlace = revealMode && p.zone === TileZone.OtherHand;
        if (animate && p.zone !== TileZone.Wall && !revealInPlace) {
          view.root.position.copy(origin);
          view.root.quaternion.copy(p.quaternion);
          view.root.scale.setScalar(p.scale * 0.74);
          const dist = origin.distanceTo(p.position);
          view.animateTo(target, {
            duration: 0.36,
            arc: THREE.MathUtils.clamp(dist * 0.13, 0.18, 0.58),
            delay: p.zone === TileZone.River ? 0.02 : 0,
          });
          this.activeViews.add(view);
        } else {
          view.snap(target);
        }
      } else {
        const flippingUp = Boolean(prevPlacement && !prevPlacement.faceUp && p.faceUp);
        if (flippingUp) {
          // 对局结束翻开手牌：沿用原有牌位，从背面翻到正面
          if (animate) {
            view.revealTo(p.faceKey, target, { duration: 0.42, arc: 0.16 });
            this.activeViews.add(view);
          } else {
            view.setFace(p.faceKey, true);
            view.snap(target);
          }
        } else {
          view.setFace(p.faceKey, p.faceUp);
          if (moved) {
            if (animate) {
              const dist = view.root.position.distanceTo(target.position);
              view.animateTo(target, {
                duration: p.zone === TileZone.Hand ? 0.26 : 0.34,
                arc: THREE.MathUtils.clamp(dist * 0.1, 0.08, 0.4),
              });
              this.activeViews.add(view);
            } else {
              view.snap(target);
            }
          }
        }
      }
      this.targets.set(p.id, target);
    }

    const viewerDeclaredTing = Boolean(snapshot.declaredTing?.includes(snapshot.viewerId));
    for (const [id, view] of this.views) {
      const placement = this.placements.get(id);
      view.setDimmed(viewerDeclaredTing && placement?.zone === TileZone.Hand);
    }

    this.updateFelt(snapshot);
    this.updateCenter(snapshot);
    this.updateDice(snapshot, revealMode);
    this.updateDiscardMarker(snapshot);
    this.updateSelectionAndHint();
    this.syncTingMarkers(interaction.discardTingIds ?? EMPTY_ID_SET);
  }

  private ensureTingMarkerAssets(): TingMarkerAssets {
    if (!this.tingMarkerAssets) {
      this.tingMarkerAssets = createTingMarkerAssets(createSparkleTexture(), createMoteTexture());
    }
    return this.tingMarkerAssets;
  }

  private removeTingMarker(tileId: string): void {
    const marker = this.tingMarkers.get(tileId);
    if (!marker) return;
    marker.dispose();
    this.tingMarkers.delete(tileId);
  }

  /** 同步手牌上的打牌听牌菱形标识：仅给仍可打出且打后听牌的手牌挂载 */
  private syncTingMarkers(targetIds: ReadonlySet<string>): void {
    for (const [id, marker] of [...this.tingMarkers]) {
      const placement = this.placements.get(id);
      if (targetIds.has(id) && this.views.has(id) && placement?.zone === TileZone.Hand) continue;
      marker.dispose();
      this.tingMarkers.delete(id);
    }
    if (targetIds.size === 0) return;
    const assets = this.ensureTingMarkerAssets();
    const anchor = tingMarkerAnchor(getTingMarkerPlacement());
    let changed = false;
    for (const id of targetIds) {
      const view = this.views.get(id);
      const placement = this.placements.get(id);
      if (!view || placement?.zone !== TileZone.Hand) continue;
      let marker = this.tingMarkers.get(id);
      if (!marker) {
        marker = new TingDiscardMarker(assets, (this.tingMarkerPhaseSeq++ % 7) * 0.9);
        view.root.add(marker.group);
        this.tingMarkers.set(id, marker);
        changed = true;
      }
      marker.setBasePosition(anchor.x, anchor.y, anchor.z);
    }
    if (changed) this.markActivity();
  }

  private refreshTingMarkerPositions(): void {
    if (this.tingMarkers.size === 0) return;
    const anchor = tingMarkerAnchor(getTingMarkerPlacement());
    for (const marker of this.tingMarkers.values()) marker.setBasePosition(anchor.x, anchor.y, anchor.z);
    this.markActivity();
  }

  private updateTingMarkers(dt: number): void {
    if (this.tingMarkers.size === 0) return;
    for (const marker of this.tingMarkers.values()) marker.update(dt, this.elapsed);
  }

  /** 悬浮预览：浮起指定手牌（传空数组取消） */
  setClaimPreview(tileIds: readonly string[]): void {
    const next = [...new Set(tileIds)].filter((id) => this.views.has(id));
    const same =
      next.length === this.previewTileIds.length && next.every((id, index) => id === this.previewTileIds[index]);
    if (same) return;
    this.markActivity();
    const nextSet = new Set(next);
    for (const id of this.previewTileIds) {
      if (nextSet.has(id)) continue;
      const view = this.views.get(id);
      const base = this.targets.get(id);
      if (view && base) {
        view.animateTo(base, { duration: 0.22, arc: 0.04 });
        this.activeViews.add(view);
      }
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
      this.activeViews.add(view);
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
    if (p.zone === TileZone.Hand) return wallDrawOrigin(this.snapshot ?? undefined);
    if (p.zone === TileZone.OtherHand) return wallDrawOrigin(this.snapshot ?? undefined);
    if (p.zone === TileZone.Flower) return wallDrawOrigin(this.snapshot ?? undefined);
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
    const labels: Array<string | null> = [null, null, null, null];
    for (let i = 0; i < Math.min(order.length, 4); i += 1) {
      const pid = order[i];
      const rel = (i - viewerIdx + 4) % 4;
      const playerName = snapshot.scoreboard?.names[pid]?.trim();
      labels[rel] = playerName || null;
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
    this.markActivity();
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
      // 悬浮命中做节流，避免高频 pointermove 反复 raycast + 全量投影
      const now = performance.now();
      if (now - this.lastHoverPickAt < HOVER_PICK_INTERVAL_MS) return;
      this.lastHoverPickAt = now;
      const hit = this.pickTile(ev.clientX, ev.clientY);
      this.canvas.style.cursor = hit ? 'pointer' : 'default';
      return;
    }
    this.markActivity();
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
        // 拖拽中的牌不在补间集合内，直接同步落影
        this.drag.view.syncShadow();
      }
      ev.preventDefault();
    }
  };

  private onPointerUp = (ev: PointerEvent): void => {
    const down = this.pointerDown;
    if (!down || down.pointerId !== ev.pointerId) return;
    this.pointerDown = null;
    this.markActivity();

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
      this.activeViews.add(drag.view);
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
    this.activeViews.add(drag.view);
    this.canvas.style.cursor = 'default';
    this.updateSelectionAndHint();
  }

  /** 手牌被选中后从外部触发拖拽取消等辅助操作 */
  setSelected(id: string | null): void {
    this.interaction = { ...this.interaction, selectedId: id };
    this.updateSelectionAndHint();
  }

  private markActivity(): void {
    this.lastActivityAt = performance.now();
    // 静止期间用定时器降频刷新；一旦有交互立即取消降频并恢复逐帧渲染
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = null;
      if (this.rafId === null && !this.disposed && !document.hidden) {
        this.rafId = requestAnimationFrame(this.frame);
      }
    }
  }

  private stepAnimations(dt: number): void {
    if (this.activeViews.size === 0) return;
    for (const view of this.activeViews) {
      if (!view.update(dt)) this.activeViews.delete(view);
    }
  }

  /** 是否处于静止状态：没有补间/拖拽/落点交互，且距离上次交互已超过阈值 */
  private isIdle(now: number): boolean {
    if (this.activeViews.size > 0) return false;
    if (this.tingMarkers.size > 0) return false;
    if (this.drag || this.pointerDown) return false;
    // 选中光环/落点提示仍在脉动时保持流畅帧率
    if (this.selectionRing.visible || this.dropHint.visible) return false;
    if (this.elapsed - this.diceShakeStart < 1.0) return false;
    if (this.discardMarker.visible && this.markerPop < 1) return false;
    return now - this.lastActivityAt > IDLE_DELAY_MS;
  }

  /** 调度下一次渲染：活动状态跟随 rAF，静止状态用定时器降到低频，避免每秒 60 次空唤醒 */
  private scheduleNextFrame(idle: boolean): void {
    if (this.disposed || this.rafId !== null || this.idleTimer !== null || document.hidden) return;
    if (idle) {
      const delay = Math.max(0, IDLE_FRAME_INTERVAL_MS - (performance.now() - this.lastRenderAt));
      this.idleTimer = window.setTimeout(() => {
        this.idleTimer = null;
        if (this.disposed || document.hidden || this.rafId !== null) return;
        this.rafId = requestAnimationFrame(this.frame);
      }, delay);
      return;
    }
    this.rafId = requestAnimationFrame(this.frame);
  }

  private frame = (now: number): void => {
    if (this.disposed) return;
    this.rafId = null;
    // 页面不可见时停止调度，可见后由 visibilitychange 恢复，避免后台空转
    if (document.hidden) return;
    const frameStart = performance.now();
    const idle = this.isIdle(frameStart);
    const minInterval = idle ? IDLE_FRAME_INTERVAL_MS : ACTIVE_FRAME_INTERVAL_MS;
    if (frameStart - this.lastRenderAt < minInterval * 0.9) {
      this.scheduleNextFrame(idle);
      return;
    }
    const maxDt = idle ? (IDLE_FRAME_INTERVAL_MS / 1000) * 1.5 : 0.05;
    const dt = Math.min(Math.max((now - this.lastTime) / 1000, 0), maxDt);
    this.lastTime = now;
    this.lastRenderAt = frameStart;
    this.elapsed += dt;

    this.stepAnimations(dt);
    this.updateTingMarkers(dt);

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
    this.updateSceneAmbience();

    this.renderFrame();
    this.recordPerfFrame(frameStart, performance.now(), idle);
    this.scheduleNextFrame(this.isIdle(performance.now()));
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
      this.stepAnimations(1 / fps);
      this.elapsed += 1 / fps;
      this.updateTingMarkers(1 / fps);
      this.updateDiscardMarkerAnimation(1 / fps);
      this.updateSceneAmbience();
    }
    this.renderFrame();
  }

  render(): void {
    this.renderFrame();
  }

  getTileIds(): string[] {
    return [...this.views.keys()];
  }

  getPlacements(): TilePlacement[] {
    return [...this.placements.values()];
  }

  takeScreenshotDataUrl(): string {
    this.renderFrame();
    return this.canvas.toDataURL('image/png');
  }

  /** 某张牌当前（或目标）屏幕坐标（本地画布坐标，取牌中心） */
  getTileCanvasPosition(tileId: string): { x: number; y: number } | null {
    const view = this.views.get(tileId);
    if (!view) return null;
    const target = this.targets.get(tileId);
    const v = (target?.position ?? view.root.position).clone().project(this.camera);
    const size = canvasLocalSize(this.canvas);
    return {
      x: ((v.x + 1) / 2) * size.width,
      y: ((1 - v.y) / 2) * size.height,
    };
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

  /** 其他玩家手牌行正中间上方的屏幕坐标（用于挂听牌小标识） */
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
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    window.removeEventListener('resize', this.resize);
    window.removeEventListener('orientationchange', this.resize);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.resizeObserver?.disconnect();
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerCancel);
    this.canvas.removeEventListener('lostpointercapture', this.onPointerCancel);
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    for (const marker of this.tingMarkers.values()) marker.dispose();
    this.tingMarkers.clear();
    if (this.tingMarkerAssets) {
      disposeTingMarkerAssets(this.tingMarkerAssets);
      this.tingMarkerAssets = null;
    }
    for (const view of this.views.values()) view.dispose();
    this.views.clear();
    this.activeViews.clear();
    this.shadowBatch.dispose();
    this.assets.dispose();
    this.backdropUnitGeo?.dispose();
    this.renderer.dispose();
  }
}
