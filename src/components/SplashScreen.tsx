import React, { useEffect, useState } from 'react';
import { AppLogo } from './AppLogo';

interface SplashScreenProps {
  onDone: () => void;
}

/**
 * Brief commercial launch splash screen shown once per session on startup.
 * Mirrors the native Android 12+ splash geometry and fades out smoothly without blocking.
 */
export const SplashScreen: React.FC<SplashScreenProps> = ({ onDone }) => {
  const [fading, setFading] = useState(false);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (prefersReduced) {
      onDone();
      return;
    }

    const fadeTimer = window.setTimeout(() => setFading(true), 520);
    const doneTimer = window.setTimeout(() => onDone(), 760);

    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(doneTimer);
    };
  }, [onDone]);

  return (
    <div
      className={`fixed inset-0 z-[200] flex flex-col items-center justify-between px-6 pt-[max(32px,env(safe-area-inset-top))] pb-[max(28px,env(safe-area-inset-bottom))] bg-white dark:bg-[#0E1117] transition-opacity duration-200 ease-out ${
        fading ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
      aria-label="Launching letter"
    >
      <div className="h-6 shrink-0" aria-hidden="true" />

      <div className="flex flex-col items-center justify-center text-center">
        <div className="relative flex items-center justify-center">
          <div
            className="absolute -inset-4 rounded-full bg-[#007AFF]/12 dark:bg-[#4DA3FF]/16 blur-xl"
            aria-hidden="true"
          />
          <AppLogo
            size={80}
            className="relative drop-shadow-[0_14px_30px_rgba(0,122,255,0.24)]"
          />
        </div>
        <h1 className="mt-5 font-brand text-[30px] font-bold tracking-[-0.03em] text-[#111827] dark:text-[#E9EDF2] leading-none">
          letter
        </h1>
        <p className="mt-2 text-[13px] font-medium text-[#65676B] dark:text-[#9CA3AF]">
          Local Wi-Fi Messenger
        </p>
      </div>

      <div className="flex flex-col items-center gap-3 shrink-0">
        <div className="w-16 h-1 rounded-full bg-[#F0F2F5] dark:bg-[#21262D] overflow-hidden">
          <div className="h-full w-1/2 rounded-full bg-[#007AFF] dark:bg-[#4DA3FF] splash-progress-bar" />
        </div>
        <p className="text-[12px] font-medium text-[#8A8D91] dark:text-[#788290] tracking-wide">
          Developed by Rimon
        </p>
      </div>
    </div>
  );
};
