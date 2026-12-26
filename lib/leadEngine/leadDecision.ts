import type {
  ContactabilityRung, ContactRoute, ConversionTier, EnrichmentOutput, HarvestedSignal, LeadDisposition, LeadRecord,
  RawLeadData, SalesPriority, ScoringBreakdown, ScoringDimension, ScoringOutput, SignalHarvestOutput,
} from '../../src/types';
import { effectivePainWeight } from '../signals/signalClusters';
import { signalLabel } from '../signals/signalList';
import { buildContactRoutes, contactGrade } from './contactRoutes';
import { DEMAND_SIGNALS } from './leadGenModes';
import { permissionNeeded } from './permission';
import { publicBodyReason } from './publicBody';
import { matchServices, serviceById, type Service } from './services';
import { findTrade, type JobValue } from './trades';

/**
 * The one place that decides what a lead is worth and what happens next. It
 * reads only collected facts: no AI, no network, so the same facts always give
 * the same answer.
 *
 * A good lead has three pieces: a problem that one of our services solves,
 * proof of demand, and an email address. All three, clearly: hot. One missing: warm,
 * which still gets one short email or one call. Two missing: kept for later.
 * Only a hard fact rejects a business; a missing fact never does.
 */
export type NextStep = 'write_email' | 'contact_by_hand' | 'check_identity' | 'wait' | 'stop';

export interface LeadDecision {
  score: number;
  breakdown: ScoringBreakdown;
  adjustments: Array<{ reason: string; points: number }>;
  disposition: LeadDisposition;
  priority: SalesPriority;
  tier: ConversionTier | null;
  nextStep: NextStep;
  /** Why, in words that a person can read. */
  reason: string;
  recheckAfter: string | null;
  routes: ContactRoute[];
  contactability: ContactabilityRung;
  /** The law asks for permission before a first email to this business. */
  emailBlockedBy: string | null;
  identityConfidence: number;
  commercialFit: number;
  painEvidence: number;
  evidenceConfidence: number;
  /** What we would offer. Null: no clue shows what this business needs. */
  service: Service | null;
  topProblem: HarvestedSignal | null;
  /** The clue behind the service when no problem is clear. It is good for a question, not for a claim. */
  hint: HarvestedSignal | null;
  topDemand: HarvestedSignal | null;
  /** An address could still lift this lead over the minimum, so looking for one is worth a free credit. */
  worthFindingEmail: boolean;
}

export const DEFAULT_MIN_SCORE = 45;

/** What each part can give. Together 100. */
const MAX = { inquiryLoss: 40, demand: 18, trade: 12, emailReach: 20, proof: 10 };
/** A signal total from which a part gives all its points. */
const FULL = 60;
const JOB_POINTS: Record<JobValue | 'unknown', number> = { very_high: 10, high: 8, medium: 6, low: 2, unknown: 4 };
/** A customer in need calls the next business when nobody answers. */
const URGENT_POINTS = 2;
const JOB_SIZE: Record<JobValue | 'unknown', string> = { very_high: 'very large', high: 'large', medium: 'medium', low: 'small', unknown: 'not known' };
const REACH: Record<ContactabilityRung, { points: number; words: string }> = {
  C1: { points: 20, words: 'We have a checked address of one person.' },
  C2: { points: 16, words: 'We have an address of one person. It is not checked.' },
  C3: { points: 12, words: 'We have a shared inbox.' },
  C4: { points: 5, words: 'We found no email address, only a contact form.' },
  C5: { points: 3, words: 'We found no email address, only a phone number or a social page.' },
  C0: { points: 0, words: 'We found no way to contact this business.' },
};
/** A problem counts from this weight. One old complaint or a site without booking is less. */
const PROBLEM_CLUE = 25;
const CLEAR_PROBLEM = 30;
const CLEAR_DEMAND = 25;
/** A problem this strong needs only one sign of demand next to it. */
const STRONG_PROBLEM = 40;
const MAX_AGE_DAYS = 90;

const DAY = 86_400_000;
const label = (signal: HarvestedSignal) => signalLabel(signal.type) || signal.detail;
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** A fact that ends it. Known before the website is read, so such a business costs nothing. */
export function reasonToStop(raw: RawLeadData): string | null {
  if (raw.businessStatus === 'CLOSED_PERMANENTLY' || raw.operatingStatus === 'permanently_closed') return 'Google shows that this business has closed for good.';
  if (raw.entityType === 'directory') return 'This is a directory of businesses, not a business.';
  if (raw.entityType === 'government_entity' || raw.entityType === 'public_institution') return 'This is a public body. It cannot buy from you directly.';
  const publicBody = publicBodyReason(raw);
  if (publicBody) return publicBody;
  return raw.commercialEligibility === 'excluded' ? 'This is not a business that can buy from you.' : null;
}

