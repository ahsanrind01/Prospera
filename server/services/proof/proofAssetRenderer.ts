import { randomBytes } from 'node:crypto';
import { db } from '../../db/database';
import { LeadGenMode, LeadRecord, ProofAssetRecord, ProofAssetType, ProofFact } from '../../../src/types';
import { validateProofFacts } from './proofFactValidator';
import { logger } from '../../../lib/core/logger';

export interface RenderProofAssetOptions {
  leadId: string;
  assetType?: ProofAssetType;
  expiresInDays?: number;
}

export async function renderProofAsset(options: RenderProofAssetOptions): Promise<ProofAssetRecord> {
  const { leadId, expiresInDays = 30 } = options;

  const lead = await db.getLead(leadId);
  if (!lead) {
    throw new Error(`Cannot render proof asset: Lead ${leadId} not found.`);
  }

  const businessName = lead.raw.name || 'Your Business';
  const category = lead.raw.category || 'Business';
  const city = lead.raw.city || '';
  const mode: LeadGenMode = (lead.mode as LeadGenMode) || 'website';

  const assetType: ProofAssetType =
    options.assetType ||
    (mode === 'instagram' || mode === 'facebook'
      ? 'ad_funnel_leak_diagram'
      : mode === 'ai_agent'
      ? 'missed_enquiry_estimate'
      : lead.signalHarvest?.signals.some((s) => s.type.includes('review') || s.type.includes('rating'))
      ? 'reputation_scorecard'
      : 'annotated_site_audit');

  const { headline, facts } = buildProofFacts(lead, assetType);

  // Validate facts
  const validation = validateProofFacts(facts, lead.signalHarvest);
  if (!validation.ok) {
    logger.warn({ leadId, violations: validation.violations }, 'Proof facts validation failed');
    throw new Error(`Proof asset refused: ${validation.violations.join('; ')}`);
  }

  // Render HTML document
  const html = generateProofHtml({
    headline,
    businessName,
    category,
    city,
    assetType,
    facts,
  });

  const slug = `proof_${leadId.slice(0, 8)}_${randomBytes(6).toString('hex')}`;
  const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString();

  const record = await db.createProofAsset({
    leadId,
    mode,
    assetType,
    slug,
    status: 'published',
    headline,
    facts,
    html,
    viewCount: 0,
    firstViewedAt: null,
    lastViewedAt: null,
    expiresAt,
  });

  logger.info({ leadId, proofAssetId: record.id, slug, assetType }, 'Rendered proof asset');
  return record;
}

/**
 * Collects what was actually measured for this business. A page goes to the
 * prospect as evidence, so anything not measured is left out; with nothing to
 * show, no page is made and the message goes out without a link.
 */
export function buildProofFacts(lead: Pick<LeadRecord, 'raw' | 'enrichment' | 'signalHarvest'>, assetType: ProofAssetType): { headline: string; facts: ProofFact[] } {
  const businessName = lead.raw.name || 'Your Business';
  const signals = lead.signalHarvest?.signals || [];
  const facts: ProofFact[] = [];
  const add = (label: string, value: string, derivedFrom: string, observedAt = new Date().toISOString(), assumption?: string) =>
    facts.push({ label, value, derivedFrom, observedAt, isEstimate: Boolean(assumption), ...(assumption ? { assumption } : {}) } as ProofFact);
  const addSignal = (type: string, label: string, value: string) => {
    const signal = signals.find((item) => item.type === type);
    if (signal) add(label, value, type, signal.observedAt);
  };

  if (assetType === 'reputation_scorecard') {
    const rating = lead.enrichment?.reviewIntelligence?.rating ?? lead.raw.rating;
    const reviewCount = lead.enrichment?.reviewIntelligence?.reviewCount ?? lead.raw.userRatingsTotal;
    if (typeof rating === 'number' && rating > 0 && typeof reviewCount === 'number' && reviewCount > 0) {
      add('Google star rating', `${rating.toFixed(1)} ★`, 'googleRating');
      add('Google reviews', `${reviewCount}`, 'googleReviewCount');
      const target = 4.8;
      const needed = Math.ceil((target - rating) * reviewCount / (5 - target));
      if (needed > 0) add(`New reviews needed to reach ${target} ★`, `${needed}`, 'reviewsNeededForTarget', undefined, 'Assumes every new review gives 5 stars.');
    }
    return { headline: `Google reviews: ${businessName}`, facts };
  }

  if (assetType === 'annotated_site_audit') {
    const pageSpeed = lead.enrichment?.pageSpeed;
    if (typeof pageSpeed?.performanceScore === 'number') add('Google mobile speed score', `${pageSpeed.performanceScore} / 100`, 'pageSpeed', pageSpeed.fetchedAt);
    addSignal('no_website_or_dead', 'Website', 'No working website found');
    addSignal('no_booking_capability', 'Online booking', 'None found on the website');
    return { headline: `Website check: ${businessName}`, facts };
  }

  if (assetType === 'ad_funnel_leak_diagram') {
    addSignal(signals.some((item) => item.type === 'meta_active_ads') ? 'meta_active_ads' : 'meta_sustained_ads', 'Facebook and Instagram ads', 'Running now');
    addSignal('ads_to_weak_landing', 'Where the ads lead', 'The page has problems that can lose visitors');
    return { headline: `Ads and landing page: ${businessName}`, facts };
  }

  addSignal('no_booking_capability', 'Online booking', 'None found on the website');
  addSignal('missing_response_badge', 'Facebook reply speed', 'No "typically replies" badge shown');
  return { headline: `How customers can reach ${businessName}`, facts };
}

