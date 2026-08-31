import type { ContactRoute } from '../../src/types';

/**
 * Sales-rep / personal-name email filter.
 *
 * For real estate, insurance, mortgage and other agent-broker industries the
 * Apify payload frequently surfaces a personal email of an individual agent
 * ("denverheather@kentwood.com", "john.d@somebrokerage.com") that looks like
 * a business contact but is the agent's personal business-development inbox.
 * Sending cold outbound to that address:
 *   - reaches a non-decision-maker,
 *   - creates a spammer reputation risk for the operator's sending domain,
 *   - may violate TCAN/CAN-SPAM where the agent's express consent was not
 *     collected for B2B solicitation on behalf of a third party.
 *
 * Heuristic filter — applied as a soft signal, never the sole rejecter:
 *   - Local part contains TWO short tokens that look like first/last name parts
 *     (e.g. "denverheather", "john.d", "sara_kim").
 *   - Local part matches a known first-name token in our seed list.
 *   - Domain is a personal email provider (gmail, yahoo, ...).
 *   - Local part includes a US city or state abbreviation ("denver", "nyc",
 *     "la", "sf") — strong signal of regional sales prospecting.
 *
 * The filter is conservative: it TAGS such emails as `likely_sales_rep` but
 * never deletes them. Operators decide whether to use them.
 */

const COMMON_FIRST_NAMES = new Set([
  'james', 'john', 'robert', 'michael', 'william', 'david', 'richard',
  'joseph', 'thomas', 'charles', 'christopher', 'daniel', 'matthew',
  'anthony', 'mark', 'donald', 'steven', 'paul', 'andrew', 'joshua',
  'kenneth', 'kevin', 'brian', 'george', 'timothy', 'ronald', 'edward',
  'jeffrey', 'ryan', 'jacob', 'gary', 'nicholas', 'eric', 'jonathan',
  'stephen', 'larry', 'justin', 'scott', 'brandon', 'benjamin', 'samuel',
  'raymond', 'gregory', 'frank', 'alexander', 'patrick', 'jack', 'dennis',
  'jerry', 'tyler', 'aaron', 'jose', 'adam', 'henry', 'nathan', 'douglas',
  'zachary', 'peter', 'kyle', 'noah', 'ethan', 'jeremy', 'walter',
  'christian', 'keith', 'roger', 'terry', 'austin', 'sean', 'gerald',
  'carl', 'harold', 'dylan', 'arthur', 'lawrence', 'jordan', 'jesse',
  'bryan', 'billy', 'bruce', 'gabriel', 'joe', 'logan', 'albert',
  'willie', 'alan', 'eugene', 'russell', 'vincent', 'philip', 'bobby',
  'johnny', 'bradley', 'roy', 'jean', 'mary', 'patricia', 'jennifer',
  'linda', 'elizabeth', 'barbara', 'susan', 'jessica', 'sarah', 'karen',
  'lisa', 'nancy', 'betty', 'margaret', 'sandra', 'ashley', 'dorothy',
  'kimberly', 'emily', 'donna', 'michelle', 'carol', 'amanda', 'melissa',
  'deborah', 'stephanie', 'rebecca', 'sharon', 'laura', 'cynthia',
  'kathleen', 'amy', 'angela', 'shirley', 'anna', 'brenda', 'pamela',
  'emma', 'nicole', 'helen', 'samantha', 'katherine', 'christine',
  'debra', 'rachel', 'carolyn', 'janet', 'catherine', 'maria', 'heather',
  'diane', 'ruth', 'julie', 'olivia', 'joyce', 'virginia', 'victoria',
  'kelly', 'lauren', 'christina', 'joan', 'evelyn', 'judith', 'megan',
  'andrea', 'cheryl', 'hannah', 'jacqueline', 'martha', 'gloria', 'teresa',
  'ann', 'sara', 'madison', 'frances', 'kathryn', 'janice', 'jean',
  'abigail', 'alice', 'judy', 'sophia', 'denise', 'marilyn', 'natalie',
  'beverly', 'charlotte', 'amelia', 'monica', 'kayla', 'terri',
  'jillian', 'ella', 'savannah', 'kate',
]);

