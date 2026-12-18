// The sound engine. It replays every overtone of every guitar note from the analysis data,
// moving each one in pitch (harmonic series) and in level (texture) as it plays, then applies
// a note envelope and a master filter. Three modulation sources can move any of the controls.
// Shared by the audio worklet, the fallback audio path, and the on-page drawing.

export const KMAX = 32;

// Every continuous control: range and default. Knobs, modulation depth and clamping all use this.
export const SPEC = {
  spacing: { min: 0.5, max: 3, def: 1 },
  stretch: { min: -0.25, max: 0.25, def: 0 },
  snap: { min: 0, max: 1, def: 0 },
  tilt: { min: -12, max: 12, def: 0 },
  oddEven: { min: -1, max: 1, def: 0 },
  count: { min: 1, max: KMAX, def: KMAX },
  fade: { min: -10, max: 40, def: 0 },
  shimmer: { min: 0, max: 1, def: 0 },
  drift: { min: 0, max: 40, def: 0 },
  pick: { min: 0, max: 2, def: 1 },
  leftover: { min: 0, max: 1, def: 1 },
  cutoff: { min: 0, max: 1, def: 1 }, // 0..1 maps to 40 Hz..18 kHz
  res: { min: 0, max: 1, def: 0.15 },
  drive: { min: 0, max: 1, def: 0 },
  mix: { min: 0, max: 1, def: 1 }, // 0 is the untouched recording, 1 is fully processed
  ampA: { min: 0, max: 2, def: 0 },
  ampD: { min: 0.01, max: 3, def: 0.3 },
  ampS: { min: 0, max: 1, def: 1 },
  ampR: { min: 0.01, max: 5, def: 1 },
};
// Three LFOs and three modulation envelopes, each with its own controls.
export const LFOS = [1, 2, 3].map((i) => ({ id: "lfo" + i, shape: `lfo${i}Shape`, rate: `lfo${i}Rate` }));
export const ENVS = [1, 2, 3].map((i) => ({ id: "env" + i, A: `e${i}A`, D: `e${i}D`, S: `e${i}S`, R: `e${i}R` }));
LFOS.forEach((l, i) => { SPEC[l.rate] = { min: 0.05, max: 20, def: [2, 0.5, 6][i], log: true }; });
for (const e of ENVS) {
  SPEC[e.A] = { min: 0, max: 2, def: 0.01 };
  SPEC[e.D] = { min: 0.01, max: 3, def: 0.4 };
  SPEC[e.S] = { min: 0, max: 1, def: 0 };
  SPEC[e.R] = { min: 0.01, max: 5, def: 0.3 };
}
export const SOURCE_IDS = [...LFOS.map((l) => l.id), ...ENVS.map((e) => e.id), "fol"];
export const newSources = () => Object.fromEntries(["none", ...SOURCE_IDS].map((k) => [k, 0]));

export const NOTE_DESTS = ["spacing", "stretch", "snap", "tilt", "oddEven", "count", "fade", "shimmer", "drift"];
export const GLOBAL_DESTS = ["pick", "leftover", "drive", "cutoff", "res", "mix"];
for (const l of LFOS) GLOBAL_DESTS.push(l.rate); // an LFO's speed can be moved by any source, including another LFO
export const MAX_MODS = 12;

