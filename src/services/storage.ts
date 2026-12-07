import Dexie, { type Table } from 'dexie';
import type {
  CanvasSnapshot,
  DeviceType,
  DirectMessage,
  GroupMessage,
  GroupRoom,
  OfflineOutboxItem,
  Peer,
  UserProfile,
} from '../types';
import {
  isNativeAndroidApp,
  loadNativePersistentProfile,
  saveNativePersistentProfile,
} from './localServerBridge';

export interface PersistedUserProfileRecord {
  id: 'self';
  deviceId: string;
  nickname: string;
  avatarColor: string;
  avatarUrl?: string;
  readReceiptsEnabled: boolean;
  hasCustomProfile: boolean;
  updatedAt: number;
}

export interface PersistedFileBlobRecord {
  transferId: string;
  blob: Blob;
  name: string;
  mimeType: string;
  createdAt: number;
}

// ---------------------------------------------------------------------------
// 1. IndexedDB Persistence via Dexie.js
//    Stores 1-to-1 chats, groups, group messages/images, known peers, canvas
//    snapshots & persistent Offline Outbox Queue (1-day / 24h auto-retention)
// ---------------------------------------------------------------------------
class OfflineConnectDatabase extends Dexie {
  directMessages!: Table<DirectMessage, string>;
  groups!: Table<GroupRoom, string>;
  groupMessages!: Table<GroupMessage, string>;
  canvasSnapshots!: Table<CanvasSnapshot, string>;
  knownPeers!: Table<Peer, string>;
  outbox!: Table<OfflineOutboxItem, string>;
  userProfile!: Table<PersistedUserProfileRecord, string>;
  fileBlobs!: Table<PersistedFileBlobRecord, string>;

  constructor() {
    super('OfflineConnectHubDB');
    this.version(1).stores({
      directMessages: 'id, threadId, createdAt',
      groups: 'id, createdAt',
      groupMessages: 'id, groupId, createdAt',
      canvasSnapshots: 'id, room, createdAt',
      knownPeers: 'id, name',
    });
    this.version(2).stores({
      directMessages: 'id, threadId, createdAt',
      groups: 'id, createdAt',
      groupMessages: 'id, groupId, createdAt',
      canvasSnapshots: 'id, room, createdAt',
      knownPeers: 'id, name',
      outbox: 'id, kind, createdAt',
    });
    this.version(3).stores({
      directMessages: 'id, threadId, createdAt',
      groups: 'id, createdAt',
      groupMessages: 'id, groupId, createdAt',
      canvasSnapshots: 'id, room, createdAt',
      knownPeers: 'id, name',
      outbox: 'id, kind, createdAt',
      userProfile: 'id',
    });
    this.version(4).stores({
      directMessages: 'id, threadId, createdAt',
      groups: 'id, createdAt',
      groupMessages: 'id, groupId, createdAt',
      canvasSnapshots: 'id, room, createdAt',
      knownPeers: 'id, name',
      outbox: 'id, kind, createdAt',
      userProfile: 'id',
      fileBlobs: 'transferId, createdAt',
    });
  }
}

export const db = new OfflineConnectDatabase();

export const MESSAGE_TTL_MS = 24 * 60 * 60 * 1000; // Strict 1-day (24h) host & client retention

