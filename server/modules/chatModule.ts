import crypto from 'crypto';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import {
  ACCENT_PALETTE,
  checkSocketRateLimit,
  cleanupStagedFile,
  computeInitials,
  emitToAuthorized,
  formatNowClock,
  HOST_GRACE_PERIOD_MS,
  isDmParticipant,
  isGroupMember,
  isLoopbackAddress,
  isSocketAuthorized,
  isVerifiedHostSocket,
  latencyToSignalBars,
  makeDirectThreadId,
  MESSAGE_TTL_MS,
  normalizeClientIp,
  pruneExpiredMessages,
  sanitizeFilename,
  sanitizeSafeImageDataUrl,
  sanitizeText,
  ServerDirectMessage,
  ServerGroup,
  ServerGroupMessage,
  ServerPeer,
  ServerStateContext,
  setRoomPin,
} from '../state.ts';

const MAX_DM_HISTORY = 120;
const MAX_IMAGE_DATA_URL_BYTES = 6 * 1024 * 1024;
const MAX_AVATAR_DATA_URL_BYTES = 400 * 1024;

function sanitizeAvatarDataUrl(val: unknown): string | undefined {
  return sanitizeSafeImageDataUrl(val, MAX_AVATAR_DATA_URL_BYTES, false);
}

export function registerChatModule(
  io: SocketIOServer,
  socket: Socket,
  ctx: ServerStateContext
): void {
  const directRemoteIp = normalizeClientIp(socket.handshake.address);
  // Only trust X-Forwarded-For when arriving through a local loopback reverse proxy;
  // direct LAN clients cannot spoof their IP to bypass Room PIN lockouts.
  const forwardedFirst = (socket.handshake.headers['x-forwarded-for'] as string | undefined)
    ?.split(',')[0]
    ?.trim();
  const clientIp =
    isLoopbackAddress(directRemoteIp) && forwardedFirst
      ? normalizeClientIp(forwardedFirst)
      : directRemoteIp;

  // Only peers with an active live Socket.io connection are marked online
  const reconcileOnlineFlags = () => {
    for (const peer of ctx.peersByDeviceId.values()) {
      const activeSocket = peer.socketId ? io.sockets.sockets.get(peer.socketId) : undefined;
      const isConnected = Boolean(activeSocket && activeSocket.connected);
      if (peer.online !== isConnected) {
        peer.online = isConnected;
        if (!isConnected) {
          peer.lastSeen = `Last seen ${formatNowClock()}`;
        }
      }
    }
  };

  const broadcastPeers = () => {
    reconcileOnlineFlags();
    const list = Array.from(ctx.peersByDeviceId.values()).sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    emitToAuthorized(io, ctx, 'peers:updated', list);
  };

  const storeDirectMessage = (msg: ServerDirectMessage): boolean => {
    const list = ctx.directMessagesByThread.get(msg.threadId) ?? [];
    if (list.some((m) => m.id === msg.id)) return false;
    list.push(msg);
    if (list.length > MAX_DM_HISTORY) {
      list.splice(0, list.length - MAX_DM_HISTORY);
    }
    ctx.directMessagesByThread.set(msg.threadId, list);
    return true;
  };

  const isPeerOnline = (deviceId: string): boolean => {
    const peer = ctx.peersByDeviceId.get(deviceId);
    if (!peer || !peer.socketId) return false;
    const activeSocket = io.sockets.sockets.get(peer.socketId);
    return Boolean(activeSocket && activeSocket.connected);
  };

  type RegisterPayload = {
    deviceId?: string;
    name?: string;
    accentColor?: string;
    avatarUrl?: string;
    deviceType?: 'mobile' | 'laptop';
    deviceModel?: string;
    pin?: string;
    requestedRole?: 'host' | 'user';
  };
  let pendingRegisterPayload: RegisterPayload | null = null;

  const clearHostFailoverTimer = () => {
    if (ctx.hostFailoverTimer) {
      clearTimeout(ctx.hostFailoverTimer);
      ctx.hostFailoverTimer = null;
    }
  };

  const broadcastHostRoleToAll = () => {
    for (const [sid, sock] of io.sockets.sockets.entries()) {
      const pid = ctx.deviceIdBySocketId.get(sid);
      if (!pid) continue;
      const isThisHost = Boolean(
        ctx.hostDeviceId && ctx.hostSocketId && pid === ctx.hostDeviceId && sid === ctx.hostSocketId
      );
      sock.emit('host:role', {
        isHost: isThisHost,
        hostDeviceId: ctx.hostDeviceId ?? ctx.permanentHostDeviceId,
        ...(isThisHost ? { hostUploadToken: ctx.hostUploadToken } : {}),
      });
    }
  };

  const releaseHostAndSelectNewIfEligible = () => {
    clearHostFailoverTimer();
    ctx.permanentHostDeviceId = null;
    ctx.hostDeviceId = null;
    ctx.hostSocketId = null;
    ctx.hostLockActive = false;
    ctx.hostDisconnectedAt = null;

    // Only select a new Host among online peers who did NOT lock themselves as 'user'
    for (const peer of ctx.peersByDeviceId.values()) {
      if (!peer.online || !peer.socketId) continue;
      const activeSock = io.sockets.sockets.get(peer.socketId);
      if (!activeSock || !activeSock.connected) continue;
      if (ctx.peerRolesByDeviceId.get(peer.id) === 'user') continue;

      ctx.permanentHostDeviceId = peer.id;
      ctx.hostDeviceId = peer.id;
      ctx.hostSocketId = peer.socketId;
      ctx.hostLockActive = true;
      ctx.hostLastHeartbeatAt = Date.now();
      ctx.pinVerifiedSockets.add(peer.socketId);
      break;
    }

    broadcastHostRoleToAll();
  };

  const completePeerRegistration = (payload: RegisterPayload) => {
    const deviceId =
      sanitizeText(payload?.deviceId, 64) || `dev-${crypto.randomBytes(4).toString('hex')}`;
    const existing = ctx.peersByDeviceId.get(deviceId);
    const cleanName =
      sanitizeText(payload?.name, 42) ||
      existing?.name ||
      `Peer ${deviceId.slice(-4).toUpperCase()}`;
    const deviceType = payload?.deviceType === 'mobile' ? 'mobile' : 'laptop';
    const deviceModel =
      sanitizeText(payload?.deviceModel, 48) ||
      existing?.deviceModel ||
      (deviceType === 'mobile' ? 'Mobile Device' : 'Desktop Workstation');

    const requestedColor = sanitizeText(payload?.accentColor, 16);
    const isHex = /^#[0-9a-fA-F]{6}$/.test(requestedColor);
    const colorIdx =
      Math.abs(deviceId.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0)) %
      ACCENT_PALETTE.length;

    const hasAvatarProp = payload && Object.prototype.hasOwnProperty.call(payload, 'avatarUrl');
    const nextAvatarUrl = hasAvatarProp
      ? sanitizeAvatarDataUrl(payload.avatarUrl)
      : existing?.avatarUrl;

    const requestedRole: 'host' | 'user' | undefined =
      payload?.requestedRole === 'host' || payload?.requestedRole === 'user'
        ? payload.requestedRole
        : undefined;
    if (requestedRole) {
      ctx.peerRolesByDeviceId.set(deviceId, requestedRole);
    }

    // Host Lock & Reconnection Logic:
    // - Original Host stays locked during temporary disconnects/reconnections and client reconnects.
    // - Users (requestedRole === 'user') NEVER hijack Host authority.
    // - A new Host is only selected if the original Host permanently disconnects (grace expired)
    //   or explicitly releases/shuts down.
    const isLoopbackClient =
      clientIp === '127.0.0.1' || clientIp === '::1' || socket.handshake.address === '::1';
    const now = Date.now();

    if (
      ctx.hostLockActive &&
      ctx.hostSocketId === null &&
      ctx.hostDisconnectedAt !== null &&
      now - ctx.hostDisconnectedAt > HOST_GRACE_PERIOD_MS
    ) {
      // Original host exceeded permanent disconnect grace period
      clearHostFailoverTimer();
      ctx.permanentHostDeviceId = null;
      ctx.hostDeviceId = null;
      ctx.hostLockActive = false;
      ctx.hostDisconnectedAt = null;
    }

    let isHost = false;
    if (requestedRole === 'user') {
      // Explicit User role never takes Host
      isHost = false;
    } else if (ctx.permanentHostDeviceId === deviceId) {
      // Original locked Host reconnecting seamlessly
      clearHostFailoverTimer();
      ctx.hostDeviceId = deviceId;
      ctx.hostSocketId = socket.id;
      ctx.hostLockActive = true;
      ctx.hostLastHeartbeatAt = now;
      ctx.hostDisconnectedAt = null;
      isHost = true;
    } else if (!ctx.permanentHostDeviceId) {
      // No active Host lock — eligible Host (explicit 'host' or loopback/initial host) claims lock
      if (requestedRole === 'host' || isLoopbackClient || ctx.peersByDeviceId.size === 0) {
        clearHostFailoverTimer();
        ctx.permanentHostDeviceId = deviceId;
        ctx.hostDeviceId = deviceId;
        ctx.hostSocketId = socket.id;
        ctx.hostLockActive = true;
        ctx.hostLastHeartbeatAt = now;
        ctx.hostDisconnectedAt = null;
        isHost = true;
      }
    } else if (isLoopbackClient && requestedRole === 'host' && ctx.hostSocketId === null) {
      // Localhost Host taking over when no active host socket is connected
      clearHostFailoverTimer();
      ctx.permanentHostDeviceId = deviceId;
      ctx.hostDeviceId = deviceId;
      ctx.hostSocketId = socket.id;
      ctx.hostLockActive = true;
      ctx.hostLastHeartbeatAt = now;
      ctx.hostDisconnectedAt = null;
      isHost = true;
    }

    ctx.pinVerifiedSockets.add(socket.id);
    pendingRegisterPayload = null;

    const peerRecord: ServerPeer = {
      id: deviceId,
      socketId: socket.id,
      name: cleanName,
      shortName: cleanName.split(/\s+/)[0].slice(0, 12),
      initials: computeInitials(cleanName),
      accentColor: isHex ? requestedColor : existing?.accentColor || ACCENT_PALETTE[colorIdx],
      avatarUrl: nextAvatarUrl,
      deviceType,
      deviceModel,
      ipAddress: clientIp === '127.0.0.1' ? ctx.primaryIp : clientIp,
      signalStrength: 4,
      latencyMs: existing?.latencyMs ?? 8,
      online: true,
      lastSeen: 'Active now',
    };

    ctx.peersByDeviceId.set(deviceId, peerRecord);
    ctx.deviceIdBySocketId.set(socket.id, deviceId);

    socket.join(`peer:${deviceId}`);
    socket.join('room:groups');

    // Enforce 1-day (24h) auto-vanish TTL before syncing state
    pruneExpiredMessages(ctx);

    // Promote any pending 'sent' messages addressed to this newly connected peer to 'delivered'
    const directMessages: Record<string, ServerDirectMessage[]> = {};
    for (const [threadKey, msgs] of ctx.directMessagesByThread.entries()) {
      if (threadKey.startsWith('dm:') && threadKey.split(':').includes(deviceId)) {
        const deliveredIds: string[] = [];
        for (const m of msgs) {
          if (m.senderId !== deviceId && m.status === 'sent') {
            m.status = 'delivered';
            deliveredIds.push(m.id);
          }
        }
        if (deliveredIds.length > 0) {
          const parts = threadKey.split(':');
          if (parts.length === 3) {
            io.to(`peer:${parts[1]}`).to(`peer:${parts[2]}`).emit('chat:delivered_receipt', {
              threadId: threadKey,
              messageIds: deliveredIds,
            });
          }
        }
        directMessages[threadKey] = msgs;
      }
    }

    const visibleGroups = Array.from(ctx.groups.values()).filter((g) =>
      isGroupMember(ctx, g, deviceId)
    );
    const visibleGroupIds = new Set(visibleGroups.map((g) => g.id));

    const groupMessages: Record<string, unknown[]> = {};
    for (const [gid, msgs] of ctx.groupMessagesByGroupId.entries()) {
      if (visibleGroupIds.has(gid)) {
        groupMessages[gid] = msgs;
      }
    }

    reconcileOnlineFlags();

    socket.emit('state:sync', {
      self: peerRecord,
      isHost,
      hostDeviceId: ctx.hostDeviceId ?? ctx.permanentHostDeviceId,
      ...(isHost ? { hostUploadToken: ctx.hostUploadToken } : {}),
      peers: Array.from(ctx.peersByDeviceId.values()),
      directMessages,
      groups: visibleGroups,
      groupMessages,
    });

    broadcastPeers();
  };

  // Register / Reconnect Peer & recover full authoritative state
  socket.on('peer:register', (payload: RegisterPayload) => {
    completePeerRegistration(payload ?? {});
  });

  // Room PIN feature removed — keep no-op compatibility handlers so older clients never stall
  socket.on('auth:verify_pin', () => {
    ctx.pinVerifiedSockets.add(socket.id);
    socket.emit('auth:pin_ok', { enabled: false });
    if (pendingRegisterPayload) completePeerRegistration(pendingRegisterPayload);
  });

  socket.on('room:set_pin', () => {
    setRoomPin(ctx, null);
    socket.emit('room:pin_status', { enabled: false });
  });

  // Host-Only IndexedDB History Hydration (restores <24h chats/groups after Host restart)
  socket.on(
    'host:hydrate_state',
    (payload: {
      groups?: ServerGroup[];
      groupMessages?: Record<string, ServerGroupMessage[]>;
      directMessages?: Record<string, ServerDirectMessage[]>;
    }) => {
      if (!isVerifiedHostSocket(ctx, socket.id)) return;
      const now = Date.now();
      const cutoff = now - MESSAGE_TTL_MS;

      if (Array.isArray(payload?.groups)) {
        for (const rawGroup of payload.groups.slice(0, 40)) {
          if (!rawGroup?.id || rawGroup.id === 'group-broadcast') continue;
          const gid = sanitizeText(rawGroup.id, 64);
          if (!gid || ctx.groups.has(gid)) continue;
          const createdAt = typeof rawGroup.createdAt === 'number' ? rawGroup.createdAt : now;
          if (createdAt <= cutoff) continue;
          const hydratedGroup: ServerGroup = {
            id: gid,
            name: sanitizeText(rawGroup.name, 48) || 'Group Chat',
            description: sanitizeText(rawGroup.description, 120) || '',
            accentColor: /^#[0-9a-fA-F]{6}$/.test(rawGroup.accentColor || '')
              ? rawGroup.accentColor
              : '#0D7A72',
            avatarUrl: sanitizeAvatarDataUrl(rawGroup.avatarUrl),
            createdBy: sanitizeText(rawGroup.createdBy, 64) || ctx.hostDeviceId || 'host',
            createdAt,
            memberIds: Array.isArray(rawGroup.memberIds)
              ? rawGroup.memberIds.slice(0, 64).map((m) => sanitizeText(m, 64)).filter(Boolean)
              : undefined,
          };
          ctx.groups.set(gid, hydratedGroup);
          if (!ctx.groupMessagesByGroupId.has(gid)) {
            ctx.groupMessagesByGroupId.set(gid, []);
          }
        }
      }

      if (payload?.groupMessages && typeof payload.groupMessages === 'object') {
        for (const [gid, msgs] of Object.entries(payload.groupMessages)) {
          const cleanGid = sanitizeText(gid, 64);
          if (!cleanGid || !ctx.groups.has(cleanGid) || !Array.isArray(msgs)) continue;
          const list = ctx.groupMessagesByGroupId.get(cleanGid) ?? [];
          const existingIds = new Set(list.map((m) => m.id));
          for (const m of msgs.slice(-120)) {
            const createdAt = typeof m?.createdAt === 'number' ? m.createdAt : now;
            if (!m?.id || createdAt <= cutoff || existingIds.has(m.id)) continue;
            list.push({ ...m, createdAt });
            existingIds.add(m.id);
          }
          list.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
          ctx.groupMessagesByGroupId.set(cleanGid, list.slice(-120));
        }
      }

      if (payload?.directMessages && typeof payload.directMessages === 'object') {
        for (const [tid, msgs] of Object.entries(payload.directMessages)) {
          const cleanTid = sanitizeText(tid, 140);
          if (!cleanTid.startsWith('dm:') || !Array.isArray(msgs)) continue;
          const list = ctx.directMessagesByThread.get(cleanTid) ?? [];
          const existingIds = new Set(list.map((m) => m.id));
          for (const m of msgs.slice(-120)) {
            const createdAt = typeof m?.createdAt === 'number' ? m.createdAt : now;
            if (!m?.id || createdAt <= cutoff || existingIds.has(m.id)) continue;
            const status = m.status === 'read' || m.status === 'delivered' ? m.status : 'sent';
            list.push({ ...m, createdAt, status });
            existingIds.add(m.id);
          }
          list.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
          if (list.length > 0) {
            ctx.directMessagesByThread.set(cleanTid, list.slice(-120));
          }
        }
      }
    }
  );

  // Update Nickname & Profile Picture live
  socket.on('peer:update_profile', (payload: { name?: string; avatarUrl?: string | null }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    if (!checkSocketRateLimit(ctx, socket.id, 'peer:update_profile', 10, 10000)) return;
    const deviceId = ctx.deviceIdBySocketId.get(socket.id);
    if (!deviceId) return;
    const peer = ctx.peersByDeviceId.get(deviceId);
    if (!peer) return;

    const nextName = sanitizeText(payload?.name, 42);
    if (nextName) {
      peer.name = nextName;
      peer.shortName = nextName.split(/\s+/)[0].slice(0, 12);
      peer.initials = computeInitials(nextName);
    }

    if (payload && Object.prototype.hasOwnProperty.call(payload, 'avatarUrl')) {
      peer.avatarUrl = payload.avatarUrl ? sanitizeAvatarDataUrl(payload.avatarUrl) : undefined;
    }

    ctx.peersByDeviceId.set(deviceId, peer);
    broadcastPeers();
  });

  // Explicit Host release (when Host intentionally stops hosting or switches to User role)
  socket.on('host:release', () => {
    if (!isVerifiedHostSocket(ctx, socket.id)) return;
    releaseHostAndSelectNewIfEligible();
  });

  // 2-second heartbeat ping/pong with live signal, latency & Host Lock liveness refresh
  socket.on('heartbeat:ping', (payload: { sentAt?: number; lastRttMs?: number }) => {
    const deviceId = ctx.deviceIdBySocketId.get(socket.id);
    if (deviceId) {
      if (ctx.hostDeviceId === deviceId && ctx.hostSocketId === socket.id) {
        ctx.hostLastHeartbeatAt = Date.now();
        ctx.hostDisconnectedAt = null;
        clearHostFailoverTimer();
      }
      const peer = ctx.peersByDeviceId.get(deviceId);
      if (peer && typeof payload?.lastRttMs === 'number' && Number.isFinite(payload.lastRttMs)) {
        const clamped = Math.max(1, Math.min(999, Math.round(payload.lastRttMs)));
        const nextBars = latencyToSignalBars(clamped);
        const prevLatency = peer.latencyMs ?? clamped;
        const barsChanged = peer.signalStrength !== nextBars;
        const latencyShifted = Math.abs(prevLatency - clamped) >= 12;
        peer.latencyMs = clamped;
        peer.signalStrength = nextBars;
        peer.online = true;
        peer.lastSeen = 'Active now';
        if (barsChanged || latencyShifted) broadcastPeers();
      }
    }
    socket.emit('heartbeat:pong', {
      sentAt: payload?.sentAt ?? Date.now(),
      serverTime: Date.now(),
      isHost: isVerifiedHostSocket(ctx, socket.id),
      hostDeviceId: ctx.hostDeviceId ?? ctx.permanentHostDeviceId,
    });
  });

  // Real-time Typing Status Indicator (1-to-1)
  socket.on('chat:typing', (payload: { targetPeerId?: string; isTyping?: boolean }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const senderId = ctx.deviceIdBySocketId.get(socket.id);
    const targetPeerId = sanitizeText(payload?.targetPeerId, 64);
    if (!senderId || !targetPeerId) return;
    io.to(`peer:${targetPeerId}`).emit('chat:typing', {
      fromPeerId: senderId,
      isTyping: Boolean(payload?.isTyping),
    });
  });

  const sanitizeReplyPreview = (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return undefined;
    const obj = raw as { id?: unknown; senderId?: unknown; senderName?: unknown; text?: unknown };
    const id = sanitizeText(typeof obj.id === 'string' ? obj.id : '', 80);
    const senderName = sanitizeText(typeof obj.senderName === 'string' ? obj.senderName : '', 60);
    const text = sanitizeText(typeof obj.text === 'string' ? obj.text : '', 240);
    const senderId = sanitizeText(typeof obj.senderId === 'string' ? obj.senderId : '', 64) || undefined;
    if (!id || !senderName || !text) return undefined;
    return { id, senderId, senderName, text };
  };

  // 1-to-1 Private Text Send
  socket.on(
    'chat:send',
    (payload: {
      id?: string;
      targetPeerId?: string;
      text?: string;
      replyTo?: { id?: string; senderId?: string; senderName?: string; text?: string };
      forwarded?: boolean;
    }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      if (!checkSocketRateLimit(ctx, socket.id, 'chat:send', 30, 10000)) return;
      const senderId = ctx.deviceIdBySocketId.get(socket.id);
      if (!senderId) {
        socket.emit('peer:reregister_required', { reason: 'unregistered' });
        return;
      }
      const sender = ctx.peersByDeviceId.get(senderId);
      const targetPeerId = sanitizeText(payload?.targetPeerId, 64);
      const text = sanitizeText(payload?.text, 4000);
      if (!sender || !targetPeerId || !text) return;

      const replyTo = sanitizeReplyPreview(payload?.replyTo);
      const threadId = makeDirectThreadId(senderId, targetPeerId);
      const msg: ServerDirectMessage = {
        id: sanitizeText(payload?.id, 80) || `dm-${crypto.randomUUID()}`,
        threadId,
        senderId,
        senderName: sender.name,
        text,
        timestamp: formatNowClock(),
        createdAt: Date.now(),
        status: isPeerOnline(targetPeerId) ? 'delivered' : 'sent',
        ...(replyTo ? { replyTo } : {}),
        ...(payload?.forwarded ? { forwarded: true } : {}),
      };

      if (!storeDirectMessage(msg)) {
        const existing = ctx.directMessagesByThread.get(threadId)?.find((m) => m.id === msg.id);
        if (existing) socket.emit('chat:message', existing);
        return;
      }
      io.to(`peer:${senderId}`).to(`peer:${targetPeerId}`).emit('chat:message', msg);
    }
  );

  // 1-to-1 Inline Image & Canvas Sketch Share
  socket.on(
    'chat:send_image',
    (payload: {
      id?: string;
      targetPeerId?: string;
      imageDataUrl?: string;
      imageName?: string;
      caption?: string;
      replyTo?: { id?: string; senderId?: string; senderName?: string; text?: string };
      forwarded?: boolean;
    }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      if (!checkSocketRateLimit(ctx, socket.id, 'chat:send_image', 10, 15000)) return;
      const senderId = ctx.deviceIdBySocketId.get(socket.id);
      if (!senderId) {
        socket.emit('peer:reregister_required', { reason: 'unregistered' });
        return;
      }
      const sender = ctx.peersByDeviceId.get(senderId);
      const targetPeerId = sanitizeText(payload?.targetPeerId, 64);
      const imageDataUrl = sanitizeSafeImageDataUrl(payload?.imageDataUrl, MAX_IMAGE_DATA_URL_BYTES, true);

      if (!sender || !targetPeerId || !imageDataUrl) return;

      const replyTo = sanitizeReplyPreview(payload?.replyTo);
      const threadId = makeDirectThreadId(senderId, targetPeerId);
      const msg: ServerDirectMessage = {
        id: sanitizeText(payload?.id, 80) || `dmimg-${crypto.randomUUID()}`,
        threadId,
        senderId,
        senderName: sender.name,
        text: sanitizeText(payload?.caption, 400) || undefined,
        imageDataUrl,
        imageName: sanitizeFilename(payload?.imageName || 'photo.png'),
        timestamp: formatNowClock(),
        createdAt: Date.now(),
        status: isPeerOnline(targetPeerId) ? 'delivered' : 'sent',
        ...(replyTo ? { replyTo } : {}),
        ...(payload?.forwarded ? { forwarded: true } : {}),
      };

      if (!storeDirectMessage(msg)) {
        const existing = ctx.directMessagesByThread.get(threadId)?.find((m) => m.id === msg.id);
        if (existing) socket.emit('chat:message', existing);
        return;
      }
      io.to(`peer:${senderId}`).to(`peer:${targetPeerId}`).emit('chat:message', msg);
    }
  );

  // 1-to-1 Push-to-Talk Walkie-Talkie Voice Note
  socket.on(
    'chat:send_ptt',
    (payload: {
      id?: string;
      targetPeerId?: string;
      durationSec?: number;
      mimeType?: string;
      waveform?: number[];
      audioBuffer?: ArrayBuffer | Buffer;
      audioBase64?: string;
      replyTo?: { id?: string; senderId?: string; senderName?: string; text?: string };
      forwarded?: boolean;
    }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      if (!checkSocketRateLimit(ctx, socket.id, 'chat:send_ptt', 10, 15000)) return;
      const senderId = ctx.deviceIdBySocketId.get(socket.id);
      if (!senderId) return;
      const sender = ctx.peersByDeviceId.get(senderId);
      const targetPeerId = sanitizeText(payload?.targetPeerId, 64);
      if (!sender || !targetPeerId || (!payload?.audioBuffer && !payload?.audioBase64)) return;

      const buf = payload.audioBuffer
        ? Buffer.isBuffer(payload.audioBuffer)
          ? payload.audioBuffer
          : Buffer.from(payload.audioBuffer)
        : Buffer.from(String(payload.audioBase64 || ''), 'base64');
      if (buf.byteLength === 0 || buf.byteLength > 3 * 1024 * 1024) return;

      const mimeRaw = sanitizeText(payload.mimeType, 64) || 'audio/webm';
      const safeMime = /^audio\/[a-z0-9.+-]+(;.*)?$/i.test(mimeRaw) ? mimeRaw : 'audio/webm';
      const waveform = Array.isArray(payload.waveform)
        ? payload.waveform.slice(0, 24).map((n) => Math.max(0.15, Math.min(1, Number(n) || 0.45)))
        : Array.from({ length: 18 }, () => 0.45);

      const replyTo = sanitizeReplyPreview(payload?.replyTo);
      const threadId = makeDirectThreadId(senderId, targetPeerId);
      const msg: ServerDirectMessage = {
        id: sanitizeText(payload.id, 80) || `dmptt-${crypto.randomUUID()}`,
        threadId,
        senderId,
        senderName: sender.name,
        timestamp: formatNowClock(),
        createdAt: Date.now(),
        status: isPeerOnline(targetPeerId) ? 'delivered' : 'sent',
        voiceNote: {
          durationSec: Math.max(1, Math.min(120, Math.round(Number(payload.durationSec) || 2))),
          mimeType: safeMime,
          waveform,
          audioBase64: buf.toString('base64'),
        },
        ...(replyTo ? { replyTo } : {}),
        ...(payload?.forwarded ? { forwarded: true } : {}),
      };

      if (!storeDirectMessage(msg)) {
        const existing = ctx.directMessagesByThread.get(threadId)?.find((m) => m.id === msg.id);
        if (existing) socket.emit('chat:ptt_receive', existing);
        return;
      }
      io.to(`peer:${senderId}`).to(`peer:${targetPeerId}`).emit('chat:ptt_receive', msg);
    }
  );

  // 1-to-1 Read Receipts (WhatsApp-style seen -> blue double tick)
  socket.on('chat:mark_read', (payload: { threadId?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const readerId = ctx.deviceIdBySocketId.get(socket.id);
    const threadId = sanitizeText(payload?.threadId, 140);
    if (!readerId || !isDmParticipant(threadId, readerId)) return;
    const list = ctx.directMessagesByThread.get(threadId);
    if (!list) return;

    const updatedIds: string[] = [];
    for (const m of list) {
      if (m.senderId !== readerId && m.status !== 'read') {
        m.status = 'read';
        updatedIds.push(m.id);
      }
    }

    if (updatedIds.length > 0) {
      const parts = threadId.split(':');
      if (parts.length === 3) {
        io.to(`peer:${parts[1]}`).to(`peer:${parts[2]}`).emit('chat:read_receipt', {
          threadId,
          messageIds: updatedIds,
        });
      }
    }
  });

  // 1-to-1 Message Emoji Reaction Toggle (works for both RAM & IndexedDB-hydrated messages)
  socket.on(
    'chat:react',
    (payload: { threadId?: string; messageId?: string; emoji?: string }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const actorId = ctx.deviceIdBySocketId.get(socket.id);
      const threadId = sanitizeText(payload?.threadId, 140);
      const messageId = sanitizeText(payload?.messageId, 80);
      const emoji = sanitizeText(payload?.emoji, 16);
      if (!actorId || !isDmParticipant(threadId, actorId) || !messageId || !emoji) return;

      const parts = threadId.split(':');

      const list = ctx.directMessagesByThread.get(threadId);
      const msg = list?.find((m) => m.id === messageId);

      if (msg) {
        const reactions = { ...(msg.reactions ?? {}) };
        if (reactions[actorId] === emoji) {
          delete reactions[actorId];
        } else {
          reactions[actorId] = emoji;
        }
        msg.reactions = reactions;

        io.to(`peer:${parts[1]}`).to(`peer:${parts[2]}`).emit('chat:reaction_updated', {
          threadId,
          messageId,
          actorId,
          emoji,
          reactions,
        });
      } else {
        // Relay delta even when message was restored from IndexedDB after server restart
        io.to(`peer:${parts[1]}`).to(`peer:${parts[2]}`).emit('chat:reaction_updated', {
          threadId,
          messageId,
          actorId,
          emoji,
          toggleOnly: true,
        });
      }
    }
  );

  // Two-way clean individual direct message delete (no placeholder/tombstone)
  socket.on('chat:delete_message', (payload: { threadId?: string; messageId?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const actorId = ctx.deviceIdBySocketId.get(socket.id);
    const threadId = sanitizeText(payload?.threadId, 140);
    const messageId = sanitizeText(payload?.messageId, 80);
    if (!actorId || !isDmParticipant(threadId, actorId) || !messageId) return;

    const parts = threadId.split(':');

    const list = ctx.directMessagesByThread.get(threadId);
    if (list) {
      const target = list.find((m) => m.id === messageId);
      if (target?.fileTransfer?.id) {
        cleanupStagedFile(ctx, target.fileTransfer.id);
      }
      const next = list.filter((m) => m.id !== messageId);
      if (next.length === 0) {
        ctx.directMessagesByThread.delete(threadId);
      } else {
        ctx.directMessagesByThread.set(threadId, next);
      }
    }

    io.to(`peer:${parts[1]}`).to(`peer:${parts[2]}`).emit('chat:message_deleted', {
      threadId,
      messageId,
    });
  });

  // Pin / Unpin Direct Message (single active pin per 1-to-1 thread)
  socket.on(
    'chat:pin_message',
    (payload: { threadId?: string; messageId?: string; pinned?: boolean }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const actorId = ctx.deviceIdBySocketId.get(socket.id);
      const threadId = sanitizeText(payload?.threadId, 140);
      const messageId = sanitizeText(payload?.messageId, 80);
      if (!actorId || !isDmParticipant(threadId, actorId) || !messageId) return;

      const parts = threadId.split(':');

      let nextPinned = typeof payload?.pinned === 'boolean' ? payload.pinned : true;
      const list = ctx.directMessagesByThread.get(threadId);
      if (list) {
        const target = list.find((m) => m.id === messageId);
        if (target && typeof payload?.pinned !== 'boolean') {
          nextPinned = !Boolean(target.pinned);
        }
        for (const m of list) {
          m.pinned = m.id === messageId ? nextPinned : false;
        }
      }

      io.to(`peer:${parts[1]}`).to(`peer:${parts[2]}`).emit('chat:message_pinned', {
        threadId,
        messageId,
        pinned: nextPinned,
      });
    }
  );

  // Two-way clean full 1-to-1 chat wipe (Telegram-style: both sides wiped cleanly)
  socket.on('chat:delete_thread', (payload: { threadId?: string; targetPeerId?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const actorId = ctx.deviceIdBySocketId.get(socket.id);
    if (!actorId) return;

    let threadId = sanitizeText(payload?.threadId, 140);
    if (!threadId) {
      const targetPeerId = sanitizeText(payload?.targetPeerId, 64);
      if (targetPeerId) {
        threadId = makeDirectThreadId(actorId, targetPeerId);
      }
    }
    if (!threadId || !threadId.startsWith('dm:')) return;

    const parts = threadId.split(':');
    if (parts.length !== 3 || (parts[1] !== actorId && parts[2] !== actorId)) return;

    const existingMsgs = ctx.directMessagesByThread.get(threadId);
    if (existingMsgs) {
      for (const m of existingMsgs) {
        if (m.fileTransfer?.id) cleanupStagedFile(ctx, m.fileTransfer.id);
      }
    }
    ctx.directMessagesByThread.delete(threadId);
    ctx.canvasStrokesByRoom.delete(threadId);

    io.to(`peer:${parts[1]}`).to(`peer:${parts[2]}`).emit('chat:thread_deleted', {
      threadId,
      peerIds: [parts[1], parts[2]],
    });
  });

  // Disconnect Cleanup
  socket.on('disconnect', () => {
    const deviceId = ctx.deviceIdBySocketId.get(socket.id);
    ctx.deviceIdBySocketId.delete(socket.id);
    ctx.pinVerifiedSockets.delete(socket.id);
    ctx.pinAttemptsBySocket.delete(socket.id);
    ctx.rateLimitsBySocket.delete(socket.id);
    if (ctx.hostSocketId === socket.id) {
      // Keep permanentHostDeviceId locked during temporary disconnect grace period.
      // Only select a new Host if the original Host permanently disconnects after HOST_GRACE_PERIOD_MS.
      ctx.hostSocketId = null;
      ctx.hostDisconnectedAt = Date.now();
      clearHostFailoverTimer();
      ctx.hostFailoverTimer = setTimeout(() => {
        if (ctx.hostSocketId === null && ctx.hostDisconnectedAt !== null) {
          releaseHostAndSelectNewIfEligible();
        }
      }, HOST_GRACE_PERIOD_MS);
    }
    if (!deviceId) return;

    io.emit('chat:typing', { fromPeerId: deviceId, isTyping: false });

    const peer = ctx.peersByDeviceId.get(deviceId);
    if (peer && peer.socketId === socket.id) {
      peer.online = false;
      peer.lastSeen = `Last seen ${formatNowClock()}`;
      ctx.peersByDeviceId.set(deviceId, peer);
      broadcastPeers();
    }
  });
}
