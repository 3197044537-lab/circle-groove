import './style.css';
import { AudioEngine } from './audio/engine';
import { OBJECT_COLORS, buildProjectFromAnalysis, formatClock, type AnalyzerResult, type AnalyzeBuildSummary } from './core/analyze';
import { loadLibrary, saveLibrary, type LibraryData } from './core/library';
import { buildTimeline } from './core/music';
import { loadLocal, parseProject, saveLocal, serializeProject } from './core/persist';
import { base64ToInt16, cutSamplesFromBuffer, int16ToFloat } from './core/samples';
import { getShape, shapeFromPoints } from './core/shapes';
import { detectBeatsFromMono, encodeToneFromBuffer, newToneId, tileBeats, toneNameFromFile, type Tone } from './core/tones';
import type { Disc, GroovePoint, ProjectState } from './core/types';
import { Store, createDefaultProject, uid } from './core/store';
import { FOLDERS, fileStats, loadWorkspace, makeWorkspaceFile, saveWorkspace, type FolderId, type Workspace } from './core/workspace';
import { GrooveScene } from './render/scene3d';
import { Panel } from './ui/panel';

const store = new Store(loadLocal() ?? createDefaultProject());
const engine = new AudioEngine();
engine.soundOn = store.state.soundOn;
engine.volume = store.state.masterVolume;

// 本地素材库（自定义形状 + 圆盘库）：跨工程保留在 localStorage
let library: LibraryData = loadLibrary();
function commitLibrary(): void {
  saveLibrary(library);
  panel?.render();
}
function findAnyShape(id: string) {
  return getShape(id) ?? library.shapes.find((x) => x.id === id);
}

const stage = document.getElementById('stage')!;
const scene = new GrooveScene(stage, store, engine);

let saveTimer: number | null = null;
function scheduleSave(): void {
  if (saveTimer !== null) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveLocal(store.state);
    saveTimer = null;
  }, 250);
}

const toastEl = document.getElementById('toast')!;
let toastTimer = 0;
function toast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2400);
}

function download(name: string, text: string, type = 'application/json'): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1200);
}

function exportProject(): void {
  download('circlegroove-project.json', serializeProject(store.state));
  toast('工程已导出：circlegroove-project.json');
}

// ───────────── 识别音轨（本地 Python 服务：analyzer/）─────────────
type AnalysisNote = { level: 'ok' | 'warn'; title: string; lines: string[] };
let analysisNote: AnalysisNote | null = null;
let generatedState: unknown = null;
let lastAnalysis: { result: AnalyzerResult; summary: AnalyzeBuildSummary; warnings: string[] } | null = null;
let analyzing = false;
let analyzeAbort: AbortController | null = null;
const ANALYZE_API = ((window as unknown as { __CG_ANALYZE_API__?: string }).__CG_ANALYZE_API__) ?? 'http://127.0.0.1:8765';

function setAnalyzeBusy(busy: boolean): void {
  const btn = document.getElementById('btn-analyze') as HTMLButtonElement | null;
  if (!btn) return;
  btn.textContent = busy ? '识别中… 点此取消' : '✦ 识别音轨';
  btn.classList.toggle('busy', busy);
  btn.title = busy ? '正在分析（节拍模型 + 重音频谱）… 再点一次取消，工程不会改动' : '用本地识别服务分析已加载的音频：节拍 + 重音 + 小节线 → 自动设 BPM、按小节分盘、按音色布点';
}

