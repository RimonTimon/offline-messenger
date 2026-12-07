import crypto from 'crypto';
import fs from 'fs';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import {
  checkSocketRateLimit,
  emitToAuthorized,
  isSocketAuthorized,
  isVerifiedHostSocket,
  sanitizeText,
  type ServerStateContext,
} from '../state.ts';

const ALLOWED_RATES = new Set([0.75, 1, 1.25, 1.5, 2]);
const ALLOWED_REACTIONS = new Set(['❤️', '😍', '😂', '🔥', '👏', '😮', '😭', '😢', '😡', '🍿']);

function cleanupWatchPartyTempFile(ctx: ServerStateContext): void {
  const existing = ctx.watchPartyMediaFile;
  ctx.watchPartyMediaFile = null;
  if (existing?.filePath) {
    fs.unlink(existing.filePath, () => {
      // Ignore cleanup errors
    });
  }
}

function normalizePlaybackRate(raw: unknown): number {
  const n = Number(raw);
  if (ALLOWED_RATES.has(n)) return n;
  return 1;
}

/**
 * Synchronized Local Cinema (Watch Party) Socket Module:
 * - Server-authoritative playback state (video meta, playing, startAtServerMs, offsetSec, rate)
 * - Millisecond-synced Play / Pause / Seek / Speed across all local Wi-Fi devices
 * - Live viewer presence (readyPeerIds) & rate-limited floating cinema reactions
 */
