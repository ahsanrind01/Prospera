import React from 'react';
import { CheckSquare, Square, Mail, MessageSquare, Send, RefreshCw, Sparkles } from 'lucide-react';
import { LeadRecord, LeadStatus } from '../types';
import {
  channelLabel,
  dispositionLabel,
  emailSource,
  formatValue,
  humanize,
  openQuestionOf,
  problemOf,
  approvalBlocker,
  starRating,
  statusLabel,
  websiteLabel,
} from '../lib/labels';
import { isLeadSuppressed } from '../lib/boardFilters';
import { newsOf } from '../lib/leadFacts';
import { emailRoute } from '../../lib/leadEngine/contactRoutes';
import { nextCheckAt } from '../../lib/leadEngine/nextCheck';
import { priceOf, serviceById, serviceOf } from '../../lib/leadEngine/services';

/** Unfinished leads store 0; treat that as "no score yet", not as a bad score. */
export const leadScore = (lead: LeadRecord): number | null => {
  const score = lead.finalScore ?? lead.scoring?.score ?? 0;
  return score > 0 ? score : null;
};

const STEP_NAMES = ['Found', 'Reading the website', 'Scored', 'Writing the text'];
/** Where an unfinished lead is. The last five names come from older versions. */
const STEPS: Partial<Record<LeadStatus, number>> = {
  found: 1, enriching: 2, enriched: 2, scored: 3, drafting: 4,
  intelligence_gathered: 2, scoring: 3, arbitrating: 3, arbitrated: 3, drafted: 4,
};

const NEUTRAL = 'bg-[#F4F1EA] text-[#58524A]';
const GOOD = 'bg-[#E9F0E9] text-[#4B6B53]';
const NOTICE = 'bg-[#F6ECDC] text-[#8a6431]';
const PROBLEM = 'bg-[#FFF4F1] text-[#A85F4F]';
const INFO = 'bg-[#E9EEF2] text-[#5C7690]';

