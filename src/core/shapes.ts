/** 形状库：可拖进圆盘的多边形“零件”。拖进后成为该圆盘的一条音轨（多边形 / 环）。也支持自定义形状。 */
import { wrapStep } from './music';
import type { Voice } from './types';

export interface ShapePointDef {
  /** 归一化相位 0..1（0 = 正上方 / 第 0 步方向）。用于自定义形状。 */
  u: number;
  /** 力度 0..1（决定半径）。 */
  level: number;
}

export interface ShapeDef {
  id: string;
  name: string;
  /** 顶点数；'steps' 表示每个步进都放一个顶点（近似圆环）。自定义形状可省略，改用 pts。 */
  sides?: number | 'steps';
  /** 主顶点力度（决定半径：越大越靠盘边）。 */
  level?: number;
  /** 星形内凹顶点的力度；不设则所有顶点同力度（凸正多边形）。 */
  innerLevel?: number;
  defaultVoice: Voice;
  closed: boolean;
  /** 卡片上的一句话说明。 */
  hint: string;
  /** 自定义形状：归一化顶点（按 u 排序）。 */
  pts?: ShapePointDef[];
  /** 是否是用户保存的形状。 */
  custom?: boolean;
}

export const SHAPES: ShapeDef[] = [
  { id: 'triangle', name: '三角形', sides: 3, level: 0.95, defaultVoice: 'hat', closed: true, hint: '3 个顶点均匀分布（正三角形），每 1/3 圈触发一次' },
  { id: 'diamond', name: '菱形', sides: 4, level: 0.96, defaultVoice: 'kick', closed: true, hint: '4 个顶点落在上/右/下/左，像视频里的菱形鼓点' },
  { id: 'pentagon', name: '五边形', sides: 5, level: 0.94, defaultVoice: 'snare', closed: true, hint: '5 个顶点均匀分布（正五边形）' },
  { id: 'hexagon', name: '六边形', sides: 6, level: 0.92, defaultVoice: 'tom', closed: true, hint: '6 个顶点均匀分布（正六边形）' },
  { id: 'heptagon', name: '七边形', sides: 7, level: 0.9, defaultVoice: 'hat', closed: true, hint: '7 个顶点均匀分布（正七边形）' },
  { id: 'octagon', name: '八边形', sides: 8, level: 0.88, defaultVoice: 'clap', closed: true, hint: '8 个顶点均匀分布（正八边形），半拍一个' },
  { id: 'star5', name: '五角星', sides: 10, level: 0.98, innerLevel: 0.5, defaultVoice: 'rim', closed: true, hint: '10 个顶点外/内交替：5 个尖角 + 5 个内凹' },
  { id: 'star4', name: '四角星', sides: 8, level: 0.98, innerLevel: 0.52, defaultVoice: 'rim', closed: true, hint: '8 个顶点外/内交替：4 个尖角' },
  { id: 'line', name: '线段', sides: 2, level: 0.95, defaultVoice: 'tom', closed: false, hint: '2 个对径顶点，连成一条穿过盘的线（每半圈触发一次）' },
  { id: 'ring', name: '圆环', sides: 'steps', level: 0.84, defaultVoice: 'hat', closed: true, hint: '每个步进都放一个顶点，围成一圈（近似圆环），每一步都触发' },
];

export function getShape(id: string): ShapeDef | undefined {
  return SHAPES.find((s) => s.id === id);
}

/** 形状的顶点数（自定义形状 = pts.length）。 */
export function shapeVertexCount(shape: ShapeDef, steps: number): number {
  if (shape.pts) return shape.pts.length;
  return shape.sides === 'steps' ? steps : Math.max(2, Math.min(shape.sides ?? 2, steps));
}

/**
 * 生成形状顶点：以 offsetSteps 为第 0 个顶点的位置，沿圆周均匀铺开。
 * 允许小数步 → 三角形/五边形/七边形在 16 步网格上仍是正多边形；
 * 播放触发按相位精确判定，小数步的时机也是准的。
 * 自定义形状（pts）：按归一化相位 u × steps 摆放（再整体平移 offsetSteps）。
 */
export function shapePoints(shape: ShapeDef, steps: number, offsetSteps = 0): { step: number; level: number }[] {
  const out: { step: number; level: number }[] = [];
  if (shape.pts && shape.pts.length >= 2) {
    for (const p of shape.pts) {
      const raw = offsetSteps + p.u * steps;
      const step = wrapStep(raw, steps);
      out.push({ step: Math.round(step * 1000) / 1000, level: Math.round(Math.max(0.05, Math.min(1, p.level)) * 1000) / 1000 });
    }
    out.sort((a, b) => a.step - b.step);
    return out;
  }
  const n = shapeVertexCount(shape, steps);
  const baseLevel = shape.level ?? 0.9;
  for (let k = 0; k < n; k++) {
    const raw = offsetSteps + (k * steps) / n;
    const step = wrapStep(raw, steps);
    const level = shape.innerLevel !== undefined ? (k % 2 === 0 ? baseLevel : shape.innerLevel) : baseLevel;
    out.push({ step: Math.round(step * 1000) / 1000, level: Math.round(level * 1000) / 1000 });
  }
  out.sort((a, b) => a.step - b.step);
  return out;
}

/** 把一条轨的顶点（步数网格 + 力度）保存成自定义形状（归一化 u = step / steps）。 */
export function shapeFromPoints(
  id: string, name: string, steps: number, points: { step: number; level: number }[],
  closed: boolean, defaultVoice: Voice,
): ShapeDef {
  const pts: ShapePointDef[] = [];
  const seen = new Set<number>();
  for (const p of points) {
    const u = Math.round((((p.step / steps) % 1) + 1) % 1 * 10000) / 10000;
    const key = Math.round(u * 10000);
    if (seen.has(key)) continue;
    seen.add(key);
    pts.push({ u, level: Math.round(Math.max(0.05, Math.min(1, p.level)) * 1000) / 1000 });
  }
  pts.sort((a, b) => a.u - b.u);
  return {
    id, name, pts, custom: true, closed, defaultVoice,
    hint: `自定义形状 · ${pts.length} 个顶点`,
  };
}
