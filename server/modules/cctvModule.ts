import type { Server as SocketIOServer, Socket } from 'socket.io';
import { sanitizeText, ServerStateContext } from '../state.ts';

type CCTVQuality = 'grid' | 'focus' | 'paused';

const ALLOWED_QUALITIES = new Set<CCTVQuality>(['grid', 'focus', 'paused']);

/**
 * Modular Host-Only CCTV Signaling & Session Control Module.
 *
 * Security invariants enforced server-side:
 * 1. ONLY the verified Host session (ctx.hostDeviceId + ctx.hostSocketId) may emit
 *    cctv:start, cctv:stop, cctv:stop_all, or cctv:set_quality.
 * 2. WebRTC CCTV signaling (cctv:offer / cctv:answer / cctv:ice) is strictly relayed
 *    ONLY between the verified Host and a deviceId currently authorized in ctx.cctvActiveTargets.
 * 3. Any peer-to-peer camera trigger attempts from non-host clients are immediately rejected.
 * 4. Disconnect of Host cleanly stops all active CCTV client cameras; disconnect of a camera
 *    client immediately notifies the Host UI.
 */
export function registerCctvModule(
  io: SocketIOServer,
  socket: Socket,
  ctx: ServerStateContext
): void {
  const isVerifiedHost = (): { ok: boolean; deviceId: string | null } => {
    const deviceId = ctx.deviceIdBySocketId.get(socket.id) ?? null;
    if (!deviceId || !ctx.hostDeviceId || !ctx.hostSocketId) {
      return { ok: false, deviceId };
    }
    return {
      ok: deviceId === ctx.hostDeviceId && socket.id === ctx.hostSocketId,
      deviceId,
    };
  };

  const rejectUnauthorized = () => {
    socket.emit('cctv:error', {
      code: 'FORBIDDEN',
      message: 'Only the verified Host device can control CCTV monitoring.',
    });
  };

  // Host requests one or more connected clients to start CCTV streaming
  socket.on('cctv:start', (payload: { targetPeerIds?: string[]; quality?: CCTVQuality }) => {
    const auth = isVerifiedHost();
    if (!auth.ok || !auth.deviceId) {
      rejectUnauthorized();
      return;
    }

    const rawTargets = Array.isArray(payload?.targetPeerIds) ? payload.targetPeerIds : [];
    const quality: CCTVQuality = ALLOWED_QUALITIES.has(payload?.quality as CCTVQuality)
      ? (payload.quality as CCTVQuality)
      : 'grid';

    const hostPeer = ctx.peersByDeviceId.get(auth.deviceId);
    const startedTargets: string[] = [];

    for (const rawId of rawTargets.slice(0, 16)) {
      const targetId = sanitizeText(rawId, 64);
      if (!targetId || targetId === auth.deviceId) continue;

      const peer = ctx.peersByDeviceId.get(targetId);
      const targetSock = peer?.socketId ? io.sockets.sockets.get(peer.socketId) : undefined;
      if (!peer || !targetSock || !targetSock.connected) continue;

      ctx.cctvActiveTargets.add(targetId);
      startedTargets.push(targetId);

      io.to(`peer:${targetId}`).emit('cctv:start', {
        hostPeerId: auth.deviceId,
        hostName: hostPeer?.name || 'Host',
        quality,
      });
    }

    socket.emit('cctv:session_updated', {
      activeTargets: Array.from(ctx.cctvActiveTargets),
      startedTargets,
    });
  });

  // Host stops a single client camera
  socket.on('cctv:stop', (payload: { targetPeerId?: string }) => {
    const auth = isVerifiedHost();
    if (!auth.ok || !auth.deviceId) {
      rejectUnauthorized();
      return;
    }

    const targetId = sanitizeText(payload?.targetPeerId, 64);
    if (!targetId) return;

    ctx.cctvActiveTargets.delete(targetId);
    io.to(`peer:${targetId}`).emit('cctv:stop', {
      hostPeerId: auth.deviceId,
      reason: 'stopped_by_host',
    });

    socket.emit('cctv:session_updated', {
      activeTargets: Array.from(ctx.cctvActiveTargets),
    });
  });

  // Host stops ALL active client cameras and exits CCTV mode
  socket.on('cctv:stop_all', () => {
    const auth = isVerifiedHost();
    if (!auth.ok || !auth.deviceId) {
      rejectUnauthorized();
      return;
    }

    const targets = Array.from(ctx.cctvActiveTargets);
    ctx.cctvActiveTargets.clear();

    for (const targetId of targets) {
      io.to(`peer:${targetId}`).emit('cctv:stop', {
        hostPeerId: auth.deviceId,
        reason: 'ended_by_host',
      });
    }

    socket.emit('cctv:session_updated', { activeTargets: [] });
  });

  // Host dynamically adjusts a specific camera's adaptive bitrate/resolution (grid | focus | paused)
  socket.on('cctv:set_quality', (payload: { targetPeerId?: string; quality?: CCTVQuality }) => {
    const auth = isVerifiedHost();
    if (!auth.ok || !auth.deviceId) {
      rejectUnauthorized();
      return;
    }

    const targetId = sanitizeText(payload?.targetPeerId, 64);
    const quality = payload?.quality;
    if (!targetId || !quality || !ALLOWED_QUALITIES.has(quality)) return;
    if (!ctx.cctvActiveTargets.has(targetId)) return;

    io.to(`peer:${targetId}`).emit('cctv:set_quality', {
      hostPeerId: auth.deviceId,
      quality,
    });
  });

  // Host sends remote hardware control (Flashlight / Torch or Front <-> Rear Camera Switch)
  socket.on(
    'cctv:control',
    (payload: {
      targetPeerId?: string;
      action?: 'toggle_torch' | 'switch_camera';
      enabled?: boolean;
      facing?: 'environment' | 'user';
    }) => {
      const auth = isVerifiedHost();
      if (!auth.ok || !auth.deviceId) {
        rejectUnauthorized();
        return;
      }

      const targetId = sanitizeText(payload?.targetPeerId, 64);
      const action = payload?.action;
      if (!targetId || !ctx.cctvActiveTargets.has(targetId)) return;
      if (action !== 'toggle_torch' && action !== 'switch_camera') return;

      io.to(`peer:${targetId}`).emit('cctv:control', {
        hostPeerId: auth.deviceId,
        action,
        enabled: typeof payload?.enabled === 'boolean' ? payload.enabled : undefined,
        facing:
          payload?.facing === 'user' || payload?.facing === 'environment'
            ? payload.facing
            : undefined,
      });
    }
  );

  // Active camera client reports live torch & facing capability/state back to Host
  socket.on(
    'cctv:camera_state',
    (payload: {
      torchOn?: boolean;
      torchSupported?: boolean;
      cameraFacing?: 'environment' | 'user';
    }) => {
      const senderId = ctx.deviceIdBySocketId.get(socket.id);
      if (!senderId || !ctx.hostDeviceId || !ctx.cctvActiveTargets.has(senderId)) return;

      io.to(`peer:${ctx.hostDeviceId}`).emit('cctv:camera_state', {
        peerId: senderId,
        torchOn: Boolean(payload?.torchOn),
        torchSupported: Boolean(payload?.torchSupported),
        cameraFacing: payload?.cameraFacing === 'user' ? 'user' : 'environment',
      });
    }
  );

  // Camera client sends WebRTC SDP Offer to the verified Host
  socket.on('cctv:offer', (payload: { targetPeerId?: string; sdp?: unknown }) => {
    const senderId = ctx.deviceIdBySocketId.get(socket.id);
    if (!senderId || !ctx.hostDeviceId || !payload?.sdp) return;
    // Strictly allow offers ONLY from an authorized active camera directly to the verified Host
    if (!ctx.cctvActiveTargets.has(senderId)) return;

    io.to(`peer:${ctx.hostDeviceId}`).emit('cctv:offer', {
      fromPeerId: senderId,
      sdp: payload.sdp,
    });
  });

  // Verified Host sends WebRTC SDP Answer back to the active camera client
  socket.on('cctv:answer', (payload: { targetPeerId?: string; sdp?: unknown }) => {
    const auth = isVerifiedHost();
    if (!auth.ok || !auth.deviceId || !payload?.sdp) return;

    const targetId = sanitizeText(payload?.targetPeerId, 64);
    if (!targetId || !ctx.cctvActiveTargets.has(targetId)) return;

    io.to(`peer:${targetId}`).emit('cctv:answer', {
      fromPeerId: auth.deviceId,
      sdp: payload.sdp,
    });
  });

  // Dedicated CCTV ICE candidate relay strictly between verified Host and an active camera target
  socket.on('cctv:ice', (payload: { targetPeerId?: string; candidate?: unknown }) => {
    const senderId = ctx.deviceIdBySocketId.get(socket.id);
    const targetId = sanitizeText(payload?.targetPeerId, 64);
    if (!senderId || !targetId || !payload?.candidate || !ctx.hostDeviceId) return;

    const fromIsHost = senderId === ctx.hostDeviceId && socket.id === ctx.hostSocketId;
    const allowed =
      (fromIsHost && ctx.cctvActiveTargets.has(targetId)) ||
      (ctx.cctvActiveTargets.has(senderId) && targetId === ctx.hostDeviceId);

    if (!allowed) return;

    io.to(`peer:${targetId}`).emit('cctv:ice', {
      fromPeerId: senderId,
      candidate: payload.candidate,
    });
  });

  // Client manually exits CCTV mode for privacy/safety
  socket.on('cctv:client_exit', (payload?: { reason?: string }) => {
    const senderId = ctx.deviceIdBySocketId.get(socket.id);
    if (!senderId) return;
    if (!ctx.cctvActiveTargets.has(senderId)) return;

    ctx.cctvActiveTargets.delete(senderId);
    if (ctx.hostDeviceId) {
      io.to(`peer:${ctx.hostDeviceId}`).emit('cctv:client_exited', {
        peerId: senderId,
        reason: sanitizeText(payload?.reason, 80) || 'Exited by device user',
      });
    }
  });

  // Client reports camera permission or hardware error
  socket.on('cctv:client_error', (payload?: { message?: string }) => {
    const senderId = ctx.deviceIdBySocketId.get(socket.id);
    if (!senderId || !ctx.cctvActiveTargets.has(senderId)) return;

    ctx.cctvActiveTargets.delete(senderId);
    if (ctx.hostDeviceId) {
      io.to(`peer:${ctx.hostDeviceId}`).emit('cctv:client_error', {
        peerId: senderId,
        message: sanitizeText(payload?.message, 160) || 'Camera unavailable on client device',
      });
    }
  });

  // Clean teardown on disconnect
  socket.on('disconnect', () => {
    const deviceId = ctx.deviceIdBySocketId.get(socket.id);
    if (!deviceId) return;

    // If the Host disconnected, stop all active CCTV client feeds immediately
    if (ctx.hostDeviceId === deviceId && ctx.hostSocketId === socket.id) {
      const targets = Array.from(ctx.cctvActiveTargets);
      ctx.cctvActiveTargets.clear();
      for (const targetId of targets) {
        io.to(`peer:${targetId}`).emit('cctv:stop', {
          hostPeerId: deviceId,
          reason: 'host_disconnected',
        });
      }
      return;
    }

    // If a streaming camera client disconnected, notify Host immediately
    if (ctx.cctvActiveTargets.has(deviceId)) {
      ctx.cctvActiveTargets.delete(deviceId);
      if (ctx.hostDeviceId) {
        io.to(`peer:${ctx.hostDeviceId}`).emit('cctv:client_exited', {
          peerId: deviceId,
          reason: 'Device went offline',
        });
      }
    }
  });
}
