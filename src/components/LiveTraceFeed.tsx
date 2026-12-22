import React, { useState, useEffect, useRef } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Scale,
  Search,
  Code2,
  Sparkles,
  Compass,
  Route,
  Clock,
  ShieldAlert,
  Send,
  Radio,
  Activity,
  Mail,
} from 'lucide-react';
import { TraceEvent, AgentRole } from '../types';
import { stepLabel } from '../lib/labels';

interface LiveTraceFeedProps {
  events: TraceEvent[];
  activeRunId?: string;
  onSelectLead?: (leadId: string) => void;
  compact?: boolean;
  drawerMode?: boolean;
  isRunning?: boolean;
}

const AGENT_CONFIG: Record<
  AgentRole,
  { text: string; badge: string; icon: React.ElementType }
> = {
  finder: {
    text: 'text-[#5c7690]',
    badge: 'bg-[#E9EEF2] text-[#5C7690]',
    icon: Search,
  },
  enrichment: {
    text: 'text-[#5c7690]',
    badge: 'bg-[#E9EEF2] text-[#5C7690]',
    icon: Code2,
  },
  buyer_intelligence: {
    text: 'text-[#3B7A8C]',
    badge: 'bg-[#E6F3F7] text-[#3B7A8C]',
    icon: Compass,
  },
  contact_strategy: {
    text: 'text-[#6b7280]',
    badge: 'bg-[#E9EEF2] text-[#5C7690]',
    icon: Route,
  },
  scoring: {
    text: 'text-[#a8763f]',
    badge: 'bg-[#F6ECDC] text-[#A8763F]',
    icon: Sparkles,
  },
  arbiter: {
    text: 'text-[#7a6683]',
    badge: 'bg-[#EFE9F0] text-[#7A6683]',
    icon: Scale,
  },
  drafting: {
    text: 'text-[#5b7f63]',
    badge: 'bg-[#E9F0E9] text-[#5B7F63]',
    icon: Send,
  },
  human_gate: {
    text: 'text-[#a85f4f]',
    badge: 'bg-[#F5E9E5] text-[#A85F4F]',
    icon: ShieldAlert,
  },
  signal_harvest: {
    text: 'text-[#3f7a6b]',
    badge: 'bg-[#E9F0E9] text-[#4B6B53]',
    icon: Radio,
  },
  offer_strategy: {
    text: 'text-[#8c6a3b]',
    badge: 'bg-[#F6ECDC] text-[#8a6431]',
    icon: Activity,
  },
  email_search: {
    text: 'text-[#5b6f8b]',
    badge: 'bg-[#E9EEF2] text-[#5C7690]',
    icon: Mail,
  },
};

const EVENT_STATUS_LABELS: Record<string, string> = {
  started: 'Started',
  completed: 'Done',
  failed: 'Failed',
  retrying: 'Trying again',
  rate_limited: 'Waiting for the free limit',
  info: 'Note',
  progress: 'Working',
  running: 'Working',
};

