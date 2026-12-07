import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  isNativeAndroidApp,
  startNativeScreenShare,
  stopNativeScreenShare,
  subscribeNativeScreenShare,
} from '../../services/localServerBridge';
import type { RealtimeClient } from '../../services/realtimeClient';
import type { GroupCallRoomSnapshot, UserProfile } from '../../types';
import { acquireCameraStream, getActiveVideoDeviceId } from '../../utils/cameraSwitch';
import { soundEngine } from '../../utils/sound';
import {
  computeMeshVideoProfile,
  isPolitePeer,
  MAX_GROUP_CALL_PARTICIPANTS,
  type MeshVideoProfile,
} from './groupCallEngine';

interface UseGroupCallOptions {
  socket: RealtimeClient | null;
  isSocketConnected: boolean;
  profile: UserProfile;
  isOneToOneCallActive: boolean;
  onBeforeJoin?: () => void;
}

interface MeshPeerEntry {
  peerId: string;
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  pendingIce: RTCIceCandidateInit[];
  remoteStream: MediaStream;
  iceRestartTimer: number | null;
  negotiationTimer: number | null;
  appliedProfileKey: string | null;
}

interface AudioAnalyserEntry {
  streamId: string;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  buffer: Float32Array<ArrayBuffer>;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [],
  bundlePolicy: 'max-bundle',
  rtcpMuxPolicy: 'require',
};

function profileKeyOf(p: MeshVideoProfile): string {
  return `${p.tierLabel}:${p.maxBitrateBps}:${p.maxFramerate}:${p.scaleResolutionDownBy}`;
}

