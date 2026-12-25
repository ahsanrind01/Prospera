import { createHash, randomUUID } from 'node:crypto';
import { businessKeys } from '../agents/finder/businessKeys';
import { firstScore } from '../agents/finder/firstScore';
import { findAdvertisers, markAdvertisers } from '../agents/finder/googleAds';
import { leftOutReason } from '../agents/finder/hardFacts';
import { searchPlaces } from '../agents/finder/placeSearch';
import { readPlace } from '../lib/leadEngine/place';
import { findTrade } from '../lib/leadEngine/trades';
import { addGoogleReviews, lookDeeper } from '../lib/reviews/googleReviews';
import { withAgentTelemetry } from '../lib/telemetry/agentTelemetry';
import { db } from '../server/db/database';
import type { DiscoveryCell, GoogleAdvertiser, RawLeadData, RunRecord, SearchedPlace } from '../src/types';
import { withBusiness } from './leadProcessor';
import { emitTrace } from './telemetryEvents';

/**
 * One trade in one place, for example plumbers in Austin.
 *
 * A search on Google Maps finds up to 120 businesses and a run needs perhaps
 * ten of them. All of them are kept, the likeliest clients first. The next run
 * takes the next ones, and Google Maps is asked again only when too few are
 * left. Reviews are bought for the businesses that are worked on now.
 */

const DAY = 86_400_000;
/** Google shows nearly the same businesses again for the same words, so they are not paid for twice in this time. */
const REPEAT_AFTER_DAYS = 30;
const SEARCHES_PER_RUN = 2;

function cellOf(category: string, city: string, country?: string | null) {
  const place = readPlace(city, country);
  const words = category.trim().replace(/\s+/g, ' ').toLowerCase();
  const id = createHash('sha256').update(`${words}:${place.label.toLowerCase()}`).digest('hex').slice(0, 32);
  return { id, category: words, city: place.label, country: place.country, place };
}

const recentSearches = (cell: DiscoveryCell | null) => (cell?.searches || []).filter((search) => Date.parse(search.at) > Date.now() - REPEAT_AFTER_DAYS * DAY);

/**
 * The words for the next search: what the user asked for, then other names
 * under which Google lists the same trade there. A name that most of the found
 * businesses have would only bring the same ones again.
 */
function nextTerm(category: string, cell: DiscoveryCell | null, found: RawLeadData[]): string | null {
  const counts = new Map<string, number>();
  for (const { category: name } of found) if (name) counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) || 0) + 1);
  const trade = findTrade(category);
  const others = [...counts]
    .filter(([name, count]) => count >= 2 && count < found.length / 2 && (!trade || findTrade(name) === trade))
    .sort((a, b) => b[1] - a[1]).map(([name]) => name);
  const searched = new Set(recentSearches(cell).map((search) => search.term.toLowerCase()));
  return [category, ...others].find((name) => !searched.has(name)) ?? null;
}

const knownKeys = async () => new Set((await db.listLeadContacts()).flatMap(businessKeys));

