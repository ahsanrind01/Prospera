import React, { useState } from 'react';
import { ExternalLink, Eye, MapPin, Phone } from 'lucide-react';
import { LeadRecord } from '../types';
import { buildContactRoutes, emailRoute } from '../../lib/leadEngine/contactRoutes';
import { channelLabel, humanize } from '../lib/labels';

interface LeadQualityPanelProps {
  lead: LeadRecord;
  reviewPacket?: any | null;
}

type Tone = 'good' | 'warn' | 'neutral' | 'bad';

const TONES: Record<Tone, string> = {
  good: 'bg-[#E9F0E9] text-[#3F5A45] border-[#CDDCC9] dark:bg-[rgba(46,160,67,0.18)] dark:text-[#7ee787] dark:border-[rgba(46,160,67,0.35)]',
  warn: 'bg-[#FFF8E8] text-[#8A6427] border-[#E7C98B] dark:bg-[rgba(210,153,34,0.12)] dark:text-[#f2cc60] dark:border-[#6e561c]',
  bad: 'bg-[#FFF4F1] text-[#A85F4F] border-[#E7B8B0] dark:bg-[rgba(248,81,73,0.18)] dark:text-[#ff7b72] dark:border-[rgba(248,81,73,0.35)]',
  neutral: 'bg-[#FAF8F4] text-[#58524A] border-[#E6E0D4] dark:bg-[#21262d] dark:text-[#c9d1d9] dark:border-[#30363d]',
};

