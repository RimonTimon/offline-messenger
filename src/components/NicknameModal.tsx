import React, { useEffect, useRef, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { PeerAvatar } from './PeerAvatar';

interface NicknameModalProps {
  isOpen: boolean;
  title?: string;
  subtitle?: string;
  currentValue: string;
  originalName?: string;
  placeholder?: string;
  allowReset?: boolean;
  hasCustomValue?: boolean;
  avatarName?: string;
  avatarInitials?: string;
  avatarColor?: string;
  avatarUrl?: string;
  avatarOnline?: boolean;
  onSave: (value: string | null) => void;
  onClose: () => void;
}

export const NicknameModal: React.FC<NicknameModalProps> = ({
  isOpen,
  title = 'Set Nickname',
  subtitle,
  currentValue,
  originalName,
  placeholder = 'Enter nickname',
  allowReset = false,
  hasCustomValue = false,
  avatarName,
  avatarInitials,
  avatarColor = '#007AFF',
  avatarUrl,
  avatarOnline,
  onSave,
  onClose,
}) => {
  const [draft, setDraft] = useState(currentValue);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setDraft(currentValue);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 40);
    return () => window.clearTimeout(timer);
  }, [isOpen, currentValue]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const cleaned = draft.trim().slice(0, 32);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!cleaned) {
      if (allowReset) {
        onSave(null);
        onClose();
      }
      return;
    }
    if (allowReset && originalName && cleaned === originalName.trim()) {
      onSave(null);
    } else {
      onSave(cleaned);
    }
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-[#0B111A]/55 backdrop-blur-[4px] flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="w-full max-w-[340px] rounded-2xl bg-white dark:bg-[#161B22] border border-[#E6E8EC] dark:border-[#282E37] p-5 shadow-[0_24px_60px_rgba(15,23,42,0.28)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 mb-4">
          <h3 className="text-[16px] font-semibold text-[#111827] dark:text-[#E9EDF2] truncate">
            {title}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] flex items-center justify-center shrink-0 transition-colors"
            aria-label="Close"
          >
            <X className="w-4 h-4" strokeWidth={2} />
          </button>
        </div>

        {(avatarName || originalName) && (
          <div className="flex items-center gap-3 mb-4 px-3 py-2.5 rounded-xl bg-[#F6F7F9] dark:bg-[#1C222B] border border-[#E6E8EC]/80 dark:border-[#282E37]">
            {avatarName && (
              <PeerAvatar
                name={avatarName}
                initials={avatarInitials || avatarName.slice(0, 2).toUpperCase()}
                accentColor={avatarColor}
                avatarUrl={avatarUrl}
                size="sm"
                online={avatarOnline}
              />
            )}
            <div className="min-w-0 flex-1">
              {originalName && (
                <p className="text-[11.5px] text-[#65676B] dark:text-[#9CA3AF] leading-tight">
                  Original name
                </p>
              )}
              <p className="text-[14px] font-semibold text-[#111827] dark:text-[#E9EDF2] truncate leading-snug">
                {originalName || avatarName}
              </p>
            </div>
          </div>
        )}

        {subtitle && (
          <p className="text-[12.5px] text-[#65676B] dark:text-[#9CA3AF] mb-3 leading-relaxed">
            {subtitle}
          </p>
        )}

        <form onSubmit={handleSubmit}>
          <div className="relative">
            <input
              ref={inputRef}
              type="text"
              maxLength={32}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={placeholder}
              aria-label={title}
              className="w-full h-11 pl-3.5 pr-9 rounded-xl bg-[#F6F7F9] dark:bg-[#0E1117] border border-[#D0D7DE] dark:border-[#30363D] focus:border-[#007AFF] focus:ring-2 focus:ring-[#007AFF]/20 text-[15px] font-medium text-[#111827] dark:text-[#E9EDF2] placeholder:text-[#8A8D91] dark:placeholder:text-[#788290] focus:outline-none transition-all"
            />
            {draft.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setDraft('');
                  inputRef.current?.focus();
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full hover:bg-[#E6E8EC] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] flex items-center justify-center transition-colors"
                aria-label="Clear input"
              >
                <X className="w-3.5 h-3.5" strokeWidth={2.2} />
              </button>
            )}
          </div>

          <div className="mt-1.5 flex items-center justify-between text-[11.5px] text-[#65676B] dark:text-[#9CA3AF] px-0.5">
            <span>
              {allowReset ? 'Visible everywhere on this device' : 'Visible to nearby devices'}
            </span>
            <span className="tabular-nums">{draft.length}/32</span>
          </div>

          <div className="mt-4 flex items-center justify-between gap-2">
            {allowReset && hasCustomValue ? (
              <button
                type="button"
                onClick={() => {
                  onSave(null);
                  onClose();
                }}
                className="h-10 px-3 rounded-xl hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#E9EDF2] text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" strokeWidth={2} />
                <span>Reset</span>
              </button>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-10 px-4 rounded-xl hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] text-[13.5px] font-semibold transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!allowReset && !cleaned}
                className="h-10 px-5 rounded-xl bg-[#007AFF] hover:bg-[#0063D1] disabled:opacity-45 text-white text-[13.5px] font-semibold shadow-[0_4px_12px_rgba(0,122,255,0.24)] active:scale-[0.98] transition-all"
              >
                Save
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