const Chip: React.FC<{ tone?: string; title?: string; children: React.ReactNode }> = ({ tone = NEUTRAL, title, children }) => (
  <span title={title} className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md ${tone}`}>{children}</span>
);

export const ScoreBadge: React.FC<{ lead: LeadRecord }> = ({ lead }) => {
  const score = leadScore(lead);
  if (score === null) return null;
  return (
    <span
      title={`Score ${score} of 100 · ${dispositionLabel(lead.disposition)}`}
      className={`shrink-0 px-2 py-0.5 rounded-full text-[12px] font-semibold ${score >= 75 ? GOOD : score >= 50 ? NOTICE : NEUTRAL}`}
    >
      {score}
    </span>
  );
};

const hasOpenedPage = (lead: LeadRecord) => Boolean(lead.signalHarvest?.signals?.some((signal) => signal.kind === 'engagement'));

const needsManualCheck = (lead: LeadRecord) =>
  Boolean(lead.enrichment?.promptInjectionDetected);

/** The problems and the signs of money besides the main problem, in the same words as in the lead window. */
const otherSigns = (lead: LeadRecord): string[] => {
  const names = [...(lead.signalHarvest?.signals || [])]
    .filter((signal) => signal.kind === 'pain' || signal.kind === 'money')
    .sort((a, b) => b.weight - a.weight).map((signal) => humanize(signal.type));
  return [...new Set(names)].filter((name) => name !== problemOf(lead)).slice(0, 4);
};

/** One line that says why the lead stands where it is. */
const whyHere = (lead: LeadRecord): string | null => {
  switch (lead.status) {
    case 'nurture': return lead.nurtureReason ? formatValue(lead.nurtureReason) : null;
    case 'qualified_no_contact': return lead.contactStrategy?.approach || null;
    default: return null;
  }
};

export interface LeadCardProps {
  lead: LeadRecord;
  isSelected: boolean;
  isDuplicate: boolean;
  /** The opened-up stage view has room for more facts than the board. */
  detailed?: boolean;
  /** Say the exact status when one column holds several. */
  showStatus?: boolean;
  onOpen: () => void;
  onToggleSelect: (event: React.MouseEvent) => void;
  onApprove?: () => void;
  onReject: () => void;
  onSend: () => void;
  /** The app sends this email itself, from the lead window. */
  appSends?: boolean;
  onCheckAgain?: () => void;
}

export const LeadCard: React.FC<LeadCardProps> = ({
  lead, isSelected, isDuplicate, detailed, showStatus, onOpen, onToggleSelect, onApprove, onReject, onSend, appSends, onCheckAgain,
}) => {
  const isSample = Boolean(lead.raw?.isSynthetic || lead.isSynthetic);
  const step = STEPS[lead.status];
  const channel = lead.draft?.channel || lead.contactStrategy?.recommendedChannel;
  const email = detailed ? emailRoute(lead.raw, lead.enrichment) : null;
  const source = email ? emailSource(lead) : null;
  const owner = lead.raw.decisionMakerResearch;
  const reason = detailed ? whyHere(lead) : null;
  const news = newsOf(lead);
  const service = serviceById(serviceOf(lead));
  const place = lead.raw.city || (lead.raw.address || '').split(',')[0];
  const rating = lead.raw.rating ? `${starRating(lead.raw.rating)} (${lead.raw.userRatingsTotal ?? '?'})` : null;
  const problem = problemOf(lead);
  const question = openQuestionOf(lead);
  const others = detailed ? otherSigns(lead) : [];
  // On the narrow board only a weak website is worth the room.
  const quality = lead.enrichment?.websiteQuality;
  const showWebsite = !detailed && (quality === 'none' || quality === 'poor');
  const nextCheck = detailed && (reason || question) ? nextCheckAt(lead) : null;
  const blocker = lead.status === 'awaiting_approval' ? approvalBlocker(lead) : null;
  const stop = (action?: () => void) => (event: React.MouseEvent) => {
    event.stopPropagation();
    action?.();
  };

  return (
    <div
      onClick={onOpen}
      className={`${detailed ? 'p-3.5 rounded-2xl flex flex-col justify-between' : 'p-3 rounded-xl'} border shadow-xs transition-colors cursor-pointer space-y-2.5 group ${
        isSelected
          ? 'border-[#5B7F63] ring-1 ring-[#5B7F63]/30 bg-[#F9FAF8]'
          : 'bg-white border-[#E6E0D4] hover:border-[#5B7F63]'
      }`}
    >
      <div className="space-y-2">
        <div className="flex items-start gap-1.5">
          <button
            type="button"
            onClick={onToggleSelect}
            aria-pressed={isSelected}
            aria-label={`${isSelected ? 'Deselect' : 'Select'} ${lead.raw.name}`}
            className={`-ml-1 p-1 rounded-md transition-colors cursor-pointer ${isSelected ? 'text-[#5B7F63]' : 'text-[#857C70] hover:text-[#2C2924]'}`}
          >
            {isSelected ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />}
          </button>

          <div className="flex-1 min-w-0 pt-0.5">
            <h4 className="text-[13px] font-semibold leading-snug text-[#2C2924]">
              <button type="button" onClick={stop(onOpen)} className="text-left line-clamp-2 cursor-pointer group-hover:text-[#4B6B53] transition-colors" title={lead.raw.name}>
                {lead.raw.name}
              </button>
            </h4>
            <p className={`text-[12px] text-[#736B60] mt-0.5 ${detailed ? '' : 'truncate'}`} title={[lead.raw.category, lead.raw.address || place, rating && `${rating} on Google`].filter(Boolean).join(' · ')}>
              {[lead.raw.category || 'Local business', place, rating].filter(Boolean).join(' · ')}
            </p>
          </div>
          <ScoreBadge lead={lead} />
        </div>

        {step && (
          <div className="space-y-1" title={`Step ${step} of ${STEP_NAMES.length}`}>
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-medium text-[#5C7690]">{STEP_NAMES[step - 1]}</span>
              <span className="text-[#736B60]">{step} of {STEP_NAMES.length}</span>
            </div>
            <div className="grid grid-cols-4 gap-1 h-1.5" aria-hidden="true">
              {STEP_NAMES.map((name, index) => (
                <div key={name} className={`rounded-full ${index < step ? 'bg-[#5B7F63]' : 'bg-[#E6E0D4]'}`} />
              ))}
            </div>
          </div>
        )}

        {problem && <p className="text-[12.5px] leading-snug text-[#2C2924]" title="The strongest reason to write to this business">{problem}</p>}

        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          {service && <Chip tone={GOOD} title={`Offer them: ${service.name}, ${priceOf(service)}`}>{service.short}</Chip>}
          {isLeadSuppressed(lead) && <Chip tone={PROBLEM} title="On the do-not-contact list">Do not contact</Chip>}
          {showStatus && <Chip tone={INFO}>{lead.status === 'verification_required' && needsManualCheck(lead) ? 'Needs your check' : statusLabel(lead.status)}</Chip>}
          {isDuplicate && <Chip tone={NOTICE} title="Another lead has the same Google listing, phone number or website">Possible duplicate</Chip>}
          {hasOpenedPage(lead) && <Chip tone={GOOD} title="Somebody opened the page or the demo that you sent. Write or call now.">Opened your page</Chip>}
          {news && <Chip tone="bg-[#EFE9F0] text-[#7A6683]" title={news}><Sparkles className="h-3 w-3" /> Something new</Chip>}
          {!step && leadScore(lead) === null && <Chip tone={NOTICE}>No score</Chip>}
          {showWebsite && <Chip>{websiteLabel(quality)}</Chip>}
          {channel && (
            <Chip tone={INFO} title={lead.draft?.channel ? 'A message draft is ready for this channel' : lead.contactStrategy?.approach}>
              {channel === 'whatsapp' ? <MessageSquare className="h-3 w-3" /> : channel === 'email' ? <Mail className="h-3 w-3" /> : null}
              {channelLabel(channel)}
            </Chip>
          )}

        </div>

        {detailed && (
          <dl className="space-y-1 text-[12px] leading-snug text-[#58524A]">
            {others.length > 0 && <div><dt className="inline text-[#736B60]">Also: </dt><dd className="inline">{others.join(', ')}</dd></div>}
            {(email || lead.raw.phone) && (
              <div>
                <dt className="sr-only">Contact</dt>
                <dd className="break-words">
                  {owner?.name && <span className="block">Ask for {owner.name}</span>}
                  {email && <span className="block" title={source?.note}>{email}</span>}
                  {lead.raw.phone && <span className="block">{lead.raw.phone}</span>}
                </dd>
              </div>
            )}
            {quality && <div><dt className="sr-only">Website</dt><dd>{websiteLabel(quality)}</dd></div>}
          </dl>
        )}

        {question && (
          <p className={`text-[12px] leading-snug text-[#8a6431] ${detailed ? '' : 'line-clamp-3'}`} title={question}>
            <strong>Question: </strong>{question}
          </p>
        )}

        {(reason || nextCheck !== null) && (
          <p className="text-[12px] text-[#58524A] leading-relaxed">
            {reason}
            {nextCheck !== null && ` Next check: ${new Date(nextCheck).toLocaleDateString()}.`}
          </p>
        )}
      </div>

      {lead.status === 'awaiting_approval' && (
        <div className="pt-2 border-t border-[#F0EBE0] flex flex-wrap items-center gap-2">
          {blocker && <p className="w-full text-[11.5px] leading-snug text-[#8a6431]">{blocker}</p>}
          <button
            type="button"
            onClick={stop(onReject)}
            className="flex-1 py-1.5 px-2 rounded-lg text-[12px] font-medium text-[#A85F4F] bg-[#FFF4F1] hover:bg-[#F9DDD8] transition-colors cursor-pointer"
          >
            Reject
          </button>
          <button
            type="button"
            onClick={stop(onApprove)}
            disabled={Boolean(blocker) || !onApprove}
            title={blocker || 'Approve the draft. Nothing is sent yet'}
            className="flex-1 py-1.5 px-2 rounded-lg text-[12px] font-medium bg-[#5B7F63] hover:bg-[#4B6B53] text-white transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Approve
          </button>
        </div>
      )}

      {(question || lead.status === 'qualified_no_contact') && (
        <div className="pt-2 border-t border-[#F0EBE0]">
          <button
            type="button"
            onClick={stop(onOpen)}
            title={question ? 'Opens the lead. There you say if it is the right business, or reject it' : 'Opens the lead. The text to use is in its Message tab'}
            className="w-full py-1.5 px-2 rounded-lg text-[12px] font-medium border border-[#CAD8E2] bg-[#E9EEF2] hover:bg-[#DDE6ED] text-[#405B73] transition-colors cursor-pointer"
          >
            {question ? 'Answer question…' : 'Open and contact…'}
          </button>
        </div>
      )}

      {lead.status === 'approved' && (
        <button
          type="button"
          onClick={stop(appSends ? onOpen : onSend)}
          disabled={isSample}
          title={isSample ? 'This is a sample lead, so it cannot be sent' : appSends ? 'Opens the lead. You send the email there' : 'Records the message as sent. Prospera does not deliver it for you'}
          className="w-full py-1.5 px-2 rounded-lg text-[12px] font-medium border border-[#CAD8E2] bg-[#E9EEF2] hover:bg-[#DDE6ED] text-[#405B73] flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Send className="h-3.5 w-3.5" /> {appSends ? 'Send email…' : 'Mark as sent'}
        </button>
      )}

      {detailed && onCheckAgain && ['verification_required', 'qualified_no_contact', 'nurture'].includes(lead.status) && (
        <button
          type="button"
          onClick={stop(onCheckAgain)}
          title="Reads the website, the reviews and the address again"
          className="w-full py-1.5 px-2 rounded-lg text-[12px] font-medium border border-[#E6E0D4] text-[#58524A] hover:bg-[#F4F1EA] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Check again now
        </button>
      )}
    </div>
  );
};
