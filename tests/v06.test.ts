import { describe, expect, it } from 'vitest';
import { OBJECT_COLORS, buildProjectFromAnalysis, ringForRole, type AnalyzerResult } from '../src/core/analyze';
import { sanitizeProject } from '../src/core/persist';
import { base64ToInt16, cutSamplesFromBuffer, floatToInt16, int16ToBase64, int16ToFloat } from '../src/core/samples';
import { createDefaultProject } from '../src/core/store';
import { VOICE_COLORS } from '../src/core/types';
import { emptyWorkspace, makeWorkspaceFile, sanitizeWorkspace } from '../src/core/workspace';

function objectResult(): AnalyzerResult {
  return {
    duration: 16, bpm: 120, bpm_raw: 120,
    beats: Array.from({ length: 32 }, (_, i) => i * 0.5),
    downbeats: [0, 2, 4, 6, 8, 10, 12, 14],
    accents: [],
    objects: [
      {
        id: 'obj-0', letter: 'A', role: '高频短促', name: '高频短促 A', count: 4,
        hits: [{ time: 0.25, strength: 0.4 }, { time: 0.75, strength: 0.5 }, { time: 8.25, strength: 0.6 }, { time: 8.75, strength: 0.5 }],
        sample: { start: 0.215, duration: 0.3 },
      },
      {
        id: 'obj-1', letter: 'B', role: '低沉重击', name: '低沉重击 B', count: 2,
        hits: [{ time: 0, strength: 0.9 }, { time: 1.0, strength: 0.8 }],
        sample: { start: 0, duration: 0.3 },
      },
      {
        id: 'obj-2', letter: 'C', role: '中频敲击', name: '中频敲击 C', count: 1,
        hits: [{ time: 9.0, strength: 0.7 }],
        sample: { start: 8.965, duration: 0.3 },
      },
    ],
    confidence: { beat: 0.9, downbeat: 0.8, beat_inlier: 1 },
    warnings: [],
  };
}

