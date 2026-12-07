import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowLeft,
  BellOff,
  Camera,
  Check,
  CheckCheck,
  Clock,
  Download,
  FileUp,
  Forward,
  ImagePlus,
  Mic,
  Palette,
  Phone,
  Pin,
  Plus,
  Reply,
  SendHorizontal,
  Smile,
  SmilePlus,
  ThumbsUp,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { CameraCaptureModal } from '../../components/CameraCaptureModal';
import { EmojiPickerPanel } from '../../components/EmojiPickerPanel';
import type { ForwardablePayload } from '../../components/ForwardMessageModal';
import {
  LiveSignalIndicator,
  latencyToBars,
  type SignalBars,
} from '../../components/LiveSignalIndicator';
import { MessageActionBottomBar } from '../../components/MessageActionBottomBar';
import { QuickReactionPicker, ReactionPill } from '../../components/MessageReactionBar';
import { PeerAvatar } from '../../components/PeerAvatar';
import {
  downloadFileToConfiguredDirectory,
  getDownloadDirectoryInfo,
  pickDownloadDirectory,
} from '../../services/downloadManager';
import { copyTextToClipboard, triggerNativeHaptic } from '../../services/localServerBridge';
import { DirectMessage, MessageReplyPreview, Peer } from '../../types';
import { RecordedPttClip, WalkieTalkieRecorder } from '../../utils/audioRecorder';
import { getEmojiDisplayMode } from '../../utils/emoji';
import { compressChatPhoto } from '../../utils/imageCompress';
import { soundEngine } from '../../utils/sound';
import { VoiceMessagePlayer } from '../groups/VoiceMessagePlayer';
import { FileTransferCard } from './FileTransferCard';

interface MessengerChatViewProps {
  selfId: string;
  peer: Peer;
  messages: DirectMessage[];
  isPeerTyping: boolean;
  isPeerMuted?: boolean;
  isSocketConnected: boolean;
  localLatencyMs: number | null;
  localSignalBars: SignalBars;
  latestIncomingPttId: string | null;
  mediaBaseUrl?: string | null;
  onBack: () => void;
  onTypingChange: (targetPeerId: string, isTyping: boolean) => void;
  onSendMessage: (targetPeerId: string, text: string, replyTo?: MessageReplyPreview) => void;
  onSendImage: (
    targetPeerId: string,
    imageDataUrl: string,
    imageName: string,
    caption?: string,
    replyTo?: MessageReplyPreview
  ) => void;
  onSendFile: (targetPeerId: string, file: File) => void;
  onSendPtt: (targetPeerId: string, clip: RecordedPttClip, replyTo?: MessageReplyPreview) => void;
  onReactMessage: (threadId: string, messageId: string, emoji: string) => void;
  onDeleteMessage: (threadId: string, messageId: string) => void;
  onPinMessage: (threadId: string, messageId: string, pinned: boolean) => void;
  onForwardMessage: (payload: ForwardablePayload) => void;
  onToggleFilePause: (transferId: string) => void;
  onStartCall: (peer: Peer, mode: 'audio' | 'video') => void;
  onOpenCanvas: (peer: Peer) => void;
  originalPeerName?: string;
  peerNickname?: string;
  onSetPeerNickname?: (peerId: string, nickname: string | null) => void;
}

