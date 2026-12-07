import { useCallback, useEffect, useRef, useState } from 'react';
import {
  isNativeAndroidApp,
  pickNativeAudioFile,
  setNativeMediaVolume,
} from '../../services/localServerBridge';
import type { RealtimeClient } from '../../services/realtimeClient';
import type { SyncMusicPlaybackState } from '../../types';
import { computeAudioDriftCorrection, serverTimeToLocalDelayMs } from '../../utils/clockSync';

const MUSIC_CHUNK_SIZE = 64 * 1024; // 64 KB chunks for fast LAN transfer over WS/Socket.IO
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB max track size
const WEBAUDIO_DECODE_MAX_BYTES = 14 * 1024 * 1024; // Above 14 MB, use streaming HTMLAudioElement to prevent mobile OOM
const UPLOAD_CONCURRENCY = 4;
const CHUNK_ACK_TIMEOUT_MS = 8000;
const CHUNK_MAX_RETRIES = 3;

export type SyncMusicStage =
  | 'idle'
  | 'reading'
  | 'uploading'
  | 'downloading'
  | 'decoding'
  | 'ready';

type PlaybackEngineMode = 'none' | 'webaudio' | 'htmlaudio';

const EMPTY_MUSIC_STATE: SyncMusicPlaybackState = {
  track: null,
  playing: false,
  startAtServerMs: 0,
  offsetSec: 0,
  updatedAtServerMs: 0,
  hostDeviceId: null,
  readyPeerIds: [],
  masterVolume: 0.9,
};

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + step, bytes.length)));
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function inferAudioMimeType(fileName: string, rawType?: string): string {
  const cleanType = (rawType || '').trim().toLowerCase();
  if (cleanType.startsWith('audio/') && cleanType !== 'audio/x-unknown') {
    return cleanType;
  }
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'mp3':
      return 'audio/mpeg';
    case 'm4a':
    case 'mp4':
      return 'audio/mp4';
    case 'aac':
      return 'audio/aac';
    case 'wav':
      return 'audio/wav';
    case 'ogg':
    case 'oga':
      return 'audio/ogg';
    case 'opus':
      return 'audio/opus';
    case 'flac':
      return 'audio/flac';
    case 'webm':
      return 'audio/webm';
    default:
      return 'audio/mpeg';
  }
}

async function readFileAsArrayBuffer(file: File): Promise<ArrayBuffer> {
  let lastError: unknown = null;

  if (typeof file.arrayBuffer === 'function') {
    try {
      const buf = await file.arrayBuffer();
      if (buf.byteLength > 0) return buf;
    } catch (err) {
      lastError = err;
    }
  }

  try {
    const readerBuf = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) {
          resolve(reader.result);
        } else {
          reject(new Error('Could not read audio file bytes'));
        }
      };
      reader.onerror = () => reject(reader.error || new Error('File read error'));
      reader.readAsArrayBuffer(file);
    });
    if (readerBuf.byteLength > 0) return readerBuf;
  } catch (err) {
    lastError = err;
  }

  if (typeof Response !== 'undefined') {
    try {
      const respBuf = await new Response(file).arrayBuffer();
      if (respBuf.byteLength > 0) return respBuf;
    } catch (err) {
      lastError = err;
    }
  }

  if (lastError instanceof Error) {
    throw lastError;
  }
  return new ArrayBuffer(0);
}

function emitWithAck(
  socket: RealtimeClient,
  event: string,
  payload: unknown,
  timeoutMs = CHUNK_ACK_TIMEOUT_MS
): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    if (!socket.connected) {
      resolve({ ok: false, error: 'Connection lost during upload.' });
      return;
    }
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ ok: false, error: 'Upload timed out. Check local Wi-Fi connection.' });
      }
    }, timeoutMs);

    socket.emit(event, payload, (res) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve({
        ok: Boolean(res?.ok),
        error: res?.error,
      });
    });
  });
}

async function tryResumeAudioContext(ctx: AudioContext): Promise<boolean> {
  if (ctx.state === 'running') return true;
  if (ctx.state === 'closed') return false;
  try {
    await Promise.race([
      ctx.resume(),
      new Promise<void>((resolve) => window.setTimeout(resolve, 260)),
    ]);
  } catch {
    return false;
  }
  return (ctx.state as AudioContextState) === 'running';
}

function makePlaybackSignature(state: SyncMusicPlaybackState): string {
  return `${state.track?.trackId ?? 'none'}|${state.playing ? '1' : '0'}|${state.startAtServerMs}|${state.offsetSec}`;
}

/**
 * Generates a crisp, self-contained 124 BPM stereo electronic beat WAV in memory
 * so users can test synchronized multi-phone playback & music-reactive light shows
 * immediately with zero external downloads.
 */
function buildBuiltInBeatWav(bpm = 124, bars = 8): ArrayBuffer {
  const sampleRate = 22050;
  const secondsPerBeat = 60 / bpm;
  const durationSec = bars * 4 * secondsPerBeat;
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * 2; // 16-bit mono PCM
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const bassNotes = [55.0, 55.0, 65.41, 73.42]; // A1, A1, C2, D2
  const chordFreqs = [220, 261.63, 329.63, 392.0];

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const beatPos = t / secondsPerBeat;
    const beatFrac = beatPos - Math.floor(beatPos);
    const beatIndex = Math.floor(beatPos);
    const barIndex = Math.floor(beatIndex / 4);

    // Punchy 4-on-the-floor kick drum
    const kickEnv = Math.exp(-beatFrac * 14);
    const kickFreq = 48 + 110 * Math.exp(-beatFrac * 28);
    const kick = Math.sin(2 * Math.PI * kickFreq * (beatFrac * secondsPerBeat)) * kickEnv * 0.65;

    // Offbeat hi-hat
    const hatFrac = beatPos + 0.5 - Math.floor(beatPos + 0.5);
    const hatEnv = Math.exp(-hatFrac * 38);
    const noise = Math.sin(i * 12.9898) * 43758.5453;
    const white = (noise - Math.floor(noise)) * 2 - 1;
    const hat = white * hatEnv * 0.14;

    // Warm synth bass + chord stab
    const bassFreq = bassNotes[barIndex % bassNotes.length];
    const bassEnv = Math.exp(-beatFrac * 5.5);
    const bass = Math.sin(2 * Math.PI * bassFreq * t) * bassEnv * 0.25;

    const chordFreq = chordFreqs[(beatIndex + barIndex) % chordFreqs.length];
    const stabEnv = beatIndex % 2 === 1 ? Math.exp(-beatFrac * 9) : Math.exp(-beatFrac * 16) * 0.4;
    const stab = Math.sin(2 * Math.PI * chordFreq * t) * stabEnv * 0.14;

    const sample = Math.max(-0.98, Math.min(0.98, kick + hat + bass + stab));
    view.setInt16(44 + i * 2, Math.round(sample * 32767), true);
  }

  return buffer;
}

