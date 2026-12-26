/** 10 套风格模板：参考 @七星音乐工作室《各种类型的鼓点》里出现的 10 种风格，按 16 步（4/4 的 16 分）编写。 */
import { clamp01, normalizePoints } from './music';
import { DISC_NEUTRAL, VOICE_COLORS, type Disc, type GrooveTrack, type Voice } from './types';

export interface TemplateTrackDef {
  name: string;
  voice: Voice;
  color: string;
  /** 基础力度（决定这条轨的径向层：kick 外、snare 中、hat 内）。 */
  level: number;
  /** 16 步网格上的击打位置。 */
  steps: number[];
  closed?: boolean;
}

export interface TemplateDef {
  id: string;
  name: string;
  subtitle: string;
  /** 圆盘主色（盘体/背景氛围）。 */
  color: string;
  tracks: TemplateTrackDef[];
}

export const TEMPLATES: TemplateDef[] = [
  {
    id: 'house', name: 'HOUSE', subtitle: 'four-on-the-floor', color: '#3aa0ff',
    tracks: [
      { name: '底鼓 kick', voice: 'kick', color: '#ffb26b', level: 0.97, steps: [0, 4, 8, 12] },
      { name: '拍手 clap', voice: 'clap', color: '#ff5fa8', level: 0.8, steps: [4, 12] },
      { name: '开镲 hat', voice: 'openhat', color: '#5fe3ff', level: 0.6, steps: [2, 6, 10, 14] },
    ],
  },
  {
    id: 'reggaeton', name: 'REGGAETON', subtitle: 'dembow', color: '#ffb347',
    tracks: [
      { name: '底鼓 kick', voice: 'kick', color: '#ffb347', level: 0.96, steps: [0, 4, 8, 12] },
      { name: '军鼓 snare', voice: 'snare', color: '#ffe066', level: 0.8, steps: [3, 6, 11, 14] },
      { name: '闭镲 hat', voice: 'hat', color: '#7ff5d0', level: 0.6, steps: [2, 6, 10, 14] },
    ],
  },
  {
    id: 'boom-bap', name: 'BOOM BAP', subtitle: 'hip-hop', color: '#ff7a45',
    tracks: [
      { name: '底鼓 kick', voice: 'kick', color: '#ff9a4d', level: 0.96, steps: [0, 3, 8, 10] },
      { name: '军鼓 snare', voice: 'snare', color: '#ffd166', level: 0.8, steps: [4, 12] },
      { name: '闭镲 hat', voice: 'hat', color: '#ffeede', level: 0.6, steps: [0, 2, 4, 6, 8, 10, 12, 14] },
    ],
  },
  {
    id: 'uk-garage', name: 'UK GARAGE', subtitle: '2-step', color: '#38d996',
    tracks: [
      { name: '底鼓 kick', voice: 'kick', color: '#ffb26b', level: 0.96, steps: [0, 10] },
      { name: '军鼓 snare', voice: 'snare', color: '#ffe066', level: 0.8, steps: [4, 12] },
      { name: '闭镲 hat', voice: 'hat', color: '#7ff5d0', level: 0.6, steps: [2, 6, 10, 14] },
    ],
  },
  {
    id: 'drum-and-bass', name: 'DRUM AND BASS', subtitle: 'roller', color: '#3ee6c4',
    tracks: [
      { name: '底鼓 kick', voice: 'kick', color: '#3ee6c4', level: 0.96, steps: [0, 10] },
      { name: '军鼓 snare', voice: 'snare', color: '#ff6b6b', level: 0.8, steps: [4, 12] },
      { name: '闭镲 hat', voice: 'hat', color: '#d7f26a', level: 0.6, steps: [0, 2, 4, 6, 8, 10, 12, 14] },
    ],
  },
  {
    id: 'amen-break', name: 'AMEN BREAK', subtitle: 'jungle', color: '#ff4d6d',
    tracks: [
      { name: '底鼓 kick', voice: 'kick', color: '#ffb26b', level: 0.96, steps: [0, 2, 8, 10] },
      { name: '军鼓 snare', voice: 'snare', color: '#ffe066', level: 0.8, steps: [4, 6, 11, 14] },
      { name: '闭镲 hat', voice: 'hat', color: '#ffe9f0', level: 0.6, steps: [0, 2, 4, 6, 8, 10, 12, 14] },
    ],
  },
  {
    id: 'breakbeat', name: 'BREAKBEAT', subtitle: 'Funky Drummer', color: '#5ad1e6',
    tracks: [
      { name: '底鼓 kick', voice: 'kick', color: '#ffb26b', level: 0.96, steps: [0, 6, 10] },
      { name: '军鼓 snare', voice: 'snare', color: '#ffe066', level: 0.8, steps: [4, 12] },
      { name: '闭镲 hat', voice: 'hat', color: '#9fe8ff', level: 0.6, steps: [1, 3, 5, 7, 9, 11, 13, 15] },
    ],
  },
  {
    id: 'minimal', name: 'MINIMAL', subtitle: "Drop It Like It's Hot", color: '#ff8a3d',
    tracks: [
      { name: '底鼓 kick', voice: 'kick', color: '#ff8a3d', level: 0.96, steps: [0, 4, 8, 12] },
      { name: '边击 rim', voice: 'rim', color: '#ffe066', level: 0.78, steps: [6, 14] },
      { name: '闭镲 hat', voice: 'hat', color: '#ffd9b0', level: 0.58, steps: [2, 6, 10, 14] },
    ],
  },
  {
    id: 'trap', name: 'TRAP', subtitle: 'Mask Off', color: '#c084fc',
    tracks: [
      { name: '底鼓 kick', voice: 'kick', color: '#ffb26b', level: 0.96, steps: [0, 6, 8, 11, 14] },
      { name: '拍手 clap', voice: 'clap', color: '#ff6bd6', level: 0.8, steps: [4, 12] },
      { name: '闭镲 hat', voice: 'hat', color: '#f3e8ff', level: 0.56, steps: [0, 2, 4, 6, 8, 10, 12, 14] },
    ],
  },
  {
    id: 'ny-drill', name: 'NY DRILL', subtitle: 'Dior', color: '#3ddc97',
    tracks: [
      { name: '底鼓 kick', voice: 'kick', color: '#ffe066', level: 0.96, steps: [0, 4, 7, 10] },
      { name: '军鼓 snare', voice: 'snare', color: '#ffb26b', level: 0.8, steps: [4, 12] },
      { name: '闭镲 hat', voice: 'hat', color: '#7ff5d0', level: 0.6, steps: [0, 2, 4, 6, 8, 10, 12, 14] },
    ],
  },
];

