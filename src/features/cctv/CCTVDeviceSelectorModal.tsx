import { useEffect, useMemo, useState } from 'react';
import { Cctv, Check, QrCode, X } from 'lucide-react';
import { PeerAvatar } from '../../components/PeerAvatar';
import type { Peer } from '../../types';

interface CCTVDeviceSelectorModalProps {
  isOpen: boolean;
  connectedPeers: Peer[];
  activePeerIds: string[];
  onConfirm: (selectedPeerIds: string[]) => void;
  onOpenQr: () => void;
  onClose: () => void;
}

export function CCTVDeviceSelectorModal({
  isOpen,
  connectedPeers,
  activePeerIds,
  onConfirm,
  onOpenQr,
  onClose,
}: CCTVDeviceSelectorModalProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>(activePeerIds);

  useEffect(() => {
    if (isOpen) {
      setSelectedIds(activePeerIds);
    }
  }, [isOpen, activePeerIds]);

  const onlinePeers = useMemo(
    () => connectedPeers.filter((p) => p.online),
    [connectedPeers]
  );

  if (!isOpen) return null;

  const allSelected =
    onlinePeers.length > 0 && onlinePeers.every((p) => selectedIds.includes(p.id));

  const togglePeer = (peerId: string) => {
    setSelectedIds((prev) =>
      prev.includes(peerId) ? prev.filter((id) => id !== peerId) : [...prev, peerId]
    );
  };

  const handleToggleAll = () => {
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(onlinePeers.map((p) => p.id));
    }
  };

  const handleStart = () => {
    onConfirm(selectedIds);
    onClose();
  };

  const isEditing = activePeerIds.length > 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0F172A]/45 backdrop-blur-[3px] flex items-end md:items-center justify-center md:p-4"
      onClick={onClose}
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
              <Cctv className="w-[18px] h-[18px]" strokeWidth={1.85} />
            </div>
            <div className="min-w-0">
              <h2 className="text-[16px] font-semibold tracking-tight text-[#0F172A] dark:text-[#F1F5F9] truncate">
                CCTV Cameras
              </h2>
              <p className="text-[12px] text-[#64748B] dark:text-[#94A3B8] truncate">
                {onlinePeers.length === 0
                  ? 'Waiting for connected devices'
                  : `${onlinePeers.length} online · Select devices to monitor`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-10 h-10 -mr-1.5 rounded-full hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] active:bg-[#E2E8F0] text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] flex items-center justify-center transition-colors shrink-0"
            aria-label="Close CCTV selector"
          >
            <X className="w-5 h-5" strokeWidth={1.85} />
          </button>
        </div>

        {/* Select All bar */}
        {onlinePeers.length > 1 && (
          <div className="px-5 pb-2 flex items-center justify-between text-xs text-[#64748B] dark:text-[#94A3B8]">
            <span className="tabular-nums">
              {selectedIds.length} of {onlinePeers.length} selected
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

        {/* Connected Devices List */}
        <div className="flex-1 overflow-y-auto custom-scrollbar border-t border-[#E5E9F0] dark:border-[#1F2D40]">
          {onlinePeers.length === 0 ? (
            <div className="py-12 px-6 text-center">
              <p className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">No connected client devices</p>
              <p className="mt-1.5 text-xs text-[#64748B] dark:text-[#94A3B8] max-w-[260px] mx-auto leading-relaxed">
                Have nearby phones scan your QR code to join this local network, then add them here as CCTV cameras.
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenQr();
                }}
                className="mt-4 h-10 px-4 rounded-full bg-[#EBF4FF] dark:bg-[#122944] hover:bg-[#DCEBFF] dark:hover:bg-[#1A3557] text-[#007AFF] dark:text-[#4DA3FF] text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap"
              >
                <QrCode className="w-4 h-4" strokeWidth={1.85} />
                <span>Show Connect QR</span>
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#F0F3F7] dark:divide-[#1F2D40]/60">
              {onlinePeers.map((peer) => {
                const checked = selectedIds.includes(peer.id);
                const shortId = peer.id.slice(-5).toUpperCase();
                return (
                  <button
                    key={peer.id}
                    type="button"
                    onClick={() => togglePeer(peer.id)}
                    className={`w-full min-h-[60px] px-5 py-3 flex items-center gap-3.5 text-left transition-colors ${
                      checked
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
                      <p className="text-[14.5px] font-medium text-[#0F172A] dark:text-[#F1F5F9] truncate">{peer.name}</p>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-[#64748B] dark:text-[#94A3B8] truncate">
                        <span className="font-mono tabular-nums truncate">{peer.ipAddress}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums shrink-0">{shortId}</span>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#10B981] font-medium shrink-0">Online</span>
                      </div>
                    </div>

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
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer Primary Action Bar */}
        <div className="px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] border-t border-[#E5E9F0] dark:border-[#1F2D40] flex items-center justify-end gap-2.5 bg-[#F5F7FA] dark:bg-[#0B111A]">
          <button
            type="button"
            onClick={onClose}
            className="h-11 px-4 rounded-xl text-sm font-medium text-[#475569] dark:text-[#CBD5E1] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] hover:bg-[#E2E8F0]/70 dark:hover:bg-[#1A2536] transition-colors whitespace-nowrap"
          >
            Cancel
          </button>

          <button
            type="button"
            disabled={!isEditing && selectedIds.length === 0}
            onClick={handleStart}
            className="h-11 px-5 rounded-xl bg-[#007AFF] hover:bg-[#0063D1] active:scale-[0.98] disabled:opacity-40 disabled:pointer-events-none text-white text-sm font-semibold shadow-sm shadow-[#007AFF]/20 transition-all whitespace-nowrap"
          >
            {isEditing
              ? selectedIds.length === 0
                ? 'Stop All'
                : `Update (${selectedIds.length})`
              : selectedIds.length > 0
                ? `Start CCTV (${selectedIds.length})`
                : 'Start CCTV'}
          </button>
        </div>
      </div>
    </div>
  );
}
