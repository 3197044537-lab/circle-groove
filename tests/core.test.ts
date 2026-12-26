import { describe, expect, it } from 'vitest';
import {
  angleForStep, angleOf, buildTimeline, clamp01, discHeights, freshPrevPhase, levelFromWorldRadius,
  limits, loopSeconds, normalizePoints, phaseAt, playheadAt, pointRadialFactor, pointWorldRadius,
  polarToXZ, remapPointsForSteps, snapStep, stepAt, stepSeconds, stepsCrossed, wrapStep, TAU,
} from '../src/core/music';
import { emptyLibrary, sanitizeLibrary } from '../src/core/library';
import { Store, createDefaultProject } from '../src/core/store';
import { TEMPLATES, createDiscFromTemplate, getTemplate } from '../src/core/templates';
import { SHAPES, getShape, shapeFromPoints, shapePoints, shapeVertexCount } from '../src/core/shapes';
import { parseProject, sanitizeProject, serializeProject } from '../src/core/persist';
import type { Disc, Voice } from '../src/core/types';
import { DISC_NEUTRAL, VOICE_COLORS } from '../src/core/types';

function freshStore() {
  return new Store(createDefaultProject());
}

describe('时间 → 步进 / 角度', () => {
  it('一圈时长 = beats * 60 / bpm；不同盘可不同时长', () => {
    expect(loopSeconds({ beats: 4 }, 120)).toBe(2);
    expect(loopSeconds({ beats: 2 }, 120)).toBe(1);
    expect(loopSeconds({ beats: 8 }, 90)).toBeCloseTo((8 * 60) / 90, 9);
    expect(stepSeconds({ beats: 4, steps: 16 }, 120)).toBe(0.125);
    expect(stepSeconds({ beats: 4, steps: 32 }, 120)).toBe(0.0625);
  });

  it('相位循环且对负数安全', () => {
    expect(phaseAt(0, 2)).toBe(0);
    expect(phaseAt(0.5, 2)).toBe(0.25);
    expect(phaseAt(2.5, 2)).toBe(0.25);
    expect(phaseAt(-0.5, 2)).toBe(0.75);
  });

  it('stepAt 在整圈边界回绕；最后一步不会越界', () => {
    expect(stepAt(0, 16)).toBe(0);
    expect(stepAt(0.9999, 16)).toBe(15);
    expect(stepAt(phaseAt(1.999, 2), 16)).toBe(15);
    expect(stepAt(phaseAt(2.0, 2), 16)).toBe(0);
    expect(stepAt(phaseAt(2.01, 2), 16)).toBe(0);
  });

  it('0 步在顶部（-Z），顺时针：step 4/16 在右侧（+X）', () => {
    expect(angleForStep(0, 16)).toBe(0);
    expect(angleForStep(4, 16)).toBeCloseTo(Math.PI / 2, 9);
    const p0 = polarToXZ(angleForStep(0, 16), 2);
    expect(p0.x).toBeCloseTo(0, 9);
    expect(p0.z).toBeCloseTo(-2, 9);
    const p4 = polarToXZ(angleForStep(4, 16), 2);
    expect(p4.x).toBeCloseTo(2, 9);
    expect(p4.z).toBeCloseTo(0, 9);
  });

  it('角度 ↔ 平面坐标互逆（全 16 步）', () => {
    for (let s = 0; s < 16; s++) {
      const a = angleForStep(s, 16);
      const { x, z } = polarToXZ(a, 1.7);
      expect(angleOf(x, z)).toBeCloseTo(a, 9);
    }
  });

  it('顶点半径与力度互逆', () => {
    for (const level of [0, 0.1, 0.42, 0.5, 0.8, 1]) {
      const rho = pointWorldRadius({ radius: 1.2 }, level);
      expect(levelFromWorldRadius({ radius: 1.2 }, rho)).toBeCloseTo(level, 9);
    }
    expect(pointRadialFactor(0)).toBe(0.4);
    expect(pointRadialFactor(1)).toBe(1);
    expect(pointRadialFactor(2)).toBe(1);
  });
});

describe('吸附 / 重映射', () => {
  it('snapStep 取整并环绕', () => {
    expect(snapStep(3.4, 16)).toBe(3);
    expect(snapStep(15.7, 16)).toBe(0);
    expect(snapStep(-1, 16)).toBe(15);
    expect(snapStep(-0.4, 16)).toBe(0);
  });

  it('wrapStep 落在 [0, steps)', () => {
    expect(wrapStep(-0.2, 16)).toBeCloseTo(15.8, 9);
    expect(wrapStep(16, 16)).toBe(0);
    expect(wrapStep(16.25, 16)).toBeCloseTo(0.25, 9);
    expect(wrapStep(7.5, 16)).toBe(7.5);
  });

  it('改步数按相位比例重映射并去重', () => {
    const pts = [{ step: 0, level: 1 }, { step: 4, level: 1 }, { step: 8, level: 1 }, { step: 12, level: 1 }];
    expect(remapPointsForSteps(pts, 16, 8).map((p) => p.step)).toEqual([0, 2, 4, 6]);
    expect(remapPointsForSteps(pts, 16, 32).map((p) => p.step)).toEqual([0, 8, 16, 24]);
    const dup = [{ step: 0, level: 1 }, { step: 1, level: 0.5 }, { step: 8, level: 1 }, { step: 9, level: 0.5 }];
    // 1/16 相位 → 0.5 步（round 到 1）；9/16 → 4.5 步（round 到 5）
    expect(remapPointsForSteps(dup, 16, 8).map((p) => p.step)).toEqual([0, 1, 4, 5]);
  });

  it('normalizePoints 按 step 排序并合并同步', () => {
    const out = normalizePoints([{ step: 8, level: 0.5 }, { step: 2, level: 0.9 }, { step: 8, level: 0.7 }], 16);
    expect(out).toEqual([{ step: 2, level: 0.9 }, { step: 8, level: 0.7 }]);
  });

  it('limits 夹紧输入', () => {
    expect(limits.steps(1)).toBe(4);
    expect(limits.steps(999)).toBe(128);
    expect(limits.beats(0)).toBe(0.25);
    expect(limits.beats(100)).toBe(32);
    expect(limits.bpm(0)).toBe(40);
    expect(limits.bpm(999)).toBe(240);
    expect(limits.radius(9)).toBe(1.55);
    expect(limits.level(2)).toBe(1);
    expect(clamp01(-1)).toBe(0);
  });
});

