import assert from 'node:assert/strict';
import { db } from '../server/db/database';
import { buildDemoAgent } from '../server/services/proof/demoAgentBuilder';

const lead = await db.createLead({ id: `lead_demo_eval_${Date.now()}`, runId: 'run_demo_eval', status: 'scored', raw: { placeId: `place_demo_eval_${Date.now()}`, name: 'Demo Clinic', category: 'Clinic', city: 'Lahore', address: 'Lahore', phone: '', website: null, serviceOfferings: ['Consultation'] }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
const demo = await buildDemoAgent({ leadId: lead.id, expiresInDays: 1 });
assert.equal((await db.listClients()).some((client) => client.id === demo.demoClientId), false);
assert.ok((await db.getClientServices(demo.demoClientId)).every((service) => service.price === null));
console.log('testDemoIsolation passed');
