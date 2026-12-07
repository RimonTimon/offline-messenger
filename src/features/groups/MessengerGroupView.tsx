import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowLeft,
  Camera,
  Check,
  Clock,
  Download,
  FileUp,
  Forward,
  ImagePlus,
  Info,
  Lock,
  LogOut,
  Mic,
  Pin,
  Plus,
  Radio,
  Reply,
  SendHorizontal,
  Smile,
  SmilePlus,
  ThumbsUp,
  Trash2,
  Unlock,
  Users,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { CameraCaptureModal } from '../../components/CameraCaptureModal';
import { EmojiPickerPanel } from '../../components/EmojiPickerPanel';
import type { ForwardablePayload } from '../../components/ForwardMessageModal';
import { LiveSignalIndicator, type SignalBars } from '../../components/LiveSignalIndicator';
import { MessageActionBottomBar } from '../../components/MessageActionBottomBar';
import { QuickReactionPicker, ReactionPill } from '../../components/MessageReactionBar';
import { OpenLoungeIcon } from '../../components/OpenLoungeIcon';
import { PeerAvatar } from '../../components/PeerAvatar';
import {
  downloadFileToConfiguredDirectory,
  getDownloadDirectoryInfo,
  pickDownloadDirectory,
} from '../../services/downloadManager';
import { copyTextToClipboard, triggerNativeHaptic } from '../../services/localServerBridge';
import {
  GroupCallRoomSnapshot,
  GroupMessage,
  GroupRoom,
  MessageReplyPreview,
  Peer,
  WalkieTalkieChannelState,
} from '../../types';
import { RecordedPttClip, WalkieTalkieRecorder } from '../../utils/audioRecorder';
import { getEmojiDisplayMode } from '../../utils/emoji';
import { compressAvatarPhoto, compressChatPhoto } from '../../utils/imageCompress';
import { soundEngine } from '../../utils/sound';
import {
  LiveWalkieTalkieTransmitter,
  type WalkieTalkieChunk,
} from '../../utils/walkieTalkieAudio';
import { FileTransferCard } from '../chats/FileTransferCard';
import { VoiceMessagePlayer } from './VoiceMessagePlayer';

interface MessengerGroupViewProps {
  selfId: string;
  isHost: boolean;
  group: GroupRoom;
  peers: Peer[];
  messages: GroupMessage[];
  autoPlayPtt: boolean;
  isSocketConnected: boolean;
  localLatencyMs: number | null;
  localSignalBars: SignalBars;
  walkieState?: WalkieTalkieChannelState | null;
  walkieLiveLevel: number;
  walkieMuted: boolean;
  latestIncomingPttId: string | null;
  activeGroupCall?: GroupCallRoomSnapshot | null;
  isInThisGroupCall?: boolean;
  isJoiningGroupCall?: boolean;
  mediaBaseUrl?: string | null;
  onBack: () => void;
  onStartOrJoinGroupCall: (groupId: string, groupName: string) => void;
  onToggleAutoPlayPtt: () => void;
  onToggleWalkieMute: () => void;
  onUnlockWalkieAudio: () => void;
  onWalkieStart: (groupId: string) => void;
  onWalkieChunk: (groupId: string, chunk: WalkieTalkieChunk) => void;
  onWalkieStop: (groupId: string) => void;
  onUpdateGroupAvatar: (groupId: string, avatarUrl: string | null) => void;
  onSendText: (groupId: string, text: string, replyTo?: MessageReplyPreview) => void;
  onSendImage: (
    groupId: string,
    imageDataUrl: string,
    imageName: string,
    caption?: string,
    replyTo?: MessageReplyPreview
  ) => void;
  onSendFile: (groupId: string, file: File) => void;
  onSendPtt: (groupId: string, clip: RecordedPttClip, replyTo?: MessageReplyPreview) => void;
  onReactMessage: (groupId: string, messageId: string, emoji: string) => void;
  onDeleteMessage: (groupId: string, messageId: string) => void;
  onPinMessage: (groupId: string, messageId: string, pinned: boolean) => void;
  onForwardMessage: (payload: ForwardablePayload) => void;
  onToggleFilePause: (transferId: string) => void;
  onLeaveGroup: (groupId: string) => void;
}