describe('圆柱层高', () => {
  it('index 0 在最上，整体中心对称', () => {
    const ys = discHeights(4, 1.3);
    expect(ys).toEqual([1.95, 0.65, -0.65, -1.95]);
    expect(ys[0] + ys[3]).toBeCloseTo(0, 9);
    expect(discHeights(1, 2)).toEqual([0]);
  });
});

describe('风格模板', () => {
  it('有 10 套模板，每套 3 条轨，步进合法', () => {
    expect(TEMPLATES).toHaveLength(10);
    for (const tpl of TEMPLATES) {
      expect(tpl.tracks.length).toBeGreaterThanOrEqual(3);
      for (const tr of tpl.tracks) {
        for (const s of tr.steps) {
          expect(Number.isInteger(s)).toBe(true);
          expect(s).toBeGreaterThanOrEqual(0);
          expect(s).toBeLessThan(16);
        }
        expect(new Set(tr.steps).size).toBe(tr.steps.length);
      }
    }
  });

  it('模板建盘：16 步盘顶点数 = 模板步数', () => {
    for (const tpl of TEMPLATES) {
      const d = createDiscFromTemplate(tpl, 'x');
      expect(d.steps).toBe(16);
      expect(d.beats).toBe(4);
      expect(d.radius).toBe(1);
      tpl.tracks.forEach((tr, i) => {
        expect(d.tracks[i].points.map((p) => p.step)).toEqual([...tr.steps].sort((a, b) => a - b));
        expect(d.tracks[i].voice).toBe(tr.voice);
      });
    }
  });

  it('模板套到 8 步 / 32 步盘上按比例映射', () => {
    const house = getTemplate('house')!;
    const d8 = createDiscFromTemplate(house, 'a', { steps: 8 });
    expect(d8.tracks[0].points.map((p) => p.step)).toEqual([0, 2, 4, 6]);
    const d32 = createDiscFromTemplate(house, 'b', { steps: 32 });
    expect(d32.tracks[0].points.map((p) => p.step)).toEqual([0, 8, 16, 24]);
  });
});

