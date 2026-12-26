/** 时间/角度/网格换算的纯函数（无副作用，便于单测）。全部不自带状态。 */
import {
  BASE_RADIUS, BEATS_MAX, BEATS_MIN, BPM_MAX, BPM_MIN, DISC_RADIUS_MAX, DISC_RADIUS_MIN,
  SPACING_MAX, SPACING_MIN, STEPS_MAX, STEPS_MIN, type Disc,
} from './types';

export const TAU = Math.PI * 2;

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
export function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

/** 一圈的时长（秒）。 */
export function loopSeconds(disc: Pick<Disc, 'beats'>, bpm: number): number {
  return (disc.beats * 60) / bpm;
}

/** 每步时长（秒）。 */
export function stepSeconds(disc: Pick<Disc, 'beats' | 'steps'>, bpm: number): number {
  return loopSeconds(disc, bpm) / disc.steps;
}

/** 任意时刻在一圈内的相位 [0,1)。 */
export function phaseAt(t: number, loop: number): number {
  if (!(loop > 0)) return 0;
  const p = (t / loop) % 1;
  return p < 0 ? p + 1 : p;
}

/** 当前处于第几步。 */
export function stepAt(phase: number, steps: number): number {
  return Math.min(steps - 1, Math.max(0, Math.floor(phase * steps)));
}

/** 步进 step 的角度（弧度）：0 = 顶部（-Z），顺时针增大。 */
export function angleForStep(step: number, steps: number): number {
  return (step / steps) * TAU;
}

/** 从平面坐标 (dx, dz) 求角度（与 angleForStep 同一约定）。 */
export function angleOf(dx: number, dz: number): number {
  const a = Math.atan2(dx, -dz);
  return a < 0 ? a + TAU : a;
}

/** 盘平面上某角度、某半径的世界坐标（XZ），写入 out。 */
export function polarToXZ(angle: number, radius: number): { x: number; z: number } {
  return { x: radius * Math.sin(angle), z: -radius * Math.cos(angle) };
}

/** 顶点的径向比例：0.40（中心附近）.. 1.0（盘边缘）。力度越大越靠外。 */
export function pointRadialFactor(level: number): number {
  return 0.4 + 0.6 * clamp01(level);
}

/** 顶点到盘中心的世界距离。 */
export function pointWorldRadius(disc: Pick<Disc, 'radius'>, level: number): number {
  return BASE_RADIUS * disc.radius * pointRadialFactor(level);
}

/** 由盘平面内到中心的距离反推 level（0..1）。 */
export function levelFromWorldRadius(disc: Pick<Disc, 'radius'>, rho: number): number {
  const factor = rho / (BASE_RADIUS * disc.radius);
  return clamp01((factor - 0.4) / 0.6);
}

/** 实时吸附到整数步（可环绕）。 */
export function snapStep(raw: number, steps: number): number {
  let s = Math.round(raw) % steps;
  if (s <= 0) s += steps;
  return s === steps ? 0 : s;
}

/** 把未取整的连续步位置规整到 [0, steps)。 */
export function wrapStep(raw: number, steps: number): number {
  const s = ((raw % steps) + steps) % steps;
  return s >= steps - 1e-9 ? 0 : s;
}

/** 改步数时按相位比例重映射顶点并去重。 */
export function remapPointsForSteps<T extends { step: number }>(points: T[], oldSteps: number, newSteps: number): T[] {
  if (oldSteps === newSteps) return points;
  const seen = new Set<number>();
  const out: T[] = [];
  for (const p of points) {
    const ns = snapStep((p.step / oldSteps) * newSteps, newSteps);
    if (seen.has(ns)) continue;
    seen.add(ns);
    out.push({ ...p, step: ns });
  }
  out.sort((a, b) => a.step - b.step);
  return out;
}

/** 一串顶点按时间排序；相同 step 合并（保留最后一个）。 */
export function normalizePoints<T extends { step: number }>(points: T[], steps: number): T[] {
  const map = new Map<number, T>();
  for (const p of points) map.set(wrapStep(p.step, steps), p);
  return [...map.values()].sort((a, b) => a.step - b.step);
}

/** 给定盘的顺序（index 0 = 最上层），求各盘高度（世界 Y），以圆柱中心为 0。 */
export function discHeights(count: number, spacing: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(Math.round(((count - 1) / 2 - i) * spacing * 1e6) / 1e6);
  return out;
}

