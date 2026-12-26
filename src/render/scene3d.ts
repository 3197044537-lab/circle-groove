/** 3D 圆柱多圆盘渲染与交互（Three.js：发光多边形 / 光点 / 拾取拖点 / 相机丝滑切盘）。 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import {
  TAU, angleForStep, angleOf, buildTimeline, discHeights, freshPrevPhase, levelFromWorldRadius,
  phaseAt, playheadAt, pointRadialFactor, polarToXZ, snapStep, stepAt, stepsCrossed, wrapStep, clamp,
} from '../core/music';
import type { Store } from '../core/store';
import { BASE_RADIUS, DISC_NEUTRAL, VOICE_COLORS, type Disc, type ProjectState } from '../core/types';
import type { AudioEngine } from '../audio/engine';

const FOCUS_TWEEN_MS = 520;
/** 视图过渡：编辑 ↔ 圆柱播放。 */
const VIEW_TWEEN_MS = 520;
/** 编辑视图（单独一盘）与播放视图（圆柱）的镜头距离。 */
const EDIT_DIST = 7.6;
const PLAY_DIST = 15.6;
const HIT_RADIUS_PX = 18;
const WHITE = new THREE.Color(0xffffff);

interface CamTween {
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  t0: number;
  dur: number;
}

interface DragState {
  discId: string;
  trackId: string;
  index: number;
  pointerId: number;
}

interface DiscVisual {
  id: string;
  sig: string;
  group: THREE.Group;
  steps: number;
  beats: number;
  loopSeconds: number;
  y: number;
  radius: number;
  active: boolean;
  stepDots: THREE.Sprite[];
  vertexSprites: Map<string, THREE.Sprite[]>;
  vertexPulse: Map<string, number[]>;
  /** 扫棍组（雷达式播放头：柔光针 + 末端小光点），绕盘心旋转。 */
  sweep: THREE.Group;
  head: THREE.Sprite;
  core: THREE.Sprite;
  /** 层名标签（圆柱播放视图里显示；单盘编辑视图隐藏）。 */
  label: THREE.Sprite;
  stepPulse: number;
  lastPhase: number;
  lastStep: number;
  /** 上一帧是否是“正在播放的那一盘”（用于段间切换/暂停恢复时重置相位，避免误触发）。 */
  wasHead: boolean;
  /** 这个盘里画了多少条功能环（= 可见音轨数）。 */
  ringCount: number;
  /** 时间环上的步进点每隔多少步画一颗（steps > 64 时稀疏显示，最多 64 颗）。 */
  dotEvery: number;
}

interface PanDrag {
  pointerId: number;
  startX: number;
  startY: number;
  startTargetY: number;
  startCamY: number;
  moved: boolean;
}

