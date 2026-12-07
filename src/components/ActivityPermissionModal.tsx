import React, { useEffect } from 'react';
import { Camera, Cctv, Clapperboard, Clipboard as ClipboardIcon, Music, Sparkles, X } from 'lucide-react';
import { triggerNativeHaptic } from '../services/localServerBridge';

export type GroupActivityKey =
  | 'clipboard'
  | 'multicam'
  | 'lightshow'
  | 'syncmusic'
  | 'watchparty'
  | 'cctv';

interface ActivityPermissionModalProps {
  isOpen: boolean;
  activity: GroupActivityKey | null;
  hostName?: string;
  onConfirm: () => void;
  onDecline: () => void;
}

const ACTIVITY_META: Record<
  GroupActivityKey,
  {
    title: string;
    confirmLabel: string;
    description: (hostName?: string) => string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  syncmusic: {
    title: 'Join Sync Music?',
    confirmLabel: 'Join Activity',
    description: () =>
      'Plays synchronized group audio on this device with the Host. You can exit anytime to stop playback.',
    icon: Music,
  },
  lightshow: {
    title: 'Join Light Sync?',
    confirmLabel: 'Join Activity',
    description: () =>
      'Syncs your display colors and optional rear flashlight with the Host. You can exit anytime.',
    icon: Sparkles,
  },
  multicam: {
    title: 'Join Multi-Cam?',
    confirmLabel: 'Join Activity',
    description: () =>
      'Uses your camera for synchronized group photo and video capture with the Host. You can exit anytime.',
    icon: Camera,
  },
  clipboard: {
    title: 'Join Shared Clipboard?',
    confirmLabel: 'Join Activity',
    description: () =>
      'Allows sharing and copying text clips across devices in this local session. You can exit anytime.',
    icon: ClipboardIcon,
  },
  watchparty: {
    title: 'Join Watch Party?',
    confirmLabel: 'Join Cinema',
    description: (hostName) =>
      hostName
        ? `${hostName} invited you to Watch Party. Streams synchronized local video on this device—you can exit anytime.`
        : 'Streams synchronized local video playback from the Host on this device. You can exit anytime to stop watching.',
    icon: Clapperboard,
  },
  cctv: {
    title: 'Allow CCTV Camera?',
    confirmLabel: 'Allow Camera',
    description: (hostName) =>
      `${hostName || 'Host'} requested a live camera feed from this device. You can stop streaming anytime.`,
    icon: Cctv,
  },
};

export const ActivityPermissionModal: React.FC<ActivityPermissionModalProps> = ({
  isOpen,
  activity,
  hostName,
  onConfirm,
  onDecline,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onDecline();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onDecline]);

  if (!isOpen || !activity) return null;

  const meta = ACTIVITY_META[activity];
  const Icon = meta.icon;

  return (
    <div
      className="fixed inset-0 z-[110] bg-[#0F172A]/50 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="activity-permission-title"
      aria-describedby="activity-permission-desc"
      onClick={onDecline}
    >
      <div
        className="sheet-slide-up w-full max-w-[340px] rounded-3xl bg-white dark:bg-[#161B22] border border-[#E6E8EC] dark:border-[#282E37] p-5 shadow-[0_24px_60px_rgba(15,23,42,0.22)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="w-11 h-11 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0">
            <Icon className="w-5 h-5" />
          </div>
          <button
            type="button"
            onClick={onDecline}
            className="w-9 h-9 -mr-1.5 -mt-1.5 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#E9EDF2] flex items-center justify-center transition-colors"
            aria-label="Close permission dialog"
          >
            <X className="w-4 h-4" strokeWidth={1.85} />
          </button>
        </div>

        <h3
          id="activity-permission-title"
          className="mt-3.5 text-[16px] font-semibold text-[#111827] dark:text-[#E9EDF2] tracking-[-0.01em]"
        >
          {meta.title}
        </h3>

        <p
          id="activity-permission-desc"
          className="mt-1.5 text-[13.5px] leading-relaxed text-[#65676B] dark:text-[#9CA3AF]"
        >
          {meta.description(hostName)}
        </p>

        <div className="mt-5 flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              triggerNativeHaptic('light');
              onDecline();
            }}
            className="flex-1 h-11 px-4 rounded-xl bg-[#F0F2F5] dark:bg-[#21262D] hover:bg-[#E6E8EC] dark:hover:bg-[#262D38] text-[#111827] dark:text-[#E9EDF2] text-[14px] font-semibold transition-colors"
          >
            Decline
          </button>
          <button
            type="button"
            onClick={() => {
              triggerNativeHaptic('medium');
              onConfirm();
            }}
            className="flex-1 h-11 px-4 rounded-xl bg-[#007AFF] hover:bg-[#0063D1] text-white text-[14px] font-semibold shadow-sm shadow-[#007AFF]/20 transition-colors"
          >
            {meta.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