/** Something that only a person can settle, or that the next check may settle. */
function openQuestion(raw: RawLeadData): { question: string; confidence: number } | null {
  if (raw.possibleDuplicateUnresolved) return { question: 'This may be the same business as another lead.', confidence: 55 };
  const status = raw.verificationStatus || '';
  if (status === 'needs_review' && raw.verificationReasons?.length) return { question: raw.verificationReasons.at(-1)!, confidence: 55 };
  if (['needs_review', 'unverified', 'web_unverified', 'social_unverified'].includes(status)) {
    return { question: 'We could not confirm the phone and the address of this business.', confidence: 65 };
  }
  return null;
}

function strongest(signals: HarvestedSignal[], types: readonly string[]): HarvestedSignal | null {
  return signals.filter((signal) => types.includes(signal.type)).sort((a, b) => effectivePainWeight(b) - effectivePainWeight(a))[0] || null;
}

function part(score: number, max: number, reasoning: string, signals: HarvestedSignal[] = []): ScoringDimension {
  const evidenceClaimIds = [...new Set(signals.flatMap((signal) => signal.truthClaimIds || []))];
  return {
    score, max, reasoning,
    evidence: signals.map((signal) => signal.detail).slice(0, 4),
    confidence: signals.some((signal) => signal.corroborated) ? 'high' : signals.length ? 'medium' : 'low',
    ...(evidenceClaimIds.length ? { evidenceClaimIds } : {}),
  };
}

