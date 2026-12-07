import crypto from 'crypto';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import {
  isSocketAuthorized,
  sanitizeText,
  type ServerGroupCallParticipant,
  type ServerGroupCallRoom,
  type ServerStateContext,
} from '../state.ts';

export const MAX_GROUP_CALL_PARTICIPANTS = 12;
const MAX_SCREEN_FRAME_LENGTH = 550 * 1024;

export interface GroupCallRoomPayload {
  callId: string;
  groupId: string;
  groupName: string;
  startedBy: string;
  startedByName: string;
  startedAt: number;
  participants: ServerGroupCallParticipant[];
}

export function serializeGroupCallRoom(room: ServerGroupCallRoom): GroupCallRoomPayload {
  return {
    callId: room.callId,
    groupId: room.groupId,
    groupName: room.groupName,
    startedBy: room.startedBy,
    startedByName: room.startedByName,
    startedAt: room.startedAt,
    participants: Array.from(room.participants.values()).sort((a, b) => a.joinedAt - b.joinedAt),
  };
}

function getAllActiveRooms(ctx: ServerStateContext): GroupCallRoomPayload[] {
  const rooms: GroupCallRoomPayload[] = [];
  for (const room of ctx.groupCalls.values()) {
    if (room.participants.size > 0) {
      rooms.push(serializeGroupCallRoom(room));
    }
  }
  return rooms;
}

/**
 * Authoritative multi-user Group Video Call (Google Meet / Zoom style) signaling & room state.
 * Supports 6-8+ concurrent peers smoothly via server-coordinated WebRTC mesh signaling.
 */
