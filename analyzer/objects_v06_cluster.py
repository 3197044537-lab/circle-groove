"""Sound-object discovery for CircleGroove.

Instead of squeezing every hit into a small built-in drum vocabulary (kick/snare/hat...), this module treats
the *actual sounds* found in the audio as separate objects:

  1. for every detected hit take a short snippet right after the onset
  2. describe it with spectral shape features: 12 MFCCs + centroid / spread / roll-off / flatness / ZCR /
     decay time / energy / low-mid-high energy shares
  3. standardise, then K-means (k-means++ restarts) for k = 1..K; k is chosen by silhouette score
  4. every cluster is a sound object with its own auto-generated name, its own hits, and a representative hit
     (start time + length) that the frontend slices out of the original audio as its sample

Nothing here needs sklearn - it is plain numpy.
"""
from __future__ import annotations

import math
from typing import Any

import numpy as np
from scipy.fftpack import dct

SR = 22050
SNIP_LEN = 0.36          # analysis snippet length (seconds) after the onset
SNIP_NFFT = 1024
SNIP_HOP = 256
N_MELS = 40
N_MFCC = 12
MAX_K = 8


def _hz_to_mel(hz: np.ndarray | float) -> np.ndarray:
    return 2595.0 * np.log10(1.0 + np.asarray(hz, dtype=np.float64) / 700.0)


def _mel_to_hz(mel: np.ndarray) -> np.ndarray:
    return 700.0 * (10.0 ** (mel / 2595.0) - 1.0)


def _mel_filterbank(n_fft: int = SNIP_NFFT, sr: int = SR, n_mels: int = N_MELS, fmin: float = 30.0, fmax: float = 11000.0) -> np.ndarray:
    n_bins = n_fft // 2 + 1
    freqs = np.fft.rfftfreq(n_fft, 1.0 / sr)
    mels = np.linspace(_hz_to_mel(fmin), _hz_to_mel(fmax), n_mels + 2)
    hz = _mel_to_hz(mels)
    fb = np.zeros((n_mels, n_bins), dtype=np.float64)
    for m in range(n_mels):
        lo, ce, hi = hz[m], hz[m + 1], hz[m + 2]
        up = (freqs - lo) / max(1e-9, ce - lo)
        down = (hi - freqs) / max(1e-9, hi - ce)
        fb[m] = np.maximum(0.0, np.minimum(up, down))
    return fb


_FB = _mel_filterbank()


