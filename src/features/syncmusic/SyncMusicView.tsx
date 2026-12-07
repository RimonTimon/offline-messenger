import React, { useId, useState } from 'react';
import {
  ArrowLeft,
  Disc3,
  FolderOpen,
  LogOut,
  Pause,
  Play,
  Radio,
  Trash2,
  Volume1,
  Volume2,
  VolumeX,
  WifiOff,
} from 'lucide-react';
import { triggerNativeHaptic } from '../../services/localServerBridge';
import type { SyncMusicPlaybackState } from '../../types';

interface SyncMusicViewProps {
  isHost: boolean;
  isConnected: boolean;
  musicState: SyncMusicPlaybackState;
  transferProgress: number;
  statusText: string;
  isLoadingTrack: boolean;
  isLocalTrackReady: boolean;
  audioUnlocked: boolean;
  currentTimeSec: number;
  volume: number;
  error: string | null;
  visualizerBars: number[];
  onlinePeerCount: number;
  onBack: () => void;
  onSelectAudioFile: (file: File) => void;
  isNativeAndroid?: boolean;
  onPickNativeAudio?: () => void;
  onLoadBuiltInBeat: () => void;
  onTogglePlayPause: () => void;
  onSeek: (sec: number) => void;
  onChangeVolume: (vol: number) => void;
  onClearTrack: () => void;
  onUnlockAudio: () => void;
  onLeaveActivity?: () => void;
}

