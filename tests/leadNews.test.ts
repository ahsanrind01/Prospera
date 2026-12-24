import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { db } from '../server/db/database';
import { leadsRouter } from '../server/routes/leads';
import type { LeadRecord } from '../src/types';

/** The screens ask every few seconds what is new. They must get only that, and always the newest version of it. */
export async function testLeadNews() {
  const runId = `run_news_${Date.now()}`;
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  await db.createRun({ id: runId, category: 'Plumber', city: 'Austin, TX', country: 'United States', mode: 'reviews', limit: 5, status: 'completed', totalLeadsFound: 2, leadsProcessed: 2, startedAt: ago(90) } as any);
  const save = (name: string, updatedAt: string) => db.createLead({ id: `${runId}_${name}`, runId, status: 'scored', raw: { placeId: `${runId}_${name}`, name }, createdAt: updatedAt, updatedAt } as unknown as LeadRecord);

  const server = express().use(leadsRouter).listen(0);
  const news = async (since: string) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/leads?since=${encodeURIComponent(since)}`);
    const { items, total, next } = await response.json() as { items: LeadRecord[]; total: number; next: string };
    return { items: items.filter((lead) => lead.runId === runId), total, next };
  };

  try {
    const { total } = await news('');
    const old = await save('old', ago(60));
    const fresh = await save('fresh', ago(0));
    const everything = await news('');
    assert.deepEqual(everything.items.map((lead) => lead.id).sort(), [fresh.id, old.id].sort(), 'the first question gets every lead');
    assert.equal(everything.total, total + 2);

    const since = everything.next;
    assert.ok(since < ago(0), 'the next question goes back a little, so that nothing falls between two questions');
    const second = await news(since);
    assert.deepEqual([second.items.map((lead) => lead.id), second.total], [[fresh.id], total + 2], 'later only the changed leads come, with the number of all leads');

    await db.updateLead(old.id, { finalScore: 77 });
    const changed = (await news(since)).items.find((lead) => lead.id === old.id);
    assert.equal(changed?.finalScore, 77, 'a changed lead comes again, in its new version');
  } finally {
    server.close();
  }
}