export interface UseSyncMusicOptions {
  socket: RealtimeClient | null;
  isConnected: boolean;
  isHost: boolean;
  enabled?: boolean;
  selfId: string;
  offsetMsRef: React.MutableRefObject<number>;
  getServerNow: () => number;
  triggerClockResync?: () => void;
}

export function useSyncMusic({
  socket,
  isConnected,
  isHost,
  enabled = true,
  selfId,
  offsetMsRef,
  getServerNow,
  triggerClockResync,
}: UseSyncMusicOptions) {
  const [musicState, setMusicState] = useState<SyncMusicPlaybackState>(EMPTY_MUSIC_STATE);
  const [transferProgress, setTransferProgress] = useState<number>(0); // 0..100
  const [stage, setStage] = useState<SyncMusicStage>('idle');
  const [isLoadingTrack, setIsLoadingTrack] = useState(false);
  const [readyTrackId, setReadyTrackId] = useState<string | null>(null);
  const [audioUnlocked, setAudioUnlocked] = useState(true);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [volume, setVolumeState] = useState(0.9);
  const [error, setError] = useState<string | null>(null);
  const [visualizerBars, setVisualizerBars] = useState<number[]>([
    0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1,
  ]);

  // Web Audio primary engine refs
  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const decodedBufferRef = useRef<AudioBuffer | null>(null);

  // HTMLAudioElement fallback engine refs (for large files or codecs WebAudio rejects)
  const htmlAudioRef = useRef<HTMLAudioElement | null>(null);
  const htmlAudioUrlRef = useRef<string | null>(null);
  const htmlAudioStartTimerRef = useRef<number | null>(null);

  // Shared track / playback sync refs
  const engineModeRef = useRef<PlaybackEngineMode>('none');
  const readyTrackIdRef = useRef<string | null>(null);
  const trackDurationRef = useRef<number>(0);
  const volumeRef = useRef<number>(volume);
  const nativeVolumeControlledRef = useRef<boolean>(false);
  const hasSyncedMasterVolumeRef = useRef<boolean>(false);
  const lastVolumeEmitAtRef = useRef<number>(0);
  const volumeEmitTimerRef = useRef<number | null>(null);
  const pendingVolumeEmitRef = useRef<number | null>(null);
  const scheduleGenRef = useRef<number>(0);
  const uploadSessionRef = useRef<number>(0);
  const lastPlaybackSigRef = useRef<string>('');

  // Exact rate-integrated position tracking for Web Audio drift locking
  const playOriginCtxTimeRef = useRef<number>(0);
  const rateAnchorCtxTimeRef = useRef<number>(0);
  const rateAnchorPosSecRef = useRef<number>(0);
  const activePlaybackRateRef = useRef<number>(1);

  const incomingChunksRef = useRef<{
    trackId: string;
    total: number;
    mimeType: string;
    map: Map<number, Uint8Array>;
    lastChunkAt: number;
  } | null>(null);

  const musicStateRef = useRef<SyncMusicPlaybackState>(EMPTY_MUSIC_STATE);
  const liveBeatEnergyRef = useRef<number>(0);
  const enabledRef = useRef<boolean>(enabled);
  const prevEnabledRef = useRef<boolean>(enabled);
  enabledRef.current = enabled;

  useEffect(() => {
    musicStateRef.current = musicState;
  }, [musicState]);

  const applyWebOutputGain = useCallback((vol: number, hwControlled: boolean) => {
    const safeVol = Math.max(0, Math.min(1, vol));
    // Avoid double-attenuating when Android hardware STREAM_MUSIC already controls exact volume
    const effectiveGain = hwControlled ? (safeVol <= 0.005 ? 0 : 1) : safeVol;
    if (gainNodeRef.current && audioCtxRef.current) {
      gainNodeRef.current.gain.setValueAtTime(effectiveGain, audioCtxRef.current.currentTime);
    }
    if (htmlAudioRef.current) {
      htmlAudioRef.current.volume = effectiveGain;
    }
  }, []);

  const applyDeviceVolume = useCallback(
    async (nextVol: number) => {
      const clamped = Math.max(0, Math.min(1, Math.round(nextVol * 100) / 100));
      volumeRef.current = clamped;
      setVolumeState(clamped);

      if (isNativeAndroidApp()) {
        const hwOk = await setNativeMediaVolume(clamped);
        nativeVolumeControlledRef.current = hwOk;
        applyWebOutputGain(clamped, hwOk);
      } else {
        nativeVolumeControlledRef.current = false;
        applyWebOutputGain(clamped, false);
      }
    },
    [applyWebOutputGain]
  );

  const setVolume = useCallback(
    (nextVol: number) => {
      const clamped = Math.max(0, Math.min(1, Math.round(nextVol * 100) / 100));
      void applyDeviceVolume(clamped);

      if (!isHost || !socket || !socket.connected) return;

      const now = Date.now();
      const elapsed = now - lastVolumeEmitAtRef.current;
      if (elapsed >= 55) {
        if (volumeEmitTimerRef.current !== null) {
          window.clearTimeout(volumeEmitTimerRef.current);
          volumeEmitTimerRef.current = null;
        }
        pendingVolumeEmitRef.current = null;
        lastVolumeEmitAtRef.current = now;
        socket.emit('music:volume', { volume: clamped });
      } else {
        pendingVolumeEmitRef.current = clamped;
        if (volumeEmitTimerRef.current === null) {
          volumeEmitTimerRef.current = window.setTimeout(() => {
            volumeEmitTimerRef.current = null;
            const pending = pendingVolumeEmitRef.current;
            pendingVolumeEmitRef.current = null;
            if (typeof pending === 'number' && socket.connected) {
              lastVolumeEmitAtRef.current = Date.now();
              socket.emit('music:volume', { volume: pending });
            }
          }, 55 - elapsed);
        }
      }
    },
    [applyDeviceVolume, isHost, socket]
  );

  const ensureAudioContext = useCallback((): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return null;
      const ctx = new Ctx({ latencyHint: 'interactive' });
      const gain = ctx.createGain();
      gain.gain.value = nativeVolumeControlledRef.current
        ? volumeRef.current <= 0.005
          ? 0
          : 1
        : volumeRef.current;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;
      gain.connect(analyser);
      analyser.connect(ctx.destination);

      audioCtxRef.current = ctx;
      gainNodeRef.current = gain;
      analyserRef.current = analyser;
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      setAudioUnlocked(false);
    } else if (ctx.state === 'running') {
      setAudioUnlocked(true);
    }
    return ctx;
  }, []);

  const clearHtmlAudioElement = useCallback(() => {
    if (htmlAudioStartTimerRef.current !== null) {
      window.clearTimeout(htmlAudioStartTimerRef.current);
      htmlAudioStartTimerRef.current = null;
    }
    if (htmlAudioRef.current) {
      try {
        htmlAudioRef.current.pause();
        htmlAudioRef.current.removeAttribute('src');
        htmlAudioRef.current.load();
      } catch {
        // Ignore cleanup errors
      }
      htmlAudioRef.current = null;
    }
    if (htmlAudioUrlRef.current) {
      try {
        URL.revokeObjectURL(htmlAudioUrlRef.current);
      } catch {
        // Ignore
      }
      htmlAudioUrlRef.current = null;
    }
  }, []);

  const stopActivePlayback = useCallback(() => {
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.onended = null;
        sourceNodeRef.current.stop();
      } catch {
        // Ignore already stopped
      }
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // Ignore
      }
      sourceNodeRef.current = null;
    }
    if (htmlAudioStartTimerRef.current !== null) {
      window.clearTimeout(htmlAudioStartTimerRef.current);
      htmlAudioStartTimerRef.current = null;
    }
    if (htmlAudioRef.current) {
      try {
        htmlAudioRef.current.pause();
        htmlAudioRef.current.playbackRate = 1;
      } catch {
        // Ignore
      }
    }
    activePlaybackRateRef.current = 1;
  }, []);

  const clearLoadedAudio = useCallback(() => {
    stopActivePlayback();
    clearHtmlAudioElement();
    decodedBufferRef.current = null;
    engineModeRef.current = 'none';
    readyTrackIdRef.current = null;
    trackDurationRef.current = 0;
    setReadyTrackId(null);
  }, [clearHtmlAudioElement, stopActivePlayback]);

  const getCurrentWebAudioPosSec = useCallback((ctx: AudioContext): number => {
    if (ctx.currentTime <= playOriginCtxTimeRef.current) {
      return rateAnchorPosSecRef.current;
    }
    const elapsedSinceAnchor = Math.max(0, ctx.currentTime - rateAnchorCtxTimeRef.current);
    return rateAnchorPosSecRef.current + elapsedSinceAnchor * activePlaybackRateRef.current;
  }, []);

  const setWebAudioPlaybackRate = useCallback(
    (ctx: AudioContext, nextRate: number) => {
      if (!sourceNodeRef.current) return;
      if (Math.abs(activePlaybackRateRef.current - nextRate) < 0.0005) return;
      const nowCtx = ctx.currentTime;
      const currentPos = getCurrentWebAudioPosSec(ctx);
      rateAnchorPosSecRef.current = currentPos;
      rateAnchorCtxTimeRef.current = nowCtx;
      activePlaybackRateRef.current = nextRate;
      sourceNodeRef.current.playbackRate.setValueAtTime(nextRate, nowCtx);
    },
    [getCurrentWebAudioPosSec]
  );

  const loadAudioIntoEngine = useCallback(
    async (
      trackId: string,
      rawArrayBuffer: ArrayBuffer,
      mimeType: string
    ): Promise<{ durationSec: number; mode: PlaybackEngineMode }> => {
      stopActivePlayback();
      clearHtmlAudioElement();
      decodedBufferRef.current = null;
      engineModeRef.current = 'none';

      // 1. Primary Engine: Web Audio API AudioBufferSourceNode (sample-accurate hardware sync)
      if (rawArrayBuffer.byteLength <= WEBAUDIO_DECODE_MAX_BYTES) {
        const ctx = ensureAudioContext();
        if (ctx) {
          try {
            const decoded = await ctx.decodeAudioData(rawArrayBuffer.slice(0));
            if (decoded && decoded.duration > 0) {
              decodedBufferRef.current = decoded;
              engineModeRef.current = 'webaudio';
              readyTrackIdRef.current = trackId;
              trackDurationRef.current = decoded.duration;
              setReadyTrackId(trackId);
              return { durationSec: decoded.duration, mode: 'webaudio' };
            }
          } catch {
            // Fall through to native HTMLAudioElement decoder (handles M4A/AAC/OGG/FLAC/VBR MP3)
          }
        }
      }

      // 2. Automatic Fallback Engine: Native HTMLAudioElement via Blob URL
      const blob = new Blob([rawArrayBuffer], { type: mimeType || 'audio/mpeg' });
      const blobUrl = URL.createObjectURL(blob);
      const audio = new Audio();
      audio.preload = 'auto';
      audio.volume = nativeVolumeControlledRef.current
        ? volumeRef.current <= 0.005
          ? 0
          : 1
        : Math.max(0, Math.min(1, volumeRef.current));
      (audio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
      audio.src = blobUrl;

      const durationSec = await new Promise<number>((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
          audio.removeEventListener('loadedmetadata', onMeta);
          audio.removeEventListener('canplay', onMeta);
          audio.removeEventListener('error', onErr);
          window.clearTimeout(timer);
        };
        const onMeta = () => {
          if (settled) return;
          const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
          if (dur > 0) {
            settled = true;
            cleanup();
            resolve(dur);
          }
        };
        const onErr = () => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error('Unsupported or invalid audio file. Choose MP3, WAV, M4A, AAC, OGG, or FLAC.'));
        };
        const timer = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            resolve(audio.duration);
          } else {
            reject(new Error('Could not decode audio file. Please try MP3, WAV, or M4A.'));
          }
        }, 8000);

        audio.addEventListener('loadedmetadata', onMeta);
        audio.addEventListener('canplay', onMeta);
        audio.addEventListener('error', onErr);
        audio.load();
      }).catch((err) => {
        URL.revokeObjectURL(blobUrl);
        throw err;
      });

      htmlAudioRef.current = audio;
      htmlAudioUrlRef.current = blobUrl;
      engineModeRef.current = 'htmlaudio';
      readyTrackIdRef.current = trackId;
      trackDurationRef.current = durationSec;
      setReadyTrackId(trackId);
      return { durationSec, mode: 'htmlaudio' };
    },
    [clearHtmlAudioElement, ensureAudioContext, stopActivePlayback]
  );

  const schedulePlaybackFromState = useCallback(
    async (state: SyncMusicPlaybackState) => {
      const gen = ++scheduleGenRef.current;
      stopActivePlayback();

      if (!enabledRef.current || !state.track || !state.playing) {
        setCurrentTimeSec(state.offsetSec || 0);
        return;
      }

      if (readyTrackIdRef.current !== state.track.trackId) {
        return;
      }

      const mode = engineModeRef.current;
      const shouldLoop = Boolean(state.track.isBuiltInBeat);
      const duration =
        trackDurationRef.current || decodedBufferRef.current?.duration || state.track.durationSec || 1;

      if (mode === 'webaudio') {
        const buffer = decodedBufferRef.current;
        if (!buffer) return;

        const ctx = ensureAudioContext();
        if (!ctx || !gainNodeRef.current) return;

        const running = await tryResumeAudioContext(ctx);
        if (gen !== scheduleGenRef.current) return;
        if (!running) {
          setAudioUnlocked(false);
          return;
        }
        setAudioUnlocked(true);

        const localNow = Date.now();
        const delayMs = serverTimeToLocalDelayMs(state.startAtServerMs, localNow, offsetMsRef.current);

        // Compensate for phone audio hardware output buffer latency (clamped safely to 0..250ms)
        const ctxWithLatency = ctx as AudioContext & { outputLatency?: number; baseLatency?: number };
        const hwLatencySec = Math.min(
          0.25,
          Math.max(0, (ctxWithLatency.outputLatency || 0) + (ctxWithLatency.baseLatency || 0))
        );

        let startWhenCtx = ctx.currentTime;
        let startOffsetSec = state.offsetSec || 0;

        if (delayMs > 0) {
          const compensatedStart = ctx.currentTime + delayMs / 1000 - hwLatencySec;
          if (compensatedStart >= ctx.currentTime) {
            startWhenCtx = compensatedStart;
          } else {
            startOffsetSec += ctx.currentTime - compensatedStart;
            startWhenCtx = ctx.currentTime;
          }
        } else {
          const elapsedSinceStartSec = Math.abs(delayMs) / 1000;
          startOffsetSec = (state.offsetSec || 0) + elapsedSinceStartSec + hwLatencySec;
        }

        if (shouldLoop) {
          startOffsetSec = startOffsetSec % duration;
        } else if (startOffsetSec >= duration) {
          setCurrentTimeSec(duration);
          return;
        }

        const safeOffset = Math.max(0, startOffsetSec);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = shouldLoop;
        source.connect(gainNodeRef.current);
        source.onended = () => {
          if (sourceNodeRef.current === source && !shouldLoop) {
            sourceNodeRef.current = null;
          }
        };

        source.start(startWhenCtx, safeOffset);
        sourceNodeRef.current = source;
        playOriginCtxTimeRef.current = startWhenCtx;
        rateAnchorCtxTimeRef.current = startWhenCtx;
        rateAnchorPosSecRef.current = safeOffset;
        activePlaybackRateRef.current = 1;
        return;
      }

      if (mode === 'htmlaudio') {
        const audio = htmlAudioRef.current;
        if (!audio) return;

        audio.loop = shouldLoop;
        audio.volume = nativeVolumeControlledRef.current
          ? volumeRef.current <= 0.005
            ? 0
            : 1
          : Math.max(0, Math.min(1, volumeRef.current));
        audio.playbackRate = 1;

        const startHtmlAudioNow = async () => {
          if (gen !== scheduleGenRef.current) return;
          const liveState = musicStateRef.current;
          if (!liveState.playing || liveState.track?.trackId !== state.track?.trackId) return;

          const nowMs = Date.now();
          const remainingMs = serverTimeToLocalDelayMs(
            liveState.startAtServerMs,
            nowMs,
            offsetMsRef.current
          );
          let targetSec =
            remainingMs < 0
              ? (liveState.offsetSec || 0) + Math.abs(remainingMs) / 1000
              : liveState.offsetSec || 0;

          if (shouldLoop) {
            targetSec = targetSec % duration;
          } else if (targetSec >= duration) {
            setCurrentTimeSec(duration);
            return;
          }

          try {
            audio.currentTime = Math.max(0, targetSec);
            await audio.play();
            if (gen !== scheduleGenRef.current) {
              audio.pause();
              return;
            }
            setAudioUnlocked(true);
          } catch {
            setAudioUnlocked(false);
          }
        };

        const delayMs = serverTimeToLocalDelayMs(
          state.startAtServerMs,
          Date.now(),
          offsetMsRef.current
        );

        // Pre-seek while waiting so play() starts instantaneously with minimal latency
        if (delayMs > 30) {
          try {
            audio.currentTime = Math.max(0, shouldLoop ? (state.offsetSec || 0) % duration : state.offsetSec || 0);
          } catch {
            // Ignore seek before buffer ready
          }
          // Start slightly (~18ms) early to absorb HTMLAudio pipeline spin-up
          const fireInMs = Math.max(0, Math.round(delayMs - 18));
          htmlAudioStartTimerRef.current = window.setTimeout(() => {
            htmlAudioStartTimerRef.current = null;
            void startHtmlAudioNow();
          }, fireInMs);
        } else {
          void startHtmlAudioNow();
        }
      }
    },
    [ensureAudioContext, offsetMsRef, stopActivePlayback]
  );

  // Global first-gesture audio auto-unlock so connected user phones play immediately without extra taps
  useEffect(() => {
    const unlockFromGesture = () => {
      if (!enabledRef.current) return;
      const ctx = audioCtxRef.current;
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume().then(() => {
          if (ctx.state === 'running') {
            setAudioUnlocked(true);
            const live = musicStateRef.current;
            if (
              enabledRef.current &&
              live.playing &&
              live.track &&
              readyTrackIdRef.current === live.track.trackId &&
              !sourceNodeRef.current
            ) {
              void schedulePlaybackFromState(live);
            }
          }
        }).catch(() => {});
      } else if (!ctx) {
        // Warm up AudioContext silently on the user's first app tap
        const created = ensureAudioContext();
        if (created && created.state === 'suspended') {
          void created.resume().then(() => {
            if (created.state === 'running') setAudioUnlocked(true);
          }).catch(() => {});
        }
      }
    };

    window.addEventListener('pointerdown', unlockFromGesture, { passive: true });
    window.addEventListener('touchstart', unlockFromGesture, { passive: true });
    window.addEventListener('keydown', unlockFromGesture, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlockFromGesture);
      window.removeEventListener('touchstart', unlockFromGesture);
      window.removeEventListener('keydown', unlockFromGesture);
    };
  }, [ensureAudioContext, schedulePlaybackFromState]);

  const decodeAndStoreIncomingAudio = useCallback(
    async (trackId: string, rawArrayBuffer: ArrayBuffer, mimeType: string) => {
      if (!enabledRef.current) return;
      try {
        setStage('decoding');
        setIsLoadingTrack(true);
        await loadAudioIntoEngine(trackId, rawArrayBuffer, mimeType);
        if (!enabledRef.current) {
          clearLoadedAudio();
          setStage('idle');
          return;
        }
        setTransferProgress(100);
        setStage('ready');
        setError(null);
        triggerClockResync?.();
        socket?.emit('music:peer_ready', { trackId });

        const latest = musicStateRef.current;
        if (enabledRef.current && latest.track?.trackId === trackId && latest.playing) {
          lastPlaybackSigRef.current = makePlaybackSignature(latest);
          void schedulePlaybackFromState(latest);
        }
      } catch (err) {
        if (!enabledRef.current) return;
        setStage('idle');
        setError(err instanceof Error ? err.message : 'Unsupported audio format');
      } finally {
        setIsLoadingTrack(false);
      }
    },
    [clearLoadedAudio, loadAudioIntoEngine, schedulePlaybackFromState, socket, triggerClockResync]
  );

  // Cleanly stop/leave when user exits Sync Music, or request sync when user grants permission to join
  useEffect(() => {
    const wasEnabled = prevEnabledRef.current;
    prevEnabledRef.current = enabled;

    if (!enabled) {
      scheduleGenRef.current += 1;
      clearLoadedAudio();
      incomingChunksRef.current = null;
      lastPlaybackSigRef.current = '';
      hasSyncedMasterVolumeRef.current = false;
      liveBeatEnergyRef.current = 0;
      setTransferProgress(0);
      setStage('idle');
      setIsLoadingTrack(false);
      setError(null);
      if (wasEnabled && socket && socket.connected) {
        socket.emit('music:peer_leave');
      }
      return;
    }

    if (!wasEnabled && enabled && socket && socket.connected) {
      lastPlaybackSigRef.current = '';
      hasSyncedMasterVolumeRef.current = false;
      socket.emit('music:sync_request');
    }
  }, [clearLoadedAudio, enabled, socket]);

  // Sync socket listeners & missing-chunk recovery
  useEffect(() => {
    if (!socket) return;

    const requestMissingChunks = (trackId: string, totalChunks: number) => {
      const bucket = incomingChunksRef.current;
      if (!bucket || bucket.trackId !== trackId || bucket.map.size === 0) {
        socket.emit('music:request_chunks', { trackId });
        return;
      }
      const missing: number[] = [];
      for (let i = 0; i < totalChunks; i += 1) {
        if (!bucket.map.has(i)) missing.push(i);
      }
      if (missing.length > 0) {
        socket.emit('music:request_chunks', { trackId, missingIndices: missing });
      }
    };

    const handleMusicState = (payload?: { state?: SyncMusicPlaybackState }) => {
      const next = payload?.state ?? EMPTY_MUSIC_STATE;
      const nextTrackId = next.track?.trackId ?? null;
      const nextSig = makePlaybackSignature(next);
      const playbackChanged = nextSig !== lastPlaybackSigRef.current;

      musicStateRef.current = next;
      setMusicState(next);

      if (!next.track) {
        lastPlaybackSigRef.current = nextSig;
        clearLoadedAudio();
        incomingChunksRef.current = null;
        setTransferProgress(0);
        setCurrentTimeSec(0);
        setStage('idle');
        setIsLoadingTrack(false);
        return;
      }

      // If this user has not joined Sync Music yet, keep metadata for live banner only (do not download or play audio)
      if (!enabledRef.current) {
        return;
      }

      // Align joining device volume with Host master volume on first state sync
      if (
        !isHost &&
        !hasSyncedMasterVolumeRef.current &&
        typeof next.masterVolume === 'number' &&
        Number.isFinite(next.masterVolume)
      ) {
        hasSyncedMasterVolumeRef.current = true;
        void applyDeviceVolume(next.masterVolume);
      }

      // If this device doesn't have the track decoded/loaded yet, acquire it cleanly
      if (readyTrackIdRef.current !== nextTrackId) {
        if (next.track.isBuiltInBeat) {
          const wav = buildBuiltInBeatWav(next.track.bpm || 124);
          void decodeAndStoreIncomingAudio(next.track.trackId, wav, 'audio/wav');
        } else if (next.track.totalChunks > 0) {
          // NEVER wipe chunks that already arrived for the same trackId!
          if (!incomingChunksRef.current || incomingChunksRef.current.trackId !== nextTrackId) {
            incomingChunksRef.current = {
              trackId: next.track.trackId,
              total: next.track.totalChunks,
              mimeType: next.track.mimeType || 'audio/mpeg',
              map: new Map(),
              lastChunkAt: Date.now(),
            };
            setTransferProgress(0);
          } else {
            incomingChunksRef.current.total = next.track.totalChunks;
            incomingChunksRef.current.mimeType = next.track.mimeType || 'audio/mpeg';
          }
          setStage('downloading');
          setIsLoadingTrack(true);
          requestMissingChunks(next.track.trackId, next.track.totalChunks);
        }
        return;
      }

      // Already have this track ready — ONLY reschedule playback if transport state actually changed
      // (prevents audio glitches when another peer joins and updates readyPeerIds!)
      if (playbackChanged) {
        lastPlaybackSigRef.current = nextSig;
        void schedulePlaybackFromState(next);
      }
    };

    const handleTrackChunk = (payload?: {
      trackId?: string;
      index?: number;
      dataBase64?: string;
    }) => {
      if (!enabledRef.current) return;
      if (!payload?.trackId || typeof payload.index !== 'number' || !payload.dataBase64) return;
      if (readyTrackIdRef.current === payload.trackId) return;

      const track = musicStateRef.current.track;
      const total = track?.trackId === payload.trackId ? track.totalChunks : 0;
      const mimeType = track?.trackId === payload.trackId ? track.mimeType || 'audio/mpeg' : 'audio/mpeg';

      if (!incomingChunksRef.current || incomingChunksRef.current.trackId !== payload.trackId) {
        incomingChunksRef.current = {
          trackId: payload.trackId,
          total,
          mimeType,
          map: new Map(),
          lastChunkAt: Date.now(),
        };
      } else if (total > 0) {
        incomingChunksRef.current.total = total;
        incomingChunksRef.current.mimeType = mimeType;
      }

      const bucket = incomingChunksRef.current;
      bucket.map.set(payload.index, base64ToUint8(payload.dataBase64));
      bucket.lastChunkAt = Date.now();
      setStage('downloading');
      setIsLoadingTrack(true);

      if (bucket.total > 0) {
        const pct = Math.min(99, Math.round((bucket.map.size / bucket.total) * 100));
        setTransferProgress(pct);

        if (bucket.map.size >= bucket.total) {
          let totalBytes = 0;
          for (let i = 0; i < bucket.total; i += 1) {
            totalBytes += bucket.map.get(i)?.byteLength ?? 0;
          }
          const combined = new Uint8Array(totalBytes);
          let cursor = 0;
          for (let i = 0; i < bucket.total; i += 1) {
            const part = bucket.map.get(i);
            if (part) {
              combined.set(part, cursor);
              cursor += part.byteLength;
            }
          }
          const resolvedMime = bucket.mimeType;
          incomingChunksRef.current = null;
          void decodeAndStoreIncomingAudio(payload.trackId, combined.buffer, resolvedMime);
        }
      }
    };

    const handleMasterVolume = (payload?: { volume?: number }) => {
      if (!enabledRef.current) return;
      const incoming = Number(payload?.volume);
      if (!Number.isFinite(incoming)) return;
      const clamped = Math.max(0, Math.min(1, Math.round(incoming * 100) / 100));
      if (isHost && Math.abs(volumeRef.current - clamped) < 0.005) return;
      hasSyncedMasterVolumeRef.current = true;
      void applyDeviceVolume(clamped);
    };

    socket.on('music:state', handleMusicState);
    socket.on('music:track_chunk', handleTrackChunk);
    socket.on('music:volume', handleMasterVolume);

    if (isConnected) {
      socket.emit('music:sync_request');
    }

    // Stall recovery watchdog: if a phone missed any chunk over Wi-Fi, request ONLY missing indices
    const stallTimer = window.setInterval(() => {
      if (!enabledRef.current || !socket.connected) return;
      const bucket = incomingChunksRef.current;
      const track = musicStateRef.current.track;
      if (!bucket || !track || bucket.trackId !== track.trackId) return;
      if (readyTrackIdRef.current === track.trackId) return;
      if (bucket.total > 0 && bucket.map.size < bucket.total && Date.now() - bucket.lastChunkAt > 1500) {
        bucket.lastChunkAt = Date.now();
        requestMissingChunks(track.trackId, bucket.total);
      }
    }, 1500);

    return () => {
      window.clearInterval(stallTimer);
      socket.off('music:state', handleMusicState);
      socket.off('music:track_chunk', handleTrackChunk);
      socket.off('music:volume', handleMasterVolume);
    };
  }, [
    applyDeviceVolume,
    clearLoadedAudio,
    decodeAndStoreIncomingAudio,
    isConnected,
    isHost,
    schedulePlaybackFromState,
    socket,
  ]);

  // Continuous playback position, smooth drift locking, and live beat energy extraction
  useEffect(() => {
    let rafId: number | null = null;
    let lastDriftCheckAt = 0;
    let lastUiUpdateAt = 0;
    const freqData = new Uint8Array(128);

    const tick = (nowPerf: number) => {
      rafId = requestAnimationFrame(tick);
      const state = musicStateRef.current;
      const mode = engineModeRef.current;

      if (!state.playing || !state.track || mode === 'none') {
        liveBeatEnergyRef.current = 0;
        if (nowPerf - lastUiUpdateAt > 250) {
          lastUiUpdateAt = nowPerf;
          setVisualizerBars((prev) => (prev.some((v) => v > 0.08) ? prev.map(() => 0.08) : prev));
        }
        return;
      }

      const dur =
        trackDurationRef.current || decodedBufferRef.current?.duration || state.track.durationSec || 1;

      if (mode === 'webaudio') {
        const ctx = audioCtxRef.current;
        const analyser = analyserRef.current;
        if (!sourceNodeRef.current || !ctx) {
          liveBeatEnergyRef.current = 0;
          return;
        }

        if (analyser) {
          analyser.getByteFrequencyData(freqData);
          let bassSum = 0;
          for (let i = 0; i < 14; i += 1) bassSum += freqData[i];
          const bassEnergy = Math.min(1, bassSum / (14 * 195));
          liveBeatEnergyRef.current = bassEnergy;

          if (nowPerf - lastUiUpdateAt > 75) {
            lastUiUpdateAt = nowPerf;
            const bars: number[] = [];
            for (let b = 0; b < 8; b += 1) {
              const start = b * 6;
              let sum = 0;
              for (let k = start; k < start + 6; k += 1) sum += freqData[k] || 0;
              bars.push(Math.max(0.1, Math.min(1, sum / (6 * 220))));
            }
            setVisualizerBars(bars);

            const rawPos = getCurrentWebAudioPosSec(ctx);
            const pos = state.track.isBuiltInBeat ? rawPos % dur : Math.min(dur, rawPos);
            setCurrentTimeSec(pos);
          }
        }

        // Smooth rate-integrated drift lock every 1s once playback has actually begun
        if (nowPerf - lastDriftCheckAt > 1000 && ctx.currentTime >= playOriginCtxTimeRef.current + 0.15) {
          lastDriftCheckAt = nowPerf;
          const serverNow = getServerNow();
          if (serverNow >= state.startAtServerMs) {
            const ctxWithLatency = ctx as AudioContext & { outputLatency?: number; baseLatency?: number };
            const hwLatencySec = Math.min(
              0.25,
              Math.max(0, (ctxWithLatency.outputLatency || 0) + (ctxWithLatency.baseLatency || 0))
            );
            const rawExpected = state.offsetSec + (serverNow - state.startAtServerMs) / 1000 + hwLatencySec;
            const expected = state.track.isBuiltInBeat ? rawExpected % dur : rawExpected;
            const rawActual = getCurrentWebAudioPosSec(ctx);
            const actual = state.track.isBuiltInBeat ? rawActual % dur : rawActual;

            if (!state.track.isBuiltInBeat || Math.abs(expected - actual) < dur / 2) {
              const decision = computeAudioDriftCorrection(expected, actual);
              if (decision.action === 'seek') {
                void schedulePlaybackFromState(state);
              } else {
                setWebAudioPlaybackRate(ctx, decision.playbackRate);
              }
            }
          }
        }
        return;
      }

      if (mode === 'htmlaudio') {
        const audio = htmlAudioRef.current;
        if (!audio || audio.paused) {
          liveBeatEnergyRef.current = 0;
          return;
        }

        if (nowPerf - lastUiUpdateAt > 90) {
          lastUiUpdateAt = nowPerf;
          const t = audio.currentTime || 0;
          setCurrentTimeSec(Math.min(dur, t));
          // Smooth synthetic pulse bars for HTMLAudio fallback
          const phase = nowPerf * 0.006;
          const bars = Array.from({ length: 8 }, (_, idx) =>
            Math.max(0.14, Math.min(0.95, 0.42 + 0.36 * Math.sin(phase + idx * 0.85) * Math.cos(phase * 0.47 + idx)))
          );
          setVisualizerBars(bars);
          liveBeatEnergyRef.current = bars[0];
        }

        // Smooth drift correction every 1s for HTMLAudioElement
        if (nowPerf - lastDriftCheckAt > 1000) {
          lastDriftCheckAt = nowPerf;
          const serverNow = getServerNow();
          if (serverNow >= state.startAtServerMs) {
            const rawExpected = state.offsetSec + (serverNow - state.startAtServerMs) / 1000;
            const expected = state.track.isBuiltInBeat ? rawExpected % dur : rawExpected;
            const actual = audio.currentTime || 0;

            if (expected < dur && (!state.track.isBuiltInBeat || Math.abs(expected - actual) < dur / 2)) {
              const decision = computeAudioDriftCorrection(expected, actual);
              if (decision.action === 'seek') {
                try {
                  audio.currentTime = Math.max(0, Math.min(dur - 0.05, decision.targetPositionSec));
                  audio.playbackRate = 1;
                } catch {
                  // Ignore
                }
              } else {
                audio.playbackRate = decision.playbackRate;
              }
            }
          }
        }
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [getCurrentWebAudioPosSec, getServerNow, schedulePlaybackFromState, setWebAudioPlaybackRate]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (volumeEmitTimerRef.current !== null) {
        window.clearTimeout(volumeEmitTimerRef.current);
        volumeEmitTimerRef.current = null;
      }
      stopActivePlayback();
      clearHtmlAudioElement();
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, [clearHtmlAudioElement, stopActivePlayback]);

  const publishAudioBuffer = useCallback(
    async (
      sessionId: number,
      fileName: string,
      rawMimeType: string | undefined,
      arrayBuf: ArrayBuffer
    ) => {
      if (!socket || !socket.connected) {
        setStage(readyTrackIdRef.current ? 'ready' : 'idle');
        setError('Not connected to local server. Start Local Server or wait for connection first.');
        return;
      }
      if (arrayBuf.byteLength === 0) {
        setStage(readyTrackIdRef.current ? 'ready' : 'idle');
        setError('Could not read audio file (0 bytes). Try choosing from Downloads or Music folder.');
        return;
      }
      if (arrayBuf.byteLength > MAX_UPLOAD_BYTES) {
        setStage(readyTrackIdRef.current ? 'ready' : 'idle');
        setError('Max music file size is 50 MB.');
        return;
      }

      const ctx = ensureAudioContext();
      if (ctx && ctx.state === 'suspended') {
        await tryResumeAudioContext(ctx);
      }

      const mimeType = inferAudioMimeType(fileName, rawMimeType);
      const trackId = `trk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

      setStage('decoding');
      const { durationSec } = await loadAudioIntoEngine(trackId, arrayBuf, mimeType);
      if (sessionId !== uploadSessionRef.current) return;

      const bytes = new Uint8Array(arrayBuf);
      const totalChunks = Math.max(1, Math.ceil(bytes.byteLength / MUSIC_CHUNK_SIZE));
      const cleanTitle = fileName.replace(/\.[^.]+$/, '').trim() || 'Audio Track';

      setStage('uploading');
      const initRes = await emitWithAck(
        socket,
        'music:track_init',
        {
          trackId,
          title: cleanTitle,
          mimeType,
          sizeBytes: bytes.byteLength,
          durationSec,
          totalChunks,
          isBuiltInBeat: false,
        },
        6000
      );

      if (sessionId !== uploadSessionRef.current) return;
      if (!initRes.ok) {
        clearLoadedAudio();
        setStage('idle');
        setError(initRes.error || 'Server rejected track upload. Make sure this device is the Host.');
        return;
      }

      // Fast pipelined chunk upload (4 concurrent chunks in flight with retries & ACK checks)
      let nextIndex = 0;
      let completedChunks = 0;
      let uploadFailure: string | null = null;

      const worker = async () => {
        while (!uploadFailure && sessionId === uploadSessionRef.current) {
          const idx = nextIndex;
          if (idx >= totalChunks) break;
          nextIndex += 1;

          const slice = bytes.subarray(
            idx * MUSIC_CHUNK_SIZE,
            Math.min(bytes.byteLength, (idx + 1) * MUSIC_CHUNK_SIZE)
          );
          const dataBase64 = uint8ToBase64(slice);

          let sentOk = false;
          let lastErr = 'Chunk upload failed';
          for (let attempt = 0; attempt < CHUNK_MAX_RETRIES; attempt += 1) {
            if (sessionId !== uploadSessionRef.current || uploadFailure) return;
            const ack = await emitWithAck(socket, 'music:track_chunk', {
              trackId,
              index: idx,
              dataBase64,
            });
            if (ack.ok) {
              sentOk = true;
              break;
            }
            lastErr = ack.error || lastErr;
            await new Promise((r) => window.setTimeout(r, 150 * (attempt + 1)));
          }

          if (!sentOk) {
            uploadFailure = lastErr;
            return;
          }

          completedChunks += 1;
          if (sessionId === uploadSessionRef.current) {
            setTransferProgress(Math.round((completedChunks / totalChunks) * 100));
          }
        }
      };

      const workerCount = Math.min(UPLOAD_CONCURRENCY, totalChunks);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      if (sessionId !== uploadSessionRef.current) return;
      if (uploadFailure) {
        setStage('idle');
        setError(`Upload failed: ${uploadFailure}`);
        return;
      }

      setTransferProgress(100);
      setStage('ready');
      triggerClockResync?.();
      socket.emit('music:peer_ready', { trackId });
    },
    [clearLoadedAudio, ensureAudioContext, loadAudioIntoEngine, socket, triggerClockResync]
  );

  const loadAudioFile = useCallback(
    async (file: File) => {
      if (!isHost) {
        setError('Only the Host device can upload music.');
        return;
      }
      if (!socket || !socket.connected) {
        setError('Not connected to local server. Start Local Server or wait for connection first.');
        return;
      }
      if (!file) {
        setError('No audio file selected.');
        return;
      }
      // Note: Do NOT reject file.size === 0 before reading; Android WebView content:// URIs
      // frequently report file.size === 0 even when bytes are readable.
      if (file.size > MAX_UPLOAD_BYTES) {
        setError('Max music file size is 50 MB.');
        return;
      }

      const sessionId = ++uploadSessionRef.current;
      setError(null);
      setIsLoadingTrack(true);
      setStage('reading');
      setTransferProgress(0);

      try {
        const arrayBuf = await readFileAsArrayBuffer(file);
        if (sessionId !== uploadSessionRef.current) return;
        await publishAudioBuffer(sessionId, file.name || 'Audio Track.mp3', file.type, arrayBuf);
      } catch (err) {
        if (sessionId !== uploadSessionRef.current) return;
        setStage(readyTrackIdRef.current ? 'ready' : 'idle');
        setError(
          err instanceof Error
            ? err.message
            : 'Could not load audio file. Try MP3, WAV, M4A, AAC, or OGG.'
        );
      } finally {
        if (sessionId === uploadSessionRef.current) {
          setIsLoadingTrack(false);
        }
      }
    },
    [isHost, publishAudioBuffer, socket]
  );

  const pickAndLoadNativeAudio = useCallback(async () => {
    if (!isHost) {
      setError('Only the Host device can upload music.');
      return;
    }
    if (!socket || !socket.connected) {
      setError('Not connected to local server. Start Local Server or wait for connection first.');
      return;
    }

    const sessionId = ++uploadSessionRef.current;
    setError(null);
    setIsLoadingTrack(true);
    setStage('reading');
    setTransferProgress(0);

    try {
      const picked = await pickNativeAudioFile();
      if (sessionId !== uploadSessionRef.current) return;
      if (!picked || picked.cancelled) {
        setStage(readyTrackIdRef.current ? 'ready' : 'idle');
        return;
      }
      await publishAudioBuffer(sessionId, picked.name, picked.mimeType, picked.arrayBuffer);
    } catch (err) {
      if (sessionId !== uploadSessionRef.current) return;
      setStage(readyTrackIdRef.current ? 'ready' : 'idle');
      setError(
        err instanceof Error
          ? err.message
          : 'Could not load audio file. Try choosing from Downloads or Music folder.'
      );
    } finally {
      if (sessionId === uploadSessionRef.current) {
        setIsLoadingTrack(false);
      }
    }
  }, [isHost, publishAudioBuffer, socket]);

  const loadBuiltInBeat = useCallback(async () => {
    if (!isHost) {
      setError('Only the Host device can load music.');
      return;
    }
    if (!socket || !socket.connected) {
      setError('Not connected to local server. Start Local Server or wait for connection first.');
      return;
    }
    const sessionId = ++uploadSessionRef.current;
    setError(null);
    setIsLoadingTrack(true);
    setStage('decoding');
    try {
      const ctx = ensureAudioContext();
      if (ctx && ctx.state === 'suspended') {
        await tryResumeAudioContext(ctx);
      }
      const bpm = 124;
      const wav = buildBuiltInBeatWav(bpm);
      const trackId = `beat-${Date.now().toString(36)}`;

      const { durationSec } = await loadAudioIntoEngine(trackId, wav, 'audio/wav');
      if (sessionId !== uploadSessionRef.current) return;

      const initRes = await emitWithAck(
        socket,
        'music:track_init',
        {
          trackId,
          title: 'Sync Beat · 124 BPM',
          mimeType: 'audio/wav',
          sizeBytes: wav.byteLength,
          durationSec,
          totalChunks: 0,
          isBuiltInBeat: true,
          bpm,
        },
        6000
      );

      if (sessionId !== uploadSessionRef.current) return;
      if (!initRes.ok) {
        clearLoadedAudio();
        setStage('idle');
        setError(initRes.error || 'Server rejected track. Make sure this device is the Host.');
        return;
      }

      setTransferProgress(100);
      setStage('ready');
      triggerClockResync?.();
      socket.emit('music:peer_ready', { trackId });
    } catch (err) {
      if (sessionId !== uploadSessionRef.current) return;
      setStage('idle');
      setError(err instanceof Error ? err.message : 'Audio unavailable');
    } finally {
      if (sessionId === uploadSessionRef.current) {
        setIsLoadingTrack(false);
      }
    }
  }, [clearLoadedAudio, ensureAudioContext, isHost, loadAudioIntoEngine, socket, triggerClockResync]);

  const togglePlayPause = useCallback(async () => {
    if (!isHost || !socket || !socket.connected || !musicStateRef.current.track) return;
    const ctx = ensureAudioContext();
    if (ctx && ctx.state === 'suspended') {
      const ok = await tryResumeAudioContext(ctx);
      setAudioUnlocked(ok);
    }
    if (musicStateRef.current.playing) {
      socket.emit('music:pause', { offsetSec: currentTimeSec });
    } else {
      triggerClockResync?.();
      const dur =
        trackDurationRef.current ||
        decodedBufferRef.current?.duration ||
        musicStateRef.current.track.durationSec ||
        0;
      const startFrom = dur > 0 && currentTimeSec >= dur - 0.2 ? 0 : currentTimeSec;
      socket.emit('music:play', {
        trackId: musicStateRef.current.track.trackId,
        offsetSec: startFrom,
        leadMs: 450,
      });
    }
  }, [currentTimeSec, ensureAudioContext, isHost, socket, triggerClockResync]);

  const seekTo = useCallback(
    (nextSec: number) => {
      if (!isHost || !socket || !socket.connected || !musicStateRef.current.track) return;
      const clamped = Math.max(0, nextSec);
      setCurrentTimeSec(clamped);
      socket.emit('music:seek', { offsetSec: clamped });
    },
    [isHost, socket]
  );

  const clearTrack = useCallback(() => {
    if (!isHost || !socket) return;
    uploadSessionRef.current += 1;
    clearLoadedAudio();
    setStage('idle');
    setTransferProgress(0);
    setError(null);
    socket.emit('music:clear');
  }, [clearLoadedAudio, isHost, socket]);

  const unlockAudio = useCallback(async () => {
    const mode = engineModeRef.current;
    if (mode === 'htmlaudio' && htmlAudioRef.current) {
      try {
        if (musicStateRef.current.playing) {
          await schedulePlaybackFromState(musicStateRef.current);
        } else {
          await htmlAudioRef.current.play();
          htmlAudioRef.current.pause();
          setAudioUnlocked(true);
        }
      } catch {
        setAudioUnlocked(false);
      }
      return;
    }

    const ctx = ensureAudioContext();
    if (!ctx) return;
    const ok = await tryResumeAudioContext(ctx);
    setAudioUnlocked(ok);
    if (ok && musicStateRef.current.playing) {
      void schedulePlaybackFromState(musicStateRef.current);
    }
  }, [ensureAudioContext, schedulePlaybackFromState]);

  const isLocalTrackReady =
    Boolean(musicState.track) && readyTrackId === musicState.track?.trackId;

  const statusText = (() => {
    if (stage === 'reading') return 'Reading file…';
    if (stage === 'decoding') return 'Preparing audio…';
    if (stage === 'uploading') return `Sending ${transferProgress}%`;
    if (stage === 'downloading') return `Syncing ${transferProgress}%`;
    if (musicState.playing) return 'Synced Live';
    if (musicState.track) return 'Ready';
    return 'Idle';
  })();

  return {
    musicState,
    transferProgress,
    stage,
    statusText,
    isLoadingTrack,
    isLocalTrackReady,
    audioUnlocked,
    currentTimeSec,
    volume,
    setVolume,
    error,
    visualizerBars,
    liveBeatEnergyRef,
    isSelfReady: musicState.readyPeerIds.includes(selfId),
    loadAudioFile,
    pickAndLoadNativeAudio,
    loadBuiltInBeat,
    togglePlayPause,
    seekTo,
    clearTrack,
    unlockAudio,
  };
}
