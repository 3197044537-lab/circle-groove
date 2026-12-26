"""Probe the sound-object clustering directly (no HTTP / no beat model needed).

Usage: python tests/objects_probe.py <audio.wav>
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import analyze as an
import objects as ob  # noqa: F401


def main(path: str) -> None:
    t0 = time.time()
    mono, sr = an._read_audio(path)
    duration = len(mono) / sr
    accents = an._find_accents(mono, duration)
    t1 = time.time()
    objs = ob.discover_objects(path, mono, sr, accents, duration)
    t2 = time.time()
    print(f"file={os.path.basename(path)} dur={duration:.2f}s accents={len(accents)} objects={len(objs)} engine={ob.LAST_ENGINE} err={ob.LAST_ERROR} accent={t1-t0:.2f}s objects={t2-t1:.2f}s")
    assigned = sum(1 for a in accents if "object" in a)
    print(f"assigned accents: {assigned}/{len(accents)}")
    for o in objs:
        print(f"  [{o['id']}] {o['name']}  hits={o['count']}  {o['desc']}  sample=start {o['sample']['start']}s dur {o['sample']['duration']}s")
        times = [h["time"] for h in o["hits"]][:10]
        print("      hits:", times)
    # coverage of time for each object in the first 8 seconds
    for o in objs:
        ts = [h["time"] for h in o["hits"] if h["time"] < 8.0]
        print(f"  {o['letter']} first-8s hits: {[round(t,2) for t in ts]}")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("usage: python tests/objects_probe.py <audio.wav>")
        sys.exit(2)
    main(sys.argv[1])
