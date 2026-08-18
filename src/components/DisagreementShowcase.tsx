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
  Calendar,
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
  // Today is open by default, older folders start collapsed
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>({});

  // Initialize or maintain open status (Today always open by default unless toggled)
  const isFolderOpen = (group: DateGroup) => {
    if (openFolders[group.dateKey] !== undefined) {
      return openFolders[group.dateKey];
    }
    return group.isToday; // default: open if Today, collapsed if older
  };

  const toggleFolder = (dateKey: string, isCurrentlyOpen: boolean) => {
    setOpenFolders((prev) => ({
      ...prev,
      [dateKey]: !isCurrentlyOpen,
    }));
  };

  if (disagreedLeads.length === 0) {
    return null;
  }

  return (
    <div className={`bg-white border border-[#D9CADD] ${compact ? 'rounded-2xl p-4 sm:p-5' : 'rounded-3xl p-7 sm:p-8'}`} id="disagreement-showcase-panel">
      {/* Header */}
      <div className="flex flex-col gap-2 pb-4 mb-4 border-b border-[#F0EBE0]">
        <div className="flex items-center gap-3">
          <div className="h-8 w-8 rounded-full bg-[#EFE9F0] border border-[#D9CADD] flex items-center justify-center text-[#7A6683] shrink-0">
            <Scale className="h-4 w-4" strokeWidth={1.75} />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className={`${compact ? 'text-[15px]' : 'text-[16px]'} font-serif font-medium text-[#2C2924]`}>
                Second opinion worth a look
              </h3>
              <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-[#EFE9F0] text-[#7A6683]">
                {disagreedLeads.length} {disagreedLeads.length === 1 ? 'lead' : 'leads'}
              </span>
            </div>
            {!compact && (
              <p className="text-[13px] text-[#8C8478] mt-1">
                A second, more skeptical pass revised the score on these leads. Organized by discovery date folders.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Scrollable Container with Organized Date Folders */}
      <div className="max-h-[580px] overflow-y-auto pr-1 space-y-4 custom-scrollbar">
        {dateGroups.map((group) => {
          const open = isFolderOpen(group);

          return (
            <div
              key={group.dateKey}
              className="border border-[#E6E0D4] bg-[#FDFBF7] rounded-2xl overflow-hidden transition-all"
            >
              {/* Date Folder Header */}
              <button
                type="button"
                onClick={() => toggleFolder(group.dateKey, open)}
                className="w-full px-4 py-3.5 flex items-center justify-between bg-[#F7F4EE] hover:bg-[#F0ECE4] text-left transition-colors cursor-pointer border-b border-[#E6E0D4]"
              >
                <div className="flex items-center gap-2.5">
                  <div className="text-[#7A6683]">
                    {open ? (
                      <FolderOpen className="h-4 w-4" strokeWidth={1.75} />
                    ) : (
                      <Folder className="h-4 w-4" strokeWidth={1.75} />
                    )}
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[13.5px] font-medium text-[#2C2924]">
                      {group.displayLabel}
                    </span>
                    {group.isToday && (
                      <span className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-[#E9F0E9] text-[#4B6B53]">
                        Active Today
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-[11.5px] text-[#8C8478] font-medium px-2 py-0.5 rounded-full bg-white border border-[#E6E0D4]">
                    {group.leads.length} {group.leads.length === 1 ? 'revision' : 'revisions'}
                  </span>
                  {open ? (
                    <ChevronDown className="h-4 w-4 text-[#8C8478]" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-[#8C8478]" />
                  )}
                </div>
              </button>

              {/* Folder Contents (Leads in this date) */}
              {open && (
                <div className="p-4 space-y-3.5 bg-[#FAF8F4]">
                  {group.leads.map((lead) => {
                    const initialScore = lead.scoring?.score ?? 50;
                    const adjustedScore = lead.arbiter?.adjustedScore ?? lead.finalScore ?? initialScore;
                    const delta = adjustedScore - initialScore;

                    return (
                      <div
                        key={lead.id}
                        id={`disagreement-card-${lead.id}`}
                        className="bg-white border border-[#E6E0D4] hover:border-[#D8D0BF] rounded-xl p-4.5 transition-colors space-y-3.5 shadow-sm"
                      >
                        {/* Header: Lead Name & Category */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#F0EBE0]">
                          <div className="flex items-center gap-2.5 flex-wrap">
                            <span className="text-[13.5px] font-medium text-[#2C2924]">
                              {lead.raw.name}
                            </span>
                            <span className="text-[12px] text-[#8C8478]">
                              · {lead.raw.city || lead.raw.address}
                            </span>
                            <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#FAF8F4] text-[#8C8478] border border-[#E6E0D4]">
                              {lead.raw.category}
                            </span>
                          </div>

                          <button
                            onClick={() => onSelectLead(lead.id)}
                            className="inline-flex items-center gap-1.5 text-[12px] text-[#7A6683] hover:text-[#5c4a63] bg-[#FAF8F4] hover:bg-[#F0ECE4] px-3 py-1 rounded-full border border-[#E6E0D4] transition-colors"
                          >
                            <span>See full review</span>
                            <ArrowUpRight className="h-3 w-3" />
                          </button>
                        </div>

                        {/* Side-by-Side Comparison */}
                        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                          {/* Scoring Agent (Optimistic) */}
                          <div className="md:col-span-5 bg-[#FAF8F4] border border-[#E6E0D4] rounded-xl p-3 space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="text-[11px] font-medium text-[#A8763F] flex items-center gap-1.5">
                                <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} />
                                <span>First pass</span>
                                {lead.scoring?.evidenceConfidence !== undefined && (
                                  <span className="text-[9.5px] text-[#B3AA9C] font-normal">
                                    ({lead.scoring.evidenceConfidence}% conf.)
                                  </span>
                                )}
                              </span>
                              <span className="text-[12px] font-semibold text-[#A8763F]">
                                {initialScore}/100
                              </span>
                            </div>
                            <p className="text-[12px] text-[#58524A] italic line-clamp-2 leading-relaxed">
                              {lead.scoring?.reasoning || 'Evaluated the commercial opportunity.'}
                            </p>
                          </div>

                          {/* Delta */}
                          <div className="md:col-span-2 flex flex-col items-center justify-center text-center py-1">
                            <div className="flex items-center gap-1.5 text-[12.5px] font-medium">
                              <span className="text-[#A8763F]">{initialScore}</span>
                              <ArrowRight className="h-3.5 w-3.5 text-[#B3AA9C]" />
                              <span className="text-[#7A6683]">{adjustedScore}</span>
                            </div>
                            <span
                              className={`mt-1 text-[10px] font-medium px-2 py-0.5 rounded-full ${
                                delta > 0
                                  ? 'bg-[#E9F0E9] text-[#4B6B53]'
                                  : 'bg-[#F5E9E5] text-[#A85F4F]'
                              }`}
                            >
                              {delta > 0 ? `+${delta}` : delta}
                            </span>
                          </div>

                          {/* Arbiter Agent (Skeptical Override) */}
                          <div className="md:col-span-5 bg-[#EFE9F0] border border-[#D9CADD] rounded-xl p-3 space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="text-[11px] font-medium text-[#7A6683] flex items-center gap-1.5">
                                <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.75} />
                                <span>Second, skeptical pass</span>
                              </span>
                              <span className="text-[12px] font-semibold text-[#7A6683]">
                                {adjustedScore}/100
                              </span>
                            </div>
                            <p className="text-[12px] text-[#58524A] line-clamp-2 leading-relaxed">
                              {lead.arbiter?.reasoning || 'Revised the score after weighing risk factors.'}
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