describe('Store：编辑、撤销重做', () => {
  it('默认工程：4 个圆盘、不同大小与时长，选中第一盘第一条轨', () => {
    const s = freshStore();
    expect(s.state.discs).toHaveLength(4);
    expect(s.activeDisc?.name).toBe('HOUSE');
    expect(s.state.selectedTrackId).toBe(s.state.discs[0].tracks[0].id);
    const radii = new Set(s.state.discs.map((d) => d.radius));
    expect(radii.size).toBeGreaterThan(1);
    expect(new Set(s.state.discs.map((d) => d.beats)).size).toBeGreaterThan(1);
  });

  it('切盘不改历史；切盘后选中第一轨', () => {
    const s = freshStore();
    const trap = s.state.discs.find((d) => d.name === 'TRAP')!;
    s.setActiveDisc(trap.id);
    expect(s.state.activeDiscId).toBe(trap.id);
    expect(s.state.selectedTrackId).toBe(trap.tracks[0].id);
    expect(s.canUndo).toBe(false);
  });

  it('添加/复制/移动/删除圆盘；至少保留一个', () => {
    const s = freshStore();
    const id = s.addDisc('trap');
    expect(s.state.discs).toHaveLength(5);
    expect(s.state.activeDiscId).toBe(id);
    const dup = s.duplicateDisc(id)!;
    expect(s.state.discs).toHaveLength(6);
    s.moveDisc(dup, -1);
    expect(s.discIndex(dup)).toBe(s.discIndex(id) - 1);
    s.removeDisc(dup);
    expect(s.state.discs).toHaveLength(5);
    s.removeDisc(id);
    expect(s.state.discs).toHaveLength(4);
    while (s.state.discs.length > 1) s.removeDisc(s.state.discs[0].id);
    s.removeDisc(s.state.discs[0].id);
    expect(s.state.discs).toHaveLength(1);
  });

  it('改步数会重映射顶点；改拍数/大小/本盘音量只改该盘', () => {
    const s = freshStore();
    const house = s.activeDisc!;
    expect(house.tracks[0].points.map((p) => p.step)).toEqual([0, 4, 8, 12]);
    s.setDiscSteps(house.id, 8);
    expect(s.activeDisc!.tracks[0].points.map((p) => p.step)).toEqual([0, 2, 4, 6]);
    s.setDiscSteps(house.id, 16);
    expect(s.activeDisc!.tracks[0].points.map((p) => p.step)).toEqual([0, 4, 8, 12]);
    s.setDiscBeats(house.id, 8);
    expect(s.activeDisc!.beats).toBe(8);
    expect(loopSeconds(s.activeDisc!, s.state.bpm)).toBe(4);
    s.setDiscRadius(house.id, 1.5);
    expect(s.activeDisc!.radius).toBe(1.5);
    s.setDiscVolume(house.id, 0.4);
    expect(s.activeDisc!.volume).toBe(0.4);
    expect(s.state.discs[1].volume).toBe(0.85); // 其它盘音量不受影响
    expect(s.activeDisc!.color).toBe(DISC_NEUTRAL); // 盘不再调色
    expect(s.state.discs[1].name).toBe('REGGAETON');
  });

  it('套用模板到当前盘：替换轨道（颜色=音色色、带功能环），保留盘名/步数/时长/大小/音量', () => {
    const s = freshStore();
    const house = s.activeDisc!;
    s.setDiscVolume(house.id, 0.5);
    s.applyTemplate(house.id, 'trap');
    const d = s.activeDisc!;
    expect(d.name).toBe('HOUSE');
    expect(d.color).toBe(DISC_NEUTRAL);
    expect(d.volume).toBe(0.5);
    expect(d.tracks.map((t) => t.voice)).toEqual(['kick', 'clap', 'hat']);
    expect(d.tracks.map((t) => t.color)).toEqual(['kick', 'clap', 'hat'].map((v) => VOICE_COLORS[v as keyof typeof VOICE_COLORS]));
    expect(d.tracks.every((t) => typeof t.ring === 'number' && t.ring > 0)).toBe(true);
    expect(d.tracks[0].points.map((p) => p.step)).toEqual([0, 6, 8, 11, 14]);
    expect(d.steps).toBe(16);
    expect(s.state.selectedTrackId).toBe(d.tracks[0].id);
  });

  it('增删轨道；至少留一条', () => {
    const s = freshStore();
    const d = s.activeDisc!;
    const n0 = d.tracks.length;
    const tid = s.addTrack(d.id);
    expect(d.tracks).toHaveLength(n0 + 1);
    expect(s.state.selectedTrackId).toBe(tid);
    s.addTrack(d.id);
    for (let i = 0; i < 10; i++) s.removeTrack(d.id, s.activeDisc!.tracks[s.activeDisc!.tracks.length - 1].id);
    expect(s.activeDisc!.tracks).toHaveLength(1);
  });

  it('加点：同步覆盖、否则插入并排序', () => {
    const s = freshStore();
    const d = s.activeDisc!;
    const t = d.tracks[0];
    const n0 = t.points.length;
    s.addPoint(d.id, t.id, 4, 0.33);
    expect(t.points).toHaveLength(n0);
    expect(t.points.find((p) => p.step === 4)!.level).toBe(0.33);
    const idx = s.addPoint(d.id, t.id, 2, 0.6);
    expect(t.points).toHaveLength(n0 + 1);
    expect(t.points[idx].step).toBe(2);
    expect(t.points.map((p) => p.step)).toEqual([0, 2, 4, 8, 12]);
  });

  it('拖点：吸附后撞位交换、自由小数、环绕', () => {
    const s = freshStore();
    const d = s.activeDisc!;
    const t = d.tracks[0];
    // 把 step 4 的顶点拖到 step 0（调用方已吸附），与 step 0 的顶点交换
    const i4 = t.points.findIndex((p) => p.step === 4);
    const l0 = t.points.find((p) => p.step === 0)!.level;
    const newIdx = s.movePoint(d.id, t.id, i4, 0, 0.5);
    expect(t.points.map((p) => p.step)).toEqual([0, 4, 8, 12]);
    expect(t.points[0].level).toBe(0.5);
    expect(t.points[1].level).toBe(l0);
    expect(newIdx).toBe(0);

    // 自由小数（不吸附）直接落位
    const i8 = t.points.findIndex((p) => p.step === 8);
    const ni = s.movePoint(d.id, t.id, i8, 8.37, 0.7);
    expect(t.points[ni].step).toBeCloseTo(8.37, 9);
    expect(t.points[ni].level).toBe(0.7);

    // 环绕：调用方把 16.2 吸到 16 → 0
    const ni2 = s.movePoint(d.id, t.id, ni, snapStep(16.2, 16), 0.4);
    expect(t.points[ni2].step).toBe(0);
    expect(t.points[ni2].level).toBe(0.4);
    // 原先 step 0 的顶点被交换到了 8.37 的位置
    expect(t.points.map((p) => p.step).filter((x) => Math.abs(x - 8.37) < 1e-9)).toHaveLength(1);
  });

  it('旋转 / 镜像 / 均匀 / 清空', () => {
    const s = freshStore();
    const d = s.activeDisc!;
    const t = d.tracks[0];
    s.rotateTrack(d.id, t.id, 1);
    expect(t.points.map((p) => p.step)).toEqual([1, 5, 9, 13]);
    s.rotateTrack(d.id, t.id, -2);
    expect(t.points.map((p) => p.step)).toEqual([3, 7, 11, 15]);
    s.mirrorTrack(d.id, t.id);
    expect(t.points.map((p) => p.step)).toEqual([1, 5, 9, 13]);
    s.evenTrack(d.id, t.id);
    expect(t.points.map((p) => p.step)).toEqual([0, 4, 8, 12]);
    s.clearTrack(d.id, t.id);
    expect(t.points).toHaveLength(0);
  });

  it('撤销/重做：普通修改一步一撤', () => {
    const s = freshStore();
    s.setBpm(140);
    expect(s.state.bpm).toBe(140);
    expect(s.undo()).toBe(true);
    expect(s.state.bpm).toBe(120);
    expect(s.redo()).toBe(true);
    expect(s.state.bpm).toBe(140);
    expect(s.undo()).toBe(true);
    expect(s.undo()).toBe(false);
    expect(s.state.bpm).toBe(120);
  });

  it('拖拽手势：开头 snapshot + 中间 snapshot:false，撤销一步回到手势前', () => {
    const s = freshStore();
    const d = s.activeDisc!;
    const t = d.tracks[0];
    const before = structuredClone(t.points);
    const depth = s.undoDepth;
    s.snapshot();
    let cur = t.points.findIndex((p) => p.step === 4);
    for (const st of [5, 6, 7]) {
      cur = s.movePoint(d.id, t.id, cur, st, 0.9, { snapshot: false });
    }
    expect(t.points.map((p) => p.step)).toEqual([0, 7, 8, 12]);
    expect(s.undoDepth).toBe(depth + 1);
    s.undo();
    expect(s.state.discs[0].tracks[0].points).toEqual(before);
    expect(s.state.discs[0].tracks[0].points.map((p) => p.step)).toEqual([0, 4, 8, 12]);
  });

  it('replace（导入工程）可撤销', () => {
    const s = freshStore();
    const other = createDefaultProject();
    other.bpm = 175;
    other.discs = other.discs.slice(0, 2);
    other.activeDiscId = other.discs[0].id;
    other.selectedTrackId = other.discs[0].tracks[0].id;
    s.replace(other);
    expect(s.state.bpm).toBe(175);
    expect(s.state.discs).toHaveLength(2);
    s.undo();
    expect(s.state.bpm).toBe(120);
    expect(s.state.discs).toHaveLength(4);
  });
});

