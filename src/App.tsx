import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  Camera,
  Cctv,
  ChevronRight,
  Clapperboard,
  Clipboard as ClipboardIcon,
  LayoutGrid,
  LogOut,
  Moon,
  Music,
  Pencil,
  QrCode,
  Search,
  ShieldCheck,
  Sparkles,
  SquarePen,
  Sun,
  Trash2,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import { ActivityPermissionModal } from './components/ActivityPermissionModal';
import { AppLogo } from './components/AppLogo';
import { FloatingBottomNav } from './components/FloatingBottomNav';
import {
  ForwardMessageModal,
  type ForwardablePayload,
} from './components/ForwardMessageModal';
import { latencyToBars, type SignalBars } from './components/LiveSignalIndicator';
import { NicknameModal } from './components/NicknameModal';
import { OpenLoungeIcon } from './components/OpenLoungeIcon';
import { PeerAvatar } from './components/PeerAvatar';
import { QuickQRModal } from './components/QuickQRModal';
import { RoleSelectionScreen } from './components/RoleSelectionScreen';
import { SplashScreen } from './components/SplashScreen';
import { CallOverlay } from './features/calls/CallOverlay';
import { GroupCallBanner } from './features/calls/GroupCallBanner';
import { GroupCallMinimizedBar, GroupCallOverlay } from './features/calls/GroupCallOverlay';
import { useGroupCall } from './features/calls/useGroupCall';
import { useWebRTC } from './features/calls/useWebRTC';
import { CCTVDeviceSelectorModal } from './features/cctv/CCTVDeviceSelectorModal';
import { CCTVStealthOverlay } from './features/cctv/CCTVStealthOverlay';
import { useCCTV } from './features/cctv/useCCTV';
import { MessengerChatView } from './features/chats/MessengerChatView';
import { CreateGroupModal } from './features/groups/CreateGroupModal';
import { MessengerGroupView } from './features/groups/MessengerGroupView';
import { CertSetupModal } from './features/host/CertSetupModal';
import { useLightShow } from './features/lightshow/useLightShow';
import { SettingsView } from './features/settings/SettingsView';
import { useSyncMusic } from './features/syncmusic/useSyncMusic';
import { useWatchParty } from './features/watchparty/useWatchParty';

const InAppQRScannerView = lazy(() =>
  import('./components/InAppQRScannerView').then((m) => ({ default: m.InAppQRScannerView }))
);
const PeerCanvasOverlay = lazy(() =>
  import('./features/canvas/PeerCanvasOverlay').then((m) => ({ default: m.PeerCanvasOverlay }))
);
const CCTVRoomView = lazy(() =>
  import('./features/cctv/CCTVRoomView').then((m) => ({ default: m.CCTVRoomView }))
);
const UniversalClipboardView = lazy(() =>
  import('./features/clipboard/UniversalClipboardView').then((m) => ({
    default: m.UniversalClipboardView,
  }))
);
const LightShowView = lazy(() =>
  import('./features/lightshow/LightShowView').then((m) => ({ default: m.LightShowView }))
);
const MultiCamView = lazy(() =>
  import('./features/multicam/MultiCamView').then((m) => ({ default: m.MultiCamView }))
);
const SyncMusicView = lazy(() =>
  import('./features/syncmusic/SyncMusicView').then((m) => ({ default: m.SyncMusicView }))
);
const WatchPartyView = lazy(() =>
  import('./features/watchparty/WatchPartyView').then((m) => ({ default: m.WatchPartyView }))
);
import { useAppBackHandler } from './hooks/useAppBackHandler';
import { useClockSync } from './hooks/useClockSync';
import { useTheme } from './hooks/useTheme';
import { useWakeLock } from './hooks/useWakeLock';
import {
  bindNativeToLocalWifi,
  clearNativeLocalWifiBinding,
  connectNativeToHost,
  disconnectNativeFromHost,
  getNativeNetworkRoleHint,
  getNativeServerStatus,
  isNativeAndroidApp,
  isServedFromAndroidHost,
  refreshNativeServerIp,
  startNativeLocalServer,
  stopNativeLocalServer,
} from './services/localServerBridge';
import { createRealtimeClient, type RealtimeClient } from './services/realtimeClient';
import {
  MESSAGE_TTL_MS,
  loadLastScannedHostUrl,
  loadLeftGroupIds,
  loadMutedPeerIds,
  loadPeerNicknames,
  loadUserProfile,
  makeDirectThreadId,
  saveLastScannedHostUrl,
  saveLeftGroupIds,
  saveMutedPeerIds,
  savePeerNicknames,
  saveUserProfile,
  storageService,
} from './services/storage';
import {
  AppRole,
  AppTab,
  CanvasStroke,
  ClipboardItem,
  DirectMessage,
  FeaturePanel,
  FileTransfer,
  GroupMessage,
  GroupRoom,
  MessageReplyPreview,
  MultiCamCaptureItem,
  MultiCamParticipant,
  NetworkInfo,
  NetworkRoleHint,
  OfflineOutboxItem,
  Peer,
  ScannedHostTarget,
  UserProfile,
  WalkieTalkieChannelState,
} from './types';
import {
  DEFAULT_IDLE_NETWORK_INFO,
  resolveBrowserRealtimeTarget,
  resolveShareUrl,
} from './utils/networkUrl';
import { RecordedPttClip } from './utils/audioRecorder';
import {
  LiveWalkieTalkiePlayer,
  type WalkieTalkieChunk,
} from './utils/walkieTalkieAudio';
import {
  CHUNK_SIZE_BYTES,
  ChunkedTransferManager,
  MAX_RELAY_FILE_BYTES,
  getOptimalChunkSize,
  inferFileCategory,
} from './utils/chunkedTransfer';
import { soundEngine } from './utils/sound';

const DEFAULT_GROUP: GroupRoom = {
  id: 'group-broadcast',
  name: 'Hangout',
  description: 'Everyone on this local Wi-Fi network',
  accentColor: '#007AFF',
  createdBy: 'system',
  createdAt: 0,
  pinned: true,
};

function normalizeGroupRoom(group: GroupRoom): GroupRoom {
  if (
    group.id === DEFAULT_GROUP.id &&
    (group.name === 'Local Room' || group.name === 'Open Lounge' || group.name === 'Circle')
  ) {
    return { ...group, name: DEFAULT_GROUP.name };
  }
  return group;
}

function createClientId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const MAX_VOICE_NOTE_BLOB_URLS = 250;
const voiceNoteBlobUrlCache = new Map<string, string>();

function hydrateVoiceNote<T extends { id?: string; voiceNote?: DirectMessage['voiceNote'] }>(msg: T): T {
  if (!msg.voiceNote?.audioBase64 || msg.voiceNote.audioUrl) return msg;
  const cacheKey = msg.id || msg.voiceNote.audioBase64.slice(0, 64);
  const cached = voiceNoteBlobUrlCache.get(cacheKey);
  if (cached) {
    return {
      ...msg,
      voiceNote: {
        ...msg.voiceNote,
        audioUrl: cached,
      },
    };
  }
  try {
    const bin = atob(msg.voiceNote.audioBase64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: msg.voiceNote.mimeType || 'audio/webm' });
    const url = URL.createObjectURL(blob);
    voiceNoteBlobUrlCache.set(cacheKey, url);
    if (voiceNoteBlobUrlCache.size > MAX_VOICE_NOTE_BLOB_URLS) {
      const oldestKey = voiceNoteBlobUrlCache.keys().next().value;
      if (oldestKey !== undefined) {
        const oldestUrl = voiceNoteBlobUrlCache.get(oldestKey);
        if (oldestUrl) URL.revokeObjectURL(oldestUrl);
        voiceNoteBlobUrlCache.delete(oldestKey);
      }
    }
    return {
      ...msg,
      voiceNote: {
        ...msg.voiceNote,
        audioUrl: url,
      },
    };
  } catch {
    return msg;
  }
}

function mergeById<T extends { id: string }>(localList: T[], serverList: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of localList) map.set(item.id, item);
  for (const item of serverList) map.set(item.id, item);
  return Array.from(map.values());
}

function toggleReactionMap(
  existing: Record<string, string> | undefined,
  actorId: string,
  emoji: string
): Record<string, string> {
  const next: Record<string, string> = { ...(existing ?? {}) };
  if (next[actorId] === emoji) {
    delete next[actorId];
  } else {
    next[actorId] = emoji;
  }
  return next;
}

function isWithinMessageTtl(createdAt: number | undefined, now: number): boolean {
  if (typeof createdAt !== 'number') return true;
  return now - createdAt < MESSAGE_TTL_MS;
}

