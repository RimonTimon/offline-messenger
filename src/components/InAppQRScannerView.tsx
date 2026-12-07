import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  AlertCircle,
  ArrowLeft,
  Camera,
  Flashlight,
  FlashlightOff,
  Keyboard,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { ScannedHostTarget } from '../types';
import { parseScannedHostUrl } from '../utils/networkUrl';

interface InAppQRScannerViewProps {
  isConnecting: boolean;
  connectionError: string | null;
  lastScannedUrl: string | null;
  onScanTarget: (target: ScannedHostTarget) => void;
  onClearError: () => void;
  onBackToRoles: () => void;
}

interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

export const InAppQRScannerView: React.FC<InAppQRScannerViewProps> = ({
  isConnecting,
  connectionError,
  lastScannedUrl,
  onScanTarget,
  onClearError,
  onBackToRoles,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const scanLockedRef = useRef(false);

  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [showManualEntry, setShowManualEntry] = useState(false);
  const [manualUrl, setManualUrl] = useState(lastScannedUrl || '');
  const [cameraAttempt, setCameraAttempt] = useState(0);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  const handleDecodedPayload = useCallback(
    (rawValue: string) => {
      if (scanLockedRef.current || isConnecting) return;
      const parsed = parseScannedHostUrl(rawValue);
      if (!parsed.target) {
        setScanError(parsed.error || 'Invalid QR code.');
        return;
      }
      scanLockedRef.current = true;
      setScanError(null);
      onClearError();
      stopCamera();
      onScanTarget(parsed.target);
    },
    [isConnecting, onClearError, onScanTarget, stopCamera]
  );

  // Release scan lock if connection fails so user can retry immediately
  useEffect(() => {
    if (!isConnecting && connectionError) {
      scanLockedRef.current = false;
      setCameraAttempt((n) => n + 1);
    }
  }, [connectionError, isConnecting]);

  // Start rear camera & continuous offline QR scanning loop (BarcodeDetector + jsQR fallback)
  useEffect(() => {
    if (isConnecting || showManualEntry) {
      stopCamera();
      return;
    }

    let cancelled = false;
    scanLockedRef.current = false;
    setCameraError(null);
    setCameraReady(false);

    const startScanner = async () => {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        if (!cancelled) {
          setCameraError('Camera access is unavailable on this device. Use manual Host address below.');
        }
        return;
      }

      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
      } catch {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        } catch (err) {
          if (!cancelled) {
            const name = err instanceof DOMException ? err.name : '';
            setCameraError(
              name === 'NotAllowedError' || name === 'PermissionDeniedError'
                ? 'Camera permission denied. Allow camera access or enter the Host address manually.'
                : 'Could not open camera. Check permissions or enter the Host address manually.'
            );
          }
          return;
        }
      }

      if (cancelled) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
        try {
          const caps = videoTrack.getCapabilities() as MediaTrackCapabilities & { torch?: boolean };
          setTorchSupported(Boolean(caps?.torch));
        } catch {
          setTorchSupported(false);
        }
      }

      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      try {
        await video.play();
      } catch {
        // Autoplay handled by muted + playsInline
      }
      if (cancelled) return;
      setCameraReady(true);

      // Prefer native BarcodeDetector if available, always with pure-JS jsQR offline fallback
      let nativeDetector: BarcodeDetectorLike | null = null;
      const win = window as unknown as { BarcodeDetector?: BarcodeDetectorCtor };
      if (typeof win.BarcodeDetector === 'function') {
        try {
          nativeDetector = new win.BarcodeDetector({ formats: ['qr_code'] });
        } catch {
          nativeDetector = null;
        }
      }

      let lastDecodeAt = 0;
      let busy = false;

      const tick = (now: number) => {
        if (cancelled || scanLockedRef.current) return;
        rafRef.current = requestAnimationFrame(tick);

        if (busy || now - lastDecodeAt < 180) return;
        if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
          return;
        }

        lastDecodeAt = now;
        busy = true;

        const runDecode = async () => {
          try {
            if (nativeDetector) {
              try {
                const hits = await nativeDetector.detect(video);
                const first = hits.find((h) => typeof h.rawValue === 'string' && h.rawValue.trim());
                if (first?.rawValue) {
                  handleDecodedPayload(first.rawValue);
                  return;
                }
              } catch {
                // Fall back seamlessly to jsQR canvas decode
                nativeDetector = null;
              }
            }

            const canvas = canvasRef.current;
            if (!canvas) return;
            const maxDim = 640;
            const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
            const w = Math.max(1, Math.round(video.videoWidth * scale));
            const h = Math.max(1, Math.round(video.videoHeight * scale));
            if (canvas.width !== w || canvas.height !== h) {
              canvas.width = w;
              canvas.height = h;
            }
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) return;
            ctx.drawImage(video, 0, 0, w, h);
            const imgData = ctx.getImageData(0, 0, w, h);
            const code = jsQR(imgData.data, w, h, { inversionAttempts: 'dontInvert' });
            if (code?.data) {
              handleDecodedPayload(code.data);
            }
          } finally {
            busy = false;
          }
        };

        void runDecode();
      };

      rafRef.current = requestAnimationFrame(tick);
    };

    void startScanner();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [cameraAttempt, facingMode, handleDecodedPayload, isConnecting, showManualEntry, stopCamera]);

  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      // Ignore unsupported torch constraint
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseScannedHostUrl(manualUrl);
    if (!parsed.target) {
      setScanError(parsed.error || 'Enter a valid Host URL (e.g. https://192.168.43.1:8443).');
      return;
    }
    setScanError(null);
    onClearError();
    onScanTarget(parsed.target);
  };

  const handleReconnectLast = () => {
    if (!lastScannedUrl) return;
    const parsed = parseScannedHostUrl(lastScannedUrl);
    if (!parsed.target) return;
    setScanError(null);
    onClearError();
    stopCamera();
    onScanTarget(parsed.target);
  };

  const activeError = connectionError || scanError;

  return (
    <div className="h-[100dvh] w-full bg-[#0B111A] text-white flex flex-col overflow-hidden">
      {/* Top Bar */}
      <header className="shrink-0 pt-[env(safe-area-inset-top)] bg-[#0B111A]/95 border-b border-white/10 z-20">
        <div className="h-14 px-3 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onBackToRoles();
            }}
            className="h-10 px-2.5 rounded-full hover:bg-white/10 active:bg-white/15 text-white flex items-center gap-1.5 text-sm font-medium transition-colors"
            aria-label="Back to role selection"
          >
            <ArrowLeft className="w-4 h-4" strokeWidth={1.9} />
            <span>Back</span>
          </button>

          <h1 className="text-[16px] font-semibold tracking-tight text-white truncate">
            Scan Host QR
          </h1>

          <div className="flex items-center gap-1">
            {!showManualEntry && torchSupported && (
              <button
                type="button"
                onClick={() => void handleToggleTorch()}
                className={`w-10 h-10 rounded-full flex items-center justify-center transition-colors ${
                  torchOn ? 'bg-[#007AFF] text-white' : 'hover:bg-white/10 text-white/85'
                }`}
                aria-label={torchOn ? 'Turn off flashlight' : 'Turn on flashlight'}
                title={torchOn ? 'Flashlight Off' : 'Flashlight On'}
              >
                {torchOn ? <FlashlightOff className="w-4 h-4" strokeWidth={1.85} /> : <Flashlight className="w-4 h-4" strokeWidth={1.85} />}
              </button>
            )}

            {!showManualEntry && (
              <button
                type="button"
                onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
                className="w-10 h-10 rounded-full hover:bg-white/10 text-white/85 flex items-center justify-center transition-colors"
                aria-label="Switch camera"
                title="Switch Camera"
              >
                <RefreshCw className="w-4 h-4" strokeWidth={1.85} />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Scanner Area */}
      <div className="relative flex-1 min-h-0 flex items-center justify-center overflow-hidden bg-black">
        {!showManualEntry ? (
          <>
            <video
              ref={videoRef}
              autoPlay
              muted
              playsInline
              className="w-full h-full object-cover"
            />
            <canvas ref={canvasRef} className="hidden" />

            {/* Viewfinder Frame */}
            {cameraReady && !isConnecting && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6">
                <div className="relative w-64 h-64 sm:w-72 sm:h-72">
                  <span className="absolute top-0 left-0 w-9 h-9 border-t-[3px] border-l-[3px] border-[#3B96FF] rounded-tl-2xl" />
                  <span className="absolute top-0 right-0 w-9 h-9 border-t-[3px] border-r-[3px] border-[#3B96FF] rounded-tr-2xl" />
                  <span className="absolute bottom-0 left-0 w-9 h-9 border-b-[3px] border-l-[3px] border-[#3B96FF] rounded-bl-2xl" />
                  <span className="absolute bottom-0 right-0 w-9 h-9 border-b-[3px] border-r-[3px] border-[#3B96FF] rounded-br-2xl" />
                  <div className="absolute inset-x-4 top-1/2 h-[2px] bg-[#3B96FF]/85 shadow-[0_0_12px_rgba(0,122,255,0.9)] animate-pulse" />
                </div>
              </div>
            )}

            {/* Loading Camera */}
            {!cameraReady && !cameraError && !isConnecting && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#0B111A] px-6 text-center">
                <Loader2 className="w-7 h-7 text-[#3B96FF] animate-spin" />
                <p className="text-sm text-white/80">Opening camera...</p>
              </div>
            )}

            {/* Camera Error Fallback */}
            {cameraError && !isConnecting && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#0B111A] px-6 text-center">
                <div className="w-12 h-12 rounded-2xl bg-white/10 text-amber-400 flex items-center justify-center">
                  <Camera className="w-6 h-6" strokeWidth={1.85} />
                </div>
                <p className="text-sm text-white/90 max-w-xs leading-relaxed">{cameraError}</p>
                <button
                  type="button"
                  onClick={() => setCameraAttempt((n) => n + 1)}
                  className="mt-1 h-10 px-4 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-semibold transition-colors"
                >
                  Retry Camera
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="w-full max-w-sm px-5">
            <form
              onSubmit={handleManualSubmit}
              className="rounded-3xl bg-[#111926] border border-[#1F2D40] p-5 shadow-xl"
            >
              <h2 className="text-base font-semibold text-white">Host Address</h2>

              <input
                type="text"
                value={manualUrl}
                onChange={(e) => {
                  setManualUrl(e.target.value);
                  setScanError(null);
                  onClearError();
                }}
                placeholder="https://192.168.43.1:8443"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="mt-4 w-full h-11 px-3.5 rounded-xl bg-[#0B111A] border border-white/15 text-sm font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-[#007AFF]"
              />

              <button
                type="submit"
                disabled={isConnecting || !manualUrl.trim()}
                className="mt-4 w-full h-11 rounded-xl bg-[#007AFF] hover:bg-[#0063D1] disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2 shadow-sm shadow-[#007AFF]/25 transition-colors"
              >
                {isConnecting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Connecting...</span>
                  </>
                ) : (
                  <span>Connect to Host</span>
                )}
              </button>
            </form>
          </div>
        )}

        {/* Connecting Overlay */}
        {isConnecting && (
          <div className="absolute inset-0 z-30 bg-[#0B111A]/90 backdrop-blur-xs flex flex-col items-center justify-center px-6 text-center">
            <Loader2 className="w-8 h-8 text-[#3B96FF] animate-spin mb-3" />
            <p className="text-[15px] font-semibold text-white">Connecting to Host...</p>
            <p className="mt-1 text-xs text-slate-300">
              Routing through local Wi-Fi Hotspot
            </p>
          </div>
        )}
      </div>

      {/* Bottom Helper & Error Drawer */}
      <footer className="shrink-0 bg-[#0B111A] border-t border-white/10 px-4 pt-3.5 pb-[max(20px,env(safe-area-inset-bottom))] space-y-2.5 z-20">
        {activeError && (
          <div
            role="alert"
            className="rounded-xl bg-red-500/15 border border-red-400/30 px-3.5 py-2.5 flex items-start gap-2 text-xs text-red-200 leading-relaxed"
          >
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <span>{activeError}</span>
          </div>
        )}

        <div className="flex items-center gap-2 pt-0.5">
          {lastScannedUrl && (
            <button
              type="button"
              disabled={isConnecting}
              onClick={handleReconnectLast}
              className="flex-1 h-10 px-3 rounded-xl bg-[#007AFF] hover:bg-[#0063D1] disabled:opacity-50 text-white text-xs font-semibold truncate transition-colors"
              title={lastScannedUrl}
            >
              Reconnect ({lastScannedUrl.replace(/^https?:\/\//, '')})
            </button>
          )}

          <button
            type="button"
            disabled={isConnecting}
            onClick={() => {
              setScanError(null);
              onClearError();
              setShowManualEntry((v) => !v);
            }}
            className={`${
              lastScannedUrl ? 'shrink-0 px-3.5' : 'flex-1'
            } h-10 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors`}
          >
            {showManualEntry ? (
              <>
                <Camera className="w-3.5 h-3.5" strokeWidth={1.85} />
                <span>Use Camera</span>
              </>
            ) : (
              <>
                <Keyboard className="w-3.5 h-3.5" strokeWidth={1.85} />
                <span>Enter Address</span>
              </>
            )}
          </button>
        </div>
      </footer>
    </div>
  );
};
