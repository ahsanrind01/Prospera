import { RawLeadData } from '../../src/types';
import { logger } from '../../lib/core/logger';
import { runGoogleMapsActor, getApifyAccountTokens, ApifyRunError } from '../../lib/budget/apifyClient';
import { expandCategoryToQueries } from './lib/categoryExpansion';
import { getCitySubAreas } from './lib/geoCoverage';
import { discoverSocialFirstLeads } from '../socialFinder';
import { discoverWebSearchLeads } from '../webSearchFinder';
import { isDuplicateLead, getLeadBlockingKeys } from '../../lib/leadEngine/dedupe';
import { db } from '../../server/db/database';
import { FinderInput, FinderLeadList, FinderFailureState } from './types';
import { classifyAddressGeography, isNationalGeographyScope } from './geography';
import { validateCategoryRelevance, isExpandedTermAllowedForNiche } from './category';
import { annotatePrequalification, calculateCandidateRank } from './prequalification';
import { mapApifyResultToRawLead, mergeDiscoveryCandidates, prepareWebFallbackLeads } from './mapping';
import { corroborateMissingSignals, enrichTopSocialCandidates } from './corroboration';
import { emitTrace } from '../../orchestrator/telemetryEvents';

/**
 * Curated Finder Agent Pipeline:
 * Multi-query plan (exact + synonym + neighborhood) -> Apify Google Maps (no early return) ->
 * Cheap gates (Geo 4-state + Category confidence + Blocking Keys) -> Prequalification ->
 * Targeted 2-signal web corroboration -> Diversity-aware ranking -> Output + Near-Misses.
 */
