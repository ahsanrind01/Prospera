import { ReviewTheme } from '../../../src/types';

/**
 * R2/W2/W8 — Hybrid fuzzy theme matcher.
 *
 * The fixed regex `themeRules` catch only exact phrasings and a handful of
 * languages, so paraphrases ("took three days to text me back", "messaged
 * twice and heard nothing") and typos are silently missed. This module adds a
 * deterministic fuzzy layer that runs AFTER `sanitizeUntrustedText` (so it is
 * injection-safe and never calls an LLM):
 *
 *   1. normalize + tokenize the review,
 *   2. score each theme by counting matched concept tokens, allowing
 *      near-matches (edit distance ≤ 1 for short tokens, ≤ 2 for longer) so
 *      typos/morphology still hit,
 *   3. require at least one strong "action/negation" token so praise does not
 *      trip a complaint theme.
 *
 * Matches produced here are DIRECTIONAL: callers must treat them as lower
 * confidence than an exact regex hit and never let them alone clear a hard
 * gate. This lifts recall without the precision/injection cost that motivated
 * the no-LLM rule.
 */

export interface FuzzyThemeMatch {
  theme: ReviewTheme['theme'];
  /** 0..1 — fraction of concept tokens matched, capped. */
  confidence: number;
  matchedTokens: string[];
}

/** Concept lexicons per theme. Each entry is a lowercase stem/keyword; matching
 * is fuzzy so morphological variants (answer/answered/answering) still hit. */
const THEME_CONCEPTS: Record<string, { concepts: string[]; needsNegation: boolean }> = {
  customer_reported_unreachable: {
    needsNegation: true,
    concepts: [
      'answer', 'answered', 'answering', 'reach', 'reached', 'reachable', 'respond', 'responded', 'response',
      'voicemail', 'callback', 'call', 'called', 'calling', 'phone', 'pick', 'picked', 'contact', 'contacted',
      'reply', 'replied', 'ignored', 'ghosted', 'waited', 'days', 'unresponsive', 'hold',
      // de
      'antwort', 'telefon', 'erreichen', 'rueckruf', 'ruckruf',
      // roman-urdu / hi
      'jawab', 'phone', 'call', 'response', 'nahi', 'nahin',
      // ar (transliterated tokens kept for coverage)
      'yarud',
    ],
  },
  booking_friction: {
    needsNegation: true,
    concepts: [
      'book', 'booking', 'booked', 'appointment', 'appointments', 'schedule', 'scheduled', 'scheduling',
      'reservation', 'reserve', 'slot', 'slots', 'availability', 'available',
      'termin', 'buchen', 'reservierung', 'appointment',
    ],
  },
  online_ordering: {
    needsNegation: false,
    concepts: [
      'order', 'ordering', 'online', 'delivery', 'deliver', 'takeout', 'takeaway', 'pickup', 'menu',
      'bestellen', 'lieferung', 'bestellung',
    ],
  },
  outdated_website: {
    needsNegation: true,
    concepts: [
      'website', 'site', 'online', 'information', 'hours', 'outdated', 'old', 'wrong', 'broken', 'link', 'links',
      'webseite', 'veraltet', 'purani',
    ],
  },
  pricing_clarity: {
    needsNegation: false,
    concepts: [
      'price', 'pricing', 'prices', 'cost', 'costs', 'quote', 'estimate', 'expensive', 'charge', 'charged',
      'preis', 'teuer', 'kosten', 'qeemat', 'mehnga',
    ],
  },
  customer_service: {
    needsNegation: true,
    concepts: [
      'service', 'communication', 'communicate', 'response', 'rude', 'ignored', 'unhelpful', 'staff', 'attitude',
      'kundenservice', 'unfreundlich', 'jawab',
    ],
  },
  availability: {
    needsNegation: true,
    concepts: [
      'available', 'availability', 'booked', 'openings', 'appointment', 'slot', 'slots', 'full', 'waitlist',
      'verfugbar', 'termine',
    ],
  },
};

/** Negation / complaint markers that must be present for negation-gated themes. */
const NEGATION_TOKENS = new Set([
  'no', 'not', 'never', 'nobody', 'none', 'cant', 'cannot', 'couldnt', 'wouldnt', 'wont', 'didnt', 'doesnt',
  'hard', 'difficult', 'impossible', 'failed', 'fail', 'unable', 'poor', 'bad', 'worst', 'slow', 'delay', 'delayed',
  'ignored', 'rude', 'outdated', 'broken', 'wrong', 'waited', 'waiting', 'still', 'twice', 'multiple',
  'nicht', 'kein', 'keine', 'nie', 'schlecht', 'langsam',
  'nahi', 'nahin', 'kabhi',
]);

/** Positive markers that suppress a complaint match (praise guard). */
const PRAISE_TOKENS = new Set([
  'great', 'excellent', 'amazing', 'wonderful', 'perfect', 'love', 'loved', 'best', 'quick', 'fast', 'helpful',
  'friendly', 'responsive', 'easy', 'immediately', 'promptly', 'prompt',
]);

function normalize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')       // strip diacritics
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2 && token.length <= 24);
}

/** Bounded Levenshtein: returns true when distance ≤ max (early-exit). */
function withinEditDistance(a: string, b: string, max: number): boolean {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > max) return false;
  let prev = new Array(lb + 1);
  let curr = new Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > max) return false;
    [prev, curr] = [curr, prev];
  }
  return prev[lb] <= max;
}

function tokenMatchesConcept(token: string, concept: string): boolean {
  if (token === concept) return true;
  if (token.startsWith(concept) || concept.startsWith(token)) return true; // morphology
  const max = concept.length <= 4 ? 1 : 2;
  return withinEditDistance(token, concept, max);
}

/**
 * Returns fuzzy theme matches for a single sanitized review text. Only themes
 * with sufficient concept coverage (and negation, where required) are returned.
 */
export function fuzzyMatchThemes(sanitizedText: string): FuzzyThemeMatch[] {
  const tokens = normalize(sanitizedText);
  if (tokens.length === 0) return [];
  const tokenSet = new Set(tokens);
  const hasNegation = tokens.some((token) => NEGATION_TOKENS.has(token));
  const praiseCount = tokens.filter((token) => PRAISE_TOKENS.has(token)).length;

  const matches: FuzzyThemeMatch[] = [];
  for (const [theme, { concepts, needsNegation }] of Object.entries(THEME_CONCEPTS)) {
    const matched: string[] = [];
    for (const concept of concepts) {
      const hit = tokens.find((token) => tokenMatchesConcept(token, concept));
      if (hit && !matched.includes(hit)) matched.push(hit);
    }
    if (matched.length === 0) continue;
    if (needsNegation && !hasNegation) continue;
    // Praise guard: if the review is clearly praising and has no negation, skip.
    if (praiseCount >= 2 && !hasNegation) continue;

    // Confidence: concept coverage, gently boosted by a negation marker.
    const coverage = Math.min(1, matched.length / 2);
    const confidence = Math.min(0.6, coverage * (needsNegation && hasNegation ? 0.6 : 0.45));
    if (confidence < 0.3) continue;
    matches.push({ theme: theme as ReviewTheme['theme'], confidence: Math.round(confidence * 100) / 100, matchedTokens: matched.slice(0, 6) });
    void tokenSet;
  }
  return matches;
}
