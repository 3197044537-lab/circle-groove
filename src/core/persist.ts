/** 工程序列化 / localStorage 自动保存 / 载入时清洗校验。 */
import { clamp01, limits, normalizePoints } from './music';
import { createDefaultProject, uid } from './store';
import {
  DISC_NEUTRAL, VOICE_COLORS, VOICES,
  type Disc, type GroovePoint, type GrooveTrack, type ProjectState, type SamplePcm, type Voice,
} from './types';

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const BASE64_OK = /^[A-Za-z0-9+/]+={0,2}$/;

export const STORAGE_KEY = 'circlegroove.project.v1';

const VOICE_SET = new Set<string>(VOICES.map((v) => v.id));

function asString(v: unknown, fallback: string): string {
  return typeof v === 'string' && v.length > 0 ? v : fallback;
}
function asNumber(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** 把任意解析出来的对象规范成合法的 ProjectState；不合法则抛错。 */
export function sanitizeProject(raw: unknown): ProjectState {
  if (!raw || typeof raw !== 'object') throw new Error('工程文件不是对象');
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.discs) || o.discs.length === 0) throw new Error('工程文件缺少圆盘（discs）');

  const discs: Disc[] = (o.discs as unknown[]).map((rd, di) => {
    if (!rd || typeof rd !== 'object') throw new Error(`第 ${di + 1} 个圆盘数据无效`);
    const d = rd as Record<string, unknown>;
    const steps = limits.steps(asNumber(d.steps, 16));
    const rawTracks = Array.isArray(d.tracks) ? (d.tracks as unknown[]) : [];
    const tracks: GrooveTrack[] = rawTracks.map((rt, ti) => {
      const t = (rt && typeof rt === 'object' ? rt : {}) as Record<string, unknown>;
      const rawPts = Array.isArray(t.points) ? (t.points as unknown[]) : [];
      const pts: GroovePoint[] = rawPts.flatMap((rp) => {
        if (!rp || typeof rp !== 'object') return [];
        const p = rp as Record<string, unknown>;
        if (typeof p.step !== 'number' || !Number.isFinite(p.step)) return [];
        return [{ step: ((p.step % steps) + steps) % steps, level: clamp01(asNumber(p.level, 0.8)) }];
      });
      const voice = VOICE_SET.has(String(t.voice)) ? (t.voice as Voice) : 'kick';
      // 功能环半径因子：旧工程没有 ring 字段 → 用这条轨顶点的平均力度当基准
      const avg = pts.length ? pts.reduce((a, p) => a + p.level, 0) / pts.length : 0.85;
      const ring = Math.round(clamp01(asNumber(t.ring, avg)) * 1000) / 1000;
      // 采样轨（识别出的声音对象）：保留自己的身份色与采样 id；普通轨颜色仍强制跟随音色
      const sampleId = typeof t.sampleId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(t.sampleId) ? t.sampleId : undefined;
      const keepColor = sampleId && typeof t.color === 'string' && HEX_COLOR.test(t.color) ? t.color : VOICE_COLORS[voice];
      const track: GrooveTrack = {
        id: asString(t.id, `t-${uid('fix')}`),
        name: asString(t.name, `轨 ${ti + 1}`),
        color: keepColor,
        voice: sampleId ? 'none' : voice,
        closed: t.closed !== false,
        visible: t.visible !== false,
        points: normalizePoints(pts, steps),
        ring,
      };
      if (sampleId) track.sampleId = sampleId;
      return track;
    });
    if (tracks.length === 0) {
      tracks.push({
        id: `t-${uid('fix')}`, name: '轨 1', color: VOICE_COLORS.kick, voice: 'kick',
        closed: true, visible: true, points: [], ring: 0.85,
      });
    }
    return {
      id: asString(d.id, `d-${uid('fix')}`),
      name: asString(d.name, `圆盘 ${di + 1}`),
      steps,
      beats: limits.beats(asNumber(d.beats, 4)),
      radius: limits.radius(asNumber(d.radius, 1)),
      color: DISC_NEUTRAL,
      volume: Math.round(clamp01(asNumber(d.volume, 0.85)) * 100) / 100,
      tracks,
    };
  });

  // 去重 id
  const seen = new Set<string>();
  for (const d of discs) {
    while (seen.has(d.id)) d.id = `${d.id}-${uid('dup')}`;
    seen.add(d.id);
  }

  const activeDiscId = discs.some((d) => d.id === o.activeDiscId) ? String(o.activeDiscId) : discs[0].id;
  const active = discs.find((d) => d.id === activeDiscId)!;
  const selectedTrackId = active.tracks.some((t) => t.id === o.selectedTrackId)
    ? String(o.selectedTrackId)
    : active.tracks[0]?.id ?? null;

  // 采样（识别声音对象用）：只保留合法 PCM；没有就不写这个字段（普通工程 JSON 保持干净）
  let samples: Record<string, SamplePcm> | undefined;
  if (o.samples && typeof o.samples === 'object' && !Array.isArray(o.samples)) {
    const out: Record<string, SamplePcm> = {};
    for (const [sid, sv] of Object.entries(o.samples as Record<string, unknown>)) {
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(sid) || !sv || typeof sv !== 'object') continue;
      const s = sv as Record<string, unknown>;
      const sr = asNumber(s.sr, 0);
      const pcm = typeof s.pcm === 'string' ? s.pcm : '';
      if (sr < 8000 || sr > 48000 || pcm.length < 64 || pcm.length > 400000 || !BASE64_OK.test(pcm)) continue;
      out[sid] = { sr: Math.round(sr), pcm };
    }
    if (Object.keys(out).length > 0) samples = out;
  }

  const state: ProjectState = {
    version: 3,
    bpm: limits.bpm(asNumber(o.bpm, 120)),
    spacing: limits.spacing(asNumber(o.spacing, 1.3)),
    discs,
    activeDiscId,
    selectedTrackId,
    // 旧版工程没有 followPlayhead 字段 → 默认跟随播放头
    followPlayhead: o.followPlayhead !== false,
    soundOn: o.soundOn !== false,
    masterVolume: clamp01(asNumber(o.masterVolume, 0.7)),
  };
  if (samples) state.samples = samples;
  return state;
}

export function parseProject(json: string): ProjectState {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error('不是合法的 JSON 工程文件');
  }
  return sanitizeProject(raw);
}

export function serializeProject(state: ProjectState): string {
  return JSON.stringify(state, null, 1);
}

export function saveLocal(state: ProjectState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* 存储满或被禁用时静默跳过（不影响编辑） */
  }
}

export function loadLocal(): ProjectState | null {
  try {
    const txt = localStorage.getItem(STORAGE_KEY);
    if (!txt) return null;
    return sanitizeProject(JSON.parse(txt));
  } catch {
    return null;
  }
}

export function clearLocal(): void {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
}

export function freshProject(): ProjectState {
  return createDefaultProject();
}