export const storageService = {
  async purgeExpiredMessages(ttlMs = MESSAGE_TTL_MS, now = Date.now()): Promise<void> {
    const cutoff = now - ttlMs;
    try {
      await Promise.all([
        db.directMessages.where('createdAt').belowOrEqual(cutoff).delete(),
        db.groupMessages.where('createdAt').belowOrEqual(cutoff).delete(),
        db.canvasSnapshots.where('createdAt').belowOrEqual(cutoff).delete(),
        db.outbox.where('createdAt').belowOrEqual(cutoff).delete(),
        db.fileBlobs.where('createdAt').belowOrEqual(cutoff).delete(),
      ]);

      // Purge non-pinned custom groups older than 24h that have no fresh messages
      const allGroups = await db.groups.toArray();
      const remainingGroupMsgs = await db.groupMessages.toArray();
      const activeGroupIds = new Set(remainingGroupMsgs.map((m) => m.groupId));
      const expiredGroupIds = allGroups
        .filter(
          (g) =>
            !g.pinned &&
            g.id !== 'group-broadcast' &&
            typeof g.createdAt === 'number' &&
            g.createdAt > 0 &&
            g.createdAt <= cutoff &&
            !activeGroupIds.has(g.id)
        )
        .map((g) => g.id);

      if (expiredGroupIds.length > 0) {
        await db.groups.bulkDelete(expiredGroupIds);
      }
    } catch {
      // Ignore storage cleanup errors
    }
  },

  async loadDirectMessages(ttlMs = MESSAGE_TTL_MS): Promise<Record<string, DirectMessage[]>> {
    try {
      const now = Date.now();
      const cutoff = now - ttlMs;
      await storageService.purgeExpiredMessages(ttlMs, now);
      const rows = await db.directMessages.orderBy('createdAt').toArray();
      const map: Record<string, DirectMessage[]> = {};
      for (const row of rows) {
        if (typeof row.createdAt === 'number' && row.createdAt <= cutoff) continue;
        if (!map[row.threadId]) map[row.threadId] = [];
        map[row.threadId].push(row);
      }
      return map;
    } catch {
      return {};
    }
  },

  async saveDirectMessage(msg: DirectMessage): Promise<void> {
    try {
      const record: DirectMessage = {
        ...msg,
        createdAt: msg.createdAt ?? Date.now(),
        fileTransfer: msg.fileTransfer
          ? { ...msg.fileTransfer, downloadUrl: undefined }
          : undefined,
        voiceNote: msg.voiceNote
          ? { ...msg.voiceNote, audioUrl: undefined }
          : undefined,
      };
      await db.directMessages.put(record);
    } catch {
      // Ignore quota errors gracefully
    }
  },

  async saveDirectMessagesBulk(messages: DirectMessage[]): Promise<void> {
    if (messages.length === 0) return;
    try {
      const now = Date.now();
      const records = messages.map((m, idx) => ({
        ...m,
        createdAt: m.createdAt ?? now + idx,
        fileTransfer: m.fileTransfer
          ? { ...m.fileTransfer, downloadUrl: undefined }
          : undefined,
        voiceNote: m.voiceNote
          ? { ...m.voiceNote, audioUrl: undefined }
          : undefined,
      }));
      await db.directMessages.bulkPut(records);
    } catch {
      // Ignore quota errors
    }
  },

  async updateDirectMessageStatuses(
    messageIds: string[],
    status: 'delivered' | 'read'
  ): Promise<void> {
    if (messageIds.length === 0) return;
    try {
      await db.directMessages.where('id').anyOf(messageIds).modify({ status });
    } catch {
      // Ignore storage errors
    }
  },

  async updateDirectMessageReactions(
    messageId: string,
    reactions: Record<string, string>
  ): Promise<void> {
    try {
      await db.directMessages.update(messageId, { reactions });
    } catch {
      // Ignore storage errors
    }
  },

  async updateGroupMessageReactions(
    messageId: string,
    reactions: Record<string, string>
  ): Promise<void> {
    try {
      await db.groupMessages.update(messageId, { reactions });
    } catch {
      // Ignore storage errors
    }
  },

  async updateDirectMessagePin(
    threadId: string,
    messageId: string,
    pinned: boolean
  ): Promise<void> {
    try {
      const list = await db.directMessages.where('threadId').equals(threadId).toArray();
      await Promise.all(
        list.map((m) => {
          const nextPinned = m.id === messageId ? pinned : false;
          if (Boolean(m.pinned) === nextPinned) return Promise.resolve();
          return db.directMessages.update(m.id, { pinned: nextPinned });
        })
      );
    } catch {
      // Ignore storage errors
    }
  },

  async updateGroupMessagePin(
    groupId: string,
    messageId: string,
    pinned: boolean
  ): Promise<void> {
    try {
      const list = await db.groupMessages.where('groupId').equals(groupId).toArray();
      await Promise.all(
        list.map((m) => {
          const nextPinned = m.id === messageId ? pinned : false;
          if (Boolean(m.pinned) === nextPinned) return Promise.resolve();
          return db.groupMessages.update(m.id, { pinned: nextPinned });
        })
      );
    } catch {
      // Ignore storage errors
    }
  },

  async deleteDirectMessage(messageId: string): Promise<void> {
    try {
      await db.directMessages.delete(messageId);
    } catch {
      // Ignore storage errors
    }
  },

  async deleteDirectThread(threadId: string): Promise<void> {
    try {
      await db.directMessages.where('threadId').equals(threadId).delete();
    } catch {
      // Ignore storage errors
    }
  },

  async deleteGroupMessage(messageId: string): Promise<void> {
    try {
      await db.groupMessages.delete(messageId);
    } catch {
      // Ignore storage errors
    }
  },

  async deleteGroup(groupId: string): Promise<void> {
    try {
      await Promise.all([
        db.groups.delete(groupId),
        db.groupMessages.where('groupId').equals(groupId).delete(),
      ]);
    } catch {
      // Ignore storage errors
    }
  },

  async deleteKnownPeer(peerId: string): Promise<void> {
    try {
      await db.knownPeers.delete(peerId);
    } catch {
      // Ignore storage errors
    }
  },

  async loadGroups(): Promise<GroupRoom[]> {
    try {
      return await db.groups.orderBy('createdAt').toArray();
    } catch {
      return [];
    }
  },

  async saveGroup(group: GroupRoom): Promise<void> {
    try {
      await db.groups.put(group);
    } catch {
      // Ignore quota errors
    }
  },

  async saveGroupsBulk(groups: GroupRoom[]): Promise<void> {
    if (groups.length === 0) return;
    try {
      await db.groups.bulkPut(groups);
    } catch {
      // Ignore quota errors
    }
  },

  async loadGroupMessages(ttlMs = MESSAGE_TTL_MS): Promise<Record<string, GroupMessage[]>> {
    try {
      const now = Date.now();
      const cutoff = now - ttlMs;
      await storageService.purgeExpiredMessages(ttlMs, now);
      const rows = await db.groupMessages.orderBy('createdAt').toArray();
      const map: Record<string, GroupMessage[]> = {};
      for (const row of rows) {
        if (typeof row.createdAt === 'number' && row.createdAt <= cutoff) continue;
        if (!map[row.groupId]) map[row.groupId] = [];
        map[row.groupId].push(row);
      }
      return map;
    } catch {
      return {};
    }
  },

  async saveGroupMessage(msg: GroupMessage): Promise<void> {
    try {
      await db.groupMessages.put({
        ...msg,
        createdAt: msg.createdAt ?? Date.now(),
        voiceNote: msg.voiceNote
          ? { ...msg.voiceNote, audioUrl: undefined }
          : undefined,
      });
    } catch {
      // Ignore quota errors
    }
  },

  async saveGroupMessagesBulk(messages: GroupMessage[]): Promise<void> {
    if (messages.length === 0) return;
    try {
      const now = Date.now();
      const records = messages.map((m, idx) => ({
        ...m,
        createdAt: m.createdAt ?? now + idx,
        voiceNote: m.voiceNote
          ? { ...m.voiceNote, audioUrl: undefined }
          : undefined,
      }));
      await db.groupMessages.bulkPut(records);
    } catch {
      // Ignore quota errors
    }
  },

  async loadKnownPeers(): Promise<Peer[]> {
    try {
      return await db.knownPeers.toArray();
    } catch {
      return [];
    }
  },

  async saveKnownPeers(peers: Peer[]): Promise<void> {
    if (peers.length === 0) return;
    try {
      await db.knownPeers.bulkPut(peers);
    } catch {
      // Ignore quota errors
    }
  },

  async loadCanvasSnapshots(room = 'main-board'): Promise<CanvasSnapshot[]> {
    try {
      const rows = await db.canvasSnapshots
        .where('room')
        .equals(room)
        .reverse()
        .sortBy('createdAt');
      return rows;
    } catch {
      return [];
    }
  },

  async saveCanvasSnapshot(snapshot: CanvasSnapshot): Promise<void> {
    try {
      await db.canvasSnapshots.put(snapshot);
    } catch {
      // Ignore quota errors
    }
  },

  async deleteCanvasSnapshot(id: string): Promise<void> {
    try {
      await db.canvasSnapshots.delete(id);
    } catch {
      // Ignore quota errors
    }
  },

  // --- Offline Outbox Queue (IndexedDB Persistent Auto-Retry) ---
  async enqueueOutbox(item: OfflineOutboxItem): Promise<void> {
    try {
      await db.outbox.put(item);
    } catch {
      // Ignore quota errors
    }
  },

  async loadOutbox(): Promise<OfflineOutboxItem[]> {
    try {
      const cutoff = Date.now() - MESSAGE_TTL_MS;
      await db.outbox.where('createdAt').belowOrEqual(cutoff).delete();
      return await db.outbox.orderBy('createdAt').toArray();
    } catch {
      return [];
    }
  },

  async removeOutbox(id: string): Promise<void> {
    try {
      await db.outbox.delete(id);
    } catch {
      // Ignore storage errors
    }
  },

  async bumpOutboxAttempt(id: string): Promise<void> {
    try {
      const item = await db.outbox.get(id);
      if (item) {
        await db.outbox.update(id, {
          attempts: (item.attempts || 0) + 1,
          lastAttemptAt: Date.now(),
        });
      }
    } catch {
      // Ignore storage errors
    }
  },

  async saveFileBlob(
    transferId: string,
    blob: Blob,
    name: string,
    mimeType = 'application/octet-stream'
  ): Promise<void> {
    if (!transferId || !blob || blob.size <= 0) return;
    // Allow persisting large local files up to 250 MB cleanly for reload recovery
    if (blob.size > 250 * 1024 * 1024) return;
    try {
      await db.fileBlobs.put({
        transferId,
        blob,
        name,
        mimeType: mimeType || blob.type || 'application/octet-stream',
        createdAt: Date.now(),
      });
    } catch {
      // Ignore IndexedDB quota errors gracefully
    }
  },

  async hasFileBlob(transferId: string): Promise<boolean> {
    if (!transferId) return false;
    try {
      const count = await db.fileBlobs.where('transferId').equals(transferId).count();
      return count > 0;
    } catch {
      return false;
    }
  },

  async loadFileBlob(transferId: string): Promise<PersistedFileBlobRecord | null> {
    if (!transferId) return null;
    try {
      const record = await db.fileBlobs.get(transferId);
      return record ?? null;
    } catch {
      return null;
    }
  },

  async loadAllFileBlobUrls(ttlMs = MESSAGE_TTL_MS): Promise<Record<string, string>> {
    try {
      const cutoff = Date.now() - ttlMs;
      const rows = await db.fileBlobs.toArray();
      const map: Record<string, string> = {};
      for (const row of rows) {
        if (typeof row.createdAt === 'number' && row.createdAt <= cutoff) continue;
        // Eagerly create object URLs only for smaller files (<= 25 MB);
        // larger 25–250 MB files stay on disk and stream lazily on 1-click download.
        if (row.blob && row.blob.size > 0 && row.blob.size <= 25 * 1024 * 1024) {
          map[row.transferId] = URL.createObjectURL(row.blob);
        }
      }
      return map;
    } catch {
      return {};
    }
  },

  async clearAllChatData(): Promise<void> {
    try {
      // Strictly preserves userProfile (name & photo) while clearing ephemeral chat/session data
      await Promise.all([
        db.directMessages.clear(),
        db.groupMessages.clear(),
        db.canvasSnapshots.clear(),
        db.outbox.clear(),
        db.fileBlobs.clear(),
        db.groups.where('id').notEqual('group-broadcast').delete(),
      ]);
    } catch {
      // Ignore cleanup errors
    }
  },

  async hydratePermanentProfile(current: UserProfile): Promise<UserProfile | null> {
    try {
      const [nativeProfile, idbProfile] = await Promise.all([
        loadNativePersistentProfile(),
        db.userProfile.get('self').catch(() => undefined),
      ]);

      const localStored = readLocalProfileRecord();
      const localLooksDefault = isAutoGeneratedNickname(current.nickname) && !current.avatarUrl;

      type Candidate = {
        deviceId?: string;
        nickname?: string;
        avatarColor?: string;
        avatarUrl?: string;
        readReceiptsEnabled?: boolean;
        hasCustomProfile: boolean;
        updatedAt: number;
      };

      const candidates: Candidate[] = [];

      if (nativeProfile && nativeProfile.exists) {
        const hasAvatar =
          typeof nativeProfile.avatarUrl === 'string' &&
          nativeProfile.avatarUrl.startsWith('data:image/');
        const hasCustom =
          Boolean(nativeProfile.hasCustomProfile) ||
          hasAvatar ||
          (typeof nativeProfile.nickname === 'string' &&
            nativeProfile.nickname.trim().length > 0 &&
            !isAutoGeneratedNickname(nativeProfile.nickname));
        candidates.push({
          deviceId: nativeProfile.deviceId,
          nickname: nativeProfile.nickname,
          avatarColor: nativeProfile.avatarColor,
          avatarUrl: hasAvatar ? nativeProfile.avatarUrl : undefined,
          readReceiptsEnabled: nativeProfile.readReceiptsEnabled,
          hasCustomProfile: hasCustom,
          updatedAt: typeof nativeProfile.updatedAt === 'number' ? nativeProfile.updatedAt : 1,
        });
      }

      if (idbProfile) {
        const hasAvatar =
          typeof idbProfile.avatarUrl === 'string' &&
          idbProfile.avatarUrl.startsWith('data:image/');
        const hasCustom =
          Boolean(idbProfile.hasCustomProfile) ||
          hasAvatar ||
          (typeof idbProfile.nickname === 'string' &&
            idbProfile.nickname.trim().length > 0 &&
            !isAutoGeneratedNickname(idbProfile.nickname));
        candidates.push({
          deviceId: idbProfile.deviceId,
          nickname: idbProfile.nickname,
          avatarColor: idbProfile.avatarColor,
          avatarUrl: hasAvatar ? idbProfile.avatarUrl : undefined,
          readReceiptsEnabled: idbProfile.readReceiptsEnabled,
          hasCustomProfile: hasCustom,
          updatedAt: typeof idbProfile.updatedAt === 'number' ? idbProfile.updatedAt : 1,
        });
      }

      if (localStored) {
        const hasAvatar =
          typeof localStored.avatarUrl === 'string' &&
          localStored.avatarUrl.startsWith('data:image/');
        const hasCustom =
          Boolean(localStored.hasCustomProfile) ||
          hasAvatar ||
          (typeof localStored.nickname === 'string' &&
            localStored.nickname.trim().length > 0 &&
            !isAutoGeneratedNickname(localStored.nickname));
        candidates.push({
          deviceId: localStored.deviceId,
          nickname: localStored.nickname,
          avatarColor: localStored.avatarColor,
          avatarUrl: hasAvatar ? localStored.avatarUrl : undefined,
          readReceiptsEnabled: localStored.readReceiptsEnabled,
          hasCustomProfile: hasCustom,
          updatedAt: typeof localStored.updatedAt === 'number' ? localStored.updatedAt : 0,
        });
      }

      if (candidates.length === 0) {
        // First ever launch: back up current initial profile quietly without marking custom
        if (!localLooksDefault) {
          saveUserProfile(current, { markCustom: true, syncPermanent: true });
        }
        return null;
      }

      // Rank candidates: custom profile > has avatar > newest updatedAt
      candidates.sort((a, b) => {
        if (a.hasCustomProfile !== b.hasCustomProfile) return a.hasCustomProfile ? -1 : 1;
        if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
        const aHasAvatar = Boolean(a.avatarUrl);
        const bHasAvatar = Boolean(b.avatarUrl);
        if (aHasAvatar !== bHasAvatar) return aHasAvatar ? -1 : 1;
        return 0;
      });

      const best = candidates[0];
      const bestNickname =
        typeof best.nickname === 'string' && best.nickname.trim()
          ? best.nickname.trim()
          : current.nickname;
      const bestAvatarUrl =
        typeof best.avatarUrl === 'string' && best.avatarUrl.startsWith('data:image/')
          ? best.avatarUrl
          : undefined;
      const bestColor =
        typeof best.avatarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(best.avatarColor)
          ? best.avatarColor
          : current.avatarColor;
      const bestDeviceId =
        typeof best.deviceId === 'string' && best.deviceId.trim()
          ? best.deviceId.trim()
          : current.deviceId;
      const bestReceipts =
        typeof best.readReceiptsEnabled === 'boolean'
          ? best.readReceiptsEnabled
          : current.readReceiptsEnabled;

      const restored: UserProfile = {
        ...current,
        deviceId: isNativeAndroidApp() ? bestDeviceId : current.deviceId || bestDeviceId,
        nickname: bestNickname,
        avatarColor: bestColor,
        avatarUrl: bestAvatarUrl,
        readReceiptsEnabled: bestReceipts,
      };

      const changed =
        restored.nickname !== current.nickname ||
        restored.avatarUrl !== current.avatarUrl ||
        restored.avatarColor !== current.avatarColor ||
        restored.deviceId !== current.deviceId ||
        restored.readReceiptsEnabled !== current.readReceiptsEnabled;

      // Keep all 3 storage layers (localStorage, IndexedDB, Native Android) aligned
      const needsMirror =
        changed ||
        !idbProfile ||
        (isNativeAndroidApp() && (!nativeProfile || !nativeProfile.exists)) ||
        (best.hasCustomProfile && !localStored?.hasCustomProfile);

      if (needsMirror && (best.hasCustomProfile || !localLooksDefault)) {
        saveUserProfile(restored, {
          markCustom: best.hasCustomProfile,
          syncPermanent: true,
          updatedAtOverride: best.updatedAt || Date.now(),
        });
      }

      return changed ? restored : null;
    } catch {
      return null;
    }
  },
};

