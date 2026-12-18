// Page logic: loads the analysed guitar clips, builds the knobs, wires them to the sound engine, draws the displays.
import {
  Engine, SPEC, KMAX, NOTE_DESTS, GLOBAL_DESTS, FOL_STEP, LFOS, ENVS, SOURCE_IDS, MAX_MODS, newSources, defaults, cutoffHz, adsr,
  lfoValue, modulate, driveGain, saturate, intervalShape, ivBand, IV_NAMES, IV_MIN_DB, seriesRatios, textureGains, filterGain, buildClip, readWav, handle,
} from "./core.js";

const CLIPS = window.LAB_CLIPS; // [{id, label, ...}] set in index.html
const $ = (id) => document.getElementById(id);

const pct = (v) => Math.round(v * 100) + "%";
const secs = (v) => (v < 1 ? Math.round(v * 1000) + " ms" : v.toFixed(2) + " s");
const signed = (v, d = 2) => (v > 0 ? "+" : "") + v.toFixed(d);
const envKnobs = (e, what) => [
  { id: e.A, label: "Attack", taper: "sq", fmt: secs, hint: `Rise time of ${what}, from each note start.` },
  { id: e.D, label: "Decay", taper: "sq", fmt: secs, hint: "Fall time to the sustain level." },
  { id: e.S, label: "Sustain", fmt: pct, hint: "Level it holds while the note is held." },
  { id: e.R, label: "Release", taper: "sq", fmt: secs, hint: "Fall time after the note is let go." },
];

// Every knob: where it lives, what it is called, how its value reads, and what it does.
const KNOBS = {
  series: [
    { id: "spacing", label: "Spacing", fmt: (v) => v.toFixed(2) + "×", hint: "Step between overtones. 1 is a normal string, 2 keeps only the odd positions (hollow), 0.5 packs them twice as close." },
    { id: "stretch", label: "Stretch", fmt: (v) => signed(v, 3), hint: "Above 0 the upper overtones go sharp, like a bell. Below 0 they go flat." },
    { id: "snap", label: "Snap", fmt: pct, hint: "Pulls every overtone onto the nearest note of the chosen interval set." },
  ],
  texture: [
    { id: "tilt", label: "Brightness", fmt: (v) => signed(v, 1) + " dB", hint: "Turns upper overtones down or up, in dB per octave." },
    { id: "oddEven", label: "Even / odd", fmt: (v) => signed(v, 2), hint: "Right keeps odd overtones only. Left keeps even ones plus the note itself." },
    { id: "count", label: "Overtones", step: 1, fmt: (v) => String(Math.round(v)), hint: "How many overtones play. 1 leaves a pure tone at the note's pitch." },
    { id: "fade", label: "Highs fade", fmt: (v) => signed(v, 1), hint: "Above 0, high overtones die away faster after each note starts. Below 0, they linger." },
    { id: "shimmer", label: "Shimmer", fmt: pct, hint: "Each overtone's level wobbles on its own." },
    { id: "drift", label: "Drift", fmt: (v) => v.toFixed(1) + " ct", hint: "Each overtone's pitch wanders on its own, in cents." },
    { id: "pick", label: "Pick", fmt: pct, hint: "Level of the recorded pick click at the start of each note. Turn it down when using a slow attack." },
    { id: "leftover", label: "Leftover", fmt: pct, hint: "Everything the analysis did not capture as an overtone. Turn down for a cleaner, more synthetic tone." },
  ],
  amp: [
    { id: "ampA", label: "Attack", taper: "sq", fmt: secs, hint: "How long each note takes to swell in." },
    { id: "ampD", label: "Decay", taper: "sq", fmt: secs, hint: "How long each note takes to settle from its peak to the sustain level." },
    { id: "ampS", label: "Sustain", fmt: pct, hint: "Level each note holds at, relative to how the guitar actually rang." },
    { id: "ampR", label: "Release", taper: "sq", fmt: secs, hint: "How quickly a note dies once the player lets it go. Short makes notes tight and clipped." },
  ],
  master: [
    { id: "mix", label: "Dry / wet", fmt: pct, hint: "Blends the untouched recording (0%) with the processed sound (100%). The Dry side switch in Saturation can drive the untouched recording too." },
  ],
  sat: [
    { id: "drive", label: "Drive", fmt: pct, hint: "How hard the signal is pushed into saturation. Quiet parts get louder and grittier, peaks get squashed." },
  ],
  filter: [
    { id: "cutoff", label: "Cutoff", fmt: (v) => { const f = cutoffHz(v); return f >= 1000 ? (f / 1000).toFixed(1) + " kHz" : Math.round(f) + " Hz"; }, hint: "Where the master filter acts." },
    { id: "res", label: "Resonance", fmt: pct, hint: "Emphasis at the cutoff." },
  ],
};
LFOS.forEach((l) => { KNOBS[l.id] = [{ id: l.rate, label: "Rate", taper: "log", fmt: (v) => v.toFixed(2) + " Hz", hint: "How fast this LFO cycles. Drop another LFO's chip here to make it speed up and slow down." }]; });
ENVS.forEach((e) => { KNOBS[e.id] = envKnobs(e, "this modulation envelope"); });