export async function runFinderAgent(input: FinderInput): Promise<FinderLeadList> {
  const { category, city, country, runId } = input;
  if (!country || !country.trim()) {
    throw new Error('Finder requires an explicit country to disambiguate same-name cities');
  }
  const outputLimit = input.outputLimit || input.limit || 4;
  // Keep a healthy quality buffer without forcing every small run through the
  // full neighborhood/synonym plan. Explicit caller values still win.
  const candidatePoolSize = input.candidatePoolSize || Math.max(20, outputLimit * 5);
  const verificationPoolSize = input.verificationPoolSize || Math.max(candidatePoolSize * 2, outputLimit * 10);
  const nearMissLimit = input.nearMissLimit || 5;

  const apifyAccounts = getApifyAccountTokens();
  const maxResultsPerQuery = Math.max(5, Math.min(100, parseInt(
    process.env.APIFY_MAX_RESULTS_PER_QUERY || process.env.APIFY_MAX_RESULTS_PER_SEARCH || '30',
    10
  )));

  if (input.researchOnly && !apifyAccounts.length) {
    throw new Error('Callback research requires an Apify Maps token. Configure APIFY_NAME1_API_TOKEN or uncheck Callback research to use other configured sources.');
  }
  input.onProgress?.('Finder is preparing multi-query discovery plan.', { providers: ['apify_google_maps', 'web_search', 'social_first'] });

  // 1. Build Multi-Query Plan (Exact, Validated Synonym, Neighborhood/Area)
  const queryPlan: Array<{ term: string; area: string; queryType: 'exact' | 'synonym' | 'area_variant' }> = [];
  queryPlan.push({ term: category, area: city, queryType: 'exact' });

  try {
    const [expandedCategories, subAreas] = input.researchOnly ? [[], []] : await Promise.all([
      expandCategoryToQueries(category),
      getCitySubAreas(city),
    ]);

    const maxSynonyms = Math.max(1, Math.min(5, Number(process.env.FINDER_MAX_SYNONYM_QUERIES || 3)));
    let synonymCount = 0;
    for (const syn of expandedCategories) {
      if (syn.toLowerCase() === category.toLowerCase()) continue;
      if (isExpandedTermAllowedForNiche(syn, category)) {
        queryPlan.push({ term: syn, area: city, queryType: 'synonym' });
        synonymCount++;
        if (synonymCount >= maxSynonyms) break;
      }
    }

    const maxAreaVariants = Math.max(1, Math.min(5, Number(process.env.FINDER_MAX_AREA_VARIANTS || 3)));
    let areaCount = 0;
    for (const area of subAreas) {
      if (area.toLowerCase() !== city.toLowerCase()) {
        queryPlan.push({ term: category, area, queryType: 'area_variant' });
        areaCount++;
        if (areaCount >= maxAreaVariants) break;
      }
    }
  } catch (err: any) {
    logger.warn({ err: err.message }, '[Finder] Query expansion failed, using exact query');
  }

  // Deduplicate near-identical query strings
  const configuredQueryLimit = Number(process.env.FINDER_MAX_QUERY_VARIANTS || 6);
  const maxQueryVariants = Number.isFinite(configuredQueryLimit)
    ? Math.max(1, Math.min(10, Math.floor(configuredQueryLimit)))
    : 6;
  const uniqueQueryPlan = Array.from(
    new Map(queryPlan.map((q) => [`${q.term.toLowerCase()}|${q.area.toLowerCase()}`, q])).values()
  ).slice(0, maxQueryVariants);

  logger.info({
    category,
    city,
    queries: uniqueQueryPlan.map((q) => `${q.term} in ${q.area} [${q.queryType}]`),
  }, '[Finder] Executing multi-query discovery plan');

  const rawCandidatePool: RawLeadData[] = [];
  const nearMissPool: RawLeadData[] = [];
  const knownBlockingKeys = new Set<string>();
  const failures: FinderFailureState[] = [];
  let verificationAttempts = 0;
  let apifyRowsWithEmail = 0;
  let apifyRowsTotal = 0;
  let apifyProviderDegraded = false;

  const ensureNotCancelled = async () => {
    if (input.shouldCancel && await input.shouldCancel()) {
      throw new ApifyRunError('Finder cancelled by operator; stopping all remaining discovery queries', 'timeout');
    }
  };

  // 2. Apify Google Maps Discovery across full query plan (NO early return!)
  if (apifyAccounts.length > 0) {
    try {
      input.onProgress?.(`Executing ${uniqueQueryPlan.length} Google Maps query variant(s)...`, {
        provider: 'apify_google_maps',
        queries: uniqueQueryPlan.map((q) => `${q.term} in ${q.area}`),
      });

      for (const { term, area, queryType } of uniqueQueryPlan) {
        if (apifyProviderDegraded) {
          input.onProgress?.('Apify actor is repeatedly failing; stopping remaining variants and continuing with web/social discovery.', {
            provider: 'apify_google_maps',
            status: 'circuit_open',
          });
          break;
        }
        if (rawCandidatePool.length >= candidatePoolSize) {
          input.onProgress?.(`Discovery candidate buffer reached (${rawCandidatePool.length}); skipping remaining query variants.`, {
            provider: 'apify_google_maps',
            candidatePoolSize,
          });
          break;
        }
        await ensureNotCancelled();
        try {
          logger.info({ term, area, queryType }, '[Finder] Running Apify Google Maps actor query');
          const { results, costUsd, provenance } = await runGoogleMapsActor(term, area, maxResultsPerQuery, input.onProgress, {
            localRunId: runId,
            shouldCancel: input.shouldCancel,
          });

          await db.recordCost({
            id: `cost_apify_${runId || 'standalone'}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            runId: runId || null,
            stage: 'finder',
            provider: 'apify',
            amountUsd: costUsd,
            units: results.length,
            metadata: { term, area, queryType, source: 'google_maps' },
            createdAt: new Date().toISOString(),
          });

          const rows = [...results].sort((a, b) => String(a.placeId || a.title).localeCompare(String(b.placeId || b.title)));
          for (const item of rows) {
            await ensureNotCancelled();
            if (verificationAttempts >= verificationPoolSize) continue;
            verificationAttempts += 1;
            input.onProgress?.(`Raw provider candidate received from Apify Google Maps (${verificationAttempts}/${verificationPoolSize}).`, {
              stage: 'raw_discovery',
              provider: 'apify_google_maps',
              query: `${term} in ${area}`,
              queryType,
              rawProviderPayload: item,
            });
            const rawLead = mapApifyResultToRawLead(item, city, category, provenance, country);
            rawLead.geographyScope = isNationalGeographyScope() ? 'national' : 'local';
            rawLead.discoveryQuery = `${term} in ${area}`;
            apifyRowsTotal += 1;
            if (rawLead.email) apifyRowsWithEmail += 1;

            // Gate 1: Geography Check
            const itemAddress = [item.address || item.formattedAddress || '', item.city, item.state, item.country]
              .filter((value): value is string => Boolean(value))
              .join(', ');
            const geoCheck = classifyAddressGeography(itemAddress, city, country, rawLead.lat, rawLead.lon);
            if (geoCheck.status === 'outside_area' && !isNationalGeographyScope()) {
              input.onProgress?.(`Candidate rejected at geography gate: ${rawLead.name}.`, { stage: 'selection', action: 'rejected', gate: 'geography', candidate: rawLead, rawProviderPayload: item, reason: geoCheck.reason });
              logger.info({ name: rawLead.name, address: itemAddress, reason: geoCheck.reason }, '[Finder] Rejected candidate outside area');
              continue;
            }
            rawLead.geographyStatus = geoCheck.status;
            if (geoCheck.status === 'outside_area') {
              input.onProgress?.(`Retaining strong out-of-area candidate for national campaign: ${rawLead.name}.`, { stage: 'selection', action: 'retained', gate: 'geography', candidate: rawLead, reason: geoCheck.reason });
            }

            // Gate 2: Category Validation Check
            const providerCategories = Array.isArray(item.categories)
              ? item.categories
              : item.categoryName
              ? [item.categoryName]
              : [];
            const categoryCheck = validateCategoryRelevance(providerCategories, category, rawLead.name);
            rawLead.categoryConfidence = categoryCheck.confidence;
            rawLead.categoryMatchedTerms = categoryCheck.matchedTerms;

            if (categoryCheck.isDisqualified) {
              input.onProgress?.(`Candidate rejected at category gate: ${rawLead.name}.`, { stage: 'selection', action: 'rejected', gate: 'category', candidate: rawLead, rawProviderPayload: item, reason: categoryCheck.reason });
              logger.info({ name: rawLead.name, categories: item.categories, reason: categoryCheck.reason }, '[Finder] Skipping disqualified category candidate');
              continue;
            }

            if (rawLead.commercialEligibility === 'excluded') {
              input.onProgress?.(`Candidate rejected at commercial eligibility gate: ${rawLead.name}.`, { stage: 'selection', action: 'rejected', gate: 'commercial_eligibility', candidate: rawLead, rawProviderPayload: item, reason: rawLead.eligibilityReasons });
              logger.info({ name: rawLead.name, reasons: rawLead.eligibilityReasons }, '[Finder] Excluded non-commercial lead');
              continue;
            }

            // Gate 3: Deduplication via Blocking Keys
            const blockingKeys = getLeadBlockingKeys(rawLead);
            const hasDuplicateKey = blockingKeys.some((k) => knownBlockingKeys.has(k));
            if (hasDuplicateKey && rawCandidatePool.some((existing) => isDuplicateLead(existing, rawLead))) {
              input.onProgress?.(`Candidate skipped as a duplicate: ${rawLead.name}.`, { stage: 'selection', action: 'duplicate_skipped', candidate: rawLead, rawProviderPayload: item, blockingKeys });
              continue;
            }

            // Update statuses based on validated gates
            rawLead.categoryMatchStatus = categoryCheck.isMatch ? 'matched' : 'unverified';
            rawLead.categoryUnverified = !categoryCheck.isMatch;
            const identityValidated = Boolean(
              rawLead.name.trim() &&
              rawLead.address.trim() &&
              rawLead.address.trim() !== city.trim() &&
              (rawLead.placeId || rawLead.phone || rawLead.website)
            );
            if (geoCheck.status === 'verified' && categoryCheck.isMatch && identityValidated) {
              rawLead.verificationStatus = 'directory_verified';
              rawLead.verificationReasons = ['Identity, geography, and category gates passed'];
            } else if (!identityValidated) {
              rawLead.verificationStatus = 'needs_review';
              rawLead.verificationReasons = ['Business identity could not be independently confirmed at ingest'];
            }

            // Gate 4: Prequalification Scoring
            const prequalified = annotatePrequalification(rawLead);
            if (prequalified) {
              for (const k of blockingKeys) knownBlockingKeys.add(k);
              if (rawCandidatePool.length < candidatePoolSize) rawCandidatePool.push(prequalified);
              input.onProgress?.(`Candidate selected into the discovery shortlist: ${rawLead.name}.`, { stage: 'selection', action: 'shortlisted', candidate: prequalified, rawProviderPayload: item, yieldAssessment: prequalified.yieldAssessment });
            } else if (categoryCheck.confidence >= 0.4 && (geoCheck.status === 'verified' || geoCheck.status === 'probable')) {
              // Marginal candidate preserved in near-miss review lane
              nearMissPool.push(rawLead);
              input.onProgress?.(`Candidate retained as a near miss: ${rawLead.name}.`, { stage: 'selection', action: 'near_miss', candidate: rawLead, rawProviderPayload: item, yieldAssessment: rawLead.yieldAssessment });
            } else {
              input.onProgress?.(`Candidate rejected at prequalification: ${rawLead.name}.`, { stage: 'selection', action: 'rejected', gate: 'prequalification', candidate: rawLead, rawProviderPayload: item, reason: rawLead.prequalificationReasons || 'Below qualification threshold' });
            }
          }
        } catch (queryErr: any) {
          if (input.shouldCancel && await input.shouldCancel()) throw queryErr;
          const code = queryErr instanceof ApifyRunError ? queryErr.failureCode : 'execution_failed';
          failures.push({ query: `${term} in ${area}`, code, message: queryErr?.message || String(queryErr) });
          if (code === 'execution_failed' || code === 'timeout') apifyProviderDegraded = true;
          input.onProgress?.(`Apify query failed (${code}) for "${term} in ${area}"; continuing the plan.`, {
            provider: 'apify_google_maps', status: 'failed', failureCode: code, query: `${term} in ${area}`,
          });
          logger.warn({ err: queryErr.message, term, area }, '[Finder] Apify query failed, continuing plan');
        }
      }
    } catch (apifyErr: any) {
      if (input.shouldCancel && await input.shouldCancel()) throw apifyErr;
      logger.warn({ err: apifyErr.message || String(apifyErr) }, '[Finder] Apify discovery encountered an error');
    }
  }

  await ensureNotCancelled();

  // 3. Supplemental discovery is always allowed to fill data gaps and improve
  // recall; it is not gated on whether Apify happened to hit outputLimit.
  if (!input.researchOnly && rawCandidatePool.length < candidatePoolSize) {
    input.onProgress?.('Supplementing discovery pool with organic web & social sources.', { provider: 'web_search' });
    const [webFallbackLeads, socialLeads] = await Promise.all([
      discoverWebSearchLeads(category, city, Math.max(outputLimit * 2, 4), input.onProgress, country),
      discoverSocialFirstLeads(category, city, Math.max(outputLimit * 2, 4), country),
    ]);

    const webPrepared = prepareWebFallbackLeads(webFallbackLeads as RawLeadData[], category, city, country);
    const socialPrepared = prepareWebFallbackLeads(socialLeads as RawLeadData[], category, city, country);
    if (socialLeads && Array.isArray((socialLeads as any).nearMisses)) {
      for (const nm of (socialLeads as any).nearMisses) {
        const candidate = nm.candidate || nm;
        if (candidate && !nearMissPool.some((existing) => isDuplicateLead(existing, candidate))) {
          nearMissPool.push(candidate);
        }
      }
    }
    const supplementalMerged = mergeDiscoveryCandidates(webPrepared, socialPrepared);

    for (const supp of supplementalMerged) {
      if (rawCandidatePool.length >= candidatePoolSize) break;
      const blockingKeys = getLeadBlockingKeys(supp);
      const hasBlockingCollision = blockingKeys.some((k) => knownBlockingKeys.has(k));
      const isDup = hasBlockingCollision && rawCandidatePool.some((existing) => isDuplicateLead(existing, supp));
      if (!isDup) {
        for (const k of blockingKeys) knownBlockingKeys.add(k);
        rawCandidatePool.push(supp);
      }
    }
  }

  // 4. Targeted Web Corroboration (2-Signal Rule for Missing Website/Phone)
  const corroboratedPool = await corroborateMissingSignals(rawCandidatePool, city, country, input.onProgress);

  // 5. Diversity-Aware Ranking & Selection
  corroboratedPool.sort((a, b) => calculateCandidateRank(b) - calculateCandidateRank(a) || String(a.placeId || a.name).localeCompare(String(b.placeId || b.name)));
  const topCandidateRank = corroboratedPool[0] ? calculateCandidateRank(corroboratedPool[0]) : 0;
  // Diversity is only allowed among candidates within a small relevance band
  // of the best candidate. It must not displace a materially stronger,
  // better-verified business merely because it came from another query.
  const relevanceFloor = Math.max(0, topCandidateRank - 10);
  const relevanceQualifiedPool = corroboratedPool.filter((lead) => calculateCandidateRank(lead) >= relevanceFloor);

  // Diversity distribution: prevent 1 query source variant from starving others
  const selectedLeads: RawLeadData[] = [];
  const selectedKeys = new Set<string>();
  const byQuery = new Map<string, RawLeadData[]>();

  for (const lead of relevanceQualifiedPool) {
    const qKey = lead.discoveryQuery || 'default';
    if (!byQuery.has(qKey)) byQuery.set(qKey, []);
    byQuery.get(qKey)!.push(lead);
  }

  const queryBuckets = Array.from(byQuery.values());
  let round = 0;
  while (selectedLeads.length < outputLimit && round < 20) {
    let addedInRound = false;
    for (const bucket of queryBuckets) {
      if (selectedLeads.length >= outputLimit) break;
      if (bucket[round]) {
        const lead = bucket[round];
        if (!selectedKeys.has(lead.placeId)) {
          selectedKeys.add(lead.placeId);
          selectedLeads.push(lead);
          addedInRound = true;
        }
      }
    }
    if (!addedInRound) break;
    round++;
  }

  // Fill remaining slots if any from sorted pool
  for (const lead of corroboratedPool) {
    if (selectedLeads.length >= outputLimit) break;
    if (!selectedKeys.has(lead.placeId)) {
      selectedKeys.add(lead.placeId);
      selectedLeads.push(lead);
    }
  }

  // 6. Social Profile Enrichment for top candidates
  const finalLeads = input.researchOnly ? selectedLeads : await enrichTopSocialCandidates(selectedLeads, outputLimit, input.onProgress);

  input.onProgress?.(`Finder completed: ${finalLeads.length} qualified leads returned, ${nearMissPool.slice(0, nearMissLimit).length} near-misses preserved.`, {
    qualifiedCount: finalLeads.length,
    nearMissCount: nearMissPool.slice(0, nearMissLimit).length,
  });

  // OPTION A observability: emit a structured trace event for the
  // run showing how many Apify rows arrived with email already in the
  // payload, so operators can measure the lift when toggling the
  // contact-extraction flags.
  try {
    emitTrace({
      runId,
      leadId: null,
      leadName: `${category} in ${city}`,
      agent: 'finder',
      status: 'info',
      message: `Apify Maps: ${apifyRowsWithEmail}/${apifyRowsTotal} rows carry a published email. Set includeContacts if this is < 25%.`,
      data: {
        apifyRowsTotal,
        apifyRowsWithEmail,
        apifyEmailCoveragePct: apifyRowsTotal > 0 ? Math.round((apifyRowsWithEmail / apifyRowsTotal) * 100) : 0,
        category,
        city,
        enrichmentFlag: /^true$/i.test(process.env.APIFY_ENABLE_CONTACT_ENRICHMENT || '') &&
          !/^true$/i.test(process.env.APIFY_DISABLE_CONTACT_ENRICHMENT || '')
          ? 'enabled'
          : 'disabled',
      },
    });
  } catch { /* emitTrace is best-effort observability; never block lead output */ }

  const result = finalLeads as FinderLeadList;
  result.nearMisses = nearMissPool.slice(0, nearMissLimit);
  result.failures = failures;
  return result;
}