function generateProofHtml(props: {
  headline: string;
  businessName: string;
  category: string;
  city: string;
  assetType: ProofAssetType;
  facts: ProofFact[];
}): string {
  const { headline, businessName, category, city, facts } = props;

  const factsHtml = facts
    .map(
      (f) => `
    <div class="fact-card">
      <div class="fact-label">${escapeHtml(f.label)}</div>
      <div class="fact-value">${escapeHtml(f.value)}</div>
      ${
        f.isEstimate && f.assumption
          ? `<div class="fact-assumption"><strong>Basis of calculation:</strong> ${escapeHtml(f.assumption)}</div>`
          : `<div class="fact-source">Checked on ${escapeHtml(f.observedAt.slice(0, 10))}</div>`
      }
    </div>
  `
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow">
  <title>${escapeHtml(headline)}</title>
  <style>
    :root {
      --bg: #FAF8F4;
      --card-bg: #FFFFFF;
      --text-main: #2C2924;
      --text-muted: #6B6357;
      --accent: #5B7F63;
      --accent-bg: #E9F0E9;
      --border: #E6E0D4;
      --warning: #A8763F;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background-color: var(--bg);
      color: var(--text-main);
      padding: 32px 16px;
      line-height: 1.5;
    }
    .container {
      max-width: 680px;
      margin: 0 auto;
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 32px;
      box-shadow: 0 4px 20px rgba(0, 0, 0, 0.04);
    }
    .badge {
      display: inline-block;
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      padding: 4px 10px;
      border-radius: 20px;
      background: var(--accent-bg);
      color: var(--accent);
      margin-bottom: 16px;
    }
    h1 {
      font-size: 24px;
      font-weight: 600;
      letter-spacing: -0.02em;
      margin-bottom: 8px;
      color: var(--text-main);
    }
    .subhead {
      font-size: 14px;
      color: var(--text-muted);
      margin-bottom: 24px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--border);
    }
    .facts-grid {
      display: grid;
      gap: 16px;
      margin-bottom: 28px;
    }
    .fact-card {
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 16px;
    }
    .fact-label {
      font-size: 12px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: var(--text-muted);
      margin-bottom: 4px;
    }
    .fact-value {
      font-size: 20px;
      font-weight: 700;
      color: var(--text-main);
      margin-bottom: 8px;
    }
    .fact-assumption {
      font-size: 12px;
      color: var(--warning);
      line-height: 1.4;
      background: #FFFDF8;
      border: 1px dashed var(--border);
      border-radius: 4px;
      padding: 8px;
    }
    .fact-source {
      font-size: 11px;
      color: var(--text-muted);
    }
    .chart-box {
      margin: 24px 0;
      text-align: center;
      padding: 16px;
      background: #FAFAFA;
      border-radius: 8px;
      border: 1px solid var(--border);
    }
    .footer-note {
      font-size: 11px;
      color: var(--text-muted);
      margin-top: 24px;
      padding-top: 16px;
      border-top: 1px solid var(--border);
      text-align: center;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="badge">Public information check</div>
    <h1>${escapeHtml(headline)}</h1>
    <div class="subhead">${[category, city].filter(Boolean).map(escapeHtml).join(' &bull; ')} &bull; Prepared for ${escapeHtml(businessName)}</div>

    <div class="facts-grid">
      ${factsHtml}
    </div>

    <div class="chart-box">
      <svg width="100%" height="80" viewBox="0 0 400 80" xmlns="http://www.w3.org/2000/svg">
        <rect x="20" y="30" width="100" height="30" rx="4" fill="#5B7F63" opacity="0.85"/>
        <text x="70" y="50" text-anchor="middle" font-size="12" fill="#fff" font-weight="600">Current</text>
        <path d="M 130 45 L 210 45" stroke="#8C8478" stroke-width="2" stroke-dasharray="4"/>
        <polygon points="210,40 220,45 210,50" fill="#8C8478"/>
        <rect x="230" y="20" width="150" height="45" rx="4" fill="#2C2924"/>
        <text x="305" y="47" text-anchor="middle" font-size="13" fill="#fff" font-weight="600">Improved capture path</text>
      </svg>
    </div>

    <div class="footer-note">
      Based on public information about the business on the dates shown. Estimates say how they were worked out.
    </div>
  </div>
</body>
</html>`;
}

function escapeHtml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export async function expireProofAssets(): Promise<number> {
  return await db.expireStaleProofAssets();
}