// Interval bands for the advanced page: the note itself, the eleven intervals above it, and its octaves.
export const IV_NAMES = ["Root", "Minor 2nd", "Major 2nd", "Minor 3rd", "Major 3rd", "4th", "Tritone", "5th", "Minor 6th", "Major 6th", "Minor 7th", "Major 7th", "Octaves"];
export const IV_MIN_DB = -36; // the bottom of a level slider means off
export const ivBand = (semis) => { const pc = ((semis % 12) + 12) % 12; return pc === 0 ? 12 : pc; };
const ivLin = new Float64Array(13);
// Scale and retune each overtone according to which interval above the note it lands on.
// An overtone sitting between two semitones gets a blend of its two neighbours' settings.
export function intervalShape(p, K, ratio, gain) {
  const G = p.ivGain, T = p.ivTune;
  let any = false;
  for (let i = 0; i < 13; i++) {
    if (G[i] !== 0 || T[i] !== 0) any = true;
    ivLin[i] = G[i] <= IV_MIN_DB ? 0 : Math.pow(10, G[i] / 20);
  }
  if (!any) return;
  for (let k = 1; k <= K; k++) {
    let g = ivLin[0], t = T[0];
    if (k > 1) {
      const s = 12 * Math.log2(ratio[k]), f = Math.floor(s), fr = s - f, a = ivBand(f), b = ivBand(f + 1);
      g = ivLin[a] * (1 - fr) + ivLin[b] * fr;
      t = T[a] * (1 - fr) + T[b] * fr;
    }
    gain[k] *= g;
    if (t !== 0) ratio[k] *= Math.pow(2, t / 1200);
  }
}

export const SNAP_SETS = {
  octaves: [0],
  fifths: [0, 7],
  major: [0, 4, 7],
  minor: [0, 3, 7],
  sus4: [0, 5, 7],
  wholetone: [0, 2, 4, 6, 8, 10],
};

export function defaults() {
  const p = { snapSet: "fifths", ampOn: false, fType: "off", satTarget: "harm", satDry: false, bypass: false, mods: [],
    ivGain: new Array(13).fill(0), ivTune: new Array(13).fill(0) }; // per-interval level (dB) and tuning (cents) // mods: [{src, dst, amt}]
  for (const [k, s] of Object.entries(SPEC)) p[k] = s.def;
  LFOS.forEach((l, i) => { p[l.shape] = ["sine", "triangle", "sine"][i]; });
  return p;
}

export const cutoffHz = (x) => 40 * Math.pow(450, x);

// Saturation: drive 0..1 becomes an input gain, and the output is scaled so a moderately loud
// signal (0.3) comes out as loud as it went in. Quiet parts get louder, peaks get squashed.
export const driveGain = (d) => 1 + d * d * 40;
export const saturate = (x, g) => (Math.tanh(g * x) * 0.3) / Math.tanh(0.3 * g);

// Envelope level at time t after a note starts; gate is when the note is let go.
export function adsr(t, gate, A, D, S, R, pre = 0) {
  if (t < 0) return A > 0.002 ? 0 : pre;
  const g = Math.max(0.02, gate);
  const u = Math.min(t, g);
  let v = u < A ? u / A : S + (1 - S) * Math.exp((-4 * (u - A)) / D);
  if (t > g) v *= Math.exp((-4.6 * (t - g)) / R);
  return v;
}

// LFO output, -1..1, for a phase counted in cycles.
export function lfoValue(shape, phase) {
  const f = phase - Math.floor(phase);
  if (shape === "triangle") return f < 0.5 ? 4 * f - 1 : 3 - 4 * f;
  if (shape === "saw") return 1 - 2 * f;
  if (shape === "square") return f < 0.5 ? 1 : -1;
  if (shape === "random") {
    const v = Math.sin(Math.floor(phase) * 91.345 + 7.13) * 43758.5453;
    return 2 * (v - Math.floor(v)) - 1;
  }
  return Math.sin(2 * Math.PI * f);
}

// Apply the modulation slots: out[d] = control value moved by its sources, kept inside the control's range.
export function modulate(p, src, out, dests) {
  for (const d of dests) out[d] = p[d];
  for (const m of p.mods) {
    if (m.amt === 0 || !(m.src in src) || !dests.includes(m.dst)) continue;
    const s = SPEC[m.dst];
    if (s.log) out[m.dst] *= Math.pow(s.max / s.min, m.amt * src[m.src]); // rates move by ratio, like their knob
    else out[m.dst] += m.amt * src[m.src] * (s.max - s.min);
  }
  for (const d of dests) {
    const s = SPEC[d];
    out[d] = out[d] < s.min ? s.min : out[d] > s.max ? s.max : out[d];
  }
  out.snapSet = p.snapSet;
  return out;
}

