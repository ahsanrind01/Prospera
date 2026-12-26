import assert from 'node:assert/strict';
import { extractEmailsFromHtml, parseFeaturesAndSignals } from '../agents/enrichment/featureParser';
import { detectSiteTools, findBookingLinks, promisesEmergencyService, readAdTags, readTagManagerContainer, findOwnerName } from '../agents/enrichment/lib/siteFacts';
import { isPlausibleBusinessEmail, emailBelongsToBusiness, rankBusinessEmails } from '../lib/leadEngine/emailSanity';

const page = (body: string, head = '<meta name="viewport" content="width=device-width, initial-scale=1">') =>
  `<html><head><title>Smith Tree Service</title>${head}</head><body><h1>Smith Tree Service</h1><p>We are the best and the service is great. Contact us about services.</p>${body}</body></html>`;
const parse = (body: string, head?: string) => parseFeaturesAndSignals(page(body, head), 'https://smithtree.example/', true, false, false);

/** Facts read from a website decide who is a lead, so each one must mean what it says. */
export async function testSiteFacts() {
  // "Facebook" contains "book". It is not a booking system.
  const social = await parse('<a href="https://www.facebook.com/smithtree">Facebook</a> <a href="/bookkeeping">Bookkeeping</a>');
  assert.equal(social.features.hasBookingOrSchedule, false);
  assert.equal(social.bookingDetectionStatus, 'not_detected');
  assert.deepEqual(social.contactDiscovery!.bookingLinks, []);

  // Real booking links are found, made absolute, and named when the tool is known.
  const booking = await parse('<a class="btn" href="/book-now"><span>Book</span> <b>Online</b></a>');
  assert.equal(booking.features.hasBookingOrSchedule, true);
  assert.deepEqual(booking.contactDiscovery!.bookingLinks, ['https://smithtree.example/book-now']);
  assert.equal(booking.bookingProvider, null);
  assert.deepEqual(findBookingLinks('<a href="https://book.housecallpro.com/book/Smith">Request service</a>', 'https://x.example/'), ['https://book.housecallpro.com/book/Smith']);
  assert.equal((await parse('<iframe src="https://www.fresha.com/book-now/x"></iframe>')).bookingProvider, 'Fresha');

  // Tools the business already pays for, and tools that already cover missed calls.
  const tools = detectSiteTools('<script src="https://connect.podium.com/widget.js"></script><script src="//cdn.callrail.com/companies/1/swap.js"></script><a href="https://clienthub.getjobber.com/x">Quote</a><script src="https://embed.tawk.to/1/2"></script>');
  assert.deepEqual(tools.map((tool) => [tool.name, tool.kind]), [['Podium', 'text_back'], ['CallRail', 'call_tracking'], ['Jobber', 'field_service'], ['tawk.to', 'chat']]);
  assert.deepEqual(detectSiteTools('<p>We asked Podium about podium.com style reviews</p>'), []);

  // Advertising tags: only real ones count, including those loaded by Tag Manager.
  assert.equal((await parse('<div class="bg-white g-recaptcha">x</div>')).detectedAdSpend, false);
  assert.equal((await parse('<script>gtag("config","G-ABC123");</script>')).detectedAdSpend, false);
  assert.equal((await parse('<script>gtag("config", "AW-123456789");</script>')).detectedAdSpend, true);
  assert.deepEqual(readAdTags('<script>(function(w,d,s,l,i){})(window,document,"script","dataLayer","GTM-ABC1234");</script>').tagManagerIds, ['GTM-ABC1234']);
  assert.deepEqual(readTagManagerContainer('{"function":"__awct","vtp_conversionId":"987654321"},{"function":"__html","vtp_html":"\\u003Cscript\\u003Efbq(\'init\',\'1\')\\u003C\\/script\\u003E"}'), { googleAds: true, metaPixel: true, tiktokPixel: false });
  assert.deepEqual(readTagManagerContainer('{"function":"__googtag","vtp_tagId":"G-XYZ"}'), { googleAds: false, metaPixel: false, tiktokPixel: false });

  // Everyday phrases are not hiring, a phone layout is not broken by "nowrap", and "information" is not a form.
  assert.equal((await parse('<p>No job too small! Roofing jobs done right. We work with us in mind.</p>')).hiringSignal, false);
  assert.equal((await parse('<h2>We are hiring a dispatcher</h2>')).hiringSignal, true);
  assert.equal((await parse('<div style="white-space:nowrap;min-width:1200px">x</div>')).features.isMobileResponsive, true);
  assert.equal((await parse('<table width="980"><tr><td>x</td></tr></table>', '')).features.isMobileResponsive, false);
  assert.deepEqual((await parse('<a href="/information">Info</a><a href="/platform">P</a><a href="/contact-us">Contact</a>')).contactDiscovery!.contactForms, ['https://smithtree.example/contact-us']);
  assert.equal((await parse('<footer>&copy; 2026 Smith Tree, serving Austin since 2009</footer>')).staleYearDetected, null);
  assert.equal((await parse('<footer>© 2015 Smith Tree</footer>')).staleYearDetected, 2015);

  // "We answer within 24 hours" promises an answer tomorrow, not somebody who picks up at night.
  for (const text of ['24/7 emergency plumbing', 'Open 24 hours a day', 'Our 24-hour service', 'We are here 24 hours', 'Call us around the clock', 'Emergency repairs']) assert.equal(promisesEmergencyService(text), true, text);
  for (const text of [
    'We will get back to you within 24 hours.', 'Expect a reply in 24 hours', 'in less than 24 hours', 'in under 24 hrs', 'within the next 24 hours', 'Please allow up to 24 hours',
    'Do not drive on the glass for 24 hours', "Please give 24 hours' notice", '24-hour cancellation policy', 'Book online 24/7', '24/7 online booking',
  ]) assert.equal(promisesEmergencyService(text), false, text);

  // Emails: never invented, never dropped for an unusual ending.
  assert.deepEqual(extractEmailsFromHtml('<p>Find us at smithdental.com today</p>'), []);
  assert.deepEqual(extractEmailsFromHtml('<p>Write to jane [at] smithtree [dot] com or bob (at) smithtree.com</p>'), ['jane@smithtree.com', 'bob@smithtree.com']);
  for (const email of ['info@bright.dental', 'hello@river.london', 'dana@fast.plumbing', 'owner@smithdomain.com', 'firstname@smith.com']) assert.equal(isPlausibleBusinessEmail(email), true, email);
  for (const email of ['noreply@smith.com', 'logo@2x.png', 'jquery@3.6.0.min.js', 'user@example.com', '0123456789abcdef0123@sentry.io', 'x@y']) assert.equal(isPlausibleBusinessEmail(email), false, email);
  assert.deepEqual(rankBusinessEmails(['careers@smithtree.com', 'smithtree@gmail.com', 'webmaster@agency.com', 'info@smithtree.com'], { website: 'https://smithtree.com', name: 'Smith Tree Service' }), ['info@smithtree.com', 'smithtree@gmail.com', 'careers@smithtree.com']);

  // Whose address is it? Small firms publish an internet-provider address or a sister domain.
  const business = { website: 'https://www.smithtree.com', name: 'Smith Tree Service' };
  for (const email of ['info@smithtree.com', 'smithtree@btinternet.com', 'bob@comcast.net', 'office@smithtreecare.co.uk', 'a@mail.smithtree.com']) assert.equal(emailBelongsToBusiness(email, business), true, email);
  assert.equal(emailBelongsToBusiness('support@webagency.io', business), false);

  // The owner's name, only when the page says who it is.
  assert.equal(findOwnerName('Meet Mike Alvarez, owner of Smith Tree Service. Call today.'), 'Mike Alvarez');
  assert.equal(findOwnerName('Owner: Sarah Jenkins'), 'Sarah Jenkins');
  assert.equal(findOwnerName('Dave Thompson - Founder & Operator'), 'Dave Thompson');
  assert.equal(findOwnerName('Meet The Owner. Every Home Owner deserves better. Ask Property Owner Services.'), null);
}
