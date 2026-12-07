import { useCallback, useEffect, useRef, useState } from 'react';
import { latencyToBars, type SignalBars } from '../../components/LiveSignalIndicator';
import type { RealtimeClient } from '../../services/realtimeClient';
import type { CCTVCameraFacing, CCTVCameraFeed, CCTVQualityMode, Peer } from '../../types';
import {
  acquireCameraStream as acquireSharedCameraStream,
  getActiveVideoDeviceId,
} from '../../utils/cameraSwitch';

export interface PendingCCTVRequest {
  hostPeerId: string;
  hostName: string;
  quality: CCTVQualityMode;
}

interface UseCCTVOptions {
  socketRef: React.RefObject<RealtimeClient | null>;
  peersRef: React.RefObject<Peer[]>;
  selfDeviceId: string;
  isHost: boolean;
  hostDeviceId: string | null;
}

const GRID_VIDEO_CONSTRAINTS: MediaTrackConstraints = {
  width: { ideal: 640, max: 640 },
  height: { ideal: 360, max: 360 },
  frameRate: { ideal: 15, max: 15 },
};

const FOCUS_VIDEO_CONSTRAINTS: MediaTrackConstraints = {
  width: { ideal: 1280, max: 1280 },
  height: { ideal: 720, max: 720 },
  frameRate: { ideal: 30, max: 30 },
};

async function applySenderBitrate(
  pc: RTCPeerConnection | null,
  maxBitrate: number,
  maxFramerate: number
): Promise<void> {
  if (!pc) return;
  const sender = pc.getSenders().find((s) => s.track && s.track.kind === 'video');
  if (!sender || typeof sender.getParameters !== 'function') return;
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.encodings[0].maxBitrate = maxBitrate;
    params.encodings[0].maxFramerate = maxFramerate;
    await sender.setParameters(params);
  } catch {
    // Some WebViews restrict dynamic sender parameters; track constraints still apply
  }
}

function detectTorchSupport(videoTrack: MediaStreamTrack | undefined): boolean {
  if (!videoTrack || typeof videoTrack.getCapabilities !== 'function') return false;
  try {
    const caps = videoTrack.getCapabilities() as MediaTrackCapabilities & { torch?: boolean };
    return Boolean(caps && caps.torch);
  } catch {
    return false;
  }
}

async function acquireCameraStream(
  facingMode: CCTVCameraFacing = 'environment',
  quality: CCTVQualityMode = 'grid',
  includeAudio = true,
  excludeDeviceId?: string
): Promise<MediaStream> {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    throw new Error(
      window.isSecureContext
        ? 'Camera API is unavailable on this device.'
        : 'Camera requires Local HTTPS (https://...:8443).'
    );
  }

  const baseVideo = quality === 'focus' ? FOCUS_VIDEO_CONSTRAINTS : GRID_VIDEO_CONSTRAINTS;
  const audioConstraint = includeAudio
    ? {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      }
    : false;

  try {
    return await acquireSharedCameraStream(facingMode, {
      audio: audioConstraint,
      videoConstraints: baseVideo,
      excludeDeviceId,
    });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      throw new Error('Camera permission denied on device.');
    }
    if (includeAudio) {
      // Fallback: video only if mic hardware is busy or unavailable
      return await acquireSharedCameraStream(facingMode, {
        audio: false,
        videoConstraints: baseVideo,
        excludeDeviceId,
      });
    }
    throw err;
  }
}

/**
 * Modular Host-Only Multi-Camera CCTV Monitoring & Stealth Client Streaming Hook.
 * Completely isolated from 1-to-1 WebRTC calls (`useWebRTC`) with dedicated
 * `RTCPeerConnection` instances, adaptive resolution/bitrate control, and strict teardown.
 */