function formatClockNow(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function emitOutboxItemToSocket(socket: RealtimeClient, item: OfflineOutboxItem): void {
  const payload = { id: item.id, ...item.payload };
  switch (item.kind) {
    case 'direct_text':
      socket.emit('chat:send', payload);
      break;
    case 'direct_image':
      socket.emit('chat:send_image', payload);
      break;
    case 'direct_ptt':
      socket.emit('chat:send_ptt', payload);
      break;
    case 'group_text':
      socket.emit('group:send_text', payload);
      break;
    case 'group_image':
      socket.emit('group:send_image', payload);
      break;
    case 'group_ptt':
      socket.emit('group:send_ptt', payload);
      break;
  }
}

export default function App() {
  const { isDark, toggleTheme } = useTheme();
  const [showSplash, setShowSplash] = useState(true);
  const [profile, setProfile] = useState<UserProfile>(() => loadUserProfile());
  const [isSocketConnected, setIsSocketConnected] = useState(false);
  const [activeTab, setActiveTab] = useState<AppTab>('chats');
  const [searchQuery, setSearchQuery] = useState('');

  // Peers, Typing Status, Muted Notifications & 1-to-1 Messenger Chats
  const [peers, setPeers] = useState<Peer[]>([]);
  const [typingPeers, setTypingPeers] = useState<Record<string, boolean>>({});
  const [mutedPeerIds, setMutedPeerIds] = useState<string[]>(() => loadMutedPeerIds());
  const [leftGroupIds, setLeftGroupIds] = useState<string[]>(() => loadLeftGroupIds());
  const [contextPeer, setContextPeer] = useState<Peer | null>(null);
  const [contextGroup, setContextGroup] = useState<GroupRoom | null>(null);
  const [nicknameModalPeerId, setNicknameModalPeerId] = useState<string | null>(null);
  const [directMessages, setDirectMessages] = useState<Record<string, DirectMessage[]>>({});
  const [unreadByThread, setUnreadByThread] = useState<Record<string, number>>({});
  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(null);
  const [latestIncomingDirectPttId, setLatestIncomingDirectPttId] = useState<string | null>(null);

  // Groups (Text, Images, Walkie-Talkie)
  const [groups, setGroups] = useState<GroupRoom[]>(() =>
    loadLeftGroupIds().includes(DEFAULT_GROUP.id) ? [] : [DEFAULT_GROUP]
  );
  const [groupMessages, setGroupMessages] = useState<Record<string, GroupMessage[]>>({});
  const [unreadByGroup, setUnreadByGroup] = useState<Record<string, number>>({});
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [autoPlayPtt, setAutoPlayPtt] = useState(true);
  const [latestIncomingGroupPttId, setLatestIncomingGroupPttId] = useState<string | null>(null);
  const [isCreateGroupOpen, setIsCreateGroupOpen] = useState(false);
  const [forwardPayload, setForwardPayload] = useState<ForwardablePayload | null>(null);

  // 1-to-1 Full-Screen Collaborative Canvas (scoped per peer thread)
  const [canvasPeer, setCanvasPeer] = useState<Peer | null>(null);
  const [canvasStrokesByRoom, setCanvasStrokesByRoom] = useState<Record<string, CanvasStroke[]>>({});

  // Startup Host / User Role Selection, In-App QR Scanner & Embedded Android Local Server
  const isNativeAndroid = useMemo(() => isNativeAndroidApp(), []);
  const servedFromAndroidHost = useMemo(() => isServedFromAndroidHost(), []);
  const [appRole, setAppRole] = useState<AppRole | null>(() =>
    isServedFromAndroidHost() ? 'user' : null
  );
  const [networkRoleHint, setNetworkRoleHint] = useState<NetworkRoleHint | null>(null);
  const [userScannerOpen, setUserScannerOpen] = useState<boolean>(false);
  const [userHasConnectedHost, setUserHasConnectedHost] = useState<boolean>(() =>
    isServedFromAndroidHost()
  );
  const [userConnectedHostUrl, setUserConnectedHostUrl] = useState<string | null>(null);
  const [isConnectingScannedHost, setIsConnectingScannedHost] = useState<boolean>(false);
  const [scannerConnectError, setScannerConnectError] = useState<string | null>(null);
  const [lastScannedHostUrl, setLastScannedHostUrl] = useState<string | null>(() =>
    loadLastScannedHostUrl()
  );

  const [isHostDevice, setIsHostDevice] = useState<boolean>(false);
  const [hostDeviceId, setHostDeviceId] = useState<string | null>(null);
  const [hostUploadToken, setHostUploadToken] = useState<string | null>(null);
  const [peerNicknames, setPeerNicknames] = useState<Record<string, string>>(() =>
    loadPeerNicknames()
  );
  const [pendingOutboxCount, setPendingOutboxCount] = useState<number>(0);
  const [isCctvRoomOpen, setIsCctvRoomOpen] = useState(false);
  const [isCctvSelectorOpen, setIsCctvSelectorOpen] = useState(false);
  const [activeFeature, setActiveFeature] = useState<FeaturePanel | null>(null);
  const [joinedActivities, setJoinedActivities] = useState<Record<FeaturePanel, boolean>>({
    clipboard: false,
    multicam: false,
    lightshow: false,
    syncmusic: false,
    watchparty: false,
  });
  const [nativeMediaBaseUrl, setNativeMediaBaseUrl] = useState<string | null>(null);
  const [pendingActivityJoin, setPendingActivityJoin] = useState<FeaturePanel | null>(null);
  const [activeSocket, setActiveSocket] = useState<RealtimeClient | null>(null);
  const [clipboardItems, setClipboardItems] = useState<ClipboardItem[]>([]);
  const [multiCamParticipants, setMultiCamParticipants] = useState<MultiCamParticipant[]>([]);
  const [multiCamCaptures, setMultiCamCaptures] = useState<MultiCamCaptureItem[]>([]);
  const [multiCamTorchOn, setMultiCamTorchOn] = useState<boolean>(false);
  const [multiCamInviteHost, setMultiCamInviteHost] = useState<string | null>(null);
  const [watchPartyInviteHost, setWatchPartyInviteHost] = useState<string | null>(null);
  const [localServerRunning, setLocalServerRunning] = useState<boolean>(() => !isNativeAndroidApp());
  const [isTogglingServer, setIsTogglingServer] = useState(false);
  const [localServerNotice, setLocalServerNotice] = useState<string | null>(null);
  const [localServerError, setLocalServerError] = useState<string | null>(null);
  const [nativeWsUrl, setNativeWsUrl] = useState<string | null>(() => {
    if (!isServedFromAndroidHost() || typeof window === 'undefined') return null;
    const isHttps = window.location.protocol === 'https:';
    return isHttps
      ? `wss://${window.location.hostname}:${window.location.port || '8443'}/ws`
      : `ws://${window.location.hostname}:8081`;
  });
  const [isQrModalOpen, setIsQrModalOpen] = useState(false);
  const [isCertModalOpen, setIsCertModalOpen] = useState(false);
  const [certModalReason, setCertModalReason] = useState<string | null>(null);
  const [isRefreshingIp, setIsRefreshingIp] = useState(false);

  const [networkInfo, setNetworkInfo] = useState<NetworkInfo>(() => {
    // On Android APK Host, Local Server starts OFF on default bind 0.0.0.0:8080
    // and auto-detects the real Hotspot IP + active port as soon as Host toggles it ON.
    if (isNativeAndroidApp()) {
      return { ...DEFAULT_IDLE_NETWORK_INFO };
    }
    const servedFromAndroid = isServedFromAndroidHost();
    if (!servedFromAndroid) {
      return { ...DEFAULT_IDLE_NETWORK_INFO };
    }
    const fallbackHost =
      typeof window !== 'undefined' && window.location.hostname
        ? window.location.hostname
        : '0.0.0.0';
    const isPlainHttpHost =
      typeof window !== 'undefined' && window.location.protocol === 'http:';
    const defaultPort = isPlainHttpHost ? 8080 : 8443;
    const defaultWsPort = isPlainHttpHost ? 8081 : 8443;
    const defaultScheme = isPlainHttpHost ? 'http' : 'https';
    return {
      ip: fallbackHost,
      hostIp: fallbackHost,
      allIps: [fallbackHost],
      interfaceName: 'local-lan',
      port: defaultPort,
      wsPort: defaultWsPort,
      wsUrl: isPlainHttpHost ? `ws://${fallbackHost}:8081` : `wss://${fallbackHost}:8443/ws`,
      transport: 'native-ws',
      url: `${defaultScheme}://${fallbackHost}:${defaultPort}`,
      httpsUrl: `https://${fallbackHost}:8443`,
      httpUrl: `http://${fallbackHost}:8080`,
      tlsEnabled: !isPlainHttpHost,
      certFingerprint: isPlainHttpHost ? 'Plain HTTP Fallback' : 'Local TLS (PKCS12)',
    };
  });

  const socketRef = useRef<RealtimeClient | null>(null);
  const peersRef = useRef<Peer[]>([]);
  const groupsRef = useRef<GroupRoom[]>(groups);
  const profileRef = useRef<UserProfile>(profile);
  const appRoleRef = useRef<AppRole | null>(appRole);
  const isHostDeviceRef = useRef<boolean>(isHostDevice);
  const outboxRef = useRef<OfflineOutboxItem[]>([]);
  const hostHydratedRef = useRef<boolean>(false);
  const mutedPeerIdsRef = useRef<string[]>(mutedPeerIds);
  const leftGroupIdsRef = useRef<string[]>(leftGroupIds);
  const hiddenOfflinePeerIdsRef = useRef<Set<string>>(new Set());
  const activeTabRef = useRef<AppTab>(activeTab);
  const selectedPeerIdRef = useRef<string | null>(selectedPeerId);
  const selectedGroupIdRef = useRef<string | null>(selectedGroupId);
  const networkInfoRef = useRef<NetworkInfo>(networkInfo);
  const nativeMediaBaseUrlRef = useRef<string | null>(nativeMediaBaseUrl);
  const canvasRoomRef = useRef<string | null>(null);
  const lastRttRef = useRef<number>(6);
  const pendingPingMapRef = useRef<Map<number, number>>(new Map());
  const missedPongsRef = useRef<number>(0);
  const [localLatencyMs, setLocalLatencyMs] = useState<number | null>(null);
  const [localSignalBars, setLocalSignalBars] = useState<SignalBars>(0);

  // Real-Time Group Walkie-Talkie State & Audio Player
  const [walkieStateByGroup, setWalkieStateByGroup] = useState<
    Record<string, WalkieTalkieChannelState>
  >({});
  const [walkieLiveLevel, setWalkieLiveLevel] = useState<number>(0.18);
  const [walkieMuted, setWalkieMuted] = useState<boolean>(false);
  const walkieMutedRef = useRef<boolean>(false);
  const walkiePlayerRef = useRef<LiveWalkieTalkiePlayer>(new LiveWalkieTalkiePlayer());

  const typingExpireTimersRef = useRef<Map<string, number>>(new Map());
  const transferManagerRef = useRef<ChunkedTransferManager>(new ChunkedTransferManager());
  const incomingFileMetaRef = useRef<Map<string, { name: string; mimeType: string }>>(new Map());
  const homeLongPressTimerRef = useRef<number | null>(null);
  const homeLongPressTriggeredRef = useRef(false);
  const homeTouchStartPosRef = useRef<{ x: number; y: number } | null>(null);

  // Synchronized multi-phone clock & real-time feature engines (Clipboard, Multi-Cam, Light Show, Sync Music)
  const clockSync = useClockSync(activeSocket, isSocketConnected);
  const onlineDeviceIdsSorted = useMemo(() => {
    const ids = new Set<string>([profile.deviceId]);
    for (const p of peers) {
      if (p.online) ids.add(p.id);
    }
    return Array.from(ids).sort();
  }, [peers, profile.deviceId]);
  const selfDeviceIndex = Math.max(0, onlineDeviceIdsSorted.indexOf(profile.deviceId));
  const onlineDeviceCount = Math.max(1, onlineDeviceIdsSorted.length);

  const syncMusic = useSyncMusic({
    socket: activeSocket,
    isConnected: isSocketConnected,
    isHost: isHostDevice,
    selfId: profile.deviceId,
    enabled: isHostDevice || joinedActivities.syncmusic,
    offsetMsRef: clockSync.offsetMsRef,
    getServerNow: clockSync.getServerNow,
    triggerClockResync: clockSync.triggerResync,
  });

  const lightShow = useLightShow({
    socket: activeSocket,
    isConnected: isSocketConnected,
    isHost: isHostDevice,
    enabled: isHostDevice || joinedActivities.lightshow,
    deviceIndex: selfDeviceIndex,
    totalDevices: onlineDeviceCount,
    getServerNow: clockSync.getServerNow,
    syncMusicBeatEnergyRef: syncMusic.liveBeatEnergyRef,
  });

  const watchParty = useWatchParty({
    socket: activeSocket,
    isConnected: isSocketConnected,
    isHost: isHostDevice,
    selfId: profile.deviceId,
    enabled: isHostDevice || joinedActivities.watchparty,
    mediaBaseUrl: nativeMediaBaseUrl,
    hostUploadToken,
    getServerNow: clockSync.getServerNow,
    triggerClockResync: clockSync.triggerResync,
  });

  useEffect(() => {
    const unlockOnce = () => {
      walkiePlayerRef.current.unlock();
    };
    window.addEventListener('pointerdown', unlockOnce, { passive: true });
    window.addEventListener('keydown', unlockOnce, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
      walkiePlayerRef.current.dispose();
    };
  }, []);

  useEffect(() => {
    groupsRef.current = groups;
  }, [groups]);

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  useEffect(() => {
    mutedPeerIdsRef.current = mutedPeerIds;
  }, [mutedPeerIds]);

  useEffect(() => {
    leftGroupIdsRef.current = leftGroupIds;
  }, [leftGroupIds]);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    selectedPeerIdRef.current = selectedPeerId;
  }, [selectedPeerId]);

  useEffect(() => {
    appRoleRef.current = appRole;
  }, [appRole]);

  useEffect(() => {
    isHostDeviceRef.current = isHostDevice;
  }, [isHostDevice]);

  useEffect(() => {
    selectedGroupIdRef.current = selectedGroupId;
  }, [selectedGroupId]);

  useEffect(() => {
    walkieMutedRef.current = walkieMuted;
  }, [walkieMuted]);

  useEffect(() => {
    networkInfoRef.current = networkInfo;
  }, [networkInfo]);

  useEffect(() => {
    nativeMediaBaseUrlRef.current = nativeMediaBaseUrl;
  }, [nativeMediaBaseUrl]);

  const activeCanvasRoom = canvasPeer ? makeDirectThreadId(profile.deviceId, canvasPeer.id) : null;
  useEffect(() => {
    canvasRoomRef.current = activeCanvasRoom;
  }, [activeCanvasRoom]);

  // WebRTC 1-to-1 Audio / Video
  const webrtc = useWebRTC({ socketRef, peersRef });

  // Multi-User Google Meet / Zoom-style Group Video Call (6-8+ participants)
  const groupCall = useGroupCall({
    socket: activeSocket,
    isSocketConnected,
    profile,
    isOneToOneCallActive: Boolean(webrtc.activeCall),
  });

  // Isolated Host-Only Multi-Camera CCTV Monitoring & Client Stealth Camera Mode
  const cctv = useCCTV({
    socketRef,
    peersRef,
    selfDeviceId: profile.deviceId,
    isHost: isHostDevice,
    hostDeviceId,
  });

  // Wake Lock during active calls, chunked file transfers, or active CCTV streaming/monitoring
  const hasActiveFileTransfer = useMemo(
    () =>
      Object.values(directMessages).some((list) =>
        list.some((m) => m.fileTransfer?.status === 'transferring')
      ) ||
      Object.values(groupMessages).some((list) =>
        list.some((m) => m.fileTransfer?.status === 'transferring')
      ),
    [directMessages, groupMessages]
  );
  useWakeLock(
    Boolean(webrtc.activeCall) ||
      Boolean(groupCall.joinedGroupId) ||
      hasActiveFileTransfer ||
      cctv.isClientStreaming ||
      cctv.isHostMonitoring ||
      ((isHostDevice || joinedActivities.syncmusic) && syncMusic.musicState.playing) ||
      ((isHostDevice || joinedActivities.watchparty) && watchParty.watchState.playing)
  );

  // 1. Hydrate IndexedDB local history & pending Offline Outbox on mount (auto-prunes > 24h)
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      storageService.loadDirectMessages(),
      storageService.loadGroups(),
      storageService.loadGroupMessages(),
      storageService.loadKnownPeers(),
      storageService.loadOutbox(),
      storageService.loadAllFileBlobUrls(),
    ]).then(([savedDms, savedGroups, savedGroupMsgs, savedPeers, savedOutbox, savedFileBlobUrls]) => {
      if (cancelled) return;
      if (Object.keys(savedDms).length > 0) {
        const hydratedDms: Record<string, DirectMessage[]> = {};
        for (const [tid, list] of Object.entries(savedDms)) {
          hydratedDms[tid] = list.map((rawMsg) => {
            const msg = hydrateVoiceNote(rawMsg);
            if (msg.fileTransfer && !msg.fileTransfer.downloadUrl) {
              const restoredUrl = savedFileBlobUrls[msg.fileTransfer.id];
              if (restoredUrl) {
                return {
                  ...msg,
                  fileTransfer: {
                    ...msg.fileTransfer,
                    downloadUrl: restoredUrl,
                  },
                };
              }
            }
            return msg;
          });
        }
        setDirectMessages((prev) => ({ ...hydratedDms, ...prev }));
      }
      if (savedGroups.length > 0) {
        const leftSet = new Set(leftGroupIdsRef.current);
        const visibleSaved = savedGroups
          .filter((g) => !leftSet.has(g.id))
          .map(normalizeGroupRoom);
        if (visibleSaved.length > 0) {
          setGroups((prev) => mergeById(prev, visibleSaved));
        }
      }
      if (Object.keys(savedGroupMsgs).length > 0) {
        const leftSet = new Set(leftGroupIdsRef.current);
        const hydrated: Record<string, GroupMessage[]> = {};
        for (const [gid, list] of Object.entries(savedGroupMsgs)) {
          if (leftSet.has(gid)) continue;
          hydrated[gid] = list.map((rawMsg) => {
            const msg = hydrateVoiceNote(rawMsg);
            if (msg.fileTransfer && !msg.fileTransfer.downloadUrl) {
              const restoredUrl = savedFileBlobUrls[msg.fileTransfer.id];
              if (restoredUrl) {
                return {
                  ...msg,
                  fileTransfer: {
                    ...msg.fileTransfer,
                    downloadUrl: restoredUrl,
                  },
                };
              }
            }
            return msg;
          });
        }
        setGroupMessages((prev) => ({ ...hydrated, ...prev }));
      }
      if (savedPeers.length > 0) {
        setPeers((prev) =>
          prev.length > 0 ? prev : savedPeers.map((p) => ({ ...p, online: false }))
        );
      }
      if (savedOutbox.length > 0) {
        outboxRef.current = savedOutbox;
        setPendingOutboxCount(savedOutbox.length);
      }
    });

    void storageService.hydratePermanentProfile(profileRef.current).then((restored) => {
      if (cancelled || !restored) return;
      profileRef.current = restored;
      setProfile(restored);
      if (socketRef.current?.connected) {
        socketRef.current.emit('peer:update_profile', {
          name: restored.nickname,
          avatarUrl: restored.avatarUrl ?? null,
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, []);

  // 1b. Strict 1-Day (24h) Auto-Delete across Host & Client IndexedDB and live state
  const pruneExpiredChats = useCallback(() => {
    const now = Date.now();
    void storageService.purgeExpiredMessages(MESSAGE_TTL_MS, now);

    setDirectMessages((prev) => {
      let changed = false;
      const next: Record<string, DirectMessage[]> = {};
      for (const [tid, list] of Object.entries(prev)) {
        const fresh = list.filter((m) => isWithinMessageTtl(m.createdAt, now));
        if (fresh.length !== list.length) changed = true;
        if (fresh.length > 0) next[tid] = fresh;
      }
      return changed ? next : prev;
    });

    let activeFreshGroupIds = new Set<string>();
    setGroupMessages((prev) => {
      let changed = false;
      const next: Record<string, GroupMessage[]> = {};
      for (const [gid, list] of Object.entries(prev)) {
        const fresh = list.filter((m) => isWithinMessageTtl(m.createdAt, now));
        if (fresh.length !== list.length) changed = true;
        if (fresh.length > 0) {
          next[gid] = fresh;
          activeFreshGroupIds.add(gid);
        }
      }
      return changed ? next : prev;
    });

    setGroups((prev) => {
      const next = prev.filter((g) => {
        if (g.pinned || g.id === DEFAULT_GROUP.id) return true;
        if (activeFreshGroupIds.has(g.id)) return true;
        return isWithinMessageTtl(g.createdAt, now);
      });
      return next.length === prev.length ? prev : next;
    });

    if (outboxRef.current.length > 0) {
      const freshOutbox = outboxRef.current.filter((item) =>
        isWithinMessageTtl(item.createdAt, now)
      );
      if (freshOutbox.length !== outboxRef.current.length) {
        outboxRef.current = freshOutbox;
        setPendingOutboxCount(freshOutbox.length);
      }
    }
  }, []);

  useEffect(() => {
    const intervalId = window.setInterval(() => pruneExpiredChats(), 60 * 1000);
    return () => window.clearInterval(intervalId);
  }, [pruneExpiredChats]);

  // 1c. Offline Outbox Queue + Auto-Retry helpers
  const acknowledgeOutboxId = useCallback((id: string) => {
    const idx = outboxRef.current.findIndex((item) => item.id === id);
    if (idx !== -1) {
      outboxRef.current = outboxRef.current.filter((item) => item.id !== id);
      setPendingOutboxCount(outboxRef.current.length);
      void storageService.removeOutbox(id);
    }
  }, []);

  const flushOutbox = useCallback(() => {
    const socket = socketRef.current;
    if (!socket || !socket.connected) return;
    if (outboxRef.current.length === 0) return;

    const now = Date.now();
    const valid = outboxRef.current.filter((item) => isWithinMessageTtl(item.createdAt, now));
    if (valid.length !== outboxRef.current.length) {
      outboxRef.current = valid;
      setPendingOutboxCount(valid.length);
    }

    for (const item of valid) {
      emitOutboxItemToSocket(socket, item);
      void storageService.bumpOutboxAttempt(item.id);
    }
  }, []);

  const enqueueAndEmit = useCallback((item: OfflineOutboxItem) => {
    if (!outboxRef.current.some((existing) => existing.id === item.id)) {
      outboxRef.current = [...outboxRef.current, item];
      setPendingOutboxCount(outboxRef.current.length);
    }
    void storageService.enqueueOutbox(item);

    const socket = socketRef.current;
    if (socket && socket.connected) {
      emitOutboxItemToSocket(socket, item);
    }
  }, []);

  // 2. Fetch automatically detected local hotspot IP metadata
  const applyHostInfo = useCallback((data: Partial<NetworkInfo> | null) => {
    if (!data) return;
    const ip = data.ip || data.hostIp;
    const port = data.port ?? 3000;
    const scheme = data.tlsEnabled === false ? 'http' : 'https';
    const url = data.url || (ip ? `${scheme}://${ip}:${port}` : undefined);
    setNetworkInfo((prev) => ({
      ...prev,
      ...data,
      ip: ip || prev.ip,
      hostIp: ip || prev.hostIp,
      port,
      url: url || prev.url,
      httpsUrl: data.httpsUrl || (ip ? `https://${ip}:${data.tlsEnabled === false ? 8443 : port}` : prev.httpsUrl),
      httpUrl: data.httpUrl || (ip ? `http://${ip}:${port}` : prev.httpUrl),
    }));
  }, []);

  useEffect(() => {
    if (isNativeAndroid) {
      let cancelled = false;
      void getNativeNetworkRoleHint().then((hint) => {
        if (!cancelled && hint) {
          setNetworkRoleHint(hint);
        }
      });
      void getNativeServerStatus().then((status) => {
        if (cancelled || !status) return;
        const isActuallyRunning = Boolean(status.running);
        setLocalServerRunning(isActuallyRunning);
        if (isActuallyRunning) {
          // If the Host server is already active in ForegroundService, resume Host interface seamlessly
          setAppRole((prev) => prev ?? 'host');
          setIsHostDevice(true);
          applyHostInfo(status);
          const targetWs = status.localWsUrl || 'ws://127.0.0.1:8081';
          setNativeWsUrl(targetWs);
        } else if (appRoleRef.current === 'host') {
          setNetworkInfo({ ...DEFAULT_IDLE_NETWORK_INFO });
          setNativeWsUrl(null);
        }
      });
      return () => {
        cancelled = true;
      };
    }

    fetch('/api/host-info')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: NetworkInfo | null) => {
        if (!data) return;
        applyHostInfo(data);
        if (data.transport === 'native-ws') {
          const host = typeof window !== 'undefined' ? window.location.hostname : data.ip;
          const isHttps = typeof window !== 'undefined' ? window.location.protocol === 'https:' : data.tlsEnabled !== false;
          const targetWs = isHttps
            ? `wss://${host}:${(typeof window !== 'undefined' && window.location.port) || '8443'}/ws`
            : `ws://${host}:8081`;
          setNativeWsUrl(targetWs);
        }
      })
      .catch(() => {});
  }, [applyHostInfo, isNativeAndroid]);

  const handleSelectAppRole = useCallback(
    async (role: AppRole) => {
      setScannerConnectError(null);
      if (role === 'host') {
        setAppRole('host');
        setIsHostDevice(true);
        setUserScannerOpen(false);
        setUserHasConnectedHost(false);
        setUserConnectedHostUrl(null);
        setActiveTab('chats');
        if (isNativeAndroid) {
          await clearNativeLocalWifiBinding();
          const status = await getNativeServerStatus();
          if (status?.running) {
            setLocalServerRunning(true);
            applyHostInfo(status);
            setNativeWsUrl(status.localWsUrl || 'ws://127.0.0.1:8081');
          } else {
            setLocalServerRunning(false);
            setNativeWsUrl(null);
            setNetworkInfo({ ...DEFAULT_IDLE_NETWORK_INFO });
          }
        } else {
          setLocalServerRunning(true);
          setNativeWsUrl(null);
        }
        return;
      }

      // User Role: strictly hide Host controls/QR, stop any local Host server, bind to local Wi-Fi Hotspot
      // (keeping Mobile Data ON!), and show the in-app QR scanner.
      setAppRole('user');
      setIsHostDevice(false);
      setIsQrModalOpen(false);
      setIsCctvRoomOpen(false);
      setIsCctvSelectorOpen(false);
      setIsCreateGroupOpen(false);
      setLocalServerRunning(false);
      setNativeWsUrl(null);
      setUserHasConnectedHost(false);
      setUserConnectedHostUrl(null);
      setUserScannerOpen(true);
      setActiveTab('chats');

      if (isNativeAndroid) {
        try {
          const status = await getNativeServerStatus();
          if (status?.running) {
            await stopNativeLocalServer();
          }
        } catch {
          // Ignore stop errors
        }
        await bindNativeToLocalWifi();
      }
    },
    [applyHostInfo, isNativeAndroid]
  );

  const handleScanHostTarget = useCallback(
    async (target: ScannedHostTarget) => {
      setIsConnectingScannedHost(true);
      setScannerConnectError(null);
      try {
        if (isNativeAndroid) {
          const res = await connectNativeToHost({
            hostIp: target.hostIp,
            port: target.port,
            protocol: target.protocol,
          });
          if (!res || !res.connected) {
            setScannerConnectError(
              res?.error ||
                `Could not connect to Host at ${target.displayUrl}. Check that you are on the Host's Wi-Fi hotspot.`
            );
            return;
          }
          const endpoint =
            res.transport === 'socketio'
              ? res.localHttpUrl || null
              : res.localWsUrl || null;
          setNativeWsUrl(endpoint);
          setNativeMediaBaseUrl(res.localMediaHttpUrl || res.localHttpUrl || null);
        } else {
          const endpoint = resolveBrowserRealtimeTarget(target);
          setNativeWsUrl(endpoint);
          setNativeMediaBaseUrl(null);
        }

        saveLastScannedHostUrl(target.displayUrl);
        setLastScannedHostUrl(target.displayUrl);
        setUserConnectedHostUrl(target.displayUrl);
        setUserHasConnectedHost(true);
        setUserScannerOpen(false);
        setActiveTab('chats');
        setSelectedPeerId(null);
        setSelectedGroupId(null);
      } catch (err) {
        setScannerConnectError(
          err instanceof Error ? err.message : 'Failed to connect to the scanned Host.'
        );
      } finally {
        setIsConnectingScannedHost(false);
      }
    },
    [isNativeAndroid]
  );

  const handleReopenUserScanner = useCallback(() => {
    setScannerConnectError(null);
    setUserScannerOpen(true);
  }, []);

  const handleSwitchRole = useCallback(async () => {
    if (appRoleRef.current === 'host') {
      socketRef.current?.emit('host:release');
      if (isNativeAndroid && localServerRunning) {
        try {
          await stopNativeLocalServer();
        } catch {
          // Ignore stop errors
        }
        setLocalServerRunning(false);
        setNetworkInfo({ ...DEFAULT_IDLE_NETWORK_INFO });
      }
    } else if (appRoleRef.current === 'user' && isNativeAndroid) {
      await disconnectNativeFromHost();
    }

    setNativeWsUrl(null);
    setNativeMediaBaseUrl(null);
    setHostUploadToken(null);
    setIsSocketConnected(false);
    setAppRole(null);
    setIsHostDevice(false);
    setHostDeviceId(null);
    setUserScannerOpen(false);
    setUserHasConnectedHost(false);
    setUserConnectedHostUrl(null);
    setScannerConnectError(null);
    setIsQrModalOpen(false);
    setIsCctvRoomOpen(false);
    setIsCctvSelectorOpen(false);
    setIsCreateGroupOpen(false);
    setActiveFeature(null);
    setPendingActivityJoin(null);
    setJoinedActivities({
      clipboard: false,
      multicam: false,
      lightshow: false,
      syncmusic: false,
      watchparty: false,
    });
    setMultiCamInviteHost(null);
    setWatchPartyInviteHost(null);
    setSelectedPeerId(null);
    setSelectedGroupId(null);
    setActiveTab('chats');

    if (isNativeAndroid) {
      const hint = await getNativeNetworkRoleHint();
      if (hint) setNetworkRoleHint(hint);
    }
  }, [isNativeAndroid, localServerRunning]);

  const handleRefreshIp = useCallback(async () => {
    setIsRefreshingIp(true);
    try {
      if (isNativeAndroid) {
        const status = await refreshNativeServerIp();
        if (status) {
          applyHostInfo(status);
          const isActuallyRunning = Boolean(status.running);
          setLocalServerRunning(isActuallyRunning);
          if (isActuallyRunning) {
            setNativeWsUrl(status.localWsUrl || 'ws://127.0.0.1:8081');
          }
        }
        socketRef.current?.emit('host:refresh_ip');
      } else {
        let res = await fetch('/api/host-info/refresh', { method: 'POST' });
        if (!res.ok) {
          res = await fetch('/api/refresh-ip');
        }
        if (res.ok) {
          const data = (await res.json()) as NetworkInfo;
          applyHostInfo(data);
        }
        socketRef.current?.emit('host:refresh_ip');
      }
    } catch {
      socketRef.current?.emit('host:refresh_ip');
    } finally {
      window.setTimeout(() => setIsRefreshingIp(false), 350);
    }
  }, [applyHostInfo, isNativeAndroid]);

  const handleToggleLocalServer = useCallback(async () => {
    if (isTogglingServer) return;
    setIsTogglingServer(true);
    setLocalServerNotice(null);
    setLocalServerError(null);
    try {
      if (isNativeAndroid) {
        if (localServerRunning) {
          await stopNativeLocalServer();
          setLocalServerRunning(false);
          setNativeWsUrl(null);
          setNetworkInfo({ ...DEFAULT_IDLE_NETWORK_INFO });
          setLocalServerNotice(null);
        } else {
          const status = await startNativeLocalServer();
          if (!status) {
            setLocalServerRunning(false);
            setNetworkInfo({ ...DEFAULT_IDLE_NETWORK_INFO });
            setLocalServerError('Native LocalServer plugin is unavailable. Ensure LocalServerPlugin is registered in MainActivity.');
            return;
          }

          if (!status.running) {
            setLocalServerRunning(false);
            setNativeWsUrl(null);
            setNetworkInfo({ ...DEFAULT_IDLE_NETWORK_INFO });
            setLocalServerError(
              status.error ||
                status.sslError ||
                'Server failed to start: port did not confirm listening state.'
            );
            return;
          }

          // Confirmed actively listening by native plugin — apply auto-detected real IP & port
          applyHostInfo(status);
          setLocalServerRunning(true);
          const activePort = status.httpPort || status.port || (status.tlsEnabled ? 8443 : 8080);
          const scheme = status.tlsEnabled ? 'https' : 'http';
          // Host APK connects via same-device loopback (instant, zero WebView WSS cert friction)
          // while external browsers connect over single-port HTTPS + WSS (:8443)
          setNativeWsUrl(status.localWsUrl || 'ws://127.0.0.1:8081');

          if (status.sslError && !status.tlsEnabled) {
            setLocalServerNotice(
              `Running in HTTP fallback (${scheme}://${status.ip}:${activePort}). SSL note: ${status.sslError}`
            );
          } else if (status.warning) {
            setLocalServerNotice(status.warning);
          }
        }
      } else if (localServerRunning) {
        setLocalServerRunning(false);
        setNetworkInfo({ ...DEFAULT_IDLE_NETWORK_INFO });
      } else {
        await handleRefreshIp();
        setLocalServerRunning(true);
      }
    } catch (err: unknown) {
      const exactError =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && 'message' in err
            ? String((err as { message?: unknown }).message)
            : String(err || 'Unknown native server error');
      setLocalServerRunning(false);
      setNativeWsUrl(null);
      setNetworkInfo({ ...DEFAULT_IDLE_NETWORK_INFO });
      setLocalServerError(exactError);
    } finally {
      setIsTogglingServer(false);
    }
  }, [applyHostInfo, handleRefreshIp, isNativeAndroid, isTogglingServer, localServerRunning]);

  // 3. Update chunked or HTTP relay file transfer card state across DMs and Groups
  const updateTransferInState = useCallback(
    (transferId: string, patch: Partial<FileTransfer>) => {
      const mergeTransfer = (existing: FileTransfer): FileTransfer => {
        const keepLocalBlob =
          existing.downloadUrl?.startsWith('blob:') &&
          (!patch.downloadUrl || !patch.downloadUrl.startsWith('blob:'));
        return {
          ...existing,
          ...patch,
          downloadUrl: keepLocalBlob
            ? existing.downloadUrl
            : (patch.downloadUrl ?? existing.downloadUrl),
        };
      };

      setDirectMessages((prev) => {
        let changed = false;
        const next: Record<string, DirectMessage[]> = {};
        for (const [tid, list] of Object.entries(prev)) {
          next[tid] = list.map((msg) => {
            if (msg.fileTransfer?.id !== transferId) return msg;
            changed = true;
            const updated: DirectMessage = {
              ...msg,
              fileTransfer: mergeTransfer(msg.fileTransfer),
            };
            if (patch.status === 'completed' || patch.status === 'paused') {
              void storageService.saveDirectMessage(updated);
            }
            return updated;
          });
        }
        return changed ? next : prev;
      });

      setGroupMessages((prev) => {
        let changed = false;
        const next: Record<string, GroupMessage[]> = {};
        for (const [gid, list] of Object.entries(prev)) {
          next[gid] = list.map((msg) => {
            if (msg.fileTransfer?.id !== transferId) return msg;
            changed = true;
            const updated: GroupMessage = {
              ...msg,
              fileTransfer: mergeTransfer(msg.fileTransfer),
            };
            if (patch.status === 'completed' || patch.status === 'paused') {
              void storageService.saveGroupMessage(updated);
            }
            return updated;
          });
        }
        return changed ? next : prev;
      });
    },
    []
  );

  // 4. Real-Time Connection (Native Android WebSocket on :8081 or Socket.io fallback)
  useEffect(() => {
    if (!appRole) {
      setIsSocketConnected(false);
      return;
    }
    if (appRole === 'user' && !userHasConnectedHost) {
      setIsSocketConnected(false);
      return;
    }
    if (isNativeAndroid && !nativeWsUrl) {
      setIsSocketConnected(false);
      return;
    }

    const socket = createRealtimeClient(nativeWsUrl);
    socketRef.current = socket;
    setActiveSocket(socket);

    const registerNow = () => {
      const p = profileRef.current;
      socket.emit('peer:register', {
        deviceId: p.deviceId,
        name: p.nickname,
        accentColor: p.avatarColor,
        avatarUrl: p.avatarUrl,
        deviceType: p.deviceType,
        deviceModel: p.deviceModel,
        requestedRole: appRoleRef.current ?? undefined,
      });
      if (canvasRoomRef.current) {
        socket.emit('canvas:join', { room: canvasRoomRef.current });
      }
    };

    const resumeIncompleteTransfers = () => {
      const mgr = transferManagerRef.current;
      for (const inc of mgr.getIncompleteIncomingTransfers()) {
        socket.emit('file:resume_request', inc);
      }
      for (const outId of mgr.getAllActiveOutgoingIds()) {
        void mgr.pumpOutgoing(outId, socket, (upd) => {
          updateTransferInState(upd.transferId, {
            receivedChunks: upd.receivedChunks,
            transferredMB: upd.transferredMB,
            speedMBps: upd.speedMBps,
            status: upd.status,
            downloadUrl: upd.downloadUrl,
          });
        });
      }
    };

    const sendMeasuredPing = () => {
      if (!socket.connected) return;
      const token = Date.now();
      pendingPingMapRef.current.set(token, performance.now());
      if (pendingPingMapRef.current.size > 6) {
        const oldestKey = pendingPingMapRef.current.keys().next().value;
        if (oldestKey !== undefined) pendingPingMapRef.current.delete(oldestKey);
      }
      missedPongsRef.current += 1;
      if (missedPongsRef.current >= 2) {
        setLocalSignalBars(1);
      }
      // Heartbeat watchdog: recover cleanly from silent half-open Wi-Fi drops
      if (missedPongsRef.current >= 5) {
        missedPongsRef.current = 0;
        pendingPingMapRef.current.clear();
        socket.disconnect();
        window.setTimeout(() => socket.connect(), 250);
        return;
      }
      socket.emit('heartbeat:ping', {
        sentAt: token,
        lastRttMs: lastRttRef.current,
      });
    };

    socket.on('connect', () => {
      setIsSocketConnected(true);
      missedPongsRef.current = 0;
      registerNow();
      resumeIncompleteTransfers();
      sendMeasuredPing();
      socket.emit('clipboard:sync_request');
      socket.emit('multicam:sync_request');
      socket.emit('lightshow:sync_request');
      socket.emit('music:sync_request');
      socket.emit('watch:sync_request');
    });

    socket.on('disconnect', () => {
      setIsSocketConnected(false);
      pendingPingMapRef.current.clear();
      missedPongsRef.current = 0;
      setLocalLatencyMs(null);
      setLocalSignalBars(0);
      setWalkieStateByGroup({});
      setPendingActivityJoin(null);
      setJoinedActivities({
        clipboard: false,
        multicam: false,
        lightshow: false,
        syncmusic: false,
        watchparty: false,
      });
      // Only live connected peers are online — immediately mark all peers offline when disconnected
      setPeers((prev) => prev.map((p) => ({ ...p, online: false })));
      setTypingPeers({});
    });

    socket.on('peer:reregister_required', () => {
      registerNow();
      window.setTimeout(() => flushOutbox(), 150);
    });

    socket.on(
      'state:sync',
      (payload: {
        isHost?: boolean;
        hostDeviceId?: string | null;
        hostUploadToken?: string | null;
        peers: Peer[];
        directMessages: Record<string, DirectMessage[]>;
        groups: GroupRoom[];
        groupMessages: Record<string, GroupMessage[]>;
      }) => {
        if (typeof payload.isHost === 'boolean') {
          // Enforce strict separation: User mode never adopts Host role; native Host keeps Host role
          const resolvedIsHost =
            appRoleRef.current === 'user'
              ? false
              : isNativeAndroid && appRoleRef.current === 'host'
                ? true
                : payload.isHost;
          isHostDeviceRef.current = resolvedIsHost;
          setIsHostDevice(resolvedIsHost);
          if (!resolvedIsHost) {
            setHostUploadToken(null);
            setIsCctvRoomOpen(false);
            setIsCctvSelectorOpen(false);
            setIsCreateGroupOpen(false);
            setIsQrModalOpen(false);
          } else {
            if (typeof payload.hostUploadToken === 'string' && payload.hostUploadToken) {
              setHostUploadToken(payload.hostUploadToken);
            }
            if (!hostHydratedRef.current) {
              hostHydratedRef.current = true;
              void Promise.all([
                storageService.loadGroups(),
                storageService.loadGroupMessages(),
                storageService.loadDirectMessages(),
              ]).then(([savedGroups, savedGroupMsgs, savedDms]) => {
                if (!socket.connected) return;
                const customGroups = savedGroups.filter(
                  (g) => !g.pinned && g.id !== DEFAULT_GROUP.id
                );
                if (
                  customGroups.length > 0 ||
                  Object.keys(savedGroupMsgs).length > 0 ||
                  Object.keys(savedDms).length > 0
                ) {
                  socket.emit('host:hydrate_state', {
                    groups: customGroups,
                    groupMessages: savedGroupMsgs,
                    directMessages: savedDms,
                  });
                }
              });
            }
          }
        }
        if (payload.hostDeviceId !== undefined) {
          setHostDeviceId(payload.hostDeviceId);
        }
        if (Array.isArray(payload.peers)) {
          setPeers((prev) => {
            const byId = new Map<string, Peer>();
            for (const old of prev) byId.set(old.id, { ...old, online: false });
            for (const srv of payload.peers) byId.set(srv.id, srv);
            const merged = Array.from(byId.values());
            void storageService.saveKnownPeers(merged);
            return merged;
          });
        }

        if (payload.directMessages) {
          const now = Date.now();
          setDirectMessages((prev) => {
            const next = { ...prev };
            const allToSave: DirectMessage[] = [];
            for (const [tid, list] of Object.entries(payload.directMessages)) {
              const freshList = list
                .map((m) => ({ ...m, createdAt: m.createdAt ?? now }))
                .filter((m) => isWithinMessageTtl(m.createdAt, now));
              for (const m of freshList) acknowledgeOutboxId(m.id);
              const hydrated = freshList.map(hydrateVoiceNote);
              next[tid] = mergeById(prev[tid] ?? [], hydrated);
              allToSave.push(...freshList);
            }
            void storageService.saveDirectMessagesBulk(allToSave);
            return next;
          });
        }

        if (Array.isArray(payload.groups)) {
          const leftSet = new Set(leftGroupIdsRef.current);
          const visible = payload.groups
            .filter((g) => !leftSet.has(g.id))
            .map(normalizeGroupRoom);
          setGroups((prev) => {
            const merged = mergeById(prev, visible);
            void storageService.saveGroupsBulk(merged);
            return merged;
          });
        }

        if (payload.groupMessages) {
          const now = Date.now();
          const leftSet = new Set(leftGroupIdsRef.current);
          setGroupMessages((prev) => {
            const next = { ...prev };
            const allToSave: GroupMessage[] = [];
            for (const [gid, list] of Object.entries(payload.groupMessages)) {
              if (leftSet.has(gid)) continue;
              const freshList = list
                .map((m) => ({ ...m, createdAt: m.createdAt ?? now }))
                .filter((m) => isWithinMessageTtl(m.createdAt, now));
              for (const m of freshList) acknowledgeOutboxId(m.id);
              const hydrated = freshList.map(hydrateVoiceNote);
              next[gid] = mergeById(prev[gid] ?? [], hydrated);
              allToSave.push(...freshList);
            }
            void storageService.saveGroupMessagesBulk(allToSave);
            return next;
          });
        }

        // Flush any offline queued messages right after sync completes
        window.setTimeout(() => flushOutbox(), 120);
      }
    );

    socket.on(
      'host:role',
      (payload: { isHost?: boolean; hostDeviceId?: string | null; hostUploadToken?: string | null }) => {
        if (typeof payload?.isHost === 'boolean') {
          const resolvedIsHost =
            appRoleRef.current === 'user'
              ? false
              : isNativeAndroid && appRoleRef.current === 'host'
                ? true
                : payload.isHost;
          isHostDeviceRef.current = resolvedIsHost;
          setIsHostDevice(resolvedIsHost);
          if (!resolvedIsHost) {
            setHostUploadToken(null);
            setIsCctvRoomOpen(false);
            setIsCctvSelectorOpen(false);
            setIsCreateGroupOpen(false);
            setIsQrModalOpen(false);
          } else if (typeof payload.hostUploadToken === 'string' && payload.hostUploadToken) {
            setHostUploadToken(payload.hostUploadToken);
          }
        }
        if (payload?.hostDeviceId !== undefined) {
          setHostDeviceId(payload.hostDeviceId);
        }
      }
    );

    socket.on('peers:updated', (serverPeers: Peer[]) => {
      setPeers((prev) => {
        const byId = new Map<string, Peer>();
        for (const old of prev) byId.set(old.id, { ...old, online: false });
        for (const srv of serverPeers) {
          if (srv.online) {
            hiddenOfflinePeerIdsRef.current.delete(srv.id);
            byId.set(srv.id, srv);
          } else if (!hiddenOfflinePeerIdsRef.current.has(srv.id)) {
            byId.set(srv.id, srv);
          }
        }
        const merged = Array.from(byId.values());
        void storageService.saveKnownPeers(merged);
        return merged;
      });
    });

    socket.on('heartbeat:pong', (payload: { sentAt: number }) => {
      if (typeof payload?.sentAt === 'number') {
        const perfStart = pendingPingMapRef.current.get(payload.sentAt);
        pendingPingMapRef.current.delete(payload.sentAt);
        const rawRtt =
          perfStart !== undefined
            ? performance.now() - perfStart
            : Date.now() - payload.sentAt;
        const clamped = Math.max(1, Math.min(999, Math.round(rawRtt)));
        const smoothed =
          lastRttRef.current > 0
            ? Math.round(clamped * 0.65 + lastRttRef.current * 0.35)
            : clamped;
        lastRttRef.current = Math.max(1, Math.min(999, smoothed));
        missedPongsRef.current = 0;
        const nextBars = latencyToBars(lastRttRef.current, true);
        setLocalLatencyMs((prev) => (prev === lastRttRef.current ? prev : lastRttRef.current));
        setLocalSignalBars((prev) => (prev === nextBars ? prev : nextBars));
      }
    });

    // Remote Peer Typing Indicator
    socket.on('chat:typing', (payload: { fromPeerId?: string; isTyping?: boolean }) => {
      const peerId = payload?.fromPeerId;
      if (!peerId) return;

      const existingTimer = typingExpireTimersRef.current.get(peerId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        typingExpireTimersRef.current.delete(peerId);
      }

      const active = Boolean(payload.isTyping);
      setTypingPeers((prev) => {
        if (Boolean(prev[peerId]) === active) return prev;
        return { ...prev, [peerId]: active };
      });

      if (active) {
        const expireId = window.setTimeout(() => {
          typingExpireTimersRef.current.delete(peerId);
          setTypingPeers((prev) => (prev[peerId] ? { ...prev, [peerId]: false } : prev));
        }, 5000);
        typingExpireTimersRef.current.set(peerId, expireId);
      }
    });

    const handleIncomingDirect = (rawMsg: DirectMessage, isPtt = false) => {
      const normalizedRaw: DirectMessage = {
        ...rawMsg,
        createdAt: rawMsg.createdAt ?? Date.now(),
      };
      const msg = hydrateVoiceNote(normalizedRaw);
      const myId = profileRef.current.deviceId;
      const isFromOther = msg.senderId !== myId;
      const isSenderMuted = isFromOther && mutedPeerIdsRef.current.includes(msg.senderId);

      setDirectMessages((prev) => {
        const list = prev[msg.threadId] ?? [];
        const existingIdx = list.findIndex((m) => m.id === msg.id);
        if (existingIdx !== -1) {
          // Reconcile optimistic pending message -> confirmed server message
          const existing = list[existingIdx];
          const updatedList = [...list];
          updatedList[existingIdx] = {
            ...msg,
            voiceNote: msg.voiceNote
              ? { ...msg.voiceNote, audioUrl: msg.voiceNote.audioUrl || existing.voiceNote?.audioUrl }
              : existing.voiceNote,
          };
          return { ...prev, [msg.threadId]: updatedList };
        }
        return { ...prev, [msg.threadId]: [...list, msg] };
      });
      acknowledgeOutboxId(msg.id);
      void storageService.saveDirectMessage(normalizedRaw);

      // Clear typing indicator immediately upon message receipt
      if (isFromOther) {
        setTypingPeers((prev) => (prev[msg.senderId] ? { ...prev, [msg.senderId]: false } : prev));
      }

      // Suppress Walkie-Talkie PTT auto-play when sender is muted
      if (isPtt && isFromOther && !isSenderMuted) {
        setLatestIncomingDirectPttId(msg.id);
      }

      if (isFromOther) {
        const isViewing =
          document.visibilityState === 'visible' &&
          activeTabRef.current === 'chats' &&
          selectedPeerIdRef.current !== null &&
          makeDirectThreadId(myId, selectedPeerIdRef.current) === msg.threadId;

        if (isViewing) {
          if (profileRef.current.readReceiptsEnabled) {
            socket.emit('chat:mark_read', { threadId: msg.threadId });
          }
        } else {
          setUnreadByThread((prev) => ({
            ...prev,
            [msg.threadId]: (prev[msg.threadId] ?? 0) + 1,
          }));
          // Play notification chime ONLY when sender is NOT muted
          if (!isSenderMuted) {
            soundEngine.playMessageReceived();
          }
        }
      }
    };

    socket.on('chat:message', (msg: DirectMessage) => handleIncomingDirect(msg, false));
    socket.on('chat:ptt_receive', (msg: DirectMessage) => handleIncomingDirect(msg, true));

    socket.on('chat:delivered_receipt', (payload: { threadId: string; messageIds: string[] }) => {
      const idSet = new Set(payload.messageIds);
      setDirectMessages((prev) => {
        const list = prev[payload.threadId];
        if (!list) return prev;
        return {
          ...prev,
          [payload.threadId]: list.map((m) =>
            idSet.has(m.id) && m.status === 'sent' ? { ...m, status: 'delivered' as const } : m
          ),
        };
      });
      void storageService.updateDirectMessageStatuses(payload.messageIds, 'delivered');
    });

    socket.on('chat:read_receipt', (payload: { threadId: string; messageIds: string[] }) => {
      const idSet = new Set(payload.messageIds);
      setDirectMessages((prev) => {
        const list = prev[payload.threadId];
        if (!list) return prev;
        return {
          ...prev,
          [payload.threadId]: list.map((m) =>
            idSet.has(m.id) ? { ...m, status: 'read' as const } : m
          ),
        };
      });
      void storageService.updateDirectMessageStatuses(payload.messageIds, 'read');
    });

    socket.on(
      'chat:reaction_updated',
      (payload: {
        threadId: string;
        messageId: string;
        reactions?: Record<string, string>;
        actorId?: string;
        emoji?: string;
        toggleOnly?: boolean;
      }) => {
        if (payload.toggleOnly && payload.actorId === profileRef.current.deviceId) {
          return;
        }
        setDirectMessages((prev) => {
          const list = prev[payload.threadId];
          if (!list) return prev;
          let updatedReactions: Record<string, string> | null = null;
          const nextList = list.map((m) => {
            if (m.id !== payload.messageId) return m;
            const nextReactions =
              payload.reactions && !payload.toggleOnly
                ? payload.reactions
                : payload.actorId && payload.emoji
                  ? toggleReactionMap(m.reactions, payload.actorId, payload.emoji)
                  : m.reactions ?? {};
            updatedReactions = nextReactions;
            return { ...m, reactions: nextReactions };
          });
          if (updatedReactions) {
            void storageService.updateDirectMessageReactions(payload.messageId, updatedReactions);
          }
          return { ...prev, [payload.threadId]: nextList };
        });
      }
    );

    // Two-way clean individual direct message deletion (no tombstone)
    socket.on('chat:message_deleted', (payload: { threadId?: string; messageId?: string }) => {
      const tid = payload?.threadId;
      const mid = payload?.messageId;
      if (!tid || !mid) return;
      setDirectMessages((prev) => {
        const list = prev[tid];
        if (!list) return prev;
        const filtered = list.filter((m) => m.id !== mid);
        if (filtered.length === list.length) return prev;
        if (filtered.length === 0) {
          const next = { ...prev };
          delete next[tid];
          return next;
        }
        return { ...prev, [tid]: filtered };
      });
      void storageService.deleteDirectMessage(mid);
    });

    socket.on(
      'chat:message_pinned',
      (payload: { threadId?: string; messageId?: string; pinned?: boolean }) => {
        const tid = payload?.threadId;
        const mid = payload?.messageId;
        if (!tid || !mid) return;
        const pinned = Boolean(payload.pinned);
        setDirectMessages((prev) => {
          const list = prev[tid];
          if (!list) return prev;
          return {
            ...prev,
            [tid]: list.map((m) => ({ ...m, pinned: m.id === mid ? pinned : false })),
          };
        });
        void storageService.updateDirectMessagePin(tid, mid, pinned);
      }
    );

    // Two-way clean full 1-to-1 chat deletion (Telegram-style: wiped on both devices)
    socket.on('chat:thread_deleted', (payload: { threadId?: string; peerIds?: string[] }) => {
      const tid = payload?.threadId;
      if (!tid) return;
      const myId = profileRef.current.deviceId;
      const otherPeerId =
        payload?.peerIds?.find((id) => id !== myId) ??
        tid.split(':').slice(1).find((id) => id !== myId);

      setDirectMessages((prev) => {
        if (!prev[tid]) return prev;
        const next = { ...prev };
        delete next[tid];
        return next;
      });
      setUnreadByThread((prev) => {
        if (!prev[tid]) return prev;
        const next = { ...prev };
        delete next[tid];
        return next;
      });
      setCanvasStrokesByRoom((prev) => {
        if (!prev[tid]) return prev;
        const next = { ...prev };
        delete next[tid];
        return next;
      });
      void storageService.deleteDirectThread(tid);

      if (otherPeerId) {
        if (selectedPeerIdRef.current === otherPeerId) {
          setSelectedPeerId(null);
        }
        // If offline, remove from list completely; if online on hotspot, keep online with empty fresh chat
        const peerObj = peersRef.current.find((p) => p.id === otherPeerId);
        if (peerObj && !peerObj.online) {
          hiddenOfflinePeerIdsRef.current.add(otherPeerId);
          setPeers((prev) => prev.filter((p) => p.id !== otherPeerId));
          void storageService.deleteKnownPeer(otherPeerId);
        }
      }
    });

    // Groups
    socket.on('group:created', (payload: { group: GroupRoom }) => {
      if (leftGroupIdsRef.current.includes(payload.group.id)) return;
      setGroups((prev) => {
        if (prev.some((g) => g.id === payload.group.id)) return prev;
        return [...prev, payload.group];
      });
      void storageService.saveGroup(payload.group);
    });

    socket.on('group:updated', (payload: { group: GroupRoom }) => {
      const myId = profileRef.current.deviceId;
      const wasLeft = leftGroupIdsRef.current.includes(payload.group.id);
      const isReAdded = Boolean(payload.group.memberIds?.includes(myId));

      if (wasLeft && !isReAdded) return;
      if (wasLeft && isReAdded) {
        setLeftGroupIds((prev) => {
          const next = prev.filter((id) => id !== payload.group.id);
          saveLeftGroupIds(next);
          return next;
        });
      }

      setGroups((prev) => {
        if (prev.some((g) => g.id === payload.group.id)) {
          return prev.map((g) => (g.id === payload.group.id ? payload.group : g));
        }
        return isReAdded ? [...prev, payload.group] : prev;
      });
      void storageService.saveGroup(payload.group);
    });

    socket.on('group:left', (payload: { groupId?: string; peerId?: string }) => {
      const gid = payload?.groupId;
      if (!gid) return;
      if (payload.peerId && payload.peerId !== profileRef.current.deviceId) return;

      setLeftGroupIds((prev) => {
        if (prev.includes(gid)) return prev;
        const next = [...prev, gid];
        saveLeftGroupIds(next);
        return next;
      });
      setGroups((prev) => prev.filter((g) => g.id !== gid));
      setGroupMessages((prev) => {
        if (!prev[gid]) return prev;
        const next = { ...prev };
        delete next[gid];
        return next;
      });
      setUnreadByGroup((prev) => {
        if (!prev[gid]) return prev;
        const next = { ...prev };
        delete next[gid];
        return next;
      });
      if (selectedGroupIdRef.current === gid) {
        setSelectedGroupId(null);
      }
      void storageService.deleteGroup(gid);
    });

    socket.on('group:message_deleted', (payload: { groupId?: string; messageId?: string }) => {
      const gid = payload?.groupId;
      const mid = payload?.messageId;
      if (!gid || !mid) return;
      setGroupMessages((prev) => {
        const list = prev[gid];
        if (!list) return prev;
        const filtered = list.filter((m) => m.id !== mid);
        if (filtered.length === list.length) return prev;
        return { ...prev, [gid]: filtered };
      });
      void storageService.deleteGroupMessage(mid);
    });

    socket.on(
      'group:message_pinned',
      (payload: { groupId?: string; messageId?: string; pinned?: boolean }) => {
        const gid = payload?.groupId;
        const mid = payload?.messageId;
        if (!gid || !mid) return;
        const pinned = Boolean(payload.pinned);
        setGroupMessages((prev) => {
          const list = prev[gid];
          if (!list) return prev;
          return {
            ...prev,
            [gid]: list.map((m) => ({ ...m, pinned: m.id === mid ? pinned : false })),
          };
        });
        void storageService.updateGroupMessagePin(gid, mid, pinned);
      }
    );

    socket.on(
      'group:reaction_updated',
      (payload: {
        groupId: string;
        messageId: string;
        reactions?: Record<string, string>;
        actorId?: string;
        emoji?: string;
        toggleOnly?: boolean;
      }) => {
        if (payload.toggleOnly && payload.actorId === profileRef.current.deviceId) {
          return;
        }
        setGroupMessages((prev) => {
          const list = prev[payload.groupId];
          if (!list) return prev;
          let updatedReactions: Record<string, string> | null = null;
          const nextList = list.map((m) => {
            if (m.id !== payload.messageId) return m;
            const nextReactions =
              payload.reactions && !payload.toggleOnly
                ? payload.reactions
                : payload.actorId && payload.emoji
                  ? toggleReactionMap(m.reactions, payload.actorId, payload.emoji)
                  : m.reactions ?? {};
            updatedReactions = nextReactions;
            return { ...m, reactions: nextReactions };
          });
          if (updatedReactions) {
            void storageService.updateGroupMessageReactions(payload.messageId, updatedReactions);
          }
          return { ...prev, [payload.groupId]: nextList };
        });
      }
    );

    const handleIncomingGroupMsg = (rawMsg: GroupMessage, isPtt = false) => {
      if (leftGroupIdsRef.current.includes(rawMsg.groupId)) return;
      const normalizedRaw: GroupMessage = {
        ...rawMsg,
        createdAt: rawMsg.createdAt ?? Date.now(),
      };
      const msg = hydrateVoiceNote(normalizedRaw);
      setGroupMessages((prev) => {
        const list = prev[msg.groupId] ?? [];
        const existingIdx = list.findIndex((m) => m.id === msg.id);
        if (existingIdx !== -1) {
          const existing = list[existingIdx];
          const updatedList = [...list];
          updatedList[existingIdx] = {
            ...msg,
            status: 'sent',
            voiceNote: msg.voiceNote
              ? { ...msg.voiceNote, audioUrl: msg.voiceNote.audioUrl || existing.voiceNote?.audioUrl }
              : existing.voiceNote,
          };
          return { ...prev, [msg.groupId]: updatedList };
        }
        return { ...prev, [msg.groupId]: [...list, { ...msg, status: 'sent' }] };
      });
      acknowledgeOutboxId(msg.id);
      void storageService.saveGroupMessage({ ...normalizedRaw, status: 'sent' });

      if (isPtt && msg.senderId !== profileRef.current.deviceId) {
        setLatestIncomingGroupPttId(msg.id);
      }

      if (msg.senderId !== profileRef.current.deviceId) {
        const isViewing =
          activeTabRef.current === 'chats' && selectedGroupIdRef.current === msg.groupId;
        if (!isViewing) {
          setUnreadByGroup((prev) => ({
            ...prev,
            [msg.groupId]: (prev[msg.groupId] ?? 0) + 1,
          }));
        }
      }
    };

    socket.on('group:message', (msg: GroupMessage) => handleIncomingGroupMsg(msg, false));
    socket.on('group:ptt_receive', (msg: GroupMessage) => handleIncomingGroupMsg(msg, true));

    // Real-Time Group Walkie-Talkie Floor State & Live Audio Packets
    socket.on('group:wt_state', (state: WalkieTalkieChannelState) => {
      if (!state?.groupId) return;
      if (leftGroupIdsRef.current.includes(state.groupId)) return;
      const myId = profileRef.current.deviceId;
      setWalkieStateByGroup((prev) => {
        const prevSpeaker = prev[state.groupId]?.activeSpeakerId ?? null;
        const nextSpeaker = state.activeSpeakerId ?? null;
        if (prevSpeaker !== nextSpeaker) {
          if (nextSpeaker && nextSpeaker !== myId) {
            walkiePlayerRef.current.resetQueue();
            if (!walkieMutedRef.current) {
              soundEngine.playPttStart();
            }
          } else if (prevSpeaker && prevSpeaker !== myId && !nextSpeaker) {
            setWalkieLiveLevel(0.15);
            if (!walkieMutedRef.current) {
              soundEngine.playPttEnd();
            }
          }
        }
        return { ...prev, [state.groupId]: state };
      });
    });

    socket.on(
      'group:wt_chunk',
      (payload: {
        groupId?: string;
        speakerId?: string;
        pcmBase64?: string;
        sampleRate?: number;
        level?: number;
      }) => {
        if (!payload?.groupId || !payload.pcmBase64) return;
        if (payload.speakerId === profileRef.current.deviceId) return;
        if (leftGroupIdsRef.current.includes(payload.groupId)) return;
        if (typeof payload.level === 'number') {
          setWalkieLiveLevel(payload.level);
        }
        walkiePlayerRef.current.playChunk(payload.pcmBase64, payload.sampleRate || 16000);
      }
    );

    // Per-Peer Collaborative Canvas Events
    socket.on('canvas:history', (payload: { room: string; strokes: CanvasStroke[] }) => {
      if (payload?.room && Array.isArray(payload.strokes)) {
        setCanvasStrokesByRoom((prev) => ({ ...prev, [payload.room]: payload.strokes }));
      }
    });

    socket.on('canvas:draw', (segment: CanvasStroke) => {
      if (!segment?.room) return;
      setCanvasStrokesByRoom((prev) => ({
        ...prev,
        [segment.room]: [...(prev[segment.room] ?? []), segment],
      }));
    });

    socket.on('canvas:clear', (payload: { room: string }) => {
      if (!payload?.room) return;
      setCanvasStrokesByRoom((prev) => ({ ...prev, [payload.room]: [] }));
    });

    // Live Host IP Auto-Detection Broadcast
    socket.on('host:info', (info: NetworkInfo) => {
      applyHostInfo(info);
    });

    // Universal Clipboard Events
    socket.on('clipboard:state', (payload?: { items?: ClipboardItem[] }) => {
      if (Array.isArray(payload?.items)) {
        setClipboardItems(payload.items);
      }
    });

    socket.on('clipboard:added', (payload?: { item?: ClipboardItem }) => {
      const item = payload?.item;
      if (!item?.id) return;
      setClipboardItems((prev) => {
        if (prev.some((existing) => existing.id === item.id)) return prev;
        return [item, ...prev].slice(0, 50);
      });
    });

    socket.on('clipboard:deleted', (payload?: { id?: string }) => {
      if (!payload?.id) return;
      setClipboardItems((prev) => prev.filter((item) => item.id !== payload.id));
    });

    socket.on('clipboard:cleared', () => {
      setClipboardItems([]);
    });

    // Multi-Cam Events
    socket.on(
      'multicam:state',
      (payload?: {
        participants?: MultiCamParticipant[];
        captures?: MultiCamCaptureItem[];
        torchOn?: boolean;
      }) => {
        if (Array.isArray(payload?.participants)) {
          setMultiCamParticipants(payload.participants);
        }
        if (Array.isArray(payload?.captures)) {
          setMultiCamCaptures(payload.captures);
        }
        if (typeof payload?.torchOn === 'boolean') {
          setMultiCamTorchOn(payload.torchOn);
        }
      }
    );

    socket.on('multicam:participants', (payload?: { participants?: MultiCamParticipant[] }) => {
      if (Array.isArray(payload?.participants)) {
        setMultiCamParticipants(payload.participants);
      }
    });

    socket.on('multicam:torch', (payload?: { enabled?: boolean }) => {
      if (typeof payload?.enabled === 'boolean') {
        setMultiCamTorchOn(payload.enabled);
      }
    });

    socket.on('multicam:media_added', (payload?: { item?: MultiCamCaptureItem }) => {
      const item = payload?.item;
      if (!item?.id) return;
      setMultiCamCaptures((prev) => {
        if (prev.some((c) => c.id === item.id)) return prev;
        return [item, ...prev].slice(0, 24);
      });
    });

    socket.on('multicam:capture_deleted', (payload?: { id?: string }) => {
      if (!payload?.id) return;
      setMultiCamCaptures((prev) => prev.filter((item) => item.id !== payload.id));
    });

    socket.on('multicam:captures_cleared', () => {
      setMultiCamCaptures([]);
    });

    socket.on('multicam:invite', (payload?: { hostName?: string }) => {
      if (!isHostDeviceRef.current) {
        setMultiCamInviteHost(payload?.hostName || 'Host');
      }
    });

    socket.on('watch:invited', (payload?: { hostName?: string; videoTitle?: string }) => {
      if (!isHostDeviceRef.current) {
        const inviter = payload?.hostName || 'Host';
        setWatchPartyInviteHost(inviter);
        setPendingActivityJoin((curr) => curr ?? 'watchparty');
      }
    });

    // High-speed File Transfers (HTTP Streaming Relay + Pipelined Chunks, DM & Group/Hangout)
    socket.on(
      'file:offered',
      (payload: {
        scope?: 'dm' | 'group';
        message?: DirectMessage;
        groupMessage?: GroupMessage;
        meta: FileTransfer;
      }) => {
        const { meta } = payload;
        if (!meta) return;

        incomingFileMetaRef.current.set(meta.id, {
          name: meta.name,
          mimeType: meta.mimeType || 'application/octet-stream',
        });

        const localSnap = transferManagerRef.current.getTransferSnapshot(meta.id);
        const mergeOfferedTransfer = (baseFt?: FileTransfer): FileTransfer | undefined =>
          baseFt
            ? {
                ...baseFt,
                ...(localSnap
                  ? {
                      receivedChunks: Math.max(
                        baseFt.receivedChunks ?? 0,
                        localSnap.receivedChunks ?? 0
                      ),
                      transferredMB: Math.max(
                        baseFt.transferredMB ?? 0,
                        localSnap.transferredMB ?? 0
                      ),
                      status:
                        localSnap.status === 'completed'
                          ? 'completed'
                          : baseFt.status === 'completed'
                            ? 'completed'
                            : localSnap.status,
                      downloadUrl: localSnap.downloadUrl ?? baseFt.downloadUrl,
                    }
                  : {}),
              }
            : undefined;

        const myId = profileRef.current.deviceId;
        if (meta.senderDeviceId !== myId && meta.relayMode !== 'http') {
          transferManagerRef.current.registerIncoming({
            transferId: meta.id,
            name: meta.name,
            mimeType: meta.mimeType || 'application/octet-stream',
            sizeBytes: meta.sizeBytes || Math.round(meta.sizeMB * 1024 * 1024),
            totalChunks: meta.totalChunks || 1,
          });
        }

        if (payload.scope === 'group' && payload.groupMessage) {
          if (leftGroupIdsRef.current.includes(payload.groupMessage.groupId)) return;
          const mergedFt = mergeOfferedTransfer(payload.groupMessage.fileTransfer);
          const groupMsg: GroupMessage = {
            ...payload.groupMessage,
            ...(mergedFt ? { fileTransfer: mergedFt } : {}),
            createdAt: payload.groupMessage.createdAt ?? Date.now(),
          };
          setGroupMessages((prev) => {
            const list = prev[groupMsg.groupId] ?? [];
            if (list.some((m) => m.id === groupMsg.id)) return prev;
            return { ...prev, [groupMsg.groupId]: [...list, groupMsg] };
          });
          void storageService.saveGroupMessage(groupMsg);

          if (meta.senderDeviceId !== myId) {
            const isViewing =
              document.visibilityState === 'visible' &&
              activeTabRef.current === 'chats' &&
              selectedGroupIdRef.current === groupMsg.groupId;
            if (!isViewing) {
              setUnreadByGroup((prev) => ({
                ...prev,
                [groupMsg.groupId]: (prev[groupMsg.groupId] ?? 0) + 1,
              }));
              soundEngine.playMessageReceived();
            }
          }
          return;
        }

        if (!payload.message) return;
        const mergedFt = mergeOfferedTransfer(payload.message.fileTransfer);
        const message: DirectMessage = {
          ...payload.message,
          ...(mergedFt ? { fileTransfer: mergedFt } : {}),
          createdAt: payload.message.createdAt ?? Date.now(),
        };
        setDirectMessages((prev) => {
          const list = prev[message.threadId] ?? [];
          if (list.some((m) => m.id === message.id)) return prev;
          return { ...prev, [message.threadId]: [...list, message] };
        });
        void storageService.saveDirectMessage(message);

        if (meta.senderDeviceId !== myId) {
          const isViewing =
            document.visibilityState === 'visible' &&
            activeTabRef.current === 'chats' &&
            selectedPeerIdRef.current !== null &&
            makeDirectThreadId(myId, selectedPeerIdRef.current) === message.threadId;
          const isSenderMuted = Boolean(
            meta.senderDeviceId && mutedPeerIdsRef.current.includes(meta.senderDeviceId)
          );
          if (!isViewing) {
            setUnreadByThread((prev) => ({
              ...prev,
              [message.threadId]: (prev[message.threadId] ?? 0) + 1,
            }));
            if (!isSenderMuted) {
              soundEngine.playMessageReceived();
            }
          }
        }
      }
    );

    socket.on(
      'file:http_status',
      (payload: {
        transferId: string;
        receivedChunks: number;
        transferredMB: number;
        speedMBps: number;
        status: 'transferring' | 'paused' | 'completed';
        downloadUrl?: string;
      }) => {
        updateTransferInState(payload.transferId, {
          receivedChunks: payload.receivedChunks,
          transferredMB: payload.transferredMB,
          speedMBps: payload.speedMBps,
          status: payload.status,
          ...(payload.downloadUrl ? { downloadUrl: payload.downloadUrl } : {}),
        });
      }
    );

    socket.on(
      'file:chunk',
      (payload: {
        transferId: string;
        chunkIndex: number;
        totalChunks: number;
        transferredMB: number;
        speedMBps: number;
        status: 'transferring' | 'paused' | 'completed';
        data: ArrayBuffer | Uint8Array;
      }) => {
        const res = transferManagerRef.current.receiveChunk(payload);
        if (!res) return;
        if (res.completed && res.blob) {
          const fMeta = incomingFileMetaRef.current.get(payload.transferId);
          void storageService.saveFileBlob(
            payload.transferId,
            res.blob,
            fMeta?.name || 'file',
            fMeta?.mimeType || 'application/octet-stream'
          );
        }
        updateTransferInState(payload.transferId, {
          receivedChunks: res.receivedChunks,
          transferredMB: payload.transferredMB,
          speedMBps: payload.speedMBps,
          status: res.completed ? 'completed' : payload.status,
          downloadUrl: res.downloadUrl,
        });
      }
    );

    socket.on(
      'file:control',
      (payload: {
        transferId: string;
        status: 'transferring' | 'paused';
        fromChunkIndex?: number;
      }) => {
        const mgr = transferManagerRef.current;
        if (payload.status === 'paused') {
          mgr.pauseOutgoing(payload.transferId);
          updateTransferInState(payload.transferId, { status: 'paused', speedMBps: 0 });
        } else {
          updateTransferInState(payload.transferId, { status: 'transferring' });
          if (mgr.hasOutgoing(payload.transferId)) {
            void mgr.pumpOutgoing(
              payload.transferId,
              socket,
              (upd) => {
                updateTransferInState(upd.transferId, {
                  receivedChunks: upd.receivedChunks,
                  transferredMB: upd.transferredMB,
                  speedMBps: upd.speedMBps,
                  status: upd.status,
                  downloadUrl: upd.downloadUrl,
                });
              },
              payload.fromChunkIndex
            );
          }
        }
      }
    );

    socket.on('file:resume_from', (payload: { transferId: string; fromChunkIndex: number }) => {
      const mgr = transferManagerRef.current;
      if (!mgr.hasOutgoing(payload.transferId)) return;
      void mgr.pumpOutgoing(
        payload.transferId,
        socket,
        (upd) => {
          updateTransferInState(upd.transferId, {
            receivedChunks: upd.receivedChunks,
            transferredMB: upd.transferredMB,
            speedMBps: upd.speedMBps,
            status: upd.status,
            downloadUrl: upd.downloadUrl,
          });
        },
        payload.fromChunkIndex
      );
    });

    const unbindWebrtc = webrtc.bindSignalingListeners(socket);
    const unbindCctv = cctv.bindSignalingListeners(socket);

    const heartbeatTimer = window.setInterval(() => {
      if (socket.connected) {
        sendMeasuredPing();
      }
    }, 2000);

    const outboxRetryTimer = window.setInterval(() => {
      if (socket.connected && outboxRef.current.length > 0) {
        flushOutbox();
      }
    }, 4000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        pruneExpiredChats();
        if (!socket.connected) socket.connect();
        else {
          registerNow();
          resumeIncompleteTransfers();
          flushOutbox();
          if (
            activeTabRef.current === 'chats' &&
            selectedPeerIdRef.current &&
            profileRef.current.readReceiptsEnabled
          ) {
            const tid = makeDirectThreadId(profileRef.current.deviceId, selectedPeerIdRef.current);
            setUnreadByThread((prev) => (prev[tid] ? { ...prev, [tid]: 0 } : prev));
            socket.emit('chat:mark_read', { threadId: tid });
          }
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearInterval(heartbeatTimer);
      window.clearInterval(outboxRetryTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (homeLongPressTimerRef.current !== null) {
        window.clearTimeout(homeLongPressTimerRef.current);
        homeLongPressTimerRef.current = null;
      }
      for (const t of typingExpireTimersRef.current.values()) {
        window.clearTimeout(t);
      }
      typingExpireTimersRef.current.clear();
      unbindWebrtc();
      unbindCctv();
      socket.disconnect();
      socketRef.current = null;
      setActiveSocket(null);
      transferManagerRef.current.dispose();
    };
  }, [
    acknowledgeOutboxId,
    appRole,
    applyHostInfo,
    cctv.bindSignalingListeners,
    flushOutbox,
    isNativeAndroid,
    nativeWsUrl,
    pruneExpiredChats,
    updateTransferInState,
    userHasConnectedHost,
    webrtc.bindSignalingListeners,
  ]);

  // --- Interaction Handlers ---
  const handleSelectPeer = (peerId: string | null) => {
    if (peerId) {
      setSelectedGroupId(null);
      setActiveFeature((curr) => (curr === 'clipboard' ? null : curr));
    }
    setSelectedPeerId(peerId);
    if (peerId) {
      const tid = makeDirectThreadId(profile.deviceId, peerId);
      setUnreadByThread((prev) => (prev[tid] ? { ...prev, [tid]: 0 } : prev));
      if (profile.readReceiptsEnabled) {
        socketRef.current?.emit('chat:mark_read', { threadId: tid });
      }
    }
  };

  const handleSelectGroup = (groupId: string | null) => {
    if (groupId) {
      setSelectedPeerId(null);
      setIsCctvRoomOpen(false);
      setActiveFeature(null);
    }
    setSelectedGroupId(groupId);
    if (groupId) {
      setUnreadByGroup((prev) => (prev[groupId] ? { ...prev, [groupId]: 0 } : prev));
    }
  };

  const handleOpenFeature = useCallback(
    (panel: FeaturePanel | null) => {
      if (!panel) {
        setActiveFeature(null);
        return;
      }
      if (!isHostDevice && !joinedActivities[panel]) {
        setPendingActivityJoin(panel);
        return;
      }
      if (panel === 'clipboard') {
        setSelectedPeerId(null);
        setSelectedGroupId(null);
      } else {
        setSelectedGroupId(null);
      }
      setIsCctvRoomOpen(false);
      if (panel === 'multicam') {
        setMultiCamInviteHost(null);
      }
      if (panel === 'watchparty') {
        setWatchPartyInviteHost(null);
      }
      setActiveFeature(panel);
    },
    [isHostDevice, joinedActivities]
  );

  const handleConfirmJoinActivity = useCallback(() => {
    if (!pendingActivityJoin) return;
    const panel = pendingActivityJoin;
    setPendingActivityJoin(null);
    setJoinedActivities((prev) => ({ ...prev, [panel]: true }));
    if (panel === 'clipboard') {
      setActiveTab('chats');
      setSelectedPeerId(null);
      setSelectedGroupId(null);
    } else {
      setActiveTab('groups');
      setSelectedGroupId(null);
    }
    setIsCctvRoomOpen(false);
    if (panel === 'multicam') {
      setMultiCamInviteHost(null);
    }
    if (panel === 'watchparty') {
      setWatchPartyInviteHost(null);
    }
    if (panel === 'syncmusic') {
      void syncMusic.unlockAudio();
    }
    setActiveFeature(panel);
  }, [pendingActivityJoin, syncMusic]);

  const handleLeaveActivity = useCallback(
    (panel: FeaturePanel) => {
      setJoinedActivities((prev) => ({ ...prev, [panel]: false }));
      if (panel === 'lightshow') {
        lightShow.setIsFullscreen(false);
      }
      setActiveFeature((curr) => (curr === panel ? null : curr));
    },
    [lightShow]
  );

  const handleAddClipboard = useCallback((text: string) => {
    const clean = text.trim();
    if (!clean) return;
    socketRef.current?.emit('clipboard:add', {
      id: createClientId('clip'),
      text: clean,
    });
  }, []);

  const handleDeleteClipboard = useCallback((id: string) => {
    socketRef.current?.emit('clipboard:delete', { id });
  }, []);

  const handleClearClipboard = useCallback(() => {
    socketRef.current?.emit('clipboard:clear');
  }, []);

  const handleClearMultiCamCaptures = useCallback(() => {
    socketRef.current?.emit('multicam:clear_captures');
  }, []);

  const handleToggleMultiCamTorch = useCallback((enabled: boolean) => {
    if (!isHostDeviceRef.current) return;
    setMultiCamTorchOn(enabled);
    socketRef.current?.emit('multicam:torch', { enabled });
  }, []);

  const handleDeleteMultiCamCapture = useCallback((id: string) => {
    if (!isHostDeviceRef.current || !id) return;
    setMultiCamCaptures((prev) => prev.filter((item) => item.id !== id));
    socketRef.current?.emit('multicam:delete_capture', { id });
  }, []);

  const handleSetPeerNickname = useCallback((peerId: string, nickname: string | null) => {
    setPeerNicknames((prev) => {
      const next = { ...prev };
      const cleaned = nickname ? nickname.trim().slice(0, 32) : '';
      if (cleaned) {
        next[peerId] = cleaned;
      } else {
        delete next[peerId];
      }
      savePeerNicknames(next);
      return next;
    });
  }, []);

  const handleOpenCctvEntry = () => {
    if (!isHostDevice) return;
    if (cctv.isHostMonitoring) {
      setSelectedGroupId(null);
      setActiveFeature(null);
      setIsCctvRoomOpen(true);
    } else {
      setIsCctvSelectorOpen(true);
    }
  };

  const handleConfirmCctvSelection = (selectedIds: string[]) => {
    if (selectedIds.length === 0) {
      cctv.endAll();
      setIsCctvRoomOpen(false);
      return;
    }
    cctv.applyCameraSelection(selectedIds);
    setSelectedGroupId(null);
    setActiveTab('groups');
    setIsCctvRoomOpen(true);
  };

  const handleEndAllCctv = () => {
    cctv.endAll();
    setIsCctvRoomOpen(false);
  };

  const handleOpenPeerCanvas = (peer: Peer) => {
    const room = makeDirectThreadId(profile.deviceId, peer.id);
    setCanvasPeer(peer);
    socketRef.current?.emit('canvas:join', { room });
  };

  const handleClosePeerCanvas = () => {
    if (activeCanvasRoom) {
      socketRef.current?.emit('canvas:leave', { room: activeCanvasRoom });
    }
    setCanvasPeer(null);
  };

  const handleTypingChange = useCallback((targetPeerId: string, isTyping: boolean) => {
    socketRef.current?.emit('chat:typing', { targetPeerId, isTyping });
  }, []);

  const handleClearAllData = useCallback(() => {
    void storageService.clearAllChatData();
    outboxRef.current = [];
    setPendingOutboxCount(0);
    setDirectMessages({});
    setGroupMessages({});
    setUnreadByThread({});
    setUnreadByGroup({});
    setCanvasStrokesByRoom({});
    setGroups((prev) => prev.filter((g) => g.pinned || g.id === DEFAULT_GROUP.id));
    setSelectedPeerId(null);
    setSelectedGroupId(null);
  }, []);

  const handleSendDirectMessage = (
    targetPeerId: string,
    text: string,
    replyTo?: MessageReplyPreview,
    forwarded?: boolean
  ) => {
    const id = createClientId('dm');
    const now = Date.now();
    const myId = profileRef.current.deviceId;
    const threadId = makeDirectThreadId(myId, targetPeerId);

    const optimistic: DirectMessage = {
      id,
      threadId,
      senderId: myId,
      senderName: profileRef.current.nickname,
      text,
      timestamp: formatClockNow(),
      createdAt: now,
      status: 'pending',
      ...(replyTo ? { replyTo } : {}),
      ...(forwarded ? { forwarded: true } : {}),
    };

    setDirectMessages((prev) => {
      const list = prev[threadId] ?? [];
      if (list.some((m) => m.id === id)) return prev;
      return { ...prev, [threadId]: [...list, optimistic] };
    });
    void storageService.saveDirectMessage(optimistic);

    enqueueAndEmit({
      id,
      kind: 'direct_text',
      createdAt: now,
      attempts: 0,
      payload: {
        targetPeerId,
        text,
        ...(replyTo ? { replyTo } : {}),
        ...(forwarded ? { forwarded: true } : {}),
      },
    });
  };

  const handleSendDirectImage = (
    targetPeerId: string,
    imageDataUrl: string,
    imageName: string,
    caption?: string,
    replyTo?: MessageReplyPreview,
    forwarded?: boolean
  ) => {
    const id = createClientId('dmimg');
    const now = Date.now();
    const myId = profileRef.current.deviceId;
    const threadId = makeDirectThreadId(myId, targetPeerId);
    const cleanedCaption = caption?.trim() || undefined;

    const optimistic: DirectMessage = {
      id,
      threadId,
      senderId: myId,
      senderName: profileRef.current.nickname,
      imageDataUrl,
      imageName: imageName || 'photo.jpg',
      text: cleanedCaption,
      timestamp: formatClockNow(),
      createdAt: now,
      status: 'pending',
      ...(replyTo ? { replyTo } : {}),
      ...(forwarded ? { forwarded: true } : {}),
    };

    setDirectMessages((prev) => {
      const list = prev[threadId] ?? [];
      if (list.some((m) => m.id === id)) return prev;
      return { ...prev, [threadId]: [...list, optimistic] };
    });
    void storageService.saveDirectMessage(optimistic);

    enqueueAndEmit({
      id,
      kind: 'direct_image',
      createdAt: now,
      attempts: 0,
      payload: {
        targetPeerId,
        imageDataUrl,
        imageName: imageName || 'photo.jpg',
        caption: cleanedCaption,
        ...(replyTo ? { replyTo } : {}),
        ...(forwarded ? { forwarded: true } : {}),
      },
    });
  };

  const handleSendDirectPtt = (
    targetPeerId: string,
    clip: RecordedPttClip,
    replyTo?: MessageReplyPreview,
    forwarded?: boolean
  ) => {
    const id = createClientId('dmptt');
    const now = Date.now();
    const myId = profileRef.current.deviceId;
    const threadId = makeDirectThreadId(myId, targetPeerId);
    const audioBase64 = arrayBufferToBase64(clip.arrayBuffer);

    const optimisticRaw: DirectMessage = {
      id,
      threadId,
      senderId: myId,
      senderName: profileRef.current.nickname,
      voiceNote: {
        durationSec: clip.durationSec,
        mimeType: clip.mimeType,
        waveform: clip.waveform,
        audioBase64,
      },
      timestamp: formatClockNow(),
      createdAt: now,
      status: 'pending',
      ...(replyTo ? { replyTo } : {}),
      ...(forwarded ? { forwarded: true } : {}),
    };

    const hydrated = hydrateVoiceNote(optimisticRaw);
    setDirectMessages((prev) => {
      const list = prev[threadId] ?? [];
      if (list.some((m) => m.id === id)) return prev;
      return { ...prev, [threadId]: [...list, hydrated] };
    });
    void storageService.saveDirectMessage(optimisticRaw);

    enqueueAndEmit({
      id,
      kind: 'direct_ptt',
      createdAt: now,
      attempts: 0,
      payload: {
        targetPeerId,
        durationSec: clip.durationSec,
        mimeType: clip.mimeType,
        waveform: clip.waveform,
        audioBase64,
        ...(replyTo ? { replyTo } : {}),
        ...(forwarded ? { forwarded: true } : {}),
      },
    });
  };

  const handleSendFile = (targetId: string, file: File, scope: 'dm' | 'group' = 'dm') => {
    const socket = socketRef.current;
    if (!socket || !socket.connected) return;
    if (file.size > MAX_RELAY_FILE_BYTES) {
      setLocalServerError('Selected file exceeds the 10 GB local transfer limit.');
      return;
    }

    const transferId = createClientId('ft');
    const messageId = scope === 'group' ? `gmsg-ft-${transferId}` : `msg-${transferId}`;
    const mimeType = file.type || 'application/octet-stream';
    const category = inferFileCategory(file.name);

    incomingFileMetaRef.current.set(transferId, {
      name: file.name,
      mimeType,
    });
    if (file.size <= 250 * 1024 * 1024) {
      void storageService.saveFileBlob(transferId, file, file.name, mimeType);
    }

    const targetPayload =
      scope === 'group' ? { targetGroupId: targetId } : { targetPeerId: targetId };

    const handleProgress = (upd: {
      transferId: string;
      receivedChunks: number;
      transferredMB: number;
      speedMBps: number;
      status: 'transferring' | 'paused' | 'completed';
      downloadUrl?: string;
    }) => {
      updateTransferInState(upd.transferId, {
        receivedChunks: upd.receivedChunks,
        transferredMB: upd.transferredMB,
        speedMBps: upd.speedMBps,
        status: upd.status,
        downloadUrl: upd.downloadUrl,
      });
    };

    const startChunkedFallback = () => {
      const chunkSize = getOptimalChunkSize(socket.transport, file.size);
      const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));
      transferManagerRef.current.registerOutgoing(transferId, file, chunkSize);

      socket.emit('file:init', {
        transferId,
        messageId,
        ...targetPayload,
        name: file.name,
        mimeType,
        sizeBytes: file.size,
        totalChunks,
        chunkSize,
        category,
      });

      window.setTimeout(() => {
        void transferManagerRef.current.pumpOutgoing(transferId, socket, handleProgress);
      }, 80);
    };

    if (networkInfoRef.current.httpFileRelay) {
      const relayBaseUrl = nativeMediaBaseUrlRef.current || '';
      transferManagerRef.current.registerOutgoingHttp(
        transferId,
        file,
        profileRef.current.deviceId,
        relayBaseUrl
      );
      let ackHandled = false;
      const fallbackTimer = window.setTimeout(() => {
        if (ackHandled) return;
        ackHandled = true;
        startChunkedFallback();
      }, 2500);

      socket.emit(
        'file:http_init',
        {
          transferId,
          messageId,
          ...targetPayload,
          name: file.name,
          mimeType,
          sizeBytes: file.size,
          category,
        },
        (ack?: { ok?: boolean }) => {
          if (ackHandled) return;
          ackHandled = true;
          window.clearTimeout(fallbackTimer);
          if (ack?.ok) {
            void transferManagerRef.current.pumpOutgoingHttp(transferId, socket, handleProgress);
          } else {
            startChunkedFallback();
          }
        }
      );
      return;
    }

    startChunkedFallback();
  };

  const handleToggleFilePause = (transferId: string) => {
    let currentStatus: FileTransfer['status'] = 'transferring';
    let found = false;
    for (const list of Object.values(directMessages)) {
      const match = list.find((m) => m.fileTransfer?.id === transferId);
      if (match?.fileTransfer) {
        currentStatus = match.fileTransfer.status;
        found = true;
        break;
      }
    }
    if (!found) {
      for (const list of Object.values(groupMessages)) {
        const match = list.find((m) => m.fileTransfer?.id === transferId);
        if (match?.fileTransfer) {
          currentStatus = match.fileTransfer.status;
          break;
        }
      }
    }
    if (currentStatus === 'completed') return;
    const action = currentStatus === 'paused' ? 'resume' : 'pause';
    if (action === 'pause') {
      transferManagerRef.current.pauseOutgoing(transferId);
    }
    const fromChunkIndex = transferManagerRef.current.getFirstMissingChunkIndex(transferId);
    socketRef.current?.emit('file:control', { transferId, action, fromChunkIndex });
  };

  const handleCreateGroup = (payload: {
    name: string;
    memberIds: string[];
    avatarUrl?: string;
  }) => {
    if (!isHostDeviceRef.current) return;
    const id = createClientId('group');
    socketRef.current?.emit('group:create', {
      id,
      name: payload.name,
      memberIds: payload.memberIds,
      avatarUrl: payload.avatarUrl,
      accentColor: '#007AFF',
    });
    setSelectedGroupId(id);
  };

  const handleUpdateGroupAvatar = (groupId: string, avatarUrl: string | null) => {
    if (!isHostDeviceRef.current) return;
    const targetGroup = groupsRef.current.find((g) => g.id === groupId);
    setGroups((prev) =>
      prev.map((g) => {
        if (g.id !== groupId) return g;
        const updated: GroupRoom = { ...g, avatarUrl: avatarUrl ?? undefined };
        void storageService.saveGroup(updated);
        return updated;
      })
    );
    socketRef.current?.emit('group:update_avatar', {
      groupId,
      avatarUrl,
      groupName: targetGroup?.name,
      groupAccentColor: targetGroup?.accentColor,
    });
  };

  const handleReactDirectMessage = (threadId: string, messageId: string, emoji: string) => {
    const myId = profileRef.current.deviceId;
    setDirectMessages((prev) => {
      const list = prev[threadId];
      if (!list) return prev;
      let nextReactions: Record<string, string> | null = null;
      const nextList = list.map((m) => {
        if (m.id !== messageId) return m;
        nextReactions = toggleReactionMap(m.reactions, myId, emoji);
        return { ...m, reactions: nextReactions };
      });
      if (nextReactions) {
        void storageService.updateDirectMessageReactions(messageId, nextReactions);
      }
      return { ...prev, [threadId]: nextList };
    });
    socketRef.current?.emit('chat:react', { threadId, messageId, emoji });
  };

  const handleReactGroupMessage = (groupId: string, messageId: string, emoji: string) => {
    const myId = profileRef.current.deviceId;
    setGroupMessages((prev) => {
      const list = prev[groupId];
      if (!list) return prev;
      let nextReactions: Record<string, string> | null = null;
      const nextList = list.map((m) => {
        if (m.id !== messageId) return m;
        nextReactions = toggleReactionMap(m.reactions, myId, emoji);
        return { ...m, reactions: nextReactions };
      });
      if (nextReactions) {
        void storageService.updateGroupMessageReactions(messageId, nextReactions);
      }
      return { ...prev, [groupId]: nextList };
    });
    socketRef.current?.emit('group:react', { groupId, messageId, emoji });
  };

  const handleDeleteDirectMessage = (threadId: string, messageId: string) => {
    setDirectMessages((prev) => {
      const list = prev[threadId];
      if (!list) return prev;
      const filtered = list.filter((m) => m.id !== messageId);
      if (filtered.length === 0) {
        const next = { ...prev };
        delete next[threadId];
        return next;
      }
      return { ...prev, [threadId]: filtered };
    });
    void storageService.deleteDirectMessage(messageId);
    socketRef.current?.emit('chat:delete_message', { threadId, messageId });
  };

  const handleDeleteChat = (peer: Peer) => {
    const tid = makeDirectThreadId(profileRef.current.deviceId, peer.id);
    setContextPeer(null);
    setDirectMessages((prev) => {
      if (!prev[tid]) return prev;
      const next = { ...prev };
      delete next[tid];
      return next;
    });
    setUnreadByThread((prev) => {
      if (!prev[tid]) return prev;
      const next = { ...prev };
      delete next[tid];
      return next;
    });
    setCanvasStrokesByRoom((prev) => {
      if (!prev[tid]) return prev;
      const next = { ...prev };
      delete next[tid];
      return next;
    });
    if (selectedPeerIdRef.current === peer.id) {
      setSelectedPeerId(null);
    }
    void storageService.deleteDirectThread(tid);

    // Offline peers are removed from list; online hotspot peers stay online with zero history
    if (!peer.online) {
      hiddenOfflinePeerIdsRef.current.add(peer.id);
      setPeers((prev) => prev.filter((p) => p.id !== peer.id));
      void storageService.deleteKnownPeer(peer.id);
    }

    socketRef.current?.emit('chat:delete_thread', {
      threadId: tid,
      targetPeerId: peer.id,
    });
  };

  const handleDeleteGroupMessage = (groupId: string, messageId: string) => {
    setGroupMessages((prev) => {
      const list = prev[groupId];
      if (!list) return prev;
      return { ...prev, [groupId]: list.filter((m) => m.id !== messageId) };
    });
    void storageService.deleteGroupMessage(messageId);
    socketRef.current?.emit('group:delete_message', { groupId, messageId });
  };

  const handlePinDirectMessage = (threadId: string, messageId: string, pinned: boolean) => {
    setDirectMessages((prev) => {
      const list = prev[threadId];
      if (!list) return prev;
      return {
        ...prev,
        [threadId]: list.map((m) => ({ ...m, pinned: m.id === messageId ? pinned : false })),
      };
    });
    void storageService.updateDirectMessagePin(threadId, messageId, pinned);
    socketRef.current?.emit('chat:pin_message', { threadId, messageId, pinned });
  };

  const handlePinGroupMessage = (groupId: string, messageId: string, pinned: boolean) => {
    setGroupMessages((prev) => {
      const list = prev[groupId];
      if (!list) return prev;
      return {
        ...prev,
        [groupId]: list.map((m) => ({ ...m, pinned: m.id === messageId ? pinned : false })),
      };
    });
    void storageService.updateGroupMessagePin(groupId, messageId, pinned);
    socketRef.current?.emit('group:pin_message', { groupId, messageId, pinned });
  };

  const handleToggleWalkieMute = useCallback(() => {
    setWalkieMuted((prev) => {
      const next = !prev;
      walkiePlayerRef.current.setMuted(next);
      return next;
    });
  }, []);

  const handleUnlockWalkieAudio = useCallback(() => {
    walkiePlayerRef.current.unlock();
  }, []);

  const handleWalkieStart = useCallback((groupId: string) => {
    socketRef.current?.emit('group:wt_start', { groupId });
  }, []);

  const handleWalkieChunk = useCallback((groupId: string, chunk: WalkieTalkieChunk) => {
    socketRef.current?.emit('group:wt_chunk', {
      groupId,
      pcmBase64: chunk.pcmBase64,
      sampleRate: chunk.sampleRate,
      level: chunk.level,
    });
  }, []);

  const handleWalkieStop = useCallback((groupId: string) => {
    socketRef.current?.emit('group:wt_stop', { groupId });
  }, []);

  const handleLeaveGroup = (groupId: string) => {
    setContextGroup(null);
    setLeftGroupIds((prev) => {
      if (prev.includes(groupId)) return prev;
      const next = [...prev, groupId];
      saveLeftGroupIds(next);
      return next;
    });
    setGroups((prev) => prev.filter((g) => g.id !== groupId));
    setGroupMessages((prev) => {
      if (!prev[groupId]) return prev;
      const next = { ...prev };
      delete next[groupId];
      return next;
    });
    setUnreadByGroup((prev) => {
      if (!prev[groupId]) return prev;
      const next = { ...prev };
      delete next[groupId];
      return next;
    });
    if (selectedGroupIdRef.current === groupId) {
      setSelectedGroupId(null);
    }
    void storageService.deleteGroup(groupId);
    socketRef.current?.emit('group:leave', { groupId });
  };

  const handleToggleMutePeer = (peerId: string) => {
    setMutedPeerIds((prev) => {
      const next = prev.includes(peerId)
        ? prev.filter((id) => id !== peerId)
        : [...prev, peerId];
      saveMutedPeerIds(next);
      return next;
    });
    setContextPeer(null);
  };

  const cancelHomePeerLongPress = () => {
    if (homeLongPressTimerRef.current !== null) {
      window.clearTimeout(homeLongPressTimerRef.current);
      homeLongPressTimerRef.current = null;
    }
    homeTouchStartPosRef.current = null;
  };

  const startHomePeerLongPress = (peer: Peer, e: React.TouchEvent) => {
    const touch = e.touches[0];
    if (touch) {
      homeTouchStartPosRef.current = { x: touch.clientX, y: touch.clientY };
    }
    homeLongPressTriggeredRef.current = false;
    if (homeLongPressTimerRef.current !== null) {
      window.clearTimeout(homeLongPressTimerRef.current);
    }
    homeLongPressTimerRef.current = window.setTimeout(() => {
      homeLongPressTimerRef.current = null;
      homeLongPressTriggeredRef.current = true;
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(18);
      }
      setContextGroup(null);
      setContextPeer(peer);
    }, 360);
  };

  const startHomeGroupLongPress = (group: GroupRoom, e: React.TouchEvent) => {
    const touch = e.touches[0];
    if (touch) {
      homeTouchStartPosRef.current = { x: touch.clientX, y: touch.clientY };
    }
    homeLongPressTriggeredRef.current = false;
    if (homeLongPressTimerRef.current !== null) {
      window.clearTimeout(homeLongPressTimerRef.current);
    }
    homeLongPressTimerRef.current = window.setTimeout(() => {
      homeLongPressTimerRef.current = null;
      homeLongPressTriggeredRef.current = true;
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(18);
      }
      setContextPeer(null);
      setContextGroup(group);
    }, 360);
  };

  const handleHomePeerTouchMove = (e: React.TouchEvent) => {
    const start = homeTouchStartPosRef.current;
    const touch = e.touches[0];
    if (!start || !touch) return;
    if (Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 10) {
      cancelHomePeerLongPress();
    }
  };

  const handleSendGroupText = (
    groupId: string,
    text: string,
    replyTo?: MessageReplyPreview,
    forwarded?: boolean
  ) => {
    const targetGroup = groupsRef.current.find((g) => g.id === groupId);
    const id = createClientId('gmsg');
    const now = Date.now();
    const optimisticMsg: GroupMessage = {
      id,
      groupId,
      senderId: profileRef.current.deviceId,
      senderName: profileRef.current.nickname,
      senderColor: profileRef.current.avatarColor,
      text,
      timestamp: formatClockNow(),
      createdAt: now,
      status: 'pending',
      ...(replyTo ? { replyTo } : {}),
      ...(forwarded ? { forwarded: true } : {}),
    };

    setGroupMessages((prev) => {
      const list = prev[groupId] ?? [];
      if (list.some((m) => m.id === id)) return prev;
      return { ...prev, [groupId]: [...list, optimisticMsg] };
    });
    void storageService.saveGroupMessage(optimisticMsg);

    enqueueAndEmit({
      id,
      kind: 'group_text',
      createdAt: now,
      attempts: 0,
      payload: {
        groupId,
        groupName: targetGroup?.name,
        groupAccentColor: targetGroup?.accentColor,
        text,
        ...(replyTo ? { replyTo } : {}),
        ...(forwarded ? { forwarded: true } : {}),
      },
    });
  };

  const handleSendGroupImage = (
    groupId: string,
    imageDataUrl: string,
    imageName: string,
    caption?: string,
    replyTo?: MessageReplyPreview,
    forwarded?: boolean
  ) => {
    const targetGroup = groupsRef.current.find((g) => g.id === groupId);
    const id = createClientId('gimg');
    const now = Date.now();
    const cleanedCaption = caption?.trim() || undefined;
    const optimisticMsg: GroupMessage = {
      id,
      groupId,
      senderId: profileRef.current.deviceId,
      senderName: profileRef.current.nickname,
      senderColor: profileRef.current.avatarColor,
      imageDataUrl,
      imageName: imageName || 'photo.jpg',
      text: cleanedCaption,
      timestamp: formatClockNow(),
      createdAt: now,
      status: 'pending',
      ...(replyTo ? { replyTo } : {}),
      ...(forwarded ? { forwarded: true } : {}),
    };

    setGroupMessages((prev) => {
      const list = prev[groupId] ?? [];
      if (list.some((m) => m.id === id)) return prev;
      return { ...prev, [groupId]: [...list, optimisticMsg] };
    });
    void storageService.saveGroupMessage(optimisticMsg);

    enqueueAndEmit({
      id,
      kind: 'group_image',
      createdAt: now,
      attempts: 0,
      payload: {
        groupId,
        groupName: targetGroup?.name,
        groupAccentColor: targetGroup?.accentColor,
        imageDataUrl,
        imageName: imageName || 'photo.jpg',
        caption: cleanedCaption,
        ...(replyTo ? { replyTo } : {}),
        ...(forwarded ? { forwarded: true } : {}),
      },
    });
  };

  const handleSendGroupPtt = (
    groupId: string,
    clip: RecordedPttClip,
    replyTo?: MessageReplyPreview,
    forwarded?: boolean
  ) => {
    const targetGroup = groupsRef.current.find((g) => g.id === groupId);
    const id = createClientId('gptt');
    const now = Date.now();
    const audioBase64 = arrayBufferToBase64(clip.arrayBuffer);

    const optimisticRaw: GroupMessage = {
      id,
      groupId,
      senderId: profileRef.current.deviceId,
      senderName: profileRef.current.nickname,
      senderColor: profileRef.current.avatarColor,
      voiceNote: {
        durationSec: clip.durationSec,
        mimeType: clip.mimeType,
        waveform: clip.waveform,
        audioBase64,
      },
      timestamp: formatClockNow(),
      createdAt: now,
      status: 'pending',
      ...(replyTo ? { replyTo } : {}),
      ...(forwarded ? { forwarded: true } : {}),
    };

    const hydrated = hydrateVoiceNote(optimisticRaw);
    setGroupMessages((prev) => {
      const list = prev[groupId] ?? [];
      if (list.some((m) => m.id === id)) return prev;
      return { ...prev, [groupId]: [...list, hydrated] };
    });
    void storageService.saveGroupMessage(optimisticRaw);

    enqueueAndEmit({
      id,
      kind: 'group_ptt',
      createdAt: now,
      attempts: 0,
      payload: {
        groupId,
        groupName: targetGroup?.name,
        groupAccentColor: targetGroup?.accentColor,
        durationSec: clip.durationSec,
        mimeType: clip.mimeType,
        waveform: clip.waveform,
        audioBase64,
        ...(replyTo ? { replyTo } : {}),
        ...(forwarded ? { forwarded: true } : {}),
      },
    });
  };

  const base64ToPttClip = (voiceNote: NonNullable<ForwardablePayload['voiceNote']>): RecordedPttClip | null => {
    if (!voiceNote.audioBase64) return null;
    try {
      const bin = atob(voiceNote.audioBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return {
        arrayBuffer: bytes.buffer,
        durationSec: voiceNote.durationSec,
        mimeType: voiceNote.mimeType || 'audio/webm',
        waveform: voiceNote.waveform,
      };
    } catch {
      return null;
    }
  };

  const handleForwardToPeer = (peerId: string, payload: ForwardablePayload) => {
    if (payload.imageDataUrl) {
      handleSendDirectImage(
        peerId,
        payload.imageDataUrl,
        payload.imageName || 'photo.jpg',
        payload.text,
        undefined,
        true
      );
      soundEngine.playMessageSent();
      return;
    }
    if (payload.voiceNote) {
      const clip = base64ToPttClip(payload.voiceNote);
      if (clip) {
        handleSendDirectPtt(peerId, clip, undefined, true);
        soundEngine.playMessageSent();
      }
      return;
    }
    if (payload.text?.trim()) {
      handleSendDirectMessage(peerId, payload.text.trim(), undefined, true);
      soundEngine.playMessageSent();
    }
  };

  const handleForwardToGroup = (groupId: string, payload: ForwardablePayload) => {
    if (payload.imageDataUrl) {
      handleSendGroupImage(
        groupId,
        payload.imageDataUrl,
        payload.imageName || 'photo.jpg',
        payload.text,
        undefined,
        true
      );
      soundEngine.playMessageSent();
      return;
    }
    if (payload.voiceNote) {
      const clip = base64ToPttClip(payload.voiceNote);
      if (clip) {
        handleSendGroupPtt(groupId, clip, undefined, true);
        soundEngine.playMessageSent();
      }
      return;
    }
    if (payload.text?.trim()) {
      handleSendGroupText(groupId, payload.text.trim(), undefined, true);
      soundEngine.playMessageSent();
    }
  };

  const handleEmitCanvasStroke = (stroke: CanvasStroke) => {
    setCanvasStrokesByRoom((prev) => ({
      ...prev,
      [stroke.room]: [...(prev[stroke.room] ?? []), stroke],
    }));
    socketRef.current?.emit('canvas:draw', stroke);
  };

  const handleClearCanvas = (room: string) => {
    setCanvasStrokesByRoom((prev) => ({ ...prev, [room]: [] }));
    socketRef.current?.emit('canvas:clear', { room });
  };

  const handleShareCanvasInChat = (imageDataUrl: string) => {
    if (!canvasPeer) return;
    handleSendDirectImage(canvasPeer.id, imageDataUrl, `sketch_${Date.now()}.jpg`);
    soundEngine.playMessageSent();
    handleClosePeerCanvas();
  };

  const handleUpdateProfile = (patch: {
    nickname?: string;
    avatarUrl?: string | null;
    readReceiptsEnabled?: boolean;
  }) => {
    const base = profileRef.current;
    const next: UserProfile = {
      ...base,
      nickname: patch.nickname ?? base.nickname,
      avatarUrl:
        patch.avatarUrl === null
          ? undefined
          : patch.avatarUrl !== undefined
            ? patch.avatarUrl
            : base.avatarUrl,
      readReceiptsEnabled:
        patch.readReceiptsEnabled !== undefined
          ? patch.readReceiptsEnabled
          : base.readReceiptsEnabled,
    };
    profileRef.current = next;
    setProfile(next);
    saveUserProfile(next, { markCustom: true, syncPermanent: true });

    if (patch.nickname !== undefined || patch.avatarUrl !== undefined) {
      socketRef.current?.emit('peer:update_profile', {
        name: next.nickname,
        avatarUrl: next.avatarUrl ?? null,
      });
    }
  };

  const handleStartCall = (peer: Peer, mode: 'audio' | 'video') => {
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setCertModalReason(
        'Microphone and camera require Local HTTPS. Open the secure link below to enable calls.'
      );
      setIsCertModalOpen(true);
      return;
    }
    void webrtc.startCall(peer, mode);
  };

  // Apply local custom peer nicknames transparently across Chat list, Chat header, Groups, Calls, & all Features
  const displayPeers = useMemo(
    () =>
      peers.map((p) => {
        const nick = peerNicknames[p.id]?.trim();
        if (!nick) return p;
        const initials =
          nick
            .split(/\s+/)
            .slice(0, 2)
            .map((part) => part[0]?.toUpperCase() || '')
            .join('') || p.initials;
        return {
          ...p,
          name: nick,
          shortName: nick.split(/\s+/)[0].slice(0, 12),
          initials,
        };
      }),
    [peers, peerNicknames]
  );

  useEffect(() => {
    peersRef.current = displayPeers;
  }, [displayPeers]);

  const resolveNicknameInitials = useCallback((name: string, fallback: string) => {
    return (
      name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() || '')
        .join('') || fallback
    );
  }, []);

  const resolvePeerDisplayName = useCallback(
    (peerId: string, fallbackName: string) => {
      if (peerId === profile.deviceId) return profile.nickname;
      const custom = peerNicknames[peerId]?.trim();
      if (custom) return custom;
      return displayPeers.find((p) => p.id === peerId)?.name || fallbackName;
    },
    [displayPeers, peerNicknames, profile.deviceId, profile.nickname]
  );

  const resolvedClipboardItems = useMemo(
    () =>
      clipboardItems.map((item) => ({
        ...item,
        senderName: resolvePeerDisplayName(item.senderId, item.senderName),
      })),
    [clipboardItems, resolvePeerDisplayName]
  );

  const resolvedMultiCamParticipants = useMemo(
    () =>
      multiCamParticipants.map((p) => ({
        ...p,
        peerName: resolvePeerDisplayName(p.peerId, p.peerName),
      })),
    [multiCamParticipants, resolvePeerDisplayName]
  );

  const resolvedMultiCamCaptures = useMemo(
    () =>
      multiCamCaptures.map((c) => ({
        ...c,
        peerName: resolvePeerDisplayName(c.peerId, c.peerName),
      })),
    [multiCamCaptures, resolvePeerDisplayName]
  );

  const resolvedWatchPartyReactions = useMemo(
    () =>
      watchParty.reactions.map((r) => ({
        ...r,
        senderName: resolvePeerDisplayName(r.senderId, r.senderName),
      })),
    [watchParty.reactions, resolvePeerDisplayName]
  );

  const resolvedCctvFeeds = useMemo(
    () =>
      cctv.feeds.map((f) => {
        const resolvedName = resolvePeerDisplayName(f.peerId, f.peerName);
        if (resolvedName === f.peerName) return f;
        return {
          ...f,
          peerName: resolvedName,
          peerInitials: resolveNicknameInitials(resolvedName, f.peerInitials),
        };
      }),
    [cctv.feeds, resolvePeerDisplayName, resolveNicknameInitials]
  );

  const resolvedActiveCall = useMemo(() => {
    const call = webrtc.activeCall;
    if (!call) return null;
    const resolvedName = resolvePeerDisplayName(call.peerId, call.peerName);
    if (resolvedName === call.peerName) return call;
    return {
      ...call,
      peerName: resolvedName,
      peerInitials: resolveNicknameInitials(resolvedName, call.peerInitials),
    };
  }, [webrtc.activeCall, resolvePeerDisplayName, resolveNicknameInitials]);

  const resolvedIncomingCall = useMemo(() => {
    const incoming = webrtc.incomingCall;
    if (!incoming) return null;
    const resolvedName = resolvePeerDisplayName(incoming.fromPeerId, incoming.fromPeerName);
    if (resolvedName === incoming.fromPeerName) return incoming;
    return {
      ...incoming,
      fromPeerName: resolvedName,
      fromPeerInitials: resolveNicknameInitials(resolvedName, incoming.fromPeerInitials),
    };
  }, [webrtc.incomingCall, resolvePeerDisplayName, resolveNicknameInitials]);

  const resolvedGroupCallInvite = useMemo(() => {
    const invite = groupCall.incomingInvite;
    if (!invite) return null;
    return {
      ...invite,
      startedByName: resolvePeerDisplayName(invite.startedBy, invite.startedByName),
      participants: invite.participants.map((p) => {
        const resolvedName = resolvePeerDisplayName(p.peerId, p.name);
        if (resolvedName === p.name) return p;
        return {
          ...p,
          name: resolvedName,
          initials: resolveNicknameInitials(resolvedName, p.initials),
        };
      }),
    };
  }, [groupCall.incomingInvite, resolvePeerDisplayName, resolveNicknameInitials]);

  const resolvedGroupCallRoom = useMemo(() => {
    const room = groupCall.activeRoom;
    if (!room) return null;
    return {
      ...room,
      startedByName: resolvePeerDisplayName(room.startedBy, room.startedByName),
      participants: room.participants.map((p) => {
        const resolvedName = resolvePeerDisplayName(p.peerId, p.name);
        if (resolvedName === p.name) return p;
        return {
          ...p,
          name: resolvedName,
          initials: resolveNicknameInitials(resolvedName, p.initials),
        };
      }),
    };
  }, [groupCall.activeRoom, resolvePeerDisplayName, resolveNicknameInitials]);

  // Filtered Lists for Telegram Home
  const remotePeers = useMemo(
    () => displayPeers.filter((p) => p.id !== profile.deviceId),
    [displayPeers, profile.deviceId]
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredPeers = useMemo(() => {
    if (!normalizedQuery) return remotePeers;
    return remotePeers.filter((peer) => {
      const tid = makeDirectThreadId(profile.deviceId, peer.id);
      const msgs = directMessages[tid] ?? [];
      const origName = peers.find((p) => p.id === peer.id)?.name || '';
      return (
        peer.name.toLowerCase().includes(normalizedQuery) ||
        origName.toLowerCase().includes(normalizedQuery) ||
        msgs.some(
          (m) =>
            m.text?.toLowerCase().includes(normalizedQuery) ||
            m.fileTransfer?.name.toLowerCase().includes(normalizedQuery)
        )
      );
    });
  }, [remotePeers, peers, normalizedQuery, profile.deviceId, directMessages]);

  const filteredGroups = useMemo(() => {
    if (!normalizedQuery) return groups;
    return groups.filter((g) => {
      const msgs = groupMessages[g.id] ?? [];
      return (
        g.name.toLowerCase().includes(normalizedQuery) ||
        g.description.toLowerCase().includes(normalizedQuery) ||
        msgs.some(
          (m) =>
            m.text?.toLowerCase().includes(normalizedQuery) ||
            m.fileTransfer?.name.toLowerCase().includes(normalizedQuery)
        )
      );
    });
  }, [groups, normalizedQuery, groupMessages]);

  const activePeer = remotePeers.find((p) => p.id === selectedPeerId) ?? null;
  const activePeerOriginalName =
    (selectedPeerId ? peers.find((p) => p.id === selectedPeerId)?.name : undefined) ??
    activePeer?.name;
  const nicknameModalPeer = nicknameModalPeerId
    ? displayPeers.find((p) => p.id === nicknameModalPeerId) ?? null
    : null;
  const nicknameModalOriginalName =
    (nicknameModalPeerId ? peers.find((p) => p.id === nicknameModalPeerId)?.name : undefined) ??
    nicknameModalPeer?.name;
  const activeGroup = groups.find((g) => g.id === selectedGroupId) ?? null;
  const activeCallPeer = webrtc.activeCall
    ? displayPeers.find((p) => p.id === webrtc.activeCall?.peerId)
    : undefined;

  const mutedThreadIds = useMemo(() => {
    const set = new Set<string>();
    for (const pid of mutedPeerIds) {
      set.add(makeDirectThreadId(profile.deviceId, pid));
    }
    return set;
  }, [mutedPeerIds, profile.deviceId]);

  const totalUnreadChats = useMemo(
    () =>
      Object.entries(unreadByThread).reduce(
        (sum, [tid, n]) => (mutedThreadIds.has(tid) ? sum : sum + n),
        0
      ),
    [unreadByThread, mutedThreadIds]
  );
  const totalUnreadGroups = useMemo(
    () => Object.values(unreadByGroup).reduce((sum, n) => sum + n, 0),
    [unreadByGroup]
  );

  const mobileInConversation =
    (activeTab === 'chats' &&
      (Boolean(activePeer) || Boolean(activeGroup) || activeFeature === 'clipboard')) ||
    (activeTab === 'groups' &&
      ((Boolean(activeFeature) && activeFeature !== 'clipboard') ||
        (isHostDevice && isCctvRoomOpen)));

  // Unlock Web Audio on first user interaction so incoming call ringtones play reliably on mobile/Android
  useEffect(() => {
    const unlock = () => {
      soundEngine.unlock();
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  // Step-by-step Android hardware/gesture & browser Back button navigation
  const hasBackStack = Boolean(
    (groupCall.activeRoom && !groupCall.isMinimized) ||
      forwardPayload ||
      pendingActivityJoin ||
      cctv.pendingCctvRequest ||
      lightShow.isFullscreen ||
      contextPeer ||
      contextGroup ||
      nicknameModalPeerId ||
      isQrModalOpen ||
      isCertModalOpen ||
      isCreateGroupOpen ||
      isCctvSelectorOpen ||
      canvasPeer ||
      (appRole === 'user' && (userScannerOpen || !userHasConnectedHost)) ||
      (appRole !== null &&
        (isCctvRoomOpen ||
          Boolean(activeFeature) ||
          Boolean(selectedGroupId) ||
          Boolean(selectedPeerId) ||
          activeTab !== 'chats'))
  );

  const handleBackStep = useCallback((): boolean => {
    if (groupCall.activeRoom && !groupCall.isMinimized) {
      groupCall.setIsMinimized(true);
      return true;
    }
    if (forwardPayload) {
      setForwardPayload(null);
      return true;
    }
    if (pendingActivityJoin) {
      setPendingActivityJoin(null);
      return true;
    }
    if (cctv.pendingCctvRequest) {
      cctv.declineCctvRequest();
      return true;
    }
    if (lightShow.isFullscreen) {
      lightShow.setIsFullscreen(false);
      return true;
    }
    if (nicknameModalPeerId) {
      setNicknameModalPeerId(null);
      return true;
    }
    if (contextPeer) {
      setContextPeer(null);
      return true;
    }
    if (contextGroup) {
      setContextGroup(null);
      return true;
    }
    if (isQrModalOpen) {
      setIsQrModalOpen(false);
      return true;
    }
    if (isCertModalOpen) {
      setIsCertModalOpen(false);
      return true;
    }
    if (isCreateGroupOpen) {
      setIsCreateGroupOpen(false);
      return true;
    }
    if (isCctvSelectorOpen) {
      setIsCctvSelectorOpen(false);
      return true;
    }
    if (canvasPeer) {
      handleClosePeerCanvas();
      return true;
    }
    if (webrtc.incomingCall && !webrtc.activeCall) {
      webrtc.declineIncomingCall();
      return true;
    }
    if (webrtc.activeCall) {
      // Never accidentally exit app mid-call on a stray back gesture
      return true;
    }
    if (appRole === 'user' && (userScannerOpen || !userHasConnectedHost)) {
      if (userHasConnectedHost) {
        setUserScannerOpen(false);
      } else {
        void handleSwitchRole();
      }
      return true;
    }
    if (appRole === null) {
      return false;
    }
    if (activeTab === 'groups' && isCctvRoomOpen) {
      if (cctv.focusedPeerId) {
        cctv.backToGrid();
      } else {
        setIsCctvRoomOpen(false);
      }
      return true;
    }
    if (activeTab === 'groups' && activeFeature && activeFeature !== 'clipboard') {
      handleOpenFeature(null);
      return true;
    }
    if (activeTab === 'chats' && activeFeature === 'clipboard') {
      handleOpenFeature(null);
      return true;
    }
    if (activeTab === 'chats' && selectedGroupId) {
      handleSelectGroup(null);
      return true;
    }
    if (activeTab === 'chats' && selectedPeerId) {
      setSelectedPeerId(null);
      return true;
    }
    if (activeTab !== 'chats') {
      setActiveTab('chats');
      setSearchQuery('');
      return true;
    }
    return false;
  }, [
    activeFeature,
    activeTab,
    appRole,
    canvasPeer,
    cctv,
    contextGroup,
    contextPeer,
    forwardPayload,
    groupCall,
    handleClosePeerCanvas,
    handleOpenFeature,
    handleSelectGroup,
    handleSwitchRole,
    isCctvRoomOpen,
    isCctvSelectorOpen,
    isCertModalOpen,
    isCreateGroupOpen,
    isQrModalOpen,
    lightShow,
    nicknameModalPeerId,
    pendingActivityJoin,
    selectedGroupId,
    selectedPeerId,
    userHasConnectedHost,
    userScannerOpen,
    webrtc,
  ]);

  const { exitToastVisible } = useAppBackHandler({
    onBackStep: handleBackStep,
    hasBackStack,
    isNativeAndroid,
  });

  const handleTabChange = (nextTab: AppTab) => {
    setActiveTab(nextTab);
    setSearchQuery('');
    if (nextTab === 'settings') {
      setSelectedPeerId(null);
      setSelectedGroupId(null);
      setActiveFeature(null);
      setIsCctvRoomOpen(false);
    }
  };

  // Startup Role Selection Screen (Host vs User)
  if (appRole === null) {
    return (
      <>
        {showSplash && <SplashScreen onDone={() => setShowSplash(false)} />}
        <RoleSelectionScreen
          networkHint={networkRoleHint}
          isDark={isDark}
          onToggleTheme={toggleTheme}
          onSelectRole={(role) => void handleSelectAppRole(role)}
        />
      </>
    );
  }

  // User Mode In-App QR Scanner (shown before connecting or when scanning a new Host)
  if (appRole === 'user' && (userScannerOpen || !userHasConnectedHost)) {
    return (
      <>
        {showSplash && <SplashScreen onDone={() => setShowSplash(false)} />}
        <Suspense fallback={<div className="h-[100dvh] w-full bg-[#0B111A]" />}>
          <InAppQRScannerView
            isConnecting={isConnectingScannedHost}
            connectionError={scannerConnectError}
            lastScannedUrl={lastScannedHostUrl}
            onScanTarget={(target) => void handleScanHostTarget(target)}
            onClearError={() => setScannerConnectError(null)}
            onBackToRoles={() => {
              if (userHasConnectedHost) {
                setUserScannerOpen(false);
              } else {
                void handleSwitchRole();
              }
            }}
          />
        </Suspense>
      </>
    );
  }

  return (
    <div className="h-[100dvh] w-full max-w-[100vw] flex bg-[#F6F7F9] dark:bg-[#0E1117] text-[#111827] dark:text-[#E9EDF2] overflow-hidden">
      {showSplash && <SplashScreen onDone={() => setShowSplash(false)} />}

      {/* LEFT PANEL: Crisp Sidebar */}
      <aside
        className={`${
          mobileInConversation ? 'hidden md:flex' : 'flex'
        } w-full md:w-[328px] lg:w-[364px] xl:w-[396px] shrink-0 h-full bg-white dark:bg-[#161B22] md:border-r md:border-[#E6E8EC] dark:md:border-[#282E37] z-10 flex-col relative overflow-hidden`}
      >
        <header className="shrink-0 pt-[env(safe-area-inset-top)] bg-white/95 dark:bg-[#161B22]/95 backdrop-blur-md border-b border-[#E6E8EC] dark:border-[#282E37]">
          <div className="h-14 px-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              {activeTab === 'chats' && <AppLogo size={30} />}
              <h1
                className={`text-[#111827] dark:text-[#E9EDF2] truncate font-brand font-bold leading-none ${
                  activeTab === 'chats'
                    ? 'text-[22px] tracking-[-0.025em]'
                    : 'text-[21px] tracking-[-0.02em]'
                }`}
              >
                {activeTab === 'settings'
                  ? 'Settings'
                  : activeTab === 'groups'
                    ? 'Features'
                    : 'letter'}
              </h1>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {activeTab === 'groups' && isHostDevice && (
                <button
                  type="button"
                  onClick={handleOpenCctvEntry}
                  className="w-10 h-10 rounded-full hover:bg-[#EBF4FF] dark:hover:bg-[#152942] active:scale-95 text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center transition-all relative"
                  aria-label="Open CCTV Room"
                  title="CCTV Room"
                >
                  <Cctv className="w-[20px] h-[20px]" strokeWidth={1.85} />
                  {cctv.isHostMonitoring && (
                    <span
                      className="absolute top-2 right-2 w-2 h-2 rounded-full bg-[#EF4444] ring-2 ring-white dark:ring-[#161B22]"
                      aria-hidden="true"
                    />
                  )}
                </button>
              )}

              {activeTab === 'chats' && isHostDevice && (
                <button
                  type="button"
                  onClick={() => setIsCreateGroupOpen(true)}
                  className="w-10 h-10 rounded-full hover:bg-[#EBF4FF] dark:hover:bg-[#152942] active:scale-95 text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center transition-all"
                  aria-label="New Group"
                  title="New Group"
                >
                  <SquarePen className="w-[19px] h-[19px]" strokeWidth={1.85} />
                </button>
              )}

              {activeTab === 'chats' && (
                <button
                  type="button"
                  onClick={() => handleOpenFeature('clipboard')}
                  className={`w-10 h-10 rounded-full hover:bg-[#EBF4FF] dark:hover:bg-[#152942] active:scale-95 flex items-center justify-center transition-all relative ${
                    activeFeature === 'clipboard'
                      ? 'bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF]'
                      : 'text-[#007AFF] dark:text-[#4DA3FF]'
                  }`}
                  aria-label="Open Shared Clipboard"
                  title="Shared Clipboard"
                >
                  <ClipboardIcon className="w-[19px] h-[19px]" strokeWidth={1.85} />
                  {clipboardItems.length > 0 && (
                    <span
                      className="absolute top-1.5 right-1.5 min-w-[15px] h-[15px] px-1 rounded-full bg-[#007AFF] text-white text-[9.5px] font-bold leading-none flex items-center justify-center ring-2 ring-white dark:ring-[#161B22] tabular-nums"
                      aria-hidden="true"
                    >
                      {clipboardItems.length > 9 ? '9+' : clipboardItems.length}
                    </span>
                  )}
                </button>
              )}

              {activeTab === 'settings' && (
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="w-10 h-10 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] active:scale-95 text-[#65676B] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#E9EDF2] flex items-center justify-center transition-all"
                  aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
                  title={isDark ? 'Light Theme' : 'Dark Theme'}
                >
                  {isDark ? (
                    <Sun className="w-[20px] h-[20px]" strokeWidth={1.85} />
                  ) : (
                    <Moon className="w-[20px] h-[20px]" strokeWidth={1.85} />
                  )}
                </button>
              )}

              {isHostDevice && (
                <button
                  type="button"
                  onClick={() => setIsQrModalOpen(true)}
                  className="w-10 h-10 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] active:scale-95 text-[#65676B] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#E9EDF2] flex items-center justify-center transition-all"
                  aria-label="Show Connect QR Code"
                  title="Connect QR"
                >
                  <QrCode className="w-[20px] h-[20px]" strokeWidth={1.85} />
                </button>
              )}
            </div>
          </div>
        </header>

        {/* Minimal Live Action Banners for Users (Unified Single-Accent Surface) */}
        {!isHostDevice && lightShow.config.active && activeFeature !== 'lightshow' && (
          <button
            type="button"
            onClick={() => {
              if (joinedActivities.lightshow) {
                setActiveTab('groups');
                handleOpenFeature('lightshow');
                lightShow.setIsFullscreen(true);
              } else {
                handleOpenFeature('lightshow');
              }
            }}
            className="mx-3 mt-2.5 px-3.5 py-2.5 rounded-2xl bg-[#007AFF] hover:bg-[#0063D1] text-white text-[13px] font-semibold flex items-center justify-between gap-2 shrink-0 shadow-[0_4px_12px_rgba(0,122,255,0.2)] active:scale-[0.99] transition-all"
          >
            <span className="flex items-center gap-2 truncate">
              <Sparkles className="w-4 h-4 shrink-0" strokeWidth={1.85} />
              <span className="truncate">Light Sync Live</span>
            </span>
            <span className="shrink-0 whitespace-nowrap">
              {joinedActivities.lightshow ? 'Open' : 'Join'}
            </span>
          </button>
        )}

        {!isHostDevice && multiCamInviteHost && activeFeature !== 'multicam' && (
          <button
            type="button"
            onClick={() => {
              if (joinedActivities.multicam) {
                setActiveTab('groups');
              }
              handleOpenFeature('multicam');
            }}
            className="mx-3 mt-2.5 px-3.5 py-2.5 rounded-2xl bg-[#007AFF] hover:bg-[#0063D1] text-white text-xs font-semibold flex items-center justify-between gap-2 shrink-0 shadow-[0_4px_12px_rgba(0,122,255,0.22)] active:scale-[0.99] transition-all"
          >
            <span className="flex items-center gap-2 truncate">
              <Camera className="w-4 h-4 shrink-0" strokeWidth={1.9} />
              <span className="truncate">Multi-Cam · {multiCamInviteHost}</span>
            </span>
            <span className="shrink-0 whitespace-nowrap">{joinedActivities.multicam ? 'Open' : 'Join'}</span>
          </button>
        )}

        {!isHostDevice && syncMusic.musicState.playing && activeFeature !== 'syncmusic' && (
          <button
            type="button"
            onClick={() => {
              if (joinedActivities.syncmusic) {
                void syncMusic.unlockAudio();
                setActiveTab('groups');
                handleOpenFeature('syncmusic');
              } else {
                handleOpenFeature('syncmusic');
              }
            }}
            className="mx-3 mt-2.5 px-3.5 py-2.5 rounded-2xl bg-[#007AFF] hover:bg-[#0063D1] text-white text-xs font-semibold flex items-center justify-between gap-2 shrink-0 shadow-[0_4px_12px_rgba(0,122,255,0.22)] active:scale-[0.99] transition-all"
          >
            <span className="flex items-center gap-2 truncate">
              <Music className="w-4 h-4 shrink-0" strokeWidth={1.9} />
              <span className="truncate">
                {syncMusic.musicState.track?.title || 'Sync Music Live'}
              </span>
            </span>
            <span className="shrink-0 whitespace-nowrap">
              {joinedActivities.syncmusic
                ? syncMusic.audioUnlocked
                  ? 'Open'
                  : 'Tap to Listen'
                : 'Join'}
            </span>
          </button>
        )}

        {!isHostDevice &&
          (watchParty.watchState.video || watchPartyInviteHost) &&
          activeFeature !== 'watchparty' && (
            <button
              type="button"
              onClick={() => {
                if (joinedActivities.watchparty) {
                  setActiveTab('groups');
                  handleOpenFeature('watchparty');
                } else {
                  handleOpenFeature('watchparty');
                }
              }}
              className="mx-3 mt-2.5 px-3.5 py-2.5 rounded-2xl bg-[#007AFF] hover:bg-[#0063D1] text-white text-xs font-semibold flex items-center justify-between gap-2 shrink-0 shadow-[0_4px_12px_rgba(0,122,255,0.22)] active:scale-[0.99] transition-all"
            >
              <span className="flex items-center gap-2 truncate">
                <Clapperboard className="w-4 h-4 shrink-0" strokeWidth={1.9} />
                <span className="truncate">
                  {watchParty.watchState.video?.title ||
                    `Watch Party · ${watchPartyInviteHost || 'Host'}`}
                </span>
              </span>
              <span className="shrink-0 whitespace-nowrap">
                {joinedActivities.watchparty ? 'Open' : 'Join'}
              </span>
            </button>
          )}

        {activeTab !== 'settings' && (
          <div className="px-3.5 pt-2.5 pb-2 shrink-0">
            <div className="relative flex items-center">
              <Search
                className="w-4 h-4 text-[#8A8D91] dark:text-[#788290] absolute left-3.5 pointer-events-none"
                strokeWidth={1.85}
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={activeTab === 'groups' ? 'Search features' : 'Search chats'}
                className="w-full h-10 pl-10 pr-9 rounded-full bg-[#F0F2F5] dark:bg-[#21262D] text-[14px] text-[#111827] dark:text-[#E9EDF2] placeholder:text-[#8A8D91] dark:placeholder:text-[#788290] focus:bg-white dark:focus:bg-[#161B22] focus:outline-none focus:ring-2 focus:ring-[#007AFF]/25 focus:border-[#007AFF] border border-transparent transition-all"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 w-6 h-6 rounded-full flex items-center justify-center text-[#8A8D91] hover:text-[#111827] dark:hover:text-[#E9EDF2]"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={2} />
                </button>
              )}
            </div>
          </div>
        )}

        {activeTab === 'chats' && (
          <div key="tab-chats" className="tab-fade-enter flex-1 overflow-y-auto custom-scrollbar pb-24 px-2 pt-1">
            <div className="space-y-0.5">
              {/* Groups (Hangout & Created Groups) pinned at the TOP of Chats tab */}
              {filteredGroups.map((group) => {
                const list = groupMessages[group.id] ?? [];
                const last = list[list.length - 1];
                const unread = unreadByGroup[group.id] ?? 0;
                const isSelected = selectedGroupId === group.id;

                const lastSenderLabel = last
                  ? last.senderId === profile.deviceId
                    ? 'You'
                    : resolvePeerDisplayName(last.senderId, last.senderName)
                  : '';

                const preview = last?.fileTransfer
                  ? `${lastSenderLabel}: File · ${last.fileTransfer.name}`
                  : last?.imageDataUrl
                    ? `${lastSenderLabel}: Photo`
                    : last?.voiceNote
                      ? `${lastSenderLabel}: Voice message`
                      : last?.text
                        ? `${lastSenderLabel}: ${last.text}`
                        : group.description;

                return (
                  <button
                    key={group.id}
                    type="button"
                    onClick={() => {
                      if (homeLongPressTriggeredRef.current) {
                        homeLongPressTriggeredRef.current = false;
                        return;
                      }
                      handleSelectGroup(group.id);
                    }}
                    onTouchStart={(e) => startHomeGroupLongPress(group, e)}
                    onTouchMove={handleHomePeerTouchMove}
                    onTouchEnd={cancelHomePeerLongPress}
                    onTouchCancel={cancelHomePeerLongPress}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      cancelHomePeerLongPress();
                      setContextPeer(null);
                      setContextGroup(group);
                    }}
                    className={`w-full text-left px-3 py-2.5 rounded-2xl flex items-center gap-3 transition-colors no-message-select ${
                      isSelected
                        ? 'bg-[#EBF4FF] dark:bg-[#122944]'
                        : 'hover:bg-[#F5F7FA] dark:hover:bg-[#162030] active:bg-[#EFF2F7] dark:active:bg-[#1A2536]'
                    }`}
                  >
                    {group.id === DEFAULT_GROUP.id && !group.avatarUrl ? (
                      <OpenLoungeIcon size="md" />
                    ) : (
                      <div
                        className="w-12 h-12 rounded-full shrink-0 flex items-center justify-center text-white overflow-hidden ring-1 ring-black/[0.06]"
                        style={{ backgroundColor: group.accentColor }}
                      >
                        {group.avatarUrl ? (
                          <img
                            src={group.avatarUrl}
                            alt={group.name}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Users className="w-5 h-5" strokeWidth={1.85} />
                        )}
                      </div>
                    )}

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[15px] font-semibold text-[#0F172A] dark:text-[#F1F5F9] truncate">
                          {group.name}
                        </span>
                        {groupCall.activeRoomsByGroup[group.id] ? (
                          <span className="text-[11.5px] font-semibold text-[#059669] tabular-nums shrink-0">
                            Live · {groupCall.activeRoomsByGroup[group.id].participants.length}
                          </span>
                        ) : last ? (
                          <span
                            className={`text-[12px] tabular-nums shrink-0 ${
                              isSelected
                                ? 'text-[#007AFF] dark:text-[#4DA3FF] font-medium'
                                : 'text-[#64748B] dark:text-[#94A3B8]'
                            }`}
                          >
                            {last.timestamp}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex items-center justify-between gap-2 mt-0.5">
                        <p
                          className={`text-[13.5px] truncate ${
                            unread > 0
                              ? 'text-[#0F172A] dark:text-[#E2E8F0] font-medium'
                              : isSelected
                                ? 'text-[#334155] dark:text-[#CBD5E1]'
                                : 'text-[#64748B] dark:text-[#94A3B8]'
                          }`}
                        >
                          {preview}
                        </p>
                        {unread > 0 && (
                          <span className="min-w-[20px] h-[20px] px-1.5 rounded-full bg-[#007AFF] text-white text-[11px] font-semibold tabular-nums inline-flex items-center justify-center shrink-0">
                            {unread}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}

              {/* 1-to-1 Peer Chats */}
              {filteredPeers.map((peer) => {
                const tid = makeDirectThreadId(profile.deviceId, peer.id);
                const msgs = directMessages[tid] ?? [];
                const last = msgs[msgs.length - 1];
                const unread = unreadByThread[tid] ?? 0;
                const isSelected = selectedPeerId === peer.id;
                const isTyping = Boolean(typingPeers[peer.id]);
                const isMuted = mutedPeerIds.includes(peer.id);

                const preview = isTyping
                  ? 'Typing...'
                  : last?.fileTransfer
                    ? last.fileTransfer.name
                    : last?.imageDataUrl
                      ? 'Photo'
                      : last?.voiceNote
                        ? 'Voice message'
                        : last?.text || (peer.online ? 'Active now' : peer.lastSeen);

                return (
                  <button
                    key={peer.id}
                    type="button"
                    onClick={() => {
                      if (homeLongPressTriggeredRef.current) {
                        homeLongPressTriggeredRef.current = false;
                        return;
                      }
                      handleSelectPeer(peer.id);
                    }}
                    onTouchStart={(e) => startHomePeerLongPress(peer, e)}
                    onTouchMove={handleHomePeerTouchMove}
                    onTouchEnd={cancelHomePeerLongPress}
                    onTouchCancel={cancelHomePeerLongPress}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      cancelHomePeerLongPress();
                      setContextPeer(peer);
                    }}
                    className={`w-full text-left px-3 py-2.5 rounded-2xl flex items-center gap-3 transition-colors no-message-select ${
                      isSelected
                        ? 'bg-[#EBF4FF] dark:bg-[#122944]'
                        : 'hover:bg-[#F5F7FA] dark:hover:bg-[#162030] active:bg-[#EFF2F7] dark:active:bg-[#1A2536]'
                    }`}
                  >
                    <PeerAvatar
                      name={peer.name}
                      initials={peer.initials}
                      accentColor={peer.accentColor}
                      avatarUrl={peer.avatarUrl}
                      size="md"
                      online={peer.online}
                    />

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[15px] font-semibold text-[#0F172A] dark:text-[#F1F5F9] truncate">
                            {peer.name}
                          </span>
                          {isMuted && (
                            <BellOff
                              className="w-3.5 h-3.5 shrink-0 text-[#94A3B8]"
                              strokeWidth={1.85}
                              aria-label="Notifications muted"
                            />
                          )}
                        </div>
                        {last && (
                          <span
                            className={`text-[12px] tabular-nums shrink-0 ${
                              isSelected
                                ? 'text-[#007AFF] dark:text-[#4DA3FF] font-medium'
                                : 'text-[#64748B] dark:text-[#94A3B8]'
                            }`}
                          >
                            {last.timestamp}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 mt-0.5">
                        <p
                          className={`text-[13.5px] truncate ${
                            isTyping
                              ? 'text-[#007AFF] dark:text-[#4DA3FF] font-medium'
                              : unread > 0
                                ? 'text-[#0F172A] dark:text-[#E2E8F0] font-medium'
                                : isSelected
                                  ? 'text-[#334155] dark:text-[#CBD5E1]'
                                  : 'text-[#64748B] dark:text-[#94A3B8]'
                          }`}
                        >
                          {preview}
                        </p>
                        {unread > 0 && (
                          <span
                            className={`min-w-[20px] h-[20px] px-1.5 rounded-full text-[11px] font-semibold tabular-nums inline-flex items-center justify-center shrink-0 ${
                              isMuted
                                ? 'bg-[#CBD5E1] dark:bg-[#334155] text-[#334155] dark:text-[#E2E8F0]'
                                : 'bg-[#007AFF] text-white'
                            }`}
                          >
                            {unread}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {filteredGroups.length === 0 && filteredPeers.length === 0 ? (
              <div className="py-16 px-6 text-center">
                <p className="text-[14px] font-medium text-[#64748B]">No matching chats</p>
              </div>
            ) : remotePeers.length === 0 && !normalizedQuery ? (
              <div className="mt-4 mx-2 rounded-2xl bg-[#F5F7FA] dark:bg-[#162030] border border-[#E5E9F0] dark:border-[#1F2D40] px-5 py-6 text-center">
                <p className="text-[14px] font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                  No nearby devices yet
                </p>
                <p className="text-[12.5px] text-[#64748B] dark:text-[#94A3B8] mt-1 leading-relaxed">
                  {isHostDevice
                    ? 'Share your QR code so others on your Wi-Fi can join instantly.'
                    : 'Connected devices on this local network will appear here.'}
                </p>
                {isHostDevice && (
                  <button
                    type="button"
                    onClick={() => setIsQrModalOpen(true)}
                    className="mt-4 h-10 px-5 rounded-xl bg-[#007AFF] hover:bg-[#0063D1] active:scale-[0.98] text-white text-[13px] font-semibold inline-flex items-center gap-2 transition-all shadow-[0_6px_16px_rgba(0,122,255,0.24)]"
                  >
                    <QrCode className="w-4 h-4" strokeWidth={1.9} />
                    <span>Show QR Code</span>
                  </button>
                )}
              </div>
            ) : null}
          </div>
        )}

        {activeTab === 'groups' && (
          <div key="tab-groups" className="tab-fade-enter flex-1 overflow-y-auto custom-scrollbar pb-24 px-2 pt-1">
            <div className="space-y-0.5">
              {/* Features Ordered by Popularity & Daily Usefulness */}
              {/* 1. Watch Party */}
              {(!normalizedQuery || 'watch party cinema movie video film stream sync'.includes(normalizedQuery)) && (
                <button
                  type="button"
                  onClick={() => handleOpenFeature('watchparty')}
                  className={`w-full text-left px-3 py-2.5 min-h-[64px] rounded-2xl flex items-center gap-3 transition-colors no-message-select ${
                    activeFeature === 'watchparty'
                      ? 'bg-[#EBF4FF] dark:bg-[#152942]'
                      : 'hover:bg-[#F6F7F9] dark:hover:bg-[#1C222B] active:bg-[#F0F2F5] dark:active:bg-[#21262D]'
                  }`}
                >
                  <div className="relative w-11 h-11 rounded-full shrink-0 bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center">
                    <Clapperboard className="w-[20px] h-[20px]" strokeWidth={1.85} />
                    {watchParty.watchState.playing && (
                      <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-[#22C55E] ring-2 ring-white dark:ring-[#161B22]" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[15px] font-semibold text-[#111827] dark:text-[#E9EDF2] truncate">
                        Watch Party
                      </span>
                      {watchParty.watchState.video && (
                        <span
                          className={`text-[12px] font-semibold shrink-0 ${
                            watchParty.watchState.playing
                              ? 'text-[#22C55E]'
                              : 'text-[#007AFF] dark:text-[#4DA3FF]'
                          }`}
                        >
                          {watchParty.watchState.playing ? 'Playing' : 'Ready'}
                        </span>
                      )}
                    </div>
                    <p className="text-[13px] text-[#65676B] dark:text-[#9CA3AF] truncate mt-0.5">
                      {watchParty.watchState.video?.title || 'Synced local cinema'}
                    </p>
                  </div>
                  <ChevronRight className="w-4 h-4 text-[#8A8D91] dark:text-[#788290] shrink-0" strokeWidth={1.85} />
                </button>
              )}

              {/* 2. Sync Music */}
              {(!normalizedQuery || 'sync music audio play concert playback'.includes(normalizedQuery)) && (
                <button
                  type="button"
                  onClick={() => handleOpenFeature('syncmusic')}
                  className={`w-full text-left px-3 py-2.5 min-h-[64px] rounded-2xl flex items-center gap-3 transition-colors no-message-select ${
                    activeFeature === 'syncmusic'
                      ? 'bg-[#EBF4FF] dark:bg-[#152942]'
                      : 'hover:bg-[#F6F7F9] dark:hover:bg-[#1C222B] active:bg-[#F0F2F5] dark:active:bg-[#21262D]'
                  }`}
                >
                  <div className="relative w-11 h-11 rounded-full shrink-0 bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center">
                    <Music className="w-[20px] h-[20px]" strokeWidth={1.85} />
                    {syncMusic.musicState.playing && (
                      <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-[#22C55E] ring-2 ring-white dark:ring-[#161B22]" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[15px] font-semibold text-[#111827] dark:text-[#E9EDF2] truncate">
                        Sync Music
                      </span>
                      {syncMusic.musicState.playing && (
                        <span className="text-[12px] font-semibold text-[#22C55E] shrink-0">Playing</span>
                      )}
                    </div>
                    <p className="text-[13px] text-[#65676B] dark:text-[#9CA3AF] truncate mt-0.5">
                      {syncMusic.musicState.track?.title || 'Group audio playback'}
                    </p>
                  </div>
                  <ChevronRight className="w-4 h-4 text-[#8A8D91] dark:text-[#788290] shrink-0" strokeWidth={1.85} />
                </button>
              )}

              {/* 3. Multi-Cam */}
              {(!normalizedQuery || 'multi-cam camera photo video angle capture'.includes(normalizedQuery)) && (
                <button
                  type="button"
                  onClick={() => handleOpenFeature('multicam')}
                  className={`w-full text-left px-3 py-2.5 min-h-[64px] rounded-2xl flex items-center gap-3 transition-colors no-message-select ${
                    activeFeature === 'multicam'
                      ? 'bg-[#EBF4FF] dark:bg-[#152942]'
                      : 'hover:bg-[#F6F7F9] dark:hover:bg-[#1C222B] active:bg-[#F0F2F5] dark:active:bg-[#21262D]'
                  }`}
                >
                  <div className="relative w-11 h-11 rounded-full shrink-0 bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center">
                    <Camera className="w-[20px] h-[20px]" strokeWidth={1.85} />
                    {multiCamParticipants.some((p) => p.recording) && (
                      <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-[#EF4444] ring-2 ring-white dark:ring-[#161B22]" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[15px] font-semibold text-[#111827] dark:text-[#E9EDF2] truncate">
                        Multi-Cam
                      </span>
                      {multiCamParticipants.length > 0 && (
                        <span className="text-[12px] font-semibold text-[#007AFF] dark:text-[#4DA3FF] tabular-nums shrink-0">
                          {multiCamParticipants.length}{' '}
                          {multiCamParticipants.length === 1 ? 'cam' : 'cams'}
                        </span>
                      )}
                    </div>
                    <p className="text-[13px] text-[#65676B] dark:text-[#9CA3AF] truncate mt-0.5">
                      {multiCamCaptures.length > 0
                        ? `${multiCamCaptures.length} ${multiCamCaptures.length === 1 ? 'capture' : 'captures'}`
                        : 'Synced photo & video angles'}
                    </p>
                  </div>
                  <ChevronRight className="w-4 h-4 text-[#8A8D91] dark:text-[#788290] shrink-0" strokeWidth={1.85} />
                </button>
              )}

              {/* 4. CCTV Room (Host-Only Daily Utility Monitor) */}
              {isHostDevice && (!normalizedQuery || 'cctv room camera monitor'.includes(normalizedQuery)) && (
                <button
                  type="button"
                  onClick={handleOpenCctvEntry}
                  className={`w-full text-left px-3 py-2.5 min-h-[64px] rounded-2xl flex items-center gap-3 transition-colors no-message-select ${
                    isCctvRoomOpen
                      ? 'bg-[#EBF4FF] dark:bg-[#152942]'
                      : 'hover:bg-[#F6F7F9] dark:hover:bg-[#1C222B] active:bg-[#F0F2F5] dark:active:bg-[#21262D]'
                  }`}
                >
                  <div className="relative w-11 h-11 rounded-full shrink-0 bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center">
                    <Cctv className="w-[20px] h-[20px]" strokeWidth={1.85} />
                    {cctv.isHostMonitoring && (
                      <span
                        className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-[#EF4444] ring-2 ring-white dark:ring-[#161B22]"
                        aria-hidden="true"
                      />
                    )}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[15px] font-semibold text-[#111827] dark:text-[#E9EDF2] truncate">
                        CCTV Room
                      </span>
                      <span
                        className={`text-[12px] tabular-nums shrink-0 ${
                          cctv.isHostMonitoring
                            ? 'text-[#EF4444] font-semibold'
                            : isCctvRoomOpen
                              ? 'text-[#007AFF] dark:text-[#4DA3FF] font-medium'
                              : 'text-[#65676B] dark:text-[#9CA3AF]'
                        }`}
                      >
                        {cctv.isHostMonitoring ? `${cctv.liveCameraCount} Live` : 'Host'}
                      </span>
                    </div>

                    <p className="text-[13px] text-[#65676B] dark:text-[#9CA3AF] truncate mt-0.5">
                      {cctv.isHostMonitoring
                        ? `Monitoring ${cctv.feeds.length} ${
                            cctv.feeds.length === 1 ? 'camera' : 'cameras'
                          } · Tap to view`
                        : `${remotePeers.filter((p) => p.online).length} connected devices ready`}
                    </p>
                  </div>
                  <ChevronRight className="w-4 h-4 text-[#8A8D91] dark:text-[#788290] shrink-0" strokeWidth={1.85} />
                </button>
              )}

              {/* 5. Light Sync */}
              {(!normalizedQuery || 'light sync light show concert display torch flash rainbow rgb music'.includes(normalizedQuery)) && (
                <button
                  type="button"
                  onClick={() => handleOpenFeature('lightshow')}
                  className={`w-full text-left px-3 py-2.5 min-h-[64px] rounded-2xl flex items-center gap-3 transition-colors no-message-select ${
                    activeFeature === 'lightshow'
                      ? 'bg-[#EBF4FF] dark:bg-[#152942]'
                      : 'hover:bg-[#F6F7F9] dark:hover:bg-[#1C222B] active:bg-[#F0F2F5] dark:active:bg-[#21262D]'
                  }`}
                >
                  <div className="relative w-11 h-11 rounded-full shrink-0 bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center">
                    <Sparkles className="w-[20px] h-[20px]" strokeWidth={1.85} />
                    {lightShow.config.active && (
                      <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-[#22C55E] ring-2 ring-white dark:ring-[#161B22]" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[15px] font-semibold text-[#111827] dark:text-[#E9EDF2] truncate">
                        Light Sync
                      </span>
                      {lightShow.config.active && (
                        <span className="text-[12px] font-semibold text-[#22C55E] shrink-0">Live</span>
                      )}
                    </div>
                    <p className="text-[13px] text-[#65676B] dark:text-[#9CA3AF] truncate mt-0.5">
                      Display &amp; flashlight effects
                    </p>
                  </div>
                  <ChevronRight className="w-4 h-4 text-[#8A8D91] dark:text-[#788290] shrink-0" strokeWidth={1.85} />
                </button>
              )}
            </div>
          </div>
        )}

        {activeTab === 'settings' && (
          <>
            <div key="tab-settings-mobile" className="tab-fade-enter md:hidden flex-1 flex flex-col min-h-0 overflow-hidden">
              <SettingsView
                profile={profile}
                isConnected={isSocketConnected}
                isHost={isHostDevice}
                pendingOutboxCount={pendingOutboxCount}
                networkInfo={networkInfo}
                isNativeAndroid={isNativeAndroid}
                localServerRunning={localServerRunning}
                isTogglingServer={isTogglingServer}
                localServerNotice={localServerNotice}
                localServerError={localServerError}
                isRefreshingIp={isRefreshingIp}
                onToggleLocalServer={() => void handleToggleLocalServer()}
                onRefreshIp={() => void handleRefreshIp()}
                onClearAllData={handleClearAllData}
                onUpdateProfile={handleUpdateProfile}
                onOpenCertModal={() => {
                  setCertModalReason(null);
                  setIsCertModalOpen(true);
                }}
                canSwitchRole={!servedFromAndroidHost}
                connectedHostUrl={userConnectedHostUrl}
                onOpenScanner={
                  !isHostDevice && !servedFromAndroidHost ? handleReopenUserScanner : undefined
                }
                onSwitchRole={!servedFromAndroidHost ? () => void handleSwitchRole() : undefined}
                isDark={isDark}
                onToggleTheme={toggleTheme}
              />
            </div>

            <div key="tab-settings-desktop" className="tab-fade-enter hidden md:flex flex-1 flex-col gap-3 p-3.5 pb-24 overflow-y-auto custom-scrollbar">
              <div className="p-4 rounded-2xl bg-[#F6F7F9] dark:bg-[#1C222B] border border-[#E6E8EC] dark:border-[#282E37] flex items-center gap-3.5">
                <PeerAvatar
                  name={profile.nickname}
                  initials={profile.nickname.slice(0, 2).toUpperCase()}
                  accentColor={profile.avatarColor}
                  avatarUrl={profile.avatarUrl}
                  size="lg"
                  online={isSocketConnected}
                />
                <div className="min-w-0">
                  <p className="text-[15px] font-semibold text-[#111827] dark:text-[#E9EDF2] truncate">
                    {profile.nickname}
                  </p>
                  <p className="text-[12.5px] text-[#65676B] dark:text-[#9CA3AF] mt-0.5 truncate">
                    {isHostDevice ? 'Host Device' : 'Connected User'} ·{' '}
                    {isSocketConnected ? 'Online' : 'Offline'}
                  </p>
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-[#F6F7F9] dark:bg-[#1C222B] border border-[#E6E8EC] dark:border-[#282E37] space-y-3">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0">
                    <Wifi className="w-4 h-4" strokeWidth={1.85} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[13px] font-semibold text-[#111827] dark:text-[#E9EDF2]">
                      Local Network
                    </p>
                    <p className="text-[12px] font-mono text-[#65676B] dark:text-[#9CA3AF] truncate">
                      {isHostDevice
                        ? localServerRunning
                          ? resolveShareUrl(networkInfo).url
                          : 'Hub stopped'
                        : userConnectedHostUrl || 'Local Hub'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3 pt-3 border-t border-[#E6E8EC] dark:border-[#282E37]">
                  <div className="w-9 h-9 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-4 h-4" strokeWidth={1.85} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[13px] font-semibold text-[#111827] dark:text-[#E9EDF2]">
                      Local Wi-Fi Room
                    </p>
                    <p className="text-[12px] text-[#65676B] dark:text-[#9CA3AF] tabular-nums">
                      {remotePeers.filter((p) => p.online).length} nearby{' '}
                      {remotePeers.filter((p) => p.online).length === 1 ? 'device' : 'devices'}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}

        <FloatingBottomNav
          activeTab={activeTab}
          unreadChatsCount={totalUnreadChats + totalUnreadGroups}
          unreadGroupsCount={0}
          onSelectTab={handleTabChange}
        />
      </aside>

      {/* RIGHT WORKSPACE: Chat Canvas or Desktop Settings */}
      <main
        className={`${
          mobileInConversation ? 'flex' : 'hidden md:flex'
        } flex-1 min-w-0 h-full overflow-hidden bg-[#F6F7F9] dark:bg-[#0E1117]`}
      >
        {activeTab === 'settings' ? (
          <div className="panel-fade-enter flex-1 flex flex-col min-h-0 h-full bg-[#F6F7F9] dark:bg-[#0E1117]">
            <header className="h-14 shrink-0 px-6 border-b border-[#E6E8EC] dark:border-[#282E37] bg-white/95 dark:bg-[#161B22]/95 backdrop-blur-md flex items-center justify-between">
              <h2 className="text-[16px] font-semibold text-[#111827] dark:text-[#E9EDF2]">
                Preferences &amp; Hub
              </h2>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="w-9 h-9 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#E9EDF2] flex items-center justify-center transition-colors"
                  aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
                  title={isDark ? 'Light Theme' : 'Dark Theme'}
                >
                  {isDark ? (
                    <Sun className="w-[19px] h-[19px]" strokeWidth={1.85} />
                  ) : (
                    <Moon className="w-[19px] h-[19px]" strokeWidth={1.85} />
                  )}
                </button>
                {isHostDevice && (
                  <button
                    type="button"
                    onClick={() => setIsQrModalOpen(true)}
                    className="w-9 h-9 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#E9EDF2] flex items-center justify-center transition-colors"
                    aria-label="Show Connect QR Code"
                    title="Connect QR"
                  >
                    <QrCode className="w-[19px] h-[19px]" strokeWidth={1.85} />
                  </button>
                )}
              </div>
            </header>
            <SettingsView
              profile={profile}
              isConnected={isSocketConnected}
              isHost={isHostDevice}
              pendingOutboxCount={pendingOutboxCount}
              networkInfo={networkInfo}
              isNativeAndroid={isNativeAndroid}
              localServerRunning={localServerRunning}
              isTogglingServer={isTogglingServer}
              localServerNotice={localServerNotice}
              localServerError={localServerError}
              isRefreshingIp={isRefreshingIp}
              onToggleLocalServer={() => void handleToggleLocalServer()}
              onRefreshIp={() => void handleRefreshIp()}
              onClearAllData={handleClearAllData}
              onUpdateProfile={handleUpdateProfile}
              onOpenCertModal={() => {
                setCertModalReason(null);
                setIsCertModalOpen(true);
              }}
              canSwitchRole={!servedFromAndroidHost}
              connectedHostUrl={userConnectedHostUrl}
              onOpenScanner={
                !isHostDevice && !servedFromAndroidHost ? handleReopenUserScanner : undefined
              }
              onSwitchRole={!servedFromAndroidHost ? () => void handleSwitchRole() : undefined}
              isDark={isDark}
              onToggleTheme={toggleTheme}
            />
          </div>
        ) : activeTab === 'chats' && activeFeature === 'clipboard' ? (
          <Suspense fallback={<div className="flex-1 bg-[#F4F6F9]" />}>
            <UniversalClipboardView
              items={resolvedClipboardItems}
              selfId={profile.deviceId}
              isHost={isHostDevice}
              onBack={() => handleOpenFeature(null)}
              onLeaveActivity={!isHostDevice ? () => handleLeaveActivity('clipboard') : undefined}
              onAddText={handleAddClipboard}
              onDeleteItem={handleDeleteClipboard}
              onClearAll={handleClearClipboard}
            />
          </Suspense>
        ) : activeTab === 'chats' && activeGroup ? (
          <MessengerGroupView
            selfId={profile.deviceId}
            isHost={isHostDevice}
            group={activeGroup}
            peers={displayPeers}
            messages={groupMessages[activeGroup.id] ?? []}
            autoPlayPtt={autoPlayPtt}
            isSocketConnected={isSocketConnected}
            localLatencyMs={localLatencyMs}
            localSignalBars={localSignalBars}
            walkieState={walkieStateByGroup[activeGroup.id] ?? null}
            walkieLiveLevel={walkieLiveLevel}
            walkieMuted={walkieMuted}
            latestIncomingPttId={latestIncomingGroupPttId}
            activeGroupCall={groupCall.activeRoomsByGroup[activeGroup.id] ?? null}
            isInThisGroupCall={groupCall.joinedGroupId === activeGroup.id}
            isJoiningGroupCall={groupCall.isJoining}
            mediaBaseUrl={nativeMediaBaseUrl}
            onBack={() => handleSelectGroup(null)}
            onStartOrJoinGroupCall={(gid, gname) => void groupCall.joinGroupCall(gid, gname)}
            onToggleAutoPlayPtt={() => setAutoPlayPtt((v) => !v)}
            onToggleWalkieMute={handleToggleWalkieMute}
            onUnlockWalkieAudio={handleUnlockWalkieAudio}
            onWalkieStart={handleWalkieStart}
            onWalkieChunk={handleWalkieChunk}
            onWalkieStop={handleWalkieStop}
            onUpdateGroupAvatar={handleUpdateGroupAvatar}
            onSendText={handleSendGroupText}
            onSendImage={handleSendGroupImage}
            onSendFile={(gid, file) => handleSendFile(gid, file, 'group')}
            onSendPtt={handleSendGroupPtt}
            onReactMessage={handleReactGroupMessage}
            onDeleteMessage={handleDeleteGroupMessage}
            onPinMessage={handlePinGroupMessage}
            onForwardMessage={setForwardPayload}
            onToggleFilePause={handleToggleFilePause}
            onLeaveGroup={handleLeaveGroup}
          />
        ) : activeTab === 'chats' && activePeer ? (
          <MessengerChatView
            selfId={profile.deviceId}
            peer={activePeer}
            messages={directMessages[makeDirectThreadId(profile.deviceId, activePeer.id)] ?? []}
            isPeerTyping={Boolean(typingPeers[activePeer.id])}
            isPeerMuted={mutedPeerIds.includes(activePeer.id)}
            isSocketConnected={isSocketConnected}
            localLatencyMs={localLatencyMs}
            localSignalBars={localSignalBars}
            latestIncomingPttId={latestIncomingDirectPttId}
            mediaBaseUrl={nativeMediaBaseUrl}
            onBack={() => handleSelectPeer(null)}
            onTypingChange={handleTypingChange}
            onSendMessage={handleSendDirectMessage}
            onSendImage={handleSendDirectImage}
            onSendFile={(pid, file) => handleSendFile(pid, file, 'dm')}
            onSendPtt={handleSendDirectPtt}
            onReactMessage={handleReactDirectMessage}
            onDeleteMessage={handleDeleteDirectMessage}
            onPinMessage={handlePinDirectMessage}
            onForwardMessage={setForwardPayload}
            onToggleFilePause={handleToggleFilePause}
            onStartCall={handleStartCall}
            onOpenCanvas={handleOpenPeerCanvas}
            originalPeerName={activePeerOriginalName}
            peerNickname={peerNicknames[activePeer.id] || ''}
            onSetPeerNickname={handleSetPeerNickname}
          />
        ) : activeTab === 'groups' && activeFeature === 'multicam' ? (
          <Suspense fallback={<div className="flex-1 bg-[#0F172A]" />}>
            <MultiCamView
              socket={activeSocket}
              isConnected={isSocketConnected}
              isHost={isHostDevice}
              selfId={profile.deviceId}
              selfName={profile.nickname}
              offsetMsRef={clockSync.offsetMsRef}
              participants={resolvedMultiCamParticipants}
              captures={resolvedMultiCamCaptures}
              torchOn={multiCamTorchOn}
              onToggleTorch={handleToggleMultiCamTorch}
              onBack={() => handleOpenFeature(null)}
              onLeaveActivity={!isHostDevice ? () => handleLeaveActivity('multicam') : undefined}
              onDeleteCapture={handleDeleteMultiCamCapture}
              onClearCaptures={handleClearMultiCamCaptures}
            />
          </Suspense>
        ) : activeTab === 'groups' && activeFeature === 'lightshow' ? (
          <Suspense fallback={<div className="flex-1 bg-[#0F172A]" />}>
            <LightShowView
              isHost={isHostDevice}
              config={lightShow.config}
              isFullscreen={lightShow.isFullscreen}
              micActive={lightShow.micActive}
              torchSupported={lightShow.torchSupported}
              currentTorchOn={lightShow.currentTorchOn}
              registerDisplayNode={lightShow.registerDisplayNode}
              onlinePeerCount={onlineDeviceCount}
              onBack={() => handleOpenFeature(null)}
              onLeaveActivity={!isHostDevice ? () => handleLeaveActivity('lightshow') : undefined}
              onUpdateConfig={lightShow.updateConfig}
              onSetFullscreen={lightShow.setIsFullscreen}
              onToggleMic={() => void lightShow.toggleMicReactive()}
            />
          </Suspense>
        ) : activeTab === 'groups' && activeFeature === 'syncmusic' ? (
          <Suspense fallback={<div className="flex-1 bg-[#0F172A]" />}>
            <SyncMusicView
              isHost={isHostDevice}
              isConnected={isSocketConnected}
              musicState={syncMusic.musicState}
              transferProgress={syncMusic.transferProgress}
              statusText={syncMusic.statusText}
              isLoadingTrack={syncMusic.isLoadingTrack}
              isLocalTrackReady={syncMusic.isLocalTrackReady}
              audioUnlocked={syncMusic.audioUnlocked}
              currentTimeSec={syncMusic.currentTimeSec}
              volume={syncMusic.volume}
              error={syncMusic.error}
              visualizerBars={syncMusic.visualizerBars}
              onlinePeerCount={onlineDeviceCount}
              onBack={() => handleOpenFeature(null)}
              onLeaveActivity={!isHostDevice ? () => handleLeaveActivity('syncmusic') : undefined}
              onSelectAudioFile={(file) => void syncMusic.loadAudioFile(file)}
              isNativeAndroid={isNativeAndroid}
              onPickNativeAudio={() => void syncMusic.pickAndLoadNativeAudio()}
              onLoadBuiltInBeat={() => void syncMusic.loadBuiltInBeat()}
              onTogglePlayPause={() => void syncMusic.togglePlayPause()}
              onSeek={syncMusic.seekTo}
              onChangeVolume={syncMusic.setVolume}
              onClearTrack={syncMusic.clearTrack}
              onUnlockAudio={() => void syncMusic.unlockAudio()}
            />
          </Suspense>
        ) : activeTab === 'groups' && activeFeature === 'watchparty' ? (
          <Suspense fallback={<div className="flex-1 bg-[#0F172A]" />}>
            <WatchPartyView
              isHost={isHostDevice}
              isConnected={isSocketConnected}
              isNativeAndroid={isNativeAndroid}
              selfId={profile.deviceId}
              selfName={profile.nickname}
              selfAvatarColor={profile.avatarColor}
              selfAvatarUrl={profile.avatarUrl}
              peers={displayPeers}
              onlinePeerCount={onlineDeviceCount}
              watchState={watchParty.watchState}
              videoSrc={watchParty.videoSrc}
              isUploading={watchParty.isUploading}
              uploadProgress={watchParty.uploadProgress}
              currentTimeSec={watchParty.currentTimeSec}
              durationSec={watchParty.durationSec}
              isBuffering={watchParty.isBuffering}
              volume={watchParty.volume}
              isMuted={watchParty.isMuted}
              needsAudioUnlock={watchParty.needsAudioUnlock}
              error={watchParty.error}
              inviteNotice={watchParty.inviteNotice}
              reactions={resolvedWatchPartyReactions}
              registerVideoElement={watchParty.registerVideoElement}
              onVideoLoadedMetadata={watchParty.handleVideoLoadedMetadata}
              onVideoCanPlay={watchParty.handleVideoCanPlay}
              onVideoWaiting={watchParty.handleVideoWaiting}
              onVideoPlaying={watchParty.handleVideoPlaying}
              onVideoTimeUpdate={watchParty.handleVideoTimeUpdate}
              onVideoEnded={watchParty.handleVideoEnded}
              onVideoError={watchParty.handleVideoError}
              onSelectVideoFile={(file) => void watchParty.loadVideoFile(file)}
              onPickNativeVideo={() => void watchParty.pickAndLoadNativeVideo()}
              onTogglePlayPause={watchParty.togglePlayPause}
              onSeek={watchParty.seekTo}
              onSkipBy={watchParty.skipBy}
              onChangeRate={watchParty.setPlaybackRate}
              onClearVideo={watchParty.clearVideo}
              onSendReaction={watchParty.sendReaction}
              onInvitePeers={watchParty.invitePeers}
              onOpenQr={() => setIsQrModalOpen(true)}
              onChangeVolume={watchParty.setVolume}
              onToggleMute={watchParty.toggleMute}
              onUnmuteAndUnlock={watchParty.unmuteAndUnlock}
              onResyncNow={watchParty.resyncNow}
              onBack={() => handleOpenFeature(null)}
              onLeaveActivity={!isHostDevice ? () => handleLeaveActivity('watchparty') : undefined}
            />
          </Suspense>
        ) : activeTab === 'groups' && isHostDevice && isCctvRoomOpen ? (
          <Suspense fallback={<div className="flex-1 bg-[#0F172A]" />}>
            <CCTVRoomView
              feeds={resolvedCctvFeeds}
              focusedPeerId={cctv.focusedPeerId}
              isAudioUnmuted={cctv.isAudioUnmuted}
              hostError={cctv.hostError}
              onBack={() => setIsCctvRoomOpen(false)}
              onOpenSelector={() => setIsCctvSelectorOpen(true)}
              onFocusCamera={cctv.focusCamera}
              onBackToGrid={cctv.backToGrid}
              onToggleAudio={cctv.toggleFocusAudio}
              onRetryCamera={cctv.retryCamera}
              onStopCamera={cctv.stopCamera}
              onToggleTorch={cctv.toggleTorch}
              onSwitchCamera={cctv.switchCamera}
              onEndAll={handleEndAllCctv}
              onClearError={cctv.clearHostError}
            />
          </Suspense>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-[#F6F7F9] dark:bg-[#0E1117]">
            <div className="mb-4">
              {activeTab === 'groups' ? (
                <div className="w-16 h-16 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center">
                  <LayoutGrid className="w-7 h-7" strokeWidth={1.85} />
                </div>
              ) : (
                <AppLogo size={58} />
              )}
            </div>
            <h2 className="font-brand text-[20px] font-bold text-[#111827] dark:text-[#E9EDF2] tracking-[-0.02em]">
              {activeTab === 'groups' ? 'Multi-Device Features' : 'letter'}
            </h2>
            <p className="mt-1.5 text-[13.5px] text-[#65676B] dark:text-[#9CA3AF] max-w-[280px] leading-relaxed">
              {activeTab === 'groups'
                ? 'Choose a live activity from the sidebar to sync cameras, lights, music, or cinema.'
                : 'Select a conversation to start messaging, calling, or sharing files over local Wi-Fi.'}
            </p>
          </div>
        )}
      </main>

      {/* Full-Screen 1-to-1 Collaborative Canvas */}
      {canvasPeer && activeCanvasRoom && (
        <Suspense fallback={null}>
          <PeerCanvasOverlay
            room={activeCanvasRoom}
            peerName={resolvePeerDisplayName(canvasPeer.id, canvasPeer.name)}
            strokes={canvasStrokesByRoom[activeCanvasRoom] ?? []}
            onEmitStroke={handleEmitCanvasStroke}
            onClearBoard={handleClearCanvas}
            onShareInChat={handleShareCanvasInChat}
            onClose={handleClosePeerCanvas}
          />
        </Suspense>
      )}

      {/* Host-Only Compact QR Quick-Button Modal */}
      {isHostDevice && (
        <QuickQRModal
          isOpen={isQrModalOpen}
          networkInfo={networkInfo}
          localServerRunning={localServerRunning}
          isTogglingServer={isTogglingServer}
          isRefreshingIp={isRefreshingIp}
          onStartServer={() => void handleToggleLocalServer()}
          onRefreshIp={() => void handleRefreshIp()}
          onClose={() => setIsQrModalOpen(false)}
        />
      )}

      {/* Host-Only Create Group Modal */}
      {isHostDevice && (
        <CreateGroupModal
          isOpen={isCreateGroupOpen}
          selfId={profile.deviceId}
          peers={displayPeers}
          onCreate={handleCreateGroup}
          onClose={() => setIsCreateGroupOpen(false)}
        />
      )}

      {/* Host-Only Compact CCTV Device Selector Sheet */}
      {isHostDevice && (
        <CCTVDeviceSelectorModal
          isOpen={isCctvSelectorOpen}
          connectedPeers={remotePeers}
          activePeerIds={cctv.feeds
            .filter((f) => f.status !== 'exited' && f.status !== 'error')
            .map((f) => f.peerId)}
          onConfirm={handleConfirmCctvSelection}
          onOpenQr={() => setIsQrModalOpen(true)}
          onClose={() => setIsCctvSelectorOpen(false)}
        />
      )}

      {/* Forward Message Picker Modal */}
      <ForwardMessageModal
        payload={forwardPayload}
        peers={remotePeers}
        groups={groups}
        defaultGroupId={DEFAULT_GROUP.id}
        onForwardToPeer={handleForwardToPeer}
        onForwardToGroup={handleForwardToGroup}
        onClose={() => setForwardPayload(null)}
      />

      {/* Group Activity Join Permission Dialog (Sync Music, Light Show, Multi-Cam, Watch Party, Clipboard) */}
      <ActivityPermissionModal
        isOpen={Boolean(pendingActivityJoin)}
        activity={pendingActivityJoin}
        hostName={pendingActivityJoin === 'watchparty' ? watchPartyInviteHost ?? undefined : undefined}
        onConfirm={handleConfirmJoinActivity}
        onDecline={() => setPendingActivityJoin(null)}
      />

      {/* Explicit User Permission Prompt for Host CCTV Camera Request */}
      <ActivityPermissionModal
        isOpen={Boolean(cctv.pendingCctvRequest)}
        activity={cctv.pendingCctvRequest ? 'cctv' : null}
        hostName={cctv.pendingCctvRequest?.hostName}
        onConfirm={cctv.acceptCctvRequest}
        onDecline={cctv.declineCctvRequest}
      />

      {/* Client-Side Pure AMOLED Black Stealth CCTV Overlay */}
      <CCTVStealthOverlay
        isActive={cctv.isClientStreaming}
        hostName={cctv.clientHostName}
        quality={cctv.clientQuality}
        cameraFacing={cctv.clientCameraFacing}
        error={cctv.clientError}
        onExit={cctv.exitClientMode}
        onRetry={cctv.retryClientCamera}
        onSwitchCamera={() => void cctv.switchClientCamera()}
      />

      {/* Minimal Full-Screen Audio & Video Call Overlay */}
      <CallOverlay
        call={resolvedActiveCall}
        incomingCall={resolvedIncomingCall}
        isConnected={isSocketConnected}
        livePeerSignal={
          webrtc.callSignalBars ??
          (isSocketConnected
            ? latencyToBars(
                Math.max(localLatencyMs ?? 0, activeCallPeer?.latencyMs ?? 0) ||
                  localLatencyMs ||
                  activeCallPeer?.latencyMs,
                true
              )
            : 0)
        }
        liveLatencyMs={
          webrtc.callLatencyMs ??
          (Math.max(localLatencyMs ?? 0, activeCallPeer?.latencyMs ?? 0) ||
            localLatencyMs ||
            activeCallPeer?.latencyMs ||
            null)
        }
        livePeerAvatarUrl={activeCallPeer?.avatarUrl}
        localStream={webrtc.localStream}
        remoteStream={webrtc.remoteStream}
        screenStream={webrtc.screenStream}
        localScreenFrame={webrtc.localScreenFrame}
        remoteScreenFrame={webrtc.remoteScreenFrame}
        callError={webrtc.callError}
        onAcceptIncoming={(mode) => void webrtc.acceptIncomingCall(mode)}
        onDeclineIncoming={webrtc.declineIncomingCall}
        onToggleMute={webrtc.toggleMute}
        onToggleCamera={() => void webrtc.toggleCamera()}
        onFlipCamera={() => void webrtc.flipCamera()}
        onToggleScreenShare={() => void webrtc.toggleScreenShare()}
        onToggleSpeaker={webrtc.toggleSpeaker}
        onEndCall={webrtc.endCall}
        onClearError={() => webrtc.setCallError(null)}
      />

      {/* Incoming Group Video Call Join Notification Banner */}
      {resolvedGroupCallInvite && !resolvedGroupCallRoom && !webrtc.activeCall && (
        <GroupCallBanner
          invite={resolvedGroupCallInvite}
          isJoining={groupCall.isJoining}
          onJoin={() =>
            void groupCall.joinGroupCall(
              resolvedGroupCallInvite.groupId,
              resolvedGroupCallInvite.groupName
            )
          }
          onDismiss={groupCall.dismissIncomingInvite}
        />
      )}

      {/* Minimal Full-Screen Multi-User Group Video Call Overlay */}
      {resolvedGroupCallRoom && !groupCall.isMinimized && (
        <GroupCallOverlay
          room={resolvedGroupCallRoom}
          selfId={profile.deviceId}
          isMuted={groupCall.isMuted}
          isCameraOn={groupCall.isCameraOn}
          cameraFacing={groupCall.cameraFacing}
          isScreenSharing={groupCall.isScreenSharing}
          localStream={groupCall.localStream}
          localScreenStream={groupCall.localScreenStream}
          localScreenFrame={groupCall.localScreenFrame}
          remoteStreams={groupCall.remoteStreams}
          remoteStreamVersions={groupCall.remoteStreamVersions}
          remoteScreenFrames={groupCall.remoteScreenFrames}
          peerConnStates={groupCall.peerConnStates}
          activeSpeakerId={groupCall.activeSpeakerId}
          callError={groupCall.callError}
          onClearError={groupCall.clearCallError}
          onMinimize={() => groupCall.setIsMinimized(true)}
          onToggleMute={groupCall.toggleMute}
          onToggleCamera={() => void groupCall.toggleCamera()}
          onSwitchCamera={() => void groupCall.switchCamera()}
          onToggleScreenShare={() => void groupCall.toggleScreenShare()}
          onLeave={groupCall.leaveGroupCall}
        />
      )}

      {/* Compact Minimized Group Call Bar (while browsing chat mid-call) */}
      {resolvedGroupCallRoom && groupCall.isMinimized && (
        <GroupCallMinimizedBar
          room={resolvedGroupCallRoom}
          isMuted={groupCall.isMuted}
          onExpand={() => groupCall.setIsMinimized(false)}
          onToggleMute={groupCall.toggleMute}
          onLeave={groupCall.leaveGroupCall}
        />
      )}

      {/* Pre-Join Group Call Notice Toast */}
      {groupCall.callError && !groupCall.activeRoom && (
        <div
          role="alert"
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-32px)] max-w-xs rounded-full bg-[#141416]/95 backdrop-blur-xl text-white border border-white/10 shadow-2xl px-4 py-2.5 flex items-center justify-between gap-3"
        >
          <span className="text-xs font-medium truncate">{groupCall.callError}</span>
          <button
            type="button"
            onClick={groupCall.clearCallError}
            className="text-xs font-semibold text-white/75 hover:text-white shrink-0"
          >
            OK
          </button>
        </div>
      )}

      {/* Local HTTPS Setup Modal */}
      <CertSetupModal
        isOpen={isCertModalOpen}
        networkInfo={networkInfo}
        reason={certModalReason}
        onClose={() => setIsCertModalOpen(false)}
      />

      {/* Compact Conversation Action Menu (Chats: Nickname + Mute + Delete) */}
      {contextPeer && (() => {
        const resolvedContextPeer = displayPeers.find((p) => p.id === contextPeer.id) ?? contextPeer;
        const isContextMuted = mutedPeerIds.includes(resolvedContextPeer.id);
        return (
          <div
            className="fixed inset-0 z-50 bg-[#0B111A]/45 backdrop-blur-[3px] flex items-center justify-center p-4"
            onClick={() => setContextPeer(null)}
            onContextMenu={(e) => e.preventDefault()}
          >
            <div
              className="w-[240px] rounded-2xl bg-white dark:bg-[#111926] border border-[#E5E9F0] dark:border-[#1F2D40] p-1.5 shadow-[0_24px_60px_rgba(15,23,42,0.22)]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-2.5 px-2.5 py-2 border-b border-[#F0F3F7] dark:border-[#1F2D40] mb-1">
                <PeerAvatar
                  name={resolvedContextPeer.name}
                  initials={resolvedContextPeer.initials}
                  accentColor={resolvedContextPeer.accentColor}
                  avatarUrl={resolvedContextPeer.avatarUrl}
                  size="xs"
                  online={resolvedContextPeer.online}
                />
                <span className="text-[13.5px] font-semibold text-[#0F172A] dark:text-[#F1F5F9] truncate">
                  {resolvedContextPeer.name}
                </span>
              </div>

              <button
                type="button"
                onClick={() => {
                  setNicknameModalPeerId(resolvedContextPeer.id);
                  setContextPeer(null);
                }}
                className="w-full h-10 px-2.5 rounded-xl hover:bg-[#F6F7F9] dark:hover:bg-[#21262D] text-[#111827] dark:text-[#E9EDF2] text-[13.5px] font-medium flex items-center gap-2.5 transition-colors"
              >
                <Pencil className="w-4 h-4 text-[#007AFF] dark:text-[#4DA3FF] shrink-0" strokeWidth={1.85} />
                <span>Set Nickname</span>
              </button>

              <button
                type="button"
                onClick={() => handleToggleMutePeer(resolvedContextPeer.id)}
                className="w-full h-10 px-2.5 rounded-xl hover:bg-[#F6F7F9] dark:hover:bg-[#21262D] text-[#111827] dark:text-[#E9EDF2] text-[13.5px] font-medium flex items-center gap-2.5 transition-colors"
              >
                {isContextMuted ? (
                  <>
                    <Bell className="w-4 h-4 text-[#007AFF] dark:text-[#4DA3FF] shrink-0" strokeWidth={1.85} />
                    <span>Unmute</span>
                  </>
                ) : (
                  <>
                    <BellOff className="w-4 h-4 text-[#65676B] dark:text-[#9CA3AF] shrink-0" strokeWidth={1.85} />
                    <span>Mute</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => handleDeleteChat(resolvedContextPeer)}
                className="w-full h-10 px-2.5 rounded-xl hover:bg-red-50 dark:hover:bg-red-950/35 text-[#EF4444] text-[13.5px] font-medium flex items-center gap-2.5 transition-colors"
              >
                <Trash2 className="w-4 h-4 shrink-0" strokeWidth={1.85} />
                <span>Delete</span>
              </button>
            </div>
          </div>
        );
      })()}

      {/* High-Visibility Peer Nickname Popup (from Chats list context menu) */}
      <NicknameModal
        isOpen={Boolean(nicknameModalPeer)}
        title="Set Nickname"
        currentValue={
          nicknameModalPeer
            ? peerNicknames[nicknameModalPeer.id] || nicknameModalPeer.name
            : ''
        }
        originalName={nicknameModalOriginalName}
        placeholder={nicknameModalOriginalName || 'Enter nickname'}
        allowReset
        hasCustomValue={Boolean(
          nicknameModalPeer && peerNicknames[nicknameModalPeer.id]?.trim()
        )}
        avatarName={nicknameModalPeer?.name}
        avatarInitials={nicknameModalPeer?.initials}
        avatarColor={nicknameModalPeer?.accentColor}
        avatarUrl={nicknameModalPeer?.avatarUrl}
        avatarOnline={nicknameModalPeer?.online}
        onSave={(val) => {
          if (nicknameModalPeer) {
            handleSetPeerNickname(nicknameModalPeer.id, val);
          }
        }}
        onClose={() => setNicknameModalPeerId(null)}
      />

      {/* Compact Group Action Menu (Groups: Leave Group) */}
      {contextGroup && (
        <div
          className="fixed inset-0 z-50 bg-[#0B111A]/45 backdrop-blur-[3px] flex items-center justify-center p-4"
          onClick={() => setContextGroup(null)}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div
            className="w-[240px] rounded-2xl bg-white dark:bg-[#111926] border border-[#E5E9F0] dark:border-[#1F2D40] p-1.5 shadow-[0_24px_60px_rgba(15,23,42,0.22)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 px-2.5 py-2 border-b border-[#F0F3F7] dark:border-[#1F2D40] mb-1">
              {contextGroup.id === DEFAULT_GROUP.id && !contextGroup.avatarUrl ? (
                <OpenLoungeIcon size="xs" />
              ) : (
                <div
                  className="w-7 h-7 rounded-full shrink-0 flex items-center justify-center text-white overflow-hidden ring-1 ring-black/[0.06]"
                  style={{ backgroundColor: contextGroup.accentColor }}
                >
                  {contextGroup.avatarUrl ? (
                    <img
                      src={contextGroup.avatarUrl}
                      alt={contextGroup.name}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Users className="w-3.5 h-3.5" strokeWidth={1.85} />
                  )}
                </div>
              )}
              <span className="text-[13.5px] font-semibold text-[#0F172A] dark:text-[#F1F5F9] truncate">
                {contextGroup.name}
              </span>
            </div>

            <button
              type="button"
              onClick={() => handleLeaveGroup(contextGroup.id)}
              className="w-full h-10 px-2.5 rounded-xl hover:bg-red-50 dark:hover:bg-red-950/35 text-[#DC2626] dark:text-[#F87171] text-[13.5px] font-medium flex items-center gap-2.5 transition-colors"
            >
              <LogOut className="w-4 h-4 shrink-0" strokeWidth={1.9} />
              <span>Leave Group</span>
            </button>
          </div>
        </div>
      )}

      {/* Minimal Android Double-Back Exit Confirmation Toast */}
      {exitToastVisible && (
        <div
          role="status"
          className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[100] px-4 py-2 rounded-full bg-[#0F172A]/95 dark:bg-[#1A2536]/95 text-white text-xs font-medium shadow-xl border border-white/10 pointer-events-none"
        >
          Press back again to exit
        </div>
      )}
    </div>
  );
}
