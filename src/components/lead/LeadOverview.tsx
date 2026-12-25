import React, { useState } from 'react';
import type { LeadRecord, ScoringDimension, ServiceId } from '../../types';
import { buildContactRoutes, emailCheck, emailRoute } from '../../../lib/leadEngine/contactRoutes';
import { nextCheckAt } from '../../../lib/leadEngine/nextCheck';
import { priceOf, serviceById, serviceOf, SERVICES, servicesOf } from '../../../lib/leadEngine/services';
import { buildBrief } from '../../../agents/drafting/talkingPoints';
import { emailSource, humanize, websiteLabel, type Tone } from '../../lib/labels';
import { findingInWords, newsOf, notKnown, openingTimes, siteToolNames, socialPages, softwareFacts, sourceName, waysIn, weakPoints, WEBSITE_PARTS, whyNotRead } from '../../lib/leadFacts';
import { Badge, body, CopyButton, Facts, line, More, muted, Note, Out, Section, shortUrl, strong, TEXT_TONES, linkStyle } from './LeadKit';
import { LeadReviews } from './LeadReviews';

const dateOf = (value: string | number) => new Date(value).toLocaleDateString();
const unique = (items: Array<string | null | undefined>) => {
  const seen = new Map<string, string>();
  for (const item of items) if (item?.trim() && !seen.has(item.trim().toLowerCase())) seen.set(item.trim().toLowerCase(), item.trim());
  return [...seen.values()];
};

// ---- Why this lead ------------------------------------------------------------------

