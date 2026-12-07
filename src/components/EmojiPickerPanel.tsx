import React, { useState } from 'react';
import { motion } from 'motion/react';
import { Clock } from 'lucide-react';
import { EMOJI_CATEGORIES, loadRecentEmojis, recordRecentEmoji } from '../utils/emoji';

interface EmojiPickerPanelProps {
  onSelect: (emoji: string) => void;
}

export const EmojiPickerPanel: React.FC<EmojiPickerPanelProps> = React.memo(({ onSelect }) => {
  const [activeTab, setActiveTab] = useState<string>('recent');
  const [recents, setRecents] = useState<string[]>(() => loadRecentEmojis());

  const handlePick = (emoji: string) => {
    setRecents(recordRecentEmoji(emoji));
    onSelect(emoji);
  };

  const currentEmojis =
    activeTab === 'recent'
      ? recents
      : EMOJI_CATEGORIES.find((c) => c.id === activeTab)?.emojis ?? recents;

  const preventFocusShift = (e: React.MouseEvent | React.PointerEvent) => {
    e.preventDefault();
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 8, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
      className="max-w-3xl mx-auto mb-2 rounded-2xl bg-white dark:bg-[#111926] border border-[#E5E9F0] dark:border-[#1F2D40] shadow-[0_14px_34px_rgba(15,23,42,0.14)] overflow-hidden select-none"
      onMouseDown={preventFocusShift}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Category Tabs */}
      <div className="flex items-center justify-between px-2 py-1.5 bg-[#F8FAFC] dark:bg-[#151F2E] border-b border-[#E5E9F0] dark:border-[#1F2D40]">
        <button
          type="button"
          onMouseDown={preventFocusShift}
          onPointerDown={preventFocusShift}
          onClick={() => setActiveTab('recent')}
          className={`flex-1 h-9 rounded-xl flex items-center justify-center transition-colors ${
            activeTab === 'recent'
              ? 'bg-[#EBF4FF] dark:bg-[#122944] text-[#007AFF] dark:text-[#4DA3FF]'
              : 'text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F1F5F9]'
          }`}
          aria-label="Recent emojis"
          title="Recent"
        >
          <Clock className="w-4 h-4" strokeWidth={1.85} />
        </button>

        {EMOJI_CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            onMouseDown={preventFocusShift}
            onPointerDown={preventFocusShift}
            onClick={() => setActiveTab(cat.id)}
            className={`flex-1 h-9 rounded-xl text-base flex items-center justify-center transition-colors ${
              activeTab === cat.id
                ? 'bg-[#EBF4FF] dark:bg-[#122944]'
                : 'opacity-65 hover:opacity-100'
            }`}
            aria-label={cat.label}
            title={cat.label}
          >
            {cat.icon}
          </button>
        ))}
      </div>

      {/* Scrollable Emoji Grid */}
      <div className="h-44 sm:h-48 overflow-y-auto custom-scrollbar p-2 grid grid-cols-7 sm:grid-cols-8 gap-1 content-start">
        {currentEmojis.map((emoji) => (
          <button
            key={emoji}
            type="button"
            onMouseDown={preventFocusShift}
            onPointerDown={preventFocusShift}
            onClick={() => handlePick(emoji)}
            className="h-10 rounded-xl hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] active:scale-125 text-[21px] sm:text-[22px] leading-none flex items-center justify-center transition-transform"
          >
            {emoji}
          </button>
        ))}
      </div>
    </motion.div>
  );
});

EmojiPickerPanel.displayName = 'EmojiPickerPanel';
