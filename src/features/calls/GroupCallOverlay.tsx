import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  LayoutGrid,
  Mic,
  MicOff,
  MonitorOff,
  MonitorUp,
  PhoneOff,
  SwitchCamera,
  Users,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import { PeerAvatar } from '../../components/PeerAvatar';
import type { GroupCallParticipant, GroupCallRoomSnapshot } from '../../types';
import {
  computeGroupCallGrid,
  formatCallDuration,
  sortGroupCallTiles,
} from './groupCallEngine';

interface GroupCallOverlayProps {
  room: GroupCallRoomSnapshot;
  selfId: string;
  isMuted: boolean;
  isCameraOn: boolean;
  cameraFacing: 'front' | 'rear';
  isScreenSharing: boolean;
  localStream: MediaStream | null;
  localScreenStream: MediaStream | null;
  localScreenFrame: string | null;
  remoteStreams: Record<string, MediaStream>;
  remoteStreamVersions: Record<string, number>;
  remoteScreenFrames: Record<string, string>;
  peerConnStates: Record<string, RTCIceConnectionState>;
  activeSpeakerId: string | null;
  callError: string | null;
  onClearError: () => void;
  onMinimize: () => void;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onSwitchCamera: () => void;
  onToggleScreenShare: () => void;
  onLeave: () => void;
}

interface ParticipantTileData {
  participant: GroupCallParticipant;
  isSelf: boolean;
  stream: MediaStream | null;
  streamVersion: number;
  screenFrame: string | null;
  isMirror: boolean;
  isVideoActive: boolean;
  isScreenShareTile: boolean;
  isSpeaking: boolean;
  connState?: RTCIceConnectionState;
}

interface VideoTileProps {
  tile: ParticipantTileData;
  isPinned: boolean;
  compact: boolean;
  isStage?: boolean;
  onTogglePin: (peerId: string) => void;
}

