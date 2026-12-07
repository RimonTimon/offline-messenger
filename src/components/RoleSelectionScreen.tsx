import React from 'react';
import { ChevronRight, Moon, Radio, ScanLine, Sun } from 'lucide-react';
import { AppRole, NetworkRoleHint } from '../types';
import { AppLogo } from './AppLogo';

interface RoleSelectionScreenProps {
  networkHint: NetworkRoleHint | null;
  onSelectRole: (role: AppRole) => void;
  isDark?: boolean;
  onToggleTheme?: () => void;
}

export const RoleSelectionScreen: React.FC<RoleSelectionScreenProps> = ({
  networkHint,
  onSelectRole,
  isDark = false,
  onToggleTheme,
}) => {
  const suggestHost = networkHint?.suggestedRole === 'host';
  const suggestUser = networkHint?.suggestedRole === 'user';

  return (
    <div className="h-[100dvh] w-full bg-[#F6F7F9] dark:bg-[#0E1117] text-[#111827] dark:text-[#E9EDF2] flex flex-col items-center px-5 pt-[max(16px,env(safe-area-inset-top))] pb-[max(24px,env(safe-area-inset-bottom))] overflow-y-auto custom-scrollbar">
      {/* Subtle Top Bar with Theme Switch */}
      <div className="w-full max-w-md flex items-center justify-end h-11 shrink-0">
        {onToggleTheme && (
          <button
            type="button"
            onClick={onToggleTheme}
            className="w-10 h-10 rounded-full bg-white dark:bg-[#161B22] border border-[#E6E8EC] dark:border-[#282E37] text-[#65676B] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#E9EDF2] flex items-center justify-center shadow-[0_1px_4px_rgba(15,23,42,0.04)] transition-colors"
            aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
            title={isDark ? 'Light Theme' : 'Dark Theme'}
          >
            {isDark ? (
              <Sun className="w-[19px] h-[19px]" strokeWidth={1.85} />
            ) : (
              <Moon className="w-[19px] h-[19px]" strokeWidth={1.85} />
            )}
          </button>
        )}
      </div>

      {/* Centered Welcome View */}
      <div className="flex-1 w-full max-w-[400px] flex flex-col justify-center py-4 tab-fade-enter">
        {/* Brand Header (Exact User Brand Logo Preserved) */}
        <div className="flex flex-col items-center text-center mb-9">
          <div className="relative mb-5">
            <div
              className="absolute -inset-3 rounded-full bg-[#007AFF]/12 dark:bg-[#4DA3FF]/14 blur-xl"
              aria-hidden="true"
            />
            <AppLogo
              size={72}
              className="relative drop-shadow-[0_12px_26px_rgba(0,122,255,0.24)]"
            />
          </div>
          <h1 className="font-brand text-[32px] font-bold tracking-[-0.03em] text-[#111827] dark:text-[#E9EDF2] leading-none">
            letter
          </h1>
          <p className="mt-2.5 text-[14px] text-[#65676B] dark:text-[#9CA3AF] max-w-[260px] leading-relaxed">
            Private messaging, calls &amp; file sharing over local Wi-Fi
          </p>
        </div>

        {/* Role Selector Cards (Unified Circular Icon Language) */}
        <div className="space-y-3">
          <button
            type="button"
            onClick={() => onSelectRole('host')}
            className={`group w-full text-left rounded-2xl bg-white dark:bg-[#161B22] border px-4 py-3.5 min-h-[72px] flex items-center gap-3.5 shadow-[0_2px_10px_rgba(15,23,42,0.03)] hover:border-[#007AFF]/50 dark:hover:border-[#4DA3FF]/50 active:scale-[0.99] transition-all ${
              suggestHost
                ? 'border-[#007AFF]/45 dark:border-[#4DA3FF]/45'
                : 'border-[#E6E8EC] dark:border-[#282E37]'
            }`}
          >
            <div className="w-11 h-11 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0 group-hover:bg-[#007AFF] group-hover:text-white transition-colors">
              <Radio className="w-5 h-5" strokeWidth={1.85} />
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-[15px] font-semibold text-[#111827] dark:text-[#E9EDF2]">
                  Host
                </span>
                {suggestHost && (
                  <span className="text-[12px] font-semibold text-[#007AFF] dark:text-[#4DA3FF]">
                    · Hotspot ready
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-[13px] text-[#65676B] dark:text-[#9CA3AF] truncate">
                Start local room &amp; share QR code
              </p>
            </div>

            <ChevronRight
              className="w-5 h-5 text-[#8A8D91] dark:text-[#788290] group-hover:text-[#007AFF] group-hover:translate-x-0.5 transition-all shrink-0"
              strokeWidth={1.85}
            />
          </button>

          <button
            type="button"
            onClick={() => onSelectRole('user')}
            className={`group w-full text-left rounded-2xl bg-white dark:bg-[#161B22] border px-4 py-3.5 min-h-[72px] flex items-center gap-3.5 shadow-[0_2px_10px_rgba(15,23,42,0.03)] hover:border-[#007AFF]/50 dark:hover:border-[#4DA3FF]/50 active:scale-[0.99] transition-all ${
              suggestUser
                ? 'border-[#007AFF]/45 dark:border-[#4DA3FF]/45'
                : 'border-[#E6E8EC] dark:border-[#282E37]'
            }`}
          >
            <div className="w-11 h-11 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0 group-hover:bg-[#007AFF] group-hover:text-white transition-colors">
              <ScanLine className="w-5 h-5" strokeWidth={1.85} />
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-[15px] font-semibold text-[#111827] dark:text-[#E9EDF2]">
                  User
                </span>
                {suggestUser && (
                  <span className="text-[12px] font-semibold text-[#007AFF] dark:text-[#4DA3FF]">
                    · Wi-Fi detected
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-[13px] text-[#65676B] dark:text-[#9CA3AF] truncate">
                Join an active Host via QR scan
              </p>
            </div>

            <ChevronRight
              className="w-5 h-5 text-[#8A8D91] dark:text-[#788290] group-hover:text-[#007AFF] group-hover:translate-x-0.5 transition-all shrink-0"
              strokeWidth={1.85}
            />
          </button>
        </div>
      </div>

      <footer className="shrink-0 pt-6 text-center">
        <p className="text-[12px] font-medium text-[#8A8D91] dark:text-[#788290] tracking-wide">
          Developed by Rimon
        </p>
      </footer>
    </div>
  );
};