// ---------------------------------------------------------------------------
// 2. Permanent User Profile Persistence (nickname, avatarUrl, readReceipts)
//    Triple-layer: localStorage + IndexedDB (userProfile) + Android Native
//    SharedPreferences/filesDir — NEVER reset by 24h auto-delete or chat clear.
// ---------------------------------------------------------------------------
const PROFILE_STORAGE_KEY = 'och_user_profile_v3';
const PROFILE_META_STORAGE_KEY = 'och_user_profile_meta_v1';
const SESSION_DEVICE_ID_KEY = 'och_session_device_id_v3';

interface LocalStoredProfile extends Partial<UserProfile> {
  hasCustomProfile?: boolean;
  updatedAt?: number;
}

function isAutoGeneratedNickname(name?: string): boolean {
  if (!name || !name.trim()) return true;
  return /^(Mobile|Station)\s+[A-Z0-9]{3}$/i.test(name.trim());
}

function readLocalProfileRecord(): LocalStoredProfile | null {
  let full: LocalStoredProfile | null = null;
  let meta: LocalStoredProfile | null = null;
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (raw) full = JSON.parse(raw) as LocalStoredProfile;
  } catch {
    full = null;
  }
  try {
    const rawMeta = localStorage.getItem(PROFILE_META_STORAGE_KEY);
    if (rawMeta) meta = JSON.parse(rawMeta) as LocalStoredProfile;
  } catch {
    meta = null;
  }
  if (!full && !meta) return null;
  return {
    ...(meta || {}),
    ...(full || {}),
    nickname: full?.nickname || meta?.nickname,
    deviceId: full?.deviceId || meta?.deviceId,
    avatarColor: full?.avatarColor || meta?.avatarColor,
    readReceiptsEnabled:
      typeof full?.readReceiptsEnabled === 'boolean'
        ? full.readReceiptsEnabled
        : meta?.readReceiptsEnabled,
    hasCustomProfile: Boolean(full?.hasCustomProfile || meta?.hasCustomProfile),
    updatedAt: Math.max(Number(full?.updatedAt || 0), Number(meta?.updatedAt || 0)) || undefined,
  };
}

