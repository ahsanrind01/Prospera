import { EnrichmentOutput, RawLeadData } from '../../../src/types';
import { logger } from '../../../lib/core/logger';
import { MeteredProvider, settleReservation, tryReserve } from '../../../lib/budget/providerBudgetTracker';
import { getCachedContactResearch, setCachedContactResearch, contactResearchCacheKey } from './contactResearchCache';
import { pauseProvider, providerCircuitOpen, recordKeyOrPlanProblem, recordProviderFailure, recordProviderResponse } from '../../../lib/budget/providerCircuitBreaker';
import { searchWeb } from '../../webSearchFinder';
import { isOwnedBusinessWebsite } from '../../enrichment/lib/websiteUrl';
import { DIRECTORY_DOMAINS } from '../../webSearchFinder/classifier';

export interface ContactResearchResult {
  email?: string | null;
  emailStatus?: 'unknown' | 'valid' | 'invalid' | 'catch_all' | 'disposable' | null;
  phoneLineType?: 'mobile' | 'landline' | 'voip' | 'unknown' | null;
  phoneValid?: boolean | null;
  phoneNormalized?: string | null;
  records: NonNullable<EnrichmentOutput['contactResearch']>;
}

function usable(value?: string): boolean {
  return Boolean(value && !/^YOUR_|^MY_|^your_|^my_/i.test(value.trim()));
}

