"""Sound-object discovery for CircleGroove (v0.7: NMF source decomposition).

Why not simple clustering of hits (v0.6)?  When a kick and a hi-hat sound at the same time, the snippet around
that onset contains BOTH sounds; clustering such mixed snippets produces objects like "snare+hat" instead of
separate drum voices.  Here we instead factorise the whole track's mel spectrogram:

        V (n_mels x n_frames)  ≈  W (n_mels x r) @ H (r x n_frames)

Each column of W is the spectral "shape" of one repeating sound and the matching row of H tells when that
sound is active.  A kick and a hat hit at the same time land in different components, so they ARE separated.
Every component with enough energy/peaks becomes a sound object:

    hits      = peaks of its activation H[k] (time + relative strength)
    name      = auto-generated from the shape of W[k] (low/mid/high share, centroid, decay, flatness) + letter
    sample    = the strongest hit → the frontend slices that moment out of the original audio as its voice

Runs on CPU with numpy only (KL-divergence NMF, multiple random restarts, a few seconds for a song).
"""
from __future__ import annotations

import math
from typing import Any

import numpy as np
from scipy.signal import find_peaks

SR = 22050
N_FFT = 2048
HOP = 320
N_MELS = 64
ITERS = 220
RESTARTS = 3
# peak position of an NMF activation relative to the real hit time (calibrated on synthetic hits)
TIME_OFFSET = 0.0
_EPS = 1e-9
_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"


def _hz_to_mel(hz: np.ndarray | float) -> np.ndarray:
    return 2595.0 * np.log10(1.0 + np.asarray(hz, dtype=np.float64) / 700.0)


def _mel_to_hz(mel: np.ndarray) -> np.ndarray:
    return 700.0 * (10.0 ** (mel / 2595.0) - 1.0)


def _mel_filterbank(n_mels: int = N_MELS, fmin: float = 30.0, fmax: float = 11000.0) -> tuple[np.ndarray, np.ndarray]:
    n_bins = N_FFT // 2 + 1
    freqs = np.fft.rfftfreq(N_FFT, 1.0 / SR)
    mels = np.linspace(_hz_to_mel(fmin), _hz_to_mel(fmax), n_mels + 2)
    hz = _mel_to_hz(mels)
    fb = np.zeros((n_mels, n_bins), dtype=np.float32)
    for m in range(n_mels):
        lo, ce, hi = hz[m], hz[m + 1], hz[m + 2]
        up = (freqs - lo) / max(1e-9, ce - lo)
        down = (hi - freqs) / max(1e-9, hi - ce)
        fb[m] = np.maximum(0.0, np.minimum(up, down)).astype(np.float32)
    centers = hz[1:n_mels + 1]
    return fb, centers


_FB, _MEL_HZ = _mel_filterbank()


def _mel_spectrogram(mono: np.ndarray) -> np.ndarray:
    """Amplitude mel spectrogram (n_mels x n_frames) of the whole track."""
    win = np.hanning(N_FFT).astype(np.float32)
    if len(mono) < N_FFT:
        mono = np.pad(mono, (0, N_FFT - len(mono)))
    view = np.lib.stride_tricks.sliding_window_view(mono, N_FFT)[::HOP]
    n = view.shape[0]
    V = np.empty((N_MELS, n), dtype=np.float32)
    chunk = 1024
    for s in range(0, n, chunk):
        e = min(n, s + chunk)
        mag = np.abs(np.fft.rfft(view[s:e] * win, axis=1)).astype(np.float32)  # (frames, bins)
        V[:, s:e] = _FB @ mag.T
    return V