// ───────────────────────────── 时间轴：圆盘 = 一段时间 ─────────────────────────────

export interface TimelineSlot {
  discId: string;
  /** 本段在整条时间轴（一轮）里的起止秒数。 */
  start: number;
  end: number;
  duration: number;
}

export interface TimelineInfo {
  slots: TimelineSlot[];
  /** 一轮总时长（秒）。 */
  total: number;
}

/**
 * 按 discs 数组顺序把圆盘拼成一条时间轴：每个圆盘占一段时间，
 * 时长 = beats × 60 / bpm 秒（即该盘“一圈”= 这一段时间）。
 */
export function buildTimeline(discs: Pick<Disc, 'id' | 'beats'>[], bpm: number): TimelineInfo {
  let acc = 0;
  const slots: TimelineSlot[] = [];
  const safeBpm = Math.max(1, bpm);
  for (const d of discs) {
    const duration = Math.max(0.05, (Math.max(0.25, d.beats) * 60) / safeBpm);
    slots.push({ discId: d.id, start: acc, end: acc + duration, duration });
    acc += duration;
  }
  return { slots, total: acc };
}

export interface PlayheadInfo {
  /** 当前落在第几个圆盘（对应 discs 下标）。 */
  index: number;
  discId: string;
  /** 盘内相位 [0,1)：0 = 这段开始，接近 1 = 这段快结束。 */
  phase: number;
  /** 在本段内已过的秒数。 */
  localTime: number;
  /** 在整条时间轴这一轮里的秒数。 */
  cycleTime: number;
}

/** 给定全局时间 t（秒）→ 这一刻播放头在哪一盘、盘内相位。到末尾后回到第一盘循环。 */
export function playheadAt(t: number, timeline: TimelineInfo): PlayheadInfo {
  const { slots, total } = timeline;
  if (slots.length === 0 || total <= 0) {
    return { index: 0, discId: '', phase: 0, localTime: 0, cycleTime: 0 };
  }
  let tc = t % total;
  if (tc < 0) tc += total;
  let index = slots.length - 1;
  for (let i = 0; i < slots.length; i++) {
    if (tc < slots[i].end - 1e-9) { index = i; break; }
  }
  const s = slots[index];
  const local = Math.min(s.duration, Math.max(0, tc - s.start));
  return {
    index,
    discId: s.discId,
    phase: clamp(local / s.duration, 0, 0.999999),
    localTime: local,
    cycleTime: tc,
  };
}

/**
 * 从 prevPhase 走到 phase（同一段内），是否跨过了 target 步（含小数步）。
 * prevPhase 允许略小于 0（-1e-6），表示“这一刻从段首起步”——于是 0 步的顶点也能触发，
 * 不会因为“切盘后第一帧不触发”而丢掉每段/每圈的第一个音。
 */
export function stepsCrossed(prevPhase: number, phase: number, steps: number, target: number): boolean {
  const cur = phase * steps;
  const prev = prevPhase * steps;
  const wrapped = cur < prev - 1e-9;
  if (!wrapped) return cur > prev ? target > prev && target <= cur + 1e-9 : false;
  return target > prev || target <= cur + 1e-9;
}

/** 播放起点 / 段起点的上一相位：离段首不足半步就从“略早于 0”开始（0 步顶点会响）；否则从当前位置开始。 */
export function freshPrevPhase(phase: number, steps: number): number {
  return phase * steps < 0.5 ? -1e-6 : phase;
}

/** 把值夹到合法范围（用于 UI 输入）。 */
export const limits = {
  steps: (v: number) => Math.round(clamp(v, STEPS_MIN, STEPS_MAX)),
  beats: (v: number) => Math.round(clamp(v, BEATS_MIN, BEATS_MAX) * 100) / 100,
  radius: (v: number) => clamp(v, DISC_RADIUS_MIN, DISC_RADIUS_MAX),
  spacing: (v: number) => clamp(v, SPACING_MIN, SPACING_MAX),
  bpm: (v: number) => Math.round(clamp(v, BPM_MIN, BPM_MAX) * 10) / 10,
  level: (v: number) => clamp01(Math.round(v * 100) / 100),
};
