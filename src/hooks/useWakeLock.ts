import { useEffect, useRef, useState } from 'react';
import { isNativeAndroidApp, setNativeKeepScreenOn } from '../services/localServerBridge';

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener: (type: 'release', listener: () => void) => void;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
}

/**
 * Acquires the native Android FLAG_KEEP_SCREEN_ON (on APK) and browser Screen
 * Wake Lock API during active WebRTC calls, Sync Music, Light Show, CCTV, or
 * large file transfers so phones do not auto-lock and drop Wi-Fi sockets.
 */
export function useWakeLock(shouldLock: boolean) {
  const sentinelRef = useRef<WakeLockSentinelLike | null>(null);
  const [isLocked, setIsLocked] = useState(false);

  const isAndroid = isNativeAndroidApp();
  const webSupported =
    typeof navigator !== 'undefined' &&
    Boolean((navigator as unknown as NavigatorWithWakeLock).wakeLock);
  const supported = isAndroid || webSupported;

  useEffect(() => {
    if (!isAndroid) return;
    setNativeKeepScreenOn(shouldLock);
    setIsLocked(shouldLock);
    return () => {
      if (shouldLock) {
        setNativeKeepScreenOn(false);
      }
    };
  }, [isAndroid, shouldLock]);

  useEffect(() => {
    if (!webSupported) return;
    let cancelled = false;

    const acquire = async () => {
      if (!shouldLock || cancelled || document.visibilityState !== 'visible') return;
      if (sentinelRef.current && !sentinelRef.current.released) return;
      try {
        const nav = navigator as unknown as NavigatorWithWakeLock;
        const sentinel = await nav.wakeLock!.request('screen');
        if (cancelled) {
          await sentinel.release().catch(() => {});
          return;
        }
        sentinelRef.current = sentinel;
        setIsLocked(true);
        sentinel.addEventListener('release', () => {
          setIsLocked(false);
          sentinelRef.current = null;
        });
      } catch {
        if (!isAndroid) setIsLocked(false);
      }
    };

    const release = async () => {
      const current = sentinelRef.current;
      sentinelRef.current = null;
      if (!isAndroid) setIsLocked(false);
      if (current && !current.released) {
        await current.release().catch(() => {});
      }
    };

    if (shouldLock) {
      void acquire();
    } else {
      void release();
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && shouldLock) {
        void acquire();
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      void release();
    };
  }, [isAndroid, shouldLock, webSupported]);

  return { isLocked, supported };
}

