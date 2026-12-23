import React from 'react';
import { CheckSquare, Square, Mail, MessageSquare, Scale, Send, RefreshCw } from 'lucide-react';
import { LeadRecord, LeadStatus } from '../types';
import {
  channelLabel,
  contactGrade,
  dispositionLabel,
  priorityLabel,
  approvalBlocker,
  firstCheckLabel,
  statusLabel,
  websiteLabel,
} from '../lib/labels';

export const isLeadSuppressed = (lead: LeadRecord) =>
  Boolean(lead.contactStrategy?.suppressionState?.isSuppressed || (lead.raw as any)?.suppressionState?.isSuppressed);

export const leadPriority = (lead: LeadRecord) => lead.priority || lead.scoring?.priority || null;

/** Unfinished leads store 0; treat that as "no score yet", not as a bad score. */
export const leadScore = (lead: LeadRecord): number | null => {
  const score = lead.finalScore ?? lead.scoring?.score ?? 0;
  return score > 0 ? score : null;
};

const STEPS: Partial<Record<LeadStatus, { step: number; label: string }>> = {
  found: { step: 1, label: 'Found' },
  enriching: { step: 2, label: 'Checking website' },
  enriched: { step: 2, label: 'Website checked' },
  intelligence_gathered: { step: 3, label: 'Researching business' },
  scoring: { step: 4, label: 'Scoring' },
  scored: { step: 4, label: 'Scored' },
  arbitrating: { step: 5, label: 'Double-checking score' },
  arbitrated: { step: 5, label: 'Score double-checked' },
  drafting: { step: 6, label: 'Writing draft' },
  drafted: { step: 6, label: 'Draft written' },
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
  const priority = leadPriority(lead);
  if (score === null) return null;
  return (
    <span
      title={`Score ${score} out of 100 · ${priorityLabel(priority)}`}
      className={`shrink-0 px-2 py-0.5 rounded-full text-[12px] font-semibold ${score >= 75 ? GOOD : score >= 50 ? NOTICE : NEUTRAL}`}
    >
      {score}
    </span>
  );
};

/** Plain wording for the signals that matter when scanning a list. */
const SIGNAL_CHIPS: Array<{ types: string[]; label: string; title: string; tone: string }> = [
  { types: ['ads_to_weak_landing'], label: 'Ads lead to a weak page', title: 'Pays for ads that open a broken or slow page', tone: NOTICE },
  { types: ['customer_reported_unreachable'], label: 'Customers say nobody answers', title: 'Seen in public reviews', tone: PROBLEM },
  { types: ['emergency_promise_closed_hours'], label: 'Promises 24/7, but closes', title: 'The website promises help at any hour, but the Google hours say closed', tone: PROBLEM },
  { types: ['booking_path_broken', 'inquiry_form_broken'], label: 'Contact link does not work', title: 'We opened the link twice and the page does not exist', tone: PROBLEM },
  { types: ['meta_active_ads', 'meta_sustained_ads'], label: 'Runs Facebook ads', title: 'Active ads found on Facebook or Instagram', tone: INFO },
  { types: ['google_ads_active'], label: 'Runs Google ads', title: 'Found in Google\'s public list of ads', tone: INFO },
  { types: ['google_ads_pixel'], label: 'Tracks Google ads', title: 'Google Ads tag found on the website', tone: INFO },
  { types: ['call_tracking'], label: 'Pays for call tracking', title: 'Phone calls are worth money to this business', tone: INFO },
  { types: ['meta_pixel'], label: 'Tracks Facebook ads', title: 'Facebook tracking tag found on the website', tone: INFO },
  { types: ['booking_saas'], label: 'Uses a booking tool', title: 'An online booking service was found', tone: INFO },
  { types: ['aggregator_listing'], label: 'Listed on a marketplace', title: 'Found on a directory or marketplace', tone: INFO },
];

const needsManualCheck = (lead: LeadRecord) =>
  Boolean(
    lead.enrichment?.promptInjectionDetected ||
      (lead.verificationReasons || []).some((reason) => /prompt injection|instruction-like|external.*metadata/i.test(reason))
  );

