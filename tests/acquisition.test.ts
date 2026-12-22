import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { db } from '../server/db/database';
import { leadsRouter } from '../server/routes/leads';
import { outreachRouter } from '../server/routes/outreach';
import { authRouter } from '../server/routes/auth';
import { requireAdminAuth, requireAppAccess } from '../server/middleware/auth';
import { processInboundReply, classifyInboundMessage } from '../agents/replyClassifier';
import { checkLeadSuppression, clearSuppressionStoreForTesting } from '../server/services/outreach/suppressionAndOutcomeStore';
import { verifiedEmail, emailEvidence, validationState, providerVerdict, reviewableEmail } from '../src/lib/emailEvidence';
import { operational } from '../lib/telemetry/operationalLead';
import { compareCandidates } from '../orchestrator/candidateDiscovery';

export async function testAcquisition() {
  const suffix = randomUUID();
  const email = 'intake@' + suffix + '.example.org';
  const now = new Date().toISOString();
  const site = 'https://' + suffix + '.example.org';
  const raw: any = { name: 'Fixture Plumbing', city: 'Dallas', website: site, placeId: suffix, category: 'Plumber',
    address: 'Dallas, Texas', phone: '', commercialEligibility: 'eligible', verificationStatus: 'directory_verified',
    contactVerification: {email: 'provider_verified'} };
  const record: any = { email, provider: 'zerobounce', status: 'completed', emailStatus: 'valid', observedAt: now, evidence: [] };
  const enrichment: any = { detectedEmail: email.toUpperCase(), contactResearch: [record] };
  assert.equal(verifiedEmail(raw, enrichment), email);
  for (const status of ['invalid', 'do_not_mail', 'spamtrap', 'abuse', 'disposable']) {
    assert.equal(providerVerdict(status), 'invalid');
    assert.equal(validationState({...record, emailStatus: 'unknown', evidence: ['Email validation returned status: ' + status + '.']}), 'invalid');
  }
  for (const change of [{emailStatus:'unknown'}, {rawStatus:'catch-all'}, {expiresAt:'2020-01-01'},
    {status:'failed'}, {subStatus:'disposable'}]) {
    assert.equal(verifiedEmail(raw, {...enrichment,contactResearch:[record, {...record,...change}]}), null);
  }
  assert.equal(validationState({...record,observedAt:'2020-01-01'}),'expired');
  assert.equal(verifiedEmail({...raw, contactVerification:{email:'operator_verified'}}, enrichment), null);
  assert.equal(verifiedEmail(raw, {...enrichment,detectedEmail:'other@' + suffix + '.example.org'}), null);
  assert.equal(emailEvidence({...raw,website:'https://other.example.org'}, enrichment).state, 'domain_mismatch');
  assert.equal(operational({id:'lead_calib_5',raw} as any), false);
  assert.deepEqual([raw, {...raw,placeId:'zz'}].sort(compareCandidates), [{...raw,placeId:'zz'},raw].sort(compareCandidates));

  const run: any = { id: 'run_test_' + suffix, category:'Plumber', city:'Dallas', country:'US', mode:'reviews',
    minQualifyingScore:45, researchOnly:true, limit:2, startedAt:now, totalLeadsFound:1, leadsProcessed:1, disagreementsCount:0, status:'completed' };
  await db.createRun(run);
  assert.equal((await db.getRun(run.id))?.minQualifyingScore, 45);
  assert.equal((await db.getRun(run.id))?.researchOnly, true);
  const id = 'lead_test_' + suffix;
  await db.createLead({id,runId:run.id,raw,enrichment,status:'verification_required',createdAt:now,updatedAt:now,
    mode:'reviews', moneyScore:51, painScore:68, contactStrategy:{recommendedChannel:'email'}, signalHarvest:{signals:[]}} as any);
  const [listed] = await db.listLeads(run.id);
  assert.deepEqual(listed, await db.getLead(id));
  assert.equal(listed.contactStrategy?.recommendedChannel, 'email');
  assert.equal(listed.painScore,68);
  assert.equal((await db.getProtectedPlaceIds('2020-01-01')).has(suffix), false);
  const original = [process.env.APP_ACCESS_TOKEN,process.env.ADMIN_TOKEN];
  process.env.APP_ACCESS_TOKEN = 'app-' + suffix;
  process.env.ADMIN_TOKEN = 'admin+/=' + suffix;
  const app = express();
  app.use(express.json());
  app.use('/auth',authRouter);
  app.use(requireAppAccess,requireAdminAuth,leadsRouter,outreachRouter);
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base = 'http://127.0.0.1:' + (server.address() as any).port;
  let cookie = '';
  const post = (route:string, body = {}) => fetch(base + '/leads/' + id + '/' + route,
    {method:'POST', headers:{cookie,'Content-Type':'application/json'},body:JSON.stringify(body)});
  try {
    assert.equal((await fetch(base+'/leads')).status,401);
    assert.equal((await fetch(base+'/leads',{headers:{cookie:'prospera_app=%'}})).status,401);
    const login = await fetch(base+'/auth/session', { method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({appToken:process.env.APP_ACCESS_TOKEN, adminToken:process.env.ADMIN_TOKEN}) });
    assert.equal(login.status,200);
    cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    assert.equal((await post('queue-review')).status,409);
    const evidence = {role:'Dispatcher', confirmed:true, observation:'Your service page lists a number for after-hours calls.',sourceUrl:site+'/service'};
    assert.equal((await post('queue-review',{...evidence,sourceUrl:'http://localhost'})).status,409);
    const queued = await (await post('queue-review',evidence)).json();
    assert.equal(queued.status,'awaiting_approval',JSON.stringify(queued));
    assert.equal(reviewableEmail(queued),email);
    assert.equal(queued.draft.sequence.touch2.message,'');
    assert.equal((await post('approve')).status,200);
    assert.equal((await post('edit-draft')).status,409);
    await db.recordOutreachConsent('email:'+email,'email','controlled fixture');
    const simulated = await (await post('send')).json();
    assert.equal(simulated.simulation,true);
    assert.equal((await db.getLead(id))?.status,'approved');
    assert.equal((await db.listOutreachAttemptsForLead(id)).length,0);
    await db.transitionLeadStatus(id,'approved','sent');
    const reply = await processInboundReply({leadId:id,senderContact:email.toUpperCase(),messageText:'No thanks'});
    assert.equal(reply.status,'suppressed');
    assert.equal((await db.getLead(id))?.status,'sent');
    clearSuppressionStoreForTesting();
    assert.ok((await db.getOutreachControl('email:'+email))?.suppressed);
    assert.ok((await checkLeadSuppression({...listed,id:'different', raw:{...raw, website:site+'/staff'}})).isSuppressed);
    const unmatched = 'unknown-' + email;
    await processInboundReply({senderContact:unmatched,messageText:'STOP'});
    assert.ok((await db.getOutreachControl('email:'+unmatched))?.suppressed);
    assert.equal((await classifyInboundMessage('Can your team stop missed calls?')).category,'question');
    assert.equal((await classifyInboundMessage('We already have a demo lined up elsewhere')).category,'not_interested');
    assert.equal((await classifyInboundMessage('Interested, follow up next quarter')).category,'not_now');
    assert.equal((await classifyInboundMessage('Interested\n> Reply STOP to unsubscribe')).category,'interested');
  } finally {
    server.close();
    for (const [i,name] of ['APP_ACCESS_TOKEN','ADMIN_TOKEN'].entries()) {
      if (original[i]) process.env[name]=original[i]; else delete process.env[name];
    }
  }
}
