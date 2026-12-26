/** 应用状态仓库：状态 + 撤销/重做 + 所有编辑操作。UI 只通过这里改状态。 */
import {
  clamp01, limits, normalizePoints, remapPointsForSteps, wrapStep,
} from './music';
import { getShape, shapePoints, type ShapeDef } from './shapes';
import {
  createDiscFromTemplate, createEmptyDisc, getTemplate, TEMPLATES,
} from './templates';
import {
  DISC_COLORS, DISC_NEUTRAL, TRACK_COLORS, VOICE_COLORS, type Disc, type GrooveTrack, type ProjectState, type Voice,
} from './types';

/** 形状的“基准环”半径因子：内置形状用 level，自定义形状用顶点平均 level。 */
export function shapeRing(shape: ShapeDef): number {
  if (shape.pts && shape.pts.length) {
    const avg = shape.pts.reduce((a, p) => a + p.level, 0) / shape.pts.length;
    return Math.round(clamp01(avg) * 1000) / 1000;
  }
  return Math.round(clamp01(shape.level ?? 0.9) * 1000) / 1000;
}

/** 给轨道挑一个默认音色：按现有轨数轮换，尽量不和已有音色撞色太多。 */
const VOICE_CYCLE: Voice[] = ['hat', 'snare', 'kick', 'clap', 'tom', 'rim', 'openhat'];

