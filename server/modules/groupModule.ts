import crypto from 'crypto';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import {
  ACCENT_PALETTE,
  checkSocketRateLimit,
  cleanupStagedFile,
  emitToGroupMembers,
  formatNowClock,
  isGroupMember,
  isSocketAuthorized,
  isVerifiedHostSocket,
  sanitizeFilename,
  sanitizeSafeImageDataUrl,
  sanitizeText,
  ServerGroup,
  ServerGroupMessage,
  ServerStateContext,
  ServerWalkieTalkieFloor,
} from '../state.ts';

const MAX_GROUP_MESSAGES = 120;
const MAX_IMAGE_DATA_URL_BYTES = 6 * 1024 * 1024;
const MAX_GROUP_AVATAR_BYTES = 520 * 1024;
const MAX_WT_CHUNK_BASE64_LEN = 65536;
const WT_FLOOR_TIMEOUT_MS = 45 * 1000;

function sanitizeGroupAvatarUrl(raw: unknown): string | undefined {
  return sanitizeSafeImageDataUrl(raw, MAX_GROUP_AVATAR_BYTES, false);
}

function sanitizeImageDataUrl(raw: unknown): string | undefined {
  return sanitizeSafeImageDataUrl(raw, MAX_IMAGE_DATA_URL_BYTES, true);
}

function sanitizeMemberIds(raw: unknown, requiredId?: string): string[] {
  const set = new Set<string>();
  if (requiredId) set.add(requiredId);
  if (Array.isArray(raw)) {
    for (const item of raw.slice(0, 64)) {
      const id = sanitizeText(item, 64);
      if (id) set.add(id);
    }
  }
  return Array.from(set);
}

/**
 * Ensures a group exists in server RAM even if the server restarted and a client
 * is sending to a custom group restored from browser IndexedDB.
 */
function ensureGroupExists(
  io: SocketIOServer,
  ctx: ServerStateContext,
  groupId: string,
  actorId: string,
  fallbackName?: string,
  fallbackAccentColor?: string
): ServerGroup | null {
  const existing = ctx.groups.get(groupId);
  if (existing) return existing;
  if (!groupId || groupId.length > 64) return null;

  // Only allow restoring custom groups if triggered by the Host (non-hosts cannot spawn new groups)
  if (groupId !== 'group-broadcast' && actorId !== ctx.permanentHostDeviceId) {
    return null;
  }

  const requestedColor = sanitizeText(fallbackAccentColor, 16);
  const accentColor = /^#[0-9a-fA-F]{6}$/.test(requestedColor)
    ? requestedColor
    : ACCENT_PALETTE[ctx.groups.size % ACCENT_PALETTE.length];

  const restored: ServerGroup = {
    id: groupId,
    name: sanitizeText(fallbackName, 48) || 'Group Chat',
    description: '',
    accentColor,
    createdBy: actorId,
    createdAt: Date.now(),
    memberIds: [actorId],
  };

  ctx.groups.set(groupId, restored);
  if (!ctx.groupMessagesByGroupId.has(groupId)) {
    ctx.groupMessagesByGroupId.set(groupId, []);
  }
  emitToGroupMembers(io, ctx, restored, 'group:created', { group: restored });
  return restored;
}

