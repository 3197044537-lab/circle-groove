"""CircleGroove analyzer.

Two parts, both in this file so the JSON they produce is easy to inspect and cache:
  1. beats / downbeats  -> beat_this (PyTorch, CPU)  -> BPM, beat grid, bar lines
  2. accents (drum hits) -> spectral flux + band energy ratios -> time / strength / guessed voice

CLI:  python analyze.py <audio file> [out.json]
"""
from __future__ import annotations

import json
import math
import os
import sys
import threading
import time
from typing import Any

import numpy as np

ANALYZER_VERSION = "1.3.0"  # 1.3: Demucs 4-stem separation → per-instrument tracks (drums/bass/other/vocals), stem-cut samples
MODEL_NAME = "beat_this final0"

SR = 22050
N_FFT = 2048
HOP = 256
FPS = SR / HOP
# Fixed latency of the spectral-flux peak relative to the real hit time (window fill + attack rise),
# calibrated on synthetic drum hits in tests/synth_120.wav.
ONSET_LATENCY = 0.078
VOICE_NAMES = ("kick", "snare", "clap", "hat", "openhat", "tom", "rim", "none")

_model = None
_model_lock = threading.Lock()


class AnalyzerError(Exception):
    """Expected failure with a message suitable for showing to the user."""


def model_loaded() -> bool:
    return _model is not None


def get_file2beats():
    """Lazily create (and reuse) the beat_this File2Beats predictor."""
    global _model
    if _model is not None:
        return _model
    with _model_lock:
        if _model is None:
            from beat_this.inference import File2Beats

            _model = File2Beats(checkpoint_path="final0", device="cpu", dbn=False)
    return _model


