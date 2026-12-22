import React, { useState } from 'react';
import type { LeadRecord } from '../types';
import { emailEvidence, verifiedEmail } from '../lib/emailEvidence';

export type CallbackConfirmation = { sourceUrl: string; role: string; observation: string; confirmed: boolean };

export const CallbackReview: React.FC<{
  lead: LeadRecord;
  onQueue: (id: string, evidence: CallbackConfirmation) => Promise<unknown> | void;
  onRefresh: (id: string) => Promise<LeadRecord>;
}> = ({lead, onQueue, onRefresh}) => {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const result = emailEvidence(lead.raw, lead.enrichment);
  const ready = verifiedEmail(lead.raw, lead.enrichment);
  const site = lead.raw.website || '';
  const confirmedBusiness = lead.raw.verificationStatus === 'directory_verified' &&
    lead.raw.commercialEligibility === 'eligible' && !lead.raw.categoryUnverified &&
    !lead.raw.possibleDuplicateUnresolved && !lead.enrichment?.promptInjectionDetected;
  const fields = 'w-full rounded-lg border border-[#D9D6CB] bg-white dark:bg-[#161b22] p-2 text-sm';
  async function submit(action: () => Promise<unknown> | void) {
    setBusy(true);
    setNotice('');
    try { await action(); }
    catch (e) { setNotice(e instanceof Error ? e.message : 'Please refresh and try again.'); }
    finally { setBusy(false); }
  }
  return <section className="lg:col-span-12 rounded-2xl border border-[#BFD6C3] bg-[#F3F8F1] dark:bg-[#18241D] p-5 space-y-3 text-sm">
    <h3 className="font-semibold">Callback research</h3>
    <p className="break-words">{result.email || 'No address found'} · {ready ? 'Provider verified' : result.state.replace(/_/g, ' ')}
      {result.record && <> · {result.record.provider} · {result.record.observedAt.slice(0, 10)}</>}</p>
    {!confirmedBusiness ? <p>Confirm the business identity, category and service area first. {lead.errorMessage}</p>
      : !ready || !site ? <>
        <p>Check the official contact or team page for a current, relevant address. A public listing does not establish permission.</p>
        {result.email && ['expired','unknown'].includes(result.state) && <button type="button" disabled={busy}
          className="underline font-medium" onClick={() => void submit(async () => {
            const refreshed = await onRefresh(lead.id);
            setNotice('Latest result · ' + emailEvidence(refreshed.raw, refreshed.enrichment).state.replace(/_/g, ' '));
          })}>{busy ? 'Checking…' : 'Check with ZeroBounce (uses provider credit)'}</button>}
      </> : <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        void submit(() => onQueue(lead.id, {role: String(fields.get('role')), observation: String(fields.get('observation')),
          sourceUrl: String(fields.get('sourceUrl')), confirmed: fields.has('confirmed')}));
      }}>
        <div className="grid gap-3 md:grid-cols-2">
          <label>Official page checked<input className={fields} type="url" name="sourceUrl" required defaultValue={/^https?:/i.test(site) ? site : 'https://' + site} /></label>
          <label>Recipient’s role<input className={fields} name="role" required minLength={2} maxLength={80} placeholder="e.g. Intake manager" /></label>
        </div>
        <label className="block">One fact you confirmed, written as the opening sentence
          <textarea className={fields} name="observation" minLength={12} maxLength={240} required placeholder="I saw that your service page lists a number for after-hours calls." /></label>
        <label className="flex gap-2 items-start"><input className="mt-1" type="checkbox" name="confirmed" required />I checked the page, business, service area and recipient role. This prepares a draft only.</label>
        <button disabled={busy} className="rounded-lg bg-[#4B6B53] text-white px-4 py-2">{busy ? 'Preparing…' : 'Prepare first email for review'}</button>
      </form>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