describe('持久化', () => {
  it('serialize → parse 往返一致', () => {
    const s = freshStore();
    const txt = serializeProject(s.state);
    const back = parseProject(txt);
    expect(back).toEqual(s.state);
  });

  it('sanitize 夹紧越界值、补缺省字段、清非法顶点', () => {
    const dirty = {
      bpm: 9999,
      discs: [{
        id: 'a', name: 'A', steps: 16, beats: 0, radius: 99, color: '#fff',
        tracks: [{ name: '', voice: 'weird', points: [{ step: 20, level: 5 }, { step: 'x' }, null] }],
      }],
      activeDiscId: 'nope', selectedTrackId: 'nope', masterVolume: 5,
    };
    const p = sanitizeProject(dirty);
    expect(p.bpm).toBe(240);
    expect(p.masterVolume).toBe(1);
    expect(p.spacing).toBe(1.3);
    expect(p.discs[0].beats).toBe(0.25);
    expect(p.discs[0].radius).toBe(1.55);
    expect(p.discs[0].tracks[0].voice).toBe('kick');
    expect(p.discs[0].tracks[0].closed).toBe(true);
    expect(p.discs[0].tracks[0].points).toHaveLength(1);
    expect(p.discs[0].tracks[0].points[0].step).toBe(4); // 20 mod 16
    expect(p.activeDiscId).toBe('a');
    expect(p.selectedTrackId).toBe(p.discs[0].tracks[0].id);
  });

  it('非法输入抛错', () => {
    expect(() => parseProject('not json')).toThrow();
    expect(() => parseProject('{}')).toThrow();
    expect(() => parseProject('{"discs":[]}')).toThrow();
  });

  it('followPlayhead：往返保留；旧工程没有该字段时默认 true', () => {
    const s = freshStore();
    s.setFollowPlayhead(false);
    const back = parseProject(serializeProject(s.state));
    expect(back.followPlayhead).toBe(false);
    const noField = { ...s.state } as Record<string, unknown>;
    delete noField.followPlayhead;
    expect(sanitizeProject(noField).followPlayhead).toBe(true);
    const old = sanitizeProject({ bpm: 120, autoTour: true, discs: [{ id: 'x', steps: 16, beats: 4, tracks: [] }] });
    expect(old.followPlayhead).toBe(true);
    expect(old.version).toBe(3);
    // 旧工程没有 volume / ring → 补默认值；颜色被强制为音色色
    expect(old.discs[0].volume).toBe(0.85);
    expect(old.discs[0].tracks[0].ring).toBe(0.85);
    expect(old.discs[0].tracks[0].color).toBe(VOICE_COLORS.kick);
    expect(old.discs[0].color).toBe(DISC_NEUTRAL);
  });
});