def _read_audio(path: str) -> tuple[np.ndarray, int]:
    """Return (mono float32 waveform, sample rate) at SR."""
    import soundfile as sf

    try:
        data, sr = sf.read(path, dtype="float32", always_2d=True)
    except Exception as exc:  # noqa: BLE001
        raise AnalyzerError(f"无法读取音频文件：{exc}") from exc
    if data.size == 0:
        raise AnalyzerError("音频是空的")
    mono = data.mean(axis=1).astype(np.float32)
    if sr != SR:
        try:
            import soxr

            mono = soxr.resample(mono, sr, SR).astype(np.float32)
        except Exception:  # noqa: BLE001
            from scipy.signal import resample_poly

            g = math.gcd(int(sr), SR)
            mono = resample_poly(mono, SR // g, int(sr) // g).astype(np.float32)
    return mono, SR


def _stft_mag(x: np.ndarray) -> np.ndarray:
    """Magnitude spectrogram with a Hann window. Chunked to keep memory bounded on long songs."""
    win = np.hanning(N_FFT).astype(np.float32)
    view = np.lib.stride_tricks.sliding_window_view(x, N_FFT)[::HOP]
    n_frames = view.shape[0]
    mag = np.empty((n_frames, N_FFT // 2 + 1), dtype=np.float32)
    chunk = 1024
    for s in range(0, n_frames, chunk):
        e = min(n_frames, s + chunk)
        seg = view[s:e] * win
        mag[s:e] = np.abs(np.fft.rfft(seg, axis=1)).astype(np.float32)
    return mag


def _estimate_bpm(beats: np.ndarray) -> tuple[float | None, float | None, float]:
    """Return (bpm folded to 70..180, raw bpm from median IBI, inlier ratio 0..1)."""
    if len(beats) < 3:
        return None, None, 0.0
    ibi = np.diff(beats)
    ibi = ibi[(ibi > 0.05) & (ibi < 4.0)]
    if len(ibi) < 2:
        return None, None, 0.0
    med = float(np.median(ibi))
    if med <= 0:
        return None, None, 0.0
    raw = 60.0 / med
    bpm = raw
    while bpm < 70 and bpm * 2 <= 200:
        bpm *= 2
    while bpm > 180 and bpm / 2 >= 50:
        bpm /= 2
    inlier = float(np.mean(np.abs(ibi / med - 1.0) <= 0.2))
    return round(bpm, 1), round(raw, 1), inlier


def _find_accents(mono: np.ndarray, duration: float) -> list[dict[str, Any]]:
    """Onset detection + rule-based drum voice guess from band energy ratios."""
    from scipy.signal import find_peaks

    if len(mono) < N_FFT + HOP:
        return []
    mag = _stft_mag(mono)
    n_frames = mag.shape[0]
    if n_frames < 4:
        return []
    freqs = np.fft.rfftfreq(N_FFT, 1.0 / SR)
    m_low = (freqs >= 20) & (freqs < 220)
    m_mid = (freqs >= 220) & (freqs < 2400)
    m_high = (freqs >= 2400) & (freqs < 11024)

    # log-compressed positive spectral flux, overall and per band
    lg = np.log1p(mag * 40.0)
    delta = np.diff(lg, axis=0, prepend=lg[:1])
    np.maximum(delta, 0.0, out=delta)
    flux = delta.sum(axis=1, dtype=np.float64)
    b_low = delta[:, m_low].sum(axis=1, dtype=np.float64)
    b_mid = delta[:, m_mid].sum(axis=1, dtype=np.float64)
    b_high = delta[:, m_high].sum(axis=1, dtype=np.float64)
    # absolute band energies (for the drum-voice guess and hat/open-hat decay)
    p_low = (mag[:, m_low] ** 2).sum(axis=1, dtype=np.float64)
    p_mid = (mag[:, m_mid] ** 2).sum(axis=1, dtype=np.float64)
    high_e = (mag[:, m_high] ** 2).sum(axis=1, dtype=np.float64)
    p_high = high_e

    mx = float(flux.max())
    med = float(np.median(flux))
    if mx <= 1e-6:
        return []

    # Each band gets its own scale (p95), so a bright hi-hat cannot drown out a low kick:
    # the three normalized band envelopes are summed, then peaks are picked on the sum.
    def _norm(band: np.ndarray) -> np.ndarray:
        scale = float(np.percentile(band, 95))
        return band / scale if scale > 1e-9 else np.zeros_like(band)

    e_low, e_mid, e_high = _norm(b_low), _norm(b_mid), _norm(b_high)
    total = e_low + e_mid + e_high
    tm = float(np.percentile(total, 95))
    if tm <= 1e-6:
        return []
    distance = max(1, int(round(0.05 * FPS)))
    peaks, _ = find_peaks(total, distance=distance, height=max(0.35 * tm, 0.55), prominence=0.22 * tm)
    if len(peaks) == 0:
        return []
    p95 = max(float(np.percentile(total[peaks], 95)), 1e-6)

    accents: list[dict[str, Any]] = []
    for p in peaks:
        lo = max(0, int(p) - 1)
        hi = min(n_frames, int(p) + 3)
        low_s = float(e_low[lo:hi].max())
        mid_s = float(e_mid[lo:hi].max())
        high_s = float(e_high[lo:hi].max())
        # drum-voice guess uses ABSOLUTE band energy at the hit (kick = low energy dominates,
        # snare = mid energy dominates, hat = high energy dominates)
        low_e = float(p_low[lo:hi].max())
        mid_e = float(p_mid[lo:hi].max())
        high_ev = float(p_high[lo:hi].max())
        tot = low_e + mid_e + high_ev + 1e-12
        low_r, mid_r, high_r = low_e / tot, mid_e / tot, high_ev / tot
        # time of the frame peak + fixed detector latency (window centre + attack rise), calibrated on synthetic hits
        t = (float(p) * HOP) / SR + ONSET_LATENCY
        if t < 0 or t >= duration:
            continue
        strength = float(min(1.0, max(0.0, total[p] / p95)))
        # simple, explainable rule: low energy dominates -> kick; high energy dominates -> hat/openhat; otherwise snare
        voice = "snare"
        if low_r >= 0.5:
            voice = "kick"
        elif high_r >= 0.5:
            # hat vs open-hat: how long does the high band stay above 30% of its peak value?
            e0 = float(high_e[lo:hi].max())
            decay = 0.0
            if e0 > 0:
                k = int(p)
                while k < min(n_frames - 1, int(p) + int(0.6 * FPS)) and high_e[k] > 0.3 * e0:
                    k += 1
                decay = (k - int(p)) / FPS
            voice = "openhat" if decay >= 0.13 else "hat"
        accents.append({
            "time": round(t, 3),
            "strength": round(strength, 3),
            "voice": voice,
            "low": round(low_r, 3),
            "mid": round(mid_r, 3),
            "high": round(high_r, 3),
        })
    return accents


def analyze(path: str) -> dict[str, Any]:
    """Analyze one audio file. Returns the JSON-serializable result (also cached by the HTTP layer)."""
    t0 = time.time()
    mono, sr = _read_audio(path)
    duration = len(mono) / float(sr)
    peak = float(np.max(np.abs(mono))) if len(mono) else 0.0
    rms = float(np.sqrt(np.mean(mono.astype(np.float64) ** 2))) if len(mono) else 0.0
    warnings: list[str] = []
    result: dict[str, Any] = {
        "ok": True,
        "engine": "beat_this+spectral",
        "version": ANALYZER_VERSION,
        "model": MODEL_NAME,
        "duration": round(duration, 3),
        "bpm": None,
        "bpm_raw": None,
        "beats": [],
        "downbeats": [],
        "accents": [],
        "confidence": {"beat": 0.0, "downbeat": 0.0, "beat_inlier": 0.0},
        "warnings": warnings,
        "stats": {"n_beats": 0, "n_downbeats": 0, "n_accents": 0, "voices": {}, "rms": round(rms, 4), "peak": round(peak, 4)},
    }

    if duration < 1.0 or peak < 0.005:
        warnings.append("音频几乎无声或太短，没有找到节拍")
        result["analysis_seconds"] = round(time.time() - t0, 2)
        return result

    accents = _find_accents(mono, duration)
    result["accents"] = accents
    # ---- sound objects: the actual drum voices found in this track (ADTOF transcription; NMF as fallback) ----
    result["objects"] = []
    try:
        import objects as objects_mod

        result["objects"] = objects_mod.discover_objects(path, mono, sr, accents, duration)
        result["stats"]["n_objects"] = len(result["objects"])
        engine = getattr(objects_mod, "LAST_ENGINE", "")
        result["stats"]["objects_engine"] = engine
        if getattr(objects_mod, "LAST_ERROR", None) and engine != "demucs+adtof+onset":
            warnings.append(f"分轨识别不可用（{str(objects_mod.LAST_ERROR)[:140]}），已回退到 {engine}")
        st_share = getattr(objects_mod, "LAST_STEMS", None)
        if st_share:
            result["stats"]["stems"] = st_share
    except Exception as exc:  # noqa: BLE001
        warnings.append(f"声音对象识别失败：{exc}")

    # ---- beats / downbeats (beat_this) ----
    try:
        f2b = get_file2beats()
        beats_raw, down_raw = f2b(path)
        beats = np.sort(np.asarray(beats_raw, dtype=np.float64).reshape(-1))
        downbeats = np.sort(np.asarray(down_raw, dtype=np.float64).reshape(-1))
        beats = beats[(beats >= 0) & (beats <= duration + 0.05)]
        downbeats = downbeats[(downbeats >= 0) & (downbeats <= duration + 0.05)]
        # drop neighbours closer than 60 ms
        def _dedupe(a: np.ndarray) -> np.ndarray:
            out: list[float] = []
            for v in a:
                if not out or v - out[-1] >= 0.06:
                    out.append(float(v))
            return np.asarray(out, dtype=np.float64)

        beats = _dedupe(beats)
        downbeats = _dedupe(downbeats)
        bpm, bpm_raw, inlier = _estimate_bpm(beats)
        result["bpm"] = bpm
        result["bpm_raw"] = bpm_raw
        result["beats"] = [round(float(x), 3) for x in beats]

        if len(beats) < 4 or bpm is None:
            warnings.append("没找到稳定的节拍（拍点太少），自动分段不可用")
            result["downbeats"] = [round(float(x), 3) for x in downbeats]
            result["confidence"]["beat_inlier"] = round(inlier, 2)
        else:
            # stability: coefficient of variation of beat intervals + inlier ratio
            ibi = np.diff(beats)
            ibi = ibi[(ibi > 0.05) & (ibi < 4.0)]
            med = float(np.median(ibi)) if len(ibi) else 0.5
            cv = float(np.std(ibi) / med) if len(ibi) and med > 0 else 1.0
            conf_beat = max(0.0, min(1.0, inlier * (1.0 - min(1.0, cv * 2.2))))
            result["confidence"]["beat"] = round(conf_beat, 2)
            result["confidence"]["beat_inlier"] = round(inlier, 2)
            if cv > 0.20 or inlier < 0.62:
                warnings.append("节拍间隔不太稳定（可能是变速、切歌或自由节奏）——BPM 只是参考，分段请留意")
            elif conf_beat < 0.55:
                warnings.append("节拍清晰度一般，结果仅供参考")
            # bars: use model downbeats when they line up with the beat grid; otherwise every 4 beats
            use_model_down = False
            if len(downbeats) >= 2:
                ratios = np.diff(downbeats) / med
                good = ratios[(ratios > 1.5) & (ratios < 10)]
                if len(good) >= max(1, int(0.5 * len(ratios))):
                    use_model_down = True
            if not use_model_down:
                downbeats = beats[::4]
                warnings.append("小节线由每 4 拍推算（模型没有给出可靠的小节线）")
            result["downbeats"] = [round(float(x), 3) for x in downbeats]
            # downbeat confidence: regularity of bar lengths, scaled by beat confidence
            if len(downbeats) >= 2:
                db = np.diff(downbeats)
                dbm = float(np.median(db))
                db_in = float(np.mean(np.abs(db / dbm - 1.0) <= 0.3)) if dbm > 0 else 0.0
                result["confidence"]["downbeat"] = round(max(0.0, min(1.0, db_in * conf_beat)), 2)
                if use_model_down and db_in < 0.7:
                    warnings.append("小节线间隔不完全规律（变拍子或拼接）；自动分盘可能有一两处错位")
        result["stats"]["n_beats"] = int(len(result["beats"]))
        result["stats"]["n_downbeats"] = int(len(result["downbeats"]))
    except Exception as exc:  # noqa: BLE001
        warnings.append(f"节拍模型失败：{exc}")
        result["ok"] = len(accents) > 0
        result["error"] = str(exc)

    voices: dict[str, int] = {}
    for a in accents:
        voices[a["voice"]] = voices.get(a["voice"], 0) + 1
    result["stats"]["voices"] = voices
    result["stats"]["n_accents"] = len(accents)
    if len(accents) == 0:
        warnings.append("没有检测到明显的鼓点 / 重音")
    result["analysis_seconds"] = round(time.time() - t0, 2)
    return result


def _main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("usage: python analyze.py <audio file> [out.json]")
        return 2
    path = argv[1]
    res = analyze(path)
    if len(argv) >= 3:
        with open(argv[2], "w", encoding="utf-8") as f:
            json.dump(res, f, ensure_ascii=False, indent=1)
        print("wrote", argv[2])
    summary = {k: res.get(k) for k in ("ok", "duration", "bpm", "bpm_raw", "confidence", "warnings", "stats", "analysis_seconds")}
    summary["first_beats"] = res["beats"][:8]
    summary["first_downbeats"] = res["downbeats"][:8]
    summary["first_accents"] = res["accents"][:6]
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(_main(sys.argv))
