import { useCallback, useEffect, useRef, useState } from 'react';
import type { RealtimeClient } from '../services/realtimeClient';
import {
  appendClockSample,
  type ClockSample,
  computeClockSample,
  estimateClockOffsetMs,
  getEstimatedServerNow,
} from '../utils/clockSync';

/**
 * Maintains a low-jitter server clock offset (serverNow - localNow)
 * so Multi-Cam, Light Show, and Sync Music stay frame/sample-locked across devices.
 */
export function useClockSync(
  socket: RealtimeClient | null,
  isConnected: boolean
): {
  offsetMs: number;
  offsetMsRef: React.MutableRefObject<number>;
  getServerNow: () => number;
  triggerResync: () => void;
} {
  const samplesRef = useRef<ClockSample[]>([]);
  const offsetMsRef = useRef<number>(0);
  const [offsetMs, setOffsetMs] = useState(0);

  const sendPing = useCallback(() => {
    if (!socket || !socket.connected) return;
    socket.emit('sync:time_ping', { clientSentAt: Date.now() });
  }, [socket]);

  const triggerResync = useCallback(() => {
    if (!socket || !socket.connected) return;
    // Fast 5-ping burst to quickly reject any initial Wi-Fi wake spike
    sendPing();
    window.setTimeout(sendPing, 110);
    window.setTimeout(sendPing, 230);
    window.setTimeout(sendPing, 380);
    window.setTimeout(sendPing, 560);
  }, [sendPing, socket]);

  useEffect(() => {
    if (!socket) return;

    const handlePong = (payload?: { clientSentAt?: number; serverNow?: number }) => {
      if (typeof payload?.clientSentAt !== 'number' || typeof payload?.serverNow !== 'number') {
        return;
      }
      const receivedAt = Date.now();
      const sample = computeClockSample(payload.clientSentAt, payload.serverNow, receivedAt);
      samplesRef.current = appendClockSample(samplesRef.current, sample);
      const nextOffset = estimateClockOffsetMs(samplesRef.current);
      offsetMsRef.current = nextOffset;
      setOffsetMs(nextOffset);
    };

    socket.on('sync:time_pong', handlePong);
    return () => {
      socket.off('sync:time_pong', handlePong);
    };
  }, [socket]);

  useEffect(() => {
    if (!isConnected || !socket) return;
    samplesRef.current = [];
    triggerResync();
    const interval = window.setInterval(sendPing, 5000);
    return () => {
      window.clearInterval(interval);
    };
  }, [isConnected, sendPing, socket, triggerResync]);

  const getServerNow = useCallback(() => {
    return getEstimatedServerNow(Date.now(), offsetMsRef.current);
  }, []);

  return {
    offsetMs,
    offsetMsRef,
    getServerNow,
    triggerResync,
  };
}