export function useGroupCall({
  socket,
  isSocketConnected,
  profile,
  isOneToOneCallActive,
  onBeforeJoin,
}: UseGroupCallOptions) {
  const [activeRoomsByGroup, setActiveRoomsByGroup] = useState<
    Record<string, GroupCallRoomSnapshot>
  >({});
  const [joinedGroupId, setJoinedGroupId] = useState<string | null>(null);
  const [isJoining, setIsJoining] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);

  // Incoming notification banner when another peer starts a group call
  const [incomingInvite, setIncomingInvite] = useState<GroupCallRoomSnapshot | null>(null);
  const dismissedCallIdsRef = useRef<Set<string>>(new Set());

  // Local media controls
  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOn, setIsCameraOn] = useState(true);
  const [cameraFacing, setCameraFacing] = useState<'front' | 'rear'>('front');
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);
  const [localScreenFrame, setLocalScreenFrame] = useState<string | null>(null);

  // Stable remote MediaStream instances + lightweight version ticks (prevents video blink/audio glitches)
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [remoteStreamVersions, setRemoteStreamVersions] = useState<Record<string, number>>({});
  const [remoteScreenFrames, setRemoteScreenFrames] = useState<Record<string, string>>({});
  const [peerConnStates, setPeerConnStates] = useState<Record<string, RTCIceConnectionState>>({});
  const [activeSpeakerId, setActiveSpeakerId] = useState<string | null>(null);

  // Refs for stable callbacks & zero-stale-closure signaling
  const socketRef = useRef<RealtimeClient | null>(socket);
  const selfIdRef = useRef(profile.deviceId);
  const joinedGroupIdRef = useRef<string | null>(null);
  const joinedGroupNameRef = useRef<string>('Hangout');
  const activeRoomsRef = useRef<Record<string, GroupCallRoomSnapshot>>({});
  const localStreamRef = useRef<MediaStream | null>(null);
  const localScreenStreamRef = useRef<MediaStream | null>(null);
  const isMutedRef = useRef(false);
  const isCameraOnRef = useRef(true);
  const cameraFacingRef = useRef<'front' | 'rear'>('front');
  const isScreenSharingRef = useRef(false);
  const switchingCameraRef = useRef(false);
  const togglingScreenShareRef = useRef(false);
  const nativeScreenUnsubRef = useRef<(() => void) | null>(null);
  const wasCameraOnBeforeShareRef = useRef(true);
  const lastAppliedCaptureTierRef = useRef<string | null>(null);
  const errorDismissTimerRef = useRef<number | null>(null);

  const peersMapRef = useRef<Map<string, MeshPeerEntry>>(new Map());
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioAnalysersRef = useRef<Map<string, AudioAnalyserEntry>>(new Map());
  const lastSpeakerRef = useRef<{ id: string | null; at: number }>({ id: null, at: 0 });

  useEffect(() => {
    socketRef.current = socket;
  }, [socket]);

  useEffect(() => {
    selfIdRef.current = profile.deviceId;
  }, [profile.deviceId]);

  useEffect(() => {
    joinedGroupIdRef.current = joinedGroupId;
  }, [joinedGroupId]);

  useEffect(() => {
    activeRoomsRef.current = activeRoomsByGroup;
  }, [activeRoomsByGroup]);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    isCameraOnRef.current = isCameraOn;
  }, [isCameraOn]);

  useEffect(() => {
    cameraFacingRef.current = cameraFacing;
  }, [cameraFacing]);

  useEffect(() => {
    isScreenSharingRef.current = isScreenSharing;
  }, [isScreenSharing]);

  const showTransientError = useCallback((msg: string | null) => {
    if (errorDismissTimerRef.current !== null) {
      window.clearTimeout(errorDismissTimerRef.current);
      errorDismissTimerRef.current = null;
    }
    setCallError(msg);
    if (msg) {
      errorDismissTimerRef.current = window.setTimeout(() => {
        errorDismissTimerRef.current = null;
        setCallError((prev) => (prev === msg ? null : prev));
      }, 5000);
    }
  }, []);

  const activeRoom = useMemo(
    () => (joinedGroupId ? activeRoomsByGroup[joinedGroupId] ?? null : null),
    [activeRoomsByGroup, joinedGroupId]
  );

  const currentVideoProfile = useMemo(
    () => computeMeshVideoProfile(activeRoom?.participants.length ?? 1, isScreenSharing),
    [activeRoom?.participants.length, isScreenSharing]
  );

  const emitMediaState = useCallback(
    (
      groupId: string,
      patch: Partial<{
        muted: boolean;
        videoEnabled: boolean;
        screenSharing: boolean;
      }>
    ) => {
      const sock = socketRef.current;
      if (!sock || !sock.connected) return;
      sock.emit('gcall:media_state', {
        groupId,
        muted: patch.muted ?? isMutedRef.current,
        videoEnabled: patch.videoEnabled ?? isCameraOnRef.current,
        screenSharing: patch.screenSharing ?? isScreenSharingRef.current,
      });
    },
    []
  );

  /**
   * Apply adaptive encoding parameters to a single peer sender, skipped if already applied
   * so hardware encoders on Android never reset unnecessarily.
   */
  const applyProfileToPeerEntry = useCallback(
    (entry: MeshPeerEntry, videoProfile: MeshVideoProfile) => {
      const nextKey = profileKeyOf(videoProfile);
      if (entry.appliedProfileKey === nextKey) return;

      const videoSender = entry.pc
        .getSenders()
        .find((s) => s.track?.kind === 'video');
      if (!videoSender || typeof videoSender.getParameters !== 'function') return;

      try {
        const params = videoSender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        params.encodings[0].maxBitrate = videoProfile.maxBitrateBps;
        params.encodings[0].maxFramerate = videoProfile.maxFramerate;
        params.encodings[0].scaleResolutionDownBy = videoProfile.scaleResolutionDownBy;
        try {
          (
            params as RTCRtpSendParameters & {
              degradationPreference?: 'maintain-framerate' | 'maintain-resolution' | 'balanced';
            }
          ).degradationPreference = videoProfile.degradationPreference;
        } catch {
          // Optional property on some WebViews
        }
        entry.appliedProfileKey = nextKey;
        videoSender.setParameters(params).catch(() => {
          // Fallback without degradationPreference on strict Android WebViews
          try {
            const fallbackParams = videoSender.getParameters();
            if (fallbackParams.encodings && fallbackParams.encodings.length > 0) {
              fallbackParams.encodings[0].maxBitrate = videoProfile.maxBitrateBps;
              fallbackParams.encodings[0].maxFramerate = videoProfile.maxFramerate;
              void videoSender.setParameters(fallbackParams).catch(() => {
                entry.appliedProfileKey = null;
              });
            }
          } catch {
            entry.appliedProfileKey = null;
          }
        });
      } catch {
        // Ignore transient parameter errors during negotiation
      }
    },
    []
  );

  const applyProfileToAllSenders = useCallback(
    (videoProfile: MeshVideoProfile) => {
      const activeVideoTrack = isScreenSharingRef.current
        ? localScreenStreamRef.current?.getVideoTracks()[0]
        : localStreamRef.current?.getVideoTracks()[0];

      if (activeVideoTrack && 'contentHint' in activeVideoTrack) {
        try {
          activeVideoTrack.contentHint = videoProfile.contentHint;
        } catch {
          // Ignore unsupported contentHint
        }
      }

      // Gently adapt local capture constraints only when tier label changes
      if (
        !isScreenSharingRef.current &&
        activeVideoTrack &&
        activeVideoTrack.readyState === 'live' &&
        lastAppliedCaptureTierRef.current !== videoProfile.tierLabel &&
        typeof activeVideoTrack.applyConstraints === 'function'
      ) {
        lastAppliedCaptureTierRef.current = videoProfile.tierLabel;
        activeVideoTrack
          .applyConstraints({
            width: { ideal: videoProfile.captureWidth },
            height: { ideal: videoProfile.captureHeight },
            frameRate: { ideal: videoProfile.maxFramerate, max: videoProfile.maxFramerate + 4 },
          })
          .catch(() => {
            // Hardware may not support exact constraint; sender scaling handles it
          });
      }

      peersMapRef.current.forEach((entry) => {
        applyProfileToPeerEntry(entry, videoProfile);
      });
    },
    [applyProfileToPeerEntry]
  );

  // Re-apply adaptive bitrate ONLY when the effective quality tier actually changes
  const activeProfileKey = profileKeyOf(currentVideoProfile);
  useEffect(() => {
    if (!joinedGroupId) return;
    applyProfileToAllSenders(currentVideoProfile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joinedGroupId, activeProfileKey, applyProfileToAllSenders]);

  const removeAudioAnalyser = useCallback((peerId: string) => {
    const existing = audioAnalysersRef.current.get(peerId);
    if (!existing) return;
    try {
      existing.source.disconnect();
      existing.analyser.disconnect();
    } catch {
      // Ignore
    }
    audioAnalysersRef.current.delete(peerId);
  }, []);

  const closePeerEntry = useCallback(
    (peerId: string) => {
      const entry = peersMapRef.current.get(peerId);
      if (entry) {
        if (entry.iceRestartTimer !== null) {
          window.clearTimeout(entry.iceRestartTimer);
          entry.iceRestartTimer = null;
        }
        if (entry.negotiationTimer !== null) {
          window.clearTimeout(entry.negotiationTimer);
          entry.negotiationTimer = null;
        }
        entry.pc.onicecandidate = null;
        entry.pc.ontrack = null;
        entry.pc.onnegotiationneeded = null;
        entry.pc.oniceconnectionstatechange = null;
        try {
          entry.pc.close();
        } catch {
          // Ignore close errors
        }
        peersMapRef.current.delete(peerId);
      }

      removeAudioAnalyser(peerId);

      setRemoteStreams((prev) => {
        if (!(peerId in prev)) return prev;
        const next = { ...prev };
        delete next[peerId];
        return next;
      });
      setRemoteStreamVersions((prev) => {
        if (!(peerId in prev)) return prev;
        const next = { ...prev };
        delete next[peerId];
        return next;
      });
      setRemoteScreenFrames((prev) => {
        if (!(peerId in prev)) return prev;
        const next = { ...prev };
        delete next[peerId];
        return next;
      });
      setPeerConnStates((prev) => {
        if (!(peerId in prev)) return prev;
        const next = { ...prev };
        delete next[peerId];
        return next;
      });
    },
    [removeAudioAnalyser]
  );

  const cleanupAllPeersAndMedia = useCallback(() => {
    for (const peerId of Array.from(peersMapRef.current.keys())) {
      closePeerEntry(peerId);
    }

    if (nativeScreenUnsubRef.current) {
      nativeScreenUnsubRef.current();
      nativeScreenUnsubRef.current = null;
    }
    if (isScreenSharingRef.current && isNativeAndroidApp()) {
      void stopNativeScreenShare();
    }

    if (localScreenStreamRef.current) {
      localScreenStreamRef.current.getTracks().forEach((t) => t.stop());
      localScreenStreamRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }

    for (const key of Array.from(audioAnalysersRef.current.keys())) {
      removeAudioAnalyser(key);
    }
    if (audioCtxRef.current) {
      try {
        void audioCtxRef.current.close();
      } catch {
        // Ignore
      }
      audioCtxRef.current = null;
    }

    lastAppliedCaptureTierRef.current = null;
    switchingCameraRef.current = false;
    togglingScreenShareRef.current = false;
    setLocalStream(null);
    setLocalScreenStream(null);
    setLocalScreenFrame(null);
    setRemoteStreams({});
    setRemoteStreamVersions({});
    setRemoteScreenFrames({});
    setPeerConnStates({});
    setActiveSpeakerId(null);
    setIsScreenSharing(false);
    setIsMinimized(false);
  }, [closePeerEntry, removeAudioAnalyser]);

  const getOutgoingTracks = useCallback((): {
    audioTrack: MediaStreamTrack | null;
    videoTrack: MediaStreamTrack | null;
    stream: MediaStream | null;
  } => {
    const camStream = localStreamRef.current;
    const scrStream = localScreenStreamRef.current;
    const audioTrack = camStream?.getAudioTracks().find((t) => t.readyState === 'live') ?? null;
    const videoTrack =
      isScreenSharingRef.current && scrStream
        ? scrStream.getVideoTracks().find((t) => t.readyState === 'live') ?? null
        : camStream?.getVideoTracks().find((t) => t.readyState === 'live') ?? null;
    return { audioTrack, videoTrack, stream: camStream };
  }, []);

  /**
   * Creates a glare-free Perfect-Negotiation RTCPeerConnection to a specific remote peer.
   */
  const ensurePeerConnection = useCallback(
    (groupId: string, remotePeerId: string): MeshPeerEntry => {
      const existing = peersMapRef.current.get(remotePeerId);
      if (existing) return existing;

      const pc = new RTCPeerConnection(RTC_CONFIG);
      const remoteStream = new MediaStream();
      const entry: MeshPeerEntry = {
        peerId: remotePeerId,
        pc,
        polite: isPolitePeer(selfIdRef.current, remotePeerId),
        makingOffer: false,
        ignoreOffer: false,
        isSettingRemoteAnswerPending: false,
        pendingIce: [],
        remoteStream,
        iceRestartTimer: null,
        negotiationTimer: null,
        appliedProfileKey: null,
      };
      peersMapRef.current.set(remotePeerId, entry);

      // Attach local audio & video tracks (or recvonly transceivers if listen/view-only)
      const { audioTrack, videoTrack, stream } = getOutgoingTracks();
      const mediaStreamForTracks = stream ?? new MediaStream();

      if (audioTrack) {
        pc.addTrack(audioTrack, mediaStreamForTracks);
      } else {
        try {
          pc.addTransceiver('audio', { direction: 'recvonly' });
        } catch {
          // Ignore
        }
      }

      if (videoTrack) {
        pc.addTrack(videoTrack, mediaStreamForTracks);
      } else {
        try {
          pc.addTransceiver('video', { direction: 'recvonly' });
        } catch {
          // Ignore
        }
      }

      // Publish the SAME MediaStream reference so <video>/<audio> elements never reset/blink
      const publishRemoteStream = () => {
        if (peersMapRef.current.get(remotePeerId) !== entry) return;
        entry.remoteStream.getTracks().forEach((t) => {
          if (t.readyState === 'ended') {
            entry.remoteStream.removeTrack(t);
          }
        });
        setRemoteStreams((prev) =>
          prev[remotePeerId] === entry.remoteStream
            ? prev
            : { ...prev, [remotePeerId]: entry.remoteStream }
        );
        setRemoteStreamVersions((prev) => ({
          ...prev,
          [remotePeerId]: (prev[remotePeerId] ?? 0) + 1,
        }));
      };

      pc.ontrack = (event) => {
        if (peersMapRef.current.get(remotePeerId) !== entry) return;
        const incoming = event.track;
        entry.remoteStream.getTracks().forEach((old) => {
          if (old.id === incoming.id || old.readyState === 'ended' || old.kind === incoming.kind) {
            entry.remoteStream.removeTrack(old);
          }
        });
        entry.remoteStream.addTrack(incoming);
        incoming.onunmute = publishRemoteStream;
        incoming.onmute = publishRemoteStream;
        incoming.onended = publishRemoteStream;
        publishRemoteStream();
      };

      pc.onicecandidate = (event) => {
        if (!event.candidate || !socketRef.current) return;
        if (joinedGroupIdRef.current !== groupId) return;
        socketRef.current.emit('gcall:ice', {
          groupId,
          targetPeerId: remotePeerId,
          candidate: event.candidate.toJSON(),
        });
      };

      const sendOfferNow = async () => {
        if (peersMapRef.current.get(remotePeerId) !== entry) return;
        if (joinedGroupIdRef.current !== groupId || !socketRef.current) return;
        if (pc.signalingState !== 'stable' || entry.makingOffer) return;

        try {
          entry.makingOffer = true;
          await pc.setLocalDescription();
          if (pc.localDescription && socketRef.current && joinedGroupIdRef.current === groupId) {
            socketRef.current.emit('gcall:offer', {
              groupId,
              targetPeerId: remotePeerId,
              sdp: pc.localDescription.toJSON(),
            });
          }
        } catch {
          // Ignore transient race; Perfect Negotiation reconciles automatically
        } finally {
          entry.makingOffer = false;
        }
      };

      pc.onnegotiationneeded = () => {
        if (peersMapRef.current.get(remotePeerId) !== entry) return;
        if (joinedGroupIdRef.current !== groupId || !socketRef.current) return;

        // Slight stagger for polite peers prevents initial offer glare on 6-8 peer joins
        if (entry.polite && !pc.remoteDescription) {
          if (entry.negotiationTimer !== null) {
            window.clearTimeout(entry.negotiationTimer);
          }
          entry.negotiationTimer = window.setTimeout(() => {
            entry.negotiationTimer = null;
            if (!pc.remoteDescription && pc.signalingState === 'stable') {
              void sendOfferNow();
            }
          }, 140);
          return;
        }

        void sendOfferNow();
      };

      pc.oniceconnectionstatechange = () => {
        if (peersMapRef.current.get(remotePeerId) !== entry) return;
        const state = pc.iceConnectionState;
        setPeerConnStates((prev) => ({ ...prev, [remotePeerId]: state }));

        if (state === 'connected' || state === 'completed') {
          if (entry.iceRestartTimer !== null) {
            window.clearTimeout(entry.iceRestartTimer);
            entry.iceRestartTimer = null;
          }
          const participantCount =
            activeRoomsRef.current[groupId]?.participants.length ?? peersMapRef.current.size + 1;
          applyProfileToPeerEntry(
            entry,
            computeMeshVideoProfile(participantCount, isScreenSharingRef.current)
          );
        } else if (state === 'failed' || state === 'disconnected') {
          if (!entry.polite && entry.iceRestartTimer === null) {
            entry.iceRestartTimer = window.setTimeout(async () => {
              entry.iceRestartTimer = null;
              if (peersMapRef.current.get(remotePeerId) !== entry) return;
              if (
                pc.iceConnectionState !== 'failed' &&
                pc.iceConnectionState !== 'disconnected'
              ) {
                return;
              }
              try {
                entry.makingOffer = true;
                const offer = await pc.createOffer({ iceRestart: true });
                await pc.setLocalDescription(offer);
                if (
                  pc.localDescription &&
                  socketRef.current &&
                  joinedGroupIdRef.current === groupId
                ) {
                  socketRef.current.emit('gcall:offer', {
                    groupId,
                    targetPeerId: remotePeerId,
                    sdp: pc.localDescription.toJSON(),
                  });
                }
              } catch {
                // Ignore failed ICE restart
              } finally {
                entry.makingOffer = false;
              }
            }, state === 'failed' ? 600 : 3200);
          }
        }
      };

      return entry;
    },
    [applyProfileToPeerEntry, getOutgoingTracks]
  );

  // Reconcile mesh PeerConnections whenever room participant list changes while joined
  useEffect(() => {
    if (!joinedGroupId || !activeRoom) return;

    const remoteIds = new Set(
      activeRoom.participants
        .map((p) => p.peerId)
        .filter((pid) => pid !== selfIdRef.current)
    );

    for (const existingPeerId of Array.from(peersMapRef.current.keys())) {
      if (!remoteIds.has(existingPeerId)) {
        closePeerEntry(existingPeerId);
      }
    }

    for (const remotePeerId of remoteIds) {
      ensurePeerConnection(joinedGroupId, remotePeerId);
    }

    setRemoteScreenFrames((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const pid of Object.keys(next)) {
        const p = activeRoom.participants.find((item) => item.peerId === pid);
        if (!p || !p.screenSharing) {
          delete next[pid];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [joinedGroupId, activeRoom, closePeerEntry, ensurePeerConnection]);

  // Lightweight Real-Time Active-Speaker Detection using a single shared AudioContext
  useEffect(() => {
    if (!joinedGroupId) {
      setActiveSpeakerId(null);
      return;
    }

    const ensureAnalyser = (key: string, stream: MediaStream | null | undefined) => {
      if (!stream || stream.getAudioTracks().length === 0) {
        removeAudioAnalyser(key);
        return;
      }
      const existing = audioAnalysersRef.current.get(key);
      if (existing && existing.streamId === stream.id) return;
      removeAudioAnalyser(key);

      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        if (!audioCtxRef.current) {
          audioCtxRef.current = new AudioCtx();
        }
        const ctx = audioCtxRef.current;
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.5;
        source.connect(analyser);
        const buffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
        audioAnalysersRef.current.set(key, {
          streamId: stream.id,
          source,
          analyser,
          buffer,
        });
      } catch {
        // Ignore audio analyser failures on restricted devices
      }
    };

    ensureAnalyser(selfIdRef.current, localStream);
    for (const [peerId, stream] of Object.entries(remoteStreams)) {
      ensureAnalyser(peerId, stream);
    }

    const timer = window.setInterval(() => {
      const room = activeRoomsRef.current[joinedGroupId];
      if (!room) return;

      let loudestPeerId: string | null = null;
      let loudestRms = 0.025;

      for (const [key, entry] of audioAnalysersRef.current.entries()) {
        if (key === selfIdRef.current && isMutedRef.current) continue;
        const participant = room.participants.find((p) => p.peerId === key);
        if (participant?.muted) continue;

        try {
          entry.analyser.getFloatTimeDomainData(entry.buffer);
          let sum = 0;
          for (let i = 0; i < entry.buffer.length; i++) {
            const v = entry.buffer[i];
            sum += v * v;
          }
          const rms = Math.sqrt(sum / entry.buffer.length);
          if (rms > loudestRms) {
            loudestRms = rms;
            loudestPeerId = key;
          }
        } catch {
          // Ignore
        }
      }

      const now = Date.now();
      if (loudestPeerId) {
        lastSpeakerRef.current = { id: loudestPeerId, at: now };
        setActiveSpeakerId((prev) => (prev === loudestPeerId ? prev : loudestPeerId));
      } else if (now - lastSpeakerRef.current.at > 800) {
        lastSpeakerRef.current = { id: null, at: now };
        setActiveSpeakerId((prev) => (prev === null ? prev : null));
      }
    }, 200);

    return () => {
      window.clearInterval(timer);
    };
  }, [joinedGroupId, localStream, remoteStreams, remoteStreamVersions, removeAudioAnalyser]);

  // Socket event listeners for room sync, notifications, and Perfect Negotiation signaling
  useEffect(() => {
    if (!socket) return;

    const onRoomsSync = (payload: { rooms?: GroupCallRoomSnapshot[] }) => {
      const rooms = Array.isArray(payload?.rooms) ? payload.rooms : [];
      const map: Record<string, GroupCallRoomSnapshot> = {};
      for (const r of rooms) {
        if (r && r.groupId && Array.isArray(r.participants) && r.participants.length > 0) {
          map[r.groupId] = r;
        }
      }
      setActiveRoomsByGroup(map);

      // Seamless auto-recovery if socket reconnected mid-call
      const currentJoinedId = joinedGroupIdRef.current;
      if (currentJoinedId) {
        const room = map[currentJoinedId];
        const stillListed = room?.participants.some((p) => p.peerId === selfIdRef.current);
        if (!stillListed && socketRef.current?.connected) {
          socketRef.current.emit('gcall:join', {
            groupId: currentJoinedId,
            groupName: joinedGroupNameRef.current,
            muted: isMutedRef.current,
            videoEnabled: isCameraOnRef.current,
          });
        }
        return;
      }

      const candidate = rooms.find(
        (r) =>
          r.participants.length > 0 &&
          !r.participants.some((p) => p.peerId === selfIdRef.current) &&
          !dismissedCallIdsRef.current.has(r.callId)
      );
      if (candidate) {
        setIncomingInvite(candidate);
      }
    };

    const onRoomUpdated = (payload: {
      room?: GroupCallRoomSnapshot;
      isNew?: boolean;
      joinedPeerId?: string;
    }) => {
      const room = payload?.room;
      if (!room || !room.groupId) return;

      setActiveRoomsByGroup((prev) => ({
        ...prev,
        [room.groupId]: room,
      }));

      const amInThisRoom =
        joinedGroupIdRef.current === room.groupId ||
        room.participants.some((p) => p.peerId === selfIdRef.current);

      if (amInThisRoom) {
        setIncomingInvite((prev) => (prev?.groupId === room.groupId ? null : prev));
        if (
          payload.joinedPeerId &&
          payload.joinedPeerId !== selfIdRef.current &&
          joinedGroupIdRef.current === room.groupId
        ) {
          soundEngine.playGroupCallJoin();
        }
        return;
      }

      if (payload.isNew && room.startedBy !== selfIdRef.current) {
        dismissedCallIdsRef.current.delete(room.callId);
        setIncomingInvite(room);
        soundEngine.playGroupCallInvite();
      } else {
        setIncomingInvite((prev) => {
          if (prev && prev.groupId === room.groupId) return room;
          return prev;
        });
      }
    };

    const onCallEnded = (payload: { groupId?: string; callId?: string }) => {
      const gid = payload?.groupId;
      if (!gid) return;
      setActiveRoomsByGroup((prev) => {
        if (!(gid in prev)) return prev;
        const next = { ...prev };
        delete next[gid];
        return next;
      });
      setIncomingInvite((prev) => (prev?.groupId === gid ? null : prev));
      if (joinedGroupIdRef.current === gid) {
        cleanupAllPeersAndMedia();
        joinedGroupIdRef.current = null;
        setJoinedGroupId(null);
      }
    };

    const onPeerLeft = (payload: { groupId?: string; peerId?: string }) => {
      if (!payload?.groupId || !payload?.peerId) return;
      if (joinedGroupIdRef.current !== payload.groupId) return;
      closePeerEntry(payload.peerId);
    };

    const onOffer = async (payload: {
      groupId?: string;
      fromPeerId?: string;
      sdp?: RTCSessionDescriptionInit;
    }) => {
      if (!payload?.groupId || !payload?.fromPeerId || !payload?.sdp) return;
      if (joinedGroupIdRef.current !== payload.groupId) return;
      if (payload.fromPeerId === selfIdRef.current) return;

      const entry = ensurePeerConnection(payload.groupId, payload.fromPeerId);
      const pc = entry.pc;

      // Cancel any pending staggered offer since the remote peer already offered
      if (entry.negotiationTimer !== null) {
        window.clearTimeout(entry.negotiationTimer);
        entry.negotiationTimer = null;
      }

      try {
        const readyForOffer =
          !entry.makingOffer &&
          (pc.signalingState === 'stable' || entry.isSettingRemoteAnswerPending);
        const offerCollision = !readyForOffer;

        entry.ignoreOffer = !entry.polite && offerCollision;
        if (entry.ignoreOffer) {
          return;
        }

        // Explicit rollback fallback for older Android WebViews when polite peer has a local offer
        if (offerCollision && pc.signalingState === 'have-local-offer') {
          try {
            await pc.setLocalDescription({ type: 'rollback' });
          } catch {
            // Modern WebRTC handles implicit rollback inside setRemoteDescription
          }
        }

        await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));

        while (entry.pendingIce.length > 0) {
          const cand = entry.pendingIce.shift();
          if (cand) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
        }

        await pc.setLocalDescription();
        if (
          pc.localDescription &&
          socketRef.current &&
          joinedGroupIdRef.current === payload.groupId
        ) {
          socketRef.current.emit('gcall:answer', {
            groupId: payload.groupId,
            targetPeerId: payload.fromPeerId,
            sdp: pc.localDescription.toJSON(),
          });
        }
      } catch {
        // Ignore transient signaling race
      }
    };

    const onAnswer = async (payload: {
      groupId?: string;
      fromPeerId?: string;
      sdp?: RTCSessionDescriptionInit;
    }) => {
      if (!payload?.groupId || !payload?.fromPeerId || !payload?.sdp) return;
      if (joinedGroupIdRef.current !== payload.groupId) return;

      const entry = peersMapRef.current.get(payload.fromPeerId);
      if (!entry) return;

      try {
        entry.isSettingRemoteAnswerPending = true;
        if (entry.pc.signalingState === 'have-local-offer') {
          await entry.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          while (entry.pendingIce.length > 0) {
            const cand = entry.pendingIce.shift();
            if (cand) {
              await entry.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
            }
          }
        }
      } catch {
        // Ignore stale answer
      } finally {
        entry.isSettingRemoteAnswerPending = false;
      }
    };

    const onIce = async (payload: {
      groupId?: string;
      fromPeerId?: string;
      candidate?: RTCIceCandidateInit;
    }) => {
      if (!payload?.groupId || !payload?.fromPeerId || !payload?.candidate) return;
      if (joinedGroupIdRef.current !== payload.groupId) return;

      const entry = ensurePeerConnection(payload.groupId, payload.fromPeerId);
      try {
        if (entry.pc.remoteDescription) {
          await entry.pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
        } else {
          entry.pendingIce.push(payload.candidate);
        }
      } catch {
        // Ignore out-of-order candidate
      }
    };

    const onScreenFrame = (payload: {
      groupId?: string;
      fromPeerId?: string;
      dataUrl?: string;
    }) => {
      if (!payload?.groupId || !payload?.fromPeerId || !payload?.dataUrl) return;
      if (joinedGroupIdRef.current !== payload.groupId) return;
      setRemoteScreenFrames((prev) => ({
        ...prev,
        [payload.fromPeerId!]: payload.dataUrl!,
      }));
    };

    socket.on('gcall:rooms_sync', onRoomsSync);
    socket.on('gcall:room_updated', onRoomUpdated);
    socket.on('gcall:ended', onCallEnded);
    socket.on('gcall:peer_left', onPeerLeft);
    socket.on('gcall:offer', onOffer);
    socket.on('gcall:answer', onAnswer);
    socket.on('gcall:ice', onIce);
    socket.on('gcall:screen_frame', onScreenFrame);

    return () => {
      socket.off('gcall:rooms_sync', onRoomsSync);
      socket.off('gcall:room_updated', onRoomUpdated);
      socket.off('gcall:ended', onCallEnded);
      socket.off('gcall:peer_left', onPeerLeft);
      socket.off('gcall:offer', onOffer);
      socket.off('gcall:answer', onAnswer);
      socket.off('gcall:ice', onIce);
      socket.off('gcall:screen_frame', onScreenFrame);
    };
  }, [socket, cleanupAllPeersAndMedia, closePeerEntry, ensurePeerConnection]);

  // Sync active group calls whenever socket connects/reconnects
  useEffect(() => {
    if (!socket || !isSocketConnected) return;
    socket.emit('gcall:sync_request');
  }, [socket, isSocketConnected]);

  // Acquire optimized local camera + microphone with graceful audio-only / view-only fallbacks
  const acquireGroupCallMedia = useCallback(
    async (
      wantVideo: boolean,
      facing: 'front' | 'rear',
      expectedParticipants: number
    ): Promise<{
      stream: MediaStream | null;
      hasVideo: boolean;
      hasAudio: boolean;
      notice?: string;
    }> => {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        return {
          stream: null,
          hasVideo: false,
          hasAudio: false,
          notice: window.isSecureContext
            ? 'Camera & mic unavailable — joined in listen-only mode.'
            : 'Open via HTTPS for camera & mic access.',
        };
      }

      const prof = computeMeshVideoProfile(expectedParticipants, false);
      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      };

      if (wantVideo) {
        try {
          const stream = await acquireCameraStream(facing === 'front' ? 'user' : 'environment', {
            audio: audioConstraints,
            videoConstraints: {
              width: { ideal: prof.captureWidth },
              height: { ideal: prof.captureHeight },
              frameRate: { ideal: prof.maxFramerate, max: 30 },
            },
          });
          lastAppliedCaptureTierRef.current = prof.tierLabel;
          return {
            stream,
            hasVideo: stream.getVideoTracks().length > 0,
            hasAudio: stream.getAudioTracks().length > 0,
          };
        } catch {
          try {
            const audioOnly = await navigator.mediaDevices.getUserMedia({
              audio: audioConstraints,
              video: false,
            });
            return {
              stream: audioOnly,
              hasVideo: false,
              hasAudio: true,
              notice: 'Camera unavailable — joined with audio only.',
            };
          } catch {
            return {
              stream: null,
              hasVideo: false,
              hasAudio: false,
              notice: 'Joined in view-only mode (no camera/mic permission).',
            };
          }
        }
      }

      try {
        const audioOnly = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraints,
          video: false,
        });
        return { stream: audioOnly, hasVideo: false, hasAudio: true };
      } catch {
        return {
          stream: null,
          hasVideo: false,
          hasAudio: false,
          notice: 'Microphone unavailable — joined in listen-only mode.',
        };
      }
    },
    []
  );

  const joinGroupCall = useCallback(
    async (
      groupId: string,
      groupName: string,
      options?: { startWithVideo?: boolean; startMuted?: boolean }
    ) => {
      if (isJoining) return;

      if (joinedGroupIdRef.current === groupId) {
        setIsMinimized(false);
        return;
      }

      if (isOneToOneCallActive) {
        showTransientError('End your current call before joining a group call.');
        return;
      }

      const sock = socketRef.current;
      if (!sock || !sock.connected) {
        showTransientError('Connect to the local network first.');
        return;
      }

      const existingRoom = activeRoomsRef.current[groupId];
      if (
        existingRoom &&
        existingRoom.participants.length >= MAX_GROUP_CALL_PARTICIPANTS &&
        !existingRoom.participants.some((p) => p.peerId === selfIdRef.current)
      ) {
        showTransientError(`Call is full (max ${MAX_GROUP_CALL_PARTICIPANTS} people).`);
        return;
      }

      if (joinedGroupIdRef.current) {
        sock.emit('gcall:leave', { groupId: joinedGroupIdRef.current });
        cleanupAllPeersAndMedia();
        joinedGroupIdRef.current = null;
        setJoinedGroupId(null);
      }

      onBeforeJoin?.();
      showTransientError(null);
      setIsJoining(true);
      setIncomingInvite(null);

      try {
        const wantVideo = options?.startWithVideo !== false;
        const startMuted = Boolean(options?.startMuted);
        const expectedCount = (existingRoom?.participants.length ?? 0) + 1;

        const acquired = await acquireGroupCallMedia(wantVideo, 'front', expectedCount);
        if (acquired.notice) {
          showTransientError(acquired.notice);
        }

        if (acquired.stream) {
          acquired.stream.getAudioTracks().forEach((t) => {
            t.enabled = !startMuted;
          });
          acquired.stream.getVideoTracks().forEach((t) => {
            t.enabled = acquired.hasVideo && wantVideo;
          });
        }

        localStreamRef.current = acquired.stream;
        setLocalStream(acquired.stream);
        const effectiveMuted = startMuted || !acquired.hasAudio;
        const effectiveVideo = acquired.hasVideo && wantVideo;
        setIsMuted(effectiveMuted);
        isMutedRef.current = effectiveMuted;
        setIsCameraOn(effectiveVideo);
        isCameraOnRef.current = effectiveVideo;
        setCameraFacing('front');
        cameraFacingRef.current = 'front';
        setIsScreenSharing(false);
        isScreenSharingRef.current = false;
        setIsMinimized(false);

        const joinResult = await new Promise<{
          ok?: boolean;
          error?: string;
          room?: GroupCallRoomSnapshot;
        }>((resolve) => {
          let settled = false;
          const timeoutId = window.setTimeout(() => {
            if (settled) return;
            settled = true;
            resolve({ ok: false, error: 'Connection timed out. Please try again.' });
          }, 8000);
          sock.emit(
            'gcall:join',
            {
              groupId,
              groupName,
              muted: effectiveMuted,
              videoEnabled: effectiveVideo,
              handRaised: false,
            },
            (res) => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timeoutId);
              resolve(
                (res as { ok?: boolean; error?: string; room?: GroupCallRoomSnapshot }) ?? {
                  ok: true,
                }
              );
            }
          );
        });

        if (joinResult.ok === false) {
          cleanupAllPeersAndMedia();
          showTransientError(joinResult.error || 'Could not join group call.');
          return;
        }

        if (joinResult.room) {
          setActiveRoomsByGroup((prev) => ({
            ...prev,
            [groupId]: joinResult.room!,
          }));
        }

        joinedGroupNameRef.current = groupName;
        joinedGroupIdRef.current = groupId;
        setJoinedGroupId(groupId);
        soundEngine.playGroupCallJoin();
      } catch (err) {
        cleanupAllPeersAndMedia();
        showTransientError(err instanceof Error ? err.message : 'Could not join group call.');
      } finally {
        setIsJoining(false);
      }
    },
    [
      acquireGroupCallMedia,
      cleanupAllPeersAndMedia,
      isJoining,
      isOneToOneCallActive,
      onBeforeJoin,
      showTransientError,
    ]
  );

  const leaveGroupCall = useCallback(() => {
    const gid = joinedGroupIdRef.current;
    if (!gid) return;
    socketRef.current?.emit('gcall:leave', { groupId: gid });
    cleanupAllPeersAndMedia();
    joinedGroupIdRef.current = null;
    setJoinedGroupId(null);
    showTransientError(null);
    soundEngine.playGroupCallLeave();
  }, [cleanupAllPeersAndMedia, showTransientError]);

  const toggleMute = useCallback(() => {
    const gid = joinedGroupIdRef.current;
    if (!gid) return;

    const audioTracks = localStreamRef.current?.getAudioTracks() ?? [];
    if (audioTracks.length === 0) {
      showTransientError('No microphone available on this device.');
      return;
    }

    const nextMuted = !isMutedRef.current;
    audioTracks.forEach((t) => {
      t.enabled = !nextMuted;
    });
    isMutedRef.current = nextMuted;
    setIsMuted(nextMuted);
    emitMediaState(gid, { muted: nextMuted });
  }, [emitMediaState, showTransientError]);

  const toggleCamera = useCallback(async () => {
    const gid = joinedGroupIdRef.current;
    if (!gid) return;
    if (isScreenSharingRef.current) {
      showTransientError('Stop screen sharing first to toggle camera.');
      return;
    }

    const existingVideoTrack = localStreamRef.current
      ?.getVideoTracks()
      .find((t) => t.readyState === 'live');

    if (existingVideoTrack) {
      const nextOn = !isCameraOnRef.current;
      existingVideoTrack.enabled = nextOn;
      isCameraOnRef.current = nextOn;
      setIsCameraOn(nextOn);
      emitMediaState(gid, { videoEnabled: nextOn });
      return;
    }

    try {
      const count = activeRoomsRef.current[gid]?.participants.length ?? 1;
      const prof = computeMeshVideoProfile(count, false);
      const camStream = await acquireCameraStream(
        cameraFacingRef.current === 'front' ? 'user' : 'environment',
        {
          audio: false,
          videoConstraints: {
            width: { ideal: prof.captureWidth },
            height: { ideal: prof.captureHeight },
            frameRate: { ideal: prof.maxFramerate, max: 30 },
          },
        }
      );
      const newTrack = camStream.getVideoTracks()[0];
      if (!newTrack) return;

      const baseStream = localStreamRef.current ?? new MediaStream();
      baseStream.addTrack(newTrack);
      localStreamRef.current = baseStream;
      setLocalStream(new MediaStream(baseStream.getTracks()));

      for (const entry of peersMapRef.current.values()) {
        entry.appliedProfileKey = null;
        const videoSender = entry.pc.getSenders().find((s) => s.track?.kind === 'video');
        if (videoSender) {
          await videoSender.replaceTrack(newTrack).catch(() => {});
        } else {
          const videoTransceiver = entry.pc
            .getTransceivers()
            .find((tr) => tr.receiver.track.kind === 'video');
          if (videoTransceiver) {
            videoTransceiver.direction = 'sendrecv';
            await videoTransceiver.sender.replaceTrack(newTrack).catch(() => {});
          } else {
            entry.pc.addTrack(newTrack, baseStream);
          }
        }
      }

      isCameraOnRef.current = true;
      setIsCameraOn(true);
      emitMediaState(gid, { videoEnabled: true });
      applyProfileToAllSenders(prof);
    } catch {
      showTransientError('Camera permission is required.');
    }
  }, [applyProfileToAllSenders, emitMediaState, showTransientError]);

  const switchCamera = useCallback(async () => {
    const gid = joinedGroupIdRef.current;
    if (!gid || switchingCameraRef.current || isScreenSharingRef.current) return;
    if (!isCameraOnRef.current) return;

    switchingCameraRef.current = true;
    const nextFacing: 'front' | 'rear' = cameraFacingRef.current === 'front' ? 'rear' : 'front';
    const currentStream = localStreamRef.current;
    const oldTrack = currentStream?.getVideoTracks()[0] ?? null;
    const prevDeviceId = getActiveVideoDeviceId(currentStream);

    try {
      if (oldTrack) {
        oldTrack.stop();
        currentStream?.removeTrack(oldTrack);
      }

      const count = activeRoomsRef.current[gid]?.participants.length ?? 1;
      const prof = computeMeshVideoProfile(count, false);
      const camStream = await acquireCameraStream(
        nextFacing === 'front' ? 'user' : 'environment',
        {
          audio: false,
          excludeDeviceId: prevDeviceId,
          videoConstraints: {
            width: { ideal: prof.captureWidth },
            height: { ideal: prof.captureHeight },
            frameRate: { ideal: prof.maxFramerate, max: 30 },
          },
        }
      );
      const newTrack = camStream.getVideoTracks()[0];
      if (!newTrack) return;

      const updatedStream = currentStream ?? new MediaStream();
      updatedStream.addTrack(newTrack);
      localStreamRef.current = updatedStream;
      setLocalStream(new MediaStream(updatedStream.getTracks()));

      for (const entry of peersMapRef.current.values()) {
        entry.appliedProfileKey = null;
        const videoSender = entry.pc.getSenders().find((s) => s.track?.kind === 'video');
        if (videoSender) {
          await videoSender.replaceTrack(newTrack).catch(() => {});
        } else {
          entry.pc.addTrack(newTrack, updatedStream);
        }
      }

      cameraFacingRef.current = nextFacing;
      setCameraFacing(nextFacing);
      applyProfileToAllSenders(prof);
    } catch {
      // Restore previous camera gracefully on single-camera devices
      try {
        const count = activeRoomsRef.current[gid]?.participants.length ?? 1;
        const prof = computeMeshVideoProfile(count, false);
        const restored = await acquireCameraStream(
          cameraFacingRef.current === 'front' ? 'user' : 'environment',
          {
            audio: false,
            videoConstraints: {
              width: { ideal: prof.captureWidth },
              height: { ideal: prof.captureHeight },
              frameRate: { ideal: prof.maxFramerate, max: 30 },
            },
          }
        );
        const restoredTrack = restored.getVideoTracks()[0];
        if (restoredTrack) {
          const updatedStream = currentStream ?? new MediaStream();
          updatedStream.addTrack(restoredTrack);
          localStreamRef.current = updatedStream;
          setLocalStream(new MediaStream(updatedStream.getTracks()));
          for (const entry of peersMapRef.current.values()) {
            const videoSender = entry.pc.getSenders().find((s) => s.track?.kind === 'video');
            if (videoSender) {
              await videoSender.replaceTrack(restoredTrack).catch(() => {});
            }
          }
        }
      } catch {
        // Ignore restore failure
      }
      showTransientError('Only one camera is available on this device.');
    } finally {
      switchingCameraRef.current = false;
    }
  }, [applyProfileToAllSenders, showTransientError]);

  const stopScreenShare = useCallback(async () => {
    const gid = joinedGroupIdRef.current;
    if (!isScreenSharingRef.current) return;

    if (nativeScreenUnsubRef.current) {
      nativeScreenUnsubRef.current();
      nativeScreenUnsubRef.current = null;
    }
    if (isNativeAndroidApp()) {
      await stopNativeScreenShare().catch(() => {});
    }

    if (localScreenStreamRef.current) {
      localScreenStreamRef.current.getTracks().forEach((t) => t.stop());
      localScreenStreamRef.current = null;
    }

    setLocalScreenStream(null);
    setLocalScreenFrame(null);
    isScreenSharingRef.current = false;
    setIsScreenSharing(false);

    const camTrack = localStreamRef.current
      ?.getVideoTracks()
      .find((t) => t.readyState === 'live');
    if (camTrack) {
      camTrack.enabled = wasCameraOnBeforeShareRef.current;
      isCameraOnRef.current = wasCameraOnBeforeShareRef.current;
      setIsCameraOn(wasCameraOnBeforeShareRef.current);

      for (const entry of peersMapRef.current.values()) {
        entry.appliedProfileKey = null;
        const videoSender = entry.pc.getSenders().find((s) => s.track?.kind === 'video');
        if (videoSender) {
          await videoSender.replaceTrack(camTrack).catch(() => {});
        }
      }
    } else {
      for (const entry of peersMapRef.current.values()) {
        entry.appliedProfileKey = null;
        const videoSender = entry.pc.getSenders().find((s) => s.track?.kind === 'video');
        if (videoSender) {
          await videoSender.replaceTrack(null).catch(() => {});
        }
      }
      isCameraOnRef.current = false;
      setIsCameraOn(false);
    }

    if (gid) {
      emitMediaState(gid, {
        screenSharing: false,
        videoEnabled: isCameraOnRef.current,
      });
      const count = activeRoomsRef.current[gid]?.participants.length ?? 1;
      applyProfileToAllSenders(computeMeshVideoProfile(count, false));
    }
  }, [applyProfileToAllSenders, emitMediaState]);

  const toggleScreenShare = useCallback(async () => {
    const gid = joinedGroupIdRef.current;
    if (!gid || togglingScreenShareRef.current) return;
    togglingScreenShareRef.current = true;
    showTransientError(null);

    try {
      if (isScreenSharingRef.current) {
        await stopScreenShare();
        return;
      }

      wasCameraOnBeforeShareRef.current = isCameraOnRef.current;

      // Path A: Native Android MediaProjection
      if (isNativeAndroidApp()) {
        const unsub = await subscribeNativeScreenShare({
          onFrame: (frame) => {
            if (!isScreenSharingRef.current || joinedGroupIdRef.current !== gid) return;
            const dataUrl = frame.base64.startsWith('data:')
              ? frame.base64
              : `data:image/jpeg;base64,${frame.base64}`;
            setLocalScreenFrame(dataUrl);
            socketRef.current?.emit('gcall:screen_frame', {
              groupId: gid,
              dataUrl,
              width: frame.width,
              height: frame.height,
            });
          },
          onStopped: () => {
            void stopScreenShare();
          },
        });
        nativeScreenUnsubRef.current = unsub;

        const res = await startNativeScreenShare();
        if (!res.started) {
          unsub();
          nativeScreenUnsubRef.current = null;
          if (!res.cancelled) {
            showTransientError(res.error || 'Could not start screen sharing.');
          }
          return;
        }

        localStreamRef.current?.getVideoTracks().forEach((t) => {
          t.enabled = false;
        });
        isScreenSharingRef.current = true;
        setIsScreenSharing(true);
        emitMediaState(gid, { screenSharing: true, videoEnabled: true });
        return;
      }

      // Path B: WebRTC getDisplayMedia
      if (
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getDisplayMedia !== 'function'
      ) {
        showTransientError('Screen sharing is not supported in this browser.');
        return;
      }

      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: 1280, max: 1920 },
          height: { ideal: 720, max: 1080 },
          frameRate: { ideal: 15, max: 20 },
        },
        audio: false,
      });

      const screenTrack = displayStream.getVideoTracks()[0];
      if (!screenTrack) {
        displayStream.getTracks().forEach((t) => t.stop());
        return;
      }

      if ('contentHint' in screenTrack) {
        try {
          screenTrack.contentHint = 'detail';
        } catch {
          // Ignore
        }
      }

      screenTrack.onended = () => {
        void stopScreenShare();
      };

      localScreenStreamRef.current = displayStream;
      setLocalScreenStream(displayStream);
      isScreenSharingRef.current = true;
      setIsScreenSharing(true);

      for (const entry of peersMapRef.current.values()) {
        entry.appliedProfileKey = null;
        const videoSender = entry.pc.getSenders().find((s) => s.track?.kind === 'video');
        if (videoSender) {
          await videoSender.replaceTrack(screenTrack).catch(() => {});
        } else {
          const videoTransceiver = entry.pc
            .getTransceivers()
            .find((tr) => tr.receiver.track.kind === 'video');
          if (videoTransceiver) {
            videoTransceiver.direction = 'sendrecv';
            await videoTransceiver.sender.replaceTrack(screenTrack).catch(() => {});
          } else {
            entry.pc.addTrack(screenTrack, displayStream);
          }
        }
      }

      emitMediaState(gid, { screenSharing: true, videoEnabled: true });
      const count = activeRoomsRef.current[gid]?.participants.length ?? 1;
      applyProfileToAllSenders(computeMeshVideoProfile(count, true));
    } catch (err) {
      const name = (err as { name?: string })?.name || '';
      if (name !== 'NotAllowedError' && name !== 'AbortError') {
        showTransientError('Could not start screen sharing.');
      }
    } finally {
      togglingScreenShareRef.current = false;
    }
  }, [applyProfileToAllSenders, emitMediaState, showTransientError, stopScreenShare]);

  const dismissIncomingInvite = useCallback(() => {
    setIncomingInvite((prev) => {
      if (prev) dismissedCallIdsRef.current.add(prev.callId);
      return null;
    });
  }, []);

  const clearCallError = useCallback(() => showTransientError(null), [showTransientError]);

  // Clean unmount teardown
  useEffect(() => {
    return () => {
      if (errorDismissTimerRef.current !== null) {
        window.clearTimeout(errorDismissTimerRef.current);
      }
      if (joinedGroupIdRef.current && socketRef.current) {
        socketRef.current.emit('gcall:leave', { groupId: joinedGroupIdRef.current });
      }
      cleanupAllPeersAndMedia();
    };
  }, [cleanupAllPeersAndMedia]);

  return {
    activeRoomsByGroup,
    activeRoom,
    joinedGroupId,
    isJoining,
    isMinimized,
    setIsMinimized,
    incomingInvite,
    dismissIncomingInvite,
    callError,
    clearCallError,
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
    currentVideoProfile,
    joinGroupCall,
    leaveGroupCall,
    toggleMute,
    toggleCamera,
    switchCamera,
    toggleScreenShare,
  };
}