const DESTS = [...NOTE_DESTS, ...GLOBAL_DESTS];
const DEST_LABELS = {
  spacing: "Spacing", stretch: "Stretch", snap: "Snap", tilt: "Brightness", oddEven: "Even / odd", count: "Overtones",
  fade: "Highs fade", shimmer: "Shimmer", drift: "Drift", pick: "Pick", leftover: "Leftover", drive: "Saturation drive", cutoff: "Filter cutoff", res: "Filter resonance", mix: "Dry / wet",
  lfo1Rate: "LFO 1 rate", lfo2Rate: "LFO 2 rate", lfo3Rate: "LFO 3 rate",
};
const SRC = {
  lfo1: { label: "LFO 1", color: "#7fd6e8" }, lfo2: { label: "LFO 2", color: "#5fb0ff" }, lfo3: { label: "LFO 3", color: "#b9a6ff" },
  env1: { label: "Env 1", color: "#ff8f7a" }, env2: { label: "Env 2", color: "#ff9fd0" }, env3: { label: "Env 3", color: "#f08cff" },
  fol: { label: "Follower", color: "#c5ea5c" },
};
const bipolarSrc = (id) => id.startsWith("lfo");
const SNAP_LABELS = { octaves: "Octaves only", fifths: "Octaves and fifths", major: "Major chord", minor: "Minor chord", sus4: "Sus4 chord", wholetone: "Whole-tone scale" };
const mod = (src, dst, amt) => ({ src, dst, amt });
const PRESETS = {
  "Untouched": {},
  "Hollow": { spacing: 2 },
  "Bell": { stretch: 0.12, fade: 12, tilt: -2 },
  "Glass": { spacing: 1.5, tilt: 3, fade: 8, shimmer: 0.3 },
  "Fifths organ": { snap: 1, snapSet: "fifths", tilt: -3, pick: 0 },
  "Minor ghost": { snap: 1, snapSet: "minor" },
  "Soft pad": { tilt: -6, count: 12, shimmer: 0.5, drift: 8, pick: 0, leftover: 0.3 },
  "Sub octave": { spacing: 0.5, tilt: -3 },
  "Bowed swell": { ampOn: true, ampA: 0.35, pick: 0, leftover: 0.4, tilt: -3 },
  "Touch wah": { fType: "lp", cutoff: 0.3, res: 0.65, mods: [mod("fol", "cutoff", 0.55)] },
  "Pluck sweep": { fType: "lp", cutoff: 0.25, res: 0.5, e1D: 0.35, mods: [mod("env1", "cutoff", 0.6)] },
  "Seasick": { lfo1Rate: 0.6, drift: 6, mods: [mod("lfo1", "stretch", 0.15)] },
  "Tremolo glass": { spacing: 1.5, lfo1Rate: 6, lfo1Shape: "triangle", mods: [mod("lfo1", "tilt", 0.4)] },
  "Fuzz harmonics": { drive: 0.7, satTarget: "harm", tilt: -2 },
  "Driven guitar, clean overtones": { drive: 0.6, satTarget: "dry", pick: 1.3 },
  "Moving parts": { fType: "lp", cutoff: 0.45, res: 0.4, lfo2Rate: 0.3, e2A: 0.2, e2D: 0.8,
    mods: [mod("lfo1", "tilt", 0.2), mod("lfo2", "spacing", 0.08), mod("env1", "cutoff", 0.4), mod("env2", "stretch", 0.2), mod("fol", "count", -0.5)] },
};

const state = { clip: CLIPS[0].id, p: defaults() };
const view = { lfo: 0, env: 0, tab: "main" }; // which LFO and which mod envelope are showing
const clips = {};
const knobs = {};
let ctx = null, node = null, analyser = null, local = null, send = () => {};
let pos = 0, playing = false, loop = true;
const eng = { src: null, lfoPh: [0, 0, 0] }; // what the engine last reported about its modulation sources

// ---------- knobs ----------
const A0 = 135, SWEEP = 270;
const arc = (r) => {
  const pt = (deg) => [(32 + r * Math.cos((deg * Math.PI) / 180)).toFixed(2), (32 + r * Math.sin((deg * Math.PI) / 180)).toFixed(2)];
  const [sx, sy] = pt(A0), [ex, ey] = pt(A0 + SWEEP);
  return `M${sx} ${sy} A${r} ${r} 0 1 1 ${ex} ${ey}`;
};
const ARC = arc(26), ARC_MOD = arc(32);
// Show the stretch of an arc from a to b (both 0..1 along the knob's travel).
function span(path, a, b) {
  path.setAttribute("stroke-dasharray", `${Math.max(0.01, (b - a) * 100).toFixed(2)} 200`);
  path.setAttribute("stroke-dashoffset", (-a * 100).toFixed(2));
}

