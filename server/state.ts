import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Server as SocketIOServer } from 'socket.io';

export interface ServerPeer {
  id: string;
  socketId: string;
  name: string;
  shortName: string;
  initials: string;
  accentColor: string;
  avatarUrl?: string;
  deviceType: 'mobile' | 'laptop';
  deviceModel: string;
  ipAddress: string;
  signalStrength: 1 | 2 | 3 | 4;
  latencyMs: number;
  online: boolean;
  lastSeen: string;
}

export interface ServerFileTransferMeta {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  sizeMB: number;
  totalChunks: number;
  chunkSize: number;
  receivedChunks: number;
  transferredMB: number;
  speedMBps: number;
  status: 'transferring' | 'paused' | 'completed';
  category: 'archive' | 'video' | 'map' | 'document' | 'firmware' | 'image';
  senderDeviceId: string;
  targetThreadId: string;
  targetGroupId?: string;
  relayMode?: 'http' | 'chunked';
  downloadUrl?: string;
}

export interface ServerStagedFile {
  transferId: string;
  filePath: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBytes: number;
  senderDeviceId: string;
  targetThreadId?: string;
  targetGroupId?: string;
  completed: boolean;
  createdAt: number;
}

export interface ServerVoiceNote {
  durationSec: number;
  mimeType: string;
  waveform: number[];
  audioBase64: string;
}

export const MESSAGE_TTL_MS = 24 * 60 * 60 * 1000; // Strict 1-day (24h) auto-vanish
export const HOST_GRACE_PERIOD_MS = 30 * 1000; // Original Host remains locked during temporary disconnects (30s grace)

export interface ServerMessageReplyPreview {
  id: string;
  senderId?: string;
  senderName: string;
  text: string;
}

export interface ServerDirectMessage {
  id: string;
  threadId: string; // canonical 'dm:<idA>:<idB>'
  senderId: string;
  senderName: string;
  text?: string;
  imageDataUrl?: string;
  imageName?: string;
  voiceNote?: ServerVoiceNote;
  timestamp: string;
  createdAt: number;
  status: 'sent' | 'delivered' | 'read';
  fileTransfer?: ServerFileTransferMeta;
  reactions?: Record<string, string>;
  replyTo?: ServerMessageReplyPreview;
  forwarded?: boolean;
  pinned?: boolean;
}

export interface ServerGroup {
  id: string;
  name: string;
  description: string;
  accentColor: string;
  avatarUrl?: string;
  createdBy: string;
  createdAt: number;
  pinned?: boolean;
  memberIds?: string[];
}

export interface ServerGroupMessage {
  id: string;
  groupId: string;
  senderId: string;
  senderName: string;
  senderColor: string;
  text?: string;
  imageDataUrl?: string;
  imageName?: string;
  voiceNote?: ServerVoiceNote;
  timestamp: string;
  createdAt: number;
  fileTransfer?: ServerFileTransferMeta;
  reactions?: Record<string, string>;
  replyTo?: ServerMessageReplyPreview;
  forwarded?: boolean;
  pinned?: boolean;
}

export interface CanvasStrokeSegment {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  color: string;
  width: number;
  room: string;
  isEraser?: boolean;
}

export interface ServerClipboardItem {
  id: string;
  text: string;
  senderId: string;
  senderName: string;
  timestamp: string;
  createdAt: number;
}

export interface ServerMultiCamParticipant {
  peerId: string;
  peerName: string;
  facing: 'environment' | 'user';
  ready: boolean;
  recording: boolean;
}

export interface ServerMultiCamCaptureItem {
  id: string;
  captureId: string;
  kind: 'photo' | 'video';
  peerId: string;
  peerName: string;
  mimeType: string;
  dataUrl: string;
  durationSec?: number;
  createdAt: number;
}

export interface ServerLightShowConfig {
  active: boolean;
  mode: 'red' | 'blue' | 'green' | 'rgb' | 'rainbow' | 'flash' | 'music' | 'custom';
  speed: number;
  torchEnabled: boolean;
  waveSync: boolean;
  customColors: string[];
  customPattern: 'smooth' | 'pulse' | 'strobe' | 'wave';
  startedAtServerMs: number;
  hostDeviceId: string | null;
}

export interface ServerSyncMusicTrackMeta {
  trackId: string;
  title: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  totalChunks: number;
  isBuiltInBeat?: boolean;
  bpm?: number;
}