describe('时间轴：圆盘 = 一段时间，按顺序播放', () => {
  const discs = [{ id: 'a', beats: 4 }, { id: 'b', beats: 4 }, { id: 'c', beats: 4 }, { id: 'd', beats: 2 }];

  it('按顺序拼时间段：时长 = beats*60/bpm', () => {
    const tl = buildTimeline(discs, 120);
    expect(tl.slots.map((s) => s.discId)).toEqual(['a', 'b', 'c', 'd']);
    expect(tl.slots.map((s) => s.duration)).toEqual([2, 2, 2, 1]);
    expect(tl.slots.map((s) => s.start)).toEqual([0, 2, 4, 6]);
    expect(tl.total).toBe(7);
  });

  it('BPM 改变整体时长；单盘改时长会推动后面各段起点', () => {
    expect(buildTimeline(discs, 240).slots.map((s) => s.duration)).toEqual([1, 1, 1, 0.5]);
    const tl = buildTimeline([{ id: 'a', beats: 8 }, { id: 'b', beats: 4 }], 120);
    expect(tl.slots[0].duration).toBe(4);
    expect(tl.slots[1].start).toBe(4);
  });

  it('playheadAt：一段播完才进下一段；到末尾回到第一段循环', () => {
    const tl = buildTimeline(discs, 120);
    expect(playheadAt(0, tl)).toMatchObject({ index: 0, discId: 'a', phase: 0 });
    expect(playheadAt(1, tl)).toMatchObject({ index: 0, discId: 'a', phase: 0.5 });
    expect(playheadAt(1.999, tl)).toMatchObject({ index: 0 });
    expect(playheadAt(2, tl)).toMatchObject({ index: 1, discId: 'b', phase: 0 });
    expect(playheadAt(3.5, tl)).toMatchObject({ index: 1, discId: 'b', phase: 0.75 });
    expect(playheadAt(4, tl)).toMatchObject({ index: 2, discId: 'c', phase: 0 });
    expect(playheadAt(6.5, tl)).toMatchObject({ index: 3, discId: 'd', phase: 0.5 });
    expect(playheadAt(7, tl)).toMatchObject({ index: 0, discId: 'a', phase: 0 });
    expect(playheadAt(8, tl)).toMatchObject({ index: 0, discId: 'a', phase: 0.5 });
    expect(playheadAt(-1, tl)).toMatchObject({ index: 3, discId: 'd', phase: 0 });
  });

  it('同一时刻只有一个播放头（不会两盘同时亮）', () => {
    const tl = buildTimeline(discs, 120);
    for (const t of [0.1, 1.9, 2.05, 4.01, 6.9, 6.999, 7.01]) {
      const cyc = ((t % tl.total) + tl.total) % tl.total;
      const containing = tl.slots.filter((s) => cyc >= s.start && cyc < s.end);
      expect(containing).toHaveLength(1);
      expect(playheadAt(t, tl).discId).toBe(containing[0].discId);
    }
  });

  it('默认工程：4 段共 7 秒，默认跟随播放头（开关不进撤销栈）', () => {
    const s = freshStore();
    const tl = buildTimeline(s.state.discs, s.state.bpm);
    expect(tl.total).toBe(7);
    expect(tl.slots.map((x) => x.discId)).toEqual(['d-house', 'd-reggaeton', 'd-trap', 'd-amen']);
    expect(s.state.followPlayhead).toBe(true);
    s.setFollowPlayhead(false);
    expect(s.state.followPlayhead).toBe(false);
    expect(s.canUndo).toBe(false);
  });

  it('改某盘时长/步数会影响时间轴', () => {
    const s = freshStore();
    s.setDiscBeats('d-house', 8);
    const tl = buildTimeline(s.state.discs, s.state.bpm);
    expect(tl.slots[0].duration).toBe(4);
    expect(tl.slots[1].start).toBe(4);
    expect(tl.total).toBe(9);
  });
});