function makeKnob(k) {
  const s = SPEC[k.id];
  const toN = (v) => {
    const n = k.taper === "log" ? Math.log(v / s.min) / Math.log(s.max / s.min) : (v - s.min) / (s.max - s.min);
    return k.taper === "sq" ? Math.sqrt(Math.max(0, n)) : n;
  };
  const toV = (n) => {
    n = Math.min(1, Math.max(0, n));
    let v = k.taper === "log" ? s.min * Math.pow(s.max / s.min, n) : s.min + (s.max - s.min) * (k.taper === "sq" ? n * n : n);
    if (k.step) v = Math.round(v / k.step) * k.step;
    return v;
  };
  const bipolar = s.min < 0;
  const isDest = DESTS.includes(k.id);
  const el = document.createElement("div");
  el.className = "knob";
  el.id = "k-" + k.id;
  el.tabIndex = 0;
  el.setAttribute("role", "slider");
  el.setAttribute("aria-label", k.label);
  if (isDest) el.dataset.dest = k.id;
  el.dataset.hint = k.label + ": " + k.hint + (isDest ? " Drop a modulation chip here to make it move." : "");
  el.innerHTML =
    `<svg viewBox="-4 -4 72 72" aria-hidden="true"><path class="mrange" d="${ARC_MOD}" pathLength="100"/>` +
    `<path class="mlive" d="${ARC_MOD}" pathLength="100"/><path class="mdot" d="${ARC_MOD}" pathLength="100"/>` +
    `<path class="track" d="${ARC}" pathLength="100"/><path class="val" d="${ARC}" pathLength="100"/>` +
    `<circle class="cap" cx="32" cy="32" r="18"/><line class="ptr" x1="32" y1="32" x2="48" y2="32"/></svg>` +
    `<span class="name"></span><span class="read"></span>`;
  el.querySelector(".name").textContent = k.label;
  const q = (c) => el.querySelector(c);
  const val = q(".val"), ptr = q(".ptr"), read = q(".read"), mrange = q(".mrange"), mlive = q(".mlive"), mdot = q(".mdot");
  const draw = () => {
    const v = state.p[k.id], n = toN(v);
    const from = bipolar ? Math.min(n, 0.5) : 0, len = bipolar ? Math.abs(n - 0.5) : n;
    span(val, from, from + len);
    val.style.opacity = !bipolar && len < 0.004 ? 0 : 1;
    ptr.setAttribute("transform", `rotate(${A0 + SWEEP * n} 32 32)`);
    read.textContent = k.fmt(v);
    el.setAttribute("aria-valuetext", k.fmt(v));
    el.setAttribute("aria-valuenow", String(v));
  };
  // Modulation ring: the faint arc is how far the sources can push this knob, the bright part and dot are where it is now.
  const showMod = (live, slots) => {
    el.classList.toggle("modded", slots.length > 0);
    if (!slots.length) return;
    const n0 = toN(state.p[k.id]);
    let lo = n0, hi = n0;
    for (const m of slots) {
      if (bipolarSrc(m.src)) { lo -= Math.abs(m.amt); hi += Math.abs(m.amt); }
      else if (m.amt > 0) hi += m.amt; else lo += m.amt;
    }
    const clamp = (x) => Math.min(1, Math.max(0, x));
    const nl = clamp(toN(live));
    const color = slots.every((m) => m.src === slots[0].src) ? SRC[slots[0].src].color : "#f1ebd9";
    for (const path of [mrange, mlive, mdot]) path.style.stroke = color;
    span(mrange, clamp(lo), clamp(hi));
    span(mlive, Math.min(n0, nl), Math.max(n0, nl));
    span(mdot, nl, nl);
  };
  const set = (n) => { state.p[k.id] = toV(n); changed(); };
  let drag = null;
  el.addEventListener("pointerdown", (e) => {
    el.setPointerCapture(e.pointerId);
    drag = { y: e.clientY, n: toN(state.p[k.id]) };
    el.focus();
  });
  el.addEventListener("pointermove", (e) => { if (drag) set(drag.n + (drag.y - e.clientY) / (e.shiftKey ? 900 : 180)); });
  el.addEventListener("pointerup", () => { drag = null; });
  el.addEventListener("pointercancel", () => { drag = null; });
  el.addEventListener("dblclick", () => { state.p[k.id] = s.def; changed(); });
  el.addEventListener("wheel", (e) => { e.preventDefault(); set(toN(state.p[k.id]) - Math.sign(e.deltaY) * (e.shiftKey ? 0.002 : 0.01)); }, { passive: false });
  el.addEventListener("keydown", (e) => {
    const step = k.step ? k.step / (s.max - s.min) : e.shiftKey ? 0.1 : 0.01;
    const n = toN(state.p[k.id]);
    if (e.key === "ArrowUp" || e.key === "ArrowRight") set(n + step);
    else if (e.key === "ArrowDown" || e.key === "ArrowLeft") set(n - step);
    else if (e.key === "Home") set(0);
    else if (e.key === "End") set(1);
    else if (e.key === "Delete" || e.key === "Backspace") { state.p[k.id] = s.def; changed(); }
    else return;
    e.preventDefault();
  });
  knobs[k.id] = { draw, showMod };
  return el;
}

// ---------- modulation: chips, drag to assign, slot list ----------
function addMod(src, dst) {
  const mods = state.p.mods;
  if (mods.some((m) => m.src === src && m.dst === dst)) {
    $("info").textContent = `${SRC[src].label} already moves ${DEST_LABELS[dst]}. Change how far in the Modulation list.`;
    return;
  }
  if (mods.length >= MAX_MODS) {
    $("info").textContent = `All ${MAX_MODS} modulation slots are in use. Remove one first.`;
    return;
  }
  mods.push({ src, dst, amt: 0.3 });
  $("info").textContent = `${SRC[src].label} now moves ${DEST_LABELS[dst]}. Set how far in the Modulation list.`;
  changed();
}

function makeChip(id, onPick) {
  const b = document.createElement("button");
  b.className = "chip";
  b.id = "chip-" + id;
  b.style.setProperty("--c", SRC[id].color);
  b.dataset.hint = `${SRC[id].label}: drag onto any knob with a dashed ring to make it move that knob. That includes another LFO's Rate.` + (onPick ? " Click to show its controls." : "");
  b.append(SRC[id].label, document.createElement("i"));
  let drag = null;
  const targetAt = (e) => document.elementFromPoint(e.clientX, e.clientY)?.closest(".knob[data-dest]") || null;
  const clear = () => document.querySelectorAll(".knob.drop").forEach((k) => k.classList.remove("drop"));
  const end = () => {
    if (drag?.ghost) drag.ghost.remove();
    document.body.classList.remove("dragging");
    clear();
    drag = null;
  };
  b.addEventListener("pointerdown", (e) => { b.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, ghost: null }; });
  b.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (!drag.ghost) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
      drag.ghost = document.createElement("div");
      drag.ghost.className = "ghost";
      drag.ghost.textContent = SRC[id].label;
      drag.ghost.style.setProperty("--c", SRC[id].color);
      document.body.appendChild(drag.ghost);
      document.body.classList.add("dragging");
      $("info").textContent = `Drop ${SRC[id].label} on a knob with a dashed ring.`;
    }
    drag.ghost.style.left = e.clientX + "px";
    drag.ghost.style.top = e.clientY + "px";
    clear();
    targetAt(e)?.classList.add("drop");
  });
  b.addEventListener("pointerup", (e) => {
    const dragged = drag?.ghost, t = dragged ? targetAt(e) : null;
    end();
    if (t) addMod(id, t.dataset.dest);
    else if (!dragged && onPick) onPick();
  });
  b.addEventListener("pointercancel", end);
  b.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && onPick) { e.preventDefault(); onPick(); } });
  return b;
}

function options(select, map) {
  for (const [v, label] of Object.entries(map)) select.add(new Option(label, v));
}

