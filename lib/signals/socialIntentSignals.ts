import { ApifyClient } from 'apify-client';
import { getApifyAccountTokens } from '../budget/apifyClient';
import { apifyBudgetTracker } from '../budget/apifyBudgetTracker';
import { safePromptData } from '../../agents/enrichment/lib/untrustedContent';
import { logger } from '../core/logger';
import { EnrichmentOutput, HarvestedSignal, LeadGenMode, RawLeadData } from '../../src/types';

/**
 * Stage 2 — metered (Apify credits). Invoked ONLY for `instagram` / `facebook`
 * modes and ONLY after the money and pain gates already pass on Stage 0+1
 * evidence. Detection is deterministic keyword/regex matching — never an LLM —
 * so injected caption/comment text cannot hijack anything. We never log in with
 * a real account; only the Apify actors are used. When Apify is not live or no
 * actor is configured, this returns [] rather than fabricating any signal.
 */

/** Facebook/Meta responsiveness descriptor, normalized. */
export type ResponsivenessGrade = 'instant' | 'fast' | 'slow' | 'absent' | 'unknown';

/**
 * Interprets the raw responsiveness value captured from a Facebook page into a
 * grade. Conservative: anything we cannot confidently classify → 'unknown'.
 */
export function gradeResponsiveness(value: unknown, hasBadge: boolean | null): ResponsivenessGrade {
  if (typeof value === 'string') {
    const text = value.toLowerCase();
    if (/instant|very responsive|minutes/.test(text)) return 'instant';
    if (/hour|within a day/.test(text)) return 'fast';
    if (/days?|slow|rarely/.test(text)) return 'slow';
  }
  if (typeof value === 'number') {
    // Treat a response rate < 0.5 as slow, ≥ 0.9 as fast.
    if (value >= 0.9) return 'fast';
    if (value < 0.5) return 'slow';
    return 'fast';
  }
  if (hasBadge === false) return 'absent';
  return 'unknown';
}

/** DM-to-order intent phrases (case-insensitive). Single source of truth. */
export const DM_TO_ORDER_PHRASES = [
  'dm to order',
  'dm for price',
  'inbox for price',
  'inbox kro',
  'dm karein',
  'price dm',
  'whatsapp for order',
] as const;

/** Price-enquiry comment matcher, English + roman-Urdu. */
export const PRICE_COMMENT_REGEX = /\b(price|rate|kitna|kitne|how much|qeemat)\b/i;

const FOLLOWER_SCALE_THRESHOLD = 5000;
const RECENT_POSTS_WINDOW = 12;

interface SocialComment {
  text: string;
  isAuthorReply: boolean;
}
interface SocialPost {
  caption: string;
  isSponsored: boolean;
  comments: SocialComment[];
}
interface SocialData {
  available: boolean;
  followerCount: number | null;
  bio: string;
  externalUrl: string | null;
  posts: SocialPost[];
  /** Facebook "typically replies" responsiveness badge; null when unknown. */
  hasResponsivenessBadge: boolean | null;
  /** Raw responsiveness descriptor (string/number) for grading slow replies. */
  responsivenessRaw?: unknown;
  sourceUrl: string | null;
}

function isLiveApify(): boolean {
  const hasUsableToken = getApifyAccountTokens().length > 0;
  return process.env.RUN_LIVE_APIFY_TESTS === 'true' || (process.env.APIFY_USE_MOCKS !== 'true' && hasUsableToken);
}

