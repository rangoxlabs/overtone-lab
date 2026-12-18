// Offline check of the browser engine in Node: levels, speed, and that each new feature does something.
import fs from "node:fs";
import { Engine, buildClip, readWav, defaults } from "../web/core.js";
const rd = (f) => { const b = fs.readFileSync(f); return readWav(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const load = (id) => buildClip(JSON.parse(fs.readFileSync(`web/data/${id}.json`)), rd(`web/audio/${id}_guitar.wav`), rd(`web/audio/${id}_steady.wav`), rd(`web/audio/${id}_clicks.wav`));
const rms = (a) => 20 * Math.log10(Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length) + 1e-12);
const band = (a, lo) => { let y = 0, s = 0; const k = Math.exp(-2 * Math.PI * lo / 44100); for (const v of a) { y = k * y + (1 - k) * v; const h = v - y; s += h * h; } return 10 * Math.log10(s / a.length + 1e-12); };
function render(clip, params) {
  const e = new Engine(44100); e.setClip(clip); e.setParams({ ...defaults(), ...params }); e.loop = false; e.playing = true;
  const out = new Float32Array(clip.length), b = new Float32Array(128);
  let worst = 0, bad = 0, peak = 0;
  for (let o = 0; o + 128 <= clip.length; o += 128) { const t = performance.now(); e.render(b, 128); worst = Math.max(worst, performance.now() - t); out.set(b, o); }
  for (const v of out) { if (!Number.isFinite(v)) bad++; peak = Math.max(peak, Math.abs(v)); }
  return { out, worst, bad, peak };
}
const mods = (...m) => m;
for (const id of ["line_jazz", "chords_rock"]) {
  const clip = load(id);
  const base = render(clip, {});
  console.log(`${id}: neutral ${rms(base.out).toFixed(1)} dB (guitar ${rms(clip.guitar).toFixed(1)}), slowest block ${base.worst.toFixed(2)} ms of 2.9, bad ${base.bad}`);
  const cases = {
    "slow attack": { ampOn: true, ampA: 0.5 },
    "short release": { ampOn: true, ampR: 0.02, ampS: 1 },
    "lowpass 300 Hz": { fType: "lp", cutoff: Math.log(300 / 40) / Math.log(450), res: 0.3 },
    "highpass 2 kHz": { fType: "hp", cutoff: Math.log(2000 / 40) / Math.log(450) },
    "lfo to spacing": { mods: mods({ src: "lfo2", dst: "spacing", amt: 0.3 }) },
    "env to cutoff": { fType: "lp", cutoff: 0.2, res: 0.6, mods: mods({ src: "env3", dst: "cutoff", amt: 0.7 }) },
    "follower to tilt": { mods: mods({ src: "fol", dst: "tilt", amt: 1 }) },
    "saturate harmonics": { drive: 0.8 }, "saturate dry": { drive: 0.8, satTarget: "dry" }, "lfo to drive": { satTarget: "both", mods: mods({ src: "lfo1", dst: "drive", amt: 1 }) },
    "half dry": { mix: 0.5 }, "fully dry": { mix: 0 }, "lfo2 to lfo1 rate": { mods: mods({ src: "lfo1", dst: "tilt", amt: 0.5 }, { src: "lfo2", dst: "lfo1Rate", amt: 0.4 }) },
    "everything": { spacing: 0.5, stretch: 0.25, snap: 1, tilt: 12, oddEven: -1, fade: -10, shimmer: 1, drift: 40, pick: 2, ampOn: true, ampA: 0.3, fType: "bp", cutoff: 0.5, res: 1,
      mods: mods({ src: "lfo1", dst: "cutoff", amt: 1 }, { src: "env1", dst: "stretch", amt: -1 }, { src: "fol", dst: "count", amt: -1 }, { src: "lfo3", dst: "res", amt: 1 }, { src: "env2", dst: "pick", amt: 1 }, { src: "fol", dst: "leftover", amt: -1 }) },
  };
  for (const [name, p] of Object.entries(cases)) {
    const r = render(clip, p);
    const d = r.out.map((v, i) => v - base.out[i]);
    console.log(`  ${name}: level ${rms(r.out).toFixed(1)} dB, above 2 kHz ${band(r.out, 2000).toFixed(1)} dB (neutral ${band(base.out, 2000).toFixed(1)}), change from neutral ${rms(d).toFixed(1)} dB, slowest ${r.worst.toFixed(2)} ms, peak ${r.peak.toFixed(2)}, bad ${r.bad}`);
  }
}
// attack check: level in the first 100 ms after the first note start, with and without a slow attack
const clip = load("line_jazz"); const on = Math.round(clip.notes[0].c0 - clip.notes[0].tau[0] * 44100);
const seg = (r) => rms(r.out.subarray(on, on + 4410));
console.log(`first 100 ms of first note: neutral ${seg(render(clip, { pick: 0, leftover: 0 })).toFixed(1)} dB, slow attack ${seg(render(clip, { pick: 0, leftover: 0, ampOn: true, ampA: 0.5 })).toFixed(1)} dB`);