let builtRows = -1;
function renderMatrix() {
  const mods = state.p.mods, box = $("matrix");
  if (builtRows !== mods.length) {
    box.textContent = "";
    if (!mods.length) {
      const p = document.createElement("p");
      p.className = "empty";
      p.textContent = "Nothing is being modulated. Drag an LFO, envelope or Follower chip onto a knob, or press Add slot.";
      box.appendChild(p);
    }
    mods.forEach((m, i) => {
      const row = document.createElement("div");
      row.className = "mrow";
      row.dataset.hint = "A modulation slot: the source, the knob it moves, and how far. Negative amounts move the knob the other way.";
      row.innerHTML =
        `<span class="sw" id="msw-${i}"></span><select id="ms-${i}" aria-label="Source ${i + 1}"></select><span class="to">moves</span>` +
        `<select id="md-${i}" aria-label="Destination ${i + 1}"></select>` +
        `<input type="range" id="ma-${i}" min="-100" max="100" step="1" aria-label="Amount ${i + 1}"><output id="mo-${i}"></output>` +
        `<button id="mx-${i}" aria-label="Remove slot ${i + 1}">Remove</button>`;
      box.appendChild(row);
      options($("ms-" + i), Object.fromEntries(SOURCE_IDS.map((s) => [s, SRC[s].label])));
      options($("md-" + i), DEST_LABELS);
      $("ms-" + i).addEventListener("change", (e) => { state.p.mods[i].src = e.target.value; changed(); });
      $("md-" + i).addEventListener("change", (e) => { state.p.mods[i].dst = e.target.value; changed(); });
      $("ma-" + i).addEventListener("input", (e) => { state.p.mods[i].amt = Number(e.target.value) / 100; changed(); });
      $("mx-" + i).addEventListener("click", () => { state.p.mods.splice(i, 1); changed(); });
    });
    builtRows = mods.length;
  }
  mods.forEach((m, i) => {
    $("ms-" + i).value = m.src;
    $("md-" + i).value = m.dst;
    $("ma-" + i).value = Math.round(m.amt * 100);
    $("mo-" + i).textContent = (m.amt > 0 ? "+" : "") + Math.round(m.amt * 100) + "%";
    $("msw-" + i).style.setProperty("--c", SRC[m.src].color);
  });
}

// ---------- advanced page: one column per interval ----------
const IV_SHORT = ["Root", "♭2", "2", "♭3", "3", "4", "♯4", "5", "♭6", "6", "♭7", "7", "Oct"];
function buildIntervals() {
  IV_NAMES.forEach((name, i) => {
    const col = document.createElement("div");
    col.className = "ivcol";
    col.dataset.hint = `${name}: the level and tuning of every overtone that lands on this interval above the note. The small numbers are the overtones there now.`;
    col.innerHTML =
      `<span class="ivname">${IV_SHORT[i]}</span><span class="ivwho" id="ivw-${i}"></span>` +
      `<input type="range" class="vert" id="ivg-${i}" min="${IV_MIN_DB}" max="12" step="0.5" aria-label="${name} level">` +
      `<output id="ivgo-${i}"></output>` +
      `<input type="range" id="ivt-${i}" min="-100" max="100" step="1" aria-label="${name} tuning"><output id="ivto-${i}"></output>`;
    $("ivcols").appendChild(col);
    $("ivg-" + i).addEventListener("input", (e) => { state.p.ivGain[i] = Number(e.target.value); changed(); });
    $("ivt-" + i).addEventListener("input", (e) => { state.p.ivTune[i] = Number(e.target.value); changed(); });
    $("ivg-" + i).addEventListener("dblclick", () => { state.p.ivGain[i] = 0; changed(); });
    $("ivt-" + i).addEventListener("dblclick", () => { state.p.ivTune[i] = 0; changed(); });
  });
  $("ivResetG").addEventListener("click", () => { state.p.ivGain.fill(0); changed(); });
  $("ivResetT").addEventListener("click", () => { state.p.ivTune.fill(0); changed(); });
  $("ivPower").addEventListener("click", () => { state.p.ivGain = state.p.ivGain.map((_, i) => ([0, 7, 12].includes(i) ? 0 : IV_MIN_DB)); changed(); });
  for (const t of ["main", "adv"]) $("tab-" + t).addEventListener("click", () => { view.tab = t; sync(); });
}

function syncIntervals() {
  const p = state.p, ratio = seriesRatios(p), who = IV_NAMES.map(() => []);
  for (let k = 1; k <= Math.round(p.count); k++) who[k === 1 ? 0 : ivBand(Math.round(12 * Math.log2(ratio[k])))].push(k);
  IV_NAMES.forEach((_, i) => {
    $("ivg-" + i).value = p.ivGain[i];
    $("ivt-" + i).value = p.ivTune[i];
    $("ivgo-" + i).textContent = p.ivGain[i] <= IV_MIN_DB ? "Off" : (p.ivGain[i] > 0 ? "+" : "") + p.ivGain[i].toFixed(1);
    $("ivto-" + i).textContent = (p.ivTune[i] > 0 ? "+" : "") + p.ivTune[i] + " ct";
    $("ivw-" + i).textContent = who[i].length ? who[i].slice(0, 4).join(" ") + (who[i].length > 4 ? " …" : "") : "none";
  });
  for (const t of ["main", "adv"]) $("tab-" + t).setAttribute("aria-selected", String(view.tab === t));
  $("modules").hidden = view.tab !== "main";
  $("adv").hidden = view.tab !== "adv";
}

// ---------- state to screen ----------
function sync() {
  for (const k of Object.values(knobs)) k.draw();
  $("snapSet").value = state.p.snapSet;
  $("fType").value = state.p.fType;
  $("satTarget").value = state.p.satTarget;
  $("satDry").setAttribute("aria-pressed", String(state.p.satDry));
  $("satDry").textContent = "Dry side: " + (state.p.satDry ? "on" : "off");
  $("lfoShape").value = state.p[LFOS[view.lfo].shape];
  $("clip").value = state.clip;
  $("ampOn").setAttribute("aria-pressed", String(state.p.ampOn));
  $("ampOn").textContent = state.p.ampOn ? "On" : "Off";
  $("bypass").setAttribute("aria-pressed", String(state.p.bypass));
  $("loop").setAttribute("aria-pressed", String(loop));
  $("play").textContent = playing ? "Pause" : "Play";
  document.querySelector(".m-amp").classList.toggle("idle", !state.p.ampOn);
  document.querySelector(".m-filter").classList.toggle("idle", state.p.fType === "off");
  syncIntervals();
  LFOS.forEach((l, i) => { $("knobs-" + l.id).hidden = i !== view.lfo; $("chip-" + l.id).classList.toggle("sel", i === view.lfo); });
  ENVS.forEach((e, i) => { $("knobs-" + e.id).hidden = i !== view.env; $("chip-" + e.id).classList.toggle("sel", i === view.env); });
  renderMatrix();
}

function changed() {
  send({ type: "params", p: JSON.parse(JSON.stringify(state.p)) });
  sync();
  drawStatic();
}

