import React, { useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Camera, Check, X } from 'lucide-react';
import { PeerAvatar } from '../../components/PeerAvatar';
import { Peer } from '../../types';
import { compressAvatarPhoto } from '../../utils/imageCompress';

interface CreateGroupModalProps {
  isOpen: boolean;
  selfId: string;
  peers: Peer[];
  onCreate: (payload: { name: string; memberIds: string[]; avatarUrl?: string }) => void;
  onClose: () => void;
}

export const CreateGroupModal: React.FC<CreateGroupModalProps> = ({
  isOpen,
  selfId,
  peers,
  onCreate,
  onClose,
}) => {
  const [name, setName] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | undefined>(undefined);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  const selectablePeers = useMemo(
    () =>
      peers
        .filter((p) => p.id !== selfId)
        .sort((a, b) => {
          if (a.online !== b.online) return a.online ? -1 : 1;
          return a.name.localeCompare(b.name);
        }),
    [peers, selfId]
  );

  if (!isOpen) return null;

  const toggleMember = (peerId: string) => {
    setSelectedIds((prev) =>
      prev.includes(peerId) ? prev.filter((id) => id !== peerId) : [...prev, peerId]
    );
  };

  const handleAvatarPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPhotoError(null);
    try {
      const compressed = await compressAvatarPhoto(file, 256);
      setAvatarUrl(compressed);
    } catch {
      setPhotoError('Could not load that image.');
    }
  };

  const resetForm = () => {
    setName('');
    setAvatarUrl(undefined);
    setPhotoError(null);
    setSelectedIds([]);
  };

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = name.trim();
    if (!cleaned) return;
    onCreate({
      name: cleaned,
      memberIds: [selfId, ...selectedIds],
      avatarUrl,
    });
    resetForm();
    onClose();
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.14 }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-[#0F172A]/45 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-group-title"
      onClick={handleClose}
    >
      <motion.form
        onSubmit={handleCreate}
        initial={{ opacity: 0, scale: 0.97, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
        className="w-full sm:max-w-sm max-h-[86dvh] rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#111926] border-t sm:border border-[#E5E9F0] dark:border-[#1F2D40] shadow-[0_24px_60px_rgba(15,23,42,0.18)] flex flex-col overflow-hidden pb-[env(safe-area-inset-bottom)]"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={avatarInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => void handleAvatarPick(e)}
        />

        {/* Top Header: Cancel | New Group | Create */}
        <div className="shrink-0 h-14 px-4 flex items-center justify-between gap-2 border-b border-[#E5E9F0] dark:border-[#1F2D40]">
          <button
            type="button"
            onClick={handleClose}
            className="text-sm font-medium text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] transition-colors"
          >
            Cancel
          </button>

          <h2 id="create-group-title" className="text-[15.5px] font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            New Group
          </h2>

          <button
            type="submit"
            disabled={!name.trim()}
            className="h-8 px-3.5 rounded-full bg-[#007AFF] hover:bg-[#0063D1] disabled:opacity-35 text-white text-xs font-semibold transition-colors"
          >
            Create
          </button>
        </div>

        {/* Group Profile Picture Picker + Group Name Input */}
        <div className="shrink-0 px-4 pt-3.5 pb-3 space-y-1.5">
          <div className="flex items-center gap-3">
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => avatarInputRef.current?.click()}
                className="w-12 h-12 rounded-full bg-[#EBF4FF] dark:bg-[#122944] hover:bg-[#DCEBFF] dark:hover:bg-[#1A3557] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center overflow-hidden border border-[#C5DFFF] dark:border-[#1F3A5F] transition-colors focus:outline-none focus:ring-2 focus:ring-[#007AFF]"
                aria-label="Add group profile picture"
                title="Add Group Photo"
              >
                {avatarUrl ? (
                  <img
                    src={avatarUrl}
                    alt="Group avatar preview"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Camera className="w-5 h-5" strokeWidth={1.85} />
                )}
              </button>

              {avatarUrl && (
                <button
                  type="button"
                  onClick={() => setAvatarUrl(undefined)}
                  className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-white dark:bg-[#1A2536] border border-[#E5E9F0] dark:border-[#1F2D40] text-[#475569] dark:text-[#CBD5E1] hover:text-[#0F172A] flex items-center justify-center shadow-xs"
                  aria-label="Remove group photo"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={48}
              autoFocus
              placeholder="Group name"
              className="flex-1 min-w-0 h-11 px-4 rounded-xl bg-[#EFF2F7] dark:bg-[#1A2536] border border-transparent focus:bg-white dark:focus:bg-[#111926] text-sm text-[#0F172A] dark:text-[#F1F5F9] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#007AFF] transition-colors"
            />
          </div>
          {photoError && <p className="text-[11px] text-[#D97706] pl-1">{photoError}</p>}
        </div>

        {/* Selected Member Chips */}
        {selectedIds.length > 0 && (
          <div className="shrink-0 px-4 pb-2.5 flex items-center gap-2 overflow-x-auto no-scrollbar">
            {selectedIds.map((id) => {
              const p = selectablePeers.find((item) => item.id === id);
              if (!p) return null;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => toggleMember(id)}
                  className="shrink-0 pl-1 pr-2 py-1 rounded-full bg-[#EBF4FF] dark:bg-[#122944] border border-[#C5DFFF] dark:border-[#1F3A5F] flex items-center gap-1.5 text-xs text-[#0F172A] dark:text-[#F1F5F9]"
                >
                  <PeerAvatar
                    name={p.name}
                    initials={p.initials}
                    accentColor={p.accentColor}
                    avatarUrl={p.avatarUrl}
                    size="xs"
                    ringBg="#EBF4FF"
                  />
                  <span className="max-w-[80px] truncate font-medium">{p.shortName}</span>
                  <X className="w-3 h-3 text-[#64748B] dark:text-[#94A3B8]" />
                </button>
              );
            })}
          </div>
        )}

        {/* Full User List Below */}
        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar px-2 pb-4">
          {selectablePeers.length === 0 ? (
            <p className="py-10 text-center text-xs text-[#64748B] dark:text-[#94A3B8]">
              No other users connected yet
            </p>
          ) : (
            <div className="space-y-0.5">
              {selectablePeers.map((peer) => {
                const isChecked = selectedIds.includes(peer.id);
                return (
                  <button
                    key={peer.id}
                    type="button"
                    onClick={() => toggleMember(peer.id)}
                    className={`w-full px-3 py-2.5 rounded-2xl flex items-center justify-between gap-3 transition-colors text-left ${
                      isChecked
                        ? 'bg-[#EBF4FF]/80 dark:bg-[#122944]'
                        : 'hover:bg-[#F5F7FA] dark:hover:bg-[#1A2536]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <PeerAvatar
                        name={peer.name}
                        initials={peer.initials}
                        accentColor={peer.accentColor}
                        avatarUrl={peer.avatarUrl}
                        size="sm"
                        online={peer.online}
                        ringBg="#FFFFFF"
                      />
                      <span className="text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] truncate">
                        {peer.name}
                      </span>
                    </div>

                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                        isChecked
                          ? 'bg-[#007AFF] text-white'
                          : 'border-2 border-[#CBD5E1] dark:border-[#334155] bg-transparent'
                      }`}
                    >
                      {isChecked && <Check className="w-3 h-3" strokeWidth={3} />}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </motion.form>
    </motion.div>
  );
};
