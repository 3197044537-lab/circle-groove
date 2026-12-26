/** 播放引擎：AudioContext 时钟（音画同步主时钟）+ 合成鼓声 + 识别采样的原声播放 + 可选本地音频播放。 */
import { base64ToInt16, int16ToFloat } from '../core/samples';
import type { SamplePcm, Voice } from '../core/types';

function makeNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * 1.0);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  return buf;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private drumBus: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private audioBuffer: AudioBuffer | null = null;
  private audioFile: File | null = null;
  private source: AudioBufferSourceNode | null = null;
  private origin = 0;
  private pausedAt = 0;
  private _playing = false;
  soundOn = true;
  volume = 0.7;
  audioName = '';
  audioDuration = 0;
  /** 每次音频加载/卸载自增，UI 用来判断是否需要刷新音频标签。 */
  audioVersion = 0;

  get playing(): boolean { return this._playing; }
  get hasAudio(): boolean { return this.audioBuffer !== null; }
  /** 最近一次加载的原始音频文件（识别服务上传用）。 */
  get sourceFile(): File | null { return this.audioFile; }
  get ctxState(): string { return this.ctx?.state ?? 'none'; }

  /** 逻辑时间（秒）：播放时由 AudioContext 时钟派生；暂停时冻结。 */
  get time(): number {
    if (this._playing && this.ctx) return Math.max(0, this.ctx.currentTime - this.origin);
    return this.pausedAt;
  }

  private ensure(): AudioContext {
    if (!this.ctx) {
      const AC: typeof AudioContext | undefined = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) throw new Error('当前浏览器不支持 Web Audio API');
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume * 0.9;
      this.master.connect(this.ctx.destination);
      this.drumBus = this.ctx.createGain();
      this.drumBus.gain.value = this.soundOn ? 1 : 0;
      this.drumBus.connect(this.master);
      this.noiseBuf = makeNoiseBuffer(this.ctx);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    return this.ctx;
  }

  /** 在用户手势中调用可提前解锁 AudioContext。 */
  unlock(): void {
    try { this.ensure(); } catch { /* ignore */ }
  }

  setSoundOn(v: boolean): void {
    this.soundOn = v;
    if (this.drumBus && this.ctx) this.drumBus.gain.setTargetAtTime(v ? 1 : 0, this.ctx.currentTime, 0.01);
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.volume * 0.9, this.ctx.currentTime, 0.02);
  }

  play(): void {
    const ctx = this.ensure();
    if (this._playing) return;
    this._playing = true;
    this.origin = ctx.currentTime - this.pausedAt;
    if (this.audioBuffer) this.startSourceAt(this.pausedAt);
  }

  pause(): void {
    if (!this._playing) return;
    this.pausedAt = this.time;
    this._playing = false;
    this.stopSource();
  }

  /** 放到时间轴末尾：停止并停在末尾位置（一遍放完直接停，不循环；下一次 play 前由调用方 rewind）。 */
  finishAt(total: number): void {
    if (!this._playing) return;
    this._playing = false;
    this.pausedAt = Math.max(0, total);
    this.stopSource();
  }

  toggle(): boolean {
    if (this._playing) this.pause(); else this.play();
    return this._playing;
  }

  /** 回到 00:00 并停止。 */
  rewind(): void {
    this.pausedAt = 0;
    this.stopSource();
    if (this._playing && this.ctx) {
      this.origin = this.ctx.currentTime;
      if (this.audioBuffer) this.startSourceAt(0);
    }
  }

  private stopSource(): void {
    if (this.source) {
      try { this.source.onended = null; this.source.stop(); } catch { /* 已停止 */ }
      try { this.source.disconnect(); } catch { /* ignore */ }
      this.source = null;
    }
  }

  private startSourceAt(offset: number): void {
    const ctx = this.ctx;
    const buf = this.audioBuffer;
    if (!ctx || !buf || !this.master) return;
    this.stopSource();
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.connect(this.master);
    const off = ((offset % buf.duration) + buf.duration) % buf.duration;
    src.start(0, off);
    this.source = src;
  }

  async loadAudioFile(file: File): Promise<void> {
    const ctx = this.ensure();
    const arr = await file.arrayBuffer();
    const buf = await ctx.decodeAudioData(arr);
    this.audioBuffer = buf;
    this.audioFile = file;
    this.audioName = file.name;
    this.audioDuration = buf.duration;
    this.audioVersion += 1;
    if (this._playing) this.startSourceAt(this.time);
  }

  clearAudio(): void {
    this.stopSource();
    this.audioBuffer = null;
    this.audioFile = null;
    this.audioName = '';
    this.audioDuration = 0;
    this.audioVersion += 1;
  }

  // ───────────── 识别出来的声音对象采样（原声）─────────────
  private sampleBuffers = new Map<string, { key: string; buffer: AudioBuffer }>();
  private readonly samplesVersion = { n: 0 };

  /** 与当前工程的 samples 同步：解码 PCM → AudioBuffer（同一份 PCM 不重复解码）。 */
  syncSamples(map?: Record<string, SamplePcm>): void {
    const want = map ?? {};
    for (const id of [...this.sampleBuffers.keys()]) {
      if (!(id in want)) this.sampleBuffers.delete(id);
    }
    const ids = Object.keys(want);
    this.samplesVersion.n += 1;
    if (ids.length === 0) return;
    let ctx: AudioContext;
    try { ctx = this.ensure(); } catch { return; }
    for (const id of ids) {
      const s = want[id];
      if (!s || typeof s.pcm !== 'string' || s.pcm.length < 64) continue;
      const key = `${s.sr}:${s.pcm.length}:${s.pcm.slice(0, 24)}:${s.pcm.slice(-24)}`;
      const cur = this.sampleBuffers.get(id);
      if (cur && cur.key === key) continue;
      try {
        const i16 = base64ToInt16(s.pcm);
        if (i16.length < 16) continue;
        const f32 = int16ToFloat(i16);
        const buf = ctx.createBuffer(1, f32.length, s.sr);
        buf.getChannelData(0).set(f32);
        this.sampleBuffers.set(id, { key, buffer: buf });
      } catch {
        /* 坏样本：忽略，该轨播放时回退（voice = none → 静音） */
      }
    }
  }

  hasSample(id: string): boolean {
    return this.sampleBuffers.has(id);
  }

  /**
   * 播放一个识别出来的原声采样（截自原曲的那一击）。
   * 返回 false = 没有这个采样（调用方可回退到内置合成音）；返回 true = 已处理（含鼓声关闭时静音）。
   */
  triggerSample(id: string, gain = 0.9, force = false): boolean {
    const s = this.sampleBuffers.get(id);
    if (!s) return false;
    if (!this.soundOn && !force) return true;
    let ctx: AudioContext;
    try { ctx = this.ensure(); } catch { return true; }
    if (!this.drumBus) return true;
    const when = ctx.currentTime + 0.004;
    const src = ctx.createBufferSource();
    src.buffer = s.buffer;
    const g = ctx.createGain();
    g.gain.value = Math.max(0, Math.min(1, gain)) * 0.95;
    src.connect(g).connect(this.drumBus);
    src.start(when);
    return true;
  }

  previewSample(id: string, gain = 0.9): void {
    try { this.ensure(); } catch { return; }
    this.triggerSample(id, gain, true);
  }

  // ───────────── v0.9：用户上传的音频（我的音色）─────────────
  /** 解码用户上传的音频文件（用同一个 AudioContext → 采样率一致）。 */
  async decodeFile(file: File): Promise<AudioBuffer> {
    const ctx = this.ensure();
    const ab = await file.arrayBuffer();
    return await new Promise<AudioBuffer>((resolve, reject) => {
      let settled = false;
      const ok = (b: AudioBuffer) => { if (!settled) { settled = true; resolve(b); } };
      const bad = (e: unknown) => { if (!settled) { settled = true; reject(e instanceof Error ? e : new Error('音频解码失败（文件可能不是浏览器支持的音频格式）')); } };
      try {
        const p = ctx.decodeAudioData(ab, ok, bad);
        if (p && typeof p.then === 'function') p.then(ok, bad);
      } catch (e) {
        bad(e);
      }
    });
  }

  /** 试听一个「我的音色」（还没放进工程也可以）：直接播这份 PCM，不改任何状态。 */
  auditionSample(sr: number, pcm: string, gain = 0.95): boolean {
    let ctx: AudioContext;
    try { ctx = this.ensure(); } catch { return false; }
    if (!this.drumBus) return false;
    try {
      const f32 = int16ToFloat(base64ToInt16(pcm));
      const buf = ctx.createBuffer(1, f32.length, sr);
      buf.getChannelData(0).set(f32);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.value = Math.max(0, Math.min(1, gain));
      src.connect(g).connect(this.drumBus);
      src.start(ctx.currentTime + 0.004);
      return true;
    } catch {
      return false;
    }
  }

  /** 已解码的原始音频缓冲（识别后截取采样用）。 */
  get decodedAudio(): AudioBuffer | null { return this.audioBuffer; }

  /** 试听一个音色：不启动时间线、不受“鼓声”开关影响、不改任何编辑状态。gain 用来体现这一盘的音量。 */
  previewVoice(voice: Voice, gain = 1): void {
    if (voice === 'none') return;
    try { this.ensure(); } catch { return; }
    this.trigger(voice, 0.95 * Math.max(0, Math.min(1, gain)), true);
  }

  /** 触发一个合成鼓声（voice = none 时不发声）。force=true 时忽略“鼓声”开关（用于试听）。 */
  trigger(voice: Voice, level = 0.8, force = false): void {
    if ((!this.soundOn && !force) || voice === 'none') return;
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || !this.drumBus) return;
    const when = ctx.currentTime + 0.003;
    const vel = Math.max(0.05, Math.min(1, level));
    switch (voice) {
      case 'kick': this.kick(when, vel); break;
      case 'snare': this.snare(when, vel); break;
      case 'clap': this.clap(when, vel); break;
      case 'hat': this.hat(when, vel, 0.05, 7000, 0.3); break;
      case 'openhat': this.hat(when, vel, 0.26, 6000, 0.26); break;
      case 'tom': this.tom(when, vel); break;
      case 'rim': this.rim(when, vel); break;
    }
  }

  private kick(when: number, vel: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(155, when);
    osc.frequency.exponentialRampToValueAtTime(44, when + 0.13);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(0.95 * vel, when + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.3);
    osc.connect(g).connect(this.drumBus!);
    osc.start(when);
    osc.stop(when + 0.32);
  }

  private snare(when: number, vel: number): void {
    const ctx = this.ctx!;
    this.noise(when, 0.2 * vel, 1700, 'highpass', 0.17);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(195, when);
    osc.frequency.exponentialRampToValueAtTime(120, when + 0.08);
    g.gain.setValueAtTime(0.42 * vel, when);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.13);
    osc.connect(g).connect(this.drumBus!);
    osc.start(when);
    osc.stop(when + 0.15);
  }

  private clap(when: number, vel: number): void {
    for (let i = 0; i < 3; i++) {
      const t = when + i * 0.012;
      this.noise(t, (i === 2 ? 0.36 : 0.2) * vel, 1400, 'bandpass', i === 2 ? 0.16 : 0.03);
    }
  }

  private hat(when: number, vel: number, decay: number, freq: number, amp: number): void {
    this.noise(when, amp * vel, freq, 'highpass', decay);
  }

  private tom(when: number, vel: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(135, when);
    osc.frequency.exponentialRampToValueAtTime(78, when + 0.16);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(0.7 * vel, when + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.24);
    osc.connect(g).connect(this.drumBus!);
    osc.start(when);
    osc.stop(when + 0.26);
  }

  private rim(when: number, vel: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1650, when);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(0.22 * vel, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.03);
    osc.connect(g).connect(this.drumBus!);
    osc.start(when);
    osc.stop(when + 0.04);
  }

  private noise(when: number, amp: number, freq: number, type: BiquadFilterType, decay: number): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf!;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = 0.8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.0002, amp), when);
    g.gain.exponentialRampToValueAtTime(0.0001, when + decay);
    src.connect(filter).connect(g).connect(this.drumBus!);
    src.start(when);
    src.stop(when + decay + 0.02);
  }
}