describe('v0.6：按“声音对象”成轨（不是内置音色归类）', () => {
  it('每条轨 = 一个声音对象：自动名字、对象身份色、sampleId、自己的击打当顶点', () => {
    const b = buildProjectFromAnalysis(objectResult());
    const st = b.state!;
    expect(st.discs).toHaveLength(2);
    const d1 = st.discs[0];
    expect(d1.tracks.map((t) => t.name)).toEqual(['高频短促 A', '低沉重击 B']); // 只出现两种声音；object C 在这一段没有击打 → 不建轨
    expect(d1.tracks.map((t) => t.sampleId)).toEqual(['obj-0', 'obj-1']);
    expect(d1.tracks.map((t) => t.voice)).toEqual(['none', 'none']); // 不用内置合成音色
    expect(d1.tracks.map((t) => t.color)).toEqual([OBJECT_COLORS[0], OBJECT_COLORS[1]]);
    expect(d1.tracks.map((t) => t.ring)).toEqual([ringForRole('高频短促'), ringForRole('低沉重击')]);
    expect(d1.steps).toBe(64);
    // 64 步 / 8 秒 → 每步 0.125s（16 分音符）：高频 0.25→2、0.75→6；低沉 0→0、1.0→8
    expect(d1.tracks[0].points.map((p) => p.step)).toEqual([2, 6]);
    expect(d1.tracks[1].points.map((p) => p.step)).toEqual([0, 8]);
    expect(d1.tracks[0].points[0].level).toBeCloseTo(0.62 + (0.4 - 0.5) * 0.14, 3);
    expect(d1.tracks[1].points[0].level).toBe(1); // 0.96 + 0.056 → clamp 1

    const d2 = st.discs[1];
    expect(d2.tracks.map((t) => [t.name, t.sampleId, t.points.map((p) => p.step)])).toEqual([
      ['高频短促 A', 'obj-0', [2, 6]],
      ['中频敲击 C', 'obj-2', [8]],
    ]);
    // 同一对象在所有盘同色
    expect(d2.tracks[0].color).toBe(d1.tracks[0].color);
    expect(d2.tracks[0].ring).toBe(d1.tracks[0].ring);

    expect(b.summary.objects).toBe(3);
    expect(b.summary.tracks).toBe(4);
    expect(b.summary.points).toBe(7); // 盘1：4 点（2+2）＋ 盘2：3 点（2+1）
    expect(b.summary.usedAccents).toBe(0); // accents 数组是空的（对象模式只用 objects[].hits）
    // 采样规格：每个对象一条（从原曲截取的起点 + 长度）
    expect(b.sampleSpecs).toEqual([
      { id: 'obj-0', start: 0.215, duration: 0.3 },
      { id: 'obj-1', start: 0, duration: 0.3 },
      { id: 'obj-2', start: 8.965, duration: 0.3 },
    ]);
  });

  it('没有 objects 字段的旧结果仍按内置音色归类（向后兼容）', () => {
    const b = buildProjectFromAnalysis({
      duration: 8, bpm: 120, downbeats: [0, 2, 4, 6], beats: [],
      accents: [{ time: 0, strength: 0.9, voice: 'kick' }, { time: 0.5, strength: 0.8, voice: 'snare' }],
    });
    const d = b.state!.discs[0];
    expect(d.tracks.map((t) => t.voice)).toEqual(['kick', 'snare']);
    expect(d.tracks.every((t) => t.sampleId === undefined)).toBe(true);
    expect(d.tracks[0].color).toBe(VOICE_COLORS.kick);
    expect(b.summary.objects).toBe(0);
    expect(b.sampleSpecs).toEqual([]);
  });

  it('持久化：采样轨的 sampleId 与对象色保留；普通轨颜色仍被强制成音色色', () => {
    const b = buildProjectFromAnalysis(objectResult());
    const st = b.state!;
    const back = sanitizeProject(JSON.parse(JSON.stringify(st)));
    expect(back).toEqual(st);
    expect(back.discs[0].tracks[0].sampleId).toBe('obj-0');
    expect(back.discs[0].tracks[0].color).toBe(OBJECT_COLORS[0]);
    expect(back.discs[0].tracks[0].voice).toBe('none');

    // 伪造：有人把采样轨的 voice 改成 kick、颜色改成红 → 清洗后 voice 回 none，颜色保留（采样轨不做音色强制）
    const raw = JSON.parse(JSON.stringify(st));
    raw.discs[0].tracks[0].voice = 'kick';
    raw.discs[0].tracks[0].color = '#ff0000';
    raw.discs[0].tracks[1].color = '#ff0000'; // 但非采样轨、采样 id 非法 → 颜色回音色色
    raw.discs[0].tracks[1].sampleId = 'bad id!';
    const clean = sanitizeProject(raw);
    expect(clean.discs[0].tracks[0].voice).toBe('none');
    expect(clean.discs[0].tracks[0].color).toBe('#ff0000');
    expect(clean.discs[0].tracks[1].sampleId).toBeUndefined();
    expect(clean.discs[0].tracks[1].color).toBe(VOICE_COLORS[clean.discs[0].tracks[1].voice]);
  });

  it('持久化：samples（PCM）随工程保存；非法样本被丢弃；普通工程没有 samples 字段', () => {
    const b = buildProjectFromAnalysis(objectResult());
    const st = b.state!;
    expect(st.samples).toBeUndefined();
    const pcm16 = int16ToBase64(floatToInt16(new Float32Array(2000).map((_, i) => Math.sin(i / 8) * 0.5)));
    st.samples = { 'obj-0': { sr: 22050, pcm: pcm16 }, 'bad': { sr: 10, pcm: pcm16 }, 'obj-1': { sr: 22050, pcm: '!!!notbase64!!!' } };
    const back = sanitizeProject(JSON.parse(JSON.stringify(st)));
    expect(Object.keys(back.samples ?? {})).toEqual(['obj-0']);
    expect(back.samples!['obj-0'].sr).toBe(22050);
    expect(back.samples!['obj-0'].pcm).toBe(pcm16);
    expect(sanitizeProject(createDefaultProject()).samples).toBeUndefined();
  });
});

