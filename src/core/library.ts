/** 本地素材库（localStorage）：自定义形状 + 圆盘库。跨工程保留。 */
import { clamp01 } from './music';
import type { ShapeDef, ShapePointDef } from './shapes';
import { VOICES, type Disc, type Voice } from './types';

export const LIBRARY_KEY = 'circlegroove.library.v1';

export interface LibraryData {
  shapes: ShapeDef[];
  discs: Disc[];
}

export function emptyLibrary(): LibraryData {
  return { shapes: [], discs: [] };
}

const VOICE_SET = new Set<string>(VOICES.map((v) => v.id));

function sanitizeShape(raw: unknown): ShapeDef | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const ptsRaw = Array.isArray(o.pts) ? (o.pts as unknown[]) : [];
  const pts: ShapePointDef[] = [];
  for (const rp of ptsRaw) {
    if (!rp || typeof rp !== 'object') continue;
    const p = rp as Record<string, unknown>;
    if (typeof p.u !== 'number' || !Number.isFinite(p.u)) continue;
    const u = ((p.u % 1) + 1) % 1;
    const level = clamp01(typeof p.level === 'number' && Number.isFinite(p.level) ? p.level : 0.9);
    pts.push({ u: Math.round(u * 10000) / 10000, level: Math.round(level * 1000) / 1000 });
  }
  if (pts.length < 2) return null;
  pts.sort((a, b) => a.u - b.u);
  const voice = VOICE_SET.has(String(o.defaultVoice)) ? (o.defaultVoice as Voice) : 'hat';
  if (typeof o.id !== 'string' || typeof o.name !== 'string' || !o.id || !o.name) return null;
  return {
    id: o.id, name: o.name, pts, custom: true, closed: o.closed !== false, defaultVoice: voice,
    hint: `自定义形状 · ${pts.length} 个顶点`,
  };
}

export function sanitizeLibrary(raw: unknown): LibraryData {
  const lib = emptyLibrary();
  if (!raw || typeof raw !== 'object') return lib;
  const o = raw as Record<string, unknown>;
  if (Array.isArray(o.shapes)) {
    for (const rs of o.shapes) {
      const s = sanitizeShape(rs);
      if (s && !lib.shapes.some((x) => x.id === s.id)) lib.shapes.push(s);
    }
  }
  if (Array.isArray(o.discs)) {
    for (const rd of o.discs) {
      // 圆盘清洗复用工程清洗的宽松版：只保留形状合理的盘
      if (!rd || typeof rd !== 'object') continue;
      const d = rd as Partial<Disc>;
      if (typeof d.id !== 'string' || typeof d.name !== 'string' || !Array.isArray(d.tracks)) continue;
      lib.discs.push(rd as Disc);
    }
  }
  return lib;
}

export function loadLibrary(): LibraryData {
  try {
    const txt = localStorage.getItem(LIBRARY_KEY);
    if (!txt) return emptyLibrary();
    return sanitizeLibrary(JSON.parse(txt));
  } catch {
    return emptyLibrary();
  }
}

export function saveLibrary(lib: LibraryData): void {
  try {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(lib));
  } catch {
    /* 存储满或被禁用时忽略 */
  }
}
