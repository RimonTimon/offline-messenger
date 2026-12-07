import { io, type Socket } from 'socket.io-client';

export type RealtimeTransportMode = 'native-ws' | 'socketio';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type EventHandler = (...args: any[]) => void;

export interface RealtimeClient {
  readonly connected: boolean;
  readonly transport: RealtimeTransportMode;
  on(event: string, handler: EventHandler): void;
  off(event: string, handler: EventHandler): void;
  emit(
    event: string,
    payload?: unknown,
    ack?: (response?: { ok?: boolean; error?: string }) => void
  ): void;
  connect(): void;
  disconnect(): void;
}

function arrayBufferToBase64(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Native WebSocket client speaking the JSON envelope protocol used by
 * RealtimeHubWebSocketServer.java on Android port 8081:
 *   Outbound: { event, data, ackId? }
 *   Inbound:  { event, data } or { ackId, data }
 */
class NativeWebSocketClient implements RealtimeClient {
  public readonly transport: RealtimeTransportMode = 'native-ws';
  private ws: WebSocket | null = null;
  private readonly wsUrl: string;
  private readonly listeners = new Map<string, Set<EventHandler>>();
  private readonly pendingAcks = new Map<string, (res?: { ok?: boolean; error?: string }) => void>();
  private shouldReconnect = true;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private ackSeq = 0;

  constructor(wsUrl: string) {
    this.wsUrl = wsUrl;
    this.connect();
  }

  public get connected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  public on(event: string, handler: EventHandler): void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler);
  }

  public off(event: string, handler: EventHandler): void {
    const set = this.listeners.get(event);
    if (set) {
      set.delete(handler);
    }
  }

  private dispatch(event: string, ...args: unknown[]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const handler of Array.from(set)) {
      try {
        handler(...args);
      } catch {
        // Isolate listener exceptions
      }
    }
  }

  public emit(
    event: string,
    payload?: unknown,
    ack?: (response?: { ok?: boolean; error?: string }) => void
  ): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      if (ack) ack({ ok: false });
      return;
    }

    let serializedData: unknown = payload ?? {};

    // Transparently encode ArrayBuffer/Uint8Array fields to Base64 for JSON WebSocket frames
    if (payload && typeof payload === 'object') {
      const copy: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
      if (copy.audioBuffer instanceof ArrayBuffer || copy.audioBuffer instanceof Uint8Array) {
        copy.audioBase64 = arrayBufferToBase64(copy.audioBuffer);
        delete copy.audioBuffer;
      }
      if (event === 'file:chunk' && (copy.data instanceof ArrayBuffer || copy.data instanceof Uint8Array)) {
        copy.dataBase64 = arrayBufferToBase64(copy.data);
        delete copy.data;
      }
      serializedData = copy;
    }

    const envelope: Record<string, unknown> = {
      event,
      data: serializedData,
    };

    if (ack) {
      const ackId = `ack-${++this.ackSeq}-${Date.now()}`;
      envelope.ackId = ackId;
      this.pendingAcks.set(ackId, ack);
      window.setTimeout(() => {
        const pending = this.pendingAcks.get(ackId);
        if (pending) {
          this.pendingAcks.delete(ackId);
          pending({ ok: false });
        }
      }, 10000);
    }

    try {
      this.ws.send(JSON.stringify(envelope));
    } catch {
      if (ack) ack({ ok: false });
    }
  }

  public connect(): void {
    this.shouldReconnect = true;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    try {
      const socket = new WebSocket(this.wsUrl);
      this.ws = socket;

      socket.onopen = () => {
        this.reconnectAttempt = 0;
        this.dispatch('connect');
      };

      socket.onmessage = (evt) => {
        if (typeof evt.data !== 'string') return;
        try {
          const parsed = JSON.parse(evt.data) as {
            event?: string;
            ackId?: string;
            data?: Record<string, unknown>;
          };

          if (parsed.ackId && !parsed.event) {
            const cb = this.pendingAcks.get(parsed.ackId);
            if (cb) {
              this.pendingAcks.delete(parsed.ackId);
              cb(parsed.data as { ok?: boolean; error?: string });
            }
            return;
          }

          if (parsed.event) {
            let incomingData: unknown = parsed.data;
            if (
              parsed.event === 'file:chunk' &&
              parsed.data &&
              typeof parsed.data.dataBase64 === 'string'
            ) {
              incomingData = {
                ...parsed.data,
                data: base64ToUint8Array(parsed.data.dataBase64),
              };
            }
            this.dispatch(parsed.event, incomingData);
          }
        } catch {
          // Ignore invalid JSON frames
        }
      };

      socket.onclose = () => {
        if (this.ws === socket) {
          this.ws = null;
        }
        // Fail any pending acks so chunked transfers pause cleanly for resume
        for (const [id, cb] of this.pendingAcks.entries()) {
          this.pendingAcks.delete(id);
          cb({ ok: false });
        }
        this.dispatch('disconnect');

        if (this.shouldReconnect) {
          const delay = Math.min(3000, 600 + this.reconnectAttempt * 400);
          this.reconnectAttempt += 1;
          this.reconnectTimer = window.setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
          }, delay);
        }
      };

      socket.onerror = () => {
        // onclose will trigger automatic reconnect
      };
    } catch {
      if (this.shouldReconnect) {
        this.reconnectTimer = window.setTimeout(() => {
          this.reconnectTimer = null;
          this.connect();
        }, 1500);
      }
    }
  }

  public disconnect(): void {
    this.shouldReconnect = false;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    this.pendingAcks.clear();
  }
}

/**
 * Socket.io adapter used automatically during web preview / Node.js server mode.
 */
class SocketIoRealtimeClient implements RealtimeClient {
  public readonly transport: RealtimeTransportMode = 'socketio';
  private readonly socket: Socket;

  constructor(serverUrl?: string) {
    const opts = {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 800,
      reconnectionDelayMax: 3000,
    };
    this.socket = serverUrl ? io(serverUrl, opts) : io(opts);
  }

  public get connected(): boolean {
    return this.socket.connected;
  }

  public on(event: string, handler: EventHandler): void {
    this.socket.on(event, handler);
  }

  public off(event: string, handler: EventHandler): void {
    this.socket.off(event, handler);
  }

  public emit(
    event: string,
    payload?: unknown,
    ack?: (response?: { ok?: boolean; error?: string }) => void
  ): void {
    if (ack) {
      this.socket.emit(event, payload, ack);
    } else if (payload !== undefined) {
      this.socket.emit(event, payload);
    } else {
      this.socket.emit(event);
    }
  }

  public connect(): void {
    if (!this.socket.connected) {
      this.socket.connect();
    }
  }

  public disconnect(): void {
    this.socket.disconnect();
  }
}

export function createRealtimeClient(targetUrl: string | null): RealtimeClient {
  if (targetUrl) {
    if (/^wss?:\/\//i.test(targetUrl)) {
      return new NativeWebSocketClient(targetUrl);
    }
    if (/^https?:\/\//i.test(targetUrl)) {
      return new SocketIoRealtimeClient(targetUrl);
    }
    return new NativeWebSocketClient(targetUrl);
  }
  return new SocketIoRealtimeClient();
}
