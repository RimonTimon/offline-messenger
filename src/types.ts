export type AppTab = 'chats' | 'groups' | 'settings';

export type AppRole = 'host' | 'user';

export interface ScannedHostTarget {
  rawUrl: string;
  protocol: 'https' | 'http';
  hostIp: string;
  port: number;
  displayUrl: string;
}

export interface NetworkRoleHint {
  hotspotActive: boolean;
  wifiConnected: boolean;
  mobileDataActive: boolean;
  suggestedRole: 'host' | 'user' | 'unknown';
  localIp?: string;
  interfaceName?: string;
}

export type DeviceType = 'mobile' | 'laptop';

export interface UserProfile {
  deviceId: string;
  nickname: string;
  avatarColor: string;
  avatarUrl?: string;
  readReceiptsEnabled: boolean;
  deviceType: DeviceType;
  deviceModel: string;
}

export interface Peer {
  id: string;
  socketId?: string;
  name: string;
  shortName: string;
  initials: string;
  accentColor: string;
  avatarUrl?: string;
  deviceType: DeviceType;
  deviceModel: string;
  ipAddress: string;
  signalStrength: 1 | 2 | 3 | 4;
  latencyMs?: number;
  online: boolean;
  lastSeen: string;
}

export type FileCategory = 'archive' | 'video' | 'map' | 'document' | 'firmware' | 'image';

export interface FileTransfer {
  id: string;
  name: string;
  mimeType?: string;
  sizeBytes?: number;
  sizeMB: number;
  totalChunks?: number;
  chunkSize?: number;
  receivedChunks?: number;
  transferredMB: number;
  speedMBps: number;
  status: 'transferring' | 'paused' | 'completed';
  category: FileCategory;
  senderDeviceId?: string;
  targetThreadId?: string;
  targetGroupId?: string;
  relayMode?: 'http' | 'chunked';
  downloadUrl?: string;
}

export interface VoiceNote {
  durationSec: number;
  mimeType?: string;
  waveform: number[];
  audioBase64?: string;
  audioUrl?: string;
}

export interface MessageReplyPreview {
  id: string;
  senderId?: string;
  senderName: string;
  text: string;
}

export interface DirectMessage {
  id: string;
  threadId: string; // canonical 'dm:<idA>:<idB>'
  senderId: string;
  senderName: string;
  text?: string;
  imageDataUrl?: string;
  imageName?: string;
  voiceNote?: VoiceNote;
  timestamp: string;
  createdAt?: number;
  status: 'pending' | 'sent' | 'delivered' | 'read';
  fileTransfer?: FileTransfer;
  reactions?: Record<string, string>;
  replyTo?: MessageReplyPreview;
  forwarded?: boolean;
  pinned?: boolean;
}

export interface GroupRoom {
  id: string;
  name: string;
  description: string;
  accentColor: string;
  avatarUrl?: string;
  createdBy: string;
  createdAt: number;
  pinned?: boolean;
  memberIds?: string[];
}

export interface GroupMessage {
  id: string;
  groupId: string;
  senderId: string;
  senderName: string;
  senderColor: string;
  text?: string;
  imageDataUrl?: string;
  imageName?: string;
  voiceNote?: VoiceNote;
  timestamp: string;
  createdAt?: number;
  status?: 'pending' | 'sent';
  fileTransfer?: FileTransfer;
  reactions?: Record<string, string>;
  replyTo?: MessageReplyPreview;
  forwarded?: boolean;
  pinned?: boolean;
}

export type OutboxItemKind =
  | 'direct_text'
  | 'direct_image'
  | 'direct_ptt'
  | 'group_text'
  | 'group_image'
  | 'group_ptt';

export interface OfflineOutboxItem {
  id: string;
  kind: OutboxItemKind;
  createdAt: number;
  attempts: number;
  lastAttemptAt?: number;
  payload: Record<string, unknown>;
}

export interface WalkieTalkieChannelState {
  groupId: string;
  activeSpeakerId: string | null;
  activeSpeakerName?: string;
  activeSpeakerColor?: string;
  startedAt?: number;
}

export type CCTVQualityMode = 'grid' | 'focus' | 'paused';

export type CCTVCameraFacing = 'environment' | 'user';

export type CCTVCameraStatus =
  | 'requesting'
  | 'connecting'
  | 'live'
  | 'paused'
  | 'exited'
  | 'error';

export interface CCTVCameraFeed {
  peerId: string;
  peerName: string;
  peerIp: string;
  peerInitials: string;
  peerColor: string;
  status: CCTVCameraStatus;
  quality: CCTVQualityMode;
  stream: MediaStream | null;
  cameraFacing?: CCTVCameraFacing;
  torchOn?: boolean;
  torchSupported?: boolean;
  latencyMs?: number;
  signalBars?: 0 | 1 | 2 | 3 | 4;
  errorMessage?: string;
}

