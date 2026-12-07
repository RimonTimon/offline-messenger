import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clearNativeWatchPartyVideo,
  isNativeAndroidApp,
  pickNativeVideoFile,
  triggerNativeHaptic,
} from '../../services/localServerBridge';
import type { RealtimeClient } from '../../services/realtimeClient';
import type { WatchPartyPlaybackState, WatchPartyReaction } from '../../types';
import {
  INITIAL_WATCH_PARTY_STATE,
  computeDriftAction,
  computeExpectedWatchTimeSec,
} from './watchPartySync';

interface UseWatchPartyOptions {
  socket: RealtimeClient | null;
  isConnected: boolean;
  isHost: boolean;
  selfId: string;
  enabled: boolean;
  mediaBaseUrl?: string | null;
  hostUploadToken?: string | null;
  getServerNow: () => number;
  triggerClockResync: () => void;
}

function readLocalVideoDuration(url: string): Promise<number> {
  return new Promise((resolve) => {
    const probe = document.createElement('video');
    probe.preload = 'metadata';
    probe.muted = true;
    const cleanup = () => {
      probe.removeAttribute('src');
      probe.load();
    };
    const timer = window.setTimeout(() => {
      cleanup();
      resolve(0);
    }, 6000);
    probe.onloadedmetadata = () => {
      window.clearTimeout(timer);
      const dur = Number.isFinite(probe.duration) && probe.duration > 0 ? probe.duration : 0;
      cleanup();
      resolve(dur);
    };
    probe.onerror = () => {
      window.clearTimeout(timer);
      cleanup();
      resolve(0);
    };
    probe.src = url;
  });
}

function stripExtension(filename: string): string {
  return filename.replace(/\.[^/.]+$/, '').trim() || filename;
}