def _nmf_kl(V: np.ndarray, r: int, iters: int, seed: int) -> tuple[np.ndarray, np.ndarray, float]:
    """KL-divergence NMF with multiplicative updates, random init (seeded)."""
    rng = np.random.default_rng(seed)
    n_mels, n_frames = V.shape
    avg = float(V.mean()) + _EPS
    W = (rng.gamma(2.0, 0.5, size=(n_mels, r)) * avg + avg * 0.1).astype(np.float32)
    H = (rng.gamma(2.0, 0.5, size=(r, n_frames)) * avg + avg * 0.1).astype(np.float32)
    Wsum = np.full((r, 1), avg * 0.2, dtype=np.float32)
    for _ in range(iters):
        WH = W @ H + _EPS
        H *= (W.T @ (V / WH)) / (W.sum(axis=0)[:, None] + _EPS)
        WH = W @ H + _EPS
        W *= ((V / WH) @ H.T) / (H.sum(axis=1)[None, :] + _EPS)
    WH = W @ H + _EPS
    kl = float(np.sum(V * np.log(V / WH) - V + WH)) / float(n_mels * n_frames)
    return W, H, kl


def _merge_similar(W: np.ndarray, H: np.ndarray, cos_thr: float = 0.90) -> tuple[np.ndarray, np.ndarray]:
    """Two components whose spectral bases look (almost) the same are one sound → sum their activations."""
    Wn = W / (np.linalg.norm(W, axis=0, keepdims=True) + _EPS)
    r = W.shape[1]
    alive = [True] * r
    for i in range(r):
        if not alive[i]:
            continue
        for j in range(i + 1, r):
            if not alive[j]:
                continue
            cos = float(np.dot(Wn[:, i], Wn[:, j]))
            if cos >= cos_thr:
                # merge j into i: weighted activation sum, keep the louder base shape
                H[i] = H[i] + H[j]
                alive[j] = False
    keep = [i for i in range(r) if alive[i]]
    return W[:, keep], H[keep]


def _role(low: float, mid: float, high: float, centroid: float, decay: float, flat: float) -> str:
    if low >= 0.55 and centroid < 600:
        return "深沉低频重击" if decay >= 0.14 else "厚重低频撞击"
    if high >= 0.55:
        if decay >= 0.18:
            return "长鸣高频镲音"
        if flat >= 0.08:
            return "明亮金属泛光"
        return "清脆高频短音"
    if low >= 0.3 and high >= 0.22:
        return "宽频爆响"
    if mid >= 0.45:
        return "中频长响" if decay >= 0.18 else "短促中频敲击"
    if low >= 0.25 and mid >= 0.25:
        return "中低音鼓击"
    if high >= 0.35:
        return "细碎高频音"
    return "混合击打"


def _decay_from_H(h: np.ndarray, peaks: np.ndarray, fps: float) -> float:
    """Average decay time (peak → 30%) of this component's strongest hits."""
    if len(peaks) == 0:
        return 0.05
    order = peaks[np.argsort(h[peaks])[::-1]][:5]
    span = int(round(0.6 * fps))
    decays: list[float] = []
    for p in order:
        seg = h[p:p + span].astype(np.float64)
        if len(seg) < 2:
            continue
        seg = seg / (seg[0] + _EPS)
        below = np.where(seg < 0.3)[0]
        d = float(below[0]) / fps if len(below) else 0.6
        decays.append(d)
    return float(np.mean(decays)) if decays else 0.05


def _pick_hits(h: np.ndarray, fps: float) -> tuple[np.ndarray, np.ndarray]:
    """Peaks of an activation row → (frame indices, strengths 0..1)."""
    p97 = float(np.percentile(h, 97))
    if p97 <= 1e-7:
        return np.array([], dtype=np.int64), np.array([], dtype=np.float64)
    peaks, _ = find_peaks(h, height=0.10 * p97, prominence=0.06 * p97, distance=max(1, int(round(0.06 * fps))))
    if len(peaks) == 0:
        return peaks.astype(np.int64), np.array([], dtype=np.float64)
    heights = h[peaks].astype(np.float64)
    p_hi = max(1e-9, float(np.percentile(heights, 97)))
    strength = np.clip(heights / p_hi, 0.0, 1.0)
    return peaks.astype(np.int64), strength