function noteFromAnalysis(result: AnalyzerResult, summary: AnalyzeBuildSummary, warnings: string[]): AnalysisNote {
  const conf = result.confidence ?? {};
  const pc = (v: number | undefined) => `${Math.round((v ?? 0) * 100)}%`;
  const level: 'ok' | 'warn' = warnings.length > 0 || (conf.beat ?? 0) < 0.55 ? 'warn' : 'ok';
  const lines = [
    `BPM ${summary.bpm}（模型估计${typeof result.bpm_raw === 'number' && Math.abs(result.bpm_raw - summary.bpm) > 0.6 ? `，原始 ${result.bpm_raw}` : ''}）· 音长 ${formatClock(result.duration)}`,
    `置信度：节拍 ${pc(conf.beat)} · 小节 ${pc(conf.downbeat)} · 拍点命中率 ${pc(conf.beat_inlier)}`,
    `${summary.discs} 段（每段 ${summary.barsPerDisc} 小节${summary.hasLead ? '，含 1 段前奏' : ''}）· ${summary.tracks} 条音轨 / ${summary.points} 个顶点`,
    summary.objects > 0
      ? `声音对象 ${summary.objects} 种：各自成轨 + 自动命名，播放时用分离后声部里的原声采样（不是内置合成鼓声）`
      : '按内置音色归类（旧结果格式，没有声音对象）',
    summary.objects > 0 ? stemLine(result) : '',
    summary.objects > 0
      ? `击打 / 音头 ${summary.hits} 个 → 落成 ${summary.points} 个顶点（同一盘同一步内重复的合并）；重音检测另计 ${summary.accents} 个`
      : `重音 ${summary.accents} 个：用进轨道 ${summary.usedAccents} · 忽略 ${summary.ignoredAccents}（前奏/静音）`,
  ];
  for (const w of warnings) lines.push(`⚠ ${w}`);
  lines.push('识别结果只是一份初版：可拖顶点微调、Ctrl+Z 撤回整次识别、改 BPM 或删盘。');
  return { level, title: `识别结果 · ${result.model ?? '本地模型'}`, lines: lines.filter((l) => l.length > 0) };
}

/** v0.8：分轨摘要一行——哪些声部被分出来、各自多少条轨、声部能量占比。 */
function stemLine(result: AnalyzerResult): string {
  const objs = result.objects ?? [];
  if (objs.length === 0) return '';
  const by = (s: string) => objs.filter((o) => o.stem === s);
  const parts: string[] = [];
  const drums = by('drums');
  if (drums.length) parts.push(`鼓 ${drums.length} 种（${drums.map((d) => (d.name ?? '?').replace(/^鼓 · /, '')).join('、')}）`);
  if (by('bass').length) parts.push('贝斯 1 条');
  if (by('other').length) parts.push('其他乐器 1 条');
  if (by('vocals').length) parts.push('人声 1 条');
  if (parts.length === 0) return '';
  const share = (result.stats as { stems?: Record<string, number> } | undefined)?.stems;
  const tail = share
    ? ` · 声部能量 鼓 ${Math.round((share.drums ?? 0) * 100)}% / 贝斯 ${Math.round((share.bass ?? 0) * 100)}% / 其他 ${Math.round((share.other ?? 0) * 100)}% / 人声 ${Math.round((share.vocals ?? 0) * 100)}%`
    : '';
  const vocalsNote = share && by('vocals').length === 0 ? ' · 未检出明显人声' : '';
  return `分轨（Demucs）：${parts.join(' + ')}${tail}${vocalsNote}`;
}

