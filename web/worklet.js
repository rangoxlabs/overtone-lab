// Runs the sound engine on the audio thread.
import { Engine, handle } from "./core.js";

class Lab extends AudioWorkletProcessor {
  constructor() {
    super();
    this.engine = new Engine(sampleRate);
    this.tick = 0;
    this.port.onmessage = (e) => handle(this.engine, e.data);
  }
  process(inputs, outputs) {
    const out = outputs[0];
    this.engine.render(out[0], out[0].length);
    for (let c = 1; c < out.length; c++) out[c].set(out[0]);
    if (++this.tick % 6 === 0) this.port.postMessage({ pos: this.engine.pos, playing: this.engine.playing, src: { ...this.engine.src }, lfoPh: this.engine.lfoPh.slice() });
    return true;
  }
}
registerProcessor("lab", Lab);
