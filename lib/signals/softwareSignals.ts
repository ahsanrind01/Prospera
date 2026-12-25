import type { EnrichmentOutput, HarvestedSignal, OwnApp, RawLeadData } from '../../src/types';
import { findTrade } from '../leadEngine/trades';
import { ageDaysFromTimestamp, freshnessForAgeDays } from './recency';

/**
 * Work that is done by hand, and software that is broken, old or missing. All
 * of it stands on the website of the business or in the App Store. No network.
 */

/** Twice a year is normal for an app that somebody looks after. */
const APP_IS_OLD_DAYS = 540;
const LOW_APP_RATING = 3.5;
/** With this many reviews a business has regular customers who would open an app. */
const MANY_REGULARS = 200;

/** The year in which WordPress published each version. A version that is not listed, such as 7.0 from 2026, gives no clue. */
const WORDPRESS_YEAR: Record<string, number> = {
  '5.0': 2018, '5.1': 2019, '5.2': 2019, '5.3': 2019, '5.4': 2020, '5.5': 2020, '5.6': 2020, '5.7': 2021, '5.8': 2021, '5.9': 2022,
  '6.0': 2022, '6.1': 2022, '6.2': 2023, '6.3': 2023, '6.4': 2023, '6.5': 2024, '6.6': 2024, '6.7': 2024, '6.8': 2025, '6.9': 2025,
};
const yearOfWordPress = (version: string) => WORDPRESS_YEAR[version] || (Number.parseFloat(version) < 5 ? 2017 : null);

export function detectSoftwareSignals(enrichment: EnrichmentOutput, raw: RawLeadData): HarvestedSignal[] {
  const signals: HarvestedSignal[] = [];
  const add = (signal: Pick<HarvestedSignal, 'kind' | 'type' | 'strength' | 'weight' | 'detail'> & Partial<HarvestedSignal>) =>
    signals.push({ source: 'local_html', sourceUrl: raw.website || null, observedAt: new Date().toISOString(), corroborated: false, ...signal });
  const { softwareClues: clues, ownApp: app } = enrichment;

  // Somebody copies what customers write by hand.
  if (clues?.paperForms.length) {
    const { label, url } = clues.paperForms[0];
    const others = clues.paperForms.length - 1;
    add({
      kind: 'pain', type: 'manual_paperwork', strength: 'strong', weight: 35, sourceUrl: url,
      detail: `Customers have to download the form "${label}"${others ? ` and ${others} more` : ''} to fill it in.`, value: { way: 'paper', label },
    });
  } else if (clues?.formsByEmail) {
    add({ kind: 'pain', type: 'manual_paperwork', strength: 'medium', weight: 30, detail: `The site asks customers to send forms back: "${clues.formsByEmail}".`, value: { way: 'sent_back' } });
  } else if (clues?.googleForm) {
    add({
      kind: 'pain', type: 'manual_paperwork', strength: 'medium', weight: 25, sourceUrl: clues.googleForm.url,
      detail: `Customers fill in a Google Form${clues.googleForm.label ? ` ("${clues.googleForm.label}")` : ''}, and the answers go to a spreadsheet.`, value: { way: 'google_form', label: clues.googleForm.label },
    });
  }
  if (clues?.officeJob) add({ kind: 'pain', type: 'hiring_office_staff', strength: 'weak', weight: 20, detail: `The site looks for a new ${clues.officeJob}.`, value: { job: clues.officeJob } });

  // Nobody looks after the site.
  const version = clues?.wordpress;
  const year = version ? yearOfWordPress(version) : null;
  const thisYear = new Date().getFullYear();
  if (version && year && year <= thisYear - 2) {
    add({ kind: 'pain', type: 'website_not_maintained', strength: 'medium', weight: 30, detail: `The website runs WordPress ${version}, a version from ${year}.`, value: { wordpress: version, year } });
  } else if (enrichment.staleYearDetected && enrichment.staleYearDetected <= thisYear - 2) {
    add({ kind: 'pain', type: 'website_not_maintained', strength: 'weak', weight: 15, detail: `The footer of the website still says ${enrichment.staleYearDetected}.`, value: { footerYear: enrichment.staleYearDetected } });
  }

  // Their own app. We cannot change an app that a booking company publishes.
  if (app?.publishedByThem) {
    add({ kind: 'money', type: 'own_software', strength: 'medium', weight: 25, detail: `The business has its own app, "${app.name}".`, value: { app: app.name }, source: 'app_store', sourceUrl: app.url });
    appProblems(app).forEach((problem) => add({ ...problem, source: 'app_store', sourceUrl: app.url }));
  } else if (clues?.portal) {
    add({ kind: 'money', type: 'own_software', strength: 'medium', weight: 25, detail: `Customers log in at the business's own address (${clues.portal}).`, value: { portal: clues.portal }, sourceUrl: clues.portal });
  }

  // A guess, and its weight says so: an app only pays when people come back often.
  const trade = findTrade(raw.category) || findTrade(raw.requestedCategory);
  const reviewCount = raw.userRatingsTotal || 0;
  const noApp = clues && !app && !clues.appStoreIds.length && !clues.playStoreIds.length && enrichment.websiteExistenceStatus === 'exists';
  if (trade?.regulars && reviewCount >= MANY_REGULARS && noApp) {
    add({ kind: 'pain', type: 'regulars_without_app', strength: 'weak', weight: 20, detail: `${reviewCount} reviews in a trade where customers come back every week, and the website links to no app.`, value: { reviewCount } });
  }
  return signals;
}

function appProblems(app: OwnApp): Array<Pick<HarvestedSignal, 'kind' | 'type' | 'strength' | 'weight' | 'detail' | 'value' | 'freshness'>> {
  const found: ReturnType<typeof appProblems> = [];
  const complaint = (kind: OwnApp['complaints'][number]['kind'], type: string, weight: number, what: string) => {
    const all = app.complaints.filter((item) => item.kind === kind);
    if (!all.length) return;
    const [newest] = all;
    found.push({
      kind: 'pain', type, strength: all.length > 1 ? 'strong' : 'medium', weight: weight + (all.length > 1 ? 5 : 0),
      detail: `${all.length === 1 ? 'A review' : `${all.length} reviews`} in the App Store ${all.length === 1 ? 'says' : 'say'} that the app ${what}: "${newest.quote}"`,
      value: { app: app.name, count: all.length, topQuote: newest.quote, publishedAt: newest.publishedAt },
      freshness: freshnessForAgeDays(ageDaysFromTimestamp(newest.publishedAt), { graceDays: 180, decayDays: 730 }),
    });
  };
  complaint('faulty', 'app_faults', 40, 'has faults');
  complaint('hard_to_use', 'app_hard_to_use', 35, 'is hard to use');
  if (app.rating !== null && app.rating < LOW_APP_RATING && app.ratingCount >= 20) {
    found.push({ kind: 'pain', type: 'app_low_rating', strength: 'medium', weight: 30, detail: `The app has ${app.rating.toFixed(1)} stars from ${app.ratingCount} ratings.`, value: { app: app.name, rating: app.rating, ratingCount: app.ratingCount } });
  }
  const age = ageDaysFromTimestamp(app.updatedAt);
  if (age !== null && age >= APP_IS_OLD_DAYS) {
    found.push({ kind: 'pain', type: 'app_not_updated', strength: 'medium', weight: 30, detail: `The last update of the app is from ${app.updatedAt!.slice(0, 10)}.`, value: { app: app.name, updatedAt: app.updatedAt } });
  }
  return found;
}
