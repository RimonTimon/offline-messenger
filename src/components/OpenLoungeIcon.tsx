import React from 'react';
import { UsersRound } from 'lucide-react';

interface OpenLoungeIconProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<OpenLoungeIconProps['size']>, string> = {
  xs: 'w-7 h-7',
  sm: 'w-9 h-9',
  md: 'w-12 h-12',
  lg: 'w-14 h-14',
};

const ICON_SIZES: Record<NonNullable<OpenLoungeIconProps['size']>, string> = {
  xs: 'w-3.5 h-3.5',
  sm: 'w-[18px] h-[18px]',
  md: 'w-[22px] h-[22px]',
  lg: 'w-6 h-6',
};

/**
 * Unified brand-tinted group icon for Hangout.
 */
export const OpenLoungeIcon: React.FC<OpenLoungeIconProps> = ({
  size = 'md',
  className = '',
}) => {
  return (
    <div
      className={`rounded-full shrink-0 flex items-center justify-center bg-[#EBF4FF] dark:bg-[#122944] text-[#007AFF] dark:text-[#4DA3FF] overflow-hidden ring-1 ring-[#C5DFFF] dark:ring-[#1E3E66] ${SIZE_CLASSES[size]} ${className}`}
      aria-hidden="true"
    >
      <UsersRound className={ICON_SIZES[size]} strokeWidth={1.85} />
    </div>
  );
};
