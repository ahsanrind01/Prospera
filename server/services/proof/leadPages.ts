import { wasContacted } from '../../../lib/leadEngine/leadStateMachine';
import type { LeadRecord } from '../../../src/types';
import { db } from '../../db/database';

/** What a business did with the page and the demo that were made for it. */
export interface LeadPage {
  leadId: string;
  name: string;
  city: string;
  status: LeadRecord['status'];
  /** It has the link. Before that, every visit is the user's own. */
  contacted: boolean;
  pageSlug: string | null;
  demoSlug: string | null;
  views: number;
  messages: number;
  wantsToBook: boolean;
  lastSeenAt: string | null;
  /** It looked two days ago or earlier, and since then nobody wrote: not the business, and not the user. */
  writeAgain: boolean;
  createdAt: string;
}

const TWO_DAYS = 48 * 60 * 60 * 1000;

/** One row for each lead with a page or a demo. Who looked last comes first. */
export async function listLeadPages(now = new Date()): Promise<LeadPage[]> {
  const [pages, demos, leads, attempts] = await Promise.all([db.listProofAssets(), db.listDemoAgents(), db.listLeads(), db.listOutreachAttempts()]);
  const latest = (a: string | null, b: string | null) => (a || '') > (b || '') ? a : b;
  const rows = new Map<string, LeadPage>();
  const rowOf = (item: { leadId: string; createdAt: string; viewCount: number; lastViewedAt: string | null }): LeadPage | null => {
    const lead = leads.find((candidate) => candidate.id === item.leadId);
    if (!lead) return null;
    const row = rows.get(lead.id) || {
      leadId: lead.id, name: lead.raw.name, city: lead.raw.city, status: lead.status, contacted: wasContacted(lead),
      pageSlug: null, demoSlug: null, views: 0, messages: 0, wantsToBook: false, lastSeenAt: null, writeAgain: false, createdAt: item.createdAt,
    };
    row.views += item.viewCount;
    row.lastSeenAt = latest(row.lastSeenAt, item.lastViewedAt);
    row.createdAt = latest(row.createdAt, item.createdAt)!;
    rows.set(lead.id, row);
    return row;
  };
  const isOpen = (item: { status: string; expiresAt: string }) => item.status === 'published' && item.expiresAt > now.toISOString();
  for (const page of pages) {
    const row = rowOf(page);
    if (row && isOpen(page)) row.pageSlug = page.slug;
  }
  for (const demo of demos) {
    const row = rowOf(demo);
    if (!row) continue;
    if (isOpen(demo)) row.demoSlug = demo.slug;
    row.messages += demo.messageCount;
    row.wantsToBook ||= demo.reachedBookingIntent;
  }
  for (const row of rows.values()) {
    const seenAt = Date.parse(row.lastSeenAt || '');
    row.writeAgain = ['sent', 'contacted'].includes(row.status) && row.messages === 0 && now.getTime() - seenAt >= TWO_DAYS
      && !attempts.some((attempt) => attempt.leadId === row.leadId && attempt.status !== 'failed' && Date.parse(String(attempt.createdAt)) > seenAt);
  }
  return [...rows.values()].sort((a, b) => (b.lastSeenAt || '').localeCompare(a.lastSeenAt || '') || b.createdAt.localeCompare(a.createdAt));
}

/** Takes the page and the demo of a lead off the web. The link in an email then shows "Not found". */
export async function takeDownPages(leadId: string): Promise<number> {
  const [pages, demos] = await Promise.all([db.listProofAssets(), db.listDemoAgents('published')]);
  const openPages = pages.filter((page) => page.leadId === leadId && page.status === 'published');
  const openDemos = demos.filter((demo) => demo.leadId === leadId);
  for (const page of openPages) await db.updateProofAsset(page.id, { status: 'revoked' });
  for (const demo of openDemos) await db.updateDemoAgent(demo.id, { status: 'expired' });
  return openPages.length + openDemos.length;
}
