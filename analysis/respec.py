"""THROWAWAY SPIKE. Re-balance the overtones of a (DI guitar) recording toward an
instrument fingerprint, note by note, keeping the player's pitch, timing and loudness.

  respec.py in.wav out.wav profile.json [--amount 1] [--fade 1] [--stretch 1] [--residual 1]

Method: find note onsets -> find which pitches sound (several at once allowed) ->
per short frame, fit every overtone of every sounding note (least squares) ->
subtract them from the recording (what is left = pick noise, 'residual') ->
re-synthesise each overtone with its level moved toward the fingerprint."""
import argparse
import json
import numpy as np

N, H = 2048, 512
KMAX = 40
NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def hz_name(f):
    m = int(round(69 + 12 * np.log2(f / 440)))
    return f"{NAMES[m % 12]}{m // 12 - 1}"


# ---------- fingerprint ----------
class Profile:
    def __init__(self, path):
        notes = json.load(open(path))["notes"]
        self.lf = np.log([n["f0"] for n in notes])
        self.B = np.array([n["B"] for n in notes])
        self.a = np.full((len(notes), KMAX), -90.0)
        self.d = np.full((len(notes), KMAX), 60.0)
        for i, n in enumerate(notes):
            k = min(KMAX, len(n["a_db"]))
            self.a[i, :k] = n["a_db"][:k]
            self.d[i, :k] = n["decay_db_s"][:k]

    def at(self, f0):
        x = np.log(f0)
        i = int(np.clip(np.searchsorted(self.lf, x) - 1, 0, len(self.lf) - 2))
        w = float(np.clip((x - self.lf[i]) / (self.lf[i + 1] - self.lf[i]), 0, 1))
        mix = lambda v: (1 - w) * v[i] + w * v[i + 1]
        return mix(self.a), mix(self.d), float(np.exp(mix(np.log(self.B + 1e-7))))


