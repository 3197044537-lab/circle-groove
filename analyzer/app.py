"""CircleGroove analyzer HTTP service (FastAPI + uvicorn).

    python app.py                 -> http://127.0.0.1:8765
    GET  /api/health              -> service + model status
    POST /api/analyze  (file)     -> analyze audio (cached by sha256); returns beats/downbeats/accents JSON
    POST /api/analyze?fresh=1     -> ignore cache
"""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
import threading
import time
import traceback
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

import analyze as an

HERE = Path(__file__).resolve().parent
CACHE_DIR = HERE / "cache"
CACHE_DIR.mkdir(exist_ok=True)
MAX_BYTES = 120 * 1024 * 1024

app = FastAPI(title="CircleGroove Analyzer", version=an.ANALYZER_VERSION)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

_state: dict[str, Any] = {"warmup": "pending", "error": None}


def _warmup() -> None:
    try:
        _state["warmup"] = "loading"
        an.get_file2beats()
        _state["warmup"] = "ready"
    except Exception as exc:  # noqa: BLE001
        _state["warmup"] = "failed"
        _state["error"] = str(exc)


@app.on_event("startup")
def _startup() -> None:
    # load the beat model in the background so the service answers /api/health immediately
    threading.Thread(target=_warmup, daemon=True).start()


@app.get("/")
def root() -> dict[str, Any]:
    return {
        "name": "CircleGroove Analyzer",
        "version": an.ANALYZER_VERSION,
        "endpoints": ["/api/health", "/api/analyze"],
    }


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "name": "CircleGroove Analyzer",
        "version": an.ANALYZER_VERSION,
        "model": an.MODEL_NAME,
        "model_loaded": an.model_loaded(),
        "warmup": _state["warmup"],
        "warmup_error": _state["error"],
    }


@app.post("/api/analyze")
async def analyze_endpoint(file: UploadFile = File(...), fresh: bool = Query(False)) -> JSONResponse:
    data = await file.read()
    if len(data) == 0:
        raise HTTPException(status_code=422, detail="上传的音频是空的")
    if len(data) > MAX_BYTES:
        raise HTTPException(status_code=413, detail="音频太大（上限 120MB）")
    sha = hashlib.sha256(data).hexdigest()
    # cache key includes the analyzer version → algorithm upgrades never serve stale results
    cache_file = CACHE_DIR / f"{sha[:16]}-v{an.ANALYZER_VERSION}.json"
    if cache_file.exists() and not fresh:
        try:
            cached = json.loads(cache_file.read_text(encoding="utf-8"))
            cached["cached"] = True
            cached["cache_key"] = sha[:16]
            return JSONResponse(cached)
        except Exception:  # noqa: BLE001
            pass  # corrupted cache: re-analyze below

    suffix = Path(file.filename or "audio.wav").suffix.lower()
    if suffix not in (".wav", ".mp3", ".flac", ".ogg", ".m4a", ".aac", ".opus", ".webm", ".aiff", ".aif"):
        suffix = ".wav"
    fd, tmp = tempfile.mkstemp(prefix="cg_", suffix=suffix)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        t0 = time.time()
        try:
            result = await run_in_threadpool(an.analyze, tmp)
        except an.AnalyzerError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            raise HTTPException(status_code=500, detail=f"分析失败：{exc}") from exc
    finally:
        try:
            os.unlink(tmp)
        except OSError:
            pass

    result["cached"] = False
    result["cache_key"] = sha[:16]
    result["filename"] = file.filename or ""
    result["server_seconds"] = round(time.time() - t0, 2)
    try:
        cache_file.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass
    return JSONResponse(result)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8765, log_level="info")
