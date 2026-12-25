import React from 'react';
import type { HarvestedSignal, LeadRecord, LeadTruthClaim, OutreachAttempt } from '../../types';
import { channelLabel, formatValue, humanize, statusLabel, type Tone } from '../../lib/labels';
import { factInWords, signalSource, sourceName } from '../../lib/leadFacts';
import { canSolve } from '../../../lib/signals/signalList';
import { Badge, body, Facts, line, More, muted, Note, Out, Section, strong } from './LeadKit';

const dateOf = (value?: string | null) => (value ? new Date(value).toLocaleDateString() : 'date not saved');
const timeOf = (value?: string | null) => (value ? new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'time not saved');
const isWebAddress = (value?: string | null): value is string => /^https?:\/\//i.test(value || '');

/** Where a fact comes from, with a link when there is one. */
const Origin: React.FC<{ name: string; url?: string | null; seen?: string | null }> = ({ name, url, seen }) => (
  <span className={`text-[12px] ${muted}`}>{isWebAddress(url) ? <Out href={url}>{name}</Out> : name}, {dateOf(seen)}</span>
);

// ---- Signals ------------------------------------------------------------------------

const GROUPS: Array<{ kind: HarvestedSignal['kind']; title: string; score: 'painScore' | 'moneyScore' | 'changeScore' | null; notOurs?: boolean }> = [
  { kind: 'pain', title: 'Problems that you could solve', score: 'painScore' },
  { kind: 'pain', title: 'Also wrong, but none of your services repairs it', score: null, notOurs: true },
  { kind: 'money', title: 'Signs that they can pay', score: 'moneyScore' },
  { kind: 'change', title: 'New since an earlier check', score: 'changeScore' },
  { kind: 'engagement', title: 'What they did with your page', score: null },
];
/** We opened these addresses ourselves. */
const TESTED = new Set(['inquiry_form_broken', 'booking_path_broken']);
const HINTS = new Set(['directional_review_pain', 'form_capture_at_risk', 'regulars_without_app', 'hiring_office_staff']);

