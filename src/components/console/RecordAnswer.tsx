import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Loader2, PencilLine, Search } from 'lucide-react';
import { apiClient, LEAD_WORK_TIMEOUT_MS } from '../../lib/apiClient';
import { statusLabel } from '../../lib/labels';
import type { InboundReply, LeadRecord, ReplyCategory } from '../../types';

type ContactedLead = { leadId: string; name: string; city: string; status: string; channel: string; contact: string; at: string };

/** What the user can choose, and what happens then. */
const ANSWERS: { category: ReplyCategory; label: string; then: string }[] = [
  { category: 'interested', label: 'They are interested', then: 'The follow-ups stop. Answer within an hour if you can.' },
  { category: 'question', label: 'They have a question', then: 'The follow-ups stop. The question waits in the list below.' },
  { category: 'not_now', label: 'Not now, maybe later', then: 'The follow-ups stop. The answer waits in the list below, so that you can agree on a date.' },
  { category: 'referral', label: 'They named somebody else', then: 'The follow-ups stop. Write to the other person yourself.' },
  { category: 'wrong_person', label: 'Wrong person', then: 'The follow-ups stop. Ask who is the right person.' },
  { category: 'not_interested', label: 'Not interested', then: 'This business is never contacted again.' },
  { category: 'unsubscribe', label: 'They asked you to stop', then: 'This business is never contacted again.' },
  { category: 'auto_reply', label: 'Automatic reply, for example a holiday', then: 'This is no answer yet. The next follow-up waits at least a week.' },
  { category: 'bounce_notification', label: 'The email came back', then: 'The address is never used again, and the app looks for another one. This can take a few minutes.' },
];

const FIELD = 'w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[13px] text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200';
const LABEL = 'mb-1 block text-[12px] font-bold text-slate-700 dark:text-slate-300';

/** The app does not read the mailbox, so the user writes down who answered and what they meant. */
export const RecordAnswer: React.FC<{ leadId?: string | null; onSaved: () => void }> = ({ leadId, onSaved }) => {
  const [leads, setLeads] = useState<ContactedLead[] | null>(null);
  const [search, setSearch] = useState('');
  const [chosenId, setChosenId] = useState<string | null>(leadId || null);
  const [category, setCategory] = useState<ReplyCategory | ''>('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const load = async () => {
    try {
      setLeads((await apiClient.get<{ leads: ContactedLead[] }>('/api/replies/leads')).leads);
    } catch (err: any) {
      setError(err?.message || 'The businesses could not be loaded.');
    }
  };
  useEffect(() => { void load(); }, []);

  const chosen = leads?.find((lead) => lead.leadId === chosenId);
  const answer = ANSWERS.find((item) => item.category === category);
  const matches = useMemo(() => {
    const words = search.trim().toLowerCase();
    return (leads || []).filter((lead) => `${lead.name} ${lead.city} ${lead.contact}`.toLowerCase().includes(words)).slice(0, 6);
  }, [leads, search]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!chosen || !answer) return;
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const { lead } = await apiClient.post<{ reply: InboundReply; lead: LeadRecord }>('/api/replies', {
        leadId: chosen.leadId, category: answer.category, messageText: text.trim() || undefined,
      }, { timeoutMs: LEAD_WORK_TIMEOUT_MS });
      setSaved(answer.category === 'bounce_notification'
        ? `Saved. ${chosen.contact} is not used again, and ${chosen.name} is now under “${statusLabel(lead.status)}”.`
        : `Saved for ${chosen.name}. ${answer.then}`);
      setChosenId(null);
      setCategory('');
      setText('');
      setSearch('');
      await load();
      onSaved();
    } catch (err: any) {
      setError(err?.message || 'This could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div>
        <h2 className="flex items-center gap-2 text-base font-bold text-slate-900 dark:text-white">
          <PencilLine className="h-4 w-4 text-indigo-500" /> Somebody answered?
        </h2>
        <p className="mt-0.5 text-[13px] text-slate-500">
          Answers by email arrive in your own mailbox. Write them down here, so that the follow-ups stop and nothing is forgotten.
        </p>
      </div>

      {error && <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-[13px] text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">{error}</p>}
      {saved && <p role="status" className="flex items-start gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-[13px] text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{saved}</p>}

      {!leads ? !error && <p className="text-[13px] text-slate-500">Loading…</p> : leads.length === 0 ? (
        <p className="rounded-xl bg-slate-50 px-3 py-2.5 text-[13px] text-slate-600 dark:bg-slate-950 dark:text-slate-300">
          You have not contacted a business yet, or all of them already said no. After you marked an email as sent, the business shows up here.
        </p>
      ) : (
        <form onSubmit={save} className="grid gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="answer-business" className={LABEL}>Which business?</label>
            {chosen ? (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50/60 px-3 py-2 text-[13px] dark:border-indigo-800 dark:bg-indigo-950/40">
                <span className="min-w-0 text-slate-800 dark:text-slate-100">
                  <strong className="block truncate">{chosen.name}</strong>
                  <span className="block truncate text-[12px] text-slate-500">{chosen.city} · {chosen.contact}</span>
                </span>
                <button type="button" onClick={() => setChosenId(null)} className="shrink-0 text-[12px] font-semibold text-indigo-700 hover:underline dark:text-indigo-300">Change</button>
              </div>
            ) : (
              <>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                  <input id="answer-business" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, city or email address" autoComplete="off" className={`${FIELD} pl-9`} />
                </div>
                <ul className="mt-1.5 divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                  {matches.length === 0 && <li className="px-3 py-2 text-[12px] text-slate-500">No contacted business matches this.</li>}
                  {matches.map((lead) => (
                    <li key={lead.leadId}>
                      <button type="button" onClick={() => setChosenId(lead.leadId)} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[13px] hover:bg-slate-50 dark:hover:bg-slate-800/60">
                        <span className="min-w-0 truncate"><strong className="font-semibold text-slate-800 dark:text-slate-100">{lead.name}</strong> <span className="text-slate-500">· {lead.city}</span></span>
                        <span className="shrink-0 text-[12px] text-slate-500">{new Date(lead.at).toLocaleDateString()}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>

          <div className="space-y-3">
            <div>
              <label htmlFor="answer-meaning" className={LABEL}>What did they say?</label>
              <select id="answer-meaning" required value={category} onChange={(e) => setCategory(e.target.value as ReplyCategory)} className={FIELD}>
                <option value="" disabled>Choose one</option>
                {ANSWERS.map((item) => <option key={item.category} value={item.category}>{item.label}</option>)}
              </select>
              {answer && <p className="mt-1 text-[12px] text-slate-500">{answer.then}</p>}
            </div>
            <div>
              <label htmlFor="answer-text" className={LABEL}>Their words (optional)</label>
              <textarea id="answer-text" rows={3} maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste the answer, so that you have it at hand" className={FIELD} />
            </div>
            <div className="flex justify-end">
              <button type="submit" disabled={busy || !chosen || !answer} className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-[13px] font-bold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-50">
                {busy && <Loader2 className="h-4 w-4 animate-spin" />} {busy ? (category === 'bounce_notification' ? 'Looking for another address…' : 'Saving…') : 'Save'}
              </button>
            </div>
          </div>
        </form>
      )}
    </section>
  );
};