async function analyzeAudio(): Promise<void> {
  if (analyzing) {
    analyzeAbort?.abort();
    return;
  }
  const file = engine.sourceFile;
  if (!file) {
    toast('先在顶栏点「♫ 音频」加载一首本地音频（或把音频拖进窗口），再点「识别音轨」');
    return;
  }
  if (engine.playing) {
    engine.pause();
    panel.renderStatus(true);
  }
  analyzing = true;
  const ctrl = new AbortController();
  analyzeAbort = ctrl;
  setAnalyzeBusy(true);
  toast('正在识别：节拍 / 小节线 / 重音 / 声音对象…（再点一次「识别音轨」可取消）');
  try {
    const fd = new FormData();
    fd.append('file', file, file.name);
    const res = await fetch(`${ANALYZE_API}/api/analyze`, { method: 'POST', body: fd, signal: ctrl.signal });
    if (!res.ok) {
      let detail = '';
      try { detail = String(((await res.json()) as { detail?: string }).detail ?? ''); } catch { /* ignore */ }
      throw new Error(detail || `识别服务返回 HTTP ${res.status}`);
    }
    const result = (await res.json()) as AnalyzerResult;
    const built = buildProjectFromAnalysis(result);
    if (!built.state) {
      lastAnalysis = null;
      analysisNote = { level: 'warn', title: '识别完成，但没有自动生成盘', lines: [`${built.reason}`, ...built.warnings.map((w) => `⚠ ${w}`), '当前工程没有被改动。'] };
      panel.render();
      toast(`识别完成但无法自动分盘：${built.reason}`);
      return;
    }
    // v0.8：识别服务已按分离开的声部（鼓/贝斯/伴奏/人声）截好每个轨的原声采样（sample_pcm）→ 直接用；
    // 旧结果（没有 sample_pcm）才回退：从整曲解码缓冲里截代表一击
    const pcmSamples: Record<string, { sr: number; pcm: string }> = {};
    for (const o of result.objects ?? []) {
      if (typeof o.sample_pcm === 'string' && o.sample_pcm.length > 64) pcmSamples[o.id] = { sr: o.sample_sr || 22050, pcm: o.sample_pcm };
    }
    let samples = pcmSamples;
    if (Object.keys(samples).length === 0) {
      const decoded = engine.decodedAudio;
      samples = decoded ? cutSamplesFromBuffer(decoded, built.sampleSpecs) : {};
    }
    if (Object.keys(samples).length > 0) built.state.samples = samples;
    engine.rewind();
    store.replace(built.state);
    generatedState = built.state;
    lastAnalysis = { result, summary: built.summary, warnings: built.warnings };
    analysisNote = noteFromAnalysis(result, built.summary, built.warnings);
    // 文件栏：每次识别都在「识别出来的音乐」文件夹里新开一个文件保存
    addAnalyzedFile(file.name, built.state, built.summary, result);
    panel.render();
    const s = built.summary;
    const conf = result.confidence?.beat ?? 0;
    toast(`识别完成：${s.bpm} BPM · ${s.discs} 段 · ${s.objects} 个声音对象（鼓件/声部）· ${s.hits} 个击打/音头 → ${s.tracks} 条音轨、${s.points} 个顶点 · 置信度 ${Math.round(conf * 100)}% · 已存入「识别出来的音乐」${built.warnings.length ? ' · 有提醒，看左上角' : ''}`);
  } catch (err) {
    const e = err as Error;
    if (e.name === 'AbortError') {
      toast('已取消识别（工程未改动）');
    } else if (/fetch|failed|network|econnrefused|load failed/i.test(e.message)) {
      toast(`连不上识别服务 ${ANALYZE_API}：先在 analyzer 目录运行 start.bat（或 start.ps1）；工程未改动`);
    } else {
      toast(`识别失败：${e.message}（工程未改动）`);
    }
  } finally {
    analyzing = false;
    analyzeAbort = null;
    setAnalyzeBusy(false);
  }
}

// ───────────── 顶部文件栏（我的工程 / 识别出来的音乐）─────────────
let workspace: Workspace = loadWorkspace();
let filebarOpen: FolderId | null = null;
let fileSyncTimer: number | null = null;

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderFilebar(): void {
  const bar = document.getElementById('filebar');
  if (!bar) return;
  const activeFile = workspace.files.find((f) => f.id === workspace.activeFileId) ?? null;
  const folderBtns = FOLDERS.map((fd) => {
    const n = workspace.files.filter((f) => f.folder === fd.id).length;
    return `<button class="fb-folder ${filebarOpen === fd.id ? 'open' : ''}" data-fb-folder="${fd.id}" title="展开 / 收起「${fd.name}」"><span class="fb-ico">${fd.icon}</span>${fd.name}<span class="fb-count">${n}</span></button>`;
  }).join('');
  let list = '';
  if (filebarOpen) {
    const fd = FOLDERS.find((x) => x.id === filebarOpen)!;
    const inFolder = workspace.files.filter((f) => f.folder === fd.id).sort((a, b) => b.updatedAt - a.updatedAt);
    const items = inFolder.map((f) => {
      const d = new Date(f.updatedAt);
      const hm = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      return `<div class="fb-item ${f.id === workspace.activeFileId ? 'active' : ''}" data-fb-open="${f.id}" title="点一下打开这个工程">
          <span class="fb-item-ico">${f.folder === 'analyzed' ? '🎵' : '📁'}</span>
          <span class="fb-item-name">${escHtml(f.name)}</span>
          <span class="fb-item-meta">${f.bpm} BPM · ${f.discs} 段 · ${f.tracks} 轨${f.note ? ` · ${escHtml(f.note)}` : ''}</span>
          <span class="fb-item-time">${hm}</span>
          <button class="mini ghost danger" data-fb-delete="${f.id}" title="从文件栏删除这个文件（不可撤销）">✕</button>
        </div>`;
    }).join('');
    list = `<div class="fb-list" id="filebar-list">
        <div class="fb-list-head">${fd.icon} ${fd.name} <span class="dim">· ${inFolder.length} 个文件</span></div>
        ${items || `<div class="fb-empty">这个文件夹还是空的${fd.id === 'analyzed' ? '：这里是以前的识别结果存档（识别功能已停用，旧记录仍可点开）；现在用顶栏「♫ 上传音色」上传自己的音频做音轨。' : '：调好工程后点右边「＋ 存到我的工程」。'}</div>`}
      </div>`;
  }
  bar.innerHTML = `<div class="fb-row">
      <span class="fb-title">文件</span>
      ${folderBtns}
      <span class="fb-current" data-testid="fb-current">当前：<b>${activeFile ? escHtml(activeFile.name) : '未保存的工程'}</b></span>
      <span class="fb-spacer"></span>
      <button class="fb-save" data-fb-save="1" title="把当前工程存进「我的工程」文件夹（当前是“我的工程”里的文件则更新它；是识别文件则另存一份副本）">＋ 存到我的工程</button>
    </div>${list}`;
}