const ParticipantTile: React.FC<VideoTileProps> = React.memo(
  ({ tile, isPinned, compact, isStage = false, onTogglePin }) => {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const audioRef = useRef<HTMLAudioElement | null>(null);

    const hasLiveVideoTrack = Boolean(
      tile.stream?.getVideoTracks().some((t) => t.readyState === 'live')
    );
    const showVideoElement =
      !tile.screenFrame && tile.isVideoActive && hasLiveVideoTrack && Boolean(tile.stream);

    // Attach stable video stream without blinking on track metadata changes
    useEffect(() => {
      const videoEl = videoRef.current;
      if (!videoEl) return;
      if (showVideoElement && tile.stream) {
        if (videoEl.srcObject !== tile.stream) {
          videoEl.srcObject = tile.stream;
        }
        videoEl.play().catch(() => {});
      } else if (videoEl.srcObject) {
        videoEl.srcObject = null;
      }
    }, [showVideoElement, tile.stream, tile.streamVersion]);

    // Dedicated hidden audio element for remote peers so audio NEVER drops when camera is off
    useEffect(() => {
      if (tile.isSelf) return;
      const audioEl = audioRef.current;
      if (!audioEl) return;
      if (tile.stream && tile.stream.getAudioTracks().length > 0) {
        if (audioEl.srcObject !== tile.stream) {
          audioEl.srcObject = tile.stream;
        }
        audioEl.play().catch(() => {});
      } else if (audioEl.srcObject) {
        audioEl.srcObject = null;
      }
    }, [tile.isSelf, tile.stream, tile.streamVersion]);

    const { participant } = tile;
    const isConnecting =
      !tile.isSelf &&
      tile.connState !== 'connected' &&
      tile.connState !== 'completed' &&
      !tile.stream;

    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => onTogglePin(participant.peerId)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onTogglePin(participant.peerId);
          }
        }}
        className={`relative w-full h-full min-h-0 overflow-hidden bg-[#141416] select-none cursor-pointer transition-[box-shadow] duration-150 ${
          compact ? 'rounded-xl sm:rounded-2xl' : 'rounded-2xl'
        } ${
          tile.isSpeaking
            ? 'ring-2 ring-[#10B981]'
            : isPinned
              ? 'ring-1 ring-white/25'
              : 'ring-1 ring-white/[0.06]'
        }`}
        aria-label={`${participant.name}${tile.isSelf ? ' (You)' : ''}`}
      >
        {!tile.isSelf && (
          <audio
            ref={audioRef}
            autoPlay
            playsInline
            onLoadedMetadata={(e) => e.currentTarget.play().catch(() => {})}
            onCanPlay={(e) => e.currentTarget.play().catch(() => {})}
            className="hidden"
          />
        )}

        {/* Visual Layer */}
        {tile.screenFrame ? (
          <img
            src={tile.screenFrame}
            alt={`${participant.name} shared screen`}
            className="w-full h-full object-contain bg-black"
          />
        ) : showVideoElement ? (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            onLoadedMetadata={(e) => e.currentTarget.play().catch(() => {})}
            onCanPlay={(e) => e.currentTarget.play().catch(() => {})}
            className={`w-full h-full ${
              tile.isScreenShareTile ? 'object-contain bg-black' : 'object-cover'
            } ${tile.isMirror ? '-scale-x-100' : ''}`}
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center bg-[#18181B] p-3">
            <div
              className={`rounded-full transition-transform duration-150 ${
                tile.isSpeaking ? 'scale-105 ring-[3px] ring-[#10B981]/45' : ''
              }`}
            >
              <PeerAvatar
                name={participant.name}
                initials={participant.initials}
                accentColor={participant.accentColor}
                avatarUrl={participant.avatarUrl}
                size={isStage ? 'xl' : compact ? 'md' : 'lg'}
                ringBg="#18181B"
              />
            </div>
            {isConnecting && (
              <span className="mt-2 text-[11px] font-medium text-white/45">Connecting</span>
            )}
          </div>
        )}

        {/* Minimal Frosted Nameplate (Bottom-Left) */}
        <div className="pointer-events-none absolute left-2 bottom-2 max-w-[calc(100%-16px)] flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/55 backdrop-blur-md">
          {participant.screenSharing && (
            <MonitorUp className="w-3 h-3 text-[#5EEAD4] shrink-0" />
          )}
          <span className="text-[11px] sm:text-[12px] font-medium text-white/95 truncate leading-none">
            {tile.isSelf ? 'You' : participant.name}
          </span>
          {participant.muted && (
            <MicOff className="w-3 h-3 text-white/60 shrink-0" aria-label="Muted" />
          )}
        </div>
      </div>
    );
  }
);
ParticipantTile.displayName = 'ParticipantTile';

