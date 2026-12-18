// Checks the JavaScript analysis against the Python one that made the built-in clips.
import fs from "node:fs";
import { analyze } from "../web/analyze.js";
import { buildClip, readWav } from "../web/core.js";
const rd = (f) => { const b = fs.readFileSync(f); return readWav(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
for (const [id, notesFile] of [["line_jazz", "spike/out/cand_02_Jazz2-110-Bb_solo_bp.json"], ["chords_rock", "spike/out/cand_01_Rock2-85-F_comp_bp.json"]]) {
  const x = rd(`web/audio/${id}_guitar.wav`);
  const notes = JSON.parse(fs.readFileSync(notesFile));
  const t = performance.now();
  const js = await analyze(x, 44100, notes);
  const ms = performance.now() - t;
  const py = buildClip(JSON.parse(fs.readFileSync(`web/data/${id}.json`)), x, x, x);
  const mine = buildClip(js, x, js.steady, js.clicks);
  let same = 0, num = 0, den = 0, fnum = 0, fcount = 0;
  for (const a of py.notes) {
    const b = mine.notes.find((n) => n.c0 === a.c0 && Math.abs(n.f0 - a.f0) < 1 && n.R === a.R);
    if (!b) continue;
    same++;
    const K = Math.min(a.K, b.K);
    for (let r = 0; r < a.R; r++) for (let k = 0; k < K; k++) {
      const u = a.amp[r * a.K + k], v = b.amp[r * b.K + k];
      num += (u - v) ** 2; den += u * u;
      if (u > 1e-3) { fnum += Math.abs(a.frq[r * a.K + k] - b.frq[r * b.K + k]); fcount++; }
    }
  }
  const rms = (a) => 10 * Math.log10(a.reduce((s, v) => s + v * v, 0) / a.length + 1e-20);
  console.log(`${id}: ${(ms / 1000).toFixed(1)} s for ${(x.length / 44100).toFixed(0)} s of audio | notes python ${py.notes.length}, js ${mine.notes.length}, identical start/length ${same} | level difference ${(10 * Math.log10(num / den + 1e-20)).toFixed(1)} dB | mean frequency difference ${(fnum / fcount).toFixed(3)} Hz | leftover ${js.leftoverDb.toFixed(1)} dB | steady ${(rms(js.steady) - rms(x)).toFixed(1)} dB, clicks ${(rms(js.clicks) - rms(x)).toFixed(1)} dB`);
}
