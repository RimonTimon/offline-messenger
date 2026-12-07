import { LightShowConfig, LightShowMode } from '../../types';

export interface EvaluatedLightFrame {
  backgroundColor: string;
  glowColor: string;
  torchOn: boolean;
  brightness: number; // 0..1
}

export const DEFAULT_CUSTOM_COLORS = ['#FF1744', '#00E5FF', '#FFEA00', '#D500F9'];

export const DEFAULT_LIGHT_SHOW_CONFIG: LightShowConfig = {
  active: false,
  mode: 'rainbow',
  speed: 5,
  torchEnabled: true,
  waveSync: false,
  customColors: DEFAULT_CUSTOM_COLORS,
  customPattern: 'smooth',
  startedAtServerMs: 0,
  hostDeviceId: null,
};

export const LIGHT_SHOW_MODES: Array<{
  id: LightShowMode;
  label: string;
  swatch: string;
}> = [
  { id: 'red', label: 'Red Light', swatch: '#EF4444' },
  { id: 'blue', label: 'Blue Light', swatch: '#2563EB' },
  { id: 'green', label: 'Green Light', swatch: '#10B981' },
  { id: 'rgb', label: 'RGB Transition', swatch: 'linear-gradient(135deg,#EF4444,#10B981,#2563EB)' },
  { id: 'rainbow', label: 'Rainbow', swatch: 'linear-gradient(135deg,#EF4444,#F59E0B,#10B981,#3B82F6,#A855F7)' },
  { id: 'flash', label: 'Flashing', swatch: 'linear-gradient(135deg,#FFFFFF,#0F172A)' },
  { id: 'music', label: 'Music Reactive', swatch: 'linear-gradient(135deg,#EC4899,#8B5CF6,#06B6D4)' },
  { id: 'custom', label: 'Custom', swatch: 'linear-gradient(135deg,#FF1744,#00E5FF,#FFEA00)' },
];

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return [255, 255, 255];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (v: number) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function interpolateHex(hexA: string, hexB: string, t: number): string {
  const k = clamp(t, 0, 1);
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  return rgbToHex(r1 + (r2 - r1) * k, g1 + (g2 - g1) * k, b1 + (b2 - b1) * k);
}

export function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 100) / 100;
  const light = clamp(l, 0, 100) / 100;
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;

  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) {
    r = c;
    g = x;
  } else if (hue < 120) {
    r = x;
    g = c;
  } else if (hue < 180) {
    g = c;
    b = x;
  } else if (hue < 240) {
    g = x;
    b = c;
  } else if (hue < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }

  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

function scaleHexBrightness(hex: string, factor: number): string {
  const k = clamp(factor, 0, 1);
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(r * k, g * k, b * k);
}

/**
 * Pure deterministic evaluator so every phone on the local hotspot computes
 * the exact same display color and back-torch state at the exact same millisecond.
 */
