/* The audio tap: runs on the browser's audio thread, not the popup's page thread, and hands each 2048 samples (128 ms at 16 kHz) to
 * listen.js. A ScriptProcessor would do this on the page thread, where a busy moment can drop sound; Chrome's guidance and MDN name the
 * AudioWorklet as its replacement for that reason. Loaded with audioWorklet.addModule; listen.js falls back to the ScriptProcessor. */
class ListenTap extends AudioWorkletProcessor {
  constructor() { super(); this.size = 2048; this.buf = new Float32Array(this.size); this.n = 0; }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      for (let i = 0; i < channel.length; i += 1) {
        this.buf[this.n] = channel[i]; this.n += 1;
        if (this.n === this.size) { this.port.postMessage(this.buf, [this.buf.buffer]); this.buf = new Float32Array(this.size); this.n = 0; }
      }
    }
    return true;
  }
}

registerProcessor('listen-tap', ListenTap);