export function registerGroupModule(
  io: SocketIOServer,
  socket: Socket,
  ctx: ServerStateContext
): void {
  const storeGroupMessage = (msg: ServerGroupMessage): boolean => {
    const list = ctx.groupMessagesByGroupId.get(msg.groupId) ?? [];
    if (list.some((m) => m.id === msg.id)) return false;
    list.push(msg);
    if (list.length > MAX_GROUP_MESSAGES) {
      list.splice(0, list.length - MAX_GROUP_MESSAGES);
    }
    ctx.groupMessagesByGroupId.set(msg.groupId, list);
    return true;
  };

  // Host-Only: Create a custom group room with selected memberIds and optional profile picture
  socket.on(
    'group:create',
    (payload: {
      id?: string;
      name?: string;
      description?: string;
      accentColor?: string;
      avatarUrl?: string;
      memberIds?: string[];
    }) => {
      if (!isVerifiedHostSocket(ctx, socket.id)) {
        socket.emit('group:error', {
          code: 'FORBIDDEN',
          message: 'Only the Host can create groups.',
        });
        return;
      }
      const creatorId = ctx.deviceIdBySocketId.get(socket.id);
      if (!creatorId) return;
      const creator = ctx.peersByDeviceId.get(creatorId);
      const name = sanitizeText(payload?.name, 48);
      if (!creator || !name) return;

      const id = sanitizeText(payload?.id, 64) || `group-${crypto.randomBytes(4).toString('hex')}`;
      if (ctx.groups.has(id)) return;

      const requestedColor = sanitizeText(payload?.accentColor, 16);
      const accentColor = /^#[0-9a-fA-F]{6}$/.test(requestedColor)
        ? requestedColor
        : ACCENT_PALETTE[ctx.groups.size % ACCENT_PALETTE.length];

      const memberIds = sanitizeMemberIds(payload?.memberIds, creator.id);
      const avatarUrl = sanitizeGroupAvatarUrl(payload?.avatarUrl);

      const group: ServerGroup = {
        id,
        name,
        description: sanitizeText(payload?.description, 120) || `${memberIds.length} members`,
        accentColor,
        avatarUrl,
        createdBy: creator.id,
        createdAt: Date.now(),
        memberIds,
      };

      ctx.groups.set(id, group);
      ctx.groupMessagesByGroupId.set(id, []);

      emitToGroupMembers(io, ctx, group, 'group:created', { group });
    }
  );

  // Host-Only: Update or remove a group's profile picture in real time
  socket.on(
    'group:update_avatar',
    (payload: {
      groupId?: string;
      avatarUrl?: string | null;
      groupName?: string;
      groupAccentColor?: string;
    }) => {
      if (!isVerifiedHostSocket(ctx, socket.id)) {
        socket.emit('group:error', {
          code: 'FORBIDDEN',
          message: 'Only the Host can manage groups.',
        });
        return;
      }
      const actorId = ctx.deviceIdBySocketId.get(socket.id);
      const groupId = sanitizeText(payload?.groupId, 64);
      if (!actorId || !groupId) return;
      const group = ensureGroupExists(
        io,
        ctx,
        groupId,
        actorId,
        payload?.groupName,
        payload?.groupAccentColor
      );
      if (!group) return;

      if (payload?.avatarUrl === null || payload?.avatarUrl === '') {
        delete group.avatarUrl;
      } else {
        const cleanUrl = sanitizeGroupAvatarUrl(payload?.avatarUrl);
        if (!cleanUrl) return;
        group.avatarUrl = cleanUrl;
      }

      ctx.groups.set(groupId, group);
      emitToGroupMembers(io, ctx, group, 'group:updated', { group });
    }
  );

  // Host-Only: Add more members to an existing group
  socket.on(
    'group:add_members',
    (payload: {
      groupId?: string;
      memberIds?: string[];
      groupName?: string;
      groupAccentColor?: string;
    }) => {
      if (!isVerifiedHostSocket(ctx, socket.id)) {
        socket.emit('group:error', {
          code: 'FORBIDDEN',
          message: 'Only the Host can add group members.',
        });
        return;
      }
      const actorId = ctx.deviceIdBySocketId.get(socket.id);
      const groupId = sanitizeText(payload?.groupId, 64);
      if (!actorId || !groupId) return;
      const group = ensureGroupExists(
        io,
        ctx,
        groupId,
        actorId,
        payload?.groupName,
        payload?.groupAccentColor
      );
      if (!group) return;

      const existing = group.memberIds ?? [actorId];
      const merged = sanitizeMemberIds([...existing, ...(payload?.memberIds ?? [])], actorId);
      group.memberIds = merged;
      const leftSet = ctx.groupLeftMembersByGroupId.get(groupId);
      if (leftSet) {
        for (const mid of merged) leftSet.delete(mid);
      }
      ctx.groups.set(groupId, group);

      emitToGroupMembers(io, ctx, group, 'group:updated', { group });
    }
  );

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

  // Group Text Message
  socket.on(
    'group:send_text',
    (payload: {
      id?: string;
      groupId?: string;
      text?: string;
      groupName?: string;
      groupAccentColor?: string;
      replyTo?: { id?: string; senderId?: string; senderName?: string; text?: string };
      forwarded?: boolean;
    }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      if (!checkSocketRateLimit(ctx, socket.id, 'group:send_text', 30, 10000)) return;
      const senderId = ctx.deviceIdBySocketId.get(socket.id);
      if (!senderId) {
        socket.emit('peer:reregister_required', { reason: 'unregistered' });
        return;
      }
      const sender = ctx.peersByDeviceId.get(senderId);
      const groupId = sanitizeText(payload?.groupId, 64);
      const text = sanitizeText(payload?.text, 4000);
      if (!sender || !groupId || !text) return;

      const group = ensureGroupExists(
        io,
        ctx,
        groupId,
        senderId,
        payload?.groupName,
        payload?.groupAccentColor
      );
      if (!group || !isGroupMember(ctx, group, senderId)) return;

      const replyTo = sanitizeReplyPreview(payload?.replyTo);
      const msg: ServerGroupMessage = {
        id: sanitizeText(payload?.id, 80) || `gmsg-${crypto.randomUUID()}`,
        groupId,
        senderId,
        senderName: sender.name,
        senderColor: sender.accentColor,
        text,
        timestamp: formatNowClock(),
        createdAt: Date.now(),
        ...(replyTo ? { replyTo } : {}),
        ...(payload?.forwarded ? { forwarded: true } : {}),
      };

      if (!storeGroupMessage(msg)) {
        const existing = ctx.groupMessagesByGroupId.get(groupId)?.find((m) => m.id === msg.id);
        if (existing) socket.emit('group:message', existing);
        return;
      }
      emitToGroupMembers(io, ctx, group, 'group:message', msg);
    }
  );

  // Group Inline Image Sharing
  socket.on(
    'group:send_image',
    (payload: {
      id?: string;
      groupId?: string;
      imageDataUrl?: string;
      imageName?: string;
      caption?: string;
      groupName?: string;
      groupAccentColor?: string;
      replyTo?: { id?: string; senderId?: string; senderName?: string; text?: string };
      forwarded?: boolean;
    }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      if (!checkSocketRateLimit(ctx, socket.id, 'group:send_image', 10, 15000)) return;
      const senderId = ctx.deviceIdBySocketId.get(socket.id);
      if (!senderId) return;
      const sender = ctx.peersByDeviceId.get(senderId);
      const groupId = sanitizeText(payload?.groupId, 64);
      const imageDataUrl = sanitizeImageDataUrl(payload?.imageDataUrl);
      if (!sender || !groupId || !imageDataUrl) return;

      const group = ensureGroupExists(
        io,
        ctx,
        groupId,
        senderId,
        payload?.groupName,
        payload?.groupAccentColor
      );
      if (!group || !isGroupMember(ctx, group, senderId)) return;

      const replyTo = sanitizeReplyPreview(payload?.replyTo);
      const msg: ServerGroupMessage = {
        id: sanitizeText(payload?.id, 80) || `gimg-${crypto.randomUUID()}`,
        groupId,
        senderId,
        senderName: sender.name,
        senderColor: sender.accentColor,
        text: sanitizeText(payload?.caption, 400) || undefined,
        imageDataUrl,
        imageName: sanitizeFilename(payload?.imageName || 'photo.jpg'),
        timestamp: formatNowClock(),
        createdAt: Date.now(),
        ...(replyTo ? { replyTo } : {}),
        ...(payload?.forwarded ? { forwarded: true } : {}),
      };

      if (!storeGroupMessage(msg)) {
        const existing = ctx.groupMessagesByGroupId.get(groupId)?.find((m) => m.id === msg.id);
        if (existing) socket.emit('group:message', existing);
        return;
      }
      emitToGroupMembers(io, ctx, group, 'group:message', msg);
    }
  );

  // Group Push-to-Talk Walkie-Talkie Audio Broadcast
  socket.on(
    'group:send_ptt',
    (payload: {
      id?: string;
      groupId?: string;
      durationSec?: number;
      mimeType?: string;
      waveform?: number[];
      audioBuffer?: ArrayBuffer | Buffer;
      audioBase64?: string;
      groupName?: string;
      groupAccentColor?: string;
      replyTo?: { id?: string; senderId?: string; senderName?: string; text?: string };
      forwarded?: boolean;
    }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      if (!checkSocketRateLimit(ctx, socket.id, 'group:send_ptt', 12, 15000)) return;
      const senderId = ctx.deviceIdBySocketId.get(socket.id);
      if (!senderId) return;
      const sender = ctx.peersByDeviceId.get(senderId);
      const groupId = sanitizeText(payload?.groupId, 64);
      if (!sender || !groupId || (!payload?.audioBuffer && !payload?.audioBase64)) return;

      const group = ensureGroupExists(
        io,
        ctx,
        groupId,
        senderId,
        payload?.groupName,
        payload?.groupAccentColor
      );
      if (!group || !isGroupMember(ctx, group, senderId)) return;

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
      const msg: ServerGroupMessage = {
        id: sanitizeText(payload.id, 80) || `gptt-${crypto.randomUUID()}`,
        groupId,
        senderId,
        senderName: sender.name,
        senderColor: sender.accentColor,
        timestamp: formatNowClock(),
        createdAt: Date.now(),
        voiceNote: {
          durationSec: Math.max(1, Math.min(120, Math.round(Number(payload.durationSec) || 2))),
          mimeType: safeMime,
          waveform,
          audioBase64: buf.toString('base64'),
        },
        ...(replyTo ? { replyTo } : {}),
        ...(payload?.forwarded ? { forwarded: true } : {}),
      };

      if (!storeGroupMessage(msg)) {
        const existing = ctx.groupMessagesByGroupId.get(groupId)?.find((m) => m.id === msg.id);
        if (existing) socket.emit('group:ptt_receive', existing);
        return;
      }
      emitToGroupMembers(io, ctx, group, 'group:ptt_receive', msg);
    }
  );

  // Group Message Emoji Reaction Toggle (works for both RAM & IndexedDB-hydrated messages)
  socket.on(
    'group:react',
    (payload: { groupId?: string; messageId?: string; emoji?: string }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const actorId = ctx.deviceIdBySocketId.get(socket.id);
      const groupId = sanitizeText(payload?.groupId, 64);
      const messageId = sanitizeText(payload?.messageId, 80);
      const emoji = sanitizeText(payload?.emoji, 16);
      if (!actorId || !groupId || !messageId || !emoji) return;

      const group = ctx.groups.get(groupId);
      if (!group || !isGroupMember(ctx, group, actorId)) return;

      const list = ctx.groupMessagesByGroupId.get(groupId);
      const msg = list?.find((m) => m.id === messageId);

      if (msg) {
        const reactions = { ...(msg.reactions ?? {}) };
        if (reactions[actorId] === emoji) {
          delete reactions[actorId];
        } else {
          reactions[actorId] = emoji;
        }
        msg.reactions = reactions;

        emitToGroupMembers(io, ctx, group, 'group:reaction_updated', {
          groupId,
          messageId,
          actorId,
          emoji,
          reactions,
        });
      } else {
        emitToGroupMembers(io, ctx, group, 'group:reaction_updated', {
          groupId,
          messageId,
          actorId,
          emoji,
          toggleOnly: true,
        });
      }
    }
  );

  // Clean Group Message Delete (sender or verified Host only)
  socket.on('group:delete_message', (payload: { groupId?: string; messageId?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const actorId = ctx.deviceIdBySocketId.get(socket.id);
    const groupId = sanitizeText(payload?.groupId, 64);
    const messageId = sanitizeText(payload?.messageId, 80);
    if (!actorId || !groupId || !messageId) return;

    const group = ctx.groups.get(groupId);
    if (!group || !isGroupMember(ctx, group, actorId)) return;

    const list = ctx.groupMessagesByGroupId.get(groupId);
    const target = list?.find((m) => m.id === messageId);
    if (target && target.senderId !== actorId && !isVerifiedHostSocket(ctx, socket.id)) {
      return;
    }
    if (target?.fileTransfer?.id) {
      cleanupStagedFile(ctx, target.fileTransfer.id);
    }
    if (list) {
      ctx.groupMessagesByGroupId.set(
        groupId,
        list.filter((m) => m.id !== messageId)
      );
    }

    emitToGroupMembers(io, ctx, group, 'group:message_deleted', {
      groupId,
      messageId,
    });
  });

  // Pin / Unpin Group Message (single active pin per group)
  socket.on(
    'group:pin_message',
    (payload: { groupId?: string; messageId?: string; pinned?: boolean }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const actorId = ctx.deviceIdBySocketId.get(socket.id);
      const groupId = sanitizeText(payload?.groupId, 64);
      const messageId = sanitizeText(payload?.messageId, 80);
      if (!actorId || !groupId || !messageId) return;

      const group = ctx.groups.get(groupId);
      if (!group || !isGroupMember(ctx, group, actorId)) return;

      let nextPinned = typeof payload?.pinned === 'boolean' ? payload.pinned : true;
      const list = ctx.groupMessagesByGroupId.get(groupId);
      if (list) {
        const target = list.find((m) => m.id === messageId);
        if (target && typeof payload?.pinned !== 'boolean') {
          nextPinned = !Boolean(target.pinned);
        }
        for (const m of list) {
          m.pinned = m.id === messageId ? nextPinned : false;
        }
      }

      emitToGroupMembers(io, ctx, group, 'group:message_pinned', {
        groupId,
        messageId,
        pinned: nextPinned,
      });
    }
  );

  // Leave Group
  socket.on('group:leave', (payload: { groupId?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const actorId = ctx.deviceIdBySocketId.get(socket.id);
    const groupId = sanitizeText(payload?.groupId, 64);
    if (!actorId || !groupId) return;

    let leftSet = ctx.groupLeftMembersByGroupId.get(groupId);
    if (!leftSet) {
      leftSet = new Set<string>();
      ctx.groupLeftMembersByGroupId.set(groupId, leftSet);
    }
    leftSet.add(actorId);

    const group = ctx.groups.get(groupId);
    if (group) {
      if (Array.isArray(group.memberIds)) {
        group.memberIds = group.memberIds.filter((id) => id !== actorId);
        if (!group.pinned) {
          group.description = `${group.memberIds.length} members`;
        }
      }
      ctx.groups.set(groupId, group);
      emitToGroupMembers(io, ctx, group, 'group:updated', { group }, socket.id);
    }

    io.to(`peer:${actorId}`).emit('group:left', {
      groupId,
      peerId: actorId,
    });
  });

  // --- Real-Time Group Walkie-Talkie (Half-Duplex Floor Control + Live PCM Relay) ---
  socket.on('group:wt_start', (payload: { groupId?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const speakerId = ctx.deviceIdBySocketId.get(socket.id);
    const groupId = sanitizeText(payload?.groupId, 64);
    if (!speakerId || !groupId) return;
    const group = ctx.groups.get(groupId);
    if (!group || !isGroupMember(ctx, group, speakerId)) return;
    const speaker = ctx.peersByDeviceId.get(speakerId);
    if (!speaker) return;

    const now = Date.now();
    const existing = ctx.walkieFloorByGroup.get(groupId);
    if (
      existing &&
      existing.speakerId !== speakerId &&
      now - existing.lastActivityAt < WT_FLOOR_TIMEOUT_MS
    ) {
      // Floor is busy — inform requester of current active speaker
      socket.emit('group:wt_state', {
        groupId,
        activeSpeakerId: existing.speakerId,
        activeSpeakerName: existing.speakerName,
        activeSpeakerColor: existing.speakerColor,
        startedAt: existing.startedAt,
      });
      return;
    }

    const floor: ServerWalkieTalkieFloor = {
      speakerId,
      speakerName: speaker.name,
      speakerColor: speaker.accentColor,
      startedAt: now,
      lastActivityAt: now,
    };
    ctx.walkieFloorByGroup.set(groupId, floor);

    emitToGroupMembers(io, ctx, group, 'group:wt_state', {
      groupId,
      activeSpeakerId: floor.speakerId,
      activeSpeakerName: floor.speakerName,
      activeSpeakerColor: floor.speakerColor,
      startedAt: floor.startedAt,
    });
  });

  socket.on(
    'group:wt_chunk',
    (payload: {
      groupId?: string;
      pcmBase64?: string;
      sampleRate?: number;
      level?: number;
    }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const speakerId = ctx.deviceIdBySocketId.get(socket.id);
      const groupId = sanitizeText(payload?.groupId, 64);
      const pcmBase64 = typeof payload?.pcmBase64 === 'string' ? payload.pcmBase64 : '';
      if (!speakerId || !groupId || !pcmBase64 || pcmBase64.length > MAX_WT_CHUNK_BASE64_LEN) {
        return;
      }
      const group = ctx.groups.get(groupId);
      if (!group || !isGroupMember(ctx, group, speakerId)) return;

      const floor = ctx.walkieFloorByGroup.get(groupId);
      if (!floor || floor.speakerId !== speakerId) return;
      floor.lastActivityAt = Date.now();

      const sampleRate = Math.max(8000, Math.min(48000, Number(payload?.sampleRate) || 16000));
      const level = Math.max(0.1, Math.min(1, Number(payload?.level) || 0.35));

      emitToGroupMembers(
        io,
        ctx,
        group,
        'group:wt_chunk',
        {
          groupId,
          speakerId,
          speakerName: floor.speakerName,
          pcmBase64,
          sampleRate,
          level,
        },
        socket.id
      );
    }
  );

  socket.on('group:wt_stop', (payload: { groupId?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const speakerId = ctx.deviceIdBySocketId.get(socket.id);
    const groupId = sanitizeText(payload?.groupId, 64);
    if (!speakerId || !groupId) return;

    const floor = ctx.walkieFloorByGroup.get(groupId);
    if (floor && floor.speakerId === speakerId) {
      ctx.walkieFloorByGroup.delete(groupId);
      const group = ctx.groups.get(groupId);
      if (group) {
        emitToGroupMembers(io, ctx, group, 'group:wt_state', {
          groupId,
          activeSpeakerId: null,
        });
      }
    }
  });

  // Release any held Walkie-Talkie channel floor cleanly on disconnect
  socket.on('disconnect', () => {
    const speakerId = ctx.deviceIdBySocketId.get(socket.id);
    if (!speakerId) return;
    for (const [gid, floor] of ctx.walkieFloorByGroup.entries()) {
      if (floor.speakerId === speakerId) {
        ctx.walkieFloorByGroup.delete(gid);
        const group = ctx.groups.get(gid);
        if (group) {
          emitToGroupMembers(io, ctx, group, 'group:wt_state', {
            groupId: gid,
            activeSpeakerId: null,
          });
        }
      }
    }
  });
}