const US_REGION_TOKENS = new Set([
  'nyc', 'la', 'sf', 'dc', 'atl', 'mia', 'sea', 'phx', 'philly', 'boston',
  'denver', 'austin', 'dallas', 'chicago', 'miami', 'seattle', 'portland',
  'minneapolis', 'detroit', 'pittsburgh', 'houston', 'vegas', 'phoenix',
  'tampa', 'orlando', 'jacksonville', 'nashville', 'charlotte', 'raleigh',
  'indianapolis', 'columbus', 'cincinnati', 'cleveland', 'kansas', 'stl',
  'milwaukee', 'baltimore', 'buffalo', 'hartford', 'providence', 'boise',
  'saltlakecity', 'slc', 'reno', 'albuquerque', 'tucson', 'fresno',
  'sacramento', 'sandiego', 'sd', 'longisland', 'li', 'nynj', 'ct', 'nj',
  'ny', 'ca', 'tx', 'fl', 'il', 'pa', 'oh', 'ga', 'nc', 'mi', 'va',
  'wa', 'or', 'co', 'az', 'ma', 'md', 'tn', 'in', 'mo', 'mn', 'wi',
  'sc', 'al', 'la', 'ky', 'ok', 'ct', 'ut', 'nv', 'ia', 'ar', 'ms',
  'ks', 'nm', 'ne', 'wv', 'id', 'hi', 'me', 'nh', 'vt', 'ri', 'de',
  'mt', 'wy', 'nd', 'sd', 'ak',
]);

const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'icloud.com',
  'aol.com', 'mail.com', 'zoho.com', 'protonmail.com', 'pm.me', 'me.com',
  'mac.com', 'live.com', 'msn.com', 'yandex.com', 'yandex.ru', 'gmx.com',
  'gmx.de', 'fastmail.com', 'tutanota.com',
]);

const ROLE_PREFIXES = new Set([
  'info', 'contact', 'admin', 'office', 'hello', 'enquiries', 'inquiry',
  'support', 'help', 'team', 'sales', 'reception', 'frontdesk',
  'appointments', 'office', 'broker', 'mgmt', 'management', 'principal',
]);

export interface SalesRepEmailAssessment {
  email: string;
  isLikelySalesRep: boolean;
  isFreeEmailProvider: boolean;
  matchedSignals: string[];
  personalNameConfidence: number;  // 0-100
  recommendedDisposition: 'retain' | 'tag_only' | 'demote_to_research';
  rationale: string;
}

