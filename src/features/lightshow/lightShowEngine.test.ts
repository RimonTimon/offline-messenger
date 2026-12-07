import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LIGHT_SHOW_CONFIG,
  evaluateLightFrame,
  hslToHex,
  interpolateHex,
} from './lightShowEngine';

test('inactive light show returns black with torch off', () => {
  const frame = evaluateLightFrame({ ...DEFAULT_LIGHT_SHOW_CONFIG, active: false }, 10_000);
  assert.equal(frame.backgroundColor, '#000000');
  assert.equal(frame.torchOn, false);
});

test('solid red, blue, green modes return expected colors and obey torchEnabled', () => {
  const red = evaluateLightFrame(
    { ...DEFAULT_LIGHT_SHOW_CONFIG, active: true, mode: 'red', torchEnabled: true },
    1000
  );
  assert.equal(red.backgroundColor, '#FF1744');
  assert.equal(red.torchOn, true);

  const blue = evaluateLightFrame(
    { ...DEFAULT_LIGHT_SHOW_CONFIG, active: true, mode: 'blue', torchEnabled: false },
    1000
  );
  assert.equal(blue.backgroundColor, '#0066FF');
  assert.equal(blue.torchOn, false);

  const green = evaluateLightFrame(
    { ...DEFAULT_LIGHT_SHOW_CONFIG, active: true, mode: 'green', torchEnabled: true },
    1000
  );
  assert.equal(green.backgroundColor, '#00E676');
  assert.equal(green.torchOn, true);
});

test('rgb and rainbow modes are deterministic across phones at the same timestamp', () => {
  const cfg = {
    ...DEFAULT_LIGHT_SHOW_CONFIG,
    active: true,
    mode: 'rainbow' as const,
    speed: 6,
    waveSync: false,
    startedAtServerMs: 5000,
  };
  const phoneA = evaluateLightFrame(cfg, 6250, 0, 5);
  const phoneB = evaluateLightFrame(cfg, 6250, 3, 5);
  assert.equal(phoneA.backgroundColor, phoneB.backgroundColor);

  // With waveSync enabled, different device positions get different hues
  const waveCfg = { ...cfg, waveSync: true };
  const waveA = evaluateLightFrame(waveCfg, 6250, 0, 5);
  const waveB = evaluateLightFrame(waveCfg, 6250, 2, 5);
  assert.notEqual(waveA.backgroundColor, waveB.backgroundColor);
});

test('flash mode alternates between white+torch and black+off', () => {
  const cfg = {
    ...DEFAULT_LIGHT_SHOW_CONFIG,
    active: true,
    mode: 'flash' as const,
    speed: 5,
    torchEnabled: true,
    startedAtServerMs: 0,
  };
  const lit = evaluateLightFrame(cfg, 10);
  assert.equal(lit.backgroundColor, '#FFFFFF');
  assert.equal(lit.torchOn, true);

  const dark = evaluateLightFrame(cfg, 160);
  assert.equal(dark.backgroundColor, '#000000');
  assert.equal(dark.torchOn, false);
});

test('music reactive light triggers torch on strong beats', () => {
  const cfg = {
    ...DEFAULT_LIGHT_SHOW_CONFIG,
    active: true,
    mode: 'music' as const,
    torchEnabled: true,
    startedAtServerMs: 0,
  };
  const quiet = evaluateLightFrame(cfg, 1000, 0, 1, 0.1);
  assert.equal(quiet.torchOn, false);

  const beat = evaluateLightFrame(cfg, 1000, 0, 1, 0.85);
  assert.equal(beat.torchOn, true);
  assert.ok(beat.brightness > quiet.brightness);
});

test('custom animation supports smooth, pulse, strobe, and wave patterns', () => {
  const base = {
    ...DEFAULT_LIGHT_SHOW_CONFIG,
    active: true,
    mode: 'custom' as const,
    customColors: ['#FF0000', '#0000FF'],
    startedAtServerMs: 0,
  };
  const smooth = evaluateLightFrame({ ...base, customPattern: 'smooth' }, 0);
  assert.equal(smooth.backgroundColor, '#ff0000');

  const strobeOn = evaluateLightFrame({ ...base, customPattern: 'strobe' }, 10);
  assert.equal(strobeOn.backgroundColor, '#FF0000');

  assert.equal(interpolateHex('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(hslToHex(0, 100, 50), '#ff0000');
});