// ---------- drawing ----------
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function fit(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(60, canvas.clientWidth), h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  return [g, w, h];
}

function curve(id, fn, opts = {}) {
  const [g, w, h] = fit($(id));
  g.strokeStyle = opts.color || css("--trace");
  g.lineWidth = 1.6;
  g.lineJoin = "round";
  g.beginPath();
  for (let x = 0; x <= w; x += 1) {
    const y = h - 5 - Math.min(1.15, Math.max(0, fn(x / w))) * (h - 12);
    if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.stroke();
  if (opts.mark != null) {
    g.globalAlpha = 0.25;
    g.fillStyle = g.strokeStyle;
    g.fillRect(opts.mark * w, 0, 1, h);
    g.globalAlpha = 1;
  }
  if (opts.dot != null) {
    g.fillStyle = g.strokeStyle;
    g.beginPath();
    g.arc(opts.dot * w, h - 5 - Math.min(1.15, Math.max(0, fn(opts.dot))) * (h - 12), 3.5, 0, 2 * Math.PI);
    g.fill();
  }
}

// Current values of the modulation sources at the playhead, for the displays. Envelopes follow the latest note.
const live = { src: newSources(), envT: -1, envGate: 0 };
function liveSources() {
  const c = clips[state.clip], p = state.p, src = live.src;
  for (const k of Object.keys(src)) src[k] = 0;
  live.envT = -1;
  if (!c || !playing) return src;
  const t = pos / c.sr;
  if (eng.src) for (const l of LFOS) src[l.id] = eng.src[l.id]; // LFOs can change speed, so ask the engine where they are
  src.fol = c.follow[Math.min(c.follow.length - 1, (pos / FOL_STEP) | 0)];
  let on = -1, off = 0;
  for (const n of c.notes) {
    const start = n.c0 - n.tau[0] * c.sr;
    if (start <= pos && start > on) { on = start; off = n.off; }
  }
  if (on >= 0) {
    live.envT = (pos - on) / c.sr;
    live.envGate = (off - on) / c.sr;
    for (const e of ENVS) src[e.id] = adsr(live.envT, live.envGate, p[e.A], p[e.D], p[e.S], p[e.R]);
  }
  return src;
}

const scratchN = {}, scratchG = {};
// Where each overtone sits (left to right, in octaves above the note) and how the texture controls scale it.
function drawSeries(q) {
  const [g, w, h] = fit($("series"));
  const ratio = seriesRatios(q), gain = textureGains(q);
  intervalShape(state.p, KMAX, ratio, gain);
  const OCT = 5.2, padL = 10, padR = 10, base = h - 22, top = 12;
  const x = (r) => padL + (Math.log2(r) / OCT) * (w - padL - padR);
  g.font = "12px " + css("--font-legend");
  g.textBaseline = "top";
  for (let o = 0; o <= 5; o++) {
    g.strokeStyle = css("--grid");
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(x(2 ** o), top); g.lineTo(x(2 ** o), base); g.stroke();
    g.fillStyle = css("--glass-text");
    g.fillText(o === 0 ? "the note" : "+" + o + " oct", x(2 ** o) + 4, base + 6);
  }
  const y = (db) => base - ((Math.max(-36, Math.min(12, db)) + 36) / 48) * (base - top);
  g.setLineDash([3, 4]);
  g.beginPath(); g.moveTo(padL, y(0)); g.lineTo(w - padR, y(0)); g.stroke();
  g.setLineDash([]);
  g.fillStyle = css("--glass-text");
  for (let k = 1; k <= KMAX; k++) g.fillRect(x(k) - 0.5, base, 1, 4); // a normal string's positions
  g.lineWidth = 2.5;
  g.lineCap = "round";
  g.strokeStyle = css("--trace");
  for (let k = 1; k <= KMAX; k++) {
    if (gain[k] <= 0 || Math.log2(ratio[k]) > OCT || ratio[k] < 1) continue;
    g.beginPath(); g.moveTo(x(ratio[k]), base); g.lineTo(x(ratio[k]), y(20 * Math.log10(gain[k]))); g.stroke();
  }
}

let spec = null;
function drawSpectrum(q) {
  const [g, w, h] = fit($("spectrum"));
  g.font = "12px " + css("--font-legend");
  g.textBaseline = "top";
  const lo = Math.log(60), hi = Math.log(12000);
  const x = (f) => ((Math.log(f) - lo) / (hi - lo)) * w;
  for (const f of [100, 1000, 10000]) {
    g.strokeStyle = css("--grid");
    g.beginPath(); g.moveTo(x(f), 0); g.lineTo(x(f), h); g.stroke();
    g.fillStyle = css("--glass-text");
    g.fillText(f >= 1000 ? f / 1000 + " kHz" : f + " Hz", x(f) + 4, 4);
  }
  if (state.p.fType !== "off" && !state.p.bypass) { // the filter's curve, where modulation has it right now
    g.strokeStyle = css("--glass-text");
    g.lineWidth = 1;
    g.beginPath();
    for (let px = 0; px <= w; px += 2) {
      const f = Math.exp(lo + (px / w) * (hi - lo));
      const db = 20 * Math.log10(filterGain(state.p.fType, q.cutoff, q.res, f) + 1e-6);
      const yy = h * 0.3 - (Math.max(-40, Math.min(18, db)) / 60) * h;
      if (px === 0) g.moveTo(px, yy); else g.lineTo(px, yy);
    }
    g.stroke();
  }
  if (!analyser) return;
  if (!spec) spec = new Float32Array(analyser.frequencyBinCount);
  analyser.getFloatFrequencyData(spec);
  const bin = ctx.sampleRate / analyser.fftSize;
  g.strokeStyle = css("--trace");
  g.lineWidth = 1.5;
  g.beginPath();
  let started = false;
  for (let i = 1; i < spec.length; i++) {
    const f = i * bin;
    if (f < 60 || f > 12000) continue;
    const yy = h - ((Math.max(-110, Math.min(-20, spec[i])) + 110) / 90) * h;
    if (started) g.lineTo(x(f), yy); else { g.moveTo(x(f), yy); started = true; }
  }
  g.stroke();
}

function drawOverview() {
  const [g, w, h] = fit($("overview"));
  const c = clips[state.clip];
  if (!c) return;
  const a = c.guitar, step = a.length / w;
  g.fillStyle = css("--glass-text");
  for (let px = 0; px < w; px++) {
    let lo = 0, hi = 0;
    const s = Math.floor(px * step), e = Math.floor((px + 1) * step);
    for (let i = s; i < e; i += 8) { if (a[i] < lo) lo = a[i]; if (a[i] > hi) hi = a[i]; }
    g.fillRect(px, h / 2 - hi * h * 0.9, 1, Math.max(1, (hi - lo) * h * 0.9));
  }
  g.fillStyle = css("--trace");
  g.fillRect((pos / c.length) * w - 1, 0, 2, h);
}

const envSpan = (A, D, R) => Math.max(1.2, A + D + 0.6 + R * 0.7);
// The LFO and mod envelope graphs, with a dot riding the curve while playing.
function drawSources() {
  const p = state.p, l = LFOS[view.lfo], e = ENVS[view.env];
  const cyc = playing && clips[state.clip] ? eng.lfoPh[view.lfo] : null;
  curve("g-lfo", (u) => 0.5 + 0.45 * lfoValue(p[l.shape], u * 2.001), { color: SRC[l.id].color, dot: cyc == null ? null : (cyc % 2) / 2 });
  const T = envSpan(p[e.A], p[e.D], p[e.R]), gate = p[e.A] + p[e.D] + 0.5;
  let dot = null;
  if (live.envT >= 0) { // map the real note's timing onto the drawn shape: held part, then release
    const t = live.envT <= live.envGate ? Math.min(live.envT, gate) : gate + (live.envT - live.envGate);
    dot = Math.min(1, t / T);
  }
  curve("g-menv", (u) => adsr(u * T, gate, p[e.A], p[e.D], p[e.S], p[e.R]), { color: SRC[e.id].color, mark: gate / T, dot });
}

// The graphs that only change when a control changes.
function drawStatic() {
  const p = state.p;
  const T = envSpan(p.ampA, p.ampD, p.ampR), gate = p.ampA + p.ampD + 0.5;
  curve("g-amp", (u) => adsr(u * T, gate, p.ampA, p.ampD, p.ampS, p.ampR, 1), { mark: gate / T });
  const g = driveGain(p.drive);
  curve("g-sat", (u) => 0.5 + saturate(u * 1.6 - 0.8, g) * 0.55);
  const lo = Math.log(40), hi = Math.log(18000);
  curve("g-filter", (u) => 0.55 + Math.max(-36, Math.min(24, 20 * Math.log10(filterGain(p.fType, p.cutoff, p.res, Math.exp(lo + u * (hi - lo))) + 1e-6))) / 60);
}

function frame() {
  const c = clips[state.clip];
  if (c) $("time").textContent = (pos / c.sr).toFixed(1) + " / " + (c.length / c.sr).toFixed(1) + " s";
  const src = liveSources();
  const qn = modulate(state.p, src, scratchN, NOTE_DESTS), qg = modulate(state.p, src, scratchG, GLOBAL_DESTS);
  drawOverview();
  drawSpectrum(qg);
  drawSeries(qn);
  drawSources();
  for (const d of DESTS) {
    const slots = state.p.mods.filter((m) => m.dst === d && m.amt !== 0);
    knobs[d].showMod((d in qn ? qn : qg)[d], slots);
  }
  for (const id of SOURCE_IDS) {
    $("chip-" + id).querySelector("i").style.transform = `scaleX(${playing ? (bipolarSrc(id) ? (src[id] + 1) / 2 : src[id]) : 0})`;
  }
  if ($("play").textContent !== (playing ? "Pause" : "Play")) sync();
  requestAnimationFrame(frame);
}

// ---------- clips and audio ----------
async function loadClip(id) {
  if (clips[id]) return clips[id];
  $("status").textContent = "Loading clip…";
  const get = async (url, kind) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(url + " " + r.status);
    return kind === "json" ? r.json() : readWav(await r.arrayBuffer());
  };
  const [json, guitar, steady, clicks] = await Promise.all([
    get(`data/${id}.json`, "json"), get(`audio/${id}_guitar.wav`), get(`audio/${id}_steady.wav`), get(`audio/${id}_clicks.wav`),
  ]);
  clips[id] = buildClip(json, guitar, steady, clicks);
  $("status").textContent = "";
  return clips[id];
}

