import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Mic,
  MicOff,
  MonitorOff,
  MonitorUp,
  Phone,
  PhoneOff,
  SwitchCamera,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  LiveSignalIndicator,
  latencyToBars,
  type SignalBars,
} from '../../components/LiveSignalIndicator';
import { PeerAvatar } from '../../components/PeerAvatar';
import { ActiveCall, IncomingCallInvite } from '../../types';
import { computeCallViewState } from './callViewState';

interface CallOverlayProps {
  call: ActiveCall | null;
  incomingCall: IncomingCallInvite | null;
  isConnected?: boolean;
  livePeerSignal?: SignalBars;
  liveLatencyMs?: number | null;
  livePeerAvatarUrl?: string;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  screenStream?: MediaStream | null;
  localScreenFrame?: string | null;
  remoteScreenFrame?: string | null;
  callError: string | null;
  onAcceptIncoming: (mode: 'audio' | 'video') => void;
  onDeclineIncoming: () => void;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onFlipCamera: () => void;
  onToggleScreenShare: () => void;
  onToggleSpeaker: () => void;
  onEndCall: () => void;
  onClearError: () => void;
}

export const CallOverlay: React.FC<CallOverlayProps> = ({
  call,
  incomingCall,
  isConnected = true,
  livePeerSignal,
  liveLatencyMs,
  livePeerAvatarUrl,
  localStream,
  remoteStream,
  screenStream = null,
  localScreenFrame = null,
  remoteScreenFrame = null,
  callError,
  onAcceptIncoming,
  onDeclineIncoming,
  onToggleMute,
  onToggleCamera,
  onFlipCamera,
  onToggleScreenShare,
  onToggleSpeaker,
  onEndCall,
  onClearError,
}) => {
  const [elapsedSec, setElapsedSec] = useState(0);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const selfScreenPreviewRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (!call) {
      setElapsedSec(0);
      return;
    }
    const tick = () => setElapsedSec(Math.floor((Date.now() - call.startedAt) / 1000));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [call]);

  const hasRemoteVideoTrack =
    Boolean(remoteStream) &&
    remoteStream!
      .getVideoTracks()
      .some((t) => t.readyState === 'live' && t.enabled && !t.muted);

  const viewState = computeCallViewState({
    call,
    hasRemoteVideoTrack,
    hasRemoteScreenFrame: Boolean(remoteScreenFrame),
  });

  useEffect(() => {
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = remoteStream;
      remoteVideoRef.current.muted = true; // Audio is handled exclusively by remoteAudioRef
      if (remoteStream && viewState.showRemoteVideoElement) {
        remoteVideoRef.current.play().catch(() => {});
      }
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = remoteStream;
      remoteAudioRef.current.muted = call ? !call.isSpeakerOn : false;
      if (remoteStream) {
        remoteAudioRef.current.play().catch(() => {});
      }
    }
  }, [
    remoteStream,
    call?.isSpeakerOn,
    call?.isScreenSharing,
    call?.remoteIsScreenSharing,
    call?.remoteScreenTransport,
    call,
    viewState.isVisualMode,
    viewState.showRemoteVideoElement,
    hasRemoteVideoTrack,
  ]);

  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = viewState.showLocalCameraPip ? localStream : null;
      if (viewState.showLocalCameraPip && localStream) {
        localVideoRef.current.play().catch(() => {});
      }
    }
    if (selfScreenPreviewRef.current) {
      selfScreenPreviewRef.current.srcObject = call?.isScreenSharing ? screenStream : null;
      if (call?.isScreenSharing && screenStream) {
        selfScreenPreviewRef.current.play().catch(() => {});
      }
    }
  }, [
    localStream,
    screenStream,
    call?.isCameraOn,
    call?.isScreenSharing,
    call?.remoteIsScreenSharing,
    call?.mode,
    viewState.isVisualMode,
    viewState.showLocalCameraPip,
  ]);

  const formatTimer = (sec: number) => {
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  };

  // Minimal Incoming Call Screen
  if (incomingCall && !call) {
    return (
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.16 }}
        className="fixed inset-0 z-50 bg-[#000000] text-white flex flex-col items-center justify-between pt-20 pb-[max(44px,env(safe-area-inset-bottom))] px-6"
        role="alertdialog"
        aria-label={`Incoming call from ${incomingCall.fromPeerName}`}
      >
        <div className="flex flex-col items-center text-center">
          <PeerAvatar
            name={incomingCall.fromPeerName}
            initials={incomingCall.fromPeerInitials}
            avatarUrl={incomingCall.fromPeerAvatarUrl}
            size="2xl"
            ringBg="#000000"
          />
          <h2 className="mt-5 text-2xl font-semibold text-white">
            {incomingCall.fromPeerName}
          </h2>
          <p className="mt-1.5 text-sm text-neutral-400">
            {incomingCall.mode === 'video' ? 'Incoming video call' : 'Incoming audio call'}
          </p>
        </div>

        <div className="flex items-center justify-center gap-8">
          <button
            type="button"
            onClick={onDeclineIncoming}
            className="w-14 h-14 rounded-full bg-red-600 hover:bg-red-500 text-white flex items-center justify-center transition-colors"
            aria-label="Decline"
          >
            <PhoneOff className="w-6 h-6" />
          </button>

          <button
            type="button"
            onClick={() => onAcceptIncoming('audio')}
            className="w-14 h-14 rounded-full bg-[#31A24C] hover:bg-emerald-500 text-white flex items-center justify-center transition-colors"
            aria-label="Accept audio"
          >
            <Phone className="w-6 h-6" />
          </button>

          {incomingCall.mode === 'video' && (
            <button
              type="button"
              onClick={() => onAcceptIncoming('video')}
              className="w-14 h-14 rounded-full bg-[#0084FF] hover:bg-[#0073E6] text-white flex items-center justify-center transition-colors"
              aria-label="Accept video"
            >
              <Video className="w-6 h-6" />
            </button>
          )}
        </div>
      </motion.div>
    );
  }

  if (!call) {
    if (!callError) return null;
    return (
      <div className="fixed bottom-20 right-4 z-50 max-w-xs rounded-2xl bg-[#1C1C1E] text-white px-4 py-3 shadow-2xl flex items-center justify-between gap-3 text-xs font-medium">
        <span>{callError}</span>
        <button
          type="button"
          onClick={onClearError}
          className="px-2.5 py-1 rounded-full bg-white/15 hover:bg-white/25 font-semibold shrink-0"
        >
          OK
        </button>
      </div>
    );
  }

  const isVisualCall = viewState.isVisualMode;
  const callLinkActive =
    isConnected && call.iceState !== 'disconnected' && call.iceState !== 'failed';
  const signalBars: SignalBars =
    livePeerSignal !== undefined
      ? livePeerSignal
      : latencyToBars(liveLatencyMs, callLinkActive);
  const avatarUrl = livePeerAvatarUrl ?? call.peerAvatarUrl;
  const timerLabel =
    call.status === 'ringing-out'
      ? 'Calling...'
      : call.status === 'connecting'
        ? 'Connecting...'
        : formatTimer(elapsedSec);

  const audioElement = <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />;

  const errorBanner = callError ? (
    <div className="fixed top-[max(68px,calc(env(safe-area-inset-top)+52px))] inset-x-4 mx-auto z-[60] max-w-xs rounded-2xl bg-[#1C1C1E]/95 border border-white/10 text-white px-4 py-2.5 shadow-2xl flex items-center justify-between gap-3 text-xs font-medium">
      <span className="leading-snug">{callError}</span>
      <button
        type="button"
        onClick={onClearError}
        className="px-2.5 py-1 rounded-full bg-white/15 hover:bg-white/25 font-semibold shrink-0"
      >
        OK
      </button>
    </div>
  ) : null;

  // 1. ULTRA-MINIMAL FULL-SCREEN AUDIO CALL (Messenger-style with Screen Share toggle)
  if (!isVisualCall) {
    return (
      <>
        {audioElement}
        {errorBanner}
        <div
          className="fixed inset-0 z-50 bg-[#000000] text-white flex flex-col items-center justify-between pt-20 pb-[max(44px,env(safe-area-inset-bottom))] px-6 select-none"
          role="dialog"
          aria-modal="true"
          aria-label={`Audio call with ${call.peerName}`}
        >
          {/* Compact Real-Time Signal Indicator in Top-Right Corner */}
          <div className="absolute top-[max(16px,env(safe-area-inset-top))] right-4 z-20">
            <LiveSignalIndicator
              bars={signalBars}
              latencyMs={liveLatencyMs}
              connected={callLinkActive}
              surface="overlay"
            />
          </div>

          <div className="flex flex-col items-center text-center">
            <PeerAvatar
              name={call.peerName}
              initials={call.peerInitials}
              accentColor={call.peerColor}
              avatarUrl={avatarUrl}
              size="2xl"
              ringBg="#000000"
            />
            <h2 className="mt-5 text-2xl font-semibold text-white truncate max-w-[82vw]">
              {call.peerName}
            </h2>
            <div className="mt-2 flex items-center justify-center gap-2 text-sm text-neutral-300 tabular-nums">
              <span>{timerLabel}</span>
            </div>
          </div>

          <div className="flex items-start justify-center gap-4 sm:gap-6">
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={onToggleMute}
                className={`w-14 h-14 rounded-full flex items-center justify-center transition-colors ${
                  call.isMuted
                    ? 'bg-white text-black'
                    : 'bg-[#262626] hover:bg-[#333333] text-white'
                }`}
                aria-label={call.isMuted ? 'Unmute' : 'Mute'}
                title={call.isMuted ? 'Unmute' : 'Mute'}
              >
                {call.isMuted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
              </button>
              <span className="text-[11px] font-medium text-white/75 whitespace-nowrap">
                {call.isMuted ? 'Unmute' : 'Mute'}
              </span>
            </div>

            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={onToggleScreenShare}
                className="w-14 h-14 rounded-full bg-[#262626] hover:bg-[#333333] text-white flex items-center justify-center transition-colors"
                aria-label="Share screen"
                title="Share screen"
              >
                <MonitorUp className="w-6 h-6" />
              </button>
              <span className="text-[11px] font-medium text-white/75 whitespace-nowrap">
                Share
              </span>
            </div>

            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={onToggleSpeaker}
                className={`w-14 h-14 rounded-full flex items-center justify-center transition-colors ${
                  call.isSpeakerOn
                    ? 'bg-white text-black'
                    : 'bg-[#262626] hover:bg-[#333333] text-white'
                }`}
                aria-label={call.isSpeakerOn ? 'Speaker off' : 'Loudspeaker'}
                title={call.isSpeakerOn ? 'Speaker off' : 'Loudspeaker'}
              >
                {call.isSpeakerOn ? (
                  <Volume2 className="w-6 h-6" />
                ) : (
                  <VolumeX className="w-6 h-6" />
                )}
              </button>
              <span className="text-[11px] font-medium text-white/75 whitespace-nowrap">
                Speaker
              </span>
            </div>

            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={onEndCall}
                className="w-14 h-14 rounded-full bg-[#EF4444] hover:bg-[#DC2626] text-white flex items-center justify-center transition-colors"
                aria-label="End call"
                title="End call"
              >
                <PhoneOff className="w-6 h-6" />
              </button>
              <span className="text-[11px] font-medium text-white/75 whitespace-nowrap">
                End
              </span>
            </div>
          </div>
        </div>
      </>
    );
  }

  // 2. MINIMAL COMPACT FULL-SCREEN VIDEO & SCREEN SHARE CALL
  return (
    <>
      {audioElement}
      {errorBanner}
      <div
        className="fixed inset-0 z-50 bg-[#000000] text-white overflow-hidden select-none"
        role="dialog"
        aria-modal="true"
        aria-label={`Call with ${call.peerName}`}
      >
        {/* Remote Shared Screen (Native Android Direct Frame Stream) */}
        {viewState.showRemoteScreenImage && remoteScreenFrame && (
          <img
            src={remoteScreenFrame}
            alt={`${call.peerName}'s shared screen`}
            className="absolute inset-0 w-full h-full object-contain bg-black"
          />
        )}

        {/* Remote Camera OR Browser WebRTC Shared Screen Full-Screen (muted; audio plays via remoteAudioRef) */}
        <video
          ref={remoteVideoRef}
          autoPlay
          playsInline
          muted
          className={`absolute inset-0 w-full h-full ${
            viewState.remoteVideoIsScreen ? 'object-contain bg-black' : 'object-cover'
          } ${viewState.showRemoteVideoElement ? 'block' : 'hidden'}`}
        />

        {/* Brief transition state while first remote screen frame arrives (never flashes old camera) */}
        {viewState.showRemoteScreenStarting && (
          <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center bg-black">
            <div className="w-14 h-14 rounded-full bg-[#007AFF]/20 border border-[#007AFF]/40 text-[#4DA3FF] flex items-center justify-center mb-3">
              <MonitorUp className="w-7 h-7" />
            </div>
            <p className="text-sm font-semibold text-white">
              {call.peerName} is sharing screen
            </p>
            <p className="mt-1 text-xs text-neutral-400">Connecting screen view...</p>
          </div>
        )}

        {/* Messenger-style screen-only view when YOU are sharing your screen */}
        {viewState.showSelfSharingScreen && (
          <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center bg-black">
            {localScreenFrame ? (
              <div className="w-44 sm:w-56 max-h-[42vh] rounded-2xl overflow-hidden bg-[#111827] border border-white/15 shadow-2xl mb-5">
                <img
                  src={localScreenFrame}
                  alt="Your shared screen preview"
                  className="w-full h-full max-h-[42vh] object-contain bg-black"
                />
              </div>
            ) : screenStream ? (
              <div className="w-44 sm:w-56 max-h-[42vh] aspect-[9/16] rounded-2xl overflow-hidden bg-[#111827] border border-white/15 shadow-2xl mb-5">
                <video
                  ref={selfScreenPreviewRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-contain bg-black"
                />
              </div>
            ) : (
              <div className="w-16 h-16 rounded-full bg-[#007AFF]/20 border border-[#007AFF]/40 text-[#4DA3FF] flex items-center justify-center mb-4">
                <MonitorUp className="w-8 h-8" />
              </div>
            )}
            <p className="text-base font-semibold text-white">You&apos;re sharing your screen</p>
            <p className="mt-1 text-xs text-neutral-400 max-w-[260px]">
              Switch to any app to share it live with {call.peerName}
            </p>
          </div>
        )}

        {/* Fallback Avatar while connecting or when remote video is off */}
        {viewState.showFallbackAvatar && (
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <PeerAvatar
              name={call.peerName}
              initials={call.peerInitials}
              accentColor={call.peerColor}
              avatarUrl={avatarUrl}
              size="2xl"
              ringBg="#000000"
            />
          </div>
        )}

        {/* Compact Real-Time Signal Indicator in Top-Left Corner (clear of Top-Right self video PiP) */}
        <div className="absolute top-[max(16px,env(safe-area-inset-top))] left-4 z-20">
          <LiveSignalIndicator
            bars={signalBars}
            latencyMs={liveLatencyMs}
            connected={callLinkActive}
            surface="overlay"
          />
        </div>

        {/* Minimal Floating Top Info: Name + Timer + Screen Share Status */}
        <div className="absolute inset-x-0 top-0 pt-[max(18px,env(safe-area-inset-top))] pb-6 px-28 sm:px-36 bg-gradient-to-b from-black/75 to-transparent flex flex-col items-center text-center pointer-events-none z-10">
          <h2 className="text-base font-semibold text-white truncate max-w-full">
            {call.peerName}
          </h2>
          <div className="mt-0.5 flex items-center gap-2 text-xs text-neutral-200 tabular-nums">
            <span>{timerLabel}</span>
            {call.remoteIsScreenSharing && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#5EEAD4] font-medium">Sharing screen</span>
              </>
            )}
          </div>
        </div>

        {/* Clean Self-Camera Preview in TOP-RIGHT Corner (Messenger-style, no duplicate flip button) */}
        {viewState.showLocalCameraPip && (
          <div
            data-testid="video-self-pip"
            className="absolute top-[max(16px,env(safe-area-inset-top))] right-4 w-24 sm:w-28 aspect-[3/4] rounded-2xl bg-[#1C1C1E] border border-white/15 overflow-hidden shadow-2xl flex items-center justify-center z-20"
          >
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-cover ${
                localStream && call.isCameraOn ? 'block' : 'hidden'
              } ${call.cameraFacing === 'front' ? '-scale-x-100' : ''}`}
            />
            {(!localStream || !call.isCameraOn) && (
              <VideoOff className="w-5 h-5 text-neutral-500" />
            )}
          </div>
        )}

        {/* Messenger-Style Single-Row Bottom Control Dock (Zero Duplicates) */}
        <div className="absolute inset-x-0 bottom-0 pb-[max(24px,env(safe-area-inset-bottom))] pt-10 px-3 bg-gradient-to-t from-black/85 via-black/45 to-transparent flex items-center justify-center z-20">
          <div className="flex items-start justify-center gap-1.5 sm:gap-3 px-3 sm:px-5 py-2.5 sm:py-3 rounded-[28px] bg-[#1C1C1E]/85 border border-white/10 backdrop-blur-xl shadow-[0_16px_44px_rgba(0,0,0,0.45)] max-w-full">
            {!viewState.isAnyScreenShareActive && (
              <div className="flex flex-col items-center gap-1 w-12 sm:w-14 shrink-0">
                <button
                  type="button"
                  onClick={onToggleCamera}
                  className={`w-11 h-11 sm:w-12 sm:h-12 rounded-full flex items-center justify-center transition-colors ${
                    !call.isCameraOn
                      ? 'bg-white text-black'
                      : 'bg-white/15 hover:bg-white/25 text-white'
                  }`}
                  aria-label={call.isCameraOn ? 'Turn camera off' : 'Turn camera on'}
                  title={call.isCameraOn ? 'Camera Off' : 'Camera On'}
                >
                  {call.isCameraOn ? (
                    <Video className="w-5 h-5" />
                  ) : (
                    <VideoOff className="w-5 h-5" />
                  )}
                </button>
                <span className="text-[10px] font-medium text-white/80 whitespace-nowrap">
                  {call.isCameraOn ? 'Video' : 'Cam Off'}
                </span>
              </div>
            )}

            {call.mode === 'video' && !viewState.isAnyScreenShareActive && (
              <div className="flex flex-col items-center gap-1 w-12 sm:w-14 shrink-0">
                <button
                  type="button"
                  disabled={!call.isCameraOn}
                  onClick={onFlipCamera}
                  className="w-11 h-11 sm:w-12 sm:h-12 rounded-full bg-white/15 hover:bg-white/25 disabled:opacity-40 text-white flex items-center justify-center transition-colors"
                  aria-label={
                    call.cameraFacing === 'front'
                      ? 'Switch to back camera'
                      : 'Switch to front camera'
                  }
                  title={
                    call.cameraFacing === 'front'
                      ? 'Switch to Back Camera'
                      : 'Switch to Front Camera'
                  }
                >
                  <SwitchCamera className="w-5 h-5" />
                </button>
                <span className="text-[10px] font-medium text-white/80 whitespace-nowrap">
                  Flip
                </span>
              </div>
            )}

            <div className="flex flex-col items-center gap-1 w-12 sm:w-14 shrink-0">
              <button
                type="button"
                onClick={onToggleMute}
                className={`w-11 h-11 sm:w-12 sm:h-12 rounded-full flex items-center justify-center transition-colors ${
                  call.isMuted
                    ? 'bg-white text-black'
                    : 'bg-white/15 hover:bg-white/25 text-white'
                }`}
                aria-label={call.isMuted ? 'Unmute microphone' : 'Mute microphone'}
                title={call.isMuted ? 'Unmute' : 'Mute'}
              >
                {call.isMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
              </button>
              <span className="text-[10px] font-medium text-white/80 whitespace-nowrap">
                {call.isMuted ? 'Unmute' : 'Mute'}
              </span>
            </div>

            <div className="flex flex-col items-center gap-1 w-12 sm:w-14 shrink-0">
              <button
                type="button"
                onClick={onToggleSpeaker}
                className={`w-11 h-11 sm:w-12 sm:h-12 rounded-full flex items-center justify-center transition-colors ${
                  call.isSpeakerOn
                    ? 'bg-white/15 hover:bg-white/25 text-white'
                    : 'bg-white text-black'
                }`}
                aria-label={call.isSpeakerOn ? 'Mute speaker' : 'Enable speaker'}
                title={call.isSpeakerOn ? 'Speaker On' : 'Speaker Off'}
              >
                {call.isSpeakerOn ? (
                  <Volume2 className="w-5 h-5" />
                ) : (
                  <VolumeX className="w-5 h-5" />
                )}
              </button>
              <span className="text-[10px] font-medium text-white/80 whitespace-nowrap">
                Audio
              </span>
            </div>

            <div className="flex flex-col items-center gap-1 w-12 sm:w-14 shrink-0">
              <button
                type="button"
                onClick={onToggleScreenShare}
                className={`w-11 h-11 sm:w-12 sm:h-12 rounded-full flex items-center justify-center transition-colors ${
                  call.isScreenSharing
                    ? 'bg-[#007AFF] hover:bg-[#0063D1] text-white'
                    : 'bg-white/15 hover:bg-white/25 text-white'
                }`}
                aria-label={call.isScreenSharing ? 'Stop sharing screen' : 'Share screen'}
                title={call.isScreenSharing ? 'Stop Sharing' : 'Share Screen'}
              >
                {call.isScreenSharing ? (
                  <MonitorOff className="w-5 h-5" />
                ) : (
                  <MonitorUp className="w-5 h-5" />
                )}
              </button>
              <span className="text-[10px] font-medium text-white/80 whitespace-nowrap">
                {call.isScreenSharing ? 'Stop' : 'Share'}
              </span>
            </div>

            <div className="flex flex-col items-center gap-1 w-12 sm:w-14 shrink-0">
              <button
                type="button"
                onClick={onEndCall}
                className="w-11 h-11 sm:w-12 sm:h-12 rounded-full bg-[#EF4444] hover:bg-[#DC2626] text-white flex items-center justify-center transition-colors"
                aria-label="End call"
                title="End Call"
              >
                <PhoneOff className="w-5 h-5" />
              </button>
              <span className="text-[10px] font-medium text-white/80 whitespace-nowrap">
                End
              </span>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};
