export const MAX_GROUP_CALL_PARTICIPANTS = 12;

export interface MeshVideoProfile {
  /** Ideal local camera capture width */
  captureWidth: number;
  /** Ideal local camera capture height */
  captureHeight: number;
  /** Max outgoing frames per second per peer sender */
  maxFramerate: number;
  /** Max outgoing video bitrate per peer sender in bits/sec */
  maxBitrateBps: number;
  /** WebRTC RTCRtpEncodingParameters scaleResolutionDownBy factor */
  scaleResolutionDownBy: number;
  /** Preferred degradation strategy when local Wi-Fi fluctuates */
  degradationPreference: 'maintain-framerate' | 'maintain-resolution' | 'balanced';
  /** MediaStreamTrack contentHint for encoder tuning */
  contentHint: 'motion' | 'detail';
  /** Human-readable quality tier label */
  tierLabel: 'HD' | 'Balanced' | 'Smooth' | 'Ultra-Smooth' | 'Screen HD';
}

export interface GroupCallGridLayout {
  cols: number;
  rows: number;
  compact: boolean;
}

/**
 * Computes adaptive per-peer WebRTC video encoding parameters based on total
 * participant count so 6-8+ concurrent mobile devices on a local Wi-Fi hotspot
 * stay crisp, fluid, and free of congestion or thermal throttling.
 */
export function computeMeshVideoProfile(
  totalParticipants: number,
  isScreenSharing = false
): MeshVideoProfile {
  const count = Math.max(1, Math.floor(totalParticipants));

  if (isScreenSharing) {
    // Prioritize razor-sharp text legibility on shared screens while capping fps
    const maxBitrateBps = count <= 4 ? 1_200_000 : count <= 6 ? 850_000 : 600_000;
    const maxFramerate = count <= 4 ? 18 : count <= 6 ? 15 : 12;
    return {
      captureWidth: 1280,
      captureHeight: 720,
      maxFramerate,
      maxBitrateBps,
      scaleResolutionDownBy: 1,
      degradationPreference: 'maintain-resolution',
      contentHint: 'detail',
      tierLabel: 'Screen HD',
    };
  }

  // 1-2 participants (1 remote peer): Full local HD
  if (count <= 2) {
    return {
      captureWidth: 1280,
      captureHeight: 720,
      maxFramerate: 28,
      maxBitrateBps: 1_200_000,
      scaleResolutionDownBy: 1,
      degradationPreference: 'balanced',
      contentHint: 'motion',
      tierLabel: 'HD',
    };
  }

  // 3-4 participants (2-3 remote peers): Crisp 540p
  if (count <= 4) {
    return {
      captureWidth: 960,
      captureHeight: 540,
      maxFramerate: 24,
      maxBitrateBps: 650_000,
      scaleResolutionDownBy: 1.25,
      degradationPreference: 'maintain-framerate',
      contentHint: 'motion',
      tierLabel: 'Balanced',
    };
  }

  // 5-6 participants (4-5 remote peers): Smooth 360p per stream (keeps aggregate LAN upload ~2 Mbps/device)
  if (count <= 6) {
    return {
      captureWidth: 640,
      captureHeight: 360,
      maxFramerate: 22,
      maxBitrateBps: 380_000,
      scaleResolutionDownBy: 1.5,
      degradationPreference: 'maintain-framerate',
      contentHint: 'motion',
      tierLabel: 'Smooth',
    };
  }

  // 7-8+ participants (6-7+ remote peers): Ultra-smooth 270p per tile (keeps 8-way mesh fluid on hotspot Wi-Fi)
  return {
    captureWidth: 480,
    captureHeight: 270,
    maxFramerate: 20,
    maxBitrateBps: 240_000,
    scaleResolutionDownBy: 2,
    degradationPreference: 'maintain-framerate',
    contentHint: 'motion',
    tierLabel: 'Ultra-Smooth',
  };
}

/**
 * Computes Google Meet / Zoom-style separated tile grid dimensions for 1..12
 * participants across portrait phones, landscape phones, tablets, and desktops.
 */
export function computeGroupCallGrid(
  participantCount: number,
  viewportWidth: number,
  viewportHeight: number
): GroupCallGridLayout {
  const count = Math.max(1, Math.floor(participantCount));
  const isLandscape = viewportWidth >= viewportHeight;
  const isWideDesktop = viewportWidth >= 1024;

  if (count === 1) {
    return { cols: 1, rows: 1, compact: false };
  }
  if (count === 2) {
    return isLandscape ? { cols: 2, rows: 1, compact: false } : { cols: 1, rows: 2, compact: false };
  }
  if (count <= 4) {
    return { cols: 2, rows: 2, compact: false };
  }
  if (count <= 6) {
    return isLandscape ? { cols: 3, rows: 2, compact: false } : { cols: 2, rows: 3, compact: true };
  }
  if (count <= 8) {
    if (isWideDesktop || isLandscape) {
      return { cols: 4, rows: 2, compact: true };
    }
    return { cols: 2, rows: 4, compact: true };
  }
  if (count <= 9) {
    return { cols: 3, rows: 3, compact: true };
  }
  return isLandscape ? { cols: 4, rows: 3, compact: true } : { cols: 3, rows: 4, compact: true };
}

/**
 * Perfect Negotiation deterministic tie-breaker.
 * Between any pair of peers (A, B), exactly one peer is polite (yields on offer collision)
 * and exactly one peer is the initial impolite offerer when both discover each other simultaneously.
 */
export function isPolitePeer(selfId: string, remotePeerId: string): boolean {
  return selfId.localeCompare(remotePeerId) < 0;
}

export function shouldInitiateOffer(selfId: string, remotePeerId: string): boolean {
  return selfId.localeCompare(remotePeerId) > 0;
}

export interface SortableTile {
  peerId: string;
  isSelf: boolean;
  screenSharing: boolean;
  joinedAt: number;
}

/**
 * Deterministic ordering for separated grid tiles so tiles never jitter randomly:
 * 1. Screen sharers first
 * 2. Remote participants by join timestamp (oldest first)
 * 3. Self tile placed cleanly at the end (or first if alone)
 */
export function sortGroupCallTiles<T extends SortableTile>(tiles: T[]): T[] {
  return [...tiles].sort((a, b) => {
    if (a.screenSharing !== b.screenSharing) return a.screenSharing ? -1 : 1;
    if (a.isSelf !== b.isSelf) return a.isSelf ? 1 : -1;
    if (a.joinedAt !== b.joinedAt) return a.joinedAt - b.joinedAt;
    return a.peerId.localeCompare(b.peerId);
  });
}

/**
 * Formats call elapsed seconds as MM:SS or H:MM:SS.
 */
export function formatCallDuration(elapsedSec: number): string {
  const safe = Math.max(0, Math.floor(elapsedSec));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
