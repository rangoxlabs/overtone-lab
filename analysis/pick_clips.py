"""THROWAWAY SPIKE. Try several GuitarSet clips and score how cleanly each one is taken apart."""
import json, os, subprocess, sys
import numpy as np, soundfile as sf
from remotezip import RemoteZip
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # our own module; -I hides the script folder
import respec
CANDS = sys.argv[1:]
D = "real_guitar"
A = "https://zenodo.org/records/3371780/files/audio_mono-pickup_mix.zip?download=1"
J = "https://zenodo.org/records/3371780/files/annotation.zip?download=1"
T = 15.0
os.makedirs(D, exist_ok=True)
os.makedirs("out", exist_ok=True)
with RemoteZip(A) as z:
    for c in CANDS:
        if not os.path.exists(f"{D}/{c}_mix.wav"):
            z.extract(f"{c}_mix.wav", D)
with RemoteZip(J) as z:
    for c in CANDS:
        if not os.path.exists(f"{D}/{c}.jams"):
            z.extract(f"{c}.jams", D)
for c in CANDS:
    x, sr = sf.read(f"{D}/{c}_mix.wav", always_2d=True)
    x = x.mean(axis=1)[: int(T * sr)]
    sf.write(f"out/cand_{c}.wav", x, sr, subtype="PCM_24")
    subprocess.run([sys.executable, "-I", "bp_notes.py", f"out/cand_{c}.wav", f"out/cand_{c}_bp.json"], capture_output=True)
    notes_in = json.load(open(f"out/cand_{c}_bp.json"))
    _, res, _, _, _ = respec.run(x, sr, None, 0.0, 0.0, 0.0, 1.0, None, notes_in, log=lambda *a: None, synth=False)
    det = respec.run.notes
    gt = []
    for a in json.load(open(f"{D}/{c}.jams"))["annotations"]:
        if a["namespace"] == "note_midi":
            for d in a["data"]:
                if d["time"] < T - 0.3 and d["duration"] > 0.08:
                    gt.append((d["time"], d["time"] + d["duration"], 440 * 2 ** ((d["value"] - 69) / 12)))
    m = lambda a, b: abs(1200 * np.log2(a[2] / b[2])) < 60 and min(a[1], b[1]) - max(a[0], b[0]) > 0.03
    found = sum(any(m(g, d) for d in det) for g in gt)
    good = sum(any(m(d, g) for g in gt) for d in det)
    rms = lambda v: 20 * np.log10(np.sqrt(np.mean(v**2)) + 1e-12)
    print(f"{c:28s} notes {found}/{len(gt)} ({100*found/max(1,len(gt)):.0f}%)  false {len(det)-good}/{len(det)}  "
          f"leftover {rms(res)-rms(x):.1f} dB  level {rms(x):.1f} dB  peak {np.abs(x).max():.2f}", flush=True)
