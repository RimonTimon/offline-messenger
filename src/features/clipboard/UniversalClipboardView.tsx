import React, { useState } from 'react';
import {
  ArrowLeft,
  Check,
  Clipboard as ClipboardIcon,
  ClipboardPaste,
  Copy,
  LogOut,
  Send,
  Trash2,
} from 'lucide-react';
import {
  isNativeAndroidApp,
  readNativeClipboard,
  triggerNativeHaptic,
  writeNativeClipboard,
} from '../../services/localServerBridge';
import type { ClipboardItem } from '../../types';

interface UniversalClipboardViewProps {
  items: ClipboardItem[];
  selfId: string;
  isHost?: boolean;
  onBack: () => void;
  onLeaveActivity?: () => void;
  onAddText: (text: string) => void;
  onDeleteItem: (id: string) => void;
  onClearAll: () => void;
}

export const UniversalClipboardView: React.FC<UniversalClipboardViewProps> = ({
  items,
  selfId,
  isHost = false,
  onBack,
  onLeaveActivity,
  onAddText,
  onDeleteItem,
  onClearAll,
}) => {
  const [draft, setDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [pasteError, setPasteError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = draft.trim();
    if (!clean) return;
    onAddText(clean);
    triggerNativeHaptic('light');
    setDraft('');
    setPasteError(null);
  };

  const handlePasteAndShare = async () => {
    setPasteError(null);
    if (isNativeAndroidApp()) {
      const nativeText = await readNativeClipboard();
      if (nativeText !== null) {
        const clean = nativeText.trim();
        if (!clean) {
          setPasteError('Clipboard empty');
          return;
        }
        onAddText(clean);
        triggerNativeHaptic('light');
        return;
      }
    }

    if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      setPasteError('Clipboard read unavailable');
      return;
    }
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        setPasteError('Clipboard empty');
        return;
      }
      onAddText(text);
      triggerNativeHaptic('light');
    } catch {
      setPasteError('Paste permission denied');
    }
  };

  const handleCopy = async (item: ClipboardItem) => {
    let copied = false;
    if (isNativeAndroidApp()) {
      copied = await writeNativeClipboard(item.text);
    }
    if (!copied) {
      try {
        await navigator.clipboard.writeText(item.text);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = item.text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand('copy');
        } catch {
          // Ignore fallback failure
        }
        document.body.removeChild(ta);
      }
    }
    triggerNativeHaptic('light');
    setCopiedId(item.id);
    window.setTimeout(() => {
      setCopiedId((prev) => (prev === item.id ? null : prev));
    }, 1400);
  };

  return (
    <div className="panel-fade-enter flex-1 flex flex-col min-h-0 h-full bg-[#F6F7F9] dark:bg-[#0E1117]">
      {/* Header */}
      <header className="shrink-0 pt-[env(safe-area-inset-top)] bg-white/95 dark:bg-[#161B22]/95 backdrop-blur-xl border-b border-[#E6E8EC] dark:border-[#282E37]">
        <div className="h-14 px-3 sm:px-5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="md:hidden w-10 h-10 -ml-1 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] flex items-center justify-center shrink-0 transition-colors"
              aria-label="Back to Chats"
            >
              <ArrowLeft className="w-5 h-5" strokeWidth={1.85} />
            </button>
            <div className="w-9 h-9 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0">
              <ClipboardIcon className="w-4 h-4" strokeWidth={1.85} />
            </div>
            <h2 className="text-[16px] font-semibold text-[#111827] dark:text-[#E9EDF2] truncate">Clipboard</h2>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handlePasteAndShare()}
              className="h-9 px-3.5 rounded-full bg-[#EBF4FF] dark:bg-[#152942] hover:bg-[#DCEBFF] dark:hover:bg-[#1B3554] text-[#007AFF] dark:text-[#4DA3FF] text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <ClipboardPaste className="w-3.5 h-3.5" strokeWidth={1.85} />
              <span>Paste</span>
            </button>

            {isHost && items.length > 0 && (
              <button
                type="button"
                onClick={onClearAll}
                className="h-9 px-3 rounded-full hover:bg-red-500/10 text-[#EF4444] text-[12.5px] font-semibold transition-colors whitespace-nowrap"
                aria-label="Clear all clipboard items"
              >
                Clear
              </button>
            )}

            {!isHost && onLeaveActivity && (
              <button
                type="button"
                onClick={onLeaveActivity}
                className="h-9 px-3 rounded-full border border-[#E6E8EC] dark:border-[#282E37] hover:bg-red-500/10 hover:border-red-500/30 text-[#65676B] dark:text-[#9CA3AF] hover:text-[#EF4444] text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                aria-label="Exit Clipboard activity"
                title="Exit Activity"
              >
                <LogOut className="w-3.5 h-3.5" strokeWidth={1.85} />
                <span>Exit</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Shared Clips List */}
      <div className="flex-1 overflow-y-auto custom-scrollbar p-3 sm:p-5">
        <div className="max-w-2xl mx-auto space-y-2.5">
          {pasteError && (
            <div className="px-3.5 py-2 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-xs text-amber-800 dark:text-amber-300">
              {pasteError}
            </div>
          )}

          {items.length === 0 ? (
            <div className="py-20 text-center">
              <div className="w-12 h-12 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center mx-auto mb-3">
                <ClipboardIcon className="w-5 h-5" strokeWidth={1.85} />
              </div>
              <p className="text-[14px] font-medium text-[#65676B] dark:text-[#9CA3AF]">Clipboard empty</p>
            </div>
          ) : (
            items.map((item) => {
              const isCopied = copiedId === item.id;
              const isMine = item.senderId === selfId;
              return (
                <div
                  key={item.id}
                  className="rounded-2xl bg-white dark:bg-[#111926] border border-[#E5E9F0] dark:border-[#1F2D40] p-3.5 shadow-[0_2px_10px_rgba(15,23,42,0.03)]"
                >
                  <div className="flex items-start justify-between gap-3">
                    <p className="flex-1 min-w-0 text-[14px] text-[#0F172A] dark:text-[#F1F5F9] whitespace-pre-wrap break-words leading-relaxed">
                      {item.text}
                    </p>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleCopy(item)}
                        className={`h-8 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                          isCopied
                            ? 'bg-[#ECFDF5] dark:bg-emerald-500/15 text-[#059669] dark:text-emerald-400'
                            : 'bg-[#EFF2F7] dark:bg-[#1A2536] hover:bg-[#E2E8F0] dark:hover:bg-[#233247] text-[#0F172A] dark:text-[#F1F5F9]'
                        }`}
                        aria-label={`Copy clip from ${item.senderName}`}
                      >
                        {isCopied ? (
                          <>
                            <Check className="w-3.5 h-3.5" strokeWidth={2} />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" strokeWidth={1.85} />
                            <span>Copy</span>
                          </>
                        )}
                      </button>

                      {(isHost || isMine) && (
                        <button
                          type="button"
                          onClick={() => onDeleteItem(item.id)}
                          className="w-8 h-8 rounded-lg hover:bg-red-50 dark:hover:bg-red-500/15 text-[#94A3B8] hover:text-[#DC2626] flex items-center justify-center transition-colors"
                          aria-label="Delete clipboard item"
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={1.85} />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-2 flex items-center gap-1.5 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                    <span className="font-medium text-[#475569] dark:text-[#CBD5E1]">
                      {isMine ? 'You' : item.senderName}
                    </span>
                    <span>·</span>
                    <span className="tabular-nums">{item.timestamp}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Bottom Input */}
      <form
        onSubmit={handleSubmit}
        className="shrink-0 bg-white dark:bg-[#111926] border-t border-[#E5E9F0] dark:border-[#1F2D40] px-3 sm:px-5 py-2.5 pb-[max(12px,env(safe-area-inset-bottom))]"
      >
        <div className="max-w-2xl mx-auto flex items-center gap-2">
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Paste or type text..."
            aria-label="Clipboard text"
            className="flex-1 min-w-0 h-10 px-4 rounded-full bg-[#EFF2F7] dark:bg-[#1A2536] text-sm text-[#0F172A] dark:text-[#F1F5F9] placeholder:text-[#94A3B8] focus:bg-white dark:focus:bg-[#111926] focus:outline-none focus:ring-1 focus:ring-[#007AFF] transition-colors"
          />
          <button
            type="submit"
            disabled={!draft.trim()}
            className="h-10 px-4 rounded-full bg-[#007AFF] hover:bg-[#0063D1] disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 shadow-sm shadow-[#007AFF]/20 transition-colors whitespace-nowrap"
            aria-label="Share to clipboard"
          >
            <Send className="w-3.5 h-3.5" strokeWidth={1.85} />
            <span>Share</span>
          </button>
        </div>
      </form>
    </div>
  );
};