function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url.startsWith('http') ? url : `https://${url}`).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return null;
  }
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Runs one social actor across the Apify accounts with budget + failover. */
async function runSocialActorItems(actorId: string, actorInput: Record<string, unknown>, estimateUnits: number): Promise<unknown[]> {
  if (!isLiveApify()) {
    logger.info({ actorId }, '[SocialIntent:MOCK] Apify not live; returning no social items (cost $0)');
    return [];
  }
  const accounts = getApifyAccountTokens();
  const estimatedCost = apifyBudgetTracker.estimateCost(estimateUnits);

  const execute = async (token: string): Promise<{ items: unknown[]; costUsd: number }> => {
    const client = new ApifyClient({ token });
    const run = await client.actor(actorId).start(actorInput);
    if (!run?.id) throw new Error('Social actor did not return a run ID');
    let finished = run;
    const startedAt = Date.now();
    const terminal = new Set(['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED']);
    while (!terminal.has(String(finished.status))) {
      if (Date.now() - startedAt > 150000) throw new Error(`Social actor exceeded the polling limit (run ${run.id})`);
      await new Promise((resolve) => setTimeout(resolve, 5000));
      finished = await client.run(run.id).get() as typeof run;
    }
    if (finished.status !== 'SUCCEEDED') throw new Error(`Social actor failed with status "${finished.status}"`);
    if (!finished.defaultDatasetId) throw new Error('Social actor completed without a dataset');
    const { items } = await client.dataset(finished.defaultDatasetId).listItems({ limit: 100 });
    const costUsd = typeof (finished as any).usageTotalUsd === 'number' ? (finished as any).usageTotalUsd : estimatedCost;
    return { items: items as unknown[], costUsd };
  };

  let lastError: unknown;
  for (const [index, account] of accounts.entries()) {
    const reservation = apifyBudgetTracker.tryReserve(account.name, estimatedCost);
    if (!reservation) {
      logger.warn({ account: account.name }, '[SocialIntent] Skipping account: local monthly Apify budget exhausted');
      continue;
    }
    try {
      const { items, costUsd } = await execute(account.token);
      apifyBudgetTracker.settleReservation(reservation, costUsd);
      return items;
    } catch (err) {
      apifyBudgetTracker.settleReservation(reservation, estimatedCost);
      lastError = err;
      const message = String((err as any)?.message || err || '').toLowerCase();
      const canFailover = /401|403|429|502|503|504|quota|credit|budget|rate.?limit|timeout|timed out|network|unauthori[sz]ed|forbidden|payment|token/.test(message);
      if (!canFailover || index === accounts.length - 1) throw err;
      logger.warn({ account: account.name, err: message }, '[SocialIntent] Account failed; trying next named account');
    }
  }
  if (lastError) throw lastError;
  return [];
}

function parseComments(raw: unknown): SocialComment[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    const comment = (entry || {}) as Record<string, any>;
    return {
      text: asString(comment.text ?? comment.comment ?? comment.body),
      isAuthorReply: Boolean(comment.isAuthorReply ?? comment.ownerReplied ?? comment.repliedByOwner ?? comment.isOwner),
    };
  }).filter((comment) => comment.text);
}

function parsePosts(items: unknown[]): SocialPost[] {
  const posts: SocialPost[] = [];
  for (const raw of items) {
    const item = (raw || {}) as Record<string, any>;
    const nested = Array.isArray(item.latestPosts) ? item.latestPosts : Array.isArray(item.posts) ? item.posts : null;
    if (nested) {
      for (const post of nested) posts.push(toPost(post as Record<string, any>));
    } else if (item.caption !== undefined || item.text !== undefined || item.comments !== undefined || item.type === 'Post') {
      posts.push(toPost(item));
    }
  }
  return posts;
}

function toPost(item: Record<string, any>): SocialPost {
  return {
    caption: asString(item.caption ?? item.text ?? item.message ?? item.title),
    isSponsored: Boolean(item.isSponsored ?? item.sponsored ?? item.isPaid ?? item.isBoosted ?? item.paidPartnership),
    comments: parseComments(item.comments ?? item.latestComments ?? item.commentsList),
  };
}

