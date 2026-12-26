import { describe, expect, it } from 'vitest';
import { base64ToInt16, int16ToFloat } from '../src/core/samples';
import { TONE_SR, detectBeatsFromMono, encodeToneFromBuffer, newToneId, sanitizeTone, tileBeats, toneNameFromFile, type Tone } from '../src/core/tones';
import { emptyWorkspace, sanitizeWorkspace } from '../src/core/workspace';

function fakeBuffer(sr: number, dur: number, fn: (t: number) => number): AudioBuffer {
  const n = Math.round(sr * dur);
  const data = new Float32Array(n);
  for (let i = 0; i < n; i++) data[i] = fn(i / sr);
  return { sampleRate: sr, duration: dur, numberOfChannels: 1, length: n, getChannelData: () => data } as unknown as AudioBuffer;
}

/** 合成一小段带若干次“点击”的 mono（22050Hz）：每次点击 = 40ms 的衰减正弦。 */
function clicks(times: number[], dur = 1.6, sr = TONE_SR): Float32Array {
  const out = new Float32Array(Math.round(dur * sr));
  for (const t of times) {
    const i0 = Math.round(t * sr);
    const len = Math.round(0.04 * sr);
    for (let i = 0; i < len && i0 + i < out.length; i++) {
      out[i0 + i] += Math.sin((2 * Math.PI * 300 * i) / sr) * 0.8 * Math.exp(-i / (0.008 * sr));
    }
  }
  return out;
}

describe('v0.9：我的音色（用户上传的音频）', () => {
  it('toneNameFromFile：去扩展名、清非法字符、截断、空名兜底', () => {
    expect(toneNameFromFile('我的鼓声.wav')).toBe('我的鼓声');
    expect(toneNameFromFile('kick 01.MP3')).toBe('kick 01');
    expect(toneNameFromFile('a/b:c*d.mp3')).toBe('a b c d');
    expect(toneNameFromFile('   .wav')).toBe('未命名音色');
    expect(toneNameFromFile('x'.repeat(80) + '.wav').length).toBeLessThanOrEqual(28);
  });

  it('encodeToneFromBuffer：22050Hz 单声道 PCM，最长 1 秒、峰值归一到 0.9；短音频按实际长度；静音不出音色', () => {
    const long = fakeBuffer(44100, 1.8, (t) => Math.sin(2 * Math.PI * 220 * t) * 0.2);
    const enc = encodeToneFromBuffer(long)!;
    expect(enc.sr).toBe(TONE_SR);
    expect(enc.duration).toBeCloseTo(1.0, 5);
    expect(enc.originalDuration).toBeCloseTo(1.8, 3);
    expect(enc.pcm).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    const f = int16ToFloat(base64ToInt16(enc.pcm));
    expect(f.length).toBe(TONE_SR); // 1.0s × 22050
    let peak = 0;
    for (let i = 0; i < f.length; i++) peak = Math.max(peak, Math.abs(f[i]));
    expect(peak).toBeCloseTo(0.9, 2);

    const short = fakeBuffer(48000, 0.3, (t) => Math.sin(2 * Math.PI * 330 * t) * 0.05);
    const enc2 = encodeToneFromBuffer(short)!;
    expect(enc2.duration).toBeCloseTo(0.3, 3);
    expect(enc2.originalDuration).toBeCloseTo(0.3, 3);
    expect(base64ToInt16(enc2.pcm).length).toBe(Math.round(0.3 * TONE_SR));

    const silent = fakeBuffer(44100, 0.5, () => 0);
    expect(encodeToneFromBuffer(silent)).toBeNull();
  });

  it('detectBeatsFromMono：3 次等间隔点击 → 找到 3 个音头（±40ms）+ 主周期约 0.4s；静音/单次没有周期', () => {
    const mono = clicks([0.15, 0.55, 0.95]);
    const r = detectBeatsFromMono(mono);
    expect(r.times).toHaveLength(3);
    expect(r.times[0]).toBeCloseTo(0.15, 2);
    expect(r.times[1]).toBeCloseTo(0.55, 2);
    expect(r.times[2]).toBeCloseTo(0.95, 2);
    for (const t of [0.15, 0.55, 0.95]) expect(Math.abs(r.times.find((x) => Math.abs(x - t) < 0.04)! - t)).toBeLessThan(0.04);
    expect(r.strengths).toHaveLength(3);
    expect(r.strengths.every((s) => s > 0.5 && s <= 1)).toBe(true);
    expect(r.period).not.toBeNull();
    expect(r.period!).toBeGreaterThan(0.36);
    expect(r.period!).toBeLessThan(0.44);

    expect(detectBeatsFromMono(new Float32Array(TONE_SR)).times).toEqual([]); // 静音
    const one = detectBeatsFromMono(clicks([0.3], 0.8));
    expect(one.times.length).toBe(1);
    expect(one.period).toBeNull();
  });

  it('tileBeats：把上传音频的音头按循环长度平铺到圆盘时长里 → 顶点（step 映射、强度→力度、越界丢弃）', () => {
    const pts = tileBeats([0.15, 0.55, 0.95], [1, 1, 1], 1.6, 4.0, 64);
    // 4.0s / 64 步 = 0.0625s 每步：0.15→2、0.55→9、0.95→15；+1.6s 后 1.75→28、2.15→34、2.55→41；+3.2s 后 3.35→54、3.75→60（4.15 越界丢弃）
    expect(pts.map((p) => p.step)).toEqual([2, 9, 15, 28, 34, 41, 54, 60]);
    expect(pts[0].level).toBeCloseTo(0.96, 3);
    expect(tileBeats([], [], 1.6, 4.0, 64)).toEqual([]);
    // 弱一点的音头 → 力度低一点
    const weak = tileBeats([0], [0], 1.0, 2.0, 8);
    expect(weak[0].level).toBeCloseTo(0.56, 3);
  });

  it('sanitizeTone / workspace.tones：合法音色保留、坏 PCM 与重复 id 丢弃；旧版本没有 tones 字段 → 空数组', () => {
    const enc = encodeToneFromBuffer(fakeBuffer(44100, 0.4, (t) => Math.sin(2 * Math.PI * 200 * t) * 0.3))!;
    const tone: Tone = { id: newToneId(), name: '我的军鼓', sr: enc.sr, pcm: enc.pcm, duration: enc.duration, originalDuration: enc.originalDuration, createdAt: 1000 };
    expect(tone.id).toMatch(/^tone-[a-z0-9-]+$/);
    expect(sanitizeTone(tone)).toEqual(tone);
    expect(sanitizeTone({ ...tone, pcm: '不是base64!!!' })).toBeNull();
    expect(sanitizeTone({ ...tone, sr: 10 })).toBeNull();
    expect(sanitizeTone({ ...tone, id: 'bad id!' })).toBeNull();
    expect(sanitizeTone(null)).toBeNull();

    const ws = sanitizeWorkspace({ files: [], tones: [tone, { ...tone, name: '重复 id' }, { ...tone, id: 'tone-bad', pcm: '!!!' }, 'x'] });
    expect(ws.tones).toHaveLength(1);
    expect(ws.tones[0]).toEqual(tone);
    // 旧版本 workspace（没有 tones 字段）仍可读
    const old = sanitizeWorkspace({ version: 1, files: [], activeFileId: null });
    expect(old.tones).toEqual([]);
    expect(emptyWorkspace().tones).toEqual([]);
  });
});
