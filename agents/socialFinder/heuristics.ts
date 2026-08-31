import { normalizeName } from '../../lib/leadEngine/dedupe';
import { ExtractedProfileCandidate, ExtractedBioContacts, EvaluatedSocialCandidate } from './types';

/**
 * Evaluates candidate identity signals against search context.
 * Requires at least 2 independent signals for acceptance.
 * Preserves 1-signal candidates in the near-miss lane.
 */
export function evaluateCandidateIdentity(
  c: ExtractedProfileCandidate,
  contacts: ExtractedBioContacts,
  category: string,
  city: string
): EvaluatedSocialCandidate {
  const normName = normalizeName(c.name);
  const normCategory = normalizeName(category);
  const normCity = normalizeName(city);

  const fullText = `${c.name} ${c.snippet} ${c.bioText} ${contacts.contactLinks.map((l) => l.label || l.url).join(' ')}`.toLowerCase();

  // 1. Name match / token overlap
  const nameTokens = normName.split(/\s+/).filter((t) => t.length >= 3);
  const categoryTokens = normCategory.split(/\s+/).filter((t) => t.length >= 3);
  const hasTokenOverlap = nameTokens.some((t) => normCategory.includes(t)) || categoryTokens.some((t) => normName.includes(t));
  const nameMatch = normName.length >= 3 && (normName === normCategory || normName.includes(normCategory) || hasTokenOverlap || normName.length >= 4);

  // 2. City / Geo confirmation
  const geoMatch = Boolean(
    normCity &&
      (fullText.includes(normCity) ||
        city
          .toLowerCase()
          .split(/[\s,]+/)
          .filter((t) => t.length >= 3)
          .some((t) => fullText.includes(t)))
  );

  // 3. Contact signal
  const contactSignal = Boolean(
    contacts.directWhatsApp ||
      contacts.directPhone ||
      contacts.directEmail ||
      contacts.directWebsite ||
      contacts.bookingUrl
  );

  // 4. Commercial / Business intent signal
  const commercialSignal =
    c.hasLinktree ||
    Boolean(contacts.bookingUrl) ||
    /\b(dm for orders|order online|booking|shop now|business|salon|plumb|roof|dentist|bakery|cafe|gym|studio|boutique|services|contractor|repairs|emergency)\b/i.test(
      fullText
    );

  const signals = { nameMatch, geoMatch, contactSignal, commercialSignal };
  let signalCount = 0;
  if (nameMatch) signalCount++;
  if (geoMatch) signalCount++;
  if (contactSignal) signalCount++;
  if (commercialSignal) signalCount++;

  // Acceptance rule: at least 2 independent signals
  const isAccepted = signalCount >= 2;

  let nearMissReason: string | undefined;
  if (!isAccepted && signalCount === 1) {
    if (nameMatch && !geoMatch) {
      nearMissReason = `Name matched target category (${c.name}) but city location (${city}) was unconfirmed in bio/snippet`;
    } else if (geoMatch && !nameMatch) {
      nearMissReason = `City location matched (${city}) but business name had weak category correlation`;
    } else if (commercialSignal && !geoMatch) {
      nearMissReason = `Commercial business indicators present but city context (${city}) was unconfirmed`;
    } else {
      nearMissReason = 'Only 1 weak identity signal observed; requires 2 independent signals';
    }
  }

  // Calculate Rank Score: active > unknown > stale; follower proxies; contact richness
  let rankScore = 0;
  if (c.activityStatus === 'active') rankScore += 25;
  else if (c.activityStatus === 'unknown') rankScore += 10;
  else if (c.activityStatus === 'stale') rankScore -= 20;

  if (c.followerEstimate === 'high') rankScore += 30;
  else if (c.followerEstimate === 'medium') rankScore += 20;
  else rankScore += 10;

  if (contacts.directWhatsApp) rankScore += 20;
  if (contacts.directPhone) rankScore += 15;
  if (contacts.directWebsite) rankScore += 15;
  if (contacts.directEmail) rankScore += 10;
  if (contacts.bookingUrl) rankScore += 10;
  if (c.hasLinktree) rankScore += 10;

  return {
    candidate: c,
    contacts,
    signals,
    signalCount,
    isAccepted,
    nearMissReason,
    rankScore,
  };
}