/** The service that this lead stands for, what else fits, and a way to offer something else. */
const Offer: React.FC<{ lead: LeadRecord; onChoose?: (service: ServiceId | null) => void; busy?: boolean }> = ({ lead, onChoose, busy }) => {
  const service = serviceById(serviceOf(lead));
  const others = servicesOf(lead).filter((match) => match.id !== service?.id);
  const picked = lead.raw.pickedService;
  // The email, the phone script and the form message use the same offer.
  const brief = buildBrief({ ...lead.raw, pickedService: service?.id }, lead.signalHarvest?.signals || []);
  return (
    <Section title="What to offer" aside={service ? `${priceOf(service)} on your website` : undefined}>
      <p className={`text-[16px] font-semibold leading-snug ${strong}`}>{service?.name || 'Not clear yet'}</p>
      <Facts rows={[
        ['In the message', service ? brief.points[0]?.offer || brief.offer : 'No clue shows what they need, so the first message asks what happens to calls that nobody can take.'],
        ['They get', service?.includes],
        ['Because of', service && (brief.points.length ? brief.points.map((point) => humanize(point.type)).join('. ') : 'Your own choice. The message asks a question, because no clue shows this need.')],
        ['Also fits', others.length > 0 && others.map((match) => `${serviceById(match.id)!.short} (${humanize(match.clues[0].type).toLowerCase()})`).join(', ')],
      ]} />
      {onChoose && (
        <div className={`flex flex-wrap items-center gap-x-3 gap-y-2 border-t pt-3 ${line}`}>
          <label className={`flex flex-wrap items-center gap-2 ${body}`}>
            Offer something else
            <select
              value={picked || ''}
              disabled={busy}
              onChange={(event) => onChoose((event.target.value || null) as ServiceId | null)}
              className={`rounded-lg border border-[#E6E0D4] bg-[#FAF8F4] px-2.5 py-1.5 text-[12.5px] dark:border-[#30363d] dark:bg-[#21262d] disabled:opacity-60 ${strong}`}
            >
              <option value="">Let the app decide</option>
              {SERVICES.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <span className={`text-[12px] ${muted}`} aria-live="polite">{busy ? 'Writing the message again…' : 'The score and the message are made again for it.'}</span>
        </div>
      )}
    </Section>
  );
};

const WhyThisLead: React.FC<{ lead: LeadRecord }> = ({ lead }) => {
  const summary = lead.decisionSummary;
  if (!summary) {
    return (
      <Section title="Why this lead">
        <p className={body}>{lead.scoring?.reasoning || 'This lead has no score yet, because the work on it stopped earlier.'}</p>
      </Section>
    );
  }
  return (
    <Section title="Why this lead">
      <div className="space-y-2">
        <p className={`text-[16px] font-semibold leading-snug ${strong}`}>{humanize(summary.door)}</p>
        {summary.doorQuote && <p className={`border-l-2 border-[#C9A36B] pl-3 text-[13.5px] ${body}`}>{summary.doorQuote}</p>}
      </div>
      <Facts rows={[
        ['Can they pay?', summary.moneyProof],
        ['Other problems', summary.painEvidence !== 'Nothing else.' && summary.painEvidence],
        ['New', newsOf(lead)],
        ['Worth it?', summary.oneExtraCustomerMath],
      ]} />
    </Section>
  );
};

// ---- The score ----------------------------------------------------------------------

/** The first four are the parts of the score. The others are on leads scored before December 2026. */
const SCORE_PARTS: Record<string, string> = {
  inquiryLoss: 'Has a problem that you can solve', customerValue: 'Has customers who pay well', emailReach: 'Can be reached by email', proof: 'Facts are confirmed',
  websiteOpportunity: 'Room to improve website', commercialValue: 'Business value', abilityToPay: 'Can afford it', buyingIntentTiming: 'Good timing',
  reachability: 'Easy to contact', decisionMakerAccess: 'Reaches the owner', serviceFit: 'Fits your service',
};

const Score: React.FC<{ lead: LeadRecord; score: number | null; editor?: React.ReactNode }> = ({ lead, score, editor }) => {
  const scoring = lead.scoring;
  // The database gives the parts back in any order.
  const place = (key: string) => (Object.keys(SCORE_PARTS).indexOf(key) + 100) % 100;
  const parts = Object.entries((scoring?.breakdown || {}) as Record<string, ScoringDimension | undefined>)
    .filter((entry): entry is [string, ScoringDimension] => Boolean(entry[1]))
    .sort(([a], [b]) => place(a) - place(b));
  if (!parts.length) return null;
  return (
    <Section title="Score" aside={score == null ? undefined : `${score} of 100`}>
      <div className="space-y-3">
        {parts.map(([key, part]) => (
          <div key={key}>
            <div className="flex items-baseline justify-between gap-3">
              <span className={strong}>{SCORE_PARTS[key] || humanize(key.replace(/([A-Z])/g, ' $1').toLowerCase())}</span>
              <span className={muted}><strong className={`font-semibold ${strong}`}>{part.score}</strong> of {part.max}</span>
            </div>
            <div className="my-1 h-1.5 overflow-hidden rounded-full bg-[#F0EBE0] dark:bg-[#30363d]" aria-hidden="true">
              <div className="h-full rounded-full bg-[#5B7F63]" style={{ width: `${Math.max(0, Math.min(100, (part.score / part.max) * 100))}%` }} />
            </div>
            <p className={`text-[12.5px] ${muted}`}>{part.reasoning}</p>
          </div>
        ))}
        {(scoring?.adjustments || []).map((item) => (
          <p key={item.reason} className={`flex items-baseline justify-between gap-3 ${body}`}>
            <span>{item.reason}</span>
            <strong className={TEXT_TONES[item.points > 0 ? 'good' : 'bad']}>{item.points > 0 ? '+' : '−'}{Math.abs(item.points)}</strong>
          </p>
        ))}
      </div>
      {scoring?.reasoning && lead.decisionSummary && <p className={`border-t pt-3 ${line} ${body}`}><span className={muted}>Decision: </span>{scoring.reasoning}</p>}
      {editor}
    </Section>
  );
};

// ---- Contact ------------------------------------------------------------------------

const ROUTE_NAMES: Record<string, string> = { email: 'Email', phone: 'Phone', contact_form: 'Contact form', whatsapp: 'WhatsApp' };

const Contact: React.FC<{ lead: LeadRecord; reviewPacket?: any }> = ({ lead, reviewPacket }) => {
  const { raw, enrichment } = lead;
  const plan = lead.contactStrategy;
  const found = enrichment?.contactDiscovery;
  const checks = raw.contactVerification;
  const email = enrichment?.detectedEmail || raw.email || null;
  const usable = emailRoute(raw, enrichment);
  const source = emailSource(lead);
  const routes = buildContactRoutes(raw, enrichment).filter((route) => route.type !== 'social');
  const control = plan?.primaryRoute?.channel ? reviewPacket?.outreachControls?.[String(plan.primaryRoute.channel).toLowerCase()] : null;
  const suppression = plan?.suppressionState;
  const doNotContact = Boolean(control?.suppressed ?? suppression?.isSuppressed);
  const waitUntil = control?.cooldownUntil && new Date(control.cooldownUntil) > new Date() ? dateOf(control.cooldownUntil) : null;
  const owner = raw.decisionMakerResearch;
  const waits = ['nurture', 'verification_required', 'rejected'].includes(lead.status);
  const mark = (channel: string, value: string): 'first' | 'backup' | null => {
    if (waits || doNotContact) return null;
    const is = (route?: { channel: string; destination: string } | null) => route?.channel === channel && route.destination.toLowerCase() === value.toLowerCase();
    return is(plan?.primaryRoute) ? 'first' : is(plan?.backupRoute) ? 'backup' : null;
  };
  const check = emailCheck(raw, enrichment);
  const lineType = checks?.phoneLineType && checks.phoneLineType !== 'unknown' ? ` (${checks.phoneLineType === 'voip' ? 'internet number' : checks.phoneLineType})` : '';
  const digits = (value: string) => value.replace(/\D/g, '');
  const others = [
    ...(found?.emails || []).filter((item) => ![usable, email].some((known) => known?.toLowerCase() === item.value.toLowerCase())),
    ...(found?.phones || []).filter((item) => !digits(raw.phone || '').endsWith(digits(item.value).slice(-9))),
  ].filter((item, index, all) => all.findIndex((other) => other.value.toLowerCase() === item.value.toLowerCase()) === index);
  const dead = raw.bouncedEmails || [];
  const pages = (found?.contactPages || []).filter((page) => !routes.some((route) => route.value === page)).slice(0, 3);
  const social = socialPages(lead);
  // That nobody checked the address stands next to the address.
  const warnings = [...(plan?.risks || []).filter((risk) => !risk.startsWith('Nobody checked this email')), ...(plan?.researchNeeded || []).filter((item) => item !== plan?.reason && item !== lead.scoring?.reasoning)];

  return (
    <Section title="Contact">
      {doNotContact && <Note tone="bad">Do not contact this business. {suppression?.reason || 'It is on the do-not-contact list.'}</Note>}
      {!doNotContact && waitUntil && <Note tone="warn">You wrote to them not long ago. Wait until {waitUntil}.</Note>}
      {owner ? (
        <div>
          <p className={`text-[15px] font-semibold ${strong}`}>{owner.name}<span className={`text-[13px] font-normal ${muted}`}>{owner.role ? `, ${owner.role}` : ''}</span></p>
          <p className={`text-[12.5px] ${muted}`}>{owner.sourceUrl ? <Out href={owner.sourceUrl}>{owner.evidence}</Out> : owner.evidence}</p>
        </div>
      ) : <p className={muted}>Ask for the owner or the manager. We found no name, so the message starts with a neutral greeting.</p>}

      <ul className="space-y-3">
        {email && !usable && (
          <li>
            <span className={muted}>Email </span><span className={`break-all line-through ${muted}`}>{email}</span>
            <p className={`text-[12.5px] ${TEXT_TONES.bad}`}>{checks?.email === 'invalid' || dead.includes(email.toLowerCase()) ? 'This address does not exist, so it is not used.' : 'This address does not seem to belong to this business, so it is not used.'}</p>
          </li>
        )}
        {raw.phone && checks?.phoneValid === false && (
          <li>
            <span className={muted}>Phone </span><span className={`line-through ${muted}`}>{raw.phone}</span>
            <p className={`text-[12.5px] ${TEXT_TONES.bad}`}>This number cannot exist. Look for the right one on Google.</p>
          </li>
        )}
        {routes.map((route) => {
          const use = mark(route.type, route.value);
          return (
            <li key={`${route.type}-${route.value}`}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className={muted}>{ROUTE_NAMES[route.type] || humanize(route.type)}{route.type === 'phone' && lineType}</span>
                {use && <Badge tone={use === 'first' ? 'good' : 'none'}>{use === 'first' ? 'Use this first' : 'If that fails'}</Badge>}
                {route.type === 'email' && <Badge tone={route.confidence === 'verified' ? 'good' : 'warn'}>{route.confidence === 'verified' ? 'Address exists' : check ? `Checked ${check.daysAgo} days ago, so check again` : 'Not checked'}</Badge>}
                {route.type === 'email' && route.person && <Badge>One person reads it</Badge>}
              </div>
              <div className="flex items-center gap-1">
                {route.type === 'phone' ? <a href={`tel:${route.value.replace(/[^+\d]/g, '')}`} className={`text-[14px] font-medium ${linkStyle}`}>{route.value}</a>
                  : route.type === 'email' ? <span className={`break-all text-[14px] font-medium ${strong}`}>{route.value}</span>
                    : <Out href={route.value}>{shortUrl(route.value)}</Out>}
                {(route.type === 'phone' || route.type === 'email') && <CopyButton value={route.value} what={route.type === 'phone' ? 'phone number' : 'email address'} />}
              </div>
              {route.type === 'email' && source && <p className={`text-[12.5px] ${source.tone === 'warn' ? TEXT_TONES.warn : muted}`}>{source.label}. {source.note}</p>}
            </li>
          );
        })}
        {!routes.length && !email && !raw.phone && <li className={body}>We found no way to contact this business yet.</li>}
      </ul>

      {plan?.approach && !doNotContact && <p className={body}><span className={muted}>What to do: </span>{plan.approach}</p>}
      {warnings.length > 0 && <Note tone="warn">{warnings.map((item) => <p key={item}>{item}</p>)}</Note>}
      <Facts rows={[
        ['Social pages', social.length > 0 && <span className="flex flex-wrap gap-x-3 gap-y-1">{social.map((page) => <Out key={page.url} href={page.url}>{page.platform}</Out>)}</span>],
        ['Contact page', pages.length > 0 && <span className="flex flex-col">{pages.map((page) => <Out key={page} href={page}>{shortUrl(page)}</Out>)}</span>],
        ['Also found', others.length > 0 && <span className="flex flex-col">{others.slice(0, 8).map((item) => <span key={item.value}><span className="break-all">{item.value}</span>{item.match === 'unverified' && <span className={muted}> (may belong to someone else)</span>}</span>)}</span>],
        ['Came back', dead.length > 0 && <span className={TEXT_TONES.bad}>{dead.join(', ')}. The app never writes there again.</span>],
      ]} />
    </Section>
  );
};

// ---- The business -------------------------------------------------------------------

/** What Google says about the business today. Older leads store the same fact in other words. */
const OPEN_OR_CLOSED: Record<string, { text: string; tone: Tone }> = {
  operational: { text: 'Open for business', tone: 'good' },
  closed_temporarily: { text: 'Closed for now', tone: 'warn' },
  temporarily_closed: { text: 'Closed for now', tone: 'warn' },
  closed_permanently: { text: 'Closed for good', tone: 'bad' },
  permanently_closed: { text: 'Closed for good', tone: 'bad' },
};

const Business: React.FC<{ lead: LeadRecord }> = ({ lead }) => {
  const { raw, enrichment: site } = lead;
  const open = OPEN_OR_CLOSED[String(raw.businessStatus || raw.operatingStatus || '').toLowerCase()];
  const company = site?.company;
  const trading = !company || /^(?:active|open|registered)$/.test(company.status);
  const jsonLd = (site?.jsonLdData || raw.jsonLdData) as (NonNullable<typeof raw.jsonLdData> & { legalName?: string }) | undefined;
  const siteName = jsonLd?.legalName || jsonLd?.name;
  const trades = unique(raw.types || []).map(humanize).filter((type) => type.toLowerCase() !== raw.category?.toLowerCase());
  const services = unique([...(site?.serviceOfferings || []), ...(raw.serviceOfferings || []), ...(jsonLd?.serviceOfferings || [])]);
  const hours = openingTimes(raw.openingHours);
  const tags = site?.adTags;
  const adTags = tags ? [tags.googleAds && 'Google', tags.metaPixel && 'Facebook', tags.tiktokPixel && 'TikTok'].filter(Boolean).join(' and ') : '';
  const tools = siteToolNames(site);
  const foundOn = sourceName(raw.discoverySource || raw.sourceObservations?.[0]?.sourceKind);
  const openProblems = lead.verificationStatus === 'needs_review' && lead.status !== 'verification_required' ? lead.verificationReasons || [] : [];
  const proofs = (site?.evidence || []).filter((item) => item.source !== 'companies_house');

  return (
    <Section title="The business" aside={open && <Badge tone={open.tone}>{open.text}</Badge>}>
      {openProblems.length > 0 && <Note tone="warn">{openProblems.map((reason) => <p key={reason}>{reason}</p>)}</Note>}
      <Facts rows={[
        ['Address', raw.address && (raw.googleMapsUrl ? <Out href={raw.googleMapsUrl}>{raw.address}</Out> : raw.address)],
        ['On the map', !raw.address && raw.googleMapsUrl && <Out href={raw.googleMapsUrl}>Open in Google Maps</Out>],
        ['Hours', hours.length > 0 && <span className="block space-y-0.5">{hours.map((row) => <span key={row.days} className="block">{row.days}: {row.hours}</span>)}</span>],
        ['Also listed as', trades.join(', ')],
        ['Services', services.slice(0, 12).join(', ')],
        ['Emergencies', site?.promisesEmergencyService && 'Offers 24/7 or emergency service'],
        ['Runs ads', raw.googleAds && <>{raw.googleAds.detail} {raw.googleAds.sourceUrl && <Out href={raw.googleAds.sourceUrl}>Look at it</Out>}</>],
        ['Ad tracking', adTags && `The website counts clicks from ads on ${adTags}. That does not say what they spend.`],
        ['Uses', tools.join(', ')],
        ['Books online', raw.bookingLink && <Out href={raw.bookingLink}>{site?.bookingProvider || raw.bookingProvider || 'Booking page on Google'}</Out>],
        ['Sells online', site?.detectedEcommercePlatform],
        ['Hiring', site?.hiringSignal && 'The website says that they look for staff'],
        ['Chain', ['franchise', 'centralized'].includes(raw.procurementModel || '') && 'Part of a chain, so the local office may not decide'],
        ['Company', company
          ? <><Out href={company.url}>{company.name}</Out> ({company.number}), {humanize(company.status).toLowerCase()}{company.createdOn ? `, founded ${new Date(company.createdOn).getFullYear()}` : ''}{!trading && <span className={`block ${TEXT_TONES.bad}`}>The shop may still be open under another company, so check before you contact them.</span>}</>
          : site?.companyNumber && `Number ${site.companyNumber}`],
        ['Own name', siteName && siteName.toLowerCase() !== raw.name.toLowerCase() && `${siteName} (on their website)`],
        ['Prices', jsonLd?.priceRange],
        ['Language', site?.contentLanguage === 'non_english_or_unknown' && 'The website does not seem to be in English'],
        ['Right business?', proofs.length > 0 && proofs.map((item) => item.evidence).join(' ')],
        ['Found', foundOn && `${foundOn}${raw.discoveryQuery ? `, searched for "${raw.discoveryQuery}"` : ''}${raw.searchCityContext ? ` in ${raw.searchCityContext}` : ''}`],
      ]} />
    </Section>
  );
};

// ---- The website --------------------------------------------------------------------

const ORDERING_PAGE = /orderexperience\.net|square(site|up)\.com|toasttab\.com|clover\.com|chownow\.com|doordash\.com|ubereats\.com|grubhub\.com|resy\.com|opentable\.com/i;
const SECURE: Record<string, [string, Tone | 'none']> = {
  https: ['Yes', 'good'], https_invalid_certificate: ['No, the certificate is not valid', 'bad'], http_only: ['No, browsers warn visitors', 'bad'],
};

const Colored: React.FC<{ tone: Tone | 'none'; children: React.ReactNode }> = ({ tone, children }) => <span className={TEXT_TONES[tone]}>{children}</span>;

const Website: React.FC<{ lead: LeadRecord }> = ({ lead }) => {
  const { raw, enrichment: site } = lead;
  const address = raw.website || '';
  if (!site) return address ? <Section title="Website"><Out href={address}>{shortUrl(address)}</Out></Section> : null;
  const crawl = site.websiteCrawl;
  const audit = site.websiteAudit;
  const speed = site.pageSpeed;
  const weak = weakPoints(site);
  const unread = whyNotRead(site.unreadReason);
  const wasRead = !unread && (crawl?.pagesInspected || 0) > 0;
  const secure = SECURE[site.sslStatus || ''];
  const onPhone = site.mobileDetectionStatus || (site.mobileOptimizedHint ? 'responsive' : 'uncertain');
  const ways = waysIn(site);
  const parts = Object.entries(audit?.dimensions || {}) as Array<[string, { score: number; max: number; status: string; deficiencies?: string[] }]>;
  const speedTone = (value: number): Tone => (value >= 90 ? 'good' : value >= 50 ? 'warn' : 'bad');

  return (
    <Section title="Website" aside={<Badge tone={({ none: 'bad', poor: 'bad', decent: 'warn', good: 'good', excellent: 'good' } as Record<string, Tone>)[site.websiteQuality] || 'none'}>{websiteLabel(site.websiteQuality)}</Badge>}>
      {address && <p><Out href={address}>{shortUrl(address)}</Out>{ORDERING_PAGE.test(address) && <span className={muted}> (an ordering page, not their own site)</span>}</p>}
      {!address && !site.possibleWebsite && <p className={body}>{site.hasWebsite ? 'The address of the website was not saved. Use "Check again" to read it.' : 'Google shows no website, and a search found none.'}</p>}
      {site.possibleWebsite && <Note tone="warn">This may be their website, but neither the phone number nor the address matches: <Out href={site.possibleWebsite}>{shortUrl(site.possibleWebsite)}</Out></Note>}
      {unread && address && <Note tone={site.unreadReason === 'gone' || site.unreadReason === 'certificate' ? 'bad' : 'warn'}>{unread}</Note>}
      {!unread && !wasRead && address && crawl?.reason && <Note tone="warn">{crawl.reason}</Note>}
      <Facts rows={[
        ...ways.map((way): [string, React.ReactNode] => [way.name, <Colored tone={way.tone}>{way.words}{way.url && /^https?:/.test(way.url) && way.tone !== 'warn' ? <> <Out href={way.url}>Open</Out></> : null}</Colored>]),
        ['Phone screens', wasRead && <Colored tone={onPhone === 'responsive' ? 'good' : onPhone === 'not_detected' ? 'warn' : 'none'}>{onPhone === 'responsive' ? 'Fits' : onPhone === 'not_detected' ? 'Not set up for them' : 'Not known'}</Colored>],
        ['Secure', wasRead && secure && <Colored tone={secure[1]}>{secure[0]}</Colored>],
        ['Speed', speed?.performanceScore !== undefined && <Colored tone={speedTone(speed.performanceScore)}>{speed.performanceScore} of 100 on a phone, measured by Google</Colored>],
        ['Out of date', site.staleYearDetected && `The footer still says ${site.staleYearDetected}`],
        ['Link page', raw.linkPage && <Out href={raw.linkPage}>{shortUrl(raw.linkPage)}</Out>],
        ...softwareFacts(site).map((fact): [string, React.ReactNode] => [fact.name, <>{fact.words}{fact.url && <> <Out href={fact.url}>Open</Out></>}</>]),
      ]} />
      {site.inquiryPathAudit?.formCaptureRisk?.level === 'at_risk' && <Note tone="warn">{site.inquiryPathAudit.formCaptureRisk.reasons.slice(0, 3).map((reason) => <p key={reason}>{reason}</p>)}</Note>}
      {weak.length > 0 && (
        <div>
          <p className={muted}>What is weak</p>
          <ul className={`mt-1 list-disc space-y-0.5 pl-4 ${body}`}>{weak.map((item) => <li key={item}>{item}</li>)}</ul>
        </div>
      )}
      {wasRead && audit && (
        <More label={`Website score ${audit.score} of 100: show how it adds up`}>
          {audit.coverage < 100 && <p className={muted}>Only {audit.coverage}% of it could be checked, so something that is missing here may still exist.</p>}
          <ul className="space-y-1.5 text-[12.5px]">
            {parts.map(([name, part]) => (
              <li key={name}>
                <span className="flex justify-between gap-3"><span className={strong}>{WEBSITE_PARTS[name] || humanize(name)}</span><span className={muted}>{part.status === 'observed' ? `${part.score} of ${part.max}` : 'not checked'}</span></span>
                {part.status === 'observed' && (part.deficiencies || []).length > 0 && <span className={`block ${muted}`}>{part.deficiencies!.map(findingInWords).join('. ')}</span>}
              </li>
            ))}
          </ul>
          {speed && <p className={`text-[12.5px] ${muted}`}>Google speed test on {dateOf(speed.fetchedAt)}: {[['speed', speed.performanceScore], ['accessibility', speed.accessibilityScore], ['search', speed.seoScore], ['good practice', speed.bestPracticesScore]].filter(([, value]) => value !== undefined).map(([name, value]) => `${name} ${value}`).join(', ')}.</p>}
        </More>
      )}
      {wasRead && (crawl?.pages || []).length > 0 && (
        <More label={`We read ${crawl!.pagesInspected} ${crawl!.pagesInspected === 1 ? 'page' : 'pages'}${crawl!.provider === 'firecrawl' ? ' with Firecrawl' : ''} on ${dateOf(crawl!.observedAt)}`}>
          {crawl!.pages.map((page) => <p key={page.url} className="text-[12.5px]"><Out href={page.url}>{shortUrl(page.url)}</Out> <span className={muted}>{humanize(page.pageType)}{page.wordCount ? `, ${page.wordCount} words` : ''}</span></p>)}
        </More>
      )}
      <OldPictures lead={lead} />
    </Section>
  );
};

const Picture: React.FC<{ src: string; title: string; name: string }> = ({ src, title, name }) => {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <figure>
      <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={`${title}: the website of ${name}`} className={`h-32 w-full rounded-lg border object-cover object-top ${line}`} onError={() => setFailed(true)} /></a>
      <figcaption className={`mt-1 text-[12px] ${muted}`}>{title}</figcaption>
    </figure>
  );
};

