/**
 * Low-latency NTP-style clock synchronization math for local Wi-Fi Hotspot peers.
 * Keeps Multi-Cam shutters, Light Show frames, and Sync Music playback frame-locked
 * across phones without internet access.
 */

export interface ClockSample {
  rttMs: number;
  offsetMs: number;
  recordedAt: number;
}

const MAX_SAMPLES = 10;

export function computeClockSample(
  clientSentAt: number,
  serverNow: number,
  clientReceivedAt: number
): ClockSample {
  const rttMs = Math.max(0, clientReceivedAt - clientSentAt);
  const estimatedServerAtReceive = serverNow + rttMs / 2;
  const offsetMs = estimatedServerAtReceive - clientReceivedAt;
  return {
    rttMs,
    offsetMs,
    recordedAt: clientReceivedAt,
  };
}

/**
 * Estimates clock offset (serverNow - clientNow) from recent samples,
 * rejecting Wi-Fi jitter spikes by prioritizing the lowest-RTT half of samples
 * and taking their median.
 */
export function estimateClockOffsetMs(samples: ClockSample[]): number {
  if (samples.length === 0) return 0;
  const recent = samples.slice(-MAX_SAMPLES);
  const sortedByRtt = [...recent].sort((a, b) => a.rttMs - b.rttMs);
  const bestCount = Math.max(1, Math.ceil(sortedByRtt.length / 2));
  const bestOffsets = sortedByRtt
    .slice(0, bestCount)
    .map((s) => s.offsetMs)
    .sort((a, b) => a - b);

  const mid = Math.floor(bestOffsets.length / 2);
  if (bestOffsets.length % 2 === 1) {
    return Math.round(bestOffsets[mid]);
  }
  return Math.round((bestOffsets[mid - 1] + bestOffsets[mid]) / 2);
}

export function appendClockSample(
  existing: ClockSample[],
  sample: ClockSample
): ClockSample[] {
  const next = [...existing, sample];
  return next.length > MAX_SAMPLES ? next.slice(next.length - MAX_SAMPLES) : next;
}

export function getEstimatedServerNow(localNowMs: number, offsetMs: number): number {
  return localNowMs + offsetMs;
}

export function serverTimeToLocalDelayMs(
  targetServerMs: number,
  localNowMs: number,
  offsetMs: number
): number {
  const serverNow = getEstimatedServerNow(localNowMs, offsetMs);
  return targetServerMs - serverNow;
}

export interface DriftCorrectionDecision {
  action: 'none' | 'rate' | 'seek';
  driftMs: number;
  playbackRate: number;
  targetPositionSec: number;
}

/**
 * Computes smooth playback drift correction for synchronized audio playback.
 * - |drift| < 30ms: locked, keep playbackRate = 1.0
 * - 30ms <= |drift| < 180ms: gentle pitch-safe playbackRate nudge (0.985 or 1.015)
 * - |drift| >= 180ms: immediate sample-accurate re-seek
 */
export function computeAudioDriftCorrection(
  expectedPositionSec: number,
  actualPositionSec: number
): DriftCorrectionDecision {
  const driftSec = expectedPositionSec - actualPositionSec;
  const driftMs = Math.round(driftSec * 1000);
  const absMs = Math.abs(driftMs);

  if (absMs < 30) {
    return {
      action: 'none',
      driftMs,
      playbackRate: 1,
      targetPositionSec: expectedPositionSec,
    };
  }

  if (absMs < 180) {
    const rate = driftMs > 0 ? 1.015 : 0.985;
    return {
      action: 'rate',
      driftMs,
      playbackRate: rate,
      targetPositionSec: expectedPositionSec,
    };
  }

  return {
    action: 'seek',
    driftMs,
    playbackRate: 1,
    targetPositionSec: Math.max(0, expectedPositionSec),
  };
}
