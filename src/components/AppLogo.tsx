import React, { useId } from 'react';

interface AppLogoProps {
  size?: number;
  className?: string;
}

/**
 * Official brand logo for letter:
 * a cyan-to-ocean-blue rounded play-triangle containing a crisp white chat bubble with three dots.
 * Shares identical vector geometry with /public/icon.svg and the native Android adaptive icon & splash screen.
 */
export const AppLogo: React.FC<AppLogoProps> = ({ size = 40, className = '' }) => {
  const uid = useId().replace(/:/g, '');
  const gradId = `letter-brand-grad-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`shrink-0 ${className}`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="12" y1="5" x2="18" y2="43" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3BD3D3" />
          <stop offset="50%" stopColor="#1399D3" />
          <stop offset="100%" stopColor="#0267B8" />
        </linearGradient>
      </defs>
      <g transform="translate(1.8 0)">
        <path
          d="M8 10.7C8 5.94 10.98 4.22 15.1 6.6L38.14 19.9C42.26 22.28 42.26 25.72 38.14 28.1L15.1 41.4C10.98 43.78 8 42.06 8 37.3V10.7Z"
          fill={`url(#${gradId})`}
        />
        <path
          d="M15.2 17.2H26.8C28.24 17.2 29.4 18.36 29.4 19.8V26.2C29.4 27.64 28.24 28.8 26.8 28.8H17.2L12.6 32.6V19.8C12.6 18.36 13.76 17.2 15.2 17.2Z"
          fill="#FFFFFF"
        />
        <circle cx="16.8" cy="23" r="1.45" fill={`url(#${gradId})`} />
        <circle cx="21" cy="23" r="1.45" fill={`url(#${gradId})`} />
        <circle cx="25.2" cy="23" r="1.45" fill={`url(#${gradId})`} />
      </g>
    </svg>
  );
};
