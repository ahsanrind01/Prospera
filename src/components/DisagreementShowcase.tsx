import React, { useState, useMemo } from 'react';
import {
  Scale,
  ArrowRight,
  ArrowUpRight,
  Sparkles,
  ShieldCheck,
  Folder,
  FolderOpen,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { LeadRecord } from '../types';

interface DisagreementShowcaseProps {
  leads: LeadRecord[];
  onSelectLead: (leadId: string) => void;
  compact?: boolean;
}

interface DateGroup {
  dateKey: string;
  displayLabel: string;
  isToday: boolean;
  leads: LeadRecord[];
}

export const DisagreementShowcase: React.FC<DisagreementShowcaseProps> = ({ leads, onSelectLead, compact }) => {
  const disagreedLeads = leads.filter((l) => l.arbiter && !l.arbiter.agrees);

  // Group disagreed leads by date (Today first, then descending chronological order)
  const dateGroups: DateGroup[] = useMemo(() => {
    const groupsMap = new Map<string, { dateKey: string; displayLabel: string; isToday: boolean; leads: LeadRecord[] }>();
    const now = new Date();
    const todayStr = now.toISOString().split('T')[0];

    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = yesterday.toISOString().split('T')[0];

    // Sort leads by newest first
    const sortedLeads = [...disagreedLeads].sort((a, b) => {
      const timeA = new Date(a.createdAt || a.updatedAt || 0).getTime();
      const timeB = new Date(b.createdAt || b.updatedAt || 0).getTime();
      return timeB - timeA;
    });

    for (const lead of sortedLeads) {
      const leadDate = new Date(lead.createdAt || lead.updatedAt || new Date());
      const dateKey = !isNaN(leadDate.getTime()) ? leadDate.toISOString().split('T')[0] : todayStr;

      if (!groupsMap.has(dateKey)) {
        let displayLabel = '';
        const isToday = dateKey === todayStr;
        const isYesterday = dateKey === yesterdayStr;

        const formattedDate = !isNaN(leadDate.getTime())
          ? leadDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
          : 'Today';

        if (isToday) {
          displayLabel = `Today · ${formattedDate}`;
        } else if (isYesterday) {
          displayLabel = `Yesterday · ${formattedDate}`;
        } else {
          displayLabel = formattedDate;
        }

        groupsMap.set(dateKey, {
          dateKey,
          displayLabel,
          isToday,
          leads: [],
        });
      }

      groupsMap.get(dateKey)!.leads.push(lead);
    }

    return Array.from(groupsMap.values());
  }, [disagreedLeads]);

  // State to track which date folders are expanded
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>({});

  const isFolderOpen = (group: DateGroup) => {
    if (openFolders[group.dateKey] !== undefined) {
      return openFolders[group.dateKey];
    }
    return group.dateKey === dateGroups[0]?.dateKey;
  };

  const toggleFolder = (dateKey: string, isCurrentlyOpen: boolean) => {
    setOpenFolders((prev) => ({
      ...prev,
      [dateKey]: !isCurrentlyOpen,
    }));
  };

  if (disagreedLeads.length === 0) {
    if (compact) return null;
    return (
      <div className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-10 text-center" id="disagreement-showcase-panel">
        <p className="text-[14px] font-semibold text-[#2C2924] dark:text-[#f0f6fc]">No scores were changed</p>
        <p className="mt-1 text-[12.5px] text-[#736B60] dark:text-[#8b949e]">Every score is checked a second time. A lead shows up here when the second check gives it a different score.</p>
      </div>
    );
  }

  return (
    <div className={`bg-white dark:bg-[#161b22] border border-[#D9CADD] dark:border-[#30363d] ${compact ? 'rounded-2xl p-4 sm:p-5' : 'rounded-3xl p-7 sm:p-8'}`} id="disagreement-showcase-panel">
      {/* Header */}
      <div className="flex flex-col gap-2 pb-4 mb-4 border-b border-[#F0EBE0] dark:border-[#30363d]">
        <div className="flex items-center gap-3">
          <div className="h-8 w-8 rounded-full bg-[#EFE9F0] dark:bg-[rgba(187,128,247,0.18)] border border-[#D9CADD] dark:border-[rgba(187,128,247,0.35)] flex items-center justify-center text-[#7A6683] dark:text-[#d2a8ff] shrink-0">
            <Scale className="h-4 w-4" strokeWidth={1.75} />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className={`${compact ? 'text-[15px]' : 'text-[16px]'} font-serif font-medium text-[#2C2924] dark:text-[#f0f6fc]`}>
                Leads that were re-scored
              </h3>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#EFE9F0] dark:bg-[rgba(187,128,247,0.18)] text-[#7A6683] dark:text-[#d2a8ff]">
                {disagreedLeads.length} {disagreedLeads.length === 1 ? 'lead' : 'leads'}
              </span>
            </div>
            <p className="text-[13px] text-[#736B60] dark:text-[#8b949e] mt-1">
                Every score is checked a second time. These are the leads where the second check gave a different score.
            </p>
          </div>
        </div>
      </div>

      {/* Scrollable Container with Organized Date Folders */}
      <div className="space-y-4">
        {dateGroups.map((group) => {
          const open = isFolderOpen(group);

          return (
            <div
              key={group.dateKey}
              className="border border-[#E6E0D4] dark:border-[#30363d] bg-[#FDFBF7] dark:bg-[#1e242c] rounded-2xl overflow-hidden transition-all"
            >
              {/* Date Folder Header */}
              <button
                type="button"
                aria-expanded={open}
                onClick={() => toggleFolder(group.dateKey, open)}
                className="w-full px-4 py-3.5 flex items-center justify-between bg-[#F7F4EE] dark:bg-[#1e242c] hover:bg-[#F0ECE4] dark:hover:bg-[#262c36] text-left transition-colors cursor-pointer border-b border-[#E6E0D4] dark:border-[#30363d]"
              >
                <div className="flex items-center gap-2.5">
                  <div className="text-[#7A6683] dark:text-[#d2a8ff]">
                    {open ? (
                      <FolderOpen className="h-4 w-4" strokeWidth={1.75} />
                    ) : (
                      <Folder className="h-4 w-4" strokeWidth={1.75} />
                    )}
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[13.5px] font-medium text-[#2C2924] dark:text-[#f0f6fc]">
                      {group.displayLabel}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-[12px] text-[#736B60] dark:text-[#8b949e] font-medium px-2 py-0.5 rounded-full bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d]">
                    {group.leads.length} {group.leads.length === 1 ? 'lead' : 'leads'}
                  </span>
                  {open ? (
                    <ChevronDown className="h-4 w-4 text-[#736B60] dark:text-[#8b949e]" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-[#736B60] dark:text-[#8b949e]" />
                  )}
                </div>
              </button>

              {/* Folder Contents (Leads in this date) */}
              {open && (
                <div className="p-4 space-y-3.5 bg-[#FAF8F4] dark:bg-[#11161d]">
                  {group.leads.map((lead) => {
                    const initialScore = lead.scoring?.score ?? 0;
                    const adjustedScore = lead.arbiter?.adjustedScore ?? lead.finalScore ?? initialScore;
                    const delta = adjustedScore - initialScore;

                    return (
                      <div
                        key={lead.id}
                        id={`disagreement-card-${lead.id}`}
                        className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] hover:border-[#D8D0BF] dark:hover:border-[#444c56] rounded-xl p-4.5 transition-colors space-y-3.5 shadow-xs"
                      >
                        {/* Header: Lead Name & Category */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#F0EBE0] dark:border-[#30363d]">
                          <div className="flex items-center gap-2.5 flex-wrap min-w-0 flex-1">
                            <span className="text-[13.5px] font-medium text-[#2C2924] dark:text-[#f0f6fc] truncate">
                              {lead.raw.name}
                            </span>
                            <span className="text-[12px] text-[#736B60] dark:text-[#8b949e] truncate">
                              · {lead.raw.city || lead.raw.address}
                            </span>
                            <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#FAF8F4] dark:bg-[#21262d] text-[#736B60] dark:text-[#8b949e] border border-[#E6E0D4] dark:border-[#30363d] shrink-0">
                              {lead.raw.category}
                            </span>
                          </div>

                          <button
                            onClick={() => onSelectLead(lead.id)}
                            className="inline-flex items-center gap-1.5 text-[12px] text-[#7A6683] dark:text-[#d2a8ff] hover:text-[#5c4a63] dark:hover:text-white bg-[#FAF8F4] dark:bg-[#21262d] hover:bg-[#F0ECE4] dark:hover:bg-[#262c36] px-3 py-1 rounded-full border border-[#E6E0D4] dark:border-[#30363d] transition-colors cursor-pointer shrink-0"
                          >
                            <span>Open lead</span>
                            <ArrowUpRight className="h-3 w-3" />
                          </button>
                        </div>

                        {/* Side-by-Side Comparison */}
                        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                          {/* Scoring Agent (Optimistic) */}
                          <div className="md:col-span-5 bg-[#FAF8F4] dark:bg-[#1e242c] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl p-3 space-y-1 min-w-0">
                            <div className="flex items-center justify-between">
                              <span className="text-[12px] font-medium text-[#A8763F] dark:text-[#e3b341] flex items-center gap-1.5">
                                <Sparkles className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                                <span>First score</span>
                                {lead.scoring?.evidenceConfidence !== undefined && (
                                  <span className="text-[11px] text-[#857C70] dark:text-[#8b949e] font-normal">
                                    (evidence {lead.scoring.evidenceConfidence}/100)
                                  </span>
                                )}
                              </span>
                              <span className="text-[12px] font-semibold text-[#A8763F] dark:text-[#e3b341]">
                                {initialScore}/100
                              </span>
                            </div>
                            <p className="text-[12px] text-[#58524A] dark:text-[#c9d1d9] italic line-clamp-2 leading-relaxed break-words">
                              {lead.scoring?.reasoning || 'No reason was saved.'}
                            </p>
                          </div>

                          {/* Delta */}
                          <div className="md:col-span-2 flex flex-col items-center justify-center text-center py-1">
                            <div className="flex items-center gap-1.5 text-[12.5px] font-medium">
                              <span className="text-[#A8763F] dark:text-[#e3b341]">{initialScore}</span>
                              <ArrowRight className="h-3.5 w-3.5 text-[#857C70] dark:text-[#6e7681]" />
                              <span className="text-[#7A6683] dark:text-[#d2a8ff]">{adjustedScore}</span>
                            </div>
                            <span
                              className={`mt-1 text-[11px] font-medium px-2 py-0.5 rounded-full ${
                                delta > 0
                                  ? 'bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.16)] text-[#4B6B53] dark:text-[#7ee787]'
                                  : 'bg-[#F5E9E5] dark:bg-[rgba(248,81,73,0.15)] text-[#A85F4F] dark:text-[#ff7b72]'
                              }`}
                            >
                              {delta > 0 ? `+${delta}` : delta}
                            </span>
                          </div>

                          {/* Arbiter Agent (Skeptical Override) */}
                          <div className="md:col-span-5 bg-[#EFE9F0] dark:bg-[rgba(187,128,247,0.18)] border border-[#D9CADD] dark:border-[rgba(187,128,247,0.38)] rounded-xl p-3 space-y-1 min-w-0">
                            <div className="flex items-center justify-between">
                              <span className="text-[12px] font-medium text-[#7A6683] dark:text-[#d2a8ff] flex items-center gap-1.5">
                                <ShieldCheck className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                                <span>Second check</span>
                              </span>
                              <span className="text-[12px] font-semibold text-[#7A6683] dark:text-[#d2a8ff]">
                                {adjustedScore}/100
                              </span>
                            </div>
                            <p className="text-[12px] text-[#58524A] dark:text-[#f0f6fc] line-clamp-2 leading-relaxed break-words">
                              {lead.arbiter?.reasoning || 'No reason was saved.'}
                            </p>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};