describe('形状库：拖进圆盘成为一条多边形音轨', () => {
  it('10 个形状，每个都能生成合法顶点', () => {
    expect(SHAPES).toHaveLength(10);
    for (const sh of SHAPES) {
      const pts = shapePoints(sh, 16, 0);
      const n = shapeVertexCount(sh, 16);
      expect(pts).toHaveLength(n);
      for (const p of pts) {
        expect(p.step).toBeGreaterThanOrEqual(0);
        expect(p.step).toBeLessThan(16);
        expect(p.level).toBeGreaterThan(0);
        expect(p.level).toBeLessThanOrEqual(1);
      }
    }
  });

  it('三角形/五边形在 16 步网格上是正多边形（小数步也均匀）', () => {
    expect(shapePoints(getShape('triangle')!, 16, 0).map((p) => p.step)).toEqual([0, 5.333, 10.667]);
    expect(shapePoints(getShape('pentagon')!, 16, 0).map((p) => p.step)).toEqual([0, 3.2, 6.4, 9.6, 12.8]);
    expect(shapePoints(getShape('diamond')!, 16, 0).map((p) => p.step)).toEqual([0, 4, 8, 12]);
  });

  it('落点方向决定起点：offset 平移全部顶点并环绕', () => {
    expect(shapePoints(getShape('triangle')!, 16, 4).map((p) => p.step)).toEqual([4, 9.333, 14.667]);
    expect(shapePoints(getShape('triangle')!, 16, 14).map((p) => p.step)).toEqual([3.333, 8.667, 14]);
  });

  it('五角星外层/内层顶点交替；圆环每步一个点；线段不闭合', () => {
    const star = shapePoints(getShape('star5')!, 16, 0);
    expect(star).toHaveLength(10);
    expect(star.map((p) => p.level).filter((l) => l === 0.98)).toHaveLength(5);
    expect(star.map((p) => p.level).filter((l) => l === 0.5)).toHaveLength(5);
    expect(shapePoints(getShape('ring')!, 16, 0).map((p) => p.step)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    expect(getShape('line')!.closed).toBe(false);
    expect(shapePoints(getShape('line')!, 16, 0).map((p) => p.step)).toEqual([0, 8]);
  });

  it('Store.addShape：加轨并选中新轨；同名自动编号、颜色不重复；一次撤销还原', () => {
    const s = freshStore();
    const d = s.state.discs[2]; // TRAP
    const n0 = d.tracks.length;
    const id = s.addShape(d.id, 'pentagon', 1.6)!;
    const t = d.tracks.find((x) => x.id === id)!;
    expect(d.tracks).toHaveLength(n0 + 1);
    expect(t.name).toBe('五边形');
    expect(t.points).toHaveLength(5);
    expect(t.points.map((p) => p.step)).toEqual([1.6, 4.8, 8, 11.2, 14.4]);
    expect(s.state.selectedTrackId).toBe(id);
    expect(s.state.activeDiscId).toBe(d.id);
    const id2 = s.addShape(d.id, 'pentagon', 0)!;
    const t2 = d.tracks.find((x) => x.id === id2)!;
    expect(t2.name).toBe('五边形 2');
    // 颜色只由音色决定：同是 snare → 同色，不再随机挑色
    expect(t2.color).toBe(VOICE_COLORS.snare);
    expect(t.color).toBe(VOICE_COLORS.snare);
    expect(typeof t.ring).toBe('number');
    expect(t2.ring).toBe(t.ring);
    expect(Object.values(VOICE_COLORS).length).toBeGreaterThanOrEqual(8);
    expect(s.state.selectedTrackId).toBe(id2);
    s.undo();
    expect(s.state.discs[2].tracks).toHaveLength(n0 + 1);
    expect(s.state.selectedTrackId).toBe(id);
    s.undo();
    expect(s.state.discs[2].tracks).toHaveLength(n0);
    expect(s.state.activeDiscId).toBe('d-house');
  });

  it('形状放进别的盘：该盘成为当前盘、新形状成为当前轨（一次完成）', () => {
    const s = freshStore();
    s.addShape('d-amen', 'triangle', 4);
    expect(s.state.activeDiscId).toBe('d-amen');
    const t = s.activeDisc!.tracks[s.activeDisc!.tracks.length - 1];
    expect(t.name).toBe('三角形');
    expect(s.state.selectedTrackId).toBe(t.id);
    expect(t.points.map((p) => p.step)).toEqual([4, 9.333, 14.667]);
  });
});

describe('v0.3：段首触发（不丢第一个音）', () => {
  it('freshPrevPhase：段首附近从"略早于 0"起步；段中间从当前位置起步', () => {
    expect(freshPrevPhase(0, 16)).toBeLessThan(0);
    expect(freshPrevPhase(0.02, 16)).toBeLessThan(0);
    expect(freshPrevPhase(0.2, 16)).toBe(0.2);
  });

  it('从段首开始：0 步顶点会触发；还没到的步不触发', () => {
    const prev = freshPrevPhase(0.003, 16);
    expect(stepsCrossed(prev, 0.003, 16, 0)).toBe(true);
    expect(stepsCrossed(prev, 0.003, 16, 4)).toBe(false);
  });

  it('四顶点正方形/菱形（0,4,8,12）：一圈正好触发 4 次，不再只有 3 个音', () => {
    const targets = [0, 4, 8, 12];
    const hits = [0, 0, 0, 0];
    let prev = freshPrevPhase(0.0005, 16);
    for (let s = 1; s <= 100; s++) {
      const phase = (s / 100) * 0.999;
      targets.forEach((t, i) => { if (stepsCrossed(prev, phase, 16, t)) hits[i]++; });
      prev = phase;
    }
    expect(hits).toEqual([1, 1, 1, 1]);
  });

  it('正常前进跨步、不重复触发、回绕跨过 0 与小数步', () => {
    expect(stepsCrossed(0.1, 0.2, 16, 2)).toBe(true);
    expect(stepsCrossed(0.2, 0.3, 16, 2)).toBe(false);
    expect(stepsCrossed(0.99, 0.01, 16, 0)).toBe(true);
    expect(stepsCrossed(0.99, 0.01, 16, 15.5)).toBe(false);
    expect(stepsCrossed(0.1, 0.11, 16, 1.7)).toBe(true);   // 1.6 → 1.76 跨过 1.7
    expect(stepsCrossed(0.1, 0.11, 16, 1.8)).toBe(false);
  });
});

describe('v0.3：不重复落点（线段对径联动 / 撞位交换）', () => {
  it('线段拖一个顶点：另一个自动到正对面，永不重叠', () => {
    const s = freshStore();
    const d = s.activeDisc!;
    const tid = s.addShape(d.id, 'line', 0)!;
    const t = d.tracks.find((x) => x.id === tid)!;
    expect(t.points.map((p) => p.step)).toEqual([0, 8]);
    expect(t.closed).toBe(false);
    s.movePoint(d.id, tid, 0, 3.2, 0.9);
    expect(t.points.map((p) => p.step)).toEqual([3.2, 11.2]);
    expect(t.points.find((p) => Math.abs(p.step - 3.2) < 1e-9)!.level).toBe(0.9);
    expect(t.points.find((p) => Math.abs(p.step - 11.2) < 1e-9)!.level).toBe(0.95); // 对径顶点保持自己的力度
    const idx = t.points.findIndex((p) => p.step === 3.2);
    s.movePoint(d.id, tid, idx, 15, 0.6);
    expect(t.points.map((p) => p.step)).toEqual([7, 15]);
  });

  it('其它轨：小数步拖到别的顶点上也会交换，不会出现两个重合顶点', () => {
    const s = freshStore();
    const d = s.activeDisc!;
    const t = d.tracks[0]; // house kick: 0,4,8,12（level 1, .97, .97, .97）
    const i = t.points.findIndex((p) => p.step === 4);
    s.movePoint(d.id, t.id, i, 8.005, 0.7);
    expect(t.points.map((p) => p.step)).toEqual([0, 4, 8.005, 12]);
    expect(new Set(t.points.map((p) => Math.round(p.step * 100))).size).toBe(4);
    expect(t.points.find((p) => Math.abs(p.step - 8.005) < 1e-9)!.level).toBe(0.7);
    expect(t.points.find((p) => p.step === 4)!.level).toBe(0.97); // 原先在 8 的顶点被换到 4
  });
});

describe('v0.3：多边形边数 / 整体旋转 / 素材库 / 整盘复制', () => {
  it('setTrackSides：就地加减边、变成线段；保留起点与平均力度；可撤销', () => {
    const s = freshStore();
    const d = s.activeDisc!;
    const t = d.tracks[0];
    const lvl = t.points.reduce((a, p) => a + p.level, 0) / 4;
    s.setTrackSides(d.id, t.id, 5);
    expect(t.closed).toBe(true);
    expect(t.points.map((p) => p.step)).toEqual([0, 3.2, 6.4, 9.6, 12.8]);
    expect(t.points.every((p) => Math.abs(p.level - limits.level(lvl)) < 1e-9)).toBe(true);
    s.setTrackSides(d.id, t.id, 4);
    expect(t.points.map((p) => p.step)).toEqual([0, 4, 8, 12]);
    s.setTrackSides(d.id, t.id, 2);
    expect(t.closed).toBe(false);
    expect(t.points.map((p) => p.step)).toEqual([0, 8]);
    s.setTrackSides(d.id, t.id, 3);
    expect(t.closed).toBe(true);
    expect(t.points.map((p) => p.step)).toEqual([0, 5.333, 10.667]);
    s.undo();
    expect(s.state.discs[0].tracks[0].closed).toBe(false);
    expect(s.state.discs[0].tracks[0].points.map((p) => p.step)).toEqual([0, 8]);
  });

  it('整体旋转任意角度：保持相对间距与力度', () => {
    const s = freshStore();
    const d = s.activeDisc!;
    const t = d.tracks[0];
    const before = structuredClone(t.points);
    const gaps = (pts: { step: number }[]) => pts.map((p, i) => ((pts[(i + 1) % pts.length].step - p.step) + 16) % 16);
    s.rotateTrack(d.id, t.id, 4); // +90° = +4 步
    expect(t.points.map((p) => p.step)).toEqual([0, 4, 8, 12]);
    expect(gaps(t.points)).toEqual(gaps(before));
    expect([...t.points.map((p) => p.level)].sort()).toEqual([...before.map((p) => p.level)].sort());
    s.rotateTrack(d.id, t.id, 0.5);
    expect(t.points.map((p) => p.step)).toEqual([0.5, 4.5, 8.5, 12.5]);
  });

  it('自定义形状：从轨顶点保存为形状，按比例复用到别的盘', () => {
    const s = freshStore();
    const d = s.activeDisc!;
    const t = d.tracks[0];
    const sh = shapeFromPoints('my-1', '我的形状 1', 16, t.points, true, 'kick');
    expect(sh.custom).toBe(true);
    expect(sh.pts!.map((p) => p.u)).toEqual([0, 0.25, 0.5, 0.75]);
    expect(shapePoints(sh, 32, 0).map((p) => p.step)).toEqual([0, 8, 16, 24]);
    expect(shapePoints(sh, 16, 4).map((p) => p.step)).toEqual([0, 4, 8, 12]);
    const id = s.addShape('d-amen', sh, 0)!;
    expect(s.state.activeDiscId).toBe('d-amen');
    const added = s.state.discs[3].tracks.find((x) => x.id === id)!;
    expect(added.points.map((p) => p.step)).toEqual([0, 4, 8, 12]);
    expect(added.name).toBe('我的形状 1');
  });

  it('addDiscCopy：整盘复制（全部轨/音色/时长/大小/颜色），紧跟源盘、改副本不动源盘', () => {
    const s = freshStore();
    const src = s.activeDisc!;
    const id = s.addDiscCopy(src, 'HOUSE 副本');
    const copy = s.state.discs.find((d) => d.id === id)!;
    expect(s.state.discs).toHaveLength(5);
    expect(s.state.discs[1].id).toBe(id);
    expect(s.state.activeDiscId).toBe(id);
    expect(copy.name).toBe('HOUSE 副本');
    expect([copy.steps, copy.beats, copy.radius, copy.color]).toEqual([src.steps, src.beats, src.radius, src.color]);
    expect(copy.tracks.map((t) => [t.name, t.voice, t.color, t.closed])).toEqual(src.tracks.map((t) => [t.name, t.voice, t.color, t.closed]));
    expect(copy.tracks[0].points).toEqual(src.tracks[0].points);
    expect(copy.id).not.toBe(src.id);
    expect(copy.tracks[0].id).not.toBe(src.tracks[0].id);
    s.movePoint(id, copy.tracks[0].id, 0, 2, 0.5);
    expect(s.state.discs.find((d) => d.id === id)!.tracks[0].points[0].step).toBe(2);
    expect(s.state.discs[0].tracks[0].points[0].step).toBe(0);
  });

  it('素材库清洗：自定义形状被规范化，坏条目丢弃', () => {
    const lib = sanitizeLibrary({
      shapes: [
        { id: 's1', name: 'A', pts: [{ u: 0, level: 1 }, { u: 0.5, level: 0.6 }], defaultVoice: 'kick' },
        { id: 's2', name: 'bad', pts: [{ u: 'x' }] },
      ],
      discs: [{ id: 'd1', name: 'X', tracks: [] }, 'nope'],
    });
    expect(lib.shapes).toHaveLength(1);
    expect(lib.shapes[0].custom).toBe(true);
    expect(lib.shapes[0].closed).toBe(true);
    expect(lib.shapes[0].defaultVoice).toBe('kick');
    expect(lib.discs).toHaveLength(1);
    expect(emptyLibrary()).toEqual({ shapes: [], discs: [] });
  });
});

describe('v0.4：音色=颜色、形状=功能环、每盘音量', () => {
  it('默认工程：每条轨颜色 = 音色色、都有功能环 ring；盘统一中性色、默认音量 0.85', () => {
    const s = freshStore();
    for (const d of s.state.discs) {
      expect(d.color).toBe(DISC_NEUTRAL);
      expect(d.volume).toBeCloseTo(0.85, 10);
      for (const t of d.tracks) {
        expect(t.color).toBe(VOICE_COLORS[t.voice]);
        expect(t.ring).toBeGreaterThan(0);
        expect(t.ring).toBeLessThanOrEqual(1);
      }
    }
    expect(s.state.version).toBe(3);
  });

  it('换音色 → 颜色同步换；换回 → 颜色回来', () => {
    const s = freshStore();
    const d = s.activeDisc!;
    const t = d.tracks[0];
    s.updateTrack(d.id, t.id, { voice: 'tom' });
    expect(t.voice).toBe('tom');
    expect(t.color).toBe(VOICE_COLORS.tom);
    s.updateTrack(d.id, t.id, { voice: 'kick' });
    expect(t.color).toBe(VOICE_COLORS.kick);
  });

  it('7 种发声音色颜色互不相同（同盘里靠颜色分辨音轨）', () => {
    const used = ['kick', 'snare', 'clap', 'hat', 'openhat', 'tom', 'rim'].map((v) => VOICE_COLORS[v as Voice].toLowerCase());
    expect(new Set(used).size).toBe(used.length);
    expect(VOICE_COLORS.none.toLowerCase()).not.toBe(VOICE_COLORS.rim.toLowerCase());
  });

  it('addShape：新轨颜色 = 形状默认音色色；功能环 ring = 形状的基准力度', () => {
    const s = freshStore();
    const d = s.activeDisc!;
    const id = s.addShape(d.id, 'pentagon', 0)!;
    const t = d.tracks.find((x) => x.id === id)!;
    expect(t.voice).toBe('snare');
    expect(t.color).toBe(VOICE_COLORS.snare);
    expect(t.ring).toBe(0.94);
    const lineId = s.addShape(d.id, 'line', 0)!;
    const line = d.tracks.find((x) => x.id === lineId)!;
    expect(line.ring).toBe(0.95);
    expect(line.color).toBe(VOICE_COLORS.tom);
    const sh = shapeFromPoints('my-r', '环测试', 16, [{ step: 0, level: 0.9 }, { step: 8, level: 0.7 }], false, 'hat');
    const cid = s.addShape(d.id, sh, 0)!;
    const ct = d.tracks.find((x) => x.id === cid)!;
    expect(ct.ring).toBe(0.8);
    expect(ct.color).toBe(VOICE_COLORS.hat);
  });

  it('addTrack：新轨音色轮换、颜色=音色色、ring=0.85', () => {
    const s = freshStore();
    const d = s.activeDisc!;
    const id = s.addTrack(d.id);
    const t = d.tracks.find((x) => x.id === id)!;
    expect(t.color).toBe(VOICE_COLORS[t.voice]);
    expect(t.ring).toBe(0.85);
  });

  it('setDiscVolume 夹紧 0..1、只改这一盘、一次撤销回退', () => {
    const s = freshStore();
    s.setDiscVolume('d-house', 2);
    expect(s.activeDisc!.volume).toBe(1);
    s.setDiscVolume('d-house', -1);
    expect(s.activeDisc!.volume).toBe(0);
    s.setDiscVolume('d-trap', 0.3);
    expect(s.state.discs.find((x) => x.id === 'd-trap')!.volume).toBe(0.3);
    expect(s.activeDisc!.volume).toBe(0);
    s.undo();
    expect(s.state.discs.find((x) => x.id === 'd-trap')!.volume).toBe(0.85);
  });

  it('持久化往返：volume / ring / 音色色都保留；旧工程颜色迁移到音色色、缺 ring 用平均力度', () => {
    const s = freshStore();
    s.setDiscVolume('d-house', 0.42);
    s.setActiveDisc('d-amen');
    s.applyTemplate('d-amen', 'trap');
    const back = parseProject(serializeProject(s.state));
    expect(back).toEqual(s.state);
    expect(back.discs[0].volume).toBe(0.42);
    const migrated = sanitizeProject({
      bpm: 100,
      discs: [{
        id: 'x', steps: 8, beats: 4, color: '#123456', volume: 0.33,
        tracks: [{ id: 't1', name: '旧轨', color: '#ff0000', voice: 'tom', points: [{ step: 0, level: 0.7 }, { step: 4, level: 0.5 }] }],
      }],
    });
    expect(migrated.discs[0].color).toBe(DISC_NEUTRAL);
    expect(migrated.discs[0].volume).toBe(0.33);
    expect(migrated.discs[0].tracks[0].color).toBe(VOICE_COLORS.tom);
    expect(migrated.discs[0].tracks[0].ring).toBe(0.6);
  });
});