export function assessSalesRepEmail(email: string): SalesRepEmailAssessment {
  const lower = email.toLowerCase().trim();
  const at = lower.lastIndexOf('@');
  if (at < 1) {
    return {
      email,
      isLikelySalesRep: false,
      isFreeEmailProvider: false,
      matchedSignals: [],
      personalNameConfidence: 0,
      recommendedDisposition: 'retain',
      rationale: 'Invalid email format; no assessment performed.',
    };
  }
  const local = lower.slice(0, at);
  const domain = lower.slice(at + 1);

  const matchedSignals: string[] = [];
  let personalNameConfidence = 0;

  // Detect a "name-like" prefix or embedded name.
  const tokens = local.split(/[._\-+]/).filter(Boolean);
  const shortTokens = tokens.filter((tok) => tok.length >= 2 && tok.length <= 12);
  const hasFirstName = tokens.some((tok) => COMMON_FIRST_NAMES.has(tok));
  const hasRegionToken = tokens.some((tok) => US_REGION_TOKENS.has(tok));
  const looksLikeFLN = shortTokens.length >= 1 && tokens.some((t) => /^[a-z]+$/.test(t) && t.length <= 8);

  // Concatenated patterns: "denverheather", "atlantajames", "bostonmark"
  const concatNamePattern = new RegExp(
    `^(?:(${Array.from(US_REGION_TOKENS).join('|')}))?([a-z]{3,12})$`
  );
  const concatMatch = local.match(concatNamePattern);

  const isFreeEmail = FREE_EMAIL_DOMAINS.has(domain);
  if (isFreeEmail) {
    matchedSignals.push(`free_email_domain:${domain}`);
    personalNameConfidence += 20;
  }

  if (hasFirstName) {
    matchedSignals.push('first_name_token');
    personalNameConfidence += 35;
  }

  if (hasRegionToken) {
    matchedSignals.push('region_token');
    personalNameConfidence += 30;
  }

  if (looksLikeFLN) {
    matchedSignals.push('short_alpha_tokens');
    personalNameConfidence += 10;
  }

  if (concatMatch && (!concatMatch[1] || US_REGION_TOKENS.has(concatMatch[1] || ''))) {
    matchedSignals.push(`concat_pattern:${concatMatch[0]}`);
    personalNameConfidence += 20;
    // Region + first-name concatenated (e.g. denverheather, atlantajohn)
    const suffix = concatMatch[2] || '';
    if (COMMON_FIRST_NAMES.has(suffix)) {
      matchedSignals.push(`concat_region_firstname`);
      personalNameConfidence += 30;
    }
  }

  // Two-token name: "jane.doe", "john_smith", "mary-b", "k.evans"
  if (tokens.length >= 2) {
    const looksLikeFullName = tokens.slice(0, 2).every((t) => /^[a-z]{2,12}$/.test(t));
    if (looksLikeFullName) {
      matchedSignals.push(`first_last_pattern:${tokens[0]}_${tokens[1]}`);
      personalNameConfidence += 25;
    }
  }

  // Penalise: the email is on the business's own domain AND looks like a role.
  // In that case it's almost certainly a business contact, not a sales rep.
  const looksLikeRole = [...ROLE_PREFIXES].some((role) =>
    local === role || local.startsWith(`${role}.`) || local.startsWith(`${role}_`) || local.startsWith(`${role}-`)
  );
  if (looksLikeRole) {
    personalNameConfidence -= 40;
    matchedSignals.push('looks_like_role');
  }

  // Cap at 100.
  personalNameConfidence = Math.max(0, Math.min(100, personalNameConfidence));

  const isLikelySalesRep = personalNameConfidence >= 50 || (isFreeEmail && personalNameConfidence >= 30) || (hasRegionToken && hasFirstName);
  const recommendedDisposition: SalesRepEmailAssessment['recommendedDisposition'] =
    isLikelySalesRep && personalNameConfidence >= 70
      ? 'demote_to_research'
      : isLikelySalesRep
        ? 'tag_only'
        : 'retain';

  const rationale = isLikelySalesRep
    ? `Likely sales rep / agent personal inbox (${matchedSignals.join(', ')}). Treating as research, not as outbound.`
    : `Looks like a business contact (${matchedSignals.join(', ') || 'no priors'}). Safe to use.`;

  return {
    email,
    isLikelySalesRep,
    isFreeEmailProvider: isFreeEmail,
    matchedSignals,
    personalNameConfidence,
    recommendedDisposition,
    rationale,
  };
}

/**
 * Annotate a ContactRoute with the sales-rep assessment; downgrade the
 * `confidence` from `verified` to `unverified` only when the route was
 * flagged for demote; never delete.
 */
export function annotateContactRouteForSalesRep(route: ContactRoute): ContactRoute {
  if (route.type !== 'email') return route;
  const assessment = assessSalesRepEmail(route.value);
  if (assessment.recommendedDisposition === 'retain') return route;
  return {
    ...route,
    confidence: assessment.recommendedDisposition === 'demote_to_research' ? 'unverified' : route.confidence,
    source: `${route.source || 'unknown'} [sales-rep flag: ${assessment.personalNameConfidence}%]`,
    targetRole: route.targetRole || 'individual agent (research, not outbound)',
  };
}
