import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { VoiceNote } from '../../types';
import { base64ToAudioUrl } from '../../utils/audioRecorder';

interface VoiceMessagePlayerProps {
  voiceNote: VoiceNote;
  isSent: boolean;
  autoPlay?: boolean;
}

export const VoiceMessagePlayer: React.FC<VoiceMessagePlayerProps> = ({
  voiceNote,
  isSent,
  autoPlay = false,
}) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(voiceNote.audioUrl ?? null);
  const [duration, setDuration] = useState(voiceNote.durationSec);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const autoPlayedRef = useRef(false);

  useEffect(() => {
    if (voiceNote.audioUrl) {
      setResolvedUrl(voiceNote.audioUrl);
      return;
    }
    if (voiceNote.audioBase64) {
      const url = base64ToAudioUrl(voiceNote.audioBase64, voiceNote.mimeType);
      setResolvedUrl(url);
      return () => URL.revokeObjectURL(url);
    }
  }, [voiceNote.audioUrl, voiceNote.audioBase64, voiceNote.mimeType]);

  useEffect(() => {
    if (!autoPlay || autoPlayedRef.current || !resolvedUrl || !audioRef.current) return;
    autoPlayedRef.current = true;
    audioRef.current.play().catch(() => {});
  }, [autoPlay, resolvedUrl]);

  const toggle = () => {
    const el = audioRef.current;
    if (!el || !resolvedUrl) return;
    if (el.paused) el.play().catch(() => {});
    else el.pause();
  };

  const sec = isPlaying ? Math.floor(progress * duration) : Math.max(1, Math.round(duration));
  const label = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

  return (
    <div className="w-[216px] sm:w-[248px]">
      {resolvedUrl && (
        <audio
          ref={audioRef}
          src={resolvedUrl}
          preload="metadata"
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => {
            setIsPlaying(false);
            setProgress(0);
          }}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setDuration(d);
          }}
          onTimeUpdate={(e) => {
            const el = e.currentTarget;
            if (el.duration > 0 && Number.isFinite(el.duration)) {
              setProgress(el.currentTime / el.duration);
            }
          }}
        />
      )}

      <div className="flex items-center gap-2.5">
        <button
          type="button"
          onClick={toggle}
          disabled={!resolvedUrl}
          className={`w-9 h-9 rounded-full shrink-0 flex items-center justify-center disabled:opacity-40 transition-colors ${
            isSent
              ? 'preserve-white bg-white text-[#007AFF] hover:bg-white/90'
              : 'bg-[#007AFF] text-white hover:bg-[#0063D1]'
          }`}
          aria-label={isPlaying ? 'Pause voice message' : 'Play voice message'}
        >
          {isPlaying ? (
            <Pause className="w-4 h-4 fill-current" />
          ) : (
            <Play className="w-4 h-4 fill-current ml-0.5" />
          )}
        </button>

        <div className="flex-1 min-w-0 flex items-center gap-[2.5px] h-7">
          {voiceNote.waveform.map((amp, idx) => {
            const played = isPlaying ? idx / voiceNote.waveform.length <= progress : false;
            const h = Math.max(4, Math.round(amp * 22));
            return (
              <span
                key={idx}
                style={{ height: `${h}px` }}
                className={`flex-1 rounded-full transition-colors ${
                  played
                    ? isSent
                      ? 'preserve-white bg-white'
                      : 'bg-[#007AFF]'
                    : isSent
                      ? 'bg-white/40'
                      : 'bg-[#CBD5E1] dark:bg-[#334155]'
                }`}
              />
            );
          })}
        </div>

        <span
          className={`text-xs font-medium tabular-nums shrink-0 ${
            isSent ? 'text-white/90' : 'text-[#475569] dark:text-[#94A3B8]'
          }`}
        >
          {label}
        </span>
      </div>
    </div>
  );
};
