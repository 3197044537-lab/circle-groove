/**
 * 识别结果（analyzer /api/analyze 返回的 JSON）→ 可编辑的工程。
 * 纯函数：不碰 DOM、不碰网络，方便单测。
 *
 * 生成规则（对应现有「一个盘 = 一段时间」的结构）：
 *  - BPM 用识别值（0.1 精度）；
 *  - 以小节线（downbeats）为边界，每 `barsPerDisc` 个小节组成一个盘；盘的拍数按该段真实秒数换算（可带小数），
 *    所以盘的起止就是音频里的小节线 —— 即使小节不等长/变速也不会错位；
 *  - 第一小节之前若有前奏 → 一个「前奏」盘（不放点），保证时间轴 0 秒 = 音频 0 秒；
 *  - 每个重音（onset）按时间落进所在盘，换算成该盘的一条步进（step = round(frac × steps)）；
 *    按猜出的音色归到该盘的轨道：kick / snare / clap / hat / openhat / tom / rim（没出现的音色不建轨）；
 *    同轨同步取力度更大的那个；顶点 level = 音色基准环 + (strength - 0.5) × 0.14（沿功能环的力度差）；
 *  - 一盘的步数默认 16（4 小节 → 每步 = 16 分音符 @4/4 的 1/4 小节… 即每步 = 1 拍的一半），可调。
 */
import { clamp01, limits } from './music';
import type { SampleSpec } from './samples';
import { uid } from './store';
import { DISC_NEUTRAL, VOICES, VOICE_COLORS, type Disc, type GroovePoint, type GrooveTrack, type ProjectState, type Voice } from './types';

export interface AnalyzerAccent {
  time: number;
  strength: number;
  voice: string;
  low?: number;
  mid?: number;
  high?: number;
  /** v0.6：这一击属于哪个声音对象（对应 result.objects[].id）。 */
  object?: string;
}

/** v0.6 声音对象：从这首歌里聚类出来的一个“实际存在的声音”。 */
export interface AnalyzerObject {
  id: string;
  letter?: string;
  role?: string;
  /** 自动起的名字（如「高频短促 A」「低沉重击 C」）。 */
  name?: string;
  count?: number;
  hits: { time: number; strength: number }[];
  /** 代表一击：从原曲哪里截（秒）截多长，作为这条轨的原声采样。 */
  sample?: { start: number; duration: number; source_time?: number; strength?: number };
  desc?: string;
  features?: Record<string, number>;
  /** v0.8：这个对象来自哪个分离开的声部：drums / bass / other / vocals。 */
  stem?: string;
  /** v0.8：服务端已从该声部 stem 截好的原声采样（PCM16 base64，单声道），优先用它而不是从整曲截。 */
  sample_pcm?: string;
  sample_sr?: number;
}

export interface AnalyzerResult {
  ok?: boolean;
  engine?: string;
  model?: string;
  version?: string;
  duration: number;
  bpm: number | null;
  bpm_raw?: number | null;
  beats: number[];
  downbeats: number[];
  accents: AnalyzerAccent[];
  /** v0.6：聚类出来的声音对象（存在时按对象成轨，而不是按内置音色归类）。 */
  objects?: AnalyzerObject[];
  confidence?: { beat?: number; downbeat?: number; beat_inlier?: number };
  warnings?: string[];
  stats?: Record<string, unknown> & { stems?: Record<string, number>; objects_engine?: string };
  cached?: boolean;
  analysis_seconds?: number;
  server_seconds?: number;
  filename?: string;
}

export interface AnalyzeBuildOptions {
  /** 每盘放多少个小节（默认 4）。 */
  barsPerDisc?: number;
  /** 每盘步数（默认 16）。 */
  steps?: number;
  /** 最多生成多少个盘（默认 24，超出截断）。 */
  maxDiscs?: number;
}

export interface AnalyzeBuildSummary {
  discs: number;
  tracks: number;
  points: number;
  /** 识别出来的声音对象个数（= 用了多少种“这首歌里的实际声音”）。 */
  objects: number;
  /** 声音对象（鼓件）识别出的击打总次数（落成顶点前）。 */
  hits: number;
  accents: number;
  usedAccents: number;
  ignoredAccents: number;
  bpm: number;
  steps: number;
  barsPerDisc: number;
  barsTotal: number;
  truncated: number;
  hasLead: boolean;
}

export interface AnalyzeBuild {
  state: ProjectState | null;
  summary: AnalyzeBuildSummary;
  warnings: string[];
  reason: string;
  /** 需要从原曲截取的声音对象采样（id + 起点 + 长度）；由调用方截好后写进 state.samples。 */
  sampleSpecs: SampleSpec[];
}