function pushAll() {
  const c = clips[state.clip];
  if (c) send({ type: "clip", clip: c });
  send({ type: "params", p: JSON.parse(JSON.stringify(state.p)) });
  send({ type: "loop", on: loop });
}

async function setClip(id) {
  state.clip = id;
  pos = 0;
  sync();
  try {
    await loadClip(id);
    if (state.clip !== id) return;
    pushAll();
    if (playing) send({ type: "play", on: true });
  } catch (e) {
    $("status").textContent = "This clip did not load (" + e.message + "). Reload the page to try again.";
  }
}

async function startAudio() {
  if (ctx) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  try { ctx = new AC({ sampleRate: 44100 }); } catch (e) { ctx = new AC(); }
  analyser = ctx.createAnalyser();
  analyser.fftSize = 4096;
  analyser.smoothingTimeConstant = 0.6;
  try {
    await ctx.audioWorklet.addModule("worklet.js");
    node = new AudioWorkletNode(ctx, "lab", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    node.port.onmessage = (e) => { pos = e.data.pos; playing = e.data.playing; eng.src = e.data.src; eng.lfoPh = e.data.lfoPh; };
    send = (m) => node.port.postMessage(m);
    document.documentElement.dataset.audio = "worklet";
  } catch (e) {
    // Older or locked-down browsers: run the same engine on the page's own thread.
    local = new Engine(ctx.sampleRate);
    node = ctx.createScriptProcessor(2048, 0, 1);
    node.onaudioprocess = (ev) => {
      const o = ev.outputBuffer.getChannelData(0);
      local.render(o, o.length);
      pos = local.pos;
      playing = local.playing;
      eng.src = local.src;
      eng.lfoPh = local.lfoPh;
    };
    send = (m) => handle(local, m);
    document.documentElement.dataset.audio = "fallback";
  }
  node.connect(analyser);
  analyser.connect(ctx.destination);
  pushAll();
}

let starting = false;
async function togglePlay() {
  if (starting) return; // a second press while the browser is still starting audio would cancel the first
  starting = true;
  try {
    await startAudio();
    if (ctx.state === "suspended") await ctx.resume();
  } catch (e) {
    $("status").textContent = "The browser would not start audio (" + e.message + "). Press Play again.";
    return;
  } finally {
    starting = false;
  }
  if (!clips[state.clip]) return;
  playing = !playing;
  send({ type: "play", on: playing });
  sync();
}

// Make saved or preset settings safe to load: known controls only, modulation slots that still make sense.
function adopt(saved) {
  const p = defaults();
  for (const k of Object.keys(p)) if (!Array.isArray(p[k]) && saved && typeof saved[k] === typeof p[k]) p[k] = saved[k];
  for (const k of ["ivGain", "ivTune"]) {
    if (saved && Array.isArray(saved[k]) && saved[k].length === 13 && saved[k].every(Number.isFinite)) p[k] = saved[k].slice();
  }
  for (const m of (saved && saved.mods) || []) {
    if (p.mods.length < MAX_MODS && m && SRC[m.src] && DEST_LABELS[m.dst] && Number.isFinite(m.amt)) p.mods.push({ src: m.src, dst: m.dst, amt: Math.max(-1, Math.min(1, m.amt)) });
  }
  return p;
}

// ---------- your own recording ----------
const MAX_UPLOAD_S = 30;
const notes0 = (x) => x.length > 22050; // at least half a second of audio
let busy = false;

function resample(mono, fromRate, toRate) {
  const src = new AudioBuffer({ length: mono.length, sampleRate: fromRate, numberOfChannels: 1 });
  src.copyToChannel(mono, 0);
  const off = new OfflineAudioContext(1, Math.ceil((mono.length * toRate) / fromRate), toRate);
  const node = off.createBufferSource();
  node.buffer = src;
  node.connect(off.destination);
  node.start();
  return off.startRendering().then((b) => b.getChannelData(0).slice());
}

// Find the notes with Spotify's Basic Pitch (runs here in the browser).
async function findNotes(x22, onProgress) {
  const { BasicPitch, outputToNotesPoly, noteFramesToTime } = await import("./vendor/basic-pitch.js");
  const bp = new BasicPitch(new URL("vendor/model/model.json", location.href).href);
  const frames = [], onsets = [];
  await bp.evaluateModel(x22, (f, o) => { frames.push(...f); onsets.push(...o); }, onProgress);
  return noteFramesToTime(outputToNotesPoly(frames, onsets, 0.5, 0.3, 5, true, 1400, 70))
    .map((n) => [n.startTimeSeconds, n.startTimeSeconds + n.durationSeconds, 440 * Math.pow(2, (n.pitchMidi - 69) / 12)])
    .sort((a, b) => a[0] - b[0]);
}

// Hand control back to the browser for a moment. A message channel is used because it is not slowed down
// the way timers are when the tab is in the background.
const breather = new MessageChannel();
let resume = null;
breather.port1.onmessage = () => { const r = resume; resume = null; if (r) r(); };
const pause = () => new Promise((r) => { resume = r; breather.port2.postMessage(0); });

async function analyzeFile(file) {
  if (busy) return;
  busy = true;
  $("upload").disabled = true;
  const say = (t) => { $("status").textContent = t; };
  try {
    say("Reading " + file.name + "…");
    const decoded = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await file.arrayBuffer());
    const len = Math.min(decoded.length, Math.floor(MAX_UPLOAD_S * decoded.sampleRate));
    const mono = new Float32Array(len);
    for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
      const d = decoded.getChannelData(ch);
      for (let i = 0; i < len; i++) mono[i] += d[i] / decoded.numberOfChannels;
    }
    let peak = 1e-9;
    for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(mono[i]));
    if (peak < 1e-4) throw new Error("the file is silent");
    for (let i = 0; i < len; i++) mono[i] *= 0.5 / peak;
    const x = decoded.sampleRate === 44100 ? mono : await resample(mono, decoded.sampleRate, 44100);
    say("Finding the notes…");
    if (!notes0(x)) throw new Error("the file is too short");
    const notes = await findNotes(await resample(mono, decoded.sampleRate, 22050), (f) => say(`Finding the notes… ${Math.round(f * 100)}%`));
    if (!notes.length) throw new Error("no notes were found in it");
    const { analyze } = await import("./analyze.js");
    const res = await analyze(x, 44100, notes, (f) => say(`Measuring every note's overtones… ${Math.round(f * 100)}%`), pause);
    const label = "Your upload: " + file.name;
    clips.upload = buildClip(res, x, res.steady, res.clicks);
    const row = { id: "upload", label, found: res.notes.length + " tracked", falseNotes: "not scored", leftover: Math.round(res.leftoverDb) + " dB" };
    const at = CLIPS.findIndex((c) => c.id === "upload");
    if (at >= 0) CLIPS[at] = row; else CLIPS.push(row);
    let opt = [...$("clip").options].find((o) => o.value === "upload");
    if (!opt) { opt = new Option(label, "upload"); $("clip").add(opt); }
    opt.textContent = label;
    renderStats();
    say("");
    $("info").textContent = `${file.name} is ready: ${res.notes.length} notes tracked` + (decoded.duration > MAX_UPLOAD_S ? `, first ${MAX_UPLOAD_S} seconds only.` : ".");
    await setClip("upload");
  } catch (e) {
    say("Could not use that file: " + e.message + ". Try a WAV or MP3 of a single guitar.");
  } finally {
    busy = false;
    $("upload").disabled = false;
  }
}