let uidCounter = 0;
export function uid(prefix = 'id'): string {
  uidCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${uidCounter.toString(36)}`;
}

export function createDefaultProject(): ProjectState {
  const discs: Disc[] = [
    createDiscFromTemplate(getTemplate('house')!, 'd-house', { name: 'HOUSE', radius: 1.0, beats: 4 }),
    createDiscFromTemplate(getTemplate('reggaeton')!, 'd-reggaeton', { name: 'REGGAETON', radius: 0.84, beats: 4 }),
    createDiscFromTemplate(getTemplate('trap')!, 'd-trap', { name: 'TRAP', radius: 1.18, beats: 4 }),
    createDiscFromTemplate(getTemplate('amen-break')!, 'd-amen', { name: 'AMEN BREAK', radius: 0.92, beats: 2 }),
  ];
  return {
    // discs 顺序 = 时间先后：HOUSE 2s → REGGAETON 2s → TRAP 2s → AMEN BREAK 1s（120 BPM）
    version: 3,
    bpm: 120,
    spacing: 1.3,
    discs,
    activeDiscId: discs[0].id,
    selectedTrackId: discs[0].tracks[0]?.id ?? null,
    followPlayhead: true,
    soundOn: true,
    masterVolume: 0.7,
  };
}

export class Store {
  state: ProjectState;
  private undoStack: ProjectState[] = [];
  private redoStack: ProjectState[] = [];
  private listeners = new Set<() => void>();
  private readonly maxHistory = 120;
  /** 连续手势（拖顶点）期间为 true：UI 可据此跳过面板重建，手势结束 touch() 后补一次重绘。 */
  interacting = false;

  constructor(initial: ProjectState) {
    this.state = initial;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    for (const fn of [...this.listeners]) fn();
  }

  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }
  get undoDepth(): number { return this.undoStack.length; }
  get redoDepth(): number { return this.redoStack.length; }

  /** 在任何修改前手动存一份快照（用于拖拽开头、连续手势）。 */
  snapshot(): void {
    this.undoStack.push(structuredClone(this.state));
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  /** 修改状态。snapshot=false 用于拖拽过程中（手势开始已 snapshot）。 */
  mutate(fn: (s: ProjectState) => void, opts: { snapshot?: boolean } = {}): void {
    if (opts.snapshot !== false) this.snapshot();
    fn(this.state);
    this.notify();
  }

  /** 仅通知 UI 刷新（例如拖拽过程中的纯视图变化）。 */
  touch(): void {
    this.notify();
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(structuredClone(this.state));
    this.state = prev;
    this.notify();
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(structuredClone(this.state));
    this.state = next;
    this.notify();
    return true;
  }

  replace(next: ProjectState): void {
    this.snapshot();
    this.state = next;
    this.notify();
  }

  /** 撤销/重做后用到：把 activeDiscId/selectedTrackId 修正到有效值（不单独进历史）。 */
  private fixSelection(): void {
    const s = this.state;
    if (!s.discs.some((d) => d.id === s.activeDiscId)) s.activeDiscId = s.discs[0]?.id ?? '';
    const disc = this.activeDisc;
    if (disc && !disc.tracks.some((t) => t.id === s.selectedTrackId)) {
      s.selectedTrackId = disc.tracks[0]?.id ?? null;
    }
  }

  get activeDisc(): Disc | undefined {
    return this.state.discs.find((d) => d.id === this.state.activeDiscId);
  }
  get activeTrack(): GrooveTrack | undefined {
    const d = this.activeDisc;
    if (!d) return undefined;
    return d.tracks.find((t) => t.id === this.state.selectedTrackId);
  }
  discIndex(id: string): number {
    return this.state.discs.findIndex((d) => d.id === id);
  }

  // ───────────── 全局 ─────────────
  setBpm(v: number): void {
    this.mutate((s) => { s.bpm = limits.bpm(v); });
  }
  setSpacing(v: number): void {
    this.mutate((s) => { s.spacing = limits.spacing(v); });
  }
  setSoundOn(v: boolean): void { this.mutate((s) => { s.soundOn = v; }, { snapshot: false }); }
  setFollowPlayhead(v: boolean): void { this.mutate((s) => { s.followPlayhead = v; }, { snapshot: false }); }
  setMasterVolume(v: number): void {
    const vol = clamp01(v);
    this.mutate((s) => { s.masterVolume = vol; }, { snapshot: false });
  }

  // ───────────── 圆盘 ─────────────
  setActiveDisc(id: string): void {
    if (!this.state.discs.some((d) => d.id === id)) return;
    this.mutate((s) => {
      s.activeDiscId = id;
      const d = s.discs.find((x) => x.id === id)!;
      s.selectedTrackId = d.tracks[0]?.id ?? null;
    }, { snapshot: false });
  }

  addDisc(templateId = 'house'): string {
    const tpl = getTemplate(templateId) ?? TEMPLATES[0];
    const id = uid('d');
    this.mutate((s) => {
      const disc = createDiscFromTemplate(tpl, id);
      const idx = Math.max(0, s.discs.findIndex((d) => d.id === s.activeDiscId));
      s.discs.splice(idx + 1, 0, disc);
      s.activeDiscId = id;
      s.selectedTrackId = disc.tracks[0]?.id ?? null;
    });
    return id;
  }

  addEmptyDisc(): string {
    const id = uid('d');
    this.mutate((s) => {
      const disc = createEmptyDisc(id);
      const idx = Math.max(0, s.discs.findIndex((d) => d.id === s.activeDiscId));
      s.discs.splice(idx + 1, 0, disc);
      s.activeDiscId = id;
      s.selectedTrackId = disc.tracks[0]?.id ?? null;
    });
    return id;
  }

  removeDisc(id: string): void {
    if (this.state.discs.length <= 1) return;
    this.mutate((s) => {
      const i = s.discs.findIndex((d) => d.id === id);
      if (i < 0) return;
      s.discs.splice(i, 1);
      if (s.activeDiscId === id) {
        const next = s.discs[Math.min(i, s.discs.length - 1)];
        s.activeDiscId = next.id;
        s.selectedTrackId = next.tracks[0]?.id ?? null;
      }
    });
  }

  duplicateDisc(id: string): string | null {
    const src = this.state.discs.find((d) => d.id === id);
    if (!src) return null;
    const copy: Disc = structuredClone(src);
    copy.id = uid('d');
    copy.name = `${src.name} 副本`;
    copy.tracks = copy.tracks.map((t, i) => ({ ...t, id: `${copy.id}-t${i}`, points: normalizePoints(t.points, copy.steps) }));
    this.mutate((s) => {
      const i = s.discs.findIndex((d) => d.id === id);
      s.discs.splice(i + 1, 0, copy);
      s.activeDiscId = copy.id;
      s.selectedTrackId = copy.tracks[0]?.id ?? null;
    });
    return copy.id;
  }

  moveDisc(id: string, dir: -1 | 1): void {
    this.mutate((s) => {
      const i = s.discs.findIndex((d) => d.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= s.discs.length) return;
      [s.discs[i], s.discs[j]] = [s.discs[j], s.discs[i]];
    });
  }

  updateDisc(id: string, fn: (d: Disc) => void, opts: { snapshot?: boolean } = {}): void {
    this.mutate((s) => {
      const d = s.discs.find((x) => x.id === id);
      if (d) fn(d);
    }, opts);
  }

  renameDisc(id: string, name: string): void {
    this.updateDisc(id, (d) => { d.name = name.trim() || '未命名'; });
  }

  setDiscSteps(id: string, steps: number): void {
    const ns = limits.steps(steps);
    this.updateDisc(id, (d) => {
      if (d.steps === ns) return;
      const old = d.steps;
      d.steps = ns;
      for (const t of d.tracks) t.points = remapPointsForSteps(t.points, old, ns);
    });
  }

  setDiscBeats(id: string, beats: number): void {
    this.updateDisc(id, (d) => { d.beats = limits.beats(beats); });
  }

  setDiscRadius(id: string, radius: number): void {
    this.updateDisc(id, (d) => { d.radius = limits.radius(radius); });
  }

  /** 单独调这一盘的音量（0..1），不影响其它盘。 */
  setDiscVolume(id: string, volume: number, opts: { snapshot?: boolean } = {}): void {
    this.updateDisc(id, (d) => { d.volume = Math.round(clamp01(volume) * 100) / 100; }, opts);
  }

  applyTemplate(discId: string, templateId: string): void {
    const tpl = getTemplate(templateId);
    if (!tpl) return;
    const prefix = uid('trk');
    this.mutate((s) => {
      const d = s.discs.find((x) => x.id === discId);
      if (!d) return;
      const oldName = d.name;
      const tracks = tpl.tracks.map((def, i) => {
        const seen = new Set<number>();
        const pts = [];
        for (const s16 of def.steps) {
          const step = Math.round((s16 / 16) * d.steps) % d.steps;
          if (seen.has(step)) continue;
          seen.add(step);
          pts.push({ step, level: clamp01(def.level + (s16 === 0 ? 0.03 : 0)) });
        }
        return {
          id: `${prefix}-${i}`, name: def.name, color: VOICE_COLORS[def.voice], voice: def.voice,
          closed: true, visible: true, points: normalizePoints(pts, d.steps), ring: clamp01(def.level),
        } satisfies GrooveTrack;
      });
      d.color = DISC_NEUTRAL;
      d.tracks = tracks;
      d.name = oldName && oldName !== '空白圆盘' && oldName !== '新圆盘' ? oldName : tpl.name;
      s.selectedTrackId = tracks[0]?.id ?? null;
    });
  }

  // ───────────── 形状库 → 盘里的多边形音轨 ─────────────
  /**
   * 把形状库里的一个形状放进圆盘：成为该盘的一条新音轨（多边形/环），并选中它。
   * offsetSteps = 形状第 0 个顶点落在盘上的位置（步，可小数；拖入时取落点方向）。
   */
  addShape(discId: string, shapeOrId: string | ShapeDef, offsetSteps = 0): string | null {
    const shape = typeof shapeOrId === 'string' ? getShape(shapeOrId) : shapeOrId;
    if (!shape) return null;
    const id = uid('trk');
    this.mutate((s) => {
      const d = s.discs.find((x) => x.id === discId);
      if (!d) return;
      const same = d.tracks.filter((t) => t.name === shape.name || t.name.startsWith(`${shape.name} `)).length;
      const name = same ? `${shape.name} ${same + 1}` : shape.name;
      // 颜色由音色决定（不调色）；每条形状自带一个功能环（半径 = 形状的基准圈）
      d.tracks.push({
        id, name, color: VOICE_COLORS[shape.defaultVoice], voice: shape.defaultVoice, closed: shape.closed, visible: true,
        points: shapePoints(shape, d.steps, offsetSteps), ring: shapeRing(shape),
      });
      // 落点所在的盘同时成为当前盘、新形状成为当前轨（一次完成，避免“第一次点对、面板没跟上”）
      s.activeDiscId = d.id;
      s.selectedTrackId = id;
    });
    return id;
  }

  // ───────────── 轨道 ─────────────
  selectTrack(trackId: string | null): void {
    this.mutate((s) => { s.selectedTrackId = trackId; }, { snapshot: false });
  }

  addTrack(discId: string): string {
    const id = uid('trk');
    this.mutate((s) => {
      const d = s.discs.find((x) => x.id === discId);
      if (!d) return;
      const n = d.tracks.length;
      const voice = VOICE_CYCLE[n % VOICE_CYCLE.length];
      d.tracks.push({
        id, name: `轨 ${n + 1}`, color: VOICE_COLORS[voice], voice,
        closed: true, visible: true, points: [], ring: 0.85,
      });
      s.selectedTrackId = id;
    });
    return id;
  }

  removeTrack(discId: string, trackId: string): void {
    this.mutate((s) => {
      const d = s.discs.find((x) => x.id === discId);
      if (!d || d.tracks.length <= 1) return;
      const i = d.tracks.findIndex((t) => t.id === trackId);
      if (i < 0) return;
      d.tracks.splice(i, 1);
      if (s.selectedTrackId === trackId) s.selectedTrackId = d.tracks[Math.min(i, d.tracks.length - 1)]?.id ?? null;
    });
  }

  updateTrack(discId: string, trackId: string, patch: Partial<Pick<GrooveTrack, 'name' | 'voice' | 'closed' | 'visible'>>, opts: { snapshot?: boolean } = {}): void {
    this.mutate((s) => {
      const t = s.discs.find((x) => x.id === discId)?.tracks.find((x) => x.id === trackId);
      if (!t) return;
      Object.assign(t, patch);
      // 每个音色对应一种固定颜色：换音色 → 颜色跟着换
      if (patch.voice !== undefined) t.color = VOICE_COLORS[patch.voice];
    }, opts);
  }

  // ───────────── 顶点（小点） ─────────────
  /** 加一个顶点。若同一步已有顶点则覆盖它的 level（并返回其下标）。 */
  addPoint(discId: string, trackId: string, step: number, level: number): number {
    let idx = -1;
    this.mutate((s) => {
      const d = s.discs.find((x) => x.id === discId);
      const t = d?.tracks.find((x) => x.id === trackId);
      if (!d || !t) return;
      const st = wrapStep(step, d.steps);
      const existing = t.points.findIndex((p) => Math.abs(p.step - st) < 0.5);
      if (existing >= 0) {
        t.points[existing].level = limits.level(level);
        idx = existing;
      } else {
        t.points.push({ step: st, level: limits.level(level) });
        t.points.sort((a, b) => a.step - b.step);
        idx = t.points.findIndex((p) => p.step === st);
      }
    });
    return idx;
  }

  /**
   * 移动一个顶点。step 由调用方决定是否吸附（整数 = 吸附网格；小数 = 自由时机）。
   * - 线段（开放的两点轨）：始终保持对径 —— 拖一个顶点，另一个自动跟到正对面，永远不会重叠。
   * - 其它轨：任何落点都不允许与别的顶点重合（小数步也算）：撞位则两者交换（不会出现重复落点）。
   * 返回顶点在排序后数组中的新下标。
   */
  movePoint(discId: string, trackId: string, index: number, step: number, level: number, opts: { snapshot?: boolean } = {}): number {
    let newIndex = index;
    this.mutate((s) => {
      const d = s.discs.find((x) => x.id === discId);
      const t = d?.tracks.find((x) => x.id === trackId);
      if (!d || !t) return;
      const p = t.points[index];
      if (!p) return;
      const st = wrapStep(step, d.steps);
      if (!t.closed && t.points.length === 2) {
        const other = t.points[index === 0 ? 1 : 0];
        const stR = Math.round(st * 1000) / 1000;
        p.step = stR;
        p.level = limits.level(level);
        other.step = Math.round(wrapStep(stR + d.steps / 2, d.steps) * 1000) / 1000;
        t.points.sort((a, b) => a.step - b.step);
        newIndex = t.points.indexOf(p);
        return;
      }
      const eps = 0.02;
      const crash = t.points.findIndex((q, qi) => qi !== index && Math.abs(q.step - st) < eps);
      if (crash >= 0) {
        const other = t.points[crash];
        other.step = p.step;
      }
      p.step = Math.round(st * 1000) / 1000;
      p.level = limits.level(level);
      t.points.sort((a, b) => a.step - b.step);
      newIndex = t.points.indexOf(p);
    }, { snapshot: opts.snapshot });
    return newIndex;
  }

  /**
   * 就地改当前轨的多边形边数：按现有顶点平均力度与“第一个顶点的位置”重排成 n 个均匀顶点。
   * n=2 → 变成线段（两点对径、不闭合）；n≥3 → 闭合正 n 边形。可撤销。
   */
  setTrackSides(discId: string, trackId: string, sides: number): void {
    this.mutate((s) => {
      const d = s.discs.find((x) => x.id === discId);
      const t = d?.tracks.find((x) => x.id === trackId);
      if (!d || !t) return;
      const n = Math.max(2, Math.min(Math.round(sides), d.steps));
      const pts = t.points;
      const offset = pts.length ? pts[0].step : 0;
      const level = limits.level(pts.length ? pts.reduce((a, p) => a + p.level, 0) / pts.length : 0.9);
      if (n === 2) {
        t.closed = false;
        t.points = [
          { step: Math.round(wrapStep(offset, d.steps) * 1000) / 1000, level },
          { step: Math.round(wrapStep(offset + d.steps / 2, d.steps) * 1000) / 1000, level },
        ].sort((a, b) => a.step - b.step);
        return;
      }
      t.closed = true;
      const out: { step: number; level: number }[] = [];
      for (let k = 0; k < n; k++) out.push({ step: Math.round(wrapStep(offset + (k * d.steps) / n, d.steps) * 1000) / 1000, level });
      out.sort((a, b) => a.step - b.step);
      t.points = out;
    });
  }

  /** 把圆盘库（或任意来源）里的一个盘深拷贝进当前时间轴：插在当前盘之后并选中它。改副本不影响来源。 */
  addDiscCopy(src: Disc, rename?: string): string {
    const copy: Disc = structuredClone(src);
    copy.id = uid('d');
    if (rename) copy.name = rename;
    copy.tracks = copy.tracks.map((t, i) => ({ ...t, id: `${copy.id}-t${i}`, points: normalizePoints(t.points, copy.steps) }));
    this.mutate((s) => {
      const idx = Math.max(0, s.discs.findIndex((d) => d.id === s.activeDiscId));
      s.discs.splice(idx + 1, 0, copy);
      s.activeDiscId = copy.id;
      s.selectedTrackId = copy.tracks[0]?.id ?? null;
    });
    return copy.id;
  }

  removePoint(discId: string, trackId: string, index: number): void {
    this.mutate((s) => {
      const t = s.discs.find((x) => x.id === discId)?.tracks.find((x) => x.id === trackId);
      if (t && index >= 0 && index < t.points.length) t.points.splice(index, 1);
    });
  }

  clearTrack(discId: string, trackId: string): void {
    this.mutate((s) => {
      const t = s.discs.find((x) => x.id === discId)?.tracks.find((x) => x.id === trackId);
      if (t) t.points = [];
    });
  }

  /** 整条轨旋转（相位偏移，单位：步，可小数）。保持所有顶点的相对间距与力度不变。 */
  rotateTrack(discId: string, trackId: string, deltaSteps: number, opts: { snapshot?: boolean } = {}): void {
    this.mutate((s) => {
      const d = s.discs.find((x) => x.id === discId);
      const t = d?.tracks.find((x) => x.id === trackId);
      if (!d || !t) return;
      for (const p of t.points) p.step = Math.round(wrapStep(p.step + deltaSteps, d.steps) * 1000) / 1000;
      t.points = normalizePoints(t.points, d.steps);
    }, { snapshot: opts.snapshot });
  }

  /** 镜像（step → steps - step）。 */
  mirrorTrack(discId: string, trackId: string): void {
    this.mutate((s) => {
      const d = s.discs.find((x) => x.id === discId);
      const t = d?.tracks.find((x) => x.id === trackId);
      if (!d || !t) return;
      for (const p of t.points) p.step = wrapStep(d.steps - p.step, d.steps);
      t.points = normalizePoints(t.points, d.steps);
    });
  }

  /** 把轨道的 n 个顶点均匀铺满整圈（重建为正多边形）。 */
  evenTrack(discId: string, trackId: string): void {
    this.mutate((s) => {
      const d = s.discs.find((x) => x.id === discId);
      const t = d?.tracks.find((x) => x.id === trackId);
      if (!d || !t) return;
      const n = Math.max(2, t.points.length);
      const level = t.points.length ? t.points.reduce((a, p) => a + p.level, 0) / t.points.length : 0.8;
      t.points = Array.from({ length: n }, (_, i) => ({ step: (i / n) * d.steps, level }));
    });
  }

  /** 从当前盘删除所有空轨？不需要。 */
}

export function pickNextColor(existing: string[], palette: string[]): string {
  for (const c of palette) if (!existing.includes(c)) return c;
  return palette[existing.length % palette.length];
}

export function discSummary(d: Disc): string {
  return `${d.steps} 步 · ${d.beats} 拍/圈 · ${Math.round(d.radius * 100)}%`;
}

export { DISC_COLORS, TRACK_COLORS };
