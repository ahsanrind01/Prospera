import { marketOf } from '../../lib/leadEngine/permission';
import type { SearchPlace } from '../../lib/leadEngine/place';
import { publicBodyReason } from '../../lib/leadEngine/publicBody';
import { findTrade } from '../../lib/leadEngine/trades';
import type { RawLeadData } from '../../src/types';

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
  const publicBody = publicBodyReason(raw);
  if (publicBody) return publicBody;
  if (findTrade(raw.category)) return null;
  if (DIRECTORY_NAME.test(raw.name.trim())) return 'It is a directory, not a business that serves customers.';
  return null;
}
