/**
 * v0.9「我的音色」：用户自己上传的音频（鼓声 / 音效 / 节拍 loop）。
 * 一条上传的音频就是一条音轨的声音（播放/试听放的就是它），也可以按它自己的音头（节拍）循环铺点。
 * 纯前端实现：AudioContext.decodeAudioData → 单声道 22050Hz PCM16 base64（截到 ≤1s，峰值归一到 0.9）。
 */
import { floatToInt16, int16ToBase64 } from './samples';

export interface Tone {
  id: string;
  name: string;
  sr: number;
  /** 单声道 PCM16 base64（从音频开头截到 ≤ TONE_MAX_SEC，峰值归一化到 0.9） */
  pcm: string;
  /** 存下来的这段采样的时长（秒） */
  duration: number;
  /** 上传音频的原始时长（秒）：按节拍循环铺点时按它循环 */
  originalDuration: number;
  createdAt: number;
}

export const TONE_SR = 22050;
export const TONE_MAX_SEC = 1.0;
export const TONE_NAME_MAX = 28;
const BASE64_OK = /^[A-Za-z0-9+/]+={0,2}$/;

let toneSeq = 0;
export function newToneId(): string {
  toneSeq += 1;
  return `tone-${Date.now().toString(36)}-${toneSeq.toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}

export function toneNameFromFile(filename: string): string {
  const base = filename.replace(/\.[a-z0-9]+$/i, '').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim();
  return (base || '未命名音色').slice(0, TONE_NAME_MAX);
}

/** 校验并规范化一条音色（用于从 localStorage 恢复 / 测试）。坏数据返回 null。 */
export function sanitizeTone(raw: unknown): Tone | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(o.id) ? o.id : '';
  const pcm = typeof o.pcm === 'string' ? o.pcm : '';
  const sr = typeof o.sr === 'number' && Number.isFinite(o.sr) ? Math.round(o.sr) : 0;
  if (!id || sr < 8000 || sr > 48000 || pcm.length < 64 || pcm.length > 400000 || !BASE64_OK.test(pcm)) return null;
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, TONE_NAME_MAX) : '未命名音色';
  const duration = Math.max(0.01, num(o.duration, pcm.length));
  return {
    id,
    name,
    sr,
    pcm,
    duration,
    originalDuration: Math.max(duration, num(o.originalDuration, duration)),
    createdAt: num(o.createdAt, Date.now()),
  };
}

/** 全曲混合成单声道并线性重采样到 targetSr（给节拍检测用）。 */
export function resampleMono(buffer: AudioBuffer, targetSr = TONE_SR): Float32Array {
  const n = Math.max(1, Math.round(buffer.duration * targetSr));
  const out = new Float32Array(n);
  const srcSr = buffer.sampleRate;
  const chs: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) chs.push(buffer.getChannelData(c));
  const nCh = chs.length || 1;
  const len = buffer.length;
  for (let i = 0; i < n; i++) {
    const pos = (i / targetSr) * srcSr;
    const i0 = Math.min(len - 1, Math.floor(pos));
    const i1 = Math.min(len - 1, i0 + 1);
    const fr = pos - i0;
    let v = 0;
    for (let c = 0; c < nCh; c++) v += chs[c][i0] * (1 - fr) + chs[c][i1] * fr;
    out[i] = v / nCh;
  }
  return out;
}

/**
 * 从已解码 AudioBuffer 生成「我的音色」：22050Hz 单声道，截前 min(maxSec, 音频长)，峰值归一到 0.9。
 * 全静音返回 null（没法当音色）。
 */
export function encodeToneFromBuffer(buffer: AudioBuffer, maxSec = TONE_MAX_SEC, targetSr = TONE_SR): { sr: number; pcm: string; duration: number; originalDuration: number } | null {
  if (!(buffer.duration > 0)) return null;
  const dur = Math.min(maxSec, buffer.duration);
  const n = Math.max(64, Math.round(dur * targetSr));
  const f = new Float32Array(n);
  const srcSr = buffer.sampleRate;
  const chs: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) chs.push(buffer.getChannelData(c));
  const nCh = chs.length || 1;
  const len = buffer.length;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const pos = (i / targetSr) * srcSr;
    const i0 = Math.min(len - 1, Math.floor(pos));
    const i1 = Math.min(len - 1, i0 + 1);
    const fr = pos - i0;
    let v = 0;
    for (let c = 0; c < nCh; c++) v += chs[c][i0] * (1 - fr) + chs[c][i1] * fr;
    v /= nCh;
    f[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  if (peak < 1e-4) return null;
  const norm = 0.9 / peak;
  for (let i = 0; i < n; i++) f[i] *= norm;
  return { sr: targetSr, pcm: int16ToBase64(floatToInt16(f)), duration: n / targetSr, originalDuration: buffer.duration };
}

export interface ToneBeat {
  /** 检测到的音头时间（秒，从音频开头算） */
  times: number[];
  /** 每个音头的相对强度（0..1） */
  strengths: number[];
  /** 自相关估出的主周期（秒）；没有明显周期 → null */
  period: number | null;
}

/**
 * 检测一段音频里的「节拍」（音头）：短时能量包络的正向差分找峰。
 * 用于「按上传音频的节拍铺点」：把它的音头循环铺到圆盘上。
 */
export function detectBeatsFromMono(mono: Float32Array, sr = TONE_SR): ToneBeat {
  const win = 512;
  const hop = 128;
  const fps = sr / hop;
  const nfr = Math.floor((mono.length - win) / hop) + 1;
  if (nfr < 6) return { times: [], strengths: [], period: null };
  const env = new Float32Array(nfr);
  let prev = 0;
  for (let f = 0; f < nfr; f++) {
    let s = 0;
    const o = f * hop;
    for (let i = 0; i < win; i++) s += mono[o + i] * mono[o + i];
    const e = Math.sqrt(s / win);
    env[f] = Math.max(0, e - prev);
    prev = e;
  }
  // 3 帧平滑
  const sm = new Float32Array(nfr);
  for (let f = 0; f < nfr; f++) sm[f] = (env[Math.max(0, f - 1)] + env[f] + env[Math.min(nfr - 1, f + 1)]) / 3;
  let mean = 0;
  let maxE = 0;
  for (let f = 0; f < nfr; f++) { mean += sm[f]; if (sm[f] > maxE) maxE = sm[f]; }
  mean /= nfr;
  let varE = 0;
  for (let f = 0; f < nfr; f++) { const d = sm[f] - mean; varE += d * d; }
  const thr = Math.max(mean + 0.35 * Math.sqrt(varE / nfr), 0.10 * maxE);
  if (maxE <= 1e-6) return { times: [], strengths: [], period: null };
  const minGap = Math.max(1, Math.round(0.075 * fps));
  const times: number[] = [];
  const strengths: number[] = [];
  let last = -minGap;
  for (let f = 1; f < nfr - 1; f++) {
    if (sm[f] >= thr && sm[f] >= sm[f - 1] && sm[f] >= sm[f + 1] && f - last >= minGap) {
      times.push((f * hop + win * 0.5) / sr);
      strengths.push(Math.min(1, sm[f] / (maxE || 1)));
      last = f;
      if (times.length >= 300) break;
    }
  }
  // 主周期：包络自相关（lag 0.2s..1.5s）→ 取第一个明显的局部峰（= 基本周期，而不是它的倍数）
  let period: number | null = null;
  if (times.length >= 2) {
    const lagMin = Math.max(1, Math.round(0.2 * fps));
    const lagMax = Math.min(nfr - 2, Math.round(1.5 * fps));
    const rs: number[] = [];
    for (let lag = lagMin; lag <= lagMax; lag++) {
      let num = 0;
      let den = 0;
      let den2 = 0;
      for (let f = 0; f + lag < nfr; f++) {
        const a = sm[f] - mean;
        const b = sm[f + lag] - mean;
        num += a * b;
        den += a * a;
        den2 += b * b;
      }
      rs.push(num / (Math.sqrt(den * den2) + 1e-9));
    }
    for (let i = 1; i < rs.length - 1; i++) {
      if (rs[i] >= 0.35 && rs[i] >= rs[i - 1] && rs[i] >= rs[i + 1]) {
        period = (lagMin + i) / fps;
        break;
      }
    }
  }
  return { times, strengths, period };
}

export function detectBeatsFromBuffer(buffer: AudioBuffer): ToneBeat {
  return detectBeatsFromMono(resampleMono(buffer), TONE_SR);
}

/** 渲染层之外的纯计算：把音头按 loop 长度 L 循环平铺到一段时长 D 的圆盘上 → 顶点（step, level）。 */
export function tileBeats(times: number[], strengths: number[], loopLength: number, discDuration: number, steps: number): { step: number; level: number }[] {
  const L = loopLength > 0.05 ? loopLength : 0;
  const D = Math.max(0.05, discDuration);
  if (times.length === 0 || L <= 0) return [];
  const map = new Map<number, number>();
  const reps = Math.max(1, Math.ceil(D / L));
  for (let k = 0; k < reps; k++) {
    for (let i = 0; i < times.length; i++) {
      const t = times[i] + k * L;
      if (t >= D - 1e-6) continue;
      let step = Math.round((t / D) * steps);
      if (step >= steps) step = steps - 1;
      if (step < 0) step = 0;
      const lvl = Math.round(Math.max(0.35, Math.min(1, 0.56 + 0.4 * (strengths[i] ?? 0.6))) * 1000) / 1000;
      const prev = map.get(step);
      if (prev === undefined || lvl > prev) map.set(step, lvl);
    }
  }
  return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([step, level]) => ({ step, level }));
}
