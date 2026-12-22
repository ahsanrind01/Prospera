import { emailEvidence, normalizeEmail, lastValidation, providerVerdict, validationState, VALIDATION_TTL } from '../../../src/lib/emailEvidence';
import { EnrichmentOutput, RawLeadData } from '../../../src/types';
import { logger } from '../../../lib/core/logger';
import { settleReservation, tryReserve } from '../../../lib/budget/providerBudgetTracker';
import { getCachedContactResearch, setCachedContactResearch, contactResearchCacheKey } from './contactResearchCache';
import { providerCircuitOpen, recordProviderFailure, recordProviderResponse, recordProviderSuccess } from '../../../lib/budget/providerCircuitBreaker';
import { fetchFirecrawlSearch, fetchTavilySearch } from '../../webSearchFinder';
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

function domainOf(website?: string | null): string | null {
  try { return website ? new URL(/^https?:\/\//i.test(website) ? website : 'https://' + website).hostname.replace(/^www\./, '') : null; } catch { return null; }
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
  return Boolean(result.email && validationState(lastValidation(result.email, result.records)) === 'valid');
}

export async function validateMailbox(email: string): Promise<ContactResearchResult['records'][number] | null> {
  const zeroBounceKey = process.env.ZEROBOUNCE_API_KEY?.trim();
  if (!usable(zeroBounceKey) || process.env.CONTACT_RESEARCH_ENABLED === 'false') return null;
  const now = new Date().toISOString();
  const base = {provider: 'zerobounce' as const, email, observedAt: now};
  const skipped = (reason: string) => ({ ...base, status: 'skipped' as const, emailStatus: 'unknown' as const, evidence: [reason] });
  if (providerCircuitOpen('zerobounce')) return skipped('ZeroBounce is temporarily unavailable.');
  const reservation = tryReserve('zerobounce', 1);
  if (!reservation) return skipped('Email validation budget exhausted.');
  try {
    const response = await fetch(`https://api.zerobounce.net/v2/validate?api_key=${encodeURIComponent(zeroBounceKey!)}&email=${encodeURIComponent(email)}`, { signal: AbortSignal.timeout(12000) });
    const payload = await readJson(response);
    settleReservation(reservation, 1);
    recordProviderResponse('zerobounce', response.status);
    const rawStatus = String(payload?.status || '').toLowerCase();
    const subStatus = String(payload?.sub_status || '').toLowerCase();
    const matches = !payload?.address || normalizeEmail(payload.address) === normalizeEmail(email);
    const completed = response.ok && matches;
    return {
      ...base, status: completed ? 'completed' as const : 'failed' as const,
      emailStatus: completed ? providerVerdict(rawStatus, subStatus) : 'unknown' as const,
      rawStatus, subStatus, expiresAt: new Date(Date.parse(now) + VALIDATION_TTL).toISOString(),
      evidence: [`Email validation returned status: ${rawStatus || 'unknown'}.`],
    };
  } catch {
    settleReservation(reservation, 0);
    recordProviderFailure('zerobounce');
    return { ...base, status: 'failed' as const, emailStatus: 'unknown' as const, evidence: ['Validation failed. Deliverability is unknown.'] };
  }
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

  const selected = emailEvidence(lead, enrichment);
  let email = ['inferred', 'domain_mismatch', 'invalid', 'catch_all'].includes(selected.state) ? null : selected.email;
  let emailStatus: ContactResearchResult['emailStatus'] = email ? 'unknown' : null;

  if (lead.isSynthetic) return { email, emailStatus, records };
  if (!domain && (scoreEligible || domainDiscoveryEligible) && enabled) {
    const query = `${lead.name} ${lead.city || lead.address || ''} official website contact email`.trim();
    try {
      let searchResponse = await fetchTavilySearch(query, 5);
      let searchProvider: 'tavily' | 'firecrawl' = 'tavily';
      if (!searchResponse.results.length && usable(process.env.FIRECRAWL_API_KEY?.trim())) {
        searchResponse = await fetchFirecrawlSearch(query, 5);
        searchProvider = 'firecrawl';
      }
      for (const result of searchResponse.results) {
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

  if (!enabled || lead.commercialEligibility === 'excluded' || (!scoreEligible && !hasValidDomainContext) || (!domain && !phone)) {
    return { email, emailStatus, records: records.length ? records : [{ provider: 'hunter', status: 'skipped', email: null, evidence: ['Skipped: contact research is reserved for high-value leads with an official domain or normalized international phone.'], observedAt: now }] };
  }

  const cacheKey = contactResearchCacheKey(domain, phone, selected.email);
  const cached = getCachedContactResearch(cacheKey);
  // Do not let a pre-validation cache entry prevent a newly configured
  // ZeroBounce account from validating an already discovered email.
  if (cached && !enrichment.contactResearch?.length && hasValidatedEmail(cached)) {
    return {
      ...cached,
      records: cached.records.map((record) => ({ ...record, evidence: [...record.evidence, 'Returned from the short-lived domain/provider contact cache.'] })),
    };
  }

  async function validateSelected() {
    if (!email) return;
    const current = validationState(lastValidation(email, [...(enrichment.contactResearch || []), ...records]));
    if (current === 'valid' || current === 'invalid' || current === 'catch_all') {
      emailStatus = current;
      return;
    }
    const result = await validateMailbox(email);
    if (result) {
      records.push(result);
      emailStatus = result.emailStatus;
    }
  }

  const rejected = new Set<string>();
  if (selected.email && ['invalid','catch_all','inferred'].includes(selected.state)) rejected.add(selected.email);
  async function validateCandidate() {
    if (!email || records.some(r => r.provider === 'zerobounce' && r.email === email)) return;
    emailStatus = 'unknown';
    await validateSelected();
    const verdict = validationState(lastValidation(email, [...(enrichment.contactResearch || []), ...records]));
    if (verdict === 'invalid' || verdict === 'catch_all') {
      rejected.add(email);
      email = null;
      emailStatus = null;
    }
  }

  await validateCandidate();
  if (!email && domain) {
    const alternate = enrichment.contactDiscovery?.emails
      ?.filter(item => item.source !== 'prospera_inference')
      .map(item => normalizeEmail(item.value))
      .find(value => value && value.endsWith('@' + domain) && !rejected.has(value));
    if (alternate) {
      email = alternate;
      await validateCandidate();
    }
  }
  const snovUserId = (process.env.SNOV_API_USER_ID || process.env.SNOV_API_KEY)?.trim();
  const snovSecret = (process.env.SNOV_API_SECRET || process.env.SNOV_USER_SECRET)?.trim();
  if (!email && domain && usable(snovUserId) && usable(snovSecret)) {
    if (providerCircuitOpen('snov')) {
      records.push({ provider: 'snov', status: 'skipped', email: null, evidence: ['Snov.io temporarily skipped because its provider circuit is open after repeated failures.'], observedAt: now });
    } else {
    const reservation = tryReserve('snov', 1);
    if (!reservation) {
      records.push({ provider: 'snov', status: 'skipped', email: null, emailStatus: 'unknown', evidence: ['Snov.io lookup skipped because its monthly budget is exhausted.'], observedAt: now });
    } else try {
      const result = await findSnovDomainEmail(domain, snovUserId!, snovSecret!);
      if (!result.completed) throw new Error('Snov domain search timed out while still in progress');
      settleReservation(reservation, result.completed ? 1 : 0);
      recordProviderSuccess('snov');
      email = result.email?.endsWith('@' + domain) && !rejected.has(result.email) ? result.email : null;
      emailStatus = 'unknown';
      records.push({ provider: 'snov', status: 'completed', email, emailStatus, evidence: email ? [`Snov.io returned a public address for the confirmed domain ${domain}. The address remains unverified until a validation provider checks it.`] : [`Snov.io returned no usable email for ${domain}.`], observedAt: now });
    } catch (err: any) {
      settleReservation(reservation, 0);
      recordProviderFailure('snov');
      logger.warn({ domain, err: err?.message || String(err) }, '[ContactResearch] Snov.io lookup failed');
      records.push({ provider: 'snov', status: 'failed', email: null, emailStatus: 'unknown', evidence: ['Snov.io lookup failed; no email was inferred.'], observedAt: now });
    }
    }
  }
  await validateCandidate();
  const hunterKey = process.env.HUNTER_API_KEY?.trim();
  if (!email && domain && usable(hunterKey)) {
    if (providerCircuitOpen('hunter')) {
      records.push({ provider: 'hunter', status: 'skipped', email: null, evidence: ['Hunter temporarily skipped because its provider circuit is open after repeated failures.'], observedAt: now });
    } else {
    const reservation = tryReserve('hunter', 1);
    if (!reservation) {
      records.push({ provider: 'hunter', status: 'skipped', email: null, evidence: ['Hunter lookup skipped because its monthly budget is exhausted.'], observedAt: now });
    } else try {
      const response = await fetch(`https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(domain)}&api_key=${encodeURIComponent(hunterKey!)}`);
      const payload = await readJson(response);
      settleReservation(reservation, 1);
      recordProviderResponse('hunter', response.status);
      const emails = Array.isArray(payload?.data?.emails) ? payload.data.emails : [];
      const rank = (row: any) => /owner|founder|partner|manager|intake|dispatch/i.test(row.position || '') ? 0 : row.type === 'personal' ? 1 : 2;
      const candidate = emails.filter((row: any) => {
        const value = typeof row.value === 'string' && normalizeEmail(row.value);
        return value && value.endsWith('@' + domain) && !rejected.has(value)
          && !/^(no-?reply|privacy|abuse|careers|legal|jobs|billing)@/.test(value);
      }).sort((a: any, b: any) => rank(a) - rank(b))[0];
      email = response.ok ? normalizeEmail(candidate?.value) : null;
      records.push({ provider: 'hunter', status: response.ok ? 'completed' : 'failed', email, evidence: email ? [`Hunter returned a public email for the confirmed domain ${domain}.`] : [`Hunter returned no usable public email for ${domain}.`], observedAt: now });
    } catch (err: any) {
      settleReservation(reservation, 0);
      recordProviderFailure('hunter');
      logger.warn({ domain, err: err?.message || String(err) }, '[ContactResearch] Hunter lookup failed');
      records.push({ provider: 'hunter', status: 'failed', email: null, evidence: ['Hunter lookup failed; no email was inferred.'], observedAt: now });
    }
    }
  }

  await validateCandidate();
  const veriphoneKey = process.env.VERIPHONE_API_KEY?.trim();
  let phoneValid: boolean | null = null;
  let phoneNormalized: string | null = lead.contactVerification?.phoneNormalized || null;
  if (phone && usable(veriphoneKey)) {
    if (providerCircuitOpen('veriphone')) {
      records.push({ provider: 'veriphone', status: 'skipped', phoneValid: null, phoneNormalized, evidence: ['Veriphone temporarily skipped because its provider circuit is open after repeated failures.'], observedAt: now });
    } else {
    const reservation = tryReserve('veriphone', 1);
    if (!reservation) {
      records.push({ provider: 'veriphone', status: 'skipped', phoneValid: null, phoneNormalized, evidence: ['Veriphone lookup skipped because its monthly budget is exhausted.'], observedAt: now });
    } else try {
      const response = await fetch(`https://api.veriphone.io/v3/verify?phone=${encodeURIComponent(phone)}&mode=static`, {
        headers: { Authorization: `Bearer ${veriphoneKey}` },
      });
      const payload = await readJson(response);
      const verified = response.ok && String(payload?.status || '').toLowerCase() === 'success';
      settleReservation(reservation, verified ? 1 : 0);
      recordProviderResponse('veriphone', response.status);
      phoneValid = typeof payload?.phone_valid === 'boolean' ? payload.phone_valid : null;
      phoneNormalized = typeof payload?.e164 === 'string' ? payload.e164 : phoneNormalized;
      const rawType = String(payload?.phone_type || '').toLowerCase();
      const phoneLineType = rawType === 'mobile' ? 'mobile' : rawType === 'fixed_line' || rawType === 'landline' ? 'landline' : rawType === 'voip' ? 'voip' : 'unknown';
      records.push({ provider: 'veriphone', status: verified ? 'completed' : 'failed', phoneValid, phoneNormalized, carrier: payload?.carrier || null, phoneLineType, evidence: verified
        ? [`Veriphone classified the number as ${phoneValid ? 'valid' : 'invalid'} with line type ${phoneLineType}. This does not prove current reachability or WhatsApp membership.`]
        : [`Veriphone did not complete verification: ${payload?.message || 'provider error'}.`], observedAt: now });
    } catch (err: any) {
      settleReservation(reservation, 0);
      recordProviderFailure('veriphone');
      logger.warn({ phone, err: err?.message || String(err) }, '[ContactResearch] Veriphone lookup failed');
      records.push({ provider: 'veriphone', status: 'failed', phoneValid: null, phoneNormalized, evidence: ['Veriphone lookup failed; phone validity and reachability remain unknown.'], observedAt: now });
    }
    }
  }

  const twilioSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const twilioToken = process.env.TWILIO_AUTH_TOKEN?.trim();
  // Do not send a locally formatted number to Twilio when the lead's country
  // cannot be inferred. An international number with an explicit '+' is safe;
  // an ambiguous national number is not.
  if (phone && usable(twilioSid) && usable(twilioToken)) {
    if (providerCircuitOpen('twilio')) {
      records.push({ provider: 'twilio', status: 'skipped', phoneLineType: 'unknown', evidence: ['Twilio temporarily skipped because its provider circuit is open after repeated failures.'], observedAt: now });
    } else {
    const reservation = tryReserve('twilio', 1);
    if (!reservation) {
      records.push({ provider: 'twilio', status: 'skipped', phoneLineType: 'unknown', evidence: ['Phone lookup skipped because its monthly budget is exhausted.'], observedAt: now });
    } else try {
      const auth = Buffer.from(`${twilioSid}:${twilioToken}`).toString('base64');
      const response = await fetch(`https://lookups.twilio.com/v2/PhoneNumbers/${encodeURIComponent(phone)}?Fields=line_type_intelligence`, { headers: { Authorization: `Basic ${auth}` } });
      const payload = await readJson(response);
      settleReservation(reservation, 1);
      recordProviderResponse('twilio', response.status);
      const type = String(payload?.line_type_intelligence?.type || '').toLowerCase();
      const phoneLineType = type.includes('mobile') ? 'mobile' : type.includes('landline') ? 'landline' : type.includes('voip') ? 'voip' : 'unknown';
      records.push({ provider: 'twilio', status: response.ok ? 'completed' : 'failed', phoneLineType, evidence: [`Twilio line-type lookup returned: ${phoneLineType}. This does not prove WhatsApp availability or human reachability.`], observedAt: now });
    } catch (err: any) {
      settleReservation(reservation, 0);
      recordProviderFailure('twilio');
      logger.warn({ phone, err: err?.message || String(err) }, '[ContactResearch] Twilio lookup failed');
      records.push({ provider: 'twilio', status: 'failed', phoneLineType: 'unknown', evidence: ['Phone line-type lookup failed; reachability remains unknown.'], observedAt: now });
    }
    }
  }

  const result = { email, emailStatus, phoneValid, phoneNormalized, phoneLineType: records.find((record) => record.provider === 'veriphone')?.phoneLineType || records.find((record) => record.provider === 'twilio')?.phoneLineType || null, records };
  setCachedContactResearch(cacheKey, result);
  return result;
}