interface VertexRef {
  trackId: string;
  index: number;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function makeGlowTexture(): THREE.Texture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.18, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.42, 'rgba(255,255,255,0.38)');
  grad.addColorStop(0.72, 'rgba(255,255,255,0.09)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class GrooveScene {
  private readonly container: HTMLElement;
  private readonly store: Store;
  private readonly engine: AudioEngine;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly glowTex: THREE.Texture;
  private readonly clock = new THREE.Clock();

  private readonly discsGroup = new THREE.Group();
  private readonly discVisuals = new Map<string, DiscVisual>();
  private skeleton: THREE.Group | null = null;
  private skeletonSig = '';

  private readonly lineMaterials = new Set<LineMaterial>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly plane = new THREE.Plane();
  private readonly tmpV = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();

  private width = 1;
  private height = 1;

  private camTween: CamTween | null = null;
  private lastFocusY = 0;
  private hasFocused = false;
  private lastActiveId = '';

  private drag: DragState | null = null;
  private panDrag: PanDrag | null = null;
  private suppressContextDeleteUntil = 0;
  private lastPlayheadDiscId = '';
  private wasPlaying = false;
  /** 上一帧的逻辑时间（用于刚开始播放时，从“暂停点/起点”算起，而不是从这一帧的当前时间算起）。 */
  private lastTime = 0;
  /** 视图模式：edit = 分开编辑（只显示当前盘、镜头拉近）；play = 圆柱播放（所有盘、镜头拉远）。 */
  private viewMode: 'edit' | 'play' = 'edit';
  private downInfo: { x: number; y: number; pointerId: number } | null = null;
  private hoverKey = '';
  private raf = 0;
  private disposed = false;

  private readonly onPointerDownBound = (e: PointerEvent): void => this.onPointerDown(e);
  private readonly onPointerMoveBound = (e: PointerEvent): void => this.onPointerMove(e);
  private readonly onPointerUpBound = (e: PointerEvent): void => this.onPointerUp(e);
  private readonly onDblClickBound = (e: MouseEvent): void => this.onDblClick(e);
  private readonly onContextMenuBound = (e: MouseEvent): void => this.onContextMenu(e);
  private readonly onResizeBound = (): void => this.resize();

  constructor(container: HTMLElement, store: Store, engine: AudioEngine) {
    this.container = container;
    this.store = store;
    this.engine = engine;
    this.glowTex = makeGlowTexture();

    const rect = container.getBoundingClientRect();
    this.width = Math.max(1, Math.floor(rect.width));
    this.height = Math.max(1, Math.floor(rect.height));

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(this.width, this.height);
    this.renderer.setClearColor(0x03050b, 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.92;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
    this.renderer.domElement.setAttribute('data-testid', 'stage');
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x03050b);
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.2));

    this.camera = new THREE.PerspectiveCamera(42, this.width / this.height, 0.1, 300);
    this.camera.position.set(0.6, 5.0, 12.8);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minDistance = 4.2;
    this.controls.maxDistance = 34;
    this.controls.minPolarAngle = 0.28;
    this.controls.maxPolarAngle = 1.46;
    this.controls.rotateSpeed = 0.6;
    this.controls.zoomSpeed = 0.8;
    this.controls.update();

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(this.width, this.height), 0.3, 0.34, 0.28);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.scene.add(this.buildStars());
    this.scene.add(this.discsGroup);

    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onPointerDownBound);
    window.addEventListener('pointermove', this.onPointerMoveBound);
    window.addEventListener('pointerup', this.onPointerUpBound);
    window.addEventListener('pointercancel', this.onPointerUpBound);
    el.addEventListener('dblclick', this.onDblClickBound);
    el.addEventListener('contextmenu', this.onContextMenuBound);
    window.addEventListener('resize', this.onResizeBound);
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(this.onResizeBound);
      this.ro.observe(container);
    }

    this.syncState(store.state, { immediate: true });
    this.raf = requestAnimationFrame(this.animate);
  }

  private ro: ResizeObserver | null = null;

  // ───────────────────────────── 场景搭建 ─────────────────────────────

  private buildStars(): THREE.Points {
    const n = 520;
    const pos = new Float32Array(n * 3);
    let seed = 1234567;
    const rnd = (): number => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < n; i++) {
      const r = 16 + rnd() * 26;
      const theta = rnd() * TAU;
      const phi = Math.acos(2 * rnd() - 1);
      pos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      pos[i * 3 + 1] = r * Math.cos(phi) * 0.75;
      pos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      color: 0x7fb4ff, size: 0.075, sizeAttenuation: true, transparent: true, opacity: 0.55,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    return new THREE.Points(geo, mat);
  }

  private rebuildSkeleton(state: ProjectState, heights: number[]): void {
    if (this.skeleton) this.disposeObject(this.skeleton);
    const g = new THREE.Group();
    const n = state.discs.length;
    const spacing = state.spacing;
    const rMax = Math.max(...state.discs.map((d) => BASE_RADIUS * d.radius)) + 0.22;
    const yTop = heights[0] + spacing * 0.62;
    const yBot = heights[n - 1] - spacing * 0.62;

    // 竖向母线：把多层圆环“摞成圆柱”
    const vPos: number[] = [];
    const lines = 20;
    for (let i = 0; i < lines; i++) {
      const a = (i / lines) * TAU;
      const x = rMax * Math.sin(a);
      const z = -rMax * Math.cos(a);
      vPos.push(x, yBot, z, x, yTop, z);
    }
    const vGeo = new THREE.BufferGeometry();
    vGeo.setAttribute('position', new THREE.Float32BufferAttribute(vPos, 3));
    const vMat = new THREE.LineBasicMaterial({
      color: 0x6fc8ff, transparent: true, opacity: 0.11, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    g.add(new THREE.LineSegments(vGeo, vMat));

    // 间隔圆环：盘与盘之间再摞几道细环 → 圆柱的“环带”
    const ringGap = spacing / 3;
    const top = heights[0] + spacing * 0.33;
    const bottom = heights[n - 1] - spacing * 0.33;
    const ringGeo = new THREE.TorusGeometry(rMax, 0.0045, 4, 128);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x7fd8ff, transparent: true, opacity: 0.10, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    for (let y = top; y >= bottom - 1e-6; y -= ringGap) {
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = y;
      g.add(ring);
    }

    // 中心轴
    const axisGeo = new THREE.CylinderGeometry(0.012, 0.012, yTop - yBot, 8);
    const axisMat = new THREE.MeshBasicMaterial({
      color: 0xbfe6ff, transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const axis = new THREE.Mesh(axisGeo, axisMat);
    axis.position.y = (yTop + yBot) / 2;
    g.add(axis);

    this.scene.add(g);
    this.skeleton = g;
  }

  private makeSprite(color: THREE.ColorRepresentation, scale: number, opacity: number): THREE.Sprite {
    const mat = new THREE.SpriteMaterial({
      map: this.glowTex, color, transparent: true, opacity,
      blending: THREE.AdditiveBlending, depthWrite: false, depthTest: true,
    });
    const sp = new THREE.Sprite(mat);
    sp.scale.set(scale, scale, 1);
    sp.userData.baseScale = scale;
    sp.userData.baseOpacity = opacity;
    return sp;
  }

  private makeRing(radius: number, tube: number, color: THREE.Color, opacity: number): THREE.Mesh {
    const geo = new THREE.TorusGeometry(radius, tube, 6, 128);
    const mat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const m = new THREE.Mesh(geo, mat);
    m.rotation.x = Math.PI / 2;
    return m;
  }

  private makeLabelSprite(text: string, color: THREE.Color): THREE.Sprite {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 112;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, c.width, c.height);
    g.font = '700 56px "Segoe UI", "Microsoft YaHei", system-ui, sans-serif';
    g.textBaseline = 'middle';
    g.textAlign = 'center';
    g.lineWidth = 8;
    g.strokeStyle = 'rgba(3,6,14,0.9)';
    g.strokeText(text, c.width / 2, c.height / 2 + 2, c.width - 24);
    g.shadowColor = 'rgba(120,200,255,0.6)';
    g.shadowBlur = 10;
    g.fillStyle = '#eaf5ff';
    g.fillText(text, c.width / 2, c.height / 2 + 2, c.width - 24);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false });
    mat.userData.ownTexture = true;
    const sp = new THREE.Sprite(mat);
    sp.scale.set(2.1, 0.37, 1);
    sp.renderOrder = 10;
    sp.userData.baseScale = 2.1;
    sp.userData.baseOpacity = 1;
    void color;
    return sp;
  }

  private buildDiscVisual(disc: Disc, index: number, y: number, active: boolean, canvasHeight: number, bpm: number): DiscVisual {
    const group = new THREE.Group();
    group.position.set(0, y, 0);
    const R = BASE_RADIUS * disc.radius;
    const neutral = new THREE.Color(DISC_NEUTRAL);
    const white = new THREE.Color(0xffffff);
    const dim = active ? 1 : 0.42;
    const steps = disc.steps;

    // 盘边界 = 时间环（中性色）。没有盘面填充、没有光晕、没有装饰同心环、没有圆柱骨架。
    group.add(this.makeRing(R, active ? 0.009 : 0.006, neutral, active ? 0.55 : 0.3));

    // 四向刻度（盘外的小刻度：0 / 90 / 180 / 270 度）
    const tickPos: number[] = [];
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * TAU;
      const r1 = R * 1.02;
      const r2 = R * 1.08;
      tickPos.push(r1 * Math.sin(a), 0.004, -r1 * Math.cos(a), r2 * Math.sin(a), 0.004, -r2 * Math.cos(a));
    }
    const tickGeo = new THREE.BufferGeometry();
    tickGeo.setAttribute('position', new THREE.Float32BufferAttribute(tickPos, 3));
    const tickMat = new THREE.LineBasicMaterial({ color: neutral, transparent: true, opacity: 0.4 * dim, depthWrite: false });
    group.add(new THREE.LineSegments(tickGeo, tickMat));

    // 时间环上的步进小点（盘外缘内侧）：扫棍扫到哪一步，哪一颗亮
    const stepDots: THREE.Sprite[] = [];
    const dotColor = neutral.clone().lerp(white, 0.4);
    // 步数很密（识别出来的盘可到 128 步）时，时间环上的刻度点稀疏显示，最多 64 颗
    const dotEvery = Math.max(1, Math.ceil(steps / 64));
    for (let i = 0; i < steps; i += dotEvery) {
      const a = angleForStep(i, steps);
      const p = polarToXZ(a, R * 0.955);
      const sp = this.makeSprite(dotColor, active ? 0.048 : 0.034, active ? 0.5 : 0.3);
      sp.position.set(p.x, 0.01, p.z);
      sp.userData.stepIndex = i;
      group.add(sp);
      stepDots.push(sp);
    }

    // 每条形状音轨 = 一个功能环（半径 = 该音轨的 ring，表示它的基准圈）+ 多边形 + 顶点；颜色 = 音色色
    const vertexSprites = new Map<string, THREE.Sprite[]>();
    const vertexPulse = new Map<string, number[]>();
    let ringCount = 0;
    for (const track of disc.tracks) {
      if (!track.visible) continue;
      // 普通轨颜色 = 音色色；识别出来的采样轨用对象自己的身份色（track.color）
      const tColor = new THREE.Color(track.color || VOICE_COLORS[track.voice] || '#9fd0ff');
      const ringFactor = pointRadialFactor(clamp(track.ring ?? 0.85, 0, 1));
      group.add(this.makeRing(R * ringFactor, 0.0045, tColor, active ? 0.42 : 0.2));
      ringCount += 1;

      const pts = track.points;
      const seq: { x: number; z: number }[] = [];
      for (const p of pts) seq.push(polarToXZ(angleForStep(p.step, steps), R * pointRadialFactor(p.level)));
      let lineSeq: { x: number; z: number }[] = seq;
      if (track.closed && seq.length >= 3) lineSeq = [...seq, seq[0]];
      if (lineSeq.length >= 2) {
        const arr: number[] = [];
        for (const p of lineSeq) arr.push(p.x, 0.014, p.z);
        const geo = new LineGeometry();
        geo.setPositions(arr);
        const mat = new LineMaterial({
          color: tColor, linewidth: active ? 1.9 : 1.15, transparent: true,
          opacity: active ? 0.9 : 0.45, depthWrite: false, blending: THREE.AdditiveBlending,
        });
        mat.resolution.set(this.width, this.height);
        this.lineMaterials.add(mat);
        const line = new Line2(geo, mat);
        line.frustumCulled = false;
        line.computeLineDistances();
        group.add(line);
      }
      const sprites: THREE.Sprite[] = [];
      const pulses: number[] = [];
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const q = seq[i];
        const level = clamp(p.level, 0, 1);
        const scale = (active ? 0.16 : 0.1) + 0.08 * level;
        const sp = this.makeSprite(tColor, scale, active ? 0.86 : 0.46);
        sp.position.set(q.x, 0.02, q.z);
        sp.userData.baseColor = tColor.clone();
        group.add(sp);
        sprites.push(sp);
        pulses.push(0);
      }
      vertexSprites.set(track.id, sprites);
      vertexPulse.set(track.id, pulses);
    }

    // 播放头 = 一根干净的细指针（像钟表秒针 / 雷达指针）：盘心 → 盘缘的细线 + 针尖一个小亮点；亮度低于音环
    const sweep = new THREE.Group();
    sweep.position.y = 0.03;
    sweep.visible = false; // 默认不显示；每帧由 animate 只给“正在播放的那一盘”打开
    group.add(sweep);
    {
      const geo = new LineGeometry();
      geo.setPositions([0, 0, 0, 0, 0, -R]);
      const mat = new LineMaterial({
        color: neutral.clone().lerp(white, 0.7), linewidth: active ? 2.1 : 1.2, transparent: true,
        opacity: active ? 0.85 : 0.4, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      mat.resolution.set(this.width, this.height);
      this.lineMaterials.add(mat);
      const line = new Line2(geo, mat);
      line.frustumCulled = false;
      line.computeLineDistances();
      sweep.add(line);
    }
    // 针尖的小亮点（跟随该盘音量：静音时明显变暗）
    const volScale = 0.55 + 0.45 * clamp(disc.volume ?? 0.85, 0, 1);
    const head = this.makeSprite(neutral.clone().lerp(white, 0.45), (active ? 0.14 : 0.08) * volScale, (active ? 0.85 : 0.45) * volScale);
    head.position.set(0, 0.02, -R);
    sweep.add(head);
    // 圆心的小轴承点
    const core = this.makeSprite(neutral.clone().lerp(white, 0.6), active ? 0.075 : 0.045, active ? 0.75 : 0.4);
    core.position.set(0, 0.02, 0);
    sweep.add(core);

    // 层名标签（放盘左侧）
    const label = this.makeLabelSprite(`${String(index + 1).padStart(2, '0')}  ${disc.name}`, neutral);
    label.position.set(-(R + 1.15), 0.16, 0.2);
    label.material.opacity = active ? 0.82 : 0.45;
    group.add(label);

    void canvasHeight;
    this.discsGroup.add(group);
    return {
      id: disc.id, sig: '', group, steps, beats: disc.beats, loopSeconds: (disc.beats * 60) / bpm, y,
      radius: R, active, stepDots, vertexSprites, vertexPulse, sweep, head, core, label,
      stepPulse: 0, lastPhase: -1, lastStep: -1, wasHead: false, ringCount, dotEvery,
    };
  }

  private disposeObject(obj: THREE.Object3D): void {
    obj.traverse((o) => {
      const anyO = o as THREE.Mesh;
      if (anyO.geometry) anyO.geometry.dispose();
      const mat = (anyO as unknown as { material?: THREE.Material | THREE.Material[] }).material;
      const mats = Array.isArray(mat) ? mat : mat ? [mat] : [];
      for (const m of mats) {
        if (m instanceof LineMaterial) this.lineMaterials.delete(m);
        const ud = m.userData as { ownTexture?: boolean };
        const map = (m as THREE.SpriteMaterial).map;
        if (ud.ownTexture && map) map.dispose();
        m.dispose();
      }
    });
    obj.removeFromParent();
  }

  private disposeVisual(v: DiscVisual): void {
    this.disposeObject(v.group);
  }

  /** 决定是否需要重建某个盘的视觉内容（不含 active：高亮切换只在旧/新当前盘上重建，避免切盘时全盘重建卡顿）。 */
  private signature(disc: Disc, index: number): string {
    const tr = disc.tracks.map((t) => {
      const pts = t.points.map((p) => `${p.step.toFixed(3)}/${p.level.toFixed(3)}`).join(',');
      return `${t.id}:${t.voice}:${t.visible ? 1 : 0}:${t.closed ? 1 : 0}:${t.ring ?? 0.85}:${pts}`;
    });
    return `${index}|${disc.steps}|${disc.radius}|${disc.name}|${tr.join('~')}`;
  }

  syncState(state: ProjectState, opts: { immediate?: boolean } = {}): void {
    const heights = discHeights(state.discs.length, state.spacing);
    const activeId = state.activeDiscId;
    const alive = new Set<string>();

    state.discs.forEach((disc, i) => {
      alive.add(disc.id);
      const y = heights[i];
      const active = disc.id === activeId;
      const sig = this.signature(disc, i);
      const prev = this.discVisuals.get(disc.id);
      let cur: DiscVisual;
      // 需要重建：没有 / 内容变了 / 高亮状态变了（active 切换）。后一种只会落在旧当前盘与新当前盘上。
      if (!prev || prev.sig !== sig || prev.active !== active) {
        if (prev) this.disposeVisual(prev);
        const nv = this.buildDiscVisual(disc, i, y, active, this.height, state.bpm);
        // 继承播放时序状态：编辑（拖点/改参数/切高亮）造成的重建，不能把这一盘当成“刚轮到”而补触发整段音
        if (prev) {
          nv.wasHead = prev.wasHead;
          nv.lastPhase = prev.lastPhase;
          nv.lastStep = prev.lastStep;
          nv.stepPulse = prev.stepPulse;
        }
        nv.sig = sig;
        this.discVisuals.set(disc.id, nv);
        cur = nv;
      } else {
        prev.group.position.y = y;
        cur = prev;
      }
      cur.y = y;
      cur.steps = disc.steps;
      cur.beats = disc.beats;
      cur.loopSeconds = (disc.beats * 60) / state.bpm;
      cur.active = active;
      cur.radius = BASE_RADIUS * disc.radius;
    });

    for (const [id, v] of [...this.discVisuals]) {
      if (!alive.has(id)) {
        this.disposeVisual(v);
        this.discVisuals.delete(id);
      }
    }

    // 视角：编辑模式只显示当前盘（立即切过去，无延迟）；播放模式显示整根圆柱
    const activeIdx = state.discs.findIndex((d) => d.id === activeId);
    const activeY = activeIdx >= 0 ? heights[activeIdx] : 0;
    const activeChanged = activeId !== this.lastActiveId;
    if (!this.hasFocused) {
      this.applyViewMode(this.viewMode, true);
      this.hasFocused = true;
    } else if (activeChanged) {
      if (this.viewMode === 'edit') {
        this.applyViewMode('edit', true); // 编辑切盘：直接切到新盘（不等待过渡）
      } else if (this.camTween) {
        this.applyViewMode('play', false); // 正在切视图/滑动中又切了盘 → 重新指向新盘
      } else {
        this.focusOn(activeY, false); // 播放模式：段切换时平滑滑到正在播放的盘
      }
    } else if (Math.abs(activeY - this.lastFocusY) > 1e-4) {
      this.focusOn(activeY, this.viewMode === 'edit'); // 盘高度变了（增删盘 / 间距）
    }
    this.lastFocusY = activeY;
    this.lastActiveId = activeId;

    // 立即同步可见性（不等下一帧）：编辑视图只露当前盘；播放视图全部露出
    for (const v of this.discVisuals.values()) {
      v.group.visible = this.viewMode === 'play' || v.id === activeId;
      v.label.visible = this.viewMode === 'play';
    }
  }

  /** 切换全局视图：edit = 分开编辑（只显示当前盘、镜头拉近）；play = 圆柱播放（所有盘、镜头拉远）。 */
  private applyViewMode(mode: 'edit' | 'play', immediate: boolean): void {
    this.viewMode = mode;
    const state = this.store.state;
    const heights = discHeights(state.discs.length, state.spacing);
    const idx = state.discs.findIndex((d) => d.id === state.activeDiscId);
    const y = idx >= 0 ? heights[idx] : 0;
    const target = new THREE.Vector3(0, y, 0);
    const dir = this.camera.position.clone().sub(this.controls.target);
    if (dir.lengthSq() < 1e-6) dir.set(0.05, 0.32, 0.94);
    dir.normalize();
    const dist = mode === 'edit' ? EDIT_DIST : PLAY_DIST;
    const toPos = target.clone().addScaledVector(dir, dist);
    if (immediate) {
      this.camera.position.copy(toPos);
      this.controls.target.copy(target);
      this.controls.update();
      this.camTween = null;
      if (!this.drag) this.controls.enabled = true;
      return;
    }
    this.camTween = {
      fromPos: this.camera.position.clone(), toPos,
      fromTarget: this.controls.target.clone(), toTarget: target,
      t0: performance.now(), dur: VIEW_TWEEN_MS,
    };
    this.controls.enabled = false;
  }

  private focusOn(y: number, immediate: boolean): void {
    const target = new THREE.Vector3(0, y, 0);
    if (immediate) {
      const delta = y - this.controls.target.y;
      this.camera.position.y += delta;
      this.controls.target.copy(target);
      this.controls.update();
      this.camTween = null;
      return;
    }
    const delta = y - this.controls.target.y;
    const toPos = this.camera.position.clone();
    toPos.y += delta;
    this.camTween = {
      fromPos: this.camera.position.clone(), toPos,
      fromTarget: this.controls.target.clone(), toTarget: target,
      t0: performance.now(), dur: FOCUS_TWEEN_MS,
    };
    this.controls.enabled = false;
  }

  // ───────────────────────────── 交互 ─────────────────────────────

  private localPoint(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  private setRay(clientX: number, clientY: number): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
  }

  private planePoint(clientX: number, clientY: number, y: number): THREE.Vector3 | null {
    this.setRay(clientX, clientY);
    this.plane.set(new THREE.Vector3(0, 1, 0), -y);
    const out = new THREE.Vector3();
    const hit = this.raycaster.ray.intersectPlane(this.plane, out);
    return hit ? out : null;
  }

  /** 只命中当前盘上的顶点（屏幕空间距离）。 */
  private hitVertex(clientX: number, clientY: number): VertexRef | null {
    const active = this.store.activeDisc;
    if (!active) return null;
    const v = this.discVisuals.get(active.id);
    if (!v) return null;
    const p = this.localPoint(clientX, clientY);
    const rect = this.renderer.domElement.getBoundingClientRect();
    // 命中规则：选中轨的顶点优先（阈值放宽到 22px）；没有选中轨候选时，取所有轨中最近的（18px）。
    // 这样两条轨/两个顶点投影叠在一起时，先点一下选中哪条轨，就一定能抓到自己要的那个点。
    const selected = this.store.state.selectedTrackId;
    let selBest: VertexRef | null = null;
    let selD = HIT_RADIUS_PX + 4;
    let anyBest: VertexRef | null = null;
    let anyD = HIT_RADIUS_PX;
    for (const track of active.tracks) {
      if (!track.visible) continue;
      const arr = v.vertexSprites.get(track.id);
      if (!arr) continue;
      const isSel = track.id === selected;
      for (let i = 0; i < arr.length; i++) {
        const sp = arr[i];
        this.tmpV.copy(sp.position);
        this.tmpV.y += v.y;
        this.tmpV.project(this.camera);
        const sx = (this.tmpV.x * 0.5 + 0.5) * rect.width;
        const sy = (-this.tmpV.y * 0.5 + 0.5) * rect.height;
        const d = Math.hypot(sx - p.x, sy - p.y);
        if (isSel && d < selD) {
          selD = d;
          selBest = { trackId: track.id, index: i };
        }
        if (d < anyD) {
          anyD = d;
          anyBest = { trackId: track.id, index: i };
        }
      }
    }
    return selBest ?? anyBest;
  }

  /** 射线命中的最近圆盘（点圆盘面切换）。 */
  private pickDisc(clientX: number, clientY: number): string | null {
    this.setRay(clientX, clientY);
    let bestId: string | null = null;
    let bestDist = Infinity;
    for (const [id, v] of this.discVisuals) {
      if (!v.group.visible) continue; // 编辑视图里其它盘是隐藏的，不参与点选
      this.plane.set(new THREE.Vector3(0, 1, 0), -v.y);
      const pt = new THREE.Vector3();
      const hit = this.raycaster.ray.intersectPlane(this.plane, pt);
      if (!hit) continue;
      if (Math.hypot(pt.x, pt.z) > v.radius * 1.07) continue;
      const dist = this.camera.position.distanceTo(pt);
      if (dist < bestDist) {
        bestDist = dist;
        bestId = id;
      }
    }
    return bestId;
  }

  private beginPan(e: PointerEvent): void {
    this.panDrag = {
      pointerId: e.pointerId, startX: e.clientX, startY: e.clientY,
      startTargetY: this.controls.target.y, startCamY: this.camera.position.y, moved: false,
    };
    this.camTween = null;
    this.controls.enabled = false;
    this.renderer.domElement.style.cursor = 'ns-resize';
    try { this.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    e.preventDefault();
  }

  /** 上下平移视角：相机与看向点一起沿 Y 移动（世界单位/像素按当前距离换算）。 */
  private applyPan(p: PanDrag, clientY: number): void {
    const dy = clientY - p.startY;
    if (Math.abs(dy) > 2) p.moved = true;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const dist = this.camera.position.distanceTo(this.controls.target);
    const worldPerPx = (2 * dist * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / Math.max(1, rect.height);
    const heights = discHeights(this.store.state.discs.length, this.store.state.spacing);
    const pad = this.store.state.spacing * 2.5;
    const minY = (heights.length ? Math.min(...heights) : 0) - pad;
    const maxY = (heights.length ? Math.max(...heights) : 0) + pad;
    const ny = clamp(p.startTargetY + dy * worldPerPx, minY, maxY);
    this.controls.target.y = ny;
    this.camera.position.y = p.startCamY + (ny - p.startTargetY);
  }

  /**
   * 形状库拖入用：返回落点命中的圆盘 + 落点相位（步，可小数，落点方向就是形状第 0 个顶点的位置）。
   * 未命中任何圆盘返回 null。
   */
  pickDropTarget(clientX: number, clientY: number): { discId: string; offsetSteps: number } | null {
    this.setRay(clientX, clientY);
    let best: { discId: string; offsetSteps: number } | null = null;
    let bestDist = Infinity;
    for (const [id, v] of this.discVisuals) {
      if (!v.group.visible) continue; // 只往看得见的盘里放形状（编辑视图只有当前盘；播放视图全部）
      this.plane.set(new THREE.Vector3(0, 1, 0), -v.y);
      const pt = new THREE.Vector3();
      const hit = this.raycaster.ray.intersectPlane(this.plane, pt);
      if (!hit) continue;
      const rho = Math.hypot(pt.x, pt.z);
      if (rho > v.radius * 1.08) continue;
      const dist = this.camera.position.distanceTo(pt);
      if (dist >= bestDist) continue;
      const disc = this.store.state.discs.find((d) => d.id === id);
      if (!disc) continue;
      bestDist = dist;
      const angle = angleOf(pt.x, pt.z);
      best = { discId: id, offsetSteps: Math.round((angle / TAU) * disc.steps * 100) / 100 };
    }
    return best;
  }

  private onPointerDown(e: PointerEvent): void {
    this.engine.unlock();
    // 中键 / 右键（空白处）= 上下拖动视角
    if (e.button === 1 || e.button === 2) {
      if (e.button === 2 && this.hitVertex(e.clientX, e.clientY)) return; // 顶点上的右键留给 contextmenu 删点
      this.beginPan(e);
      return;
    }
    if (e.button !== 0) return;
    const active = this.store.activeDisc;
    if (!active) return;
    const hit = this.hitVertex(e.clientX, e.clientY);
    if (hit) {
      this.store.snapshot();
      this.store.interacting = true;
      if (this.store.state.selectedTrackId !== hit.trackId) this.store.selectTrack(hit.trackId);
      this.drag = { discId: active.id, trackId: hit.trackId, index: hit.index, pointerId: e.pointerId };
      this.controls.enabled = false;
      this.renderer.domElement.style.cursor = 'grabbing';
      try { this.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      e.preventDefault();
    } else if (e.shiftKey) {
      this.beginPan(e);
    } else {
      this.downInfo = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    }
  }

  private onPointerMove(e: PointerEvent): void {
    if (this.panDrag) {
      this.applyPan(this.panDrag, e.clientY);
      return;
    }
    if (this.drag) {
      const s = this.store.state;
      const disc = s.discs.find((d) => d.id === this.drag!.discId);
      const track = disc?.tracks.find((t) => t.id === this.drag!.trackId);
      const v = this.discVisuals.get(this.drag.discId);
      if (!disc || !track || !v) return;
      const pt = this.planePoint(e.clientX, e.clientY, v.y);
      if (!pt) return;
      const rawAngle = angleOf(pt.x, pt.z);
      const rawStep = (rawAngle / TAU) * disc.steps;
      const free = e.altKey;
      const step = free ? Math.round(wrapStep(rawStep, disc.steps) * 100) / 100 : snapStep(rawStep, disc.steps);
      const level = levelFromWorldRadius(disc, Math.hypot(pt.x, pt.z));
      this.drag.index = this.store.movePoint(disc.id, track.id, this.drag.index, step, level, { snapshot: false });
      return;
    }
    const hit = this.hitVertex(e.clientX, e.clientY);
    const key = hit ? `${hit.trackId}:${hit.index}` : '';
    if (key !== this.hoverKey) {
      this.hoverKey = key;
      this.renderer.domElement.style.cursor = hit ? 'grab' : '';
    }
  }

  private onPointerUp(e: PointerEvent): void {
    if (this.panDrag) {
      const p = this.panDrag;
      this.panDrag = null;
      if (p.moved) this.suppressContextDeleteUntil = performance.now() + 450;
      try { this.renderer.domElement.releasePointerCapture(p.pointerId); } catch { /* ignore */ }
      if (!this.camTween && !this.drag) this.controls.enabled = true;
      this.renderer.domElement.style.cursor = '';
      return;
    }
    if (this.drag) {
      try { this.renderer.domElement.releasePointerCapture(this.drag.pointerId); } catch { /* ignore */ }
      this.drag = null;
      this.store.interacting = false;
      if (!this.camTween) this.controls.enabled = true;
      this.renderer.domElement.style.cursor = '';
      this.store.touch();
      return;
    }
    const info = this.downInfo;
    this.downInfo = null;
    if (!info || info.pointerId !== e.pointerId) return;
    const moved = Math.hypot(e.clientX - info.x, e.clientY - info.y);
    if (moved > 6) return;
    const id = this.pickDisc(e.clientX, e.clientY);
    if (id && id !== this.store.state.activeDiscId) {
      this.store.setActiveDisc(id);
    }
  }

  private onContextMenu(e: MouseEvent): void {
    e.preventDefault();
    if (performance.now() < this.suppressContextDeleteUntil) return; // 刚才是在上下平移视角，不是删点
    const hit = this.hitVertex(e.clientX, e.clientY);
    const active = this.store.activeDisc;
    if (hit && active) {
      this.store.removePoint(active.id, hit.trackId, hit.index);
    }
  }

  private onDblClick(e: MouseEvent): void {
    const active = this.store.activeDisc;
    if (!active) return;
    const v = this.discVisuals.get(active.id);
    if (!v) return;
    const pt = this.planePoint(e.clientX, e.clientY, v.y);
    if (!pt) return;
    const rho = Math.hypot(pt.x, pt.z);
    if (rho > v.radius * 1.05) return;
    const raws = (angleOf(pt.x, pt.z) / TAU) * active.steps;
    const step = snapStep(raws, active.steps);
    const level = levelFromWorldRadius(active, rho);
    let track = active.tracks.find((t) => t.id === this.store.state.selectedTrackId);
    if (!track) {
      const tid = active.tracks[0]?.id ?? this.store.addTrack(active.id);
      track = active.tracks.find((t) => t.id === tid);
      if (!track) return;
    }
    this.store.addPoint(active.id, track.id, step, level);
  }

  private resize(): void {
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    for (const m of this.lineMaterials) m.resolution.set(w, h);
  }

  // ───────────────────────────── 每帧更新 ─────────────────────────────

  private animate = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.animate);
    const dt = Math.min(0.05, this.clock.getDelta() || 0.016);
    const now = performance.now();

    // 相机 tween
    if (this.camTween) {
      const tw = this.camTween;
      const p = clamp((now - tw.t0) / tw.dur, 0, 1);
      const e = easeInOutCubic(p);
      this.camera.position.lerpVectors(tw.fromPos, tw.toPos, e);
      this.controls.target.lerpVectors(tw.fromTarget, tw.toTarget, e);
      if (p >= 1) {
        this.camTween = null;
        if (!this.drag) this.controls.enabled = true;
      }
    }
    this.controls.update();

    const state = this.store.state;
    let t = this.engine.time;
    let playing = this.engine.playing;
    const timeline = buildTimeline(state.discs, state.bpm);

    // 一遍放完直接停下（不循环）：到了总时长就停住、停在最后一段末尾；再点播放会从头开始（main.togglePlayback 负责 rewind）
    let finishedNow = false;
    if (playing && timeline.total > 0 && t >= timeline.total) {
      this.engine.finishAt(timeline.total);
      playing = false;
      t = timeline.total;
      finishedNow = true;
    }
    void finishedNow;

    // 视图状态机：播放 → 圆柱（所有盘一起露出）；暂停/编辑 → 只露出当前盘（分开编辑、互不遮挡）
    const mode: 'edit' | 'play' = playing ? 'play' : 'edit';
    if (mode !== this.viewMode) this.applyViewMode(mode, false);
    for (const v of this.discVisuals.values()) {
      v.group.visible = mode === 'play' || v.id === state.activeDiscId;
      v.label.visible = mode === 'play'; // 单盘编辑时不显示层名标签（盘名已在左面板），圆柱视图才显示
    }

    // 时间轴：每个圆盘 = 一段时间，按 discs 顺序依次播放（一圈播完 → 下一盘）
    // 放完停在末尾时，播放头停在最后一段的末尾（而不是跳回第一段）
    const atEnd = timeline.total > 0 && t >= timeline.total - 1e-9;
    const head = playheadAt(atEnd ? timeline.total - 1e-6 : t, timeline);
    const headDiscId = head.discId;

    // 跟随播放头：刚开始播放、或播放头进入新的一段时，把当前盘/相机丝滑切到正在播放的圆盘
    let followTo: string | null = null;
    const startedPlaying = playing && !this.wasPlaying;
    if (playing && state.followPlayhead && headDiscId
      && (startedPlaying || headDiscId !== this.lastPlayheadDiscId)
      && headDiscId !== state.activeDiscId) {
      followTo = headDiscId;
    }
    this.lastPlayheadDiscId = headDiscId;
    this.wasPlaying = playing;
    const prevFrameT = this.lastTime;
    this.lastTime = t;

    for (const v of this.discVisuals.values()) {
      const disc = state.discs.find((d) => d.id === v.id);
      if (!disc) continue;
      const isHead = disc.id === headDiscId;
      const phase = isHead ? head.phase : 0;
      const stepIdx = isHead ? stepAt(phase, v.steps) : -1;

      // 扫棍只在“正在播放的那一段时间盘”上出现（暂停时冻结停在该盘当前位置）
      v.sweep.visible = isHead;

      if (isHead) {
        // 刚轮到这个盘（新的一段）：一律从“略早于 0”起步 → 段首第 0 步（以及第一帧就已越过的小数步顶点）都会补触发，
        // 即第一帧晚到了一点，也不会吞掉这一段的第一个音。
        // 刚开始播放（暂停后恢复/重播）但本来就在这个盘上：离段首不足半步就从 -0 起步（0 步会响）；否则从当前位置起步不补触发。
        if (!v.wasHead) {
          v.lastPhase = -1e-6;
          v.lastStep = -1;
        } else if (startedPlaying) {
          // 刚开始播放：从“上一帧（暂停点/起点）的逻辑时间”算起 —— 即使第一帧晚到了一点，段首的 0 步音也不会被吞。
          const dur = timeline.slots[head.index]?.duration ?? (disc.beats * 60) / state.bpm;
          const startPhase = phaseAt(prevFrameT, Math.max(0.05, dur));
          v.lastPhase = freshPrevPhase(startPhase, v.steps);
          v.lastStep = startPhase * v.steps < 0.5 ? -1 : stepAt(startPhase, v.steps);
        }
        // 扫棍绕盘心旋转：局部 -Z 是扫棍方向；rotation.y = -角度 → 0 在顶部（第 0 步），顺时针扫
        v.sweep.rotation.y = -(phase * TAU);

        if (playing) {
          // 顶点触发（精确到自由小数步）：相位跨过 point.step 时触发
          const discVol = Math.max(0, Math.min(1, disc.volume ?? 0.85));
          for (const track of disc.tracks) {
            if (!track.visible) continue;
            const pulses = v.vertexPulse.get(track.id);
            if (!pulses) continue;
            for (let i = 0; i < track.points.length; i++) {
              if (stepsCrossed(v.lastPhase, phase, v.steps, track.points[i].step)) {
                pulses[i] = 1;
                // 每个盘单独的音量：只作用在这一盘触发的音上。
                // 识别出来的对象轨 → 放它自己的原声采样；没有采样（或普通轨）→ 回退内置合成音色
                const lv = track.points[i].level * discVol;
                if (track.sampleId && this.engine.triggerSample(track.sampleId, lv)) {
                  // played the sampled original sound
                } else {
                  this.engine.trigger(track.voice, lv);
                }
              }
            }
          }
          // 步进点脉冲
          if (stepIdx !== v.lastStep) {
            v.stepPulse = 1;
            v.lastStep = stepIdx;
          }
        }
        v.lastPhase = phase;
        v.wasHead = true;
      } else {
        v.wasHead = false;
        v.lastPhase = -1;
        v.lastStep = -1;
      }

      v.stepPulse *= Math.exp(-dt * 6.5);

      // 顶点脉冲应用
      const decay = Math.exp(-dt * 5.2);
      for (const track of disc.tracks) {
        if (!track.visible) continue;
        const sprites = v.vertexSprites.get(track.id);
        const pulses = v.vertexPulse.get(track.id);
        if (!sprites || !pulses) continue;
        for (let i = 0; i < sprites.length; i++) {
          const sp = sprites[i];
          const pu = pulses[i] || 0;
          if (pu > 0.001) pulses[i] = pu * decay;
          else if (pu !== 0) pulses[i] = 0;
          const p = pulses[i] || 0;
          const bs = sp.userData.baseScale as number;
          const bo = sp.userData.baseOpacity as number;
          const bc = sp.userData.baseColor as THREE.Color;
          sp.scale.setScalar(bs * (1 + p * 1.5));
          sp.material.opacity = Math.min(1, bo * (1 + p * 0.7));
          this.tmpColor.copy(bc).lerp(WHITE, p * 0.7);
          sp.material.color.copy(this.tmpColor);
        }
      }

      // 步进点脉冲应用
      for (let i = 0; i < v.stepDots.length; i++) {
        const dot = v.stepDots[i];
        const bs = dot.userData.baseScale as number;
        const bo = dot.userData.baseOpacity as number;
        const si = dot.userData.stepIndex as number;
        const on = stepIdx >= si && stepIdx < si + v.dotEvery;
        const p = on ? v.stepPulse : 0;
        dot.scale.setScalar(bs * (on ? 1 + p * 1.4 : 1));
        dot.material.opacity = Math.min(1, bo * (on ? 1 + p * 0.35 : 1));
      }

      // 光点脉冲（踩到有顶点的步时稍微放大）
      const headScale = (v.active ? 0.34 : 0.22) * (1 + v.stepPulse * 0.3);
      v.head.scale.setScalar(headScale);
    }

    if (followTo && followTo !== state.activeDiscId) this.store.setActiveDisc(followTo);
    this.composer.render();
  }

  // ───────────────────────────── 对外辅助（调试/测试） ─────────────────────────────

  /** 测试用：把某个盘某个顶点的世界坐标投到页面像素坐标。 */
  debugVertexScreen(discId: string, trackId: string, index: number): { x: number; y: number } | null {
    const v = this.discVisuals.get(discId);
    const sp = v?.vertexSprites.get(trackId)?.[index];
    if (!v || !sp) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.tmpV.copy(sp.position);
    this.tmpV.y += v.y;
    this.tmpV.project(this.camera);
    return { x: rect.left + (this.tmpV.x * 0.5 + 0.5) * rect.width, y: rect.top + (-this.tmpV.y * 0.5 + 0.5) * rect.height };
  }

  /** 测试用：圆盘中心投影到页面坐标。 */
  debugDiscCenterScreen(discId: string): { x: number; y: number } | null {
    const v = this.discVisuals.get(discId);
    if (!v) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.tmpV.set(0, v.y, 0).project(this.camera);
    return { x: rect.left + (this.tmpV.x * 0.5 + 0.5) * rect.width, y: rect.top + (-this.tmpV.y * 0.5 + 0.5) * rect.height };
  }

  /** 测试用：圆盘平面上任意 (step, level) 投影到页面像素坐标。 */
  debugStepScreen(discId: string, step: number, level = 1): { x: number; y: number } | null {
    const v = this.discVisuals.get(discId);
    const disc = this.store.state.discs.find((d) => d.id === discId);
    if (!v || !disc) return null;
    const rho = BASE_RADIUS * disc.radius * pointRadialFactor(level);
    const q = polarToXZ(angleForStep(step, disc.steps), rho);
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.tmpV.set(q.x, v.y + 0.02, q.z).project(this.camera);
    return { x: rect.left + (this.tmpV.x * 0.5 + 0.5) * rect.width, y: rect.top + (-(this.tmpV.y) * 0.5 + 0.5) * rect.height };
  }

  /** 测试用：读取某盘的可见性 / 功能环数量 / 是否当前盘。 */
  debugDisc(discId: string): { visible: boolean; rings: number; active: boolean } | null {
    const v = this.discVisuals.get(discId);
    return v ? { visible: v.group.visible, rings: v.ringCount, active: v.active } : null;
  }

  /** 测试用：读取当前视图模式、镜头距离、看向点高度。 */
  debugView(): { mode: string; dist: number; targetY: number } {
    return { mode: this.viewMode, dist: this.camera.position.distanceTo(this.controls.target), targetY: this.controls.target.y };
  }

  /** 测试用：读取某盘扫棍的状态（是否在该盘播放、当前旋转角）。 */
  debugSweep(discId: string): { visible: boolean; rotationY: number } | null {
    const v = this.discVisuals.get(discId);
    return v ? { visible: v.sweep.visible, rotationY: v.sweep.rotation.y } : null;
  }

  /** 测试用：读取某盘某轨当前的顶点。 */
  debugPoints(discId: string, trackId: string): { step: number; level: number }[] | null {
    const d = this.store.state.discs.find((x) => x.id === discId);
    const t = d?.tracks.find((x) => x.id === trackId);
    return t ? t.points.map((p) => ({ ...p })) : null;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this.onPointerDownBound);
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    window.removeEventListener('pointerup', this.onPointerUpBound);
    window.removeEventListener('pointercancel', this.onPointerUpBound);
    el.removeEventListener('dblclick', this.onDblClickBound);
    el.removeEventListener('contextmenu', this.onContextMenuBound);
    window.removeEventListener('resize', this.onResizeBound);
    this.ro?.disconnect();
    for (const v of this.discVisuals.values()) this.disposeVisual(v);
    this.discVisuals.clear();
    if (this.skeleton) this.disposeObject(this.skeleton);
    this.controls.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    el.remove();
    this.glowTex.dispose();
  }
}