export function registerWatchPartyModule(
  io: SocketIOServer,
  socket: Socket,
  ctx: ServerStateContext
): void {
  socket.on('watch:sync_request', () => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    socket.emit('watch:state', { state: ctx.watchPartyState });
  });

  socket.on(
    'watch:video_set',
    (
      payload?: {
        videoId?: string;
        title?: string;
        mimeType?: string;
        sizeBytes?: number;
        durationSec?: number;
        streamPath?: string;
      },
      ack?: (res: { ok: boolean; error?: string }) => void
    ) => {
      if (!isVerifiedHostSocket(ctx, socket.id)) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'Only the active Host can start a Watch Party video.' });
        }
        return;
      }

      const rawVideoId = sanitizeText(payload?.videoId, 64).replace(/[^a-zA-Z0-9_-]/g, '');
      const videoId = rawVideoId || `wp-${crypto.randomUUID().slice(0, 10)}`;
      const title = sanitizeText(payload?.title, 160) || 'Local Video';
      const mimeType = sanitizeText(payload?.mimeType, 80) || 'video/mp4';
      const sizeBytes = Math.max(0, Number(payload?.sizeBytes) || 0);
      const durationSec = Math.max(0, Number(payload?.durationSec) || 0);
      const streamPath = `/api/watch-party/stream/${encodeURIComponent(videoId)}`;

      const hostId = ctx.deviceIdBySocketId.get(socket.id) ?? ctx.hostDeviceId;
      ctx.watchPartyState = {
        video: {
          videoId,
          title,
          mimeType,
          sizeBytes,
          durationSec,
          streamPath,
        },
        playing: false,
        startAtServerMs: 0,
        offsetSec: 0,
        playbackRate: 1,
        updatedAtServerMs: Date.now(),
        hostDeviceId: hostId,
        readyPeerIds: hostId ? [hostId] : [],
      };

      emitToAuthorized(io, ctx, 'watch:state', { state: ctx.watchPartyState });
      if (typeof ack === 'function') ack({ ok: true });
    }
  );

  socket.on(
    'watch:play',
    (payload?: { offsetSec?: number; playbackRate?: number; leadMs?: number }) => {
      if (!isVerifiedHostSocket(ctx, socket.id)) return;
      if (!ctx.watchPartyState.video) return;

      const now = Date.now();
      const offsetSec = Math.max(0, Number(payload?.offsetSec) || 0);
      const playbackRate =
        payload?.playbackRate !== undefined
          ? normalizePlaybackRate(payload.playbackRate)
          : ctx.watchPartyState.playbackRate;
      const leadMs = Math.max(120, Math.min(1800, Number(payload?.leadMs) || 350));

      ctx.watchPartyState = {
        ...ctx.watchPartyState,
        playing: true,
        offsetSec,
        playbackRate,
        startAtServerMs: now + leadMs,
        updatedAtServerMs: now,
      };

      emitToAuthorized(io, ctx, 'watch:state', { state: ctx.watchPartyState });
    }
  );

  socket.on('watch:pause', (payload?: { offsetSec?: number }) => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    if (!ctx.watchPartyState.video) return;

    const now = Date.now();
    const offsetSec = Math.max(0, Number(payload?.offsetSec) || 0);
    ctx.watchPartyState = {
      ...ctx.watchPartyState,
      playing: false,
      offsetSec,
      startAtServerMs: 0,
      updatedAtServerMs: now,
    };

    emitToAuthorized(io, ctx, 'watch:state', { state: ctx.watchPartyState });
  });

  socket.on('watch:seek', (payload?: { offsetSec?: number }) => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    if (!ctx.watchPartyState.video) return;

    const now = Date.now();
    const offsetSec = Math.max(0, Number(payload?.offsetSec) || 0);
    ctx.watchPartyState = {
      ...ctx.watchPartyState,
      offsetSec,
      startAtServerMs: ctx.watchPartyState.playing ? now + 260 : 0,
      updatedAtServerMs: now,
    };

    emitToAuthorized(io, ctx, 'watch:state', { state: ctx.watchPartyState });
  });

  socket.on('watch:rate', (payload?: { playbackRate?: number; offsetSec?: number }) => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    if (!ctx.watchPartyState.video) return;

    const now = Date.now();
    const playbackRate = normalizePlaybackRate(payload?.playbackRate);
    const offsetSec =
      typeof payload?.offsetSec === 'number' && Number.isFinite(payload.offsetSec)
        ? Math.max(0, payload.offsetSec)
        : ctx.watchPartyState.offsetSec;

    ctx.watchPartyState = {
      ...ctx.watchPartyState,
      playbackRate,
      offsetSec,
      startAtServerMs: ctx.watchPartyState.playing ? now + 220 : 0,
      updatedAtServerMs: now,
    };

    emitToAuthorized(io, ctx, 'watch:state', { state: ctx.watchPartyState });
  });

  socket.on('watch:peer_ready', (payload?: { videoId?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const video = ctx.watchPartyState.video;
    const peerId = ctx.deviceIdBySocketId.get(socket.id);
    if (!video || !peerId) return;
    if (payload?.videoId && payload.videoId !== video.videoId) return;

    if (!ctx.watchPartyState.readyPeerIds.includes(peerId)) {
      ctx.watchPartyState.readyPeerIds = [...ctx.watchPartyState.readyPeerIds, peerId];
      emitToAuthorized(io, ctx, 'watch:state', { state: ctx.watchPartyState });
    }
  });

  socket.on('watch:peer_leave', () => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const peerId = ctx.deviceIdBySocketId.get(socket.id);
    if (!peerId) return;
    if (ctx.watchPartyState.readyPeerIds.includes(peerId)) {
      ctx.watchPartyState.readyPeerIds = ctx.watchPartyState.readyPeerIds.filter(
        (id) => id !== peerId
      );
      emitToAuthorized(io, ctx, 'watch:state', { state: ctx.watchPartyState });
    }
  });

  socket.on('watch:reaction', (payload?: { emoji?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    if (!ctx.watchPartyState.video) return;
    if (!checkSocketRateLimit(ctx, socket.id, 'watch:reaction', 6, 4000)) return;

    const emoji = sanitizeText(payload?.emoji, 12);
    if (!ALLOWED_REACTIONS.has(emoji)) return;
    const peerId = ctx.deviceIdBySocketId.get(socket.id);
    if (!peerId) return;
    const peer = ctx.peersByDeviceId.get(peerId);

    emitToAuthorized(io, ctx, 'watch:reaction', {
      id: `wr-${crypto.randomUUID().slice(0, 8)}`,
      emoji,
      senderId: peerId,
      senderName: peer?.shortName || peer?.name || 'Guest',
      createdAt: Date.now(),
    });
  });

  socket.on('watch:invite', (payload?: { targetPeerIds?: string[] }) => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    const hostPeerId = ctx.deviceIdBySocketId.get(socket.id);
    const hostPeer = hostPeerId ? ctx.peersByDeviceId.get(hostPeerId) : null;
    const hostName = hostPeer?.shortName || hostPeer?.name || 'Host';
    const videoTitle = ctx.watchPartyState.video?.title || '';

    const rawTargets = Array.isArray(payload?.targetPeerIds) ? payload.targetPeerIds : [];
    const targetSet = new Set(
      rawTargets
        .map((id) => sanitizeText(id, 64))
        .filter((id) => Boolean(id) && id !== hostPeerId)
    );

    const invitePayload = {
      hostDeviceId: hostPeerId ?? ctx.hostDeviceId,
      hostName,
      videoTitle,
      invitedAt: Date.now(),
    };

    for (const [sid, peerId] of ctx.deviceIdBySocketId.entries()) {
      if (sid === socket.id || !isSocketAuthorized(ctx, sid)) continue;
      if (targetSet.size > 0 && !targetSet.has(peerId)) continue;
      io.to(sid).emit('watch:invited', invitePayload);
    }
  });

  socket.on('watch:clear', () => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    cleanupWatchPartyTempFile(ctx);
    ctx.watchPartyState = {
      video: null,
      playing: false,
      startAtServerMs: 0,
      offsetSec: 0,
      playbackRate: 1,
      updatedAtServerMs: Date.now(),
      hostDeviceId: ctx.hostDeviceId,
      readyPeerIds: [],
    };
    emitToAuthorized(io, ctx, 'watch:state', { state: ctx.watchPartyState });
  });

  socket.on('disconnect', () => {
    const peerId = ctx.deviceIdBySocketId.get(socket.id);
    if (!peerId) return;
    if (ctx.watchPartyState.readyPeerIds.includes(peerId)) {
      ctx.watchPartyState.readyPeerIds = ctx.watchPartyState.readyPeerIds.filter(
        (id) => id !== peerId
      );
      emitToAuthorized(io, ctx, 'watch:state', { state: ctx.watchPartyState });
    }
  });
}
