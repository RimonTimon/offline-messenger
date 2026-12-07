import { memo, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Cctv,
  Flashlight,
  FlashlightOff,
  Maximize2,
  Power,
  RefreshCw,
  SlidersHorizontal,
  SwitchCamera,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { LiveSignalIndicator } from '../../components/LiveSignalIndicator';
import type { CCTVCameraFeed } from '../../types';

interface CCTVRoomViewProps {
  feeds: CCTVCameraFeed[];
  focusedPeerId: string | null;
  isAudioUnmuted: boolean;
  hostError: string | null;
  onBack: () => void;
  onOpenSelector: () => void;
  onFocusCamera: (peerId: string) => void;
  onBackToGrid: () => void;
  onToggleAudio: () => void;
  onRetryCamera: (peerId: string) => void;
  onStopCamera: (peerId: string) => void;
  onToggleTorch: (peerId: string) => void;
  onSwitchCamera: (peerId: string) => void;
  onEndAll: () => void;
  onClearError: () => void;
}

interface VideoTileProps {
  feed: CCTVCameraFeed;
  isFocused: boolean;
  unmuted: boolean;
  objectFit: 'cover' | 'contain';
  onTapTile?: () => void;
  onToggleTorch: () => void;
  onSwitchCamera: () => void;
  onRetry: () => void;
  onRemove: () => void;
}

const CameraVideoTile = memo(function CameraVideoTile({
  feed,
  isFocused,
  unmuted,
  objectFit,
  onTapTile,
  onToggleTorch,
  onSwitchCamera,
  onRetry,
  onRemove,
}: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (feed.stream) {
      if (el.srcObject !== feed.stream) {
        el.srcObject = feed.stream;
      }
      el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [feed.stream]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = !unmuted;
  }, [unmuted]);

  const isLive = feed.status === 'live' && Boolean(feed.stream);
  const isWaiting = feed.status === 'requesting' || feed.status === 'connecting';
  const isStopped = feed.status === 'exited' || feed.status === 'error';

  return (
    <div
      role={!isFocused && !isStopped ? 'button' : undefined}
      tabIndex={!isFocused && !isStopped ? 0 : undefined}
      onClick={!isFocused && !isStopped ? onTapTile : undefined}
      onKeyDown={(e) => {
        if (!isFocused && !isStopped && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onTapTile?.();
        }
      }}
      className={`relative w-full h-full min-h-0 bg-[#05080E] overflow-hidden select-none ${
        !isFocused && !isStopped ? 'cursor-pointer group' : ''
      }`}
    >
      {/* Live Video Stream */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={!unmuted}
        onLoadedMetadata={(e) => {
          e.currentTarget.play().catch(() => {});
        }}
        className={`w-full h-full transition-opacity duration-200 ${
          objectFit === 'contain' ? 'object-contain' : 'object-cover'
        } ${isLive ? 'opacity-100' : 'opacity-0'}`}
      />

      {/* Connecting / Paused / Exited / Error Fallback Surface */}
      {!isLive && (
        <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center bg-[#0F172A]">
          <div
            className="w-11 h-11 rounded-full flex items-center justify-center text-white text-sm font-semibold mb-2.5"
            style={{ backgroundColor: feed.peerColor }}
          >
            {feed.peerInitials}
          </div>
          <p className="text-sm font-semibold text-white truncate max-w-[90%]">{feed.peerName}</p>
          <p className="mt-1 text-xs text-slate-300 max-w-[240px]">
            {isWaiting
              ? feed.status === 'requesting'
                ? 'Activating rear camera...'
                : 'Establishing direct LAN video...'
              : feed.status === 'paused'
                ? 'Standby while another camera is focused'
                : feed.errorMessage || 'Camera feed ended'}
          </p>

          {isStopped && (
            <div className="mt-3.5 flex items-center gap-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRetry();
                }}
                className="h-9 px-3.5 rounded-xl bg-[#007AFF] hover:bg-[#0063D1] text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.85} />
                <span>Reconnect</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove();
                }}
                className="h-9 px-3 rounded-xl bg-white/10 hover:bg-white/15 text-slate-200 text-xs font-medium transition-colors whitespace-nowrap"
              >
                Remove
              </button>
            </div>
          )}
        </div>
      )}

      {/* Grid-Mode Compact Overlays (Measured scrim for crisp 4.5:1 text legibility) */}
      {!isFocused && (
        <>
          <div className="pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-black/70 via-black/25 to-transparent" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/85 via-black/40 to-transparent" />

          {/* Top-right live signal & quick Flashlight / Camera Flip / Expand controls */}
          <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5 z-10">
            {isLive && (
              <>
                <LiveSignalIndicator
                  bars={feed.signalBars ?? 4}
                  latencyMs={feed.latencyMs ?? null}
                  connected={true}
                  surface="overlay"
                />
                {feed.torchSupported !== false && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleTorch();
                    }}
                    className={`w-8 h-8 rounded-full flex items-center justify-center backdrop-blur-sm transition-colors ${
                      feed.torchOn
                        ? 'bg-amber-400 text-[#0F172A]'
                        : 'bg-black/45 hover:bg-black/65 text-white/90 hover:text-white'
                    }`}
                    aria-label={feed.torchOn ? 'Turn off flashlight' : 'Turn on flashlight'}
                    title={feed.torchOn ? 'Flashlight On' : 'Flashlight'}
                  >
                    {feed.torchOn ? (
                      <Flashlight className="w-3.5 h-3.5" />
                    ) : (
                      <FlashlightOff className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSwitchCamera();
                  }}
                  className="w-8 h-8 rounded-full bg-black/45 hover:bg-black/65 text-white/90 hover:text-white flex items-center justify-center backdrop-blur-sm transition-colors"
                  aria-label="Switch front or rear camera"
                  title={feed.cameraFacing === 'user' ? 'Switch to Rear Camera' : 'Switch to Front Camera'}
                >
                  <SwitchCamera className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            {!isStopped && (
              <span className="w-8 h-8 rounded-full bg-black/45 text-white/85 group-hover:text-white flex items-center justify-center backdrop-blur-sm transition-colors">
                <Maximize2 className="w-3.5 h-3.5" />
              </span>
            )}
          </div>

          {/* Bottom camera identity & unboxed status metadata */}
          <div className="pointer-events-none absolute inset-x-3 bottom-2.5 flex items-end justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold text-white truncate drop-shadow-sm">
                {feed.peerName}
              </p>
              <div className="flex items-center gap-1.5 text-[11px] text-white/75 truncate">
                {isLive && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0"
                    aria-hidden="true"
                  />
                )}
                <span className="tabular-nums">
                  {isLive
                    ? `Live · ${feed.cameraFacing === 'user' ? 'Front' : 'Rear'}${feed.torchOn ? ' · Flash' : ''}`
                    : isWaiting
                      ? 'Connecting'
                      : feed.status === 'exited'
                        ? 'Exited'
                        : 'Offline'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums truncate">{feed.peerIp}</span>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
});

function getDynamicGridClass(count: number): string {
  if (count <= 1) return 'grid-cols-1 grid-rows-1';
  if (count === 2) return 'grid-cols-1 grid-rows-2 md:grid-cols-2 md:grid-rows-1';
  if (count <= 4) return 'grid-cols-2 grid-rows-2';
  if (count <= 6) return 'grid-cols-2 md:grid-cols-3 auto-rows-fr';
  return 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 auto-rows-fr';
}

export function CCTVRoomView({
  feeds,
  focusedPeerId,
  isAudioUnmuted,
  hostError,
  onBack,
  onOpenSelector,
  onFocusCamera,
  onBackToGrid,
  onToggleAudio,
  onRetryCamera,
  onStopCamera,
  onToggleTorch,
  onSwitchCamera,
  onEndAll,
  onClearError,
}: CCTVRoomViewProps) {
  const [focusObjectFit, setFocusObjectFit] = useState<'contain' | 'cover'>('contain');

  const focusedFeed = focusedPeerId ? feeds.find((f) => f.peerId === focusedPeerId) ?? null : null;
  const liveCount = feeds.filter((f) => f.status === 'live').length;

  // FOCUS / FULL-SCREEN MODE (Adaptive 1280x720@30fps + Unmute Toggle + Back to Grid)
  if (focusedFeed) {
    return (
      <div className="flex-1 flex flex-col h-full w-full min-w-0 bg-black text-white relative overflow-hidden">
        {/* Top Focus Header */}
        <header className="absolute inset-x-0 top-0 z-20 px-3 sm:px-4 pt-[max(0.625rem,env(safe-area-inset-top))] pb-3 bg-gradient-to-b from-black/85 via-black/50 to-transparent flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={onBackToGrid}
              className="h-10 px-3 rounded-full bg-white/10 hover:bg-white/18 active:bg-white/24 text-white text-xs font-semibold inline-flex items-center gap-1.5 backdrop-blur-md transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back to Grid</span>
            </button>

            <div className="min-w-0 ml-1">
              <p className="text-sm font-semibold text-white truncate">{focusedFeed.peerName}</p>
              <p className="text-[11px] text-white/70 truncate tabular-nums">
                HD 720p · {focusedFeed.cameraFacing === 'user' ? 'Front' : 'Rear'} Cam
                {focusedFeed.torchOn ? ' · Flash On' : ''} · {focusedFeed.peerIp}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <LiveSignalIndicator
              bars={focusedFeed.signalBars ?? 4}
              latencyMs={focusedFeed.latencyMs ?? null}
              connected={focusedFeed.status === 'live'}
              surface="overlay"
            />
          </div>
        </header>

        {/* Full-Screen High-Res Feed */}
        <div
          className="flex-1 w-full h-full min-h-0"
          onDoubleClick={() =>
            setFocusObjectFit((prev) => (prev === 'contain' ? 'cover' : 'contain'))
          }
        >
          <CameraVideoTile
            feed={focusedFeed}
            isFocused={true}
            unmuted={isAudioUnmuted}
            objectFit={focusObjectFit}
            onToggleTorch={() => onToggleTorch(focusedFeed.peerId)}
            onSwitchCamera={() => onSwitchCamera(focusedFeed.peerId)}
            onRetry={() => onRetryCamera(focusedFeed.peerId)}
            onRemove={() => onStopCamera(focusedFeed.peerId)}
          />
        </div>

        {/* Bottom Thumb-Zone Focus Controls (Audio, Flashlight, Switch Camera, Stop, End All) */}
        <div className="absolute inset-x-0 bottom-0 z-20 px-3 sm:px-4 pt-6 pb-[max(1rem,env(safe-area-inset-bottom))] bg-gradient-to-t from-black/90 via-black/55 to-transparent flex items-center justify-center flex-wrap gap-2 sm:gap-2.5">
          <button
            type="button"
            onClick={onToggleAudio}
            className={`h-11 px-3.5 sm:px-4 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 backdrop-blur-md transition-colors whitespace-nowrap ${
              isAudioUnmuted
                ? 'bg-[#007AFF] text-white'
                : 'bg-white/14 hover:bg-white/22 text-white'
            }`}
          >
            {isAudioUnmuted ? (
              <>
                <Volume2 className="w-4 h-4" />
                <span>Audio</span>
              </>
            ) : (
              <>
                <VolumeX className="w-4 h-4" />
                <span>Unmute</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={focusedFeed.status !== 'live' || focusedFeed.torchSupported === false}
            onClick={() => onToggleTorch(focusedFeed.peerId)}
            className={`h-11 px-3.5 sm:px-4 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 backdrop-blur-md transition-colors whitespace-nowrap disabled:opacity-40 ${
              focusedFeed.torchOn
                ? 'bg-amber-400 text-[#0F172A]'
                : 'bg-white/14 hover:bg-white/22 text-white'
            }`}
            title={
              focusedFeed.torchSupported === false
                ? 'Flashlight not available on this lens'
                : focusedFeed.torchOn
                  ? 'Turn off flashlight'
                  : 'Turn on flashlight'
            }
          >
            {focusedFeed.torchOn ? (
              <>
                <Flashlight className="w-4 h-4" />
                <span>Flash On</span>
              </>
            ) : (
              <>
                <FlashlightOff className="w-4 h-4" />
                <span>Flash</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={focusedFeed.status !== 'live'}
            onClick={() => onSwitchCamera(focusedFeed.peerId)}
            className="h-11 px-3.5 sm:px-4 rounded-full bg-white/14 hover:bg-white/22 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 backdrop-blur-md transition-colors whitespace-nowrap"
            title="Switch Front / Rear camera"
          >
            <SwitchCamera className="w-4 h-4" />
            <span>{focusedFeed.cameraFacing === 'user' ? 'Rear Cam' : 'Front Cam'}</span>
          </button>

          <button
            type="button"
            onClick={() => onStopCamera(focusedFeed.peerId)}
            className="h-11 px-3.5 sm:px-4 rounded-full bg-white/14 hover:bg-white/22 text-white text-xs font-semibold inline-flex items-center gap-1.5 backdrop-blur-md transition-colors whitespace-nowrap"
          >
            <X className="w-4 h-4" />
            <span>Stop</span>
          </button>

          <button
            type="button"
            onClick={onEndAll}
            className="h-11 px-3.5 sm:px-4 rounded-full bg-red-600 hover:bg-red-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Power className="w-4 h-4" />
            <span>End All</span>
          </button>
        </div>
      </div>
    );
  }

  // DYNAMIC GRID MODE (640x360@15fps, Muted by default)
  return (
    <div className="panel-fade-enter flex-1 flex flex-col h-full w-full min-w-0 bg-[#F6F7F9] dark:bg-[#0E1117] text-[#111827] dark:text-[#E9EDF2] overflow-hidden">
      {/* Compact Borderless Top App Bar */}
      <header className="shrink-0 pt-[env(safe-area-inset-top)] bg-white/95 dark:bg-[#161B22]/95 backdrop-blur-xl border-b border-[#E6E8EC] dark:border-[#282E37]">
        <div className="h-14 px-3 sm:px-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="w-10 h-10 -ml-1 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] active:scale-95 text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center transition-all shrink-0"
              aria-label="Back to Features"
            >
              <ArrowLeft className="w-5 h-5" strokeWidth={1.9} />
            </button>

            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-[#111827] dark:text-[#E9EDF2] truncate">CCTV Room</h2>
              <p className="text-[12.5px] text-[#65676B] dark:text-[#9CA3AF] truncate tabular-nums">
                {feeds.length === 0
                  ? 'No cameras selected'
                  : `${liveCount}/${feeds.length} Live · 360p Grid · Muted`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onOpenSelector}
              className="h-9 px-3 rounded-full bg-[#EBF4FF] dark:bg-[#152942] hover:bg-[#DCEBFF] dark:hover:bg-[#1C3658] text-[#007AFF] dark:text-[#4DA3FF] text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={1.85} />
              <span>Cameras</span>
            </button>

            {feeds.length > 0 && (
              <button
                type="button"
                onClick={onEndAll}
                className="h-9 px-3 rounded-full bg-red-50 dark:bg-red-500/15 hover:bg-red-100 dark:hover:bg-red-500/25 text-[#DC2626] dark:text-red-400 text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Power className="w-3.5 h-3.5" strokeWidth={1.85} />
                <span>End All</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Error Banner (if any) */}
      {hostError && (
        <div className="px-4 py-2 bg-[#FEF2F2] dark:bg-red-500/15 border-b border-[#FECACA] dark:border-red-500/30 flex items-center justify-between gap-2 text-xs text-[#B91C1C] dark:text-red-300">
          <span className="truncate">{hostError}</span>
          <button
            type="button"
            onClick={onClearError}
            className="p-1 text-[#DC2626] dark:text-red-400 hover:text-[#991B1B] shrink-0"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Main Dynamic Responsive Multi-Camera Grid */}
      {feeds.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center bg-[#F6F7F9] dark:bg-[#0E1117]">
          <div className="w-14 h-14 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center mb-3.5">
            <Cctv className="w-6 h-6" strokeWidth={1.85} />
          </div>
          <p className="text-[15.5px] font-semibold text-[#111827] dark:text-[#E9EDF2]">CCTV Room Ready</p>
          <p className="mt-1.5 text-[13px] text-[#65676B] dark:text-[#9CA3AF] max-w-[280px] leading-relaxed">
            Select connected devices on your local Wi-Fi to stream their rear cameras here with adaptive low-lag bandwidth.
          </p>
          <button
            type="button"
            onClick={onOpenSelector}
            className="mt-5 h-11 px-6 rounded-full bg-[#007AFF] hover:bg-[#0063D1] active:scale-[0.98] text-white text-[14px] font-semibold shadow-sm shadow-[#007AFF]/20 transition-all whitespace-nowrap"
          >
            Select Cameras
          </button>
        </div>
      ) : (
        <div
          className={`flex-1 min-h-0 grid gap-[2px] bg-[#1E293B] overflow-hidden ${getDynamicGridClass(
            feeds.length
          )}`}
        >
          {feeds.map((feed) => (
            <CameraVideoTile
              key={feed.peerId}
              feed={feed}
              isFocused={false}
              unmuted={false}
              objectFit="cover"
              onTapTile={() => onFocusCamera(feed.peerId)}
              onToggleTorch={() => onToggleTorch(feed.peerId)}
              onSwitchCamera={() => onSwitchCamera(feed.peerId)}
              onRetry={() => onRetryCamera(feed.peerId)}
              onRemove={() => onStopCamera(feed.peerId)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
