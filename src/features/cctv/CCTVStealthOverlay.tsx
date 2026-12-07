import { useEffect, useRef, useState } from 'react';
import { RefreshCw, SwitchCamera, X } from 'lucide-react';
import type { CCTVCameraFacing, CCTVQualityMode } from '../../types';

interface CCTVStealthOverlayProps {
  isActive: boolean;
  hostName: string;
  quality: CCTVQualityMode;
  cameraFacing?: CCTVCameraFacing;
  error: string | null;
  onExit: () => void;
  onRetry: () => void;
  onSwitchCamera?: () => void;
}

/**
 * Pure AMOLED Black ("Battery Saver / Fake Screen Off") overlay for Client CCTV Mode.
 * Keeps pixels off for near-zero AMOLED power draw while Screen Wake Lock keeps
 * the camera and WebRTC transport alive. Double-tap anywhere to exit safely.
 */
export function CCTVStealthOverlay({
  isActive,
  hostName,
  quality,
  cameraFacing = 'environment',
  error,
  onExit,
  onRetry,
  onSwitchCamera,
}: CCTVStealthOverlayProps) {
  const [confirmExitPrompt, setConfirmExitPrompt] = useState(false);
  const lastTapAtRef = useRef<number>(0);
  const promptTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (promptTimerRef.current !== null) {
        window.clearTimeout(promptTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isActive) {
      setConfirmExitPrompt(false);
      lastTapAtRef.current = 0;
    }
  }, [isActive]);

  if (!isActive) return null;

  const handleScreenTap = () => {
    if (error) return;
    const now = Date.now();
    if (now - lastTapAtRef.current <= 1800) {
      lastTapAtRef.current = 0;
      setConfirmExitPrompt(false);
      if (promptTimerRef.current !== null) {
        window.clearTimeout(promptTimerRef.current);
        promptTimerRef.current = null;
      }
      onExit();
      return;
    }

    lastTapAtRef.current = now;
    setConfirmExitPrompt(true);
    if (promptTimerRef.current !== null) {
      window.clearTimeout(promptTimerRef.current);
    }
    promptTimerRef.current = window.setTimeout(() => {
      setConfirmExitPrompt(false);
      promptTimerRef.current = null;
    }, 1800);
  };

  const modeLabel =
    quality === 'focus'
      ? 'HD 720p'
      : quality === 'paused'
        ? 'Standby'
        : '360p Grid';

  return (
    <div
      onClick={handleScreenTap}
      className="fixed inset-0 z-[100] bg-black text-white flex flex-col items-center justify-center p-6 select-none touch-manipulation"
      role="dialog"
      aria-modal="true"
      aria-label="CCTV camera active"
    >
      {error ? (
        <div
          className="max-w-[300px] w-full text-center"
          onClick={(e) => e.stopPropagation()}
        >
          <p className="text-sm font-semibold text-white">Camera Unavailable</p>
          <p className="mt-1.5 text-xs text-slate-400 leading-relaxed">{error}</p>
          <div className="mt-5 flex items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={onRetry}
              className="h-11 px-4 rounded-xl bg-[#1A283D] hover:bg-[#233550] text-sky-300 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
            <button
              type="button"
              onClick={onExit}
              className="h-11 px-4 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <X className="w-3.5 h-3.5" />
              <span>Exit CCTV</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-col items-center justify-center text-center pointer-events-none">
            <div className="flex items-center gap-2 text-[12.5px] font-medium tracking-wide text-white/30">
              <span className="w-1.5 h-1.5 rounded-full bg-red-500/55 shrink-0" aria-hidden="true" />
              <span>
                {confirmExitPrompt
                  ? 'Tap once more to exit CCTV'
                  : 'CCTV Active · Tap twice to exit'}
              </span>
            </div>
            <p className="mt-1.5 text-[11px] text-white/18 tabular-nums">
              {hostName} · {modeLabel} · {cameraFacing === 'user' ? 'Front' : 'Back'}
            </p>
          </div>

          {onSwitchCamera && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSwitchCamera();
              }}
              className="absolute bottom-[max(28px,env(safe-area-inset-bottom))] h-9 px-3.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-white/45 hover:text-white/75 text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-colors"
              aria-label={
                cameraFacing === 'user' ? 'Switch to back camera' : 'Switch to front camera'
              }
            >
              <SwitchCamera className="w-3.5 h-3.5" />
              <span>{cameraFacing === 'user' ? 'Front · Switch' : 'Back · Switch'}</span>
            </button>
          )}
        </>
      )}
    </div>
  );
}
