// AudioWorkletProcessor that downsamples mono mic input to 16 kHz 16-bit little-endian PCM
// and posts fixed 1024-sample (~64 ms) chunks to the main thread with zero extra allocations.
const TARGET_RATE = 16000;
const CHUNK_SAMPLES = 1024;

class Pcm16Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._ratio = sampleRate / TARGET_RATE;
    this._pos = 0;
    this._prev = 0;
    this._hasPrev = false;
    this._out = new Int16Array(CHUNK_SAMPLES);
    this._idx = 0;
  }

  process(inputs) {
    const input = inputs && inputs[0] && inputs[0][0];
    if (!input || !input.length) return true;
    const len = input.length;
    const ratio = this._ratio;
    let pos = this._pos;

    while (pos < len) {
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const s0 = i0 < 0 ? (this._hasPrev ? this._prev : input[0]) : input[i0];
      const s1 = i0 + 1 < len ? input[i0 + 1] : input[len - 1];
      let v = s0 + (s1 - s0) * frac;
      if (v > 1) v = 1;
      else if (v < -1) v = -1;
      this._out[this._idx++] = v < 0 ? (v * 0x8000) | 0 : (v * 0x7fff) | 0;
      if (this._idx === CHUNK_SAMPLES) {
        const buf = this._out.buffer;
        this.port.postMessage(buf, [buf]);
        this._out = new Int16Array(CHUNK_SAMPLES);
        this._idx = 0;
      }
      pos += ratio;
    }

    this._prev = input[len - 1];
    this._hasPrev = true;
    this._pos = pos - len;
    return true;
  }
}

registerProcessor('pcm16-processor', Pcm16Processor);
