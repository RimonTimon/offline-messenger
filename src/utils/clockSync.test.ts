import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendClockSample,
  computeAudioDriftCorrection,
  computeClockSample,
  estimateClockOffsetMs,
  getEstimatedServerNow,
  serverTimeToLocalDelayMs,
} from './clockSync';

test('computeClockSample accounts for symmetric half-RTT', () => {
  // Server is 500ms ahead of client, RTT is 20ms
  const sample = computeClockSample(1000, 1510, 1020);
  assert.equal(sample.rttMs, 20);
  assert.equal(sample.offsetMs, 500);
});

test('estimateClockOffsetMs rejects high-RTT jitter spikes', () => {
  const samples = [
    computeClockSample(1000, 1505, 1010), // rtt 10, offset 500
    computeClockSample(2000, 2506, 2012), // rtt 12, offset 500
    computeClockSample(3000, 3900, 3400), // rtt 400 (spike!), offset 700
    computeClockSample(4000, 4504, 4008), // rtt 8, offset 500
  ];
  assert.equal(estimateClockOffsetMs(samples), 500);
});

test('appendClockSample caps window size', () => {
  let samples = [] as ReturnType<typeof computeClockSample>[];
  for (let i = 0; i < 15; i += 1) {
    samples = appendClockSample(samples, computeClockSample(i * 100, i * 100 + 25, i * 100 + 10));
  }
  assert.equal(samples.length, 10);
});

test('serverTimeToLocalDelayMs computes exact scheduling delay', () => {
  // Server is 200ms ahead of client; target is 1000ms in the future on server clock
  const localNow = 5000;
  const offset = 200;
  assert.equal(getEstimatedServerNow(localNow, offset), 5200);
  assert.equal(serverTimeToLocalDelayMs(5700, localNow, offset), 500);
});

test('computeAudioDriftCorrection handles locked, gentle rate nudge, and re-seek', () => {
  const locked = computeAudioDriftCorrection(10.015, 10.0);
  assert.equal(locked.action, 'none');
  assert.equal(locked.playbackRate, 1);

  const behind = computeAudioDriftCorrection(10.08, 10.0);
  assert.equal(behind.action, 'rate');
  assert.equal(behind.playbackRate, 1.015);

  const ahead = computeAudioDriftCorrection(9.91, 10.0);
  assert.equal(ahead.action, 'rate');
  assert.equal(ahead.playbackRate, 0.985);

  const farOff = computeAudioDriftCorrection(10.5, 10.0);
  assert.equal(farOff.action, 'seek');
  assert.equal(farOff.targetPositionSec, 10.5);
});