export const MessengerGroupView: React.FC<MessengerGroupViewProps> = ({
  selfId,
  isHost,
  group,
  peers,
  messages,
  autoPlayPtt,
  isSocketConnected,
  localLatencyMs,
  localSignalBars,
  walkieState,
  walkieLiveLevel,
  walkieMuted,
  latestIncomingPttId,
  activeGroupCall,
  isInThisGroupCall = false,
  isJoiningGroupCall = false,
  mediaBaseUrl = null,
  onBack,
  onStartOrJoinGroupCall,
  onToggleAutoPlayPtt,
  onToggleWalkieMute,
  onUnlockWalkieAudio,
  onWalkieStart,
  onWalkieChunk,
  onWalkieStop,
  onUpdateGroupAvatar,
  onSendText,
  onSendImage,
  onSendFile,
  onSendPtt,
  onReactMessage,
  onDeleteMessage,
  onPinMessage,
  onForwardMessage,
  onToggleFilePause,
  onLeaveGroup,
}) => {
  const [draft, setDraft] = useState('');
  const [showInfo, setShowInfo] = useState(false);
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

  // Tap-to-Record Voice Message state (with Cancel & Send)
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [isStartingVoice, setIsStartingVoice] = useState(false);
  const [voiceElapsedMs, setVoiceElapsedMs] = useState(0);
  const [liveBars, setLiveBars] = useState<number[]>(Array(14).fill(0.22));
  const voiceStartRef = useRef<number | null>(null);
  const recorderRef = useRef<WalkieTalkieRecorder | null>(null);

  // Real-Time Group Walkie-Talkie Mode state
  const [isWalkieOpen, setIsWalkieOpen] = useState(false);
  const [isHandsFreeLock, setIsHandsFreeLock] = useState(false);
  const [isLocalTransmitting, setIsLocalTransmitting] = useState(false);
  const [localTxLevel, setLocalTxLevel] = useState(0.2);
  const [txElapsedSec, setTxElapsedSec] = useState(0);
  const transmitterRef = useRef<LiveWalkieTalkieTransmitter | null>(null);
  const txStartedAtRef = useRef<number | null>(null);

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
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const groupAvatarInputRef = useRef<HTMLInputElement | null>(null);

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

  const peerById = useMemo(() => {
    const map = new Map<string, Peer>();
    for (const p of peers) map.set(p.id, p);
    return map;
  }, [peers]);

  const resolveMemberName = useCallback(
    (memberId?: string | null, fallback?: string | null) => {
      if (!memberId) return fallback || 'Member';
      if (memberId === selfId) return 'You';
      return peerById.get(memberId)?.name || fallback || 'Member';
    },
    [peerById, selfId]
  );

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
          : `group-photo-${Date.now()}.jpg`;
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

  const buildReplyPreview = useCallback(
    (msg: GroupMessage): MessageReplyPreview => {
      const snippet = msg.text?.trim()
        ? msg.text.trim().slice(0, 140)
        : msg.fileTransfer
          ? `File: ${msg.fileTransfer.name}`
          : msg.imageDataUrl
            ? 'Photo'
            : msg.voiceNote
              ? 'Voice message'
              : 'Message';
      return {
        id: msg.id,
        senderId: msg.senderId,
        senderName: resolveMemberName(msg.senderId, msg.senderName),
        text: snippet,
      };
    },
    [resolveMemberName]
  );

  const startReplyToMessage = useCallback(
    (msg: GroupMessage) => {
      setReactionTargetId(null);
      setReplyingTo(buildReplyPreview(msg));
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

  const groupMembers = useMemo(() => {
    if (!group.memberIds || group.memberIds.length === 0) {
      return peers.filter((p) => p.online);
    }
    const idSet = new Set(group.memberIds);
    return peers.filter((p) => idSet.has(p.id));
  }, [group.memberIds, peers]);

  const memberCount = Math.max(
    1,
    group.memberIds && group.memberIds.length > 0 ? group.memberIds.length : groupMembers.length
  );

  const activeSpeakerId = walkieState?.activeSpeakerId ?? null;
  const activeSpeakerDisplayName = activeSpeakerId
    ? resolveMemberName(activeSpeakerId, walkieState?.activeSpeakerName)
    : walkieState?.activeSpeakerName || 'Member';
  const isRemoteTalking = Boolean(activeSpeakerId && activeSpeakerId !== selfId);
  const isSelfHoldingFloor = isLocalTransmitting || activeSpeakerId === selfId;
  const displayedWalkieLevel = isLocalTransmitting
    ? localTxLevel
    : isRemoteTalking
      ? walkieLiveLevel
      : 0.15;

  const stopWalkieTransmit = useCallback(() => {
    if (transmitterRef.current) {
      transmitterRef.current.stop();
      transmitterRef.current = null;
    }
    if (txStartedAtRef.current !== null) {
      txStartedAtRef.current = null;
      soundEngine.playPttEnd();
    }
    setIsLocalTransmitting(false);
    setLocalTxLevel(0.2);
    setTxElapsedSec(0);
    onWalkieStop(group.id);
  }, [group.id, onWalkieStop]);

  const startWalkieTransmit = useCallback(async () => {
    if (isLocalTransmitting || isRemoteTalking || !isSocketConnected) return;
    setMicError(null);
    onUnlockWalkieAudio();

    // Stop any regular voice recording if active
    if (recorderRef.current) {
      void recorderRef.current.stop(true);
      recorderRef.current = null;
      setIsRecordingVoice(false);
      setIsStartingVoice(false);
    }

    const transmitter = new LiveWalkieTalkieTransmitter();
    transmitterRef.current = transmitter;

    try {
      onWalkieStart(group.id);
      await transmitter.start(
        (chunk) => {
          onWalkieChunk(group.id, chunk);
        },
        (lvl) => {
          setLocalTxLevel(lvl);
        }
      );
      if (transmitterRef.current !== transmitter) {
        transmitter.stop();
        return;
      }
      txStartedAtRef.current = Date.now();
      setTxElapsedSec(0);
      setIsLocalTransmitting(true);
      soundEngine.playPttStart();
    } catch (err) {
      transmitter.stop();
      if (transmitterRef.current === transmitter) {
        transmitterRef.current = null;
      }
      onWalkieStop(group.id);
      setIsLocalTransmitting(false);
      setMicError(
        err instanceof Error ? err.message : 'Microphone access required over HTTPS.'
      );
    }
  }, [
    group.id,
    isLocalTransmitting,
    isRemoteTalking,
    isSocketConnected,
    onUnlockWalkieAudio,
    onWalkieChunk,
    onWalkieStart,
    onWalkieStop,
  ]);

  // Stop local walkie-talkie transmission if another peer took the floor
  useEffect(() => {
    if (isRemoteTalking && isLocalTransmitting) {
      stopWalkieTransmit();
    }
  }, [isRemoteTalking, isLocalTransmitting, stopWalkieTransmit]);

  useEffect(() => {
    if (!isLocalTransmitting) return;
    const t = window.setInterval(() => {
      if (txStartedAtRef.current !== null) {
        setTxElapsedSec(Math.floor((Date.now() - txStartedAtRef.current) / 1000));
      }
    }, 250);
    return () => window.clearInterval(t);
  }, [isLocalTransmitting]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [group.id, messages.length]);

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

      if (transmitterRef.current) {
        transmitterRef.current.stop();
        transmitterRef.current = null;
        txStartedAtRef.current = null;
        onWalkieStop(group.id);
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
      setIsLocalTransmitting(false);
    };
  }, [group.id, onWalkieStop]);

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

  useEffect(() => {
    if (!isRecordingVoice) return;
    const t = window.setInterval(() => {
      if (voiceStartRef.current !== null) {
        setVoiceElapsedMs(Date.now() - voiceStartRef.current);
      }
    }, 100);
    return () => window.clearInterval(t);
  }, [isRecordingVoice]);

  const syncCaretFromInput = useCallback(() => {
    const input = inputRef.current;
    if (input && typeof input.selectionStart === 'number') {
      caretPosRef.current = {
        start: input.selectionStart,
        end: input.selectionEnd ?? input.selectionStart,
      };
    }
  }, []);

  const handleDraftChange = useCallback((value: string) => {
    setDraft(value);
  }, []);

  // Insert emoji at tracked caret position without forcing Android soft-keyboard reload
  const handleInsertEmoji = useCallback((emoji: string) => {
    setDraft((prev) => {
      const clampedStart = Math.max(0, Math.min(prev.length, caretPosRef.current.start));
      const clampedEnd = Math.max(clampedStart, Math.min(prev.length, caretPosRef.current.end));
      const nextVal = prev.slice(0, clampedStart) + emoji + prev.slice(clampedEnd);
      const nextCaret = clampedStart + emoji.length;
      caretPosRef.current = { start: nextCaret, end: nextCaret };
      return nextVal;
    });
    triggerNativeHaptic('light');
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) return;
    onSendText(group.id, cleaned, replyingTo ?? undefined);
    soundEngine.playMessageSent();
    triggerNativeHaptic('light');
    setDraft('');
    setReplyingTo(null);
    caretPosRef.current = { start: 0, end: 0 };
    setShowEmojiPicker(false);
  };

  const handleQuickThumbsUp = () => {
    onSendText(group.id, '👍', replyingTo ?? undefined);
    soundEngine.playMessageSent();
    triggerNativeHaptic('light');
    setReplyingTo(null);
    setShowEmojiPicker(false);
  };

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setShowAttach(false);
    setMicError(null);
    try {
      const dataUrl = await compressChatPhoto(file);
      onSendImage(group.id, dataUrl, file.name, draft.trim() || undefined, replyingTo ?? undefined);
      setDraft('');
      setReplyingTo(null);
      caretPosRef.current = { start: 0, end: 0 };
      soundEngine.playMessageSent();
    } catch {
      setMicError('Could not process that photo.');
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setShowAttach(false);
    setMicError(null);
    onSendFile(group.id, file);
  };

  const handleGroupAvatarPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setMicError(null);
    try {
      const dataUrl = await compressAvatarPhoto(file, 256);
      onUpdateGroupAvatar(group.id, dataUrl);
    } catch {
      setMicError('Could not update group photo.');
    }
  };

  const handleCameraSend = (imageDataUrl: string, imageName: string, caption?: string) => {
    onSendImage(
      group.id,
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

  // Tap-to-Record Voice Message (Cancel / Send)
  const startVoiceRecording = async () => {
    if (isRecordingVoice || isStartingVoice) return;
    if (isLocalTransmitting) stopWalkieTransmit();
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
      onSendPtt(group.id, clip, replyingTo ?? undefined);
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

  const handleTouchStartMessage = (msg: GroupMessage, e: React.TouchEvent) => {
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
      setShowEmojiPicker(false);
      setReactionTargetId(msg.id);
    }, 320);
  };

  const handleTouchMoveMessage = (msg: GroupMessage, e: React.TouchEvent) => {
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

  const handleTouchEndMessage = (msg: GroupMessage) => {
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

  const handleTriggerGroupCall = () => {
    if (isLocalTransmitting) {
      stopWalkieTransmit();
    }
    setIsWalkieOpen(false);
    onStartOrJoinGroupCall(group.id, group.name);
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
      <input
        ref={groupAvatarInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => void handleGroupAvatarPick(e)}
      />

      {/* Group Top Bar: Back, Avatar, Name, Live Signal, Walkie-Talkie Toggle, Video Call, Info */}
      <header className="shrink-0 pt-[env(safe-area-inset-top)] bg-white/95 dark:bg-[#161B22]/95 backdrop-blur-xl border-b border-[#E6E8EC] dark:border-[#282E37] z-20">
        <div className="h-14 px-2 sm:px-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="w-10 h-10 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#4DA3FF] hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] active:scale-95 transition-all shrink-0 md:hidden"
              aria-label="Back to groups"
            >
              <ArrowLeft className="w-5 h-5" strokeWidth={1.9} />
            </button>

            <button
              type="button"
              onClick={() => setShowInfo(true)}
              className="w-9 h-9 rounded-full shrink-0 flex items-center justify-center text-white overflow-hidden focus:outline-none ring-1 ring-black/[0.06]"
              style={
                !group.avatarUrl && group.id === 'group-broadcast'
                  ? undefined
                  : { backgroundColor: group.accentColor }
              }
              aria-label="Open group info"
            >
              {group.avatarUrl ? (
                <img
                  src={group.avatarUrl}
                  alt={group.name}
                  className="w-full h-full object-cover"
                />
              ) : group.id === 'group-broadcast' ? (
                <OpenLoungeIcon size="sm" />
              ) : (
                <Users className="w-4 h-4" strokeWidth={1.85} />
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowInfo(true)}
              className="min-w-0 text-left focus:outline-none"
            >
              <h2 className="text-[15px] font-semibold text-[#111827] dark:text-[#E9EDF2] truncate leading-tight">
                {group.name}
              </h2>
              <p className="text-[12.5px] text-[#65676B] dark:text-[#9CA3AF] truncate leading-tight tabular-nums mt-0.5">
                {isRemoteTalking
                  ? `${activeSpeakerDisplayName} talking live...`
                  : isSelfHoldingFloor
                    ? 'Transmitting live...'
                    : `${memberCount} ${memberCount === 1 ? 'member' : 'members'}`}
              </p>
            </button>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            <LiveSignalIndicator
              bars={localSignalBars}
              latencyMs={localLatencyMs}
              connected={isSocketConnected}
              className="mr-0.5"
            />

            {/* Walkie-Talkie Mode Toggle */}
            <button
              type="button"
              onClick={() => {
                onUnlockWalkieAudio();
                setIsWalkieOpen((prev) => {
                  if (prev && isLocalTransmitting) {
                    stopWalkieTransmit();
                  }
                  return !prev;
                });
              }}
              className={`w-10 h-10 rounded-full flex items-center justify-center transition-all active:scale-95 shrink-0 ${
                isWalkieOpen || isRemoteTalking || isSelfHoldingFloor
                  ? 'bg-[#ECFDF5] dark:bg-[#0D2E26] text-[#10B981]'
                  : 'text-[#007AFF] dark:text-[#4DA3FF] hover:bg-[#EBF4FF] dark:hover:bg-[#122944]'
              }`}
              aria-label="Toggle Group Walkie-Talkie Mode"
              title="Walkie-Talkie Mode"
            >
              <Radio className="w-[19px] h-[19px]" strokeWidth={1.85} />
            </button>

            {/* Group Video Call */}
            <button
              type="button"
              disabled={!isSocketConnected || isJoiningGroupCall}
              onClick={handleTriggerGroupCall}
              className={`w-10 h-10 rounded-full flex items-center justify-center transition-all active:scale-95 shrink-0 relative disabled:opacity-45 ${
                activeGroupCall
                  ? 'bg-[#ECFDF5] dark:bg-[#0D2E26] text-[#10B981]'
                  : 'text-[#007AFF] dark:text-[#4DA3FF] hover:bg-[#EBF4FF] dark:hover:bg-[#122944]'
              }`}
              aria-label={
                isInThisGroupCall
                  ? 'Return to group video call'
                  : activeGroupCall
                    ? 'Join active group video call'
                    : 'Start group video call'
              }
              title={
                isInThisGroupCall
                  ? 'Return to Call'
                  : activeGroupCall
                    ? `Join Group Call (${activeGroupCall.participants.length})`
                    : 'Start Group Video Call'
              }
            >
              <Video className="w-[20px] h-[20px]" strokeWidth={1.85} />
              {activeGroupCall && (
                <span
                  className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#10B981] ring-2 ring-white dark:ring-[#111926]"
                  aria-hidden="true"
                />
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowInfo(true)}
              className="w-10 h-10 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#4DA3FF] hover:bg-[#EBF4FF] dark:hover:bg-[#122944] active:scale-95 transition-all shrink-0"
              aria-label="Group info"
              title="Group Info"
            >
              <Info className="w-[19px] h-[19px]" strokeWidth={1.85} />
            </button>
          </div>
        </div>
      </header>

      {/* Minimal Live Group Video Call Join Strip */}
      {activeGroupCall && (
        <div className="shrink-0 px-3.5 sm:px-4 py-2 bg-[#EBF4FF] dark:bg-[#122944] border-b border-[#C5DFFF] dark:border-[#1E3A5F] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Video className="w-4 h-4 text-[#007AFF] dark:text-[#4DA3FF] shrink-0" strokeWidth={1.9} />
            <p className="text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9] truncate tabular-nums">
              {isInThisGroupCall
                ? `In call · ${activeGroupCall.participants.length} joined`
                : `Video call · ${activeGroupCall.participants.length} in call`}
            </p>
          </div>

          <button
            type="button"
            disabled={isJoiningGroupCall}
            onClick={handleTriggerGroupCall}
            className="h-8 px-4 rounded-full bg-[#007AFF] hover:bg-[#0063D1] active:scale-95 disabled:opacity-55 text-white text-xs font-semibold shrink-0 transition-all whitespace-nowrap"
          >
            {isInThisGroupCall ? 'Return' : isJoiningGroupCall ? 'Joining...' : 'Join'}
          </button>
        </div>
      )}

      {/* Live Incoming Walkie-Talkie Strip */}
      {isRemoteTalking && !isWalkieOpen && (
        <div className="shrink-0 px-4 py-2 bg-[#ECFDF5] dark:bg-[#0D2E26] border-b border-[#A7F3D0] dark:border-[#134E3A] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Radio className="w-4 h-4 text-[#10B981] shrink-0" strokeWidth={1.9} />
            <p className="text-xs font-medium text-[#065F46] dark:text-[#A7F3D0] truncate">
              <span className="font-semibold text-[#0F172A] dark:text-white">
                {activeSpeakerDisplayName}
              </span>{' '}
              is live on Walkie-Talkie
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              onUnlockWalkieAudio();
              setIsWalkieOpen(true);
            }}
            className="px-3 py-1 rounded-full bg-[#10B981] text-white text-[11px] font-semibold shrink-0 hover:bg-[#059669] transition-colors whitespace-nowrap"
          >
            Open Radio
          </button>
        </div>
      )}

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
                Pinned · {resolveMemberName(pinnedMessage.senderId, pinnedMessage.senderName)}
              </p>
              <p className="text-xs text-[#475569] dark:text-[#94A3B8] truncate leading-tight mt-0.5">
                {pinnedMessage.text ||
                  (pinnedMessage.fileTransfer
                    ? `File: ${pinnedMessage.fileTransfer.name}`
                    : pinnedMessage.imageDataUrl
                      ? 'Photo'
                      : pinnedMessage.voiceNote
                        ? 'Voice message'
                        : 'Message')}
              </p>
            </div>
          </button>
          <button
            type="button"
            onClick={() => onPinMessage(group.id, pinnedMessage.id, false)}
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

      {/* Theme-Aware Default Group Chat Wallpaper Feed */}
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
              {group.id === 'group-broadcast' && !group.avatarUrl ? (
                <OpenLoungeIcon size="lg" />
              ) : (
                <div
                  className="w-16 h-16 rounded-full flex items-center justify-center text-white overflow-hidden ring-1 ring-black/[0.06]"
                  style={{ backgroundColor: group.accentColor }}
                >
                  {group.avatarUrl ? (
                    <img src={group.avatarUrl} alt={group.name} className="w-full h-full object-cover" />
                  ) : (
                    <Users className="w-7 h-7" strokeWidth={1.85} />
                  )}
                </div>
              )}
              <h3 className="mt-3.5 text-[17px] font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                {group.name}
              </h3>
              <p className="mt-1 text-[13px] text-[#64748B] dark:text-[#94A3B8] max-w-[270px]">
                {group.description || 'Everyone in this local group can chat, send voice notes, or use Walkie-Talkie.'}
              </p>
              <button
                type="button"
                onClick={() => onSendText(group.id, '👋')}
                className="mt-4 h-9 px-4 rounded-full bg-white dark:bg-[#162030] border border-[#E5E9F0] dark:border-[#1F2D40] hover:border-[#007AFF]/40 text-[13px] font-semibold text-[#007AFF] dark:text-[#4DA3FF] shadow-xs active:scale-95 transition-all"
              >
                Say hi to the group 👋
              </button>
            </div>
          )}

          {messages.map((msg, idx) => {
            const isSent = msg.senderId === selfId;
            const prevMsg = messages[idx - 1];
            const nextMsg = messages[idx + 1];
            const isFirstInGroup = !prevMsg || prevMsg.senderId !== msg.senderId;
            const isLastInGroup = !nextMsg || nextMsg.senderId !== msg.senderId;
            const isMediaOnly = Boolean(
              msg.imageDataUrl &&
                !msg.text &&
                !msg.voiceNote &&
                !msg.fileTransfer &&
                !msg.replyTo &&
                !msg.forwarded
            );
            const emojiMode =
              !msg.imageDataUrl &&
              !msg.voiceNote &&
              !msg.fileTransfer &&
              !msg.replyTo &&
              !msg.forwarded
                ? getEmojiDisplayMode(msg.text)
                : 'none';
            const showOutsideMeta = Boolean(msg.fileTransfer || emojiMode !== 'none');
            const senderPeer = peerById.get(msg.senderId);
            const isReactionOpen = reactionTargetId === msg.id;
            const isHighlighted = highlightedMessageId === msg.id;
            const swipeOffset = swipeState?.msgId === msg.id ? swipeState.offsetX : 0;
            const swipeMagnitude = Math.abs(swipeOffset);
            const swipeReady = swipeMagnitude >= 42;

            const bubbleRadiusClass = isSent
              ? `rounded-[20px] ${!isFirstInGroup ? 'rounded-tr-[6px]' : ''} rounded-br-[6px]`
              : `rounded-[20px] ${!isFirstInGroup ? 'rounded-tl-[6px]' : ''} rounded-bl-[6px]`;

            const senderDisplayName = senderPeer?.name || msg.senderName;
            const senderInitials =
              senderPeer?.initials ||
              senderDisplayName
                .split(/\s+/)
                .map((w) => w[0])
                .join('')
                .slice(0, 2)
                .toUpperCase();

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
                          name={senderDisplayName}
                          initials={senderInitials || 'P'}
                          accentColor={senderPeer?.accentColor || msg.senderColor || '#007AFF'}
                          avatarUrl={senderPeer?.avatarUrl}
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
                    {!isSent && isFirstInGroup && (
                      <span className="text-[11.5px] font-semibold text-[#64748B] dark:text-[#94A3B8] ml-3 mb-1">
                        {senderDisplayName}
                      </span>
                    )}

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
                                    name: msg.imageName || 'Photo',
                                  })
                                }
                                className="block focus:outline-none"
                              >
                                <img
                                  src={msg.imageDataUrl}
                                  alt={msg.imageName || 'Shared photo'}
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
                                    {resolveMemberName(msg.replyTo.senderId, msg.replyTo.senderName)}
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
                                        name: msg.imageName || 'Photo',
                                      })
                                    }
                                    className="block focus:outline-none"
                                  >
                                    <img
                                      src={msg.imageDataUrl}
                                      alt={msg.imageName || 'Shared photo'}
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
                                    autoPlay={autoPlayPtt && !isSent && msg.id === latestIncomingPttId}
                                  />
                                </div>
                              )}

                              {msg.text && (
                                <p className="text-[14.5px] leading-[1.42] whitespace-pre-wrap break-words">
                                  {msg.text}
                                </p>
                              )}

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
                                {isSent && msg.status === 'pending' && !isSocketConnected && (
                                  <Clock className="w-2.5 h-2.5 text-amber-200" strokeWidth={2.2} />
                                )}
                              </div>
                            </div>
                          )}
                        </div>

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

                      {isReactionOpen && (
                        <QuickReactionPicker
                          align={isSent ? 'right' : 'left'}
                          myReaction={msg.reactions?.[selfId]}
                          onPick={(emoji) => {
                            onReactMessage(group.id, msg.id, emoji);
                            setReactionTargetId(null);
                          }}
                        />
                      )}
                    </div>

                    <ReactionPill
                      reactions={msg.reactions}
                      align={isSent ? 'right' : 'left'}
                      onClick={() =>
                        setReactionTargetId((prev) => (prev === msg.id ? null : msg.id))
                      }
                    />

                    {showOutsideMeta && (
                      <div className="mt-1 px-1 flex items-center gap-1 text-[11px] text-[#64748B] dark:text-[#94A3B8] tabular-nums">
                        {msg.pinned && (
                          <Pin className="w-3 h-3 text-[#007AFF] dark:text-[#4DA3FF] shrink-0" aria-label="Pinned" />
                        )}
                        <span>{msg.timestamp}</span>
                        {isSent && msg.status === 'pending' && !isSocketConnected && (
                          <span
                            className="text-[#D97706]"
                            title="Queued offline — auto-retrying"
                          >
                            <Clock className="w-3 h-3" strokeWidth={2.2} />
                          </span>
                        )}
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

      {/* Real-Time Group Walkie-Talkie Deck */}
      {isWalkieOpen && !selectedMessage && (
        <div className="shrink-0 bg-[#F5F7FA] dark:bg-[#111926] border-t border-[#E5E9F0] dark:border-[#1F2D40] px-4 py-3.5 z-20 select-none">
          <div className="max-w-3xl mx-auto">
            {/* Radio Channel Header */}
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2 min-w-0">
                <Radio
                  className={`w-4 h-4 shrink-0 ${
                    isLocalTransmitting
                      ? 'text-[#DC2626]'
                      : isRemoteTalking
                        ? 'text-[#10B981]'
                        : 'text-[#007AFF] dark:text-[#4DA3FF]'
                  }`}
                  strokeWidth={1.9}
                />
                <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9] truncate">
                  {isLocalTransmitting
                    ? `On Air · ${formatVoiceTime(txElapsedSec * 1000)}`
                    : isRemoteTalking
                      ? `${activeSpeakerDisplayName} speaking...`
                      : !isSocketConnected
                        ? 'Reconnecting...'
                        : 'Walkie-Talkie Ready'}
                </span>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    onUnlockWalkieAudio();
                    onToggleWalkieMute();
                  }}
                  className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                    walkieMuted
                      ? 'bg-red-50 dark:bg-red-950/40 text-[#DC2626]'
                      : 'hover:bg-[#E5E9F0] dark:hover:bg-[#1A2536] text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A]'
                  }`}
                  aria-label={walkieMuted ? 'Unmute Walkie-Talkie speaker' : 'Mute Walkie-Talkie speaker'}
                  title={walkieMuted ? 'Speaker Muted' : 'Speaker On'}
                >
                  {walkieMuted ? (
                    <VolumeX className="w-4 h-4" strokeWidth={1.9} />
                  ) : (
                    <Volume2 className="w-4 h-4" strokeWidth={1.9} />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (isLocalTransmitting) stopWalkieTransmit();
                    setIsWalkieOpen(false);
                  }}
                  className="w-8 h-8 rounded-full hover:bg-[#E5E9F0] dark:hover:bg-[#1A2536] text-[#64748B] hover:text-[#0F172A] flex items-center justify-center transition-colors"
                  aria-label="Close Walkie-Talkie panel"
                  title="Close"
                >
                  <X className="w-4 h-4" strokeWidth={2} />
                </button>
              </div>
            </div>

            {/* Tactile Push-to-Talk Control Row */}
            <div className="flex items-center justify-center gap-5">
              {/* Hands-Free Lock Mode Toggle */}
              <button
                type="button"
                onClick={() => {
                  if (isLocalTransmitting) stopWalkieTransmit();
                  setIsHandsFreeLock((v) => !v);
                }}
                className={`h-9 px-3 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                  isHandsFreeLock
                    ? 'bg-[#EBF4FF] dark:bg-[#122944] text-[#007AFF] dark:text-[#4DA3FF]'
                    : 'bg-[#E5E9F0]/80 dark:bg-[#1A2536] text-[#475569] dark:text-[#CBD5E1] hover:text-[#0F172A]'
                }`}
                title="Switch between Hold-to-Talk and Tap-to-Talk"
              >
                {isHandsFreeLock ? (
                  <Lock className="w-3.5 h-3.5" strokeWidth={2} />
                ) : (
                  <Unlock className="w-3.5 h-3.5" strokeWidth={2} />
                )}
                <span>{isHandsFreeLock ? 'Tap Mode' : 'Hold Mode'}</span>
              </button>

              {/* Main Push-to-Talk / Tap-to-Talk Radio Button */}
              {isHandsFreeLock ? (
                <button
                  type="button"
                  disabled={!isSocketConnected || isRemoteTalking}
                  onClick={() => {
                    if (isLocalTransmitting) {
                      stopWalkieTransmit();
                    } else {
                      void startWalkieTransmit();
                    }
                  }}
                  className={`relative w-16 h-16 rounded-full flex items-center justify-center transition-all disabled:opacity-45 ${
                    isLocalTransmitting
                      ? 'bg-[#DC2626] text-white scale-105 shadow-[0_0_0_8px_rgba(220,38,38,0.18)]'
                      : isRemoteTalking
                        ? 'bg-[#ECFDF5] dark:bg-[#0D2E26] text-[#10B981] border border-[#A7F3D0]'
                        : 'bg-[#007AFF] hover:bg-[#0063D1] active:scale-95 text-white shadow-[0_6px_18px_rgba(0,122,255,0.3)]'
                  }`}
                  aria-label={isLocalTransmitting ? 'Stop transmitting' : 'Tap to talk'}
                >
                  <Mic className="w-7 h-7" strokeWidth={1.9} />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!isSocketConnected || isRemoteTalking}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.currentTarget.setPointerCapture(e.pointerId);
                    void startWalkieTransmit();
                  }}
                  onPointerUp={() => stopWalkieTransmit()}
                  onPointerCancel={() => stopWalkieTransmit()}
                  onContextMenu={(e) => e.preventDefault()}
                  className={`relative w-16 h-16 rounded-full flex items-center justify-center touch-none select-none transition-all disabled:opacity-45 ${
                    isLocalTransmitting
                      ? 'bg-[#DC2626] text-white scale-105 shadow-[0_0_0_8px_rgba(220,38,38,0.18)]'
                      : isRemoteTalking
                        ? 'bg-[#ECFDF5] dark:bg-[#0D2E26] text-[#10B981] border border-[#A7F3D0]'
                        : 'bg-[#007AFF] hover:bg-[#0063D1] active:scale-95 text-white shadow-[0_6px_18px_rgba(0,122,255,0.3)]'
                  }`}
                  aria-label="Hold to talk on group Walkie-Talkie"
                >
                  <Mic className="w-7 h-7" strokeWidth={1.9} />
                </button>
              )}

              {/* Live Reactive Audio Meter */}
              <div className="w-24 flex items-center justify-center gap-[3px] h-7" aria-hidden="true">
                {[0.5, 0.8, 1, 0.75, 0.95, 0.65, 0.45].map((weight, i) => {
                  const active = isLocalTransmitting || isRemoteTalking;
                  const h = active
                    ? Math.max(4, Math.round(displayedWalkieLevel * weight * 26))
                    : 4;
                  return (
                    <span
                      key={i}
                      style={{ height: `${h}px` }}
                      className={`w-[3px] rounded-full transition-[height] duration-75 ${
                        isLocalTransmitting
                          ? 'bg-[#DC2626]'
                          : isRemoteTalking
                            ? 'bg-[#10B981]'
                            : 'bg-[#CBD5E1] dark:bg-[#334155]'
                      }`}
                    />
                  );
                })}
              </div>
            </div>

            <p className="mt-2 text-center text-[11px] text-[#64748B] dark:text-[#94A3B8]">
              {isRemoteTalking
                ? `Channel busy · Listening to ${activeSpeakerDisplayName}`
                : isLocalTransmitting
                  ? isHandsFreeLock
                    ? 'Live to group · Tap button to stop'
                    : 'Live to group · Release to stop'
                  : isHandsFreeLock
                    ? 'Tap the mic button to speak live to everyone in the group'
                    : 'Hold the mic button to speak live to everyone in the group'}
            </p>
          </div>
        </div>
      )}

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

      {/* Bottom Area: Long-Press Message Action Dock OR Group Input Bar */}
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
            onPinMessage(group.id, selectedMessage.id, !Boolean(selectedMessage.pinned));
            setReactionTargetId(null);
          }}
          onCopy={() => {
            if (selectedMessage.text) {
              void handleCopyMessageText(selectedMessage.text);
            }
          }}
          onDelete={() => {
            onDeleteMessage(group.id, selectedMessage.id);
            setReactionTargetId(null);
          }}
        />
      ) : (
        <div className="shrink-0 bg-white/95 dark:bg-[#111926]/95 backdrop-blur-xl border-t border-[#E5E9F0] dark:border-[#1F2D40] px-2 sm:px-4 lg:px-6 pt-2 pb-[max(10px,env(safe-area-inset-bottom))] relative z-20">
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handlePhotoSelect}
          />
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            onChange={handleFileSelect}
          />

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

          {showEmojiPicker && <EmojiPickerPanel onSelect={handleInsertEmoji} />}

          {isRecordingVoice || isStartingVoice ? (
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
                className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors shrink-0 ${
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
                className="w-9 h-9 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#4DA3FF] hover:bg-[#EBF4FF] dark:hover:bg-[#122944] transition-colors shrink-0"
                aria-label="Take a photo with camera"
                title="Camera"
              >
                <Camera className="w-[19px] h-[19px]" strokeWidth={1.85} />
              </button>

              <button
                type="button"
                onClick={() => void startVoiceRecording()}
                className="w-9 h-9 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#4DA3FF] hover:bg-[#EBF4FF] dark:hover:bg-[#122944] transition-colors shrink-0"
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
                onBlur={syncCaretFromInput}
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

      {/* Group Info Modal */}
      {showInfo && (
        <div
          className="fixed inset-0 z-50 bg-[#0B111A]/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setShowInfo(false)}
        >
          <div
            className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#111926] border-t sm:border border-[#E5E9F0] dark:border-[#1F2D40] p-5 pb-[max(20px,env(safe-area-inset-bottom))] shadow-[0_24px_60px_rgba(15,23,42,0.24)] max-h-[86dvh] overflow-y-auto custom-scrollbar"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-[16px] font-semibold text-[#0F172A] dark:text-[#F1F5F9]">Group Info</h3>
              <button
                type="button"
                onClick={() => setShowInfo(false)}
                className="w-8 h-8 rounded-full hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] text-[#64748B] hover:text-[#0F172A] flex items-center justify-center transition-colors"
                aria-label="Close group info"
              >
                <X className="w-4 h-4" strokeWidth={2} />
              </button>
            </div>

            <div className="flex items-center gap-3.5 mb-5">
              {isHost ? (
                <button
                  type="button"
                  onClick={() => groupAvatarInputRef.current?.click()}
                  className="group relative w-14 h-14 rounded-full flex items-center justify-center text-white shrink-0 overflow-hidden ring-1 ring-black/[0.06] focus:outline-none focus:ring-2 focus:ring-[#007AFF]"
                  style={
                    !group.avatarUrl && group.id === 'group-broadcast'
                      ? undefined
                      : { backgroundColor: group.accentColor }
                  }
                  aria-label="Change group profile picture"
                  title="Change Group Photo"
                >
                  {group.avatarUrl ? (
                    <img
                      src={group.avatarUrl}
                      alt={group.name}
                      className="w-full h-full object-cover"
                    />
                  ) : group.id === 'group-broadcast' ? (
                    <OpenLoungeIcon size="lg" />
                  ) : (
                    <Users className="w-6 h-6" strokeWidth={1.85} />
                  )}
                  <span className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                    <Camera className="w-4 h-4 text-white" />
                  </span>
                </button>
              ) : (
                <div
                  className="w-14 h-14 rounded-full flex items-center justify-center text-white shrink-0 overflow-hidden ring-1 ring-black/[0.06]"
                  style={
                    !group.avatarUrl && group.id === 'group-broadcast'
                      ? undefined
                      : { backgroundColor: group.accentColor }
                  }
                >
                  {group.avatarUrl ? (
                    <img
                      src={group.avatarUrl}
                      alt={group.name}
                      className="w-full h-full object-cover"
                    />
                  ) : group.id === 'group-broadcast' ? (
                    <OpenLoungeIcon size="lg" />
                  ) : (
                    <Users className="w-6 h-6" strokeWidth={1.85} />
                  )}
                </div>
              )}

              <div className="min-w-0 flex-1">
                <p className="text-[16px] font-semibold text-[#0F172A] dark:text-[#F1F5F9] truncate">{group.name}</p>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5 tabular-nums">
                  {memberCount} {memberCount === 1 ? 'member' : 'members'}
                </p>
                {isHost && (
                  <div className="flex items-center gap-2 mt-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => groupAvatarInputRef.current?.click()}
                      className="text-[#007AFF] dark:text-[#4DA3FF] hover:text-[#0063D1] font-semibold transition-colors"
                    >
                      {group.avatarUrl ? 'Change photo' : 'Add photo'}
                    </button>
                    {group.avatarUrl && (
                      <>
                        <span className="text-[#CBD5E1]">·</span>
                        <button
                          type="button"
                          onClick={() => onUpdateGroupAvatar(group.id, null)}
                          className="text-[#64748B] hover:text-[#DC2626] font-medium transition-colors"
                        >
                          Remove
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="border-y border-[#E5E9F0] dark:border-[#1F2D40] py-3 flex items-center justify-between mb-4">
              <span className="text-[14px] font-medium text-[#0F172A] dark:text-[#F1F5F9]">Auto-play Voice Notes</span>
              <button
                type="button"
                onClick={onToggleAutoPlayPtt}
                className={`w-11 h-6 rounded-full transition-colors p-0.5 ${
                  autoPlayPtt ? 'bg-[#007AFF]' : 'bg-[#CBD5E1] dark:bg-[#334155]'
                }`}
                role="switch"
                aria-checked={autoPlayPtt}
              >
                <span
                  className={`preserve-white block w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                    autoPlayPtt ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            <div>
              <p className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8] mb-2">
                Members ({groupMembers.length})
              </p>
              <div className="max-h-44 overflow-y-auto custom-scrollbar space-y-1.5">
                {groupMembers.map((p) => (
                  <div key={p.id} className="flex items-center gap-2.5 py-1.5">
                    <PeerAvatar
                      name={p.name}
                      initials={p.initials}
                      accentColor={p.accentColor}
                      avatarUrl={p.avatarUrl}
                      size="xs"
                      online={p.online}
                    />
                    <span className="text-[14px] text-[#0F172A] dark:text-[#F1F5F9] truncate">
                      {p.id === selfId ? `${p.name} (You)` : p.name}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-5 space-y-2">
              <button
                type="button"
                onClick={() => {
                  setShowInfo(false);
                  imageInputRef.current?.click();
                }}
                className="w-full h-10 rounded-xl bg-[#EBF4FF] dark:bg-[#122944] hover:bg-[#DCEBFF] text-[#007AFF] dark:text-[#4DA3FF] text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <ImagePlus className="w-4 h-4" strokeWidth={1.9} />
                <span>Share Photo to Group</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowInfo(false);
                  fileInputRef.current?.click();
                }}
                className="w-full h-10 rounded-xl bg-[#ECFDF5] dark:bg-[#0D2E26] hover:bg-[#D1FAE5] text-[#059669] dark:text-[#34D399] text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <FileUp className="w-4 h-4" strokeWidth={1.9} />
                <span>Share File to Group</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowInfo(false);
                  onLeaveGroup(group.id);
                }}
                className="w-full h-10 rounded-xl bg-red-50 dark:bg-red-950/35 hover:bg-red-100 text-[#DC2626] dark:text-[#F87171] text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <LogOut className="w-4 h-4" strokeWidth={1.9} />
                <span>Leave Group</span>
              </button>
            </div>
          </div>
        </div>
      )}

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
