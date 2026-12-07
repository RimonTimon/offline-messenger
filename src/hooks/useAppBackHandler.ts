import { useEffect, useRef, useState } from 'react';

declare global {
  interface Window {
    __wichatHandleBack?: () => boolean;
  }
}

interface UseAppBackHandlerOptions {
  /**
   * Returns true if the app navigated back (closed modal / exited detail / switched to Chats).
   * Returns false only when already at the root screen.
   */
  onBackStep: () => boolean;
  /** True whenever any modal, detail view, scanner, or non-root tab is active. */
  hasBackStack: boolean;
  /** Whether running inside Capacitor native Android WebView. */
  isNativeAndroid: boolean;
}

/**
 * Unifies Android hardware/gesture back button (via MainActivity bridge) and
 * mobile/desktop browser history popstate so pressing Back navigates cleanly
 * step-by-step instead of exiting the app immediately.
 */
export function useAppBackHandler({
  onBackStep,
  hasBackStack,
  isNativeAndroid,
}: UseAppBackHandlerOptions) {
  const [exitToastVisible, setExitToastVisible] = useState(false);
  const onBackStepRef = useRef(onBackStep);
  const lastRootBackAtRef = useRef<number>(0);
  const toastTimerRef = useRef<number | null>(null);
  const pushedSentinelRef = useRef(false);

  useEffect(() => {
    onBackStepRef.current = onBackStep;
  }, [onBackStep]);

  // Keep a lightweight browser history sentinel while inside sub-views/tabs so
  // mobile browsers & PWAs intercept Back cleanly without closing the tab.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (hasBackStack && !pushedSentinelRef.current) {
      try {
        window.history.pushState({ wichatGuard: true }, '');
        pushedSentinelRef.current = true;
      } catch {
        // Ignore restricted history APIs
      }
    }
  }, [hasBackStack]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const showExitToast = () => {
      setExitToastVisible(true);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        setExitToastVisible(false);
      }, 1900);
    };

    const handleBackAction = (allowDoubleBackExit: boolean): boolean => {
      const handled = onBackStepRef.current();
      if (handled) {
        setExitToastVisible(false);
        return true;
      }

      if (!allowDoubleBackExit) {
        return false;
      }

      const now = Date.now();
      if (now - lastRootBackAtRef.current < 2000) {
        lastRootBackAtRef.current = 0;
        setExitToastVisible(false);
        return false; // Allow native Android to exit/minimize now
      }

      lastRootBackAtRef.current = now;
      showExitToast();
      return true; // Consumed first root back press
    };

    // Bridge called directly by Android MainActivity OnBackPressedCallback
    window.__wichatHandleBack = () => handleBackAction(isNativeAndroid);

    // Handle browser / PWA hardware back button via popstate
    const handlePopState = () => {
      pushedSentinelRef.current = false;
      const handled = handleBackAction(false);
      if (handled) {
        try {
          window.history.pushState({ wichatGuard: true }, '');
          pushedSentinelRef.current = true;
        } catch {
          // Ignore
        }
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      if (window.__wichatHandleBack) {
        delete window.__wichatHandleBack;
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [isNativeAndroid]);

  return { exitToastVisible };
}