/** Only leads that were checked before December 2026 have pictures of the website and what an AI said about them. */
const OldPictures: React.FC<{ lead: LeadRecord }> = ({ lead }) => {
  const visual = lead.raw.visualAudit || (lead as { visualAudit?: typeof lead.raw.visualAudit }).visualAudit;
  if (!visual) return null;
  const shots = visual.screenshotPaths || {};
  const base = `/api/leads/${lead.id}/visual-screenshot`;
  const looks = [visual.visualQuality && `Look: ${humanize(visual.visualQuality).toLowerCase()}`, visual.maintenanceStatus && `upkeep: ${humanize(visual.maintenanceStatus).toLowerCase()}`, visual.photographyType && `photos: ${humanize(visual.photographyType).toLowerCase()}`].filter(Boolean).join(', ');
  return (
    <More label={`How it looked${visual.analyzedAt ? ` on ${dateOf(visual.analyzedAt)}` : ''}`}>
      {looks && <p className={body}>{looks}.</p>}
      {(visual.visualQualityReason || visual.evidenceSummary) && <p className={body}>{visual.visualQualityReason || visual.evidenceSummary}</p>}
      {(visual.visualDeficiencies || []).length > 0 && <ul className={`list-disc pl-4 ${body}`}>{visual.visualDeficiencies!.map((item) => <li key={item}>{item}</li>)}</ul>}
      <div className="grid grid-cols-2 gap-3">
        {shots.desktop && <Picture src={`${base}/desktop`} title="On a computer" name={lead.raw.name} />}
        {shots.mobile && <Picture src={`${base}/mobile`} title="On a phone" name={lead.raw.name} />}
        {(shots.additional || []).map((page, index) => <Picture key={page.url || index} src={`${base}/additional/${index}`} title={page.title || `Page ${index + 1}`} name={lead.raw.name} />)}
      </div>
    </More>
  );
};

