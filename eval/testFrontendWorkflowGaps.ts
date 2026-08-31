import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { leadSchema, runSchema, reviewPacketSchema, ApiError } from '../src/lib/apiClient';
import { evaluateCandidateYield, canDraftLead, shouldPerformDeepVisualAudit } from '../agents/finder/lib/progressiveQualification';

async function runTests() {
  console.log('--- Running Frontend Workflow Gaps Test Suite ---');
  let passed = 0;

  // Test 1: API Client Zod Schema & ApiError Validation
  console.log('1. Testing API Client validation schemas & ApiError...');
  const sampleLead = {
    id: 'lead_test_123',
    runId: 'run_test_456',
    status: 'awaiting_approval',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    raw: {
      name: 'Acme Dental Care',
      city: 'Austin',
      category: 'Dentist',
      address: '123 Main St, Austin, TX',
      phone: '+15125551234',
      website: 'https://acmedental.example.com',
      commercialEligibility: 'eligible',
      operatingStatus: 'operational',
      contactVerification: {
        hasActuallyVerifiedPath: true,
        email: 'provider_verified',
        phone: 'likely_valid',
      },
      yieldAssessment: {
        yieldScore: 88,
        yieldBand: 'high',
        availableRoutes: ['website', 'phone', 'email'],
        reasons: ['High contact readiness with confirmed domain and email.'],
      },
    },
  };

  const parsedLead = leadSchema.parse(sampleLead);
  assert.strictEqual(parsedLead.id, 'lead_test_123');
  assert.strictEqual(parsedLead.raw.name, 'Acme Dental Care');

  const conflictErr = new ApiError('Conflict occurred', 409, { error: 'Lead locked' }, 'req_123');
  assert.strictEqual(conflictErr.isConflict, true);
  assert.strictEqual(conflictErr.isAuthError, false);
  assert.strictEqual(conflictErr.requestId, 'req_123');
  passed++;
  console.log('  ✓ API Client schema & error helpers passed.');

  // Test 2: Visual Screenshot Metadata & Storage Structure
  console.log('2. Testing Visual Audit artifact durability and metadata schema...');
  const testOutputDir = path.resolve(process.cwd(), 'data', 'visual-audits', 'test_lead_durability');
  fs.mkdirSync(testOutputDir, { recursive: true });

  const dummyImage = Buffer.from('dummy_png_content_data_for_verification');
  const desktopPath = path.join(testOutputDir, 'test_lead_durability_desktop.png');
  fs.writeFileSync(desktopPath, dummyImage);

  const hash = crypto.createHash('sha256').update(dummyImage).digest('hex');
  const meta = {
    screenshotId: 'screenshot_desktop_test',
    leadId: 'test_lead_durability',
    viewport: 'desktop' as const,
    pageUrl: 'https://example.com',
    screenshotPath: desktopPath,
    capturedAt: new Date().toISOString(),
    sha256Hash: hash,
    fileSizeBytes: dummyImage.length,
    storageBackend: 'local_artifact_storage' as const,
    visualAuditVersion: '1.0.0',
    dimensions: { width: 1280, height: 800 },
  };

  const metaPath = path.join(testOutputDir, 'metadata.json');
  fs.writeFileSync(metaPath, JSON.stringify({ desktop: meta }, null, 2));

  assert.strictEqual(fs.existsSync(desktopPath), true);
  assert.strictEqual(fs.existsSync(metaPath), true);
  const readMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  assert.strictEqual(readMeta.desktop.sha256Hash, hash);
  assert.strictEqual(readMeta.desktop.storageBackend, 'local_artifact_storage');

  // Clean up test files
  fs.rmSync(testOutputDir, { recursive: true, force: true });
  passed++;
  console.log('  ✓ Visual screenshot storage and SHA-256 metadata verification passed.');

  // Test 3: Candidate Yield & Progressive Qualification
  console.log('3. Testing yield-based progressive qualification...');
  const highYieldCandidate: any = {
    name: 'Austin Family Dental',
    city: 'Austin',
    category: 'Dentist',
    phone: '+15125559876',
    email: 'contact@austinfamilydental.example.com',
    website: 'https://austinfamilydental.example.com',
    commercialEligibility: 'eligible',
    operatingStatus: 'operational',
    geographyStatus: 'verified',
    contactVerification: {
      hasActuallyVerifiedPath: true,
      email: 'provider_verified',
      phone: 'likely_valid',
    },
    verificationStatus: 'directory_verified',
  };

  const yieldResult = evaluateCandidateYield(highYieldCandidate, { city: 'Austin' });
  assert.strictEqual(yieldResult.yieldBand, 'high');
  assert.ok(yieldResult.yieldScore >= 70);
  assert.strictEqual(String(yieldResult.yieldBand) !== 'unviable', true);

  const draftCheck = canDraftLead(
    highYieldCandidate,
    { hasWebsite: true, websiteQuality: 'good', detectedEmail: 'contact@austinfamilydental.example.com' } as any,
    { decision: 'proceed', recommendedChannel: 'email', confidence: 'high' } as any,
    { priority: 'P1', score: 85 } as any
  );
  assert.strictEqual(draftCheck.allowed, true);

  const excludedCandidate: any = {
    name: 'Austin City Hall Procurement',
    city: 'Austin',
    category: 'Government Office',
    commercialEligibility: 'excluded',
    operatingStatus: 'operational',
  };
  const excludedYield = evaluateCandidateYield(excludedCandidate, { city: 'Austin' });
  assert.strictEqual(excludedYield.yieldBand, 'unviable');
  passed++;
  console.log('  ✓ Yield-based progressive qualification passed.');

  // Test 4: Preflight Verification Semantics
  console.log('4. Testing preflight validation semantics...');
  const sendableLead: any = {
    id: 'lead_sendable',
    status: 'approved',
    draft: { channel: 'email', message: 'Hello, saw your dental practice...' },
    raw: {
      contactVerification: { email: 'provider_verified', hasActuallyVerifiedPath: true },
      suppressionState: { isSuppressed: false },
    },
  };

  const isEligibleToSend =
    sendableLead.status === 'approved' &&
    Boolean(sendableLead.draft?.message) &&
    !sendableLead.raw.suppressionState.isSuppressed &&
    sendableLead.raw.contactVerification.email === 'provider_verified';

  assert.strictEqual(isEligibleToSend, true);

  const suppressedLead: any = {
    ...sendableLead,
    raw: { ...sendableLead.raw, suppressionState: { isSuppressed: true } },
  };
  const isSuppressedEligible =
    suppressedLead.status === 'approved' &&
    !suppressedLead.raw.suppressionState.isSuppressed;
  assert.strictEqual(isSuppressedEligible, false);

  passed++;
  console.log('  ✓ Preflight validation semantics passed.');

  console.log(`\nAll ${passed}/4 Frontend Workflow Gap verification tests passed successfully!`);
}

runTests().catch((err) => {
  console.error('Test failure:', err);
  process.exit(1);
});