/** The business's own mail domain; null for a Facebook page, a directory or a shared host. */
function domainOf(website?: string | null): string | null {
  try { return website && isOwnedBusinessWebsite(website) ? new URL(website).hostname.replace(/^www\./, '') : null; } catch { return null; }
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
type EmailStatus = NonNullable<ContactResearchResult['emailStatus']>;
type ContactRecord = ContactResearchResult['records'][number];

/**
 * ZeroBounce lists shared inboxes (info@, sales@) under "do_not_mail" as a
 * marketing warning, not because they bounce. For a local business that inbox
 * is usually the right one, so it counts as deliverable.
 */
export function mapZeroBounceStatus(status: string, subStatus: string): EmailStatus {
  if (status === 'valid') return 'valid';
  if (status === 'catch-all') return 'catch_all';
  if (status === 'do_not_mail') {
    if (subStatus === 'role_based') return 'valid';
    if (subStatus === 'role_based_catch_all') return 'catch_all';
    return subStatus === 'disposable' ? 'disposable' : 'invalid';
  }
  return ['invalid', 'spamtrap', 'abuse'].includes(status) ? 'invalid' : 'unknown';
}

const DECISION_MAKER = /owner|founder|ceo|president|principal|director|partner|manager/i;

/** Owner or manager first, then the shared inbox, then anyone else Hunter knows. */
export function pickHunterEmail(emails: any[], domain: string): { email: string; status: EmailStatus } | null {
  const rank = (item: any) => (item.type === 'personal' && DECISION_MAKER.test(item.position || '') && Number(item.confidence) >= 70 ? 200 : item.type === 'generic' ? 100 : 0) + Number(item.confidence || 0) / 10;
  const best = emails
    .filter((item) => typeof item?.value === 'string' && EMAIL_PATTERN.test(item.value) && item.value.toLowerCase().endsWith(`@${domain}`))
    .sort((a, b) => rank(b) - rank(a))[0];
  if (!best) return null;
  const checked = best.verification?.status;
  return { email: best.value.toLowerCase(), status: checked === 'valid' ? 'valid' : checked === 'accept_all' ? 'catch_all' : 'unknown' };
}

/** Status text for an unsuccessful paid lookup; pauses the provider when retrying cannot help. */
class LookupFailed extends Error {}
function assertAnswered(provider: MeteredProvider, response: Response, payload: any): void {
  if (response.ok) return recordProviderResponse(provider, response.status);
  if (!recordKeyOrPlanProblem(provider, response.status)) recordProviderResponse(provider, response.status);
  const detail = payload?.errors?.[0]?.details || payload?.message || payload?.error;
  throw new LookupFailed(`HTTP ${response.status}${typeof detail === 'string' ? `: ${detail.slice(0, 160)}` : ''}`);
}

async function readJson(response: Response): Promise<any> {
  try { return await response.json(); } catch { return {}; }
}

let snovTokenCache: { token: string; expiresAt: number; userId: string } | null = null;

async function getSnovAccessToken(userId: string, secret: string): Promise<string> {
  if (snovTokenCache && snovTokenCache.userId === userId && snovTokenCache.expiresAt > Date.now() + 60_000) return snovTokenCache.token;
  const response = await fetch('https://api.snov.io/v1/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: userId, client_secret: secret }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const payload = await readJson(response);
  const token = typeof payload?.access_token === 'string' ? payload.access_token : '';
  if (!response.ok || !token) throw new Error(payload?.message || 'Snov authentication failed');
  snovTokenCache = { token, userId, expiresAt: Date.now() + 3_540_000 };
  return token;
}

export async function findSnovDomainEmail(domain: string, userId: string, secret: string): Promise<{ email: string | null; emailStatus: 'valid' | 'unknown'; completed: boolean }> {
  const token = await getSnovAccessToken(userId, secret);
  const headers = { Authorization: `Bearer ${token}` };
  const startResponse = await fetch('https://api.snov.io/v2/domain-search/domain-emails/start', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ domain }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const startPayload = await readJson(startResponse);
  const taskHash = startPayload?.meta?.task_hash || startPayload?.data?.task_hash;
  if (!startResponse.ok || !taskHash) throw new Error(startPayload?.message || 'Snov domain search did not return a task');

  let resultPayload: any = {};
  const deadline = Date.now() + 20_000;
  for (let attempt = 0; attempt < 15 && Date.now() < deadline; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.min(5_000, Math.max(1, deadline - Date.now())));
    let resultResponse: Response;
    try {
      resultResponse = await fetch(`https://api.snov.io/v2/domain-search/domain-emails/result/${encodeURIComponent(taskHash)}`, { headers, signal: controller.signal });
    } finally {
      clearTimeout(timeout);
    }
    resultPayload = await readJson(resultResponse);
    if (!resultResponse.ok) throw new Error(resultPayload?.message || 'Snov domain search result failed');
    const status = String(resultPayload?.status || '').toLowerCase().replace(/_/g, ' ');
    if (status !== 'in progress') break;
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(1500, deadline - Date.now())));
  }

  const finalStatus = String(resultPayload?.status || '').toLowerCase().replace(/_/g, ' ');
  if (finalStatus === 'in progress' || !resultPayload?.status) {
    return { email: null, emailStatus: 'unknown', completed: false };
  }

  const rows = Array.isArray(resultPayload?.data) ? resultPayload.data : Array.isArray(resultPayload?.data?.emails) ? resultPayload.data.emails : [];
  const candidates = rows
    .map((row: any) => ({ email: String(row?.email || row?.value || '').toLowerCase(), status: String(row?.smtp_status || '').toLowerCase() }))
    .filter((row: any) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email));
  const candidate = candidates.sort((a: any, b: any) => Number(/^(info|hello|contact|office|sales|admin)@/.test(a.email)) - Number(/^(info|hello|contact|office|sales|admin)@/.test(b.email)) || Number(b.status === 'valid') - Number(a.status === 'valid'))[0];
  return { email: candidate?.email || null, emailStatus: candidate?.status === 'valid' ? 'valid' : 'unknown', completed: true };
}

function extractEmail(value: unknown): string | null {
  const match = String(value || '').toLowerCase().match(/\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}\b/);
  return match?.[0] || null;
}

function isCandidateDomain(value: string, leadName: string, title: string, snippet: string): boolean {
  let host: string;
  try {
    host = new URL(value).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return false;
  }
  if (!host || DIRECTORY_DOMAINS.some((directory) => host === directory || host.endsWith(`.${directory}`))) return false;
  if (/facebook|instagram|linkedin|twitter|tiktok|youtube|google\.|bing\.|yahoo\.|apple\.|mapquest|yellowpages/i.test(host)) return false;
  const nameTokens = leadName.toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length >= 4);
  const evidence = `${title} ${snippet} ${host}`.toLowerCase();
  return nameTokens.length === 0 || nameTokens.some((token) => evidence.includes(token));
}

function hasValidatedEmail(result: ContactResearchResult): boolean {
  const email = result.email?.toLowerCase();
  return Boolean(email && result.records.some((record) =>
    record.email?.toLowerCase() === email &&
    record.emailStatus &&
    record.emailStatus !== 'unknown'
  ));
}

