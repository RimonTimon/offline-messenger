import React from 'react';

export type SignalBars = 0 | 1 | 2 | 3 | 4;

export function latencyToBars(
  latencyMs: number | null | undefined,
  connected = true,
  packetLossPct = 0
): SignalBars {
  if (!connected) return 0;
  if (latencyMs === null || latencyMs === undefined || !Number.isFinite(latencyMs)) {
    return 3;
  }
  let bars: SignalBars;
  if (latencyMs < 35) bars = 4;
  else if (latencyMs < 100) bars = 3;
  else if (latencyMs < 220) bars = 2;
  else bars = 1;

  if (packetLossPct >= 8 && bars > 1) {
    bars = (bars - 1) as SignalBars;
  }
  return bars;
}

interface LiveSignalIndicatorProps {
  bars: SignalBars;
  latencyMs?: number | null;
  connected?: boolean;
  compact?: boolean;
  surface?: 'header' | 'overlay';
  className?: string;
}

const BAR_HEIGHTS = [4, 7, 10, 13];

export const LiveSignalIndicator: React.FC<LiveSignalIndicatorProps> = ({
  bars,
  latencyMs,
  connected = true,
  compact = false,
  surface = 'header',
  className = '',
}) => {
  const effectiveBars: SignalBars = connected ? bars : 0;
  const isOverlay = surface === 'overlay';

  const activeColor = isOverlay
    ? effectiveBars >= 3
      ? 'bg-emerald-400'
      : effectiveBars === 2
        ? 'bg-amber-400'
        : effectiveBars === 1
          ? 'bg-red-400'
          : 'bg-slate-600'
    : effectiveBars >= 3
      ? 'bg-[#059669]'
      : effectiveBars === 2
        ? 'bg-[#D97706]'
        : effectiveBars === 1
          ? 'bg-[#DC2626]'
          : 'bg-[#CBD5E1]';

  const unlitColor = isOverlay ? 'bg-white/20' : 'bg-[#CBD5E1]';

  const textColor = isOverlay
    ? effectiveBars >= 3
      ? 'text-emerald-400'
      : effectiveBars === 2
        ? 'text-amber-300'
        : effectiveBars === 1
          ? 'text-red-400'
          : 'text-slate-400'
    : effectiveBars >= 3
      ? 'text-[#047857]'
      : effectiveBars === 2
        ? 'text-[#B45309]'
        : effectiveBars === 1
          ? 'text-[#DC2626]'
          : 'text-[#64748B]';

  const label = !connected
    ? 'Offline'
    : typeof latencyMs === 'number' && Number.isFinite(latencyMs)
      ? `${Math.max(1, Math.round(latencyMs))}ms`
      : effectiveBars >= 3
        ? 'Good'
        : effectiveBars === 2
          ? 'Fair'
          : 'Weak';

  const containerStyle = isOverlay
    ? 'px-2 py-1 rounded-full bg-black/55 backdrop-blur-md border border-white/10'
    : 'px-1.5 py-0.5';

  return (
    <div
      className={`inline-flex items-center gap-1.5 shrink-0 select-none ${containerStyle} ${className}`}
      title={connected ? `Signal: ${effectiveBars}/4 (${label})` : 'Disconnected'}
      aria-label={connected ? `Signal strength ${effectiveBars} of 4, ${label}` : 'Offline'}
    >
      <span className="inline-flex items-end gap-[2px] h-[13px]" aria-hidden="true">
        {BAR_HEIGHTS.map((height, idx) => {
          const isLit = idx < effectiveBars;
          return (
            <span
              key={height}
              style={{ height: `${height}px` }}
              className={`w-[2.5px] rounded-full transition-colors duration-200 ${
                isLit ? activeColor : unlitColor
              }`}
            />
          );
        })}
      </span>
      {!compact && (
        <span className={`text-[10.5px] font-semibold tabular-nums leading-none ${textColor}`}>
          {label}
        </span>
      )}
    </div>
  );
};
