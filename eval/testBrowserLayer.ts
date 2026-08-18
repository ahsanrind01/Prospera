import { isBotChallengeHtml, isPathAllowedByRobots, shouldRenderWithHeadlessBrowser } from '../agents/enrichment';

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(`FAILED: ${message}`);
  console.log(`PASS: ${message}`);
}

const cloudflare200 = '<html><head><title>Just a moment...</title></head><body><h1>Checking your browser before accessing the site</h1><p>Cloudflare challenge-platform verification is required.</p></body></html>';
const captcha200 = '<html><body><h1>Verify you are human</h1><div class="g-recaptcha">Please complete the CAPTCHA challenge.</div></body></html>';
const staticCloudflareMention = '<html><body>' + '<p>Our business uses Cloudflare for DNS and security.</p>'.repeat(8) + '</body></html>';

assert(isBotChallengeHtml(cloudflare200), 'detects a Cloudflare challenge returned with HTTP 200');
assert(isBotChallengeHtml(captcha200), 'detects a CAPTCHA challenge returned with HTTP 200');
assert(shouldRenderWithHeadlessBrowser(cloudflare200, 200), 'routes HTTP 200 Cloudflare challenge to rendering');
assert(shouldRenderWithHeadlessBrowser(captcha200, 200), 'routes HTTP 200 CAPTCHA challenge to rendering');
assert(!shouldRenderWithHeadlessBrowser(staticCloudflareMention, 200), 'does not classify ordinary Cloudflare product copy as a challenge');

const robots = `User-agent: *\nDisallow: /private\nAllow: /private/public\n\nUser-agent: ProsperaBot\nDisallow: /internal`;
assert(!isPathAllowedByRobots(robots, '/private/data', 'OtherBot'), 'robots.txt wildcard disallow rule is enforced');
assert(isPathAllowedByRobots(robots, '/private/public/page'), 'longer robots allow rule overrides a shorter disallow');
assert(!isPathAllowedByRobots(robots, '/internal/report'), 'specific ProsperaBot rule is enforced');
assert(isPathAllowedByRobots(robots, '/public/page'), 'unmatched robots paths remain allowed');

console.log('Browser-layer regression tests passed.');