/** 声音对象的身份色（不按内置音色；按对象序号固定分配，同一对象在所有盘/文件里颜色一致）。 */
export const OBJECT_COLORS = ['#ffa25c', '#ffe066', '#5fe3ff', '#ff6bd6', '#7ff5d0', '#c084fc', '#f2f5ff', '#9be15d', '#ff8f6b', '#7cc4ff', '#d8a0ff', '#ffe9a3'];

/** 按对象的名字/特征给它选一个功能环半径：低频重击靠外，高频短促靠内。 */
export function ringForRole(role?: string): number {
  const r = role ?? '';
  if (r.includes('低沉')) return 0.96;
  if (r.includes('宽频')) return 0.88;
  if (r.includes('中低')) return 0.86;
  if (r.includes('中频')) return r.includes('长') ? 0.74 : 0.8;
  if (r.includes('长鸣')) return 0.68;
  if (r.includes('金属')) return 0.72;
  if (r.includes('高频')) return 0.62;
  return 0.8;
}

/** 每个音色在盘里的基准环（功能环半径因子）。 */
export const VOICE_RING: Record<string, number> = {
  kick: 0.96, snare: 0.84, clap: 0.88, hat: 0.62, openhat: 0.68, tom: 0.78, rim: 0.9,
};
const VOICE_ORDER: Voice[] = ['kick', 'snare', 'clap', 'hat', 'openhat', 'tom', 'rim'];
export const VOICE_LABELS: Record<string, string> = {
  kick: '底鼓 kick', snare: '军鼓 snare', clap: '拍手 clap', hat: '闭镲 hat', openhat: '开镲 openhat', tom: '嗵鼓 tom', rim: '边击 rim', none: '静音',
};
const VOICE_SET = new Set<string>(VOICES.map((v) => v.id));
const RING_MODE = [1.0, 0.9, 1.06, 0.95];

export function normalizeVoice(v: string): Voice {
  return VOICE_SET.has(v) ? (v as Voice) : 'snare';
}

export function formatClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

interface Seg { start: number; end: number; lead: boolean; }

