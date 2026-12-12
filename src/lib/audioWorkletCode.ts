// AudioWorkletProcessor source bundled as a string for Blob URL loading.
// Captures incoming browser audio at native AudioContext sampleRate,
// mixes down to mono, resamples cleanly to 16 kHz, and emits 40 ms
// blocks (640 samples) as Int16 little-endian PCM buffers for minimum latency.

export const PCM_CAPTURE_WORKLET_CODE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetSampleRate = 16000;
    this.chunkSamples = 640; // 40 ms @ 16 kHz for ultra-low latency
    this.outputBuffer = new Float32Array(this.chunkSamples);
    this.outputIndex = 0;
    this.phase = 0;
    this.meterCounter = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0] || input[0].length === 0) {
      return true;
    }

    const channelCount = input.length;
    const frameCount = input[0].length;
    const ratio = sampleRate / this.targetSampleRate;

    let sumSq = 0;
    const mono = new Float32Array(frameCount);
    for (let i = 0; i < frameCount; i++) {
      let acc = 0;
      for (let ch = 0; ch < channelCount; ch++) {
        acc += input[ch][i];
      }
      const sample = acc / channelCount;
      mono[i] = sample;
      sumSq += sample * sample;
    }

    const rms = Math.sqrt(sumSq / frameCount);
    this.meterCounter++;
    if (this.meterCounter >= 4) {
      this.meterCounter = 0;
      this.port.postMessage({ type: 'meter', rms });
    }

    let pos = this.phase;
    while (pos < frameCount) {
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = mono[idx];
      const s1 = idx + 1 < frameCount ? mono[idx + 1] : s0;
      const interpolated = s0 + (s1 - s0) * frac;

      this.outputBuffer[this.outputIndex++] = interpolated;

      if (this.outputIndex >= this.chunkSamples) {
        const pcmBytes = new ArrayBuffer(this.chunkSamples * 2);
        const view = new DataView(pcmBytes);
        for (let j = 0; j < this.chunkSamples; j++) {
          const clamped = Math.max(-1, Math.min(1, this.outputBuffer[j]));
          const int16 = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
          view.setInt16(j * 2, int16, true);
        }
        this.port.postMessage(
          { type: 'pcm', buffer: pcmBytes, rms },
          [pcmBytes]
        );
        this.outputIndex = 0;
      }

      pos += ratio;
    }

    this.phase = pos - frameCount;
    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
`;
