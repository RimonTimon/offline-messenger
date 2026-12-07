import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  CheckCheck,
  ChevronRight,
  Clock,
  Copy,
  FolderDown,
  LogOut,
  Moon,
  Pencil,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Server,
  ShieldCheck,
  Sun,
  Trash2,
} from 'lucide-react';
import { NicknameModal } from '../../components/NicknameModal';
import { PeerAvatar } from '../../components/PeerAvatar';
import {
  getDownloadDirectoryInfo,
  pickDownloadDirectory,
  resetDownloadDirectory,
  subscribeDownloadDirectoryChanges,
  type DownloadDirectoryInfo,
} from '../../services/downloadManager';
import { copyTextToClipboard } from '../../services/localServerBridge';
import { NetworkInfo, UserProfile } from '../../types';
import { compressAvatarPhoto } from '../../utils/imageCompress';
import { resolveShareUrl } from '../../utils/networkUrl';

interface SettingsViewProps {
  profile: UserProfile;
  isConnected: boolean;
  isHost: boolean;
  pendingOutboxCount: number;
  networkInfo: NetworkInfo;
  isNativeAndroid: boolean;
  localServerRunning: boolean;
  isTogglingServer: boolean;
  localServerNotice: string | null;
  localServerError: string | null;
  isRefreshingIp: boolean;
  onToggleLocalServer: () => void;
  onRefreshIp: () => void;
  onClearAllData: () => void;
  onUpdateProfile: (payload: {
    nickname?: string;
    avatarUrl?: string | null;
    readReceiptsEnabled?: boolean;
  }) => void;
  onOpenCertModal: () => void;
  canSwitchRole?: boolean;
  connectedHostUrl?: string | null;
  onOpenScanner?: () => void;
  onSwitchRole?: () => void;
  isDark?: boolean;
  onToggleTheme?: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  profile,
  isConnected,
  isHost,
  pendingOutboxCount,
  networkInfo,
  localServerRunning,
  isTogglingServer,
  localServerNotice,
  localServerError,
  isRefreshingIp,
  onToggleLocalServer,
  onRefreshIp,
  onClearAllData,
  onUpdateProfile,
  onOpenCertModal,
  canSwitchRole = false,
  connectedHostUrl = null,
  onOpenScanner,
  onSwitchRole,
  isDark = false,
  onToggleTheme,
}) => {
  const [isEditingName, setIsEditingName] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [confirmClearData, setConfirmClearData] = useState(false);
  const [downloadDirInfo, setDownloadDirInfo] = useState<DownloadDirectoryInfo>({
    label: 'Downloads/Letter',
    isCustom: false,
    canChooseDirectory: false,
  });
  const [isPickingDir, setIsPickingDir] = useState(false);

  const photoInputRef = useRef<HTMLInputElement | null>(null);

  const endpoint = resolveShareUrl(networkInfo);
  const shareUrl = localServerRunning ? endpoint.url : '0.0.0.0:8080';

  useEffect(() => {
    let active = true;
    const loadDir = () => {
      void getDownloadDirectoryInfo().then((info) => {
        if (active) setDownloadDirInfo(info);
      });
    };
    loadDir();
    const unsubscribe = subscribeDownloadDirectoryChanges(loadDir);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const handleSaveNickname = (nextName: string | null) => {
    const cleaned = (nextName ?? '').trim();
    setIsEditingName(false);
    if (!cleaned || cleaned === profile.nickname) return;
    onUpdateProfile({ nickname: cleaned });
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 1400);
  };

  const handleChangeDownloadDir = async () => {
    if (isPickingDir) return;
    setIsPickingDir(true);
    try {
      const result = await pickDownloadDirectory();
      if (result?.label) {
        const refreshed = await getDownloadDirectoryInfo();
        setDownloadDirInfo(refreshed);
      }
    } finally {
      setIsPickingDir(false);
    }
  };

  const handleResetDownloadDir = async () => {
    const info = await resetDownloadDirectory();
    setDownloadDirInfo(info);
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPhotoError(null);
    try {
      const dataUrl = await compressAvatarPhoto(file);
      onUpdateProfile({ avatarUrl: dataUrl });
    } catch {
      setPhotoError('Could not load image.');
    }
  };

  const handleCopyLink = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!shareUrl) return;
    void copyTextToClipboard(shareUrl);
    setCopiedUrl(true);
    window.setTimeout(() => setCopiedUrl(false), 1500);
  };

  const handleRefreshClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onRefreshIp();
  };

  const serverStatusText = isTogglingServer
    ? localServerRunning
      ? 'Stopping...'
      : 'Detecting IP...'
    : localServerRunning
      ? 'Running'
      : 'Off';

  return (
    <div className="flex-1 overflow-y-auto custom-scrollbar bg-[#F6F7F9] dark:bg-[#0E1117] pb-[max(116px,calc(env(safe-area-inset-bottom)+96px))]">
      <div className="max-w-2xl mx-auto px-4 sm:px-6 pt-4 space-y-5">
        {/* 1. Profile Hero Card */}
        <section className="rounded-2xl bg-white dark:bg-[#161B22] border border-[#E6E8EC] dark:border-[#282E37] p-4 shadow-[0_1px_4px_rgba(15,23,42,0.03)]">
          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => void handleAvatarUpload(e)}
          />

          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => photoInputRef.current?.click()}
              className="group relative rounded-full shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]"
              aria-label="Change profile photo"
              title="Tap to change photo"
            >
              <PeerAvatar
                name={profile.nickname}
                initials={profile.nickname.slice(0, 2).toUpperCase()}
                accentColor={profile.avatarColor}
                avatarUrl={profile.avatarUrl}
                size="lg"
                online={isConnected}
              />
              <span className="absolute -bottom-0.5 -right-0.5 w-6 h-6 rounded-full bg-[#EBF4FF] dark:bg-[#152942] border-2 border-white dark:border-[#161B22] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center group-hover:bg-[#007AFF] group-hover:text-white transition-colors shadow-xs">
                <Camera className="w-3 h-3" strokeWidth={2} />
              </span>
            </button>

            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1 min-w-0">
                <button
                  type="button"
                  onClick={() => setIsEditingName(true)}
                  className="text-left text-[16px] font-semibold text-[#111827] dark:text-[#E9EDF2] truncate hover:text-[#007AFF] dark:hover:text-[#4DA3FF] transition-colors"
                  title="Tap to edit display name"
                >
                  {profile.nickname}
                </button>
                <button
                  type="button"
                  onClick={() => setIsEditingName(true)}
                  className="w-8 h-8 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#E9EDF2] flex items-center justify-center shrink-0 transition-colors"
                  aria-label="Edit display name"
                  title="Edit name"
                >
                  {savedFlash ? (
                    <Check className="w-3.5 h-3.5 text-[#22C55E]" strokeWidth={2.2} />
                  ) : (
                    <Pencil className="w-3.5 h-3.5" strokeWidth={1.85} />
                  )}
                </button>
              </div>

              <div className="flex items-center gap-2 mt-0.5 text-[12.5px] text-[#65676B] dark:text-[#9CA3AF]">
                <span className={isConnected ? 'text-[#22C55E] font-semibold' : ''}>
                  {isConnected ? 'Online' : 'Offline'}
                </span>
                <span className="text-[#CBD5E1] dark:text-[#363D48]">·</span>
                <span className={isHost ? 'text-[#007AFF] dark:text-[#4DA3FF] font-semibold' : ''}>
                  {isHost ? 'Host Device' : 'Connected User'}
                </span>
                {profile.avatarUrl && (
                  <>
                    <span className="text-[#CBD5E1] dark:text-[#363D48]">·</span>
                    <button
                      type="button"
                      onClick={() => onUpdateProfile({ avatarUrl: null })}
                      className="text-[#65676B] dark:text-[#9CA3AF] hover:text-[#EF4444] transition-colors"
                    >
                      Remove photo
                    </button>
                  </>
                )}
              </div>

              {photoError && <p className="mt-1 text-[12px] text-[#EF4444]">{photoError}</p>}
            </div>
          </div>
        </section>

        {/* 2. Network & Security Section */}
        <section>
          <p className="px-2 mb-2 text-[12.5px] font-semibold text-[#65676B] dark:text-[#9CA3AF]">
            Network &amp; Security
          </p>
          <div className="rounded-2xl bg-white dark:bg-[#161B22] border border-[#E6E8EC] dark:border-[#282E37] divide-y divide-[#F0F2F5] dark:divide-[#222831] overflow-hidden shadow-[0_1px_4px_rgba(15,23,42,0.03)]">
            {/* Local Server Control (Host Only) */}
            {isHost && (
              <div className="px-4 py-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div
                      className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${
                        localServerError
                          ? 'bg-red-500/10 text-[#EF4444]'
                          : 'bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF]'
                      }`}
                    >
                      <Server className="w-[18px] h-[18px]" strokeWidth={1.85} />
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="text-[15px] font-medium text-[#111827] dark:text-[#E9EDF2] leading-snug">
                        Local Server
                      </p>

                      <div className="mt-0.5 flex items-center gap-1.5 flex-wrap text-[12.5px] text-[#65676B] dark:text-[#9CA3AF]">
                        <span
                          className={
                            localServerRunning
                              ? 'text-[#22C55E] font-semibold'
                              : localServerError
                                ? 'text-[#EF4444] font-semibold'
                                : ''
                          }
                        >
                          {serverStatusText}
                        </span>
                        <span className="text-[#CBD5E1] dark:text-[#363D48]">·</span>
                        <span
                          className={`font-mono text-[12px] break-all ${
                            localServerRunning
                              ? 'text-[#111827] dark:text-[#E9EDF2] font-medium'
                              : ''
                          }`}
                        >
                          {shareUrl}
                        </span>

                        <span className="inline-flex items-center gap-0.5 ml-0.5">
                          <button
                            type="button"
                            onClick={handleCopyLink}
                            className="w-7 h-7 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#E9EDF2] inline-flex items-center justify-center transition-colors"
                            aria-label="Copy local server URL"
                            title={copiedUrl ? 'Copied' : 'Copy URL'}
                          >
                            {copiedUrl ? (
                              <Check className="w-3.5 h-3.5 text-[#22C55E]" strokeWidth={2.2} />
                            ) : (
                              <Copy className="w-3.5 h-3.5" strokeWidth={1.85} />
                            )}
                          </button>

                          {localServerRunning && (
                            <button
                              type="button"
                              onClick={handleRefreshClick}
                              disabled={isRefreshingIp}
                              className="w-7 h-7 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] disabled:opacity-50 text-[#65676B] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#E9EDF2] inline-flex items-center justify-center transition-colors"
                              aria-label="Refresh local IP"
                              title="Refresh IP"
                            >
                              <RefreshCw
                                className={`w-3.5 h-3.5 ${isRefreshingIp ? 'animate-spin text-[#007AFF]' : ''}`}
                                strokeWidth={1.85}
                              />
                            </button>
                          )}
                        </span>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={onToggleLocalServer}
                    disabled={isTogglingServer}
                    className={`w-11 h-6 rounded-full transition-colors p-0.5 shrink-0 disabled:opacity-60 ${
                      localServerRunning ? 'bg-[#007AFF]' : 'bg-[#CBD5E1] dark:bg-[#363D48]'
                    }`}
                    role="switch"
                    aria-checked={localServerRunning}
                    aria-label="Toggle Local Server"
                  >
                    <span
                      className={`preserve-white block w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                        localServerRunning ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {localServerError && (
                  <div
                    role="alert"
                    className="mt-2.5 pl-[52px] flex items-start gap-2 text-[12px] text-[#EF4444] leading-relaxed break-words"
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{localServerError}</span>
                  </div>
                )}

                {localServerNotice && !localServerError && (
                  <p className="mt-2 pl-[52px] text-[12px] text-[#65676B] dark:text-[#9CA3AF] leading-relaxed break-words">
                    {localServerNotice}
                  </p>
                )}
              </div>
            )}

            {/* User Mode: Scan Another Host QR */}
            {!isHost && onOpenScanner && (
              <button
                type="button"
                onClick={onOpenScanner}
                className="w-full px-4 py-3 hover:bg-[#F6F7F9] dark:hover:bg-[#1C222B] active:bg-[#F0F2F5] dark:active:bg-[#21262D] flex items-center justify-between gap-3 min-h-[60px] transition-colors text-left"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0">
                    <ScanLine className="w-[18px] h-[18px]" strokeWidth={1.85} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[15px] font-medium text-[#111827] dark:text-[#E9EDF2] leading-snug">
                      Scan Host QR
                    </p>
                    <p className="text-[13px] text-[#65676B] dark:text-[#9CA3AF] truncate mt-0.5">
                      {connectedHostUrl
                        ? `Connected: ${connectedHostUrl}`
                        : 'Scan a different Host QR code'}
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#8A8D91] dark:text-[#788290] shrink-0" strokeWidth={1.85} />
              </button>
            )}

            {/* Local HTTPS Certificate */}
            <button
              type="button"
              onClick={onOpenCertModal}
              className="w-full px-4 py-3 hover:bg-[#F6F7F9] dark:hover:bg-[#1C222B] active:bg-[#F0F2F5] dark:active:bg-[#21262D] flex items-center justify-between gap-3 min-h-[60px] transition-colors text-left"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-[18px] h-[18px]" strokeWidth={1.85} />
                </div>
                <div className="min-w-0">
                  <p className="text-[15px] font-medium text-[#111827] dark:text-[#E9EDF2] leading-snug">
                    HTTPS Certificate
                  </p>
                  <p className="text-[13px] text-[#65676B] dark:text-[#9CA3AF] truncate mt-0.5">
                    Enable camera &amp; mic on local browsers
                  </p>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-[#8A8D91] dark:text-[#788290] shrink-0" strokeWidth={1.85} />
            </button>
          </div>
        </section>

        {/* 3. Preferences Section */}
        <section>
          <p className="px-2 mb-2 text-[12.5px] font-semibold text-[#65676B] dark:text-[#9CA3AF]">
            Preferences
          </p>
          <div className="rounded-2xl bg-white dark:bg-[#161B22] border border-[#E6E8EC] dark:border-[#282E37] divide-y divide-[#F0F2F5] dark:divide-[#222831] overflow-hidden shadow-[0_1px_4px_rgba(15,23,42,0.03)]">
            {/* Appearance / Dark Mode */}
            {onToggleTheme && (
              <div className="px-4 py-3 flex items-center justify-between gap-3 min-h-[60px]">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0">
                    {isDark ? (
                      <Sun className="w-[18px] h-[18px]" strokeWidth={1.85} />
                    ) : (
                      <Moon className="w-[18px] h-[18px]" strokeWidth={1.85} />
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="text-[15px] font-medium text-[#111827] dark:text-[#E9EDF2] leading-snug">
                      Dark Mode
                    </p>
                    <p className="text-[13px] text-[#65676B] dark:text-[#9CA3AF] truncate mt-0.5">
                      {isDark ? 'Comfortable dark theme enabled' : 'Clean light theme enabled'}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onToggleTheme}
                  className={`w-11 h-6 rounded-full transition-colors p-0.5 shrink-0 ${
                    isDark ? 'bg-[#007AFF]' : 'bg-[#CBD5E1] dark:bg-[#363D48]'
                  }`}
                  role="switch"
                  aria-checked={isDark}
                  aria-label="Toggle Dark Mode"
                >
                  <span
                    className={`preserve-white block w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                      isDark ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            )}

            {/* Read Receipts */}
            <div className="px-4 py-3 flex items-center justify-between gap-3 min-h-[60px]">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0">
                  <CheckCheck className="w-[18px] h-[18px]" strokeWidth={1.85} />
                </div>
                <div className="min-w-0">
                  <p className="text-[15px] font-medium text-[#111827] dark:text-[#E9EDF2] leading-snug">
                    Read Receipts
                  </p>
                  <p className="text-[13px] text-[#65676B] dark:text-[#9CA3AF] truncate mt-0.5">
                    Show when messages have been seen
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() =>
                  onUpdateProfile({ readReceiptsEnabled: !profile.readReceiptsEnabled })
                }
                className={`w-11 h-6 rounded-full transition-colors p-0.5 shrink-0 ${
                  profile.readReceiptsEnabled ? 'bg-[#007AFF]' : 'bg-[#CBD5E1] dark:bg-[#363D48]'
                }`}
                role="switch"
                aria-checked={profile.readReceiptsEnabled}
                aria-label="Toggle Read Receipts"
              >
                <span
                  className={`preserve-white block w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                    profile.readReceiptsEnabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {/* Download Directory (1-Click Save Folder) */}
            <div className="px-4 py-3 flex items-center justify-between gap-3 min-h-[60px]">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className="w-10 h-10 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0">
                  <FolderDown className="w-[18px] h-[18px]" strokeWidth={1.85} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-medium text-[#111827] dark:text-[#E9EDF2] leading-snug">
                    Download Folder
                  </p>
                  <p
                    className="text-[13px] text-[#65676B] dark:text-[#9CA3AF] truncate mt-0.5"
                    title={downloadDirInfo.label}
                  >
                    {downloadDirInfo.label} · 1-click files &amp; photos
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {downloadDirInfo.isCustom && (
                  <button
                    type="button"
                    onClick={() => void handleResetDownloadDir()}
                    className="w-8 h-8 rounded-lg hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] flex items-center justify-center transition-colors"
                    aria-label="Reset download folder to default"
                    title="Reset to default folder"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                )}
                {downloadDirInfo.canChooseDirectory ? (
                  <button
                    type="button"
                    disabled={isPickingDir}
                    onClick={() => void handleChangeDownloadDir()}
                    className="h-8 px-3 rounded-lg bg-[#EBF4FF] dark:bg-[#152942] hover:bg-[#DCEBFF] dark:hover:bg-[#1B3554] text-[#007AFF] dark:text-[#4DA3FF] text-[12.5px] font-semibold transition-colors disabled:opacity-60"
                  >
                    {isPickingDir ? 'Choosing...' : 'Change'}
                  </button>
                ) : (
                  <span className="text-[12px] font-medium text-[#65676B] dark:text-[#9CA3AF]">
                    Default
                  </span>
                )}
              </div>
            </div>

            {/* Auto-Delete (24h) */}
            <div className="px-4 py-3 flex items-center justify-between gap-3 min-h-[60px]">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0">
                  <Clock className="w-[18px] h-[18px]" strokeWidth={1.85} />
                </div>
                <div className="min-w-0">
                  <p className="text-[15px] font-medium text-[#111827] dark:text-[#E9EDF2] leading-snug">
                    Auto-Delete
                  </p>
                  <p className="text-[13px] text-[#65676B] dark:text-[#9CA3AF] truncate mt-0.5">
                    {pendingOutboxCount > 0
                      ? `${pendingOutboxCount} queued · Name & photo kept`
                      : 'Chats clear after 24h · Name & photo kept'}
                  </p>
                </div>
              </div>
              <span className="text-[12.5px] font-semibold text-[#65676B] dark:text-[#9CA3AF] shrink-0 tabular-nums">
                1 day
              </span>
            </div>
          </div>
        </section>

        {/* 4. Session & Storage Section */}
        <section>
          <p className="px-2 mb-2 text-[12.5px] font-semibold text-[#65676B] dark:text-[#9CA3AF]">
            Session &amp; Storage
          </p>
          <div className="rounded-2xl bg-white dark:bg-[#161B22] border border-[#E6E8EC] dark:border-[#282E37] divide-y divide-[#F0F2F5] dark:divide-[#222831] overflow-hidden shadow-[0_1px_4px_rgba(15,23,42,0.03)]">
            {/* Switch Host / User Mode */}
            {canSwitchRole && onSwitchRole && (
              <button
                type="button"
                onClick={onSwitchRole}
                className="w-full px-4 py-3 hover:bg-[#F6F7F9] dark:hover:bg-[#1C222B] active:bg-[#F0F2F5] dark:active:bg-[#21262D] flex items-center justify-between gap-3 min-h-[60px] transition-colors text-left"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-full bg-[#EBF4FF] dark:bg-[#152942] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0">
                    <LogOut className="w-[18px] h-[18px]" strokeWidth={1.85} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[15px] font-medium text-[#111827] dark:text-[#E9EDF2] leading-snug">
                      Switch Role
                    </p>
                    <p className="text-[13px] text-[#65676B] dark:text-[#9CA3AF] truncate mt-0.5">
                      Change between Host and User mode
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#8A8D91] dark:text-[#788290] shrink-0" strokeWidth={1.85} />
              </button>
            )}

            {/* Clear Stored Chats & Local Cache */}
            <div className="px-4 py-3 flex items-center justify-between gap-3 min-h-[60px]">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-full bg-red-500/10 text-[#EF4444] flex items-center justify-center shrink-0">
                  <Trash2 className="w-[18px] h-[18px]" strokeWidth={1.85} />
                </div>
                <div className="min-w-0">
                  <p className="text-[15px] font-medium text-[#111827] dark:text-[#E9EDF2] leading-snug">
                    Clear Local Chats
                  </p>
                  <p className="text-[13px] text-[#65676B] dark:text-[#9CA3AF] truncate mt-0.5">
                    Keeps your profile name &amp; photo
                  </p>
                </div>
              </div>

              {confirmClearData ? (
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setConfirmClearData(false)}
                    className="h-8 px-2.5 rounded-lg text-[12.5px] font-medium text-[#65676B] dark:text-[#9CA3AF] hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClearAllData();
                      setConfirmClearData(false);
                    }}
                    className="h-8 px-3 rounded-lg bg-[#EF4444] hover:bg-[#DC2626] text-white text-[12.5px] font-semibold transition-colors"
                  >
                    Delete
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearData(true)}
                  className="h-8 px-3 rounded-lg text-[12.5px] font-semibold text-[#EF4444] hover:bg-red-500/10 shrink-0 transition-colors"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        </section>

        <footer className="pt-2 pb-4 text-center">
          <p className="text-[12px] font-medium text-[#8A8D91] dark:text-[#788290]">
            letter · Local Wi-Fi Messenger
          </p>
        </footer>
      </div>

      <NicknameModal
        isOpen={isEditingName}
        title="Edit Display Name"
        subtitle="Visible to nearby devices on your local network."
        currentValue={profile.nickname}
        placeholder="Enter your display name"
        avatarName={profile.nickname}
        avatarInitials={profile.nickname.slice(0, 2).toUpperCase()}
        avatarColor={profile.avatarColor}
        avatarUrl={profile.avatarUrl}
        avatarOnline={isConnected}
        onSave={handleSaveNickname}
        onClose={() => setIsEditingName(false)}
      />
    </div>
  );
};
