import crypto from 'crypto';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import {
  checkSocketRateLimit,
  emitToAuthorized,
  formatNowClock,
  isSocketAuthorized,
  isVerifiedHostSocket,
  MESSAGE_TTL_MS,
  sanitizeText,
  type ServerClipboardItem,
  type ServerLightShowConfig,
  type ServerMultiCamCaptureItem,
  type ServerStateContext,
} from '../state.ts';

const MAX_CLIPBOARD_ITEMS = 50;
const MAX_MULTICAM_CAPTURES = 24;
const MAX_MUSIC_CHUNKS = 1024; // Up to 64MB at 64KB chunks

const ALLOWED_LIGHT_MODES = new Set([
  'red',
  'blue',
  'green',
  'rgb',
  'rainbow',
  'flash',
  'music',
  'custom',
]);

const ALLOWED_CUSTOM_PATTERNS = new Set(['smooth', 'pulse', 'strobe', 'wave']);

function pruneClipboard(ctx: ServerStateContext): void {
  const cutoff = Date.now() - MESSAGE_TTL_MS;
  ctx.clipboardItems = ctx.clipboardItems
    .filter((item) => item.createdAt > cutoff)
    .slice(0, MAX_CLIPBOARD_ITEMS);
}

/**
 * Unified server-authoritative socket module for:
 * 1) Clock Sync (sync:time_ping -> sync:time_pong)
 * 2) Universal Clipboard (clipboard:*)
 * 3) Multi-Phone Camera Capture (multicam:*)
 * 4) Multi-Phone Display & Back Light Show (lightshow:*)
 * 5) Multi-Phone Synchronized Audio Music Playback (music:*)
 */
