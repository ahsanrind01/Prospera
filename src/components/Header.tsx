import React from 'react';
import {
  Settings as SettingsIcon,
  CheckCircle2,
  Inbox,
  Plus,
  Leaf,
  Activity,
  Sun,
  Moon,
  WifiOff,
} from 'lucide-react';
import { LeadRecord, RunRecord } from '../types';
import { APPROVED_OR_LATER, inStage, NEEDS_YOU } from '../lib/boardFilters';

interface HeaderProps {
  leads: LeadRecord[];
  activeRun: RunRecord | null;
  isRunActive?: boolean;
  liveUpdatesLost?: boolean;
  theme?: 'light' | 'dark';
  onToggleTheme?: () => void;
  onOpenSettings: () => void;
  /** Show the leads of one stage, from all searches. */
  onShowStage?: (stage: string) => void;
  onNewSearch: () => void;
  onGoHome?: () => void;
  onOpenActivityDrawer?: () => void;
  onCancelRun?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  leads,
  activeRun,
  isRunActive,
  liveUpdatesLost,
  theme = 'light',
  onToggleTheme,
  onOpenSettings,
  onShowStage,
  onNewSearch,
  onGoHome,
  onOpenActivityDrawer,
  onCancelRun,
}) => {
  // Each number is what a click on it shows.
  const waiting = leads.filter((lead) => inStage(lead.status, NEEDS_YOU)).length;
  const approved = leads.filter((lead) => inStage(lead.status, APPROVED_OR_LATER)).length;

  return (
    <header className="sticky top-0 z-40 bg-[#FAF8F4]/90 backdrop-blur-md border-b border-[#E6E0D4]" id="header-root">
      <div className="max-w-[1760px] mx-auto px-5 sm:px-8">
        <div className="flex items-center justify-between h-[68px]">
          {/* Brand Identity */}
          <button type="button" className="flex items-center gap-3 cursor-pointer text-left rounded-xl" onClick={onGoHome || onNewSearch} title="Go to your leads">
            <div className="h-9 w-9 rounded-full bg-[#E9F0E9] border border-[#CDDCC9] flex items-center justify-center text-[#5B7F63]">
              <Leaf className="h-4 w-4" strokeWidth={1.75} />
            </div>
            <div>
              <div className="flex items-baseline gap-2">
                <span className="text-[17px] font-serif font-medium tracking-tight text-[#2C2924]">
                  Prospera
                </span>
                <span className="hidden sm:inline text-[12px] text-[#736B60] font-sans">
                  lead research
                </span>
              </div>
            </div>
          </button>

          <div className="hidden md:flex items-center divide-x divide-[#E6E0D4] dark:divide-[#30363d] border border-[#E6E0D4] rounded-full px-1">
            <button
              type="button"
              onClick={() => onShowStage?.(NEEDS_YOU)}
              className="flex items-center gap-1.5 pl-3 pr-3.5 py-1.5 rounded-l-full text-[12px] text-[#58524A] hover:bg-[#F4F1EA] transition-colors cursor-pointer"
              title="Emails to approve, businesses to contact by hand and open questions, from all searches"
            >
              <Inbox className="h-3.5 w-3.5 text-[#A8763F]" strokeWidth={1.75} />
              <span><strong className="font-semibold text-[#2C2924]">{waiting}</strong> {waiting === 1 ? 'needs' : 'need'} you</span>
            </button>

            <button
              type="button"
              onClick={() => onShowStage?.(APPROVED_OR_LATER)}
              className="flex items-center gap-1.5 pl-3 pr-3.5 py-1.5 rounded-r-full text-[12px] text-[#58524A] hover:bg-[#F4F1EA] transition-colors cursor-pointer"
              title="Leads that you approved or contacted, from all searches"
            >
              <CheckCircle2 className="h-3.5 w-3.5 text-[#5B7F63]" strokeWidth={1.75} />
              <span><strong className="font-semibold text-[#2C2924]">{approved}</strong> approved or contacted</span>
            </button>
          </div>

          {/* Action buttons */}
          <div className="flex items-center gap-2">
            {liveUpdatesLost && (
              <span role="status" className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[12px] font-medium bg-[#F6ECDC] border border-[#E6D3B2] text-[#8a6431]" title="Live updates stopped. Trying to reconnect every few seconds.">
                <WifiOff className="h-3.5 w-3.5" /> <span className="hidden lg:inline">Reconnecting…</span>
              </span>
            )}
            {onOpenActivityDrawer && (
              <button
                id="header-activity-drawer-btn"
                onClick={onOpenActivityDrawer}
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-1.5 rounded-full text-[12.5px] font-medium bg-white border border-[#E6E0D4] text-[#58524A] hover:bg-[#F4F1EA] transition-colors cursor-pointer"
                title="See what Prospera is doing, step by step"
                aria-label="Open activity"
              >
                <Activity className="h-3.5 w-3.5 text-[#5C7690]" />
                <span className="hidden sm:inline">Activity</span>
                {isRunActive && <span className="h-2 w-2 rounded-full bg-[#5B7F63] pulse-dot" aria-hidden="true" />}
              </button>
            )}

            {activeRun?.status === 'running' && onCancelRun && (
              <button
                onClick={onCancelRun}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-medium bg-[#FFF4F1] border border-[#E7B8B0] text-[#9A493D] hover:bg-[#F9DDD8] transition-colors"
                title="Stop the search that is running"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[#C45D50]" /> <span className="hidden sm:inline">Stop search</span><span className="sm:hidden">Stop</span>
              </button>
            )}

            <button
              id="header-new-search-btn"
              onClick={onNewSearch}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[13px] font-medium bg-[#5B7F63] hover:bg-[#4B6B53] text-white transition-colors"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={2} />
              <span className="hidden sm:inline">New search</span><span className="sm:hidden">New</span>
            </button>

            {onToggleTheme && (
              <button
                id="header-theme-toggle-btn"
                onClick={onToggleTheme}
                className="p-2 rounded-full text-[#736B60] hover:text-[#2C2924] hover:bg-[#F4F1EA] transition-colors cursor-pointer"
                title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              >
                {theme === 'dark' ? (
                  <Sun className="h-4 w-4 text-[#F59E0B]" strokeWidth={2} />
                ) : (
                  <Moon className="h-4 w-4 text-[#5C7690]" strokeWidth={2} />
                )}
              </button>
            )}

            <button
              id="header-settings-btn"
              onClick={onOpenSettings}
              className="p-2 rounded-full text-[#736B60] hover:text-[#2C2924] hover:bg-[#F4F1EA] transition-colors"
              title="Settings and tools"
              aria-label="Settings and tools"
            >
              <SettingsIcon className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>
        </div>
      </div>
    </header>
  );
};