export function getTemplate(id: string): TemplateDef | undefined {
  return TEMPLATES.find((t) => t.id === id);
}

function trackFromDef(def: TemplateTrackDef, idx: number, discSteps: number, prefix: string): GrooveTrack {
  const seen = new Set<number>();
  const pts = [];
  for (const s16 of def.steps) {
    const step = Math.round((s16 / 16) * discSteps) % discSteps;
    if (seen.has(step)) continue;
    seen.add(step);
    // 顶部（step 0）略加强，让多边形有个“重心”
    const accent = s16 === 0 ? 1 : 0;
    pts.push({ step, level: clamp01(def.level + accent * 0.03) });
  }
  return {
    id: `${prefix}-t${idx}`,
    name: def.name,
    color: VOICE_COLORS[def.voice], // 每条音轨的颜色 = 它的音色色
    voice: def.voice,
    closed: def.closed !== false,
    visible: true,
    points: normalizePoints(pts, discSteps),
    ring: clamp01(def.level), // 功能环：半径 = 这条音轨的基准力度
  };
}

/** 套用模板到已有盘：保留 id/name/steps/beats/radius/volume，替换轨道（颜色由音色决定，盘统一中性色）。 */
export function applyTemplate(disc: Disc, tpl: TemplateDef, idPrefix: string): Disc {
  const tracks = tpl.tracks.map((def, i) => trackFromDef(def, i, disc.steps, idPrefix));
  return { ...disc, color: DISC_NEUTRAL, tracks };
}

/** 由模板新建一个盘。 */
export function createDiscFromTemplate(tpl: TemplateDef, id: string, overrides?: Partial<Pick<Disc, 'name' | 'steps' | 'beats' | 'radius'>>): Disc {
  const steps = overrides?.steps ?? 16;
  const base: Disc = {
    id,
    name: overrides?.name ?? tpl.name,
    steps,
    beats: overrides?.beats ?? 4,
    radius: overrides?.radius ?? 1,
    color: DISC_NEUTRAL,
    volume: 0.85,
    tracks: [],
  };
  return applyTemplate(base, tpl, id);
}

/** 一个空盘（一条空轨），用于从零开始画。 */
export function createEmptyDisc(id: string, name?: string): Disc {
  return {
    id,
    name: name ?? '空白圆盘',
    steps: 16,
    beats: 4,
    radius: 1,
    color: DISC_NEUTRAL,
    volume: 0.85,
    tracks: [
      { id: `${id}-t0`, name: '轨 1', color: VOICE_COLORS.kick, voice: 'kick', closed: true, visible: true, points: [], ring: 0.85 },
    ],
  };
}