export function decideLead(input: {
  raw: RawLeadData;
  enrichment: EnrichmentOutput;
  harvest: SignalHarvestOutput;
  /** The lowest score that the user wants to see. */
  minScore?: number;
  /** The user decided to go on with this lead, so neither a low score nor a missing piece parks it. */
  goOn?: boolean;
  now?: Date;
}): LeadDecision {
  const { raw, enrichment, harvest, minScore = DEFAULT_MIN_SCORE, goOn = false, now = new Date() } = input;
  const inDays = (days: number) => new Date(now.getTime() + days * DAY).toISOString();
  const signals = harvest.signals || [];
  const routes = buildContactRoutes(raw, enrichment, now.getTime());
  const grade = contactGrade(routes);
  const emailBlockedBy = permissionNeeded(raw, enrichment, 'email');
  const canEmail = ['C1', 'C2', 'C3'].includes(grade) && !emailBlockedBy;
  const reach = canEmail || !['C1', 'C2', 'C3'].includes(grade) ? REACH[grade] : { points: REACH.C5.points, words: emailBlockedBy! };
  const trade = findTrade(raw.category) || findTrade(raw.requestedCategory);

  const match = matchServices(signals, raw)[0];
  const service = serviceById(match?.id);
  const clue = match?.clues.find((signal) => signal.kind === 'pain') || null;
  const problem = clue && effectivePainWeight(clue) >= PROBLEM_CLUE ? clue : null;
  const demand = strongest(signals, DEMAND_SIGNALS);
  const interest = signals.filter((signal) => signal.type.startsWith('demo_')).sort((a, b) => b.weight - a.weight)[0] || null;
  const clearProblem = Boolean(problem) && harvest.painScore >= CLEAR_PROBLEM;
  const clearDemand = Boolean(demand) && (harvest.moneyScore >= CLEAR_DEMAND || Boolean(problem && effectivePainWeight(problem) >= STRONG_PROBLEM));

  // The score: four parts and a few corrections, all of them shown on the lead.
  const stop = reasonToStop(raw);
  const question = openQuestion(raw);
  const reviewsRead = enrichment.reviewIntelligence?.analyzedReviewCount || 0;
  const emailChecked = routes.some((route) => route.type === 'email' && route.confidence === 'verified');
  const proven: Array<[boolean, number, string]> = [
    [!question, 30, 'who the business is'],
    [enrichment.websiteExistenceStatus === 'exists', 25, 'the website'],
    [enrichment.hasWebsite === false, 20, 'that there is no website'],
    [reviewsRead > 0, reviewsRead >= 5 ? 20 : 10, reviewsRead === 1 ? 'one review' : `${reviewsRead} reviews`],
    [Boolean(problem && (problem.corroborated || problem.type === 'customer_reported_unreachable')), 15, 'the problem, in a customer\'s words or from two sources'],
    [emailChecked, 10, 'the email address'],
  ];
  const evidenceConfidence = Math.min(100, proven.reduce((sum, [known, points]) => sum + (known ? points : 0), 0));
  const provenWords = proven.filter(([known]) => known).map(([, , words]) => words);
  const jobValue = trade?.jobValue || 'unknown';
  const urgent = trade?.demand === 'urgent';
  const share = (total: number, max: number) => Math.round(Math.min(1, total / FULL) * max);
  const demandSignals = signals.filter((signal) => signal.kind === 'money');
  const problemPoints = share(harvest.painScore, MAX.inquiryLoss);
  const breakdown: ScoringBreakdown = {
    // Three weak hints are not one real problem, and what another service would solve is no reason to buy this one.
    inquiryLoss: part(problem ? problemPoints : clue ? Math.min(problemPoints, MAX.inquiryLoss / 2) : 0, MAX.inquiryLoss,
      problem ? `${label(problem)}.` : clue ? `${label(clue)}. That is only a hint.` : raw.pickedService ? 'We found no problem that this service solves.' : 'We found no problem that you could solve.', signals.filter((signal) => signal.kind === 'pain')),
    customerValue: part(share(harvest.moneyScore, MAX.demand) + JOB_POINTS[jobValue] + (urgent ? URGENT_POINTS : 0), MAX.demand + MAX.trade,
      `${demand ? `${label(demand)}.` : 'We found no sign of many customers.'} Size of one job in this trade, our estimate: ${JOB_SIZE[jobValue]}.${urgent ? ' Customers of this trade need help at once.' : ''}`, demandSignals),
    emailReach: part(reach.points, MAX.emailReach, reach.words),
    proof: part(Math.round(evidenceConfidence / 10), MAX.proof, provenWords.length ? `Confirmed: ${provenWords.join(', ')}.` : 'Nothing is confirmed yet.'),
  };
  const textBack = (enrichment.siteTools || []).find((tool) => tool.kind === 'text_back');
  const change = signals.filter((signal) => signal.kind === 'change').sort((a, b) => effectivePainWeight(b) - effectivePainWeight(a))[0];
  const adjustments = [
    interest && { reason: label(interest), points: interest.type === 'demo_viewed' ? 10 : 20 },
    change && (harvest.changeScore || 0) >= 20 && { reason: `New since the last check: ${lower(label(change))}`, points: 5 },
    textBack && (!service || service.id === 'assistant') && problem?.type !== 'customer_reported_unreachable' && { reason: `Already uses a text-back tool (${textBack.name})`, points: -15 },
    ['franchise', 'centralized'].includes(raw.procurementModel || '') && { reason: 'Part of a chain, so the local office may not decide', points: -10 },
    trade?.crowded && { reason: 'Owners in this trade get sales emails every day', points: -5 },
  ].filter((item): item is { reason: string; points: number } => Boolean(item));
  const total = (parts: ScoringBreakdown) => Math.max(0, Math.min(100,
    Object.values(parts).reduce((sum, item) => sum + item!.score, 0) + adjustments.reduce((sum, item) => sum + item.points, 0)));
  const score = total(breakdown);

  // What happens next.
  const factsAge = Math.floor((now.getTime() - Date.parse(harvest.harvestedAt)) / DAY);
  const closedForNow = raw.businessStatus === 'CLOSED_TEMPORARILY' || raw.operatingStatus === 'temporarily_closed';
  const pieces = [problem, demand, canEmail].filter(Boolean).length;
  /** Somebody asked for it: the business tried the demo, or the user wants this lead or chose what to offer it. */
  const wanted = Boolean(interest) || goOn || Boolean(raw.pickedService);
  const later = (reason: string, days: number) => ({ disposition: 'nurture', nextStep: 'wait', reason, recheckAfter: inDays(days) }) as const;
  const outcome = ((): Pick<LeadDecision, 'disposition' | 'nextStep' | 'reason' | 'recheckAfter'> => {
    if (stop) return { disposition: 'reject', nextStep: 'stop', reason: stop, recheckAfter: null };
    if (closedForNow) return later('Google shows that this business is closed for now.', 60);
    if (!wanted && factsAge > MAX_AGE_DAYS) return later(`The facts are ${factsAge} days old, so the business must be checked again first.`, 0);
    if (!wanted && pieces < 2) {
      if (enrichment.unreadReason && enrichment.unreadReason !== 'gone') return later('We could not open the website, so we know too little. We try again soon.', 14);
      const missing = [!problem && 'no clear problem that you could solve', !demand && 'no sign of many customers', !canEmail && (reach === REACH[grade] ? 'no email address' : 'no address that we may write to')].filter(Boolean).join(' and ');
      const found = problem ? `${label(problem)}, but we found` : demand ? `${label(demand)}, but we found` : 'We found';
      return later(`${found} ${missing}.`, 60);
    }
    if (!wanted && score < minScore) return later(`The score of ${score} is below your minimum of ${minScore}.`, 60);
    // A website that did not answer today may answer the question in a few days. Otherwise only the user can.
    if (question) return { disposition: 'warm', nextStep: 'check_identity', reason: question.question, recheckAfter: enrichment.unreadReason && enrichment.unreadReason !== 'gone' ? inDays(3) : null };
    const nextStep = canEmail ? 'write_email' : 'contact_by_hand';
    if (interest) return { disposition: 'hot', nextStep, reason: `${label(interest)}. Answer them personally, today if you can.`, recheckAfter: null };
    if (clearProblem && clearDemand && canEmail) return { disposition: 'hot', nextStep, reason: `${label(problem!)}. ${label(demand!)}. ${reach.words}`, recheckAfter: null };
    if (pieces < 2 || (raw.pickedService && !problem)) return { disposition: 'warm', nextStep, reason: `${raw.pickedService ? `You chose to offer ${service!.short}` : 'You decided to go on with this lead'}.${problem || demand ? ` ${label((problem || demand)!)}.` : ''} ${reach.words}`, recheckAfter: null };
    const reason = !canEmail ? `${label(problem!)}. ${label(demand!)}. But ${lower(reach.words)} ${routes.some((route) => route.type === 'contact_form') ? 'Use their contact form or call them.' : 'Call them.'}`
      : !problem ? `${label(demand!)}, but we found ${clue ? `only a hint of a problem: ${lower(label(clue))}` : 'no problem that you could solve'}. Ask one short question first.`
        : !demand ? `${label(problem)}, but we found no sign of many customers. One short email is enough.`
          : `${label(problem)}. ${label(demand)}. One of these signs is weak, so one short email is enough.`;
    return { disposition: 'warm', nextStep, reason, recheckAfter: null };
  })();

  const priority: SalesPriority = outcome.disposition === 'hot' ? 'P1' : outcome.disposition === 'warm' ? (score >= 60 ? 'P2' : 'P3') : outcome.disposition === 'nurture' ? 'P4' : 'REJECT';
  const tiers: Partial<Record<SalesPriority, ConversionTier>> = { P1: 'S', P2: 'A', P3: 'B' };
  const customerValue = breakdown.customerValue!;
  return {
    ...outcome,
    score, breakdown, adjustments, priority, tier: tiers[priority] || null,
    routes, contactability: grade, emailBlockedBy, evidenceConfidence,
    identityConfidence: stop ? 10 : question ? question.confidence : 80 + (raw.placeId || raw.googleMapsUrl ? 10 : 0) + (raw.website ? 5 : 0) + (raw.phone ? 5 : 0),
    commercialFit: Math.round((customerValue.score / customerValue.max) * 100),
    painEvidence: harvest.painScore,
    service, topProblem: problem, hint: problem ? null : clue, topDemand: demand,
    worthFindingEmail: !stop && !closedForNow && !question && !emailBlockedBy && (goOn || Boolean(raw.pickedService) || (Boolean(problem || demand) && score - reach.points + REACH.C1.points >= minScore)),
  };
}

/** Everything that a decision changes on a stored lead, so that no two labels can disagree. */
export function decisionFields(decision: LeadDecision): Partial<LeadRecord> & { scoring: ScoringOutput } {
  const { score, priority, tier, disposition, contactability, routes, identityConfidence, commercialFit, painEvidence, recheckAfter } = decision;
  const nurtureReason = disposition === 'nurture' ? decision.reason : null;
  return {
    finalScore: score, priority, tier, disposition, contactability, contactabilityGrade: contactability, contactRoutes: routes,
    identityConfidence, commercialFit, painEvidence, nurtureReason, recheckAfter, nextReviewAt: recheckAfter,
    scoring: {
      score, priority, breakdown: decision.breakdown, adjustments: decision.adjustments, reasoning: decision.reason,
      evidenceConfidence: decision.evidenceConfidence,
      evidenceTier: decision.evidenceConfidence >= 70 ? 'verified' : decision.evidenceConfidence >= 50 ? 'supported' : 'thin',
      identityConfidence, commercialFit, painEvidence, contactability, nurtureReason, recheckAfter,
    },
  };
}
