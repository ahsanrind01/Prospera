import assert from 'node:assert/strict';
import { db } from '../server/db/database';

export async function testTenantIsolation() {
  console.log('Testing Strict Multi-Tenant Data Isolation Invariants...');

  // Create Client A
  const clientA = await db.createClient({
    businessName: 'Karachi Dental Clinic',
    category: 'Dental',
    city: 'Karachi',
    country: 'Pakistan',
    timezone: 'Asia/Karachi',
    locale: 'ur-PK',
    status: 'active',
    planTier: 'A',
    monthlyFee: 5000,
    agentMode: 'assist',
    escalationPhone: '+923000000001',
    escalationEmail: null,
    sourceLeadId: null,
    notes: null,
    businessHours: { days: {}, timezone: 'Asia/Karachi' },
  });

  // Create Client B
  const clientB = await db.createClient({
    businessName: 'Lahore Auto Spa',
    category: 'Automotive',
    city: 'Lahore',
    country: 'Pakistan',
    timezone: 'Asia/Karachi',
    locale: 'ur-PK',
    status: 'active',
    planTier: 'B',
    monthlyFee: 10000,
    agentMode: 'auto',
    escalationPhone: '+923000000002',
    escalationEmail: null,
    sourceLeadId: null,
    notes: null,
    businessHours: { days: {}, timezone: 'Asia/Karachi' },
  });

  // 1. Create service under Client A
  const svcA = await db.createClientService(clientA.id, {
    name: 'Teeth Whitening',
    description: null,
    durationMinutes: 60,
    price: 12000,
    currency: 'PKR',
    depositRequired: null,
    isActive: true,
    sortOrder: 1,
  });

  // 2. Verify Client B cannot access Client A's service
  const crossReadSvc = await db.getClientService(clientB.id, svcA.id);
  assert.equal(crossReadSvc, null, 'Client B must NOT be able to read Client A service');

  const clientBServices = await db.getClientServices(clientB.id);
  assert.equal(clientBServices.length, 0, 'Client B service list must not contain Client A services');

  // 3. Create knowledge under Client A
  const kbA = await db.createClientKnowledge(clientA.id, {
    kind: 'policy',
    title: 'Dental Cancellation Policy',
    body: '24 hours cancellation notice required.',
    language: 'ur',
    isActive: true,
    sourceType: 'operator',
    structured: null,
    embedding: null,
    embeddingModel: null,
    updatedBy: null,
  });

  // Verify Client B cannot access Client A's knowledge
  const crossReadKb = await db.getClientKnowledge(clientB.id, kbA.id);
  assert.equal(crossReadKb, null, 'Client B must NOT be able to read Client A knowledge');

  // 4. Create conversation under Client A
  const convA = await db.createConversation(clientA.id, {
    channelId: 'chan_mock_1',
    platform: 'whatsapp',
    customerExternalId: '923111111111',
    customerName: 'Ahmad Khan',
    customerPhone: '923111111111',
    locale: 'ur-PK',
    state: 'new',
    detectedIntent: 'inquiry',
    assignedTo: null,
    firstInboundAt: new Date().toISOString(),
    firstResponseAt: null,
    lastInboundAt: new Date().toISOString(),
    lastOutboundAt: null,
    humanTakeoverAt: null,
    serviceWindowExpiresAt: new Date(Date.now() + 86400000).toISOString(),
    closedAt: null,
  });

  // Verify Client B cannot access Client A's conversation
  const crossReadConv = await db.getConversation(clientB.id, convA.id);
  assert.equal(crossReadConv, null, 'Client B must NOT be able to access Client A conversation');

  const clientBConvs = await db.listConversations(clientB.id);
  assert.equal(clientBConvs.length, 0, 'Client B conversation list must be isolated');

  console.log(' Strict Multi-Tenant Data Isolation tests passed.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  testTenantIsolation().catch((err) => {
    console.error('Tenant isolation test failed:', err);
    process.exit(1);
  });
}
