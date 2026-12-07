import { useEffect, useMemo, useState } from 'react';
import { Check, Clapperboard, QrCode, Send, X } from 'lucide-react';
import { PeerAvatar } from '../../components/PeerAvatar';
import { triggerNativeHaptic } from '../../services/localServerBridge';
import type { Peer } from '../../types';

interface WatchPartyInviteModalProps {
  isOpen: boolean;
  connectedPeers: Peer[];
  watchingPeerIds: string[];
  videoTitle?: string;
  onInvite: (peerIds: string[]) => void;
  onOpenQr: () => void;
  onClose: () => void;
}

export function WatchPartyInviteModal({
  isOpen,
  connectedPeers,
  watchingPeerIds,
  videoTitle,
  onInvite,
  onOpenQr,
  onClose,
}: WatchPartyInviteModalProps) {
  const onlinePeers = useMemo(
    () => connectedPeers.filter((p) => p.online),
    [connectedPeers]
  );

  const watchingSet = useMemo(() => new Set(watchingPeerIds), [watchingPeerIds]);

  const invitablePeers = useMemo(
    () => onlinePeers.filter((p) => !watchingSet.has(p.id)),
    [onlinePeers, watchingSet]
  );

  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  useEffect(() => {
    if (isOpen) {
      // Pre-select everyone online who hasn't joined yet for effortless 1-tap invite
      setSelectedIds(invitablePeers.map((p) => p.id));
    }
  }, [isOpen, invitablePeers]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const allSelected =
    invitablePeers.length > 0 && invitablePeers.every((p) => selectedIds.includes(p.id));

  const togglePeer = (peerId: string) => {
    triggerNativeHaptic('light');
    setSelectedIds((prev) =>
      prev.includes(peerId) ? prev.filter((id) => id !== peerId) : [...prev, peerId]
    );
  };

  const handleToggleAll = () => {
    triggerNativeHaptic('light');
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(invitablePeers.map((p) => p.id));
    }
  };

  const handleSendInvite = () => {
    if (selectedIds.length === 0) return;
    triggerNativeHaptic('medium');
    onInvite(selectedIds);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0F172A]/45 backdrop-blur-[3px] flex items-end md:items-center justify-center md:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Add people to Watch Party"
    >
      <div
        className="w-full md:max-w-[410px] rounded-t-3xl md:rounded-3xl bg-white dark:bg-[#111926] text-[#0F172A] dark:text-[#F1F5F9] border-t md:border border-[#E5E9F0] dark:border-[#1F2D40] shadow-[0_24px_64px_rgba(15,23,42,0.18)] overflow-hidden flex flex-col max-h-[84dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile bottom-sheet grab handle */}
        <div className="md:hidden pt-2.5 pb-1 flex justify-center">
          <div className="w-10 h-1 rounded-full bg-[#CBD5E1] dark:bg-[#334155]" />
        </div>

        {/* Clean borderless header */}
        <div className="px-5 pt-3.5 pb-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#EBF4FF] dark:bg-[#122944] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0">
              <Clapperboard className="w-[18px] h-[18px]" strokeWidth={1.85} />
            </div>
            <div className="min-w-0">
              <h2 className="text-[16px] font-semibold tracking-tight text-[#0F172A] dark:text-[#F1F5F9] truncate">
                Add People
              </h2>
              <p className="text-[12px] text-[#64748B] dark:text-[#94A3B8] truncate">
                {videoTitle
                  ? `Invite to watch ${videoTitle}`
                  : onlinePeers.length === 0
                    ? 'Connect nearby devices via QR'
                    : `${onlinePeers.length} online on local Wi-Fi`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-10 h-10 -mr-1.5 rounded-full hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] active:bg-[#E2E8F0] text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] flex items-center justify-center transition-colors shrink-0"
            aria-label="Close invite modal"
          >
            <X className="w-5 h-5" strokeWidth={1.85} />
          </button>
        </div>

        {/* Select All bar */}
        {invitablePeers.length > 1 && (
          <div className="px-5 pb-2 flex items-center justify-between text-xs text-[#64748B] dark:text-[#94A3B8]">
            <span className="tabular-nums">
              {selectedIds.length} of {invitablePeers.length} selected
            </span>
            <button
              type="button"
              onClick={handleToggleAll}
              className="text-[#007AFF] dark:text-[#4DA3FF] hover:text-[#0063D1] font-semibold py-1 px-1 whitespace-nowrap transition-colors"
            >
              {allSelected ? 'Clear All' : 'Select All'}
            </button>
          </div>
        )}

        {/* Online Peers List */}
        <div className="flex-1 overflow-y-auto custom-scrollbar border-t border-[#E5E9F0] dark:border-[#1F2D40]">
          {onlinePeers.length === 0 ? (
            <div className="py-12 px-6 text-center">
              <p className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">No nearby devices connected</p>
              <p className="mt-1.5 text-xs text-[#64748B] dark:text-[#94A3B8] max-w-[260px] mx-auto leading-relaxed">
                Have friends scan your QR code on this local Wi-Fi hotspot, then invite them to Watch Party.
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenQr();
                }}
                className="mt-4 h-11 px-5 rounded-full bg-[#007AFF] hover:bg-[#0063D1] text-white text-xs font-semibold inline-flex items-center gap-2 shadow-sm shadow-[#007AFF]/20 transition-colors whitespace-nowrap"
              >
                <QrCode className="w-4 h-4" strokeWidth={1.85} />
                <span>Show Connect QR</span>
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#F0F3F7] dark:divide-[#1F2D40]/60">
              {onlinePeers.map((peer) => {
                const alreadyWatching = watchingSet.has(peer.id);
                const checked = selectedIds.includes(peer.id);

                return (
                  <button
                    key={peer.id}
                    type="button"
                    disabled={alreadyWatching}
                    onClick={() => togglePeer(peer.id)}
                    className={`w-full min-h-[60px] px-5 py-3 flex items-center gap-3.5 text-left transition-colors disabled:cursor-default ${
                      alreadyWatching
                        ? 'opacity-75'
                        : checked
                          ? 'bg-[#EBF4FF]/80 dark:bg-[#122944]'
                          : 'hover:bg-[#F5F7FA] dark:hover:bg-[#1A2536] active:bg-[#EFF2F7]'
                    }`}
                  >
                    <PeerAvatar
                      name={peer.name}
                      initials={peer.initials}
                      accentColor={peer.accentColor}
                      avatarUrl={peer.avatarUrl}
                      size="sm"
                      online={peer.online}
                      ringBg={checked ? '#EBF4FF' : '#FFFFFF'}
                    />

                    <div className="flex-1 min-w-0">
                      <p className="text-[14.5px] font-medium text-[#0F172A] dark:text-[#F1F5F9] truncate">
                        {peer.name}
                      </p>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-[#64748B] dark:text-[#94A3B8] truncate">
                        <span className="truncate">{peer.deviceModel || peer.ipAddress}</span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={`font-medium shrink-0 ${
                            alreadyWatching ? 'text-[#007AFF] dark:text-[#4DA3FF]' : 'text-[#10B981]'
                          }`}
                        >
                          {alreadyWatching ? 'Watching' : 'Online'}
                        </span>
                      </div>
                    </div>

                    {alreadyWatching ? (
                      <span className="text-xs font-semibold text-[#007AFF] dark:text-[#4DA3FF] shrink-0">Joined</span>
                    ) : (
                      <div
                        className={`w-6 h-6 rounded-full flex items-center justify-center transition-colors shrink-0 ${
                          checked
                            ? 'bg-[#007AFF] text-white'
                            : 'border-2 border-[#CBD5E1] dark:border-[#334155] bg-transparent'
                        }`}
                        aria-hidden="true"
                      >
                        {checked && <Check className="w-3.5 h-3.5 stroke-[2.8]" />}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer Action Bar */}
        <div className="px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] border-t border-[#E5E9F0] dark:border-[#1F2D40] flex items-center justify-between gap-2.5 bg-[#F5F7FA] dark:bg-[#0B111A]">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenQr();
            }}
            className="h-11 px-3.5 rounded-xl text-xs font-semibold text-[#334155] dark:text-[#CBD5E1] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] hover:bg-[#E2E8F0]/70 dark:hover:bg-[#1A2536] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <QrCode className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8]" strokeWidth={1.85} />
            <span>QR Code</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-11 px-3.5 rounded-xl text-sm font-medium text-[#475569] dark:text-[#CBD5E1] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] hover:bg-[#E2E8F0]/70 dark:hover:bg-[#1A2536] transition-colors whitespace-nowrap"
            >
              Close
            </button>

            {invitablePeers.length > 0 && (
              <button
                type="button"
                disabled={selectedIds.length === 0}
                onClick={handleSendInvite}
                className="h-11 px-5 rounded-full bg-[#007AFF] hover:bg-[#0063D1] active:scale-[0.98] disabled:opacity-40 disabled:pointer-events-none text-white text-sm font-semibold inline-flex items-center gap-1.5 shadow-sm shadow-[#007AFF]/20 transition-all whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" strokeWidth={1.85} />
                <span>
                  {selectedIds.length > 0 ? `Invite (${selectedIds.length})` : 'Invite'}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
