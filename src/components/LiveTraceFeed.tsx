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

interface LiveTraceFeedProps {
  events: TraceEvent[];
  activeRunId?: string;
  onSelectLead?: (leadId: string) => void;
  compact?: boolean;
  drawerMode?: boolean;
}

const AGENT_CONFIG: Record<
  AgentRole,
  { name: string; text: string; badge: string; icon: React.ElementType }
> = {
  finder: {
    name: 'Finder',
    text: 'text-[#5c7690]',
    badge: 'bg-[#E9EEF2] text-[#5C7690]',
    icon: Search,
  },
  enrichment: {
    name: 'Enrichment',
    text: 'text-[#5c7690]',
    badge: 'bg-[#E9EEF2] text-[#5C7690]',
    icon: Code2,
  },
  buyer_intelligence: {
    name: 'Buyer Intel',
    text: 'text-[#3B7A8C]',
    badge: 'bg-[#E6F3F7] text-[#3B7A8C]',
    icon: Compass,
  },
  contact_strategy: {
    name: 'Contact Strategy',
    text: 'text-[#6b7280]',
    badge: 'bg-[#eef2ff] text-[#4f46e5]',
    icon: Route,
  },
  scoring: {
    name: 'Scoring',
    text: 'text-[#a8763f]',
    badge: 'bg-[#F6ECDC] text-[#A8763F]',
    icon: Sparkles,
  },
  arbiter: {
    name: 'Arbiter',
    text: 'text-[#7a6683]',
    badge: 'bg-[#EFE9F0] text-[#7A6683]',
    icon: Scale,
  },
  drafting: {
    name: 'Drafting',
    text: 'text-[#5b7f63]',
    badge: 'bg-[#E9F0E9] text-[#5B7F63]',
    icon: Send,
  },
  human_gate: {
    name: 'Human Gate',
    text: 'text-[#a85f4f]',
    badge: 'bg-[#F5E9E5] text-[#A85F4F]',
    icon: ShieldAlert,
  },
  signal_harvest: {
    name: 'Signal Harvest',
    text: 'text-[#3f7a6b]',
    badge: 'bg-[#E4F1EC] text-[#3F7A6B]',
    icon: Radio,
  },
  offer_strategy: {
    name: 'Offer Decider',
    text: 'text-[#8c6a3b]',
    badge: 'bg-[#F3ECDC] text-[#8C6A3B]',
    icon: Activity,
  },
  email_search: {
    name: 'Email Search',
    text: 'text-[#5b6f8b]',
    badge: 'bg-[#EAF0F8] text-[#5B6F8B]',
    icon: Mail,
  },
};