const Badge: React.FC<{ children: React.ReactNode; tone?: Tone }> = ({ children, tone = 'neutral' }) => (
  <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11.5px] font-medium ${TONES[tone]}`}>{children}</span>
);

// Exact values, not a text search: "unverified" contains "verified" and
// "inactive" contains "active", so matching on parts coloured them as good.
const GOOD = new Set(['good', 'modern', 'maintained', 'active']);
const BAD = new Set(['poor', 'abandoned']);
const toneFor = (value: unknown): Tone => {
  const text = String(value ?? '').toLowerCase();
  if (!text) return 'neutral';
  if (GOOD.has(text)) return 'good';
  if (BAD.has(text)) return 'bad';
  return 'warn';
};

/** What Google says about the business today. Older leads store the same fact in other words. */
const OPEN_OR_CLOSED: Record<string, { text: string; tone: Tone }> = {
  operational: { text: 'Open for business', tone: 'good' },
  closed_temporarily: { text: 'Closed for now', tone: 'warn' },
  temporarily_closed: { text: 'Closed for now', tone: 'warn' },
  closed_permanently: { text: 'Closed for good', tone: 'bad' },
  permanently_closed: { text: 'Closed for good', tone: 'bad' },
};

const card = 'rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-5 shadow-xs space-y-3';
const heading = 'flex items-center gap-2 text-[12px] font-semibold text-[#58524A] dark:text-[#c9d1d9]';
const link = 'text-[#405B73] dark:text-[#79c0ff] hover:underline inline-flex items-center gap-1 break-all';

const Screenshot: React.FC<{ src: string; title: string; note?: string; name: string }> = ({ src, title, note, name }) => {
  const [state, setState] = useState<'loading' | 'loaded' | 'error'>('loading');
  return (
    <figure className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] p-2.5">
      <div className="relative h-36 w-full overflow-hidden rounded-lg bg-black/5 dark:bg-white/5">
        {state !== 'loaded' && (
          <div className="absolute inset-0 flex items-center justify-center px-3 text-center text-[12px] text-[#736B60] dark:text-[#8b949e]">
            {state === 'loading' ? 'Loading picture…' : 'This picture is no longer available'}
          </div>
        )}
        <a href={src} target="_blank" rel="noreferrer" aria-label={`Open the ${title.toLowerCase()} picture in full size`} className={state === 'loaded' ? 'block h-full' : 'invisible block h-full'}>
          <img src={src} alt={`${title} view of the website of ${name}`} className="h-full w-full object-cover object-top" onLoad={() => setState('loaded')} onError={() => setState('error')} />
        </a>
      </div>
      <figcaption className="mt-1.5 flex justify-between gap-2 text-[12px] text-[#736B60] dark:text-[#8b949e]">
        <span className="truncate text-[#58524A] dark:text-[#c9d1d9]" title={title}>{title}</span>
        {note && <span className="shrink-0">{note}</span>}
      </figcaption>
    </figure>
  );
};

/** How to reach the lead, what Google says about it, and what the website looks like. */
export const LeadQualityPanel: React.FC<LeadQualityPanelProps> = ({ lead, reviewPacket }) => {
  const raw = lead.raw;
  const plan = lead.contactStrategy;
  const address = lead.enrichment?.detectedEmail || raw.email;
  const refused = !address || emailRoute(raw, lead.enrichment) ? null
    : raw.contactVerification?.email === 'invalid' ? 'The email address does not exist, so it is not used.'
    : 'The email address does not seem to belong to this business, so it is not used.';
  const phone = buildContactRoutes(raw, lead.enrichment).find((route) => route.type === 'phone');
  const primaryRoute = plan?.primaryRoute && !(refused && plan.primaryRoute.channel === 'email')
    ? plan.primaryRoute
    : phone ? { channel: 'phone', destination: phone.value } : null;
  const backupRoute = plan?.backupRoute;
  const visual: any = raw.visualAudit || (lead as any).visualAudit;
  const open = OPEN_OR_CLOSED[String(raw.businessStatus || raw.operatingStatus || '').toLowerCase()];
  const suppression = lead.contactStrategy?.suppressionState || (raw as any).suppressionState;
  const routeControl = primaryRoute?.channel ? reviewPacket?.outreachControls?.[String(primaryRoute.channel).toLowerCase()] : null;
  const isSuppressed = Boolean(routeControl?.suppressed ?? suppression?.isSuppressed);
  const inCooldown = Boolean(routeControl?.cooldownUntil && new Date(routeControl.cooldownUntil) > new Date());
  const provenance = Object.entries(raw.fieldProvenance || {}) as Array<[string, any]>;
  const jsonLd = raw.jsonLdData;
  const siteName = (jsonLd as any)?.legalName || jsonLd?.name;
  const bioLinks = raw.socialDiscovery?.extractedContactLinks || [];
  const captured = visual?.analyzedAt ? new Date(visual.analyzedAt).toLocaleDateString() : undefined;
  const pictures = visual?.screenshotPaths || {};
  const hasPictures = Boolean(pictures.desktop || pictures.mobile || pictures.additional?.length);

  const emailChecked = ['provider_verified', 'operator_verified'].includes(raw.contactVerification?.email || '');
  const routeStatus: { text: string; tone: Tone } | null = isSuppressed
    ? { text: 'Do not contact', tone: 'bad' }
    : inCooldown
    ? { text: `Wait until ${new Date(routeControl.cooldownUntil).toLocaleDateString()}`, tone: 'warn' }
    : primaryRoute?.channel !== 'email' ? null
    : emailChecked ? { text: 'Checked', tone: 'good' } : { text: 'Not checked', tone: 'warn' };

  return (
    <div className="lg:col-span-12 grid grid-cols-1 lg:grid-cols-2 gap-5">
      <section className={card}>
        <div className={heading}><Phone className="h-4 w-4 text-[#5B7F63]" /> Best way to reach them</div>
        {refused && <p className="text-[12.5px] text-[#A85F4F] dark:text-[#ff7b72]">{refused}</p>}
        {primaryRoute?.destination ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <strong className="text-[14px] text-[#2C2924] dark:text-[#f0f6fc]">{channelLabel(primaryRoute.channel)}</strong>
              {routeStatus && <Badge tone={routeStatus.tone}>{routeStatus.text}</Badge>}
            </div>
            <p className="break-all text-[13px] text-[#405B73] dark:text-[#79c0ff]">{primaryRoute.destination}</p>
            {plan?.approach && <p className="text-[12.5px] text-[#58524A] dark:text-[#c9d1d9]">{plan.approach}</p>}
            {backupRoute?.destination && (
              <p className="text-[12.5px] text-[#736B60] dark:text-[#8b949e] break-all">If that fails: {channelLabel(backupRoute.channel)}, {backupRoute.destination}</p>
            )}
          </>
        ) : (
          <p className="text-[12.5px] text-[#58524A] dark:text-[#c9d1d9]">No safe way to contact them was found yet.</p>
        )}
      </section>

      <section className={card}>
        <div className={heading}><MapPin className="h-4 w-4 text-[#5C7690]" /> The business on Google</div>
        <div className="flex flex-wrap gap-1.5">
          {open ? <Badge tone={open.tone}>{open.text}</Badge> : <Badge>Open or closed: not known</Badge>}
          {raw.procurementModel === 'franchise' && <Badge tone="warn">Part of a chain</Badge>}
          {raw.googleAds && <Badge tone="good">{raw.googleAds.kind === 'local_services' ? 'Pays Google for each lead' : 'Pays for Google ads'}</Badge>}
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[12.5px]">
          {([
            ['Rating', raw.rating ? `${raw.rating} from ${raw.userRatingsTotal ?? 'an unknown number of'} reviews` : null],
            ['Listed as', raw.category],
            ['Google ads', raw.googleAds ? <>{raw.googleAds.detail} {raw.googleAds.sourceUrl && <a href={raw.googleAds.sourceUrl} target="_blank" rel="noreferrer" className={link}>Look at it <ExternalLink className="h-3 w-3 shrink-0" /></a>}</> : null],
            ['Found with', raw.discoveryQuery ? `"${raw.discoveryQuery}"${raw.searchCityContext ? ` in ${raw.searchCityContext}` : ''}` : null],
            ['Books online', raw.bookingLink ? <a href={raw.bookingLink} target="_blank" rel="noreferrer" className={link}>Open the booking page <ExternalLink className="h-3 w-3 shrink-0" /></a> : null],
            ['On the map', raw.googleMapsUrl ? <a href={raw.googleMapsUrl} target="_blank" rel="noreferrer" className={link}>Open in Google Maps <ExternalLink className="h-3 w-3 shrink-0" /></a> : null],
          ] as Array<[string, React.ReactNode]>).filter(([, value]) => value).map(([name, value]) => (
            <React.Fragment key={name}>
              <dt className="text-[#736B60] dark:text-[#8b949e]">{name}</dt>
              <dd className="text-[#2C2924] dark:text-[#f0f6fc]">{value}</dd>
            </React.Fragment>
          ))}
        </dl>
      </section>

      {visual && <section className={card}>
        <div className={heading}><Eye className="h-4 w-4 text-[#5C7690]" /> How the website looks</div>
        <div className="flex flex-wrap gap-1.5">
          {visual.visualQuality && <Badge tone={toneFor(visual.visualQuality)}>Look: {humanize(visual.visualQuality).toLowerCase()}</Badge>}
          {visual.maintenanceStatus && <Badge tone={toneFor(visual.maintenanceStatus)}>Upkeep: {humanize(visual.maintenanceStatus).toLowerCase()}</Badge>}
          {visual.photographyType && <Badge>Photos: {humanize(visual.photographyType).toLowerCase()}</Badge>}
        </div>
        {(visual.visualQualityReason || visual.evidenceSummary) && <p className="text-[12.5px] leading-relaxed text-[#58524A] dark:text-[#c9d1d9]">{visual.visualQualityReason || visual.evidenceSummary}</p>}
        {visual.visualDeficiencies?.length > 0 && (
          <ul className="list-disc space-y-1 pl-4 text-[12.5px] text-[#58524A] dark:text-[#c9d1d9]">
            {visual.visualDeficiencies.slice(0, 3).map((item: string) => <li key={item}>{item}</li>)}
          </ul>
        )}
        {hasPictures ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {pictures.desktop && <Screenshot src={`/api/leads/${lead.id}/visual-screenshot/desktop`} title="On a computer" note={captured} name={raw.name} />}
            {pictures.mobile && <Screenshot src={`/api/leads/${lead.id}/visual-screenshot/mobile`} title="On a phone" note={captured} name={raw.name} />}
            {(pictures.additional || []).map((page: any, index: number) => (
              <Screenshot key={page.url || index} src={`/api/leads/${lead.id}/visual-screenshot/additional/${index}`} title={page.title || `Page ${index + 1}`} name={raw.name} />
            ))}
          </div>
        ) : (
          <p className="text-[12.5px] text-[#736B60] dark:text-[#8b949e]">No pictures of this website were saved.</p>
        )}
      </section>}

      <section className={card}>
        <div className={heading}><ExternalLink className="h-4 w-4 text-[#5C7690]" /> Where the details came from</div>
        {provenance.length > 0 ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[12.5px]">
            {provenance.map(([field, source]) => (
              <React.Fragment key={field}>
                <dt className="text-[#736B60] dark:text-[#8b949e]">{humanize(field.replace(/([A-Z])/g, ' $1').toLowerCase())}</dt>
                <dd className="text-[#2C2924] dark:text-[#f0f6fc]">
                  {source?.sourceUrl ? <a href={source.sourceUrl} target="_blank" rel="noreferrer" className={link}>{humanize(source.provider || 'Open source')} <ExternalLink className="h-3 w-3 shrink-0" /></a> : source?.provider ? humanize(source.provider) : 'Not saved'}
                </dd>
              </React.Fragment>
            ))}
          </dl>
        ) : (
          <p className="text-[12.5px] text-[#736B60] dark:text-[#8b949e]">No sources were saved for single details. See the Evidence tab for the facts that were collected.</p>
        )}
        {jsonLd && (
          <div className="space-y-1 border-t border-[#F0EBE0] dark:border-[#30363d] pt-3 text-[12.5px] text-[#58524A] dark:text-[#c9d1d9]">
            <strong className="text-[#2C2924] dark:text-[#f0f6fc]">What their website says about itself</strong>
            {siteName && <p>Name: {siteName}</p>}
            {jsonLd.serviceOfferings?.length ? <p>Services: {jsonLd.serviceOfferings.slice(0, 4).join(', ')}</p> : null}
          </div>
        )}
        {bioLinks.length > 0 && (
          <div className="flex flex-wrap gap-x-3 gap-y-1.5 border-t border-[#F0EBE0] dark:border-[#30363d] pt-3 text-[12.5px]">
            <span className="text-[#736B60] dark:text-[#8b949e]">Links on their social profile:</span>
            {bioLinks.map((item, index) => <a key={`${item.url}-${index}`} href={item.url} target="_blank" rel="noreferrer" className={link}>{item.label || humanize(item.type || (item as any).kind || 'link')}</a>)}
          </div>
        )}
      </section>
    </div>
  );
};
