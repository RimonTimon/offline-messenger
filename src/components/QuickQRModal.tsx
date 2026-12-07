import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import QRCode from 'qrcode';
import { Check, Copy, Power, RefreshCw, Server, X } from 'lucide-react';
import { copyTextToClipboard } from '../services/localServerBridge';
import { NetworkInfo } from '../types';
import { resolveShareUrl } from '../utils/networkUrl';
import { AppLogo } from './AppLogo';

interface QuickQRModalProps {
  isOpen: boolean;
  networkInfo: NetworkInfo;
  localServerRunning: boolean;
  isTogglingServer: boolean;
  isRefreshingIp: boolean;
  onStartServer: () => void;
  onRefreshIp: () => void;
  onClose: () => void;
}

export const QuickQRModal: React.FC<QuickQRModalProps> = ({
  isOpen,
  networkInfo,
  localServerRunning,
  isTogglingServer,
  isRefreshingIp,
  onStartServer,
  onRefreshIp,
  onClose,
}) => {
  const [appQr, setAppQr] = useState('');
  const [copied, setCopied] = useState(false);

  const endpoint = resolveShareUrl(networkInfo);
  const shareUrl = endpoint.url;
  const isIdle = !localServerRunning || endpoint.isIdle;

  useEffect(() => {
    if (!isOpen || isIdle || !shareUrl) {
      setAppQr('');
      return;
    }
    let cancelled = false;

    QRCode.toDataURL(shareUrl, {
      width: 280,
      margin: 2,
      color: { dark: '#0F172A', light: '#FFFFFF' },
    })
      .then((dataUrl) => {
        if (!cancelled) setAppQr(dataUrl);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [isOpen, isIdle, shareUrl]);

  if (!isOpen) return null;

  const handleCopyLink = () => {
    if (!shareUrl) return;
    void copyTextToClipboard(shareUrl);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.16 }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-[#0B111A]/55 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Share Web App QR"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 14 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
        className="w-full sm:max-w-sm max-h-[88dvh] overflow-y-auto custom-scrollbar rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#111926] border-t sm:border border-[#E5E9F0] dark:border-[#1F2D40] px-5 pt-3 sm:pt-5 pb-[max(24px,env(safe-area-inset-bottom))] shadow-[0_24px_60px_rgba(15,23,42,0.22)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1 rounded-full bg-[#CBD5E1] dark:bg-[#334155] mx-auto mb-3.5 sm:hidden" />

        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2.5">
            <AppLogo size={26} />
            <h2 className="text-[16px] font-semibold text-[#0F172A] dark:text-[#F1F5F9] tracking-[-0.01em]">
              Connect QR
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-10 h-10 -mr-1.5 rounded-full hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] flex items-center justify-center transition-colors"
            aria-label="Close QR dialog"
          >
            <X className="w-[18px] h-[18px]" strokeWidth={1.9} />
          </button>
        </div>

        {isIdle ? (
          <div className="flex flex-col items-center py-4">
            <div className="w-16 h-16 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center mb-3.5">
              <Server className="w-7 h-7" strokeWidth={1.85} />
            </div>

            <p className="text-[15px] font-semibold text-[#111827] dark:text-[#E9EDF2]">
              Local Server is Off
            </p>
            <p className="mt-1 text-[12px] font-mono text-[#65676B] dark:text-[#9CA3AF] tabular-nums">
              Default bind: 0.0.0.0:8080
            </p>

            <button
              type="button"
              onClick={onStartServer}
              disabled={isTogglingServer}
              className="mt-5 w-full h-11 px-4 rounded-xl bg-[#007AFF] hover:bg-[#0063D1] active:scale-[0.99] disabled:opacity-60 text-white text-[14px] font-semibold inline-flex items-center justify-center gap-2 shadow-[0_6px_16px_rgba(0,122,255,0.24)] transition-all"
            >
              <Power className="w-4 h-4" strokeWidth={2} />
              <span>{isTogglingServer ? 'Starting & Detecting IP...' : 'Start Local Server'}</span>
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center">
            <div className="w-56 h-56 rounded-2xl bg-white qr-white-surface preserve-white p-3.5 border border-[#E5E9F0] flex items-center justify-center shadow-[0_8px_24px_rgba(15,23,42,0.06)]">
              {appQr ? (
                <img
                  src={appQr}
                  alt="letter QR code"
                  className="w-full h-full object-contain"
                />
              ) : (
                <div className="w-full h-full rounded-xl bg-[#EFF2F7] animate-pulse" />
              )}
            </div>

            <p className="mt-4 text-[12.5px] font-mono font-semibold text-[#007AFF] dark:text-[#4DA3FF] text-center break-all px-2">
              {shareUrl}
            </p>

            <div className="mt-5 w-full flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopyLink}
                className="flex-1 h-11 px-4 rounded-xl bg-[#007AFF] hover:bg-[#0063D1] active:scale-[0.99] text-white text-[13.5px] font-semibold flex items-center justify-center gap-2 shadow-[0_6px_16px_rgba(0,122,255,0.22)] transition-all"
              >
                {copied ? (
                  <>
                    <Check className="w-4 h-4" strokeWidth={2.1} />
                    <span>Copied Link</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" strokeWidth={1.9} />
                    <span>Copy Link</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={onRefreshIp}
                disabled={isRefreshingIp}
                className="w-11 h-11 rounded-xl bg-[#EFF2F7] dark:bg-[#1A2536] hover:bg-[#E2E8F0] dark:hover:bg-[#24344B] disabled:opacity-60 text-[#334155] dark:text-[#CBD5E1] hover:text-[#0F172A] flex items-center justify-center shrink-0 transition-colors"
                aria-label="Refresh detected local IP"
                title="Refresh IP"
              >
                <RefreshCw
                  className={`w-4 h-4 ${
                    isRefreshingIp ? 'animate-spin text-[#007AFF]' : ''
                  }`}
                  strokeWidth={1.9}
                />
              </button>
            </div>
          </div>
        )}
      </motion.div>
    </motion.div>
  );
};
