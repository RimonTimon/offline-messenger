import React, { useState } from 'react';
import {
  ArrowLeft,
  Flashlight,
  LogOut,
  Maximize2,
  Mic,
  MicOff,
  Play,
  Plus,
  Square,
  Waves,
  X,
} from 'lucide-react';
import type { LightShowConfig, LightShowCustomPattern, LightShowMode } from '../../types';
import { LIGHT_SHOW_MODES } from './lightShowEngine';

interface LightShowViewProps {
  isHost: boolean;
  config: LightShowConfig;
  isFullscreen: boolean;
  micActive: boolean;
  torchSupported: boolean;
  currentTorchOn: boolean;
  registerDisplayNode: (node: HTMLElement | null) => (() => void) | void;
  onlinePeerCount: number;
  onBack: () => void;
  onUpdateConfig: (patch: Partial<LightShowConfig>) => void;
  onSetFullscreen: (fs: boolean) => void;
  onToggleMic: () => void;
  onLeaveActivity?: () => void;
}

const CUSTOM_PATTERNS: Array<{ id: LightShowCustomPattern; label: string }> = [
  { id: 'smooth', label: 'Smooth' },
  { id: 'pulse', label: 'Pulse' },
  { id: 'strobe', label: 'Strobe' },
  { id: 'wave', label: 'Wave' },
];

