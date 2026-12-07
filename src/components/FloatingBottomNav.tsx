import React from 'react';
import { motion } from 'motion/react';
import { LayoutGrid, MessageCircle, Settings } from 'lucide-react';
import { AppTab } from '../types';

interface FloatingBottomNavProps {
  activeTab: AppTab;
  unreadChatsCount: number;
  unreadGroupsCount: number;
  onSelectTab: (tab: AppTab) => void;
}

const TABS: Array<{
  id: AppTab;
  label: string;
  icon: React.FC<{ className?: string; strokeWidth?: number }>;
}> = [
  { id: 'chats', label: 'Chats', icon: MessageCircle },
  { id: 'groups', label: 'Features', icon: LayoutGrid },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export const FloatingBottomNav: React.FC<FloatingBottomNavProps> = ({
  activeTab,
  unreadChatsCount,
  unreadGroupsCount,
  onSelectTab,
}) => {
  const getBadge = (id: AppTab) => {
    if (id === 'chats') return unreadChatsCount;
    if (id === 'groups') return unreadGroupsCount;
    return 0;
  };

  return (
    <nav
      aria-label="Primary navigation"
      className="shrink-0 z-30 bg-white/95 dark:bg-[#161B22]/95 backdrop-blur-xl border-t border-[#E6E8EC] dark:border-[#282E37] px-2 pt-1.5 pb-[max(8px,env(safe-area-inset-bottom))]"
    >
      <div className="grid grid-cols-3 items-center gap-1 max-w-md mx-auto">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          const badge = getBadge(tab.id);

          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              className={`group relative min-h-[48px] py-1 rounded-2xl flex flex-col items-center justify-center gap-0.5 transition-colors duration-150 whitespace-nowrap active:scale-[0.97] ${
                active
                  ? 'text-[#007AFF] dark:text-[#4DA3FF]'
                  : 'text-[#65676B] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#E9EDF2]'
              }`}
              aria-current={active ? 'page' : undefined}
            >
              <span className="relative w-12 h-7 rounded-full flex items-center justify-center">
                {active && (
                  <motion.span
                    layoutId="bottom-nav-active-pill"
                    transition={{ type: 'spring', stiffness: 460, damping: 36, mass: 0.7 }}
                    className="absolute inset-0 rounded-full bg-[#EBF4FF] dark:bg-[#152942]"
                    aria-hidden="true"
                  />
                )}
                <Icon
                  className="relative z-10 w-[20px] h-[20px]"
                  strokeWidth={active ? 2.1 : 1.85}
                />

                {badge > 0 && (
                  <span className="absolute -top-1 right-0.5 z-20 min-w-[17px] h-[17px] px-1 rounded-full bg-[#007AFF] text-white text-[10px] font-bold leading-none tabular-nums inline-flex items-center justify-center ring-2 ring-white dark:ring-[#161B22]">
                    {badge > 99 ? '99+' : badge}
                  </span>
                )}
              </span>

              <span
                className={`text-[11px] leading-tight tracking-[-0.01em] ${
                  active ? 'font-semibold' : 'font-medium'
                }`}
              >
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
