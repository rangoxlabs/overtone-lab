"""THROWAWAY SPIKE. Take a guitar clip apart and save the pieces for the browser tool:
every note's overtone levels and frequencies over time, plus the leftover split into
steady sound and pick clicks.   export_clip.py name in.wav notes.json outdir"""
import base64, json, sys
import numpy as np, soundfile as sf
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # our own module; -I hides the script folder
import respec

name, wav, notes, out = sys.argv[1:5]
KMAX = 32
x, sr = sf.read(wav, always_2d=True)
x = x.mean(axis=1)
x = x * (0.5 / np.abs(x).max())
_, res, _, _, _ = respec.run(x, sr, None, 0.0, 0.0, 0.0, 1.0, None, json.load(open(notes)), log=lambda *a: None, synth=False)
steady, clicks = respec.split_clicks(res, sr)
b64 = lambda a: base64.b64encode(np.ascontiguousarray(a, dtype="<f4").tobytes()).decode()
meta, amp, frq, ph, tau = [], [], [], [], []
for t in sorted(respec.run.tracks, key=lambda t: t["c0"]):
    K = min(KMAX, t["A"].shape[1])
    meta.append({"c0": int(t["c0"]), "off": int(t["off"]), "f0": round(t["f0"], 2), "R": int(t["A"].shape[0]), "K": K})
    tau.append(t["tau"])
    amp.append(t["A"][:, :K].ravel()); frq.append(t["F"][:, :K].ravel()); ph.append(t["P0"][:K])
json.dump({"sr": sr, "H": respec.H, "length": len(x), "notes": meta, "amp": b64(np.concatenate(amp)),
           "frq": b64(np.concatenate(frq)), "ph": b64(np.concatenate(ph)), "tau": b64(np.concatenate(tau))}, open(f"{out}/data/{name}.json", "w"))
for tag, sig in (("guitar", x), ("steady", steady), ("clicks", clicks)):
    sf.write(f"{out}/audio/{name}_{tag}.wav", np.clip(sig, -1, 1), sr, subtype="PCM_16")
rms = lambda v: 20 * np.log10(np.sqrt(np.mean(v**2)) + 1e-12)
if len(sys.argv) > 5:  # score against the dataset's hand-checked notes
    T = len(x) / sr
    gt = [(d["time"], d["time"] + d["duration"], 440 * 2 ** ((d["value"] - 69) / 12))
          for a in json.load(open(sys.argv[5]))["annotations"] if a["namespace"] == "note_midi"
          for d in a["data"] if d["time"] < T - 0.3 and d["duration"] > 0.08]
    det = respec.run.notes
    m = lambda a, b: abs(1200 * np.log2(a[2] / b[2])) < 60 and min(a[1], b[1]) - max(a[0], b[0]) > 0.03
    print(f"{name}: found {sum(any(m(g, d) for d in det) for g in gt)} of {len(gt)}, "
          f"false {len(det) - sum(any(m(d, g) for g in gt) for d in det)} of {len(det)}")
print(f"{name}: {len(meta)} notes, {len(x)/sr:.1f} s, leftover {rms(res)-rms(x):.1f} dB below input, "
      f"steady {rms(steady)-rms(x):.1f} dB, clicks {rms(clicks)-rms(x):.1f} dB")