def discover_objects_nmf(mono: np.ndarray, sr: int, accents: list[dict[str, Any]], duration: float) -> list[dict[str, Any]]:
    """Fallback: NMF-decompose the track into repeating sound objects. `accents` is accepted for API compatibility."""
    if len(mono) < N_FFT + HOP * 8 or duration < 0.8:
        return []
    V = _mel_spectrogram(mono.astype(np.float32))
    n_frames = V.shape[1]
    if n_frames < 16:
        return []
    scale = float(V.mean()) + _EPS
    Vn = V / scale
    # rank: more distinct sounds in longer / busier tracks
    r = 8 if duration < 30 else 10 if duration < 90 else 12
    r = min(r, max(2, n_frames // 20))
    best: tuple[np.ndarray, np.ndarray, float] | None = None
    for seed in range(RESTARTS):
        W, H, kl = _nmf_kl(Vn, r, ITERS, seed * 17 + 3)
        if best is None or kl < best[2]:
            best = (W, H, kl)
    assert best is not None
    W, H, _kl = best
    # put activations back on the un-normalised scale for energy accounting
    H = H * scale
    W, H = _merge_similar(W, H, cos_thr=0.90)
    fps = SR / HOP
    total_energy = float(H.sum()) + _EPS
    energy_share = H.sum(axis=1) / total_energy

    raw: list[dict[str, Any]] = []
    for k in range(H.shape[0]):
        h = H[k].astype(np.float64)
        peaks, strengths = _pick_hits(h, fps)
        if len(peaks) == 0:
            continue
        # drop tiny noise components (< 1.2% of the total activation energy)
        if energy_share[k] < 0.012:
            continue
        times = (peaks.astype(np.float64) * HOP + N_FFT * 0.5) / SR + TIME_OFFSET
        valid = (times >= 0) & (times < duration)
        peaks, strengths, times = peaks[valid], strengths[valid], times[valid]
        if len(times) == 0:
            continue
        # merge detections closer than 45 ms (same hit counted twice)
        keep_t: list[float] = []
        keep_s: list[float] = []
        for t, s in zip(times.tolist(), strengths.tolist()):
            if keep_t and t - keep_t[-1] < 0.045:
                if s > keep_s[-1]:
                    keep_s[-1] = s
                continue
            keep_t.append(t)
            keep_s.append(s)
        # timbre from the base spectrum W[:, k] (energy ∝ amplitude²)
        w2 = (W[:, k].astype(np.float64) ** 2) + _EPS
        tot = float(w2.sum())
        low = float(w2[_MEL_HZ < 220].sum() / tot)
        mid = float(w2[(_MEL_HZ >= 220) & (_MEL_HZ < 2400)].sum() / tot)
        high = float(w2[_MEL_HZ >= 2400].sum() / tot)
        centroid = float((w2 * _MEL_HZ).sum() / tot)
        flat = float(math.exp(float(np.mean(np.log(w2)))) / float(np.mean(w2)))
        decay = _decay_from_H(h, peaks, fps)
        role = _role(low, mid, high, centroid, decay, flat)
        # representative hit: the strongest one (its sample will be sliced out of the original audio)
        bi = int(np.argmax(strengths))
        rep_t = float(keep_t[bi])
        start = round(max(0.0, rep_t - 0.035), 3)
        dur = round(min(0.30, max(0.12, duration - start)), 3)
        raw.append({
            "role": role,
            "hits": [{"time": round(t, 3), "strength": round(s, 3)} for t, s in zip(keep_t, keep_s)],
            "sample": {"start": start, "duration": dur, "source_time": round(rep_t, 3), "strength": round(float(keep_s[bi]), 3)},
            "desc": f"质心约 {int(round(centroid))} Hz · 衰减 {decay:.2f}s · 低频 {low*100:.0f}% / 高频 {high*100:.0f}% · 击打 {len(keep_t)} 次",
            "features": {
                "centroid_hz": round(centroid, 1), "decay_seconds": round(decay, 3),
                "low": round(low, 3), "mid": round(mid, 3), "high": round(high, 3), "flatness": round(flat, 4),
                "energy_share": round(float(energy_share[k]), 4),
            },
        })
    # biggest / busiest objects become A, B, C...
    raw.sort(key=lambda o: (-len(o["hits"]), -o["features"]["energy_share"]))
    raw = raw[:14]
    objects: list[dict[str, Any]] = []
    for ci, o in enumerate(raw):
        letter = _LETTERS[ci] if ci < len(_LETTERS) else str(ci + 1)
        objects.append({
            "id": f"obj-{ci}",
            "letter": letter,
            "role": o["role"],
            "name": f"{o['role']} {letter}",
            "count": len(o["hits"]),
            "hits": o["hits"],
            "sample": o["sample"],
            "desc": o["desc"],
            "features": o["features"],
        })
    return objects


# ─────────────────────────── v0.8: ADTOF drum transcription (primary) ───────────────────────────
# ADTOF (Zehren et al.; PyTorch port by xavriley) is a frame-RNN trained on real music recordings.
# It outputs GM drum notes: 35/36 kick, 38/40 snare, 47 low-mid tom, 42 closed hi-hat, 49 crash/cymbal.
# Result: the actual drum voices with every single hit (overlapping hits stay on separate voices).
LAST_ENGINE = "nmf"
LAST_ERROR: str | None = None

# GM pitch → (display name in Chinese, role words used for the ring radius on the wheel)
_ADTOF_DRUMS: dict[int, tuple[str, str]] = {
    35: ("底鼓", "低沉底鼓"),
    36: ("底鼓", "低沉底鼓"),
    38: ("军鼓", "中频军鼓"),
    40: ("军鼓", "中频军鼓"),
    47: ("中嗵鼓", "中低嗵鼓"),
    45: ("低嗵鼓", "中低嗵鼓"),
    48: ("高嗵鼓", "中低嗵鼓"),
    42: ("闭镲", "高频短促闭镲"),
    44: ("踩镲踏板", "高频短促闭镲"),
    49: ("吊镲", "高频长鸣吊镲"),
    51: ("叮叮镲", "高频长鸣吊镲"),
    52: ("中国镲", "高频长鸣吊镲"),
}


def _objects_from_adtof(path: str, duration: float) -> list[dict[str, Any]]:
    import os
    import tempfile

    import pretty_midi
    from adtof_pytorch import transcribe_to_midi

    fd, midi_path = tempfile.mkstemp(prefix="cg_adtof_", suffix=".mid")
    os.close(fd)
    try:
        transcribe_to_midi(path, midi_path, device="cpu")
        pm = pretty_midi.PrettyMIDI(midi_path)
    finally:
        try:
            os.unlink(midi_path)
        except OSError:
            pass

    by_pitch: dict[int, list[tuple[float, float]]] = {}
    for inst in pm.instruments:
        for n in inst.notes:
            t = float(n.start)
            if not (0.0 <= t < duration + 0.05):
                continue
            vel = float(n.velocity) / 127.0
            by_pitch.setdefault(int(n.pitch), []).append((t, max(0.08, min(1.0, vel))))

    raw: list[dict[str, Any]] = []
    for pitch, lst in by_pitch.items():
        lst.sort()
        # merge duplicate detections of the same drum closer than 35 ms
        hits: list[list[float]] = []
        for t, v in lst:
            if hits and t - hits[-1][0] < 0.035:
                if v > hits[-1][1]:
                    hits[-1][1] = v
                continue
            hits.append([t, v])
        if not hits:
            continue
        cn, role = _ADTOF_DRUMS.get(pitch, (f"鼓件 M{pitch}", "混合击打"))
        vels = [v for _, v in hits]
        # representative hit: the strongest (ties → the one closest to the middle of the song for variety)
        vmax = max(vels)
        tied = [i for i, v in enumerate(vels) if v >= vmax - 1e-9]
        bi = tied[len(tied) // 2]
        rep_t = float(hits[bi][0])
        start = round(max(0.0, rep_t - 0.035), 3)
        sdur = round(min(0.30, max(0.12, duration - start)), 3)
        raw.append({
            "pitch": pitch,
            "name_cn": cn,
            "role": role,
            "hits": [{"time": round(float(t), 3), "strength": round(float(v), 3)} for t, v in hits],
            "sample": {"start": start, "duration": sdur, "source_time": round(rep_t, 3), "strength": round(float(hits[bi][1]), 3)},
            "desc": f"ADTOF 鼓件转写 · GM {pitch} · {len(hits)} 次击打 · 平均力度 {sum(vels)/len(vels):.2f}",
            "features": {"pitch": pitch, "hits": len(hits), "velocity_mean": round(sum(vels) / len(vels), 3)},
        })
    if not raw:
        return []
    raw.sort(key=lambda o: (-len(o["hits"]), o["pitch"]))
    objects: list[dict[str, Any]] = []
    used_names: set[str] = set()
    for ci, o in enumerate(raw):
        letter = _LETTERS[ci] if ci < len(_LETTERS) else str(ci + 1)
        name = o["name_cn"] if o["name_cn"] not in used_names else f"{o['name_cn']} {letter}"
        used_names.add(name)
        objects.append({
            "id": f"obj-{ci}",
            "letter": letter,
            "role": o["role"],
            "name": name,
            "count": len(o["hits"]),
            "hits": o["hits"],
            "sample": o["sample"],
            "desc": o["desc"],
            "features": o["features"],
        })
    return objects


def _apply_accent_strength(objs: list[dict[str, Any]], accents: list[dict[str, Any]]) -> None:
    """ADTOF emits a flat velocity; borrow the measured spectral-flux accent strength for the hit's level."""
    if not accents:
        return
    a_t = np.array([float(a["time"]) for a in accents], dtype=np.float64)
    a_s = np.array([float(a.get("strength", 0.6)) for a in accents], dtype=np.float64)
    for o in objs:
        for h in o["hits"]:
            j = int(np.argmin(np.abs(a_t - float(h["time"]))))
            if abs(float(a_t[j]) - float(h["time"])) <= 0.045:
                h["strength"] = round(float(np.clip(0.25 * float(h["strength"]) / 0.79 + 0.75 * float(a_s[j]), 0.05, 1.0)), 3)
        o["features"]["strength_mean"] = round(float(np.mean([float(h["strength"]) for h in o["hits"]])), 3) if o["hits"] else 0.0


def discover_objects(path: str, mono: np.ndarray, sr: int, accents: list[dict[str, Any]], duration: float) -> list[dict[str, Any]]:
    """Primary: ADTOF drum-voice transcription (each hit kept). Fallback: NMF decomposition."""
    global LAST_ENGINE, LAST_ERROR
    try:
        objs = _objects_from_adtof(path, duration)
        if objs:
            _apply_accent_strength(objs, accents)
            LAST_ENGINE = "adtof"
            LAST_ERROR = None
            return objs
        LAST_ENGINE = "adtof-empty"
    except Exception as exc:  # noqa: BLE001
        LAST_ERROR = f"{type(exc).__name__}: {exc}"
    LAST_ENGINE = "nmf"
    return discover_objects_nmf(mono, sr, accents, duration)


# ─────────────────────────── v0.8: full-mix instrument separation (Demucs) ───────────────────────────
# Stage 1: htdemucs splits the mix into drums / bass / other / vocals.
# Stage 2: each stem is analysed on its own: drums → ADTOF drum voices; melodic stems → onset (音头) events.
# Every object also carries its own PCM sample cut from ITS stem (so playback has no cross-instrument bleed).
LAST_STEMS: dict[str, float] | None = None
_STEM_SR = 22050


def _pcm16_b64(mono: np.ndarray, sr: int, start: float, dur: float) -> tuple[str | None, int | None]:
    import base64

    i0 = max(0, int(round(start * sr)))
    n = max(64, int(round(dur * sr)))
    seg = np.asarray(mono[i0:i0 + n], dtype=np.float32)
    if len(seg) < 64:
        return None, None
    peak = float(np.max(np.abs(seg)))
    if peak > 1e-6:
        seg = seg * (0.9 / max(peak, 1e-6))
    pcm = np.clip(np.round(seg * 32767.0), -32768, 32767).astype("<i2")
    return base64.b64encode(pcm.tobytes()).decode("ascii"), sr


def _onset_events(x: np.ndarray, sr: int, min_gap: float = 0.10, max_events: int = 600) -> tuple[list[float], list[float]]:
    """Onset (attack) events of a melodic stem: log-spectral-flux peaks with an energy gate."""
    from scipy.signal import find_peaks

    win, hop = 1024, 256
    if len(x) < win + hop * 4:
        return [], []
    nfr = 1 + (len(x) - win) // hop
    view = np.lib.stride_tricks.sliding_window_view(x, win)[::hop]
    w = np.hanning(win).astype(np.float32)
    flux = np.empty(nfr, dtype=np.float64)
    energy = np.empty(nfr, dtype=np.float64)
    prev = None
    chunk = 1024
    for s in range(0, nfr, chunk):
        e = min(nfr, s + chunk)
        mag = np.abs(np.fft.rfft(view[s:e] * w, axis=1)).astype(np.float32)
        lg = np.log1p(mag * 60.0)
        energy[s:e] = (mag.astype(np.float64) ** 2).sum(axis=1)
        d = np.diff(lg, axis=0, prepend=(prev[None, :] if prev is not None else lg[:1]))
        flux[s:e] = np.maximum(d, 0).sum(axis=1)
        prev = lg[-1]
    fps = sr / hop
    p97 = float(np.percentile(flux, 97)) + 1e-12
    peaks, _ = find_peaks(flux, height=0.20 * p97, prominence=0.10 * p97, distance=max(1, int(round(min_gap * fps))))
    if len(peaks) == 0:
        return [], []
    # energy gate: skip peaks in silence (frame energy must exceed 4% of its 97th percentile)
    e97 = float(np.percentile(energy, 97)) + 1e-12
    keep = [int(p) for p in peaks if energy[p] >= 0.02 * e97]
    if not keep:
        return [], []
    if len(keep) > max_events:
        order = np.argsort(flux[keep])[::-1][:max_events]
        keep = sorted(int(keep[i]) for i in order)
    vals = flux[keep].astype(np.float64)
    hi = max(1e-9, float(np.percentile(vals, 95)))
    strength = np.clip(vals / hi, 0.0, 1.0)
    times = [(int(p) * hop + win * 0.5) / sr for p in keep]
    return [float(t) for t in times], [float(s) for s in strength]


def _objects_from_stems(path: str, duration: float) -> tuple[list[dict[str, Any]], dict[str, float]]:
    import os
    import tempfile

    import soundfile as sf

    import stems as stems_mod

    stems = stems_mod.separate(path)
    if not stems:
        return [], {}
    rms = {k: float(np.sqrt(np.mean(v.astype(np.float64) ** 2))) for k, v in stems.items()}
    tot = sum(rms.values()) + 1e-12
    share = {k: round(rms[k] / tot, 4) for k in rms}
    objs: list[dict[str, Any]] = []

    # ---- drum stem → ADTOF drum voices ----
    drums = stems.get("drums")
    if drums is not None and rms.get("drums", 0.0) > 0.004 and share.get("drums", 0.0) >= 0.06:
        fd, tmp = tempfile.mkstemp(prefix="cg_drums_", suffix=".wav")
        os.close(fd)
        try:
            sf.write(tmp, np.clip(drums, -1, 1), _STEM_SR, subtype="PCM_16")
            d_objs = _objects_from_adtof(tmp, duration)
        finally:
            try:
                os.unlink(tmp)
            except OSError:
                pass
        for o in d_objs:
            o["name"] = "鼓 · " + o["name"]
            o["stem"] = "drums"
            o["desc"] = f"鼓件转写（Demucs 鼓声部）· {o['count']} 次击打 · GM {o.get('features', {}).get('pitch', '?')}"
            o.setdefault("features", {})["stem_share"] = share["drums"]
            o["features"]["stem"] = "drums"
            objs.append(o)

    # ---- melodic / harmonic stems → onset (音头) events ----
    for stem, label, role, min_share, min_rms in (
        ("bass", "贝斯", "中低贝斯", 0.045, 0.003),
        ("other", "伴奏 · 其他乐器", "中频伴奏", 0.045, 0.003),
        ("vocals", "人声", "中频人声", 0.12, 0.004),
    ):
        x = stems.get(stem)
        if x is None or rms.get(stem, 0.0) < min_rms or share.get(stem, 0.0) < min_share:
            continue
        times, strength = _onset_events(x, _STEM_SR)
        if not times:
            continue
        bi = int(np.argmax(strength))
        rep_t = float(times[bi])
        start = round(max(0.0, rep_t - 0.035), 3)
        sdur = round(min(0.30, max(0.12, duration - start)), 3)
        hits = [{"time": round(float(t), 3), "strength": round(float(s), 3)} for t, s in zip(times, strength)]
        objs.append({
            "role": role,
            "name": label,
            "stem": stem,
            "hits": hits,
            "sample": {"start": start, "duration": sdur, "source_time": round(rep_t, 3), "strength": round(float(strength[bi]), 3)},
            "desc": f"{label}（Demucs {stem} 声部）· 起音检测 {len(hits)} 个音头 · 声部能量占比 {share[stem]*100:.1f}%",
            "features": {"stem": stem, "stem_share": share[stem], "hits": len(hits), "rms": round(rms[stem], 5)},
        })

    # assign ids / letters (drums first, then bass → other → vocals, as added) and cut each sample from its own stem
    for ci, o in enumerate(objs):
        letter = _LETTERS[ci] if ci < len(_LETTERS) else str(ci + 1)
        o["id"] = f"obj-{ci}"
        o["letter"] = letter
        o["count"] = len(o["hits"])
        x = stems.get(o["stem"])
        if x is not None:
            pcm, ssr = _pcm16_b64(x, _STEM_SR, o["sample"]["start"], o["sample"]["duration"])
            if pcm:
                o["sample_pcm"] = pcm
                o["sample_sr"] = ssr
    return objs, share


def discover_objects(path: str, mono: np.ndarray, sr: int, accents: list[dict[str, Any]], duration: float) -> list[dict[str, Any]]:
    """v0.8 pipeline: Demucs stems → per-stem analysis (ADTOF on drums, onsets on melodic stems).
    Falls back to whole-mix ADTOF (v0.7) and then NMF (v0.6) if separation is unavailable."""
    global LAST_ENGINE, LAST_ERROR, LAST_STEMS
    LAST_STEMS = None
    try:
        objs, share = _objects_from_stems(path, duration)
        if objs:
            LAST_ENGINE = "demucs+adtof+onset"
            LAST_ERROR = None
            LAST_STEMS = share
            return objs
    except Exception as exc:  # noqa: BLE001
        LAST_ERROR = f"{type(exc).__name__}: {exc}"
    try:
        objs = _objects_from_adtof(path, duration)
        if objs:
            _apply_accent_strength(objs, accents)
            LAST_ENGINE = "adtof"
            return objs
    except Exception as exc:  # noqa: BLE001
        LAST_ERROR = (LAST_ERROR or "") + f" | adtof: {exc}"
    LAST_ENGINE = "nmf"
    return discover_objects_nmf(mono, sr, accents, duration)
