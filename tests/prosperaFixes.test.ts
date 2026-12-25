import assert from 'node:assert/strict';
import { isBotChallengeHtml } from '../agents/enrichment/crawler';
import { buildContactRoutes, contactGrade } from '../lib/leadEngine/contactRoutes';
import { isPlausibleBusinessEmail } from '../lib/leadEngine/emailSanity';

/** Faults that were fixed once and must not come back. The rules of the decision itself are in leadDecision.test.ts. */
export function testProsperaFixes() {
  // Pieces of a page that only look like an address.
  for (const artefact of ['frame-096ac6195c08bdde61da371de8632864@mhtml.blink', 'cid:image.png@example.com', 'abcdef0123456789abcdef0123456789@example.com']) {
    assert.equal(isPlausibleBusinessEmail(artefact), false, artefact);
  }
  for (const real of ['foo@gmail.com', 'hello@acme.co.uk']) assert.equal(isPlausibleBusinessEmail(real), true, real);

  // A page that checks for robots is not the website of the business.
  for (const page of [
    'Checking your browser before accessing acme.com. Cloudflare Ray ID: 8a1b2c3d4e5f6789',
    'Just a moment... Enable JavaScript and cookies to continue. Performance and security by Cloudflare',
    'Please complete the security check to access the site',
    'Our systems have detected unusual traffic from your network',
  ]) assert.equal(isBotChallengeHtml(page), true, page);
  assert.equal(isBotChallengeHtml('Welcome to Acme Realty, your trusted Denver home partner.'), false);
  assert.equal(isBotChallengeHtml(''), false);

  // The address of one agent at a brokerage is not the address of the person who decides.
  const brokerage: any = { name: 'Kentwood Real Estate', category: 'Real estate agency', website: 'https://kentwood.com' };
  const grade = (email: string) => contactGrade(buildContactRoutes(
    { ...brokerage, contactVerification: { email: 'provider_verified', emailConfirmed: { address: email, at: new Date().toISOString() } } }, { detectedEmail: email } as any));
  assert.equal(grade('denverheather@kentwood.com'), 'C3');
  assert.equal(grade('info@kentwood.com'), 'C3');

  // A phone number, whatever its kind, is no way to send the first email.
  assert.equal(contactGrade([{ type: 'phone', value: '+13038202489', confidence: 'verified', source: 'places', lastCheckedAt: '' }]), 'C5');
}