export const LightShowView: React.FC<LightShowViewProps> = ({
  isHost,
  config,
  isFullscreen,
  micActive,
  torchSupported,
  currentTorchOn,
  registerDisplayNode,
  onlinePeerCount,
  onBack,
  onUpdateConfig,
  onSetFullscreen,
  onToggleMic,
  onLeaveActivity,
}) => {
  const [showOverlayControls, setShowOverlayControls] = useState(true);

  const activeModeLabel =
    LIGHT_SHOW_MODES.find((m) => m.id === config.mode)?.label ?? 'Light Sync';

  const handleSelectMode = (mode: LightShowMode) => {
    if (!isHost) return;
    onUpdateConfig({ mode, active: config.active });
  };

  const handleColorChange = (idx: number, hex: string) => {
    if (!isHost) return;
    const next = [...config.customColors];
    next[idx] = hex;
    onUpdateConfig({ customColors: next });
  };

  const handleAddColor = () => {
    if (!isHost || config.customColors.length >= 6) return;
    const presets = ['#FF1744', '#00E5FF', '#FFEA00', '#00E676', '#D500F9', '#FF6D00'];
    const nextColor = presets[config.customColors.length % presets.length];
    onUpdateConfig({ customColors: [...config.customColors, nextColor] });
  };

  const handleRemoveColor = (idx: number) => {
    if (!isHost || config.customColors.length <= 2) return;
    onUpdateConfig({ customColors: config.customColors.filter((_, i) => i !== idx) });
  };

  // Fullscreen Concert Display Overlay
  if (isFullscreen && config.active) {
    return (
      <div
        ref={registerDisplayNode}
        onClick={() => setShowOverlayControls((v) => !v)}
        className="fixed inset-0 z-[95] flex flex-col justify-between select-none bg-[#090E17]"
        role="dialog"
        aria-modal="true"
        aria-label="Light Sync Fullscreen"
      >
        {showOverlayControls && (
          <div
            className="px-4 sm:px-5 pt-[max(16px,env(safe-area-inset-top))] pb-4 bg-gradient-to-b from-black/65 to-transparent flex items-center justify-between gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 text-white text-[13px] font-semibold tracking-tight min-w-0">
              <span className="truncate">{activeModeLabel}</span>
              {currentTorchOn && <Flashlight className="w-3.5 h-3.5 text-amber-300 shrink-0" />}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {isHost && (
                <button
                  type="button"
                  onClick={() => {
                    onUpdateConfig({ active: false });
                    onSetFullscreen(false);
                  }}
                  className="h-9 px-3.5 rounded-lg bg-red-600/90 hover:bg-red-600 text-white text-[12px] font-semibold inline-flex items-center gap-1.5 transition-colors"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>Stop</span>
                </button>
              )}
              {!isHost && onLeaveActivity && (
                <button
                  type="button"
                  onClick={() => {
                    onSetFullscreen(false);
                    onLeaveActivity();
                  }}
                  className="h-9 px-3.5 rounded-lg bg-black/55 hover:bg-red-600/90 text-white text-[12px] font-semibold inline-flex items-center gap-1.5 transition-colors"
                  aria-label="Exit Light Sync activity"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Exit</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onSetFullscreen(false)}
                className="w-9 h-9 rounded-full bg-black/45 hover:bg-black/65 text-white flex items-center justify-center transition-colors"
                aria-label="Exit fullscreen light sync"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="panel-fade-enter flex-1 flex flex-col min-h-0 min-w-0 w-full h-full bg-white dark:bg-[#161B22] overflow-x-hidden">
      {/* Clean Borderless Header */}
      <header className="shrink-0 pt-[env(safe-area-inset-top)] border-b border-[#E6E8EC] dark:border-[#282E37] bg-white/95 dark:bg-[#161B22]/95 backdrop-blur-xl">
        <div className="h-14 px-3 sm:px-6 flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="md:hidden w-10 h-10 -ml-1 rounded-full hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF] flex items-center justify-center shrink-0 transition-colors"
              aria-label="Back to Features list"
            >
              <ArrowLeft className="w-5 h-5" strokeWidth={1.85} />
            </button>
            <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[#111827] dark:text-[#E9EDF2] truncate">
              Light Sync
            </h2>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <span className="text-[12px] font-medium text-[#64748B] dark:text-[#94A3B8] tabular-nums whitespace-nowrap">
              {onlinePeerCount} {onlinePeerCount === 1 ? 'device' : 'devices'}
            </span>
            {!isHost && onLeaveActivity && (
              <button
                type="button"
                onClick={onLeaveActivity}
                className="h-9 px-2.5 rounded-xl hover:bg-[#EFF2F7] dark:hover:bg-[#1A2536] text-[#64748B] hover:text-[#DC2626] text-[12px] font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                aria-label="Exit Light Sync activity"
                title="Exit Activity"
              >
                <LogOut className="w-3.5 h-3.5" strokeWidth={1.85} />
                <span>Exit</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Scrollable Console */}
      <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden custom-scrollbar">
        {/* Full-Bleed Edge-to-Edge Live Light Canvas */}
        <div
          ref={registerDisplayNode}
          data-testid="lightshow-preview"
          data-active={config.active ? 'true' : 'false'}
          data-mode={config.mode}
          onClick={() => {
            if (config.active) onSetFullscreen(true);
          }}
          className={`relative w-full h-36 sm:h-48 bg-[#0F172A] overflow-hidden flex items-end ${
            config.active ? 'cursor-pointer' : ''
          }`}
        >
          <div className="w-full px-4 sm:px-7 py-3.5 bg-gradient-to-t from-black/75 via-black/25 to-transparent flex items-end justify-between gap-3 min-w-0">
            <div className="min-w-0">
              <p className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-white/65">
                {config.active ? 'Live Sync' : 'Standby'}
              </p>
              <div className="mt-0.5 flex items-center gap-2 text-white min-w-0">
                <span className="text-[16px] sm:text-[17px] font-semibold tracking-tight truncate">
                  {config.active ? activeModeLabel : 'Ready'}
                </span>
                {config.active && config.torchEnabled && (
                  <Flashlight
                    className={`w-4 h-4 shrink-0 ${currentTorchOn ? 'text-amber-300' : 'text-white/40'}`}
                  />
                )}
              </div>
            </div>

            {config.active && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSetFullscreen(true);
                }}
                className="h-9 px-3 rounded-lg bg-white/15 hover:bg-white/25 backdrop-blur-sm text-white text-[12px] font-semibold inline-flex items-center gap-1.5 transition-colors shrink-0 whitespace-nowrap"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                <span>Fullscreen</span>
              </button>
            )}
          </div>
        </div>

        <div className="max-w-2xl mx-auto w-full min-w-0 px-4 sm:px-7 pb-[max(24px,env(safe-area-inset-bottom))]">
          {/* Primary Action Strip */}
          <div className="py-4 border-b border-[#E2E8F0]">
            {isHost ? (
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={() => onUpdateConfig({ active: !config.active })}
                  className={`flex-1 min-w-0 h-11 rounded-xl text-[13.5px] font-semibold inline-flex items-center justify-center gap-2 transition-all active:scale-[0.99] ${
                    config.active
                      ? 'bg-[#EF4444] hover:bg-[#DC2626] text-white'
                      : 'bg-[#007AFF] hover:bg-[#0063D1] text-white shadow-[0_4px_12px_rgba(0,122,255,0.22)]'
                  }`}
                >
                  {config.active ? (
                    <>
                      <Square className="w-3.5 h-3.5 fill-current shrink-0" />
                      <span>Stop Light Sync</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5 fill-current shrink-0" />
                      <span>Start Light Sync</span>
                    </>
                  )}
                </button>

                {config.active && (
                  <button
                    type="button"
                    onClick={() => onSetFullscreen(true)}
                    className="h-11 px-3.5 rounded-xl hover:bg-[#F1F5F9] text-[#0F172A] text-[13px] font-semibold inline-flex items-center gap-1.5 transition-colors shrink-0 whitespace-nowrap"
                  >
                    <Maximize2 className="w-4 h-4 text-[#64748B]" />
                    <span>Full</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3 py-0.5 min-w-0">
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-[#0F172A] truncate">
                    {config.active ? 'Synced with Host' : 'Waiting for Host'}
                  </p>
                  <p className="text-[12px] text-[#64748B] mt-0.5 truncate">
                    {config.active ? 'Tap Fullscreen to light up display' : 'Host controls mode & timing'}
                  </p>
                </div>
                {config.active && (
                  <button
                    type="button"
                    onClick={() => onSetFullscreen(true)}
                    className="h-10 px-3.5 rounded-xl bg-[#007AFF] hover:bg-[#0063D1] text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap transition-colors"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                    <span>Fullscreen</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Borderless Mode Selector Grid */}
          <section className="py-4 border-b border-[#E6E8EC] dark:border-[#282E37]">
            <p className="text-[12.5px] font-semibold text-[#65676B] dark:text-[#9CA3AF] mb-2.5">
              Mode
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              {LIGHT_SHOW_MODES.map((m) => {
                const selected = config.mode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={!isHost}
                    onClick={() => handleSelectMode(m.id)}
                    className={`min-w-0 rounded-xl px-3 py-2.5 text-left transition-colors disabled:opacity-80 ${
                      selected
                        ? 'bg-[#F1F5F9] text-[#0F172A]'
                        : 'bg-transparent hover:bg-[#F8FAFC] text-[#64748B] hover:text-[#0F172A]'
                    }`}
                  >
                    <span
                      className={`block h-1.5 rounded-full mb-2 transition-all ${
                        selected ? 'w-full opacity-100' : 'w-7 opacity-75'
                      }`}
                      style={{ background: m.swatch }}
                      aria-hidden="true"
                    />
                    <span className={`block text-[12.5px] leading-tight truncate ${selected ? 'font-semibold' : 'font-medium'}`}>
                      {m.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Borderless Hairline Parameter Rows (Host only) */}
          {isHost && (
            <section className="divide-y divide-[#E2E8F0]">
              {/* Speed */}
              <div className="py-3.5 flex items-center justify-between gap-3 sm:gap-4 min-w-0">
                <span className="text-[13px] font-medium text-[#0F172A] shrink-0">Speed</span>
                <input
                  type="range"
                  min={1}
                  max={10}
                  step={1}
                  value={config.speed}
                  onChange={(e) => onUpdateConfig({ speed: Number(e.target.value) })}
                  aria-label="Effect speed"
                  className="flex-1 min-w-0 max-w-[240px] h-1.5 accent-[#007AFF] cursor-pointer"
                />
                <span className="text-[13px] font-semibold text-[#0F172A] tabular-nums w-6 text-right shrink-0">
                  {config.speed}
                </span>
              </div>

              {/* Back Torch */}
              <div className="py-3.5 flex items-center justify-between gap-3 min-w-0">
                <div className="flex items-center gap-2 text-[13px] font-medium text-[#0F172A] min-w-0">
                  <Flashlight className="w-4 h-4 text-[#64748B] shrink-0" />
                  <span className="truncate">Rear Flash</span>
                  {config.active && config.torchEnabled && !torchSupported && (
                    <span className="text-[11px] font-normal text-[#94A3B8] shrink-0">· Screen only</span>
                  )}
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={config.torchEnabled}
                  aria-label="Toggle back torch"
                  onClick={() => onUpdateConfig({ torchEnabled: !config.torchEnabled })}
                  className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                    config.torchEnabled ? 'bg-[#007AFF]' : 'bg-[#CBD5E1] dark:bg-[#334155]'
                  }`}
                >
                  <span
                    className={`block w-5 h-5 rounded-full bg-white preserve-white shadow-xs transition-transform ${
                      config.torchEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {/* Wave Sync */}
              <div className="py-3.5 flex items-center justify-between gap-3 min-w-0">
                <div className="flex items-center gap-2 text-[13px] font-medium text-[#0F172A] dark:text-[#F1F5F9] min-w-0">
                  <Waves className="w-4 h-4 text-[#64748B] shrink-0" />
                  <span className="truncate">Stadium Wave</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={config.waveSync}
                  aria-label="Toggle stadium wave"
                  onClick={() => onUpdateConfig({ waveSync: !config.waveSync })}
                  className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                    config.waveSync ? 'bg-[#007AFF]' : 'bg-[#CBD5E1] dark:bg-[#334155]'
                  }`}
                >
                  <span
                    className={`block w-5 h-5 rounded-full bg-white preserve-white shadow-xs transition-transform ${
                      config.waveSync ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {/* Music Reactive Mic Trigger */}
              {config.mode === 'music' && (
                <div className="py-3.5 flex items-center justify-between gap-3 min-w-0">
                  <div className="flex items-center gap-2 text-[13px] font-medium text-[#0F172A] min-w-0">
                    {micActive ? (
                      <Mic className="w-4 h-4 text-[#059669] shrink-0" />
                    ) : (
                      <MicOff className="w-4 h-4 text-[#64748B] shrink-0" />
                    )}
                    <span className="truncate">Live Mic</span>
                  </div>
                  <button
                    type="button"
                    onClick={onToggleMic}
                    className={`h-9 px-3.5 rounded-lg text-[12px] font-semibold transition-colors shrink-0 whitespace-nowrap ${
                      micActive
                        ? 'bg-[#059669] text-white'
                        : 'bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#0F172A]'
                    }`}
                  >
                    {micActive ? 'Listening' : 'Use Mic'}
                  </button>
                </div>
              )}

              {/* Custom Palette & Pattern Controls */}
              {config.mode === 'custom' && (
                <div className="py-3.5 space-y-3.5">
                  <div className="flex items-center justify-between gap-3 min-w-0">
                    <span className="text-[13px] font-medium text-[#0F172A] shrink-0">Palette</span>
                    <div className="flex items-center gap-2 flex-wrap justify-end">
                      {config.customColors.map((hex, idx) => (
                        <div key={`${idx}-${hex}`} className="relative flex items-center">
                          <input
                            type="color"
                            value={hex}
                            onChange={(e) => handleColorChange(idx, e.target.value)}
                            aria-label={`Custom color ${idx + 1}`}
                            className="w-8 h-8 rounded-full cursor-pointer border-0 p-0 overflow-hidden bg-transparent"
                          />
                          {config.customColors.length > 2 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveColor(idx)}
                              className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-slate-900 text-white flex items-center justify-center"
                              aria-label={`Remove color ${idx + 1}`}
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          )}
                        </div>
                      ))}
                      {config.customColors.length < 6 && (
                        <button
                          type="button"
                          onClick={handleAddColor}
                          className="w-8 h-8 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#334155] flex items-center justify-center transition-colors"
                          aria-label="Add custom color"
                        >
                          <Plus className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-4 gap-1.5">
                    {CUSTOM_PATTERNS.map((p) => {
                      const active = config.customPattern === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => onUpdateConfig({ customPattern: p.id })}
                          className={`h-9 rounded-lg text-[12.5px] font-semibold transition-colors ${
                            active
                              ? 'bg-[#007AFF] text-white'
                              : 'hover:bg-[#F0F2F5] dark:hover:bg-[#21262D] text-[#65676B] dark:text-[#9CA3AF]'
                          }`}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
