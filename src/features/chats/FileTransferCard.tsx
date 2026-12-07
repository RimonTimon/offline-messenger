import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Cpu,
  Download,
  FileArchive,
  FileText,
  Film,
  Image as ImageIcon,
  Loader2,
  Map,
  Pause,
  Play,
} from 'lucide-react';
import { downloadFileToConfiguredDirectory } from '../../services/downloadManager';
import { storageService } from '../../services/storage';
import { FileCategory, FileTransfer } from '../../types';

interface FileTransferCardProps {
  transfer: FileTransfer;
  isSent: boolean;
  selfId?: string;
  mediaBaseUrl?: string | null;
  onTogglePause: (transferId: string) => void;
  onDownloadComplete?: (result: {
    ok: boolean;
    directoryLabel: string;
    filename: string;
  }) => void;
}

const CATEGORY_ICONS: Record<FileCategory, React.ComponentType<{ className?: string }>> = {
  archive: FileArchive,
  video: Film,
  map: Map,
  document: FileText,
  firmware: Cpu,
  image: ImageIcon,
};

export const FileTransferCard: React.FC<FileTransferCardProps> = ({
  transfer,
  isSent,
  selfId,
  mediaBaseUrl,
  onTogglePause,
  onDownloadComplete,
}) => {
  const [downloaded, setDownloaded] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [saveProgress, setSaveProgress] = useState<number | null>(null);
  const [missingLocally, setMissingLocally] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  const Icon = CATEGORY_ICONS[transfer.category] || FileText;
  const pct =
    transfer.status === 'completed'
      ? 100
      : Math.min(99, Math.round((transfer.transferredMB / Math.max(transfer.sizeMB, 0.01)) * 100));

  useEffect(() => {
    if (transfer.downloadUrl) {
      setMissingLocally(false);
    }
  }, [transfer.downloadUrl]);

  useEffect(() => {
    let cancelled = false;
    if (transfer.status !== 'completed' || transfer.downloadUrl) {
      return;
    }
    // Lightweight key-only existence check — never loads a 100MB+ blob into RAM just to render the card
    void storageService.hasFileBlob(transfer.id).then((exists) => {
      if (cancelled) return;
      setMissingLocally(!exists);
    });
    return () => {
      cancelled = true;
    };
  }, [transfer.downloadUrl, transfer.id, transfer.status]);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const formatSize = (mb: number) => {
    if (mb >= 1000) return `${(mb / 1024).toFixed(2)} GB`;
    if (mb >= 100) return `${mb.toFixed(0)} MB`;
    if (mb < 1) return `${Math.max(1, Math.round(mb * 1024))} KB`;
    return `${mb.toFixed(1)} MB`;
  };

  const resolveDownloadHref = (rawUrl: string): string => {
    if (!rawUrl) return '';
    if (rawUrl.startsWith('blob:') || rawUrl.startsWith('data:')) return rawUrl;
    let resolved = rawUrl;
    if (rawUrl.startsWith('/') && mediaBaseUrl) {
      resolved = `${mediaBaseUrl.replace(/\/+$/, '')}${rawUrl}`;
    }
    if (resolved.includes('/api/files/download/') && selfId && !resolved.includes('deviceId=')) {
      resolved += `${resolved.includes('?') ? '&' : '?'}deviceId=${encodeURIComponent(selfId)}`;
    }
    return resolved;
  };

  const handleDownloadClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isDownloading) return;

    setIsDownloading(true);
    setSaveProgress(null);
    try {
      const url = resolveDownloadHref(transfer.downloadUrl || '');
      let directBlob: Blob | undefined;

      if (!url) {
        const record = await storageService.loadFileBlob(transfer.id);
        if (record?.blob && record.blob.size > 0) {
          directBlob = record.blob;
          setMissingLocally(false);
        } else {
          setMissingLocally(true);
          onDownloadComplete?.({
            ok: false,
            directoryLabel: 'Downloads',
            filename: transfer.name,
          });
          return;
        }
      }

      const result = await downloadFileToConfiguredDirectory(
        url,
        transfer.name,
        transfer.mimeType || 'application/octet-stream',
        {
          blob: directBlob,
          expectedSizeBytes: transfer.sizeBytes,
          onProgress: (p) => setSaveProgress(p),
        }
      );
      if (result.ok) {
        setDownloaded(true);
        if (resetTimerRef.current !== null) {
          window.clearTimeout(resetTimerRef.current);
        }
        resetTimerRef.current = window.setTimeout(() => {
          setDownloaded(false);
        }, 2400);
      }
      onDownloadComplete?.({
        ok: result.ok,
        directoryLabel: result.directoryLabel,
        filename: transfer.name,
      });
    } finally {
      setIsDownloading(false);
      setSaveProgress(null);
    }
  };

  return (
    <div
      className={`w-[248px] sm:w-[290px] rounded-2xl p-3 ${
        isSent
          ? 'bg-[#007AFF] text-white shadow-[0_4px_14px_rgba(0,122,255,0.24)]'
          : 'bg-white dark:bg-[#1A2536] border border-[#E5E9F0] dark:border-[#24344A] text-[#0F172A] dark:text-[#F1F5F9] shadow-[0_2px_8px_rgba(15,23,42,0.05)]'
      }`}
    >
      <div className="flex items-center gap-3">
        <div
          className={`w-10 h-10 rounded-xl shrink-0 flex items-center justify-center ${
            isSent
              ? 'bg-white/20 text-white'
              : 'bg-[#EBF4FF] dark:bg-[#122944] text-[#007AFF] dark:text-[#4DA3FF]'
          }`}
        >
          <Icon className="w-5 h-5" />
        </div>

        <div className="flex-1 min-w-0">
          <p
            className={`text-[13.5px] font-semibold truncate ${
              isSent ? 'text-white' : 'text-[#0F172A] dark:text-[#F1F5F9]'
            }`}
            title={transfer.name}
          >
            {transfer.name}
          </p>
          <div
            className={`mt-0.5 flex items-center gap-1.5 text-[11.5px] tabular-nums ${
              isSent ? 'text-white/80' : 'text-[#64748B] dark:text-[#94A3B8]'
            }`}
          >
            <span>
              {transfer.status === 'completed'
                ? formatSize(transfer.sizeMB)
                : `${formatSize(transfer.transferredMB)} / ${formatSize(transfer.sizeMB)}`}
            </span>
            {transfer.status === 'transferring' && transfer.speedMBps > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>{transfer.speedMBps.toFixed(1)} MB/s</span>
              </>
            )}
            {transfer.status === 'paused' && (
              <>
                <span aria-hidden="true">·</span>
                <span>Paused</span>
              </>
            )}
            {transfer.status === 'completed' && !missingLocally && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  {isDownloading
                    ? saveProgress !== null
                      ? `Saving ${saveProgress}%`
                      : 'Saving...'
                    : downloaded
                      ? 'Saved'
                      : 'Tap to save'}
                </span>
              </>
            )}
          </div>
        </div>

        {transfer.status !== 'completed' ? (
          <button
            type="button"
            onClick={() => onTogglePause(transfer.id)}
            className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-colors ${
              isSent
                ? 'bg-white/20 hover:bg-white/30 text-white'
                : 'bg-[#EFF2F7] dark:bg-[#111926] hover:bg-[#E5E9F0] text-[#0F172A] dark:text-[#F1F5F9]'
            }`}
            aria-label={transfer.status === 'paused' ? 'Resume transfer' : 'Pause transfer'}
          >
            {transfer.status === 'paused' ? (
              <Play className="w-4 h-4 fill-current ml-0.5" />
            ) : (
              <Pause className="w-4 h-4 fill-current" />
            )}
          </button>
        ) : !missingLocally ? (
          <button
            type="button"
            onClick={(e) => void handleDownloadClick(e)}
            disabled={isDownloading}
            className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-all active:scale-95 disabled:opacity-75 ${
              isSent
                ? 'preserve-white bg-white text-[#007AFF] hover:bg-white/90 shadow-xs'
                : 'bg-[#007AFF] text-white hover:bg-[#0063D1] shadow-xs'
            }`}
            aria-label={`Download ${transfer.name}`}
            title={downloaded ? 'Saved — tap to download again' : `Download ${transfer.name}`}
          >
            {isDownloading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : downloaded ? (
              <Check className="w-4 h-4" strokeWidth={2.4} />
            ) : (
              <Download className="w-4 h-4" strokeWidth={2.2} />
            )}
          </button>
        ) : (
          <span
            className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
              isSent ? 'bg-white/20 text-white/80' : 'bg-[#EFF2F7] dark:bg-[#111926] text-[#94A3B8]'
            }`}
            title="File cache cleared on this device"
          >
            <Check className="w-4 h-4" />
          </span>
        )}
      </div>

      {transfer.status !== 'completed' && (
        <div className="mt-2.5 flex items-center gap-2">
          <div
            className={`flex-1 h-1.5 rounded-full overflow-hidden ${
              isSent ? 'bg-black/20' : 'bg-[#E5E9F0] dark:bg-[#111926]'
            }`}
          >
            <div
              className={`h-full rounded-full transition-all duration-200 ${
                isSent ? 'preserve-white bg-white' : 'bg-[#007AFF]'
              }`}
              style={{ width: `${pct}%` }}
            />
          </div>
          <span
            className={`text-[11px] font-medium tabular-nums w-8 text-right ${
              isSent ? 'text-white/85' : 'text-[#475569] dark:text-[#94A3B8]'
            }`}
          >
            {pct}%
          </span>
        </div>
      )}
    </div>
  );
};
