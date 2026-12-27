import React, { useEffect, useState } from 'react';
import { MailCheck } from 'lucide-react';
import type { EmailResult, SentEmail, SentEmailNumbers } from '../../../lib/telemetry/sentEmails';
import { apiClient } from '../../lib/apiClient';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';
import { Notice } from './Notice';

interface SentEmailsAnswer {
  emails: SentEmail[];
  last30Days: SentEmailNumbers;
  limit: { sentToday: number; dailyLimit: number; waiting: string | null } | null;
}

const GOOD = 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300';
const INFO = 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300';
const QUIET = 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300';
const WARN = 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300';
const BAD = 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300';

const RESULTS: Record<EmailResult, { text: string; tone: string; note?: string }> = {
  answered: { text: 'Answered', tone: GOOD },
  said_no: { text: 'Said no', tone: QUIET, note: 'The app never writes to them again.' },
  unsubscribed: { text: 'Unsubscribed', tone: WARN, note: 'The app never writes to them again.' },
  complaint: { text: 'Marked as spam', tone: BAD, note: 'Look at this email: was it the right business and an honest reason?' },
  came_back: { text: 'Came back', tone: BAD },
  never_out: { text: 'Never went out', tone: BAD, note: 'SendCorex stopped it. Its dashboard shows the reason.' },
  arrived: { text: 'Arrived', tone: INFO },
  on_its_way: { text: 'On its way', tone: QUIET },
  unclear: { text: 'Not clear yet', tone: WARN, note: 'SendCorex gave no clear answer. The app looks into the sending log to find out.' },
  by_hand: { text: 'Sent by hand', tone: QUIET, note: 'From your own mailbox, so nobody reports if it arrived.' },
};

const CAME_BACK: Record<string, string> = {
  bounce_hard: 'This address does not exist. The app looks for another one.',
  bounce_soft: 'It could not be delivered, for example because the mailbox is full.',
  blocked: 'Their mail server refused it. Write to them from your own mailbox.',
};

const FILTERS: Array<{ id: string; label: string; results: EmailResult[] | null }> = [
  { id: 'all', label: 'All', results: null },
  { id: 'answers', label: 'Answers', results: ['answered', 'said_no'] },
  { id: 'waiting', label: 'No answer yet', results: ['arrived', 'on_its_way', 'by_hand', 'unclear'] },
  { id: 'problems', label: 'Problems', results: ['complaint', 'unsubscribed', 'came_back', 'never_out'] },
];
const AT_ONCE = 50;

const share = (part: number, of: number) => (of ? `${part} of ${of} (${Math.round((part / of) * 100)}%)` : '—');
const kindOf = (touch: number | null) => (touch === null ? 'Email' : touch === 1 ? 'First email' : `Follow-up ${touch - 1}`);

/** Every email to a business and what became of it. */
export const SentEmails: React.FC<{ onOpenLead?: (leadId: string) => void; onAnswered: (leadId: string) => void }> = ({ onOpenLead, onAnswered }) => {
  const [data, setData] = useState<SentEmailsAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('all');
  const [shown, setShown] = useState(AT_ONCE);
  const isVisible = useDocumentVisibility();

  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    const load = () => apiClient.get<SentEmailsAnswer>('/api/outreach/sent-emails')
      .then((answer) => { if (!cancelled) { setData(answer); setError(null); } })
      .catch((err) => { if (!cancelled) setError(err?.message || 'The sent emails could not be loaded.'); });
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [isVisible]);

  const numbers = data?.last30Days;
  const matching = (id: string) => {
    const results = FILTERS.find((item) => item.id === id)?.results;
    return (data?.emails || []).filter((email) => !results || results.includes(email.result));
  };
  const list = matching(filter);

  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div>
        <h2 className="flex items-center gap-2 text-base font-bold text-slate-900 dark:text-white"><MailCheck className="h-4 w-4 text-indigo-500" /> Sent emails</h2>
        <p className="mt-0.5 text-[13px] text-slate-600 dark:text-slate-400">
          What became of every email. "Arrived" means that their mail server took it. It can still be in the spam folder, and nobody can see that from outside.
        </p>
      </div>
      <Notice message={error} />
      {!data || !numbers ? !error && <p className="text-[13px] text-slate-600 dark:text-slate-400">Loading…</p> : (
        <>
          {data.limit?.waiting && <p role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-[13px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">{data.limit.waiting}</p>}
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {([
              ['Sent by the app', data.limit ? `${data.limit.sentToday} of ${data.limit.dailyLimit}` : '—', data.limit ? 'in the last 24 hours' : 'sending is not set up'],
              ['Businesses that answered', share(numbers.answered, numbers.businesses), numbers.answered ? `${numbers.answeredWell} did not say no, last 30 days` : 'last 30 days'],
              ['Emails that came back', share(numbers.cameBack, numbers.emails), 'last 30 days, keep it below 3%'],
              ['Marked as spam', share(numbers.complaints, numbers.byApp), `last 30 days, should be zero${numbers.unsubscribed ? ` (${numbers.unsubscribed} unsubscribed)` : ''}`],
            ] as const).map(([label, value, note]) => (
              <div key={label} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                <dt className="text-[12px] text-slate-600 dark:text-slate-400">{label}</dt>
                <dd className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">{value}</dd>
                <dd className="text-[12px] text-slate-600 dark:text-slate-400">{note}</dd>
              </div>
            ))}
          </dl>
          {data.emails.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-slate-600 dark:text-slate-300">
              <p className="font-semibold">No emails yet</p>
              <p className="mx-auto mt-1 max-w-lg">Approve a lead and press "Send email" in its window. It then shows up here. The test email to yourself does not count.</p>
            </div>
          ) : (
            <>
              <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
                {FILTERS.map(({ id, label }) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={filter === id}
                    onClick={() => { setFilter(id); setShown(AT_ONCE); }}
                    className={`rounded-full border px-3 py-1 text-[12px] font-semibold ${filter === id ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'}`}
                  >
                    {label} {matching(id).length}
                  </button>
                ))}
              </div>
              {list.length === 0 ? <p className="py-6 text-center text-[13px] text-slate-600 dark:text-slate-400">No email fits this choice.</p> : (
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                  {list.slice(0, shown).map((email) => {
                    const result = RESULTS[email.result];
                    const note = email.result === 'came_back' ? CAME_BACK[email.report || ''] : result.note;
                    return (
                      <li key={email.key} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                        <div className="min-w-0">
                          {email.leadName
                            ? <button type="button" onClick={() => onOpenLead?.(email.leadId)} className="text-left text-sm font-semibold text-indigo-700 hover:underline dark:text-indigo-300">{email.leadName}</button>
                            : <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">A lead that was deleted</p>}
                          <p className="break-words text-[12px] text-slate-600 dark:text-slate-400">
                            {[kindOf(email.touch), new Date(email.sentAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }), email.city, email.address].filter(Boolean).join(' · ')}
                          </p>
                          {note && <p className="mt-0.5 text-[12px] text-slate-600 dark:text-slate-400">{note}</p>}
                        </div>
                        <div className="flex flex-wrap items-center gap-3">
                          <span className={`rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${result.tone}`}>{result.text}</span>
                          {email.waiting && <button type="button" onClick={() => onAnswered(email.leadId)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800">Write down their answer</button>}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              {list.length > shown && <button type="button" onClick={() => setShown(shown + AT_ONCE)} className="text-[13px] font-semibold text-indigo-700 hover:underline dark:text-indigo-300">Show more ({list.length - shown})</button>}
            </>
          )}
        </>
      )}
    </section>
  );
};
