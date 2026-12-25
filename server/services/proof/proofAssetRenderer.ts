import { randomBytes } from 'node:crypto';
import { buildBrief } from '../../../agents/drafting/talkingPoints';
import { logger } from '../../../lib/core/logger';
import { DEFAULT_MODE } from '../../../lib/leadEngine/leadGenModes';
import { configuredSender, MISSING_SENDER } from '../../../lib/leadEngine/sender';
import type { LeadRecord, ProofAssetRecord, ProofAssetType, ProofFact } from '../../../src/types';
import { db } from '../../db/database';

/** What kind of page it is follows from the problem that it shows. */
const PAGE_TYPE: Record<string, ProofAssetType> = {
  customer_reported_unreachable: 'reputation_scorecard',
  unanswered_negative_reviews: 'reputation_scorecard',
  ads_to_weak_landing: 'ad_funnel_leak_diagram',
};

interface ProofPage {
  assetType: ProofAssetType;
  headline: string;
  facts: ProofFact[];
  /** What we would set up about it. */
  offers: string[];
}

/**
 * The page behind the link in the email. It says what the email says, and
 * shows where the owner can check it. Every fact comes from a signal on the
 * lead. Without one there is no page, and the email goes out without a link.
 */
export function buildProofPage(lead: Pick<LeadRecord, 'raw' | 'signalHarvest'>): ProofPage | null {
  const signals = lead.signalHarvest?.signals || [];
  const { points, service } = buildBrief(lead.raw, signals);
  if (!points.length) return null;
  return {
    assetType: PAGE_TYPE[points[0].type] || 'annotated_site_audit',
    headline: service === 'assistant' ? `How customers can reach ${lead.raw.name}` : `What I noticed about ${lead.raw.name}`,
    facts: points.map(({ type, subject, fact }) => {
      const signal = signals.find((item) => item.type === type)!;
      return { label: subject.charAt(0).toUpperCase() + subject.slice(1), value: fact, derivedFrom: type, isEstimate: false, observedAt: signal.observedAt, sourceUrl: signal.sourceUrl };
    }),
    offers: [...new Set(points.map((point) => point.offer))],
  };
}

export async function renderProofAsset({ leadId, expiresInDays = 30, demoUrl }: {
  leadId: string;
  expiresInDays?: number;
  /** A chat that was set up for this business, for the owner to try. */
  demoUrl?: string | null;
}): Promise<ProofAssetRecord> {
  const lead = await db.getLead(leadId);
  if (!lead) throw new Error(`Cannot make a proof page: there is no lead ${leadId}.`);
  const page = buildProofPage(lead);
  if (!page) throw new Error(`Cannot make a proof page: we found nothing about "${lead.raw.name}" that a page could show.`);

  const record = await db.createProofAsset({
    leadId,
    mode: lead.mode || DEFAULT_MODE,
    assetType: page.assetType,
    slug: `proof_${randomBytes(9).toString('hex')}`,
    status: 'published',
    headline: page.headline,
    facts: page.facts,
    html: proofHtml(page, lead.raw.name, demoUrl),
    viewCount: 0,
    firstViewedAt: null,
    lastViewedAt: null,
    expiresAt: new Date(Date.now() + expiresInDays * 86_400_000).toISOString(),
  });
  logger.info({ leadId, proofAssetId: record.id, assetType: page.assetType }, 'Made a proof page');
  return record;
}

function sourceLink(url?: string | null): string {
  if (!url || !/^https?:\/\//i.test(url)) return '';
  const name = /google\.[a-z.]+\/maps|maps\.google|goo\.gl/i.test(url) ? 'See it on Google' : 'See it on the website';
  return ` &middot; <a href="${escapeHtml(url)}" rel="nofollow noopener">${name}</a>`;
}

function proofHtml(page: ProofPage, business: string, demoUrl?: string | null): string {
  const { identity } = configuredSender();
  const facts = page.facts.map((fact) => `
    <section class="fact">
      <h2>${escapeHtml(fact.label)}</h2>
      <p>${escapeHtml(fact.value)}</p>
      <small>Checked on ${escapeHtml(fact.observedAt.slice(0, 10))}${sourceLink(fact.sourceUrl)}</small>
    </section>`).join('');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow">
  <title>${escapeHtml(page.headline)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; }
    body { font: 16px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #FAF8F4; color: #2C2924; padding: 24px 16px; }
    main { max-width: 640px; margin: 0 auto; background: #FFFFFF; border: 1px solid #E6E0D4; border-radius: 12px; padding: 28px 24px; }
    h1 { font-size: 24px; line-height: 1.25; margin-bottom: 6px; }
    h2 { font-size: 14px; color: #6B6357; margin-bottom: 6px; }
    small, footer { font-size: 13px; color: #6B6357; }
    a { color: #3D6B4E; }
    .fact { background: #FAF8F4; border: 1px solid #E6E0D4; border-radius: 8px; padding: 16px; margin-top: 16px; }
    .fact p { font-size: 18px; margin-bottom: 8px; overflow-wrap: anywhere; }
    .offer { margin-top: 24px; }
    .offer p + p { margin-top: 10px; }
    .button { display: inline-block; background: #3D6B4E; color: #FFFFFF; border-radius: 8px; padding: 12px 18px; text-decoration: none; font-weight: 600; }
    footer { margin-top: 24px; padding-top: 16px; border-top: 1px solid #E6E0D4; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(page.headline)}</h1>
    <small>Written for ${escapeHtml(business)}${identity === MISSING_SENDER ? '' : ` by ${escapeHtml(identity)}`}</small>
    ${facts}
    <section class="offer">
      <h2>What I would do about it</h2>
      ${page.offers.map((offer) => `<p>${escapeHtml(offer)}</p>`).join('\n      ')}
      ${demoUrl ? `<p><a class="button" href="${escapeHtml(demoUrl)}">Try the chat that I set up for ${escapeHtml(business)}</a></p>` : ''}
    </section>
    <footer>Everything here comes from pages that anybody can open. If something is wrong, answer my email and I will correct it.</footer>
  </main>
</body>
</html>`;
}

function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export async function expireProofAssets(): Promise<number> {
  return await db.expireStaleProofAssets();
}