export const MessengerChatView: React.FC<MessengerChatViewProps> = ({
  selfId,
  peer,
  messages,
  isPeerTyping,
  isPeerMuted = false,
  isSocketConnected,
  localLatencyMs,
  localSignalBars,
  latestIncomingPttId,
  mediaBaseUrl = null,
  onBack,
  onTypingChange,
  onSendMessage,
  onSendImage,
  onSendFile,
  onSendPtt,
  onReactMessage,
  onDeleteMessage,
  onPinMessage,
  onForwardMessage,
  onToggleFilePause,
  onStartCall,
  onOpenCanvas,
}) => {
  const [draft, setDraft] = useState('');
  const [showAttach, setShowAttach] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [reactionTargetId, setReactionTargetId] = useState<string | null>(null);
  const [replyingTo, setReplyingTo] = useState<MessageReplyPreview | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [swipeState, setSwipeState] = useState<{ msgId: string; offsetX: number } | null>(null);
  const [lightbox, setLightbox] = useState<{ url: string; name: string } | null>(null);
  const [micError, setMicError] = useState<string | null>(null);
  const [copiedToast, setCopiedToast] = useState(false);
  const [downloadToast, setDownloadToast] = useState<{
    text: string;
    canChangeDir: boolean;
  } | null>(null);
  const copiedToastTimerRef = useRef<number | null>(null);
  const downloadToastTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const messageNodeMapRef = useRef<Map<string, HTMLDivElement>>(new Map());

  const showDownloadToast = useCallback(async (directoryLabel: string, ok: boolean) => {
    const info = await getDownloadDirectoryInfo();
    setDownloadToast({
      text: ok ? `Saved to ${directoryLabel}` : 'Could not save file',
      canChangeDir: ok && info.canChooseDirectory,
    });
    if (downloadToastTimerRef.current !== null) {
      window.clearTimeout(downloadToastTimerRef.current);
    }
    downloadToastTimerRef.current = window.setTimeout(() => {
      downloadToastTimerRef.current = null;
      setDownloadToast(null);
    }, 3200);
  }, []);

  const handleDownloadImage = useCallback(
    async (imageUrl: string, imageName?: string) => {
      const safeName =
        imageName && imageName.trim()
          ? imageName.trim()
          : `photo-${Date.now()}.jpg`;
      triggerNativeHaptic('light');
      const result = await downloadFileToConfiguredDirectory(
        imageUrl,
        safeName,
        'image/jpeg'
      );
      void showDownloadToast(result.directoryLabel, result.ok);
    },
    [showDownloadToast]
  );

  // Tap-to-Record Voice Message state (with explicit Cancel & Send)
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [isStartingVoice, setIsStartingVoice] = useState(false);
  const [voiceElapsedMs, setVoiceElapsedMs] = useState(0);
  const [liveBars, setLiveBars] = useState<number[]>(Array(14).fill(0.22));
  const voiceStartRef = useRef<number | null>(null);
  const recorderRef = useRef<WalkieTalkieRecorder | null>(null);

  // Typing & Long-press / Swipe-to-Reply / Double-tap refs
  const isTypingSentRef = useRef(false);
  const typingTimerRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const lastTapRef = useRef<{ msgId: string; time: number } | null>(null);
  const lastTouchReactionAtRef = useRef<number>(0);
  const swipeTouchRef = useRef<{
    msgId: string;
    isOwn: boolean;
    startX: number;
    startY: number;
    swiping: boolean;
    triggered: boolean;
  } | null>(null);

  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const caretPosRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  const selectedMessage = useMemo(
    () => (reactionTargetId ? messages.find((m) => m.id === reactionTargetId) ?? null : null),
    [messages, reactionTargetId]
  );

  const pinnedMessage = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].pinned) return messages[i];
    }
    return null;
  }, [messages]);

  const buildReplyPreview = useCallback(
    (msg: DirectMessage): MessageReplyPreview => {
      const snippet = msg.text?.trim()
        ? msg.text.trim().slice(0, 140)
        : msg.imageDataUrl
          ? 'Photo'
          : msg.voiceNote
            ? 'Voice message'
            : msg.fileTransfer
              ? msg.fileTransfer.name
              : 'Message';
      return {
        id: msg.id,
        senderId: msg.senderId,
        senderName: msg.senderId === selfId ? 'You' : peer.name,
        text: snippet,
      };
    },
    [peer.name, selfId]
  );

  const startReplyToMessage = useCallback(
    (msg: DirectMessage) => {
      setReactionTargetId(null);
      setReplyingTo(buildReplyPreview(msg));
      setShowAttach(false);
      window.setTimeout(() => inputRef.current?.focus(), 40);
    },
    [buildReplyPreview]
  );

  const scrollToMessage = useCallback((messageId: string) => {
    const node = messageNodeMapRef.current.get(messageId);
    if (!node) return;
    node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedMessageId(messageId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlightedMessageId(null);
    }, 1300);
  }, []);

  // Compute live link signal (combines local RTT with remote peer's measured RTT)
  const linkOnline = isSocketConnected && peer.online;
  const effectiveLatencyMs = linkOnline
    ? Math.max(localLatencyMs ?? 0, peer.latencyMs ?? 0) || localLatencyMs || peer.latencyMs || null
    : null;
  const effectiveSignalBars: SignalBars = !linkOnline
    ? 0
    : effectiveLatencyMs !== null
      ? latencyToBars(effectiveLatencyMs, true)
      : Math.min(localSignalBars, peer.signalStrength || 4) as SignalBars;

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [peer.id, messages.length]);

  useEffect(() => {
    if (!isRecordingVoice) return;
    const t = window.setInterval(() => {
      if (voiceStartRef.current !== null) {
        setVoiceElapsedMs(Date.now() - voiceStartRef.current);
      }
    }, 100);
    return () => window.clearInterval(t);
  }, [isRecordingVoice]);

  // Cleanup active voice recording and typing state on peer change or unmount
  useEffect(() => {
    setReactionTargetId(null);
    setReplyingTo(null);
    setSwipeState(null);
    setShowAttach(false);
    setShowEmojiPicker(false);
    setDraft('');
    caretPosRef.current = { start: 0, end: 0 };

    return () => {
      if (recorderRef.current) {
        void recorderRef.current.stop(true);
        recorderRef.current = null;
      }
      voiceStartRef.current = null;
      setIsRecordingVoice(false);
      setIsStartingVoice(false);
      setVoiceElapsedMs(0);

      if (typingTimerRef.current !== null) {
        window.clearTimeout(typingTimerRef.current);
        typingTimerRef.current = null;
      }
      if (copiedToastTimerRef.current !== null) {
        window.clearTimeout(copiedToastTimerRef.current);
        copiedToastTimerRef.current = null;
      }
      if (downloadToastTimerRef.current !== null) {
        window.clearTimeout(downloadToastTimerRef.current);
        downloadToastTimerRef.current = null;
      }
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
      if (isTypingSentRef.current) {
        isTypingSentRef.current = false;
        onTypingChange(peer.id, false);
      }
    };
  }, [peer.id, onTypingChange]);

  const handleCopyMessageText = useCallback(async (text: string) => {
    setReactionTargetId(null);
    const ok = await copyTextToClipboard(text);
    if (ok) {
      triggerNativeHaptic('light');
      setCopiedToast(true);
      if (copiedToastTimerRef.current !== null) {
        window.clearTimeout(copiedToastTimerRef.current);
      }
      copiedToastTimerRef.current = window.setTimeout(() => {
        copiedToastTimerRef.current = null;
        setCopiedToast(false);
      }, 1500);
    }
  }, []);

  const stopTypingSignal = useCallback(() => {
    if (typingTimerRef.current !== null) {
      window.clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }
    if (isTypingSentRef.current) {
      isTypingSentRef.current = false;
      onTypingChange(peer.id, false);
    }
  }, [peer.id, onTypingChange]);

  const syncCaretFromInput = useCallback(() => {
    const input = inputRef.current;
    if (input && typeof input.selectionStart === 'number') {
      caretPosRef.current = {
        start: input.selectionStart,
        end: input.selectionEnd ?? input.selectionStart,
      };
    }
  }, []);

  const handleDraftChange = useCallback(
    (value: string) => {
      setDraft(value);
      if (value.length > 0 && showAttach) {
        setShowAttach(false);
      }

      if (value.trim().length > 0) {
        if (!isTypingSentRef.current) {
          isTypingSentRef.current = true;
          onTypingChange(peer.id, true);
        }
        if (typingTimerRef.current !== null) {
          window.clearTimeout(typingTimerRef.current);
        }
        typingTimerRef.current = window.setTimeout(() => {
          typingTimerRef.current = null;
          if (isTypingSentRef.current) {
            isTypingSentRef.current = false;
            onTypingChange(peer.id, false);
          }
        }, 2200);
      } else {
        stopTypingSignal();
      }
    },
    [peer.id, onTypingChange, showAttach, stopTypingSignal]
  );

  // Insert emoji at tracked caret position without forcing Android soft-keyboard reload
  const handleInsertEmoji = useCallback(
    (emoji: string) => {
      setDraft((prev) => {
        const clampedStart = Math.max(0, Math.min(prev.length, caretPosRef.current.start));
        const clampedEnd = Math.max(clampedStart, Math.min(prev.length, caretPosRef.current.end));
        const nextVal = prev.slice(0, clampedStart) + emoji + prev.slice(clampedEnd);
        const nextCaret = clampedStart + emoji.length;
        caretPosRef.current = { start: nextCaret, end: nextCaret };

        if (nextVal.trim().length > 0) {
          if (!isTypingSentRef.current) {
            isTypingSentRef.current = true;
            onTypingChange(peer.id, true);
          }
          if (typingTimerRef.current !== null) {
            window.clearTimeout(typingTimerRef.current);
          }
          typingTimerRef.current = window.setTimeout(() => {
            typingTimerRef.current = null;
            if (isTypingSentRef.current) {
              isTypingSentRef.current = false;
              onTypingChange(peer.id, false);
            }
          }, 2200);
        }
        return nextVal;
      });
      triggerNativeHaptic('light');
    },
    [peer.id, onTypingChange]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) return;
    stopTypingSignal();
    onSendMessage(peer.id, cleaned, replyingTo ?? undefined);
    soundEngine.playMessageSent();
    triggerNativeHaptic('light');
    setDraft('');
    setReplyingTo(null);
    caretPosRef.current = { start: 0, end: 0 };
    setShowAttach(false);
    setShowEmojiPicker(false);
  };

  const handleQuickThumbsUp = () => {
    stopTypingSignal();
    onSendMessage(peer.id, '👍', replyingTo ?? undefined);
    soundEngine.playMessageSent();
    triggerNativeHaptic('light');
    setReplyingTo(null);
    setShowAttach(false);
    setShowEmojiPicker(false);
  };

  const handlePhotoPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setShowAttach(false);
    try {
      const dataUrl = await compressChatPhoto(file);
      stopTypingSignal();
      onSendImage(peer.id, dataUrl, file.name, draft.trim() || undefined, replyingTo ?? undefined);
      setDraft('');
      setReplyingTo(null);
      caretPosRef.current = { start: 0, end: 0 };
      soundEngine.playMessageSent();
    } catch {
      setMicError('Could not read that image.');
    }
  };

  const handleCameraSend = (imageDataUrl: string, imageName: string, caption?: string) => {
    stopTypingSignal();
    onSendImage(
      peer.id,
      imageDataUrl,
      imageName,
      caption || draft.trim() || undefined,
      replyingTo ?? undefined
    );
    setDraft('');
    setReplyingTo(null);
    caretPosRef.current = { start: 0, end: 0 };
    soundEngine.playMessageSent();
  };

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    onSendFile(peer.id, file);
    setShowAttach(false);
  };

  // Tap-to-Start Voice Recording (with Cancel & Send controls)
  const startVoiceRecording = async () => {
    if (isRecordingVoice || isStartingVoice) return;
    setMicError(null);
    setShowAttach(false);
    setShowEmojiPicker(false);
    setIsStartingVoice(true);

    const recorder = new WalkieTalkieRecorder();
    recorderRef.current = recorder;

    try {
      await recorder.start((amp) => {
        setLiveBars((prev) => [...prev.slice(1), amp]);
      });
      // Guard if user tapped cancel while getUserMedia was resolving
      if (recorderRef.current !== recorder) {
        await recorder.stop(true);
        return;
      }
      voiceStartRef.current = Date.now();
      setVoiceElapsedMs(0);
      setIsStartingVoice(false);
      setIsRecordingVoice(true);
      soundEngine.playPttStart();
    } catch (err) {
      if (recorderRef.current === recorder) {
        recorderRef.current = null;
      }
      setIsStartingVoice(false);
      setIsRecordingVoice(false);
      setMicError(err instanceof Error ? err.message : 'Microphone access required over HTTPS.');
    }
  };

  const finishVoiceRecording = async (cancel: boolean) => {
    const recorder = recorderRef.current;
    recorderRef.current = null;
    voiceStartRef.current = null;
    setIsStartingVoice(false);
    setIsRecordingVoice(false);
    setVoiceElapsedMs(0);
    setLiveBars(Array(14).fill(0.22));

    if (!recorder) return;

    const clip = await recorder.stop(cancel);
    if (cancel) return;

    if (clip) {
      soundEngine.playPttEnd();
      onSendPtt(peer.id, clip, replyingTo ?? undefined);
      setReplyingTo(null);
    } else {
      setMicError('Recording was too short. Please try again.');
    }
  };

  const cancelLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handleTouchStartMessage = (msg: DirectMessage, e: React.TouchEvent) => {
    const touch = e.touches[0];
    if (touch) {
      swipeTouchRef.current = {
        msgId: msg.id,
        isOwn: msg.senderId === selfId,
        startX: touch.clientX,
        startY: touch.clientY,
        swiping: false,
        triggered: false,
      };
    }
    longPressTriggeredRef.current = false;
    if (longPressTimerRef.current !== null) window.clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTriggeredRef.current = true;
      lastTouchReactionAtRef.current = Date.now();
      triggerNativeHaptic('light');
      setShowAttach(false);
      setShowEmojiPicker(false);
      setReactionTargetId(msg.id);
    }, 320);
  };

  const handleTouchMoveMessage = (msg: DirectMessage, e: React.TouchEvent) => {
    const start = swipeTouchRef.current;
    const touch = e.touches[0];
    if (!start || start.msgId !== msg.id || !touch) {
      cancelLongPress();
      return;
    }
    const dx = touch.clientX - start.startX;
    const dy = touch.clientY - start.startY;
    if (Math.hypot(dx, dy) > 8) {
      cancelLongPress();
    }
    const directionalDx = start.isOwn ? -dx : dx;
    if (!start.swiping) {
      if (directionalDx > 12 && directionalDx > Math.abs(dy) * 1.2) {
        start.swiping = true;
      } else if (Math.abs(dy) > 12 || directionalDx < -12) {
        swipeTouchRef.current = null;
        return;
      }
    }
    if (start.swiping) {
      const magnitude = Math.max(0, Math.min(64, directionalDx * 0.72));
      const signedOffset = start.isOwn ? -magnitude : magnitude;
      setSwipeState({ msgId: msg.id, offsetX: signedOffset });
      if (magnitude >= 42 && !start.triggered) {
        start.triggered = true;
        triggerNativeHaptic('light');
      }
    }
  };

  const handleTouchEndMessage = (msg: DirectMessage) => {
    cancelLongPress();
    const swipe = swipeTouchRef.current;
    swipeTouchRef.current = null;
    if (swipe && swipe.msgId === msg.id && swipe.swiping) {
      setSwipeState(null);
      if (swipe.triggered) {
        startReplyToMessage(msg);
      }
      return;
    }
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      return;
    }
    const now = Date.now();
    if (lastTapRef.current && lastTapRef.current.msgId === msg.id && now - lastTapRef.current.time < 280) {
      lastTapRef.current = null;
      lastTouchReactionAtRef.current = now;
      setReactionTargetId((prev) => (prev === msg.id ? null : msg.id));
    } else {
      lastTapRef.current = { msgId: msg.id, time: now };
    }
  };

  const handleTouchCancelMessage = () => {
    cancelLongPress();
    swipeTouchRef.current = null;
    setSwipeState(null);
  };

  const formatVoiceTime = (ms: number) => {
    const totalSec = Math.floor(ms / 1000);
    const mins = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${mins}:${String(sec).padStart(2, '0')}`;
  };

  const hasTypedText = draft.trim().length > 0;
  const pendingCount = messages.filter((m) => m.senderId === selfId && m.status === 'pending').length;

  return (
    <div className="panel-fade-enter flex-1 flex flex-col min-w-0 h-full bg-[#F6F7F9] dark:bg-[#0E1117] text-[#111827] dark:text-[#E9EDF2] relative">
      {/* Messenger Top Bar with Live Signal Indicator */}
      <header className="shrink-0 pt-[env(safe-area-inset-top)] bg-white/95 dark:bg-[#161B22]/95 backdrop-blur-xl border-b border-[#E6E8EC] dark:border-[#282E37] z-20">
        <div className="h-14 px-2 sm:px-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="w-10 h-10 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#4DA3FF] hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] active:scale-95 transition-all shrink-0 md:hidden"
              aria-label="Back to chats"
            >
              <ArrowLeft className="w-5 h-5" strokeWidth={2} />
            </button>

            <PeerAvatar
              name={peer.name}
              initials={peer.initials}
              accentColor={peer.accentColor}
              avatarUrl={peer.avatarUrl}
              size="sm"
              online={peer.online}
            />

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <h2 className="text-[15.5px] font-semibold tracking-[-0.01em] text-[#0F172A] dark:text-[#F1F5F9] truncate leading-snug">
                  {peer.name}
                </h2>
                {isPeerMuted && (
                  <BellOff
                    className="w-3.5 h-3.5 text-[#94A3B8] shrink-0"
                    strokeWidth={1.85}
                    aria-label="Notifications muted"
                  />
                )}
              </div>
              {isPeerTyping ? (
                <p className="text-[12px] font-medium text-[#007AFF] dark:text-[#4DA3FF] truncate leading-tight flex items-center gap-1 mt-0.5">
                  <span>Typing</span>
                  <span className="inline-flex gap-0.5 items-center" aria-hidden="true">
                    <span className="w-1 h-1 rounded-full bg-[#007AFF] dark:bg-[#4DA3FF] animate-bounce [animation-delay:0ms]" />
                    <span className="w-1 h-1 rounded-full bg-[#007AFF] dark:bg-[#4DA3FF] animate-bounce [animation-delay:120ms]" />
                    <span className="w-1 h-1 rounded-full bg-[#007AFF] dark:bg-[#4DA3FF] animate-bounce [animation-delay:240ms]" />
                  </span>
                </p>
              ) : (
                <p className="text-[12px] text-[#64748B] dark:text-[#94A3B8] truncate leading-tight mt-0.5">
                  {peer.online ? 'Active now' : peer.lastSeen}
                </p>
              )}
            </div>
          </div>

          {/* Right Actions + Compact Real-Time Signal Indicator */}
          <div className="flex items-center gap-0.5 shrink-0">
            <LiveSignalIndicator
              bars={effectiveSignalBars}
              latencyMs={effectiveLatencyMs}
              connected={linkOnline}
              className="mr-0.5"
            />

            <button
              type="button"
              disabled={!peer.online}
              onClick={() => onStartCall(peer, 'audio')}
              className="w-10 h-10 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#4DA3FF] hover:bg-[#EBF4FF] dark:hover:bg-[#122944] active:scale-95 disabled:opacity-35 transition-all"
              aria-label={`Audio call ${peer.name}`}
              title="Audio Call"
            >
              <Phone className="w-[19px] h-[19px]" strokeWidth={1.85} />
            </button>

            <button
              type="button"
              disabled={!peer.online}
              onClick={() => onStartCall(peer, 'video')}
              className="w-10 h-10 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#4DA3FF] hover:bg-[#EBF4FF] dark:hover:bg-[#122944] active:scale-95 disabled:opacity-35 transition-all"
              aria-label={`Video call ${peer.name}`}
              title="Video Call"
            >
              <Video className="w-[20px] h-[20px]" strokeWidth={1.85} />
            </button>

            <button
              type="button"
              onClick={() => onOpenCanvas(peer)}
              className="w-10 h-10 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#4DA3FF] hover:bg-[#EBF4FF] dark:hover:bg-[#122944] active:scale-95 transition-all"
              aria-label={`Open collaborative canvas with ${peer.name}`}
              title="Collaborative Canvas"
            >
              <Palette className="w-[19px] h-[19px]" strokeWidth={1.85} />
            </button>
          </div>
        </div>
      </header>

      {/* Pinned Message Strip */}
      {pinnedMessage && (
        <div className="shrink-0 px-3 sm:px-4 py-2 bg-white/95 dark:bg-[#111926]/95 border-b border-[#E5E9F0] dark:border-[#1F2D40] flex items-center justify-between gap-2 z-10">
          <button
            type="button"
            onClick={() => scrollToMessage(pinnedMessage.id)}
            className="flex-1 min-w-0 flex items-center gap-2.5 text-left"
          >
            <span className="w-7 h-7 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0">
              <Pin className="w-3.5 h-3.5" strokeWidth={1.85} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold text-[#007AFF] dark:text-[#4DA3FF] leading-tight">
                Pinned message
              </p>
              <p className="text-xs text-[#475569] dark:text-[#94A3B8] truncate leading-tight mt-0.5">
                {pinnedMessage.text ||
                  (pinnedMessage.imageDataUrl
                    ? 'Photo'
                    : pinnedMessage.voiceNote
                      ? 'Voice message'
                      : pinnedMessage.fileTransfer?.name || 'Message')}
              </p>
            </div>
          </button>
          <button
            type="button"
            onClick={() => onPinMessage(pinnedMessage.threadId, pinnedMessage.id, false)}
            className="w-7 h-7 rounded-full hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] text-[#94A3B8] hover:text-[#475569] flex items-center justify-center shrink-0 transition-colors"
            aria-label="Unpin message"
            title="Unpin"
          >
            <X className="w-3.5 h-3.5" strokeWidth={2} />
          </button>
        </div>
      )}

      {micError && (
        <div className="shrink-0 px-4 py-2 bg-[#FEF3C7] dark:bg-[#2F2411] border-b border-[#FDE68A] dark:border-[#78350F] flex items-center justify-between gap-3 text-xs text-[#92400E] dark:text-[#FCD34D]">
          <span>{micError}</span>
          <button
            type="button"
            onClick={() => setMicError(null)}
            className="font-semibold shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {!isSocketConnected && pendingCount > 0 && (
        <div className="shrink-0 px-4 py-1.5 bg-[#EBF4FF] dark:bg-[#122944] border-b border-[#C5DFFF] dark:border-[#1E3A5F] flex items-center gap-2 text-xs text-[#007AFF] dark:text-[#4DA3FF]">
          <Clock className="w-3.5 h-3.5 shrink-0" strokeWidth={1.9} />
          <span>
            {pendingCount} {pendingCount === 1 ? 'message' : 'messages'} queued offline · will send automatically on reconnect
          </span>
        </div>
      )}

      {/* Theme-Aware Default Chat Wallpaper Feed */}
      <div
        className="flex-1 overflow-y-auto custom-scrollbar chat-wallpaper-surface px-3 sm:px-5 lg:px-8 pt-3 pb-10"
        onClick={() => {
          if (showAttach) setShowAttach(false);
          if (showEmojiPicker) setShowEmojiPicker(false);
          if (reactionTargetId) setReactionTargetId(null);
        }}
      >
        <div className="max-w-3xl mx-auto space-y-1">
          {messages.length === 0 && (
            <div className="py-16 px-4 flex flex-col items-center text-center">
              <PeerAvatar
                name={peer.name}
                initials={peer.initials}
                accentColor={peer.accentColor}
                avatarUrl={peer.avatarUrl}
                size="xl"
                online={peer.online}
              />
              <h3 className="mt-3.5 text-[17px] font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                {peer.name}
              </h3>
              <p className="mt-1 text-[13px] text-[#64748B] dark:text-[#94A3B8] max-w-[260px]">
                {peer.online
                  ? 'Connected on your local Wi-Fi. Messages stay right here on your network.'
                  : 'Messages will be delivered as soon as they reconnect.'}
              </p>
              <button
                type="button"
                onClick={() => onSendMessage(peer.id, '👋')}
                className="mt-4 h-9 px-4 rounded-full bg-white dark:bg-[#162030] border border-[#E5E9F0] dark:border-[#1F2D40] hover:border-[#007AFF]/40 text-[13px] font-semibold text-[#007AFF] dark:text-[#4DA3FF] shadow-xs active:scale-95 transition-all"
              >
                Say hi 👋
              </button>
            </div>
          )}

          {messages.map((msg, idx) => {
            const isSent = msg.senderId === selfId;
            const prevMsg = messages[idx - 1];
            const nextMsg = messages[idx + 1];
            const isLastInGroup = !nextMsg || nextMsg.senderId !== msg.senderId;
            const isFirstInGroup = !prevMsg || prevMsg.senderId !== msg.senderId;

            const isMediaOnly = Boolean(
              (msg.imageDataUrl || msg.fileTransfer) &&
                !msg.text &&
                !msg.replyTo &&
                !msg.forwarded
            );
            const emojiMode =
              !msg.imageDataUrl &&
              !msg.fileTransfer &&
              !msg.voiceNote &&
              !msg.replyTo &&
              !msg.forwarded
                ? getEmojiDisplayMode(msg.text)
                : 'none';
            const isReactionOpen = reactionTargetId === msg.id;
            const isHighlighted = highlightedMessageId === msg.id;
            const swipeOffset = swipeState?.msgId === msg.id ? swipeState.offsetX : 0;
            const swipeMagnitude = Math.abs(swipeOffset);
            const swipeReady = swipeMagnitude >= 42;

            const bubbleRadiusClass = isSent
              ? `rounded-[20px] ${!isFirstInGroup ? 'rounded-tr-[6px]' : ''} ${
                  !isLastInGroup ? 'rounded-br-[6px]' : 'rounded-br-[6px]'
                }`
              : `rounded-[20px] ${!isFirstInGroup ? 'rounded-tl-[6px]' : ''} ${
                  !isLastInGroup ? 'rounded-bl-[6px]' : 'rounded-bl-[6px]'
                }`;

            const showOutsideMeta = Boolean(msg.fileTransfer || emojiMode !== 'none');

            const renderStatusIcon = (insideSentBubble: boolean) => {
              if (!isSent) return null;
              const colorClass = insideSentBubble
                ? msg.status === 'read'
                  ? 'text-white'
                  : msg.status === 'pending' && !isSocketConnected
                    ? 'text-amber-200'
                    : 'text-white/75'
                : msg.status === 'read'
                  ? 'text-[#007AFF] dark:text-[#4DA3FF]'
                  : msg.status === 'pending' && !isSocketConnected
                    ? 'text-[#D97706]'
                    : 'text-[#94A3B8]';

              return (
                <span
                  className={`inline-flex items-center ${colorClass}`}
                  title={
                    msg.status === 'pending'
                      ? isSocketConnected
                        ? 'Sending'
                        : 'Queued offline — auto-retrying'
                      : msg.status === 'read'
                        ? 'Seen'
                        : msg.status === 'delivered'
                          ? 'Delivered'
                          : 'Sent'
                  }
                >
                  {msg.status === 'pending' && !isSocketConnected ? (
                    <Clock className="w-3 h-3" strokeWidth={2.2} />
                  ) : msg.status === 'pending' || msg.status === 'sent' ? (
                    <Check className="w-3.5 h-3.5" strokeWidth={2.3} />
                  ) : (
                    <CheckCheck className="w-3.5 h-3.5" strokeWidth={2.4} />
                  )}
                </span>
              );
            };

            return (
              <motion.div
                key={msg.id}
                ref={(el) => {
                  if (el) messageNodeMapRef.current.set(msg.id, el);
                  else messageNodeMapRef.current.delete(msg.id);
                }}
                initial={{ opacity: 0, y: 4, scale: emojiMode !== 'none' ? 0.88 : 1 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ duration: 0.14 }}
                className={`relative group flex items-end gap-2 touch-pan-y ${
                  isSent ? 'flex-row-reverse' : 'flex-row'
                } ${isFirstInGroup && idx > 0 ? 'mt-3' : ''} ${
                  isHighlighted ? 'rounded-2xl bg-[#007AFF]/10 py-1 -mx-1.5 px-1.5 transition-colors' : ''
                }`}
                onTouchStart={(e) => handleTouchStartMessage(msg, e)}
                onTouchMove={(e) => handleTouchMoveMessage(msg, e)}
                onTouchEnd={() => handleTouchEndMessage(msg)}
                onTouchCancel={handleTouchCancelMessage}
              >
                {/* Directional Swipe-to-Reply Indicator */}
                {swipeMagnitude > 4 && (
                  <div
                    className={`pointer-events-none absolute ${
                      isSent ? 'right-1' : 'left-1'
                    } top-1/2 -translate-y-1/2 w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                      swipeReady
                        ? 'bg-[#007AFF] text-white shadow-sm'
                        : 'bg-white/95 dark:bg-[#1A2536] text-[#64748B] border border-[#E5E9F0] dark:border-[#1F2D40]'
                    }`}
                    style={{
                      opacity: Math.min(1, swipeMagnitude / 34),
                      transform: `translateY(-50%) scale(${0.7 + Math.min(0.35, (swipeMagnitude / 44) * 0.35)})`,
                    }}
                    aria-hidden="true"
                  >
                    <Reply className="w-4 h-4" strokeWidth={2} />
                  </div>
                )}

                <div
                  className={`w-full flex items-end gap-2 ${isSent ? 'flex-row-reverse' : 'flex-row'}`}
                  style={{
                    transform: swipeOffset !== 0 ? `translateX(${swipeOffset}px)` : undefined,
                    transition: swipeOffset !== 0 ? 'none' : 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
                  }}
                >
                  {!isSent && (
                    <div className="w-7 shrink-0 flex items-end">
                      {isLastInGroup && (
                        <PeerAvatar
                          name={peer.name}
                          initials={peer.initials}
                          accentColor={peer.accentColor}
                          avatarUrl={peer.avatarUrl}
                          size="xs"
                        />
                      )}
                    </div>
                  )}

                  <div
                    className={`relative max-w-[82%] sm:max-w-[72%] lg:max-w-[64%] flex flex-col no-message-select ${
                      isSent ? 'items-end' : 'items-start'
                    }`}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setShowAttach(false);
                      setShowEmojiPicker(false);
                      setReactionTargetId(msg.id);
                    }}
                    onCopy={(e) => e.preventDefault()}
                  >
                    <div className="relative">
                      <div
                        className={`flex items-center gap-1.5 ${isSent ? 'flex-row-reverse' : 'flex-row'}`}
                        onDoubleClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          window.getSelection?.()?.removeAllRanges();
                          if (Date.now() - lastTouchReactionAtRef.current < 450) return;
                          setReactionTargetId((prev) => (prev === msg.id ? null : msg.id));
                        }}
                      >
                        <div>
                          {msg.fileTransfer ? (
                            <FileTransferCard
                              transfer={msg.fileTransfer}
                              isSent={isSent}
                              selfId={selfId}
                              mediaBaseUrl={mediaBaseUrl}
                              onTogglePause={onToggleFilePause}
                              onDownloadComplete={({ ok, directoryLabel }) => {
                                void showDownloadToast(directoryLabel, ok);
                              }}
                            />
                          ) : isMediaOnly && msg.imageDataUrl ? (
                            <div className="relative rounded-2xl overflow-hidden bg-white dark:bg-[#162030] border border-[#E5E9F0] dark:border-[#1F2D40] shadow-xs">
                              <button
                                type="button"
                                onClick={() =>
                                  setLightbox({
                                    url: msg.imageDataUrl!,
                                    name: msg.imageName || 'Shared Image',
                                  })
                                }
                                className="block focus:outline-none"
                              >
                                <img
                                  src={msg.imageDataUrl}
                                  alt={msg.imageName || 'Shared image'}
                                  className="max-h-[300px] max-w-full object-contain rounded-2xl block"
                                />
                              </button>
                              <button
                                type="button"
                                onTouchStart={(e) => e.stopPropagation()}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleDownloadImage(msg.imageDataUrl!, msg.imageName);
                                }}
                                className="absolute top-2 right-2 w-8 h-8 rounded-full bg-black/55 hover:bg-black/75 active:scale-95 backdrop-blur-sm text-white flex items-center justify-center transition-all shadow-sm"
                                aria-label="Download photo"
                                title="Download photo"
                              >
                                <Download className="w-4 h-4" strokeWidth={2.1} />
                              </button>
                              <span className="pointer-events-none absolute bottom-2 right-2 px-2 py-0.5 rounded-full bg-black/55 backdrop-blur-sm text-white text-[10.5px] font-medium tabular-nums inline-flex items-center gap-1">
                                {msg.pinned && <Pin className="w-2.5 h-2.5 shrink-0" />}
                                <span>{msg.timestamp}</span>
                                {renderStatusIcon(true)}
                              </span>
                            </div>
                          ) : emojiMode !== 'none' ? (
                            <span
                              className={`select-none py-0.5 leading-none block ${
                                emojiMode === 'jumbo-1'
                                  ? 'text-[44px]'
                                  : 'text-[32px] tracking-wide'
                              }`}
                            >
                              {msg.text}
                            </span>
                          ) : (
                            <div
                              className={`${bubbleRadiusClass} px-3.5 pt-2 pb-2 ${
                                isSent
                                  ? 'bg-[#007AFF] text-white shadow-[0_3px_12px_rgba(0,122,255,0.22)]'
                                  : 'bg-white dark:bg-[#1A2536] text-[#0F172A] dark:text-[#F1F5F9] border border-[#E5E9F0] dark:border-[#24344A] shadow-[0_1px_3px_rgba(15,23,42,0.04)]'
                              }`}
                            >
                              {msg.forwarded && (
                                <div
                                  className={`mb-1 flex items-center gap-1 text-[11px] font-medium italic ${
                                    isSent ? 'text-white/80' : 'text-[#64748B] dark:text-[#94A3B8]'
                                  }`}
                                >
                                  <Forward className="w-3 h-3 shrink-0" />
                                  <span>Forwarded</span>
                                </div>
                              )}

                              {msg.replyTo && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    scrollToMessage(msg.replyTo!.id);
                                  }}
                                  className={`w-full text-left mb-1.5 px-2.5 py-1.5 rounded-xl border-l-[3px] transition-opacity hover:opacity-90 ${
                                    isSent
                                      ? 'bg-black/15 border-white/80 text-white'
                                      : 'bg-[#EFF2F7] dark:bg-[#111926] border-[#007AFF] text-[#0F172A] dark:text-[#F1F5F9]'
                                  }`}
                                >
                                  <p
                                    className={`text-[11px] font-semibold truncate leading-tight ${
                                      isSent ? 'text-white/95' : 'text-[#007AFF] dark:text-[#4DA3FF]'
                                    }`}
                                  >
                                    {msg.replyTo.senderId === selfId ? 'You' : peer.name}
                                  </p>
                                  <p
                                    className={`text-[12px] truncate leading-snug mt-0.5 ${
                                      isSent ? 'text-white/80' : 'text-[#475569] dark:text-[#94A3B8]'
                                    }`}
                                  >
                                    {msg.replyTo.text}
                                  </p>
                                </button>
                              )}

                              {msg.imageDataUrl && (
                                <div className="relative mb-1.5 rounded-xl overflow-hidden">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setLightbox({
                                        url: msg.imageDataUrl!,
                                        name: msg.imageName || 'Shared Image',
                                      })
                                    }
                                    className="block focus:outline-none"
                                  >
                                    <img
                                      src={msg.imageDataUrl}
                                      alt={msg.imageName || 'Shared image'}
                                      className="max-h-[260px] max-w-full object-contain rounded-xl block"
                                    />
                                  </button>
                                  <button
                                    type="button"
                                    onTouchStart={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleDownloadImage(msg.imageDataUrl!, msg.imageName);
                                    }}
                                    className="absolute top-2 right-2 w-8 h-8 rounded-full bg-black/55 hover:bg-black/75 active:scale-95 backdrop-blur-sm text-white flex items-center justify-center transition-all shadow-sm"
                                    aria-label="Download photo"
                                    title="Download photo"
                                  >
                                    <Download className="w-4 h-4" strokeWidth={2.1} />
                                  </button>
                                </div>
                              )}

                              {msg.voiceNote && (
                                <div className="py-0.5">
                                  <VoiceMessagePlayer
                                    voiceNote={msg.voiceNote}
                                    isSent={isSent}
                                    autoPlay={!isSent && msg.id === latestIncomingPttId}
                                  />
                                </div>
                              )}

                              {msg.text && (
                                <p className="text-[14.5px] leading-[1.42] whitespace-pre-wrap break-words">
                                  {msg.text}
                                </p>
                              )}

                              {/* Clean inline timestamp & status ticks inside bubble */}
                              <div
                                className={`mt-1 flex items-center justify-end gap-1 text-[10.5px] leading-none tabular-nums ${
                                  isSent ? 'text-white/75' : 'text-[#64748B] dark:text-[#94A3B8]'
                                }`}
                              >
                                {msg.pinned && (
                                  <Pin
                                    className={`w-2.5 h-2.5 shrink-0 ${
                                      isSent ? 'text-white/90' : 'text-[#007AFF] dark:text-[#4DA3FF]'
                                    }`}
                                    aria-label="Pinned"
                                  />
                                )}
                                <span>{msg.timestamp}</span>
                                {renderStatusIcon(true)}
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Subtle Hover Actions (Desktop: Quick Reply + More/Reactions) */}
                        <div className="hidden sm:flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              startReplyToMessage(msg);
                            }}
                            className="w-7 h-7 rounded-full text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] hover:bg-white/80 dark:hover:bg-[#1A2536] flex items-center justify-center"
                            aria-label="Reply to message"
                            title="Reply"
                          >
                            <Reply className="w-4 h-4" strokeWidth={1.85} />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setReactionTargetId((prev) => (prev === msg.id ? null : msg.id));
                            }}
                            className="w-7 h-7 rounded-full text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] hover:bg-white/80 dark:hover:bg-[#1A2536] flex items-center justify-center"
                            aria-label="React to message"
                            title="React & Actions"
                          >
                            <SmilePlus className="w-4 h-4" strokeWidth={1.85} />
                          </button>
                        </div>
                      </div>

                      {/* Floating Quick-Reaction Bar */}
                      {isReactionOpen && (
                        <QuickReactionPicker
                          align={isSent ? 'right' : 'left'}
                          myReaction={msg.reactions?.[selfId]}
                          onPick={(emoji) => {
                            onReactMessage(msg.threadId, msg.id, emoji);
                            setReactionTargetId(null);
                          }}
                        />
                      )}
                    </div>

                    {/* Overlapping Corner Reaction Pill */}
                    <ReactionPill
                      reactions={msg.reactions}
                      align={isSent ? 'right' : 'left'}
                      onClick={() =>
                        setReactionTargetId((prev) => (prev === msg.id ? null : msg.id))
                      }
                    />

                    {/* Timestamp for file cards & jumbo emoji messages */}
                    {showOutsideMeta && (
                      <div className="mt-1 px-1 flex items-center gap-1 text-[11px] text-[#64748B] dark:text-[#94A3B8] tabular-nums">
                        {msg.pinned && (
                          <Pin className="w-3 h-3 text-[#007AFF] dark:text-[#4DA3FF] shrink-0" aria-label="Pinned" />
                        )}
                        <span>{msg.timestamp}</span>
                        {renderStatusIcon(false)}
                      </div>
                    )}
                  </div>
                </div>
              </motion.div>
            );
          })}
          <div ref={endRef} />
        </div>
      </div>

      {/* Copied Confirmation Toast */}
      {copiedToast && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute bottom-20 left-1/2 -translate-x-1/2 z-40 px-3.5 py-1.5 rounded-full bg-[#0F172A]/95 dark:bg-[#1A2536]/95 text-white text-xs font-medium shadow-xl border border-white/10 flex items-center gap-1.5"
        >
          <Check className="w-3.5 h-3.5 text-[#4DA3FF]" strokeWidth={2.2} />
          <span>Copied</span>
        </div>
      )}

      {/* Download Confirmation Toast with Quick Folder Switch */}
      {downloadToast && (
        <div
          role="status"
          aria-live="polite"
          className="absolute bottom-20 left-1/2 -translate-x-1/2 z-40 max-w-[92%] px-3.5 py-2 rounded-full bg-[#0F172A]/95 dark:bg-[#1A2536]/95 text-white text-xs font-medium shadow-xl border border-white/10 flex items-center gap-2"
        >
          <Check className="w-3.5 h-3.5 text-[#22C55E] shrink-0" strokeWidth={2.2} />
          <span className="truncate">{downloadToast.text}</span>
          {downloadToast.canChangeDir && (
            <button
              type="button"
              onClick={() => {
                setDownloadToast(null);
                void pickDownloadDirectory();
              }}
              className="text-[#4DA3FF] hover:underline font-semibold shrink-0 ml-1"
            >
              Change
            </button>
          )}
        </div>
      )}

      {/* Bottom Area: Long-Press Message Action Dock OR Normal Composer */}
      {selectedMessage ? (
        <MessageActionBottomBar
          isPinned={Boolean(selectedMessage.pinned)}
          canCopy={Boolean(selectedMessage.text && selectedMessage.text.trim())}
          canForward={Boolean(
            selectedMessage.text || selectedMessage.imageDataUrl || selectedMessage.voiceNote
          )}
          onReply={() => startReplyToMessage(selectedMessage)}
          onForward={() => {
            onForwardMessage({
              text: selectedMessage.text,
              imageDataUrl: selectedMessage.imageDataUrl,
              imageName: selectedMessage.imageName,
              voiceNote: selectedMessage.voiceNote,
            });
            setReactionTargetId(null);
          }}
          onTogglePin={() => {
            onPinMessage(
              selectedMessage.threadId,
              selectedMessage.id,
              !Boolean(selectedMessage.pinned)
            );
            setReactionTargetId(null);
          }}
          onCopy={() => {
            if (selectedMessage.text) {
              void handleCopyMessageText(selectedMessage.text);
            }
          }}
          onDelete={() => {
            onDeleteMessage(selectedMessage.threadId, selectedMessage.id);
            setReactionTargetId(null);
          }}
        />
      ) : (
        <div className="shrink-0 bg-white/95 dark:bg-[#111926]/95 backdrop-blur-xl border-t border-[#E5E9F0] dark:border-[#1F2D40] px-2 sm:px-4 lg:px-6 pt-2 pb-[max(10px,env(safe-area-inset-bottom))] relative z-20">
          <input ref={imageInputRef} type="file" accept="image/*" className="hidden" onChange={handlePhotoPick} />
          <input ref={fileInputRef} type="file" className="hidden" onChange={handleFilePick} />

          {/* Active Reply Preview Bar */}
          {replyingTo && (
            <div className="max-w-3xl mx-auto mb-2 px-3 py-1.5 rounded-xl bg-[#F5F7FA] dark:bg-[#162030] border border-[#E5E9F0] dark:border-[#1F2D40] border-l-[3px] border-l-[#007AFF] flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold text-[#007AFF] dark:text-[#4DA3FF] truncate leading-tight">
                  Replying to {replyingTo.senderName}
                </p>
                <p className="text-xs text-[#475569] dark:text-[#94A3B8] truncate leading-snug mt-0.5">
                  {replyingTo.text}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReplyingTo(null)}
                className="w-7 h-7 rounded-full hover:bg-[#E5E9F0]/70 dark:hover:bg-[#1A2536] text-[#64748B] flex items-center justify-center shrink-0 transition-colors"
                aria-label="Cancel reply"
              >
                <X className="w-3.5 h-3.5" strokeWidth={2} />
              </button>
            </div>
          )}

          {/* Compact Attachment Popover */}
          {showAttach && (
            <div className="absolute bottom-full left-3 mb-2 w-48 rounded-2xl bg-white dark:bg-[#111926] border border-[#E5E9F0] dark:border-[#1F2D40] p-1.5 shadow-[0_14px_34px_rgba(15,23,42,0.16)] z-30 space-y-1">
              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                className="w-full h-10 px-3 rounded-xl hover:bg-[#F5F7FA] dark:hover:bg-[#1A2536] text-[#0F172A] dark:text-[#F1F5F9] text-[13.5px] font-medium flex items-center gap-2.5 transition-colors"
              >
                <ImagePlus className="w-4 h-4 text-[#007AFF] dark:text-[#4DA3FF]" strokeWidth={1.9} />
                <span>Photo Gallery</span>
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full h-10 px-3 rounded-xl hover:bg-[#F5F7FA] dark:hover:bg-[#1A2536] text-[#0F172A] dark:text-[#F1F5F9] text-[13.5px] font-medium flex items-center gap-2.5 transition-colors"
              >
                <FileUp className="w-4 h-4 text-[#10B981]" strokeWidth={1.9} />
                <span>Send File</span>
              </button>
            </div>
          )}

          {/* Categorized Emoji Picker */}
          {showEmojiPicker && <EmojiPickerPanel onSelect={handleInsertEmoji} />}

          {isRecordingVoice || isStartingVoice ? (
          /* Inline Tap-to-Record Voice Bar with Cancel & Send */
          <div className="max-w-3xl mx-auto flex items-center gap-2">
            <button
              type="button"
              onClick={() => void finishVoiceRecording(true)}
              className="w-10 h-10 rounded-full bg-red-50 dark:bg-red-950/40 hover:bg-red-100 text-[#DC2626] dark:text-[#F87171] flex items-center justify-center shrink-0 transition-colors"
              aria-label="Cancel voice recording"
              title="Cancel"
            >
              <Trash2 className="w-[18px] h-[18px]" strokeWidth={1.9} />
            </button>

            <div className="flex-1 min-w-0 h-10 px-3.5 rounded-full bg-[#F5F7FA] dark:bg-[#1A2536] border border-red-200 dark:border-red-900/50 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 shrink-0">
                <span className="w-2.5 h-2.5 rounded-full bg-[#DC2626] animate-pulse" />
                <span className="text-xs font-semibold tabular-nums text-[#0F172A] dark:text-[#F1F5F9]">
                  {isStartingVoice ? 'Starting...' : formatVoiceTime(voiceElapsedMs)}
                </span>
              </div>

              <div className="flex-1 flex items-center justify-center gap-[3px] h-5 overflow-hidden" aria-hidden="true">
                {liveBars.map((amp, i) => (
                  <span
                    key={i}
                    style={{ height: `${Math.max(4, Math.round(amp * 20))}px` }}
                    className="w-[3px] rounded-full bg-[#007AFF] transition-[height] duration-75"
                  />
                ))}
              </div>
            </div>

            <button
              type="button"
              disabled={isStartingVoice}
              onClick={() => void finishVoiceRecording(false)}
              className="w-10 h-10 rounded-full bg-[#007AFF] hover:bg-[#0063D1] disabled:opacity-50 text-white flex items-center justify-center shrink-0 transition-colors shadow-[0_4px_12px_rgba(0,122,255,0.28)]"
              aria-label="Send voice message"
              title="Send Voice"
            >
              <SendHorizontal className="w-[18px] h-[18px]" strokeWidth={2} />
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="max-w-3xl mx-auto flex items-center gap-1">
            {/* Permanent Left Tools Slot */}
            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setShowAttach((v) => !v);
                  setShowEmojiPicker(false);
                }}
                className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                  showAttach
                    ? 'bg-[#007AFF] text-white'
                    : 'text-[#007AFF] dark:text-[#4DA3FF] hover:bg-[#EBF4FF] dark:hover:bg-[#122944]'
                }`}
                aria-label="Attach photo or file"
                title="Attach"
              >
                {showAttach ? (
                  <X className="w-5 h-5" strokeWidth={2} />
                ) : (
                  <Plus className="w-5 h-5" strokeWidth={2} />
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowAttach(false);
                  setShowEmojiPicker(false);
                  setIsCameraOpen(true);
                }}
                className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 text-[#007AFF] dark:text-[#4DA3FF] hover:bg-[#EBF4FF] dark:hover:bg-[#122944] transition-colors"
                aria-label="Take a photo with camera"
                title="Camera"
              >
                <Camera className="w-[19px] h-[19px]" strokeWidth={1.85} />
              </button>

              <button
                type="button"
                onClick={() => void startVoiceRecording()}
                className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 text-[#007AFF] dark:text-[#4DA3FF] hover:bg-[#EBF4FF] dark:hover:bg-[#122944] transition-colors"
                aria-label="Record voice message"
                title="Record Voice Message"
              >
                <Mic className="w-[19px] h-[19px]" strokeWidth={1.85} />
              </button>
            </div>

            {/* Stable Message Input Pill */}
            <div className="flex-1 min-w-0 h-10 pl-3.5 pr-1.5 rounded-[22px] bg-[#EFF2F7] dark:bg-[#1A2536] border border-transparent focus-within:bg-white dark:focus-within:bg-[#111926] focus-within:border-[#007AFF] flex items-center gap-1 transition-colors">
              <input
                ref={inputRef}
                type="text"
                enterKeyHint="send"
                autoComplete="off"
                value={draft}
                onFocus={() => {
                  setShowEmojiPicker(false);
                  setShowAttach(false);
                }}
                onChange={(e) => {
                  caretPosRef.current = {
                    start: e.target.selectionStart ?? e.target.value.length,
                    end: e.target.selectionEnd ?? e.target.value.length,
                  };
                  handleDraftChange(e.target.value);
                }}
                onSelect={syncCaretFromInput}
                onKeyUp={syncCaretFromInput}
                onClick={syncCaretFromInput}
                onBlur={() => {
                  syncCaretFromInput();
                  stopTypingSignal();
                }}
                placeholder="Message"
                className="flex-1 min-w-0 bg-transparent text-[14.5px] text-[#0F172A] dark:text-[#F1F5F9] placeholder:text-[#94A3B8] focus:outline-none"
              />

              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  syncCaretFromInput();
                  setShowAttach(false);
                  setShowEmojiPicker((prev) => {
                    const next = !prev;
                    if (next) {
                      inputRef.current?.blur();
                    }
                    return next;
                  });
                }}
                className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                  showEmojiPicker
                    ? 'bg-[#007AFF] text-white'
                    : 'text-[#64748B] dark:text-[#94A3B8] hover:text-[#007AFF] hover:bg-[#EBF4FF] dark:hover:bg-[#122944]'
                }`}
                aria-label="Emoji picker"
              >
                <Smile className="w-[19px] h-[19px]" strokeWidth={1.85} />
              </button>
            </div>

            {/* Single Stable Right Action Button */}
            <div className="shrink-0">
              <button
                type={hasTypedText ? 'submit' : 'button'}
                onMouseDown={(e) => {
                  if (hasTypedText) e.preventDefault();
                }}
                onClick={hasTypedText ? undefined : handleQuickThumbsUp}
                className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-all active:scale-95 ${
                  hasTypedText
                    ? 'bg-[#007AFF] hover:bg-[#0063D1] text-white shadow-[0_3px_10px_rgba(0,122,255,0.28)]'
                    : 'text-[#007AFF] dark:text-[#4DA3FF] hover:bg-[#EBF4FF] dark:hover:bg-[#122944]'
                }`}
                aria-label={hasTypedText ? 'Send message' : 'Send thumbs up'}
                title={hasTypedText ? 'Send' : 'Send 👍'}
              >
                {hasTypedText ? (
                  <SendHorizontal className="w-[18px] h-[18px]" strokeWidth={2} />
                ) : (
                  <ThumbsUp className="w-[19px] h-[19px] fill-current" strokeWidth={1.85} />
                )}
              </button>
            </div>
          </form>
          )}
        </div>
      )}

      {/* Live Camera Capture Modal */}
      <CameraCaptureModal
        isOpen={isCameraOpen}
        onCaptureSend={handleCameraSend}
        onClose={() => setIsCameraOpen(false)}
      />

      {/* Fullscreen Image Lightbox */}
      {lightbox && (
        <div
          className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-4"
          onClick={() => setLightbox(null)}
        >
          <div
            className="fixed top-[max(16px,env(safe-area-inset-top))] right-4 flex items-center gap-2"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => void handleDownloadImage(lightbox.url, lightbox.name)}
              className="h-10 px-3.5 rounded-full bg-white/15 hover:bg-white/25 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              aria-label="Download image"
            >
              <Download className="w-4 h-4" strokeWidth={2} />
              <span>Save</span>
            </button>
            <button
              type="button"
              onClick={() => setLightbox(null)}
              className="w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition-colors"
              aria-label="Close image preview"
            >
              <X className="w-5 h-5" strokeWidth={2} />
            </button>
          </div>
          <img
            src={lightbox.url}
            alt={lightbox.name}
            className="max-h-[88vh] max-w-[94vw] object-contain rounded-xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

    </div>
  );
};
