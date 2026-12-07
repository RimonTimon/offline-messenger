import React, { useMemo, useState } from 'react';
import { Check, Forward, Search, Send, Users, X } from 'lucide-react';
import type { GroupRoom, Peer, VoiceNote } from '../types';
import { PeerAvatar } from './PeerAvatar';
import { OpenLoungeIcon } from './OpenLoungeIcon';
import { triggerNativeHaptic } from '../services/localServerBridge';

export interface ForwardablePayload {
  text?: string;
  imageDataUrl?: string;
  imageName?: string;
  voiceNote?: VoiceNote;
}

interface ForwardMessageModalProps {
  payload: ForwardablePayload | null;
  peers: Peer[];
  groups: GroupRoom[];
  defaultGroupId?: string;
  onForwardToPeer: (peerId: string, payload: ForwardablePayload) => void;
  onForwardToGroup: (groupId: string, payload: ForwardablePayload) => void;
  onClose: () => void;
}

export const ForwardMessageModal: React.FC<ForwardMessageModalProps> = ({
  payload,
  peers,
  groups,
  defaultGroupId = 'group-broadcast',
  onForwardToPeer,
  onForwardToGroup,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [sentTargets, setSentTargets] = useState<Record<string, boolean>>({});

  const normalized = query.trim().toLowerCase();

  const filteredGroups = useMemo(() => {
    if (!normalized) return groups;
    return groups.filter((g) => g.name.toLowerCase().includes(normalized));
  }, [groups, normalized]);

  const filteredPeers = useMemo(() => {
    if (!normalized) return peers;
    return peers.filter((p) => p.name.toLowerCase().includes(normalized));
  }, [peers, normalized]);

  if (!payload) return null;

  const previewText = payload.text?.trim()
    ? payload.text.trim()
    : payload.imageDataUrl
      ? 'Photo'
      : payload.voiceNote
        ? 'Voice message'
        : 'Message';

  const handleSendToGroup = (groupId: string) => {
    if (sentTargets[`g:${groupId}`]) return;
    void triggerNativeHaptic('light');
    onForwardToGroup(groupId, payload);
    setSentTargets((prev) => ({ ...prev, [`g:${groupId}`]: true }));
  };

  const handleSendToPeer = (peerId: string) => {
    if (sentTargets[`p:${peerId}`]) return;
    void triggerNativeHaptic('light');
    onForwardToPeer(peerId, payload);
    setSentTargets((prev) => ({ ...prev, [`p:${peerId}`]: true }));
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md bg-white dark:bg-[#111926] rounded-t-3xl sm:rounded-3xl shadow-2xl border-t sm:border border-[#E5E9F0] dark:border-[#1F2D40] overflow-hidden flex flex-col max-h-[82dvh] pb-[env(safe-area-inset-bottom)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1 rounded-full bg-[#CBD5E1] dark:bg-[#334155] mx-auto mt-2.5 sm:hidden" />

        <div className="px-4 py-3.5 border-b border-[#E5E9F0] dark:border-[#1F2D40] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[#EBF4FF] dark:bg-[#122944] text-[#007AFF] dark:text-[#4DA3FF] flex items-center justify-center shrink-0">
              <Forward className="w-4 h-4" strokeWidth={1.85} />
            </div>
            <h3 className="text-[15.5px] font-semibold text-[#0F172A] dark:text-[#F1F5F9] truncate">Forward to</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-full hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] text-[#64748B] dark:text-[#94A3B8] flex items-center justify-center transition-colors"
            aria-label="Close forward modal"
          >
            <X className="w-4 h-4" strokeWidth={1.85} />
          </button>
        </div>

        {/* Forward preview snippet */}
        <div className="px-4 py-2.5 bg-[#F5F7FA] dark:bg-[#0B111A] border-b border-[#E5E9F0] dark:border-[#1F2D40] shrink-0">
          <p className="text-xs text-[#475569] dark:text-[#94A3B8] truncate">{previewText}</p>
        </div>

        {/* Search */}
        <div className="px-4 py-2.5 border-b border-[#F0F3F7] dark:border-[#1F2D40]/70 shrink-0">
          <div className="relative flex items-center">
            <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 pointer-events-none" strokeWidth={1.85} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search chats or groups"
              className="w-full h-10 pl-9 pr-3 rounded-xl bg-[#EFF2F7] dark:bg-[#1A2536] text-sm text-[#0F172A] dark:text-[#F1F5F9] placeholder:text-[#94A3B8] focus:bg-white dark:focus:bg-[#111926] focus:outline-none focus:ring-1 focus:ring-[#007AFF] transition-colors"
            />
          </div>
        </div>

        {/* Targets list */}
        <div className="flex-1 overflow-y-auto custom-scrollbar divide-y divide-[#F0F3F7] dark:divide-[#1F2D40]/60">
          {filteredGroups.map((group) => {
            const isSent = Boolean(sentTargets[`g:${group.id}`]);
            return (
              <div
                key={group.id}
                className="px-4 py-2.5 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  {group.id === defaultGroupId && !group.avatarUrl ? (
                    <OpenLoungeIcon size="sm" />
                  ) : (
                    <div
                      className="w-9 h-9 rounded-full shrink-0 flex items-center justify-center text-white overflow-hidden"
                      style={{ backgroundColor: group.accentColor }}
                    >
                      {group.avatarUrl ? (
                        <img
                          src={group.avatarUrl}
                          alt={group.name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Users className="w-4 h-4" strokeWidth={1.85} />
                      )}
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9] truncate">{group.name}</p>
                    <p className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate">Group</p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={isSent}
                  onClick={() => handleSendToGroup(group.id)}
                  className={`h-8 px-3.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors whitespace-nowrap ${
                    isSent
                      ? 'bg-[#EBF4FF] dark:bg-[#122944] text-[#007AFF] dark:text-[#4DA3FF]'
                      : 'bg-[#007AFF] hover:bg-[#0063D1] text-white active:scale-95'
                  }`}
                >
                  {isSent ? (
                    <>
                      <Check className="w-3.5 h-3.5" strokeWidth={2.2} />
                      <span>Sent</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-3 h-3" strokeWidth={2} />
                      <span>Send</span>
                    </>
                  )}
                </button>
              </div>
            );
          })}

          {filteredPeers.map((peer) => {
            const isSent = Boolean(sentTargets[`p:${peer.id}`]);
            return (
              <div
                key={peer.id}
                className="px-4 py-2.5 flex items-center justify-between gap-3"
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
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9] truncate">{peer.name}</p>
                    <p className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate">
                      {peer.online ? 'Active now' : peer.lastSeen}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={isSent}
                  onClick={() => handleSendToPeer(peer.id)}
                  className={`h-8 px-3.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors whitespace-nowrap ${
                    isSent
                      ? 'bg-[#EBF4FF] dark:bg-[#122944] text-[#007AFF] dark:text-[#4DA3FF]'
                      : 'bg-[#007AFF] hover:bg-[#0063D1] text-white active:scale-95'
                  }`}
                >
                  {isSent ? (
                    <>
                      <Check className="w-3.5 h-3.5" strokeWidth={2.2} />
                      <span>Sent</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-3 h-3" strokeWidth={2} />
                      <span>Send</span>
                    </>
                  )}
                </button>
              </div>
            );
          })}

          {filteredGroups.length === 0 && filteredPeers.length === 0 && (
            <div className="py-10 text-center text-sm text-[#64748B] dark:text-[#94A3B8]">No matching chats</div>
          )}
        </div>
      </div>
    </div>
  );
};
