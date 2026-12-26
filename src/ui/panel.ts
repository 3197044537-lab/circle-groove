/** 左右面板 + 顶部/底部状态：全部用 DOM 模板 + 事件委托，无框架。 */
import { buildTimeline, loopSeconds, playheadAt } from '../core/music';
import type { LibraryData } from '../core/library';
import { getShape, SHAPES, type ShapeDef } from '../core/shapes';
import { DISC_NEUTRAL, VOICES, VOICE_COLORS, type Voice } from '../core/types';
import type { Tone } from '../core/tones';
import type { Store } from '../core/store';
import type { AudioEngine } from '../audio/engine';

export interface PanelHandlers {
  togglePlay: () => void;
  importAudioFile: (file: File) => void;
  importProjectFile: (file: File) => void;
  exportProject: () => void;
  newProject: () => void;
  /** 形状被拖到画面上松手：由 main 判断落在哪个圆盘、哪个方向，再放进盘里。 */
  dropShape: (shapeId: string, clientX: number, clientY: number) => void;
  /** 本地素材库（自定义形状 + 圆盘库）。 */
  getLibrary: () => LibraryData;
  saveTrackAsShape: () => void;
  removeCustomShape: (id: string) => void;
  saveDiscToLibrary: () => void;
  addDiscFromLibrary: (id: string) => void;
  removeLibraryDisc: (id: string) => void;
  previewVoice: (voice: Voice, gain?: number) => void;
  /** 本地识别：分析已加载的音频并生成工程（识别中再点一次 = 取消）。 */
  analyzeAudio: () => void;
  /** 试听一条识别出来的声音对象的原声采样。 */
  previewSample: (id: string) => void;
  /** v0.9「我的音色」：用户上传的音频。 */
  getTones: () => Tone[];
  importToneFiles: (files: File[]) => void;
  previewTone: (id: string) => void;
  /** 在当前盘新建一条用该音色发声的空轨（用户自己双击盘面加点）。 */
  addToneTrack: (id: string) => void;
  /** 用该音频的音头（节拍）循环铺满当前盘，生成一条音轨。 */
  addToneBeatTrack: (id: string) => void;
  removeTone: (id: string) => void;
  undo: () => void;
  redo: () => void;
  /** 上一次识别的摘要 / 警告（识别生成的工程被改动或替换后自动消失）。 */
  getAnalysisNote: () => { level: 'ok' | 'warn'; title: string; lines: string[] } | null;
  dismissAnalysisNote?: () => void;
  help: () => void;
  toast: (msg: string) => void;
}

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function voiceLabel(v: Voice): string {
  return VOICES.find((x) => x.id === v)?.label ?? v;
}

/** 形状卡片上的小图标（与放进盘里的顶点结构一致；自定义形状用归一化 pts 画）。 */
export function shapeSvg(shape: ShapeDef, size = 34): string {
  const R = 14;
  const pts: string[] = [];
  if (shape.pts && shape.pts.length >= 2) {
    for (const p of shape.pts) {
      const r = R * (0.4 + 0.6 * p.level);
      const a = -Math.PI / 2 + p.u * Math.PI * 2;
      pts.push(`${(18 + r * Math.cos(a)).toFixed(1)},${(18 + r * Math.sin(a)).toFixed(1)}`);
    }
    const tag = shape.closed && shape.pts.length >= 3 ? 'polygon' : 'polyline';
    return `<svg viewBox="0 0 36 36" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><${tag} points="${pts.join(' ')}" /><circle cx="18" cy="18" r="1.2" fill="currentColor" stroke="none" /></svg>`;
  }
  const n = shape.sides === 'steps' ? 16 : (shape.sides ?? 3);
  for (let k = 0; k < n; k++) {
    const r = shape.innerLevel !== undefined ? (k % 2 === 0 ? R : R * (0.38 + 0.3 * shape.innerLevel)) : R;
    const a = -Math.PI / 2 + (k / n) * Math.PI * 2;
    pts.push(`${(18 + r * Math.cos(a)).toFixed(1)},${(18 + r * Math.sin(a)).toFixed(1)}`);
  }
  const tag = shape.closed && n >= 3 ? 'polygon' : 'polyline';
  return `<svg viewBox="0 0 36 36" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><${tag} points="${pts.join(' ')}" /><circle cx="18" cy="18" r="1.2" fill="currentColor" stroke="none" /></svg>`;
}

interface ShapeDrag {
  shapeId: string;
  pointerId: number;
  startX: number;
  startY: number;
  active: boolean;
  ghost: HTMLElement | null;
}

export class Panel {
  private suppress = false;
  private shapeDrag: ShapeDrag | null = null;
  private shapeDragMovedAt = 0;
  private rotateDragLast = 0;
  private rotateAccum = 0;
  private lastVolPreviewAt = 0;
  private readonly left: HTMLElement;
  private readonly right: HTMLElement;
  private readonly status: HTMLElement;
  private readonly fileAudio: HTMLInputElement;
  private readonly fileProject: HTMLInputElement;
  private readonly fileTone: HTMLInputElement;
  private readonly helpOverlay: HTMLElement;
  private statusAt = 0;