export function registerFeatureModule(
  io: SocketIOServer,
  socket: Socket,
  ctx: ServerStateContext
): void {
  // -------------------------------------------------------------------------
  // 1. NTP-Style Clock Sync (allowed immediately for zero-latency alignment)
  // -------------------------------------------------------------------------
  socket.on('sync:time_ping', (payload?: { clientSentAt?: number }) => {
    socket.emit('sync:time_pong', {
      clientSentAt: typeof payload?.clientSentAt === 'number' ? payload.clientSentAt : Date.now(),
      serverNow: Date.now(),
    });
  });

  // -------------------------------------------------------------------------
  // 2. Universal Clipboard
  // -------------------------------------------------------------------------
  socket.on('clipboard:sync_request', () => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    pruneClipboard(ctx);
    socket.emit('clipboard:state', { items: ctx.clipboardItems });
  });

  socket.on('clipboard:add', (payload?: { id?: string; text?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    if (!checkSocketRateLimit(ctx, socket.id, 'clipboard:add', 15, 10000)) return;
    const text = typeof payload?.text === 'string' ? payload.text.trim().slice(0, 10000) : '';
    if (!text) return;

    const senderId = ctx.deviceIdBySocketId.get(socket.id) ?? 'unknown';
    const peer = ctx.peersByDeviceId.get(senderId);
    const id = sanitizeText(payload?.id, 80) || `clip-${crypto.randomUUID().slice(0, 12)}`;

    // Idempotent guard
    if (ctx.clipboardItems.some((item) => item.id === id)) return;

    const item: ServerClipboardItem = {
      id,
      text,
      senderId,
      senderName: peer?.name || 'Peer',
      timestamp: formatNowClock(),
      createdAt: Date.now(),
    };

    pruneClipboard(ctx);
    ctx.clipboardItems.unshift(item);
    if (ctx.clipboardItems.length > MAX_CLIPBOARD_ITEMS) {
      ctx.clipboardItems = ctx.clipboardItems.slice(0, MAX_CLIPBOARD_ITEMS);
    }

    emitToAuthorized(io, ctx, 'clipboard:added', { item });
  });

  socket.on('clipboard:delete', (payload?: { id?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const id = sanitizeText(payload?.id, 80);
    if (!id) return;
    const actorId = ctx.deviceIdBySocketId.get(socket.id);
    const isHostActor = isVerifiedHostSocket(ctx, socket.id);
    const target = ctx.clipboardItems.find((item) => item.id === id);
    if (!target) return;
    if (!isHostActor && (!actorId || target.senderId !== actorId)) return;

    ctx.clipboardItems = ctx.clipboardItems.filter((item) => item.id !== id);
    emitToAuthorized(io, ctx, 'clipboard:deleted', { id });
  });

  socket.on('clipboard:clear', () => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    ctx.clipboardItems = [];
    emitToAuthorized(io, ctx, 'clipboard:cleared', {});
  });

  // -------------------------------------------------------------------------
  // 3. Multi-Phone Camera Capture (Simultaneous Multi-Angle Photo & Video)
  // -------------------------------------------------------------------------
  const broadcastMultiCamParticipants = () => {
    emitToAuthorized(io, ctx, 'multicam:participants', {
      participants: Array.from(ctx.multiCamParticipants.values()),
    });
  };

  socket.on('multicam:sync_request', () => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    socket.emit('multicam:state', {
      participants: Array.from(ctx.multiCamParticipants.values()),
      captures: ctx.multiCamCaptures,
      torchOn: ctx.multiCamTorchOn,
    });
  });

  socket.on('multicam:join', (payload?: { facing?: string; recording?: boolean }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const peerId = ctx.deviceIdBySocketId.get(socket.id);
    if (!peerId) return;
    const peer = ctx.peersByDeviceId.get(peerId);
    const facing = payload?.facing === 'user' ? 'user' : 'environment';

    ctx.multiCamParticipants.set(peerId, {
      peerId,
      peerName: peer?.name || 'Camera',
      facing,
      ready: true,
      recording: Boolean(payload?.recording),
    });
    broadcastMultiCamParticipants();
  });

  socket.on('multicam:leave', () => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const peerId = ctx.deviceIdBySocketId.get(socket.id);
    if (!peerId) return;
    if (ctx.multiCamParticipants.delete(peerId)) {
      broadcastMultiCamParticipants();
    }
  });

  socket.on('multicam:arm_all', () => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    const hostId = ctx.deviceIdBySocketId.get(socket.id) ?? ctx.hostDeviceId ?? '';
    const hostPeer = ctx.peersByDeviceId.get(hostId);
    emitToAuthorized(
      io,
      ctx,
      'multicam:invite',
      {
        hostPeerId: hostId,
        hostName: hostPeer?.name || 'Host',
      },
      socket.id
    );
  });

  socket.on('multicam:trigger_photo', (payload?: { captureId?: string; leadMs?: number }) => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    const captureId =
      sanitizeText(payload?.captureId, 80) || `cap-${crypto.randomUUID().slice(0, 10)}`;
    const leadMs = Math.max(250, Math.min(3000, Number(payload?.leadMs) || 700));
    const executeAtServerMs = Date.now() + leadMs;

    emitToAuthorized(io, ctx, 'multicam:trigger_photo', {
      captureId,
      executeAtServerMs,
      hostDeviceId: ctx.hostDeviceId,
    });
  });

  socket.on('multicam:start_video', (payload?: { captureId?: string; leadMs?: number }) => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    const captureId =
      sanitizeText(payload?.captureId, 80) || `vid-${crypto.randomUUID().slice(0, 10)}`;
    const leadMs = Math.max(250, Math.min(3000, Number(payload?.leadMs) || 700));
    const executeAtServerMs = Date.now() + leadMs;

    for (const p of ctx.multiCamParticipants.values()) {
      p.recording = true;
    }
    broadcastMultiCamParticipants();

    emitToAuthorized(io, ctx, 'multicam:start_video', {
      captureId,
      executeAtServerMs,
      hostDeviceId: ctx.hostDeviceId,
    });
  });

  socket.on('multicam:stop_video', (payload?: { captureId?: string }) => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    const captureId = sanitizeText(payload?.captureId, 80);
    const stopAtServerMs = Date.now() + 250;

    for (const p of ctx.multiCamParticipants.values()) {
      p.recording = false;
    }
    broadcastMultiCamParticipants();

    emitToAuthorized(io, ctx, 'multicam:stop_video', {
      captureId,
      stopAtServerMs,
      hostDeviceId: ctx.hostDeviceId,
    });
  });

  socket.on(
    'multicam:media_ready',
    (payload?: {
      id?: string;
      captureId?: string;
      kind?: string;
      mimeType?: string;
      dataUrl?: string;
      durationSec?: number;
    }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      if (!checkSocketRateLimit(ctx, socket.id, 'multicam:media_ready', 12, 15000)) return;
      const dataUrl = typeof payload?.dataUrl === 'string' ? payload.dataUrl : '';
      if (!dataUrl || dataUrl.length > 15 * 1024 * 1024) return;
      if (!dataUrl.startsWith('data:image/') && !dataUrl.startsWith('data:video/')) return;

      const peerId = ctx.deviceIdBySocketId.get(socket.id) ?? 'unknown';
      const peer = ctx.peersByDeviceId.get(peerId);
      const id = sanitizeText(payload?.id, 80) || `mc-${crypto.randomUUID().slice(0, 12)}`;
      if (ctx.multiCamCaptures.some((c) => c.id === id)) return;

      const item: ServerMultiCamCaptureItem = {
        id,
        captureId: sanitizeText(payload?.captureId, 80) || id,
        kind: payload?.kind === 'video' ? 'video' : 'photo',
        peerId,
        peerName: peer?.name || 'Camera',
        mimeType: sanitizeText(payload?.mimeType, 80) || 'image/jpeg',
        dataUrl,
        durationSec:
          typeof payload?.durationSec === 'number' && Number.isFinite(payload.durationSec)
            ? Math.max(0, Math.round(payload.durationSec * 10) / 10)
            : undefined,
        createdAt: Date.now(),
      };

      ctx.multiCamCaptures.unshift(item);
      if (ctx.multiCamCaptures.length > MAX_MULTICAM_CAPTURES) {
        ctx.multiCamCaptures = ctx.multiCamCaptures.slice(0, MAX_MULTICAM_CAPTURES);
      }

      emitToAuthorized(io, ctx, 'multicam:media_added', { item });
    }
  );

  socket.on('multicam:torch', (payload?: { enabled?: boolean }) => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    ctx.multiCamTorchOn = Boolean(payload?.enabled);
    emitToAuthorized(io, ctx, 'multicam:torch', {
      enabled: ctx.multiCamTorchOn,
    });
  });

  socket.on('multicam:delete_capture', (payload?: { id?: string }) => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    const id = sanitizeText(payload?.id, 80);
    if (!id) return;
    const before = ctx.multiCamCaptures.length;
    ctx.multiCamCaptures = ctx.multiCamCaptures.filter((c) => c.id !== id);
    if (ctx.multiCamCaptures.length !== before) {
      emitToAuthorized(io, ctx, 'multicam:capture_deleted', { id });
    }
  });

  socket.on('multicam:clear_captures', () => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    ctx.multiCamCaptures = [];
    emitToAuthorized(io, ctx, 'multicam:captures_cleared', {});
  });

  // -------------------------------------------------------------------------
  // 4. Multi-Phone Display & Back Light Show
  // -------------------------------------------------------------------------
  socket.on('lightshow:sync_request', () => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    socket.emit('lightshow:state', { config: ctx.lightShowConfig });
  });

  socket.on('lightshow:update', (payload?: Partial<ServerLightShowConfig>) => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    const prev = ctx.lightShowConfig;
    const nextActive = typeof payload?.active === 'boolean' ? payload.active : prev.active;
    const nextMode =
      typeof payload?.mode === 'string' && ALLOWED_LIGHT_MODES.has(payload.mode)
        ? (payload.mode as ServerLightShowConfig['mode'])
        : prev.mode;
    const nextSpeed =
      typeof payload?.speed === 'number' && Number.isFinite(payload.speed)
        ? Math.max(1, Math.min(10, Math.round(payload.speed)))
        : prev.speed;
    const nextTorch =
      typeof payload?.torchEnabled === 'boolean' ? payload.torchEnabled : prev.torchEnabled;
    const nextWave =
      typeof payload?.waveSync === 'boolean' ? payload.waveSync : prev.waveSync;
    const nextPattern =
      typeof payload?.customPattern === 'string' &&
      ALLOWED_CUSTOM_PATTERNS.has(payload.customPattern)
        ? (payload.customPattern as ServerLightShowConfig['customPattern'])
        : prev.customPattern;

    let nextColors = prev.customColors;
    if (Array.isArray(payload?.customColors)) {
      const cleaned = payload.customColors
        .filter((c): c is string => typeof c === 'string' && /^#[0-9a-fA-F]{3,6}$/.test(c.trim()))
        .map((c) => c.trim())
        .slice(0, 6);
      if (cleaned.length >= 2) {
        nextColors = cleaned;
      }
    }

    const becameActive = nextActive && !prev.active;
    const modeChanged = nextMode !== prev.mode;

    ctx.lightShowConfig = {
      active: nextActive,
      mode: nextMode,
      speed: nextSpeed,
      torchEnabled: nextTorch,
      waveSync: nextWave,
      customColors: nextColors,
      customPattern: nextPattern,
      startedAtServerMs:
        becameActive || modeChanged || !prev.startedAtServerMs
          ? Date.now()
          : prev.startedAtServerMs,
      hostDeviceId: ctx.hostDeviceId,
    };

    emitToAuthorized(io, ctx, 'lightshow:state', { config: ctx.lightShowConfig });
  });

  socket.on('lightshow:beat', (payload?: { energy?: number }) => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    if (!ctx.lightShowConfig.active || ctx.lightShowConfig.mode !== 'music') return;
    const energy =
      typeof payload?.energy === 'number' && Number.isFinite(payload.energy)
        ? Math.max(0, Math.min(1, payload.energy))
        : 0;
    emitToAuthorized(
      io,
      ctx,
      'lightshow:beat',
      {
        energy,
        serverNow: Date.now(),
      },
      socket.id
    );
  });

  // -------------------------------------------------------------------------
  // 5. Multi-Phone Synchronized Audio Music Playback
  // -------------------------------------------------------------------------
  socket.on('music:sync_request', () => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    socket.emit('music:state', { state: ctx.syncMusicState });
  });

  socket.on(
    'music:track_init',
    (
      payload?: {
        trackId?: string;
        title?: string;
        mimeType?: string;
        sizeBytes?: number;
        durationSec?: number;
        totalChunks?: number;
        isBuiltInBeat?: boolean;
        bpm?: number;
      },
      ack?: (res: { ok: boolean; error?: string }) => void
    ) => {
      if (!isVerifiedHostSocket(ctx, socket.id)) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'Only the active Host can upload music.' });
        }
        return;
      }
      const trackId =
        sanitizeText(payload?.trackId, 80) || `trk-${crypto.randomUUID().slice(0, 10)}`;
      const title = sanitizeText(payload?.title, 120) || 'Track';
      const rawTotal = Number(payload?.totalChunks) || 0;
      if (rawTotal > MAX_MUSIC_CHUNKS) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'Audio file exceeds maximum size limit (64 MB).' });
        }
        return;
      }
      const totalChunks = Math.max(0, Math.min(MAX_MUSIC_CHUNKS, Math.floor(rawTotal)));

      ctx.syncMusicChunks.clear();
      const hostId = ctx.deviceIdBySocketId.get(socket.id) ?? ctx.hostDeviceId;
      ctx.syncMusicState = {
        track: {
          trackId,
          title,
          mimeType: sanitizeText(payload?.mimeType, 80) || 'audio/mpeg',
          sizeBytes: Math.max(0, Number(payload?.sizeBytes) || 0),
          durationSec: Math.max(0, Number(payload?.durationSec) || 0),
          totalChunks,
          isBuiltInBeat: Boolean(payload?.isBuiltInBeat),
          bpm: typeof payload?.bpm === 'number' ? payload.bpm : undefined,
        },
        playing: false,
        startAtServerMs: 0,
        offsetSec: 0,
        updatedAtServerMs: Date.now(),
        hostDeviceId: hostId,
        readyPeerIds: hostId ? [hostId] : [],
        masterVolume: ctx.syncMusicState.masterVolume ?? 0.9,
      };

      emitToAuthorized(io, ctx, 'music:state', { state: ctx.syncMusicState });
      if (typeof ack === 'function') ack({ ok: true });
    }
  );

  socket.on(
    'music:track_chunk',
    (
      payload?: { trackId?: string; index?: number; dataBase64?: string },
      ack?: (res: { ok: boolean; error?: string }) => void
    ) => {
      if (!isVerifiedHostSocket(ctx, socket.id)) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Not authorized as Host.' });
        return;
      }
      const track = ctx.syncMusicState.track;
      if (!track || payload?.trackId !== track.trackId) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Track changed or not initialized.' });
        return;
      }
      const index = Number(payload?.index);
      const dataBase64 = typeof payload?.dataBase64 === 'string' ? payload.dataBase64 : '';
      if (!Number.isInteger(index) || index < 0 || index >= MAX_MUSIC_CHUNKS || !dataBase64) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Invalid chunk payload.' });
        return;
      }

      ctx.syncMusicChunks.set(index, dataBase64);
      emitToAuthorized(
        io,
        ctx,
        'music:track_chunk',
        {
          trackId: track.trackId,
          index,
          dataBase64,
        },
        socket.id
      );
      if (typeof ack === 'function') ack({ ok: true });
    }
  );

  socket.on(
    'music:request_chunks',
    (payload?: { trackId?: string; missingIndices?: number[] }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const track = ctx.syncMusicState.track;
      if (!track || (payload?.trackId && payload.trackId !== track.trackId)) return;

      let indices: number[];
      if (Array.isArray(payload?.missingIndices) && payload.missingIndices.length > 0) {
        indices = Array.from(
          new Set(
            payload.missingIndices
              .map((n) => Number(n))
              .filter((n) => Number.isInteger(n) && n >= 0 && n < MAX_MUSIC_CHUNKS)
          )
        ).sort((a, b) => a - b);
      } else {
        indices = Array.from(ctx.syncMusicChunks.keys()).sort((a, b) => a - b);
      }

      const trackId = track.trackId;
      const BATCH_SIZE = 12;
      let cursor = 0;

      const sendNextBatch = () => {
        if (!socket.connected) return;
        if (ctx.syncMusicState.track?.trackId !== trackId) return;
        const end = Math.min(cursor + BATCH_SIZE, indices.length);
        for (; cursor < end; cursor += 1) {
          const index = indices[cursor];
          const dataBase64 = ctx.syncMusicChunks.get(index);
          if (dataBase64) {
            socket.emit('music:track_chunk', {
              trackId,
              index,
              dataBase64,
            });
          }
        }
        if (cursor < indices.length) {
          setTimeout(sendNextBatch, 10);
        }
      };

      sendNextBatch();
    }
  );

  socket.on('music:peer_ready', (payload?: { trackId?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const track = ctx.syncMusicState.track;
    const peerId = ctx.deviceIdBySocketId.get(socket.id);
    if (!track || !peerId || payload?.trackId !== track.trackId) return;

    if (!ctx.syncMusicState.readyPeerIds.includes(peerId)) {
      ctx.syncMusicState.readyPeerIds = [...ctx.syncMusicState.readyPeerIds, peerId];
      emitToAuthorized(io, ctx, 'music:state', { state: ctx.syncMusicState });
    }
  });

  socket.on('music:peer_leave', () => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const peerId = ctx.deviceIdBySocketId.get(socket.id);
    if (!peerId) return;
    if (ctx.syncMusicState.readyPeerIds.includes(peerId)) {
      ctx.syncMusicState.readyPeerIds = ctx.syncMusicState.readyPeerIds.filter((id) => id !== peerId);
      emitToAuthorized(io, ctx, 'music:state', { state: ctx.syncMusicState });
    }
  });

  socket.on('music:play', (payload?: { trackId?: string; offsetSec?: number; leadMs?: number }) => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    const track = ctx.syncMusicState.track;
    if (!track) return;
    const offsetSec = Math.max(0, Number(payload?.offsetSec) || 0);
    const leadMs = Math.max(150, Math.min(2000, Number(payload?.leadMs) || 450));
    const now = Date.now();

    ctx.syncMusicState = {
      ...ctx.syncMusicState,
      playing: true,
      offsetSec,
      startAtServerMs: now + leadMs,
      updatedAtServerMs: now,
    };

    emitToAuthorized(io, ctx, 'music:state', { state: ctx.syncMusicState });
  });

  socket.on('music:pause', (payload?: { offsetSec?: number }) => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    if (!ctx.syncMusicState.track) return;
    const now = Date.now();
    const offsetSec = Math.max(0, Number(payload?.offsetSec) || 0);

    ctx.syncMusicState = {
      ...ctx.syncMusicState,
      playing: false,
      offsetSec,
      startAtServerMs: 0,
      updatedAtServerMs: now,
    };

    emitToAuthorized(io, ctx, 'music:state', { state: ctx.syncMusicState });
  });

  socket.on('music:seek', (payload?: { offsetSec?: number }) => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    if (!ctx.syncMusicState.track) return;
    const now = Date.now();
    const offsetSec = Math.max(0, Number(payload?.offsetSec) || 0);

    ctx.syncMusicState = {
      ...ctx.syncMusicState,
      offsetSec,
      startAtServerMs: ctx.syncMusicState.playing ? now + 260 : 0,
      updatedAtServerMs: now,
    };

    emitToAuthorized(io, ctx, 'music:state', { state: ctx.syncMusicState });
  });

  socket.on('music:volume', (payload?: { volume?: number }) => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    const raw = Number(payload?.volume);
    if (!Number.isFinite(raw)) return;
    const volume = Math.max(0, Math.min(1, Math.round(raw * 100) / 100));
    const now = Date.now();
    ctx.syncMusicState = {
      ...ctx.syncMusicState,
      masterVolume: volume,
      updatedAtServerMs: now,
    };
    emitToAuthorized(io, ctx, 'music:volume', {
      volume,
      updatedAtServerMs: now,
    });
  });

  socket.on('music:clear', () => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    ctx.syncMusicChunks.clear();
    ctx.syncMusicState = {
      track: null,
      playing: false,
      startAtServerMs: 0,
      offsetSec: 0,
      updatedAtServerMs: Date.now(),
      hostDeviceId: ctx.hostDeviceId,
      readyPeerIds: [],
      masterVolume: ctx.syncMusicState.masterVolume ?? 0.9,
    };
    emitToAuthorized(io, ctx, 'music:state', { state: ctx.syncMusicState });
  });

  // -------------------------------------------------------------------------
  // Disconnect cleanup
  // -------------------------------------------------------------------------
  socket.on('disconnect', () => {
    const peerId = ctx.deviceIdBySocketId.get(socket.id);
    if (!peerId) return;

    if (ctx.multiCamParticipants.delete(peerId)) {
      broadcastMultiCamParticipants();
    }

    if (ctx.syncMusicState.readyPeerIds.includes(peerId)) {
      ctx.syncMusicState.readyPeerIds = ctx.syncMusicState.readyPeerIds.filter((id) => id !== peerId);
      emitToAuthorized(io, ctx, 'music:state', { state: ctx.syncMusicState });
    }
  });
}