export const GroupCallOverlay: React.FC<GroupCallOverlayProps> = ({
  room,
  selfId,
  isMuted,
  isCameraOn,
  cameraFacing,
  isScreenSharing,
  localStream,
  localScreenStream,
  localScreenFrame,
  remoteStreams,
  remoteStreamVersions,
  remoteScreenFrames,
  peerConnStates,
  activeSpeakerId,
  callError,
  onClearError,
  onMinimize,
  onToggleMute,
  onToggleCamera,
  onSwitchCamera,
  onToggleScreenShare,
  onLeave,
}) => {
  const [elapsedSec, setElapsedSec] = useState(0);
  const [pinnedPeerId, setPinnedPeerId] = useState<string | null>(null);
  const [showParticipants, setShowParticipants] = useState(false);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 720,
  }));

  useEffect(() => {
    const updateElapsed = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - room.startedAt) / 1000)));
    };
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [room.startedAt]);

  useEffect(() => {
    const handleResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
    };
  }, []);

  // Auto-spotlight active screen share; clear stale pin if peer leaves
  const activeScreenSharerId = useMemo(
    () => room.participants.find((p) => p.screenSharing)?.peerId ?? null,
    [room.participants]
  );

  useEffect(() => {
    if (activeScreenSharerId) {
      setPinnedPeerId(activeScreenSharerId);
    }
  }, [activeScreenSharerId]);

  useEffect(() => {
    if (pinnedPeerId && !room.participants.some((p) => p.peerId === pinnedPeerId)) {
      setPinnedPeerId(null);
    }
  }, [pinnedPeerId, room.participants]);

  const tiles = useMemo<ParticipantTileData[]>(() => {
    const raw = room.participants.map((p) => {
      const isSelf = p.peerId === selfId;
      const isScreen = isSelf ? isScreenSharing : p.screenSharing;
      const stream = isSelf
        ? isScreenSharing && localScreenStream
          ? localScreenStream
          : localStream
        : remoteStreams[p.peerId] ?? null;
      const screenFrame = isSelf
        ? isScreenSharing
          ? localScreenFrame
          : null
        : p.screenSharing
          ? remoteScreenFrames[p.peerId] ?? null
          : null;

      return {
        peerId: p.peerId,
        isSelf,
        screenSharing: isScreen,
        joinedAt: p.joinedAt,
        participant: {
          ...p,
          muted: isSelf ? isMuted : p.muted,
          videoEnabled: isSelf ? isCameraOn : p.videoEnabled,
          screenSharing: isScreen,
        },
        stream,
        streamVersion: isSelf ? 0 : remoteStreamVersions[p.peerId] ?? 0,
        screenFrame,
        isMirror: isSelf && !isScreen && cameraFacing === 'front',
        isVideoActive: isSelf ? isScreenSharing || isCameraOn : p.screenSharing || p.videoEnabled,
        isScreenShareTile: isScreen,
        isSpeaking: activeSpeakerId === p.peerId && !(isSelf ? isMuted : p.muted),
        connState: peerConnStates[p.peerId],
      };
    });

    return sortGroupCallTiles(raw);
  }, [
    room.participants,
    selfId,
    isMuted,
    isCameraOn,
    cameraFacing,
    isScreenSharing,
    localStream,
    localScreenStream,
    localScreenFrame,
    remoteStreams,
    remoteStreamVersions,
    remoteScreenFrames,
    peerConnStates,
    activeSpeakerId,
  ]);

  const pinnedTile = useMemo(
    () => (pinnedPeerId ? tiles.find((t) => t.participant.peerId === pinnedPeerId) ?? null : null),
    [pinnedPeerId, tiles]
  );

  const stripTiles = useMemo(
    () =>
      pinnedTile
        ? tiles.filter((t) => t.participant.peerId !== pinnedTile.participant.peerId)
        : [],
    [pinnedTile, tiles]
  );

  const grid = useMemo(
    () => computeGroupCallGrid(tiles.length, viewport.w, viewport.h),
    [tiles.length, viewport.w, viewport.h]
  );

  const handleTogglePin = (peerId: string) => {
    if (tiles.length <= 1) return;
    setPinnedPeerId((prev) => (prev === peerId ? null : peerId));
  };

  const participantCount = tiles.length;

  return (
    <div
      className="fixed inset-0 z-50 h-[100dvh] w-full bg-[#000000] text-white flex flex-col overflow-hidden select-none"
      role="dialog"
      aria-modal="true"
      aria-label={`${room.groupName} video call`}
    >
      {/* Minimal Edge-to-Edge Top Bar */}
      <header className="shrink-0 px-3 sm:px-5 pt-[max(12px,env(safe-area-inset-top))] pb-2 flex items-center justify-between gap-2 z-20">
        <button
          type="button"
          onClick={onMinimize}
          className="w-10 h-10 rounded-full bg-white/[0.08] hover:bg-white/[0.14] active:scale-95 text-white/90 flex items-center justify-center shrink-0 transition-all"
          aria-label="Minimize call"
          title="Back to chat"
        >
          <ChevronDown className="w-5 h-5" />
        </button>

        <div className="min-w-0 text-center">
          <h2 className="text-[15px] font-semibold text-white truncate leading-tight">
            {room.groupName}
          </h2>
          <p className="text-[11.5px] text-white/55 tabular-nums leading-tight mt-0.5">
            {formatCallDuration(elapsedSec)} · {participantCount}{' '}
            {participantCount === 1 ? 'waiting' : 'in call'}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {pinnedTile ? (
            <button
              type="button"
              onClick={() => setPinnedPeerId(null)}
              className="w-10 h-10 rounded-full bg-white/[0.12] hover:bg-white/[0.2] active:scale-95 text-white flex items-center justify-center transition-all"
              aria-label="Back to grid view"
              title="Grid View"
            >
              <LayoutGrid className="w-[18px] h-[18px]" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowParticipants((v) => !v)}
              className={`w-10 h-10 rounded-full flex items-center justify-center transition-all active:scale-95 ${
                showParticipants
                  ? 'bg-[#FFFFFF] text-[#0A0A0C]'
                  : 'bg-white/[0.08] hover:bg-white/[0.14] text-white/90'
              }`}
              aria-label="Participants"
              title="Participants"
            >
              <Users className="w-[18px] h-[18px]" />
            </button>
          )}
        </div>
      </header>

      {/* Non-blocking Floating Notice */}
      {callError && (
        <div className="fixed top-[max(68px,calc(env(safe-area-inset-top)+56px))] left-1/2 -translate-x-1/2 z-40 w-[calc(100%-32px)] max-w-xs rounded-full bg-[#1C1C1E]/95 backdrop-blur-xl border border-white/10 text-white px-4 py-2 shadow-2xl flex items-center justify-between gap-3 text-xs font-medium">
          <span className="truncate">{callError}</span>
          <button
            type="button"
            onClick={onClearError}
            className="text-white/75 hover:text-white font-semibold shrink-0"
          >
            OK
          </button>
        </div>
      )}

      {/* Separated Video Stage (Equal Grid or Tap-to-Spotlight) */}
      <div className="flex-1 min-h-0 flex relative overflow-hidden">
        <div className="flex-1 min-w-0 min-h-0 px-2 sm:px-3 pb-2 flex flex-col">
          {pinnedTile && stripTiles.length > 0 ? (
            <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-2">
              <div className="flex-1 min-h-0 min-w-0">
                <ParticipantTile
                  tile={pinnedTile}
                  isPinned={true}
                  compact={false}
                  isStage={true}
                  onTogglePin={handleTogglePin}
                />
              </div>
              <div className="shrink-0 h-[104px] sm:h-[124px] lg:h-full lg:w-[200px] flex lg:flex-col gap-1.5 sm:gap-2 overflow-x-auto lg:overflow-x-hidden lg:overflow-y-auto no-scrollbar">
                {stripTiles.map((t) => (
                  <div
                    key={t.participant.peerId}
                    className="w-[136px] sm:w-[160px] lg:w-full h-full lg:h-[124px] shrink-0"
                  >
                    <ParticipantTile
                      tile={t}
                      isPinned={false}
                      compact={true}
                      onTogglePin={handleTogglePin}
                    />
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div
              className="flex-1 min-h-0 grid gap-1.5 sm:gap-2"
              style={{
                gridTemplateColumns: `repeat(${grid.cols}, minmax(0, 1fr))`,
                gridTemplateRows: `repeat(${grid.rows}, minmax(0, 1fr))`,
              }}
            >
              {tiles.map((tile) => (
                <ParticipantTile
                  key={tile.participant.peerId}
                  tile={tile}
                  isPinned={pinnedPeerId === tile.participant.peerId}
                  compact={grid.compact}
                  isStage={tiles.length === 1}
                  onTogglePin={handleTogglePin}
                />
              ))}
            </div>
          )}
        </div>

        {/* Minimal Participants Sheet (only when opened) */}
        {showParticipants && (
          <div
            className="fixed inset-0 z-30 bg-black/60 backdrop-blur-[2px] lg:static lg:inset-auto lg:bg-transparent lg:backdrop-blur-none lg:w-[280px] lg:shrink-0 flex items-end lg:items-stretch justify-center"
            onClick={() => setShowParticipants(false)}
          >
            <div
              className="w-full max-h-[65dvh] lg:max-h-none rounded-t-3xl lg:rounded-2xl lg:mr-3 lg:mb-2 bg-[#141416] border border-white/[0.08] flex flex-col overflow-hidden pb-[max(16px,env(safe-area-inset-bottom))] lg:pb-0"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="shrink-0 px-4 py-3.5 border-b border-white/[0.08] flex items-center justify-between">
                <h3 className="text-[13px] font-semibold text-white">
                  In Call ({participantCount})
                </h3>
                <button
                  type="button"
                  onClick={() => setShowParticipants(false)}
                  className="w-8 h-8 rounded-full hover:bg-white/10 text-white/60 hover:text-white flex items-center justify-center transition-colors"
                  aria-label="Close participants"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto custom-scrollbar p-2 space-y-0.5">
                {tiles.map((t) => {
                  const p = t.participant;
                  return (
                    <button
                      key={p.peerId}
                      type="button"
                      onClick={() => {
                        handleTogglePin(p.peerId);
                        setShowParticipants(false);
                      }}
                      className="w-full px-2.5 py-2 rounded-xl hover:bg-white/[0.06] flex items-center justify-between gap-2.5 text-left transition-colors"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <PeerAvatar
                          name={p.name}
                          initials={p.initials}
                          accentColor={p.accentColor}
                          avatarUrl={p.avatarUrl}
                          size="xs"
                          ringBg="#141416"
                        />
                        <span className="text-xs font-medium text-white/95 truncate">
                          {t.isSelf ? `${p.name} (You)` : p.name}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 text-white/55">
                        {p.muted ? (
                          <MicOff className="w-3.5 h-3.5 text-white/40" />
                        ) : (
                          <Mic className="w-3.5 h-3.5 text-[#10B981]" />
                        )}
                        {p.videoEnabled ? (
                          <Video className="w-3.5 h-3.5 text-white/80" />
                        ) : (
                          <VideoOff className="w-3.5 h-3.5 text-white/35" />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Modern Floating Frosted-Glass Control Capsule (5 Minimal Essential Controls) */}
      <footer className="shrink-0 pt-2 pb-[max(18px,env(safe-area-inset-bottom))] px-3 flex items-center justify-center z-20">
        <div className="inline-flex items-center justify-center gap-2 sm:gap-3 px-2.5 py-2 rounded-full bg-[#1C1C1E]/90 backdrop-blur-2xl border border-white/[0.1] shadow-[0_14px_40px_rgba(0,0,0,0.6)]">
          {/* Mute / Unmute */}
          <button
            type="button"
            onClick={onToggleMute}
            className={`w-12 h-12 rounded-full flex items-center justify-center transition-all active:scale-95 ${
              isMuted
                ? 'bg-[#FFFFFF] text-[#0A0A0C]'
                : 'bg-white/[0.12] hover:bg-white/[0.2] text-white'
            }`}
            aria-label={isMuted ? 'Unmute' : 'Mute'}
            title={isMuted ? 'Unmute' : 'Mute'}
          >
            {isMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
          </button>

          {/* Camera On / Off */}
          <button
            type="button"
            onClick={() => void onToggleCamera()}
            className={`w-12 h-12 rounded-full flex items-center justify-center transition-all active:scale-95 ${
              !isCameraOn
                ? 'bg-[#FFFFFF] text-[#0A0A0C]'
                : 'bg-white/[0.12] hover:bg-white/[0.2] text-white'
            }`}
            aria-label={isCameraOn ? 'Turn camera off' : 'Turn camera on'}
            title={isCameraOn ? 'Camera Off' : 'Camera On'}
          >
            {isCameraOn ? <Video className="w-5 h-5" /> : <VideoOff className="w-5 h-5" />}
          </button>

          {/* Flip Camera */}
          <button
            type="button"
            disabled={!isCameraOn || isScreenSharing}
            onClick={() => void onSwitchCamera()}
            className="w-12 h-12 rounded-full bg-white/[0.12] hover:bg-white/[0.2] disabled:opacity-30 active:scale-95 text-white flex items-center justify-center transition-all"
            aria-label="Flip camera"
            title="Flip Camera"
          >
            <SwitchCamera className="w-5 h-5" />
          </button>

          {/* Screen Share */}
          <button
            type="button"
            onClick={() => void onToggleScreenShare()}
            className={`w-12 h-12 rounded-full flex items-center justify-center transition-all active:scale-95 ${
              isScreenSharing
                ? 'bg-[#007AFF] hover:bg-[#0063D1] text-white'
                : 'bg-white/[0.12] hover:bg-white/[0.2] text-white'
            }`}
            aria-label={isScreenSharing ? 'Stop sharing screen' : 'Share screen'}
            title={isScreenSharing ? 'Stop Sharing' : 'Share Screen'}
          >
            {isScreenSharing ? (
              <MonitorOff className="w-5 h-5" />
            ) : (
              <MonitorUp className="w-5 h-5" />
            )}
          </button>

          {/* Exit Call */}
          <button
            type="button"
            onClick={onLeave}
            className="w-12 h-12 rounded-full bg-[#EF4444] hover:bg-[#DC2626] active:scale-95 text-white flex items-center justify-center transition-all"
            aria-label="Exit call"
            title="Exit Call"
          >
            <PhoneOff className="w-5 h-5" />
          </button>
        </div>
      </footer>
    </div>
  );
};

interface GroupCallMinimizedBarProps {
  room: GroupCallRoomSnapshot;
  isMuted: boolean;
  onExpand: () => void;
  onToggleMute: () => void;
  onLeave: () => void;
}

export const GroupCallMinimizedBar: React.FC<GroupCallMinimizedBarProps> = ({
  room,
  isMuted,
  onExpand,
  onToggleMute,
  onLeave,
}) => {
  return (
    <div className="fixed top-[max(12px,env(safe-area-inset-top))] left-1/2 -translate-x-1/2 z-40 w-[calc(100%-24px)] max-w-md rounded-full bg-[#141416]/95 backdrop-blur-2xl text-white border border-white/[0.1] shadow-[0_14px_40px_rgba(0,0,0,0.45)] pl-2.5 pr-2 py-1.5 flex items-center justify-between gap-2">
      <button
        type="button"
        onClick={onExpand}
        className="flex-1 min-w-0 flex items-center gap-2.5 text-left"
      >
        <span className="w-8 h-8 rounded-full bg-[#007AFF] text-white flex items-center justify-center shrink-0">
          <Video className="w-4 h-4" />
        </span>
        <div className="min-w-0">
          <p className="text-[12.5px] font-semibold text-white truncate leading-tight">
            {room.groupName}
          </p>
          <p className="text-[11px] text-[#4DA3FF] truncate tabular-nums leading-tight mt-0.5">
            {room.participants.length} in call · Return
          </p>
        </div>
      </button>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onToggleMute}
          className={`w-9 h-9 rounded-full flex items-center justify-center transition-all active:scale-95 ${
            isMuted ? 'bg-white preserve-white text-[#0A0A0C]' : 'bg-white/[0.12] hover:bg-white/[0.2] text-white'
          }`}
          aria-label={isMuted ? 'Unmute' : 'Mute'}
        >
          {isMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
        </button>

        <button
          type="button"
          onClick={onLeave}
          className="w-9 h-9 rounded-full bg-[#EF4444] hover:bg-[#DC2626] active:scale-95 text-white flex items-center justify-center transition-all"
          aria-label="Exit call"
        >
          <PhoneOff className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