export interface ServerSyncMusicState {
  track: ServerSyncMusicTrackMeta | null;
  playing: boolean;
  startAtServerMs: number;
  offsetSec: number;
  updatedAtServerMs: number;
  hostDeviceId: string | null;
  readyPeerIds: string[];
  masterVolume: number;
}

export interface ServerWatchPartyVideoMeta {
  videoId: string;
  title: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  streamPath: string;
}

export interface ServerWatchPartyState {
  video: ServerWatchPartyVideoMeta | null;
  playing: boolean;
  startAtServerMs: number;
  offsetSec: number;
  playbackRate: number;
  updatedAtServerMs: number;
  hostDeviceId: string | null;
  readyPeerIds: string[];
}

export interface ServerWatchPartyMediaFile {
  videoId: string;
  filePath: string;
  mimeType: string;
  sizeBytes: number;
}

export const ACCENT_PALETTE = [
  '#0084FF',
  '#2481CC',
  '#0D9488',
  '#4F46E5',
  '#D97706',
  '#059669',
  '#7C3AED',
  '#E11D48',
];

export function computeInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'P';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function normalizeClientIp(raw?: string): string {
  if (!raw) return '127.0.0.1';
  const cleaned = raw.replace(/^::ffff:/, '').trim();
  if (cleaned === '::1') return '127.0.0.1';
  return cleaned;
}

export function isLoopbackAddress(raw?: string): boolean {
  if (!raw) return false;
  const normalized = normalizeClientIp(raw);
  return normalized === '127.0.0.1' || normalized === '::1';
}

export function isDmParticipant(threadId: string, deviceId: string): boolean {
  if (!threadId || !deviceId || !threadId.startsWith('dm:')) return false;
  const parts = threadId.split(':');
  return parts.length === 3 && (parts[1] === deviceId || parts[2] === deviceId);
}

export function canAccessTransfer(
  ctx: ServerStateContext,
  transfer: { senderDeviceId: string; targetThreadId?: string; targetGroupId?: string },
  deviceId: string | undefined
): boolean {
  if (!deviceId) return false;
  if (transfer.senderDeviceId === deviceId) return true;
  if (transfer.targetGroupId) {
    const group = ctx.groups.get(transfer.targetGroupId);
    return isGroupMember(ctx, group, deviceId);
  }
  if (transfer.targetThreadId) {
    return isDmParticipant(transfer.targetThreadId, deviceId);
  }
  return false;
}

export function cleanupStagedFile(ctx: ServerStateContext, transferId?: string | null): void {
  if (!transferId) return;
  const staged = ctx.stagedFiles.get(transferId);
  if (staged) {
    ctx.stagedFiles.delete(transferId);
    if (staged.filePath) {
      fs.unlink(staged.filePath, () => {});
    }
  }
  ctx.activeTransfers.delete(transferId);
}

export type ParsedByteRange =
  | { kind: 'none' }
  | { kind: 'invalid' }
  | { kind: 'valid'; start: number; end: number };

/**
 * RFC 9110 single byte-range parser supporting `bytes=start-end`, `bytes=start-`,
 * and suffix ranges `bytes=-suffix` (used by iOS Safari / Chrome for MP4 moov atoms).
 */
export function parseByteRange(
  rangeHeader: string | undefined,
  totalSize: number
): ParsedByteRange {
  if (!rangeHeader || typeof rangeHeader !== 'string') return { kind: 'none' };
  const trimmed = rangeHeader.trim();
  if (!/^bytes=/i.test(trimmed)) return { kind: 'none' };
  if (!Number.isFinite(totalSize) || totalSize <= 0) return { kind: 'invalid' };

  const spec = trimmed.slice(6).split(',')[0]?.trim() ?? '';
  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) return { kind: 'invalid' };

  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  if (!startStr && !endStr) return { kind: 'invalid' };

  if (!startStr) {
    // Suffix byte range: bytes=-N (last N bytes)
    if (!/^\d+$/.test(endStr)) return { kind: 'invalid' };
    const suffixLen = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return { kind: 'invalid' };
    const start = Math.max(0, totalSize - suffixLen);
    return { kind: 'valid', start, end: totalSize - 1 };
  }

  if (!/^\d+$/.test(startStr)) return { kind: 'invalid' };
  const start = Number.parseInt(startStr, 10);
  if (!Number.isFinite(start) || start < 0 || start >= totalSize) return { kind: 'invalid' };

  let end = totalSize - 1;
  if (endStr) {
    if (!/^\d+$/.test(endStr)) return { kind: 'invalid' };
    const parsedEnd = Number.parseInt(endStr, 10);
    if (!Number.isFinite(parsedEnd) || parsedEnd < start) return { kind: 'invalid' };
    end = Math.min(totalSize - 1, parsedEnd);
  }

  return { kind: 'valid', start, end };
}