/** 把识别结果换算成可编辑工程。识别不出节拍/小节时 state=null 并给出 reason。 */
export function buildProjectFromAnalysis(result: AnalyzerResult | null | undefined, opts: AnalyzeBuildOptions = {}): AnalyzeBuild {
  const barsPerDisc = Math.max(1, Math.round(opts.barsPerDisc ?? 4));
  // 步数：默认按每盘实际拍数自适应 —— 每步 ≈ 1/4 拍（16 分音符），夹在 16..128；显式传入 opts.steps 时固定
  const fixedSteps = typeof opts.steps === 'number' && Number.isFinite(opts.steps) ? Math.max(4, Math.min(128, Math.round(opts.steps))) : null;
  const maxDiscs = Math.max(1, Math.round(opts.maxDiscs ?? 24));
  const warnings: string[] = Array.isArray(result?.warnings) ? [...result!.warnings!] : [];
  const summary: AnalyzeBuildSummary = {
    discs: 0, tracks: 0, points: 0, objects: 0, hits: 0, accents: 0, usedAccents: 0, ignoredAccents: 0, bpm: 0, steps: fixedSteps ?? 0, barsPerDisc, barsTotal: 0, truncated: 0, hasLead: false,
  };
  const fail = (reason: string): AnalyzeBuild => ({ state: null, summary, warnings, reason, sampleSpecs: [] });

  if (!result || typeof result !== 'object') return fail('识别结果为空');
  const bpmIn = typeof result.bpm === 'number' && Number.isFinite(result.bpm) ? result.bpm : null;
  if (bpmIn === null || bpmIn <= 0) return fail('没找到可靠的节拍（BPM 不可用）——无法自动分盘，请手动设 BPM 和段长，或换一段节拍更清楚的音频');
  const bpm = limits.bpm(bpmIn);
  const beatSec = 60 / bpm;
  const duration = Number.isFinite(result.duration) && result.duration > 0 ? result.duration : 0;
  const accents = Array.isArray(result.accents) ? result.accents.filter((a) => a && Number.isFinite(a.time)) : [];
  summary.bpm = bpm;
  summary.accents = accents.length;

  const uniqSorted = (arr: unknown): number[] => {
    const ok = (Array.isArray(arr) ? arr : []).map(Number).filter((x) => Number.isFinite(x) && x >= 0);
    const seen = new Set<number>();
    const out: number[] = [];
    for (const x of ok.map((v) => Math.round(v * 1000) / 1000).sort((a, b) => a - b)) {
      if (!seen.has(x)) { seen.add(x); out.push(x); }
    }
    return out;
  };
  let downbeats = uniqSorted(result.downbeats);
  if (duration > 0) downbeats = downbeats.filter((x) => x < duration - 0.2);
  summary.barsTotal = downbeats.length;
  if (downbeats.length < 2) {
    const beats = uniqSorted(result.beats);
    downbeats = beats.filter((_, i) => i % 4 === 0);
    summary.barsTotal = downbeats.length;
    if (downbeats.length < 2) return fail('拍点 / 小节线太少（不足 2 个小节），无法自动分盘');
    warnings.push('小节线缺失：改为每 4 拍推算一个小节');
  }

  // 每 barsPerDisc 个小节一组；超出 32 拍上限的段再均分成多盘（保护，一般用不到）
  const maxBeats = 32;
  const groups: Seg[] = [];
  for (let i = 0; i < downbeats.length; i += barsPerDisc) {
    const start = downbeats[i];
    const j = i + barsPerDisc;
    let end: number;
    if (j < downbeats.length) end = downbeats[j];
    else end = duration > start + 0.3 ? duration : start + Math.min(maxBeats * beatSec, 4 * beatSec);
    if (end - start < 0.2) continue;
    let cursor = start;
    while (end - cursor > 1e-6) {
      const remain = end - cursor;
      const len = remain <= maxBeats * beatSec ? remain : maxBeats * beatSec - 0.02;
      groups.push({ start: cursor, end: cursor + len, lead: false });
      cursor += len;
    }
  }
  if (groups.length === 0) return fail('小节线之间没有有效长度（音频太短？），无法自动分盘');

  const segs: Seg[] = [];
  const first = groups[0].start;
  if (first > 0.06) {
    // 前奏盘：覆盖 [0, 第一个小节线)，保证时间轴 0 秒 = 音频 0 秒
    let cursor = 0;
    while (first - cursor > 1e-6) {
      const remain = first - cursor;
      const len = remain <= maxBeats * beatSec ? remain : maxBeats * beatSec - 0.02;
      segs.push({ start: cursor, end: cursor + len, lead: true });
      cursor += len;
    }
  }
  segs.push(...groups);

  let truncated = 0;
  let used = segs;
  if (segs.length > maxDiscs) {
    truncated = segs.length - maxDiscs;
    used = segs.slice(0, maxDiscs);
  }
  summary.truncated = truncated;
  if (truncated > 0) warnings.push(`音频较长：只生成了前 ${maxDiscs} 个盘（后 ${truncated} 段未生成）`);

  // 把重音按真实时间归到各盘
  const inSeg: AnalyzerAccent[][] = used.map(() => []);
  let ignored = 0;
  for (const a of accents) {
    const v = normalizeVoice(String(a.voice));
    if (v === 'none') { ignored += 1; continue; }
    let hit = -1;
    for (let k = 0; k < used.length; k++) {
      if (a.time >= used[k].start - 1e-6 && a.time < used[k].end - 1e-6) { hit = k; break; }
    }
    if (hit < 0) { ignored += 1; continue; }
    if (used[hit].lead) { ignored += 1; continue; }
    inSeg[hit].push(a);
  }

  const objects: AnalyzerObject[] = Array.isArray(result.objects)
    ? result.objects.filter((o) => o && typeof o.id === 'string' && Array.isArray(o.hits))
    : [];
  const sampleSpecs: SampleSpec[] = [];
  for (const ob of objects) {
    if (ob.sample && Number.isFinite(ob.sample.start) && Number.isFinite(ob.sample.duration)) {
      sampleSpecs.push({ id: ob.id, start: ob.sample.start, duration: ob.sample.duration });
    }
  }

  const discs: Disc[] = [];
  let firstContentId = '';
  let tracksTotal = 0;
  let pointsTotal = 0;
  const discId = uid('ad');
  used.forEach((seg, di) => {
    const id = `${discId}-${di}`;
    const rawBeats = (seg.end - seg.start) / beatSec;
    const beats = limits.beats(rawBeats);
    const durSec = beats * beatSec;
    const steps = fixedSteps ?? Math.max(16, Math.min(128, Math.round(beats * 4)));
    const tracks: GrooveTrack[] = [];
    // 音色 → (step → level)
    const perVoice = new Map<string, Map<number, number>>();
    for (const a of inSeg[di]) {
      const v = normalizeVoice(String(a.voice));
      const frac = (a.time - seg.start) / Math.max(0.05, durSec);
      let step = Math.round(frac * steps);
      if (step >= steps) step = steps - 1;
      if (step < 0) step = 0;
      const ring = VOICE_RING[v] ?? 0.85;
      const strength = clamp01(typeof a.strength === 'number' && Number.isFinite(a.strength) ? a.strength : 0.5);
      const level = Math.round(Math.max(0.3, Math.min(1, ring + (strength - 0.5) * 0.14)) * 1000) / 1000;
      let m = perVoice.get(v);
      if (!m) { m = new Map(); perVoice.set(v, m); }
      const prev = m.get(step);
      if (prev === undefined || level > prev) m.set(step, level);
    }
    if (objects.length > 0) {
      // ── v0.6：按“声音对象”成轨 —— 每条轨 = 这首歌里实际存在的一个声音：
      //    轨名 = 自动起的对象名；顶点 = 它在这段里的每一次击打；音色 = 它自己的原声采样（sampleId）
      objects.forEach((ob, oi) => {
        const ring = ringForRole(ob.role);
        const m = new Map<number, number>();
        for (const h of ob.hits) {
          if (!h || !Number.isFinite(h.time)) continue;
          if (h.time < seg.start - 1e-6 || h.time >= seg.end - 1e-6) continue;
          const frac = (h.time - seg.start) / Math.max(0.05, durSec);
          let step = Math.round(frac * steps);
          if (step >= steps) step = steps - 1;
          if (step < 0) step = 0;
          const strength = clamp01(typeof h.strength === 'number' && Number.isFinite(h.strength) ? h.strength : 0.5);
          const level = Math.round(Math.max(0.3, Math.min(1, ring + (strength - 0.5) * 0.14)) * 1000) / 1000;
          const prev = m.get(step);
          if (prev === undefined || level > prev) m.set(step, level);
        }
        if (m.size === 0) return;
        const pts: GroovePoint[] = [...m.entries()].sort((a, b) => a[0] - b[0]).map(([step, level]) => ({ step, level }));
        tracks.push({
          id: `${id}-t${tracks.length}`,
          name: (ob.name || `声音 ${ob.letter ?? oi + 1}`).slice(0, 40),
          color: OBJECT_COLORS[oi % OBJECT_COLORS.length],
          voice: 'none',
          closed: true,
          visible: true,
          points: pts,
          ring,
          sampleId: ob.id,
        });
        tracksTotal += 1;
        pointsTotal += pts.length;
      });
    } else {
      // 兼容旧结果（没有 objects 字段）：按内置音色归类
      for (const v of VOICE_ORDER) {
        const m = perVoice.get(v);
        if (!m || m.size === 0) continue;
        const pts: GroovePoint[] = [...m.entries()].sort((a, b) => a[0] - b[0]).map(([step, level]) => ({ step, level }));
        tracks.push({
          id: `${id}-t${tracks.length}`,
          name: VOICE_LABELS[v] ?? v,
          color: VOICE_COLORS[v],
          voice: v,
          closed: true,
          visible: true,
          points: pts,
          ring: VOICE_RING[v] ?? 0.85,
        });
        tracksTotal += 1;
        pointsTotal += pts.length;
      }
    }
    if (tracks.length === 0) {
      // 没有重音的段（安静段 / 纯人声段）也保留成空盘，时间轴才对得上；放一条空轨方便拖形状进来
      tracks.push({ id: `${id}-t0`, name: '空轨 · 拖形状进来', color: VOICE_COLORS.kick, voice: 'kick', closed: true, visible: true, points: [], ring: 0.9 });
      tracksTotal += 1;
    }
    const contentIdx = discs.filter((d) => !(d as Disc & { __lead?: boolean }).__lead).length;
    const name = `${String(di + 1).padStart(2, '0')}${seg.lead ? ' 前奏' : ''} · ${formatClock(seg.start)}–${formatClock(seg.end)}`;
    const disc: Disc = {
      id, name, steps, beats, radius: RING_MODE[contentIdx % RING_MODE.length], color: DISC_NEUTRAL, volume: 0.85, tracks,
    };
    if (seg.lead) (disc as Disc & { __lead?: boolean }).__lead = true;
    if (!seg.lead && !firstContentId) firstContentId = id;
    discs.push(disc);
  });
  // 去掉临时标记
  for (const d of discs) delete (d as Disc & { __lead?: boolean }).__lead;

  const activeDiscId = firstContentId || discs[0].id;
  const active = discs.find((d) => d.id === activeDiscId)!;
  const state: ProjectState = {
    version: 3,
    bpm,
    spacing: 1.3,
    discs,
    activeDiscId,
    selectedTrackId: active.tracks[0]?.id ?? null,
    followPlayhead: true,
    soundOn: true,
    masterVolume: 0.7,
  };
  summary.discs = discs.length;
  summary.steps = discs[0]?.steps ?? summary.steps;
  summary.tracks = tracksTotal;
  summary.points = pointsTotal;
  summary.objects = objects.length;
  summary.hits = objects.reduce((a, o) => a + o.hits.length, 0);
  summary.usedAccents = inSeg.reduce((a, arr) => a + arr.length, 0);
  summary.ignoredAccents = ignored;
  summary.hasLead = used.some((s) => s.lead);
  return { state, summary, warnings, reason: '', sampleSpecs };
}