/**
 * Paid contact research is deliberately a final-mile operation. It is not
 * called for every discovered business: only a high-value lead with a known
 * official domain and a configured provider can reach this function.
 */
export async function researchContacts(
  lead: RawLeadData,
  enrichment: EnrichmentOutput,
  finalScore: number,
): Promise<ContactResearchResult> {
  const records: NonNullable<EnrichmentOutput['contactResearch']> = [];
  const now = new Date().toISOString();
  // Contact research exists to improve incomplete reachability evidence, so
  // its default must not sit above the score range where reachability is the
  // very thing holding a qualified lead back. Recognize two score inputs:
  //   - finalScore: output of scoring pipeline (when the lead is fully scored)
  //   - prequalificationScore: output of the discovery pipeline (always present)
  // Use the HIGHER of the two so Hunter/Snov can run on leads where:
  //   (a) scoring is paused but prequalification is strong, OR
  //   (b) scoring is complete and the lead reached the qualification floor.
  // The minimum defaults to 35 — the FINDER floor — because at lower scores
  // any dollar spent is wasted on leads that will be rejected downstream.
  const minimumScore = Math.max(0, Number(process.env.CONTACT_RESEARCH_MIN_SCORE || 35));
  const scoreForGate = Math.max(finalScore, Number(lead.prequalificationScore || 0));
  let domain = domainOf(lead.website);
  const enabled = process.env.CONTACT_RESEARCH_ENABLED !== 'false';
  const phone = lead.contactVerification?.phoneNormalized || (/^\s*\+/.test(lead.phone || '') ? lead.phone : null);

  const domainDiscoveryEligible = Boolean(
    lead.commercialEligibility !== 'excluded' &&
    scoreForGate >= minimumScore
  );

  const scoreEligible = scoreForGate >= minimumScore;

  let email: string | null = enrichment.detectedEmail || null;
  let emailStatus: ContactResearchResult['emailStatus'] = email ? 'unknown' : null;

  if (!domain && (scoreEligible || domainDiscoveryEligible) && enabled) {
    const query = `${lead.name} ${lead.city || lead.address || ''} official website contact email`.trim();
    try {
      const found = await searchWeb(query, { purpose: 'lookup', isUseful: (result) => isCandidateDomain(result.url, lead.name, result.title, result.snippet) });
      for (const result of found.results) {
        const searchProvider = result.provider;
        const directEmail = extractEmail(`${result.title} ${result.snippet}`);
        if (!email && directEmail) {
          email = directEmail;
          emailStatus = 'unknown';
          records.push({ provider: searchProvider, status: 'completed', email, emailStatus, evidence: [`${searchProvider} search returned a candidate public email in its search evidence; the address remains unverified.`], observedAt: now });
        }
        if (!domain && isCandidateDomain(result.url, lead.name, result.title, result.snippet)) {
          domain = domainOf(result.url);
          records.push({ provider: searchProvider, status: 'completed', email: null, evidence: [`Discovered a name-matching fallback domain via ${searchProvider}: ${domain}`], observedAt: now });
        }
        if (domain && email) break;
      }
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, '[ContactResearch] Domain discovery fallback failed');
    }
  }

  const hasValidDomainContext = Boolean(domain && domainDiscoveryEligible);

  if (!enabled || (!scoreEligible && !hasValidDomainContext) || (!domain && !phone)) {
    return { email, emailStatus, records: records.length ? records : [{ provider: 'hunter', status: 'skipped', email: null, evidence: ['Skipped: contact research is reserved for high-value leads with an official domain or normalized international phone.'], observedAt: now }] };
  }

  const cacheKey = contactResearchCacheKey(domain, phone, enrichment.detectedEmail || null);
  const cached = getCachedContactResearch(cacheKey);
  // Do not let a pre-validation cache entry prevent a newly configured
  // ZeroBounce account from validating an already discovered email.
  if (cached && (!cached.email || hasValidatedEmail(cached))) {
    return {
      ...cached,
      records: cached.records.map((record) => ({ ...record, evidence: [...record.evidence, 'Returned from the short-lived domain/provider contact cache.'] })),
    };
  }

  /** Breaker, budget and error handling shared by every paid lookup. */
  const lookup = async <T>(provider: ContactRecord['provider'] & MeteredProvider, run: () => Promise<{ value: T; units: number; record: Partial<ContactRecord> }>): Promise<T | null> => {
    const add = (status: ContactRecord['status'], evidence: string, extra: Partial<ContactRecord> = {}) => {
      records.push({ provider, status, email: null, evidence: [evidence], observedAt: now, ...extra });
    };
    if (providerCircuitOpen(provider)) {
      add('skipped', `${provider} is paused after repeated failures, a used-up plan or a rejected key.`);
      return null;
    }
    const reservation = tryReserve(provider, 1);
    if (!reservation) {
      add('skipped', `${provider} was skipped because its monthly budget is used up.`);
      return null;
    }
    try {
      const { value, units, record } = await run();
      settleReservation(reservation, units);
      records.push({ provider, status: 'completed', email: null, evidence: [], observedAt: now, ...record });
      return value;
    } catch (err: any) {
      settleReservation(reservation, 0);
      if (!(err instanceof LookupFailed)) recordProviderFailure(provider);
      const reason = err instanceof LookupFailed ? err.message : 'no usable answer';
      logger.warn({ provider, domain, reason }, '[ContactResearch] Lookup failed');
      add('failed', `${provider} lookup failed (${reason}); nothing was assumed from it.`);
      return null;
    }
  };

  const zeroBounceKey = process.env.ZEROBOUNCE_API_KEY?.trim();
  const checkEmail = async (address: string): Promise<EmailStatus> => {
    if (!usable(zeroBounceKey)) return 'unknown';
    return (await lookup<EmailStatus>('zerobounce', async () => {
      const response = await fetch(`https://api.zerobounce.net/v2/validate?${new URLSearchParams({ api_key: zeroBounceKey!, email: address })}`, { signal: AbortSignal.timeout(30_000) });
      const payload = await readJson(response);
      assertAnswered('zerobounce', response, payload);
      if (payload?.error || !payload?.status) {
        // A bad key or an empty account answers 200 with an error field.
        pauseProvider('zerobounce', 60 * 60_000, 'Key rejected or out of credits');
        throw new LookupFailed(String(payload?.error || 'empty answer').slice(0, 160));
      }
      const status = String(payload.status).toLowerCase();
      const subStatus = String(payload.sub_status || '').toLowerCase();
      const mapped = mapZeroBounceStatus(status, subStatus);
      // "unknown" answers are free at ZeroBounce.
      return { value: mapped, units: mapped === 'unknown' ? 0 : 1, record: { email: address, emailStatus: mapped, evidence: [`Email check returned ${status}${subStatus ? ` (${subStatus})` : ''}.`] } };
    })) || 'unknown';
  };

  const isBad = (status: ContactResearchResult['emailStatus']) => status === 'invalid' || status === 'disposable';

  // 1. The address published by the business itself is the best evidence.
  if (email) emailStatus = await checkEmail(email);

  // 2. Hunter, when the site published none or the published one is dead.
  const adopt = async (found: { email: string; status: EmailStatus } | null) => {
    if (!found || found.email === email) return;
    const status = found.status === 'unknown' ? await checkEmail(found.email) : found.status;
    if (email && isBad(status)) return;
    email = found.email;
    emailStatus = status;
  };
  const hunterKey = process.env.HUNTER_API_KEY?.trim();
  if ((!email || isBad(emailStatus)) && domain && usable(hunterKey)) {
    await adopt(await lookup('hunter', async () => {
      const response = await fetch(`https://api.hunter.io/v2/domain-search?${new URLSearchParams({ domain: domain!, limit: '10', api_key: hunterKey! })}`, { signal: AbortSignal.timeout(20_000) });
      const payload = await readJson(response);
      assertAnswered('hunter', response, payload);
      const emails = Array.isArray(payload?.data?.emails) ? payload.data.emails : [];
      const best = pickHunterEmail(emails, domain!);
      return { value: best, units: emails.length ? 1 : 0, record: { email: best?.email || null, emailStatus: best?.status || null, evidence: [best ? `Hunter lists this address for ${domain}.` : `Hunter has no usable address for ${domain}.`] } };
    }));
  }

  // 3. Snov last: its API needs a paid plan, and the search is slower.
  const snovUserId = (process.env.SNOV_API_USER_ID || process.env.SNOV_API_KEY)?.trim();
  const snovSecret = (process.env.SNOV_API_SECRET || process.env.SNOV_USER_SECRET)?.trim();
  if ((!email || isBad(emailStatus)) && domain && usable(snovUserId) && usable(snovSecret)) {
    await adopt(await lookup('snov', async () => {
      const found = await findSnovDomainEmail(domain!, snovUserId!, snovSecret!);
      if (!found.completed) throw new Error('Snov domain search did not finish in time');
      recordProviderResponse('snov', 200);
      return { value: found.email ? { email: found.email, status: found.emailStatus } : null, units: 1, record: { email: found.email, emailStatus: found.email ? found.emailStatus : null, evidence: [found.email ? `Snov.io lists this address for ${domain}.` : `Snov.io has no usable address for ${domain}.`] } };
    }));
  }

  let phoneValid: boolean | null = null;
  let phoneNormalized: string | null = lead.contactVerification?.phoneNormalized || null;
  let phoneLineType: ContactResearchResult['phoneLineType'] = null;
  const veriphoneKey = process.env.VERIPHONE_API_KEY?.trim();
  if (phone && usable(veriphoneKey)) {
    const checked = await lookup('veriphone', async () => {
      const response = await fetch(`https://api.veriphone.io/v3/verify?${new URLSearchParams({ phone, mode: 'static' })}`, {
        headers: { Authorization: `Bearer ${veriphoneKey}` },
        signal: AbortSignal.timeout(15_000),
      });
      const payload = await readJson(response);
      assertAnswered('veriphone', response, payload);
      if (String(payload?.status || '').toLowerCase() !== 'success') throw new LookupFailed(String(payload?.message || 'provider error').slice(0, 160));
      const rawType = String(payload.phone_type || '').toLowerCase();
      const lineType = rawType === 'mobile' ? 'mobile' as const : rawType === 'fixed_line' || rawType === 'landline' ? 'landline' as const : rawType === 'voip' ? 'voip' as const : 'unknown' as const;
      const valid = typeof payload.phone_valid === 'boolean' ? payload.phone_valid : null;
      const e164 = typeof payload.e164 === 'string' && payload.e164 ? payload.e164 : phoneNormalized;
      return { value: { valid, e164, lineType }, units: 1, record: { phoneValid: valid, phoneNormalized: e164, carrier: payload.carrier || null, phoneLineType: lineType, evidence: [`Veriphone: number is ${valid ? 'valid' : 'not valid'}, line type ${lineType}. This does not prove that anyone answers it or that it has WhatsApp.`] } };
    });
    if (checked) ({ valid: phoneValid, e164: phoneNormalized, lineType: phoneLineType } = checked);
  }

  // Twilio charges per lookup, so it only settles what Veriphone left open.
  const twilioSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const twilioToken = process.env.TWILIO_AUTH_TOKEN?.trim();
  const phoneSettled = phoneValid === false || (phoneLineType && phoneLineType !== 'unknown');
  if (phone && !phoneSettled && usable(twilioSid) && usable(twilioToken)) {
    const lineType = await lookup('twilio', async () => {
      const auth = Buffer.from(`${twilioSid}:${twilioToken}`).toString('base64');
      const response = await fetch(`https://lookups.twilio.com/v2/PhoneNumbers/${encodeURIComponent(phone)}?Fields=line_type_intelligence`, { headers: { Authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(15_000) });
      const payload = await readJson(response);
      assertAnswered('twilio', response, payload);
      const type = String(payload?.line_type_intelligence?.type || '').toLowerCase();
      const value = type.includes('mobile') ? 'mobile' as const : type.includes('landline') ? 'landline' as const : type.includes('voip') ? 'voip' as const : 'unknown' as const;
      return { value, units: 1, record: { phoneLineType: value, evidence: [`Twilio: line type ${value}. This does not prove WhatsApp or that anyone answers it.`] } };
    });
    phoneLineType = lineType || phoneLineType;
  }

  const result: ContactResearchResult = { email, emailStatus, phoneValid, phoneNormalized, phoneLineType, records };
  // Failed lookups should be tried again next time, not remembered for two days.
  if (!records.some((record) => record.status === 'failed')) setCachedContactResearch(cacheKey, result);
  return result;
}
