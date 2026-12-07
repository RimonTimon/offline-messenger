import React from 'react';
import { Video, X } from 'lucide-react';
import type { GroupCallRoomSnapshot } from '../../types';

interface GroupCallBannerProps {
  invite: GroupCallRoomSnapshot;
  isJoining: boolean;
  onJoin: () => void;
  onDismiss: () => void;
}

/**
 * Minimal floating dark-glass notification bar alerting peers when someone starts a group call.
 */
export const GroupCallBanner: React.FC<GroupCallBannerProps> = ({
  invite,
  isJoining,
  onJoin,
  onDismiss,
}) => {
  const count = invite.participants.length;

  return (
    <div
      role="alert"
      className="fixed top-[max(12px,env(safe-area-inset-top))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-24px)] max-w-md rounded-full bg-[#141416]/95 backdrop-blur-2xl text-white border border-white/[0.1] shadow-[0_16px_44px_rgba(0,0,0,0.45)] pl-2.5 pr-2 py-2 flex items-center justify-between gap-2.5"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="w-9 h-9 rounded-full bg-[#007AFF] text-white flex items-center justify-center shrink-0">
          <Video className="w-4 h-4" strokeWidth={2} />
        </div>
        <div className="min-w-0">
          <p className="text-[13px] font-semibold text-white truncate leading-tight">
            {invite.groupName}
          </p>
          <p className="text-[11.5px] text-white/60 truncate tabular-nums leading-tight mt-0.5">
            {invite.startedByName} · {count} in call
          </p>
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          disabled={isJoining}
          onClick={onJoin}
          className="h-9 px-4 rounded-full bg-[#007AFF] hover:bg-[#0063D1] active:scale-95 disabled:opacity-50 text-white text-xs font-semibold transition-all whitespace-nowrap"
        >
          {isJoining ? 'Joining...' : 'Join'}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="w-9 h-9 rounded-full hover:bg-white/10 active:bg-white/15 text-white/60 hover:text-white flex items-center justify-center transition-colors shrink-0"
          aria-label="Dismiss call notification"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