# ---------- onsets ----------
def find_onsets(x, sr):
    n, h = 1024, 256
    nfr = (len(x) - n) // h
    w = np.hanning(n)
    prev, flux = None, np.zeros(nfr)
    for m in range(nfr):
        L = np.log1p(200 * np.abs(np.fft.rfft(x[m * h : m * h + n] * w)))
        if prev is not None:
            flux[m] = np.maximum(L - prev, 0).sum()
        prev = L
    flux /= flux.max() + 1e-12
    out = []
    for m in range(1, nfr - 1):
        lo, hi = max(0, m - 14), min(nfr, m + 15)
        if flux[m] == flux[lo:hi].max() and flux[m] > 0.12 + 1.5 * np.median(flux[max(0, m - 40) : hi]):
            out.append(m * h + n // 2)
    return out


# ---------- which pitches are sounding ----------
def stretch_factors(K, B):
    k = np.arange(1, K + 1)
    return k * np.sqrt(1 + B * k * k) / np.sqrt(1 + B)


def detect_f0s(seg, sr, max_notes=8, thresh=0.30):
    nfft = 1 << 16
    X = np.abs(np.fft.rfft(seg * np.hanning(len(seg)), nfft))
    fbin = sr / nfft
    Y = np.sqrt(X / (X.max() + 1e-12))
    Y[Y < 10 ** (-60 / 40)] = 0
    Y[int(5200 / fbin) :] = 0
    res = sr / len(seg)  # true resolution of this window

    def harm(f0, Yc):
        K = int(min(20, 5000 / f0))
        v = np.zeros(K)
        for k in range(1, K + 1):
            f = k * f0
            half = max(0.6 * res, 0.012 * f)
            lo, hi = int((f - half) / fbin), int((f + half) / fbin) + 1
            v[k - 1] = Yc[lo:hi].max()
        return v

    def sal(f0, Yc):
        v = harm(f0, Yc)
        k = np.arange(1, len(v) + 1)
        return float((v * (f0 + 52) / (k * f0 + 320)).sum())

    cands = 70 * 2 ** (np.arange(0, 12 * 4 * 10) / 120)  # 70 Hz .. ~1100 Hz, 10-cent steps
    Yc = Y.copy()
    found, first = [], None
    for _ in range(max_notes):
        s = np.array([sal(f, Yc) for f in cands])
        f0 = cands[int(np.argmax(s))]
        fine = f0 * 2 ** (np.arange(-8, 9) / 1200)
        f0 = fine[int(np.argmax([sal(f, Yc) for f in fine]))]
        v = harm(f0, Yc)
        if len(v) >= 6 and v[0::2][:3].sum() < 0.25 * v[1::2][:3].sum():
            f0 *= 2  # only even overtones present: really an octave up
            v = harm(f0, Yc)
        sc = sal(f0, Yc)
        if first is None:
            first = sc
        if sc < thresh * first or v[0] < 0.05:
            break
        if not any(abs(1200 * np.log2(f0 / g)) < 60 for g, _ in found) and (len(v) < 2 or v[1] > 0.12 * v[0]):
            found.append((float(f0), sc))
        # remove this note's overtones, but only their 'smooth' part so that a
        # second note sharing overtones (octave, fifth) survives
        K = len(v)
        for k in range(1, K + 1):
            nb = [v[j] for j in (k - 2, k) if 0 <= j < K]
            smooth = min(v[k - 1], np.mean(nb)) if nb else v[k - 1]
            keep = (v[k - 1] - smooth) / (v[k - 1] + 1e-12)
            f = k * f0
            half = max(1.2 * res, 0.015 * f)
            lo, hi = int((f - half) / fbin), int((f + half) / fbin) + 1
            Yc[lo:hi] *= keep
    # a pitch sitting exactly on an overtone of another found pitch needs stronger evidence
    out = []
    for f, sc in found:
        r = [f / g for g, _ in found if f / g > 1.5]
        need = 0.0
        for q in r:
            if abs(1200 * np.log2(q / round(q))) < 35:
                need = max(need, 0.4 if round(q) == 2 else 0.6)
        if sc >= need * first:
            out.append(f)
    # the note an octave below a found one hides behind it: look for its own odd overtones
    for f in list(out):
        g = f / 2
        if g < 70 or any(abs(1200 * np.log2(g / h)) < 90 for h in out):
            continue
        top = harm(f, Y)[0]
        odd = [harm(g * q, Y)[0] for q in (1, 3, 5)]
        if odd[0] > 0.3 * top and max(odd[1:]) > 0.2 * top:
            out.append(g)
    return out


def split_clicks(x, sr):
    from scipy.signal import stft, istft
    from scipy.ndimage import median_filter
    _, _, Z = stft(x, sr, nperseg=1024, noverlap=768)
    mag = np.abs(Z)
    steady = median_filter(mag, size=(1, 21))  # smooth along time: keeps sustained tones
    click = median_filter(mag, size=(21, 1))  # smooth along frequency: keeps broadband clicks
    mask = steady**2 / (steady**2 + click**2 + 1e-20)
    a = istft(Z * mask, sr, nperseg=1024, noverlap=768)[1]
    a = np.pad(a, (0, max(0, len(x) - len(a))))[: len(x)]
    return a, x - a


class Note:
    def __init__(self, f0, onset, m):
        self.f0, self.onset, self.m0 = f0, onset, m
        self.B = 0.0
        self.peak = 0.0
        self.pre, self.check_until, self.new_onset = 0.0, -1, onset
        self.rows = []  # per frame: (tau, f0, amps[K], freqs[K], phases[K])
        self.quiet = 0
        self.hold = 0
        self.last_E = 0.0


def refine_f0(mag, fbin, note):
    K = int(min(12, 5000 / note.f0))
    st = stretch_factors(K, note.B)
    cents = np.arange(-40, 41, 2.0)
    cand = note.f0 * 2 ** (cents / 1200)
    idx = cand[:, None] * st[None, :] / fbin
    vals = np.interp(idx.ravel(), np.arange(len(mag)), mag).reshape(idx.shape)
    score = (vals / np.sqrt(np.arange(1, K + 1))).sum(1)
    j = int(np.argmax(score))
    if 0 < j < len(cents) - 1:
        a, b, c = score[j - 1 : j + 2]
        dj = 0.5 * (a - c) / (a - 2 * b + c - 1e-12)
        return note.f0 * 2 ** ((cents[j] + 2 * float(np.clip(dj, -1, 1))) / 1200)
    return cand[j]


def run(x, sr, prof, amount, fade, stretch, res_gain, pick_gain=None, notes_in=None, log=print, progress=None, synth=True):
    """synth=False skips rebuilding audio and only measures the overtone tracks (run.tracks) and the leftover.
    progress, if given, is called with a 0..1 fraction as the frames are worked through."""
    pad = N
    xp = np.concatenate([np.zeros(pad), x, np.zeros(pad + H)])
    onsets = find_onsets(xp, sr) if notes_in is None else []
    pending = sorted(notes_in) if notes_in else []
    pi = 0
    nfr = (len(xp) - N) // H
    win = np.hanning(N + 1)[:N]
    nn = np.arange(N) - N // 2
    model = np.zeros(len(xp))
    active, done = [], []
    oi = 0
    fmax = min(0.42 * sr, 11000)
    gmax = 0.0
    for m in range(nfr):
        c = m * H + N // 2
        frame = xp[m * H : m * H + N]
        if progress is not None and m % 25 == 0:
            progress(m / nfr)
        # new onset coming into view: work out which pitches start here
        while oi < len(onsets) and c >= onsets[oi] - N // 4:
            o = onsets[oi]
            nxt = onsets[oi + 1] if oi + 1 < len(onsets) else len(xp) - pad
            s0 = o + int(0.03 * sr)
            L = int(min(8192, nxt - s0 - 256))
            if L >= 1500:
                f0s = detect_f0s(xp[s0 : s0 + L], sr)
                fresh = []
                for f in f0s:
                    hit = [n for n in active if abs(1200 * np.log2(f / n.f0)) < 50]
                    fading = [n for n in hit if n.last_E < 0.05 * n.peak]
                    for n in fading:  # a dying note is not the same note being re-picked
                        active.remove(n)
                        done.append(n)
                    hit = [n for n in hit if n not in fading]
                    if hit:  # already sounding: re-picked only if it gets louder
                        hit[0].pre, hit[0].check_until, hit[0].new_onset = hit[0].last_E, m + 10, o
                    else:
                        nt = Note(f, o, m)
                        active.append(nt)
                        fresh.append(f)
                log(f"  {(o - pad) / sr:6.2f}s  heard {[hz_name(f) for f in sorted(f0s)]}"
                    f"  new {[hz_name(f) for f in sorted(fresh)]}")
            oi += 1
        # notes supplied by an outside note detector
        while pi < len(pending) and c >= pending[pi][0] * sr + pad - N // 4:
            st, en, f = pending[pi]
            o = int(st * sr) + pad
            hit = [n for n in active if abs(1200 * np.log2(f / n.f0)) < 50]
            fading = [n for n in hit if n.last_E < 0.05 * n.peak and c > n.hold]
            for n in fading:
                active.remove(n)
                done.append(n)
            hit = [n for n in hit if n not in fading]
            if hit:
                hit[0].pre, hit[0].check_until, hit[0].new_onset = hit[0].last_E, m + 10, o
                hit[0].hold = max(hit[0].hold, int(en * sr) + pad)
            else:
                nt = Note(f, o, m)
                nt.hold = int(en * sr) + pad
                active.append(nt)
            pi += 1
        if not active:
            continue
        mag = np.abs(np.fft.rfft(frame * win, 4 * N))
        fbin = sr / (4 * N)
        parts = []  # (freq, note index, k)
        for i, nt in enumerate(active):
            if frame.std() > 1e-5 and (m - nt.m0 < 4 or nt.last_E > 0.1 * nt.peak):
                nt.f0 = refine_f0(mag, fbin, nt)
            K = int(min(KMAX, fmax / nt.f0))
            fk = nt.f0 * stretch_factors(K, nt.B)
            parts += [(fk[k], i, k) for k in range(K) if fk[k] < fmax]
        parts.sort()
        groups = [[parts[0]]]
        for p in parts[1:]:
            if p[0] - groups[-1][-1][0] < 18.0:
                groups[-1].append(p)
            else:
                groups.append([p])
        gf = np.array([np.mean([p[0] for p in g]) for g in groups])
        ph = 2 * np.pi * gf[None, :] * nn[:, None] / sr
        M = np.hstack([np.cos(ph), np.sin(ph)])
        Mw = M * win[:, None]
        G = Mw.T @ Mw
        G[np.diag_indices_from(G)] += 1e-4 * np.trace(G) / len(G)
        coef = np.linalg.solve(G, Mw.T @ (frame * win))
        model[m * H : m * H + N] += (M @ coef) * win / 2.0
        ng = len(groups)
        gamp = np.hypot(coef[:ng], coef[ng:])
        gph = np.arctan2(-coef[ng:], coef[:ng])
        gmax = max(gmax, gamp.max())
        # hand each group's level to the notes that own it
        amps = [np.zeros(int(min(KMAX, fmax / nt.f0))) for nt in active]
        phs = [np.zeros(len(a)) for a in amps]
        uniq = [np.zeros(len(a), bool) for a in amps]
        shared = []
        for g, a, p in zip(groups, gamp, gph):
            if len(g) == 1:
                _, i, k = g[0]
                amps[i][k], phs[i][k], uniq[i][k] = a, p, True
            else:
                shared.append((g, a, p))
        for g, a, p in shared:
            est = []
            for _, i, k in g:
                u = np.flatnonzero(uniq[i])
                if len(u):
                    lo, hi = u[u < k], u[u > k]
                    vals = [amps[i][lo[-1]]] if len(lo) else []
                    vals += [amps[i][hi[0]]] if len(hi) else []
                    est.append(float(np.mean(vals)) + 1e-9)
                else:
                    est.append(1e-9)
            est = np.array(est)
            share = est / np.sqrt((est**2).sum())
            for (_, i, k), s in zip(g, share):
                amps[i][k], phs[i][k] = a * s, p
        keep = []
        for i, nt in enumerate(active):
            E_u = float(np.sqrt((amps[i][uniq[i]] ** 2).sum()))
            nt.last_E = E_u
            nt.peak = max(nt.peak, E_u)
            if m <= nt.check_until and E_u > 1.5 * nt.pre + 1e-6:
                nt.onset, nt.check_until = nt.new_onset, -1
            K = len(amps[i])
            nt.rows.append(((c - nt.onset) / sr, nt.f0, amps[i], nt.f0 * stretch_factors(K, nt.B), phs[i]))
            age = m - nt.m0
            dead = age > 6 and c > nt.hold and (E_u < nt.peak * 10 ** (-38 / 20) or E_u < gmax * 10 ** (-66 / 20))
            nt.quiet = nt.quiet + 1 if dead else 0
            if nt.quiet >= 3:
                done.append(nt)
            else:
                keep.append(nt)
        active = keep
    done += active

    # ---------- rebuild ----------
    residual = xp - model
    new = np.zeros(len(xp))
    run.tracks = []
    same = np.zeros(len(xp))
    for nt in done:
        R = len(nt.rows)
        if R < 3:
            continue
        K = min(len(r[2]) for r in nt.rows)
        tau = np.array([r[0] for r in nt.rows])
        A = np.array([r[2][:K] for r in nt.rows])
        F = np.array([r[3][:K] for r in nt.rows])
        P = np.array([r[4][:K] for r in nt.rows])
        # true overtone frequency from how the phase advances between frames
        pred = 2 * np.pi * 0.5 * (F[1:] + F[:-1]) * H / sr
        dev = np.angle(np.exp(1j * (P[1:] - P[:-1] - pred))) * sr / (2 * np.pi * H)
        dev = np.where((np.abs(dev) < 12) & (A[1:] > 1e-4 * A.max()), dev, 0.0)
        F[1:] += dev
        f_mean = float(np.median([r[1] for r in nt.rows]))
        run.tracks.append(dict(c0=nt.m0 * H + N // 2 - pad, tau=tau.astype(np.float32), f0=f_mean,
                               off=int((nt.hold if nt.hold else nt.m0 * H + N // 2 + R * H) - pad),
                               A=A.astype(np.float32), F=F.astype(np.float32), P0=P[0].astype(np.float32)))
        if not synth:
            continue
        a_db, d_db, Bp = prof.at(f_mean)
        k = np.arange(1, K + 1)
        tpos = np.maximum(tau, 0)[:, None]
        Pk = 10 ** ((a_db[None, :K] - fade * d_db[None, :K] * tpos) / 20)
        Fnew = F * (np.sqrt(1 + Bp * k * k) / np.sqrt(1 + Bp))[None, :] ** stretch
        ok = Fnew < 0.45 * sr
        Pk = Pk * ok
        E = np.sqrt((A**2).sum(1, keepdims=True))
        tgt = E * Pk / (np.sqrt((Pk**2).sum(1, keepdims=True)) + 1e-12)
        move = amount * (np.log(tgt + 1e-7) - np.log(A + 1e-7))
        if amount > 1:  # overshoot past the fingerprint: keep it bounded, keep the note's loudness
            move = np.clip(move, -np.log(10) * 46 / 20, np.log(10) * 46 / 20)
        Anew = np.exp(np.log(A + 1e-7) + move) * ok
        if amount > 1:
            Anew *= E / (np.sqrt((Anew**2).sum(1, keepdims=True)) + 1e-12)
        c0 = nt.m0 * H + N // 2
        centers = c0 + np.arange(-1, R + 1) * H
        s = np.arange(centers[0], min(centers[-1], len(xp)))
        z = np.zeros((1, K))
        for amp, frq, dst in ((np.vstack([z, Anew, z]), np.vstack([Fnew[:1], Fnew, Fnew[-1:]]), new),
                              (np.vstack([z, A, z]), np.vstack([F[:1], F, F[-1:]]), same)):
            for j in range(K):
                a = np.interp(s, centers, amp[:, j])
                f = np.interp(s, centers, frq[:, j])
                phase = np.cumsum(2 * np.pi * f / sr)
                phase += P[0, j] - phase[H]
                dst[s] += a * np.cos(phase)
    cut = slice(pad, pad + len(x))
    run.notes = [((nt.m0 * H + N // 2 - pad) / sr, ((nt.m0 + len(nt.rows)) * H + N // 2 - pad) / sr,
                  float(np.median([r[1] for r in nt.rows]))) for nt in done if len(nt.rows) >= 3]
    left = residual[cut]
    if pick_gain is None:
        mixed = left * res_gain
    else:  # split the leftover into clicks (pick) and steady sound (anything the note finder missed)
        steady, clicks = split_clicks(left, sr)
        mixed = steady * res_gain + clicks * pick_gain
    return (mixed + new[cut], left, left + same[cut], len(done), onsets)


if __name__ == "__main__":
    import soundfile as sf

    ap = argparse.ArgumentParser()
    ap.add_argument("inp")
    ap.add_argument("out")
    ap.add_argument("profile")
    ap.add_argument("--amount", type=float, default=1.0)
    ap.add_argument("--fade", type=float, default=1.0)
    ap.add_argument("--stretch", type=float, default=1.0)
    ap.add_argument("--residual", type=float, default=1.0)
    ap.add_argument("--debug", action="store_true")
    ap.add_argument("--notes")
    ap.add_argument("--notes-in")
    ap.add_argument("--pick", type=float, default=None)
    a = ap.parse_args()
    x, sr = sf.read(a.inp, always_2d=True)
    x = x.mean(axis=1)
    y, res, same, n_notes, onsets = run(x, sr, Profile(a.profile), a.amount, a.fade, a.stretch, a.residual, a.pick,
                                        json.load(open(a.notes_in)) if a.notes_in else None)
    if a.notes:
        json.dump(run.notes, open(a.notes, 'w'))
    rms = lambda v: 20 * np.log10(np.sqrt(np.mean(v**2)) + 1e-12)
    print(f"notes tracked: {n_notes}   onsets: {len(onsets)}")
    print(f"input {rms(x):.1f} dB   leftover after removing overtones {rms(res):.1f} dB "
          f"({rms(res) - rms(x):.1f} dB below input)")
    y *= 10 ** ((rms(x) - rms(y)) / 20)  # match loudness to input for fair A/B
    pk = np.abs(y).max()
    if pk > 0.98:
        y *= 0.98 / pk
    sf.write(a.out, y, sr, subtype="PCM_24")
    if a.debug:
        sf.write(a.out.replace(".wav", "_leftover.wav"), res, sr, subtype="PCM_24")
        sf.write(a.out.replace(".wav", "_rebuilt_unchanged.wav"), same, sr, subtype="PCM_24")
    print("wrote", a.out)
