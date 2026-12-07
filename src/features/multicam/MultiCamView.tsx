import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  ChevronLeft,
  ChevronRight,
  Download,
  Flashlight,
  FlashlightOff,
  Images,
  LayoutGrid,
  LogOut,
  Radio,
  Square,
  SwitchCamera,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { saveUrlToDevice, triggerNativeHaptic } from '../../services/localServerBridge';
import type { RealtimeClient } from '../../services/realtimeClient';
import type { MultiCamCaptureItem, MultiCamMode, MultiCamParticipant } from '../../types';
import { acquireCameraStream, getActiveVideoDeviceId } from '../../utils/cameraSwitch';
import { serverTimeToLocalDelayMs } from '../../utils/clockSync';

interface MultiCamViewProps {
  socket: RealtimeClient | null;
  isConnected: boolean;
  isHost: boolean;
  selfId: string;
  selfName: string;
  offsetMsRef: React.MutableRefObject<number>;
  participants: MultiCamParticipant[];
  captures: MultiCamCaptureItem[];
  torchOn: boolean;
  onToggleTorch: (enabled: boolean) => void;
  onBack: () => void;
  onLeaveActivity?: () => void;
  onDeleteCapture: (id: string) => void;
  onClearCaptures: () => void;
}

function formatRecTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function pickSupportedVideoMime(): string {
  if (typeof MediaRecorder === 'undefined') return 'video/webm';
  const candidates = [
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9,opus',
    'video/webm',
    'video/mp4',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return 'video/webm';
}

async function applyTrackTorch(stream: MediaStream | null, enabled: boolean): Promise<boolean> {
  if (!stream) return false;
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack || typeof videoTrack.applyConstraints !== 'function') return false;
  try {
    await videoTrack.applyConstraints({
      advanced: [{ torch: enabled } as MediaTrackConstraintSet],
    });
    return true;
  } catch {
    try {
      await videoTrack.applyConstraints({
        torch: enabled,
      } as MediaTrackConstraints);
      return true;
    } catch {
      return false;
    }
  }
}

