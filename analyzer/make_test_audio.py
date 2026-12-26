"""Synthesize a drum loop with known tempo / drum voice pattern for analyzer regression tests.

Pattern (120 BPM, 4/4, 4 bars):
  kick  : beats 0 and 2 of every bar (time 0, 1.0, 2.0, 3.0 ...)
  snare : beats 1 and 3
  hat   : every eighth note (0, 0.25, 0.5, 0.75 ...)
Writes a 16-bit WAV. Usage: python make_test_audio.py out.wav [bpm] [bars]
"""
import sys

import numpy as np
import soundfile as sf

SR = 44100


def synth(bpm: float = 120.0, bars: int = 4) -> np.ndarray:
    beat = 60.0 / bpm
    total = int(round(bars * 4 * beat * SR)) + SR // 2
    out = np.zeros(total, dtype=np.float32)
    rng = np.random.default_rng(7)

    def add(at: float, sig: np.ndarray, gain: float) -> None:
        i = int(round(at * SR))
        j = min(total, i + len(sig))
        if i < total and j > i:
            out[i:j] += sig[: j - i] * gain

    def kick() -> np.ndarray:
        t = np.arange(int(0.28 * SR)) / SR
        f = 150.0 * np.exp(-t * 28.0) + 48.0
        return (np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 13.0)).astype(np.float32)

    def snare() -> np.ndarray:
        t = np.arange(int(0.2 * SR)) / SR
        noise = rng.standard_normal(len(t)).astype(np.float32)
        noise = np.diff(noise, prepend=0).astype(np.float32)  # crude high-pass
        return ((noise * 0.5 + np.sin(2 * np.pi * 190 * t) * 0.5) * np.exp(-t * 26.0)).astype(np.float32)

    def hat() -> np.ndarray:
        t = np.arange(int(0.06 * SR)) / SR
        noise = rng.standard_normal(len(t)).astype(np.float32)
        noise = np.diff(np.diff(noise, prepend=0), prepend=0).astype(np.float32)
        return (noise * np.exp(-t * 70.0)).astype(np.float32)

    for bar in range(bars):
        t0 = bar * 4 * beat
        add(t0 + 0 * beat, kick(), 0.9)
        add(t0 + 2 * beat, kick(), 0.82)
        add(t0 + 1 * beat, snare(), 0.5)
        add(t0 + 3 * beat, snare(), 0.46)
        for e in range(8):
            add(t0 + e * beat / 2, hat(), 0.22 if e % 2 else 0.16)
    peak = float(np.max(np.abs(out)))
    if peak > 0.98:
        out = out / peak * 0.98
    return out


if __name__ == "__main__":
    out_path = sys.argv[1] if len(sys.argv) > 1 else "synth_120.wav"
    bpm = float(sys.argv[2]) if len(sys.argv) > 2 else 120.0
    bars = int(sys.argv[3]) if len(sys.argv) > 3 else 4
    sf.write(out_path, synth(bpm, bars), SR, subtype="PCM_16")
    print("wrote", out_path, round((bars * 4 * 60.0 / bpm), 2), "s @", bpm, "BPM")