export const LiveTraceFeed: React.FC<LiveTraceFeedProps> = ({ events, activeRunId, onSelectLead, compact, drawerMode }) => {
  const [filterAgent, setFilterAgent] = useState<string>('all');
  const [expandedEvents, setExpandedEvents] = useState<Record<string, boolean>>({});
  const [autoScroll, setAutoScroll] = useState(true);
  const bottomRef = useRef<HTMLDivElement>(null);

  const runEvents = activeRunId ? events.filter((e) => e.runId === activeRunId) : events;
  const filteredEvents = runEvents.filter((e) => {
    if (filterAgent === 'all') return true;
    return e.agent === filterAgent;
  });

  useEffect(() => {
    if (autoScroll && bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [events.length, autoScroll]);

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
    <div className={drawerMode ? 'space-y-4' : `bg-white border border-[#E6E0D4] ${compact ? 'rounded-2xl p-4 sm:p-5' : 'rounded-3xl p-7 sm:p-8'}`} id="live-trace-panel">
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
                <div className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#E9F0E9] text-[#4B6B53] text-[11px] font-medium">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#5B7F63] pulse-dot" />
                  <span>{filteredEvents.length} events</span>
                </div>
              </div>
              <p className="text-[13px] text-[#8C8478] mt-1">
                See what the system is doing with your leads.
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
            className={`px-3 py-1 rounded-full text-[11.5px] font-medium transition-colors cursor-pointer ${
              filterAgent === 'all'
                ? 'bg-[#2C2924] text-white shadow-xs'
                : 'bg-[#FAF8F4] text-[#8C8478] hover:bg-[#F0ECE4] border border-[#E6E0D4]'
            }`}
          >
            All ({runEvents.length})
          </button>
          {(['finder', 'enrichment', 'buyer_intelligence', 'contact_strategy', 'scoring', 'arbiter', 'drafting'] as AgentRole[]).map(
            (role) => {
              const cfg = AGENT_CONFIG[role];
              if (!cfg) return null;
              const roleCount = runEvents.filter((e) => e.agent === role).length;
              return (
                <button
                  key={role}
                  type="button"
                  onClick={() => setFilterAgent(role)}
                  className={`px-2.5 py-1 rounded-full text-[11.5px] transition-colors cursor-pointer flex items-center gap-1 ${
                    filterAgent === role
                      ? cfg.badge + ' font-medium shadow-xs border border-current/20'
                      : 'bg-[#FAF8F4] text-[#8C8478] hover:bg-[#F0ECE4] border border-[#E6E0D4]'
                  }`}
                >
                  <span>{cfg.name}</span>
                  {roleCount > 0 && <span className="opacity-75 text-[10px]">({roleCount})</span>}
                </button>
              );
            }
          )}
        </div>

        <label className="text-[11.5px] text-[#8C8478] flex items-center gap-1.5 cursor-pointer select-none bg-[#FAF8F4] px-2.5 py-1 rounded-full border border-[#E6E0D4] hover:bg-[#F4F1EA] transition-colors shrink-0">
          <input
            type="checkbox"
            checked={autoScroll}
            onChange={(e) => setAutoScroll(e.target.checked)}
            className="rounded border-[#D8D0BF] text-[#5B7F63] focus:ring-0 focus:ring-offset-0 h-3.5 w-3.5"
          />
          <span>Auto-scroll</span>
        </label>
      </div>

      {/* Events Stream Container */}
      <div role="log" aria-live="polite" aria-label="Agent activity events" className="max-h-[460px] overflow-y-auto pr-1 space-y-3 custom-scrollbar">
        {filteredEvents.length === 0 ? (
          <div className="py-14 flex flex-col items-center justify-center text-[#B3AA9C] text-center bg-[#FAF8F4] rounded-2xl border border-[#F0EBE0]">
            <Radio className="h-8 w-8 mb-3 text-[#D8D0BF]" strokeWidth={1.5} />
            <p className="text-[14.5px] text-[#58524A] font-medium">Waiting for search run to start</p>
            <p className="text-[12.5px] text-[#8C8478] mt-1 max-w-sm">
              Start a business search above to observe each AI agent's reasoning steps, tool executions, and quality audits in real time.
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
                    <span className="text-[11px] text-[#B3AA9C] flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {formatTime(evt.timestamp)}
                    </span>

                    {/* Agent Badge */}
                    <span
                      className={`inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-0.5 rounded-full ${agentCfg.badge}`}
                    >
                      <Icon className="h-3 w-3" strokeWidth={1.75} />
                      {agentCfg.name}
                    </span>

                    {/* Status indicator */}
                    <span
                      className={`text-[11.5px] font-medium capitalize ${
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
                          : 'text-[#8C8478]'
                      }`}
                    >
                      · {evt.status === 'rate_limited' ? 'Pacing (RPM quota)' : evt.status}
                    </span>

                    {((evt.provider || evt.data?.provider) as string | undefined) && (
                      <span className="rounded-full bg-white px-2 py-0.5 text-[10px] text-[#8C8478] border border-[#E6E0D4]">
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
                      className="text-[#8C8478] hover:text-[#2C2924] p-1 rounded-full hover:bg-white transition-colors"
                      title="Toggle inspection payload"
                    >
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
                        <strong className="text-[#7A6683] font-medium">Score revised by Arbiter: </strong>
                        {evt.message}
                      </div>
                    </div>
                  ) : isRateLimited ? (
                    <div className="flex items-start gap-2.5 bg-white p-3 rounded-xl border border-[#FDE68A] text-[#92400E]">
                      <Clock className="h-4 w-4 text-[#B45309] mt-0.5 shrink-0" strokeWidth={1.75} />
                      <div>
                        <strong className="font-semibold text-[#B45309]">Pacing for Free Quota: </strong>
                        {evt.message}
                      </div>
                    </div>
                  ) : (
                    <span>{evt.message}</span>
                  )}
                </div>

                {/* Collapsible JSON Data Payload */}
                {isExpanded && evt.data && (
                  <div className="mt-2.5 p-3.5 bg-white rounded-xl border border-[#E6E0D4] text-[11.5px] text-[#58524A] overflow-x-auto font-mono">
                    <pre>{JSON.stringify(evt.data, null, 2)}</pre>
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
};
