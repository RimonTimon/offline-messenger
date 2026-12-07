import React, { useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import { MESSENGER_QUICK_REACTIONS } from '../utils/emoji';

interface QuickReactionPickerProps {
  align: 'left' | 'right';
  myReaction?: string;
  onPick: (emoji: string) => void;
}

export const QuickReactionPicker: React.FC<QuickReactionPickerProps> = React.memo(
  ({ align, myReaction, onPick }) => {
    const barRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
      barRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, []);

    return (
      <motion.div
        ref={barRef}
        initial={{ opacity: 0, scale: 0.88, y: -6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
        className={`absolute top-full mt-1.5 z-30 flex items-center gap-0.5 px-2 py-1.5 rounded-full bg-white dark:bg-[#152030] border border-[#E5E9F0] dark:border-[#243449] shadow-[0_12px_32px_rgba(15,23,42,0.16)] no-message-select pointer-events-auto max-w-[calc(100vw-24px)] ${
          align === 'right' ? 'right-0' : 'left-0'
        }`}
        onPointerDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        onTouchEnd={(e) => e.stopPropagation()}
        onDoubleClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
      >
        {MESSENGER_QUICK_REACTIONS.map((emoji) => {
          const isSelected = myReaction === emoji;
          return (
            <button
              key={emoji}
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              onTouchEnd={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onPick(emoji);
              }}
              className={`w-9 h-9 rounded-full text-[20px] leading-none flex items-center justify-center hover:scale-125 active:scale-110 transition-transform cursor-pointer shrink-0 ${
                isSelected ? 'bg-[#EBF4FF] dark:bg-[#122944] scale-110' : ''
              }`}
              aria-label={`React with ${emoji}`}
            >
              {emoji}
            </button>
          );
        })}
      </motion.div>
    );
  }
);

QuickReactionPicker.displayName = 'QuickReactionPicker';

interface ReactionPillProps {
  reactions?: Record<string, string>;
  align: 'left' | 'right';
  onClick?: () => void;
}

export const ReactionPill: React.FC<ReactionPillProps> = React.memo(
  ({ reactions, align, onClick }) => {
    if (!reactions) return null;
    const values = Object.values(reactions).filter(Boolean);
    if (values.length === 0) return null;

    const uniqueEmojis = Array.from(new Set(values)).slice(0, 3);
    const total = values.length;

    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onClick?.();
        }}
        className={`-mt-2 relative z-10 inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-white dark:bg-[#152030] border border-[#E5E9F0] dark:border-[#243449] ring-2 ring-[#F5F7FA] dark:ring-[#0B111A] text-[12px] leading-none shadow-sm hover:scale-105 transition-transform ${
          align === 'right' ? 'mr-1.5 self-end' : 'ml-1.5 self-start'
        }`}
        aria-label="Message reactions"
      >
        {uniqueEmojis.map((em) => (
          <span key={em}>{em}</span>
        ))}
        {total > 1 && (
          <span className="text-[11px] font-semibold text-[#475569] dark:text-[#CBD5E1] tabular-nums ml-0.5">
            {total}
          </span>
        )}
      </button>
    );
  }
);

ReactionPill.displayName = 'ReactionPill';
