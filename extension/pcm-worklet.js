// Float32 → Int16 interleaved stereo, in blocks of `frames` samples.
registerProcessor('pcm', class extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.size = options.processorOptions.frames * 2;
    this.buf = new Int16Array(this.size);
    this.i = 0;
  }

  process([input]) {
    const l = input[0];
    if (!l) return true;
    const r = input[1] || l;
    for (let k = 0; k < l.length; k++) {
      this.buf[this.i++] = Math.max(-1, Math.min(1, l[k])) * 0x7fff;
      this.buf[this.i++] = Math.max(-1, Math.min(1, r[k])) * 0x7fff;
      if (this.i === this.size) {
        this.port.postMessage(this.buf.buffer, [this.buf.buffer]);
        this.buf = new Int16Array(this.size);
        this.i = 0;
      }
    }
    return true;
  }
});
