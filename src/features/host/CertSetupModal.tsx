import React from 'react';
import { motion } from 'motion/react';
import { ExternalLink, ShieldCheck, X } from 'lucide-react';
import { NetworkInfo } from '../../types';
import { resolveShareUrl } from '../../utils/networkUrl';

interface CertSetupModalProps {
  isOpen: boolean;
  networkInfo: NetworkInfo;
  reason?: string | null;
  onClose: () => void;
}

export const CertSetupModal: React.FC<CertSetupModalProps> = ({
  isOpen,
  networkInfo,
  reason,
  onClose,
}) => {
  if (!isOpen) return null;

  const { url: shareUrl, ip } = resolveShareUrl(networkInfo);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.16 }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-[#0F172A]/45 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cert-setup-title"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
        className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#111926] border-t sm:border border-[#E5E9F0] dark:border-[#1F2D40] px-5 pt-3 sm:pt-5 pb-[max(24px,env(safe-area-inset-bottom))] shadow-[0_24px_60px_rgba(15,23,42,0.18)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1 rounded-full bg-[#CBD5E1] dark:bg-[#334155] mx-auto mb-3.5 sm:hidden" />

        <div className="flex items-center justify-between gap-3 mb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-[#059669] dark:text-emerald-400 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" strokeWidth={1.85} />
            </div>
            <h2 id="cert-setup-title" className="text-[16px] font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Local HTTPS Certificate
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-full hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] flex items-center justify-center transition-colors"
            aria-label="Close"
          >
            <X className="w-4 h-4" strokeWidth={1.85} />
          </button>
        </div>

        <div className="space-y-4 text-sm text-[#334155] dark:text-[#CBD5E1] leading-relaxed">
          {reason && (
            <p className="text-xs font-medium text-[#92400E] dark:text-amber-300 bg-[#FEF3C7] dark:bg-amber-500/15 border border-[#FDE68A] dark:border-amber-500/30 px-3 py-2.5 rounded-xl">
              {reason}
            </p>
          )}

          <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
            Mobile browsers require HTTPS for Microphone and Camera permissions on local Wi-Fi. Open the address below and confirm the certificate once:
          </p>

          <div className="divide-y divide-[#E5E9F0] dark:divide-[#1F2D40] border-y border-[#E5E9F0] dark:border-[#1F2D40] text-xs">
            <div className="py-2.5 flex items-center justify-between gap-3">
              <span className="text-[#64748B] dark:text-[#94A3B8] shrink-0">Server Address</span>
              <span className="font-mono font-semibold text-[#007AFF] dark:text-[#4DA3FF] truncate">
                {shareUrl}
              </span>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-3">
              <span className="text-[#64748B] dark:text-[#94A3B8] shrink-0">Fingerprint</span>
              <span className="font-mono text-[#0F172A] dark:text-[#F1F5F9] truncate max-w-[210px] tabular-nums">
                {networkInfo.certFingerprint}
              </span>
            </div>
          </div>

          <ol className="space-y-1.5 text-xs text-[#475569] dark:text-[#94A3B8] list-decimal list-inside">
            <li>Open {shareUrl} in Chrome or Safari.</li>
            <li>Tap Advanced, then Proceed to {ip}.</li>
          </ol>
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-10 px-4 rounded-xl bg-[#EFF2F7] dark:bg-[#1A2536] hover:bg-[#E2E8F0] dark:hover:bg-[#233247] text-[#334155] dark:text-[#CBD5E1] text-xs font-semibold transition-colors"
          >
            Close
          </button>
          <a
            href={shareUrl}
            className="h-10 px-4 rounded-xl bg-[#007AFF] hover:bg-[#0063D1] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm shadow-[#007AFF]/20 transition-colors"
          >
            <span>Open Address</span>
            <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.85} />
          </a>
        </div>
      </motion.div>
    </motion.div>
  );
};