export const AVATAR_COLORS = [
  '#2481CC',
  '#0D9488',
  '#4F46E5',
  '#D97706',
  '#059669',
  '#7C3AED',
  '#E11D48',
  '#0284C7',
];

function detectHardware(): { deviceType: DeviceType; deviceModel: string } {
  if (typeof navigator === 'undefined') {
    return { deviceType: 'laptop', deviceModel: 'Workstation' };
  }
  const ua = navigator.userAgent;
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  let deviceModel = isMobile ? 'Mobile Browser' : 'Desktop Browser';
  if (/iPhone/i.test(ua)) deviceModel = 'iPhone';
  else if (/iPad/i.test(ua)) deviceModel = 'iPad';
  else if (/Android/i.test(ua)) deviceModel = 'Android Phone';
  else if (/Macintosh|Mac OS X/i.test(ua)) deviceModel = 'Mac Workstation';
  else if (/Windows/i.test(ua)) deviceModel = 'Windows PC';
  else if (/Linux/i.test(ua)) deviceModel = 'Linux Workstation';
  return { deviceType: isMobile ? 'mobile' : 'laptop', deviceModel };
}

function createUuidShort(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `dev-${crypto.randomUUID().slice(0, 12)}`;
  }
  return `dev-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

export function loadUserProfile(): UserProfile {
  const hw = detectHardware();
  const saved: LocalStoredProfile = readLocalProfileRecord() || {};
  const nativeAndroid = isNativeAndroidApp();

  let deviceId = '';
  try {
    if (nativeAndroid) {
      // Single-instance native APK: always preserve the exact persisted deviceId across quick restarts
      deviceId =
        (typeof saved.deviceId === 'string' && saved.deviceId.trim()) ||
        sessionStorage.getItem(SESSION_DEVICE_ID_KEY) ||
        createUuidShort();
      sessionStorage.setItem(SESSION_DEVICE_ID_KEY, deviceId);
    } else {
      deviceId = sessionStorage.getItem(SESSION_DEVICE_ID_KEY) || '';
      if (!deviceId) {
        const persistedId = saved.deviceId || createUuidShort();
        const lockKey = `och_tab_claim_${persistedId}`;
        const now = Date.now();
        const claimedAt = Number(localStorage.getItem(lockKey) || 0);
        if (claimedAt && now - claimedAt < 15000) {
          deviceId = createUuidShort();
        } else {
          deviceId = persistedId;
          localStorage.setItem(lockKey, String(now));
        }
        sessionStorage.setItem(SESSION_DEVICE_ID_KEY, deviceId);
      }
    }
  } catch {
    deviceId = saved.deviceId || createUuidShort();
  }

  const suffix = deviceId.slice(-3).toUpperCase();
  const nickname =
    typeof saved.nickname === 'string' && saved.nickname.trim()
      ? saved.nickname.trim()
      : `${hw.deviceType === 'mobile' ? 'Mobile' : 'Station'} ${suffix}`;

  const avatarColor =
    typeof saved.avatarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(saved.avatarColor)
      ? saved.avatarColor
      : AVATAR_COLORS[
          Math.abs(deviceId.split('').reduce((a, c) => a + c.charCodeAt(0), 0)) %
            AVATAR_COLORS.length
        ];

  const avatarUrl =
    typeof saved.avatarUrl === 'string' && saved.avatarUrl.startsWith('data:image/')
      ? saved.avatarUrl
      : undefined;

  const readReceiptsEnabled =
    typeof saved.readReceiptsEnabled === 'boolean' ? saved.readReceiptsEnabled : true;

  const profile: UserProfile = {
    deviceId,
    nickname,
    avatarColor,
    avatarUrl,
    readReceiptsEnabled,
    deviceType: hw.deviceType,
    deviceModel: hw.deviceModel,
  };

  // Seed localStorage only; never overwrite permanent IndexedDB/Native backups with an unhydrated default
  const hasExistingLocal = Boolean(saved.nickname || saved.avatarUrl || saved.deviceId);
  if (!hasExistingLocal) {
    saveUserProfile(profile, { markCustom: false, syncPermanent: false });
  }
  return profile;
}

export function saveUserProfile(
  profile: Partial<UserProfile>,
  options?: {
    markCustom?: boolean;
    syncPermanent?: boolean;
    updatedAtOverride?: number;
  }
): void {
  const existing = readLocalProfileRecord() || {};
  const hasExplicitAvatar = Object.prototype.hasOwnProperty.call(profile, 'avatarUrl');
  const nextAvatarUrl = hasExplicitAvatar
    ? typeof profile.avatarUrl === 'string' && profile.avatarUrl.startsWith('data:image/')
      ? profile.avatarUrl
      : undefined
    : typeof existing.avatarUrl === 'string' && existing.avatarUrl.startsWith('data:image/')
      ? existing.avatarUrl
      : undefined;

  const nextNickname =
    typeof profile.nickname === 'string' && profile.nickname.trim()
      ? profile.nickname.trim()
      : existing.nickname || 'Mobile';

  const nextDeviceId =
    typeof profile.deviceId === 'string' && profile.deviceId.trim()
      ? profile.deviceId.trim()
      : existing.deviceId || createUuidShort();

  const nextColor =
    typeof profile.avatarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(profile.avatarColor)
      ? profile.avatarColor
      : existing.avatarColor || AVATAR_COLORS[0];

  const nextReadReceipts =
    typeof profile.readReceiptsEnabled === 'boolean'
      ? profile.readReceiptsEnabled
      : typeof existing.readReceiptsEnabled === 'boolean'
        ? existing.readReceiptsEnabled
        : true;

  const inferredCustom =
    Boolean(existing.hasCustomProfile) ||
    Boolean(nextAvatarUrl) ||
    !isAutoGeneratedNickname(nextNickname);
  const hasCustomProfile =
    typeof options?.markCustom === 'boolean'
      ? options.markCustom || inferredCustom
      : inferredCustom;
  const updatedAt = options?.updatedAtOverride ?? Date.now();

  const merged: LocalStoredProfile = {
    ...existing,
    ...profile,
    deviceId: nextDeviceId,
    nickname: nextNickname,
    avatarColor: nextColor,
    avatarUrl: nextAvatarUrl,
    readReceiptsEnabled: nextReadReceipts,
    hasCustomProfile,
    updatedAt,
  };

  // 1. Always write lightweight metadata first (immune to large avatar quota failures)
  try {
    const metaOnly: LocalStoredProfile = {
      deviceId: nextDeviceId,
      nickname: nextNickname,
      avatarColor: nextColor,
      readReceiptsEnabled: nextReadReceipts,
      deviceType: merged.deviceType,
      deviceModel: merged.deviceModel,
      hasCustomProfile,
      updatedAt,
    };
    localStorage.setItem(PROFILE_META_STORAGE_KEY, JSON.stringify(metaOnly));
  } catch {
    // Ignore localStorage quota errors
  }

  // 2. Write full profile to localStorage
  try {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // Even if localStorage hits quota for large image, IndexedDB + Native below will persist it
  }

  // 3. Mirror to permanent IndexedDB userProfile table & Native Android SharedPreferences/file
  if (options?.syncPermanent !== false) {
    const record: PersistedUserProfileRecord = {
      id: 'self',
      deviceId: nextDeviceId,
      nickname: nextNickname,
      avatarColor: nextColor,
      avatarUrl: nextAvatarUrl,
      readReceiptsEnabled: nextReadReceipts,
      hasCustomProfile,
      updatedAt,
    };

    void db.userProfile.put(record).catch(() => {});

    if (isNativeAndroidApp()) {
      void saveNativePersistentProfile({
        deviceId: nextDeviceId,
        nickname: nextNickname,
        avatarColor: nextColor,
        avatarUrl: nextAvatarUrl ?? null,
        readReceiptsEnabled: nextReadReceipts,
        hasCustomProfile,
        updatedAt,
      }).catch(() => {});
    }
  }
}

export function makeDirectThreadId(idA: string, idB: string): string {
  return idA < idB ? `dm:${idA}:${idB}` : `dm:${idB}:${idA}`;
}

const MUTED_PEERS_STORAGE_KEY = 'och_muted_peers_v1';

export function loadMutedPeerIds(): string[] {
  try {
    const raw = localStorage.getItem(MUTED_PEERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0);
  } catch {
    return [];
  }
}

export function saveMutedPeerIds(ids: string[]): void {
  try {
    const unique = Array.from(new Set(ids));
    localStorage.setItem(MUTED_PEERS_STORAGE_KEY, JSON.stringify(unique));
  } catch {
    // Ignore storage errors
  }
}

const LEFT_GROUPS_STORAGE_KEY = 'och_left_groups_v1';

export function loadLeftGroupIds(): string[] {
  try {
    const raw = localStorage.getItem(LEFT_GROUPS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0);
  } catch {
    return [];
  }
}

export function saveLeftGroupIds(ids: string[]): void {
  try {
    const unique = Array.from(new Set(ids));
    localStorage.setItem(LEFT_GROUPS_STORAGE_KEY, JSON.stringify(unique));
  } catch {
    // Ignore storage errors
  }
}

const PEER_NICKNAMES_STORAGE_KEY = 'och_peer_nicknames_v1';

export function loadPeerNicknames(): Record<string, string> {
  try {
    // Clean up legacy Room PIN key if present
    localStorage.removeItem('och_host_room_pin_v1');
    const raw = localStorage.getItem(PEER_NICKNAMES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim()) {
        clean[k] = v.trim().slice(0, 32);
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function savePeerNicknames(nicknames: Record<string, string>): void {
  try {
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(nicknames)) {
      if (typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim()) {
        clean[k] = v.trim().slice(0, 32);
      }
    }
    localStorage.setItem(PEER_NICKNAMES_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage errors
  }
}

const LAST_SCANNED_HOST_KEY = 'och_last_scanned_host_v1';

export function loadLastScannedHostUrl(): string | null {
  try {
    const raw = localStorage.getItem(LAST_SCANNED_HOST_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function saveLastScannedHostUrl(url: string | null): void {
  try {
    if (url && url.trim()) {
      localStorage.setItem(LAST_SCANNED_HOST_KEY, url.trim());
    } else {
      localStorage.removeItem(LAST_SCANNED_HOST_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