export function openCell(run: RunRecord, ensureActive: () => Promise<void>) {
  const { place, ...cell } = cellOf(run.category, run.city, run.country);
  const report = {
    /** Businesses that Google Maps showed in this run. */
    returned: 0,
    /** Businesses that are leads already. */
    alreadyKnown: 0,
    problems: [] as string[],
    examples: false,
  };
  /** Another search has these at the moment. */
  const leftToOthers = new Set<string>();
  let searchesLeft = SEARCHES_PER_RUN;

  const say = (message: string, data?: Record<string, unknown>) => { emitTrace({ runId: run.id, agent: 'finder', status: 'info', message, data }); };
  const problem = (text: string) => { if (!report.problems.includes(text)) report.problems.push(text); };
  const control = { shouldCancel: () => db.isRunCancelled(run.id), onProgress: say };
  const recordCost = async (provider: string, amountUsd: number, units: number, what: string) => {
    if (amountUsd > 0) await db.recordCost({ id: randomUUID(), runId: run.id, stage: 'finder', provider, amountUsd, units, metadata: { what }, createdAt: new Date().toISOString() });
  };

  /** Waiting businesses that are no leads yet, the likeliest clients first. */
  async function usable(): Promise<RawLeadData[]> {
    const known = await knownKeys();
    const result: RawLeadData[] = [];
    for (const { id, raw, status } of await db.listFoundBusinesses(cell.id)) {
      if (status !== 'waiting' || leftToOthers.has(id)) continue;
      if (!businessKeys(raw).some((key) => known.has(key))) {
        result.push(raw);
        continue;
      }
      report.alreadyKnown++;
      await db.finishFoundBusiness(id);
    }
    return result;
  }

  /**
   * Marks the businesses that pay Google to be found, so that they are worked on
   * first. Google is asked once a month for one trade in one place, and the
   * answer serves the other searches there too. Returns it when it is a new one.
   */
  async function markThoseWhoPay(found: RawLeadData[], now: string): Promise<GoogleAdvertiser[] | undefined> {
    const asked = recentSearches(await db.getDiscoveryCell(cell.id)).find((search) => search.advertisers);
    const { advertisers, problem: missing } = asked ? { advertisers: asked.advertisers!, problem: null } : await findAdvertisers(cell.category, place);
    if (missing) say(`We may not know everybody who pays Google for "${cell.category}" in ${place.label}: ${missing}.`);
    if (missing && !advertisers.length) return undefined;
    const marked = markAdvertisers(found, advertisers, { term: cell.category, place, observedAt: asked?.at || now });
    say(`${marked} of these businesses pay Google to be found. They come first.`);
    return asked ? undefined : advertisers;
  }

  /** Asks Google Maps. Returns false when that is not possible or not useful now. */
  async function search(): Promise<boolean> {
    const term = nextTerm(cell.category, await db.getDiscoveryCell(cell.id), (await db.listFoundBusinesses(cell.id)).map(({ raw }) => raw));
    if (!term) return false;
    const result = await withAgentTelemetry('finder', { runId: run.id }, () =>
      searchPlaces({ term, place, category: cell.category, limit: Math.min(120, Math.max(40, run.limit * 6)), ...control }));
    // Another source gave the full answer: then the user misses nothing.
    if (!result.complete) result.problems.forEach(problem);
    if (!result.source) return false;
    report.returned += result.businesses.length;
    report.examples ||= result.source === 'examples';
    await recordCost(result.source, result.costUsd, result.businesses.length, `Google Maps: ${term}`);

    const kept: RawLeadData[] = [];
    const leftOut: Array<{ name: string; reason: string }> = [];
    for (const raw of result.businesses) {
      const reason = leftOutReason(raw, place);
      if (reason) leftOut.push({ name: raw.name, reason });
      else kept.push(raw);
    }
    const at = new Date(Date.now()).toISOString();
    const advertisers = kept.length && result.source !== 'examples' ? await markThoseWhoPay(kept, at) : undefined;
    const added = await db.saveFoundBusinesses(cell.id, kept.map((raw) => ({ id: raw.placeId, raw, score: firstScore(raw) })));
    const { id, category, city, country } = cell;
    await db.addDiscoverySearch({ id, category, city, country }, { term, at, found: result.businesses.length, added, ...(advertisers && { advertisers }) });
    say(`Google Maps showed ${result.businesses.length} businesses for "${term} in ${place.label}". ${added} are new${leftOut.length ? `, ${leftOut.length} cannot be clients` : ''}.`, { source: result.source, leftOut, problems: result.problems });
    await ensureActive();
    return true;
  }

  /** What goes wrong at a business stands in its reviews: calls, paperwork, booking, the website, an app. */
  async function buyReviews(round: RawLeadData[]): Promise<void> {
    const without = round.filter((raw) => !raw.reviewMonitoring);
    try {
      const { added, costUsd } = await addGoogleReviews(without, 'lowest', control);
      await recordCost('apify', costUsd, added, 'Google reviews');
    } catch (error: any) {
      const text = `Google reviews could not be read: ${error?.message || error}`;
      if (!report.problems.includes(text)) say(`${text}. The search goes on with what it has.`);
      problem(text);
    }
    const read = without.filter((raw) => raw.reviewMonitoring);
    // Saved at once, so a restart of the app does not pay for them again.
    const save = (changed: RawLeadData[]) => db.saveFoundBusinesses(cell.id, changed.map((raw) => ({ id: raw.placeId, raw, score: firstScore(raw) })));
    await save(read);
    await ensureActive();
    const { asked, found, problem: missing } = await lookDeeper(read, control);
    if (asked) say(`${asked} businesses have more bad reviews than we read. A search in all of them found a problem that you can solve at ${found.length}.`);
    if (missing) say(`We could not search in all reviews of the businesses that have many bad ones: ${missing}.`);
    await save(found);
    await ensureActive();
  }

  return {
    report,

    /** The next businesses to work on, with their reviews. Empty when nothing is left. */
    async next(count: number): Promise<RawLeadData[]> {
      let waiting = await usable();
      while (waiting.length < count && searchesLeft-- > 0 && await search()) waiting = await usable();
      const round: RawLeadData[] = [];
      const inRound = new Set<string>();
      for (const raw of waiting) {
        if (round.length === count) break;
        const keys = businessKeys(raw);
        // Two listings of one owner. The second one waits until the first one is a lead or not.
        if (keys.some((key) => inRound.has(key))) continue;
        keys.forEach((key) => inRound.add(key));
        round.push(raw);
      }
      if (round.length) await buyReviews(round);
      return round;
    },

    /** Does the work on one business, unless another search has it or finished it a moment ago. */
    async workOn<T>(raw: RawLeadData, work: () => Promise<T>): Promise<T | null> {
      const result = await withBusiness(raw, async () => {
        if (!await db.isBusinessWaiting(raw.placeId)) return null;
        const value = await work();
        await db.finishFoundBusiness(raw.placeId);
        return value;
      });
      if (result === null) leftToOthers.add(raw.placeId);
      return result;
    },

    /** How many businesses are left for the next run. */
    async waiting(): Promise<number> {
      return (await db.listFoundBusinesses(cell.id)).filter((business) => business.status === 'waiting').length;
    },
  };
}

/** Everything that was searched, for the user: what waits there, and when a new search makes sense. */
export async function searchedPlaces(): Promise<SearchedPlace[]> {
  const counts = new Map((await db.countFoundBusinesses()).map((item) => [item.cellId, item]));
  return (await db.listDiscoveryCells()).filter((cell) => cell.searches.length).map((cell) => {
    const recent = recentSearches(cell).map((search) => Date.parse(search.at));
    return {
      category: cell.category, place: cell.city,
      waiting: counts.get(cell.id)?.waiting || 0, checked: counts.get(cell.id)?.checked || 0,
      lastSearchAt: cell.searches[cell.searches.length - 1].at,
      searchAgainAt: recent.length ? new Date(Math.min(...recent) + REPEAT_AFTER_DAYS * DAY).toISOString() : null,
    };
  }).sort((a, b) => b.lastSearchAt.localeCompare(a.lastSearchAt));
}
