import React, { useEffect, useState } from 'react';
import { Eye, FileText } from 'lucide-react';
import type { LeadPage } from '../../../server/services/proof/leadPages';
import { apiClient } from '../../lib/apiClient';
import { statusLabel } from '../../lib/labels';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';
import { Notice } from './Notice';

const LINK = 'text-[12px] font-semibold text-indigo-700 hover:underline dark:text-indigo-300';

/** What the business did, from the strongest sign of interest to the weakest. */
function interest(page: LeadPage): { text: string; tone: string } {
  if (page.wantsToBook) return { text: 'Tried to book', tone: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' };
  if (page.messages > 0) return { text: `Wrote ${page.messages} ${page.messages === 1 ? 'message' : 'messages'} to the demo`, tone: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' };
  if (page.views > 0) return { text: `Opened ${page.views === 1 ? 'once' : `${page.views} times`}`, tone: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300' };
  return { text: page.contacted ? 'Not opened yet' : 'Not sent yet', tone: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' };
}

/** Who opened the page from the email. That is the first sign of interest, long before an answer. */
export const LeadPages: React.FC<{ onOpenLead?: (leadId: string) => void }> = ({ onOpenLead }) => {
  const [pages, setPages] = useState<LeadPage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const isVisible = useDocumentVisibility();

  const load = () => apiClient.get<{ pages: LeadPage[] }>('/api/pages')
    .then((answer) => { setPages(answer.pages); setError(null); })
    .catch((err) => setError(err?.message || 'The pages could not be loaded.'));

  const takeDown = async (page: LeadPage) => {
    if (!window.confirm(`Take down the page for ${page.name}? ${page.contacted ? 'The link in the email that you sent' : 'Its link'} then shows "Not found".`)) return;
    setBusy(page.leadId);
    try {
      await apiClient.post(`/api/pages/${page.leadId}/take-down`, {});
      await load();
    } catch (err: any) {
      setError(err?.message || 'The page could not be taken down.');
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    if (!isVisible) return;
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, [isVisible]);

  const sent = (pages || []).filter((page) => page.contacted);
  const opened = sent.filter((page) => page.views > 0 || page.messages > 0);

  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div>
        <h2 className="flex items-center gap-2 text-base font-bold text-slate-900 dark:text-white"><Eye className="h-4 w-4 text-indigo-500" /> Who opened your page</h2>
        <p className="mt-0.5 text-[13px] text-slate-500">
          The first email to a hot lead links to a page with what we found and a demo chat. Somebody who opens it is interested, so write or call the same day.
        </p>
      </div>
      <Notice message={error} />
      {!pages ? !error && <p className="text-[13px] text-slate-500">Loading…</p> : pages.length === 0 ? (
        <div className="py-10 text-center text-[13px] text-slate-600 dark:text-slate-300">
          <FileText className="mx-auto mb-2 h-8 w-8 text-slate-400" />
          <p className="font-semibold">No pages yet</p>
          <p className="mx-auto mt-1 max-w-lg text-slate-500">
            The app makes them for hot leads when other people can open them. For that it needs a public address, which goes into the settings file as PUBLIC_BASE_URL. Set a password for the app first: APP_PASSWORD in the same file.
          </p>
        </div>
      ) : (
        <>
          <p className="text-[13px] text-slate-600 dark:text-slate-300">
            {sent.length === 0 ? 'None of these pages was sent yet.' : `${opened.length} of ${sent.length} businesses that got a link opened it (${Math.round((opened.length / sent.length) * 100)}%).`}
          </p>
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
            {pages.map((page) => {
              const sign = interest(page);
              return (
                <li key={page.leadId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <button type="button" onClick={() => onOpenLead?.(page.leadId)} className="text-left text-sm font-semibold text-indigo-700 hover:underline dark:text-indigo-300">{page.name}</button>
                    <p className="text-[12px] text-slate-500">
                      {page.city} · {statusLabel(page.status)}{page.lastSeenAt && ` · last visit ${new Date(page.lastSeenAt).toLocaleString()}`}
                    </p>
                    {page.writeAgain && <p className="mt-0.5 text-[12px] font-semibold text-amber-700 dark:text-amber-300">Looked at least two days ago and did not write. Send one short message.</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className={`rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${sign.tone}`}>{sign.text}</span>
                    {page.pageSlug && <a className={LINK} href={`/proof/${page.pageSlug}?preview`} target="_blank" rel="noreferrer">See the page</a>}
                    {page.demoSlug && <a className={LINK} href={`/demo/${page.demoSlug}?preview`} target="_blank" rel="noreferrer">Try the demo</a>}
                    {page.pageSlug || page.demoSlug
                      ? <button type="button" onClick={() => void takeDown(page)} disabled={busy === page.leadId} className="text-[12px] font-semibold text-rose-700 hover:underline disabled:opacity-50 dark:text-rose-300">Take down</button>
                      : <span className="text-[12px] text-slate-500">Not online any more</span>}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
};
