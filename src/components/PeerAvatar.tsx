import React from 'react';

interface PeerAvatarProps {
  name: string;
  initials: string;
  accentColor?: string;
  avatarUrl?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';
  online?: boolean;
  ringBg?: string;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<PeerAvatarProps['size']>, string> = {
  xs: 'w-7 h-7 text-[11px]',
  sm: 'w-9 h-9 text-xs',
  md: 'w-12 h-12 text-sm',
  lg: 'w-14 h-14 text-base',
  xl: 'w-20 h-20 text-xl',
  '2xl': 'w-28 h-28 text-3xl',
};

const DOT_CLASSES: Record<NonNullable<PeerAvatarProps['size']>, string> = {
  xs: 'w-2 h-2 border-[1.5px]',
  sm: 'w-2.5 h-2.5 border-2',
  md: 'w-3.5 h-3.5 border-2',
  lg: 'w-3.5 h-3.5 border-2',
  xl: 'w-4 h-4 border-2',
  '2xl': 'w-5 h-5 border-2',
};

export const PeerAvatar: React.FC<PeerAvatarProps> = ({
  name,
  initials,
  accentColor = '#007AFF',
  avatarUrl,
  size = 'md',
  online = false,
  ringBg = '#FFFFFF',
  className = '',
}) => {
  const usesDefaultSurfaceRing =
    ringBg === '#FFFFFF' || ringBg === '#F5F7FA' || ringBg === '#F4F6F9';

  return (
    <div
      className={`relative shrink-0 inline-flex items-center justify-center select-none ${className}`}
      title={name}
    >
      <div
        className={`${SIZE_CLASSES[size]} rounded-full overflow-hidden flex items-center justify-center font-semibold text-white ring-1 ring-black/[0.05] dark:ring-white/[0.08]`}
        style={{ backgroundColor: avatarUrl ? '#E2E8F0' : accentColor }}
      >
        {avatarUrl ? (
          <img
            src={avatarUrl}
            alt={name}
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
            draggable={false}
          />
        ) : (
          <span aria-hidden="true">{initials}</span>
        )}
      </div>

      {online && (
        <span
          className={`absolute bottom-0 right-0 ${DOT_CLASSES[size]} rounded-full bg-[#10B981] ${
            usesDefaultSurfaceRing ? 'border-white dark:border-[#111926]' : ''
          }`}
          style={usesDefaultSurfaceRing ? undefined : { borderColor: ringBg }}
          aria-label="Online"
        />
      )}
    </div>
  );
};