// Frequency of overtone k as a multiple of the note's pitch (index 1..K).
export function seriesRatios(p, K = KMAX, out = new Float64Array(K + 1)) {
  const set = SNAP_SETS[p.snapSet] || SNAP_SETS.fifths;
  for (let k = 1; k <= K; k++) {
    let r = Math.pow(1 + (k - 1) * p.spacing, 1 + p.stretch);
    if (p.snap > 0 && k > 1) {
      const s = 12 * Math.log2(r);
      let best = s, d = 1e9;
      for (const c of set) {
        const cand = 12 * Math.round((s - c) / 12) + c;
        if (Math.abs(cand - s) < d) { d = Math.abs(cand - s); best = cand; }
      }
      r = Math.pow(2, (s + p.snap * (best - s)) / 12);
    }
    out[k] = r;
  }
  return out;
}

// Level multiplier for overtone k from the static texture controls (index 1..K).
export function textureGains(p, K = KMAX, out = new Float64Array(K + 1)) {
  for (let k = 1; k <= K; k++) {
    let g = Math.pow(10, (p.tilt * Math.log2(k)) / 20);
    if (p.oddEven > 0 && k % 2 === 0) g *= (1 - p.oddEven) ** 2;
    if (p.oddEven < 0 && k % 2 === 1 && k > 1) g *= (1 + p.oddEven) ** 2;
    g *= Math.min(1, Math.max(0, p.count + 1 - k));
    out[k] = g;
  }
  return out;
}

// Master filter gain at a frequency, for drawing its curve.
export function filterGain(type, x, res, f) {
  if (type === "off") return 1;
  const w = f / cutoffHz(x), k = 1 / (0.5 + res * res * 14);
  const den = Math.hypot(1 - w * w, k * w);
  return (type === "lp" ? 1 : type === "hp" ? w * w : k * w) / den;
}

const TBITS = 14, TSIZE = 1 << TBITS, TMASK = TSIZE - 1;
const SIN = new Float32Array(TSIZE);
for (let i = 0; i < TSIZE; i++) SIN[i] = Math.sin((2 * Math.PI * i) / TSIZE);
const LOG2K = new Float64Array(KMAX + 1);
for (let k = 1; k <= KMAX; k++) LOG2K[k] = Math.log2(k);
const hash = (a, b) => {
  const v = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return v - Math.floor(v);
};
export const FOL_STEP = 64;

export class Engine {
  constructor(outSR) {
    this.outSR = outSR;
    this.clip = null;
    this.pos = 0; // position in clip samples
    this.playing = false;
    this.loop = true;
    this.p = defaults();
    this.a1 = new Float64Array(KMAX);
    this.dry = new Float32Array(128); // pick and leftover for the current block
    this.ratio = new Float64Array(KMAX + 1);
    this.gain = new Float64Array(KMAX + 1);
    this.q = {}; // per-note modulated controls
    this.g = {}; // global modulated controls
    this.src = newSources();
    this._reset();
  }

  _reset() {
    this.gOn = -1; this.gOff = 0; // latest note start and note-off, for the global envelope
    this.pPick = -1; this.pLeft = -1; this.pDrive = -1; this.pMix = -1;
    this.lfoPh = [0, 0, 0]; // each LFO's position in its cycle, counted in cycles
    this.ic1 = 0; this.ic2 = 0;
  }

  // clip: {sr, H, length, notes:[{c0, off, f0, R, K, amp, frq, ph, tau}], guitar, steady, clicks, follow}
  setClip(clip) {
    this.clip = clip;
    this.rate = clip.sr / this.outSR;
    this.pos = 0;
    clip.notes.forEach((n, i) => {
      n.phase = new Float64Array(n.K);
      n.pa = new Float64Array(n.K); // level and frequency each overtone ended the last block on
      n.pf = new Float64Array(n.K);
      n.on = false;
      n.id = i;
    });
    this._reset();
  }

  setParams(p) {
    Object.assign(this.p, p);
  }

  seek(pos) {
    this.pos = Math.max(0, pos);
    if (this.clip) for (const n of this.clip.notes) n.on = false;
    this._reset();
  }