/** 每次识别都在「识别出来的音乐」文件夹里新建一个文件。 */
function addAnalyzedFile(audioName: string, state: ProjectState, summary: AnalyzeBuildSummary, result: AnalyzerResult): void {
  const base = audioName.replace(/\.[a-z0-9]+$/i, '') || '未命名音频';
  const d = new Date();
  const hm = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const conf = Math.round((result.confidence?.beat ?? 0) * 100);
  const flagged = (result.warnings?.length ?? 0) > 0 || conf < 55;
  const note = `${summary.objects} 个声音对象 · 置信度 ${conf}%${flagged ? ' · ⚠ 有提醒' : ''}${result.cached ? ' · 缓存' : ''}`;
  let name = `${base} · 识别 ${hm}`;
  let n = 2;
  while (workspace.files.some((f) => f.name === name)) name = `${base} · 识别 ${hm} (${n++})`;
  const wf = makeWorkspaceFile({ folder: 'analyzed', name, state, source: 'analyzed', audioName, note });
  workspace.files.unshift(wf);
  workspace.activeFileId = wf.id;
  if (!saveWorkspace(workspace)) toast('文件栏保存失败：浏览器本地存储已满（文件仍可继续编辑；可先删掉一些旧文件）');
  filebarOpen = null;
  renderFilebar();
}

