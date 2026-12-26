"""Probe: per-band onset detection on a wav (for tuning the drum-voice separation)."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import numpy as np
from scipy.signal import find_peaks

import analyze as an

BANDS = [(20, 150), (150, 500), (500, 2000), (2000, 5000), (5000, 11000)]
NAMES = ["sub20-150", "lowmid150-500", "mid500-2k", "highmid2k-5k", "high5k-11k"]


def main(path: str) -> None:
    mono, sr = an._read_audio(path)
    dur = len(mono) / sr
    mag = an._stft_mag(mono)  # frames x bins, NFFT 2048/HOP 256
    fps = sr / an.HOP
    freqs = np.fft.rfftfreq(an.N_FFT, 1.0 / sr)
    P = mag.astype(np.float64) ** 2
    print(f"{os.path.basename(path)} dur={dur:.2f}s frames={mag.shape[0]} fps={fps:.1f}")
    for bi, (lo, hi) in enumerate(BANDS):
        m = (freqs >= lo) & (freqs < hi)
        E = P[:, m].sum(axis=1)
        med = float(np.median(E)) + 1e-12
        le = np.log1p(E / med)
        env = np.diff(le, prepend=le[:1])
        env = np.maximum(env, 0)
        p97 = float(np.percentile(env, 97)) + 1e-12
        peaks, _ = find_peaks(env, height=0.18 * p97, prominence=0.1 * p97, distance=max(1, int(0.06 * fps)))
        ts = (peaks * an.HOP + an.N_FFT * 0.25) / sr
        # (keep the same frame-time convention as the main flux detector before its latency correction)
        print(f"\n[{bi}] {NAMES[bi]}  peaks={len(peaks)}  p97={p97:.3f}")
        print("   times:", [round(float(t), 2) for t in ts[:30]])


if __name__ == "__main__":
    main(sys.argv[1])
