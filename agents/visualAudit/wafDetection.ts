/**
 * WAF / Bot Challenge Detection
 *
 * Distinguishes between a real website page render and a vendor-managed
 * challenge page (Cloudflare, PerimeterX/HUMAN, Akamai Bot Manager, Imperva,
 * DataDome, Sucuri, etc.). Such pages contain the vendor's captcha or
 * verification interstitial and CANNOT be treated as the business's actual
 * website content. Returning 'completed' for an audit that captured only a
 * challenge page is a silent data-quality bug.
 *
 * Detection is a simple string/keyword scan against the rendered HTML body.
 * The set of signatures is a curated allowlist of known challenge markers
 * sourced from public vendor documentation and security research. False
 * positives are acceptable here because the consequence is "fail the audit",
 * not "wrong score" — a fail is recoverable on the next capture attempt.
 */

const WAF_SIGNATURES: Array<{ vendor: string; patterns: RegExp[] }> = [
  {
    vendor: 'cloudflare',
    patterns: [
      /checking your browser before accessing/i,
      /cloudflare to restrict access/i,
      /cf-chl-(bypass|opt)/i,
      /__cf_bm/i,
      /attention required\s*!\s*cloudflare/i,
      /enable javascript and cookies to continue/i,
      /ray id[:\s]*[a-f0-9]{16}/i,
      /cf-error-code/i,
      /why have i been blocked/i,
    ],
  },
  {
    vendor: 'perimeterx_human',
    patterns: [
      /perimeterx/i,
      /\/[a-z0-9]{8,}\/px(?:_|\.)/i,
      /px-cdn/i,
      /px-app/i,
      /human security/i,
    ],
  },
  {
    vendor: 'akamai_bot_manager',
    patterns: [
      /akamai(\s|-|_)?(ghosting|bmp|bot\s*manager)/i,
      /_\s*akamai_\s*/i,
      /ak_bms/i,
      /edgekey\.net/i,
    ],
  },
  {
    vendor: 'imperva_incapsula',
    patterns: [
      /incapsula/i,
      /imperva/i,
      /\/_Incapsula_Resource\//i,
      /reese84/i,
    ],
  },
  {
    vendor: 'datadome',
    patterns: [
      /datadome/i,
      /dd-rum/i,
      /\/datadome\//i,
    ],
  },
  {
    vendor: 'sucuri',
    patterns: [
      /sucuri.*website firewall/i,
      /access denied.*sucuri/i,
      /cloudproxy.*sucuri/i,
    ],
  },
  {
    vendor: 'shape_security',
    patterns: [
      /\bshape\b.*security/i,
      /fingerprintjs/i,
    ],
  },
  {
    vendor: 'generic_challenge',
    patterns: [
      /verify\s*you\s*are\s*(a\s*)?human/i,
      /just a moment(.)+(loading|verifying)/i,
      /please\s*complete\s*the\s*security\s*check/i,
      /ddos\s*protection\s*by/i,
      /browser\s*challenge/i,
    ],
  },
];

export interface WafChallengeDetection {
  blocked: boolean;
  vendor: string | null;
  matchedSignatures: string[];
  reason: string;
}

/**
 * Inspects text (HTML body or visible text) for known WAF challenge markers.
 * Returns `blocked: true` if the page is almost certainly a vendor challenge
 * rather than the business's actual content.
 */
export function detectWafChallenge(input: string | null | undefined): WafChallengeDetection {
  if (!input || typeof input !== 'string') {
    return { blocked: false, vendor: null, matchedSignatures: [], reason: 'no content to inspect' };
  }

  const lower = input.length > 200000 ? input.slice(0, 200000) : input;
  const matchedSignatures: string[] = [];
  let vendor: string | null = null;

  for (const entry of WAF_SIGNATURES) {
    const hit = entry.patterns.find((p) => p.test(lower));
    if (hit) {
      matchedSignatures.push(`${entry.vendor}:${hit.source.replace(/^\/|\/[a-z]*$/g, '')}`);
      if (!vendor) vendor = entry.vendor;
    }
  }

  if (!vendor) {
    return { blocked: false, vendor: null, matchedSignatures: [], reason: 'no WAF challenge markers observed' };
  }

  return {
    blocked: true,
    vendor,
    matchedSignatures,
    reason: `Detected ${vendor} bot/challenge challenge page; the captured screenshot cannot represent the business website.`,
  };
}
