import assert from 'node:assert/strict';
import { extractJsonLdData } from '../agents/enrichment/lib/jsonLdParser';
import { isLinkHubUrl, expandLinkHub } from '../agents/socialEnrichment/lib/linkHubExpander';
import { extractWhatsAppNumber, extractWhatsAppLinksFromHtml } from '../server/services/outreach/whatsappNormalization';
import { synthesizeBestContactRoute } from '../agents/contactStrategy/lib/bestContactRoute';
import { extractContactsFromBio } from '../agents/socialEnrichment';
import { parseFeaturesAndSignals } from '../agents/enrichment';
import { synthesizePersonalizedOutreachHook } from '../server/services/reviews/reviewIntelligence';
import { ReviewIntelligence } from '../src/types';

function pass(msg: string) {
  console.log(`[PASS] ✅ ${msg}`);
}

async function runHighLeverageTestSuite() {
  console.log('\n========================================================================');
  console.log(' PROSPERA HIGH-LEVERAGE QUALITY UPGRADES TEST SUITE');
  console.log('========================================================================\n');

  let passed = 0;
  let failed = 0;

  function test(description: string, fn: () => void | Promise<void>) {
    try {
      const res = fn();
      if (res && typeof (res as any).then === 'function') {
        return (res as Promise<void>)
          .then(() => {
            pass(description);
            passed++;
          })
          .catch((err) => {
            console.error(`[FAIL] ❌ ${description}\n  Error: ${err.message}`);
            failed++;
          });
      }
      pass(description);
      passed++;
    } catch (err: any) {
      console.error(`[FAIL] ❌ ${description}\n  Error: ${err.message}`);
      failed++;
    }
  }

  // -------------------------------------------------------------------------
  // 1. JSON-LD STRUCTURED DATA EXTRACTION (Tier 1)
  // -------------------------------------------------------------------------
  console.log('--- 1. Testing JSON-LD Structured Data Extraction ---');

  const jsonLdHtml = `
  <!DOCTYPE html>
  <html>
  <head>
    <script type="application/ld+json">
    {
      "@context": "https://schema.org",
      "@type": "Dentist",
      "name": "Apex Dental Studio",
      "telephone": "(512) 555-0199",
      "email": "contact@apexdental.com",
      "priceRange": "$$",
      "address": {
        "@type": "PostalAddress",
        "streetAddress": "100 Main St Ste 200",
        "addressLocality": "Austin",
        "addressRegion": "TX",
        "postalCode": "78701",
        "addressCountry": "US"
      },
      "geo": {
        "@type": "GeoCoordinates",
        "latitude": 30.2672,
        "longitude": -97.7431
      },
      "openingHours": ["Mo-Fr 08:00-17:00", "Sa 09:00-13:00"],
      "sameAs": [
        "https://www.facebook.com/apexdentalstudio",
        "https://www.instagram.com/apexdentalstudio"
      ],
      "hasOfferCatalog": {
        "@type": "OfferCatalog",
        "itemListElement": [
          { "@type": "Offer", "name": "Invisalign Clear Aligners" },
          { "@type": "Offer", "name": "Dental Implants" },
          { "@type": "Offer", "name": "Teeth Whitening" }
        ]
      }
    }
    </script>
  </head>
  <body><h1>Apex Dental</h1></body>
  </html>
  `;

  test('JSON-LD parses LocalBusiness telephone, email, and priceRange', () => {
    const data = extractJsonLdData(jsonLdHtml, 'Austin, TX');
    assert.ok(data, 'Expected JSON-LD data to be extracted');
    assert.equal(data.telephone, '+15125550199');
    assert.equal(data.email, 'contact@apexdental.com');
    assert.equal(data.priceRange, '$$');
  });

  test('JSON-LD parses PostalAddress and GeoCoordinates', () => {
    const data = extractJsonLdData(jsonLdHtml, 'Austin, TX');
    assert.ok(data?.address, 'Expected address');
    assert.equal(data.address.addressLocality, 'Austin');
    assert.equal(data.address.postalCode, '78701');
    assert.equal(data.geo?.latitude, 30.2672);
    assert.equal(data.geo?.longitude, -97.7431);
  });

  test('JSON-LD parses sameAs social links and service offerings catalog', () => {
    const data = extractJsonLdData(jsonLdHtml, 'Austin, TX');
    assert.ok(data?.sameAs?.includes('https://www.instagram.com/apexdentalstudio'));
    assert.ok(data?.serviceOfferings?.includes('Invisalign Clear Aligners'));
    assert.ok(data?.serviceOfferings?.includes('Dental Implants'));
  });

  const graphJsonLdHtml = `
  <html>
  <head>
    <script type="application/ld+json">
    {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "WebSite",
          "name": "Site Name"
        },
        {
          "@type": "MedicalClinic",
          "name": "Denver Spine Care",
          "telephone": "+1-303-555-0144",
          "email": "info@denverspinecare.com"
        }
      ]
    }
    </script>
  </head>
  </html>
  `;

  test('JSON-LD parses @graph structure with nested MedicalClinic', () => {
    const data = extractJsonLdData(graphJsonLdHtml);
    assert.ok(data, 'Expected graph data');
    assert.equal(data.name, 'Denver Spine Care');
    assert.equal(data.telephone, '+13035550144');
    assert.equal(data.email, 'info@denverspinecare.com');
  });

  // -------------------------------------------------------------------------
  // 2. LINK-HUB EXPANSION (Tier 1)
  // -------------------------------------------------------------------------
  console.log('\n--- 2. Testing Link-Hub Expansion ---');

  test('isLinkHubUrl recognizes Linktree, Beacons, Taplink, Bio.link, Solo.to', () => {
    assert.equal(isLinkHubUrl('https://linktr.ee/austindentist'), true);
    assert.equal(isLinkHubUrl('https://beacons.ai/austindentist'), true);
    assert.equal(isLinkHubUrl('https://taplink.cc/austindentist'), true);
    assert.equal(isLinkHubUrl('https://bio.link/austindentist'), true);
    assert.equal(isLinkHubUrl('https://solo.to/austindentist'), true);
    assert.equal(isLinkHubUrl('https://austindentist.com'), false);
    assert.equal(isLinkHubUrl('https://instagram.com/austindentist'), false);
  });

  // -------------------------------------------------------------------------
  // 3. BEST CONTACT ROUTE SYNTHESIS (Tier 1)
  // -------------------------------------------------------------------------
  console.log('\n--- 3. Testing Best Contact Route Synthesis ---');

  test('Best Contact Route prioritizes direct WhatsApp number when available', () => {
    const route = synthesizeBestContactRoute({
      phone: '+15125550199',
      whatsappNumber: '+15125550199',
      email: 'drsmith@gmail.com',
      website: 'https://austindental.com',
    });
    assert.equal(route.channel, 'whatsapp');
    assert.equal(route.destination, '+15125550199');
    assert.equal(route.confidence, 'high');
    assert.ok(route.actionPrompt.includes('Message on WhatsApp'));
  });

  test('Best Contact Route prioritizes official domain email over generic freemail', () => {
    const route = synthesizeBestContactRoute({
      email: 'dr@austindental.com',
      website: 'https://austindental.com',
    });
    assert.equal(route.channel, 'email');
    assert.equal(route.destination, 'dr@austindental.com');
    assert.equal(route.confidence, 'high');
    assert.ok(route.reasoning.includes('Official domain email'));
  });

  test('Best Contact Route falls back to direct telephone when email/whatsapp absent', () => {
    const route = synthesizeBestContactRoute({
      phone: '+15125550199',
    });
    assert.equal(route.channel, 'phone');
    assert.equal(route.destination, '+15125550199');
    assert.equal(route.confidence, 'high');
    assert.ok(route.actionPrompt.includes('Call'));
  });

  test('Best Contact Route falls back to Instagram DM when no phone/email discovered', () => {
    const route = synthesizeBestContactRoute({
      socialProfile: {
        platform: 'instagram',
        handle: 'atxdental',
        profileUrl: 'https://instagram.com/atxdental',
        canonicalUrl: 'https://instagram.com/atxdental',
        identityStatus: 'matched',
        identityConfidence: 85,
        lookupState: 'scraped',
      },
    });
    assert.equal(route.channel, 'instagram_dm');
    assert.equal(route.destination, '@atxdental');
    assert.ok(route.actionPrompt.includes('direct message on Instagram'));
  });

  // -------------------------------------------------------------------------
  // 4. SOCIAL BIO CONTACT PARSING (Tier 2)
  // -------------------------------------------------------------------------
  console.log('\n--- 4. Testing Social Bio Contact Parsing ---');

  test('extractContactsFromBio extracts email, phone, and WhatsApp from bio text', () => {
    const bioText = '✨ Austin Family Dentistry | 📧 hello@atxdental.com | 📞 (512) 555-0199 | WA: +15125550199 | Book: https://calendly.com/atxdental';
    const contacts = extractContactsFromBio(bioText, 'https://instagram.com/atxdental', 'Austin, TX');

    const email = contacts.find((c) => c.kind === 'email');
    assert.ok(email, 'Expected email');
    assert.equal(email.value, 'hello@atxdental.com');

    const phone = contacts.find((c) => c.kind === 'phone');
    assert.ok(phone, 'Expected phone');
    assert.equal(phone.normalizedValue, '+15125550199');

    const wa = contacts.find((c) => c.kind === 'whatsapp');
    assert.ok(wa, 'Expected whatsapp');
    assert.equal(wa.normalizedValue, '+15125550199');

    const book = contacts.find((c) => c.kind === 'booking');
    assert.ok(book, 'Expected booking link');
    assert.equal(book.value, 'https://calendly.com/atxdental');
  });

  // -------------------------------------------------------------------------
  // 5. WHATSAPP NUMBER NORMALIZATION (Tier 2)
  // -------------------------------------------------------------------------
  console.log('\n--- 5. Testing WhatsApp Number Normalization ---');

  test('extractWhatsAppNumber normalizes wa.me links to international E.164', () => {
    assert.equal(extractWhatsAppNumber('https://wa.me/15125550199'), '+15125550199');
    assert.equal(extractWhatsAppNumber('https://wa.me/+442079460991?text=Hi'), '+442079460991');
    assert.equal(extractWhatsAppNumber('https://api.whatsapp.com/send?phone=923001234567'), '+923001234567');
  });

  test('extractWhatsAppLinksFromHtml finds all WhatsApp links with normalized numbers', () => {
    const html = `
      <a href="https://wa.me/15125550199">Chat on WhatsApp</a>
      <a href="https://api.whatsapp.com/send?phone=15125550199">Message Us</a>
    `;
    const links = extractWhatsAppLinksFromHtml(html);
    assert.equal(links.length, 2);
    assert.equal(links[0].number, '+15125550199');
  });

  // -------------------------------------------------------------------------
  // 6. BOOKING IFRAME DETECTION (Tier 2)
  // -------------------------------------------------------------------------
  console.log('\n--- 6. Testing Booking Iframe Detection ---');

  await (async () => {
    const iframeHtml = `
      <!DOCTYPE html>
      <html>
      <head><title>Schedule Appointment</title></head>
      <body>
        <h1>Book Online</h1>
        <iframe src="https://calendly.com/dallas-dental/appointment" width="100%" height="600"></iframe>
      </body>
      </html>
    `;
    const signals = await parseFeaturesAndSignals(iframeHtml, 'https://dallasdental.com', true, false, false);
    test('Booking iframe detects Calendly and sets booking capability to present', () => {
      assert.equal(signals.bookingProvider, 'calendly');
      assert.equal(signals.hasBookingOrPayment, true);
      assert.equal(signals.bookingDetectionStatus, 'present');
    });
  })();

  await (async () => {
    const freshaHtml = `
      <html><body><iframe src="https://www.fresha.com/embed/salon-123"></iframe></body></html>
    `;
    const signals = await parseFeaturesAndSignals(freshaHtml, 'https://austinsalon.com', true, false, false);
    test('Booking iframe detects Fresha embed', () => {
      assert.equal(signals.bookingProvider, 'fresha');
      assert.equal(signals.hasBookingOrPayment, true);
    });
  })();

  // -------------------------------------------------------------------------
  // 7. REVIEW INTELLIGENCE PERSONALIZED OUTREACH HOOK (Tier 2)
  // -------------------------------------------------------------------------
  console.log('\n--- 7. Testing Review Intelligence Outreach Hook Synthesis ---');

  test('synthesizePersonalizedOutreachHook generates grounded 1-line hook from booking_friction', () => {
    const reviewIntel: ReviewIntelligence = {
      rating: 3.8,
      reviewCount: 45,
      analyzedReviewCount: 20,
      themes: [
        {
          theme: 'booking_friction',
          count: 4,
          confidence: 0.85,
          examples: ["Couldn't get an appointment on the phone", 'Impossible to schedule'],
          evidenceUrls: [],
          linkedOpportunityTypes: ['online_booking'],
        },
      ],
      injectionWarnings: 0,
      observedAt: new Date().toISOString(),
      source: 'google_reviews',
      languageCoverage: 'english',
      coverageConfidence: 0.9,
      negativeReviewCount: 5,
      ownerResponseCoverage: 0.2,
      unansweredNegativeReviewCount: 4,
      ownerResponseEvidence: [],
      categoryMismatchCount: 0,
      entityMatchConfidence: 100,
    };

    const hook = synthesizePersonalizedOutreachHook(reviewIntel, 'Denver Smiles');
    assert.ok(hook, 'Expected hook to be generated');
    assert.ok(hook.includes('difficulty scheduling appointments by phone'));
    assert.ok(hook.includes('direct online booking option'));
  });

  test('synthesizePersonalizedOutreachHook returns undefined when no high-confidence themes exist', () => {
    const emptyIntel: ReviewIntelligence = {
      rating: 4.9,
      reviewCount: 10,
      analyzedReviewCount: 5,
      themes: [],
      injectionWarnings: 0,
      observedAt: new Date().toISOString(),
      source: 'google_reviews',
      languageCoverage: 'english',
      coverageConfidence: 0.9,
      negativeReviewCount: 0,
      ownerResponseCoverage: null,
      unansweredNegativeReviewCount: 0,
      ownerResponseEvidence: [],
      categoryMismatchCount: 0,
      entityMatchConfidence: 100,
    };

    const hook = synthesizePersonalizedOutreachHook(emptyIntel, 'Denver Smiles');
    assert.equal(hook, undefined);
  });

  // -------------------------------------------------------------------------
  // 8. SERVICE OFFERINGS EXTRACTION (Tier 3)
  // -------------------------------------------------------------------------
  console.log('\n--- 8. Testing Service Offerings Extraction ---');

  await (async () => {
    const serviceHtml = `
      <!DOCTYPE html>
      <html>
      <head><title>Austin Dental Studio</title></head>
      <body>
        <h1>Comprehensive Dental Care</h1>
        <h2>Invisalign Clear Aligners</h2>
        <p>Straighten your smile discreetly.</p>
        <h2>Dental Implants & Crowns</h2>
        <p>Permanent tooth replacement.</p>
        <h2>Professional Teeth Whitening</h2>
        <p>Brighten your teeth in 1 hour.</p>
        <h2>Root Canal Therapy</h2>
        <p>Painless emergency care.</p>
        <h3>Home</h3> <!-- Generic term should be filtered -->
        <h3>Privacy Policy</h3> <!-- Generic term should be filtered -->
      </body>
      </html>
    `;
    const signals = await parseFeaturesAndSignals(serviceHtml, 'https://austindentalstudio.com', true, false, false);
    test('Extracts non-generic service names from H2/H3 headings', () => {
      assert.ok(signals.serviceOfferings, 'Expected serviceOfferings');
      assert.ok(signals.serviceOfferings.includes('Invisalign Clear Aligners'));
      assert.ok(signals.serviceOfferings.includes('Dental Implants & Crowns'));
      assert.ok(signals.serviceOfferings.includes('Professional Teeth Whitening'));
      assert.ok(signals.serviceOfferings.includes('Root Canal Therapy'));
      assert.equal(signals.serviceOfferings.includes('Home'), false);
      assert.equal(signals.serviceOfferings.includes('Privacy Policy'), false);
    });
  })();

  console.log('\n========================================================================');
  console.log(` HIGH-LEVERAGE UPGRADES TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('========================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runHighLeverageTestSuite().catch((err) => {
  console.error('Test suite runner failed:', err);
  process.exit(1);
});