function formatSec(sec: number): string {
  const safe = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const SyncMusicView: React.FC<SyncMusicViewProps> = ({
  isHost,
  isConnected,
  musicState,
  transferProgress,
  statusText,
  isLoadingTrack,
  isLocalTrackReady,
  audioUnlocked,
  currentTimeSec,
  volume,
  error,
  visualizerBars,
  onlinePeerCount,
  onBack,
  onSelectAudioFile,
  isNativeAndroid = false,
  onPickNativeAudio,
  onLoadBuiltInBeat,
  onTogglePlayPause,
  onSeek,
  onChangeVolume,
  onClearTrack,
  onUnlockAudio,
  onLeaveActivity,
}) => {
  const fileInputId = useId();
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const track = musicState.track;
  const duration = track?.durationSec || 0;
  const readyCount = musicState.readyPeerIds.length;
  const uploadDisabled = isLoadingTrack || !isConnected;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (file) {
      onSelectAudioFile(file);
    }
    // Defer resetting input value so Android WebView does not invalidate the File reference mid-read
    window.setTimeout(() => {
      if (input) input.value = '';
    }, 0);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isHost || uploadDisabled) return;
    e.preventDefault();
    setIsDraggingFile(true);
  };

  const handleDragLeave = () => {
    setIsDraggingFile(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    if (!isHost || uploadDisabled) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      onSelectAudioFile(file);
    }
  };

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="panel-fade-enter flex-1 flex flex-col min-h-0 min-w-0 w-full h-full bg-white dark:bg-[#161B22] overflow-x-hidden transition-colors"
    >
      {/* Clean Responsive Top Bar */}
      <header className="shrink-0 pt-[env(safe-area-inset-top)] border-b border-[#E6E8EC] dark:border-[#282E37] bg-white/95 dark:bg-[#161B22]/95 backdrop-blur-xl">
        <div className="h-14 px-3 sm:px-6 flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="md:hidden w-10 h-10 -ml-1 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] flex items-center justify-center shrink-0 transition-colors"
              aria-label="Back to Features list"
            >
              <ArrowLeft className="w-5 h-5" strokeWidth={1.85} />
            </button>
            <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[#111827] dark:text-[#E9EDF2] truncate">
              Sync Music
            </h2>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <span className="text-[12px] font-medium text-[#64748B] dark:text-[#94A3B8] tabular-nums whitespace-nowrap">
              {readyCount}/{Math.max(1, onlinePeerCount)} synced
            </span>
            {isHost && track && (
              <button
                type="button"
                onClick={onClearTrack}
                className="w-9 h-9 rounded-full hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] text-[#64748B] hover:text-[#DC2626] flex items-center justify-center transition-colors shrink-0"
                aria-label="Remove track"
                title="Clear Track"
              >
                <Trash2 className="w-4 h-4" strokeWidth={1.85} />
              </button>
            )}
            {!isHost && onLeaveActivity && (
              <button
                type="button"
                onClick={onLeaveActivity}
                className="h-9 px-2.5 rounded-xl hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] text-[#64748B] hover:text-[#DC2626] text-[12px] font-semibold inline-flex items-center gap-1.5 transition-colors shrink-0 whitespace-nowrap"
                aria-label="Exit Sync Music activity"
                title="Exit Activity"
              >
                <LogOut className="w-3.5 h-3.5" strokeWidth={1.85} />
                <span>Exit</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Visually-hidden native input (no restrictive accept="audio/*" that breaks Android WebView & MIUI/Samsung file managers) */}
      <input
        id={fileInputId}
        type="file"
        disabled={uploadDisabled}
        className="sr-only"
        onChange={handleFileChange}
      />

      {/* Inline Status & Error Notices */}
      {!isConnected && (
        <div
          role="status"
          className="shrink-0 px-4 sm:px-6 py-2.5 bg-amber-50/90 dark:bg-amber-950/35 border-b border-amber-200/70 dark:border-amber-800/40 text-[12px] text-amber-800 dark:text-amber-300 flex items-center justify-center gap-2 text-center"
        >
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          <span className="min-w-0 break-words">
            {isHost
              ? 'Local Server is offline. Turn ON Local Server first to upload & sync music.'
              : 'Reconnecting to Host server…'}
          </span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="shrink-0 px-4 sm:px-6 py-2.5 bg-red-50/90 dark:bg-red-950/35 border-b border-red-200/70 dark:border-red-800/40 text-[12px] text-red-700 dark:text-red-300 text-center break-words"
        >
          {error}
        </div>
      )}

      {/* Responsive Borderless Audio Stage */}
      <div
        className={`flex-1 min-h-0 min-w-0 w-full overflow-y-auto overflow-x-hidden custom-scrollbar px-4 sm:px-8 py-5 sm:py-8 flex flex-col justify-between transition-opacity ${
          isDraggingFile ? 'bg-[#F8FAFC] ring-2 ring-inset ring-slate-400/50' : ''
        }`}
      >
        <div className="w-full max-w-md mx-auto min-w-0 flex-1 flex flex-col justify-center">
          {/* Quiet Status Caption */}
          <div className="text-center mb-5 min-w-0">
            <span className="block text-[12.5px] font-medium text-[#65676B] dark:text-[#9CA3AF] truncate">
              {isDraggingFile ? 'Drop audio file to sync' : statusText}
            </span>
          </div>

          {/* Open-Canvas Architectural Spectrum */}
          <div
            className="h-24 sm:h-36 w-full min-w-0 flex items-end justify-center gap-2 sm:gap-2.5 px-2 sm:px-4 pb-3 border-b border-[#E6E8EC] dark:border-[#282E37] overflow-hidden"
            aria-hidden="true"
          >
            {visualizerBars.map((val, idx) => {
              const clampedPct = Math.max(8, Math.min(100, Math.round(val * 100)));
              return (
                <div
                  key={idx}
                  className={`w-1.5 sm:w-2 rounded-full transition-[height,background-color] duration-75 ${
                    musicState.playing
                      ? 'bg-[#007AFF] dark:bg-[#4DA3FF]'
                      : isLoadingTrack
                        ? 'bg-[#007AFF]/50 dark:bg-[#4DA3FF]/50'
                        : 'bg-[#CBD5E1] dark:bg-[#363D48]'
                  }`}
                  style={{ height: `${clampedPct}%` }}
                />
              );
            })}
          </div>

          {/* Hairline Upload / Sync Progress */}
          {isLoadingTrack && (
            <div className="h-[2px] w-full bg-[#E6E8EC] dark:bg-[#282E37] overflow-hidden -mt-[1px]">
              <div
                className="h-full bg-[#007AFF] transition-[width] duration-150"
                style={{ width: `${Math.max(8, transferProgress)}%` }}
              />
            </div>
          )}

          {/* Track Title — safe wrapping & clamping even for very long unbroken filenames */}
          <div className="mt-6 sm:mt-7 text-center w-full min-w-0 overflow-hidden px-1">
            <h3
              title={track?.title}
              className="text-[18px] sm:text-[21px] font-semibold tracking-tight text-[#0F172A] leading-snug line-clamp-2 [overflow-wrap:anywhere] break-words"
            >
              {track ? track.title : isHost ? 'No Track Loaded' : 'Waiting for Host'}
            </h3>
            {!track && (
              <p className="mt-1.5 text-[12.5px] text-[#64748B] leading-relaxed max-w-xs mx-auto">
                {isHost
                  ? 'Pick a song or start a test beat to play together.'
                  : 'Playback starts automatically in sync with the Host.'}
              </p>
            )}
          </div>

          {/* Minimal Scrubber & Timestamps */}
          {track && (
            <div className="mt-6 w-full min-w-0">
              <input
                type="range"
                min={0}
                max={Math.max(1, duration)}
                step={0.1}
                value={Math.min(Math.max(1, duration), currentTimeSec)}
                disabled={!isHost || !isLocalTrackReady || isLoadingTrack}
                onChange={(e) => onSeek(Number(e.target.value))}
                aria-label="Track position"
                className="w-full h-1.5 accent-[#007AFF] cursor-pointer disabled:cursor-default"
              />
              <div className="mt-1.5 flex items-center justify-between text-[11.5px] font-medium text-[#65676B] dark:text-[#9CA3AF] tabular-nums">
                <span>{formatSec(currentTimeSec)}</span>
                <span>{formatSec(duration)}</span>
              </div>
            </div>
          )}

          {/* Audio Unlock Action (User devices when autoplay is gated) */}
          {!audioUnlocked && track && (
            <div className="mt-5 flex justify-center">
              <button
                type="button"
                onClick={onUnlockAudio}
                className="h-11 px-5 rounded-full bg-[#007AFF] hover:bg-[#0063D1] text-white text-[13px] font-semibold inline-flex items-center justify-center gap-2 transition-colors active:scale-[0.98]"
              >
                <Radio className="w-4 h-4 shrink-0" />
                <span>Tap to Enable Audio</span>
              </button>
            </div>
          )}

          {/* Host Transport Controls — compact & responsive across 320px+ phones */}
          {isHost && (
            <div className="mt-7 w-full min-w-0 flex items-center justify-center gap-2 sm:gap-5">
              {isNativeAndroid && onPickNativeAudio ? (
                <button
                  type="button"
                  disabled={uploadDisabled}
                  onClick={onPickNativeAudio}
                  className={`h-11 px-3 sm:px-4 rounded-xl text-[#0F172A] text-[12.5px] sm:text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors select-none whitespace-nowrap ${
                    uploadDisabled
                      ? 'opacity-40 cursor-not-allowed'
                      : 'hover:bg-[#F1F5F9] cursor-pointer active:scale-[0.98]'
                  }`}
                >
                  <FolderOpen className="w-4 h-4 text-[#64748B] shrink-0" />
                  <span>{track ? 'Change' : 'Choose Music'}</span>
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
                  className={`h-11 px-3 sm:px-4 rounded-xl text-[#0F172A] text-[12.5px] sm:text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors select-none whitespace-nowrap ${
                    uploadDisabled
                      ? 'opacity-40 cursor-not-allowed'
                      : 'hover:bg-[#F1F5F9] cursor-pointer active:scale-[0.98]'
                  }`}
                >
                  <FolderOpen className="w-4 h-4 text-[#64748B] shrink-0" />
                  <span>{track ? 'Change' : 'Choose Music'}</span>
                </label>
              )}

              {track ? (
                <button
                  type="button"
                  onClick={onTogglePlayPause}
                  disabled={isLoadingTrack || !isLocalTrackReady || !isConnected}
                  className="w-14 h-14 rounded-full bg-[#007AFF] hover:bg-[#0063D1] disabled:opacity-40 text-white flex items-center justify-center shadow-[0_6px_18px_rgba(0,122,255,0.28)] transition-all active:scale-95 shrink-0"
                  aria-label={musicState.playing ? 'Pause music' : 'Play music'}
                >
                  {musicState.playing ? (
                    <Pause className="w-6 h-6" />
                  ) : (
                    <Play className="w-6 h-6 ml-0.5" />
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onLoadBuiltInBeat}
                  disabled={uploadDisabled}
                  className="h-11 px-4 sm:px-5 rounded-full bg-[#007AFF] hover:bg-[#0063D1] disabled:opacity-40 text-white text-[13px] font-semibold inline-flex items-center gap-1.5 shadow-[0_4px_12px_rgba(0,122,255,0.22)] transition-colors active:scale-[0.98] whitespace-nowrap shrink-0"
                >
                  <Disc3 className="w-4 h-4 shrink-0" />
                  <span>Test Beat</span>
                </button>
              )}

              {track && (
                <button
                  type="button"
                  onClick={onLoadBuiltInBeat}
                  disabled={uploadDisabled}
                  className="h-11 px-3 sm:px-4 rounded-xl hover:bg-[#F1F5F9] disabled:opacity-40 text-[#0F172A] text-[12.5px] sm:text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                  title="Load 124 BPM Sync Beat"
                >
                  <Disc3 className="w-4 h-4 text-[#64748B] shrink-0" />
                  <span>Beat</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Bottom Hairline Volume Bar (Host controls ALL connected devices; User syncs automatically) */}
        <div className="w-full max-w-md mx-auto min-w-0 pt-3.5 mt-5 pb-[env(safe-area-inset-bottom)] border-t border-[#E2E8F0]">
          <div className="flex items-center justify-between text-[11px] font-medium text-[#64748B] mb-1.5 px-0.5">
            <span>{isHost ? 'All devices volume' : 'Synced volume'}</span>
            <span className="tabular-nums font-semibold text-[#0F172A]">
              {Math.round(volume * 100)}%
            </span>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
            <button
              type="button"
              disabled={volume <= 0}
              onClick={() => {
                triggerNativeHaptic('light');
                const next = Math.max(0, Math.round((volume - 0.1) * 10) / 10);
                onChangeVolume(next);
              }}
              className="w-9 h-9 rounded-full hover:bg-[#F1F5F9] disabled:opacity-35 text-[#475569] hover:text-[#0F172A] flex items-center justify-center transition-colors shrink-0 active:scale-95"
              aria-label={isHost ? 'Decrease volume on all devices' : 'Decrease volume'}
              title={isHost ? 'Decrease all devices (-10%)' : 'Decrease volume'}
            >
              {volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume1 className="w-4 h-4" />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={volume}
              onChange={(e) => onChangeVolume(Number(e.target.value))}
              aria-label={isHost ? 'All devices volume' : 'Volume'}
              className="flex-1 min-w-0 h-1.5 accent-[#007AFF] cursor-pointer"
            />
            <button
              type="button"
              disabled={volume >= 1}
              onClick={() => {
                triggerNativeHaptic('light');
                const next = Math.min(1, Math.round((volume + 0.1) * 10) / 10);
                onChangeVolume(next);
              }}
              className="w-9 h-9 rounded-full hover:bg-[#F1F5F9] disabled:opacity-35 text-[#475569] hover:text-[#0F172A] flex items-center justify-center transition-colors shrink-0 active:scale-95"
              aria-label={isHost ? 'Increase volume on all devices' : 'Increase volume'}
              title={isHost ? 'Increase all devices (+10%)' : 'Increase volume'}
            >
              <Volume2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
