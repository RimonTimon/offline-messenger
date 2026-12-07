/**
 * Real-Time Group Walkie-Talkie Audio Engine (16kHz Mono Int16 PCM).
 * Uses raw PCM frames encoded to compact base64 so every browser & Android WebView
 * can stream and play live half-duplex radio audio with ~150ms latency and zero codec mismatches.
 */

const TARGET_SAMPLE_RATE = 16000;
const CHUNK_SAMPLES = 2048; // ~128ms per packet (~4KB raw, ~5.4KB base64)

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ||
    null
  );
}

function downsampleToInt16(input: Float32Array, inputRate: number, outputRate: number): Int16Array {
  if (inputRate <= outputRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputRate / outputRate;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLen);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < outLen) {
    const nextOffsetBuffer = Math.min(input.length, Math.round((offsetResult + 1) * ratio));
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += input[i];
      count++;
    }
    const sample = count > 0 ? accum / count : 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[offsetResult] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return out;
}

function int16ToBase64(int16: Int16Array): string {
  const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
  let binary = '';
  const step = 0x4000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + step, bytes.length)));
  }
  return btoa(binary);
}

function base64ToFloat32(base64: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64);
  const byteLen = binary.length - (binary.length % 2);
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(new ArrayBuffer(int16.length * 4));
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768;
  }
  return float32;
}

export interface WalkieTalkieChunk {
  pcmBase64: string;
  sampleRate: number;
  level: number;
}

/**
 * Captures live microphone audio and emits compact 16kHz Int16 PCM packets.
 */
export class LiveWalkieTalkieTransmitter {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private sampleBuffer: number[] = [];
  private active = false;
  private aborted = false;

  public async start(
    onChunk: (chunk: WalkieTalkieChunk) => void,
    onLevel?: (level: number) => void
  ): Promise<void> {
    this.stop();
    this.aborted = false;

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      throw new Error(
        window.isSecureContext
          ? 'Microphone unavailable on this device.'
          : 'Walkie-Talkie requires HTTPS (https://...:8443).'
      );
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        throw new Error('Microphone permission denied.');
      }
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    }

    if (this.aborted) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    const AudioCtx = getAudioContextCtor();
    if (!AudioCtx) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('Web Audio API is not available on this device.');
    }

    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    this.stream = stream;
    this.ctx = ctx;
    this.sampleBuffer = [];
    this.active = true;

    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(2048, 1, 1);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;

    this.source = source;
    this.processor = processor;
    this.silentGain = silentGain;

    const inputRate = ctx.sampleRate || 48000;

    processor.onaudioprocess = (event) => {
      if (!this.active) return;
      const channelData = event.inputBuffer.getChannelData(0);
      const downsampled = downsampleToInt16(channelData, inputRate, TARGET_SAMPLE_RATE);

      for (let i = 0; i < downsampled.length; i++) {
        this.sampleBuffer.push(downsampled[i]);
      }

      while (this.sampleBuffer.length >= CHUNK_SAMPLES) {
        const slice = this.sampleBuffer.splice(0, CHUNK_SAMPLES);
        const packet = new Int16Array(slice);
        let sumSq = 0;
        for (let i = 0; i < packet.length; i++) {
          const norm = packet[i] / 32768;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / packet.length);
        const level = Number(Math.max(0.12, Math.min(1, rms * 4.2)).toFixed(2));
        onLevel?.(level);
        onChunk({
          pcmBase64: int16ToBase64(packet),
          sampleRate: TARGET_SAMPLE_RATE,
          level,
        });
      }
    };

    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);
  }

  public stop(): void {
    this.aborted = true;
    this.active = false;
    this.sampleBuffer = [];
    if (this.processor) {
      this.processor.onaudioprocess = null;
      try {
        this.processor.disconnect();
      } catch {
        // Ignore
      }
      this.processor = null;
    }
    if (this.source) {
      try {
        this.source.disconnect();
      } catch {
        // Ignore
      }
      this.source = null;
    }
    if (this.silentGain) {
      try {
        this.silentGain.disconnect();
      } catch {
        // Ignore
      }
      this.silentGain = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

/**
 * Low-latency jitter-buffered player for incoming Group Walkie-Talkie PCM packets.
 */
export class LiveWalkieTalkiePlayer {
  private ctx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private nextStartTime = 0;
  private muted = false;

  public unlock(): boolean {
    const AudioCtx = getAudioContextCtor();
    if (!AudioCtx) return false;
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new AudioCtx();
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.muted ? 0 : 1.15;
      this.gainNode.connect(this.ctx.destination);
      this.nextStartTime = 0;
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx.state === 'running';
  }

  public isSuspended(): boolean {
    return !this.ctx || this.ctx.state !== 'running';
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.gainNode && this.ctx) {
      this.gainNode.gain.setTargetAtTime(muted ? 0 : 1.15, this.ctx.currentTime, 0.02);
    }
  }

  public resetQueue(): void {
    this.nextStartTime = 0;
  }

  public playChunk(pcmBase64: string, sampleRate = TARGET_SAMPLE_RATE): boolean {
    if (this.muted || !pcmBase64) return false;
    this.unlock();
    const ctx = this.ctx;
    const gain = this.gainNode;
    if (!ctx || !gain) return false;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    try {
      const float32 = base64ToFloat32(pcmBase64);
      if (float32.length === 0) return false;

      const safeRate = Math.max(8000, Math.min(48000, Math.round(sampleRate) || TARGET_SAMPLE_RATE));
      const buffer = ctx.createBuffer(1, float32.length, safeRate);
      buffer.copyToChannel(float32, 0);

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);

      const now = ctx.currentTime;
      // Keep jitter buffer tight (~45ms lead) and recover cleanly if packets lag > 350ms
      if (this.nextStartTime < now || this.nextStartTime - now > 0.35) {
        this.nextStartTime = now + 0.045;
      }
      source.start(this.nextStartTime);
      this.nextStartTime += buffer.duration;
      return true;
    } catch {
      return false;
    }
  }

  public dispose(): void {
    this.nextStartTime = 0;
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
      this.gainNode = null;
    }
  }
}
