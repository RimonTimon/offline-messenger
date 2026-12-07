import crypto from 'crypto';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import {
  canAccessTransfer,
  cleanupStagedFile,
  emitToGroupMembers,
  formatNowClock,
  isGroupMember,
  isSocketAuthorized,
  makeDirectThreadId,
  sanitizeFilename,
  sanitizeText,
  ServerDirectMessage,
  ServerFileTransferMeta,
  ServerGroupMessage,
  ServerStateContext,
} from '../state.ts';

const MAX_DM_HISTORY = 120;
const MAX_GROUP_HISTORY = 120;
const VALID_CATEGORIES = new Set(['archive', 'video', 'map', 'document', 'firmware', 'image']);

function resolveCategory(raw: unknown): ServerFileTransferMeta['category'] {
  const val = String(raw || '');
  return VALID_CATEGORIES.has(val) ? (val as ServerFileTransferMeta['category']) : 'document';
}

function storeDirectFileMessage(ctx: ServerStateContext, threadId: string, msg: ServerDirectMessage): void {
  const list = ctx.directMessagesByThread.get(threadId) ?? [];
  if (!list.some((m) => m.id === msg.id)) {
    list.push(msg);
    if (list.length > MAX_DM_HISTORY) {
      list.splice(0, list.length - MAX_DM_HISTORY);
    }
    ctx.directMessagesByThread.set(threadId, list);
  }
}

function storeGroupFileMessage(ctx: ServerStateContext, groupId: string, msg: ServerGroupMessage): void {
  const list = ctx.groupMessagesByGroupId.get(groupId) ?? [];
  if (!list.some((m) => m.id === msg.id)) {
    list.push(msg);
    if (list.length > MAX_GROUP_HISTORY) {
      list.splice(0, list.length - MAX_GROUP_HISTORY);
    }
    ctx.groupMessagesByGroupId.set(groupId, list);
  }
}

function patchStoredTransferMeta(ctx: ServerStateContext, meta: ServerFileTransferMeta): void {
  if (meta.targetGroupId) {
    const groupMsgs = ctx.groupMessagesByGroupId.get(meta.targetGroupId);
    const targetMsg = groupMsgs?.find((m) => m.fileTransfer?.id === meta.id);
    if (targetMsg && targetMsg.fileTransfer) {
      targetMsg.fileTransfer = { ...meta };
    }
  } else if (meta.targetThreadId) {
    const threadMsgs = ctx.directMessagesByThread.get(meta.targetThreadId);
    const targetMsg = threadMsgs?.find((m) => m.fileTransfer?.id === meta.id);
    if (targetMsg && targetMsg.fileTransfer) {
      targetMsg.fileTransfer = { ...meta };
    }
  }
}

function emitTransferEvent(
  io: SocketIOServer,
  ctx: ServerStateContext,
  transfer: ServerFileTransferMeta,
  event: string,
  payload: unknown,
  excludeSocket?: Socket
): void {
  if (transfer.targetGroupId) {
    const group = ctx.groups.get(transfer.targetGroupId);
    if (!group) return;
    emitToGroupMembers(io, ctx, group, event, payload, excludeSocket?.id);
    return;
  }
  if (transfer.targetThreadId) {
    const parts = transfer.targetThreadId.split(':');
    if (parts.length === 3) {
      if (excludeSocket) {
        const otherId = parts[1] === transfer.senderDeviceId ? parts[2] : parts[1];
        if (otherId) {
          excludeSocket.to(`peer:${otherId}`).emit(event, payload);
        }
      } else {
        io.to(`peer:${parts[1]}`).to(`peer:${parts[2]}`).emit(event, payload);
      }
    }
  }
}

