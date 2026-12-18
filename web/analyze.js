// Takes a guitar recording apart: given the audio and a list of notes (start, end, pitch), it measures the level,
// frequency and phase of every overtone of every sounding note, frame by frame, and returns those tracks plus the
// leftover (what the overtones do not explain), split into steady sound and pick clicks.
//
// This is a JavaScript port of the measuring loop in py/respec.py, which prepared the built-in clips.
// The one real difference is speed: the least-squares fit uses a closed form for the window's overlap sums
// instead of multiplying out the matrices, which also splits the problem into two half-size ones.

export const N = 2048; // frame length
export const H = 512; // hop between frames
const KMAX = 40; // overtones measured per note
const OUT_K = 32; // overtones kept per note

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0, h = len >> 1; k < h; k++) {
        const a = i + k, b = a + h;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

// Sum of win(n)^2 * cos(w n) over one frame, for the Hann window, in closed form.
const OMEGA = (2 * Math.PI) / N, M1 = N - 1;
const dirichlet = (w) => { const s = Math.sin(w / 2); return Math.abs(s) < 1e-12 ? M1 : Math.sin((w * M1) / 2) / s; };
const winCos = (w) => 0.375 * dirichlet(w) + 0.25 * (dirichlet(w + OMEGA) + dirichlet(w - OMEGA)) + 0.0625 * (dirichlet(w + 2 * OMEGA) + dirichlet(w - 2 * OMEGA));

// Solve A x = b for a symmetric positive-definite A (n x n, row-major), overwriting both.
function solveSPD(A, b, n) {
  for (let j = 0; j < n; j++) {
    let d = A[j * n + j];
    for (let k = 0; k < j; k++) d -= A[j * n + k] * A[j * n + k];
    d = Math.sqrt(Math.max(d, 1e-300));
    A[j * n + j] = d;
    for (let i = j + 1; i < n; i++) {
      let s = A[i * n + j];
      for (let k = 0; k < j; k++) s -= A[i * n + k] * A[j * n + k];
      A[i * n + j] = s / d;
    }
  }
  for (let i = 0; i < n; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= A[i * n + k] * b[k];
    b[i] = s / A[i * n + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let k = i + 1; k < n; k++) s -= A[k * n + i] * b[k];
    b[i] = s / A[i * n + i];
  }
}

// Nudge a note's pitch (within 40 cents) to where its first overtones line up best with the spectrum.
function refineF0(mag, fbin, f0) {
  const K = Math.floor(Math.min(12, 5000 / f0));
  const score = new Float64Array(41);
  const top = mag.length - 1;
  for (let ci = 0; ci < 41; ci++) {
    const cand = f0 * Math.pow(2, (-40 + 2 * ci) / 1200);
    let s = 0;
    for (let k = 1; k <= K; k++) {
      const x = Math.min(top, (cand * k) / fbin), i = Math.floor(x), fr = x - i;
      s += (mag[i] * (1 - fr) + mag[Math.min(top, i + 1)] * fr) / Math.sqrt(k);
    }
    score[ci] = s;
  }
  let j = 0;
  for (let ci = 1; ci < 41; ci++) if (score[ci] > score[j]) j = ci;
  const cents = -40 + 2 * j;
  if (j > 0 && j < 40) {
    const a = score[j - 1], b = score[j], c = score[j + 1];
    const dj = Math.max(-1, Math.min(1, (0.5 * (a - c)) / (a - 2 * b + c - 1e-12)));
    return f0 * Math.pow(2, (cents + 2 * dj) / 1200);
  }
  return f0 * Math.pow(2, cents / 1200);
}

const median = (buf, n) => { // n is small and odd; sorts buf in place
  for (let i = 1; i < n; i++) {
    const v = buf[i];
    let j = i - 1;
    for (; j >= 0 && buf[j] > v; j--) buf[j + 1] = buf[j];
    buf[j + 1] = v;
  }
  return buf[n >> 1];
};

// Split the leftover into steady sound (anything sustained) and clicks (anything sudden and broadband).
export async function splitClicks(x, pause = null) {
  let last = performance.now();
  const W = 1024, hop = 256, B = W / 2 + 1, R = 10;
  const win = new Float64Array(W);
  for (let i = 0; i < W; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / W);
  const padded = new Float64Array(x.length + 2 * W);
  padded.set(x, W);
  const T = Math.floor((padded.length - W) / hop) + 1;
  const re = new Float32Array(T * B), im = new Float32Array(T * B), mag = new Float32Array(T * B);
  const fr = new Float64Array(W), fi = new Float64Array(W);
  for (let t = 0; t < T; t++) {
    for (let i = 0; i < W; i++) { fr[i] = padded[t * hop + i] * win[i]; fi[i] = 0; }
    fft(fr, fi);
    for (let b = 0; b < B; b++) { re[t * B + b] = fr[b]; im[t * B + b] = fi[b]; mag[t * B + b] = Math.hypot(fr[b], fi[b]); }
  }
  const mask = new Float32Array(T * B), buf = new Float32Array(2 * R + 1);
  const refl = (i, n) => (i < 0 ? -i - 1 : i >= n ? 2 * n - i - 1 : i);
  for (let t = 0; t < T; t++) {
    if (pause && performance.now() - last > 30) { await pause(); last = performance.now(); }
    for (let b = 0; b < B; b++) {
      for (let d = -R; d <= R; d++) buf[d + R] = mag[refl(t + d, T) * B + b];
      const steady = median(buf, 2 * R + 1); // smooth along time: keeps sustained tones
      for (let d = -R; d <= R; d++) buf[d + R] = mag[t * B + refl(b + d, B)];
      const click = median(buf, 2 * R + 1); // smooth along frequency: keeps broadband clicks
      mask[t * B + b] = (steady * steady) / (steady * steady + click * click + 1e-20);
    }
  }
  const out = new Float64Array(padded.length), norm = new Float64Array(padded.length);
  for (let t = 0; t < T; t++) {
    for (let b = 0; b < B; b++) { fr[b] = re[t * B + b] * mask[t * B + b]; fi[b] = -im[t * B + b] * mask[t * B + b]; }
    for (let b = 1; b < B - 1; b++) { fr[W - b] = fr[b]; fi[W - b] = -fi[b]; }
    fft(fr, fi); // forward transform of the conjugate gives the inverse, times W
    for (let i = 0; i < W; i++) { out[t * hop + i] += (fr[i] / W) * win[i]; norm[t * hop + i] += win[i] * win[i]; }
  }
  const steady = new Float32Array(x.length), clicks = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    steady[i] = out[i + W] / Math.max(norm[i + W], 1e-9);
    clicks[i] = x[i] - steady[i];
  }
  return { steady, clicks };
}

