import React, { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Expand,
  Film,
  FolderOpen,
  Loader2,
  LogOut,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  QrCode,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Shrink,
  Smartphone,
  SmilePlus,
  Trash2,
  UserPlus,
  Volume1,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react';
import { PeerAvatar } from '../../components/PeerAvatar';
import { triggerNativeHaptic } from '../../services/localServerBridge';
import type { Peer, WatchPartyPlaybackState, WatchPartyReaction } from '../../types';
import { WatchPartyInviteModal } from './WatchPartyInviteModal';
import {
  WATCH_PARTY_REACTIONS,
  WATCH_PARTY_REACTION_LABELS,
  WATCH_PARTY_SPEEDS,
  formatFileSize,
  formatMediaTime,
} from './watchPartySync';

interface WatchPartyViewProps {
  isHost: boolean;
  isConnected: boolean;
  isNativeAndroid: boolean;
  selfId: string;
  selfName: string;
  selfAvatarColor: string;
  selfAvatarUrl?: string;
  peers: Peer[];
  onlinePeerCount: number;
  watchState: WatchPartyPlaybackState;
  videoSrc: string | null;
  isUploading: boolean;
  uploadProgress: number;
  currentTimeSec: number;
  durationSec: number;
  isBuffering: boolean;
  volume: number;
  isMuted: boolean;
  needsAudioUnlock: boolean;
  error: string | null;
  inviteNotice: string | null;
  reactions: WatchPartyReaction[];
  registerVideoElement: (el: HTMLVideoElement | null) => void;
  onVideoLoadedMetadata: () => void;
  onVideoCanPlay: () => void;
  onVideoWaiting: () => void;
  onVideoPlaying: () => void;
  onVideoTimeUpdate: () => void;
  onVideoEnded: () => void;
  onVideoError: () => void;
  onSelectVideoFile: (file: File) => void;
  onPickNativeVideo: () => void;
  onTogglePlayPause: () => boolean | null | void;
  onSeek: (sec: number) => void;
  onSkipBy: (deltaSec: number) => void;
  onChangeRate: (rate: number) => void;
  onClearVideo: () => void;
  onSendReaction: (emoji: string) => void;
  onInvitePeers: (peerIds: string[]) => void;
  onOpenQr: () => void;
  onChangeVolume: (vol: number) => void;
  onToggleMute: () => void;
  onUnmuteAndUnlock: () => void;
  onResyncNow: () => void;
  onBack: () => void;
  onLeaveActivity?: () => void;
}

const FloatingReactionsOverlay = memo(function FloatingReactionsOverlay({
  reactions,
  bottomClass,
}: {
  reactions: WatchPartyReaction[];
  bottomClass: string;
}) {
  if (reactions.length === 0) return null;
  return (
    <div
      className={`absolute ${bottomClass} right-3 sm:right-5 flex flex-col items-end gap-1.5 pointer-events-none z-30`}
      aria-live="polite"
    >
      {reactions.slice(-5).map((r) => (
        <div
          key={r.id}
          className="watch-reaction-float px-2.5 py-1 rounded-full bg-black/65 backdrop-blur-md text-white text-[12px] font-medium inline-flex items-center gap-1.5 shadow-sm"
        >
          <span className="text-[16px] leading-none">{r.emoji}</span>
          <span className="opacity-90 max-w-[96px] truncate">{r.senderName}</span>
        </div>
      ))}
    </div>
  );
});

const PortraitReactionStrip = memo(function PortraitReactionStrip({
  disabled,
  onSendReaction,
}: {
  disabled: boolean;
  onSendReaction: (emoji: string) => void;
}) {
  return (
    <section
      className="py-2.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar scroll-smooth -mx-1 px-1"
      aria-label="Live video reactions"
    >
      {WATCH_PARTY_REACTIONS.map((emoji) => {
        const label = WATCH_PARTY_REACTION_LABELS[emoji];
        return (
          <button
            key={emoji}
            type="button"
            onClick={() => onSendReaction(emoji)}
            disabled={disabled}
            className="shrink-0 min-w-[44px] h-[44px] px-2 rounded-full bg-[#F6F7F9] dark:bg-[#21262D] hover:bg-[#EBF4FF] dark:hover:bg-[#152942] active:scale-90 text-[20px] leading-none flex items-center justify-center transition-transform disabled:opacity-35"
            aria-label={`React with ${label}`}
            title={label}
          >
            {emoji}
          </button>
        );
      })}
    </section>
  );
});

type ScreenOrientationLockable = ScreenOrientation & {
  lock?: (orientation: 'landscape' | 'portrait' | 'natural' | 'any') => Promise<void>;
  unlock?: () => void;
};

export const WatchPartyView: React.FC<WatchPartyViewProps> = ({
  isHost,
  isConnected,
  isNativeAndroid,
  selfId,
  selfName,
  selfAvatarColor,
  selfAvatarUrl,
  peers,
  onlinePeerCount,
  watchState,
  videoSrc,
  isUploading,
  uploadProgress,
  currentTimeSec,
  durationSec,
  isBuffering,
  volume,
  isMuted,
  needsAudioUnlock,
  error,
  inviteNotice,
  reactions,
  registerVideoElement,
  onVideoLoadedMetadata,
  onVideoCanPlay,
  onVideoWaiting,
  onVideoPlaying,
  onVideoTimeUpdate,
  onVideoEnded,
  onVideoError,
  onSelectVideoFile,
  onPickNativeVideo,
  onTogglePlayPause,
  onSeek,
  onSkipBy,
  onChangeRate,
  onClearVideo,
  onSendReaction,
  onInvitePeers,
  onOpenQr,
  onChangeVolume,
  onToggleMute,
  onUnmuteAndUnlock,
  onResyncNow,
  onBack,
  onLeaveActivity,
}) => {
  const fileInputId = useId();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const hudTimerRef = useRef<number | null>(null);
  const seekFeedbackTimerRef = useRef<number | null>(null);
  const playPauseFeedbackTimerRef = useRef<number | null>(null);
  const lastTapRef = useRef<{ time: number; zone: 'left' | 'center' | 'right' } | null>(null);
  const singleTapTimerRef = useRef<number | null>(null);

  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isExpandedTheater, setIsExpandedTheater] = useState(false);
  const [isRotatedLandscape, setIsRotatedLandscape] = useState(false);
  const [isOsLandscapeLocked, setIsOsLandscapeLocked] = useState(false);
  const [videoFit, setVideoFit] = useState<'contain' | 'cover'>('contain');
  const [scrubSec, setScrubSec] = useState<number | null>(null);
  const [showHud, setShowHud] = useState(true);
  const [isInviteOpen, setIsInviteOpen] = useState(false);
  const [isFsReactionsOpen, setIsFsReactionsOpen] = useState(false);
  const [seekBadge, setSeekBadge] = useState<{ dir: 'back' | 'forward'; sec: number } | null>(null);
  const [playPauseFeedback, setPlayPauseFeedback] = useState<'play' | 'pause' | null>(null);

  const isFullscreenActive = isNativeFullscreen || isExpandedTheater || isRotatedLandscape;
  const video = watchState.video;
  const uploadDisabled = isUploading || !isConnected;
  const displayedTimeSec = scrubSec !== null ? scrubSec : currentTimeSec;
  const progressPct =
    durationSec > 0 ? Math.min(100, Math.max(0, (displayedTimeSec / durationSec) * 100)) : 0;

  const remotePeers = useMemo(
    () => peers.filter((p) => p.id !== selfId),
    [peers, selfId]
  );

  const watchingParticipants = useMemo(() => {
    const peerById = new Map(peers.map((p) => [p.id, p]));
    const readySet = new Set(watchState.readyPeerIds);
    const list: Array<{
      id: string;
      name: string;
      initials: string;
      accentColor: string;
      avatarUrl?: string;
    }> = [];

    const selfInitials =
      selfName
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() || '')
        .join('') || 'YO';

    list.push({
      id: selfId,
      name: 'You',
      initials: selfInitials,
      accentColor: selfAvatarColor,
      avatarUrl: selfAvatarUrl,
    });

    for (const id of readySet) {
      if (id === selfId) continue;
      const p = peerById.get(id);
      if (p) {
        list.push({
          id: p.id,
          name: p.shortName || p.name,
          initials: p.initials,
          accentColor: p.accentColor,
          avatarUrl: p.avatarUrl,
        });
      }
    }
    return list;
  }, [peers, selfAvatarColor, selfAvatarUrl, selfId, selfName, watchState.readyPeerIds]);

  const watchingCount = watchingParticipants.length;

  const showHudRef = useRef<boolean>(showHud);
  useEffect(() => {
    showHudRef.current = showHud;
  }, [showHud]);

  const clearHudTimer = useCallback(() => {
    if (hudTimerRef.current !== null) {
      window.clearTimeout(hudTimerRef.current);
      hudTimerRef.current = null;
    }
  }, []);

  const scheduleHudHide = useCallback(() => {
    clearHudTimer();
    if (watchState.playing && scrubSec === null && !isFsReactionsOpen) {
      hudTimerRef.current = window.setTimeout(() => {
        setShowHud(false);
        hudTimerRef.current = null;
      }, 3600);
    }
  }, [clearHudTimer, isFsReactionsOpen, scrubSec, watchState.playing]);

  const revealHudTemporarily = useCallback(() => {
    setShowHud(true);
    scheduleHudHide();
  }, [scheduleHudHide]);

  useEffect(() => {
    if (!watchState.playing || scrubSec !== null || isFsReactionsOpen) {
      setShowHud(true);
      clearHudTimer();
    } else {
      scheduleHudHide();
    }
    return clearHudTimer;
  }, [clearHudTimer, isFsReactionsOpen, scheduleHudHide, scrubSec, watchState.playing]);

  const unlockScreenOrientation = useCallback(() => {
    setIsOsLandscapeLocked(false);
    try {
      const orientation = window.screen?.orientation as ScreenOrientationLockable | undefined;
      if (orientation && typeof orientation.unlock === 'function') {
        orientation.unlock();
      }
    } catch {
      // Orientation unlock not supported on this browser
    }
  }, []);

  const exitAllFullscreen = useCallback(async () => {
    setIsFsReactionsOpen(false);
    setIsRotatedLandscape(false);
    setIsExpandedTheater(false);
    setVideoFit('contain');
    unlockScreenOrientation();
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen exit error
    }
  }, [unlockScreenOrientation]);

  useEffect(() => {
    const onFsChange = () => {
      const active = Boolean(document.fullscreenElement);
      setIsNativeFullscreen(active);
      if (!active) {
        setIsOsLandscapeLocked(false);
        unlockScreenOrientation();
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
    };
  }, [unlockScreenOrientation]);

  // Clean up orientation lock and timers on unmount or video clear
  useEffect(() => {
    if (!video && isFullscreenActive) {
      void exitAllFullscreen();
    }
  }, [exitAllFullscreen, isFullscreenActive, video]);

  useEffect(() => {
    return () => {
      clearHudTimer();
      if (seekFeedbackTimerRef.current !== null) {
        window.clearTimeout(seekFeedbackTimerRef.current);
      }
      if (playPauseFeedbackTimerRef.current !== null) {
        window.clearTimeout(playPauseFeedbackTimerRef.current);
      }
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
      }
      unlockScreenOrientation();
    };
  }, [clearHudTimer, unlockScreenOrientation]);

  // Fullscreen toggle: reliable across Host & Guest on both desktop and mobile WebViews
  const handleToggleFullscreen = useCallback(async () => {
    triggerNativeHaptic('light');
    if (isFullscreenActive) {
      await exitAllFullscreen();
      return;
    }

    const target = stageRef.current;
    let enteredNative = false;
    // Prefer reliable full-viewport cinema overlay on touch mobile/WebView so custom HUD & rotation never get clipped
    const isCoarsePointer =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;

    if (!isCoarsePointer && target && typeof target.requestFullscreen === 'function') {
      try {
        await target.requestFullscreen();
        enteredNative = true;
      } catch {
        enteredNative = false;
      }
    }

    if (!enteredNative) {
      setIsExpandedTheater(true);
    }
    revealHudTemporarily();
  }, [exitAllFullscreen, isFullscreenActive, revealHudTemporarily]);

  // Screen Rotate toggle: tries OS landscape lock when native fullscreen is supported, otherwise seamless 90deg CSS landscape fullscreen
  const handleToggleRotateScreen = useCallback(async () => {
    triggerNativeHaptic('light');

    // If currently in rotated or OS-locked landscape mode, restore portrait cleanly
    if (isRotatedLandscape || isOsLandscapeLocked) {
      setIsRotatedLandscape(false);
      setIsFsReactionsOpen(false);
      unlockScreenOrientation();
      if (!document.fullscreenElement) {
        setIsExpandedTheater(false);
      } else {
        try {
          await document.exitFullscreen();
        } catch {
          // Ignore exit error
        }
      }
      return;
    }

    const isPortraitViewport = window.innerHeight >= window.innerWidth;

    // On already-landscape screens (desktop or physically rotated tablet), toggle fullscreen cleanly
    if (!isPortraitViewport) {
      await handleToggleFullscreen();
      return;
    }

    // Try native OS landscape lock first (if browser allows it cleanly)
    let osRotated = false;
    const target = stageRef.current;
    const orientation = window.screen?.orientation as ScreenOrientationLockable | undefined;
    if (
      target &&
      typeof target.requestFullscreen === 'function' &&
      orientation &&
      typeof orientation.lock === 'function'
    ) {
      try {
        if (!document.fullscreenElement) {
          await target.requestFullscreen();
        }
        await orientation.lock('landscape');
        osRotated = true;
      } catch {
        osRotated = false;
      }
    }

    if (osRotated) {
      setIsOsLandscapeLocked(true);
      if (!document.fullscreenElement) {
        setIsExpandedTheater(true);
      }
    } else {
      // Seamless 90deg CSS landscape fullscreen — works 100% reliably on Host & Guest mobile browsers and Android WebView
      if (document.fullscreenElement) {
        try {
          await document.exitFullscreen();
        } catch {
          // Ignore
        }
      }
      setIsExpandedTheater(true);
      setIsRotatedLandscape(true);
    }

    revealHudTemporarily();
  }, [
    handleToggleFullscreen,
    isOsLandscapeLocked,
    isRotatedLandscape,
    revealHudTemporarily,
    unlockScreenOrientation,
  ]);

  const showSeekFeedback = useCallback((dir: 'back' | 'forward') => {
    setSeekBadge((prev) =>
      prev && prev.dir === dir ? { dir, sec: prev.sec + 10 } : { dir, sec: 10 }
    );
    if (seekFeedbackTimerRef.current !== null) {
      window.clearTimeout(seekFeedbackTimerRef.current);
    }
    seekFeedbackTimerRef.current = window.setTimeout(() => {
      setSeekBadge(null);
      seekFeedbackTimerRef.current = null;
    }, 650);
  }, []);

  const showPlayPauseFeedback = useCallback((action: 'play' | 'pause') => {
    setPlayPauseFeedback(action);
    if (playPauseFeedbackTimerRef.current !== null) {
      window.clearTimeout(playPauseFeedbackTimerRef.current);
    }
    playPauseFeedbackTimerRef.current = window.setTimeout(() => {
      setPlayPauseFeedback(null);
      playPauseFeedbackTimerRef.current = null;
    }, 550);
  }, []);

  const triggerPlayPauseWithFeedback = useCallback(() => {
    const result = onTogglePlayPause();
    const nextAction: 'play' | 'pause' =
      typeof result === 'boolean'
        ? result
          ? 'play'
          : 'pause'
        : watchState.playing
          ? 'pause'
          : 'play';
    showPlayPauseFeedback(nextAction);
  }, [onTogglePlayPause, showPlayPauseFeedback, watchState.playing]);

  // Real mobile/desktop touch player gestures:
  // Double-tap center = Play/Pause (Host) or Fullscreen (Guest)
  // Double-tap left/right = Rewind/Forward 10s (Host, accumulates on rapid taps)
  // Single tap = Toggle minimal bottom/top HUD controls
  const handleStageTap = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!video) return;
      if (needsAudioUnlock) {
        onUnmuteAndUnlock();
        return;
      }

      if (isFsReactionsOpen) {
        setIsFsReactionsOpen(false);
        return;
      }

      const rect = e.currentTarget.getBoundingClientRect();
      const rotated = isRotatedLandscape && !isNativeFullscreen;
      const relX = rotated
        ? rect.height > 0
          ? (e.clientY - rect.top) / rect.height
          : 0.5
        : rect.width > 0
          ? (e.clientX - rect.left) / rect.width
          : 0.5;
      const zone: 'left' | 'center' | 'right' =
        relX < 0.3 ? 'left' : relX > 0.7 ? 'right' : 'center';

      const now = Date.now();
      const prev = lastTapRef.current;

      if (prev && now - prev.time < 320 && prev.zone === zone) {
        if (singleTapTimerRef.current !== null) {
          window.clearTimeout(singleTapTimerRef.current);
          singleTapTimerRef.current = null;
        }

        if (zone === 'left' && isHost) {
          lastTapRef.current = { time: now, zone };
          onSkipBy(-10);
          showSeekFeedback('back');
          revealHudTemporarily();
        } else if (zone === 'right' && isHost) {
          lastTapRef.current = { time: now, zone };
          onSkipBy(10);
          showSeekFeedback('forward');
          revealHudTemporarily();
        } else if (zone === 'center' && isHost) {
          lastTapRef.current = null;
          triggerPlayPauseWithFeedback();
        } else {
          lastTapRef.current = null;
          void handleToggleFullscreen();
        }
        return;
      }

      lastTapRef.current = { time: now, zone };

      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
      }

      // Wait briefly past double-tap window so double-tap play/pause or skip feels crisp without HUD flicker
      singleTapTimerRef.current = window.setTimeout(() => {
        singleTapTimerRef.current = null;
        if (!showHudRef.current) {
          setShowHud(true);
          scheduleHudHide();
        } else if (watchState.playing) {
          setShowHud(false);
          clearHudTimer();
        }
      }, 280);
    },
    [
      clearHudTimer,
      handleToggleFullscreen,
      isFsReactionsOpen,
      isHost,
      isNativeFullscreen,
      isRotatedLandscape,
      needsAudioUnlock,
      onSkipBy,
      onUnmuteAndUnlock,
      revealHudTemporarily,
      scheduleHudHide,
      showSeekFeedback,
      triggerPlayPauseWithFeedback,
      video,
      watchState.playing,
    ]
  );

  // Keyboard shortcuts for desktop video player comfort
  useEffect(() => {
    if (!video) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      if (e.key === 'Escape' && isFullscreenActive) {
        e.preventDefault();
        void exitAllFullscreen();
      } else if (e.key === ' ' && isHost) {
        e.preventDefault();
        triggerPlayPauseWithFeedback();
        revealHudTemporarily();
      } else if (e.key === 'ArrowLeft' && isHost) {
        e.preventDefault();
        onSkipBy(-10);
        showSeekFeedback('back');
        revealHudTemporarily();
      } else if (e.key === 'ArrowRight' && isHost) {
        e.preventDefault();
        onSkipBy(10);
        showSeekFeedback('forward');
        revealHudTemporarily();
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        void handleToggleFullscreen();
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        onToggleMute();
        revealHudTemporarily();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    exitAllFullscreen,
    handleToggleFullscreen,
    isFullscreenActive,
    isHost,
    onSkipBy,
    onToggleMute,
    revealHudTemporarily,
    showSeekFeedback,
    triggerPlayPauseWithFeedback,
    video,
  ]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const picked = input.files?.[0];
    if (picked) {
      onSelectVideoFile(picked);
    }
    window.setTimeout(() => {
      if (input) input.value = '';
    }, 0);
  };

  const handleCycleSpeed = useCallback(() => {
    const idx = WATCH_PARTY_SPEEDS.indexOf(
      watchState.playbackRate as (typeof WATCH_PARTY_SPEEDS)[number]
    );
    const next = WATCH_PARTY_SPEEDS[(idx + 1) % WATCH_PARTY_SPEEDS.length];
    onChangeRate(next);
    revealHudTemporarily();
  }, [onChangeRate, revealHudTemporarily, watchState.playbackRate]);

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsDraggingFile(false);
      if (!isHost || uploadDisabled) return;
      const dropped = e.dataTransfer.files?.[0];
      if (dropped) {
        onSelectVideoFile(dropped);
      }
    },
    [isHost, onSelectVideoFile, uploadDisabled]
  );

  const commitScrub = useCallback(() => {
    if (scrubSec !== null) {
      onSeek(scrubSec);
      setScrubSec(null);
    }
  }, [onSeek, scrubSec]);

  const effectiveVolume = isMuted ? 0 : volume;
  const shouldCssRotate = isRotatedLandscape && !isNativeFullscreen;

  return (
    <div
      onDragOver={(e) => {
        if (!isHost || uploadDisabled) return;
        e.preventDefault();
        setIsDraggingFile(true);
      }}
      onDragLeave={() => setIsDraggingFile(false)}
      onDrop={handleDrop}
      className="flex-1 flex flex-col min-h-0 min-w-0 w-full h-full bg-white dark:bg-[#161B22] overflow-x-hidden transition-colors"
    >
      {/* Hidden Web file input */}
      <input
        id={fileInputId}
        type="file"
        accept="video/*,.mp4,.webm,.mov,.m4v,.mkv"
        disabled={uploadDisabled}
        className="sr-only"
        onChange={handleFileChange}
      />

      {/* Minimal Top Header (Duplicate top Add People button removed) */}
      <header className="shrink-0 pt-[env(safe-area-inset-top)] border-b border-[#E6E8EC] dark:border-[#282E37] bg-white/95 dark:bg-[#161B22]/95 backdrop-blur-xl">
        <div className="h-14 px-3 sm:px-5 flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="md:hidden w-10 h-10 -ml-1 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0 transition-colors"
              aria-label="Back to Features list"
            >
              <ArrowLeft className="w-5 h-5" strokeWidth={1.9} />
            </button>
            <div className="min-w-0">
              <h2 className="text-[15.5px] font-semibold tracking-[-0.01em] text-[#111827] dark:text-[#E9EDF2] truncate leading-tight">
                {video ? video.title : 'Watch Party'}
              </h2>
              <p className="text-[12px] text-[#65676B] dark:text-[#9CA3AF] truncate tabular-nums leading-tight mt-0.5">
                {watchingCount}/{Math.max(1, onlinePeerCount)} watching
                {video && video.sizeBytes > 0 ? ` · ${formatFileSize(video.sizeBytes)}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {isHost && video && (
              <button
                type="button"
                onClick={onClearVideo}
                className="w-10 h-10 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] hover:text-[#DC2626] dark:hover:text-red-400 flex items-center justify-center transition-colors shrink-0"
                aria-label="Remove video"
                title="Remove Video"
              >
                <Trash2 className="w-[18px] h-[18px]" strokeWidth={1.85} />
              </button>
            )}

            {!isHost && onLeaveActivity && (
              <button
                type="button"
                onClick={onLeaveActivity}
                className="h-9 px-3 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] hover:text-[#DC2626] dark:hover:text-red-400 text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-colors shrink-0 whitespace-nowrap"
                aria-label="Exit Watch Party"
              >
                <LogOut className="w-3.5 h-3.5" strokeWidth={1.85} />
                <span>Exit</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Inline Connection / Error / Invite Confirmation Strips */}
      {!isConnected && (
        <div
          role="status"
          className="shrink-0 px-4 sm:px-6 py-2 bg-amber-50/90 dark:bg-amber-950/35 border-b border-amber-200/70 dark:border-amber-800/40 text-[12px] text-amber-800 dark:text-amber-300 flex items-center justify-center gap-2 text-center"
        >
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          <span className="min-w-0 break-words">
            {isHost
              ? 'Local Server is offline. Turn ON Local Server first to stream video.'
              : 'Reconnecting to Host server…'}
          </span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="shrink-0 px-4 sm:px-6 py-2 bg-red-50/90 dark:bg-red-950/35 border-b border-red-200/70 dark:border-red-800/40 text-[12px] text-red-700 dark:text-red-300 text-center break-words"
        >
          {error}
        </div>
      )}

      {inviteNotice && (
        <div
          role="status"
          className="shrink-0 px-4 sm:px-6 py-2 bg-[#EBF4FF] dark:bg-[#152942] border-b border-[#C5DFFF] dark:border-[#22426A] text-[12px] font-medium text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center gap-1.5"
        >
          <Check className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
          <span>{inviteNotice}</span>
        </div>
      )}

      {/* Main Scrollable Cinema Surface */}
      <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden custom-scrollbar flex flex-col">
        {/* Fullscreen / Rotated Cinema Backdrop Wrapper */}
        <div
          className={
            isFullscreenActive && !isNativeFullscreen
              ? 'fixed inset-0 z-[140] bg-black overflow-hidden'
              : 'w-full shrink-0'
          }
        >
          {/* Real Video Player Stage */}
          <div
            ref={stageRef}
            onPointerMove={(e) => {
              if (video && e.pointerType === 'mouse') {
                revealHudTemporarily();
              }
            }}
            onClick={video ? handleStageTap : undefined}
            style={
              shouldCssRotate
                ? {
                    position: 'fixed',
                    top: '50%',
                    left: '50%',
                    width: '100dvh',
                    height: '100vw',
                    transform: 'translate(-50%, -50%) rotate(90deg)',
                    transformOrigin: 'center center',
                  }
                : undefined
            }
            className={`relative bg-[#06090F] overflow-hidden select-none touch-manipulation flex items-center justify-center ${
              shouldCssRotate
                ? 'shrink-0'
                : isFullscreenActive
                  ? 'w-full h-full'
                  : 'w-full aspect-video max-h-[48dvh] sm:max-h-[54dvh] lg:max-h-[58dvh]'
            } ${isDraggingFile ? 'ring-2 ring-inset ring-[#007AFF]' : ''}`}
          >
            {video && videoSrc ? (
              <>
                <video
                  key={video.videoId}
                  ref={registerVideoElement}
                  src={videoSrc}
                  playsInline
                  preload="auto"
                  onLoadedMetadata={onVideoLoadedMetadata}
                  onCanPlay={onVideoCanPlay}
                  onWaiting={onVideoWaiting}
                  onPlaying={onVideoPlaying}
                  onTimeUpdate={onVideoTimeUpdate}
                  onEnded={onVideoEnded}
                  onError={onVideoError}
                  className={`w-full h-full bg-black cursor-pointer transition-[object-fit] ${
                    videoFit === 'cover' && isFullscreenActive ? 'object-cover' : 'object-contain'
                  }`}
                />

                {/* Buffering Spinner (non-blocking) */}
                {isBuffering && watchState.playing && (
                  <div className="absolute inset-0 flex items-center justify-center bg-black/20 pointer-events-none z-10">
                    <div className="w-12 h-12 rounded-full bg-black/55 backdrop-blur-md flex items-center justify-center">
                      <Loader2 className="w-6 h-6 text-white animate-spin" />
                    </div>
                  </div>
                )}

                {/* Double-tap ±10s Seek Ripple Feedback (accumulates on rapid taps) */}
                {seekBadge && (
                  <div
                    className={`absolute top-1/2 -translate-y-1/2 ${
                      seekBadge.dir === 'back' ? 'left-8 sm:left-14' : 'right-8 sm:right-14'
                    } px-3.5 py-2 rounded-full bg-black/70 backdrop-blur-md text-white text-[13px] font-semibold inline-flex items-center gap-1.5 pointer-events-none z-30 tab-fade-enter`}
                  >
                    {seekBadge.dir === 'back' ? (
                      <>
                        <RotateCcw className="w-4 h-4" strokeWidth={2} />
                        <span>-{seekBadge.sec}s</span>
                      </>
                    ) : (
                      <>
                        <RotateCw className="w-4 h-4" strokeWidth={2} />
                        <span>+{seekBadge.sec}s</span>
                      </>
                    )}
                  </div>
                )}

                {/* Autoplay Audio Unlock Trigger */}
                {needsAudioUnlock && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onUnmuteAndUnlock();
                    }}
                    className="absolute top-3.5 left-3.5 h-9 px-3.5 rounded-full bg-black/75 hover:bg-black/90 text-white text-[12px] font-semibold inline-flex items-center gap-1.5 backdrop-blur-md transition-colors z-40"
                  >
                    <VolumeX className="w-4 h-4 text-[#4DA3FF]" />
                    <span>Tap to Unmute</span>
                  </button>
                )}

                {/* Floating Cinema Reactions */}
                <FloatingReactionsOverlay
                  reactions={reactions}
                  bottomClass={isFullscreenActive ? 'bottom-20' : 'bottom-16'}
                />

                {/* Fullscreen / Rotated Top Minimal HUD Bar */}
                {isFullscreenActive && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className={`absolute inset-x-0 top-0 pt-[max(0.75rem,env(safe-area-inset-top))] pb-8 px-4 sm:px-6 bg-gradient-to-b from-black/80 via-black/35 to-transparent flex items-center justify-between gap-3 transition-opacity duration-200 z-30 ${
                      showHud ? 'opacity-100' : 'opacity-0 pointer-events-none'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <button
                        type="button"
                        onClick={() => void exitAllFullscreen()}
                        className="w-10 h-10 -ml-1 rounded-full bg-black/35 hover:bg-white/15 text-white flex items-center justify-center transition-colors shrink-0"
                        aria-label="Exit fullscreen"
                      >
                        <ArrowLeft className="w-5 h-5" strokeWidth={2} />
                      </button>
                      <div className="min-w-0">
                        <p className="text-[14.5px] font-semibold text-white truncate leading-tight">
                          {video.title}
                        </p>
                        <p className="text-[11.5px] text-white/75 tabular-nums truncate mt-0.5">
                          {watchingCount} watching
                          {!isHost ? (watchState.playing ? ' · Synced' : ' · Paused by Host') : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          triggerNativeHaptic('light');
                          setVideoFit((prev) => (prev === 'contain' ? 'cover' : 'contain'));
                          revealHudTemporarily();
                        }}
                        className="h-9 px-3 rounded-full bg-black/40 hover:bg-white/18 text-white text-[12px] font-medium inline-flex items-center gap-1.5 backdrop-blur-sm transition-colors"
                        aria-label={videoFit === 'contain' ? 'Fill screen' : 'Fit video'}
                        title={videoFit === 'contain' ? 'Fill Screen' : 'Original Fit'}
                      >
                        {videoFit === 'contain' ? (
                          <Expand className="w-3.5 h-3.5" strokeWidth={1.9} />
                        ) : (
                          <Shrink className="w-3.5 h-3.5" strokeWidth={1.9} />
                        )}
                        <span className="hidden sm:inline">
                          {videoFit === 'contain' ? 'Fill' : 'Fit'}
                        </span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Non-blocking Double-Tap Play/Pause Transient Feedback & Guest Paused Status */}
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-20">
                  {playPauseFeedback && (
                    <div className="w-14 h-14 rounded-full bg-black/65 backdrop-blur-md text-white flex items-center justify-center shadow-lg tab-fade-enter">
                      {playPauseFeedback === 'play' ? (
                        <Play className="w-6 h-6 fill-current ml-0.5" />
                      ) : (
                        <Pause className="w-6 h-6 fill-current" />
                      )}
                    </div>
                  )}
                  {!isHost && !watchState.playing && !playPauseFeedback && (
                    <div className="px-4 py-2 rounded-full bg-black/65 backdrop-blur-md text-white/90 text-[12.5px] font-medium">
                      Paused by Host
                    </div>
                  )}
                </div>

                {/* Minimal Always-Reachable Fullscreen / Rotated Reaction Tray */}
                {isFullscreenActive && isFsReactionsOpen && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="absolute bottom-[74px] inset-x-3 sm:inset-x-auto sm:right-5 z-40 flex justify-end"
                  >
                    <div className="max-w-full flex items-center gap-1 px-2 py-1.5 rounded-full bg-black/75 backdrop-blur-xl border border-white/15 shadow-2xl overflow-x-auto no-scrollbar tab-fade-enter">
                      {WATCH_PARTY_REACTIONS.map((emoji) => {
                        const label = WATCH_PARTY_REACTION_LABELS[emoji];
                        return (
                          <button
                            key={emoji}
                            type="button"
                            disabled={!isConnected}
                            onClick={() => {
                              onSendReaction(emoji);
                            }}
                            className="shrink-0 w-10 h-10 rounded-full hover:bg-white/15 active:scale-90 text-[20px] leading-none flex items-center justify-center transition-transform disabled:opacity-35"
                            aria-label={`React with ${label}`}
                            title={label}
                          >
                            {emoji}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => setIsFsReactionsOpen(false)}
                        className="shrink-0 w-8 h-8 rounded-full hover:bg-white/15 text-white/75 hover:text-white flex items-center justify-center ml-0.5"
                        aria-label="Close reactions"
                      >
                        <X className="w-4 h-4" strokeWidth={2} />
                      </button>
                    </div>
                  </div>
                )}

                {/* Subtle Floating Reaction Trigger when Fullscreen HUD is Hidden */}
                {isFullscreenActive && !showHud && !isFsReactionsOpen && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      triggerNativeHaptic('light');
                      setShowHud(true);
                      setIsFsReactionsOpen(true);
                    }}
                    className="absolute bottom-4 right-4 w-10 h-10 rounded-full bg-black/45 hover:bg-black/70 text-white/90 backdrop-blur-md border border-white/12 flex items-center justify-center transition-all active:scale-90 z-30"
                    aria-label="Send reaction"
                    title="Reactions"
                  >
                    <SmilePlus className="w-[18px] h-[18px]" strokeWidth={1.85} />
                  </button>
                )}

                {/* Professional Minimal Bottom Player Controls HUD */}
                <div
                  onClick={(e) => e.stopPropagation()}
                  className={`absolute inset-x-0 bottom-0 pt-10 px-3 sm:px-5 bg-gradient-to-t from-black/85 via-black/45 to-transparent transition-opacity duration-200 z-30 ${
                    isFullscreenActive
                      ? 'pb-[max(0.875rem,env(safe-area-inset-bottom))]'
                      : 'pb-2.5 sm:pb-3'
                  } ${showHud ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
                >
                  {/* Precision Scrubber Bar */}
                  <div className="relative w-full h-6 flex items-center group">
                    <div className="w-full h-1 group-hover:h-1.5 rounded-full bg-white/25 overflow-hidden transition-all pointer-events-none">
                      <div
                        className="h-full bg-[#007AFF] transition-[width] duration-100"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                    {isHost && (
                      <div
                        className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-white preserve-white shadow-md scale-90 group-hover:scale-110 transition-transform"
                        style={{ left: `${progressPct}%` }}
                      />
                    )}
                    {isHost && (
                      <input
                        type="range"
                        min={0}
                        max={durationSec > 0 ? durationSec : 1}
                        step={0.5}
                        value={Math.min(displayedTimeSec, durationSec || 1)}
                        onChange={(e) => setScrubSec(Number(e.target.value))}
                        onMouseUp={commitScrub}
                        onTouchEnd={commitScrub}
                        onKeyUp={commitScrub}
                        aria-label="Seek video timeline"
                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                      />
                    )}
                  </div>

                  {/* Single Clean Bottom Control Row */}
                  <div className="flex items-center justify-between gap-2 text-white">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <button
                        type="button"
                        onClick={() => {
                          onToggleMute();
                          revealHudTemporarily();
                        }}
                        className="w-9 h-9 -ml-1 rounded-full hover:bg-white/15 text-white flex items-center justify-center transition-colors shrink-0"
                        aria-label={effectiveVolume === 0 ? 'Unmute' : 'Mute'}
                      >
                        {effectiveVolume === 0 ? (
                          <VolumeX className="w-4 h-4" strokeWidth={1.9} />
                        ) : effectiveVolume < 0.5 ? (
                          <Volume1 className="w-4 h-4" strokeWidth={1.9} />
                        ) : (
                          <Volume2 className="w-4 h-4" strokeWidth={1.9} />
                        )}
                      </button>

                      <div className="flex items-center gap-1.5 text-[12px] font-medium tabular-nums text-white/95 min-w-0">
                        <span>{formatMediaTime(displayedTimeSec)}</span>
                        <span className="text-white/45">/</span>
                        <span className="text-white/75">{formatMediaTime(durationSec)}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
                      {/* Host Speed Cycle */}
                      {isHost && (
                        <button
                          type="button"
                          onClick={handleCycleSpeed}
                          className="h-9 px-2.5 rounded-full hover:bg-white/15 text-white text-[12px] font-semibold tabular-nums transition-colors"
                          aria-label="Change playback speed"
                          title="Playback speed"
                        >
                          {watchState.playbackRate}x
                        </button>
                      )}

                      {/* Guest Quick Resync */}
                      {!isHost && (
                        <button
                          type="button"
                          onClick={() => {
                            onResyncNow();
                            revealHudTemporarily();
                          }}
                          className="h-9 px-2.5 rounded-full hover:bg-white/15 text-white text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors"
                          aria-label="Resync video with host"
                          title="Resync"
                        >
                          <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.9} />
                          <span className="hidden sm:inline">Resync</span>
                        </button>
                      )}

                      {/* Minimal Reaction Trigger Button in Fullscreen / Rotated Mode */}
                      {isFullscreenActive && (
                        <button
                          type="button"
                          onClick={() => {
                            triggerNativeHaptic('light');
                            setIsFsReactionsOpen((prev) => !prev);
                          }}
                          className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
                            isFsReactionsOpen
                              ? 'bg-[#007AFF] text-white'
                              : 'hover:bg-white/15 text-white'
                          }`}
                          aria-label="Toggle reactions"
                          title="Reactions"
                        >
                          <SmilePlus className="w-[18px] h-[18px]" strokeWidth={1.9} />
                        </button>
                      )}

                      {/* Screen Rotate Button (Landscape / Portrait) */}
                      <button
                        type="button"
                        onClick={() => void handleToggleRotateScreen()}
                        className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
                          isRotatedLandscape || isOsLandscapeLocked
                            ? 'bg-[#007AFF] text-white'
                            : 'hover:bg-white/15 text-white'
                        }`}
                        aria-label={
                          isRotatedLandscape || isOsLandscapeLocked
                            ? 'Rotate back to portrait'
                            : 'Rotate to landscape'
                        }
                        title={
                          isRotatedLandscape || isOsLandscapeLocked
                            ? 'Portrait'
                            : 'Rotate Landscape'
                        }
                      >
                        <Smartphone
                          className={`w-4 h-4 transition-transform duration-200 ${
                            isRotatedLandscape || isOsLandscapeLocked ? 'rotate-0' : 'rotate-90'
                          }`}
                          strokeWidth={1.9}
                        />
                      </button>

                      {/* Fullscreen Toggle */}
                      <button
                        type="button"
                        onClick={() => void handleToggleFullscreen()}
                        className="w-9 h-9 rounded-full hover:bg-white/15 text-white flex items-center justify-center transition-colors"
                        aria-label={isFullscreenActive ? 'Exit fullscreen' : 'Enter fullscreen'}
                        title={isFullscreenActive ? 'Exit Fullscreen' : 'Fullscreen'}
                      >
                        {isFullscreenActive ? (
                          <Minimize2 className="w-4 h-4" strokeWidth={1.9} />
                        ) : (
                          <Maximize2 className="w-4 h-4" strokeWidth={1.9} />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              /* Minimal Empty Cinema Stage (Duplicate screen Add People button removed) */
              <div
                className="relative w-full h-full flex flex-col items-center justify-center px-6 py-8 text-center"
                style={{
                  backgroundImage:
                    'radial-gradient(ellipse 75% 65% at 50% 0%, rgba(0, 122, 255, 0.24), rgba(6, 9, 15, 0) 70%)',
                }}
              >
                {isUploading ? (
                  <div className="w-full max-w-xs flex flex-col items-center">
                    <Loader2 className="w-7 h-7 text-[#4DA3FF] animate-spin mb-3" />
                    <p className="text-[14px] font-semibold text-white">
                      Preparing local stream…
                    </p>
                    <p className="mt-1 text-xs text-slate-400 tabular-nums">{uploadProgress}%</p>
                    <div className="absolute inset-x-0 bottom-0 h-[3px] bg-white/10">
                      <div
                        className="h-full bg-[#007AFF] transition-[width] duration-150"
                        style={{ width: `${Math.max(8, uploadProgress)}%` }}
                      />
                    </div>
                  </div>
                ) : isHost ? (
                  <>
                    <p className="text-[12px] font-semibold text-[#4DA3FF]">
                      {isDraggingFile ? 'Drop video to start' : 'Local Cinema'}
                    </p>
                    <h3 className="mt-1.5 text-[20px] sm:text-[23px] font-semibold tracking-tight text-white [text-wrap:balance]">
                      Watch together offline
                    </h3>
                    <p className="mt-1.5 text-[12.5px] sm:text-[13.5px] text-slate-400 max-w-sm leading-relaxed">
                      Pick any video from this device. Everyone on your Wi-Fi stays perfectly in sync.
                    </p>

                    <div className="mt-5 flex items-center justify-center">
                      {isNativeAndroid ? (
                        <button
                          type="button"
                          disabled={uploadDisabled}
                          onClick={onPickNativeVideo}
                          className="h-11 px-6 rounded-full bg-white preserve-white hover:bg-slate-100 disabled:opacity-40 text-[#0F172A] text-[13.5px] font-semibold inline-flex items-center gap-2 transition-all active:scale-[0.98] whitespace-nowrap"
                        >
                          <Film className="w-4 h-4 shrink-0 text-[#0F172A]" />
                          <span className="text-[#0F172A]">Choose Video</span>
                        </button>
                      ) : (
                        <label
                          htmlFor={uploadDisabled ? undefined : fileInputId}
                          role="button"
                          tabIndex={uploadDisabled ? -1 : 0}
                          aria-disabled={uploadDisabled}
                          onKeyDown={(e) => {
                            if (!uploadDisabled && (e.key === 'Enter' || e.key === ' ')) {
                              e.preventDefault();
                              document.getElementById(fileInputId)?.click();
                            }
                          }}
                          className={`h-11 px-6 rounded-full bg-white preserve-white text-[#0F172A] text-[13.5px] font-semibold inline-flex items-center gap-2 transition-all select-none whitespace-nowrap ${
                            uploadDisabled
                              ? 'opacity-40 cursor-not-allowed'
                              : 'hover:bg-slate-100 cursor-pointer active:scale-[0.98]'
                          }`}
                        >
                          <Film className="w-4 h-4 shrink-0 text-[#0F172A]" />
                          <span className="text-[#0F172A]">Choose Video</span>
                        </label>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <p className="text-[12px] font-semibold text-[#4DA3FF]">Local Cinema</p>
                    <h3 className="mt-1.5 text-[19px] sm:text-[22px] font-semibold tracking-tight text-white">
                      Waiting for Host
                    </h3>
                    <p className="mt-1.5 text-[12.5px] sm:text-[13.5px] text-slate-400 max-w-xs leading-relaxed">
                      As soon as the Host picks a video, playback starts and syncs automatically here.
                    </p>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Clean Portrait Companion Deck Below Video (Zero Duplicate Play/Pause or Add People Buttons) */}
        <div className="flex-1 w-full max-w-2xl mx-auto min-w-0 px-4 sm:px-6 divide-y divide-[#E6E8EC] dark:divide-[#282E37] flex flex-col">
          {/* Row 1: Emotion-Organized Horizontal Reaction Bar (when video is active) */}
          {video && (
            <PortraitReactionStrip disabled={!isConnected} onSendReaction={onSendReaction} />
          )}

          {/* Row 2: Compact Video Utility Strip (Change Video for Host / Resync for Guest — no duplicate Play/Pause) */}
          {video && (
            <section className="py-3 flex items-center justify-between gap-3 min-w-0">
              {isHost ? (
                <>
                  <div className="min-w-0">
                    <p className="text-[14px] font-semibold text-[#111827] dark:text-[#E9EDF2] truncate">
                      {watchState.playing ? 'Playing in sync' : 'Paused'}
                    </p>
                    <p className="text-[12px] text-[#65676B] dark:text-[#9CA3AF] truncate tabular-nums mt-0.5">
                      Double-tap center to play/pause · Double-tap sides to skip 10s
                    </p>
                  </div>

                  {isNativeAndroid ? (
                    <button
                      type="button"
                      disabled={uploadDisabled}
                      onClick={onPickNativeVideo}
                      className="h-10 px-3.5 rounded-full bg-[#F0F2F5] dark:bg-[#21262D] hover:bg-[#E6E8EC] dark:hover:bg-[#2B3340] disabled:opacity-40 text-[#111827] dark:text-[#E9EDF2] text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-colors shrink-0 whitespace-nowrap"
                    >
                      <FolderOpen className="w-4 h-4 text-[#007AFF] dark:text-[#4DA3FF] shrink-0" strokeWidth={1.85} />
                      <span>Change Video</span>
                    </button>
                  ) : (
                    <label
                      htmlFor={uploadDisabled ? undefined : fileInputId}
                      role="button"
                      tabIndex={uploadDisabled ? -1 : 0}
                      aria-disabled={uploadDisabled}
                      className={`h-10 px-3.5 rounded-full bg-[#F0F2F5] dark:bg-[#21262D] text-[#111827] dark:text-[#E9EDF2] text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-colors select-none shrink-0 whitespace-nowrap ${
                        uploadDisabled
                          ? 'opacity-40 cursor-not-allowed'
                          : 'hover:bg-[#E6E8EC] dark:hover:bg-[#2B3340] cursor-pointer'
                      }`}
                    >
                      <FolderOpen className="w-4 h-4 text-[#007AFF] dark:text-[#4DA3FF] shrink-0" strokeWidth={1.85} />
                      <span>Change Video</span>
                    </label>
                  )}
                </>
              ) : (
                <>
                  <div className="min-w-0">
                    <p className="text-[14px] font-semibold text-[#111827] dark:text-[#E9EDF2] truncate">
                      {watchState.playing ? 'Synced with Host' : 'Paused by Host'}
                    </p>
                    <p className="text-[12px] text-[#65676B] dark:text-[#9CA3AF] mt-0.5 truncate tabular-nums">
                      {watchState.playbackRate}x speed
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleToggleRotateScreen()}
                      className="w-10 h-10 rounded-full bg-[#F0F2F5] dark:bg-[#21262D] hover:bg-[#E6E8EC] dark:hover:bg-[#2B3340] text-[#111827] dark:text-[#E9EDF2] flex items-center justify-center transition-colors active:scale-95 shrink-0"
                      aria-label={
                        isRotatedLandscape || isOsLandscapeLocked
                          ? 'Rotate back to portrait'
                          : 'Rotate to landscape'
                      }
                      title="Rotate Screen"
                    >
                      <Smartphone className="w-4 h-4 rotate-90" strokeWidth={1.9} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleFullscreen()}
                      className="w-10 h-10 rounded-full bg-[#F0F2F5] dark:bg-[#21262D] hover:bg-[#E6E8EC] dark:hover:bg-[#2B3340] text-[#111827] dark:text-[#E9EDF2] flex items-center justify-center transition-colors active:scale-95 shrink-0"
                      aria-label="Enter fullscreen"
                      title="Fullscreen"
                    >
                      <Maximize2 className="w-4 h-4" strokeWidth={1.9} />
                    </button>
                    <button
                      type="button"
                      onClick={onResyncNow}
                      className="h-10 px-4 rounded-full bg-[#007AFF] hover:bg-[#0063D1] text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-colors active:scale-[0.98] shrink-0 whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.9} />
                      <span>Resync</span>
                    </button>
                  </div>
                </>
              )}
            </section>
          )}

          {/* Row 3: People Watching & Single Add People Action */}
          <section className="py-3.5 flex items-center justify-between gap-3 min-w-0">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex items-center -space-x-2 shrink-0">
                {watchingParticipants.slice(0, 4).map((member) => (
                  <div
                    key={member.id}
                    className="rounded-full ring-2 ring-white dark:ring-[#161B22]"
                  >
                    <PeerAvatar
                      name={member.name}
                      initials={member.initials}
                      accentColor={member.accentColor}
                      avatarUrl={member.avatarUrl}
                      size="sm"
                    />
                  </div>
                ))}
              </div>

              <div className="min-w-0">
                <p className="text-[14px] font-semibold text-[#111827] dark:text-[#E9EDF2] truncate">
                  {watchingParticipants.map((m) => m.name).join(', ')}
                </p>
                <p className="text-[12.5px] text-[#65676B] dark:text-[#9CA3AF] truncate tabular-nums">
                  {watchingCount} {watchingCount === 1 ? 'person' : 'people'} in cinema
                  {remotePeers.filter((p) => p.online).length > 0
                    ? ` · ${remotePeers.filter((p) => p.online).length} nearby`
                    : ''}
                </p>
              </div>
            </div>

            {isHost ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    triggerNativeHaptic('light');
                    setIsInviteOpen(true);
                  }}
                  className="h-10 px-3.5 rounded-full bg-[#EBF4FF] dark:bg-[#152942] hover:bg-[#DCEBFF] dark:hover:bg-[#1C3658] text-[#007AFF] dark:text-[#4DA3FF] text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <UserPlus className="w-4 h-4 shrink-0" strokeWidth={1.85} />
                  <span>Add People</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    triggerNativeHaptic('light');
                    onOpenQr();
                  }}
                  className="w-10 h-10 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#E9EDF2] flex items-center justify-center transition-colors shrink-0"
                  aria-label="Show Connect QR Code"
                  title="Show Connect QR Code"
                >
                  <QrCode className="w-[18px] h-[18px]" strokeWidth={1.85} />
                </button>
              </div>
            ) : (
              <span className="text-[12px] font-medium text-[#65676B] dark:text-[#9CA3AF] tabular-nums shrink-0 whitespace-nowrap">
                {watchingCount}/{Math.max(1, onlinePeerCount)}
              </span>
            )}
          </section>

          {/* Row 4: Compact Volume Bar */}
          <section className="mt-auto pt-3.5 pb-[max(16px,env(safe-area-inset-bottom))]">
            <div className="flex items-center justify-between text-[12px] font-medium text-[#65676B] dark:text-[#9CA3AF] mb-1.5 px-0.5">
              <span>Your volume</span>
              <span className="tabular-nums font-semibold text-[#111827] dark:text-[#E9EDF2]">
                {Math.round(effectiveVolume * 100)}%
              </span>
            </div>
            <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
              <button
                type="button"
                onClick={onToggleMute}
                className="w-10 h-10 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#E9EDF2] flex items-center justify-center transition-colors shrink-0 active:scale-95"
                aria-label={effectiveVolume === 0 ? 'Unmute' : 'Mute'}
              >
                {effectiveVolume === 0 ? (
                  <VolumeX className="w-4 h-4" strokeWidth={1.85} />
                ) : effectiveVolume < 0.5 ? (
                  <Volume1 className="w-4 h-4" strokeWidth={1.85} />
                ) : (
                  <Volume2 className="w-4 h-4" strokeWidth={1.85} />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={effectiveVolume}
                onChange={(e) => onChangeVolume(Number(e.target.value))}
                aria-label="Video volume"
                className="flex-1 min-w-0 h-1.5 accent-[#007AFF] cursor-pointer"
              />
              <button
                type="button"
                disabled={effectiveVolume >= 1}
                onClick={() => {
                  triggerNativeHaptic('light');
                  onChangeVolume(Math.min(1, Math.round((effectiveVolume + 0.1) * 10) / 10));
                }}
                className="w-10 h-10 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] disabled:opacity-35 text-[#65676B] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#E9EDF2] flex items-center justify-center transition-colors shrink-0 active:scale-95"
                aria-label="Increase volume"
              >
                <Volume2 className="w-4 h-4" strokeWidth={1.85} />
              </button>
            </div>
          </section>
        </div>
      </div>

      {/* Add People / Invite Bottom Sheet Modal */}
      <WatchPartyInviteModal
        isOpen={isInviteOpen}
        connectedPeers={remotePeers}
        watchingPeerIds={watchState.readyPeerIds}
        videoTitle={video?.title}
        onInvite={onInvitePeers}
        onOpenQr={onOpenQr}
        onClose={() => setIsInviteOpen(false)}
      />
    </div>
  );
};