  render(out, len) {
    for (let off = 0; off < len; off += 128) this._chunk(out, off, Math.min(128, len - off));
  }

  _chunk(out, off, n) {
    out.fill(0, off, off + n);
    const c = this.clip;
    if (!c || !this.playing) return;
    if (this.pos >= c.length) {
      if (!this.loop) { this.playing = false; this.pos = 0; return; }
      this.seek(0);
    }
    const p = this.p, rate = this.rate, p0 = this.pos, p1 = p0 + n * rate;
    this.pos = p1;
    const last = c.length - 1, sr = c.sr;
    if (p.bypass) {
      for (let i = 0; i < n; i++) out[off + i] = c.guitar[Math.min(last, (p0 + i * rate) | 0)];
      return;
    }
    const H = c.H, t1 = p1 / sr, top = 0.45 * this.outSR;
    const src = this.src;
    LFOS.forEach((l, i) => { src[l.id] = lfoValue(p[l.shape], this.lfoPh[i]); });
    src.fol = c.follow[Math.min(c.follow.length - 1, (p1 / FOL_STEP) | 0)];
    const a1 = this.a1, ratio = this.ratio, gain = this.gain, q = this.q;

    for (const nt of c.notes) {
      const R = nt.R, K = nt.K;
      const xa = (p0 - nt.c0) / H + 1, xb = (p1 - nt.c0) / H + 1; // rows padded by a silent one each end
      if (xb <= 0 || xa >= R + 1) { nt.on = false; continue; }
      let first = false;
      if (!nt.on) {
        nt.on = true;
        first = true;
        if (xa < 1.5) { // the note is starting now (not a jump into its middle)
          this.gOn = nt.c0 - nt.tau[0] * sr;
          this.gOff = nt.off;
        }
      }
      const cb = Math.min(R + 1, Math.max(0, xb)), ib = Math.floor(cb), fb = cb - ib;
      const amp = nt.amp, frq = nt.frq, tau = nt.tau;
      const r0 = Math.min(R, Math.max(1, ib)) - 1, r1 = Math.min(R, Math.max(1, ib + 1)) - 1;
      const tRaw = tau[r0] * (1 - fb) + tau[r1] * fb + (cb < 1 ? ((cb - 1) * H) / sr : 0);
      const tB = Math.max(0, tRaw);
      const gate = tRaw + (nt.off - p1) / sr; // from this note's start to its note-off
      for (const e of ENVS) src[e.id] = adsr(tRaw, gate, p[e.A], p[e.D], p[e.S], p[e.R]);
      modulate(p, src, q, NOTE_DESTS);
      seriesRatios(q, K, ratio);
      textureGains(q, K, gain);
      intervalShape(p, K, ratio, gain);
      const env = p.ampOn ? adsr(tRaw, gate, p.ampA, p.ampD, p.ampS, p.ampR, 1) : 1;
      const fadeK = (-q.fade * Math.LN10) / 20;
      let eIn = 0, eOut = 0;
      for (let k = 0; k < K; k++) {
        const kk = k + 1;
        const rb = (ib < 1 || ib > R ? 0 : amp[(ib - 1) * K + k]) * (1 - fb) + (ib + 1 < 1 || ib + 1 > R ? 0 : amp[ib * K + k]) * fb;
        eIn += rb * rb;
        let g = gain[kk];
        if (q.fade !== 0) g *= Math.min(30, Math.exp(fadeK * LOG2K[kk] * tB));
        if (q.shimmer > 0) {
          const w = 1.5 + 6 * hash(nt.id + 0.5, k), o = hash(k, nt.id + 0.25);
          g *= Math.max(0.05, 1 + 0.95 * q.shimmer * Math.sin(2 * Math.PI * (w * t1 + o)));
        }
        a1[k] = rb * g;
        eOut += a1[k] * a1[k];
      }
      const norm = eOut > 1e-16 ? Math.min(8, Math.sqrt(eIn / eOut)) * env : 0; // keep the note as loud as it was played
      const lead = (nt.c0 - p0) / sr;
      for (let k = 0; k < K; k++) {
        const kk = k + 1;
        const A1 = a1[k] * norm;
        let fB = (frq[r0 * K + k] * (1 - fb) + frq[r1 * K + k] * fb) * (ratio[kk] / kk);
        if (q.drift > 0) {
          const w = 0.3 + 2.2 * hash(k + 0.75, nt.id), o = hash(nt.id + 0.1, k + 0.6);
          fB *= Math.pow(2, (q.drift * Math.sin(2 * Math.PI * (w * t1 + o))) / 1200);
        }
        let A0 = nt.pa[k], fA = nt.pf[k], ph = nt.phase[k];
        if (first) {
          A0 = xa < 1.5 ? 0 : A1;
          fA = fB;
          // line the overtones up with the recording at the note's first measured frame
          const v = xa < 1.5 ? nt.ph[k] / (2 * Math.PI) - fB * lead : hash(nt.id, k);
          ph = v - Math.floor(v);
        }
        nt.pa[k] = A1;
        nt.pf[k] = fB;
        if ((A0 < 1e-6 && A1 < 1e-6) || fA > top || fB > top || fA < 20 || fB < 20) { nt.phase[k] = ph; continue; }
        let inc = fA / this.outSR, a = A0;
        const dinc = (fB / this.outSR - inc) / n, da = (A1 - A0) / n;
        for (let i = 0; i < n; i++) {
          out[off + i] += a * SIN[(ph * TSIZE) & TMASK];
          ph += inc; inc += dinc; a += da;
        }
        nt.phase[k] = ph - Math.floor(ph);
      }
    }

    // global controls: pick, leftover, filter. Their envelope follows the most recent note start.
    const gl = this.g;
    for (const e of ENVS) src[e.id] = this.gOn >= 0 ? adsr((p1 - this.gOn) / sr, (this.gOff - this.gOn) / sr, p[e.A], p[e.D], p[e.S], p[e.R]) : 0;
    modulate(p, src, gl, GLOBAL_DESTS);
    LFOS.forEach((l, i) => { this.lfoPh[i] += (gl[l.rate] * (p1 - p0)) / sr; });
    if (this.pPick < 0) { this.pPick = gl.pick; this.pLeft = gl.leftover; }
    const dP = (gl.pick - this.pPick) / n, dL = (gl.leftover - this.pLeft) / n;
    let gp = this.pPick, gs = this.pLeft;
    const dry = this.dry;
    for (let i = 0; i < n; i++) {
      const j = Math.min(last, (p0 + i * rate) | 0);
      dry[i] = c.steady[j] * gs + c.clicks[j] * gp;
      gp += dP; gs += dL;
    }
    this.pPick = gl.pick; this.pLeft = gl.leftover;

    // saturation on the rebuilt harmonics, on the dry guitar (pick and leftover), or on both together
    if (this.pDrive < 0) this.pDrive = gl.drive;
    const gA = driveGain(this.pDrive), gB = driveGain(gl.drive);
    if (gl.drive > 0 || this.pDrive > 0) {
      let g = driveGain(this.pDrive);
      const dg = (driveGain(gl.drive) - g) / n, t = p.satTarget;
      for (let i = 0; i < n; i++) {
        const h = out[off + i], d = dry[i];
        out[off + i] = t === "both" ? saturate(h + d, g) : t === "dry" ? h + saturate(d, g) : saturate(h, g) + d;
        g += dg;
      }
    } else {
      for (let i = 0; i < n; i++) out[off + i] += dry[i];
    }
    this.pDrive = gl.drive;

    if (p.fType !== "off") {
      const fc = Math.min(0.45 * this.outSR, cutoffHz(gl.cutoff));
      const g = Math.tan((Math.PI * fc) / this.outSR), kq = 1 / (0.5 + gl.res * gl.res * 14);
      const c1 = 1 / (1 + g * (g + kq)), c2 = g * c1, c3 = g * c2;
      let ic1 = this.ic1, ic2 = this.ic2;
      const type = p.fType;
      for (let i = off; i < off + n; i++) {
        const x = out[i], v3 = x - ic2;
        const v1 = c1 * ic1 + c2 * v3, v2 = ic2 + c2 * ic1 + c3 * v3;
        ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
        out[i] = type === "lp" ? v2 : type === "hp" ? x - kq * v1 - v2 : kq * v1;
      }
      this.ic1 = Math.abs(ic1) < 1e-20 ? 0 : ic1;
      this.ic2 = Math.abs(ic2) < 1e-20 ? 0 : ic2;
    }
    // master dry/wet: blend the untouched recording back in
    if (this.pMix < 0) this.pMix = gl.mix;
    if (gl.mix < 1 || this.pMix < 1) {
      let m = this.pMix, g = gA;
      const dm = (gl.mix - m) / n, dg = (gB - gA) / n;
      const satDry = p.satDry && (gA > 1 || gB > 1); // optional: drive the dry side of the mix too
      for (let i = 0; i < n; i++) {
        const d = c.guitar[Math.min(last, (p0 + i * rate) | 0)];
        out[off + i] = out[off + i] * m + (satDry ? saturate(d, g) : d) * (1 - m);
        m += dm; g += dg;
      }
    }
    this.pMix = gl.mix;
    for (let i = off; i < off + n; i++) {
      const v = out[i];
      out[i] = v > 1 ? 1 : v < -1 ? -1 : v;
    }
  }
}