  constructor(
    private readonly store: Store,
    private readonly engine: AudioEngine,
    private readonly handlers: PanelHandlers,
  ) {
    this.left = document.getElementById('panel-left')!;
    this.right = document.getElementById('panel-right')!;
    this.status = document.getElementById('statusbar')!;
    this.fileAudio = document.getElementById('file-audio') as HTMLInputElement;
    this.fileProject = document.getElementById('file-project') as HTMLInputElement;
    this.fileTone = document.getElementById('file-tone') as HTMLInputElement;
    this.helpOverlay = document.getElementById('help-overlay')!;

    const app = document.getElementById('app')!;
    app.addEventListener('click', (e) => this.onClick(e));
    app.addEventListener('input', (e) => this.onInput(e));
    app.addEventListener('change', (e) => this.onChange(e));
    app.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    window.addEventListener('pointermove', (e) => this.onShapeDragMove(e));
    window.addEventListener('pointerup', (e) => this.onShapeDragEnd(e));
    window.addEventListener('pointercancel', (e) => this.onShapeDragEnd(e));

    this.fileAudio.addEventListener('change', () => {
      const f = this.fileAudio.files?.[0];
      if (f) this.handlers.importAudioFile(f);
      this.fileAudio.value = '';
    });
    this.fileProject.addEventListener('change', () => {
      const f = this.fileProject.files?.[0];
      if (f) this.handlers.importProjectFile(f);
      this.fileProject.value = '';
    });
    this.fileTone.addEventListener('change', () => {
      const files = [...(this.fileTone.files ?? [])];
      if (files.length) this.handlers.importToneFiles(files);
      this.fileTone.value = '';
    });
    this.helpOverlay.addEventListener('click', (e) => {
      if (e.target === this.helpOverlay || (e.target as HTMLElement).closest('[data-action="close-help"]')) this.hideHelp();
    });
  }

  showHelp(): void { this.helpOverlay.classList.remove('hidden'); }
  hideHelp(): void { this.helpOverlay.classList.add('hidden'); }

  setSuppressed(v: boolean): void { this.suppress = v; }
  get suppressed(): boolean { return this.suppress; }

  // ───────────── 形状卡拖拽（pointer 自实现，落点交给 main → scene.pickDropTarget）─────────────
  private findShape(id: string, custom: boolean): ShapeDef | undefined {
    if (custom) return this.handlers.getLibrary().shapes.find((x) => x.id === id);
    return getShape(id);
  }

  private onPointerDown(e: PointerEvent): void {
    const card = (e.target as HTMLElement).closest<HTMLElement>('.shape-card');
    if (card && e.button === 0) {
      this.shapeDrag = { shapeId: card.dataset.id!, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, active: false, ghost: null };
    }
  }

