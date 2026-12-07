import assert from 'node:assert/strict';
import test from 'node:test';
import type { WatchPartyPlaybackState } from '../../types';
import {
  WATCH_PARTY_REACTIONS,
  WATCH_PARTY_REACTION_LABELS,
  computeDriftAction,
  computeExpectedWatchTimeSec,
  formatFileSize,
  formatMediaTime,
} from './watchPartySync';

function makeState(overrides: Partial<WatchPartyPlaybackState> = {}): WatchPartyPlaybackState {
  return {
    video: {
      videoId: 'wp-test',
      title: 'Sample Movie.mp4',
      mimeType: 'video/mp4',
      sizeBytes: 52428800,
      durationSec: 120,
      streamPath: '/api/watch-party/stream/wp-test',
    },
    playing: false,
    startAtServerMs: 0,
    offsetSec: 15,
    playbackRate: 1,
    updatedAtServerMs: 1000,
    hostDeviceId: 'host-1',
    readyPeerIds: ['host-1'],
    ...overrides,
  };
}

test('computeExpectedWatchTimeSec returns offsetSec when paused', () => {
  const state = makeState({ playing: false, offsetSec: 42.5, startAtServerMs: 1000 });
  assert.equal(computeExpectedWatchTimeSec(state, 50_000), 42.5);
});

test('computeExpectedWatchTimeSec advances with elapsed server time and playbackRate', () => {
  const state = makeState({
    playing: true,
    offsetSec: 10,
    startAtServerMs: 10_000,
    playbackRate: 1.5,
  });
  // 4 seconds after startAtServerMs at 1.5x => 10 + 6 = 16s
  assert.equal(computeExpectedWatchTimeSec(state, 14_000), 16);
});

test('computeExpectedWatchTimeSec holds at offsetSec before scheduled startAtServerMs', () => {
  const state = makeState({
    playing: true,
    offsetSec: 25,
    startAtServerMs: 20_000,
    playbackRate: 1,
  });
  assert.equal(computeExpectedWatchTimeSec(state, 19_650), 25);
});

test('computeExpectedWatchTimeSec clamps to video duration', () => {
  const state = makeState({
    playing: true,
    offsetSec: 110,
    startAtServerMs: 10_000,
    playbackRate: 1,
  });
  assert.equal(computeExpectedWatchTimeSec(state, 40_000), 120);
});

test('computeDriftAction classifies steady, nudge, and seek accurately', () => {
  assert.deepEqual(computeDriftAction(10.0, 10.1, 1), {
    kind: 'steady',
    playbackRate: 1,
  });

  // Behind by 0.35s => speed up slightly (+5%)
  assert.deepEqual(computeDriftAction(10.0, 10.35, 1), {
    kind: 'nudge',
    playbackRate: 1.05,
  });

  // Ahead by 0.40s at 1.5x => slow down slightly (-5%)
  assert.deepEqual(computeDriftAction(10.4, 10.0, 1.5), {
    kind: 'nudge',
    playbackRate: 1.425,
  });

  // Drift > 0.65s => hard seek
  assert.deepEqual(computeDriftAction(10.0, 12.5, 1.25), {
    kind: 'seek',
    targetSec: 12.5,
    playbackRate: 1.25,
  });
});

test('formatMediaTime and formatFileSize format cleanly', () => {
  assert.equal(formatMediaTime(0), '0:00');
  assert.equal(formatMediaTime(65), '1:05');
  assert.equal(formatMediaTime(3661), '1:01:01');
  assert.equal(formatFileSize(500 * 1024), '500 KB');
  assert.equal(formatFileSize(50 * 1024 * 1024), '50.0 MB');
  assert.equal(formatFileSize(1.5 * 1024 * 1024 * 1024), '1.50 GB');
});

test('WATCH_PARTY_REACTIONS includes cry emoji and labels for every emotion', () => {
  assert.ok(WATCH_PARTY_REACTIONS.includes('😭'));
  assert.equal(WATCH_PARTY_REACTIONS[0], '❤️');
  for (const emoji of WATCH_PARTY_REACTIONS) {
    assert.ok(WATCH_PARTY_REACTION_LABELS[emoji]?.length > 0);
  }
});
