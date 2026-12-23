import { FormEndpoint, InquiryPathAudit, InquiryPathCheck, InquiryPathStatus } from '../../../src/types';
import { fetchPublicPage } from '../crawler';
import { ScrapedSignals } from '../types';

const REQUEST_TIMEOUT_MS = Math.max(1500, Number(process.env.INQUIRY_PATH_CHECK_TIMEOUT_MS || 5000));
const isNotFound = (status: number | null) => status === 404 || status === 410;

export interface InquiryPathKnownContext {
  phone?: string | null;
  phoneValid?: boolean | null;
  whatsappVerified?: boolean;
}

/**
 * "Broken" needs proof: the link must answer "not found" twice. A slow, busy or
 * guarded server only means that we do not know.
 */
async function checkLink(url: string): Promise<{ status: InquiryPathStatus; httpStatus: number | null; note: string }> {
  const read = () => fetchPublicPage(url, REQUEST_TIMEOUT_MS).then((page) => page.status, () => null);
  const first = await read();
  if (isNotFound(first)) {
    const second = await read();
    return isNotFound(second)
      ? { status: 'broken', httpStatus: second, note: `The site links to ${url}, but that page does not exist (error ${second}).` }
      : { status: 'uncertain', httpStatus: second, note: `${url} answered differently on two checks.` };
  }
  if (first !== null && first < 400) return { status: 'working', httpStatus: first, note: `${url} opens.` };
  return { status: 'uncertain', httpStatus: first, note: `${url} could not be checked (${first === null ? 'no answer' : `status ${first}`}).` };
}

function overall(items: InquiryPathCheck[]): InquiryPathStatus {
  return (['working', 'broken', 'uncertain'] as const).find((status) => items.some((item) => item.status === status)) || 'missing';
}

/**
 * Lists the ways a customer can reach the business through its website.
 * Nothing is submitted and no booking is made.
 */
export async function auditInquiryPaths(
  websiteUrl: string,
  scraped: Pick<ScrapedSignals, 'websiteExistenceStatus' | 'features'> & Partial<ScrapedSignals> | any,
  known: InquiryPathKnownContext = {}
): Promise<InquiryPathAudit> {
  const checkedAt = new Date().toISOString();
  const wasRead = scraped.fetchSucceeded !== false && !['inaccessible', 'js_rendered_uncertain'].includes(scraped.websiteExistenceStatus);
  const contacts = scraped.contactDiscovery || {};
  const absent: InquiryPathStatus = websiteUrl && !wasRead ? 'uncertain' : 'missing';
  const checks: InquiryPathCheck[] = [];
  const add = (kind: InquiryPathCheck['kind'], status: InquiryPathStatus, note: string, url: string | null = null, httpStatus: number | null = null) =>
    checks.push({ kind, status, evidence: [note], checkedAt, url, httpStatus });

  // Online booking
  const bookingLinks: string[] = (contacts.bookingLinks || []).slice(0, 3);
  for (const url of bookingLinks) {
    const link = await checkLink(url);
    add('booking', link.status, link.note, url, link.httpStatus);
  }
  if (!bookingLinks.length) {
    if (scraped.features?.hasBookingOrSchedule || scraped.bookingProvider) add('booking', 'working', 'A booking button is on the site.');
    else add('booking', scraped.bookingDetectionStatus === 'uncertain' ? 'uncertain' : absent, 'No online booking was found.');
  }

  // Contact or quote form
  const forms: FormEndpoint[] = (contacts.formEndpoints || []).filter((form: FormEndpoint) => form.looksLikeInquiryForm);
  const contactPages: string[] = (contacts.contactForms || []).slice(0, 2);
  if (scraped.features?.hasContactForm || forms.length) {
    add('inquiry_form', 'working', `A contact form is on ${forms[0]?.sourceUrl || websiteUrl || 'the site'}. It was not submitted.`, forms[0]?.sourceUrl || null);
  } else if (contactPages.length) {
    for (const url of contactPages) {
      const page = await checkLink(url);
      // The page opens, but no form was seen on it.
      add('inquiry_form', page.status === 'working' ? absent : page.status, page.status === 'working' ? `${url} opens, but no form was found on it.` : page.note, url, page.httpStatus);
    }
  } else {
    add('inquiry_form', absent, 'No contact form was found.');
  }

  // Phone and WhatsApp
  const hasPhone = Boolean(known.phone || scraped.features?.hasPhoneCta || contacts.phones?.length);
  if (known.phoneValid === false) add('phone', 'broken', 'The listed phone number is not a valid number.');
  else add('phone', hasPhone ? 'working' : 'missing', hasPhone ? 'A phone number is published. It was not called.' : 'No phone number was found.');
  const hasWhatsApp = Boolean(known.whatsappVerified || scraped.features?.hasWhatsAppCta || contacts.whatsappLinks?.length);
  add('whatsapp', hasWhatsApp ? 'working' : 'missing', hasWhatsApp ? 'A WhatsApp link is published.' : 'No WhatsApp link was found.', contacts.whatsappLinks?.[0] || null);

  const of = (kind: InquiryPathCheck['kind']) => overall(checks.filter((item) => item.kind === kind));
  const formStatus = of('inquiry_form');
  const statuses = { bookingStatus: of('booking'), formStatus, phoneStatus: of('phone'), whatsappStatus: of('whatsapp') };
  const broken = checks.filter((item) => item.status === 'broken');
  const mailForms = forms.filter((form) => form.actionKind === 'mailto');
  const values = Object.values(statuses);

  return {
    ...statuses,
    quoteStatus: scraped.features?.hasQuoteRequest ? (formStatus === 'missing' ? 'uncertain' : formStatus) : 'missing',
    mobileStatus: scraped.mobileDetectionStatus === 'responsive' ? 'usable' : scraped.mobileDetectionStatus === 'not_detected' ? 'degraded' : 'uncertain',
    overallStatus: broken.length ? 'broken'
      : values.every((status) => status === 'missing') ? 'missing'
        : values.includes('working') ? 'working' : 'uncertain',
    checkedAt,
    checksAttempted: bookingLinks.length + (forms.length ? 0 : contactPages.length),
    checks,
    failureReasons: [...broken, ...checks.filter((item) => item.status === 'missing' && item.kind !== 'whatsapp')].flatMap((item) => item.evidence),
    evidence: checks.flatMap((item) => item.evidence),
    safeToClaimFailure: broken.length > 0,
    formCaptureRisk: mailForms.length
      ? {
          level: 'at_risk',
          reasons: ['The contact form opens the visitor\'s own email program instead of sending the message, so many visitors give up.'],
          endpointFindings: mailForms.map((form) => ({ action: form.action, actionKind: form.actionKind, verdict: 'unverified' as const, note: 'The form uses a mailto: address.' })),
        }
      : { level: 'none', reasons: [], endpointFindings: [] },
  };
}
