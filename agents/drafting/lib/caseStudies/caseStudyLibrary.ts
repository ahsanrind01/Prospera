import { db } from '../../../../server/db/database';
import { CaseStudySnippet } from '../../../../src/types';
import { logger } from '../../../../lib/core/logger';
import { getClientProductMetrics } from '../../../../server/services/conversation/metrics';

/**
 * Case Study Library: Generates and retrieves verified, anonymised metric sentences
 * for cold outreach personalization and social proof.
 */

export async function proposeSnippetsFromMetrics(input?: { clientId?: string; from?: string; to?: string }): Promise<CaseStudySnippet[]> {
  const clients = await db.listClients({ status: 'active', includeDemo: false });
  const proposed: CaseStudySnippet[] = [];
  const now = new Date();
  const windowStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const windowEnd = now.toISOString();

  for (const client of clients) {
    if (input?.clientId && input.clientId !== client.id) continue;
    const from = input?.from || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const to = input?.to || new Date().toISOString();
    const metrics = await getClientProductMetrics({ clientId: client.id, from, to });
    const anonymisedLabel = `a ${client.category.toLowerCase()} in ${client.city}`;
    const metricSentence = `${anonymisedLabel} handled ${metrics.conversations} enquiries and confirmed ${metrics.bookingsConfirmed} bookings during the reporting window.`;

    const existing = await db.listCaseStudySnippets({ category: client.category, city: client.city });
    if (existing.length === 0) {
      const record = await db.createCaseStudySnippet(client.id, {
        clientId: client.id,
        category: client.category,
        city: client.city,
        anonymisedLabel,
        metricSentence,
        windowStart: from,
        windowEnd: to,
        approvedBy: null,
        approvedAt: null,
        isActive: false, // Requires operator approval
      });
      proposed.push(record);
    }
  }

  logger.info({ proposedCount: proposed.length }, 'Generated candidate case study snippets');
  return proposed;
}

export async function getSnippetForCategory(category: string, city?: string): Promise<CaseStudySnippet | null> {
  const activeSnippets = await db.listCaseStudySnippets({ category, city, activeOnly: true });
  if (activeSnippets.length > 0) {
    return activeSnippets[0];
  }

  // Fallback to category only
  const categoryOnly = await db.listCaseStudySnippets({ category, activeOnly: true });
  if (categoryOnly.length > 0) {
    return categoryOnly[0];
  }

  return null;
}

export async function approveCaseStudySnippet(id: string, approvedBy: string): Promise<CaseStudySnippet | null> {
  const now = new Date().toISOString();
  return await db.updateCaseStudySnippet(id, {
    isActive: true,
    approvedBy,
    approvedAt: now,
  });
}

export async function toggleCaseStudySnippet(id: string, isActive: boolean): Promise<CaseStudySnippet | null> {
  if (isActive) throw new Error('Activating a case-study snippet requires approvedBy through the approval endpoint.');
  return await db.updateCaseStudySnippet(id, { isActive });
}