export interface CanvasStroke {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  color: string;
  width: number;
  room: string;
  isEraser?: boolean;
}

export interface CanvasSnapshot {
  id: string;
  room: string;
  title: string;
  dataUrl: string;
  createdAt: number;
}

export interface ActiveCall {
  peerId: string;
  peerName: string;
  peerInitials: string;
  peerColor: string;
  peerAvatarUrl?: string;
  peerSignalStrength: 1 | 2 | 3 | 4;
  peerIp: string;
  mode: 'audio' | 'video';
  status: 'ringing-out' | 'connecting' | 'connected';
  startedAt: number;
  isMuted: boolean;
  isCameraOn: boolean;
  cameraFacing: 'front' | 'rear';
  isScreenSharing: boolean;
  remoteIsScreenSharing?: boolean;
  remoteScreenTransport?: 'frames' | 'webrtc';
  isSpeakerOn: boolean;
  iceState?: string;
}

export interface IncomingCallInvite {
  fromPeerId: string;
  fromPeerName: string;
  fromPeerInitials: string;
  fromPeerAvatarUrl?: string;
  fromPeerIp: string;
  mode: 'audio' | 'video';
}

export interface GroupCallParticipant {
  peerId: string;
  name: string;
  initials: string;
  accentColor: string;
  avatarUrl?: string;
  muted: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  handRaised: boolean;
  joinedAt: number;
}

export interface GroupCallRoomSnapshot {
  callId: string;
  groupId: string;
  groupName: string;
  startedBy: string;
  startedByName: string;
  startedAt: number;
  participants: GroupCallParticipant[];
}

export interface NetworkInfo {
  ip: string;
  hostIp: string;
  allIps: string[];
  interfaceName: string;
  port: number;
  wsPort?: number;
  url: string;
  httpsUrl: string;
  httpUrl: string;
  wsUrl?: string;
  transport?: 'native-ws' | 'socketio';
  tlsEnabled: boolean;
  certFingerprint: string;
  httpFileRelay?: boolean;
  maxFileBytes?: number;
}

export type ConnectionState = 'connected' | 'reconnecting' | 'disconnected';

export type FeaturePanel = 'clipboard' | 'multicam' | 'lightshow' | 'syncmusic' | 'watchparty';

export interface WatchPartyVideoMeta {
  videoId: string;
  title: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  streamPath: string;
}

export interface WatchPartyPlaybackState {
  video: WatchPartyVideoMeta | null;
  playing: boolean;
  startAtServerMs: number;
  offsetSec: number;
  playbackRate: number;
  updatedAtServerMs: number;
  hostDeviceId: string | null;
  readyPeerIds: string[];
}

export interface WatchPartyReaction {
  id: string;
  emoji: string;
  senderId: string;
  senderName: string;
  createdAt: number;
}

export interface ClipboardItem {
  id: string;
  text: string;
  senderId: string;
  senderName: string;
  timestamp: string;
  createdAt: number;
}

export type MultiCamMode = 'photo' | 'video';

export interface MultiCamParticipant {
  peerId: string;
  peerName: string;
  facing: 'environment' | 'user';
  ready: boolean;
  recording: boolean;
}

export interface MultiCamCaptureItem {
  id: string;
  captureId: string;
  kind: 'photo' | 'video';
  peerId: string;
  peerName: string;
  mimeType: string;
  dataUrl: string;
  durationSec?: number;
  createdAt: number;
}

export type LightShowMode =
  | 'red'
  | 'blue'
  | 'green'
  | 'rgb'
  | 'rainbow'
  | 'flash'
  | 'music'
  | 'custom';

export type LightShowCustomPattern = 'smooth' | 'pulse' | 'strobe' | 'wave';

export interface LightShowConfig {
  active: boolean;
  mode: LightShowMode;
  speed: number; // 1..10
  torchEnabled: boolean;
  waveSync: boolean;
  customColors: string[];
  customPattern: LightShowCustomPattern;
  startedAtServerMs: number;
  hostDeviceId?: string | null;
}

export interface SyncMusicTrackMeta {
  trackId: string;
  title: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  totalChunks: number;
  isBuiltInBeat?: boolean;
  bpm?: number;
}

export interface SyncMusicPlaybackState {
  track: SyncMusicTrackMeta | null;
  playing: boolean;
  startAtServerMs: number;
  offsetSec: number;
  updatedAtServerMs: number;
  hostDeviceId: string | null;
  readyPeerIds: string[];
  masterVolume?: number;
}