async function fetchSocialData(mode: LeadGenMode, handle: string): Promise<SocialData> {
  const empty: SocialData = { available: false, followerCount: null, bio: '', externalUrl: null, posts: [], hasResponsivenessBadge: null, sourceUrl: null };
  if (!handle) return empty;

  if (mode === 'instagram') {
    const actorId = process.env.APIFY_INSTAGRAM_ACTOR?.trim() || 'apify/instagram-scraper';
    logger.info({ actorId, handle }, '[SocialIntent] Resolved Apify Instagram actor');
    const items = await runSocialActorItems(actorId, { directUrls: [`https://www.instagram.com/${handle.replace(/^@/, '')}/`], resultsLimit: RECENT_POSTS_WINDOW, addParentData: true }, RECENT_POSTS_WINDOW);
    if (items.length === 0) return empty;
    const profile = (items.find((entry) => (entry as any)?.username || (entry as any)?.biography) || items[0]) as Record<string, any>;
    return {
      available: true,
      followerCount: typeof profile.followersCount === 'number' ? profile.followersCount : typeof profile.followers === 'number' ? profile.followers : null,
      bio: asString(profile.biography ?? profile.bio),
      externalUrl: asString(profile.externalUrl ?? profile.website) || null,
      posts: parsePosts(items).slice(0, RECENT_POSTS_WINDOW),
      hasResponsivenessBadge: null,
      sourceUrl: `https://www.instagram.com/${handle.replace(/^@/, '')}/`,
    };
  }

  if (mode === 'facebook') {
    const actorId = process.env.APIFY_FACEBOOK_PAGES_ACTOR?.trim() || 'apify/facebook-pages-scraper';
    logger.info({ actorId, handle }, '[SocialIntent] Resolved Apify Facebook Pages actor');
    const items = await runSocialActorItems(actorId, { startUrls: [{ url: `https://www.facebook.com/${handle.replace(/^@/, '')}` }], resultsLimit: RECENT_POSTS_WINDOW }, RECENT_POSTS_WINDOW);
    if (items.length === 0) return empty;
    const page = items[0] as Record<string, any>;
    const responsiveness = page.respondsInstantly ?? page.responseRate ?? page.responsivenessBadge ?? page.messagesResponsiveness ?? page.responseTime;
    return {
      available: true,
      followerCount: typeof page.followers === 'number' ? page.followers : typeof page.likes === 'number' ? page.likes : null,
      bio: asString(page.about ?? page.intro ?? page.description),
      externalUrl: asString(page.website ?? page.externalUrl) || null,
      posts: parsePosts(items).slice(0, RECENT_POSTS_WINDOW),
      hasResponsivenessBadge: responsiveness === undefined || responsiveness === null ? false : Boolean(responsiveness),
      responsivenessRaw: responsiveness ?? null,
      sourceUrl: `https://www.facebook.com/${handle.replace(/^@/, '')}`,
    };
  }

  return empty;
}

