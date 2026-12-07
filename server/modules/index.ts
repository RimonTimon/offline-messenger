import type { Server as SocketIOServer, Socket } from 'socket.io';
import type { ServerStateContext } from '../state.ts';
import { registerCanvasModule } from './canvasModule.ts';
import { registerCctvModule } from './cctvModule.ts';
import { registerChatModule } from './chatModule.ts';
import { registerFeatureModule } from './featureModule.ts';
import { registerFileModule } from './fileModule.ts';
import { registerGroupCallModule } from './groupCallModule.ts';
import { registerGroupModule } from './groupModule.ts';
import { registerWatchPartyModule } from './watchPartyModule.ts';
import { registerWebrtcModule } from './webrtcModule.ts';

export type SocketPlugin = (
  io: SocketIOServer,
  socket: Socket,
  ctx: ServerStateContext
) => void;

// IMPORTANT: chatModule MUST remain LAST because its disconnect listener
// deletes ctx.deviceIdBySocketId and clears ctx.hostSocketId. Keeping it last
// guarantees every feature module can read the disconnecting deviceId & host
// status cleanly during teardown.
const SOCKET_PLUGINS: Array<{ name: string; register: SocketPlugin }> = [
  { name: 'cctvModule', register: registerCctvModule },
  { name: 'groupModule', register: registerGroupModule },
  { name: 'groupCallModule', register: registerGroupCallModule },
  { name: 'canvasModule', register: registerCanvasModule },
  { name: 'webrtcModule', register: registerWebrtcModule },
  { name: 'fileModule', register: registerFileModule },
  { name: 'featureModule', register: registerFeatureModule },
  { name: 'watchPartyModule', register: registerWatchPartyModule },
  { name: 'chatModule', register: registerChatModule },
];

/**
 * Central plugin registry mounting all independent feature socket modules.
 */
export function registerSocketModules(
  io: SocketIOServer,
  ctx: ServerStateContext
): void {
  io.on('connection', (socket: Socket) => {
    for (const plugin of SOCKET_PLUGINS) {
      plugin.register(io, socket, ctx);
    }
  });
}
