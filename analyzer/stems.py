"""Demucs source separation for CircleGroove (v0.8).

Splits a mix into 4 stems with htdemucs (CPU): drums / bass / other / vocals.
The stems are then analysed separately so that different instruments become different tracks, and the
per-track original sample is cut from its own stem (not from the whole mix).
"""
from __future__ import annotations

import numpy as np

MODEL_NAME = "htdemucs"
TARGET_SR = 22050
_model = None


def model_loaded() -> bool:
    return _model is not None


def load_model():
    global _model
    if _model is None:
        from demucs.pretrained import get_model

        m = get_model(MODEL_NAME)
        m.eval()
        _model = m
    return _model


def separate(path: str) -> dict[str, np.ndarray]:
    """Return {stem: mono float32 @ 22050 Hz} for drums / bass / other / vocals."""
    import soundfile as sf
    import torch
    import torchaudio
    from demucs.apply import apply_model

    model = load_model()
    data, sr = sf.read(path, dtype="float32", always_2d=True)  # (T, C)
    if data.shape[0] == 0:
        return {}
    x = torch.from_numpy(data.T.copy())  # (C, T)
    if x.shape[0] == 1:
        x = x.repeat(2, 1)
    if x.shape[0] > 2:
        x = x[:2]
    if sr != model.samplerate:
        x = torchaudio.functional.resample(x, sr, model.samplerate)
    mean = x.mean()
    std = x.std() + 1e-8
    xn = (x - mean) / std
    with torch.no_grad():
        out = apply_model(model, xn[None], device="cpu", shifts=1, split=True, overlap=0.25, progress=False)[0]
    out = out * std + mean
    res: dict[str, np.ndarray] = {}
    for name, src in zip(model.sources, out):
        mono = src.float().mean(0).detach().numpy().astype(np.float32)  # at model.samplerate (44100)
        if model.samplerate != TARGET_SR:
            mono = torchaudio.functional.resample(torch.from_numpy(mono), model.samplerate, TARGET_SR).numpy().astype(np.float32)
        res[str(name)] = np.ascontiguousarray(mono, dtype=np.float32)
    return res