describe('v0.6：原声采样编码（PCM16 base64）', () => {
  it('float → int16 → base64 → int16 → float 往返', () => {
    const f = new Float32Array([0, 0.5, -0.5, 0.25, -1, 1]);
    const i16 = floatToInt16(f);
    expect(i16[1]).toBe(Math.round(0.5 * 32767));
    expect(i16[2]).toBe(-16384);
    expect(i16[4]).toBe(-32768);
    expect(i16[5]).toBe(32767);
    const s = int16ToBase64(i16);
    expect(s).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    const back = base64ToInt16(s);
    expect(Array.from(back)).toEqual(Array.from(i16));
    const f2 = int16ToFloat(back);
    for (let i = 0; i < f.length; i++) expect(f2[i]).toBeCloseTo(f[i], 3);
  });

  it('从 AudioBuffer 截取：22050Hz 单声道、长度按截取时长、峰值归一化到 0.9', () => {
    const sr = 44100, dur = 2.0;
    const data = new Float32Array(Math.round(sr * dur));
    for (let i = 0; i < data.length; i++) data[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.25;
    const fake = { sampleRate: sr, duration: dur, numberOfChannels: 1, length: data.length, getChannelData: () => data } as unknown as AudioBuffer;
    const out = cutSamplesFromBuffer(fake, [{ id: 'obj-0', start: 0.5, duration: 0.2 }]);
    expect(Object.keys(out)).toEqual(['obj-0']);
    expect(out['obj-0'].sr).toBe(22050);
    const i16 = base64ToInt16(out['obj-0'].pcm);
    expect(i16.length).toBe(Math.round(0.2 * 22050));
    const fl = int16ToFloat(i16);
    let peak = 0;
    for (let i = 0; i < fl.length; i++) peak = Math.max(peak, Math.abs(fl[i]));
    expect(peak).toBeCloseTo(0.9, 2);
    // 非法 id 跳过；超出音频尾部的 start 被夹住且至少 0.08s
    expect(Object.keys(cutSamplesFromBuffer(fake, [{ id: 'bad id!', start: 0, duration: 0.2 }]))).toEqual([]);
    const tail = cutSamplesFromBuffer(fake, [{ id: 'obj-9', start: 1.99, duration: 0.2 }]);
    expect(base64ToInt16(tail['obj-9'].pcm).length).toBeGreaterThanOrEqual(Math.round(0.08 * 22050) - 2);
  });
});

describe('v0.6：文件栏数据层（我的工程 / 识别出来的音乐）', () => {
  it('makeWorkspaceFile：识别结果进 analyzed 文件夹，带统计与备注', () => {
    const st = createDefaultProject();
    const wf = makeWorkspaceFile({ folder: 'analyzed', name: 'song · 识别 12-26 16:00', state: st, audioName: 'song.wav', note: '120 BPM · 3 个声音对象', now: 1000 });
    expect(wf.folder).toBe('analyzed');
    expect(wf.source).toBe('analyzed');
    expect(wf.audioName).toBe('song.wav');
    expect(wf.bpm).toBe(120);
    expect(wf.discs).toBe(4);
    expect(wf.tracks).toBeGreaterThan(0);
    expect(wf.createdAt).toBe(1000);
    expect(wf.state).toBe(st);
  });

  it('sanitizeWorkspace：坏条目跳过、重复 id 去重、失效的 activeFileId 置空', () => {
    const st = createDefaultProject();
    const wf = makeWorkspaceFile({ folder: 'analyzed', name: '识别 A', state: st, now: 1000 });
    const ws = sanitizeWorkspace({
      version: 1,
      files: [wf, { id: wf.id, folder: 'manual', name: '重复 id', state: st }, { id: 'bad-folder', folder: 'nope', name: 'x', state: st }, { id: 'bad-state', folder: 'manual', name: 'x', state: { discs: [] } }, 'nope'],
      activeFileId: wf.id,
    });
    expect(ws.files).toHaveLength(1);
    expect(ws.files[0].state).toEqual(st);
    expect(ws.activeFileId).toBe(wf.id);
    expect(sanitizeWorkspace({ files: [], activeFileId: 'missing' }).activeFileId).toBeNull();
    expect(sanitizeWorkspace(null)).toEqual(emptyWorkspace());
    expect(sanitizeWorkspace({ files: 'x' }).files).toEqual([]);
  });
});
