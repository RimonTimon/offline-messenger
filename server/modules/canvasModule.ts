import type { Server as SocketIOServer, Socket } from 'socket.io';
import {
  CanvasStrokeSegment,
  isDmParticipant,
  isSocketAuthorized,
  sanitizeText,
  ServerStateContext,
} from '../state.ts';

const MAX_STROKES_PER_ROOM = 8000;

function clampUnit(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function canAccessCanvasRoom(room: string, actorId: string | undefined): boolean {
  if (!actorId || !room) return false;
  if (room.startsWith('dm:')) {
    return isDmParticipant(room, actorId);
  }
  return true;
}

export function registerCanvasModule(
  io: SocketIOServer,
  socket: Socket,
  ctx: ServerStateContext
): void {
  // Join a 1-to-1 peer canvas room (e.g. 'dm:<idA>:<idB>') and replay strokes
  socket.on('canvas:join', (payload: { room?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const actorId = ctx.deviceIdBySocketId.get(socket.id);
    const room = sanitizeText(payload?.room, 140);
    if (!canAccessCanvasRoom(room, actorId)) return;
    socket.join(`canvas:${room}`);
    const history = ctx.canvasStrokesByRoom.get(room) ?? [];
    socket.emit('canvas:history', { room, strokes: history });
  });

  socket.on('canvas:leave', (payload: { room?: string }) => {
    const room = sanitizeText(payload?.room, 140);
    if (!room) return;
    socket.leave(`canvas:${room}`);
  });

  // Real-time stroke segment broadcast scoped to peer room
  socket.on('canvas:draw', (payload: Partial<CanvasStrokeSegment>) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const actorId = ctx.deviceIdBySocketId.get(socket.id);
    const room = sanitizeText(payload?.room, 140);
    if (!canAccessCanvasRoom(room, actorId)) return;
    const rawColor = sanitizeText(payload?.color, 20) || '#0D7A72';
    const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(rawColor) ? rawColor : '#0D7A72';
    const width = Math.max(1, Math.min(48, Number(payload?.width) || 4));

    const segment: CanvasStrokeSegment = {
      x0: clampUnit(payload?.x0),
      y0: clampUnit(payload?.y0),
      x1: clampUnit(payload?.x1),
      y1: clampUnit(payload?.y1),
      color: safeColor,
      width,
      room,
      isEraser: Boolean(payload?.isEraser),
    };

    const list = ctx.canvasStrokesByRoom.get(room) ?? [];
    list.push(segment);
    if (list.length > MAX_STROKES_PER_ROOM) {
      list.splice(0, list.length - MAX_STROKES_PER_ROOM);
    }
    ctx.canvasStrokesByRoom.set(room, list);

    socket.to(`canvas:${room}`).emit('canvas:draw', segment);
  });

  socket.on('canvas:clear', (payload?: { room?: string }) => {
    if (!isSocketAuthorized(ctx, socket.id)) return;
    const actorId = ctx.deviceIdBySocketId.get(socket.id);
    const room = sanitizeText(payload?.room, 140);
    if (!canAccessCanvasRoom(room, actorId)) return;
    ctx.canvasStrokesByRoom.set(room, []);
    io.to(`canvas:${room}`).emit('canvas:clear', { room });
  });
}
