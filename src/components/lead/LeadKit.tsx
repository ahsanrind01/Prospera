import React, { useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import type { Tone } from '../../lib/labels';

/** The few building blocks of the lead window, so that every card looks and reads the same. */

export const muted = 'text-[#736B60] dark:text-[#8b949e]';
export const body = 'text-[#58524A] dark:text-[#c9d1d9]';
export const strong = 'text-[#2C2924] dark:text-[#f0f6fc]';
export const line = 'border-[#F0EBE0] dark:border-[#30363d]';
export const linkStyle = 'text-[#405B73] dark:text-[#79c0ff] hover:underline';

const BADGES: Record<Tone | 'none', string> = {
  good: 'bg-[#E9F0E9] text-[#3F5A45] dark:bg-[rgba(46,160,67,0.18)] dark:text-[#7ee787]',
  info: 'bg-[#E9EEF2] text-[#49677D] dark:bg-[rgba(88,166,255,0.12)] dark:text-[#79c0ff]',
  warn: 'bg-[#F6ECDC] text-[#805C22] dark:bg-[rgba(210,153,34,0.14)] dark:text-[#f2cc60]',
  bad: 'bg-[#FBE9E5] text-[#9A493D] dark:bg-[rgba(248,81,73,0.18)] dark:text-[#ff7b72]',
  none: 'bg-[#F4F1EA] text-[#58524A] dark:bg-[#21262d] dark:text-[#c9d1d9]',
};
export const TEXT_TONES: Record<Tone | 'none', string> = {
  good: 'text-[#3F5A45] dark:text-[#7ee787]',
  info: 'text-[#49677D] dark:text-[#79c0ff]',
  warn: 'text-[#805C22] dark:text-[#f2cc60]',
  bad: 'text-[#9A493D] dark:text-[#ff7b72]',
  none: muted,
};

export const Badge: React.FC<{ children: React.ReactNode; tone?: Tone | 'none'; title?: string }> = ({ children, tone = 'none', title }) => (
  <span title={title} className={`inline-block shrink-0 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium ${BADGES[tone]}`}>{children}</span>
);

/** One card. The aside is one short fact that belongs to the title. */
export const Section: React.FC<{ title: string; aside?: React.ReactNode; children: React.ReactNode }> = ({ title, aside, children }) => (
  <section aria-label={title} className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-5 space-y-4 text-[13px] leading-relaxed">
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h3 className={`text-[14px] font-semibold ${strong}`}>{title}</h3>
      {aside && <span className={`text-[12px] ${muted}`}>{aside}</span>}
    </div>
    {children}
  </section>
);

export const Note: React.FC<{ tone: Tone; children: React.ReactNode }> = ({ tone, children }) => (
  <div className={`rounded-xl px-3 py-2 text-[12.5px] ${BADGES[tone]}`}>{children}</div>
);

export type FactRow = [name: string, value: React.ReactNode];
/** Names on the left, values on the right. A row without a value is left out, so there are no empty boxes. */
export const Facts: React.FC<{ rows: FactRow[] }> = ({ rows }) => {
  const known = rows.filter(([, value]) => value !== null && value !== undefined && value !== '' && value !== false);
  if (!known.length) return null;
  return (
    <dl className="grid grid-cols-[6.75rem_minmax(0,1fr)] gap-x-4 gap-y-2">
      {known.map(([name, value]) => (
        <React.Fragment key={name}>
          <dt className={muted}>{name}</dt>
          <dd className={`break-words ${strong}`}>{value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
};

export const Out: React.FC<{ href: string; children: React.ReactNode }> = ({ href, children }) => (
  <a href={href} target="_blank" rel="noreferrer" className={`${linkStyle} break-words`}>
    {children} <ExternalLink className="inline h-3 w-3 align-[-1px]" aria-hidden="true" />
  </a>
);

/** A long web address without what everybody knows. */
export const shortUrl = (url: string) => {
  const text = url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/$/, '');
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
};

export const CopyButton: React.FC<{ value: string; what: string }> = ({ value, what }) => {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={copied ? 'Copied' : `Copy the ${what}`}
      title={copied ? 'Copied' : `Copy the ${what}`}
      onClick={() => { void navigator.clipboard?.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined); }}
      className={`rounded-md p-1 align-middle cursor-pointer hover:bg-[#F4F1EA] dark:hover:bg-[#30363d] ${muted}`}
    >
      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
};

export const More: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <details>
    <summary className={`cursor-pointer text-[12.5px] font-medium ${linkStyle}`}>{label}</summary>
    <div className="pt-3 space-y-2">{children}</div>
  </details>
);