// One place for the control messages, used by the worklet and by the fallback audio path.
export function handle(engine, m) {
  if (m.type === "clip") engine.setClip(m.clip);
  else if (m.type === "params") engine.setParams(m.p);
  else if (m.type === "seek") engine.seek(m.pos);
  else if (m.type === "play") engine.playing = m.on;
  else if (m.type === "loop") engine.loop = m.on;
}

// Turn the downloaded JSON + three audio arrays into a clip the engine can play.
export function buildClip(json, guitar, steady, clicks) {
  const f32 = (b64) => {
    if (typeof b64 !== "string") return b64; // an upload analysed in the browser arrives as arrays already
    const bin = atob(b64), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new Float32Array(u8.buffer);
  };
  const amp = f32(json.amp), frq = f32(json.frq), ph = f32(json.ph), tau = f32(json.tau);
  let o = 0, q = 0, r = 0;
  const notes = json.notes.map((n) => {
    const size = n.R * n.K;
    const note = { ...n, amp: amp.subarray(o, o + size), frq: frq.subarray(o, o + size), ph: ph.subarray(q, q + n.K), tau: tau.subarray(r, r + n.R) };
    o += size; q += n.K; r += n.R;
    return note;
  });
  // follower: how loud the guitar is being played, 0..1, fast up and slower down
  const follow = new Float32Array(Math.ceil(guitar.length / FOL_STEP));
  const up = 1 - Math.exp(-1 / (0.005 * json.sr)), down = 1 - Math.exp(-1 / (0.15 * json.sr));
  let e = 0, peak = 1e-9;
  for (let i = 0; i < guitar.length; i++) {
    const v = Math.abs(guitar[i]);
    e += (v - e) * (v > e ? up : down);
    if (i % FOL_STEP === 0) { follow[i / FOL_STEP] = e; if (e > peak) peak = e; }
  }
  for (let i = 0; i < follow.length; i++) follow[i] /= peak;
  return { sr: json.sr, H: json.H, length: json.length, notes, guitar, steady, clicks, follow };
}

// Minimal reader for the 16-bit mono WAV files this page ships.
export function readWav(buf) {
  const dv = new DataView(buf);
  let o = 12;
  while (o + 8 <= dv.byteLength) {
    const id = String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
    const size = dv.getUint32(o + 4, true);
    if (id === "data") {
      const n = Math.floor(Math.min(size, dv.byteLength - o - 8) / 2), out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = dv.getInt16(o + 8 + 2 * i, true) / 32768;
      return out;
    }
    o += 8 + size + (size & 1);
  }
  throw new Error("no audio data in file");
}