export function registerFileModule(
  io: SocketIOServer,
  socket: Socket,
  ctx: ServerStateContext
): void {
  // Initiate a chunked file transfer (supports both 1-to-1 DMs and Groups/Hangout)
  socket.on(
    'file:init',
    (payload: {
      transferId?: string;
      messageId?: string;
      targetPeerId?: string;
      targetGroupId?: string;
      name?: string;
      mimeType?: string;
      sizeBytes?: number;
      totalChunks?: number;
      chunkSize?: number;
      category?: ServerFileTransferMeta['category'];
    }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const senderId = ctx.deviceIdBySocketId.get(socket.id);
      if (!senderId) return;
      const sender = ctx.peersByDeviceId.get(senderId);
      const targetPeerId = sanitizeText(payload?.targetPeerId, 64);
      const targetGroupId = sanitizeText(payload?.targetGroupId, 64);
      if (!sender || (!targetPeerId && !targetGroupId)) return;

      if (targetGroupId) {
        const group = ctx.groups.get(targetGroupId);
        if (!group || !isGroupMember(ctx, group, senderId)) return;
      }

      const transferId = sanitizeText(payload?.transferId, 80) || `ft-${crypto.randomUUID()}`;
      const sizeBytes = Math.max(1, Number(payload?.sizeBytes) || 1);
      const chunkSize = Math.min(
        4 * 1024 * 1024,
        Math.max(64 * 1024, Number(payload?.chunkSize) || 1024 * 1024)
      );
      const totalChunks = Math.max(1, Number(payload?.totalChunks) || Math.ceil(sizeBytes / chunkSize));
      const threadId = targetGroupId ? '' : makeDirectThreadId(senderId, targetPeerId);

      const meta: ServerFileTransferMeta = {
        id: transferId,
        name: sanitizeFilename(payload?.name),
        mimeType: sanitizeText(payload?.mimeType, 120) || 'application/octet-stream',
        sizeBytes,
        sizeMB: Number((sizeBytes / (1024 * 1024)).toFixed(2)),
        totalChunks,
        chunkSize,
        receivedChunks: 0,
        transferredMB: 0,
        speedMBps: 0,
        status: 'transferring',
        category: resolveCategory(payload?.category),
        senderDeviceId: senderId,
        targetThreadId: threadId,
        ...(targetGroupId ? { targetGroupId } : {}),
        relayMode: 'chunked',
      };

      ctx.activeTransfers.set(transferId, meta);

      if (targetGroupId) {
        const group = ctx.groups.get(targetGroupId)!;
        const groupMsg: ServerGroupMessage = {
          id: sanitizeText(payload?.messageId, 80) || `gmsg-ft-${transferId}`,
          groupId: targetGroupId,
          senderId,
          senderName: sender.name,
          senderColor: sender.accentColor,
          timestamp: formatNowClock(),
          createdAt: Date.now(),
          fileTransfer: meta,
        };
        storeGroupFileMessage(ctx, targetGroupId, groupMsg);
        emitToGroupMembers(io, ctx, group, 'file:offered', {
          scope: 'group',
          groupMessage: groupMsg,
          meta,
        });
      } else {
        const msg: ServerDirectMessage = {
          id: sanitizeText(payload?.messageId, 80) || `msg-ft-${transferId}`,
          threadId,
          senderId,
          senderName: sender.name,
          timestamp: formatNowClock(),
          createdAt: Date.now(),
          status: 'delivered',
          fileTransfer: meta,
        };
        storeDirectFileMessage(ctx, threadId, msg);
        io.to(`peer:${senderId}`).to(`peer:${targetPeerId}`).emit('file:offered', {
          scope: 'dm',
          message: msg,
          meta,
        });
      }
    }
  );

  // Initiate a high-speed disk-backed HTTP streaming file transfer (DM or Group/Hangout)
  socket.on(
    'file:http_init',
    (
      payload: {
        transferId?: string;
        messageId?: string;
        targetPeerId?: string;
        targetGroupId?: string;
        name?: string;
        mimeType?: string;
        sizeBytes?: number;
        category?: ServerFileTransferMeta['category'];
      },
      ack?: (res: { ok: boolean; transferId?: string; error?: string }) => void
    ) => {
      if (!isSocketAuthorized(ctx, socket.id)) {
        ack?.({ ok: false, error: 'Unauthorized' });
        return;
      }
      const senderId = ctx.deviceIdBySocketId.get(socket.id);
      if (!senderId) {
        ack?.({ ok: false, error: 'Unregistered peer' });
        return;
      }
      const sender = ctx.peersByDeviceId.get(senderId);
      const targetPeerId = sanitizeText(payload?.targetPeerId, 64);
      const targetGroupId = sanitizeText(payload?.targetGroupId, 64);
      if (!sender || (!targetPeerId && !targetGroupId)) {
        ack?.({ ok: false, error: 'Invalid target' });
        return;
      }

      if (targetGroupId) {
        const group = ctx.groups.get(targetGroupId);
        if (!group || !isGroupMember(ctx, group, senderId)) {
          ack?.({ ok: false, error: 'Not a group member' });
          return;
        }
      }

      const transferId = sanitizeText(payload?.transferId, 80) || `ft-${crypto.randomUUID()}`;
      const sizeBytes = Math.max(1, Number(payload?.sizeBytes) || 1);
      const threadId = targetGroupId ? '' : makeDirectThreadId(senderId, targetPeerId);

      const meta: ServerFileTransferMeta = {
        id: transferId,
        name: sanitizeFilename(payload?.name),
        mimeType: sanitizeText(payload?.mimeType, 120) || 'application/octet-stream',
        sizeBytes,
        sizeMB: Number((sizeBytes / (1024 * 1024)).toFixed(2)),
        totalChunks: 100,
        chunkSize: Math.max(1, Math.ceil(sizeBytes / 100)),
        receivedChunks: 0,
        transferredMB: 0,
        speedMBps: 0,
        status: 'transferring',
        category: resolveCategory(payload?.category),
        senderDeviceId: senderId,
        targetThreadId: threadId,
        ...(targetGroupId ? { targetGroupId } : {}),
        relayMode: 'http',
      };

      ctx.activeTransfers.set(transferId, meta);

      if (targetGroupId) {
        const group = ctx.groups.get(targetGroupId)!;
        const groupMsg: ServerGroupMessage = {
          id: sanitizeText(payload?.messageId, 80) || `gmsg-ft-${transferId}`,
          groupId: targetGroupId,
          senderId,
          senderName: sender.name,
          senderColor: sender.accentColor,
          timestamp: formatNowClock(),
          createdAt: Date.now(),
          fileTransfer: meta,
        };
        storeGroupFileMessage(ctx, targetGroupId, groupMsg);
        emitToGroupMembers(io, ctx, group, 'file:offered', {
          scope: 'group',
          groupMessage: groupMsg,
          meta,
        });
      } else {
        const msg: ServerDirectMessage = {
          id: sanitizeText(payload?.messageId, 80) || `msg-ft-${transferId}`,
          threadId,
          senderId,
          senderName: sender.name,
          timestamp: formatNowClock(),
          createdAt: Date.now(),
          status: 'delivered',
          fileTransfer: meta,
        };
        storeDirectFileMessage(ctx, threadId, msg);
        io.to(`peer:${senderId}`).to(`peer:${targetPeerId}`).emit('file:offered', {
          scope: 'dm',
          message: msg,
          meta,
        });
      }

      ack?.({ ok: true, transferId });
    }
  );

  // Live progress updates from HTTP uploader so receivers see smooth speed & progress bar
  socket.on(
    'file:http_progress',
    (payload: {
      transferId: string;
      uploadedBytes: number;
      speedMBps?: number;
      status?: 'transferring' | 'paused';
    }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const senderId = ctx.deviceIdBySocketId.get(socket.id);
      const transfer = ctx.activeTransfers.get(payload?.transferId);
      if (!senderId || !transfer || transfer.senderDeviceId !== senderId || transfer.status === 'completed') {
        return;
      }

      const uploadedBytes = Math.max(0, Math.min(transfer.sizeBytes, Number(payload.uploadedBytes) || 0));
      const pct = Math.min(99, Math.floor((uploadedBytes / Math.max(1, transfer.sizeBytes)) * 100));
      transfer.receivedChunks = pct;
      transfer.transferredMB = Number((uploadedBytes / (1024 * 1024)).toFixed(2));
      transfer.speedMBps = Number((Number(payload.speedMBps) || 0).toFixed(1));
      if (payload.status === 'paused' || payload.status === 'transferring') {
        transfer.status = payload.status;
      }

      patchStoredTransferMeta(ctx, transfer);

      emitTransferEvent(io, ctx, transfer, 'file:http_status', {
        transferId: transfer.id,
        receivedChunks: transfer.receivedChunks,
        transferredMB: transfer.transferredMB,
        speedMBps: transfer.speedMBps,
        status: transfer.status,
      });
    }
  );

  // Stream a binary chunk with ACK flow control (DM or Group/Hangout)
  socket.on(
    'file:chunk',
    (
      payload: {
        transferId: string;
        chunkIndex: number;
        totalChunks: number;
        speedMBps?: number;
        data: ArrayBuffer | Buffer;
      },
      ack?: (res: { ok: boolean; chunkIndex: number }) => void
    ) => {
      if (!isSocketAuthorized(ctx, socket.id)) {
        ack?.({ ok: false, chunkIndex: payload?.chunkIndex ?? 0 });
        return;
      }
      const senderId = ctx.deviceIdBySocketId.get(socket.id);
      const transfer = ctx.activeTransfers.get(payload?.transferId);
      if (!senderId || !transfer || transfer.senderDeviceId !== senderId) {
        ack?.({ ok: false, chunkIndex: payload?.chunkIndex ?? 0 });
        return;
      }

      const chunkIndex = Number(payload.chunkIndex);
      if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= transfer.totalChunks) {
        ack?.({ ok: false, chunkIndex: 0 });
        return;
      }

      const rawChunk = Buffer.isBuffer(payload.data)
        ? payload.data
        : Buffer.from(payload.data);

      if (rawChunk.byteLength > 4.5 * 1024 * 1024) {
        ack?.({ ok: false, chunkIndex });
        return;
      }

      transfer.receivedChunks = Math.max(transfer.receivedChunks, chunkIndex + 1);
      const bytesSoFar = Math.min(transfer.sizeBytes, transfer.receivedChunks * transfer.chunkSize);
      transfer.transferredMB = Number((bytesSoFar / (1024 * 1024)).toFixed(2));
      transfer.speedMBps = Number((Number(payload.speedMBps) || 45).toFixed(1));
      if (transfer.receivedChunks >= transfer.totalChunks) {
        transfer.status = 'completed';
        transfer.transferredMB = transfer.sizeMB;
      }

      const emitPayload = {
        transferId: transfer.id,
        chunkIndex,
        totalChunks: transfer.totalChunks,
        transferredMB: transfer.transferredMB,
        speedMBps: transfer.speedMBps,
        status: transfer.status,
        data: rawChunk,
      };

      emitTransferEvent(io, ctx, transfer, 'file:chunk', emitPayload, socket);
      patchStoredTransferMeta(ctx, transfer);

      if (transfer.status === 'completed') {
        ctx.activeTransfers.delete(transfer.id);
      }

      ack?.({ ok: true, chunkIndex });
    }
  );

  // Pause / Resume toggle (sender, DM receiver, or group member)
  socket.on(
    'file:control',
    (payload: { transferId: string; action: 'pause' | 'resume'; fromChunkIndex?: number }) => {
      if (!isSocketAuthorized(ctx, socket.id)) return;
      const actorId = ctx.deviceIdBySocketId.get(socket.id);
      const transfer = ctx.activeTransfers.get(payload?.transferId);
      if (!actorId || !transfer || transfer.status === 'completed') return;
      if (!canAccessTransfer(ctx, transfer, actorId)) return;

      transfer.status = payload.action === 'pause' ? 'paused' : 'transferring';
      patchStoredTransferMeta(ctx, transfer);

      const eventPayload = {
        transferId: transfer.id,
        status: transfer.status,
        fromChunkIndex:
          typeof payload.fromChunkIndex === 'number'
            ? Math.max(0, Math.floor(payload.fromChunkIndex))
            : transfer.receivedChunks,
        requestedBy: actorId,
      };

      emitTransferEvent(io, ctx, transfer, 'file:control', eventPayload);
    }
  );

  // Resume from exact last received chunk offset after reconnect
  socket.on('file:resume_request', (payload: { transferId: string; fromChunkIndex: number }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const requesterId = ctx.deviceIdBySocketId.get(socket.id);
    const transfer = ctx.activeTransfers.get(payload?.transferId);
    if (!requesterId || !transfer || transfer.status === 'completed') return;
    if (!canAccessTransfer(ctx, transfer, requesterId)) return;

    const safeIndex = Math.max(
      0,
      Math.min(transfer.totalChunks - 1, Math.floor(Number(payload.fromChunkIndex) || 0))
    );
    transfer.status = 'transferring';
    io.to(`peer:${transfer.senderDeviceId}`).emit('file:resume_from', {
      transferId: transfer.id,
      fromChunkIndex: safeIndex,
      requesterId,
    });
  });

  // Clean up any staged disk file when a message or transfer is cancelled
  socket.on('file:cancel', (payload: { transferId?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const actorId = ctx.deviceIdBySocketId.get(socket.id);
    const transferId = sanitizeText(payload?.transferId, 80);
    if (!actorId || !transferId) return;
    const transfer = ctx.activeTransfers.get(transferId);
    if (transfer && transfer.senderDeviceId === actorId) {
      cleanupStagedFile(ctx, transferId);
    }
  });
}