export function evaluateLightFrame(
  config: LightShowConfig,
  serverNowMs: number,
  deviceIndex = 0,
  totalDevices = 1,
  musicEnergy = 0
): EvaluatedLightFrame {
  if (!config.active) {
    return {
      backgroundColor: '#000000',
      glowColor: '#000000',
      torchOn: false,
      brightness: 0,
    };
  }

  const speed = clamp(config.speed || 5, 1, 10);
  // Cycles per second scaled cleanly from 0.25 Hz (speed 1) to 4.5 Hz (speed 10)
  const hz = 0.25 + ((speed - 1) / 9) * 4.25;
  const elapsedSec = Math.max(0, (serverNowMs - (config.startedAtServerMs || 0)) / 1000);
  const safeTotal = Math.max(1, totalDevices);
  const waveShift = config.waveSync ? (deviceIndex % safeTotal) / safeTotal : 0;
  const phase = (elapsedSec * hz + waveShift) % 1;

  switch (config.mode) {
    case 'red':
      return {
        backgroundColor: '#FF1744',
        glowColor: '#FF1744',
        torchOn: config.torchEnabled,
        brightness: 1,
      };

    case 'blue':
      return {
        backgroundColor: '#0066FF',
        glowColor: '#0066FF',
        torchOn: config.torchEnabled,
        brightness: 1,
      };

    case 'green':
      return {
        backgroundColor: '#00E676',
        glowColor: '#00E676',
        torchOn: config.torchEnabled,
        brightness: 1,
      };

    case 'rgb': {
      const palette = ['#FF1744', '#00E676', '#2979FF'];
      const scaled = phase * palette.length;
      const idx = Math.floor(scaled) % palette.length;
      const nextIdx = (idx + 1) % palette.length;
      const t = scaled - Math.floor(scaled);
      const color = interpolateHex(palette[idx], palette[nextIdx], t);
      const torchPulse = phase % (1 / 3) < 0.16;
      return {
        backgroundColor: color,
        glowColor: color,
        torchOn: config.torchEnabled && torchPulse,
        brightness: 1,
      };
    }

    case 'rainbow': {
      const hue = phase * 360;
      const color = hslToHex(hue, 100, 50);
      const torchPulse = Math.sin(phase * Math.PI * 4) > 0.25;
      return {
        backgroundColor: color,
        glowColor: color,
        torchOn: config.torchEnabled && torchPulse,
        brightness: 1,
      };
    }

    case 'flash': {
      // High-contrast concert strobe synced across screen & rear torch
      const strobePhase = (elapsedSec * (hz * 2.2) + waveShift) % 1;
      const isLit = strobePhase < 0.42;
      return {
        backgroundColor: isLit ? '#FFFFFF' : '#000000',
        glowColor: isLit ? '#FFFFFF' : '#000000',
        torchOn: config.torchEnabled && isLit,
        brightness: isLit ? 1 : 0,
      };
    }

    case 'music': {
      const energy = clamp(musicEnergy, 0, 1);
      // Hue shifts smoothly with time + jumps brighter/warmer on bass beats
      const hue = (elapsedSec * 48 + waveShift * 360 + energy * 110) % 360;
      const baseColor = hslToHex(hue, 100, 48 + energy * 24);
      const brightness = clamp(0.18 + energy * 0.82, 0.18, 1);
      const displayColor = scaleHexBrightness(baseColor, brightness);
      return {
        backgroundColor: displayColor,
        glowColor: baseColor,
        torchOn: config.torchEnabled && energy >= 0.42,
        brightness,
      };
    }

    case 'custom': {
      const colors =
        config.customColors && config.customColors.length >= 2
          ? config.customColors
          : DEFAULT_CUSTOM_COLORS;
      const pattern = config.customPattern || 'smooth';

      if (pattern === 'strobe') {
        const step = Math.floor((elapsedSec * hz * 2 + waveShift * colors.length) % (colors.length * 2));
        const isLit = step % 2 === 0;
        const color = colors[Math.floor(step / 2) % colors.length];
        return {
          backgroundColor: isLit ? color : '#000000',
          glowColor: color,
          torchOn: config.torchEnabled && isLit,
          brightness: isLit ? 1 : 0,
        };
      }

      if (pattern === 'pulse') {
        const idx = Math.floor((elapsedSec * hz + waveShift * colors.length) % colors.length);
        const subPhase = (elapsedSec * hz + waveShift * colors.length) % 1;
        const pulse = 0.25 + 0.75 * Math.pow(Math.sin(subPhase * Math.PI), 2);
        const color = colors[idx];
        return {
          backgroundColor: scaleHexBrightness(color, pulse),
          glowColor: color,
          torchOn: config.torchEnabled && pulse > 0.65,
          brightness: pulse,
        };
      }

      if (pattern === 'wave') {
        const wavePhase = (elapsedSec * hz + (deviceIndex % safeTotal) / safeTotal) % 1;
        const scaled = wavePhase * colors.length;
        const idx = Math.floor(scaled) % colors.length;
        const nextIdx = (idx + 1) % colors.length;
        const t = scaled - Math.floor(scaled);
        const color = interpolateHex(colors[idx], colors[nextIdx], t);
        return {
          backgroundColor: color,
          glowColor: color,
          torchOn: config.torchEnabled && t < 0.4,
          brightness: 1,
        };
      }

      // Default: smooth transition through custom colors
      const scaled = phase * colors.length;
      const idx = Math.floor(scaled) % colors.length;
      const nextIdx = (idx + 1) % colors.length;
      const t = scaled - Math.floor(scaled);
      const color = interpolateHex(colors[idx], colors[nextIdx], t);
      return {
        backgroundColor: color,
        glowColor: color,
        torchOn: config.torchEnabled && t < 0.35,
        brightness: 1,
      };
    }

    default:
      return {
        backgroundColor: '#000000',
        glowColor: '#000000',
        torchOn: false,
        brightness: 0,
      };
  }
}
