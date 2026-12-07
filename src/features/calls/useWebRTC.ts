import { useCallback, useEffect, useRef, useState } from 'react';
import { latencyToBars, type SignalBars } from '../../components/LiveSignalIndicator';
import {
  isNativeAndroidApp,
  startNativeScreenShare,
  stopNativeScreenShare,
  subscribeNativeScreenShare,
} from '../../services/localServerBridge';
import type { RealtimeClient } from '../../services/realtimeClient';
import { ActiveCall, IncomingCallInvite, Peer } from '../../types';
import { acquireCameraStream, getActiveVideoDeviceId } from '../../utils/cameraSwitch';
import { soundEngine } from '../../utils/sound';
import { computeCameraRestoreNeeded } from './callViewState';

interface UseWebRTCOptions {
  socketRef: React.RefObject<RealtimeClient | null>;
  peersRef: React.RefObject<Peer[]>;
}

/**
 * Pure-LAN WebRTC 1-to-1 Audio, Video, and Camera-Flip hook.
 * Configures `iceServers: []` so RTCPeerConnection exchanges only direct local
 * host candidates (192.168.x.x / 10.x.x.x) with zero internet dependency.
 */
export function useWebRTC({ socketRef, peersRef }: UseWebRTCOptions) {
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const [incomingCall, setIncomingCall] = useState<IncomingCallInvite | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [localScreenFrame, setLocalScreenFrame] = useState<string | null>(null);
  const [remoteScreenFrame, setRemoteScreenFrame] = useState<string | null>(null);
  const [callError, setCallError] = useState<string | null>(null);
  const [callLatencyMs, setCallLatencyMs] = useState<number | null>(null);
  const [callSignalBars, setCallSignalBars] = useState<SignalBars | null>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const nativeScreenUnsubRef = useRef<(() => void) | null>(null);
  const nativeScreenModeRef = useRef(false);
  const wasCameraOnBeforeShareRef = useRef(false);
  const wasCameraOnBeforeRemoteShareRef = useRef(false);
  const modeBeforeShareRef = useRef<'audio' | 'video'>('audio');
  const togglingScreenShareRef = useRef(false);
  const stopScreenShareRef = useRef<(() => Promise<void>) | null>(null);
  const activeCallRef = useRef<ActiveCall | null>(null);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const prevPacketsRef = useRef<{ lost: number; received: number }>({ lost: 0, received: 0 });
  const switchingCameraRef = useRef(false);

  useEffect(() => {
    activeCallRef.current = activeCall;
  }, [activeCall]);

  // Messenger-style ringtone + vibration for incoming calls, ringback for outgoing calls
  useEffect(() => {
    if (incomingCall && !activeCall) {
      soundEngine.startIncomingRingtone();
    } else if (activeCall?.status === 'ringing-out') {
      soundEngine.startOutgoingRingback();
    } else {
      soundEngine.stopCallTones();
    }
    return () => {
      soundEngine.stopCallTones();
    };
  }, [incomingCall, activeCall?.status, Boolean(activeCall)]);

  const cleanupMediaAndPc = useCallback(() => {
    if (pcRef.current) {
      pcRef.current.onicecandidate = null;
      pcRef.current.ontrack = null;
      pcRef.current.oniceconnectionstatechange = null;
      pcRef.current.close();
      pcRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    if (nativeScreenUnsubRef.current) {
      nativeScreenUnsubRef.current();
      nativeScreenUnsubRef.current = null;
    }
    nativeScreenModeRef.current = false;
    if (isNativeAndroidApp()) {
      void stopNativeScreenShare();
    }
    remoteStreamRef.current = null;
    wasCameraOnBeforeShareRef.current = false;
    wasCameraOnBeforeRemoteShareRef.current = false;
    togglingScreenShareRef.current = false;
    pendingIceRef.current = [];
    prevPacketsRef.current = { lost: 0, received: 0 };
    setLocalStream(null);
    setRemoteStream(null);
    setScreenStream(null);
    setLocalScreenFrame(null);
    setRemoteScreenFrame(null);
    setCallLatencyMs(null);
    setCallSignalBars(null);
  }, []);

  // Ensure active media tracks and RTCPeerConnection are torn down on unmount
  useEffect(() => {
    return () => {
      cleanupMediaAndPc();
    };
  }, [cleanupMediaAndPc]);

  // Poll real WebRTC RTCPeerConnection.getStats() during active calls for live RTT & signal bars
  useEffect(() => {
    if (!activeCall) {
      setCallLatencyMs(null);
      setCallSignalBars(null);
      return;
    }

    let cancelled = false;
    const pollStats = async () => {
      const pc = pcRef.current;
      if (!pc || cancelled) return;

      const iceState = pc.iceConnectionState;
      if (iceState === 'disconnected' || iceState === 'failed' || iceState === 'closed') {
        setCallSignalBars(0);
        return;
      }

      try {
        const stats = await pc.getStats();
        if (cancelled) return;

        let rttSec: number | null = null;
        let packetsLost = 0;
        let packetsReceived = 0;

        stats.forEach((report) => {
          if (
            report.type === 'candidate-pair' &&
            (report.state === 'succeeded' || report.nominated) &&
            typeof report.currentRoundTripTime === 'number' &&
            Number.isFinite(report.currentRoundTripTime)
          ) {
            rttSec = report.currentRoundTripTime;
          } else if (
            report.type === 'remote-inbound-rtp' &&
            rttSec === null &&
            typeof report.roundTripTime === 'number' &&
            Number.isFinite(report.roundTripTime)
          ) {
            rttSec = report.roundTripTime;
          }

          if (report.type === 'inbound-rtp') {
            if (typeof report.packetsLost === 'number') packetsLost += Math.max(0, report.packetsLost);
            if (typeof report.packetsReceived === 'number') {
              packetsReceived += Math.max(0, report.packetsReceived);
            }
          }
        });

        const dLost = Math.max(0, packetsLost - prevPacketsRef.current.lost);
        const dRecv = Math.max(0, packetsReceived - prevPacketsRef.current.received);
        prevPacketsRef.current = { lost: packetsLost, received: packetsReceived };
        const lossPct = dLost + dRecv > 0 ? (dLost / (dLost + dRecv)) * 100 : 0;

        if (rttSec !== null) {
          const ms = Math.max(1, Math.min(999, Math.round(rttSec * 1000)));
          setCallLatencyMs(ms);
          setCallSignalBars(latencyToBars(ms, true, lossPct));
        }
      } catch {
        // Ignore transient getStats errors
      }
    };

    void pollStats();
    const timer = window.setInterval(() => {
      void pollStats();
    }, 1500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeCall?.peerId, activeCall?.status]);

  const acquireLocalMedia = useCallback(
    async (wantVideo: boolean, facing: 'front' | 'rear' = 'front'): Promise<MediaStream> => {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        throw new Error(
          window.isSecureContext
            ? 'Camera/microphone unavailable on this device.'
            : 'Open via HTTPS (https://...:8443) to enable Microphone & Camera.'
        );
      }

      if (wantVideo) {
        try {
          return await acquireCameraStream(facing === 'front' ? 'user' : 'environment', {
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
            videoConstraints: {
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
          });
        } catch {
          try {
            return await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
          } catch {
            return await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          }
        }
      }

      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
      } catch {
        return await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      }
    },
    []
  );

  const createPeerConnection = useCallback(
    (targetPeerId: string, stream: MediaStream) => {
      const pc = new RTCPeerConnection({ iceServers: [] });
      pcRef.current = pc;

      stream.getTracks().forEach((track) => {
        pc.addTrack(track, stream);
      });

      const remote = new MediaStream();
      remoteStreamRef.current = remote;
      setRemoteStream(remote);

      const syncRemoteTracks = () => {
        const currentRemote = remoteStreamRef.current;
        if (!currentRemote) return;
        // Prune ended tracks so UI accurately reflects when video/screen stops
        currentRemote.getTracks().forEach((t) => {
          if (t.readyState === 'ended') {
            currentRemote.removeTrack(t);
          }
        });
        setRemoteStream(new MediaStream(currentRemote.getTracks()));
      };

      pc.ontrack = (event) => {
        const currentRemote = remoteStreamRef.current;
        if (!currentRemote) return;

        // Replace any ended track of the same kind and accumulate live audio + video tracks together
        const incomingTrack = event.track;
        currentRemote.getTracks().forEach((existing) => {
          if (existing.id === incomingTrack.id || existing.readyState === 'ended') {
            currentRemote.removeTrack(existing);
          }
        });
        currentRemote.addTrack(incomingTrack);
        incomingTrack.onunmute = syncRemoteTracks;
        incomingTrack.onmute = syncRemoteTracks;
        incomingTrack.onended = syncRemoteTracks;
        syncRemoteTracks();
      };

      pc.onicecandidate = (event) => {
        if (event.candidate && socketRef.current) {
          socketRef.current.emit('webrtc:ice', {
            targetPeerId,
            candidate: event.candidate.toJSON(),
          });
        }
      };

      pc.oniceconnectionstatechange = () => {
        const state = pc.iceConnectionState;
        setActiveCall((prev) => {
          if (!prev) return null;
          return {
            ...prev,
            status: state === 'connected' || state === 'completed' ? 'connected' : prev.status,
            iceState: state,
          };
        });
        if (state === 'failed' || state === 'closed') {
          setCallError('Connection lost.');
        }
      };

      return pc;
    },
    [socketRef]
  );

  const flushPendingIce = useCallback(async (pc: RTCPeerConnection) => {
    while (pendingIceRef.current.length > 0) {
      const candidate = pendingIceRef.current.shift();
      if (candidate) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch {
          // Ignore stale ICE candidates
        }
      }
    }
  }, []);

  const startCall = useCallback(
    async (peer: Peer, mode: 'audio' | 'video') => {
      setCallError(null);
      const socket = socketRef.current;
      if (!socket || !socket.connected) {
        setCallError('Not connected.');
        return;
      }

      try {
        const stream = await acquireLocalMedia(mode === 'video', 'front');
        localStreamRef.current = stream;
        setLocalStream(stream);

        const hasVideo = stream.getVideoTracks().length > 0;
        const callObj: ActiveCall = {
          peerId: peer.id,
          peerName: peer.name,
          peerInitials: peer.initials,
          peerColor: peer.accentColor || '#2B5278',
          peerAvatarUrl: peer.avatarUrl,
          peerSignalStrength: peer.signalStrength || 4,
          peerIp: peer.ipAddress,
          mode: hasVideo ? mode : 'audio',
          status: 'ringing-out',
          startedAt: Date.now(),
          isMuted: false,
          isCameraOn: hasVideo,
          cameraFacing: 'front',
          isScreenSharing: false,
          isSpeakerOn: true,
        };
        setActiveCall(callObj);

        socket.emit('webrtc:call_invite', {
          targetPeerId: peer.id,
          mode: callObj.mode,
        });
      } catch (err) {
        cleanupMediaAndPc();
        setCallError(
          err instanceof Error ? err.message : 'Unable to access microphone/camera.'
        );
      }
    },
    [acquireLocalMedia, cleanupMediaAndPc, socketRef]
  );

  const acceptIncomingCall = useCallback(
    async (chosenMode: 'audio' | 'video') => {
      const invite = incomingCall;
      const socket = socketRef.current;
      if (!invite || !socket) return;

      setCallError(null);
      setIncomingCall(null);

      try {
        const stream = await acquireLocalMedia(chosenMode === 'video', 'front');
        localStreamRef.current = stream;
        setLocalStream(stream);

        const peer = peersRef.current?.find((p) => p.id === invite.fromPeerId);
        const hasVideo = stream.getVideoTracks().length > 0;

        setActiveCall({
          peerId: invite.fromPeerId,
          peerName: invite.fromPeerName,
          peerInitials: invite.fromPeerInitials,
          peerColor: peer?.accentColor || '#2B5278',
          peerAvatarUrl: invite.fromPeerAvatarUrl || peer?.avatarUrl,
          peerSignalStrength: peer?.signalStrength || 4,
          peerIp: invite.fromPeerIp,
          mode: hasVideo ? chosenMode : 'audio',
          status: 'connecting',
          startedAt: Date.now(),
          isMuted: false,
          isCameraOn: hasVideo,
          cameraFacing: 'front',
          isScreenSharing: false,
          isSpeakerOn: true,
        });

        createPeerConnection(invite.fromPeerId, stream);
        socket.emit('webrtc:call_accept', {
          targetPeerId: invite.fromPeerId,
          mode: chosenMode,
        });
      } catch (err) {
        cleanupMediaAndPc();
        const reasonText = !window.isSecureContext
          ? 'Peer must open HTTPS (:8443) for mic/camera'
          : err instanceof Error && err.message
            ? err.message
            : 'Microphone/camera permission denied';
        socket.emit('webrtc:call_reject', {
          targetPeerId: invite.fromPeerId,
          reason: reasonText,
        });
        setCallError(reasonText);
      }
    },
    [acquireLocalMedia, cleanupMediaAndPc, createPeerConnection, incomingCall, peersRef, socketRef]
  );

  const declineIncomingCall = useCallback(() => {
    if (!incomingCall) return;
    socketRef.current?.emit('webrtc:call_reject', {
      targetPeerId: incomingCall.fromPeerId,
      reason: 'Declined',
    });
    setIncomingCall(null);
  }, [incomingCall, socketRef]);

  const endCall = useCallback(() => {
    const current = activeCallRef.current;
    if (current) {
      socketRef.current?.emit('webrtc:call_end', { targetPeerId: current.peerId });
    }
    cleanupMediaAndPc();
    setActiveCall(null);
  }, [cleanupMediaAndPc, socketRef]);

  const bindSignalingListeners = useCallback(
    (socket: RealtimeClient) => {
      const onInvite = (invite: IncomingCallInvite) => {
        if (activeCallRef.current) {
          socket.emit('webrtc:call_reject', {
            targetPeerId: invite.fromPeerId,
            reason: 'Busy',
          });
          return;
        }
        setIncomingCall(invite);
      };

      const onAccept = async (payload: { fromPeerId: string; mode: 'audio' | 'video' }) => {
        const current = activeCallRef.current;
        const stream = localStreamRef.current;
        if (!current || current.peerId !== payload.fromPeerId || !stream) return;

        setActiveCall((prev) => (prev ? { ...prev, status: 'connecting' } : null));
        const pc = createPeerConnection(payload.fromPeerId, stream);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socket.emit('webrtc:offer', {
          targetPeerId: payload.fromPeerId,
          sdp: offer,
          mode: current.mode,
        });
      };

      const onReject = (payload: { fromPeerId: string; reason?: string }) => {
        if (activeCallRef.current?.peerId === payload.fromPeerId) {
          cleanupMediaAndPc();
          setActiveCall(null);
          setCallError(payload.reason || 'Call declined.');
        }
      };

      const onOffer = async (payload: { fromPeerId: string; sdp: RTCSessionDescriptionInit }) => {
        const pc = pcRef.current;
        if (!pc) return;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          await flushPendingIce(pc);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit('webrtc:answer', {
            targetPeerId: payload.fromPeerId,
            sdp: answer,
          });
        } catch {
          // Ignore transient renegotiation glare
        }
      };

      const onAnswer = async (payload: { fromPeerId: string; sdp: RTCSessionDescriptionInit }) => {
        const pc = pcRef.current;
        if (!pc) return;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          await flushPendingIce(pc);
        } catch {
          // Ignore stale SDP answer
        }
      };

      const onIce = async (payload: { fromPeerId: string; candidate: RTCIceCandidateInit }) => {
        const pc = pcRef.current;
        if (!pc || !pc.remoteDescription) {
          pendingIceRef.current.push(payload.candidate);
          return;
        }
        try {
          await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
        } catch {
          // Ignore invalid candidate
        }
      };

      const onCallEnd = (payload: { fromPeerId: string }) => {
        if (activeCallRef.current?.peerId === payload.fromPeerId) {
          cleanupMediaAndPc();
          setActiveCall(null);
        }
        setIncomingCall((prev) => (prev?.fromPeerId === payload.fromPeerId ? null : prev));
      };

      const onScreenShare = (payload: {
        fromPeerId: string;
        active?: boolean;
        hasVideo?: boolean;
        transport?: 'frames' | 'webrtc';
      }) => {
        const current = activeCallRef.current;
        if (!current || current.peerId !== payload.fromPeerId) return;
        const active = Boolean(payload.active);

        if (active) {
          if (!current.remoteIsScreenSharing) {
            wasCameraOnBeforeRemoteShareRef.current = current.isCameraOn;
          }
          // In a video call, immediately pause & hide local camera while viewing remote screen
          if (current.mode === 'video' && localStreamRef.current) {
            localStreamRef.current.getVideoTracks().forEach((t) => {
              t.enabled = false;
            });
          }
          setActiveCall((prev) =>
            prev
              ? {
                  ...prev,
                  remoteIsScreenSharing: true,
                  remoteScreenTransport: payload.transport ?? prev.remoteScreenTransport,
                  isCameraOn: prev.mode === 'video' ? false : prev.isCameraOn,
                }
              : null
          );
          if (remoteStreamRef.current && payload.transport !== 'frames') {
            remoteStreamRef.current.getVideoTracks().forEach((track) => {
              track.enabled = true;
            });
            setRemoteStream(new MediaStream(remoteStreamRef.current.getTracks()));
          }
          return;
        }

        // Screen share stopped by remote peer
        setRemoteScreenFrame(null);
        const shouldRestoreLocalCam = computeCameraRestoreNeeded(
          current.mode,
          wasCameraOnBeforeRemoteShareRef.current
        );
        wasCameraOnBeforeRemoteShareRef.current = false;

        if (remoteStreamRef.current) {
          remoteStreamRef.current.getVideoTracks().forEach((track) => {
            if (payload.hasVideo === false) {
              track.enabled = false;
            } else {
              track.enabled = true;
            }
          });
          setRemoteStream(new MediaStream(remoteStreamRef.current.getTracks()));
        }

        if (shouldRestoreLocalCam) {
          // Immediately re-enable any live local camera track synchronously for zero-flicker restore
          const stream = localStreamRef.current;
          const liveCamTrack = stream?.getVideoTracks().find((t) => t.readyState === 'live');
          if (liveCamTrack && stream) {
            liveCamTrack.enabled = true;
            setLocalStream(new MediaStream(stream.getTracks()));
          }
          setActiveCall((prev) =>
            prev
              ? {
                  ...prev,
                  remoteIsScreenSharing: false,
                  remoteScreenTransport: undefined,
                  isCameraOn: true,
                }
              : null
          );
          // Fallback recovery if Android OS ended the camera track while screen sharing was active
          if (!liveCamTrack && stream) {
            void (async () => {
              try {
                const camStream = await acquireCameraStream(
                  current.cameraFacing === 'front' ? 'user' : 'environment',
                  {
                    audio: false,
                    videoConstraints: { width: { ideal: 1280 }, height: { ideal: 720 } },
                  }
                );
                const newTrack = camStream.getVideoTracks()[0];
                if (!newTrack) return;
                if (localStreamRef.current !== stream) {
                  newTrack.stop();
                  return;
                }
                stream.getVideoTracks().forEach((old) => {
                  if (old.readyState === 'ended') stream.removeTrack(old);
                });
                stream.addTrack(newTrack);
                setLocalStream(new MediaStream(stream.getTracks()));
                const pc = pcRef.current;
                const sender =
                  pc?.getSenders().find((s) => s.track?.kind === 'video') ??
                  pc?.getTransceivers().find((t) => t.receiver.track?.kind === 'video')?.sender;
                if (sender) {
                  await sender.replaceTrack(newTrack);
                }
              } catch {
                // Keep call alive even if camera hardware is momentarily busy
              }
            })();
          }
        } else {
          setActiveCall((prev) =>
            prev
              ? {
                  ...prev,
                  remoteIsScreenSharing: false,
                  remoteScreenTransport: undefined,
                }
              : null
          );
        }
      };

      const onScreenFrame = (payload: {
        fromPeerId: string;
        dataUrl?: string;
        width?: number;
        height?: number;
      }) => {
        const current = activeCallRef.current;
        if (!current || current.peerId !== payload.fromPeerId) return;
        if (typeof payload.dataUrl !== 'string' || !payload.dataUrl.startsWith('data:image/')) {
          return;
        }
        setRemoteScreenFrame(payload.dataUrl);
        if (!current.remoteIsScreenSharing) {
          wasCameraOnBeforeRemoteShareRef.current = current.isCameraOn;
          if (current.mode === 'video' && localStreamRef.current) {
            localStreamRef.current.getVideoTracks().forEach((t) => {
              t.enabled = false;
            });
          }
          setActiveCall((prev) =>
            prev
              ? {
                  ...prev,
                  remoteIsScreenSharing: true,
                  remoteScreenTransport: 'frames',
                  isCameraOn: prev.mode === 'video' ? false : prev.isCameraOn,
                }
              : null
          );
        }
      };

      socket.on('webrtc:call_invite', onInvite);
      socket.on('webrtc:call_accept', onAccept);
      socket.on('webrtc:call_reject', onReject);
      socket.on('webrtc:offer', onOffer);
      socket.on('webrtc:answer', onAnswer);
      socket.on('webrtc:ice', onIce);
      socket.on('webrtc:call_end', onCallEnd);
      socket.on('webrtc:screen_share', onScreenShare);
      socket.on('webrtc:screen_frame', onScreenFrame);

      return () => {
        socket.off('webrtc:call_invite', onInvite);
        socket.off('webrtc:call_accept', onAccept);
        socket.off('webrtc:call_reject', onReject);
        socket.off('webrtc:offer', onOffer);
        socket.off('webrtc:answer', onAnswer);
        socket.off('webrtc:ice', onIce);
        socket.off('webrtc:call_end', onCallEnd);
        socket.off('webrtc:screen_share', onScreenShare);
        socket.off('webrtc:screen_frame', onScreenFrame);
      };
    },
    [cleanupMediaAndPc, createPeerConnection, flushPendingIce]
  );

  const toggleMute = useCallback(() => {
    const stream = localStreamRef.current;
    setActiveCall((prev) => {
      if (!prev) return null;
      const nextMuted = !prev.isMuted;
      stream?.getAudioTracks().forEach((t) => {
        t.enabled = !nextMuted;
      });
      return { ...prev, isMuted: nextMuted };
    });
  }, []);

  const toggleCamera = useCallback(async () => {
    const current = activeCallRef.current;
    const stream = localStreamRef.current;
    if (!current || !stream) return;

    // If user taps Camera while actively sharing screen, switch cleanly from screen share back to camera
    if (current.isScreenSharing) {
      wasCameraOnBeforeShareRef.current = true;
      await stopScreenShareRef.current?.();
      return;
    }

    const videoTracks = stream.getVideoTracks();
    if (videoTracks.length > 0) {
      const nextOn = !current.isCameraOn;
      videoTracks.forEach((t) => {
        t.enabled = nextOn;
      });
      setActiveCall((prev) => (prev ? { ...prev, isCameraOn: nextOn } : null));
    } else if (!current.isCameraOn) {
      try {
        const camStream = await acquireCameraStream(
          current.cameraFacing === 'front' ? 'user' : 'environment',
          {
            audio: false,
            videoConstraints: { width: { ideal: 1280 }, height: { ideal: 720 } },
          }
        );
        const camTrack = camStream.getVideoTracks()[0];
        if (!camTrack) return;
        stream.addTrack(camTrack);
        setLocalStream(new MediaStream(stream.getTracks()));

        const pc = pcRef.current;
        if (pc) {
          const videoTransceiver = pc
            .getTransceivers()
            .find((t) => t.sender.track?.kind === 'video' || t.receiver.track?.kind === 'video');
          const sender =
            videoTransceiver?.sender ??
            pc.getSenders().find((s) => s.track?.kind === 'video');
          if (sender) {
            await sender.replaceTrack(camTrack);
            if (
              videoTransceiver &&
              videoTransceiver.direction !== 'sendrecv' &&
              videoTransceiver.direction !== 'sendonly'
            ) {
              videoTransceiver.direction = 'sendrecv';
              const offer = await pc.createOffer();
              await pc.setLocalDescription(offer);
              socketRef.current?.emit('webrtc:offer', {
                targetPeerId: current.peerId,
                sdp: offer,
                mode: 'video',
              });
            }
          } else {
            pc.addTrack(camTrack, stream);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            socketRef.current?.emit('webrtc:offer', {
              targetPeerId: current.peerId,
              sdp: offer,
              mode: 'video',
            });
          }
        }
        setActiveCall((prev) => (prev ? { ...prev, mode: 'video', isCameraOn: true } : null));
      } catch {
        setCallError('Camera unavailable.');
      }
    }
  }, [socketRef]);

  const flipCamera = useCallback(async () => {
    const current = activeCallRef.current;
    const stream = localStreamRef.current;
    if (!current || !stream || current.isScreenSharing || switchingCameraRef.current) return;

    switchingCameraRef.current = true;
    const prevFacing = current.cameraFacing;
    const nextFacing = prevFacing === 'front' ? 'rear' : 'front';
    const oldDeviceId = getActiveVideoDeviceId(stream);

    const findVideoSender = () => {
      const pc = pcRef.current;
      if (!pc) return undefined;
      return (
        pc.getSenders().find((s) => s.track?.kind === 'video') ??
        pc.getTransceivers().find((t) => t.receiver.track?.kind === 'video')?.sender
      );
    };

    try {
      // Stop existing video tracks FIRST — Android camera HAL only allows one active lens at a time
      stream.getVideoTracks().forEach((old) => {
        old.stop();
        stream.removeTrack(old);
      });

      const nextCam = await acquireCameraStream(nextFacing === 'front' ? 'user' : 'environment', {
        audio: false,
        videoConstraints: { width: { ideal: 1280 }, height: { ideal: 720 } },
        excludeDeviceId: oldDeviceId,
      });
      const newTrack = nextCam.getVideoTracks()[0];
      if (!newTrack) {
        throw new Error('Alternate camera unavailable.');
      }

      if (localStreamRef.current !== stream) {
        newTrack.stop();
        return;
      }

      stream.addTrack(newTrack);
      setLocalStream(new MediaStream(stream.getTracks()));

      const sender = findVideoSender();
      if (sender) {
        await sender.replaceTrack(newTrack);
      }

      setActiveCall((prev) =>
        prev ? { ...prev, cameraFacing: nextFacing, isCameraOn: true, mode: 'video' } : null
      );
    } catch {
      // Recover previous camera so single-camera devices don't stay on a black frame
      if (localStreamRef.current === stream) {
        try {
          const fallbackCam = await acquireCameraStream(
            prevFacing === 'front' ? 'user' : 'environment',
            {
              audio: false,
              videoConstraints: { width: { ideal: 1280 }, height: { ideal: 720 } },
            }
          );
          const fallbackTrack = fallbackCam.getVideoTracks()[0];
          if (fallbackTrack) {
            stream.addTrack(fallbackTrack);
            setLocalStream(new MediaStream(stream.getTracks()));
            const sender = findVideoSender();
            if (sender) {
              await sender.replaceTrack(fallbackTrack);
            }
          }
        } catch {
          // Ignore recovery failure
        }
      }
      setCallError('Unable to switch camera.');
    } finally {
      switchingCameraRef.current = false;
    }
  }, []);

  const findVideoSender = useCallback((pc: RTCPeerConnection | null) => {
    if (!pc) return undefined;
    return (
      pc.getSenders().find((s) => s.track?.kind === 'video') ??
      pc.getTransceivers().find((t) => t.receiver.track?.kind === 'video')?.sender
    );
  }, []);

  const stopScreenShare = useCallback(async () => {
    const current = activeCallRef.current;
    const wasNativeFrameShare = nativeScreenModeRef.current;
    nativeScreenModeRef.current = false;

    if (nativeScreenUnsubRef.current) {
      nativeScreenUnsubRef.current();
      nativeScreenUnsubRef.current = null;
    }
    if (isNativeAndroidApp()) {
      void stopNativeScreenShare();
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      screenStreamRef.current = null;
    }
    setScreenStream(null);
    setLocalScreenFrame(null);

    if (!current) return;

    const pc = pcRef.current;
    const sender = findVideoSender(pc);
    const prevMode = modeBeforeShareRef.current;
    const shouldRestoreCamera = computeCameraRestoreNeeded(
      prevMode,
      wasCameraOnBeforeShareRef.current
    );
    wasCameraOnBeforeShareRef.current = false;
    let restoredCamera = false;

    if (shouldRestoreCamera && localStreamRef.current) {
      try {
        const stream = localStreamRef.current;
        let camTrack = stream.getVideoTracks().find((t) => t.readyState === 'live');
        if (!camTrack) {
          const camStream = await acquireCameraStream(
            current.cameraFacing === 'front' ? 'user' : 'environment',
            {
              audio: false,
              videoConstraints: { width: { ideal: 1280 }, height: { ideal: 720 } },
            }
          );
          camTrack = camStream.getVideoTracks()[0];
          if (camTrack && localStreamRef.current === stream) {
            stream.getVideoTracks().forEach((old) => {
              if (old.readyState === 'ended') stream.removeTrack(old);
            });
            stream.addTrack(camTrack);
          }
        }
        if (camTrack) {
          camTrack.enabled = true;
          setLocalStream(new MediaStream(stream.getTracks()));
          if (sender && sender.track !== camTrack) {
            await sender.replaceTrack(camTrack);
          }
          restoredCamera = true;
        }
      } catch {
        restoredCamera = false;
      }
    }

    if (!wasNativeFrameShare && !restoredCamera && sender) {
      try {
        await sender.replaceTrack(null);
      } catch {
        // Ignore replaceTrack cleanup errors
      }
    }

    // Also refresh remoteStream reference so remote peer's camera renders immediately on return
    if (restoredCamera && remoteStreamRef.current) {
      remoteStreamRef.current.getVideoTracks().forEach((t) => {
        t.enabled = true;
      });
      setRemoteStream(new MediaStream(remoteStreamRef.current.getTracks()));
    }

    socketRef.current?.emit('webrtc:screen_share', {
      targetPeerId: current.peerId,
      active: false,
      hasVideo: restoredCamera,
    });

    setActiveCall((prev) =>
      prev
        ? {
            ...prev,
            isScreenSharing: false,
            isCameraOn: restoredCamera,
            mode: restoredCamera ? 'video' : prevMode,
          }
        : null
    );
  }, [findVideoSender, socketRef]);

  stopScreenShareRef.current = stopScreenShare;

  const toggleScreenShare = useCallback(async () => {
    const current = activeCallRef.current;
    const pc = pcRef.current;
    if (!current || togglingScreenShareRef.current) return;

    if (current.isScreenSharing) {
      togglingScreenShareRef.current = true;
      try {
        await stopScreenShare();
      } finally {
        togglingScreenShareRef.current = false;
      }
      return;
    }

    if (current.status === 'ringing-out' || (!pc && !isNativeAndroidApp())) {
      setCallError('Wait for the call to connect before sharing your screen.');
      return;
    }

    togglingScreenShareRef.current = true;
    setCallError(null);

    const prevCameraOn = current.isCameraOn;
    const prevMode = current.mode;

    try {
      // PATH A: Native Android APK — Direct MediaProjection foreground capture streamed live over LAN socket
      if (isNativeAndroidApp()) {
        const targetPeerId = current.peerId;
        const unsub = await subscribeNativeScreenShare({
          onFrame: ({ base64, width, height }) => {
            if (!base64 || !nativeScreenModeRef.current) return;
            const liveCall = activeCallRef.current;
            if (!liveCall || liveCall.peerId !== targetPeerId) return;
            const dataUrl = `data:image/jpeg;base64,${base64}`;
            setLocalScreenFrame(dataUrl);
            socketRef.current?.emit('webrtc:screen_frame', {
              targetPeerId,
              dataUrl,
              width,
              height,
            });
          },
          onStopped: () => {
            if (activeCallRef.current?.isScreenSharing) {
              void stopScreenShare();
            }
          },
        });

        nativeScreenUnsubRef.current = unsub;
        nativeScreenModeRef.current = true;

        const nativeResult = await startNativeScreenShare();
        if (!nativeResult.started) {
          nativeScreenModeRef.current = false;
          unsub();
          nativeScreenUnsubRef.current = null;
          if (!nativeResult.cancelled) {
            setCallError(nativeResult.error || 'Unable to start Android screen sharing.');
          }
          return;
        }

        // Guard in case call ended while Android system permission sheet was open
        if (!activeCallRef.current || activeCallRef.current.peerId !== targetPeerId) {
          nativeScreenModeRef.current = false;
          unsub();
          nativeScreenUnsubRef.current = null;
          void stopNativeScreenShare();
          return;
        }

        wasCameraOnBeforeShareRef.current = prevCameraOn;
        modeBeforeShareRef.current = prevMode;

        // Immediately pause & hide local camera while sharing screen (resumes automatically on stop)
        if (localStreamRef.current) {
          localStreamRef.current.getVideoTracks().forEach((t) => {
            t.enabled = false;
          });
        }

        socketRef.current?.emit('webrtc:screen_share', {
          targetPeerId,
          active: true,
          hasVideo: true,
          transport: 'frames',
        });

        setActiveCall((prev) =>
          prev
            ? {
                ...prev,
                isScreenSharing: true,
                isCameraOn: false,
              }
            : null
        );
        return;
      }

      // PATH B: Web Browser — Native WebRTC getDisplayMedia track + SDP renegotiation
      if (!pc) {
        setCallError('Wait for the call to connect before sharing your screen.');
        return;
      }
      if (
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getDisplayMedia !== 'function'
      ) {
        throw new Error(
          window.isSecureContext
            ? 'Screen sharing is not supported in this browser.'
            : 'Open via HTTPS (:8443) to share your screen.'
        );
      }

      let capturedStream: MediaStream | null = null;
      try {
        capturedStream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            frameRate: { ideal: 24, max: 30 },
          },
          audio: false,
        });
      } catch (err) {
        const domErr = err as { name?: string };
        if (domErr?.name === 'NotAllowedError' || domErr?.name === 'AbortError') {
          return;
        }
        throw err;
      }

      const screenTrack = capturedStream?.getVideoTracks()[0];
      if (!capturedStream || !screenTrack) {
        throw new Error('Could not start screen video track.');
      }

      // Guard in case call ended while permission dialog was open
      if (!activeCallRef.current || pcRef.current !== pc) {
        capturedStream.getTracks().forEach((t) => t.stop());
        return;
      }

      nativeScreenModeRef.current = false;
      wasCameraOnBeforeShareRef.current = prevCameraOn;
      modeBeforeShareRef.current = prevMode;
      screenStreamRef.current = capturedStream;
      setScreenStream(capturedStream);

      // Immediately pause & hide local camera track while sharing screen
      if (localStreamRef.current) {
        localStreamRef.current.getVideoTracks().forEach((t) => {
          t.enabled = false;
        });
      }

      screenTrack.onended = () => {
        if (activeCallRef.current?.isScreenSharing) {
          void stopScreenShare();
        }
      };

      const videoTransceiver = pc
        .getTransceivers()
        .find((t) => t.sender.track?.kind === 'video' || t.receiver.track?.kind === 'video');
      const existingSender = videoTransceiver?.sender ?? findVideoSender(pc);

      if (existingSender) {
        await existingSender.replaceTrack(screenTrack);
        if (
          videoTransceiver &&
          videoTransceiver.direction !== 'sendrecv' &&
          videoTransceiver.direction !== 'sendonly'
        ) {
          videoTransceiver.direction = 'sendrecv';
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          socketRef.current?.emit('webrtc:offer', {
            targetPeerId: current.peerId,
            sdp: offer,
            mode: 'video',
          });
        }
      } else {
        pc.addTrack(screenTrack, capturedStream);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socketRef.current?.emit('webrtc:offer', {
          targetPeerId: current.peerId,
          sdp: offer,
          mode: 'video',
        });
      }

      socketRef.current?.emit('webrtc:screen_share', {
        targetPeerId: current.peerId,
        active: true,
        hasVideo: true,
        transport: 'webrtc',
      });

      setActiveCall((prev) =>
        prev
          ? {
              ...prev,
              isScreenSharing: true,
              isCameraOn: false,
            }
          : null
      );
    } catch (err) {
      nativeScreenModeRef.current = false;
      if (nativeScreenUnsubRef.current) {
        nativeScreenUnsubRef.current();
        nativeScreenUnsubRef.current = null;
      }
      if (isNativeAndroidApp()) void stopNativeScreenShare();
      setCallError(err instanceof Error ? err.message : 'Unable to share screen.');
    } finally {
      togglingScreenShareRef.current = false;
    }
  }, [findVideoSender, socketRef, stopScreenShare]);

  const toggleSpeaker = useCallback(() => {
    setActiveCall((prev) => (prev ? { ...prev, isSpeakerOn: !prev.isSpeakerOn } : null));
  }, []);

  return {
    activeCall,
    incomingCall,
    localStream,
    remoteStream,
    screenStream,
    localScreenFrame,
    remoteScreenFrame,
    callError,
    callLatencyMs,
    callSignalBars,
    setCallError,
    startCall,
    acceptIncomingCall,
    declineIncomingCall,
    endCall,
    toggleMute,
    toggleCamera,
    flipCamera,
    toggleScreenShare,
    toggleSpeaker,
    bindSignalingListeners,
    cleanupMediaAndPc,
  };
}
