import React from 'react';
import { Copy, Forward, Pin, PinOff, Reply, Trash2 } from 'lucide-react';
import { triggerNativeHaptic } from '../services/localServerBridge';

interface MessageActionBottomBarProps {
  isPinned: boolean;
  canCopy: boolean;
  canForward: boolean;
  onReply: () => void;
  onForward: () => void;
  onTogglePin: () => void;
  onCopy: () => void;
  onDelete: () => void;
}

/**
 * Minimal bottom action bar shown in place of the chat composer when a message is long-pressed.
 * Displays Reply, Forward, Pin/Unpin, Copy, and Delete in a clean touch-friendly row.
 */
export const MessageActionBottomBar: React.FC<MessageActionBottomBarProps> = ({
  isPinned,
  canCopy,
  canForward,
  onReply,
  onForward,
  onTogglePin,
  onCopy,
  onDelete,
}) => {
  const trigger = (fn: () => void) => {
    void triggerNativeHaptic('light');
    fn();
  };

  return (
    <div
      data-message-action-bar="true"
      className="shrink-0 bg-white dark:bg-[#111926] border-t border-[#E5E9F0] dark:border-[#1F2D40] px-2 pt-2 pb-[max(0.65rem,env(safe-area-inset-bottom))] z-30 animate-[fadeIn_0.14s_ease-out]"
      onClick={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
    >
      <div className="max-w-xl mx-auto grid grid-cols-5 gap-1">
        <button
          type="button"
          onClick={() => trigger(onReply)}
          className="min-h-[48px] flex flex-col items-center justify-center gap-1 py-1.5 px-1 rounded-xl text-[#334155] dark:text-[#CBD5E1] hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] active:scale-95 transition-all"
          aria-label="Reply to message"
        >
          <Reply className="w-[19px] h-[19px]" strokeWidth={1.85} />
          <span className="text-[11px] font-medium leading-none">Reply</span>
        </button>

        <button
          type="button"
          disabled={!canForward}
          onClick={() => canForward && trigger(onForward)}
          className={`min-h-[48px] flex flex-col items-center justify-center gap-1 py-1.5 px-1 rounded-xl transition-all ${
            canForward
              ? 'text-[#334155] dark:text-[#CBD5E1] hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] active:scale-95'
              : 'text-[#CBD5E1] dark:text-[#475569] cursor-not-allowed'
          }`}
          aria-label="Forward message"
        >
          <Forward className="w-[19px] h-[19px]" strokeWidth={1.85} />
          <span className="text-[11px] font-medium leading-none">Forward</span>
        </button>

        <button
          type="button"
          onClick={() => trigger(onTogglePin)}
          className={`min-h-[48px] flex flex-col items-center justify-center gap-1 py-1.5 px-1 rounded-xl hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] active:scale-95 transition-all ${
            isPinned
              ? 'text-[#007AFF] dark:text-[#4DA3FF]'
              : 'text-[#334155] dark:text-[#CBD5E1]'
          }`}
          aria-label={isPinned ? 'Unpin message' : 'Pin message'}
        >
          {isPinned ? (
            <PinOff className="w-[19px] h-[19px]" strokeWidth={1.85} />
          ) : (
            <Pin className="w-[19px] h-[19px]" strokeWidth={1.85} />
          )}
          <span className="text-[11px] font-medium leading-none">
            {isPinned ? 'Unpin' : 'Pin'}
          </span>
        </button>

        <button
          type="button"
          disabled={!canCopy}
          onClick={() => canCopy && trigger(onCopy)}
          className={`min-h-[48px] flex flex-col items-center justify-center gap-1 py-1.5 px-1 rounded-xl transition-all ${
            canCopy
              ? 'text-[#334155] dark:text-[#CBD5E1] hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] active:scale-95'
              : 'text-[#CBD5E1] dark:text-[#475569] cursor-not-allowed'
          }`}
          aria-label="Copy message"
        >
          <Copy className="w-[19px] h-[19px]" strokeWidth={1.85} />
          <span className="text-[11px] font-medium leading-none">Copy</span>
        </button>

        <button
          type="button"
          onClick={() => trigger(onDelete)}
          className="min-h-[48px] flex flex-col items-center justify-center gap-1 py-1.5 px-1 rounded-xl text-[#DC2626] hover:bg-red-50 dark:hover:bg-red-500/10 active:scale-95 transition-all"
          aria-label="Delete message"
        >
          <Trash2 className="w-[19px] h-[19px]" strokeWidth={1.85} />
          <span className="text-[11px] font-medium leading-none">Delete</span>
        </button>
      </div>
    </div>
  );
};