export function useWatchParty({
  socket,
  isConnected,
  isHost,
  selfId,
  enabled,
  mediaBaseUrl,
  hostUploadToken,
  getServerNow,
  triggerClockResync,
}: UseWatchPartyOptions) {
  const [watchState, setWatchState] = useState<WatchPartyPlaybackState>(INITIAL_WATCH_PARTY_STATE);
  const [hostLocalUrl, setHostLocalUrl] = useState<{ videoId: string; url: string } | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [isBuffering, setIsBuffering] = useState(false);
  const [isVideoReady, setIsVideoReady] = useState(false);
  const [volume, setVolumeState] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [needsAudioUnlock, setNeedsAudioUnlock] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inviteNotice, setInviteNotice] = useState<string | null>(null);
  const [reactions, setReactions] = useState<WatchPartyReaction[]>([]);

  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const watchStateRef = useRef<WatchPartyPlaybackState>(watchState);
  const enabledRef = useRef<boolean>(enabled);
  const isHostRef = useRef<boolean>(isHost);
  const volumeRef = useRef<number>(volume);
  const isMutedRef = useRef<boolean>(isMuted);
  const activeUploadXhrRef = useRef<XMLHttpRequest | null>(null);
  const hostBlobUrlRef = useRef<string | null>(null);
  const scheduledStartTimerRef = useRef<number | null>(null);
  const scheduledStartTargetRef = useRef<number>(0);
  const isProgrammaticSyncRef = useRef<boolean>(false);
  const lastReadyEmittedVideoIdRef = useRef<string | null>(null);
  const lastHostIntentRef = useRef<{ playing: boolean; offsetSec: number; atMs: number } | null>(null);

  useEffect(() => {
    watchStateRef.current = watchState;
  }, [watchState]);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => {
    isHostRef.current = isHost;
  }, [isHost]);

  useEffect(() => {
    volumeRef.current = volume;
  }, [volume]);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  const clearScheduledStart = useCallback(() => {
    if (scheduledStartTimerRef.current !== null) {
      window.clearTimeout(scheduledStartTimerRef.current);
      scheduledStartTimerRef.current = null;
    }
    scheduledStartTargetRef.current = 0;
  }, []);

  const revokeHostBlobUrl = useCallback(() => {
    if (hostBlobUrlRef.current) {
      URL.revokeObjectURL(hostBlobUrlRef.current);
      hostBlobUrlRef.current = null;
    }
  }, []);

  const videoSrc = useMemo(() => {
    const video = watchState.video;
    if (!video) return null;
    if (isHost && hostLocalUrl && hostLocalUrl.videoId === video.videoId) {
      return hostLocalUrl.url;
    }
    const base = mediaBaseUrl ? mediaBaseUrl.replace(/\/+$/, '') : '';
    const path = video.streamPath.startsWith('/') ? video.streamPath : `/${video.streamPath}`;
    return `${base}${path}`;
  }, [hostLocalUrl, isHost, mediaBaseUrl, watchState.video]);

  const attemptVideoPlay = useCallback((el: HTMLVideoElement) => {
    el.muted = isMutedRef.current;
    el.volume = volumeRef.current;
    const playPromise = el.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch((err: unknown) => {
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError') {
          el.muted = true;
          setIsMuted(true);
          setNeedsAudioUnlock(true);
          void el.play().catch(() => {});
        }
      });
    }
  }, []);

  const syncVideoElement = useCallback(
    (forceSeek = false) => {
      const el = videoElRef.current;
      const state = watchStateRef.current;
      if (!el || !state.video || !enabledRef.current) return;

      const serverNow = getServerNow();
      const baseRate = state.playbackRate || 1;

      if (!state.playing) {
        clearScheduledStart();
        setIsBuffering(false);
        if (!el.paused) {
          isProgrammaticSyncRef.current = true;
          el.pause();
          window.setTimeout(() => {
            isProgrammaticSyncRef.current = false;
          }, 80);
        }
        if (el.playbackRate !== baseRate) {
          el.playbackRate = baseRate;
        }
        const target = computeExpectedWatchTimeSec(state, serverNow);
        if (el.readyState >= 1 && (forceSeek || Math.abs(el.currentTime - target) > 0.25)) {
          try {
            el.currentTime = target;
          } catch {
            // Ignore seek before metadata
          }
        }
        setCurrentTimeSec(target);
        return;
      }

      const delayMs = state.startAtServerMs - serverNow;
      if (delayMs > 45) {
        // Host already started playing inside the trusted user gesture — never echo-pause it
        if (isHostRef.current && !forceSeek && delayMs <= 450) {
          if (!el.paused) {
            el.playbackRate = baseRate;
            setCurrentTimeSec(el.readyState >= 1 ? el.currentTime : Math.max(0, state.offsetSec));
            return;
          }
          const recentIntent = lastHostIntentRef.current;
          if (recentIntent?.playing && Date.now() - recentIntent.atMs < 500) {
            el.playbackRate = baseRate;
            attemptVideoPlay(el);
            return;
          }
        }
        // Do NOT cancel and restart an already-scheduled start for the same timestamp
        if (
          !forceSeek &&
          scheduledStartTimerRef.current !== null &&
          scheduledStartTargetRef.current === state.startAtServerMs
        ) {
          return;
        }
        clearScheduledStart();
        if (!el.paused) el.pause();
        const startOffset = Math.max(0, state.offsetSec);
        if (el.readyState >= 1 && Math.abs(el.currentTime - startOffset) > 0.15) {
          try {
            el.currentTime = startOffset;
          } catch {
            // Ignore seek before metadata
          }
        }
        el.playbackRate = baseRate;
        setCurrentTimeSec(startOffset);
        scheduledStartTargetRef.current = state.startAtServerMs;
        scheduledStartTimerRef.current = window.setTimeout(() => {
          scheduledStartTimerRef.current = null;
          scheduledStartTargetRef.current = 0;
          const activeEl = videoElRef.current;
          const activeState = watchStateRef.current;
          if (!activeEl || !activeState.playing || !enabledRef.current) return;
          activeEl.playbackRate = activeState.playbackRate || 1;
          attemptVideoPlay(activeEl);
        }, Math.min(delayMs, 2500));
        return;
      }

      clearScheduledStart();

      const expectedSec = computeExpectedWatchTimeSec(state, serverNow);
      if (el.readyState >= 1) {
        if (forceSeek) {
          try {
            el.currentTime = expectedSec;
          } catch {
            // Ignore seek error
          }
          el.playbackRate = baseRate;
        } else {
          const action = computeDriftAction(el.currentTime, expectedSec, baseRate);
          if (action.kind === 'seek') {
            try {
              el.currentTime = action.targetSec;
            } catch {
              // Ignore seek error
            }
            el.playbackRate = action.playbackRate;
          } else if (Math.abs(el.playbackRate - action.playbackRate) > 0.005) {
            el.playbackRate = action.playbackRate;
          }
        }
      }

      const effectiveDuration =
        el.duration && Number.isFinite(el.duration) && el.duration > 0
          ? el.duration
          : state.video.durationSec;

      if (effectiveDuration > 0 && expectedSec >= effectiveDuration - 0.15) {
        if (!el.paused) el.pause();
        setCurrentTimeSec(effectiveDuration);
        return;
      }

      if (el.paused) {
        attemptVideoPlay(el);
      }
      if (el.readyState >= 3) {
        setIsBuffering(false);
      }
      setCurrentTimeSec(el.readyState >= 1 ? el.currentTime : expectedSec);
    },
    [attemptVideoPlay, clearScheduledStart, getServerNow]
  );

  // Subscribe to watch:state and watch:reaction socket events
  useEffect(() => {
    if (!socket) return;

    const handleState = (payload?: { state?: WatchPartyPlaybackState }) => {
      if (!payload?.state) return;
      const incoming = payload.state;
      const prevVideoId = watchStateRef.current.video?.videoId ?? null;
      const nextVideoId = incoming.video?.videoId ?? null;

      // Guard Host against stale in-flight watch:state echoes flipping play/pause right after a tap
      let next = incoming;
      const recentIntent = lastHostIntentRef.current;
      if (
        isHostRef.current &&
        recentIntent &&
        Date.now() - recentIntent.atMs < 480 &&
        prevVideoId &&
        prevVideoId === nextVideoId &&
        incoming.playing !== recentIntent.playing
      ) {
        next = {
          ...watchStateRef.current,
          readyPeerIds: incoming.readyPeerIds,
        };
      }

      watchStateRef.current = next;
      setWatchState(next);

      if (next.video?.durationSec && next.video.durationSec > 0) {
        setDurationSec(next.video.durationSec);
      } else if (!next.video) {
        setDurationSec(0);
        setCurrentTimeSec(0);
        setIsVideoReady(false);
        setIsBuffering(false);
        setNeedsAudioUnlock(false);
        setError(null);
      }

      if (prevVideoId !== nextVideoId) {
        lastReadyEmittedVideoIdRef.current = null;
        if (!nextVideoId) {
          revokeHostBlobUrl();
          setHostLocalUrl(null);
        }
      }

      window.setTimeout(() => {
        syncVideoElement(prevVideoId !== nextVideoId);
      }, 0);
    };

    const handleReaction = (payload?: WatchPartyReaction) => {
      if (!payload?.id || !payload.emoji) return;
      setReactions((prev) => [...prev.slice(-11), payload]);
      window.setTimeout(() => {
        setReactions((prev) => prev.filter((item) => item.id !== payload.id));
      }, 2600);
    };

    socket.on('watch:state', handleState);
    socket.on('watch:reaction', handleReaction);

    if (socket.connected) {
      socket.emit('watch:sync_request');
    }

    return () => {
      socket.off('watch:state', handleState);
      socket.off('watch:reaction', handleReaction);
    };
  }, [revokeHostBlobUrl, socket, syncVideoElement]);

  // Continuous drift-correction + playback clock loop while active
  useEffect(() => {
    if (!enabled || !watchState.video) {
      clearScheduledStart();
      const el = videoElRef.current;
      if (el && !el.paused) {
        el.pause();
      }
      return;
    }

    syncVideoElement(true);
    const interval = window.setInterval(() => {
      syncVideoElement(false);
    }, 400);

    return () => {
      window.clearInterval(interval);
      clearScheduledStart();
    };
  }, [clearScheduledStart, enabled, syncVideoElement, watchState.video?.videoId]);

  // Emit peer_ready / peer_leave presence
  useEffect(() => {
    if (!socket || !isConnected) return;
    if (!enabled) {
      lastReadyEmittedVideoIdRef.current = null;
      socket.emit('watch:peer_leave');
      return;
    }
    const videoId = watchState.video?.videoId;
    if (videoId && isVideoReady && lastReadyEmittedVideoIdRef.current !== videoId) {
      lastReadyEmittedVideoIdRef.current = videoId;
      socket.emit('watch:peer_ready', { videoId });
    }
  }, [enabled, isConnected, isVideoReady, socket, watchState.video?.videoId]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      clearScheduledStart();
      activeUploadXhrRef.current?.abort();
      revokeHostBlobUrl();
    };
  }, [clearScheduledStart, revokeHostBlobUrl]);

  const registerVideoElement = useCallback(
    (el: HTMLVideoElement | null) => {
      videoElRef.current = el;
      if (el) {
        el.volume = volumeRef.current;
        el.muted = isMutedRef.current;
        if (enabledRef.current && watchStateRef.current.video) {
          window.setTimeout(() => syncVideoElement(true), 0);
        }
      }
    },
    [syncVideoElement]
  );

  const handleVideoLoadedMetadata = useCallback(() => {
    const el = videoElRef.current;
    if (!el) return;
    if (Number.isFinite(el.duration) && el.duration > 0) {
      setDurationSec(el.duration);
    }
    setIsVideoReady(true);
    setIsBuffering(false);
    setError(null);
    syncVideoElement(true);
    const videoId = watchStateRef.current.video?.videoId;
    if (socket?.connected && enabledRef.current && videoId && lastReadyEmittedVideoIdRef.current !== videoId) {
      lastReadyEmittedVideoIdRef.current = videoId;
      socket.emit('watch:peer_ready', { videoId });
    }
  }, [socket, syncVideoElement]);

  const handleVideoCanPlay = useCallback(() => {
    setIsBuffering(false);
    setIsVideoReady(true);
    syncVideoElement(false);
  }, [syncVideoElement]);

  const handleVideoWaiting = useCallback(() => {
    if (watchStateRef.current.playing) {
      setIsBuffering(true);
    }
  }, []);

  const handleVideoPlaying = useCallback(() => {
    setIsBuffering(false);
    setError(null);
  }, []);

  const lastReportedTimeRef = useRef<number>(-1);

  const handleVideoTimeUpdate = useCallback(() => {
    const el = videoElRef.current;
    if (!el) return;
    const t = el.currentTime;
    if (
      lastReportedTimeRef.current < 0 ||
      Math.abs(t - lastReportedTimeRef.current) >= 0.22 ||
      Math.floor(t) !== Math.floor(lastReportedTimeRef.current)
    ) {
      lastReportedTimeRef.current = t;
      setCurrentTimeSec(t);
    }
  }, []);

  const handleVideoEnded = useCallback(() => {
    if (isHostRef.current && socket?.connected && watchStateRef.current.playing) {
      const endSec = videoElRef.current?.duration || watchStateRef.current.video?.durationSec || 0;
      socket.emit('watch:pause', { offsetSec: endSec });
    }
  }, [socket]);

  const handleVideoError = useCallback(() => {
    if (!watchStateRef.current.video) return;
    setIsBuffering(false);
    setError('Could not play this video format. Try MP4 (H.264 / AAC) or WebM.');
  }, []);

  // Host: Load video file via Web browser (streamed directly to Express temp file, zero RAM bloat)
  const loadVideoFile = useCallback(
    async (file: File) => {
      if (!isHost || !socket?.connected) return;
      activeUploadXhrRef.current?.abort();
      setError(null);
      setIsUploading(true);
      setUploadProgress(0);

      revokeHostBlobUrl();
      const localUrl = URL.createObjectURL(file);
      hostBlobUrlRef.current = localUrl;

      const measuredDuration = await readLocalVideoDuration(localUrl);
      const base = mediaBaseUrl ? mediaBaseUrl.replace(/\/+$/, '') : '';
      const uploadUrl = `${base}/api/watch-party/upload`;

      try {
        const uploaded = await new Promise<{
          videoId: string;
          streamPath: string;
          sizeBytes: number;
          mimeType: string;
        }>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          activeUploadXhrRef.current = xhr;
          xhr.open('POST', uploadUrl, true);
          xhr.setRequestHeader('Content-Type', file.type || 'video/mp4');
          xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
          if (hostUploadToken) {
            xhr.setRequestHeader('X-Host-Token', hostUploadToken);
          }
          xhr.upload.onprogress = (evt) => {
            if (evt.lengthComputable && evt.total > 0) {
              setUploadProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
            }
          };
          xhr.onload = () => {
            activeUploadXhrRef.current = null;
            if (xhr.status >= 200 && xhr.status < 300) {
              try {
                const json = JSON.parse(xhr.responseText);
                resolve(json);
              } catch {
                reject(new Error('Invalid server response during video upload.'));
              }
            } else {
              reject(new Error(`Upload failed (HTTP ${xhr.status}).`));
            }
          };
          xhr.onerror = () => {
            activeUploadXhrRef.current = null;
            reject(new Error('Network error while staging video on local host.'));
          };
          xhr.onabort = () => {
            activeUploadXhrRef.current = null;
            reject(new Error('Video upload cancelled.'));
          };
          xhr.send(file);
        });

        setUploadProgress(100);
        setHostLocalUrl({ videoId: uploaded.videoId, url: localUrl });
        setDurationSec(measuredDuration);
        setCurrentTimeSec(0);
        triggerClockResync();

        socket.emit('watch:video_set', {
          videoId: uploaded.videoId,
          title: stripExtension(file.name),
          mimeType: file.type || uploaded.mimeType || 'video/mp4',
          sizeBytes: file.size || uploaded.sizeBytes || 0,
          durationSec: measuredDuration,
          streamPath: uploaded.streamPath,
        });
        triggerNativeHaptic('medium');
      } catch (err) {
        revokeHostBlobUrl();
        setHostLocalUrl(null);
        const msg = err instanceof Error ? err.message : 'Could not load video.';
        if (msg !== 'Video upload cancelled.') {
          setError(msg);
        }
      } finally {
        setIsUploading(false);
      }
    },
    [hostUploadToken, isHost, mediaBaseUrl, revokeHostBlobUrl, socket, triggerClockResync]
  );

  // Host: Native Android zero-copy video picker (instant, handles multi-GB movies with 0 upload)
  const pickAndLoadNativeVideo = useCallback(async () => {
    if (!isHost || !socket?.connected || !isNativeAndroidApp()) return;
    setError(null);
    setIsUploading(true);
    setUploadProgress(0);

    try {
      const picked = await pickNativeVideoFile();
      if (!picked || picked.cancelled || !picked.videoId || !picked.streamPath) {
        return;
      }

      revokeHostBlobUrl();
      const localStreamUrl = picked.localStreamUrl || picked.streamPath;
      const measuredDuration = await readLocalVideoDuration(localStreamUrl);

      setHostLocalUrl({ videoId: picked.videoId, url: localStreamUrl });
      setDurationSec(measuredDuration);
      setCurrentTimeSec(0);
      setUploadProgress(100);
      triggerClockResync();

      socket.emit('watch:video_set', {
        videoId: picked.videoId,
        title: stripExtension(picked.name || 'Local Video'),
        mimeType: picked.mimeType || 'video/mp4',
        sizeBytes: picked.sizeBytes || 0,
        durationSec: measuredDuration,
        streamPath: picked.streamPath,
      });
      triggerNativeHaptic('medium');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open selected video.');
    } finally {
      setIsUploading(false);
    }
  }, [isHost, revokeHostBlobUrl, socket, triggerClockResync]);

  const togglePlayPause = useCallback((): boolean | null => {
    const state = watchStateRef.current;
    if (!isHost || !socket?.connected || !state.video) return null;
    const el = videoElRef.current;
    const serverNow = getServerNow();
    const nowPos =
      el && el.readyState >= 1
        ? el.currentTime
        : computeExpectedWatchTimeSec(state, serverNow);

    // Check actual <video> playback state so if OS/autoplay paused it, double-tap plays instead of pausing
    const isActuallyPlaying =
      state.playing && (!el || !el.paused || scheduledStartTimerRef.current !== null);

    triggerNativeHaptic('light');
    clearScheduledStart();

    if (isActuallyPlaying) {
      lastHostIntentRef.current = { playing: false, offsetSec: nowPos, atMs: Date.now() };
      // Instant optimistic pause for crisp UI & immediate audio stop
      const nextPausedState: WatchPartyPlaybackState = {
        ...state,
        playing: false,
        offsetSec: nowPos,
        startAtServerMs: 0,
        updatedAtServerMs: serverNow,
      };
      watchStateRef.current = nextPausedState;
      setWatchState(nextPausedState);
      setIsBuffering(false);
      setCurrentTimeSec(nowPos);
      if (el && !el.paused) {
        el.pause();
      }
      socket.emit('watch:pause', { offsetSec: nowPos });
      return false;
    } else {
      const maxDur =
        el?.duration && Number.isFinite(el.duration) && el.duration > 0
          ? el.duration
          : state.video.durationSec;
      const resumeAt = maxDur > 0 && nowPos >= maxDur - 0.5 ? 0 : nowPos;
      const rate = state.playbackRate || 1;

      lastHostIntentRef.current = { playing: true, offsetSec: resumeAt, atMs: Date.now() };

      // Instant optimistic play INSIDE the user click/tap gesture so mobile browsers never block playback
      const nextPlayingState: WatchPartyPlaybackState = {
        ...state,
        playing: true,
        offsetSec: resumeAt,
        playbackRate: rate,
        startAtServerMs: serverNow,
        updatedAtServerMs: serverNow,
      };
      watchStateRef.current = nextPlayingState;
      setWatchState(nextPlayingState);
      setCurrentTimeSec(resumeAt);

      if (el) {
        if (el.readyState >= 1 && Math.abs(el.currentTime - resumeAt) > 0.25) {
          try {
            el.currentTime = resumeAt;
          } catch {
            // Ignore seek before metadata
          }
        }
        el.playbackRate = rate;
        attemptVideoPlay(el);
      }

      socket.emit('watch:play', {
        offsetSec: resumeAt,
        playbackRate: rate,
        leadMs: 120,
      });
      return true;
    }
  }, [attemptVideoPlay, clearScheduledStart, getServerNow, isHost, socket]);

  const seekTo = useCallback(
    (targetSec: number) => {
      const state = watchStateRef.current;
      if (!isHost || !socket?.connected || !state.video) return;
      const clamped = Math.max(0, Number.isFinite(targetSec) ? targetSec : 0);
      const serverNow = getServerNow();

      // Optimistically update watchStateRef so the 400ms drift loop never snaps video backwards
      lastHostIntentRef.current = { playing: state.playing, offsetSec: clamped, atMs: Date.now() };
      const nextSeekState: WatchPartyPlaybackState = {
        ...state,
        offsetSec: clamped,
        startAtServerMs: state.playing ? serverNow : 0,
        updatedAtServerMs: serverNow,
      };
      watchStateRef.current = nextSeekState;
      setWatchState(nextSeekState);
      setCurrentTimeSec(clamped);

      if (videoElRef.current && videoElRef.current.readyState >= 1) {
        try {
          videoElRef.current.currentTime = clamped;
        } catch {
          // Ignore seek errors
        }
      }
      socket.emit('watch:seek', { offsetSec: clamped });
    },
    [getServerNow, isHost, socket]
  );

  const skipBy = useCallback(
    (deltaSec: number) => {
      if (!isHost || !watchStateRef.current.video) return;
      const el = videoElRef.current;
      const base =
        el && el.readyState >= 1
          ? el.currentTime
          : computeExpectedWatchTimeSec(watchStateRef.current, getServerNow());
      const maxDur =
        el?.duration && Number.isFinite(el.duration) && el.duration > 0
          ? el.duration
          : durationSec;
      const next = maxDur > 0 ? Math.min(maxDur, Math.max(0, base + deltaSec)) : Math.max(0, base + deltaSec);
      triggerNativeHaptic('light');
      seekTo(next);
    },
    [durationSec, getServerNow, isHost, seekTo]
  );

  const setPlaybackRate = useCallback(
    (rate: number) => {
      if (!isHost || !socket?.connected || !watchStateRef.current.video) return;
      const el = videoElRef.current;
      const pos =
        el && el.readyState >= 1
          ? el.currentTime
          : computeExpectedWatchTimeSec(watchStateRef.current, getServerNow());
      triggerNativeHaptic('light');
      socket.emit('watch:rate', { playbackRate: rate, offsetSec: pos });
    },
    [getServerNow, isHost, socket]
  );

  const clearVideo = useCallback(() => {
    if (!isHost) return;
    activeUploadXhrRef.current?.abort();
    clearScheduledStart();
    revokeHostBlobUrl();
    setHostLocalUrl(null);
    setError(null);
    setIsUploading(false);
    setUploadProgress(0);
    if (isNativeAndroidApp()) {
      void clearNativeWatchPartyVideo();
    }
    socket?.emit('watch:clear');
    triggerNativeHaptic('light');
  }, [clearScheduledStart, isHost, revokeHostBlobUrl, socket]);

  const sendReaction = useCallback(
    (emoji: string) => {
      if (!socket?.connected || !watchStateRef.current.video) return;
      triggerNativeHaptic('light');
      socket.emit('watch:reaction', { emoji });
    },
    [socket]
  );

  const invitePeers = useCallback(
    (targetPeerIds: string[]) => {
      if (!isHost || !socket?.connected) return;
      socket.emit('watch:invite', { targetPeerIds });
      const count = targetPeerIds.length;
      setInviteNotice(
        count > 0
          ? `Invite sent to ${count} ${count === 1 ? 'device' : 'devices'}`
          : 'Invite sent to nearby devices'
      );
      window.setTimeout(() => {
        setInviteNotice((curr) => (curr ? null : curr));
      }, 3200);
    },
    [isHost, socket]
  );

  const setVolume = useCallback((nextVolume: number) => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(nextVolume) ? nextVolume : 1));
    setVolumeState(clamped);
    volumeRef.current = clamped;
    if (clamped > 0 && isMutedRef.current) {
      setIsMuted(false);
      isMutedRef.current = false;
      setNeedsAudioUnlock(false);
    }
    if (videoElRef.current) {
      videoElRef.current.volume = clamped;
      if (clamped > 0) videoElRef.current.muted = false;
    }
  }, []);

  const toggleMute = useCallback(() => {
    const nextMuted = !isMutedRef.current;
    setIsMuted(nextMuted);
    isMutedRef.current = nextMuted;
    if (!nextMuted) {
      setNeedsAudioUnlock(false);
    }
    if (videoElRef.current) {
      videoElRef.current.muted = nextMuted;
      if (!nextMuted && volumeRef.current === 0) {
        setVolumeState(0.8);
        volumeRef.current = 0.8;
        videoElRef.current.volume = 0.8;
      }
    }
  }, []);

  const unmuteAndUnlock = useCallback(() => {
    setIsMuted(false);
    isMutedRef.current = false;
    setNeedsAudioUnlock(false);
    const el = videoElRef.current;
    if (el) {
      el.muted = false;
      el.volume = volumeRef.current > 0 ? volumeRef.current : 1;
      if (watchStateRef.current.playing && el.paused) {
        void el.play().catch(() => {});
      }
    }
    triggerNativeHaptic('light');
  }, []);

  const resyncNow = useCallback(() => {
    triggerClockResync();
    socket?.emit('watch:sync_request');
    syncVideoElement(true);
    triggerNativeHaptic('light');
  }, [socket, syncVideoElement, triggerClockResync]);

  const effectiveDurationSec =
    durationSec > 0 ? durationSec : watchState.video?.durationSec || 0;

  return {
    watchState,
    videoSrc,
    isUploading,
    uploadProgress,
    currentTimeSec,
    durationSec: effectiveDurationSec,
    isBuffering,
    isVideoReady,
    volume,
    isMuted,
    needsAudioUnlock,
    error,
    inviteNotice,
    reactions,
    selfId,
    registerVideoElement,
    handleVideoLoadedMetadata,
    handleVideoCanPlay,
    handleVideoWaiting,
    handleVideoPlaying,
    handleVideoTimeUpdate,
    handleVideoEnded,
    handleVideoError,
    loadVideoFile,
    pickAndLoadNativeVideo,
    togglePlayPause,
    seekTo,
    skipBy,
    setPlaybackRate,
    clearVideo,
    sendReaction,
    invitePeers,
    setVolume,
    toggleMute,
    unmuteAndUnlock,
    resyncNow,
  };
}
