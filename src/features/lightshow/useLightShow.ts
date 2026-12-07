import { useCallback, useEffect, useRef, useState } from 'react';
import { useWakeLock } from '../../hooks/useWakeLock';
import type { RealtimeClient } from '../../services/realtimeClient';
import type { LightShowConfig } from '../../types';
import { DEFAULT_LIGHT_SHOW_CONFIG, evaluateLightFrame } from './lightShowEngine';

export interface UseLightShowOptions {
  socket: RealtimeClient | null;
  isConnected: boolean;
  isHost: boolean;
  enabled?: boolean;
  deviceIndex: number;
  totalDevices: number;
  getServerNow: () => number;
  syncMusicBeatEnergyRef: React.MutableRefObject<number>;
}

export function useLightShow({
  socket,
  isConnected,
  isHost,
  enabled = true,
  deviceIndex,
  totalDevices,
  getServerNow,
  syncMusicBeatEnergyRef,
}: UseLightShowOptions) {
  const [config, setConfig] = useState<LightShowConfig>(DEFAULT_LIGHT_SHOW_CONFIG);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [currentTorchOn, setCurrentTorchOn] = useState(false);

  const configRef = useRef<LightShowConfig>(DEFAULT_LIGHT_SHOW_CONFIG);
  const enabledRef = useRef<boolean>(enabled);
  enabledRef.current = enabled;
  const currentColorRef = useRef<string>('#0F172A');
  const displayNodesRef = useRef<Set<HTMLElement>>(new Set());
  const remoteBeatEnergyRef = useRef<number>(0);
  const localMicEnergyRef = useRef<number>(0);

  const applyColorToNodes = useCallback((color: string) => {
    currentColorRef.current = color;
    displayNodesRef.current.forEach((node) => {
      node.style.backgroundColor = color;
    });
  }, []);

  const registerDisplayNode = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    displayNodesRef.current.add(node);
    node.style.backgroundColor =
      enabledRef.current && configRef.current.active ? currentColorRef.current : '#0F172A';
    return () => {
      displayNodesRef.current.delete(node);
    };
  }, []);

  // Rear torch camera stream
  const torchStreamRef = useRef<MediaStream | null>(null);
  const torchTrackRef = useRef<MediaStreamTrack | null>(null);
  const lastTorchAppliedRef = useRef<boolean | null>(null);
  const lastTorchToggleAtRef = useRef<number>(0);
  const torchBusyRef = useRef<boolean>(false);

  // Optional Host mic analyser for live concert music reactivity
  const micStreamRef = useRef<MediaStream | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  const effectiveActive = enabled && config.active;
  useWakeLock(effectiveActive);

  const stopTorchHardware = useCallback(() => {
    const track = torchTrackRef.current;
    if (track && lastTorchAppliedRef.current) {
      track
        .applyConstraints({ advanced: [{ torch: false } as MediaTrackConstraintSet] })
        .catch(() => {});
    }
    if (torchStreamRef.current) {
      torchStreamRef.current.getTracks().forEach((t) => t.stop());
      torchStreamRef.current = null;
    }
    torchTrackRef.current = null;
    lastTorchAppliedRef.current = null;
    setCurrentTorchOn(false);
  }, []);

  const ensureTorchHardware = useCallback(async () => {
    if (torchTrackRef.current) return;
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setTorchSupported(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 320 }, height: { ideal: 240 } },
        audio: false,
      });
      const track = stream.getVideoTracks()[0];
      const caps =
        track && typeof track.getCapabilities === 'function'
          ? (track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean })
          : null;
      if (track && caps?.torch) {
        torchStreamRef.current = stream;
        torchTrackRef.current = track;
        setTorchSupported(true);
      } else {
        stream.getTracks().forEach((t) => t.stop());
        setTorchSupported(false);
      }
    } catch {
      setTorchSupported(false);
    }
  }, []);

  const applyTorchState = useCallback((desired: boolean) => {
    const track = torchTrackRef.current;
    if (!track || torchBusyRef.current) return;
    if (lastTorchAppliedRef.current === desired) return;

    const now = performance.now();
    // Rate-limit hardware flash toggles to <= 12 Hz so Android cameras never wedge
    if (now - lastTorchToggleAtRef.current < 80) return;

    torchBusyRef.current = true;
    lastTorchToggleAtRef.current = now;
    lastTorchAppliedRef.current = desired;
    setCurrentTorchOn(desired);

    track
      .applyConstraints({ advanced: [{ torch: desired } as MediaTrackConstraintSet] })
      .catch(() => {})
      .finally(() => {
        torchBusyRef.current = false;
      });
  }, []);

  const stopMicAnalyser = useCallback(() => {
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (micCtxRef.current) {
      micCtxRef.current.close().catch(() => {});
      micCtxRef.current = null;
    }
    micAnalyserRef.current = null;
    localMicEnergyRef.current = 0;
    setMicActive(false);
  }, []);

  const toggleMicReactive = useCallback(async () => {
    if (micActive) {
      stopMicAnalyser();
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const ctx = new Ctx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.65;
      source.connect(analyser);

      micStreamRef.current = stream;
      micCtxRef.current = ctx;
      micAnalyserRef.current = analyser;
      setMicActive(true);
    } catch {
      stopMicAnalyser();
    }
  }, [micActive, stopMicAnalyser]);

  // Acquire or release rear torch when joined, active & torchEnabled
  useEffect(() => {
    if (effectiveActive && config.torchEnabled) {
      void ensureTorchHardware();
    } else {
      stopTorchHardware();
    }
  }, [config.torchEnabled, effectiveActive, ensureTorchHardware, stopTorchHardware]);

  // Stop mic if leaving music reactive mode or exiting show
  useEffect(() => {
    if (!effectiveActive || config.mode !== 'music') {
      stopMicAnalyser();
    }
  }, [config.mode, effectiveActive, stopMicAnalyser]);

  // Cleanly exit fullscreen and hardware when user leaves Light Show
  useEffect(() => {
    if (!enabled) {
      setIsFullscreen(false);
      stopTorchHardware();
      stopMicAnalyser();
      applyColorToNodes('#0F172A');
    }
  }, [applyColorToNodes, enabled, stopMicAnalyser, stopTorchHardware]);

  // Socket listeners
  useEffect(() => {
    if (!socket) return;

    const handleState = (payload?: { config?: LightShowConfig }) => {
      if (!payload?.config) return;
      const next = payload.config;
      configRef.current = next;
      setConfig(next);
      if (!next.active) {
        setIsFullscreen(false);
        applyColorToNodes('#0F172A');
      }
    };

    const handleBeat = (payload?: { energy?: number }) => {
      if (typeof payload?.energy === 'number') {
        remoteBeatEnergyRef.current = Math.max(0, Math.min(1, payload.energy));
      }
    };

    socket.on('lightshow:state', handleState);
    socket.on('lightshow:beat', handleBeat);

    if (isConnected) {
      socket.emit('lightshow:sync_request');
    }

    return () => {
      socket.off('lightshow:state', handleState);
      socket.off('lightshow:beat', handleBeat);
    };
  }, [applyColorToNodes, isConnected, socket]);

  // Zero-re-render deterministic 60fps animation loop directly driving display DOM nodes + rear torch
  useEffect(() => {
    if (!effectiveActive) {
      applyColorToNodes('#0F172A');
      setCurrentTorchOn(false);
      return;
    }

    let rafId: number | null = null;
    let lastBeatBroadcastAt = 0;
    const micFreq = new Uint8Array(128);

    const tick = (nowPerf: number) => {
      rafId = requestAnimationFrame(tick);

      const cfg = configRef.current;
      let energy = 0;

      if (cfg.mode === 'music') {
        if (micAnalyserRef.current) {
          micAnalyserRef.current.getByteFrequencyData(micFreq);
          let sum = 0;
          for (let i = 0; i < 16; i += 1) sum += micFreq[i];
          localMicEnergyRef.current = Math.min(1, sum / (16 * 175));
        }

        const localMusic = Math.max(syncMusicBeatEnergyRef.current, localMicEnergyRef.current);
        if (isHost) {
          energy = localMusic;
          if (socket && socket.connected && nowPerf - lastBeatBroadcastAt >= 65) {
            lastBeatBroadcastAt = nowPerf;
            socket.emit('lightshow:beat', { energy });
          }
        } else {
          energy = Math.max(localMusic, remoteBeatEnergyRef.current);
          remoteBeatEnergyRef.current = Math.max(0, remoteBeatEnergyRef.current - 0.04);
        }
      }

      const frame = evaluateLightFrame(cfg, getServerNow(), deviceIndex, totalDevices, energy);
      if (frame.backgroundColor !== currentColorRef.current) {
        applyColorToNodes(frame.backgroundColor);
      }

      if (cfg.torchEnabled) {
        applyTorchState(frame.torchOn);
      } else if (lastTorchAppliedRef.current) {
        applyTorchState(false);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [
    applyColorToNodes,
    applyTorchState,
    deviceIndex,
    effectiveActive,
    getServerNow,
    isHost,
    socket,
    syncMusicBeatEnergyRef,
    totalDevices,
  ]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopTorchHardware();
      stopMicAnalyser();
    };
  }, [stopMicAnalyser, stopTorchHardware]);

  const updateConfig = useCallback(
    (patch: Partial<LightShowConfig>) => {
      if (!isHost) return;
      const merged: LightShowConfig = {
        ...configRef.current,
        ...patch,
      };
      configRef.current = merged;
      setConfig(merged);
      if (socket && socket.connected) {
        socket.emit('lightshow:update', merged);
      }
    },
    [isHost, socket]
  );

  return {
    config,
    isFullscreen,
    setIsFullscreen,
    micActive,
    torchSupported,
    currentTorchOn,
    registerDisplayNode,
    updateConfig,
    toggleMicReactive,
  };
}