def _snippet_mag(snip: np.ndarray) -> np.ndarray:
    """STFT magnitude of a short snippet (frames x bins)."""
    if len(snip) < SNIP_NFFT:
        snip = np.pad(snip, (0, SNIP_NFFT - len(snip)))
    win = np.hanning(SNIP_NFFT).astype(np.float32)
    view = np.lib.stride_tricks.sliding_window_view(snip, SNIP_NFFT)[::SNIP_HOP]
    if view.shape[0] == 0:
        return np.zeros((1, SNIP_NFFT // 2 + 1), dtype=np.float32)
    seg = view * win
    return np.abs(np.fft.rfft(seg, axis=1)).astype(np.float32)


def _hit_features(mono: np.ndarray, sr: int, t: float, snip_len: float = SNIP_LEN) -> dict[str, float] | None:
    """Spectral-shape descriptor of the sound that starts at time t.

    `snip_len` is clamped to just before the next hit so one drum never leaks into another hit's descriptor.
    """
    i0 = int(round(max(0.0, t - 0.012) * sr))
    n = max(int(0.06 * sr), int(round(snip_len * sr)))
    if i0 >= len(mono) - int(0.02 * sr):
        return None
    seg = mono[i0:i0 + n]
    real_len = len(seg)
    if real_len < n:
        seg = np.pad(seg, (0, n - real_len))
    peak = float(np.max(np.abs(seg))) if len(seg) else 0.0
    if peak < 1e-4:
        return None
    mag = _snippet_mag(seg.astype(np.float32))
    frames = mag.shape[0]
    freqs = np.fft.rfftfreq(SNIP_NFFT, 1.0 / sr)
    eps = 1e-10
    power = mag.astype(np.float64) ** 2

    # energy-weighted summaries: the attack / first frames carry the timbre, quiet tail frames matter less
    frame_e = power.sum(axis=1)
    w = frame_e / max(1e-12, float(frame_e.sum()))

    # MFCC (energy-weighted mean over frames)
    mel = power @ _FB.T
    logmel = np.log(mel + eps)
    mfcc = dct(logmel, type=2, norm="ortho", axis=1)[:, 1:N_MFCC + 1]  # drop c0 (loudness)
    mfcc_mean = (mfcc * w[:, None]).sum(axis=0) if frames else np.zeros(N_MFCC)

    # average spectrum shape (energy-weighted)
    spec = (power * w[:, None]).sum(axis=0) + eps
    f = freqs
    centroid = float((spec * f).sum() / spec.sum())
    spread = float(math.sqrt(max(0.0, ((f - centroid) ** 2 * spec).sum() / spec.sum())))
    cum = np.cumsum(spec) / spec.sum()
    rolloff = float(f[min(len(f) - 1, int(np.searchsorted(cum, 0.85)))])
    flatness = float(np.exp(np.mean(np.log(spec))) / np.mean(spec))

    # band energy shares (absolute energy of the whole hit)
    m_low = (f >= 20) & (f < 220)
    m_mid = (f >= 220) & (f < 2400)
    m_high = (f >= 2400) & (f < 11024)
    e_low = float(power[:, m_low].sum())
    e_mid = float(power[:, m_mid].sum())
    e_high = float(power[:, m_high].sum())
    etot = e_low + e_mid + e_high + eps
    low_r, mid_r, high_r = e_low / etot, e_mid / etot, e_high / etot

    # amplitude envelope → decay time (peak → 30%) and loudness
    env = np.sqrt((seg.astype(np.float64) ** 2).reshape(-1, 1)[: (len(seg) // SNIP_HOP) * SNIP_HOP].reshape(-1, SNIP_HOP).mean(axis=1)) if len(seg) >= SNIP_HOP else np.array([peak])
    if len(env) < 2:
        env = np.array([peak, peak * 0.5])
    pk = int(np.argmax(env))
    pkv = float(env[pk]) + eps
    k = pk
    while k < len(env) - 1 and env[k] > 0.3 * pkv:
        k += 1
    decay = float((k - pk) * SNIP_HOP / sr)
    log_e = float(math.log10(float(np.mean(seg.astype(np.float64) ** 2)) + 1e-12))

    # zero crossing rate of the first 80 ms
    z = seg[: int(0.08 * sr)]
    zcr = float(np.mean(np.abs(np.diff(np.signbit(z).astype(np.int8)))) if len(z) > 2 else 0.0)

    return {
        "mfcc": mfcc_mean,
        "centroid": centroid, "spread": spread, "rolloff": rolloff, "flatness": flatness, "zcr": zcr,
        "decay": decay, "log_e": log_e,
        "low": low_r, "mid": mid_r, "high": high_r,
    }


def _feature_vector(feat: dict[str, Any]) -> np.ndarray:
    mfcc = np.asarray(feat["mfcc"], dtype=np.float64)
    # weights: coarse, noise-robust spectral shape features matter more than fine MFCC detail / loudness
    return np.concatenate([
        mfcc * 0.6,
        np.array([
            math.log1p(feat["centroid"]) * 2.4,
            math.log1p(feat["spread"]) * 1.0,
            feat["rolloff"] / 8000.0 * 1.4,
            feat["flatness"] * 3.6,
            feat["zcr"] * 2.6,
            feat["decay"] * 3.0,
            feat["log_e"] * 0.3,
            feat["low"] * 2.4, feat["mid"] * 2.4, feat["high"] * 2.4,
        ], dtype=np.float64),
    ])


def _kmeans(X: np.ndarray, k: int, seed: int = 7, iters: int = 60, restarts: int = 5) -> tuple[np.ndarray, np.ndarray, float]:
    """K-means with k-means++ init. Returns (labels, centres, inertia)."""
    n = X.shape[0]
    rng = np.random.default_rng(seed)
    best: tuple[np.ndarray, np.ndarray, float] | None = None
    for _ in range(restarts if k > 1 else 1):
        # k-means++ init
        centres = np.empty((k, X.shape[1]), dtype=np.float64)
        centres[0] = X[rng.integers(n)]
        d2 = ((X - centres[0]) ** 2).sum(axis=1)
        for c in range(1, k):
            total = float(d2.sum())
            if total <= 1e-12:
                centres[c] = X[rng.integers(n)]
                continue
            idx = int(rng.choice(n, p=d2 / total))
            centres[c] = X[idx]
            d2 = np.minimum(d2, ((X - centres[c]) ** 2).sum(axis=1))
        labels = np.zeros(n, dtype=np.int64)
        for _ in range(iters):
            dist = ((X[:, None, :] - centres[None, :, :]) ** 2).sum(axis=2)
            new_labels = dist.argmin(axis=1)
            changed = False
            for c in range(k):
                members = X[new_labels == c]
                if len(members) == 0:
                    # re-seed an empty cluster on the point farthest from its centre
                    far = int(dist[np.arange(n), new_labels].argmax())
                    centres[c] = X[far]
                    new_labels[far] = c
                    changed = True
                else:
                    nc = members.mean(axis=0)
                    if not np.allclose(nc, centres[c]):
                        centres[c] = nc
                        changed = True
            labels = new_labels
            if not changed:
                break
        dist = ((X[:, None, :] - centres[None, :, :]) ** 2).sum(axis=2)
        inertia = float(dist[np.arange(n), labels].sum())
        if best is None or inertia < best[2]:
            best = (labels, centres, inertia)
    assert best is not None
    return best


def _silhouette(X: np.ndarray, labels: np.ndarray) -> float:
    n = X.shape[0]
    uniq = np.unique(labels)
    if len(uniq) < 2 or len(uniq) >= n:
        return 0.0
    dist = np.sqrt(((X[:, None, :] - X[None, :, :]) ** 2).sum(axis=2))
    s = np.zeros(n)
    for i in range(n):
        own = labels == labels[i]
        a = float(dist[i, own].sum() / max(1, own.sum() - 1)) if own.sum() > 1 else 0.0
        b = min(float(dist[i, labels == c].mean()) for c in uniq if c != labels[i])
        s[i] = (b - a) / max(a, b, 1e-12)
    return float(s.mean())


def _choose_k(X: np.ndarray, max_k: int = MAX_K) -> tuple[int, np.ndarray, np.ndarray]:
    n = X.shape[0]
    if n <= 2:
        labels = np.zeros(n, dtype=np.int64)
        centres = X.mean(axis=0, keepdims=True)
        return 1, labels, centres
    upper = min(max_k, n - 1)
    # silhouette is O(n²): evaluate on a deterministic subsample for very busy tracks
    if n > 320:
        idx = np.random.default_rng(11).choice(n, size=320, replace=False)
        idx.sort()
        Xs = X[idx]
    else:
        idx = None
        Xs = X
    best_k, best_s, best_labels, best_centres = 1, -1.0, np.zeros(n, dtype=np.int64), X.mean(axis=0, keepdims=True)
    for k in range(2, upper + 1):
        labels_s, centres_s, _ = _kmeans(Xs, k)
        # drop empty clusters
        uniq = np.unique(labels_s)
        if len(uniq) < 2:
            continue
        sil = _silhouette(Xs, labels_s)
        if sil > best_s:
            best_s, best_k, best_centres = sil, k, centres_s
    if best_s < 0.14 and best_k > 1:
        return 1, np.zeros(n, dtype=np.int64), X.mean(axis=0, keepdims=True)
    if best_k > 1:
        labels, centres, _ = _kmeans(X, best_k)
        uniq, counts = np.unique(labels, return_counts=True)
        # merge tiny clusters (< 2 hits) into their nearest big cluster
        if len(uniq) > 1:
            big = uniq[counts >= 2]
            small = uniq[counts < 2]
            for sc in small:
                members = np.where(labels == sc)[0]
                for m in members:
                    d = ((centres[big] - X[m]) ** 2).sum(axis=1)
                    labels[m] = big[int(d.argmin())]
            # compact labels
            uniq2 = np.unique(labels)
            remap = {int(u): i for i, u in enumerate(uniq2)}
            labels = np.array([remap[int(l)] for l in labels], dtype=np.int64)
            centres = np.array([X[labels == i].mean(axis=0) for i in range(len(uniq2))])
        return int(labels.max() + 1), labels, centres
    return 1, np.zeros(n, dtype=np.int64), X.mean(axis=0, keepdims=True)


def _role(res: dict[str, float]) -> str:
    """Turn a cluster prototype into a short, listenable description (it is auto-generated, not a fixed drum class)."""
    low, mid, high = res["low"], res["mid"], res["high"]
    c = res.get("centroid", 1000.0)
    decay = res.get("decay", 0.05)
    flat = res.get("flatness", 0.0)
    if low >= 0.55 and c < 900:
        return "低沉重击"
    if high >= 0.6:
        if decay >= 0.16:
            return "高频长鸣"
        if flat >= 0.12:
            return "金属泛光"
        return "高频短促"
    if low >= 0.35 and high >= 0.25:
        return "宽频爆点"
    if low >= 0.3 and mid >= 0.3:
        return "中低鼓击"
    if mid >= 0.4:
        return "中频敲击" if decay < 0.16 else "中频长音"
    if high >= 0.4:
        return "高频短促"
    if low >= 0.4:
        return "低沉重击"
    return "击打"


_LETTERS = "ABCDEFGHIJKLMNOP"


def discover_objects(mono: np.ndarray, sr: int, accents: list[dict[str, Any]], duration: float) -> list[dict[str, Any]]:
    """Cluster the hits into sound objects, annotate `accents` with `object`, return the object list."""
    if not accents:
        return []
    feats: list[dict[str, float]] = []
    keep: list[int] = []
    # the descriptor of a hit stops just before the next hit → no cross-contamination between drums
    times = sorted(float(a["time"]) for a in accents)
    for i, a in enumerate(accents):
        t = float(a["time"])
        nxt = next((x for x in times if x > t + 0.02), None)
        snip = SNIP_LEN if nxt is None else min(SNIP_LEN, max(0.06, nxt - t - 0.006))
        f = _hit_features(mono, sr, t, snip)
        if f is None:
            continue
        feats.append(f)
        keep.append(i)
    if not feats:
        return []
    F = np.stack([_feature_vector(f) for f in feats])
    mu = F.mean(axis=0)
    sd = F.std(axis=0)
    sd[sd < 1e-6] = 1.0
    X = (F - mu) / sd
    k, labels, centres = _choose_k(X)

    # merge clusters whose prototypes are perceptually close (the same drum hit with random noise / tiny timing differences)
    def _proto(ids: list[int]) -> dict[str, float]:
        return {key: float(np.mean([feats[j][key] for j in ids])) for key in ("centroid", "decay", "low", "mid", "high", "flatness")}

    def _close(a: dict[str, float], b: dict[str, float]) -> bool:
        dc = abs(math.log(max(50.0, a["centroid"]) / max(50.0, b["centroid"])))
        bands = abs(a["low"] - b["low"]) + abs(a["mid"] - b["mid"]) + abs(a["high"] - b["high"])
        return dc < 0.25 and abs(a["decay"] - b["decay"]) < 0.04 and bands < 0.28 and abs(a["flatness"] - b["flatness"]) < 0.12

    changed = True
    while changed:
        changed = False
        uniq = sorted(set(int(x) for x in labels.tolist()))
        if len(uniq) < 2:
            break
        prots = {c: _proto([j for j in range(len(feats)) if int(labels[j]) == c]) for c in uniq}
        for ai in range(len(uniq)):
            for bi in range(ai + 1, len(uniq)):
                if _close(prots[uniq[ai]], prots[uniq[bi]]):
                    labels[labels == uniq[bi]] = uniq[ai]
                    changed = True
                    break
            if changed:
                break
    # compact labels
    uniq2 = sorted(set(int(x) for x in labels.tolist()))
    remap = {u: i for i, u in enumerate(uniq2)}
    labels = np.array([remap[int(l)] for l in labels.tolist()], dtype=np.int64)
    centres = np.array([X[labels == i].mean(axis=0) for i in range(len(uniq2))])

    # order clusters by size (biggest = A)
    counts = {int(c): int((labels == c).sum()) for c in set(labels.tolist())}
    order = sorted(counts.keys(), key=lambda c: (-counts[c], c))
    objects: list[dict[str, Any]] = []
    accent_obj: dict[int, str] = {}
    for ci, cluster in enumerate(order):
        idxs = [j for j in range(len(keep)) if int(labels[j]) == cluster]
        letter = _LETTERS[ci] if ci < len(_LETTERS) else str(ci + 1)
        members = [feats[j] for j in idxs]
        role = _role({
            "low": float(np.mean([m["low"] for m in members])),
            "mid": float(np.mean([m["mid"] for m in members])),
            "high": float(np.mean([m["high"] for m in members])),
            "decay": float(np.mean([m["decay"] for m in members])),
            "flatness": float(np.mean([m["flatness"] for m in members])),
        })
        # same role already used? disambiguate with a suffix
        name = f"{role} {letter}"
        oid = f"obj-{ci}"
        # representative hit: closest to the cluster centre (with a small preference for stronger hits)
        ccentre = centres[cluster]
        best_j, best_score = idxs[0], float("inf")
        for j in idxs:
            d = float(((X[j] - ccentre) ** 2).sum())
            score = d - 0.25 * float(accents[keep[j]].get("strength", 0.5))
            if score < best_score:
                best_score, best_j = score, j
        rep = accents[keep[best_j]]
        rep_time = float(rep["time"])
        start = round(max(0.0, rep_time - 0.035), 3)
        dur = round(min(0.30, max(0.12, duration - start)), 3)
        hits = sorted([(round(float(accents[keep[j]]["time"]), 3), float(accents[keep[j]].get("strength", 0.5))) for j in idxs], key=lambda x: x[0])
        for j in idxs:
            accent_obj[keep[j]] = oid
        mean = {key: float(np.mean([m[key] for m in members])) for key in ("centroid", "spread", "rolloff", "flatness", "zcr", "decay", "low", "mid", "high")}
        objects.append({
            "id": oid,
            "letter": letter,
            "role": role,
            "name": name,
            "count": len(idxs),
            "hits": [{"time": t, "strength": round(s, 3)} for t, s in hits],
            "sample": {"start": start, "duration": dur, "source_time": round(rep_time, 3), "strength": round(float(rep.get("strength", 0.5)), 3)},
            "desc": f"质心约 {int(round(mean['centroid']))} Hz · 衰减 {mean['decay']:.2f}s · 低频 {mean['low']*100:.0f}% / 高频 {mean['high']*100:.0f}%",
            "features": {
                "centroid_hz": round(mean["centroid"], 1),
                "decay_seconds": round(mean["decay"], 3),
                "low": round(mean["low"], 3),
                "mid": round(mean["mid"], 3),
                "high": round(mean["high"], 3),
                "flatness": round(mean["flatness"], 4),
                "zcr": round(mean["zcr"], 4),
            },
        })
    for i, a in enumerate(accents):
        if i in accent_obj:
            a["object"] = accent_obj[i]
    return objects
