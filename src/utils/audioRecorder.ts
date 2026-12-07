export interface RecordedPttClip {
  arrayBuffer: ArrayBuffer;
  mimeType: string;
  durationSec: number;
  waveform: number[];
}

function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4;codecs=mp4a.40.2',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // Try next candidate
    }
  }
  return '';
}

async function acquireMicrophoneStream(): Promise<MediaStream> {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    throw new Error(
      window.isSecureContext
        ? 'Microphone recording is not supported on this device.'
        : 'Microphone access requires HTTPS (https://...:8443).'
    );
  }

  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
  } catch (err) {
    // Fallback to plain audio constraints on devices/WebViews that reject constraint dictionaries
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      throw new Error('Microphone permission denied. Please allow mic access.');
    }
    return await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  }
}

export class WalkieTalkieRecorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private audioCtx: AudioContext | null = null;
  private sampleTimer: number | null = null;
  private levels: number[] = [];
  private mimeType = 'audio/webm';
  private cancelledBeforeReady = false;
  private isStopping = false;

  public async start(onLiveLevel?: (level: number) => void): Promise<void> {
    this.cancelledBeforeReady = false;
    this.isStopping = false;

    const stream = await acquireMicrophoneStream();

    // If user cancelled while getUserMedia was still resolving, immediately release mic
    if (this.cancelledBeforeReady) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    if (typeof MediaRecorder === 'undefined') {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('Voice recording is not supported in this browser.');
    }

    this.stream = stream;
    this.chunks = [];
    this.levels = [];
    this.startedAt = Date.now();

    const chosenMime = pickSupportedAudioMime();
    let recorder: MediaRecorder;
    try {
      recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);
    } catch {
      recorder = new MediaRecorder(stream);
    }

    this.mimeType = recorder.mimeType || chosenMime || 'audio/webm';
    this.recorder = recorder;

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };

    // Sample live microphone RMS amplitude for authentic waveform visualization
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.audioCtx = new AudioCtx();
        if (this.audioCtx.state === 'suspended') {
          this.audioCtx.resume().catch(() => {});
        }
        const source = this.audioCtx.createMediaStreamSource(stream);
        const analyser = this.audioCtx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const dataArray = new Uint8Array(analyser.frequencyBinCount);
        this.sampleTimer = window.setInterval(() => {
          analyser.getByteTimeDomainData(dataArray);
          let sumSq = 0;
          for (let i = 0; i < dataArray.length; i++) {
            const norm = (dataArray[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / dataArray.length);
          const amp = Math.max(0.16, Math.min(1, rms * 3.8));
          this.levels.push(Number(amp.toFixed(2)));
          onLiveLevel?.(amp);
        }, 85);
      }
    } catch {
      // Proceed even if analyser fails on restricted device
    }

    recorder.start(150);
  }

  public async stop(cancel = false): Promise<RecordedPttClip | null> {
    this.cancelledBeforeReady = cancel;
    if (this.isStopping) return null;
    this.isStopping = true;

    if (this.sampleTimer !== null) {
      window.clearInterval(this.sampleTimer);
      this.sampleTimer = null;
    }

    const recorder = this.recorder;
    const stream = this.stream;
    const audioCtx = this.audioCtx;
    this.recorder = null;
    this.stream = null;
    this.audioCtx = null;

    if (!recorder) {
      stream?.getTracks().forEach((t) => t.stop());
      audioCtx?.close().catch(() => {});
      return null;
    }

    const blob = await new Promise<Blob>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        const finalType = recorder.mimeType || this.mimeType || 'audio/webm';
        resolve(new Blob(this.chunks, { type: finalType }));
      };

      const safetyTimer = window.setTimeout(finish, 1200);

      recorder.onstop = () => {
        window.clearTimeout(safetyTimer);
        finish();
      };
      recorder.onerror = () => {
        window.clearTimeout(safetyTimer);
        finish();
      };

      if (recorder.state !== 'inactive') {
        try {
          if (recorder.state === 'recording') {
            recorder.requestData();
          }
        } catch {
          // requestData is optional on some browsers
        }
        try {
          recorder.stop();
        } catch {
          window.clearTimeout(safetyTimer);
          finish();
        }
      } else {
        window.clearTimeout(safetyTimer);
        finish();
      }
    });

    stream?.getTracks().forEach((t) => t.stop());
    audioCtx?.close().catch(() => {});

    if (cancel || blob.size === 0) {
      return null;
    }

    const durationSec = Math.max(1, Math.round((Date.now() - this.startedAt) / 1000));
    const arrayBuffer = await blob.arrayBuffer();
    const waveform = downsampleWaveform(this.levels, 18);

    return {
      arrayBuffer,
      mimeType: blob.type || this.mimeType || 'audio/webm',
      durationSec,
      waveform,
    };
  }
}

function downsampleWaveform(samples: number[], targetLen: number): number[] {
  if (samples.length === 0) {
    return Array.from({ length: targetLen }, (_, idx) =>
      Number((0.3 + ((idx * 37) % 55) / 100).toFixed(2))
    );
  }
  const result: number[] = [];
  for (let i = 0; i < targetLen; i++) {
    const start = Math.floor((i * samples.length) / targetLen);
    const end = Math.max(start + 1, Math.floor(((i + 1) * samples.length) / targetLen));
    let sum = 0;
    for (let j = start; j < end && j < samples.length; j++) {
      sum += samples[j];
    }
    const avg = sum / Math.max(1, end - start);
    result.push(Number(Math.max(0.2, Math.min(1, avg)).toFixed(2)));
  }
  return result;
}

export function base64ToAudioUrl(base64: string, mimeType = 'audio/webm'): string {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType });
  return URL.createObjectURL(blob);
}
