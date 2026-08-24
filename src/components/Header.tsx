import React from 'react';
import {
  Settings as SettingsIcon,
  CheckCircle2,
  Scale,
  Inbox,
  Plus,
  Leaf,
  TrendingUp,
  Activity,
  Sun,
  Moon,
} from 'lucide-react';
import { LeadRecord, RunRecord } from '../types';

interface HeaderProps {
  runs: RunRecord[];
  leads: LeadRecord[];
  activeRun: RunRecord | null;
  sseConnected: boolean;
  theme?: 'light' | 'dark';
  onToggleTheme?: () => void;
  onOpenSettings: () => void;
  onOpenDashboard?: () => void;
  onOpenReviewQueue?: () => void;
  onOpenScoreChanges?: () => void;
  onOpenOperatorConsole?: () => void;
  onNewSearch: () => void;
  onOpenActivityDrawer?: () => void;
  onCancelRun?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  runs,
  leads,
  activeRun,
  sseConnected,
  theme = 'light',
  onToggleTheme,
  onOpenSettings,
  onOpenDashboard,
  onOpenReviewQueue,
  onOpenScoreChanges,
  onOpenOperatorConsole,
  onNewSearch,
  onOpenActivityDrawer,
  onCancelRun,
}) => {
  const awaitingCount = leads.filter((l) => l.status === 'awaiting_approval').length;
  const approvedCount = leads.filter((l) => l.status === 'approved' || l.status === 'sent').length;
  const disagreementsCount = leads.filter((l) => l.arbiter && !l.arbiter.agrees).length;
  const discoveredCount = runs.reduce((total, run) => total + (run.rawCandidatesDiscovered || run.totalLeadsFound || 0), 0) || leads.length;

  return (
    <header className="sticky top-0 z-40 bg-[#FAF8F4]/90 backdrop-blur-md border-b border-[#E6E0D4]" id="header-root">
      <div className="max-w-[1760px] mx-auto px-5 sm:px-8">
        <div className="flex items-center justify-between h-[68px]">
          {/* Brand Identity */}
          <div className="flex items-center gap-3 cursor-pointer group" onClick={onNewSearch}>
            <div className="h-9 w-9 rounded-full bg-[#E9F0E9] border border-[#CDDCC9] flex items-center justify-center text-[#5B7F63]">
              <Leaf className="h-4 w-4" strokeWidth={1.75} />
            </div>
            <div>
              <div className="flex items-baseline gap-2">
                <span className="text-[17px] font-serif font-medium tracking-tight text-[#2C2924]">
                  Prospera
                </span>
                <span className="hidden sm:inline text-[11px] text-[#8C8478] font-sans">
                  lead research
                </span>
              </div>
            </div>
          </div>

          {/* Quiet metrics — no color-per-metric shouting */}
          <div className="hidden md:flex items-center divide-x divide-[#E6E0D4] border border-[#E6E0D4] rounded-full px-1">
            <div className="flex items-center gap-2 pl-3.5 pr-3 py-1.5" title="Live connection status">
              <span className="relative flex h-1.5 w-1.5">
                <span className={`h-1.5 w-1.5 rounded-full ${sseConnected ? 'bg-[#5B7F63] pulse-dot' : 'bg-[#A8763F]'}`}></span>
              </span>
              <span className="text-[12px] text-[#58524A]">
                {activeRun?.status === 'running' ? 'Running' : sseConnected ? 'Connected' : 'Connecting…'}
              </span>
            </div>

            <button type="button" onClick={onOpenScoreChanges} className="flex items-center gap-1.5 px-3 py-1.5 text-[12px] text-[#58524A] hover:bg-[#F4F1EA] transition-colors" title="Open leads with score changes">
              <Scale className="h-3.5 w-3.5 text-[#7A6683]" strokeWidth={1.75} />
              <span><strong className="font-semibold text-[#2C2924]">{disagreementsCount}</strong> score changes</span>
            </button>

            <button type="button" onClick={onOpenReviewQueue} className="flex items-center gap-1.5 px-3 py-1.5 text-[12px] text-[#58524A] hover:bg-[#F4F1EA] transition-colors" title="Open leads awaiting your approval">
              <Inbox className="h-3.5 w-3.5 text-[#A8763F]" strokeWidth={1.75} />
              <span><strong className="font-semibold text-[#2C2924]">{awaitingCount}</strong> to review</span>
            </button>

            <div className="flex items-center gap-1.5 pl-3 pr-3.5 py-1.5 text-[12px] text-[#58524A]" title="Approved and sent">
              <CheckCircle2 className="h-3.5 w-3.5 text-[#5B7F63]" strokeWidth={1.75} />
              <span><strong className="font-semibold text-[#2C2924]">{approvedCount}</strong> approved</span>
            </div>

            <div className="flex items-center gap-1.5 px-3 py-1.5 text-[12px] text-[#58524A]" title="Saved searches and candidates discovered">
              <span className="text-[#5C7690]">⌕</span>
              <span><strong className="font-semibold text-[#2C2924]">{runs.length}</strong> searches · <strong className="font-semibold text-[#2C2924]">{discoveredCount}</strong> found</span>
            </div>
          </div>

          {/* Action buttons */}
          <div className="flex items-center gap-2">
            {onOpenOperatorConsole && (
              <button
                id="header-operator-console-btn"
                onClick={onOpenOperatorConsole}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[12.5px] font-semibold bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 transition-colors"
                title="Operator Console"
              >
                <Activity className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>Console</span>
              </button>
            )}
            {onOpenActivityDrawer && (
              <button
                id="header-activity-drawer-btn"
                onClick={onOpenActivityDrawer}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[12.5px] font-medium bg-[#E9EEF2] border border-[#CAD8E2] text-[#5C7690] hover:bg-[#DDE6ED] transition-colors"
                title="Activity"
              >
                <Activity className="h-3.5 w-3.5 text-[#5C7690]" />
                <span className="hidden sm:inline">Activity</span>
              </button>
            )}

            {activeRun?.status === 'running' && onCancelRun && (
              <button
                onClick={onCancelRun}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-medium bg-[#FFF4F1] border border-[#E7B8B0] text-[#9A493D] hover:bg-[#F9DDD8] transition-colors"
                title="Cancel the active search run"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[#C45D50]" /> Cancel run
              </button>
            )}

            {onOpenDashboard && (
              <button
                id="header-dashboard-btn"
                onClick={onOpenDashboard}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[12.5px] font-medium bg-[#FAF8F4] border border-[#E6E0D4] text-[#58524A] hover:bg-[#F4F1EA] hover:text-[#2C2924] transition-colors"
                title="Sales Pipeline Dashboard"
              >
                <TrendingUp className="h-3.5 w-3.5 text-[#5B7F63]" />
                <span className="hidden sm:inline">Analytics</span>
              </button>
            )}

            <button
              id="header-new-search-btn"
              onClick={onNewSearch}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[13px] font-medium bg-[#5B7F63] hover:bg-[#4B6B53] text-white transition-colors"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={2} />
              <span>New search</span>
            </button>

            {onToggleTheme && (
              <button
                id="header-theme-toggle-btn"
                onClick={onToggleTheme}
                className="p-2 rounded-full text-[#8C8478] hover:text-[#2C2924] hover:bg-[#F4F1EA] transition-colors cursor-pointer"
                title={theme === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme'}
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
              className="p-2 rounded-full text-[#8C8478] hover:text-[#2C2924] hover:bg-[#F4F1EA] transition-colors"
              title="System configuration"
            >
              <SettingsIcon className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>
        </div>
      </div>
    </header>
  );
};