function renderStats() {
  $("stats").textContent = "";
  for (const c of CLIPS) {
    const tr = $("stats").insertRow();
    for (const v of [c.label, c.found, c.falseNotes, c.leftover]) tr.insertCell().textContent = v;
    for (let i = 1; i < 4; i++) tr.cells[i].className = "num";
  }
}

// ---------- build ----------
function build() {
  for (const group of ["master", "series", "texture", "amp", "sat", "filter"]) for (const k of KNOBS[group]) $("knobs-" + group).appendChild(makeKnob(k));
  const sub = (host, s) => {
    const box = document.createElement("div");
    box.className = "knobs";
    box.id = "knobs-" + s.id;
    for (const k of KNOBS[s.id]) box.appendChild(makeKnob(k));
    $(host).appendChild(box);
  };
  LFOS.forEach((l, i) => { $("chips-lfo").appendChild(makeChip(l.id, () => { view.lfo = i; sync(); })); sub("knobs-lfo", l); });
  ENVS.forEach((e, i) => { $("chips-env").appendChild(makeChip(e.id, () => { view.env = i; sync(); })); sub("knobs-menv", e); });
  $("chips-fol").appendChild(makeChip("fol", null));
  buildIntervals();
  options($("snapSet"), SNAP_LABELS);
  options($("fType"), { off: "Off", lp: "Low-pass", hp: "High-pass", bp: "Band-pass" });
  options($("lfoShape"), { sine: "Sine", triangle: "Triangle", saw: "Saw", square: "Square", random: "Random steps" });
  options($("clip"), Object.fromEntries(CLIPS.map((c) => [c.id, c.label])));
  options($("preset"), Object.fromEntries(Object.keys(PRESETS).map((n) => [n, n])));
  options($("satTarget"), { harm: "Harmonics", dry: "Pick and leftover", both: "Both" });
  for (const id of ["snapSet", "fType", "satTarget"]) $(id).addEventListener("change", () => { state.p[id] = $(id).value; changed(); });
  $("lfoShape").addEventListener("change", () => { state.p[LFOS[view.lfo].shape] = $("lfoShape").value; changed(); });
  $("clip").addEventListener("change", () => setClip($("clip").value));
  $("preset").addEventListener("change", () => { state.p = adopt(PRESETS[$("preset").value]); changed(); });
  $("addMod").addEventListener("click", () => {
    if (state.p.mods.length >= MAX_MODS) { $("info").textContent = `All ${MAX_MODS} modulation slots are in use. Remove one first.`; return; }
    state.p.mods.push({ src: "lfo1", dst: "tilt", amt: 0.3 });
    changed();
  });
  renderStats();
  $("upload").addEventListener("click", () => $("file").click());
  $("file").addEventListener("change", () => { const f = $("file").files[0]; $("file").value = ""; if (f) analyzeFile(f); });
  $("plate").addEventListener("dragover", (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) e.preventDefault(); });
  $("plate").addEventListener("drop", (e) => { const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) { e.preventDefault(); analyzeFile(f); } });
  $("play").addEventListener("click", togglePlay);
  $("loop").addEventListener("click", () => { loop = !loop; send({ type: "loop", on: loop }); sync(); });
  $("bypass").addEventListener("click", () => { state.p.bypass = !state.p.bypass; changed(); });
  $("ampOn").addEventListener("click", () => { state.p.ampOn = !state.p.ampOn; changed(); });
  $("satDry").addEventListener("click", () => { state.p.satDry = !state.p.satDry; changed(); });
  $("reset").addEventListener("click", () => { state.p = defaults(); $("preset").value = "Untouched"; changed(); });
  $("overview").addEventListener("click", (e) => {
    const c = clips[state.clip];
    if (!c) return;
    const r = $("overview").getBoundingClientRect();
    pos = Math.max(0, Math.min(0.999, (e.clientX - r.left) / r.width)) * c.length;
    send({ type: "seek", pos });
  });
  $("copy").addEventListener("click", async () => {
    const text = JSON.stringify({ clip: state.clip, ...state.p });
    try {
      await navigator.clipboard.writeText(text);
      $("info").textContent = "Settings copied. Paste them into a message to share this sound.";
    } catch (e) {
      $("info").textContent = text;
    }
  });
  // a small explanation next to whatever the pointer rests on
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.hidden = true;
  document.body.appendChild(tip);
  let tipTimer = 0;
  const hideTip = () => { clearTimeout(tipTimer); tip.hidden = true; };
  const showTip = (el) => {
    tip.textContent = el.dataset.hint;
    tip.hidden = false;
    const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    const x = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2));
    const y = r.bottom + 8 + h > innerHeight - 8 ? r.top - h - 8 : r.bottom + 8;
    tip.style.left = x + "px";
    tip.style.top = Math.max(8, y) + "px";
  };
  let tipFor = null;
  $("plate").addEventListener("pointerover", (e) => {
    const t = e.target.closest("[data-hint]");
    if (t === tipFor && !tip.hidden) return;
    hideTip();
    tipFor = t;
    if (t && !document.body.classList.contains("dragging")) tipTimer = setTimeout(() => showTip(t), 350);
  });
  $("plate").addEventListener("pointerleave", () => { tipFor = null; hideTip(); });
  $("plate").addEventListener("pointerdown", hideTip);
  $("plate").addEventListener("focusin", (e) => { const t = e.target.closest("[data-hint]"); if (t && e.target.matches(":focus-visible")) showTip(t); });
  $("plate").addEventListener("focusout", hideTip);
  addEventListener("scroll", hideTip, { passive: true });
  const idle = $("info").textContent;
  const showHint = (e) => {
    if (document.body.classList.contains("dragging")) return;
    const t = e.target.closest("[data-hint]");
    $("info").textContent = t ? t.dataset.hint : idle;
  };
  $("plate").addEventListener("pointerover", showHint);
  $("plate").addEventListener("focusin", showHint);
  addEventListener("keydown", (e) => {
    if (e.target.closest("input, select, textarea, button, [role=slider]")) return;
    if (e.code === "Space") { e.preventDefault(); togglePlay(); }
    if (e.key === "b" || e.key === "B") { state.p.bypass = !state.p.bypass; changed(); }
  });
  addEventListener("resize", drawStatic);
}

function start(saved) {
  if (saved && saved.p) state.p = adopt(saved.p);
  if (saved && CLIPS.some((c) => c.id === saved.clip)) state.clip = saved.clip;
  build();
  sync();
  drawStatic();
  requestAnimationFrame(frame);
  setClip(state.clip);
  window.claude?.hot?.snapshot(() => ({ clip: state.clip, p: state.p }));
}

if (window.claude?.hot?.ready) window.claude.hot.ready(start);
else start(window.claude?.hot?.data ?? {});
