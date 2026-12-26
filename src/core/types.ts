/** 数据模型：3D 圆柱上的每个圆盘（Disc）= 一个可独立编辑的圆形鼓机。 */

export type Voice = 'kick' | 'snare' | 'clap' | 'hat' | 'openhat' | 'tom' | 'rim' | 'none';

export const VOICES: { id: Voice; label: string }[] = [
  { id: 'kick', label: '底鼓 kick' },
  { id: 'snare', label: '军鼓 snare' },
  { id: 'clap', label: '拍手 clap' },
  { id: 'hat', label: '闭镲 hat' },
  { id: 'openhat', label: '开镲 open hat' },
  { id: 'tom', label: '嗵鼓 tom' },
  { id: 'rim', label: '边击 rim' },
  { id: 'none', label: '静音 none' },
];

/** 多边形的一个顶点：step = 出现步进（0..steps-1，可为小数表示自由时机）；level = 力度/径向深度 0..1。 */
export interface GroovePoint {
  step: number;
  level: number;
}

/** 一条音轨 = 一个闭合折线多边形（或线段）+ 一个功能环（这条形状的基准半径圈）。 */
export interface GrooveTrack {
  id: string;
  name: string;
  /** 颜色由 voice 决定（VOICE_COLORS），不单独调色；字段留作导出/兼容。 */
  color: string;
  voice: Voice;
  closed: boolean;
  visible: boolean;
  points: GroovePoint[];
  /** 功能环的半径因子（0..1）：环半径 = R × (0.40 + 0.60 × ring)。顶点 level 相对它内外拨动。 */
  ring?: number;
  /**
   * 识别出来的“声音对象”采样 id（v0.6）：存在时这条轨播放的是工程 samples 里截自原曲的那一击，
   * 而不是内置合成音色；颜色用 track.color（对象自己的身份色），名牌/音色提示也按原声展示。
   */
  sampleId?: string;
}

/** 一段截自原始音频的短采样（单声道 PCM16，base64）。工程自带采样，刷新/导入后仍能原声重放。 */
export interface SamplePcm {
  sr: number;
  pcm: string;
}

/**
 * 一个圆盘（圆柱的一层）= 时间轴上的一段时间。
 * 播放按 discs 顺序依次经过每个圆盘；盘内的一圈就是这一段时间。
 * 独立步数、独立时长（拍数）、独立大小（半径比例）；盘内可加多条音轨（环/多边形形状）。
 */
export interface Disc {
  id: string;
  name: string;
  steps: number;
  /** 本段时长（拍数）：这段时长 = beats * 60 / bpm 秒。 */
  beats: number;
  /** 盘大小比例（相对基准半径）。 */
  radius: number;
  /** 仅保留兼容（盘视觉统一用中性色，不再调色）。 */
  color: string;
  /** 本盘音量 0..1（独立调节）：触发本盘音色时乘上它。 */
  volume?: number;
  tracks: GrooveTrack[];
}

export interface ProjectState {
  version: 3;
  bpm: number;
  /** 圆盘层间距（世界单位）。 */
  spacing: number;
  /** 时间轴顺序：数组顺序 = 时间先后。每个圆盘 = 一段时间片。 */
  discs: Disc[];
  activeDiscId: string;
  selectedTrackId: string | null;
  /** 跟随播放头：播放进入下一段时，当前盘/相机自动丝滑滑到正在播放的圆盘。 */
  followPlayhead: boolean;
  soundOn: boolean;
  masterVolume: number;
  /** 识别出来的声音对象采样（id → PCM16）：“用这个单独的东西作为节拍放进去”。 */
  samples?: Record<string, SamplePcm>;
}

export const BASE_RADIUS = 2.0;
export const DISC_RADIUS_MIN = 0.55;
export const DISC_RADIUS_MAX = 1.55;
export const STEPS_MIN = 4;
/** 识别出来的盘每步可以很细（16 分音符 / 更密），最高 128 步。 */
export const STEPS_MAX = 128;
/** 拍数允许小数（识别出来的“前奏盘”/“不等长小节段”要用真实秒数换算）；最小 0.25 拍。 */
export const BEATS_MIN = 0.25;
export const BEATS_MAX = 32;
export const SPACING_MIN = 0.6;
export const SPACING_MAX = 2.4;
export const BPM_MIN = 40;
export const BPM_MAX = 240;

/**
 * 每个音色固定对应一种颜色（不再让用户调色）：
 * 底鼓=橙、军鼓=黄、拍手=粉、闭镲=青、开镲=青绿、嗵鼓=紫、边击=冷白、静音=灰。
 */
export const VOICE_COLORS: Record<Voice, string> = {
  kick: '#ffa25c',
  snare: '#ffe066',
  clap: '#ff6bd6',
  hat: '#5fe3ff',
  openhat: '#7ff5d0',
  tom: '#c084fc',
  rim: '#eef3ff',
  none: '#8794ad',
};

/** 圆盘本身的中性色（盘边界 / 时间刻度 / 扫棍），与音色无关。 */
export const DISC_NEUTRAL = '#9fd0ff';

/** 兼容旧代码保留的调色板（UI 已不再提供调色）。 */
export const DISC_COLORS = [DISC_NEUTRAL];
export const TRACK_COLORS = Object.values(VOICE_COLORS);