export const LiveTraceFeed: React.FC<LiveTraceFeedProps> = ({ events, activeRunId, onSelectLead, compact, drawerMode, isRunning }) => {
  const [filterAgent, setFilterAgent] = useState<string>('all');
  const [expandedEvents, setExpandedEvents] = useState<Record<string, boolean>>({});
  const [autoScroll, setAutoScroll] = useState(true);
  const listRef = useRef<HTMLDivElement>(null);

  const runEvents = activeRunId ? events.filter((e) => e.runId === activeRunId) : events;
  const filteredEvents = runEvents.filter((e) => {
    if (filterAgent === 'all') return true;
    return e.agent === filterAgent;
  });

  useEffect(() => {
    // Scroll the list itself. scrollIntoView also moved the page behind it.
    if (autoScroll && listRef.current) {
      listRef.current.scrollTo({ top: listRef.current.scrollHeight });
    }
  }, [filteredEvents.length, autoScroll]);

  const toggleExpand = (id: string) => {
    setExpandedEvents((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const formatTime = (ts: string) => {
    try {
      const d = new Date(ts);
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return '';
    }
  };

  return (
    <div className={drawerMode ? 'h-full flex flex-col gap-4' : `bg-white border border-[#E6E0D4] ${compact ? 'rounded-2xl p-4 sm:p-5' : 'rounded-3xl p-7 sm:p-8'}`} id="live-trace-panel">
      {/* Panel Header (Hidden if drawerMode to avoid duplicate headers) */}
      {!drawerMode && (
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-4 mb-4 border-b border-[#F0EBE0]">
          <div className="flex items-center gap-3">
            <div className="h-8 w-8 rounded-full bg-[#E9EEF2] border border-[#CAD8E2] flex items-center justify-center text-[#5C7690] shrink-0">
              <Activity className="h-4 w-4" strokeWidth={1.75} />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className={`${compact ? 'text-[15px]' : 'text-[19px]'} font-serif font-medium text-[#2C2924]`}>
                  Activity
                </h3>
                <div className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#E9F0E9] text-[#4B6B53] text-[12px] font-medium">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#5B7F63] pulse-dot" />
                  <span>{filteredEvents.length} events</span>
                </div>
              </div>
              <p className="text-[13px] text-[#736B60] mt-1">
                What Prospera is doing with your leads, step by step.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Filter Tabs Header */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 pb-3 border-b border-[#E6E0D4]">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setFilterAgent('all')}
            className={`px-3 py-1 rounded-full text-[12px] font-medium transition-colors cursor-pointer ${
              filterAgent === 'all'
                ? 'bg-[#5B7F63] text-white shadow-xs'
                : 'bg-[#FAF8F4] text-[#736B60] hover:bg-[#F0ECE4] border border-[#E6E0D4]'
            }`}
          >
            All steps ({runEvents.length})
          </button>
          {(Object.keys(AGENT_CONFIG) as AgentRole[]).map(
            (role) => {
              const cfg = AGENT_CONFIG[role];
              if (!cfg) return null;
              const roleCount = runEvents.filter((e) => e.agent === role).length;
              if (roleCount === 0 && filterAgent !== role) return null;
              return (
                <button
                  key={role}
                  type="button"
                  onClick={() => setFilterAgent(role)}
                  className={`px-2.5 py-1 rounded-full text-[12px] transition-colors cursor-pointer flex items-center gap-1 ${
                    filterAgent === role
                      ? cfg.badge + ' font-medium shadow-xs border border-current/20'
                      : 'bg-[#FAF8F4] text-[#736B60] hover:bg-[#F0ECE4] border border-[#E6E0D4]'
                  }`}
                >
                  <span>{stepLabel(role)}</span>
                  {roleCount > 0 && <span className="opacity-75 text-[11px]">({roleCount})</span>}
                </button>
              );
            }
          )}
        </div>

        <label className="text-[12px] text-[#736B60] flex items-center gap-1.5 cursor-pointer select-none bg-[#FAF8F4] px-2.5 py-1 rounded-full border border-[#E6E0D4] hover:bg-[#F4F1EA] transition-colors shrink-0">
          <input
            type="checkbox"
            checked={autoScroll}
            onChange={(e) => setAutoScroll(e.target.checked)}
            className="rounded border-[#D8D0BF] text-[#5B7F63] focus:ring-0 focus:ring-offset-0 h-3.5 w-3.5"
          />
          <span>Follow newest</span>
        </label>
      </div>

      {/* Events Stream Container */}
      <div ref={listRef} role="log" aria-label="Activity" className={`${drawerMode ? 'flex-1 min-h-0' : 'max-h-[460px]'} overflow-y-auto pr-1 space-y-3 custom-scrollbar`}>
        {filteredEvents.length === 0 ? (
          <div className="py-14 flex flex-col items-center justify-center text-[#857C70] text-center bg-[#FAF8F4] rounded-2xl border border-[#F0EBE0]">
            <Radio className="h-8 w-8 mb-3 text-[#D8D0BF]" strokeWidth={1.5} />
            <p className="text-[14.5px] text-[#58524A] font-medium">{isRunning ? 'Starting the search…' : 'Nothing has happened here yet'}</p>
            <p className="text-[12.5px] text-[#736B60] mt-1 max-w-sm">
              {isRunning
                ? 'The first steps will show up in a few seconds.'
                : 'Start a search and every step will be listed here: finding businesses, checking websites, scoring and writing drafts.'}
            </p>
          </div>
        ) : (
          filteredEvents.map((evt) => {
            const agentCfg = AGENT_CONFIG[evt.agent] || AGENT_CONFIG.finder;
            const Icon = agentCfg.icon;
            const isDisagreement = evt.data?.disagreement === true || evt.message.includes('OVERTURNED');
            const isRateLimited = evt.status === 'rate_limited';
            const isRetrying = evt.status === 'retrying';
            const isFailed = evt.status === 'failed';
            const isExpanded = !!expandedEvents[evt.id];

            return (
              <div
                key={evt.id}
                id={`trace-evt-${evt.id}`}
                className={`p-4 rounded-2xl border transition-colors space-y-2 ${
                  isDisagreement
                    ? 'bg-[#EFE9F0] border-[#D9CADD]'
                    : isFailed
                    ? 'bg-[#F5E9E5] border-[#E3C6BC]'
                    : isRateLimited
                    ? 'bg-[#FEF3C7]/60 border-[#FDE68A]'
                    : isRetrying
                    ? 'bg-[#F6ECDC] border-[#E6D3B2]'
                    : 'bg-[#FAF8F4] border-[#E6E0D4] hover:border-[#D8D0BF]'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    {/* Timestamp */}
                    <span className="text-[12px] text-[#857C70] flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {formatTime(evt.timestamp)}
                    </span>

                    {/* Agent Badge */}
                    <span
                      className={`inline-flex items-center gap-1 text-[12px] font-medium px-2.5 py-0.5 rounded-full ${agentCfg.badge}`}
                    >
                      <Icon className="h-3 w-3" strokeWidth={1.75} />
                      {stepLabel(evt.agent)}
                    </span>

                    {/* Status indicator */}
                    <span
                      className={`text-[12px] font-medium ${
                        evt.status === 'completed'
                          ? 'text-[#5B7F63]'
                          : evt.status === 'started'
                          ? 'text-[#5C7690]'
                          : evt.status === 'rate_limited'
                          ? 'text-[#B45309]'
                          : evt.status === 'retrying'
                          ? 'text-[#A8763F]'
                          : evt.status === 'failed'
                          ? 'text-[#A85F4F]'
                          : 'text-[#736B60]'
                      }`}
                    >
                      · {EVENT_STATUS_LABELS[evt.status] || evt.status}
                    </span>

                    {((evt.provider || evt.data?.provider) as string | undefined) && (
                      <span className="rounded-full bg-white px-2 py-0.5 text-[11px] text-[#736B60] border border-[#E6E0D4]">
                        via {String(evt.provider || evt.data?.provider).replace(/_/g, ' ')}
                      </span>
                    )}

                    {/* Lead Name Link */}
                    {evt.leadName && (
                      <button
                        onClick={() => evt.leadId && onSelectLead?.(evt.leadId)}
                        className="text-[12px] text-[#5B7F63] hover:text-[#4B6B53] font-medium underline underline-offset-2"
                        title="Open lead details"
                      >
                        {evt.leadName}
                      </button>
                    )}
                  </div>

                  {/* Expand JSON toggle */}
                  {evt.data && Object.keys(evt.data).length > 0 && (
                    <button
                      onClick={() => toggleExpand(evt.id)}
                      className="shrink-0 inline-flex items-center gap-0.5 text-[12px] text-[#736B60] hover:text-[#2C2924] px-1.5 py-0.5 rounded-full hover:bg-white transition-colors cursor-pointer"
                      aria-expanded={isExpanded}
                      title="Show the technical data for this step"
                    >
                      Details
                      {isExpanded ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                    </button>
                  )}
                </div>

                {/* Message Content */}
                <div className="text-[#2C2924] text-[13px] leading-relaxed">
                  {isDisagreement ? (
                    <div className="flex items-start gap-2.5 bg-white p-3 rounded-xl border border-[#D9CADD] text-[#58524A]">
                      <Scale className="h-4 w-4 text-[#7A6683] mt-0.5 shrink-0" strokeWidth={1.75} />
                      <div>
                        <strong className="text-[#7A6683] font-medium">Score changed on the second check: </strong>
                        {evt.message}
                      </div>
                    </div>
                  ) : isRateLimited ? (
                    <div className="flex items-start gap-2.5 bg-white p-3 rounded-xl border border-[#FDE68A] text-[#92400E]">
                      <Clock className="h-4 w-4 text-[#B45309] mt-0.5 shrink-0" strokeWidth={1.75} />
                      <div>
                        <strong className="font-semibold text-[#B45309]">Waiting for the free usage limit: </strong>
                        {evt.message}
                      </div>
                    </div>
                  ) : (
                    <span>{evt.message}</span>
                  )}
                </div>

                {/* Collapsible JSON Data Payload */}
                {isExpanded && evt.data && (
                  <div className="mt-2.5 p-3.5 bg-white rounded-xl border border-[#E6E0D4] text-[12px] text-[#58524A] overflow-x-auto font-mono">
                    <pre>{JSON.stringify(evt.data, null, 2)}</pre>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