// x: mono audio at sr. notesIn: [[startSeconds, endSeconds, hz], ...]. onProgress gets 0..1.
// pause, if given, is awaited every 30 ms or so, so a page can stay responsive while this runs on its own thread.
export async function analyze(x, sr, notesIn, onProgress = () => {}, pause = null) {
  let last = performance.now();
  const pad = N;
  const xp = new Float64Array(x.length + 2 * pad + H);
  xp.set(x, pad);
  const pending = notesIn.map((n) => Array.from(n)).sort((a, b) => a[0] - b[0]);
  let pi = 0;
  const nfr = Math.floor((xp.length - N) / H);
  const win = new Float64Array(N), win2 = new Float64Array(N);
  for (let i = 0; i < N; i++) { win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N); win2[i] = win[i] * win[i]; }
  const model = new Float64Array(xp.length);
  let active = [];
  const done = [];
  const fmax = Math.min(0.42 * sr, 11000);
  let gmax = 0;
  const FN = 4 * N, fbin = sr / FN, nMag = Math.min(FN / 2, Math.ceil(5400 / fbin));
  const re = new Float64Array(FN), im = new Float64Array(FN), mag = new Float64Array(nMag);
  const xw = new Float64Array(N);
  const cents = (a, b) => Math.abs(1200 * Math.log2(a / b));

  for (let m = 0; m < nfr; m++) {
    const c = m * H + N / 2, base = m * H;
    if (m % 25 === 0) onProgress(m / nfr);
    if (pause && performance.now() - last > 30) { await pause(); last = performance.now(); }
    // notes coming into view
    while (pi < pending.length && c >= pending[pi][0] * sr + pad - N / 4) {
      const [st, en, f] = pending[pi];
      const o = Math.floor(st * sr) + pad;
      let hit = active.filter((n) => cents(f, n.f0) < 50);
      const fading = hit.filter((n) => n.lastE < 0.05 * n.peak && c > n.hold); // a dying note is not the same note re-picked
      for (const n of fading) { active.splice(active.indexOf(n), 1); done.push(n); }
      hit = hit.filter((n) => !fading.includes(n));
      if (hit.length) { // already sounding: counts as re-picked only if it gets louder
        const h = hit[0];
        h.pre = h.lastE; h.checkUntil = m + 10; h.newOnset = o;
        h.hold = Math.max(h.hold, Math.floor(en * sr) + pad);
      } else {
        active.push({ f0: f, onset: o, m0: m, peak: 0, pre: 0, checkUntil: -1, newOnset: o, rows: [], quiet: 0, hold: Math.floor(en * sr) + pad, lastE: 0 });
      }
      pi++;
    }
    if (!active.length) continue;

    let mean = 0, sq = 0;
    for (let i = 0; i < N; i++) mean += xp[base + i];
    mean /= N;
    for (let i = 0; i < N; i++) { const d = xp[base + i] - mean; sq += d * d; }
    const loud = Math.sqrt(sq / N) > 1e-5;
    if (loud) {
      re.fill(0); im.fill(0);
      for (let i = 0; i < N; i++) re[i] = xp[base + i] * win[i];
      fft(re, im);
      for (let i = 0; i < nMag; i++) mag[i] = Math.hypot(re[i], im[i]);
    }
    // every overtone of every sounding note
    const parts = [];
    active.forEach((nt, i) => {
      if (loud && (m - nt.m0 < 4 || nt.lastE > 0.1 * nt.peak)) nt.f0 = refineF0(mag, fbin, nt.f0);
      nt.K = Math.floor(Math.min(KMAX, fmax / nt.f0));
      for (let k = 0; k < nt.K; k++) if (nt.f0 * (k + 1) < fmax) parts.push([nt.f0 * (k + 1), i, k]);
    });
    if (!parts.length) continue;
    parts.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    // overtones closer than 18 Hz cannot be told apart in one frame: fit them as one
    const groups = [[parts[0]]];
    for (let q = 1; q < parts.length; q++) {
      const g = groups[groups.length - 1];
      if (parts[q][0] - g[g.length - 1][0] < 18) g.push(parts[q]); else groups.push([parts[q]]);
    }
    const G = groups.length;
    const w = new Float64Array(G);
    groups.forEach((g, j) => { let s = 0; for (const p of g) s += p[0]; w[j] = (2 * Math.PI * (s / g.length)) / sr; });

    // least squares: which cosine and sine amounts at each frequency best match the windowed frame
    const Acc = new Float64Array(G * G), Ass = new Float64Array(G * G);
    let trace = 0;
    for (let i = 0; i < G; i++) {
      for (let j = 0; j <= i; j++) {
        const d = winCos(w[i] - w[j]), s = winCos(w[i] + w[j]);
        Acc[i * G + j] = Acc[j * G + i] = 0.5 * (d + s);
        Ass[i * G + j] = Ass[j * G + i] = 0.5 * (d - s);
      }
      trace += Acc[i * G + i] + Ass[i * G + i];
    }
    const ridge = (1e-4 * trace) / (2 * G);
    for (let i = 0; i < G; i++) { Acc[i * G + i] += ridge; Ass[i * G + i] += ridge; }
    for (let i = 0; i < N; i++) xw[i] = xp[base + i] * win2[i];
    const cc = new Float64Array(G), cs = new Float64Array(G);
    for (let j = 0; j < G; j++) {
      const cw = Math.cos(w[j]), sw = Math.sin(w[j]);
      let cr = Math.cos((-w[j] * N) / 2), sr_ = Math.sin((-w[j] * N) / 2), a = 0, b = 0;
      for (let i = 0; i < N; i++) {
        a += xw[i] * cr; b += xw[i] * sr_;
        const t = cr * cw - sr_ * sw; sr_ = sr_ * cw + cr * sw; cr = t;
      }
      cc[j] = a; cs[j] = b;
    }
    solveSPD(Acc, cc, G);
    solveSPD(Ass, cs, G);
    const gamp = new Float64Array(G), gph = new Float64Array(G);
    for (let j = 0; j < G; j++) {
      gamp[j] = Math.hypot(cc[j], cs[j]);
      gph[j] = Math.atan2(-cs[j], cc[j]);
      if (gamp[j] > gmax) gmax = gamp[j];
      const cw = Math.cos(w[j]), sw = Math.sin(w[j]);
      let cr = Math.cos((-w[j] * N) / 2), sr_ = Math.sin((-w[j] * N) / 2);
      for (let i = 0; i < N; i++) {
        model[base + i] += ((cc[j] * cr + cs[j] * sr_) * win[i]) / 2;
        const t = cr * cw - sr_ * sw; sr_ = sr_ * cw + cr * sw; cr = t;
      }
    }

    // hand each fitted level to the note that owns it; shared ones are split by each note's neighbours
    const amps = active.map((nt) => new Float64Array(nt.K)), phs = active.map((nt) => new Float64Array(nt.K));
    const uniq = active.map((nt) => new Uint8Array(nt.K));
    groups.forEach((g, j) => { if (g.length === 1) { const [, i, k] = g[0]; amps[i][k] = gamp[j]; phs[i][k] = gph[j]; uniq[i][k] = 1; } });
    groups.forEach((g, j) => {
      if (g.length === 1) return;
      const est = g.map(([, i, k]) => {
        let lo = -1, hi = -1;
        for (let q = k - 1; q >= 0; q--) if (uniq[i][q]) { lo = q; break; }
        for (let q = k + 1; q < uniq[i].length; q++) if (uniq[i][q]) { hi = q; break; }
        if (lo < 0 && hi < 0) return 1e-9;
        const vals = [];
        if (lo >= 0) vals.push(amps[i][lo]);
        if (hi >= 0) vals.push(amps[i][hi]);
        return vals.reduce((a, b) => a + b, 0) / vals.length + 1e-9;
      });
      const tot = Math.sqrt(est.reduce((a, b) => a + b * b, 0));
      g.forEach(([, i, k], q) => { amps[i][k] = (gamp[j] * est[q]) / tot; phs[i][k] = gph[j]; });
    });
    const keep = [];
    active.forEach((nt, i) => {
      let e = 0;
      for (let k = 0; k < nt.K; k++) if (uniq[i][k]) e += amps[i][k] * amps[i][k];
      const Eu = Math.sqrt(e);
      nt.lastE = Eu;
      nt.peak = Math.max(nt.peak, Eu);
      if (m <= nt.checkUntil && Eu > 1.5 * nt.pre + 1e-6) { nt.onset = nt.newOnset; nt.checkUntil = -1; }
      nt.rows.push({ tau: (c - nt.onset) / sr, f0: nt.f0, amps: amps[i], phs: phs[i] });
      const dead = m - nt.m0 > 6 && c > nt.hold && (Eu < nt.peak * Math.pow(10, -38 / 20) || Eu < gmax * Math.pow(10, -66 / 20));
      nt.quiet = dead ? nt.quiet + 1 : 0;
      if (nt.quiet >= 3) done.push(nt); else keep.push(nt);
    });
    active = keep;
  }
  done.push(...active);

  // pack each note's tracks; sharpen each overtone's frequency from how its phase advances between frames
  const tracks = [];
  for (const nt of done) {
    const R = nt.rows.length;
    if (R < 3) continue;
    let K = Infinity;
    for (const r of nt.rows) K = Math.min(K, r.amps.length);
    let amax = 0;
    for (const r of nt.rows) for (let k = 0; k < K; k++) amax = Math.max(amax, r.amps[k]);
    const Ko = Math.min(OUT_K, K);
    const A = new Float32Array(R * Ko), F = new Float32Array(R * Ko), P0 = new Float32Array(Ko), tau = new Float32Array(R);
    for (let r = 0; r < R; r++) {
      const row = nt.rows[r], prev = nt.rows[r - 1];
      tau[r] = row.tau;
      for (let k = 0; k < Ko; k++) {
        let f = row.f0 * (k + 1);
        if (r > 0) {
          const pred = (2 * Math.PI * 0.5 * (f + prev.f0 * (k + 1)) * H) / sr;
          let d = row.phs[k] - prev.phs[k] - pred;
          d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
          const dev = (d * sr) / (2 * Math.PI * H);
          if (Math.abs(dev) < 12 && row.amps[k] > 1e-4 * amax) f += dev;
        }
        A[r * Ko + k] = row.amps[k];
        F[r * Ko + k] = f;
        if (r === 0) P0[k] = row.phs[k];
      }
    }
    const f0s = nt.rows.map((r) => r.f0).sort((a, b) => a - b);
    tracks.push({ c0: nt.m0 * H + N / 2 - pad, off: nt.hold - pad, f0: f0s[R >> 1], R, K: Ko, A, F, P0, tau });
  }
  if (!tracks.length) throw new Error("no notes were found in this recording");
  tracks.sort((a, b) => a.c0 - b.c0);
  const cat = (key) => {
    const out = new Float32Array(tracks.reduce((s, t) => s + t[key].length, 0));
    let o = 0;
    for (const t of tracks) { out.set(t[key], o); o += t[key].length; }
    return out;
  };
  const res = new Float32Array(x.length);
  let ex = 0, er = 0;
  for (let i = 0; i < x.length; i++) { res[i] = xp[i + pad] - model[i + pad]; ex += x[i] * x[i]; er += res[i] * res[i]; }
  onProgress(1);
  const { steady, clicks } = await splitClicks(res, pause);
  return {
    sr, H, length: x.length,
    notes: tracks.map((t) => ({ c0: t.c0, off: t.off, f0: t.f0, R: t.R, K: t.K })),
    amp: cat("A"), frq: cat("F"), ph: cat("P0"), tau: cat("tau"), steady, clicks,
    leftoverDb: 10 * Math.log10((ex + 1e-20) / (er + 1e-20)),
  };
}
