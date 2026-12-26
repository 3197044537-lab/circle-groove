/**
 * 识别出来的「声音对象」采样：从已解码的原曲 AudioBuffer 里截取每个对象的代表一击，
 * 编码成 单声道 16-bit PCM（base64）存进工程 → 播放时直接放这份原声，而不是内置合成音色。
 */
import type { SamplePcm } from './types';

export interface SampleSpec {
  id: string;
  start: number;
  duration: number;
}

const TARGET_SR = 22050;
const MAX_LEN = 0.32;

/** Float32 [-1,1] → Int16Array。 */
export function floatToInt16(x: Float32Array): Int16Array {
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const v = Math.max(-1, Math.min(1, x[i]));
    out[i] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
  }
  return out;
}

export function int16ToFloat(i16: Int16Array): Float32Array {
  const out = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; i++) out[i] = i16[i] / 32768;
  return out;
}

/** Int16（小端）→ base64（分块，避免 String.fromCharCode 参数过多）。 */
export function int16ToBase64(i16: Int16Array): string {
  const bytes = new Uint8Array(i16.buffer, i16.byteOffset, i16.byteLength);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToInt16(pcm: string): Int16Array {
  const bin = atob(pcm);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  // 保证偶数字节、按 Int16Array 视图读出（小端机器：x86/ARM 均 little-endian）
  const out = new Int16Array(Math.floor(bytes.length / 2));
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < out.length; i++) out[i] = dv.getInt16(i * 2, true);
  return out;
}

/**
 * 从 AudioBuffer 截取每个对象的代表一击：
 * - 线性插值重采样到 22050Hz 单声道
 * - 峰值归一化到 0.9（各轨响度平衡由顶点 level × 圆盘 volume 决定）
 */
export function cutSamplesFromBuffer(buffer: AudioBuffer, specs: SampleSpec[], targetSr = TARGET_SR): Record<string, SamplePcm> {
  const out: Record<string, SamplePcm> = {};
  const srcSr = buffer.sampleRate;
  const srcChannels: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) srcChannels.push(buffer.getChannelData(c));
  const nCh = srcChannels.length || 1;
  for (const spec of specs) {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(spec.id)) continue;
    const start = Math.max(0, Math.min(buffer.duration - 0.02, Number(spec.start) || 0));
    const dur = Math.max(0.08, Math.min(MAX_LEN, Number(spec.duration) || 0.25, buffer.duration - start));
    const n = Math.max(32, Math.round(dur * targetSr));
    const f = new Float32Array(n);
    let peak = 0;
    for (let i = 0; i < n; i++) {
      const pos = (start + i / targetSr) * srcSr;
      const i0 = Math.floor(pos);
      const i1 = Math.min(srcSr * buffer.duration - 1, i0 + 1);
      const frac = pos - i0;
      let v = 0;
      for (let c = 0; c < nCh; c++) {
        const ch = srcChannels[Math.min(c, srcChannels.length - 1)];
        v += (ch[i0] ?? 0) * (1 - frac) + (ch[i1] ?? 0) * frac;
      }
      v /= nCh;
      f[i] = v;
      const a = Math.abs(v);
      if (a > peak) peak = a;
    }
    const norm = peak > 1e-5 ? 0.9 / peak : 0;
    for (let i = 0; i < n; i++) f[i] *= norm;
    out[spec.id] = { sr: targetSr, pcm: int16ToBase64(floatToInt16(f)) };
  }
  return out;
}