export async function harvestSocialIntentSignals(input: {
  mode: LeadGenMode;
  handle?: string | null;
  enrichment: EnrichmentOutput;
  raw: RawLeadData;
}): Promise<HarvestedSignal[]> {
  if (input.mode !== 'instagram' && input.mode !== 'facebook') return [];
  const handle = (input.handle || '').trim();
  if (!handle) return [];

  if (input.enrichment.promptInjectionDetected) {
    logger.warn({ handle }, '[SocialIntent] promptInjectionDetected on lead; detection stays deterministic and text is sanitized before storage');
  }

  const data = await fetchSocialData(input.mode, handle);
  if (!data.available) return [];

  const observedAt = new Date().toISOString();
  const sourceUrl = data.sourceUrl;
  const source: HarvestedSignal['source'] = input.mode === 'instagram' ? 'apify_instagram' : 'apify_facebook';
  const signals: HarvestedSignal[] = [];
  const recentPosts = data.posts.slice(0, RECENT_POSTS_WINDOW);
  const bioLower = data.bio.toLowerCase();

  // dm_to_order_language — bio OR recent captions contain any phrase.
  const captionsLower = recentPosts.map((post) => post.caption.toLowerCase());
  const dmPhrase = DM_TO_ORDER_PHRASES.find((phrase) => bioLower.includes(phrase) || captionsLower.some((caption) => caption.includes(phrase)));
  if (dmPhrase) {
    signals.push({ kind: 'pain', type: 'dm_to_order_language', strength: 'strong', weight: 30, detail: `Orders funnel through DMs (bio/captions contain "${dmPhrase}").`, value: { phrase: dmPhrase, sample: safePromptData('social_text', `${data.bio} ${recentPosts.map((post) => post.caption).join(' ')}`, 300) }, source, sourceUrl, observedAt, corroborated: false });
  }

  // unanswered_price_comments — price-enquiry comments with no author reply on the last 12 posts.
  let unansweredPriceComments = 0;
  for (const post of recentPosts) {
    for (const comment of post.comments) {
      if (PRICE_COMMENT_REGEX.test(comment.text) && !comment.isAuthorReply) unansweredPriceComments += 1;
    }
  }
  if (unansweredPriceComments > 0) {
    signals.push({ kind: 'pain', type: 'unanswered_price_comments', strength: 'strong', weight: 35, detail: `${unansweredPriceComments} price-enquiry comment(s) on recent posts have no owner reply.`, value: { count: unansweredPriceComments, postsScanned: recentPosts.length }, source, sourceUrl, observedAt, corroborated: false });
  }

  // wa_link_in_bio — bio external URL host is wa.me / api.whatsapp.com.
  const externalHost = hostOf(data.externalUrl);
  if (externalHost === 'wa.me' || externalHost === 'api.whatsapp.com') {
    signals.push({ kind: 'pain', type: 'wa_link_in_bio', strength: 'medium', weight: 20, detail: `Bio routes enquiries to WhatsApp (${externalHost}).`, value: { host: externalHost, url: data.externalUrl }, source, sourceUrl, observedAt, corroborated: false });
  }

  // boosted_social_posts — posts marked sponsored/boosted (money).
  const boostedCount = recentPosts.filter((post) => post.isSponsored).length;
  if (boostedCount > 0) {
    signals.push({ kind: 'money', type: 'boosted_social_posts', strength: 'medium', weight: 20, detail: `${boostedCount} recent post(s) are boosted/sponsored.`, value: { boostedCount }, source, sourceUrl, observedAt, corroborated: false });
  }

  // follower_scale — follower count ≥ 5000 (money).
  if (typeof data.followerCount === 'number' && data.followerCount >= FOLLOWER_SCALE_THRESHOLD) {
    signals.push({ kind: 'money', type: 'follower_scale', strength: 'medium', weight: 20, detail: `Audience at scale: ${data.followerCount} followers.`, value: { followerCount: data.followerCount }, source, sourceUrl, observedAt, corroborated: false });
  }

  // missing_response_badge — Facebook page lacks a "typically replies" badge.
  if (input.mode === 'facebook' && data.hasResponsivenessBadge === false) {
    signals.push({ kind: 'pain', type: 'missing_response_badge', strength: 'weak', weight: 15, detail: 'Facebook page shows no "typically replies" responsiveness badge.', value: {}, source, sourceUrl, observedAt, corroborated: false });
  }

  // R1/W1 — slow_response_badge: the page self-declares a slow reply time
  // (e.g. "typically replies in a day"). This is a stronger, first-class
  // capture-failure proxy than a merely-absent badge.
  if (input.mode === 'facebook') {
    const grade = gradeResponsiveness(data.responsivenessRaw, data.hasResponsivenessBadge);
    if (grade === 'slow') {
      signals.push({ kind: 'pain', type: 'slow_response_badge', strength: 'medium', weight: 25, detail: 'Facebook page publicly indicates it typically replies only after a day or more — inbound messages are not handled promptly.', value: { responsiveness: data.responsivenessRaw, grade }, source, sourceUrl, observedAt, corroborated: false });
    }
  }

  return signals;
}
