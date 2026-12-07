import type { WatchPartyPlaybackState } from '../../types';

export const WATCH_PARTY_SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

/**
 * Organized by emotional progression:
 * Warmth & Love -> Joy & Hype -> Applause -> Shock -> Emotional / Cry / Sad -> Rage -> Cinema
 */
export const WATCH_PARTY_REACTIONS = [
  '❤️',
  '😍',
  '😂',
  '🔥',
  '👏',
  '😮',
  '😭',
  '😢',
  '😡',
  '🍿',
] as const;

export const WATCH_PARTY_REACTION_LABELS: Record<(typeof WATCH_PARTY_REACTIONS)[number], string> = {
  '❤️': 'Love',
  '😍': 'Adore',
  '😂': 'Laugh',
  '🔥': 'Fire',
  '👏': 'Applause',
  '😮': 'Shocked',
  '😭': 'Crying',
  '😢': 'Sad',
  '😡': 'Angry',
  '🍿': 'Popcorn',
};

export const INITIAL_WATCH_PARTY_STATE: WatchPartyPlaybackState = {
  video: null,
  playing: false,
  startAtServerMs: 0,
  offsetSec: 0,
  playbackRate: 1,
  updatedAtServerMs: 0,
  hostDeviceId: null,
  readyPeerIds: [],
};

/**
 * Computes the exact expected video playback timestamp (seconds) at `serverNowMs`.
 */
export function computeExpectedWatchTimeSec(
  state: WatchPartyPlaybackState,
  serverNowMs: number
): number {
  const duration = state.video?.durationSec ?? 0;
  const baseOffset = Math.max(0, Number.isFinite(state.offsetSec) ? state.offsetSec : 0);

  let expected = baseOffset;
  if (state.playing) {
    const rate =
      Number.isFinite(state.playbackRate) && state.playbackRate > 0 ? state.playbackRate : 1;
    const elapsedSec = Math.max(0, (serverNowMs - state.startAtServerMs) / 1000);
    expected = baseOffset + elapsedSec * rate;
  }

  if (duration > 0) {
    return Math.min(duration, Math.max(0, expected));
  }
  return Math.max(0, expected);
}

export type WatchDriftAction =
  | { kind: 'steady'; playbackRate: number }
  | { kind: 'nudge'; playbackRate: number }
  | { kind: 'seek'; targetSec: number; playbackRate: number };

/**
 * Determines how a local `<video>` element should correct playback drift:
 * - |drift| < 0.18s: keep normal rate (inaudible, zero jitter)
 * - 0.18s <= |drift| <= 0.65s: gentle ±5% rate nudge for seamless catch-up
 * - |drift| > 0.65s: jump directly to expected timestamp
 */
export function computeDriftAction(
  actualSec: number,
  expectedSec: number,
  baseRate: number
): WatchDriftAction {
  const safeRate = Number.isFinite(baseRate) && baseRate > 0 ? baseRate : 1;
  const safeExpected = Math.max(0, Number.isFinite(expectedSec) ? expectedSec : 0);
  const safeActual = Math.max(0, Number.isFinite(actualSec) ? actualSec : 0);
  const drift = safeExpected - safeActual;
  const absDrift = Math.abs(drift);

  if (absDrift < 0.18) {
    return { kind: 'steady', playbackRate: safeRate };
  }

  if (absDrift <= 0.65) {
    const factor = drift > 0 ? 1.05 : 0.95;
    const nudged = Math.round(safeRate * factor * 1000) / 1000;
    return { kind: 'nudge', playbackRate: nudged };
  }

  return { kind: 'seek', targetSec: safeExpected, playbackRate: safeRate };
}

export function formatMediaTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const secStr = secs.toString().padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secStr}`;
  }
  return `${mins}:${secStr}`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
