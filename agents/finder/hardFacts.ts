import { marketOf } from '../../lib/leadEngine/permission';
import type { SearchPlace } from '../../lib/leadEngine/place';
import { findTrade } from '../../lib/leadEngine/trades';
import type { RawLeadData } from '../../src/types';
import { websiteHost } from '../enrichment/lib/websiteUrl';

/** Whole Google categories. A word inside a name proves nothing: "Courtney's Salon" is no court. */
const PUBLIC_BODY = new RegExp(`^(?:${[
  "(?:civil |state |county |city )*(?:police|sheriff'?s?)(?: department| station| office| force)?", '(?:.* )?courthouse', '(?:city|town|village|county) hall', '(?:.* )?government(?: office| hospital)?', '(?:.* )?council',
  '(?:public )?library', 'post office', 'fire (?:station|department)', '(?:.* )?prison', 'jail', '(?:.* )?embassy', '(?:.* )?consulate(?: general)?', 'school district office',
  '(?:public|state|elementary|primary|middle|junior high|secondary|high|grammar) school', '(?:public |state )?university', 'community college', 'military .*', 'army .*', 'naval base', '(?:.* )?utility company', '(?:public )?housing authority',
  '(?:.* )?department of .*', 'social security office', 'public (?:works|health) department', '(?:city )?tax (?:department|collector.*)', "(?:.* )?clerk'?s office", 'job cent(?:er|re)',
].join('|')})$`, 'i');
/** These addresses are given to public bodies and universities only. */
const PUBLIC_WEBSITE = /\.(?:gov|mil|edu|(?:gov|mod|police|nhs|ac|sch)\.uk)$/i;
/** Only for a listing without a category: "City of Angels Escape Rooms" is a business. */
const PUBLIC_NAME = /^(?:city|county|town|village|borough) of\b/i;
const DIRECTORY_NAME = /^(?:yellow pages|yell|yelp|angi|angie'?s list|home ?advisor|checkatrade|trust ?a ?trader|rated people|mybuilder|bark\.com|thumbtack|houzz|better business bureau|nextdoor|porch)(?:\.com|\.co\.uk| inc\.?| ltd\.?| directory)*$/i;

/**
 * Why a found business is no possible client, or null. Only facts count here,
 * because whoever is left out is never looked at again. Everything that is only
 * less likely (a chain, a crowded trade, few reviews) changes the order instead.
 */
export function leftOutReason(raw: RawLeadData, place: SearchPlace): string | null {
  if (raw.businessStatus === 'CLOSED_PERMANENTLY') return 'Google marks it as closed for good.';
  const market = marketOf(raw);
  if (market && market !== place.country) return 'It is not in the country that was searched.';
  const host = websiteHost(raw.website);
  if (host && PUBLIC_WEBSITE.test(host)) return `It is a public body (${host}).`;
  if (findTrade(raw.category)) return null;
  if (DIRECTORY_NAME.test(raw.name.trim())) return 'It is a directory, not a business that serves customers.';
  if (raw.category ? PUBLIC_BODY.test(raw.category) : PUBLIC_NAME.test(raw.name.trim())) return `It is a public body${raw.category ? ` (${raw.category})` : ''}.`;
  return null;
}
