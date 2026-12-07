export const MESSENGER_QUICK_REACTIONS = ['❤️', '😆', '😮', '😢', '😡', '👍'] as const;

export interface EmojiCategory {
  id: string;
  label: string;
  icon: string;
  emojis: string[];
}

export const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    id: 'smileys',
    label: 'Smileys',
    icon: '😀',
    emojis: [
      '😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣',
      '😊', '😇', '🙂', '😉', '😌', '😍', '🥰', '😘',
      '😋', '😛', '😜', '🤪', '😎', '🤓', '🥳', '😏',
      '😒', '😞', '😔', '😟', '😕', '🙁', '😣', '😖',
      '😫', '😩', '🥺', '😢', '😭', '😤', '😠', '😡',
      '🤯', '😳', '🥵', '🥶', '😱', '😨', '🤗', '🤔',
      '🤭', '🤫', '🤥', '😶', '😐', '😑', '🙄', '😴',
    ],
  },
  {
    id: 'gestures',
    label: 'Gestures',
    icon: '👍',
    emojis: [
      '👍', '👎', '👌', '✌️', '🤞', '🤟', '🤘', '🤙',
      '👋', '🤚', '🖐️', '✋', '👏', '🙌', '👐', '🤲',
      '🤝', '🙏', '💪', '🫶', '👆', '👇', '👈', '👉',
      '🫵', '🫡', '✍️', '🤳', '🫂', '👀', '🧠', '🗣️',
    ],
  },
  {
    id: 'hearts',
    label: 'Love & Symbols',
    icon: '❤️',
    emojis: [
      '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍',
      '🤎', '💔', '❤️‍🔥', '💕', '💞', '💓', '💗', '💖',
      '💘', '💝', '🔥', '✨', '⭐', '🌟', '💫', '💥',
      '💯', '✅', '❌', '⚡', '🎉', '🎊', '🎈', '🏆',
    ],
  },
  {
    id: 'fun',
    label: 'Activity & Food',
    icon: '🍕',
    emojis: [
      '☕', '🍵', '🧋', '🍕', '🍔', '🍟', '🌮', '🍜',
      '🍰', '🎂', '🍩', '🍪', '🍎', '🍉', '🍓', '🥭',
      '⚽', '🏀', '🏏', '🎮', '🎵', '🎶', '🎧', '🎬',
      '📷', '📱', '💻', '🚗', '✈️', '🚀', '🌙', '☀️',
    ],
  },
];

const RECENT_KEY = 'och_recent_emojis_v1';
const DEFAULT_RECENTS = ['😂', '❤️', '👍', '🔥', '😍', '😭', '🙏', '✨', '😎', '😮', '👏', '💯'];

export function loadRecentEmojis(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return DEFAULT_RECENTS;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.filter((e): e is string => typeof e === 'string').slice(0, 24);
    }
  } catch {
    // Ignore storage error
  }
  return DEFAULT_RECENTS;
}

export function recordRecentEmoji(emoji: string): string[] {
  const prev = loadRecentEmojis();
  const next = [emoji, ...prev.filter((e) => e !== emoji)].slice(0, 24);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage error
  }
  return next;
}

// Segment string into grapheme clusters accurately for compound emojis (ZWJ, skin tones, VS16)
function splitGraphemes(input: string): string[] {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
    return Array.from(segmenter.segment(input), (s) => s.segment);
  }
  return Array.from(input);
}

const EMOJI_CHAR_RE = /^\p{Extended_Pictographic}(\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*$/u;

export type EmojiDisplayMode = 'none' | 'jumbo-1' | 'jumbo-multi';

/**
 * Matches Facebook Messenger's exact emoji-only scaling behavior:
 * - 1 emoji only (e.g. 👍, ❤️, 😂): extra-large bubbleless jumbo emoji
 * - 2–3 emojis only: large bubbleless emoji row
 * - 4+ emojis or mixed text: standard message bubble
 */
export function getEmojiDisplayMode(text?: string): EmojiDisplayMode {
  if (!text) return 'none';
  const stripped = text.replace(/\s+/g, '');
  if (!stripped || stripped.length > 36) return 'none';

  const graphemes = splitGraphemes(stripped);
  if (graphemes.length === 0 || graphemes.length > 3) return 'none';

  for (const g of graphemes) {
    if (!EMOJI_CHAR_RE.test(g)) return 'none';
  }

  return graphemes.length === 1 ? 'jumbo-1' : 'jumbo-multi';
}
