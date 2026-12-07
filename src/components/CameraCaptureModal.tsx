import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Camera, RotateCcw, SendHorizontal, SwitchCamera, Upload, X } from 'lucide-react';
import { acquireCameraStream, getActiveVideoDeviceId } from '../utils/cameraSwitch';
import { compressChatPhoto } from '../utils/imageCompress';

interface CameraCaptureModalProps {
  isOpen: boolean;
  onCaptureSend: (imageDataUrl: string, imageName: string, caption?: string) => void;
  onClose: () => void;
}

export const CameraCaptureModal: React.FC<CameraCaptureModalProps> = ({
  isOpen,
  onCaptureSend,
  onClose,
}) => {
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [capturedUrl, setCapturedUrl] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const activeDeviceIdRef = useRef<string | undefined>(undefined);
  const openSeqRef = useRef(0);
  const fallbackInputRef = useRef<HTMLInputElement | null>(null);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startCamera = useCallback(
    async (mode: 'environment' | 'user') => {
      const seq = ++openSeqRef.current;
      const excludeDeviceId = activeDeviceIdRef.current;
      stopStream();
      setCameraError(null);
      setIsStarting(true);

      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        setIsStarting(false);
        setCameraError('Live camera requires HTTPS. Use the native camera button below.');
        return;
      }

      try {
        const stream = await acquireCameraStream(mode, {
          audio: false,
          videoConstraints: { width: { ideal: 1280 }, height: { ideal: 960 } },
          excludeDeviceId,
        });
        if (openSeqRef.current !== seq) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        activeDeviceIdRef.current = getActiveVideoDeviceId(stream);
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch (err) {
        if (openSeqRef.current !== seq) return;
        const msg =
          err instanceof Error && err.message
            ? err.message
            : 'Camera permission denied or unavailable.';
        setCameraError(msg);
      } finally {
        if (openSeqRef.current === seq) {
          setIsStarting(false);
        }
      }
    },
    [stopStream]
  );

  useEffect(() => {
    if (!isOpen) {
      openSeqRef.current += 1;
      activeDeviceIdRef.current = undefined;
      stopStream();
      setCapturedUrl(null);
      setCaption('');
      setCameraError(null);
      return;
    }

    if (!capturedUrl) {
      void startCamera(facingMode);
    }

    return () => {
      openSeqRef.current += 1;
      stopStream();
    };
  }, [isOpen, facingMode, capturedUrl, startCamera, stopStream]);

  if (!isOpen) return null;

  const handleSnap = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;

    const maxDim = 1280;
    let width = video.videoWidth;
    let height = video.videoHeight;
    if (width > maxDim || height > maxDim) {
      const scale = Math.min(maxDim / width, maxDim / height);
      width = Math.round(width * scale);
      height = Math.round(height * scale);
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (facingMode === 'user') {
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
    stopStream();
    setCapturedUrl(dataUrl);
  };

  const handleNativeCameraPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await compressChatPhoto(file);
      stopStream();
      setCapturedUrl(dataUrl);
      setCameraError(null);
    } catch {
      setCameraError('Could not process that photo.');
    }
  };

  const handleSend = () => {
    if (!capturedUrl) return;
    onCaptureSend(capturedUrl, `camera_${Date.now()}.jpg`, caption.trim() || undefined);
    setCapturedUrl(null);
    setCaption('');
    onClose();
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.14 }}
      className="fixed inset-0 z-50 bg-black/95 backdrop-blur-md flex flex-col"
      role="dialog"
      aria-modal="true"
      aria-label="Take a photo"
    >
      <input
        ref={fallbackInputRef}
        type="file"
        accept="image/*"
        capture={facingMode}
        className="hidden"
        onChange={(e) => void handleNativeCameraPick(e)}
      />

      {/* Top Bar */}
      <div className="shrink-0 pt-[env(safe-area-inset-top)] z-10">
        <div className="h-14 px-4 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              stopStream();
              onClose();
            }}
            className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/15 text-white flex items-center justify-center transition-colors"
            aria-label="Close camera"
          >
            <X className="w-5 h-5" strokeWidth={1.85} />
          </button>

          <span className="text-sm font-semibold text-white">
            {capturedUrl ? 'Preview' : 'Camera'}
          </span>

          {!capturedUrl ? (
            <button
              type="button"
              disabled={isStarting}
              onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
              className="h-9 px-3 rounded-full bg-white/15 hover:bg-white/25 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              aria-label={facingMode === 'user' ? 'Switch to back camera' : 'Switch to front camera'}
              title={facingMode === 'user' ? 'Switch to Back Camera' : 'Switch to Front Camera'}
            >
              <SwitchCamera className="w-4 h-4" strokeWidth={1.85} />
              <span>{facingMode === 'user' ? 'Front' : 'Back'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setCapturedUrl(null);
                setCaption('');
              }}
              className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/15 text-white flex items-center justify-center transition-colors"
              aria-label="Retake photo"
              title="Retake"
            >
              <RotateCcw className="w-4 h-4" strokeWidth={1.85} />
            </button>
          )}
        </div>
      </div>

      {/* Main Viewfinder / Captured Preview */}
      <div className="flex-1 min-h-0 flex items-center justify-center px-3 py-2 overflow-hidden">
        {capturedUrl ? (
          <img
            src={capturedUrl}
            alt="Captured preview"
            className="max-h-full max-w-full object-contain rounded-2xl shadow-2xl"
          />
        ) : cameraError ? (
          <div className="w-full max-w-sm rounded-3xl bg-[#131B24] p-6 text-center space-y-4">
            <div className="w-14 h-14 mx-auto rounded-full bg-[#0A84FF]/15 text-[#5EB5F7] flex items-center justify-center">
              <Camera className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-semibold text-white">Camera Unavailable</p>
              <p className="text-xs text-slate-400 leading-relaxed">{cameraError}</p>
            </div>
            <button
              type="button"
              onClick={() => fallbackInputRef.current?.click()}
              className="w-full h-11 rounded-full bg-[#0A84FF] hover:bg-[#0073E6] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
            >
              <Upload className="w-4 h-4" />
              <span>Open Device Camera</span>
            </button>
          </div>
        ) : (
          <div className="relative w-full max-w-2xl h-full max-h-[72dvh] rounded-3xl overflow-hidden bg-[#0B0E14] flex items-center justify-center">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-cover ${facingMode === 'user' ? 'scale-x-[-1]' : ''}`}
            />
            {isStarting && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/50">
                <div className="w-8 h-8 rounded-full border-2 border-white/25 border-t-[#0A84FF] animate-spin" />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Controls */}
      <div className="shrink-0 px-4 pt-3 pb-[max(20px,env(safe-area-inset-bottom))]">
        {capturedUrl ? (
          <div className="max-w-lg mx-auto flex items-center gap-2">
            <input
              type="text"
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder="Add a caption..."
              className="flex-1 min-w-0 h-11 px-4 rounded-full bg-[#1C1D22] text-sm text-white placeholder:text-neutral-400 focus:outline-none focus:ring-1 focus:ring-[#0A84FF]"
            />
            <button
              type="button"
              onClick={handleSend}
              className="h-11 px-5 rounded-full bg-[#0A84FF] hover:bg-[#0073E6] text-white text-sm font-semibold inline-flex items-center gap-2 shrink-0 transition-colors"
            >
              <SendHorizontal className="w-4 h-4" />
              <span>Send</span>
            </button>
          </div>
        ) : (
          <div className="max-w-lg mx-auto flex items-center justify-center gap-8">
            <button
              type="button"
              onClick={() => fallbackInputRef.current?.click()}
              className="w-11 h-11 rounded-full bg-white/10 hover:bg-white/15 text-slate-200 flex items-center justify-center transition-colors"
              aria-label="Use device camera"
              title="Native Camera"
            >
              <Upload className="w-5 h-5" />
            </button>

            <button
              type="button"
              disabled={Boolean(cameraError) || isStarting}
              onClick={handleSnap}
              className="w-[72px] h-[72px] rounded-full border-4 border-white/90 p-1.5 disabled:opacity-35 active:scale-95 transition-transform flex items-center justify-center"
              aria-label="Capture photo"
            >
              <span className="w-full h-full rounded-full bg-white" />
            </button>

            <button
              type="button"
              disabled={isStarting}
              onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
              className="w-11 h-11 rounded-full bg-white/10 hover:bg-white/15 disabled:opacity-40 text-slate-200 flex items-center justify-center transition-colors"
              aria-label={facingMode === 'user' ? 'Switch to back camera' : 'Switch to front camera'}
              title={facingMode === 'user' ? 'Switch to Back Camera' : 'Switch to Front Camera'}
            >
              <SwitchCamera className="w-5 h-5" />
            </button>
          </div>
        )}
      </div>
    </motion.div>
  );
};