function saveCurrentToManual(): void {
  const st = fileStats(store.state);
  const now = Date.now();
  let f = workspace.files.find((x) => x.id === workspace.activeFileId);
  if (f && f.folder === 'analyzed') f = undefined; // 识别文件 → 另存一份到「我的工程」，不改它
  let saved = true;
  if (f) {
    f.state = store.state;
    f.updatedAt = now;
    f.bpm = st.bpm; f.discs = st.discs; f.tracks = st.tracks;
    saved = saveWorkspace(workspace);
    if (saved) toast(`已更新「我的工程」里的文件：${f.name}`);
  } else {
    const d = new Date(now);
    const name = `工程 ${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    f = makeWorkspaceFile({ folder: 'manual', name, state: store.state, source: 'manual', audioName: engine.audioName || undefined });
    workspace.files.unshift(f);
    workspace.activeFileId = f.id;
    saved = saveWorkspace(workspace);
    if (saved) toast(`已存到「我的工程」：${f.name}`);
  }
  if (!saved) toast('文件保存失败：浏览器本地存储已满（可删除一些旧文件再试）');
  renderFilebar();
}

function openWorkspaceFile(id: string): void {
  const f = workspace.files.find((x) => x.id === id);
  if (!f) return;
  if (engine.playing) { engine.pause(); panel.renderStatus(true); }
  engine.rewind();
  store.replace(structuredClone(f.state));
  workspace.activeFileId = f.id;
  saveWorkspace(workspace);
  filebarOpen = null;
  renderFilebar();
  toast(`已打开「${f.name}」`);
}

function deleteWorkspaceFile(id: string): void {
  const i = workspace.files.findIndex((x) => x.id === id);
  if (i < 0) return;
  const name = workspace.files[i].name;
  workspace.files.splice(i, 1);
  if (workspace.activeFileId === id) workspace.activeFileId = null;
  saveWorkspace(workspace);
  renderFilebar();
  toast(`已从文件栏删除：${name}`);
}

/** 当前工程有归属文件 → 编辑后自动写回该文件（防抖 450ms）。 */
function scheduleActiveFileSync(): void {
  if (fileSyncTimer !== null) window.clearTimeout(fileSyncTimer);
  fileSyncTimer = window.setTimeout(() => {
    fileSyncTimer = null;
    const f = workspace.files.find((x) => x.id === workspace.activeFileId);
    if (!f || f.state === store.state) return;
    f.state = store.state;
    f.updatedAt = Date.now();
    const st = fileStats(store.state);
    f.bpm = st.bpm; f.discs = st.discs; f.tracks = st.tracks;
    saveWorkspace(workspace);
    renderFilebar();
  }, 450);
}

document.getElementById('filebar')?.addEventListener('click', (e) => {
  const t = (e.target as HTMLElement).closest('[data-fb-folder],[data-fb-open],[data-fb-delete],[data-fb-save]') as HTMLElement | null;
  if (!t) return;
  const d = t.dataset;
  if (d.fbFolder) { filebarOpen = filebarOpen === d.fbFolder ? null : (d.fbFolder as FolderId); renderFilebar(); return; }
  if (d.fbSave) { saveCurrentToManual(); return; }
  if (d.fbOpen) { openWorkspaceFile(d.fbOpen); return; }
  if (d.fbDelete) { deleteWorkspaceFile(d.fbDelete); return; }
});

// ───────────── v0.9「我的音色」：用户上传的音频 → 音轨 ─────────────
// 上传的音频（鼓声 / 音效 / 节拍 loop）解码成 22050Hz 单声道 PCM 存进音色库（workspace.tones，跨工程保留）；
// 建轨时把这份 PCM 写进工程 state.samples[toneId]，轨道 sampleId = toneId → 播放/试听放的就是它。
const toneBeats = new Map<string, { times: number[]; strengths: number[]; period: number | null }>();

function toneById(id: string): Tone | undefined {
  return workspace.tones.find((t) => t.id === id);
}

async function importToneFiles(files: File[]): Promise<void> {
  let added = 0;
  const fails: string[] = [];
  for (const file of files) {
    try {
      const buf = await engine.decodeFile(file);
      const enc = encodeToneFromBuffer(buf);
      if (!enc) { fails.push(`${file.name}（全是静音）`); continue; }
      const base = toneNameFromFile(file.name);
      let name = base;
      let k = 2;
      while (workspace.tones.some((t) => t.name === name)) name = `${base} ${k++}`.slice(0, 28);
      const tone: Tone = { id: newToneId(), name, sr: enc.sr, pcm: enc.pcm, duration: enc.duration, originalDuration: enc.originalDuration, createdAt: Date.now() };
      workspace.tones.unshift(tone);
      toneBeats.delete(tone.id);
      added += 1;
    } catch (err) {
      fails.push(`${file.name}（${(err as Error).message || '解码失败'}）`);
    }
  }
  let saved = true;
  if (added > 0) saved = saveWorkspace(workspace);
  if (added > 0) toast(saved ? `已上传 ${added} 个音色 → 点「＋ 建轨 · 自己布点」或「♪ 按它的节拍铺点」` : '音色已加入本会话，但本地存储已满没存下来（刷新会丢）');
  if (fails.length) toast(`有 ${fails.length} 个文件没用上：${fails[0]}${fails.length > 1 ? ' 等' : ''}`);
  panel.render();
}

/** 上传音频的音头（节拍）：按需从保存的 PCM 算一次并缓存（刷新后重新算，结果一致）。 */
function toneBeatsFor(tone: Tone): { times: number[]; strengths: number[]; period: number | null } {
  const cached = toneBeats.get(tone.id);
  if (cached) return cached;
  try {
    const f32 = int16ToFloat(base64ToInt16(tone.pcm));
    const r = detectBeatsFromMono(f32, tone.sr);
    toneBeats.set(tone.id, r);
    return r;
  } catch {
    return { times: [], strengths: [], period: null };
  }
}

/** 把「我的音色」做成当前盘上的一条新轨（可撤销）。beatMode=false → 空轨（用户自己双击盘面加点）；true → 按音频音头循环铺点。 */
function addToneAsTrack(toneId: string, beatMode: boolean): void {
  const tone = toneById(toneId);
  if (!tone) { toast('这个音色已经不在了（可能被删了）'); return; }
  const cur = store.state;
  const disc = cur.discs.find((d) => d.id === cur.activeDiscId);
  if (!disc) return;
  const next = structuredClone(cur) as ProjectState;
  const d = next.discs.find((x) => x.id === disc.id)!;
  next.samples = next.samples ?? {};
  if (!next.samples[tone.id]) next.samples[tone.id] = { sr: tone.sr, pcm: tone.pcm };
  const idx = Math.max(0, workspace.tones.findIndex((t) => t.id === tone.id));
  const color = OBJECT_COLORS[idx % OBJECT_COLORS.length];
  // 采样轨的功能环半径：避开这一盘已用的环位，避免两条环完全重叠
  const usedRings = d.tracks.filter((t) => t.sampleId).map((t) => t.ring ?? 0.85);
  let ring = 0.9;
  for (const cand of [0.9, 0.86, 0.82, 0.78, 0.74, 0.7, 0.94, 0.66]) {
    if (!usedRings.some((r) => Math.abs(r - cand) < 0.012)) { ring = cand; break; }
  }
  let points: GroovePoint[] = [];
  let info = '';
  if (beatMode) {
    const beats = toneBeatsFor(tone);
    const discDur = (disc.beats * 60) / cur.bpm;
    if (beats.times.length >= 2) {
      points = tileBeats(beats.times, beats.strengths, tone.originalDuration, discDur, d.steps);
      info = `按它的 ${beats.times.length} 个音头循环铺点`;
    } else {
      // 没检出明显音头（比如单个鼓声、一个长音）：按每拍 1 个点铺满本盘
      const n = Math.max(1, Math.round(d.beats));
      const stepPerBeat = d.steps / d.beats;
      const m = new Map<number, number>();
      for (let b = 0; b < n; b++) {
        const step = Math.min(d.steps - 1, Math.round(b * stepPerBeat));
        m.set(step, 0.86);
      }
      points = [...m.entries()].sort((a, b2) => a[0] - b2[0]).map(([step, level]) => ({ step, level }));
      info = '没检出明显音头 → 按每拍 1 个点铺满本盘';
    }
  }
  const track = { id: uid('tr'), name: tone.name.slice(0, 24), color, voice: 'none' as const, closed: true, visible: true, points, ring, sampleId: tone.id };
  d.tracks.push(track);
  next.selectedTrackId = track.id;
  store.replace(next);
  if (engine.hasSample(tone.id)) engine.previewSample(tone.id, 0.95);
  toast(beatMode ? `已把「${tone.name}」当节拍：${info} → ${disc.name} 新增 1 条音轨（${points.length} 个顶点）` : `已用「${tone.name}」给 ${disc.name} 加了 1 条空轨 → 双击盘面空白处加点，或用形状/拖动布节拍`);
}

/** 撤销 / 重做：成功后退回“未绑定文件栏文件”的状态（避免把撤销后的旧工程写回覆盖文件栏里的识别文件）。 */
function doHistory(kind: 'undo' | 'redo'): void {
  const ok = kind === 'undo' ? store.undo() : store.redo();
  if (!ok) {
    toast(kind === 'undo' ? '没有可撤销的操作' : '没有可重做的操作');
    return;
  }
  if (workspace.activeFileId) {
    workspace.activeFileId = null;
    saveWorkspace(workspace);
    renderFilebar();
  }
}

/** 空格 / ▶ 按钮：播放 ↔ 暂停。一遍放完后停在末尾，再点播放会从头开始（不循环）。 */
function togglePlayback(): void {
  if (!engine.playing) {
    const total = buildTimeline(store.state.discs, store.state.bpm).total;
    if (total > 0 && engine.time >= total - 0.01) engine.rewind();
  }
  engine.toggle();
  panel.renderStatus(true);
}

const panel = new Panel(store, engine, {
  togglePlay: () => {
    togglePlayback();
  },
  importAudioFile: async (file) => {
    try {
      await engine.loadAudioFile(file);
      toast(`已加载音频：${file.name}（${engine.audioDuration.toFixed(1)}s）`);
      panel.renderStatus(true);
    } catch (err) {
      toast(`音频解码失败：${(err as Error).message}`);
    }
  },
  importProjectFile: async (file) => {
    try {
      const txt = await file.text();
      const next = parseProject(txt);
      store.replace(next);
      workspace.activeFileId = null;
      saveWorkspace(workspace);
      renderFilebar();
      toast('工程已导入（尚未存进文件栏；点「＋ 存到我的工程」保存）');
    } catch (err) {
      toast(`导入失败：${(err as Error).message}`);
    }
  },
  exportProject,
  dropShape: (shapeId, clientX, clientY) => {
    const shape = findAnyShape(shapeId);
    if (!shape) return;
    const target = scene.pickDropTarget(clientX, clientY);
    if (!target) {
      toast('把形状拖到某个圆盘上再松手');
      return;
    }
    const id = store.addShape(target.discId, shape, target.offsetSteps);
    if (id) {
      engine.previewVoice(shape.defaultVoice, store.activeDisc?.volume ?? 0.85);
      const disc = store.state.discs.find((d) => d.id === target.discId);
      toast(`已把「${shape.name}」放进 ${disc?.name ?? '圆盘'}（起点在第 ${Math.round(target.offsetSteps * 10) / 10} 步方向）`);
    }
  },
  getLibrary: () => library,
  previewVoice: (voice, gain) => { engine.previewVoice(voice, gain ?? store.activeDisc?.volume ?? 0.85); },
  saveTrackAsShape: () => {
    const disc = store.activeDisc;
    const track = store.activeTrack;
    if (!disc || !track) return;
    if (track.points.length < 2) {
      toast('这条轨至少要有 2 个顶点才能存为形状');
      return;
    }
    const id = uid('sh');
    const shape = shapeFromPoints(id, `我的形状 ${library.shapes.length + 1}`, disc.steps, track.points, track.closed, track.voice);
    library.shapes.push(shape);
    commitLibrary();
    toast(`已把「${track.name}」存成形状：${shape.name}（${shape.pts?.length ?? 0} 个顶点）`);
  },
  removeCustomShape: (id) => {
    const i = library.shapes.findIndex((s) => s.id === id);
    if (i < 0) return;
    const name = library.shapes[i].name;
    library.shapes.splice(i, 1);
    commitLibrary();
    toast(`已从形状库删除：${name}`);
  },
  saveDiscToLibrary: () => {
    const disc = store.activeDisc;
    if (!disc) return;
    const copy: Disc = structuredClone(disc);
    let base = disc.name;
    let name = base;
    let n = 2;
    while (library.discs.some((d) => d.name === name)) name = `${base} ${n++}`;
    copy.id = uid('lib');
    copy.name = name;
    library.discs.unshift(copy);
    commitLibrary();
    toast(`已把「${name}」存进圆盘库（${disc.tracks.length} 轨 · ${disc.steps} 步 · ${disc.beats} 拍）`);
  },
  addDiscFromLibrary: (id) => {
    const src = library.discs.find((d) => d.id === id);
    if (!src) return;
    store.addDiscCopy(src);
    toast(`已把「${src.name}」整盘加入时间轴（新的一段；改副本不影响库里的原件）`);
  },
  removeLibraryDisc: (id) => {
    const i = library.discs.findIndex((d) => d.id === id);
    if (i < 0) return;
    const name = library.discs[i].name;
    library.discs.splice(i, 1);
    commitLibrary();
    toast(`已从圆盘库删除：${name}`);
  },
  newProject: () => {
    store.replace(createDefaultProject());
    workspace.activeFileId = null;
    saveWorkspace(workspace);
    renderFilebar();
    toast('已新建工程（默认 4 段，未保存到文件栏）');
  },
  // v0.9：识别已停用（入口已从界面移除）；这里只兜底提示，真正的新入口是「我的音色」上传
  analyzeAudio: () => { toast('识别功能已停用（v0.9 起不做自动识别）→ 用顶栏「♫ 上传音色」上传你自己的音频来建音轨'); },
  previewSample: (id) => { engine.previewSample(id, store.activeDisc?.volume ?? 0.85); },
  undo: () => doHistory('undo'),
  redo: () => doHistory('redo'),
  getAnalysisNote: () => null,
  getTones: () => workspace.tones,
  importToneFiles: (files) => { void importToneFiles(files); },
  previewTone: (id) => {
    const t = toneById(id);
    if (t) engine.auditionSample(t.sr, t.pcm, 0.95);
  },
  addToneTrack: (id) => addToneAsTrack(id, false),
  addToneBeatTrack: (id) => addToneAsTrack(id, true),
  removeTone: (id) => {
    const t = toneById(id);
    if (!t) return;
    workspace.tones = workspace.tones.filter((x) => x.id !== id);
    toneBeats.delete(id);
    saveWorkspace(workspace);
    panel.render();
    toast(`已从「我的音色」删除：${t.name}（已建的音轨仍保留它自己的采样）`);
  },
  dismissAnalysisNote: () => { analysisNote = null; panel.render(); },
  help: () => panel.showHelp(),
  toast,
});

store.subscribe(() => {
  engine.setSoundOn(store.state.soundOn);
  engine.setVolume(store.state.masterVolume);
  engine.syncSamples(store.state.samples); // 识别出的原声采样（PCM）→ 解码注册，供采样轨播放/试听
  scene.syncState(store.state);
  // 识别生成的工程一旦被改动/撤销/替换，摘要就不再对应当前工程 → 收起
  if (generatedState && store.state !== generatedState) {
    generatedState = null;
    analysisNote = null;
  }
  if (!panel.suppressed && !store.interacting) panel.render();
  scheduleSave();
  scheduleActiveFileSync(); // 当前工程有归属文件 → 自动写回文件栏
});

panel.render();
renderFilebar();
engine.syncSamples(store.state.samples);

// 状态栏/播放按钮刷新
window.setInterval(() => panel.renderStatus(), 120);

// 快捷键
window.addEventListener('keydown', (e) => {
  const tgt = e.target as HTMLElement | null;
  const typing = !!tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'SELECT' || tgt.tagName === 'TEXTAREA');
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'Escape') { panel.hideHelp(); return; }
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) doHistory('redo'); else doHistory('undo');
    return;
  }
  if (mod && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    doHistory('redo');
    return;
  }
  if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    exportProject();
    return;
  }
  if (typing) return;
  if (e.code === 'Space') {
    e.preventDefault();
    togglePlayback();
  } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    const discs = store.state.discs;
    const i = discs.findIndex((d) => d.id === store.state.activeDiscId);
    const j = e.key === 'ArrowUp' ? i - 1 : i + 1;
    if (j >= 0 && j < discs.length) store.setActiveDisc(discs[j].id);
  }
});

// 拖放：音频文件 → 加载音频；.json → 导入工程
window.addEventListener('dragover', (e) => { e.preventDefault(); });
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (!f) return;
  if (f.name.toLowerCase().endsWith('.json')) {
    try {
      store.replace(parseProject(await f.text()));
      toast('工程已导入');
    } catch (err) {
      toast(`导入失败：${(err as Error).message}`);
    }
  } else if (f.type.startsWith('audio') || /\.(mp3|wav|ogg|m4a|flac|aac)$/i.test(f.name)) {
    try {
      await engine.loadAudioFile(f);
      toast(`已加载音频：${f.name}`);
      panel.renderStatus(true);
    } catch (err) {
      toast(`音频解码失败：${(err as Error).message}`);
    }
  }
});

// 测试/调试句柄
(window as unknown as { __CG__: unknown }).__CG__ = { store, engine, scene, panel, toast, getLibrary: () => library, getWorkspace: () => workspace, renderFilebar };