export function useCCTV({
  socketRef,
  peersRef,
  selfDeviceId,
  isHost,
  hostDeviceId,
}: UseCCTVOptions) {
  // Host state
  const [feeds, setFeeds] = useState<CCTVCameraFeed[]>([]);
  const [focusedPeerId, setFocusedPeerId] = useState<string | null>(null);
  const [isAudioUnmuted, setIsAudioUnmuted] = useState(false);
  const [hostError, setHostError] = useState<string | null>(null);

  // Client (Camera) state
  const [isClientStreaming, setIsClientStreaming] = useState(false);
  const [clientHostName, setClientHostName] = useState('Host');
  const [clientQuality, setClientQuality] = useState<CCTVQualityMode>('grid');
  const [clientCameraFacing, setClientCameraFacing] = useState<CCTVCameraFacing>('environment');
  const [clientError, setClientError] = useState<string | null>(null);
  const [pendingCctvRequest, setPendingCctvRequest] = useState<PendingCCTVRequest | null>(null);

  // Refs for clean async & teardown access
  const isHostRef = useRef(isHost);
  const hostDeviceIdRef = useRef(hostDeviceId);
  const feedsRef = useRef<CCTVCameraFeed[]>(feeds);
  const focusedPeerIdRef = useRef<string | null>(focusedPeerId);
  const pendingCctvRequestRef = useRef<PendingCCTVRequest | null>(pendingCctvRequest);

  const hostPcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const hostPendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());

  const clientPcRef = useRef<RTCPeerConnection | null>(null);
  const clientStreamRef = useRef<MediaStream | null>(null);
  const clientPendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const clientTargetHostIdRef = useRef<string | null>(null);
  const clientSessionTokenRef = useRef(0);
  const clientQualityRef = useRef<CCTVQualityMode>('grid');
  const clientFacingRef = useRef<CCTVCameraFacing>('environment');
  const clientTorchOnRef = useRef<boolean>(false);
  const clientTorchSupportedRef = useRef<boolean>(false);
  const clientSwitchingRef = useRef<boolean>(false);

  useEffect(() => {
    pendingCctvRequestRef.current = pendingCctvRequest;
  }, [pendingCctvRequest]);

  useEffect(() => {
    isHostRef.current = isHost;
  }, [isHost]);

  useEffect(() => {
    hostDeviceIdRef.current = hostDeviceId;
  }, [hostDeviceId]);

  useEffect(() => {
    feedsRef.current = feeds;
  }, [feeds]);

  useEffect(() => {
    focusedPeerIdRef.current = focusedPeerId;
  }, [focusedPeerId]);

  // Helper: close a single Host-side RTCPeerConnection cleanly
  const closeHostPc = useCallback((peerId: string) => {
    const pc = hostPcsRef.current.get(peerId);
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.oniceconnectionstatechange = null;
      pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // Ignore close errors
      }
      hostPcsRef.current.delete(peerId);
    }
    hostPendingIceRef.current.delete(peerId);
  }, []);

  // Helper: teardown ALL Host-side CCTV connections
  const teardownAllHostConnections = useCallback(() => {
    for (const peerId of Array.from(hostPcsRef.current.keys())) {
      closeHostPc(peerId);
    }
    hostPendingIceRef.current.clear();
    setFeeds([]);
    setFocusedPeerId(null);
    setIsAudioUnmuted(false);
  }, [closeHostPc]);

  // Helper: teardown Client-side camera stream + RTCPeerConnection completely
  const teardownClientStream = useCallback(() => {
    clientSessionTokenRef.current += 1;
    if (clientPcRef.current) {
      clientPcRef.current.onicecandidate = null;
      clientPcRef.current.oniceconnectionstatechange = null;
      try {
        clientPcRef.current.close();
      } catch {
        // Ignore
      }
      clientPcRef.current = null;
    }
    if (clientStreamRef.current) {
      clientStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      });
      clientStreamRef.current = null;
    }
    clientPendingIceRef.current = [];
    clientTargetHostIdRef.current = null;
    clientFacingRef.current = 'environment';
    clientTorchOnRef.current = false;
    clientTorchSupportedRef.current = false;
    clientSwitchingRef.current = false;
    clientQualityRef.current = 'grid';
    setIsClientStreaming(false);
    setClientQuality('grid');
    setClientCameraFacing('environment');
    setClientError(null);
  }, []);

  // Helper: notify Host about real camera facing & LED torch state
  const emitClientCameraState = useCallback(() => {
    socketRef.current?.emit('cctv:camera_state', {
      cameraFacing: clientFacingRef.current,
      torchOn: clientTorchOnRef.current,
      torchSupported: clientTorchSupportedRef.current,
    });
  }, [socketRef]);

  // Helper: Client toggles device LED Flashlight (Torch) via ImageCapture track constraints
  const handleClientToggleTorch = useCallback(async () => {
    const stream = clientStreamRef.current;
    const videoTrack = stream?.getVideoTracks()[0];
    if (!videoTrack) return;

    const supported = detectTorchSupport(videoTrack);
    clientTorchSupportedRef.current = supported;
    if (!supported) {
      clientTorchOnRef.current = false;
      emitClientCameraState();
      return;
    }

    const desiredTorch = !clientTorchOnRef.current;
    try {
      await videoTrack.applyConstraints({
        advanced: [{ torch: desiredTorch } as MediaTrackConstraintSet],
      });
      clientTorchOnRef.current = desiredTorch;
    } catch {
      // Some Android WebViews require non-advanced constraint or reject torch on front camera
      try {
        await videoTrack.applyConstraints({
          torch: desiredTorch,
        } as MediaTrackConstraints);
        clientTorchOnRef.current = desiredTorch;
      } catch {
        clientTorchOnRef.current = false;
        clientTorchSupportedRef.current = false;
      }
    }
    emitClientCameraState();
  }, [emitClientCameraState]);

  // Helper: Client flips Front <-> Rear camera seamlessly via RTCRtpSender.replaceTrack
  const handleClientSwitchCamera = useCallback(async () => {
    if (clientSwitchingRef.current || !clientPcRef.current || !clientStreamRef.current) return;
    const myToken = clientSessionTokenRef.current;
    clientSwitchingRef.current = true;

    const nextFacing: CCTVCameraFacing =
      clientFacingRef.current === 'environment' ? 'user' : 'environment';

    try {
      const currentStream = clientStreamRef.current;
      const oldVideoTrack = currentStream.getVideoTracks()[0];
      const oldDeviceId = getActiveVideoDeviceId(currentStream);

      // Release LED torch & old camera sensor first (Android hardware requires releasing old camera before opening the other)
      if (oldVideoTrack) {
        if (clientTorchOnRef.current) {
          try {
            await oldVideoTrack.applyConstraints({
              advanced: [{ torch: false } as MediaTrackConstraintSet],
            });
          } catch {
            // Ignore torch reset errors
          }
        }
        oldVideoTrack.stop();
      }

      const nextStream = await acquireCameraStream(
        nextFacing,
        clientQualityRef.current,
        false,
        oldDeviceId
      );
      if (clientSessionTokenRef.current !== myToken) {
        nextStream.getTracks().forEach((t) => t.stop());
        return;
      }

      const newVideoTrack = nextStream.getVideoTracks()[0];
      if (!newVideoTrack) {
        throw new Error('Could not open alternate camera.');
      }

      if (clientQualityRef.current === 'paused') {
        newVideoTrack.enabled = false;
      }

      const pc = clientPcRef.current;
      const videoSender = pc?.getSenders().find((s) => s.track?.kind === 'video' || !s.track);
      if (videoSender) {
        await videoSender.replaceTrack(newVideoTrack);
      }

      if (oldVideoTrack) {
        currentStream.removeTrack(oldVideoTrack);
      }
      currentStream.addTrack(newVideoTrack);

      const settings = newVideoTrack.getSettings?.();
      const resolvedFacing: CCTVCameraFacing =
        settings?.facingMode === 'user' || settings?.facingMode === 'environment'
          ? settings.facingMode
          : nextFacing;

      clientFacingRef.current = resolvedFacing;
      setClientCameraFacing(resolvedFacing);
      clientTorchOnRef.current = false;
      clientTorchSupportedRef.current = detectTorchSupport(newVideoTrack);

      if (clientQualityRef.current === 'focus') {
        await applySenderBitrate(pc, 2_200_000, 30);
      } else if (clientQualityRef.current === 'paused') {
        await applySenderBitrate(pc, 60_000, 2);
      } else {
        await applySenderBitrate(pc, 350_000, 15);
      }

      emitClientCameraState();
    } catch {
      // Attempt to recover previous camera if switch failed on a single-camera device
      if (clientSessionTokenRef.current === myToken && clientPcRef.current && clientStreamRef.current) {
        try {
          const fallback = await acquireCameraStream(
            clientFacingRef.current,
            clientQualityRef.current,
            false
          );
          const fallbackTrack = fallback.getVideoTracks()[0];
          if (fallbackTrack) {
            const sender = clientPcRef.current
              .getSenders()
              .find((s) => s.track?.kind === 'video' || !s.track);
            if (sender) await sender.replaceTrack(fallbackTrack);
            clientStreamRef.current.getVideoTracks().forEach((t) => {
              t.stop();
              clientStreamRef.current?.removeTrack(t);
            });
            clientStreamRef.current.addTrack(fallbackTrack);
            clientTorchSupportedRef.current = detectTorchSupport(fallbackTrack);
          }
        } catch {
          // Keep state quiet
        }
      }
      clientTorchOnRef.current = false;
      emitClientCameraState();
    } finally {
      clientSwitchingRef.current = false;
    }
  }, [emitClientCameraState]);

  // Helper: Client applies adaptive video constraints & bitrate on live track
  const applyClientQuality = useCallback(async (quality: CCTVQualityMode) => {
    clientQualityRef.current = quality;
    setClientQuality(quality);
    const stream = clientStreamRef.current;
    const pc = clientPcRef.current;
    const videoTrack = stream?.getVideoTracks()[0];
    if (!videoTrack) return;

    if (quality === 'paused') {
      videoTrack.enabled = false;
      await applySenderBitrate(pc, 60_000, 2);
      return;
    }

    videoTrack.enabled = true;
    const targetConstraints =
      quality === 'focus' ? FOCUS_VIDEO_CONSTRAINTS : GRID_VIDEO_CONSTRAINTS;
    try {
      await videoTrack.applyConstraints(targetConstraints);
    } catch {
      // Fallback if camera sensor does not support exact constraint combo
      try {
        await videoTrack.applyConstraints(
          quality === 'focus'
            ? { width: { ideal: 1280 }, height: { ideal: 720 } }
            : { width: { ideal: 640 }, height: { ideal: 360 } }
        );
      } catch {
        // Keep current stream active
      }
    }

    if (quality === 'focus') {
      await applySenderBitrate(pc, 2_200_000, 30);
    } else {
      await applySenderBitrate(pc, 350_000, 15);
    }
  }, []);

  // Client starts camera stream when instructed by verified Host
  const startClientCameraStream = useCallback(
    async (hostPeerId: string, hostName: string, initialQuality: CCTVQualityMode) => {
      teardownClientStream();
      const myToken = clientSessionTokenRef.current;
      clientTargetHostIdRef.current = hostPeerId;
      setClientHostName(hostName || 'Host');
      setClientQuality(initialQuality);
      setClientError(null);
      setIsClientStreaming(true);

      try {
        const stream = await acquireCameraStream('environment', initialQuality, true);
        if (clientSessionTokenRef.current !== myToken) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        clientStreamRef.current = stream;
        const initialVideoTrack = stream.getVideoTracks()[0];
        const initialSettings = initialVideoTrack?.getSettings?.();
        const initialFacing: CCTVCameraFacing =
          initialSettings?.facingMode === 'user' ? 'user' : 'environment';
        clientFacingRef.current = initialFacing;
        setClientCameraFacing(initialFacing);
        clientTorchOnRef.current = false;
        clientTorchSupportedRef.current = detectTorchSupport(initialVideoTrack);

        const pc = new RTCPeerConnection({ iceServers: [] });
        clientPcRef.current = pc;

        stream.getTracks().forEach((track) => {
          pc.addTrack(track, stream);
        });

        pc.onicecandidate = (evt) => {
          if (evt.candidate && clientTargetHostIdRef.current) {
            socketRef.current?.emit('cctv:ice', {
              targetPeerId: clientTargetHostIdRef.current,
              candidate: evt.candidate.toJSON(),
            });
          }
        };

        pc.oniceconnectionstatechange = () => {
          if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
            if (clientPcRef.current === pc) {
              // Keep state consistent if connection dropped
            }
          }
        };

        // Apply requested quality immediately (low-bandwidth grid by default)
        await applyClientQuality(initialQuality);

        const offer = await pc.createOffer();
        if (clientSessionTokenRef.current !== myToken) {
          pc.close();
          return;
        }
        await pc.setLocalDescription(offer);

        socketRef.current?.emit('cctv:offer', {
          targetPeerId: hostPeerId,
          sdp: pc.localDescription?.toJSON() ?? offer,
        });
        emitClientCameraState();
      } catch (err) {
        if (clientSessionTokenRef.current !== myToken) return;
        const message =
          err instanceof Error ? err.message : 'Unable to start rear camera on this device.';
        setClientError(message);
        socketRef.current?.emit('cctv:client_error', { message });
      }
    },
    [applyClientQuality, emitClientCameraState, socketRef, teardownClientStream]
  );

  // Client manually exits CCTV mode (privacy/safety override)
  const exitClientMode = useCallback(() => {
    const wasStreaming = Boolean(clientTargetHostIdRef.current || clientStreamRef.current);
    setPendingCctvRequest(null);
    teardownClientStream();
    if (wasStreaming) {
      socketRef.current?.emit('cctv:client_exit', { reason: 'Exited by device user' });
    }
  }, [socketRef, teardownClientStream]);

  // Client approves incoming CCTV camera request
  const acceptCctvRequest = useCallback(() => {
    const req = pendingCctvRequestRef.current;
    setPendingCctvRequest(null);
    if (!req) return;
    void startClientCameraStream(req.hostPeerId, req.hostName, req.quality);
  }, [startClientCameraStream]);

  // Client declines incoming CCTV camera request
  const declineCctvRequest = useCallback(() => {
    const req = pendingCctvRequestRef.current;
    setPendingCctvRequest(null);
    if (req) {
      socketRef.current?.emit('cctv:client_exit', { reason: 'Declined by user' });
    }
  }, [socketRef]);

  // Client retries camera permission from stealth error prompt
  const retryClientCamera = useCallback(() => {
    const hId = clientTargetHostIdRef.current || hostDeviceIdRef.current;
    if (!hId) {
      teardownClientStream();
      return;
    }
    void startClientCameraStream(hId, clientHostName, clientQuality);
  }, [clientHostName, clientQuality, startClientCameraStream, teardownClientStream]);

  // Host: apply selected cameras (starts newly selected, stops deselected)
  const applyCameraSelection = useCallback(
    (selectedPeerIds: string[]) => {
      if (!isHostRef.current) {
        setHostError('Only the Host device can start CCTV monitoring.');
        return;
      }
      setHostError(null);

      const uniqueSelected = Array.from(
        new Set(selectedPeerIds.filter((id) => id && id !== selfDeviceId))
      );
      const selectedSet = new Set(uniqueSelected);
      const currentIds = new Set(feedsRef.current.map((f) => f.peerId));

      // 1. Stop any cameras that were unchecked
      for (const existingFeed of feedsRef.current) {
        if (!selectedSet.has(existingFeed.peerId)) {
          closeHostPc(existingFeed.peerId);
          socketRef.current?.emit('cctv:stop', { targetPeerId: existingFeed.peerId });
        }
      }

      // 2. Identify newly added or previously errored/exited cameras to start
      const toStart: string[] = [];
      for (const peerId of uniqueSelected) {
        const existing = feedsRef.current.find((f) => f.peerId === peerId);
        if (!existing || existing.status === 'exited' || existing.status === 'error') {
          closeHostPc(peerId);
          toStart.push(peerId);
        }
      }

      // 3. Reconcile feeds state cleanly
      const activeFocus =
        focusedPeerIdRef.current && selectedSet.has(focusedPeerIdRef.current)
          ? focusedPeerIdRef.current
          : null;
      if (focusedPeerIdRef.current && !activeFocus) {
        setFocusedPeerId(null);
        setIsAudioUnmuted(false);
      }

      const initialQuality: CCTVQualityMode = activeFocus ? 'paused' : 'grid';

      setFeeds((prev) => {
        const byId = new Map(prev.map((f) => [f.peerId, f]));
        const next: CCTVCameraFeed[] = [];
        for (const peerId of uniqueSelected) {
          const existing = byId.get(peerId);
          const peer = peersRef.current.find((p) => p.id === peerId);
          if (
            existing &&
            currentIds.has(peerId) &&
            existing.status !== 'exited' &&
            existing.status !== 'error'
          ) {
            next.push({
              ...existing,
              peerName: peer?.name ?? existing.peerName,
              peerIp: peer?.ipAddress ?? existing.peerIp,
            });
          } else {
            next.push({
              peerId,
              peerName: peer?.name ?? `Device ${peerId.slice(-4).toUpperCase()}`,
              peerIp: peer?.ipAddress ?? 'LAN',
              peerInitials: peer?.initials ?? 'CM',
              peerColor: peer?.accentColor ?? '#007AFF',
              status: 'requesting',
              quality: initialQuality,
              stream: null,
              signalBars: peer?.signalStrength ?? 4,
              latencyMs: peer?.latencyMs,
              cameraFacing: 'environment',
              torchOn: false,
              torchSupported: true,
            });
          }
        }
        return next;
      });

      if (toStart.length > 0) {
        socketRef.current?.emit('cctv:start', {
          targetPeerIds: toStart,
          quality: initialQuality,
        });
      }
    },
    [closeHostPc, peersRef, selfDeviceId, socketRef]
  );

  // Host: retry a single failed/exited camera
  const retryCamera = useCallback(
    (peerId: string) => {
      if (!isHostRef.current) return;
      closeHostPc(peerId);
      const targetQuality: CCTVQualityMode =
        focusedPeerIdRef.current === peerId
          ? 'focus'
          : focusedPeerIdRef.current
            ? 'paused'
            : 'grid';
      setFeeds((prev) =>
        prev.map((f) =>
          f.peerId === peerId
            ? { ...f, status: 'requesting', quality: targetQuality, errorMessage: undefined, stream: null }
            : f
        )
      );
      socketRef.current?.emit('cctv:start', {
        targetPeerIds: [peerId],
        quality: targetQuality,
      });
    },
    [closeHostPc, socketRef]
  );

  // Host: stop a single camera feed
  const stopCamera = useCallback(
    (peerId: string) => {
      if (!isHostRef.current) return;
      closeHostPc(peerId);
      socketRef.current?.emit('cctv:stop', { targetPeerId: peerId });

      const remaining = feedsRef.current.filter((f) => f.peerId !== peerId);
      setFeeds(remaining);

      if (focusedPeerIdRef.current === peerId) {
        setFocusedPeerId(null);
        setIsAudioUnmuted(false);
        // Restore remaining paused cameras back to grid quality
        for (const f of remaining) {
          if (f.status === 'live' || f.status === 'paused' || f.status === 'connecting') {
            socketRef.current?.emit('cctv:set_quality', {
              targetPeerId: f.peerId,
              quality: 'grid',
            });
          }
        }
        setFeeds((prev) =>
          prev.map((f) =>
            f.status === 'paused' ? { ...f, status: 'live', quality: 'grid' } : { ...f, quality: 'grid' }
          )
        );
      }
    },
    [closeHostPc, socketRef]
  );

  // Host: End All streams and restore normal mode on all devices
  const endAll = useCallback(() => {
    if (isHostRef.current) {
      socketRef.current?.emit('cctv:stop_all');
    }
    teardownAllHostConnections();
    setHostError(null);
  }, [socketRef, teardownAllHostConnections]);

  // Host: Tap a camera tile -> Full-Screen Focus Mode (upgrade target to 720p@30fps, pause others)
  const focusCamera = useCallback(
    (peerId: string) => {
      if (!isHostRef.current) return;
      setFocusedPeerId(peerId);
      setIsAudioUnmuted(false);

      setFeeds((prev) =>
        prev.map((f) => {
          if (f.peerId === peerId) {
            return { ...f, quality: 'focus', status: f.status === 'paused' ? 'live' : f.status };
          }
          if (f.status === 'live' || f.status === 'connecting') {
            return { ...f, quality: 'paused', status: f.status === 'live' ? 'paused' : f.status };
          }
          return f;
        })
      );

      for (const f of feedsRef.current) {
        if (f.peerId === peerId) {
          socketRef.current?.emit('cctv:set_quality', {
            targetPeerId: f.peerId,
            quality: 'focus',
          });
        } else if (f.status !== 'exited' && f.status !== 'error') {
          socketRef.current?.emit('cctv:set_quality', {
            targetPeerId: f.peerId,
            quality: 'paused',
          });
        }
      }
    },
    [socketRef]
  );

  // Host: Back to Grid Mode (restore all cameras to smooth 360p@15fps & mute audio)
  const backToGrid = useCallback(() => {
    setFocusedPeerId(null);
    setIsAudioUnmuted(false);

    setFeeds((prev) =>
      prev.map((f) => {
        if (f.status === 'exited' || f.status === 'error') return f;
        return {
          ...f,
          quality: 'grid',
          status: f.status === 'paused' ? 'live' : f.status,
        };
      })
    );

    if (isHostRef.current) {
      for (const f of feedsRef.current) {
        if (f.status !== 'exited' && f.status !== 'error') {
          socketRef.current?.emit('cctv:set_quality', {
            targetPeerId: f.peerId,
            quality: 'grid',
          });
        }
      }
    }
  }, [socketRef]);

  const toggleFocusAudio = useCallback(() => {
    setIsAudioUnmuted((prev) => !prev);
  }, []);

  // Host: Toggle remote camera LED Flashlight (Torch)
  const toggleTorch = useCallback(
    (peerId: string) => {
      if (!isHostRef.current) return;
      socketRef.current?.emit('cctv:control', {
        targetPeerId: peerId,
        action: 'toggle_torch',
      });
    },
    [socketRef]
  );

  // Host: Switch remote camera Front <-> Rear
  const switchCamera = useCallback(
    (peerId: string) => {
      if (!isHostRef.current) return;
      socketRef.current?.emit('cctv:control', {
        targetPeerId: peerId,
        action: 'switch_camera',
      });
    },
    [socketRef]
  );

  // Poll real WebRTC stats on Host CCTV connections for live signal/latency on every tile
  useEffect(() => {
    if (!isHost || feeds.length === 0) return;

    let cancelled = false;
    const poll = async () => {
      if (cancelled) return;
      const updates = new Map<string, { latencyMs?: number; signalBars: SignalBars }>();

      for (const [peerId, pc] of hostPcsRef.current.entries()) {
        if (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed') {
          updates.set(peerId, { signalBars: 0 });
          continue;
        }
        try {
          const stats = await pc.getStats();
          let rttSec: number | null = null;
          stats.forEach((report) => {
            if (
              report.type === 'candidate-pair' &&
              (report.state === 'succeeded' || report.nominated) &&
              typeof report.currentRoundTripTime === 'number' &&
              Number.isFinite(report.currentRoundTripTime)
            ) {
              rttSec = report.currentRoundTripTime;
            }
          });
          if (rttSec !== null) {
            const ms = Math.max(1, Math.min(999, Math.round(rttSec * 1000)));
            updates.set(peerId, { latencyMs: ms, signalBars: latencyToBars(ms, true) });
          }
        } catch {
          // Ignore transient stats errors
        }
      }

      if (cancelled || updates.size === 0) return;
      setFeeds((prev) =>
        prev.map((f) => {
          const u = updates.get(f.peerId);
          if (!u) return f;
          if (f.latencyMs === u.latencyMs && f.signalBars === u.signalBars) return f;
          return { ...f, latencyMs: u.latencyMs ?? f.latencyMs, signalBars: u.signalBars };
        })
      );
    };

    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isHost, feeds.length]);

  // Attach CCTV socket event listeners whenever RealtimeClient connects or reconnects
  const bindSignalingListeners = useCallback(
    (socket: RealtimeClient): (() => void) => {
      // --- CLIENT LISTENERS ---
      const onCctvStart = (payload: {
        hostPeerId?: string;
        hostName?: string;
        quality?: CCTVQualityMode;
      }) => {
        if (!payload?.hostPeerId) return;
        // Defense-in-depth: ignore any start command not matching verified hostDeviceId
        if (hostDeviceIdRef.current && payload.hostPeerId !== hostDeviceIdRef.current) return;
        if (payload.hostPeerId === selfDeviceId) return;

        const quality: CCTVQualityMode =
          payload.quality === 'focus' || payload.quality === 'paused' ? payload.quality : 'grid';

        // If already actively streaming for this verified host, simply apply requested quality
        if (clientStreamRef.current && clientTargetHostIdRef.current === payload.hostPeerId) {
          void applyClientQuality(quality);
          return;
        }

        // Always request explicit User permission before opening the device camera
        setPendingCctvRequest({
          hostPeerId: payload.hostPeerId,
          hostName: payload.hostName || 'Host',
          quality,
        });
      };

      const onCctvStop = () => {
        setPendingCctvRequest(null);
        teardownClientStream();
      };

      const onCctvSetQuality = (payload: { hostPeerId?: string; quality?: CCTVQualityMode }) => {
        if (!payload?.quality) return;
        if (clientTargetHostIdRef.current && payload.hostPeerId !== clientTargetHostIdRef.current) {
          return;
        }
        void applyClientQuality(payload.quality);
      };

      const onCctvControl = (payload: {
        hostPeerId?: string;
        action?: 'toggle_torch' | 'switch_camera';
      }) => {
        if (!payload?.action) return;
        if (clientTargetHostIdRef.current && payload.hostPeerId !== clientTargetHostIdRef.current) {
          return;
        }
        if (payload.action === 'toggle_torch') {
          void handleClientToggleTorch();
        } else if (payload.action === 'switch_camera') {
          void handleClientSwitchCamera();
        }
      };

      const onCctvAnswer = async (payload: {
        fromPeerId?: string;
        sdp?: RTCSessionDescriptionInit;
      }) => {
        if (!payload?.sdp || !clientPcRef.current) return;
        if (clientTargetHostIdRef.current && payload.fromPeerId !== clientTargetHostIdRef.current) {
          return;
        }
        try {
          await clientPcRef.current.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          for (const cand of clientPendingIceRef.current) {
            await clientPcRef.current.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
          clientPendingIceRef.current = [];
        } catch {
          // Ignore stale answer
        }
      };

      // --- HOST LISTENERS ---
      const onCctvOffer = async (payload: {
        fromPeerId?: string;
        sdp?: RTCSessionDescriptionInit;
      }) => {
        if (!isHostRef.current || !payload?.fromPeerId || !payload?.sdp) return;
        const cameraPeerId = payload.fromPeerId;

        closeHostPc(cameraPeerId);
        const pc = new RTCPeerConnection({ iceServers: [] });
        hostPcsRef.current.set(cameraPeerId, pc);
        hostPendingIceRef.current.set(cameraPeerId, []);

        setFeeds((prev) =>
          prev.map((f) =>
            f.peerId === cameraPeerId ? { ...f, status: 'connecting', errorMessage: undefined } : f
          )
        );

        pc.onicecandidate = (evt) => {
          if (evt.candidate) {
            socketRef.current?.emit('cctv:ice', {
              targetPeerId: cameraPeerId,
              candidate: evt.candidate.toJSON(),
            });
          }
        };

        pc.ontrack = (evt) => {
          const remoteStream = evt.streams?.[0] ?? new MediaStream([evt.track]);
          setFeeds((prev) =>
            prev.map((f) => {
              if (f.peerId !== cameraPeerId) return f;
              const nextStatus = f.quality === 'paused' ? 'paused' : 'live';
              return { ...f, stream: remoteStream, status: nextStatus, errorMessage: undefined };
            })
          );
        };

        pc.oniceconnectionstatechange = () => {
          if (pc.iceConnectionState === 'failed') {
            setFeeds((prev) =>
              prev.map((f) =>
                f.peerId === cameraPeerId
                  ? { ...f, status: 'error', errorMessage: 'Connection lost' }
                  : f
              )
            );
          }
        };

        try {
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          const pending = hostPendingIceRef.current.get(cameraPeerId) ?? [];
          for (const cand of pending) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
          hostPendingIceRef.current.set(cameraPeerId, []);

          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socketRef.current?.emit('cctv:answer', {
            targetPeerId: cameraPeerId,
            sdp: pc.localDescription?.toJSON() ?? answer,
          });
        } catch {
          closeHostPc(cameraPeerId);
          setFeeds((prev) =>
            prev.map((f) =>
              f.peerId === cameraPeerId
                ? { ...f, status: 'error', errorMessage: 'Handshake failed' }
                : f
            )
          );
        }
      };

      const onCctvIce = async (payload: {
        fromPeerId?: string;
        candidate?: RTCIceCandidateInit;
      }) => {
        if (!payload?.fromPeerId || !payload?.candidate) return;

        // Host receiving ICE from a camera client
        if (isHostRef.current && hostPcsRef.current.has(payload.fromPeerId)) {
          const pc = hostPcsRef.current.get(payload.fromPeerId)!;
          if (pc.remoteDescription) {
            await pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => {});
          } else {
            const list = hostPendingIceRef.current.get(payload.fromPeerId) ?? [];
            list.push(payload.candidate);
            hostPendingIceRef.current.set(payload.fromPeerId, list);
          }
          return;
        }

        // Client receiving ICE from verified Host
        if (
          clientPcRef.current &&
          clientTargetHostIdRef.current &&
          payload.fromPeerId === clientTargetHostIdRef.current
        ) {
          if (clientPcRef.current.remoteDescription) {
            await clientPcRef.current
              .addIceCandidate(new RTCIceCandidate(payload.candidate))
              .catch(() => {});
          } else {
            clientPendingIceRef.current.push(payload.candidate);
          }
        }
      };

      const onCctvClientExited = (payload: { peerId?: string; reason?: string }) => {
        if (!payload?.peerId) return;
        closeHostPc(payload.peerId);
        setFeeds((prev) =>
          prev.map((f) =>
            f.peerId === payload.peerId
              ? {
                  ...f,
                  status: 'exited',
                  stream: null,
                  errorMessage: payload.reason || 'Exited by device user',
                }
              : f
          )
        );
      };

      const onCctvClientError = (payload: { peerId?: string; message?: string }) => {
        if (!payload?.peerId) return;
        closeHostPc(payload.peerId);
        setFeeds((prev) =>
          prev.map((f) =>
            f.peerId === payload.peerId
              ? {
                  ...f,
                  status: 'error',
                  stream: null,
                  errorMessage: payload.message || 'Camera unavailable',
                }
              : f
          )
        );
      };

      const onCctvCameraState = (payload: {
        peerId?: string;
        cameraFacing?: CCTVCameraFacing;
        torchOn?: boolean;
        torchSupported?: boolean;
      }) => {
        if (!payload?.peerId) return;
        setFeeds((prev) =>
          prev.map((f) => {
            if (f.peerId !== payload.peerId) return f;
            return {
              ...f,
              cameraFacing: payload.cameraFacing ?? f.cameraFacing ?? 'environment',
              torchOn: typeof payload.torchOn === 'boolean' ? payload.torchOn : f.torchOn,
              torchSupported:
                typeof payload.torchSupported === 'boolean'
                  ? payload.torchSupported
                  : f.torchSupported,
            };
          })
        );
      };

      const onCctvError = (payload: { message?: string }) => {
        if (payload?.message) {
          setHostError(payload.message);
        }
      };

      const onDisconnect = () => {
        setPendingCctvRequest(null);
        teardownClientStream();
        teardownAllHostConnections();
      };

      socket.on('cctv:start', onCctvStart);
      socket.on('cctv:stop', onCctvStop);
      socket.on('cctv:set_quality', onCctvSetQuality);
      socket.on('cctv:control', onCctvControl);
      socket.on('cctv:camera_state', onCctvCameraState);
      socket.on('cctv:offer', onCctvOffer);
      socket.on('cctv:answer', onCctvAnswer);
      socket.on('cctv:ice', onCctvIce);
      socket.on('cctv:client_exited', onCctvClientExited);
      socket.on('cctv:client_error', onCctvClientError);
      socket.on('cctv:error', onCctvError);
      socket.on('disconnect', onDisconnect);

      return () => {
        socket.off('cctv:start', onCctvStart);
        socket.off('cctv:stop', onCctvStop);
        socket.off('cctv:set_quality', onCctvSetQuality);
        socket.off('cctv:control', onCctvControl);
        socket.off('cctv:camera_state', onCctvCameraState);
        socket.off('cctv:offer', onCctvOffer);
        socket.off('cctv:answer', onCctvAnswer);
        socket.off('cctv:ice', onCctvIce);
        socket.off('cctv:client_exited', onCctvClientExited);
        socket.off('cctv:client_error', onCctvClientError);
        socket.off('cctv:error', onCctvError);
        socket.off('disconnect', onDisconnect);
      };
    },
    [
      applyClientQuality,
      closeHostPc,
      handleClientSwitchCamera,
      handleClientToggleTorch,
      selfDeviceId,
      socketRef,
      startClientCameraStream,
      teardownAllHostConnections,
      teardownClientStream,
    ]
  );

  // Guaranteed unmount teardown (prevents stuck camera LED or leaked PeerConnections)
  useEffect(() => {
    return () => {
      teardownClientStream();
      teardownAllHostConnections();
    };
  }, [teardownAllHostConnections, teardownClientStream]);

  const liveCameraCount = feeds.filter((f) => f.status === 'live' || f.status === 'paused').length;

  return {
    // Host state & controls
    feeds,
    focusedPeerId,
    isAudioUnmuted,
    hostError,
    liveCameraCount,
    isHostMonitoring: feeds.length > 0,
    bindSignalingListeners,
    applyCameraSelection,
    retryCamera,
    stopCamera,
    endAll,
    focusCamera,
    backToGrid,
    toggleFocusAudio,
    toggleTorch,
    switchCamera,
    clearHostError: () => setHostError(null),

    // Client stealth camera state & controls
    isClientStreaming,
    clientHostName,
    clientQuality,
    clientCameraFacing,
    clientError,
    pendingCctvRequest,
    acceptCctvRequest,
    declineCctvRequest,
    exitClientMode,
    retryClientCamera,
    switchClientCamera: handleClientSwitchCamera,
  };
}
