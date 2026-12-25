import { logger } from '../../../lib/core/logger';
import { nameWords } from '../../../lib/leadEngine/emailSanity';
import { marketOf } from '../../../lib/leadEngine/permission';
import type { OwnApp, RawLeadData, SoftwareClues } from '../../../src/types';
import { findAppComplaint } from '../reviews/complaintPatterns';

/**
 * Apple gives the facts and the newest reviews of every app in the App Store,
 * free and without a key. That shows what no website shows: an app that
 * crashes, that people do not understand, or that nobody updates any more.
 * Only the number of the app is sent. Google Play has no free list like this,
 * so of an app there we only know that it exists.
 */
const APPLE = 'https://itunes.apple.com';
/** One local business does not have this many ratings, so the app belongs to somebody else. */
const TOO_MANY_RATINGS = 20_000;
/** An older complaint can be about a fault that was repaired long ago. */
const COMPLAINT_COUNTS_DAYS = 730;
const DAY = 86_400_000;

const answers = new Map<string, any>();

async function ask(path: string): Promise<any> {
  const known = answers.get(path);
  if (known) return known;
  const response = await fetch(`${APPLE}${path}`, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`status ${response.status}`);
  const answer = await response.json();
  answers.set(path, answer);
  return answer;
}

/** The first two words of the name stand in this text, or the only one. */
function carriesName(text: string | null | undefined, business: string): boolean {
  const words = nameWords(business).slice(0, 2);
  const plain = (text || '').toLowerCase().replace(/['’]/g, '');
  return words.length > 0 && words.join('').length >= 5 && words.every((word) => new RegExp(`\\b${word}\\b`).test(plain));
}

async function complaintsAbout(id: string, country: string): Promise<OwnApp['complaints']> {
  const feed = (await ask(`/${country}/rss/customerreviews/page=1/id=${id}/sortby=mostrecent/json`))?.feed?.entry;
  // One review comes as an object, not as a list.
  const reviews: any[] = Array.isArray(feed) ? feed : feed ? [feed] : [];
  return reviews.flatMap((review) => {
    const rating = Number(review?.['im:rating']?.label);
    const publishedAt: string | null = review?.updated?.label || null;
    if (!(rating <= 3) || (publishedAt && Date.now() - Date.parse(publishedAt) > COMPLAINT_COUNTS_DAYS * DAY)) return [];
    const found = findAppComplaint(String(review.content?.label || '')) || findAppComplaint(String(review.title?.label || ''));
    return found ? [{ kind: found.kind, quote: found.sentence, rating, publishedAt }] : [];
  }).slice(0, 10);
}

/** The app that the website links to, when it carries the name of the business. Null when there is none or Apple gives no answer. */
export async function lookUpApp(business: RawLeadData, clues?: Pick<SoftwareClues, 'appStoreIds' | 'playStoreIds'>): Promise<OwnApp | null> {
  const observedAt = new Date().toISOString();
  const country = marketOf(business) === 'GB' ? 'gb' : 'us';
  for (const id of clues?.appStoreIds || []) {
    try {
      const app = (await ask(`/lookup?id=${id}&country=${country}`))?.results?.[0];
      if (!app?.trackName || (app.userRatingCount || 0) > TOO_MANY_RATINGS) continue;
      const publisher = app.sellerName || app.artistName || null;
      const publishedByThem = carriesName(publisher, business.name) || carriesName(app.artistName, business.name);
      if (!publishedByThem && !carriesName(app.trackName, business.name)) continue;
      return {
        name: app.trackName, publisher, publishedByThem,
        url: app.trackViewUrl || `https://apps.apple.com/${country}/app/id${id}`,
        rating: app.userRatingCount ? app.averageUserRating ?? null : null,
        ratingCount: app.userRatingCount || 0,
        updatedAt: app.currentVersionReleaseDate || null,
        complaints: await complaintsAbout(id, country).catch(() => []),
        observedAt,
      };
    } catch (error: any) {
      logger.warn({ err: error?.message || String(error) }, '[AppStore] No answer');
    }
  }
  const words = nameWords(business.name).slice(0, 2).join('');
  const android = words.length >= 5 && (clues?.playStoreIds || []).find((id) => id.toLowerCase().replace(/_/g, '').includes(words));
  return android
    ? {
        name: business.name, publisher: null,
        // "com.brightminds.app" is their own; "com.appmaker.brightminds" was made with a builder.
        publishedByThem: Boolean(android.toLowerCase().split('.')[1]?.replace(/_/g, '').includes(words)),
        url: `https://play.google.com/store/apps/details?id=${android}`, rating: null, ratingCount: 0, updatedAt: null, complaints: [], observedAt,
      }
    : null;
}