export function registerGroupCallModule(
  io: SocketIOServer,
  socket: Socket,
  ctx: ServerStateContext
): void {
  let boundPeerId: string | null = null;

  const removePeerFromRoom = (groupId: string, peerId: string) => {
    const room = ctx.groupCalls.get(groupId);
    if (!room || !room.participants.has(peerId)) return;

    room.participants.delete(peerId);

    // Notify remaining participants immediately so they tear down that RTCPeerConnection
    for (const remainingPeerId of room.participants.keys()) {
      io.to(`peer:${remainingPeerId}`).emit('gcall:peer_left', {
        groupId,
        callId: room.callId,
        peerId,
      });
    }

    if (room.participants.size === 0) {
      ctx.groupCalls.delete(groupId);
      io.to('room:groups').emit('gcall:ended', {
        groupId,
        callId: room.callId,
      });
    } else {
      io.to('room:groups').emit('gcall:room_updated', {
        room: serializeGroupCallRoom(room),
        isNew: false,
        leftPeerId: peerId,
      });
    }
  };

  // Sync all active group calls on initial connect / reconnect
  socket.on('gcall:sync_request', () => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    socket.emit('gcall:rooms_sync', {
      rooms: getAllActiveRooms(ctx),
    });
  });

  // Create or join a group call (any registered user can start or join)
  socket.on(
    'gcall:join',
    (
      payload: {
        groupId?: string;
        groupName?: string;
        muted?: boolean;
        videoEnabled?: boolean;
        handRaised?: boolean;
      },
      ack?: (response: { ok: boolean; error?: string; room?: GroupCallRoomPayload }) => void
    ) => {
      if (!isSocketAuthorized(ctx, socket.id)) {
        ack?.({ ok: false, error: 'Not authorized' });
        return;
      }
      const peerId = ctx.deviceIdBySocketId.get(socket.id);
      const peer = peerId ? ctx.peersByDeviceId.get(peerId) : undefined;
      const groupId = sanitizeText(payload?.groupId, 64);
      if (!peerId || !peer || !groupId) {
        ack?.({ ok: false, error: 'Invalid group call request' });
        return;
      }

      // Ensure peer leaves any other group call they were previously in
      for (const existingGroupId of Array.from(ctx.groupCalls.keys())) {
        if (existingGroupId !== groupId && ctx.groupCalls.get(existingGroupId)?.participants.has(peerId)) {
          removePeerFromRoom(existingGroupId, peerId);
        }
      }

      let room = ctx.groupCalls.get(groupId);
      let isNew = false;

      if (!room) {
        const storedGroup = ctx.groups.get(groupId);
        const resolvedGroupName =
          storedGroup?.name || sanitizeText(payload?.groupName, 48) || 'Hangout';
        room = {
          callId: `gcall-${crypto.randomBytes(5).toString('hex')}`,
          groupId,
          groupName: resolvedGroupName,
          startedBy: peer.id,
          startedByName: peer.name,
          startedAt: Date.now(),
          participants: new Map(),
        };
        ctx.groupCalls.set(groupId, room);
        isNew = true;
      }

      const alreadyInRoom = room.participants.has(peerId);
      if (!alreadyInRoom && room.participants.size >= MAX_GROUP_CALL_PARTICIPANTS) {
        ack?.({
          ok: false,
          error: `Group call is full (max ${MAX_GROUP_CALL_PARTICIPANTS} participants).`,
        });
        return;
      }

      const existingEntry = room.participants.get(peerId);
      const participant: ServerGroupCallParticipant = {
        peerId: peer.id,
        name: peer.name,
        initials: peer.initials,
        accentColor: peer.accentColor,
        avatarUrl: peer.avatarUrl,
        muted: Boolean(payload?.muted),
        videoEnabled: payload?.videoEnabled !== false,
        screenSharing: existingEntry?.screenSharing ?? false,
        handRaised: Boolean(payload?.handRaised),
        joinedAt: existingEntry?.joinedAt ?? Date.now(),
      };

      room.participants.set(peerId, participant);
      boundPeerId = peerId;
      const snapshot = serializeGroupCallRoom(room);

      io.to('room:groups').emit('gcall:room_updated', {
        room: snapshot,
        isNew,
        joinedPeerId: peerId,
      });

      ack?.({ ok: true, room: snapshot });
    }
  );

  // Leave active group call
  socket.on('gcall:leave', (payload: { groupId?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const peerId = ctx.deviceIdBySocketId.get(socket.id);
    if (!peerId) return;
    const groupId = sanitizeText(payload?.groupId, 64);
    if (groupId) {
      removePeerFromRoom(groupId, peerId);
    } else {
      for (const gid of Array.from(ctx.groupCalls.keys())) {
        if (ctx.groupCalls.get(gid)?.participants.has(peerId)) {
          removePeerFromRoom(gid, peerId);
        }
      }
    }
  });

  // Update local mute / camera / screen-share / hand-raised status
  socket.on(
    'gcall:media_state',
    (payload: {
      groupId?: string;
      muted?: boolean;
      videoEnabled?: boolean;
      screenSharing?: boolean;
      handRaised?: boolean;
    }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const peerId = ctx.deviceIdBySocketId.get(socket.id);
      const groupId = sanitizeText(payload?.groupId, 64);
      if (!peerId || !groupId) return;

      const room = ctx.groupCalls.get(groupId);
      const participant = room?.participants.get(peerId);
      if (!room || !participant) return;

      if (typeof payload?.muted === 'boolean') participant.muted = payload.muted;
      if (typeof payload?.videoEnabled === 'boolean') participant.videoEnabled = payload.videoEnabled;
      if (typeof payload?.screenSharing === 'boolean') {
        participant.screenSharing = payload.screenSharing;
      }
      if (typeof payload?.handRaised === 'boolean') participant.handRaised = payload.handRaised;

      io.to('room:groups').emit('gcall:room_updated', {
        room: serializeGroupCallRoom(room),
        isNew: false,
      });
    }
  );

  // Targeted WebRTC mesh SDP Offer relay
  socket.on(
    'gcall:offer',
    (payload: { groupId?: string; targetPeerId?: string; sdp?: unknown }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const fromId = ctx.deviceIdBySocketId.get(socket.id);
      const groupId = sanitizeText(payload?.groupId, 64);
      const targetId = sanitizeText(payload?.targetPeerId, 64);
      if (!fromId || !groupId || !targetId || !payload?.sdp) return;

      const room = ctx.groupCalls.get(groupId);
      if (!room || !room.participants.has(fromId) || !room.participants.has(targetId)) return;

      io.to(`peer:${targetId}`).emit('gcall:offer', {
        groupId,
        fromPeerId: fromId,
        sdp: payload.sdp,
      });
    }
  );

  // Targeted WebRTC mesh SDP Answer relay
  socket.on(
    'gcall:answer',
    (payload: { groupId?: string; targetPeerId?: string; sdp?: unknown }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const fromId = ctx.deviceIdBySocketId.get(socket.id);
      const groupId = sanitizeText(payload?.groupId, 64);
      const targetId = sanitizeText(payload?.targetPeerId, 64);
      if (!fromId || !groupId || !targetId || !payload?.sdp) return;

      const room = ctx.groupCalls.get(groupId);
      if (!room || !room.participants.has(fromId) || !room.participants.has(targetId)) return;

      io.to(`peer:${targetId}`).emit('gcall:answer', {
        groupId,
        fromPeerId: fromId,
        sdp: payload.sdp,
      });
    }
  );

  // Targeted WebRTC mesh ICE Candidate relay
  socket.on(
    'gcall:ice',
    (payload: { groupId?: string; targetPeerId?: string; candidate?: unknown }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const fromId = ctx.deviceIdBySocketId.get(socket.id);
      const groupId = sanitizeText(payload?.groupId, 64);
      const targetId = sanitizeText(payload?.targetPeerId, 64);
      if (!fromId || !groupId || !targetId || !payload?.candidate) return;

      const room = ctx.groupCalls.get(groupId);
      if (!room || !room.participants.has(fromId) || !room.participants.has(targetId)) return;

      io.to(`peer:${targetId}`).emit('gcall:ice', {
        groupId,
        fromPeerId: fromId,
        candidate: payload.candidate,
      });
    }
  );

  // Android Native MediaProjection JPEG screen-share frame broadcast to active call participants
  socket.on(
    'gcall:screen_frame',
    (payload: { groupId?: string; dataUrl?: string; width?: number; height?: number }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const fromId = ctx.deviceIdBySocketId.get(socket.id);
      const groupId = sanitizeText(payload?.groupId, 64);
      const dataUrl = typeof payload?.dataUrl === 'string' ? payload.dataUrl : '';
      if (!fromId || !groupId) return;
      if (!dataUrl.startsWith('data:image/jpeg;base64,') || dataUrl.length > MAX_SCREEN_FRAME_LENGTH) {
        return;
      }

      const room = ctx.groupCalls.get(groupId);
      if (!room || !room.participants.has(fromId)) return;

      for (const peerId of room.participants.keys()) {
        if (peerId === fromId) continue;
        io.to(`peer:${peerId}`).emit('gcall:screen_frame', {
          groupId,
          fromPeerId: fromId,
          dataUrl,
          width: typeof payload?.width === 'number' ? payload.width : undefined,
          height: typeof payload?.height === 'number' ? payload.height : undefined,
        });
      }
    }
  );

  // Automatic cleanup when a participant's socket disconnects
  socket.on('disconnect', () => {
    const peerId = ctx.deviceIdBySocketId.get(socket.id) ?? boundPeerId;
    if (!peerId) return;
    // Only remove if this socket is still the active socket for that peer
    const peer = ctx.peersByDeviceId.get(peerId);
    if (peer && peer.socketId && peer.socketId !== socket.id) return;

    for (const gid of Array.from(ctx.groupCalls.keys())) {
      if (ctx.groupCalls.get(gid)?.participants.has(peerId)) {
        removePeerFromRoom(gid, peerId);
      }
    }
  });
}