const emailSourceChip = (lead: LeadRecord) => {
  const address = lead.enrichment?.detectedEmail?.toLowerCase();
  // Older leads used other names for the same places.
  const source: string | undefined = lead.enrichment?.contactDiscovery?.emails?.find((email) => email.value.toLowerCase() === address)?.source;
  if (!source) return null;
  if (lead.raw.contactVerification?.email === 'invalid') return <Chip tone={PROBLEM} title="The mail server says this address does not exist">Dead email</Chip>;
  switch (source) {
    case 'official_site': case 'json_ld': case 'link_hub': case 'directory': case 'prospera_deep_crawl':
      return <Chip tone={GOOD} title="The business publishes this address itself">Email from website</Chip>;
    case 'social_bio': case 'prospera_social_bio':
      return <Chip tone={INFO} title="Found in the business's public social profile">Email from social profile</Chip>;
    case 'web_search': case 'search':
      return <Chip tone={INFO} title="Found on another page about this business">Email found online</Chip>;
    case 'hunter':
      return <Chip tone={INFO} title="Hunter lists this address for their website">Email from Hunter</Chip>;
    case 'prospera_inference':
      return <Chip tone={NOTICE} title="A usual inbox name that the email checker confirmed. The business does not publish it">Guessed email</Chip>;
    default:
      return null;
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
  onReconcile?: () => void;
}

export const LeadCard: React.FC<LeadCardProps> = ({
  lead, isSelected, isDuplicate, detailed, showStatus, onOpen, onToggleSelect, onApprove, onReject, onSend, onReconcile,
}) => {
  const isSample = Boolean(lead.raw?.isSynthetic || lead.isSynthetic);
  const progress = STEPS[lead.status];
  const channel = lead.draft?.channel || lead.contactStrategy?.recommendedChannel;
  const grade = lead.contactabilityGrade;
  const recheckAt = (lead as any).nextReviewAt || (lead as any).recheckAfter;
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
            <p className="text-[12px] text-[#736B60] truncate mt-0.5" title={`${lead.raw.category || 'Local business'} · ${lead.raw.city || lead.raw.address}`}>
              {lead.raw.category || 'Local business'} · {lead.raw.city || (lead.raw.address || '').split(',')[0]}
            </p>
          </div>
          <ScoreBadge lead={lead} />
        </div>

        {progress && (
          <div className="space-y-1" title={`Step ${progress.step} of 6`}>
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-medium text-[#5C7690]">{progress.label}</span>
              <span className="text-[#736B60]">{progress.step} of 6</span>
            </div>
            <div className="grid grid-cols-6 gap-1 h-1.5" aria-hidden="true">
              {[1, 2, 3, 4, 5, 6].map((step) => (
                <div key={step} className={`rounded-full ${step <= progress.step ? 'bg-[#5B7F63]' : 'bg-[#E6E0D4]'}`} />
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          {isLeadSuppressed(lead) && <Chip tone={PROBLEM} title="On the do-not-contact list">Do not contact</Chip>}
          {showStatus && <Chip tone={INFO}>{lead.status === 'verification_required' && needsManualCheck(lead) ? 'Needs your check' : statusLabel(lead.status)}</Chip>}
          {isDuplicate && <Chip tone={NOTICE} title="Another lead has the same phone, website or name and city">Possible duplicate</Chip>}
          {lead.arbiter && !lead.arbiter.agrees && (
            <Chip tone="bg-[#EFE9F0] text-[#7A6683]" title="The second check changed this score"><Scale className="h-3 w-3" /> Re-scored</Chip>
          )}
          {!progress && leadScore(lead) === null && <Chip tone={NOTICE}>No score</Chip>}
          {lead.enrichment?.websiteQuality && <Chip>{websiteLabel(lead.enrichment.websiteQuality)}</Chip>}
          {channel && (
            <Chip tone={INFO} title={lead.draft?.channel ? 'A message draft is ready for this channel' : lead.contactStrategy?.approach}>
              {channel === 'whatsapp' ? <MessageSquare className="h-3 w-3" /> : channel === 'email' ? <Mail className="h-3 w-3" /> : null}
              {channelLabel(channel)}
            </Chip>
          )}

          {detailed && (
            <>
              {leadPriority(lead) && <Chip>{priorityLabel(leadPriority(lead))}</Chip>}
              {lead.disposition && <Chip tone={lead.disposition === 'hot' ? GOOD : NEUTRAL}>{dispositionLabel(lead.disposition)}</Chip>}
              {grade && <Chip tone={grade === 'C0' ? PROBLEM : NEUTRAL} title={contactGrade(grade).detail}>{contactGrade(grade).label}</Chip>}
              {lead.raw.yieldAssessment?.yieldBand && (
                <Chip title={`Quick look at the listing, reviews and contact routes: ${lead.raw.yieldAssessment.yieldScore ?? '—'} out of 100`}>First check: {firstCheckLabel(lead.raw.yieldAssessment.yieldBand).toLowerCase()}</Chip>
              )}
              {emailSourceChip(lead)}
              {SIGNAL_CHIPS.filter((chip) => lead.signalHarvest?.signals?.some((signal) => chip.types.includes(signal.type))).map((chip) => (
                <Chip key={chip.label} tone={chip.tone} title={chip.title}>{chip.label}</Chip>
              ))}
              {lead.buyerIntelligence?.likelyDecisionMakerRole && (
                <Chip title="Likely decision maker">Ask for: {lead.buyerIntelligence.likelyDecisionMakerRole}</Chip>
              )}
            </>
          )}
        </div>

        {detailed && (lead.nurtureReason || (lead.status === 'verification_required' && !needsManualCheck(lead))) && (
          <p className="text-[12px] text-[#58524A] leading-relaxed">
            {lead.nurtureReason || 'Will be checked again automatically.'}
            {recheckAt && ` Next check: ${new Date(recheckAt).toLocaleDateString()}.`}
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

      {lead.status === 'approved' && (
        <button
          type="button"
          onClick={stop(onSend)}
          disabled={isSample}
          title={isSample ? 'This is a sample lead, so it cannot be sent' : 'Records the message as sent. Prospera does not deliver it for you'}
          className="w-full py-1.5 px-2 rounded-lg text-[12px] font-medium border border-[#CAD8E2] bg-[#E9EEF2] hover:bg-[#DDE6ED] text-[#405B73] flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Send className="h-3.5 w-3.5" /> Mark as sent
        </button>
      )}

      {detailed && onReconcile && ['verification_required', 'qualified_no_contact', 'nurture'].includes(lead.status) && (
        <button
          type="button"
          onClick={stop(onReconcile)}
          title="Work out the right stage again from the latest data"
          className="w-full py-1.5 px-2 rounded-lg text-[12px] font-medium border border-[#E6E0D4] text-[#58524A] hover:bg-[#F4F1EA] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Check stage again
        </button>
      )}
    </div>
  );
};