const Signal: React.FC<{ signal: HarvestedSignal }> = ({ signal }) => {
  const value = (signal.value && typeof signal.value === 'object' ? signal.value : {}) as Record<string, unknown>;
  const hint = HINTS.has(signal.type) || value.directional === true || value.capped === true;
  const compared = signal.kind === 'change' && signal.previousValue !== undefined && signal.currentValue !== undefined;
  return (
    <li className={`border-t pt-2.5 ${line}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`font-medium ${strong}`}>{humanize(signal.type)}</span>
        {signal.corroborated && <Badge tone="good" title="A second, different source shows the same">Two sources</Badge>}
        {TESTED.has(signal.type) && <Badge tone="info" title="We opened the address ourselves. Nothing was sent">Tested by us</Badge>}
        {hint && <Badge tone="warn" title="Good for sorting leads, but no proof">Only a hint</Badge>}
        {signal.freshness != null && signal.freshness < 0.7 && <Badge title="It counts for less than a new one">Getting old</Badge>}
      </div>
      <p className={body}>{signal.detail}</p>
      {compared && <p className={muted}>{formatValue(signal.previousValue)} → {formatValue(signal.currentValue)}</p>}
      <Origin name={signalSource(signal)} url={signal.sourceUrl} seen={signal.observedAt} />
      {signal.kind === 'change' && signal.expiresAt && <span className={`text-[12px] ${muted}`}>. Counts until {dateOf(signal.expiresAt)}</span>}
    </li>
  );
};

const Signals: React.FC<{ lead: LeadRecord }> = ({ lead }) => {
  const harvest = lead.signalHarvest;
  if (!harvest) return null;
  const signals = [...(harvest.signals || [])].sort((a, b) => b.weight - a.weight);
  const groups = GROUPS.map((group) => ({ ...group, items: signals.filter((signal) => signal.kind === group.kind && (signal.kind !== 'pain' || canSolve(signal.type) !== Boolean(group.notOurs))) })).filter((group) => group.items.length);
  return (
    <Section title="What we found, and where" aside={`${signals.length} ${signals.length === 1 ? 'sign' : 'signs'}, read on ${dateOf(harvest.harvestedAt)}`}>
      {!groups.length && <p className={body}>No sign of a problem or of many customers was found.</p>}
      {groups.map((group) => (
        <div key={group.title}>
          <p className="flex items-baseline justify-between gap-3 pb-2">
            <span className={`text-[12.5px] font-semibold ${body}`}>{group.title}</span>
            {group.score && <span className={`text-[12px] ${muted}`}>{harvest[group.score] ?? 0} of 100</span>}
          </p>
          <ul className="space-y-2.5">{group.items.map((signal) => <Signal key={signal.type} signal={signal} />)}</ul>
        </div>
      ))}
    </Section>
  );
};

// ---- Contact details ----------------------------------------------------------------

const EMAIL_CHECKERS: Record<string, string> = {
  dns: 'Mail server test', quickemailverification: 'QuickEmailVerification', zerobounce: 'ZeroBounce', hunter: 'Hunter', serpapi: 'SerpAPI', duckduckgo: 'DuckDuckGo', tavily: 'Tavily',
};
const EMAIL_RESULTS: Record<string, { text: string; tone: Tone | 'none' }> = {
  valid: { text: 'exists', tone: 'good' }, invalid: { text: 'does not exist', tone: 'bad' }, catch_all: { text: 'the server accepts every address', tone: 'warn' },
  disposable: { text: 'a throw-away address', tone: 'bad' }, unknown: { text: 'no clear answer', tone: 'warn' },
};
const PLACES: Record<string, string> = {
  official_site: 'Their website', json_ld: 'Their website', directory: 'Google listing', social_bio: 'Their social page', link_hub: 'Their link page',
  web_search: 'Another web page', search: 'Another web page', hunter: 'Hunter', prospera_inference: 'Guessed, then checked',
};

const ContactSearch: React.FC<{ lead: LeadRecord }> = ({ lead }) => {
  const found = lead.enrichment?.contactDiscovery;
  const checks = lead.enrichment?.contactResearch || [];
  const details = [...(found?.emails || []), ...(found?.phones || [])];
  if (!details.length && !checks.length) return null;
  return (
    <Section title="Contact details, and how they were checked">
      {details.length > 0 && (
        <ul className="space-y-1.5">
          {details.map((item, index) => (
            <li key={`${item.kind}-${item.value}-${index}`} className="flex flex-wrap items-baseline gap-x-2">
              <span className={`break-all ${strong}`}>{item.value}</span>
              <Origin name={PLACES[item.source] || humanize(item.source)} url={item.sourceUrl} seen={item.observedAt} />
            </li>
          ))}
        </ul>
      )}
      {checks.length > 0 && (
        <ul className="space-y-2.5">
          {checks.map((check, index) => {
            const result = check.email && check.emailStatus ? EMAIL_RESULTS[check.emailStatus] : null;
            return (
              <li key={`${check.provider}-${index}`} className={`border-t pt-2.5 ${line}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`font-medium ${strong}`}>{EMAIL_CHECKERS[check.provider] || humanize(check.provider)}</span>
                  {check.status !== 'completed' && <Badge tone={check.status === 'failed' ? 'bad' : 'none'}>{check.status === 'failed' ? 'Did not work' : 'Not used'}</Badge>}
                  {check.email && <span className={`break-all ${body}`}>{check.email}</span>}
                  {result && <Badge tone={result.tone}>{result.text}</Badge>}
                </div>
                {check.evidence?.length > 0 && <p className={muted}>{check.evidence.join(' ')}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
};

// ---- Stored facts -------------------------------------------------------------------

const SOURCE_NAMES: Record<string, string> = { directory: 'Google listing', website: 'Their website', social: 'Social page', search: 'Web search', operator: 'You', outcome: 'What happened after contact' };
const CLAIM_STATUS: Record<string, { text: string; tone: Tone | 'none'; title: string }> = {
  corroborated: { text: 'Two sources', tone: 'good', title: 'Two different sources give the same value' },
  single_source: { text: 'One source', tone: 'none', title: 'Only one source gives this value' },
  stale: { text: 'Out of date', tone: 'warn', title: 'It was read so long ago that it may have changed' },
  conflicted: { text: 'Sources disagree', tone: 'bad', title: 'Another source gives another value' },
};

const StoredFacts: React.FC<{ claims: LeadTruthClaim[]; validation: any[]; loading: boolean }> = ({ claims, validation, loading }) => {
  // The signals stand in their own card, with the same sources.
  // Two sources that say the same stand together in one row.
  const facts = claims.filter((claim) => !claim.predicate.startsWith('signal_'));
  const rows = new Map<string, LeadTruthClaim[]>();
  for (const claim of facts) {
    const { name, text } = factInWords(claim);
    rows.set(`${name}|${text}`, [...(rows.get(`${name}|${text}`) || []), claim]);
  }
  const statusOf = (claim: LeadTruthClaim) => validation.find((item) => item.claimId === claim.id)?.status as string | undefined;
  const count = (status: string) => [...rows.values()].filter(([claim]) => statusOf(claim) === status).length;
  const summary = Object.entries(CLAIM_STATUS).map(([status, { text }]) => [text, count(status)] as const).filter(([, number]) => number);
  return (
    <Section title="Facts and their sources" aside={loading ? 'Loading…' : summary.map(([text, number]) => `${text}: ${number}`).join(' · ')}>
      {!facts.length && !loading && <p className={body}>No facts have been saved for this lead yet.</p>}
      <ul className="space-y-2">
        {[...rows.entries()].map(([key, same]) => {
          const claim = same[0];
          const fact = factInWords(claim);
          const status = CLAIM_STATUS[statusOf(claim) || ''];
          return (
            <li key={key} className={`grid grid-cols-1 gap-x-4 border-t pt-2 sm:grid-cols-[9rem_minmax(0,1fr)_auto] ${line}`}>
              <span className={muted}>{fact.name}</span>
              <span className="min-w-0"><span className={`break-words ${strong}`}>{fact.text}</span><span className="flex flex-wrap gap-x-4">{same.map((item) => <Origin key={item.id} name={SOURCE_NAMES[item.source?.kind] || humanize(item.source?.kind)} url={item.source?.url} seen={item.source?.observedAt} />)}</span></span>
              {status && <span><Badge tone={status.tone} title={status.title}>{status.text}</Badge></span>}
            </li>
          );
        })}
      </ul>
    </Section>
  );
};

// ---- History ------------------------------------------------------------------------

/** Steps of the app itself that last a moment. They are hidden behind "Show every step". */
const PASSING = new Set(['found', 'enriching', 'enriched', 'scored', 'drafting']);

const DECISIONS: Record<string, string> = { approved: 'Approved', rejected: 'Rejected', score_overridden: 'Score changed', draft_edited: 'Message changed' };

const CAME_BACK: Record<string, string> = {
  bounce_hard: 'came back, the address does not exist', bounce_soft: 'could not be delivered', blocked: 'refused by their mail server', dropped: 'stopped by SendCorex',
};

function whatBecameOfIt({ status, report, providerMessageId }: OutreachAttempt): string {
  if (report === 'complaint') return ': marked as spam';
  if (status === 'failed') return `: ${CAME_BACK[report || ''] || 'came back'}`;
  if (status === 'sending') return ': no clear answer yet if it went out';
  if (status === 'delivered') return ': sent by the app, arrived';
  return providerMessageId ? ': sent by the app' : '';
}

const History: React.FC<{ packet: any }> = ({ packet }) => {
  const steps: any[] = [...(packet.statusTransitions || [])].reverse();
  const main = steps.filter((step) => !PASSING.has(step.toStatus));
  const contacts: OutreachAttempt[] = packet.outreachAttempts || [];
  const decisions: any[] = (packet.humanReviews || []).filter((review: any) => DECISIONS[review.action]);
  const cost = Number(packet.costs?.totalUsd || 0);
  const Step: React.FC<{ step: any }> = ({ step }) => (
    <li className="flex flex-wrap justify-between gap-x-3"><span className={strong}>{statusLabel(step.toStatus)}</span><span className={muted}>{timeOf(step.changedAt)}</span></li>
  );
  return (
    <Section title="History">
      <Facts rows={[
        ['First seen', packet.sourceObservations?.length > 0 && <span className="flex flex-col">{packet.sourceObservations.map((seen: any, index: number) => <Origin key={index} name={sourceName(seen.sourceKind)} url={seen.sourceUrl} seen={seen.observedAt} />)}</span>],
        ['Contacted', contacts.length > 0 && <span className="flex flex-col">{contacts.map((attempt) => <span key={attempt.idempotencyKey || attempt.createdAt}>{channelLabel(attempt.channel)}, {timeOf(attempt.createdAt)}{whatBecameOfIt(attempt)}</span>)}</span>],
        ['Your decisions', decisions.length > 0 && <span className="flex flex-col">{decisions.map((review) => <span key={review.id}>{DECISIONS[review.action]}{review.reason ? `: ${review.reason}` : ''}, {timeOf(review.completedAt || review.startedAt)}</span>)}</span>],
        ['Cost', cost > 0 && `$${cost.toFixed(4)} (${[...new Set((packet.costs.entries || []).map((entry: any) => humanize(entry.provider)))].join(', ')})`],
      ]} />
      {main.length > 0 && <ul className={`space-y-1 border-t pt-3 ${line}`}>{main.slice(0, 8).map((step, index) => <Step key={index} step={step} />)}</ul>}
      {steps.length > main.length && <More label={`Show every step (${steps.length})`}><ul className="space-y-1">{steps.map((step, index) => <Step key={index} step={step} />)}</ul></More>}
    </Section>
  );
};

/** The proof behind the overview: every sign, contact detail and stored fact with its source, and what happened so far. */
export const LeadEvidence: React.FC<{
  lead: LeadRecord;
  reviewPacket?: any;
  claims: LeadTruthClaim[];
  loading: boolean;
  error?: string | null;
}> = ({ lead, reviewPacket, claims, loading, error }) => (
  <div className="mx-auto max-w-4xl space-y-5">
    {lead.enrichment?.promptInjectionDetected && <Note tone="warn">Text on their website looked like orders for an AI. No AI ever got to read it.</Note>}
    <Signals lead={lead} />
    <ContactSearch lead={lead} />
    <StoredFacts claims={claims} validation={reviewPacket?.claimValidation || []} loading={loading} />
    {error && <p role="alert" className="text-[12.5px] text-[#A85F4F] dark:text-[#ff7b72]">The history could not be loaded: {error}</p>}
    {reviewPacket && <History packet={reviewPacket} />}
  </div>
);
