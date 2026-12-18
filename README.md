# Overtone lab

A sound-design tool for guitar. It takes a guitar recording apart into every note's overtones, then rebuilds them live while you move them around: where they sit above each note (the harmonic series) and how loud they are and how they behave (the texture). Pitch, timing and dynamics stay the player's.

**Try it:** https://overtone-lab.pete-1fd.workers.dev

This is an experiment toward an audio plugin, built as a web page so it can be tried and shared quickly. Nothing in it has been tuned by ear yet.

## What it does

- **Harmonic series:** overtone spacing, stretch, and snapping overtones onto interval sets (octaves and fifths, major, minor, and so on).
- **Texture:** brightness, even/odd balance, number of overtones, how fast the highs fade, shimmer, drift, pick level, leftover level.
- **Advanced page:** level and tuning for each interval from the root up to the octave.
- **Note envelope:** attack, decay, sustain and release applied to every note.
- **Saturation:** on the rebuilt harmonics, on the recorded pick and leftover, or both; optionally on the dry side too.
- **Master filter:** low-pass, high-pass or band-pass.
- **Modulation:** three LFOs, three envelopes and an envelope follower. Drag a source onto a knob to assign it; modulated knobs animate. An LFO can drive another LFO's rate.
- **Dry / wet** mix against the untouched recording.
- **Upload your own:** a recording is analysed in the browser. Nothing is sent to a server.

## How it works

1. **Find the notes.** Spotify's Basic Pitch says which notes are played and when.
2. **Measure the overtones.** About 86 times a second, a least-squares fit measures the level, frequency and phase of every overtone of every sounding note.
3. **Keep the leftover.** Subtracting those overtones from the recording leaves pick noise and anything the note finder missed. It is split into steady sound and clicks.
4. **Rebuild live.** The page plays each overtone back as a sine wave, moved and scaled by the controls, and mixes the leftover back in.

The built-in clips were prepared with the Python scripts in `analysis/`. Uploads use a JavaScript port of the same method (`web/analyze.js`); `tools/test-analyze.mjs` checks the two agree.

## Layout

| Path | What it is |
|---|---|
| `web/` | The site. `core.js` is the sound engine, `app.js` the interface, `analyze.js` the in-browser analysis, `worklet.js` runs the engine on the audio thread. |
| `web/vendor/` | Basic Pitch bundled for the browser (built by `npm run vendor`). |
| `web/data/`, `web/audio/` | The four prepared clips. |
| `analysis/` | Python scripts that prepared the clips and scored candidates. |
| `tools/` | Tests and the bundling entry point. |

## Running it

```bash
npm install
npm run dev        # serves web/ locally
npm run deploy     # deploys to Cloudflare (set CLOUDFLARE_ACCOUNT_ID if you have more than one account)
npm test           # engine checks
node tools/test-analyze.mjs   # needs the Python notes files from analysis/
```

To prepare a clip with the Python scripts:

```bash
cd analysis
python -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python bp_notes.py guitar.wav notes.json
.venv/bin/python export_clip.py my_clip guitar.wav notes.json ../web
```

## Known limits

- The note finder misses some notes and invents others, mostly in chords. A missed note stays in the leftover as plain guitar; a false one adds overtones that were not played.
- With every control at its default, the rebuild is close to the original but not identical.
- The saturation has no oversampling.
- Uploads are limited to the first 30 seconds.

## Credits

- Demo clips are from [GuitarSet](https://zenodo.org/records/3371780) (Xi, Bittner, Pauwels, Ye, Bello, 2018), used under CC BY 4.0. They are trimmed and level-matched pickup recordings of an acoustic guitar.
- Note detection is [Basic Pitch](https://github.com/spotify/basic-pitch) by Spotify, Apache-2.0.

No license has been chosen for this project's own code yet.