// ---- The tab ------------------------------------------------------------------------

/**
 * Everything about a lead that helps to decide and to make contact. Left: why
 * it is a lead. Right: who they are and how to reach them. Each fact stands in
 * one place only, and a fact that we do not have is named once, at the end.
 */
export const LeadOverview: React.FC<{
  lead: LeadRecord;
  reviewPacket?: any;
  score: number | null;
  scoreEditor?: React.ReactNode;
  result?: React.ReactNode;
  onChooseService?: (service: ServiceId | null) => void;
  choosing?: boolean;
}> = ({ lead, reviewPacket, score, scoreEditor, result, onChooseService, choosing }) => {
  const question = lead.status === 'verification_required' ? lead.errorMessage || lead.verificationReasons?.at(-1) : null;
  const next = nextCheckAt(lead);
  const missing = notKnown(lead);
  return (
    <div className="space-y-5">
      {question && <Note tone="warn"><strong>Your answer is needed: </strong>{question}</Note>}
      {!question && lead.status === 'nurture' && lead.nurtureReason && <Note tone="info"><strong>Why it waits: </strong>{lead.nurtureReason}</Note>}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        <div className="space-y-5 lg:col-span-7">
          <WhyThisLead lead={lead} />
          <Offer lead={lead} onChoose={onChooseService} busy={choosing} />
          <Score lead={lead} score={score} editor={scoreEditor} />
          <LeadReviews lead={lead} />
        </div>
        <div className="space-y-5 lg:col-span-5">
          <Contact lead={lead} reviewPacket={reviewPacket} />
          {result}
          <Business lead={lead} />
          <Website lead={lead} />
        </div>
      </div>
      <div className={`space-y-1 px-1 text-[12.5px] ${muted}`}>
        {missing.length > 0 && <More label={`Not known (${missing.length})`}><ul className="list-disc space-y-0.5 pl-4">{missing.map((item) => <li key={item}>{item}</li>)}</ul></More>}
        <p>{next === null ? 'The app does not check this business again.' : next < Date.now() ? 'The app checks this business again soon.' : `The app checks this business again on ${dateOf(next)}.`}</p>
      </div>
    </div>
  );
};