export const MultiCamView: React.FC<MultiCamViewProps> = ({
  socket,
  isConnected,
  isHost,
  selfId,
  selfName,
  offsetMsRef,
  participants,
  captures,
  torchOn,
  onToggleTorch,
  onBack,
  onLeaveActivity,
  onDeleteCapture,
  onClearCaptures,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const activeDeviceIdRef = useRef<string | undefined>(undefined);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const activeCaptureIdRef = useRef<string | null>(null);
  const recStartMsRef = useRef<number>(0);
  const scheduledTimersRef = useRef<number[]>([]);
  const localBlobUrlsRef = useRef<Set<string>>(new Set());

  const [mode, setMode] = useState<MultiCamMode>('photo');
  const [facing, setFacing] = useState<'environment' | 'user'>('environment');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [shutterFlash, setShutterFlash] = useState(false);
  const [countdownLabel, setCountdownLabel] = useState<string | null>(null);
  const [isGalleryOpen, setIsGalleryOpen] = useState(false);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [swipeOffsetX, setSwipeOffsetX] = useState(0);
  const [localCaptures, setLocalCaptures] = useState<MultiCamCaptureItem[]>([]);

  const swipeTouchStartRef = useRef<{ x: number; y: number; locked: 'x' | 'y' | null } | null>(
    null
  );

  const clearScheduledTimers = useCallback(() => {
    for (const id of scheduledTimersRef.current) {
      window.clearTimeout(id);
    }
    scheduledTimersRef.current = [];
  }, []);

  const revokeLocalBlobUrls = useCallback(() => {
    for (const url of localBlobUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    localBlobUrlsRef.current.clear();
  }, []);

  useEffect(() => {
    return () => {
      revokeLocalBlobUrls();
    };
  }, [revokeLocalBlobUrls]);

  const facingRef = useRef(facing);
  const isRecordingRef = useRef(isRecording);
  facingRef.current = facing;
  isRecordingRef.current = isRecording;

  // Join / leave Multi-Cam session strictly on mount/unmount or connection change
  useEffect(() => {
    if (!socket || !isConnected) return;
    socket.emit('multicam:sync_request');
    socket.emit('multicam:join', {
      facing: facingRef.current,
      recording: isRecordingRef.current,
    });
    return () => {
      socket.emit('multicam:leave');
    };
  }, [isConnected, socket]);

  // Broadcast lens/recording updates without leaving the session
  useEffect(() => {
    if (!socket || !isConnected) return;
    socket.emit('multicam:join', { facing, recording: isRecording });
  }, [facing, isConnected, isRecording, socket]);

  // Open camera stream
  useEffect(() => {
    let cancelled = false;
    setCameraError(null);
    setCameraReady(false);

    const openCam = async () => {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        if (!cancelled) setCameraError('Camera unavailable');
        return;
      }

      const excludeDeviceId = activeDeviceIdRef.current;
      let stream: MediaStream | null = null;
      try {
        stream = await acquireCameraStream(facing, {
          audio: true,
          videoConstraints: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          excludeDeviceId,
        });
      } catch {
        try {
          stream = await acquireCameraStream(facing, {
            audio: false,
            videoConstraints: {
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            excludeDeviceId,
          });
        } catch {
          if (!cancelled) setCameraError('Camera permission denied');
          return;
        }
      }

      if (cancelled) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      activeDeviceIdRef.current = getActiveVideoDeviceId(stream);
      const el = videoRef.current;
      if (el) {
        el.srcObject = stream;
        el.play().catch(() => {});
      }
      setCameraReady(true);
    };

    void openCam();

    return () => {
      cancelled = true;
      clearScheduledTimers();
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // Ignore
        }
      }
      recorderRef.current = null;
      const oldStream = streamRef.current;
      streamRef.current = null;
      if (oldStream) {
        void applyTrackTorch(oldStream, false).finally(() => {
          oldStream.getTracks().forEach((t) => t.stop());
        });
      }
    };
  }, [clearScheduledTimers, facing]);

  // Sync Host-controlled rear LED flashlight to this phone's camera track
  useEffect(() => {
    if (!cameraReady || !streamRef.current) return;
    const shouldLight = torchOn && facing === 'environment';
    void applyTrackTorch(streamRef.current, shouldLight);
  }, [cameraReady, facing, torchOn]);

  // Recording elapsed timer
  useEffect(() => {
    if (!isRecording) {
      setRecSeconds(0);
      return;
    }
    const id = window.setInterval(() => {
      setRecSeconds(Math.floor((Date.now() - recStartMsRef.current) / 1000));
    }, 300);
    return () => window.clearInterval(id);
  }, [isRecording]);

  const capturePhotoNow = useCallback(
    (captureId: string) => {
      const video = videoRef.current;
      if (!video || video.videoWidth === 0 || video.videoHeight === 0) return;

      setShutterFlash(true);
      window.setTimeout(() => setShutterFlash(false), 160);

      const canvas = document.createElement('canvas');
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      if (facing === 'user') {
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
      const id = `photo-${selfId.slice(0, 6)}-${Date.now().toString(36)}`;
      const item: MultiCamCaptureItem = {
        id,
        captureId,
        kind: 'photo',
        peerId: selfId,
        peerName: selfName,
        mimeType: 'image/jpeg',
        dataUrl,
        createdAt: Date.now(),
      };

      setLocalCaptures((prev) => [item, ...prev].slice(0, 24));
      socket?.emit('multicam:media_ready', {
        id,
        captureId,
        kind: 'photo',
        mimeType: 'image/jpeg',
        dataUrl,
      });
    },
    [facing, selfId, selfName, socket]
  );

  const startVideoNow = useCallback(
    (captureId: string) => {
      const stream = streamRef.current;
      if (!stream || typeof MediaRecorder === 'undefined') return;
      if (recorderRef.current && recorderRef.current.state !== 'inactive') return;

      const preferredMime = pickSupportedVideoMime();
      recordedChunksRef.current = [];
      activeCaptureIdRef.current = captureId;
      recStartMsRef.current = Date.now();

      try {
        let rec: MediaRecorder;
        try {
          rec = new MediaRecorder(stream, {
            mimeType: preferredMime,
            videoBitsPerSecond: 1_200_000,
          });
        } catch {
          rec = new MediaRecorder(stream);
        }

        const resolvedMime = rec.mimeType || preferredMime || 'video/webm';

        rec.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            recordedChunksRef.current.push(ev.data);
          }
        };

        rec.onstop = () => {
          const durationSec = Math.max(0.5, (Date.now() - recStartMsRef.current) / 1000);
          const blob = new Blob(recordedChunksRef.current, { type: resolvedMime });
          recordedChunksRef.current = [];
          setIsRecording(false);

          if (blob.size === 0) return;

          const id = `vid-${selfId.slice(0, 6)}-${Date.now().toString(36)}`;
          const capId = activeCaptureIdRef.current || captureId;
          const localBlobUrl = URL.createObjectURL(blob);
          localBlobUrlsRef.current.add(localBlobUrl);

          const localItem: MultiCamCaptureItem = {
            id,
            captureId: capId,
            kind: 'video',
            peerId: selfId,
            peerName: selfName,
            mimeType: resolvedMime,
            dataUrl: localBlobUrl,
            durationSec: Math.round(durationSec * 10) / 10,
            createdAt: Date.now(),
          };
          setLocalCaptures((prev) => [localItem, ...prev].slice(0, 24));

          // Share video clip to Host & session gallery when <= 11 MB (base64 fits within 15 MB socket limit)
          if (blob.size <= 11 * 1024 * 1024) {
            const reader = new FileReader();
            reader.onloadend = () => {
              const dataUrl = typeof reader.result === 'string' ? reader.result : '';
              if (dataUrl) {
                socket?.emit('multicam:media_ready', {
                  id,
                  captureId: capId,
                  kind: 'video',
                  mimeType: resolvedMime,
                  dataUrl,
                  durationSec: Math.round(durationSec * 10) / 10,
                });
              }
            };
            reader.readAsDataURL(blob);
          }
        };

        recorderRef.current = rec;
        rec.start(500);
        setIsRecording(true);
      } catch {
        setCameraError('Video recording unsupported');
      }
    },
    [selfId, selfName, socket]
  );

  const stopVideoNow = useCallback(() => {
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        setIsRecording(false);
      }
    }
    recorderRef.current = null;
  }, []);

  // Listen to synchronized shutter & video commands from Host
  useEffect(() => {
    if (!socket) return;

    const handleTriggerPhoto = (payload?: { captureId?: string; executeAtServerMs?: number }) => {
      const captureId = payload?.captureId || `cap-${Date.now()}`;
      const delayMs =
        typeof payload?.executeAtServerMs === 'number'
          ? Math.max(0, serverTimeToLocalDelayMs(payload.executeAtServerMs, Date.now(), offsetMsRef.current))
          : 0;

      if (delayMs > 120) {
        setCountdownLabel('Syncing shutter...');
      }
      const timerId = window.setTimeout(() => {
        setCountdownLabel(null);
        capturePhotoNow(captureId);
      }, delayMs);
      scheduledTimersRef.current.push(timerId);
    };

    const handleStartVideo = (payload?: { captureId?: string; executeAtServerMs?: number }) => {
      const captureId = payload?.captureId || `vid-${Date.now()}`;
      setMode('video');
      const delayMs =
        typeof payload?.executeAtServerMs === 'number'
          ? Math.max(0, serverTimeToLocalDelayMs(payload.executeAtServerMs, Date.now(), offsetMsRef.current))
          : 0;

      if (delayMs > 120) {
        setCountdownLabel('Syncing REC...');
      }
      const timerId = window.setTimeout(() => {
        setCountdownLabel(null);
        startVideoNow(captureId);
      }, delayMs);
      scheduledTimersRef.current.push(timerId);
    };

    const handleStopVideo = (payload?: { stopAtServerMs?: number }) => {
      const delayMs =
        typeof payload?.stopAtServerMs === 'number'
          ? Math.max(0, serverTimeToLocalDelayMs(payload.stopAtServerMs, Date.now(), offsetMsRef.current))
          : 0;
      const timerId = window.setTimeout(() => {
        stopVideoNow();
      }, delayMs);
      scheduledTimersRef.current.push(timerId);
    };

    const handleCaptureDeleted = (payload?: { id?: string }) => {
      if (!payload?.id) return;
      setLocalCaptures((prev) => prev.filter((item) => item.id !== payload.id));
    };

    socket.on('multicam:trigger_photo', handleTriggerPhoto);
    socket.on('multicam:start_video', handleStartVideo);
    socket.on('multicam:stop_video', handleStopVideo);
    socket.on('multicam:capture_deleted', handleCaptureDeleted);

    return () => {
      socket.off('multicam:trigger_photo', handleTriggerPhoto);
      socket.off('multicam:start_video', handleStartVideo);
      socket.off('multicam:stop_video', handleStopVideo);
      socket.off('multicam:capture_deleted', handleCaptureDeleted);
    };
  }, [capturePhotoNow, offsetMsRef, socket, startVideoNow, stopVideoNow]);

  const handleHostShutter = () => {
    if (!isHost || !socket) return;
    triggerNativeHaptic('medium');
    if (mode === 'photo') {
      socket.emit('multicam:trigger_photo', {
        captureId: `cap-${Date.now().toString(36)}`,
        leadMs: 650,
      });
    } else if (isRecording) {
      socket.emit('multicam:stop_video', {
        captureId: activeCaptureIdRef.current || '',
      });
    } else {
      socket.emit('multicam:start_video', {
        captureId: `vid-${Date.now().toString(36)}`,
        leadMs: 650,
      });
    }
  };

  // Merge remote shared captures with any local-only large video captures (dedup by id)
  const mergedCaptures = useMemo(() => {
    const map = new Map<string, MultiCamCaptureItem>();
    for (const c of captures) map.set(c.id, c);
    for (const l of localCaptures) {
      if (!map.has(l.id)) map.set(l.id, l);
    }
    return Array.from(map.values()).sort((a, b) => b.createdAt - a.createdAt);
  }, [captures, localCaptures]);

  const latestCapture = mergedCaptures[0] ?? null;
  const activeCamCount = Math.max(1, participants.length);

  // Keep previewIndex clamped cleanly if captures change (e.g., after deleting an item)
  const safePreviewIndex =
    previewIndex !== null && mergedCaptures.length > 0
      ? Math.min(previewIndex, mergedCaptures.length - 1)
      : null;
  const activePreviewItem =
    safePreviewIndex !== null ? (mergedCaptures[safePreviewIndex] ?? null) : null;

  useEffect(() => {
    if (previewIndex !== null && mergedCaptures.length === 0) {
      setPreviewIndex(null);
    } else if (previewIndex !== null && previewIndex >= mergedCaptures.length) {
      setPreviewIndex(mergedCaptures.length - 1);
    }
  }, [mergedCaptures.length, previewIndex]);

  const goPrevCapture = useCallback(() => {
    setPreviewIndex((idx) => {
      if (idx === null || idx <= 0) return idx;
      triggerNativeHaptic('light');
      return idx - 1;
    });
  }, []);

  const goNextCapture = useCallback(() => {
    setPreviewIndex((idx) => {
      if (idx === null || idx >= mergedCaptures.length - 1) return idx;
      triggerNativeHaptic('light');
      return idx + 1;
    });
  }, [mergedCaptures.length]);

  // Keyboard navigation inside swipeable preview
  useEffect(() => {
    if (safePreviewIndex === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrevCapture();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNextCapture();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setPreviewIndex(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goNextCapture, goPrevCapture, safePreviewIndex]);

  const handleDownloadItem = (item: MultiCamCaptureItem) => {
    const ext = item.kind === 'video' ? (item.mimeType.includes('mp4') ? 'mp4' : 'webm') : 'jpg';
    const safeName = item.peerName.replace(/[^a-zA-Z0-9_-]/g, '_');
    triggerNativeHaptic('light');
    void saveUrlToDevice(item.dataUrl, `letter_${safeName}_${item.id}.${ext}`, item.mimeType);
  };

  const handleDeleteSingleItem = (item: MultiCamCaptureItem) => {
    triggerNativeHaptic('light');
    setLocalCaptures((prev) => prev.filter((c) => c.id !== item.id));
    if (item.dataUrl.startsWith('blob:') && localBlobUrlsRef.current.has(item.dataUrl)) {
      URL.revokeObjectURL(item.dataUrl);
      localBlobUrlsRef.current.delete(item.dataUrl);
    }
    onDeleteCapture(item.id);
  };

  const handleClearAllCaptures = () => {
    triggerNativeHaptic('light');
    revokeLocalBlobUrls();
    setLocalCaptures([]);
    setIsGalleryOpen(false);
    setPreviewIndex(null);
    onClearCaptures();
  };

  const handleExitActivity = useCallback(() => {
    triggerNativeHaptic('light');
    clearScheduledTimers();
    stopVideoNow();
    const oldStream = streamRef.current;
    streamRef.current = null;
    if (oldStream) {
      void applyTrackTorch(oldStream, false).finally(() => {
        oldStream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {
            // Ignore track stop errors
          }
        });
      });
    }
    socket?.emit('multicam:leave');
    onLeaveActivity?.();
  }, [clearScheduledTimers, onLeaveActivity, socket, stopVideoNow]);

  const handlePreviewTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    swipeTouchStartRef.current = { x: t.clientX, y: t.clientY, locked: null };
    setSwipeOffsetX(0);
  };

  const handlePreviewTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeTouchStartRef.current;
    if (!start || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (start.locked === null) {
      if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
        start.locked = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
      }
    }
    if (start.locked === 'x') {
      const atLeftEdge = safePreviewIndex === 0 && dx > 0;
      const atRightEdge = safePreviewIndex === mergedCaptures.length - 1 && dx < 0;
      setSwipeOffsetX(atLeftEdge || atRightEdge ? dx * 0.25 : dx);
    }
  };

  const handlePreviewTouchEnd = () => {
    const start = swipeTouchStartRef.current;
    swipeTouchStartRef.current = null;
    if (start?.locked === 'x') {
      if (swipeOffsetX < -55) {
        goNextCapture();
      } else if (swipeOffsetX > 55) {
        goPrevCapture();
      }
    }
    setSwipeOffsetX(0);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0 h-full w-full bg-[#0A0D12] text-white overflow-hidden select-none">
      {/* Minimal Responsive Top Bar */}
      <header className="shrink-0 pt-[env(safe-area-inset-top)] bg-[#0E1117]/95 backdrop-blur-xl border-b border-white/[0.08] z-20">
        <div className="h-14 px-3 sm:px-5 flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="md:hidden w-10 h-10 -ml-1 rounded-full hover:bg-white/10 active:scale-95 text-white flex items-center justify-center shrink-0 transition-all"
              aria-label="Back to Features"
            >
              <ArrowLeft className="w-5 h-5" strokeWidth={1.9} />
            </button>
            <div className="min-w-0 flex items-baseline gap-2">
              <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-white truncate">
                Multi-Cam
              </h2>
              <span className="text-[12px] font-medium text-white/60 tabular-nums whitespace-nowrap shrink-0">
                {activeCamCount} {activeCamCount === 1 ? 'cam' : 'cams'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isHost && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    triggerNativeHaptic('light');
                    onToggleTorch(!torchOn);
                  }}
                  className={`w-9 h-9 rounded-full flex items-center justify-center transition-all active:scale-95 ${
                    torchOn
                      ? 'bg-[#007AFF] text-white shadow-[0_0_14px_rgba(0,122,255,0.45)]'
                      : 'bg-white/10 hover:bg-white/18 text-white/85'
                  }`}
                  aria-label={torchOn ? 'Turn off all flashlights' : 'Turn on all flashlights'}
                  title={torchOn ? 'Flashlight ON (All Devices)' : 'Flashlight OFF'}
                >
                  {torchOn ? (
                    <Flashlight className="w-4 h-4" strokeWidth={2} />
                  ) : (
                    <FlashlightOff className="w-4 h-4" strokeWidth={1.9} />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    triggerNativeHaptic('light');
                    socket?.emit('multicam:arm_all');
                  }}
                  className="h-9 px-3.5 rounded-full bg-[#007AFF] hover:bg-[#0063D1] active:scale-[0.98] text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-all whitespace-nowrap"
                >
                  <Radio className="w-3.5 h-3.5" strokeWidth={1.9} />
                  <span>Arm All</span>
                </button>
              </>
            )}

            {!isHost && onLeaveActivity && (
              <button
                type="button"
                onClick={handleExitActivity}
                className="h-9 px-3 rounded-full bg-white/10 hover:bg-red-500/20 text-white/90 hover:text-red-300 text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                aria-label="Exit Multi-Cam"
              >
                <LogOut className="w-3.5 h-3.5" strokeWidth={1.9} />
                <span>Exit</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Full-Bleed Responsive Camera Viewfinder */}
      <div className="relative flex-1 min-h-0 w-full bg-black flex items-center justify-center overflow-hidden">
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className={`w-full h-full object-cover ${facing === 'user' ? 'scale-x-[-1]' : ''}`}
        />

        {/* Subtle Edge Scrims for Clean Overlay Readability */}
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-black/55 to-transparent z-10"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/50 to-transparent z-10"
          aria-hidden="true"
        />

        {/* Shutter Flash */}
        {shutterFlash && (
          <div className="pointer-events-none absolute inset-0 bg-white/90 z-30" />
        )}

        {/* Single-Row Top HUD: REC / Lens / Flash Status on Left, Horizontally Scrollable Angles on Right */}
        <div className="absolute top-3 inset-x-3 sm:inset-x-4 z-20 flex items-center justify-between gap-2 pointer-events-none">
          <div className="flex items-center gap-1.5 shrink-0">
            {isRecording ? (
              <div className="px-3 py-1 rounded-full bg-[#EF4444] text-white text-[12px] font-semibold inline-flex items-center gap-1.5 tabular-nums shadow-sm">
                <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                <span>REC {formatRecTime(recSeconds)}</span>
              </div>
            ) : (
              <span className="px-2.5 py-1 rounded-full bg-black/45 backdrop-blur-md text-[11.5px] font-medium text-white/85">
                {facing === 'user' ? 'Front' : 'Back'}
              </span>
            )}
            {torchOn && (
              <span className="px-2.5 py-1 rounded-full bg-[#007AFF]/90 text-white text-[11px] font-semibold inline-flex items-center gap-1 shadow-sm">
                <Flashlight className="w-3 h-3" strokeWidth={2.1} />
                <span>Flash</span>
              </span>
            )}
          </div>

          {participants.length > 0 && (
            <div className="max-w-[60%] overflow-x-auto no-scrollbar flex items-center gap-1.5 pointer-events-auto">
              {participants.map((p, idx) => (
                <span
                  key={p.peerId}
                  className="px-2.5 py-1 rounded-full bg-black/50 backdrop-blur-md text-[11px] font-medium text-white/90 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      p.recording ? 'bg-[#EF4444] animate-pulse' : 'bg-[#22C55E]'
                    }`}
                  />
                  <span>
                    #{idx + 1} {p.peerId === selfId ? 'You' : p.peerName}
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Centered Sync Countdown Notice */}
        {countdownLabel && (
          <div className="absolute inset-0 flex items-center justify-center z-20 pointer-events-none px-4">
            <span className="px-4 py-1.5 rounded-full bg-[#007AFF] text-white text-[13px] font-semibold shadow-lg">
              {countdownLabel}
            </span>
          </div>
        )}

        {/* Camera Error / Loading States */}
        {cameraError && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0E1117] px-6 text-center z-10">
            <div className="w-12 h-12 rounded-full bg-white/10 text-white/75 flex items-center justify-center mb-3">
              <Camera className="w-5 h-5" strokeWidth={1.85} />
            </div>
            <p className="text-[14px] font-semibold text-white">{cameraError}</p>
            <p className="mt-1 text-[12.5px] text-white/55 max-w-[240px]">
              Allow camera access in your browser or app settings to use Multi-Cam.
            </p>
          </div>
        )}

        {!cameraReady && !cameraError && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#0E1117] text-[13px] font-medium text-white/65 z-10">
            Opening camera...
          </div>
        )}
      </div>

      {/* Minimal Native-Style Camera Bottom Control Deck (Responsive for 320px to Desktop & Landscape) */}
      <div className="shrink-0 bg-[#0E1117]/95 backdrop-blur-xl border-t border-white/[0.08] px-4 pt-2.5 pb-[max(14px,env(safe-area-inset-bottom))] z-20">
        {isHost ? (
          <div className="max-w-sm mx-auto flex flex-col items-center gap-2.5">
            {/* Compact Mode Switcher */}
            <div className="inline-flex rounded-full bg-white/[0.08] p-0.5">
              <button
                type="button"
                disabled={isRecording}
                onClick={() => setMode('photo')}
                className={`h-8 px-4 rounded-full text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-all whitespace-nowrap ${
                  mode === 'photo'
                    ? 'bg-white text-[#111827] preserve-white shadow-xs'
                    : 'text-white/70 hover:text-white'
                }`}
              >
                <Camera className="w-3.5 h-3.5" strokeWidth={1.9} />
                <span>Photo</span>
              </button>
              <button
                type="button"
                disabled={isRecording}
                onClick={() => setMode('video')}
                className={`h-8 px-4 rounded-full text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-all whitespace-nowrap ${
                  mode === 'video'
                    ? 'bg-white text-[#111827] preserve-white shadow-xs'
                    : 'text-white/70 hover:text-white'
                }`}
              >
                <Video className="w-3.5 h-3.5" strokeWidth={1.9} />
                <span>Video</span>
              </button>
            </div>

            {/* Balanced 3-Column Shutter Row: [Swipe Gallery Thumb] [Dead-Center Shutter] [Flip Lens] */}
            <div className="w-full grid grid-cols-3 items-center">
              <div className="justify-self-start">
                {latestCapture ? (
                  <button
                    type="button"
                    onClick={() => {
                      triggerNativeHaptic('light');
                      setPreviewIndex(0);
                    }}
                    className="relative w-12 h-12 rounded-2xl overflow-hidden bg-white/10 border border-white/20 active:scale-95 transition-transform"
                    aria-label={`Swipe through ${mergedCaptures.length} captures`}
                    title="Swipe Captures"
                  >
                    {latestCapture.kind === 'photo' ? (
                      <img
                        src={latestCapture.dataUrl}
                        alt={latestCapture.peerName}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <video
                        src={latestCapture.dataUrl}
                        muted
                        playsInline
                        className="w-full h-full object-cover"
                      />
                    )}
                    <span className="absolute top-1 right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#007AFF] text-white text-[10px] font-bold leading-none tabular-nums inline-flex items-center justify-center shadow-sm">
                      {mergedCaptures.length}
                    </span>
                  </button>
                ) : (
                  <div
                    className="w-12 h-12 rounded-2xl bg-white/[0.06] border border-white/[0.08] text-white/30 flex items-center justify-center"
                    aria-hidden="true"
                  >
                    <Images className="w-5 h-5" strokeWidth={1.75} />
                  </div>
                )}
              </div>

              <div className="justify-self-center">
                <button
                  type="button"
                  onClick={handleHostShutter}
                  aria-label={
                    mode === 'photo'
                      ? 'Capture photo on all devices'
                      : isRecording
                        ? 'Stop video on all devices'
                        : 'Start video on all devices'
                  }
                  className={`w-[64px] h-[64px] rounded-full border-[3px] border-white flex items-center justify-center transition-transform active:scale-95 ${
                    mode === 'video'
                      ? 'bg-[#EF4444]/25'
                      : 'bg-white/15 hover:bg-white/25'
                  }`}
                >
                  {mode === 'video' && isRecording ? (
                    <Square className="w-6 h-6 fill-[#EF4444] text-[#EF4444] rounded-[4px]" />
                  ) : mode === 'video' ? (
                    <span className="w-11 h-11 rounded-full bg-[#EF4444]" />
                  ) : (
                    <span className="w-12 h-12 rounded-full bg-white preserve-white" />
                  )}
                </button>
              </div>

              <div className="justify-self-end">
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => {
                    triggerNativeHaptic('light');
                    setFacing((f) => (f === 'environment' ? 'user' : 'environment'));
                  }}
                  className="w-12 h-12 rounded-full bg-white/10 hover:bg-white/18 disabled:opacity-35 text-white flex items-center justify-center active:scale-95 transition-all"
                  aria-label={facing === 'user' ? 'Switch to back camera' : 'Switch to front camera'}
                  title={facing === 'user' ? 'Switch to Back Camera' : 'Switch to Front Camera'}
                >
                  <SwitchCamera className="w-5 h-5" strokeWidth={1.85} />
                </button>
              </div>
            </div>
          </div>
        ) : (
          /* Minimal 3-Column User Mode Bar */
          <div className="max-w-sm mx-auto grid grid-cols-3 items-center py-0.5">
            <div className="justify-self-start">
              {latestCapture ? (
                <button
                  type="button"
                  onClick={() => {
                    triggerNativeHaptic('light');
                    setPreviewIndex(0);
                  }}
                  className="relative w-11 h-11 rounded-2xl overflow-hidden bg-white/10 border border-white/20 active:scale-95 transition-transform"
                  aria-label={`Swipe through ${mergedCaptures.length} captures`}
                >
                  {latestCapture.kind === 'photo' ? (
                    <img
                      src={latestCapture.dataUrl}
                      alt={latestCapture.peerName}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <video
                      src={latestCapture.dataUrl}
                      muted
                      playsInline
                      className="w-full h-full object-cover"
                    />
                  )}
                  <span className="absolute top-0.5 right-0.5 min-w-[17px] h-[17px] px-1 rounded-full bg-[#007AFF] text-white text-[9.5px] font-bold leading-none tabular-nums inline-flex items-center justify-center">
                    {mergedCaptures.length}
                  </span>
                </button>
              ) : (
                <div className="w-11 h-11" aria-hidden="true" />
              )}
            </div>

            <div className="justify-self-center flex items-center gap-2 text-[13px] font-medium text-white/85 whitespace-nowrap">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  isRecording ? 'bg-[#EF4444] animate-pulse' : 'bg-[#22C55E]'
                }`}
              />
              <span className="tabular-nums">
                {isRecording ? `REC ${formatRecTime(recSeconds)}` : 'Camera Ready'}
              </span>
            </div>

            <div className="justify-self-end">
              <button
                type="button"
                disabled={isRecording}
                onClick={() => {
                  triggerNativeHaptic('light');
                  setFacing((f) => (f === 'environment' ? 'user' : 'environment'));
                }}
                className="w-11 h-11 rounded-full bg-white/10 hover:bg-white/18 disabled:opacity-35 text-white flex items-center justify-center active:scale-95 transition-all"
                aria-label={facing === 'user' ? 'Switch to back camera' : 'Switch to front camera'}
                title={facing === 'user' ? 'Switch to Back Camera' : 'Switch to Front Camera'}
              >
                <SwitchCamera className="w-5 h-5" strokeWidth={1.85} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Responsive Multi-Angle Capture Grid Sheet (with 1-Click Download & Delete per item) */}
      {isGalleryOpen && mergedCaptures.length > 0 && (
        <div
          className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Multi-Cam Captures"
          onClick={() => setIsGalleryOpen(false)}
        >
          <div
            className="sheet-slide-up w-full sm:max-w-xl max-h-[82dvh] rounded-t-3xl sm:rounded-3xl bg-[#161B22] border-t sm:border border-white/10 flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-white/20 mx-auto mt-2.5 sm:hidden" />

            <div className="px-5 py-3.5 border-b border-white/[0.08] flex items-center justify-between gap-3">
              <div className="flex items-baseline gap-2 min-w-0">
                <h3 className="text-[16px] font-semibold text-white truncate">Captures</h3>
                <span className="text-[12.5px] font-medium text-white/55 tabular-nums">
                  {mergedCaptures.length}
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {isHost && (
                  <button
                    type="button"
                    onClick={handleClearAllCaptures}
                    className="h-9 px-3 rounded-full hover:bg-red-500/15 text-[#F87171] text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" strokeWidth={1.9} />
                    <span>Clear All</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setIsGalleryOpen(false)}
                  className="w-9 h-9 rounded-full bg-white/[0.08] hover:bg-white/15 text-white flex items-center justify-center transition-colors"
                  aria-label="Close captures gallery"
                >
                  <X className="w-4 h-4" strokeWidth={2} />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto custom-scrollbar p-4 pb-[max(20px,env(safe-area-inset-bottom))]">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {mergedCaptures.map((item, idx) => (
                  <div
                    key={item.id}
                    className="relative aspect-square rounded-2xl overflow-hidden bg-black/50 border border-white/10 group"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setIsGalleryOpen(false);
                        setPreviewIndex(idx);
                      }}
                      className="w-full h-full block text-left active:scale-[0.98] transition-transform"
                      aria-label={`View capture from ${item.peerName}`}
                    >
                      {item.kind === 'photo' ? (
                        <img
                          src={item.dataUrl}
                          alt={item.peerName}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <video
                          src={item.dataUrl}
                          muted
                          playsInline
                          className="w-full h-full object-cover"
                        />
                      )}
                      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent px-2.5 pt-5 pb-2 flex items-center justify-between gap-1">
                        <span className="text-[11.5px] font-medium text-white truncate">
                          {item.peerName}
                        </span>
                        {item.durationSec && (
                          <span className="text-[10.5px] font-medium text-white/75 tabular-nums shrink-0">
                            {item.durationSec}s
                          </span>
                        )}
                      </div>
                    </button>

                    {item.kind === 'video' && (
                      <span className="pointer-events-none absolute top-2 left-2 px-1.5 py-0.5 rounded-md bg-[#EF4444] text-white text-[9.5px] font-bold">
                        VID
                      </span>
                    )}

                    {/* 1-Click Quick Download & Delete Buttons */}
                    <div className="absolute top-1.5 right-1.5 flex items-center gap-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDownloadItem(item);
                        }}
                        className="w-7 h-7 rounded-full bg-black/65 hover:bg-[#007AFF] text-white backdrop-blur-sm flex items-center justify-center transition-colors"
                        aria-label={`Download capture from ${item.peerName}`}
                        title="Download"
                      >
                        <Download className="w-3.5 h-3.5" strokeWidth={2} />
                      </button>
                      {isHost && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteSingleItem(item);
                          }}
                          className="w-7 h-7 rounded-full bg-black/65 hover:bg-[#EF4444] text-white backdrop-blur-sm flex items-center justify-center transition-colors"
                          aria-label={`Delete capture from ${item.peerName}`}
                          title="Delete"
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={2} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Smooth Swipeable Full-Screen Capture Viewer (Photos & Videos from All Devices) */}
      {activePreviewItem && safePreviewIndex !== null && (
        <div
          className="fixed inset-0 z-[95] bg-black flex flex-col select-none"
          role="dialog"
          aria-modal="true"
          aria-label="Capture swipe viewer"
        >
          {/* Top Bar: Peer Name + Counter + 1-Click Download + 1-Click Delete + Grid + Close */}
          <div className="shrink-0 flex items-center justify-between gap-2 px-3 sm:px-5 pt-[max(12px,env(safe-area-inset-top))] pb-3 bg-gradient-to-b from-black/85 to-transparent z-20">
            <div className="min-w-0">
              <p className="text-[15px] font-semibold text-white truncate leading-tight">
                {activePreviewItem.peerName}
                {activePreviewItem.durationSec ? ` · ${activePreviewItem.durationSec}s` : ''}
              </p>
              <p className="text-[12px] text-white/60 tabular-nums mt-0.5">
                {safePreviewIndex + 1} / {mergedCaptures.length}
                {activePreviewItem.kind === 'video' ? ' · Video' : ' · Photo'}
              </p>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => handleDownloadItem(activePreviewItem)}
                className="h-9 px-3.5 rounded-full bg-[#007AFF] hover:bg-[#0063D1] active:scale-95 text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-all whitespace-nowrap"
                aria-label="Download capture"
                title="Download"
              >
                <Download className="w-3.5 h-3.5" strokeWidth={2} />
                <span>Download</span>
              </button>

              {isHost && (
                <button
                  type="button"
                  onClick={() => handleDeleteSingleItem(activePreviewItem)}
                  className="w-9 h-9 rounded-full bg-white/10 hover:bg-[#EF4444] active:scale-95 text-white flex items-center justify-center transition-colors"
                  aria-label="Delete capture"
                  title="Delete"
                >
                  <Trash2 className="w-4 h-4" strokeWidth={1.9} />
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setPreviewIndex(null);
                  setIsGalleryOpen(true);
                }}
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors"
                aria-label="View all captures grid"
                title="Grid View"
              >
                <LayoutGrid className="w-4 h-4" strokeWidth={1.9} />
              </button>

              <button
                type="button"
                onClick={() => setPreviewIndex(null)}
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors"
                aria-label="Close viewer"
                title="Close"
              >
                <X className="w-4 h-4" strokeWidth={2} />
              </button>
            </div>
          </div>

          {/* Swipeable Media Stage */}
          <div
            className="relative flex-1 min-h-0 flex items-center justify-center px-2 sm:px-14 overflow-hidden touch-pan-y"
            onTouchStart={handlePreviewTouchStart}
            onTouchMove={handlePreviewTouchMove}
            onTouchEnd={handlePreviewTouchEnd}
            onTouchCancel={() => {
              swipeTouchStartRef.current = null;
              setSwipeOffsetX(0);
            }}
          >
            {safePreviewIndex > 0 && (
              <button
                type="button"
                onClick={goPrevCapture}
                className="hidden sm:flex absolute left-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-white/12 hover:bg-white/22 text-white backdrop-blur-md items-center justify-center transition-colors z-20"
                aria-label="Previous capture"
              >
                <ChevronLeft className="w-6 h-6" strokeWidth={2} />
              </button>
            )}

            <div
              style={{
                transform: swipeOffsetX !== 0 ? `translate3d(${swipeOffsetX}px, 0, 0)` : undefined,
                transition: swipeOffsetX === 0 ? 'transform 180ms cubic-bezier(0.16, 1, 0.3, 1)' : 'none',
              }}
              className="w-full h-full flex items-center justify-center"
            >
              {activePreviewItem.kind === 'photo' ? (
                <img
                  key={activePreviewItem.id}
                  src={activePreviewItem.dataUrl}
                  alt={activePreviewItem.peerName}
                  draggable={false}
                  className="max-w-full max-h-full rounded-2xl object-contain"
                />
              ) : (
                <video
                  key={activePreviewItem.id}
                  src={activePreviewItem.dataUrl}
                  controls
                  autoPlay
                  playsInline
                  className="max-w-full max-h-full rounded-2xl"
                />
              )}
            </div>

            {safePreviewIndex < mergedCaptures.length - 1 && (
              <button
                type="button"
                onClick={goNextCapture}
                className="hidden sm:flex absolute right-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-white/12 hover:bg-white/22 text-white backdrop-blur-md items-center justify-center transition-colors z-20"
                aria-label="Next capture"
              >
                <ChevronRight className="w-6 h-6" strokeWidth={2} />
              </button>
            )}
          </div>

          {/* Bottom Horizontal Thumbnail Filmstrip for Instant Jumping */}
          {mergedCaptures.length > 1 && (
            <div className="shrink-0 px-3 pt-2 pb-[max(14px,env(safe-area-inset-bottom))] bg-gradient-to-t from-black/85 to-transparent">
              <div className="flex items-center justify-center gap-2 overflow-x-auto no-scrollbar py-1">
                {mergedCaptures.map((item, idx) => {
                  const isCurrent = idx === safePreviewIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        triggerNativeHaptic('light');
                        setPreviewIndex(idx);
                      }}
                      className={`relative shrink-0 w-12 h-12 rounded-xl overflow-hidden transition-all ${
                        isCurrent
                          ? 'ring-2 ring-[#007AFF] scale-105 opacity-100'
                          : 'opacity-55 hover:opacity-85 border border-white/15'
                      }`}
                      aria-label={`Jump to capture ${idx + 1} from ${item.peerName}`}
                    >
                      {item.kind === 'photo' ? (
                        <img
                          src={item.dataUrl}
                          alt={item.peerName}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <video
                          src={item.dataUrl}
                          muted
                          playsInline
                          className="w-full h-full object-cover"
                        />
                      )}
                      {item.kind === 'video' && (
                        <span className="absolute bottom-0.5 right-0.5 px-1 rounded bg-[#EF4444] text-[8px] font-bold text-white leading-tight">
                          VID
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
