import { describe, expect, it } from 'vitest';
import { buildProjectFromAnalysis, VOICE_RING, type AnalyzerResult } from '../src/core/analyze';
import { sanitizeProject } from '../src/core/persist';
import { DISC_NEUTRAL, VOICE_COLORS } from '../src/core/types';

function makeResult(partial: Partial<AnalyzerResult>): AnalyzerResult {
  return {
    duration: 16, bpm: 120, bpm_raw: 120,
    beats: Array.from({ length: 32 }, (_, i) => i * 0.5),
    downbeats: [0, 2, 4, 6, 8, 10, 12, 14],
    accents: [],
    confidence: { beat: 0.9, downbeat: 0.8, beat_inlier: 1 },
    warnings: [],
    ...partial,
  };
}

describe('识别结果 → 工程：按小节分盘、按音色布点', () => {
  it('120 BPM、4 小节一盘：盘数/拍数/步数正确，BPM 用识别值，盘统一中性色', () => {
    const b = buildProjectFromAnalysis(makeResult({ accents: [] }));
    expect(b.state).not.toBeNull();
    const st = b.state!;
    expect(st.bpm).toBe(120);
    expect(st.discs).toHaveLength(2);
    expect(st.discs.map((d) => d.beats)).toEqual([16, 16]);
    // 步数自适应：每步 ≈ 1/4 拍（16 分音符）→ 16 拍 → 64 步
    expect(st.discs.map((d) => d.steps)).toEqual([64, 64]);
    expect(b.summary.steps).toBe(64);
    expect(st.discs.every((d) => d.color === DISC_NEUTRAL && d.volume === 0.85)).toBe(true);
    expect(st.discs[0].name).toContain('0:00–0:08');
    expect(st.discs[1].name).toContain('0:08–0:16');
    expect(b.summary.discs).toBe(2);
    expect(b.summary.hasLead).toBe(false);
    expect(b.summary.barsTotal).toBe(8);
    expect(b.summary.barsPerDisc).toBe(4);
    expect(st.activeDiscId).toBe(st.discs[0].id);
    expect(st.selectedTrackId).toBe(st.discs[0].tracks[0].id);
  });

  it('重音按音色归轨：kick/snare/hat 各成一条轨，顶点 step = 盘内相对时间 × 步数，颜色/环/力度按音色', () => {
    const b = buildProjectFromAnalysis(makeResult({
      accents: [
        { time: 0, strength: 0.9, voice: 'kick' },
        { time: 0.5, strength: 0.8, voice: 'snare' },
        { time: 1.0, strength: 0.7, voice: 'kick' },
        { time: 0.25, strength: 0.3, voice: 'hat' },
        { time: 3.75, strength: 1, voice: 'hat' },
        { time: 7.99, strength: 0.5, voice: 'hat' },
        { time: 8.0, strength: 0.9, voice: 'kick' },
        { time: 15.0, strength: 0.6, voice: 'snare' },
      ],
    }));
    const st = b.state!;
    const d1 = st.discs[0];
    expect(d1.tracks.map((t) => t.voice)).toEqual(['kick', 'snare', 'hat']);
    expect(d1.tracks.map((t) => t.name)).toEqual(['底鼓 kick', '军鼓 snare', '闭镲 hat']);
    expect(d1.tracks.map((t) => t.color)).toEqual([VOICE_COLORS.kick, VOICE_COLORS.snare, VOICE_COLORS.hat]);
    expect(d1.tracks.map((t) => t.ring)).toEqual([VOICE_RING.kick, VOICE_RING.snare, VOICE_RING.hat]);
    expect(d1.tracks.every((t) => t.closed && t.visible)).toBe(true);
    const kick = d1.tracks[0];
    // 64 步 / 8 秒 → 每步 0.125s：kick@0→0、kick@1.0→8；snare@0.5→4；hat@0.25→2、@3.75→30、@7.99→63（盘尾收到最后一步）
    expect(kick.points.map((p) => p.step)).toEqual([0, 8]);
    expect(kick.points[0].level).toBe(1); // 0.96 + (0.9-0.5)*0.14 → clamp 1
    expect(kick.points[1].level).toBeCloseTo(0.988, 3);
    const snare = d1.tracks[1];
    expect(snare.points.map((p) => p.step)).toEqual([4]);
    expect(snare.points[0].level).toBeCloseTo(0.882, 3);
    const hat = d1.tracks[2];
    expect(hat.points.map((p) => p.step)).toEqual([2, 30, 63]);
    expect(hat.points[0].level).toBeCloseTo(0.592, 3);
    expect(hat.points[1].level).toBeCloseTo(0.69, 3);
    const d2 = st.discs[1];
    expect(d2.tracks.map((t) => [t.voice, t.points.map((p) => p.step)])).toEqual([['kick', [0]], ['snare', [56]]]);
    expect(b.summary.tracks).toBe(5);
    expect(b.summary.points).toBe(8);
    expect(b.summary.usedAccents).toBe(8);
    expect(b.summary.ignoredAccents).toBe(0);
  });

  it('同一轨落在同一步的重音合并成一个顶点（取力度更大的）', () => {
    const b = buildProjectFromAnalysis(makeResult({
      accents: [
        { time: 0.0, strength: 0.3, voice: 'kick' },
        { time: 0.03, strength: 0.95, voice: 'kick' }, // 64 步 / 8s → 每步 0.125s：0s 与 0.03s 都 → step 0
      ],
    }));
    const kick = b.state!.discs[0].tracks[0];
    expect(kick.points).toHaveLength(1);
    expect(kick.points[0].step).toBe(0);
    expect(kick.points[0].level).toBe(1); // 0.96 + 0.063 = 1.023 → 夹到 1
    expect(b.summary.points).toBe(1);
    expect(b.summary.usedAccents).toBe(2);
  });

  it('没有重音的段保留空盘 + 一条空轨（时间轴才对得上）', () => {
    const b = buildProjectFromAnalysis(makeResult({ accents: [{ time: 9.0, strength: 0.8, voice: 'kick' }] }));
    const st = b.state!;
    expect(st.discs).toHaveLength(2);
    expect(st.discs[0].tracks).toHaveLength(1);
    expect(st.discs[0].tracks[0].points).toHaveLength(0);
    expect(st.discs[0].tracks[0].name).toContain('空轨');
    expect(st.discs[1].tracks[0].points.map((p) => p.step)).toEqual([8]);
  });

  it('第一个小节线之前有前奏：生成前奏盘（不放点），时间轴 0 秒对齐音频 0 秒，当前盘落在第一个内容盘', () => {
    const b = buildProjectFromAnalysis(makeResult({
      duration: 10.3,
      downbeats: [0.5, 2.5, 4.5, 6.5, 8.5],
      accents: [
        { time: 0.2, strength: 0.9, voice: 'kick' }, // 前奏里的 → 忽略
        { time: 4.5, strength: 0.9, voice: 'kick' }, // 组 2 的起点 → step 0
        { time: 8.6, strength: 0.5, voice: 'hat' }, // 尾组（[8.5,10.3)）
      ],
    }), { barsPerDisc: 2 });
    const st = b.state!;
    expect(st.discs).toHaveLength(4);
    const lead = st.discs[0];
    expect(lead.name).toContain('前奏');
    expect(lead.beats).toBe(1); // 0.5s @120 BPM
    expect(lead.tracks).toHaveLength(1);
    expect(lead.tracks[0].points).toHaveLength(0);
    expect(st.discs.slice(1).map((d) => d.beats)).toEqual([8, 8, 3.6]);
    expect(st.activeDiscId).toBe(st.discs[1].id);
    expect(st.discs[1].tracks[0].points).toHaveLength(0); // 组1 [0.5,4.5) 没有重音 → 空盘
    expect(st.discs[2].tracks.map((t) => [t.voice, t.points.map((p) => p.step)])).toEqual([['kick', [0]]]);
    // 尾组 3.6 拍 → 步数 round(3.6×4)=14 → 夹到下限 16；hat@8.6 距组起点 0.1s / 1.8s → step 1
    expect(st.discs[3].steps).toBe(16);
    expect(st.discs[3].tracks.map((t) => [t.voice, t.points.map((p) => p.step)])).toEqual([['hat', [1]]]);
    expect(b.summary.hasLead).toBe(true);
    expect(b.summary.ignoredAccents).toBe(1);
    expect(b.summary.usedAccents).toBe(2);
    // 时间轴总长 = 前奏 0.5 + 8s + 8s + 3.6 拍*0.5s=1.8 → 10.3s = 音频时长
    const total = st.discs.reduce((a, d) => a + d.beats * 60 / st.bpm, 0);
    expect(total).toBeCloseTo(10.3, 6);
  });

  it('小节不等长（识别不稳/变速）：每盘拍数按该段真实秒数换算，重音按真实时间归盘', () => {
    const b = buildProjectFromAnalysis(makeResult({
      bpm: 100, duration: 12,
      beats: [],
      downbeats: [0.5, 3.0, 4.0, 5.5, 8.0, 10.0],
      accents: [
        { time: 0.5, strength: 0.9, voice: 'kick' }, // 组 1 step 0
        { time: 4.0, strength: 0.9, voice: 'kick' }, // 组 2 的第一刻 → 组 2 step 0（不是组 1 的末尾）
        { time: 11.0, strength: 0.8, voice: 'snare' }, // 尾组
      ],
    }), { barsPerDisc: 2 });
    const st = b.state!;
    // 前奏 [0,0.5) + 组1 [0.5,4.0) + 组2 [4.0,8.0) + 尾组 [8.0,12)
    expect(st.discs.map((d) => d.beats)).toEqual([0.83, 5.83, 6.67, 6.67]);
    expect(st.discs[1].tracks[0].points.map((p) => p.step)).toEqual([0]);
    expect(st.discs[2].tracks[0].points.map((p) => p.step)).toEqual([0]);
    // 步数 = round(拍数×4)，夹在 16..128：前导 0.83 拍→16、5.83→23、6.67→27、尾组 27
    expect(st.discs.map((d) => d.steps)).toEqual([16, 23, 27, 27]);
    // snare@11.0 → (11-8)/4 × 27 = 20.25 → 20
    const tail = st.discs[3].tracks.find((t) => t.voice === 'snare')!;
    expect(tail.points.map((p) => p.step)).toEqual([20]);
  });

  it('识别不出节拍 / 小节太少 → 不生成工程，给出原因（工程保持原样由调用方负责）', () => {
    const a = buildProjectFromAnalysis(makeResult({ bpm: null, accents: [] }));
    expect(a.state).toBeNull();
    expect(a.reason).toContain('BPM');
    const b = buildProjectFromAnalysis(makeResult({ downbeats: [], beats: [0.5, 1.0], accents: [] }));
    expect(b.state).toBeNull();
    expect(b.reason).toContain('小节');
    expect(buildProjectFromAnalysis(null).state).toBeNull();
  });

  it('maxDiscs 截断：只保留前面的盘并写入提醒', () => {
    const b = buildProjectFromAnalysis(makeResult({}), { maxDiscs: 1 });
    expect(b.state!.discs).toHaveLength(1);
    expect(b.summary.truncated).toBe(1);
    expect(b.warnings.some((w) => w.includes('只生成了前 1 个盘'))).toBe(true);
  });

  it('识别出的警告（置信度低、不稳定）原样带进生成结果的 warnings 与摘要', () => {
    const b = buildProjectFromAnalysis(makeResult({ bpm: 93.74, bpm_raw: 93.74, warnings: ['节拍间隔不太稳定（可能是变速、切歌或自由节奏）'] }));
    expect(b.state!.bpm).toBe(93.7); // 0.1 精度
    expect(b.warnings).toContain('节拍间隔不太稳定（可能是变速、切歌或自由节奏）');
  });

  it('生成的工程能通过持久化清洗并把所有字段原样保留（round-trip）', () => {
    const b = buildProjectFromAnalysis(makeResult({
      accents: [
        { time: 0, strength: 0.9, voice: 'kick' },
        { time: 0.5, strength: 0.8, voice: 'snare' },
        { time: 0.25, strength: 0.3, voice: 'hat' },
        { time: 9.0, strength: 0.7, voice: 'openhat' },
      ],
    }));
    const st = b.state!;
    const back = sanitizeProject(JSON.parse(JSON.stringify(st)));
    expect(back).toEqual(st);
  });

  it('未知音色当作 snare；none 被忽略', () => {
    const b = buildProjectFromAnalysis(makeResult({
      accents: [
        { time: 0, strength: 0.8, voice: 'weird' },
        { time: 1, strength: 0.8, voice: 'none' },
      ],
    }));
    const d = b.state!.discs[0];
    expect(d.tracks.map((t) => t.voice)).toEqual(['snare']);
    expect(b.summary.ignoredAccents).toBe(1);
    expect(b.summary.usedAccents).toBe(1);
  });
});
