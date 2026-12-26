/**
 * 顶部「文件栏」的数据层：跨会话保存的工程文件，按文件夹分类（「我的工程」「识别出来的音乐」）。
 * localStorage['circlegroove.workspace.v1'] = { version: 1, files, activeFileId }；
 * 读取时每个文件的 state 走 sanitizeProject 清洗，坏条目跳过（旧数据平滑兼容）。
 */
import { sanitizeProject } from './persist';
import { sanitizeTone, type Tone } from './tones';
import type { ProjectState } from './types';

export const WORKSPACE_KEY = 'circlegroove.workspace.v1';

export type FolderId = 'manual' | 'analyzed';

export const FOLDERS: { id: FolderId; name: string; icon: string }[] = [
  { id: 'manual', name: '我的工程', icon: '📁' },
  { id: 'analyzed', name: '识别出来的音乐', icon: '🎵' },
];

export interface WorkspaceFile {
  id: string;
  folder: FolderId;
  name: string;
  createdAt: number;
  updatedAt: number;
  source: 'manual' | 'analyzed';
  audioName?: string;
  bpm: number;
  discs: number;
  tracks: number;
  /** 识别摘要一行（几个声音对象 / 置信度 / 耗时）。 */
  note?: string;
  state: ProjectState;
}

export interface Workspace {
  version: 1;
  files: WorkspaceFile[];
  activeFileId: string | null;
  /** v0.9「我的音色」：用户上传的音频（跨工程复用；一条音色 = 一段 PCM + 名字）。 */
  tones: Tone[];
}

export function emptyWorkspace(): Workspace {
  return { version: 1, files: [], activeFileId: null, tones: [] };
}

function isFolder(v: unknown): v is FolderId {
  return v === 'manual' || v === 'analyzed';
}

export function fileStats(state: ProjectState): { bpm: number; discs: number; tracks: number } {
  return { bpm: state.bpm, discs: state.discs.length, tracks: state.discs.reduce((a, d) => a + d.tracks.length, 0) };
}

/** 规范化任意解析结果 → 合法 Workspace（坏文件跳过，activeFileId 失效则置空）。 */
export function sanitizeWorkspace(raw: unknown): Workspace {
  if (!raw || typeof raw !== 'object') return emptyWorkspace();
  const o = raw as Record<string, unknown>;
  const files: WorkspaceFile[] = [];
  const seen = new Set<string>();
  for (const rf of Array.isArray(o.files) ? (o.files as unknown[]) : []) {
    if (!rf || typeof rf !== 'object') continue;
    const f = rf as Record<string, unknown>;
    const id = typeof f.id === 'string' && f.id.length > 0 && f.id.length <= 80 ? f.id : '';
    if (!id || seen.has(id) || !isFolder(f.folder)) continue;
    let state: ProjectState;
    try {
      state = sanitizeProject(f.state);
    } catch {
      continue;
    }
    seen.add(id);
    const st = fileStats(state);
    files.push({
      id,
      folder: f.folder,
      name: typeof f.name === 'string' && f.name.trim() ? f.name.trim().slice(0, 60) : '未命名工程',
      createdAt: typeof f.createdAt === 'number' && Number.isFinite(f.createdAt) ? f.createdAt : Date.now(),
      updatedAt: typeof f.updatedAt === 'number' && Number.isFinite(f.updatedAt) ? f.updatedAt : Date.now(),
      source: f.source === 'analyzed' || f.folder === 'analyzed' ? 'analyzed' : 'manual',
      audioName: typeof f.audioName === 'string' ? f.audioName.slice(0, 120) : undefined,
      bpm: st.bpm,
      discs: st.discs,
      tracks: st.tracks,
      note: typeof f.note === 'string' ? f.note.slice(0, 120) : undefined,
      state,
    });
  }
  const activeFileId = typeof o.activeFileId === 'string' && files.some((f) => f.id === o.activeFileId) ? o.activeFileId : null;
  // 「我的音色」：逐个校验 PCM/时长，坏的/重复的跳过；旧版本没有 tones 字段 → 空数组
  const tones: Tone[] = [];
  const seenTones = new Set<string>();
  for (const rt of Array.isArray(o.tones) ? (o.tones as unknown[]) : []) {
    const t = sanitizeTone(rt);
    if (!t || seenTones.has(t.id)) continue;
    seenTones.add(t.id);
    tones.push(t);
  }
  return { version: 1, files, activeFileId, tones };
}

export function loadWorkspace(): Workspace {
  try {
    const raw = localStorage.getItem(WORKSPACE_KEY);
    if (!raw) return emptyWorkspace();
    return sanitizeWorkspace(JSON.parse(raw));
  } catch {
    return emptyWorkspace();
  }
}

/** 写入 localStorage；失败（配额满 / 被禁用）返回 false。 */
export function saveWorkspace(ws: Workspace): boolean {
  try {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify(ws));
    return true;
  } catch {
    return false;
  }
}

let fileSeq = 0;
export function newFileId(): string {
  fileSeq += 1;
  return `wf-${Date.now().toString(36)}-${fileSeq.toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}

/** 把当前工程存成「我的工程」里的新文件 / 识别结果存进「识别出来的音乐」。 */
export function makeWorkspaceFile(opts: {
  folder: FolderId;
  name: string;
  state: ProjectState;
  source?: 'manual' | 'analyzed';
  audioName?: string;
  note?: string;
  now?: number;
}): WorkspaceFile {
  const now = opts.now ?? Date.now();
  const st = fileStats(opts.state);
  return {
    id: newFileId(),
    folder: opts.folder,
    name: opts.name.trim().slice(0, 60) || '未命名工程',
    createdAt: now,
    updatedAt: now,
    source: opts.source ?? (opts.folder === 'analyzed' ? 'analyzed' : 'manual'),
    audioName: opts.audioName,
    note: opts.note,
    bpm: st.bpm,
    discs: st.discs,
    tracks: st.tracks,
    state: opts.state,
  };
}
