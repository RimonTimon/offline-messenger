import type { Server as SocketIOServer, Socket } from 'socket.io';
import { isSocketAuthorized, sanitizeText, ServerStateContext } from '../state.ts';

export function registerWebrtcModule(
  io: SocketIOServer,
  socket: Socket,
  ctx: ServerStateContext
): void {
  socket.on('webrtc:call_invite', (payload: { targetPeerId?: string; mode?: 'audio' | 'video' }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const fromId = ctx.deviceIdBySocketId.get(socket.id);
    const fromPeer = fromId ? ctx.peersByDeviceId.get(fromId) : undefined;
    const targetId = sanitizeText(payload?.targetPeerId, 64);
    if (!fromId || !fromPeer || !targetId) return;

    ctx.activeCallPeerByDeviceId.set(fromId, targetId);
    ctx.activeCallPeerByDeviceId.set(targetId, fromId);

    io.to(`peer:${targetId}`).emit('webrtc:call_invite', {
      fromPeerId: fromPeer.id,
      fromPeerName: fromPeer.name,
      fromPeerInitials: fromPeer.initials,
      fromPeerAvatarUrl: fromPeer.avatarUrl,
      fromPeerIp: fromPeer.ipAddress,
      mode: payload?.mode === 'video' ? 'video' : 'audio',
    });
  });

  socket.on('webrtc:call_accept', (payload: { targetPeerId?: string; mode?: 'audio' | 'video' }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const fromId = ctx.deviceIdBySocketId.get(socket.id);
    const targetId = sanitizeText(payload?.targetPeerId, 64);
    if (!fromId || !targetId) return;
    ctx.activeCallPeerByDeviceId.set(fromId, targetId);
    ctx.activeCallPeerByDeviceId.set(targetId, fromId);
    io.to(`peer:${targetId}`).emit('webrtc:call_accept', {
      fromPeerId: fromId,
      mode: payload?.mode === 'video' ? 'video' : 'audio',
    });
  });

  socket.on('webrtc:call_reject', (payload: { targetPeerId?: string; reason?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const fromId = ctx.deviceIdBySocketId.get(socket.id);
    const targetId = sanitizeText(payload?.targetPeerId, 64);
    if (!fromId || !targetId) return;
    if (ctx.activeCallPeerByDeviceId.get(fromId) === targetId) {
      ctx.activeCallPeerByDeviceId.delete(fromId);
    }
    if (ctx.activeCallPeerByDeviceId.get(targetId) === fromId) {
      ctx.activeCallPeerByDeviceId.delete(targetId);
    }
    io.to(`peer:${targetId}`).emit('webrtc:call_reject', {
      fromPeerId: fromId,
      reason: sanitizeText(payload?.reason, 80) || 'Declined',
    });
  });

  socket.on('webrtc:offer', (payload: { targetPeerId?: string; sdp?: unknown; mode?: 'audio' | 'video' }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const fromId = ctx.deviceIdBySocketId.get(socket.id);
    const targetId = sanitizeText(payload?.targetPeerId, 64);
    if (!fromId || !targetId || !payload?.sdp) return;
    io.to(`peer:${targetId}`).emit('webrtc:offer', {
      fromPeerId: fromId,
      sdp: payload.sdp,
      mode: payload.mode,
    });
  });

  socket.on('webrtc:answer', (payload: { targetPeerId?: string; sdp?: unknown }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const fromId = ctx.deviceIdBySocketId.get(socket.id);
    const targetId = sanitizeText(payload?.targetPeerId, 64);
    if (!fromId || !targetId || !payload?.sdp) return;
    io.to(`peer:${targetId}`).emit('webrtc:answer', {
      fromPeerId: fromId,
      sdp: payload.sdp,
    });
  });

  socket.on('webrtc:ice', (payload: { targetPeerId?: string; candidate?: unknown }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const fromId = ctx.deviceIdBySocketId.get(socket.id);
    const targetId = sanitizeText(payload?.targetPeerId, 64);
    if (!fromId || !targetId || !payload?.candidate) return;
    io.to(`peer:${targetId}`).emit('webrtc:ice', {
      fromPeerId: fromId,
      candidate: payload.candidate,
    });
  });

  socket.on('webrtc:call_end', (payload: { targetPeerId?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const fromId = ctx.deviceIdBySocketId.get(socket.id);
    const targetId = sanitizeText(payload?.targetPeerId, 64);
    if (!fromId || !targetId) return;
    if (ctx.activeCallPeerByDeviceId.get(fromId) === targetId) {
      ctx.activeCallPeerByDeviceId.delete(fromId);
    }
    if (ctx.activeCallPeerByDeviceId.get(targetId) === fromId) {
      ctx.activeCallPeerByDeviceId.delete(targetId);
    }
    io.to(`peer:${targetId}`).emit('webrtc:call_end', { fromPeerId: fromId });
  });

  socket.on(
    'webrtc:screen_share',
    (payload: {
      targetPeerId?: string;
      active?: boolean;
      hasVideo?: boolean;
      transport?: 'frames' | 'webrtc';
    }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const fromId = ctx.deviceIdBySocketId.get(socket.id);
      const targetId = sanitizeText(payload?.targetPeerId, 64);
      if (!fromId || !targetId) return;
      io.to(`peer:${targetId}`).emit('webrtc:screen_share', {
        fromPeerId: fromId,
        active: Boolean(payload?.active),
        hasVideo: typeof payload?.hasVideo === 'boolean' ? payload.hasVideo : undefined,
        transport:
          payload?.transport === 'frames' || payload?.transport === 'webrtc'
            ? payload.transport
            : undefined,
      });
    }
  );

  socket.on(
    'webrtc:screen_frame',
    (payload: { targetPeerId?: string; dataUrl?: string; width?: number; height?: number }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const fromId = ctx.deviceIdBySocketId.get(socket.id);
      const targetId = sanitizeText(payload?.targetPeerId, 64);
      const dataUrl = typeof payload?.dataUrl === 'string' ? payload.dataUrl : '';
      if (!fromId || !targetId) return;
      if (!dataUrl.startsWith('data:image/jpeg;base64,') || dataUrl.length > 550 * 1024) return;
      io.to(`peer:${targetId}`).emit('webrtc:screen_frame', {
        fromPeerId: fromId,
        dataUrl,
        width: typeof payload?.width === 'number' ? payload.width : undefined,
        height: typeof payload?.height === 'number' ? payload.height : undefined,
      });
    }
  );

  // Cleanly end an active 1-to-1 call immediately when a participant disconnects
  socket.on('disconnect', () => {
    const peerId = ctx.deviceIdBySocketId.get(socket.id);
    if (!peerId) return;
    const peer = ctx.peersByDeviceId.get(peerId);
    if (peer && peer.socketId && peer.socketId !== socket.id) return;

    const partnerId = ctx.activeCallPeerByDeviceId.get(peerId);
    if (partnerId) {
      ctx.activeCallPeerByDeviceId.delete(peerId);
      if (ctx.activeCallPeerByDeviceId.get(partnerId) === peerId) {
        ctx.activeCallPeerByDeviceId.delete(partnerId);
      }
      io.to(`peer:${partnerId}`).emit('webrtc:call_end', { fromPeerId: peerId });
    }
  });
}