export function formatNowClock(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function makeDirectThreadId(idA: string, idB: string): string {
  return idA < idB ? `dm:${idA}:${idB}` : `dm:${idB}:${idA}`;
}

export function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

export function sanitizeFilename(name: unknown): string {
  if (typeof name !== 'string') return 'file.bin';
  const base = path.basename(name).replace(/[\r\n\t<>:"|?*]/g, '_').trim();
  return (base || 'file.bin').slice(0, 180);
}

export function latencyToSignalBars(latencyMs: number): 1 | 2 | 3 | 4 {
  if (latencyMs <= 25) return 4;
  if (latencyMs <= 65) return 3;
  if (latencyMs <= 140) return 2;
  return 1;
}

export interface ServerWalkieTalkieFloor {
  speakerId: string;
  speakerName: string;
  speakerColor: string;
  startedAt: number;
  lastActivityAt: number;
}

export interface ServerStateContext {
  primaryIp: string;
  hostUploadToken: string;
  permanentHostDeviceId: string | null;
  hostDeviceId: string | null;
  hostSocketId: string | null;
  hostLockActive: boolean;
  hostLastHeartbeatAt: number;
  hostDisconnectedAt: number | null;
  hostFailoverTimer: ReturnType<typeof setTimeout> | null;
  peerRolesByDeviceId: Map<string, 'host' | 'user'>;
  roomPinEnabled: boolean;
  roomPinSalt: string | null;
  roomPinHash: Buffer | null;
  pinVerifiedSockets: Set<string>;
  pinAttemptsBySocket: Map<string, { count: number; lockedUntil: number }>;
  pinAttemptsByIp: Map<string, { count: number; lockedUntil: number }>;
  rateLimitsBySocket: Map<string, Map<string, number[]>>;
  cctvActiveTargets: Set<string>;
  activeCallPeerByDeviceId: Map<string, string>;
  walkieFloorByGroup: Map<string, ServerWalkieTalkieFloor>;
  peersByDeviceId: Map<string, ServerPeer>;
  deviceIdBySocketId: Map<string, string>;
  directMessagesByThread: Map<string, ServerDirectMessage[]>;
  groups: Map<string, ServerGroup>;
  groupLeftMembersByGroupId: Map<string, Set<string>>;
  groupMessagesByGroupId: Map<string, ServerGroupMessage[]>;
  canvasStrokesByRoom: Map<string, CanvasStrokeSegment[]>;
  activeTransfers: Map<string, ServerFileTransferMeta>;
  stagedFiles: Map<string, ServerStagedFile>;
  clipboardItems: ServerClipboardItem[];
  multiCamParticipants: Map<string, ServerMultiCamParticipant>;
  multiCamCaptures: ServerMultiCamCaptureItem[];
  multiCamTorchOn: boolean;
  lightShowConfig: ServerLightShowConfig;
  syncMusicState: ServerSyncMusicState;
  syncMusicChunks: Map<number, string>;
  watchPartyState: ServerWatchPartyState;
  watchPartyMediaFile: ServerWatchPartyMediaFile | null;
  groupCalls: Map<string, ServerGroupCallRoom>;
}

export interface ServerGroupCallParticipant {
  peerId: string;
  name: string;
  initials: string;
  accentColor: string;
  avatarUrl?: string;
  muted: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  handRaised: boolean;
  joinedAt: number;
}

export interface ServerGroupCallRoom {
  callId: string;
  groupId: string;
  groupName: string;
  startedBy: string;
  startedByName: string;
  startedAt: number;
  participants: Map<string, ServerGroupCallParticipant>;
}

export function setRoomPin(ctx: ServerStateContext, _rawPin: string | null): boolean {
  // Room PIN feature removed: room is always open on the local Wi-Fi network
  ctx.roomPinEnabled = false;
  ctx.roomPinSalt = null;
  ctx.roomPinHash = null;
  ctx.pinAttemptsBySocket.clear();
  ctx.pinAttemptsByIp.clear();
  return true;
}

export function verifyRoomPin(_ctx: ServerStateContext, _candidate: string): boolean {
  return true;
}

export function isVerifiedHostSocket(ctx: ServerStateContext, socketId: string): boolean {
  const deviceId = ctx.deviceIdBySocketId.get(socketId);
  if (!deviceId || !ctx.hostDeviceId || !ctx.hostSocketId) return false;
  return deviceId === ctx.hostDeviceId && socketId === ctx.hostSocketId;
}

export function isValidHostUploadToken(ctx: ServerStateContext, token: unknown): boolean {
  if (typeof token !== 'string' || !token || !ctx.hostUploadToken) return false;
  const a = Buffer.from(token.trim(), 'utf8');
  const b = Buffer.from(ctx.hostUploadToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function isSocketAuthorized(_ctx: ServerStateContext, _socketId: string): boolean {
  return true;
}

/**
 * Emits an event only to authorized sockets (respecting Room PIN lock when enabled).
 */
export function emitToAuthorized(
  io: SocketIOServer,
  ctx: ServerStateContext,
  event: string,
  payload: unknown,
  excludeSocketId?: string
): void {
  if (!ctx.roomPinEnabled) {
    if (excludeSocketId) {
      io.except(excludeSocketId).emit(event, payload);
    } else {
      io.emit(event, payload);
    }
    return;
  }

  for (const [sid, sock] of io.sockets.sockets.entries()) {
    if (excludeSocketId && sid === excludeSocketId) continue;
    if (isSocketAuthorized(ctx, sid)) {
      sock.emit(event, payload);
    }
  }
}

export function isGroupMember(
  ctx: ServerStateContext,
  group: ServerGroup | undefined,
  deviceId: string | undefined
): boolean {
  if (!group || !deviceId) return false;
  const leftSet = ctx.groupLeftMembersByGroupId.get(group.id);
  if (leftSet && leftSet.has(deviceId)) return false;
  if (group.id === 'group-broadcast') return true;
  if (!Array.isArray(group.memberIds) || group.memberIds.length === 0) return true;
  return group.memberIds.includes(deviceId);
}

export function emitToGroupMembers(
  io: SocketIOServer,
  ctx: ServerStateContext,
  group: ServerGroup,
  event: string,
  payload: unknown,
  excludeSocketId?: string
): void {
  for (const [sid, sock] of io.sockets.sockets.entries()) {
    if (excludeSocketId && sid === excludeSocketId) continue;
    if (!sock.connected || !isSocketAuthorized(ctx, sid)) continue;
    const pid = ctx.deviceIdBySocketId.get(sid);
    if (!isGroupMember(ctx, group, pid)) continue;
    sock.emit(event, payload);
  }
}

export function sanitizeSafeImageDataUrl(
  raw: unknown,
  maxBytes: number,
  allowGif = true
): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxBytes) return undefined;
  const pattern = allowGif
    ? /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i
    : /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i;
  if (!pattern.test(trimmed)) return undefined;
  return trimmed;
}

/**
 * Lightweight per-socket sliding-window rate limiter to stop spam floods on shared hotspots.
 */
export function checkSocketRateLimit(
  ctx: ServerStateContext,
  socketId: string,
  bucket: string,
  maxRequests: number,
  windowMs: number
): boolean {
  const now = Date.now();
  let buckets = ctx.rateLimitsBySocket.get(socketId);
  if (!buckets) {
    buckets = new Map();
    ctx.rateLimitsBySocket.set(socketId, buckets);
  }
  const timestamps = buckets.get(bucket) ?? [];
  const cutoff = now - windowMs;
  const fresh = timestamps.filter((t) => t > cutoff);
  if (fresh.length >= maxRequests) {
    buckets.set(bucket, fresh);
    return false;
  }
  fresh.push(now);
  buckets.set(bucket, fresh);
  return true;
}

/**
 * Validates that a QR code target hostname stays strictly on local LAN, hotspot, or loopback.
 */
export function isAllowedLocalQrHost(hostname: string, currentHostIp?: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (currentHostIp && h === currentHostIp.toLowerCase()) return true;
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local')) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function pruneExpiredMessages(ctx: ServerStateContext, now = Date.now()): void {
  const cutoff = now - MESSAGE_TTL_MS;

  for (const [threadId, msgs] of ctx.directMessagesByThread.entries()) {
    const fresh = msgs.filter((m) => (m.createdAt ?? now) > cutoff);
    if (fresh.length === 0) {
      ctx.directMessagesByThread.delete(threadId);
    } else if (fresh.length !== msgs.length) {
      ctx.directMessagesByThread.set(threadId, fresh);
    }
  }

  for (const [groupId, msgs] of ctx.groupMessagesByGroupId.entries()) {
    const fresh = msgs.filter((m) => (m.createdAt ?? now) > cutoff);
    if (fresh.length !== msgs.length) {
      ctx.groupMessagesByGroupId.set(groupId, fresh);
    }
  }

  // Purge non-pinned custom groups older than 24h that have no remaining fresh messages
  for (const [groupId, grp] of ctx.groups.entries()) {
    if (grp.pinned || groupId === 'group-broadcast') continue;
    const msgs = ctx.groupMessagesByGroupId.get(groupId) ?? [];
    if (msgs.length === 0 && grp.createdAt > 0 && grp.createdAt <= cutoff) {
      ctx.groups.delete(groupId);
      ctx.groupMessagesByGroupId.delete(groupId);
      ctx.groupLeftMembersByGroupId.delete(groupId);
    }
  }

  for (const [transferId, staged] of ctx.stagedFiles.entries()) {
    if ((staged.createdAt ?? now) <= cutoff) {
      cleanupStagedFile(ctx, transferId);
    }
  }
}

export function createInitialServerState(primaryIp: string): ServerStateContext {
  const defaultGroup: ServerGroup = {
    id: 'group-broadcast',
    name: 'Hangout',
    description: 'Everyone on this local Wi-Fi network',
    accentColor: '#0D7A72',
    createdBy: 'system',
    createdAt: 0,
    pinned: true,
  };

  const groups = new Map<string, ServerGroup>([[defaultGroup.id, defaultGroup]]);
  const groupMessagesByGroupId = new Map<string, ServerGroupMessage[]>([[defaultGroup.id, []]]);

  return {
    primaryIp,
    hostUploadToken: crypto.randomBytes(24).toString('hex'),
    permanentHostDeviceId: null,
    hostDeviceId: null,
    hostSocketId: null,
    hostLockActive: false,
    hostLastHeartbeatAt: 0,
    hostDisconnectedAt: null,
    hostFailoverTimer: null,
    peerRolesByDeviceId: new Map(),
    roomPinEnabled: false,
    roomPinSalt: null,
    roomPinHash: null,
    pinVerifiedSockets: new Set(),
    pinAttemptsBySocket: new Map(),
    pinAttemptsByIp: new Map(),
    rateLimitsBySocket: new Map(),
    cctvActiveTargets: new Set(),
    activeCallPeerByDeviceId: new Map(),
    walkieFloorByGroup: new Map(),
    peersByDeviceId: new Map(),
    deviceIdBySocketId: new Map(),
    directMessagesByThread: new Map(),
    groups,
    groupLeftMembersByGroupId: new Map(),
    groupMessagesByGroupId,
    canvasStrokesByRoom: new Map(),
    activeTransfers: new Map(),
    stagedFiles: new Map(),
    clipboardItems: [],
    multiCamParticipants: new Map(),
    multiCamCaptures: [],
    multiCamTorchOn: false,
    lightShowConfig: {
      active: false,
      mode: 'rainbow',
      speed: 5,
      torchEnabled: true,
      waveSync: false,
      customColors: ['#FF1744', '#00E5FF', '#FFEA00', '#D500F9'],
      customPattern: 'smooth',
      startedAtServerMs: 0,
      hostDeviceId: null,
    },
    syncMusicState: {
      track: null,
      playing: false,
      startAtServerMs: 0,
      offsetSec: 0,
      updatedAtServerMs: 0,
      hostDeviceId: null,
      readyPeerIds: [],
      masterVolume: 0.9,
    },
    syncMusicChunks: new Map(),
    watchPartyState: {
      video: null,
      playing: false,
      startAtServerMs: 0,
      offsetSec: 0,
      playbackRate: 1,
      updatedAtServerMs: 0,
      hostDeviceId: null,
      readyPeerIds: [],
    },
    watchPartyMediaFile: null,
    groupCalls: new Map(),
  };
}