  private onShapeDragMove(e: PointerEvent): void {
    const d = this.shapeDrag;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!d.active) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 6) return;
      d.active = true;
      const shape = getShape(d.shapeId);
      if (!shape) return;
      const ghost = document.createElement('div');
      ghost.className = 'shape-ghost';
      ghost.innerHTML = `${shapeSvg(shape, 24)}<span>${esc(shape.name)} · 拖到圆盘上松手</span>`;
      document.body.appendChild(ghost);
      d.ghost = ghost;
      document.body.classList.add('dragging-shape');
    }
    if (d.ghost) {
      d.ghost.style.left = `${e.clientX}px`;
      d.ghost.style.top = `${e.clientY}px`;
    }
    e.preventDefault();
  }

  private onShapeDragEnd(e: PointerEvent): void {
    const d = this.shapeDrag;
    if (!d || e.pointerId !== d.pointerId) return;
    this.shapeDrag = null;
    if (d.ghost) d.ghost.remove();
    document.body.classList.remove('dragging-shape');
    if (!d.active) return;
    this.shapeDragMovedAt = performance.now();
    const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
    if (el && el.closest('[data-testid="stage"]')) this.handlers.dropShape(d.shapeId, e.clientX, e.clientY);
    else this.handlers.toast('把形状拖到圆盘上再松手');
  }

  // ───────────── 事件 ─────────────
  private onClick(e: MouseEvent): void {
    const target = e.target as HTMLElement;
    const el = target.closest<HTMLElement>('[data-action]');
    if (!el) return;
    const action = el.dataset.action!;
    // 表单控件交给 change/input 处理
    if (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.tagName === 'LABEL') return;
    if (action === 'add-shape' && performance.now() - this.shapeDragMovedAt < 350) return;
    const s = this.store;
    const active = s.activeDisc;
    const discId = el.dataset.id || active?.id || '';
    switch (action) {
      case 'toggle-play': this.handlers.togglePlay(); break;
      case 'undo': this.handlers.undo(); break;
      case 'redo': this.handlers.redo(); break;
      case 'import-audio': this.fileAudio.click(); break;
      case 'analyze-audio': this.handlers.analyzeAudio(); break;
      case 'upload-tone': this.fileTone.click(); break;
      case 'preview-tone': this.handlers.previewTone(el.dataset.id || ''); break;
      case 'add-tone-track': this.handlers.addToneTrack(el.dataset.id || ''); break;
      case 'add-tone-beat': this.handlers.addToneBeatTrack(el.dataset.id || ''); break;
      case 'remove-tone': this.handlers.removeTone(el.dataset.id || ''); break;
      case 'preview-sample': this.handlers.previewSample(el.dataset.id || ''); break;
      case 'dismiss-analysis': this.handlers.dismissAnalysisNote?.(); break;
      case 'export-project': this.handlers.exportProject(); break;
      case 'import-project': this.fileProject.click(); break;
      case 'new-project': this.handlers.newProject(); break;
      case 'help': this.showHelp(); break;
      case 'add-disc': {
        s.addDisc('house');
        this.handlers.toast('已添加一个圆盘（HOUSE 节奏型）');
        break;
      }
      case 'add-empty': s.addEmptyDisc(); break;
      case 'select-disc': s.setActiveDisc(discId); break;
      case 'move-disc': s.moveDisc(discId, Number(el.dataset.dir) === -1 ? -1 : 1); break;
      case 'dup-disc': s.duplicateDisc(discId); break;
      case 'del-disc':
        if (s.state.discs.length <= 1) this.handlers.toast('至少保留一个圆盘');
        else s.removeDisc(discId);
        break;
      case 'add-shape': {
        if (!active) break;
        const shape = this.findShape(el.dataset.id ?? '', el.dataset.custom === '1');
        if (!shape) break;
        s.addShape(active.id, shape, 0);
        this.handlers.previewVoice(shape.defaultVoice);
        this.handlers.toast(`已把「${shape.name}」放进 ${active.name}（新音轨已选中）`);
        break;
      }
      case 'remove-shape': this.handlers.removeCustomShape(el.dataset.id ?? ''); break;
      case 'save-shape': this.handlers.saveTrackAsShape(); break;
      case 'save-disc-lib': this.handlers.saveDiscToLibrary(); break;
      case 'add-lib-disc': this.handlers.addDiscFromLibrary(el.dataset.id ?? ''); break;
      case 'remove-lib-disc': this.handlers.removeLibraryDisc(el.dataset.id ?? ''); break;
      case 'sides-minus': {
        const sel = s.activeTrack;
        if (active && sel && sel.points.length > 2) s.setTrackSides(active.id, sel.id, sel.points.length - 1);
        break;
      }
      case 'sides-plus': {
        const sel = s.activeTrack;
        if (active && sel && sel.points.length < active.steps) s.setTrackSides(active.id, sel.id, Math.max(2, sel.points.length) + 1);
        break;
      }
      case 'sides-line': {
        const sel = s.activeTrack;
        if (active && sel && !(sel.points.length === 2 && !sel.closed)) s.setTrackSides(active.id, sel.id, 2);
        break;
      }
      case 'rotate-deg': {
        const sel = s.activeTrack;
        const deg = Number(el.dataset.deg) || 0;
        if (active && sel && deg) s.rotateTrack(active.id, sel.id, (deg / 360) * active.steps);
        break;
      }
      case 'add-track': s.addTrack(discId); break;
      case 'select-track': s.selectTrack(el.dataset.id!); break;
      case 'toggle-track': {
        const t = active?.tracks.find((x) => x.id === el.dataset.id);
        if (t) s.updateTrack(active!.id, t.id, { visible: !t.visible });
        break;
      }
      case 'del-track':
        if (active && active.tracks.length <= 1) this.handlers.toast('至少保留一条轨道');
        else if (active) s.removeTrack(active.id, el.dataset.id!);
        break;
      case 'rotate-track': {
        const sel = s.state.selectedTrackId;
        if (active && sel) s.rotateTrack(active.id, sel, Number(el.dataset.delta) || 0);
        break;
      }
      case 'mirror-track': {
        const sel = s.state.selectedTrackId;
        if (active && sel) s.mirrorTrack(active.id, sel);
        break;
      }
      case 'even-track': {
        const sel = s.state.selectedTrackId;
        if (active && sel) s.evenTrack(active.id, sel);
        break;
      }
      case 'clear-track': {
        const sel = s.state.selectedTrackId;
        if (active && sel) s.clearTrack(active.id, sel);
        break;
      }
    }
  }

  private onInput(e: Event): void {
    const el = e.target as HTMLInputElement;
    const action = el.dataset.action;
    if (!action || el.type !== 'range') return;
    const v = Number(el.value);
    const shown = el.parentElement?.querySelector<HTMLElement>('.range-val');
    this.suppress = true;
    try {
      switch (action) {
        case 'disc-radius': {
          const id = el.dataset.id || this.store.state.activeDiscId;
          this.store.setDiscRadius(id, v / 100);
          if (shown) shown.textContent = `${Math.round(v)}%`;
          break;
        }
        case 'spacing':
          this.store.setSpacing(v / 100);
          if (shown) shown.textContent = `${(v / 100).toFixed(2)}`;
          break;
        case 'master-volume':
          this.store.setMasterVolume(v / 100);
          if (shown) shown.textContent = `${Math.round(v)}%`;
          break;
        case 'disc-volume': {
          // 只调这一盘的音量；拖动时节流试听这一盘当前选中的音色（带音量），不改播放状态
          const id = el.dataset.id || this.store.state.activeDiscId;
          const vol = v / 100;
          this.store.setDiscVolume(id, vol);
          if (shown) shown.textContent = `${Math.round(v)}%`;
          const now = performance.now();
          if (now - this.lastVolPreviewAt > 140) {
            this.lastVolPreviewAt = now;
            const disc = this.store.activeDisc;
            const trk = disc?.tracks.find((t) => t.id === this.store.state.selectedTrackId) ?? disc?.tracks[0];
            if (trk) this.handlers.previewVoice(trk.voice, vol);
          }
          break;
        }
        case 'track-rotate': {
          // 整体旋转滑条：按拖动增量旋转当前轨（任意角度，保持所有顶点的相对间距与力度）。
          // 一次连续拖动只进一次撤销栈（第一次 input 存快照，后续不存）。
          const deg = v - this.rotateDragLast;
          const firstMove = this.rotateDragLast === 0 && this.rotateAccum === 0;
          this.rotateDragLast = v;
          this.rotateAccum += deg;
          const d = this.store.activeDisc;
          const sel = this.store.state.selectedTrackId;
          if (d && sel && deg !== 0) this.store.rotateTrack(d.id, sel, (deg / 360) * d.steps, { snapshot: firstMove });
          if (shown) shown.textContent = `${this.rotateAccum > 0 ? '+' : ''}${Math.round(this.rotateAccum)}°`;
          break;
        }
      }
    } finally {
      this.suppress = false;
    }
  }

  private onChange(e: Event): void {
    const el = e.target as HTMLInputElement;
    const action = el.dataset.action;
    if (!action) return;
    const s = this.store;
    const active = s.activeDisc;
    switch (action) {
      case 'bpm': {
        const v = Number(el.value);
        if (Number.isFinite(v)) s.setBpm(v); else this.render();
        break;
      }
      case 'sound-on': s.setSoundOn(el.checked); break;
      case 'follow-playhead': s.setFollowPlayhead(el.checked); break;
      case 'disc-radius': {
        const id = el.dataset.id || this.store.state.activeDiscId;
        this.store.setDiscRadius(id, Number(el.value) / 100);
        this.render();
        break;
      }
      case 'disc-volume': {
        const id = el.dataset.id || this.store.state.activeDiscId;
        this.store.setDiscVolume(id, Number(el.value) / 100);
        this.render();
        break;
      }
      case 'spacing': s.setSpacing(Number(el.value) / 100); this.render(); break;
      case 'master-volume': s.setMasterVolume(Number(el.value) / 100); this.render(); break;
      case 'disc-name':
        if (active) s.renameDisc(active.id, el.value);
        break;
      case 'disc-steps':
        if (active) s.setDiscSteps(active.id, Number(el.value));
        break;
      case 'disc-beats':
        if (active) s.setDiscBeats(active.id, Number(el.value));
        break;
      case 'track-name': {
        const tid = el.dataset.id || s.state.selectedTrackId;
        if (active && tid) s.updateTrack(active.id, tid, { name: el.value.trim() || '未命名轨' });
        break;
      }
      case 'track-voice': {
        const tid = el.dataset.id || s.state.selectedTrackId;
        if (active && tid) {
          const voice = el.value as Voice;
          s.updateTrack(active.id, tid, { voice });
          this.handlers.previewVoice(voice); // 换音色立刻试听（不启动时间线、不改编辑状态）
        }
        break;
      }
      case 'track-rotate':
        this.rotateDragLast = 0;
        this.rotateAccum = 0;
        this.render();
        break;
      case 'track-closed': {
        const tid = el.dataset.id || s.state.selectedTrackId;
        if (active && tid) s.updateTrack(active.id, tid, { closed: el.checked });
        break;
      }
    }
  }

  // ───────────── 渲染 ─────────────
  render(): void {
    const s = this.store;
    const state = s.state;
    const active = s.activeDisc;
    if (!active) return;
    const track = s.activeTrack;
    const loop = loopSeconds(active, state.bpm);
    const stepMs = (loop / active.steps) * 1000;
    const timeline = buildTimeline(state.discs, state.bpm);
    const activeIdx = state.discs.findIndex((d) => d.id === state.activeDiscId);

    // 顶部控件同步
    (document.getElementById('bpm-input') as HTMLInputElement).value = String(state.bpm);
    (document.getElementById('chk-sound') as HTMLInputElement).checked = state.soundOn;
    (document.getElementById('chk-follow') as HTMLInputElement).checked = state.followPlayhead;
    (document.getElementById('btn-undo') as HTMLButtonElement).disabled = !s.canUndo;
    (document.getElementById('btn-redo') as HTMLButtonElement).disabled = !s.canRedo;

    // ── 左面板 ──
    const discItems = state.discs.map((d, i) => `
        <div class="disc-item ${d.id === state.activeDiscId ? 'active' : ''}" data-action="select-disc" data-id="${d.id}" title="${esc(d.name)}">
          <span class="layer-no">${String(i + 1).padStart(2, '0')}</span>
          <span class="dot" style="background:${DISC_NEUTRAL};opacity:.75"></span>
          <div class="disc-info">
            <div class="disc-name">${esc(d.name)}</div>
            <div class="disc-meta">${d.steps} 步 · ${(loopSeconds(d, state.bpm)).toFixed(2)}s · ${Math.round(d.radius * 100)}% · ${d.tracks.length} 轨</div>
          </div>
          <div class="item-ctrls">
            <button class="mini ghost" data-action="move-disc" data-id="${d.id}" data-dir="-1" title="时间轴上提前一段" ${i === 0 ? 'disabled' : ''}>↑</button>
            <button class="mini ghost" data-action="move-disc" data-id="${d.id}" data-dir="1" title="时间轴上推后一段" ${i === state.discs.length - 1 ? 'disabled' : ''}>↓</button>
            <button class="mini ghost" data-action="dup-disc" data-id="${d.id}" title="复制圆盘">⧉</button>
            <button class="mini ghost danger" data-action="del-disc" data-id="${d.id}" title="删除圆盘" ${state.discs.length <= 1 ? 'disabled' : ''}>✕</button>
          </div>
        </div>`).join('');

    const autoSteps = !([4, 8, 12, 16, 24, 32, 48, 64, 96, 128] as number[]).includes(active.steps);
    const stepsOptions = (autoSteps ? `<option value="${active.steps}" selected>${active.steps} 步（识别段）</option>` : '') + [4, 8, 12, 16, 24, 32, 48, 64, 96, 128].map((n) =>
      `<option value="${n}" ${active.steps === n ? 'selected' : ''}>${n} 步</option>`).join('');
    const autoBeat = active.beats !== Math.round(active.beats) || !([1, 2, 3, 4, 6, 8, 12, 16, 24, 32] as number[]).includes(active.beats);
    const beatOptions = (autoBeat ? `<option value="${active.beats}" selected>${active.beats} 拍（识别段）</option>` : '') + [1, 2, 3, 4, 6, 8, 12, 16, 24, 32].map((n) =>
      `<option value="${n}" ${active.beats === n ? 'selected' : ''}>${n} 拍${n === 4 ? '（一小节）' : ''}</option>`).join('');

    const library = this.handlers.getLibrary();
    // 形状卡片的图标颜色 = 它的默认音色色（加进去之后这条音轨就是这个颜色）
    const builtinCards = SHAPES.map((sh) => `
        <button class="shape-card" data-action="add-shape" data-id="${sh.id}" style="color:${VOICE_COLORS[sh.defaultVoice]}" title="${esc(sh.name)}：${esc(sh.hint)}&#10;点一下加到当前盘；或拖进任意圆盘（落点方向 = 形状起点）">
          ${shapeSvg(sh, 34)}
          <span class="shape-name">${sh.name}</span>
        </button>`).join('');
    const customCards = library.shapes.map((sh) => `
        <div class="shape-card custom" data-action="add-shape" data-id="${sh.id}" data-custom="1" style="color:${VOICE_COLORS[sh.defaultVoice]}" title="${esc(sh.name)}：自定义形状（${sh.pts?.length ?? 0} 个顶点）&#10;点一下加到当前盘；或拖进任意圆盘">
          ${shapeSvg(sh, 34)}
          <span class="shape-name">${esc(sh.name)}</span>
          <button class="shape-del" data-action="remove-shape" data-id="${sh.id}" title="从形状库删除这个自定义形状">×</button>
        </div>`).join('');
    const shapeCards = builtinCards + customCards;
    const libDiscs = library.discs.map((d) => `
        <div class="lib-disc" data-action="add-lib-disc" data-id="${d.id}" title="点击把这个圆盘加到当前盘后面（整盘完整复制：音轨 / 音色 / 时长 / 大小 / 音量）">
          <span class="dot" style="background:${DISC_NEUTRAL};opacity:.75"></span>
          <div class="disc-info">
            <div class="disc-name">${esc(d.name)}</div>
            <div class="disc-meta">${d.steps} 步 · ${d.beats} 拍 · ${d.tracks.length} 轨 · ${Math.round(d.radius * 100)}%</div>
          </div>
          <button class="mini ghost danger" data-action="remove-lib-disc" data-id="${d.id}" title="从圆盘库删除">✕</button>
        </div>`).join('');

    const note = this.handlers.getAnalysisNote();
    const noteHtml = note ? `<section class="card note-card ${note.level}" data-testid="analysis-note">
        <div class="card-head">
          <h2>${esc(note.title)}</h2>
          <button class="mini ghost" data-action="dismiss-analysis" title="收起这条识别摘要（不改工程）">✕</button>
        </div>
        ${note.lines.map((l) => `<div class="note-line">${esc(l)}</div>`).join('')}
      </section>` : '';

    // v0.9「我的音色」：用户上传的音频（鼓声 / 音效 / 节拍 loop）
    const tones = this.handlers.getTones();
    const toneHtml = `<section class="card tone-card">
        <div class="card-head">
          <h2>我的音色 <span class="dim">· 上传的音频</span></h2>
          <button class="mini" data-action="upload-tone" id="btn-upload-tone" title="上传你自己的音频当音色：鼓声 / 音效 / 短节拍 loop（wav / mp3 / ogg / m4a…）">＋ 上传音频</button>
        </div>
        ${tones.length ? `<div class="tone-list">${tones.map((tn) => `
          <div class="tone-item" data-tone-id="${esc(tn.id)}">
            <div class="tone-head">
              <span class="tone-name" title="${esc(tn.name)}">${esc(tn.name)}</span>
              <span class="tone-meta">${tn.duration.toFixed(2)}s${tn.originalDuration > tn.duration + 0.05 ? ` / 原 ${tn.originalDuration.toFixed(1)}s` : ''}</span>
              <button class="mini ghost" data-action="preview-tone" data-id="${esc(tn.id)}" title="试听这个音色：放的就是你上传的这段音频">▶</button>
              <button class="mini ghost danger" data-action="remove-tone" data-id="${esc(tn.id)}" title="从「我的音色」里删除（已建的轨道仍保留它自己的采样）">✕</button>
            </div>
            <div class="tone-btns">
              <button class="mini" data-action="add-tone-track" data-id="${esc(tn.id)}" title="在当前圆盘新建一条用这个音色发声的音轨（空轨）：之后双击盘面空白处加点，或用形状库/拖点布节拍">＋ 建轨 · 自己布点</button>
              <button class="mini" data-action="add-tone-beat" data-id="${esc(tn.id)}" title="把这个音频的音头（节拍）循环铺满当前圆盘，成为一条音轨">♪ 按它的节拍铺点</button>
            </div>
          </div>`).join('')}</div>` : `<div class="hint">还没有自己的音色。点右上「＋ 上传音频」上传一个鼓声、音效或一段节拍 loop（wav / mp3 / ogg / m4a 都行）。</div>`}
        <div class="hint">上传的音频就是你这条音轨的声音（播放/试听放的是它）：<b>＋ 建轨</b> 后在盘上双击空白处加点；<b>♪ 按它的节拍铺点</b> = 用它自己的音头循环铺满当前盘。音色跨工程保留，可反复用。</div>
      </section>`;

    this.left.innerHTML = `
      ${noteHtml}
      ${toneHtml}
      <section class="card">
        <div class="card-head">
          <h2>圆盘 <span class="dim">· 每盘 = 一段时间</span></h2>
          <div class="head-actions">
            <button class="mini" data-action="add-disc" title="按顺序添加一个圆盘（时间段）">+ 新盘</button>
            <button class="mini" data-action="add-empty" title="添加空白圆盘">+ 空盘</button>
          </div>
        </div>
        <div class="disc-list">${discItems}</div>
        <div class="hint">从第 1 段播到第 ${state.discs.length} 段再循环；↑↓ 调顺序。</div>
      </section>

      <section class="card">
        <div class="card-head">
          <h2>形状库</h2>
          <button class="mini" data-action="save-shape" title="把右侧选中的那条音轨的顶点形状存进形状库（之后可拖到任意圆盘）">＋ 存为形状</button>
        </div>
        <div class="shape-grid">${shapeCards}</div>
        <div class="hint"><b>拖进圆盘</b> = 给那个盘加一条音轨（落点方向 = 形状起点）；点一下 = 加到当前盘。改完顶点点「＋ 存为形状」即可复用。</div>
      </section>

      <section class="card">
        <h2>当前圆盘 <span class="dim">· ${esc(active.name)}</span></h2>
        <label class="field"><span>名称</span><input type="text" data-action="disc-name" value="${esc(active.name)}" maxlength="24" /></label>
        <div class="grid2">
          <label class="field"><span>步数（这段怎么分格）</span><select data-action="disc-steps">${stepsOptions}</select></label>
          <label class="field"><span>时长（这段占几拍）</span><select data-action="disc-beats">${beatOptions}</select></label>
        </div>
        <div class="hint" data-hint="disc">第 <b>${activeIdx + 1}/${state.discs.length}</b> 段 · 本盘占 <b>${loop.toFixed(2)} 秒</b> · 每步 <b>${stepMs.toFixed(0)} 毫秒</b>（${state.bpm} BPM）</div>
        <label class="range-row"><span>盘大小</span>
          <input type="range" data-action="disc-radius" data-id="${active.id}" min="55" max="155" step="1" value="${Math.round(active.radius * 100)}" />
          <span class="range-val">${Math.round(active.radius * 100)}%</span>
        </label>
        <label class="range-row"><span>本盘音量</span>
          <input type="range" data-action="disc-volume" data-id="${active.id}" min="0" max="100" step="1" value="${Math.round((active.volume ?? 0.85) * 100)}" title="只调这一盘的音量：拖动时会立刻试听这一盘的音色；其它盘不受影响" />
          <span class="range-val">${Math.round((active.volume ?? 0.85) * 100)}%</span>
        </label>
      </section>

      <section class="card">
        <div class="card-head">
          <h2>圆盘库</h2>
          <button class="mini" data-action="save-disc-lib" title="把当前圆盘完整存入圆盘库（音轨/音色/时长/大小/颜色），跨工程可用">＋ 存当前盘</button>
        </div>
        ${libDiscs ? `<div class="lib-list">${libDiscs}</div>` : `<div class="hint">还没有保存的圆盘。调好一个盘后点「＋ 存当前盘」，以后点一下就能整盘放进任意工程（插在当前盘之后）。</div>`}
      </section>

      <section class="card">
        <h2>圆柱与音量</h2>
        <label class="range-row"><span>层间距</span>
          <input type="range" data-action="spacing" min="60" max="240" step="1" value="${Math.round(state.spacing * 100)}" />
          <span class="range-val">${state.spacing.toFixed(2)}</span>
        </label>
        <label class="range-row"><span>总音量</span>
          <input type="range" data-action="master-volume" min="0" max="100" step="1" value="${Math.round(state.masterVolume * 100)}" />
          <span class="range-val">${Math.round(state.masterVolume * 100)}%</span>
        </label>
      </section>`;

    // ── 右面板 ──
    const trackItems = active.tracks.map((t) => `
        <div class="track-item ${t.id === state.selectedTrackId ? 'active' : ''}" data-action="select-track" data-id="${t.id}">
          <span class="dot" style="background:${t.color || VOICE_COLORS[t.voice]};box-shadow:0 0 8px ${t.color || VOICE_COLORS[t.voice]}"></span>
          <div class="disc-info">
            <div class="disc-name">${esc(t.name)}</div>
            <div class="disc-meta">${t.sampleId ? (t.sampleId.startsWith('tone-') ? '我的音色' : '原声采样') : voiceLabel(t.voice)} · ${t.points.length} 个顶点</div>
          </div>
          <div class="item-ctrls">
            <button class="mini ghost" data-action="toggle-track" data-id="${t.id}" title="${t.visible ? '隐藏这条轨' : '显示这条轨'}">${t.visible ? '◉' : '○'}</button>
            <button class="mini ghost danger" data-action="del-track" data-id="${t.id}" title="删除轨道" ${active.tracks.length <= 1 ? 'disabled' : ''}>✕</button>
          </div>
        </div>`).join('');

    const pickTrackId = track?.id ?? '';
    const voiceOptions = VOICES.map((v) => `<option value="${v.id}" ${track?.voice === v.id ? 'selected' : ''}>${v.label}</option>`).join('');

    this.right.innerHTML = `
      <section class="card">
        <div class="card-head">
          <h2>轨道 <span class="dim">· ${esc(active.name)} 里的多音轨</span></h2>
          <button class="mini" data-action="add-track" title="给当前圆盘加一条轨道">+ 轨道</button>
        </div>
        <div class="track-list">${trackItems}</div>
      </section>

      ${track ? `
      <section class="card">
        <h2>轨道属性 <span class="dim">· ${esc(track.name)}</span></h2>
        <label class="field"><span>名称</span><input type="text" data-action="track-name" data-id="${pickTrackId}" value="${esc(track.name)}" maxlength="24" /></label>
        <div class="grid2">
          ${track.sampleId
            ? (track.sampleId.startsWith('tone-')
              ? `<div class="field"><span>音色 · 我的上传（采样）</span><div class="voice-sample"><span class="vs-name" title="${esc(track.name)}：你上传的音频（采样为前 1 秒内，峰值已归一化）">${esc(track.name)}</span><button class="mini" data-action="preview-sample" data-id="${esc(track.sampleId)}" title="试听这条轨用的音色（你上传的那段音频）">▶ 试听</button></div></div>`
              : `<div class="field"><span>音色 · 原声采样（识别）</span><div class="voice-sample"><span class="vs-name" title="${esc(track.name)}：识别时从原曲截下的这一击">${esc(track.name)}</span><button class="mini" data-action="preview-sample" data-id="${esc(track.sampleId)}" title="试听这条轨用的原声采样（原曲里的那一击）">▶ 试听</button></div></div>`)
            : `<label class="field"><span>音色（播放时触发）</span><select data-action="track-voice" data-id="${pickTrackId}">${voiceOptions}</select></label>`}
          <label class="field check-field"><input type="checkbox" data-action="track-closed" data-id="${pickTrackId}" ${track.closed ? 'checked' : ''} /><span>闭合多边形</span></label>
        </div>
        ${track.sampleId
          ? (track.sampleId.startsWith('tone-')
            ? `<div class="hint" data-hint="voice-color">我的音色轨：<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${track.color};margin:0 4px -1px 0"></span>${esc(track.name)} —— 播放/试听放的是<b>你上传的那段音频</b>（采样：前 1 秒内，峰值已归一化）；双击盘面空白处可加点。音色在左侧「我的音色」里管理。</div>`
            : `<div class="hint" data-hint="voice-color">声音对象轨：<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${track.color};margin:0 4px -1px 0"></span>${esc(track.name)} —— 播放时放的是识别时从<b>分离后的这个声部</b>（鼓/贝斯/其他/人声）里截下的<b>原声采样</b>（不是内置合成音色）；名字是自动起的，可在上面改名。</div>`)
          : `<div class="hint" data-hint="voice-color">颜色跟随音色：<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${VOICE_COLORS[track.voice]};margin:0 4px -1px 0"></span>${voiceLabel(track.voice)} = ${VOICE_COLORS[track.voice]}（换音色会立即试听，颜色与功能环同步变）</div>`}
        <div class="sides-row">
          <span class="sides-label">多边形边数</span>
          <div class="sides-ctrl">
            <button class="btn sm" data-action="sides-minus" title="减少一条边（重排成规则多边形，可撤销）" ${track.points.length <= 2 ? 'disabled' : ''}>− 边</button>
            <span class="sides-val" data-role="sides-val">${track.points.length === 2 && !track.closed ? '线段' : `${track.points.length} 边`}</span>
            <button class="btn sm" data-action="sides-plus" title="增加一条边（重排成规则多边形，可撤销）" ${track.points.length >= active.steps ? 'disabled' : ''}>＋ 边</button>
            <button class="btn sm" data-action="sides-line" title="变成一条穿过圆心的线段（两个对径顶点）" ${track.points.length === 2 && !track.closed ? 'disabled' : ''}>变成线段</button>
          </div>
        </div>
        <label class="range-row"><span>整体旋转</span>
          <input type="range" data-action="track-rotate" min="-180" max="180" step="1" value="0" />
          <span class="range-val" data-role="rotate-val">拖</span>
        </label>
        <div class="btn-row">
          <button class="btn sm" data-action="rotate-deg" data-deg="-15" title="整条轨逆时针转 15°">↺ 15°</button>
          <button class="btn sm" data-action="rotate-deg" data-deg="15" title="整条轨顺时针转 15°">↻ 15°</button>
          <button class="btn sm" data-action="rotate-track" data-delta="-1" title="整条轨逆时针转一步">↺ 1 步</button>
          <button class="btn sm" data-action="rotate-track" data-delta="1" title="整条轨顺时针转一步">↻ 1 步</button>
          <button class="btn sm" data-action="mirror-track" title="左右镜像">⇋ 镜像</button>
          <button class="btn sm" data-action="even-track" title="把现有顶点均匀铺满整圈">✧ 均匀</button>
          <button class="btn sm danger" data-action="clear-track" title="清空这条轨的顶点">清空</button>
        </div>
      </section>` : ''}

      <section class="card tips">
        <h2>怎么玩</h2>
        <ul>
          <li><b>编辑 = 单独一盘；播放 = 圆柱</b>：暂停时只显示当前盘（镜头拉近，上下盘互不遮挡）；点 ▶ 播放时各盘平滑收拢回圆柱，暂停又回到单盘。暂停时点左侧列表或 <kbd>↑</kbd>/<kbd>↓</kbd> 切盘，立即切换。</li>
          <li><b>盘 = 一段时间</b>：按列表顺序播：这一盘走完一圈（这段结束）→ 自动轮到下一盘。低调的扫描光针从段首（正上方）起扫、扫满一圈即换盘；开「跟随播放」时相机跟着滑下去。</li>
          <li><b>一条形状 = 一个功能环</b>：盘里没有装饰环。每加一个形状，就为它画一条功能环（半径 = 该形状的基准圈）+ 多边形 + 顶点。颜色只由音色决定（底鼓橙、军鼓黄、拍手粉、闭镲青、开镲青绿、嗵鼓紫、边击白），不再调色。</li>
          <li><b>拖顶点</b>：左右改时机（吸附步进；<kbd>Alt</kbd> 自由微调），沿功能环往外/往里拨 = 改力度，拨动不会多出音。顶点叠在一起时先点左侧轨道选中它再拖。</li>
          <li><b>多边形边数 / 整体旋转</b>：右侧「− 边 / ＋ 边 / 变成线段」；「整体旋转」拖任意角度或 ±15°；线段两端始终对径。</li>
          <li><b>本盘音量</b>：左侧「本盘音量」只影响这一盘，拖动时会用这一盘的音色即时试听；换音色也会立刻试听。</li>
          <li><b>形状 / 圆盘库</b>：「＋ 存为形状」把当前轨轮廓存进形状库；「＋ 存当前盘」存进圆盘库，点一下整盘放进任意工程。</li>
          <li><b>视角</b>：左键拖空白 = 旋转；<b>右键 / 中键 / Shift+左键拖空白 = 上下平移</b>；滚轮缩放。单盘时双击盘面空白加点、右键顶点删点。</li>
          <li><kbd>空格</kbd> 播放/暂停 · <kbd>↑</kbd>/<kbd>↓</kbd> 切层 · <kbd>Ctrl+Z</kbd>/<kbd>Ctrl+Y</kbd> 撤销/重做</li>
        </ul>
      </section>`;

    this.renderStatus(true);
  }

  private audioLabel(): string {
    if (!this.engine.hasAudio) return '未加载音频 · 手动 BPM';
    return `${this.engine.audioName} · ${this.engine.audioDuration.toFixed(1)}s`;
  }

  /** 同步状态栏与播放按钮（每 ~90ms 调一次即可）。 */
  renderStatus(force = false): void {
    const now = performance.now();
    if (!force && now - this.statusAt < 90) return;
    this.statusAt = now;
    const s = this.store;
    const state = s.state;
    const active = s.activeDisc;
    const playing = this.engine.playing;
    const playBtn = document.getElementById('btn-play') as HTMLButtonElement | null;
    if (playBtn) {
      playBtn.textContent = playing ? '⏸' : '▶';
      playBtn.classList.toggle('playing', playing);
      playBtn.title = playing ? '暂停（空格）' : '播放（空格）';
    }
    const audioName = document.getElementById('audio-name');
    if (audioName) audioName.textContent = this.audioLabel();

    const t = this.engine.time;
    const timeline = buildTimeline(state.discs, state.bpm);
    // 一遍放完（不循环）→ 停在最后一段末尾，状态显示「播完」
    const finished = !playing && timeline.total > 0 && t >= timeline.total - 1e-6;
    const ph0 = playheadAt(t, timeline);
    const ph = finished && state.discs.length
      ? { ...ph0, index: state.discs.length - 1, phase: 1 }
      : ph0;
    const playDisc = state.discs[ph.index];
    const mm = Math.floor(t / 60);
    const ss = Math.floor(t % 60);
    const cs = Math.floor((t % 1) * 100);
    const timeTxt = `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
    this.status.innerHTML = `
      <span class="st-item"><i class="st-dot ${playing ? 'on' : ''}"></i>${playing ? '播放中' : finished ? '播完' : '已暂停'}</span>
      <span class="st-item">⏱ <b class="mono">${timeTxt}</b></span>
      <span class="st-item">播放段 <b>${ph.index + 1}/${state.discs.length}</b>${playDisc ? ` · <b>${esc(playDisc.name)}</b>` : ''} · ${Math.round(ph.phase * 100)}%</span>
      <span class="st-item">编辑盘：<b>${active ? esc(active.name) : '—'}</b>${active ? ` · ${active.tracks.length} 轨` : ''}</span>
      <span class="st-item">${state.bpm} BPM · 一轮 <b>${timeline.total.toFixed(2)}s</b></span>
      <span class="st-item dim">${playing ? '播放视图 · 圆柱' : '编辑视图 · 单盘'} · v0.9</span>`;
  }
}
