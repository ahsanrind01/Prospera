import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { LeadRecord, LeadStatus, RunRecord } from '../src/types';
import { ADVANCED_FILTERS, DEFAULT_FILTERS, filterLeads, inStage, leadsByStage, NEEDS_YOU, searchToOpen, SERVICE_FILTERS, STAGE_COLUMNS, STAGE_FILTERS } from '../src/lib/boardFilters';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const day = (days: number) => new Date(NOW + days * 86_400_000).toISOString();
const lead = (id: string, status: LeadStatus, more: any = {}): LeadRecord => ({
  id, runId: 'run', status, createdAt: day(-1), updatedAt: day(-1), ...more,
  raw: { name: `Shop ${id}`, category: 'Plumber', city: 'Austin', address: '1 Test St', ...more.raw },
}) as LeadRecord;

export async function testBoardFilters(): Promise<void> {
  // 1. Every status that a lead can have stands in exactly one column, and one filter option reaches it.
  const source = readFileSync(new URL('../src/types.ts', import.meta.url), 'utf8');
  const statuses = [...source.slice(source.indexOf('export type LeadStatus ='), source.indexOf(';', source.indexOf('export type LeadStatus ='))).matchAll(/'(\w+)'/g)].map((match) => match[1] as LeadStatus);
  assert.ok(statuses.length > 20 && statuses.includes('not_interested'));
  for (const status of statuses) {
    assert.equal(STAGE_COLUMNS.filter((column) => column.statuses.includes(status)).length, 1, `${status} stands in one column`);
    assert.ok(STAGE_FILTERS.some((option) => option.value !== 'all' && inStage(status, option.value)), `a filter option finds "${status}"`);
  }

  // 1b. The Summary counts every lead exactly once, so its numbers add up to the total. Empty stages are not shown.
  const oneOfEach = leadsByStage(statuses.map((status) => lead(status, status)));
  assert.equal(oneOfEach.reduce((sum, stage) => sum + stage.count, 0), statuses.length);
  assert.deepEqual(leadsByStage([lead('a', 'rejected'), lead('b', 'awaiting_approval'), lead('c', 'rejected')]), [
    { stage: 'awaiting_approval', label: 'Message to approve', count: 1 }, { stage: 'rejected', label: 'Not a fit', count: 2 },
  ]);

  // 2. "Needs you" holds all that waits for the user, not only the emails to approve.
  assert.deepEqual(['awaiting_approval', 'qualified_no_contact', 'verification_required'].map((status) => inStage(status as LeadStatus, NEEDS_YOU)), [true, true, true]);
  assert.equal(inStage('nurture', NEEDS_YOU), false);
  assert.equal(inStage('nurture', 'a stage from an old address bar'), true, 'an unknown stage hides nothing');

  // 3. The evidence filter uses the same words and limits as the lead window.
  const rated = [lead('strong', 'nurture', { scoring: { evidenceConfidence: 80, evidenceTier: 'verified' } }), lead('good', 'nurture', { scoring: { evidenceConfidence: 60, evidenceTier: 'supported' } }), lead('weak', 'nurture', { scoring: { evidenceConfidence: 20, evidenceTier: 'thin' } })];
  const names = (leads: LeadRecord[]) => leads.map((item) => item.id);
  assert.deepEqual(names(filterLeads(rated, { ...DEFAULT_FILTERS, evidence: 'thin' }, NOW)), ['weak']);
  assert.deepEqual(names(filterLeads(rated, { ...DEFAULT_FILTERS, evidence: 'supported' }, NOW)), ['good']);

  // 4. "Something new" ends when the change stops counting.
  const change = (expiresAt: string) => ({ signalHarvest: { harvestedAt: day(-1), signals: [{ kind: 'change', type: 'rating_drop', detail: 'The rating fell.', weight: 10, expiresAt }] } });
  const news = [lead('new', 'nurture', change(day(3))), lead('over', 'nurture', change(day(-3))), lead('none', 'nurture')];
  assert.deepEqual(names(filterLeads(news, { ...DEFAULT_FILTERS, newsOnly: true }, NOW)), ['new']);

  // 5. The text search also finds a lead by its address, phone number in any spelling and email address.
  const contact = [lead('a', 'nurture', { raw: { phone: '+1 (512) 555-0111', email: 'hello@shop-a.com' } }), lead('b', 'nurture', { raw: { name: 'Best Pipes', address: '9 Lake Road' } })];
  assert.deepEqual(['5125550111', 'HELLO@shop', 'lake', 'best pip', 'zzz'].map((text) => names(filterLeads(contact, { ...DEFAULT_FILTERS, text }, NOW)).join()), ['a', 'a', 'b', 'b', '']);

  // 6. With no filter every lead of the search is shown, and every hidden filter counts as "on".
  assert.equal(filterLeads([...rated, ...news], DEFAULT_FILTERS, NOW).length, 6);
  assert.equal(filterLeads([...rated, lead('other', 'nurture', { runId: 'run2' })], { ...DEFAULT_FILTERS, runId: 'run2' }, NOW).length, 1);
  assert.ok(ADVANCED_FILTERS.every((name) => name in DEFAULT_FILTERS));

  // 6b. Leads from other countries can be found together, so that the user can put them aside in one go.
  const places = [lead('us', 'nurture', { raw: { country: 'US' } }), lead('uk', 'nurture', { raw: { country: 'GB' } }), lead('dubai', 'nurture', { raw: { country: 'AE' } }), lead('unknown', 'nurture')];
  assert.deepEqual(['US', 'GB', 'other'].map((country) => names(filterLeads(places, { ...DEFAULT_FILTERS, country }, NOW)).join()), ['us', 'uk', 'dubai']);

  // 6c. The board opens with all leads, or with the search that runs now. A cancelled search hides what waits for the user.
  const runs = [{ id: 'cancelled', status: 'cancelled' }, { id: 'old', status: 'completed' }] as RunRecord[];
  assert.equal(searchToOpen(null, runs), 'all');
  assert.equal(searchToOpen('old', runs), 'old', 'a link to one search still works');
  assert.equal(searchToOpen('deleted', runs), 'all');
  assert.equal(searchToOpen(null, [{ id: 'now', status: 'running' } as RunRecord, ...runs]), 'now');
  assert.equal(searchToOpen('all', [{ id: 'now', status: 'running' } as RunRecord]), 'all');

  // 7. Every service has a filter, and every lead stands in exactly one of them.
  const mixed = [...news, lead('decided', 'nurture', { decisionSummary: { service: 'website' } })];
  assert.deepEqual(SERVICE_FILTERS.filter(({ value }) => value !== 'all').flatMap(({ value }) => names(filterLeads(mixed, { ...DEFAULT_FILTERS, service: value }, NOW))).sort(), names(mixed).sort());
}
