import type { RawLeadData } from '../../src/types';
import { findTrade } from './trades';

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

const hostOf = (website: string | null | undefined): string => {
  try { return website ? new URL(/^https?:/i.test(website) ? website : `https://${website}`).hostname : ''; } catch { return ''; }
};

/** Why this is a public body, which cannot buy from us directly, or null. */
export function publicBodyReason(raw: Pick<RawLeadData, 'name' | 'category' | 'website'>): string | null {
  const host = hostOf(raw.website);
  if (PUBLIC_WEBSITE.test(host)) return `It is a public body (${host.replace(/^www\./, '')}).`;
  if (findTrade(raw.category)) return null;
  if (raw.category ? PUBLIC_BODY.test(raw.category) : PUBLIC_NAME.test((raw.name || '').trim())) return `It is a public body${raw.category ? ` (${raw.category})` : ''}.`;
  return null;
}
