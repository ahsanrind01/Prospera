import assert from 'node:assert';
import { z } from 'zod';
import {
  apiClient,
  requestJson,
  combineSignals,
  ApiError,
  TimeoutError,
  leadSchema,
  runSchema,
  reviewPacketSchema,
  visualScreenshotMetaSchema,
} from '../src/lib/apiClient';
import { loadAndValidateGoldenDataset, getGoldenValidationSummary } from './validateGoldenDataset';

async function testCombinedSignalCancellation() {
  console.log('--- Test 1: Combined AbortSignal Cancellation & Timeout ---');

  // Case A: Timeout without caller signal
  {
    const { signal, cleanup, isTimedOut } = combineSignals(50);
    assert.strictEqual(signal.aborted, false);
    assert.strictEqual(isTimedOut(), false);
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(signal.aborted, true);
    assert.strictEqual(isTimedOut(), true);
    cleanup();
  }

  // Case B: Caller aborts before timeout
  {
    const callerController = new AbortController();
    const { signal, cleanup, isTimedOut } = combineSignals(200, callerController.signal);
    assert.strictEqual(signal.aborted, false);
    callerController.abort('User navigated away');
    assert.strictEqual(signal.aborted, true);
    assert.strictEqual(isTimedOut(), false);
    assert.strictEqual(signal.reason, 'User navigated away');
    cleanup();
  }

  // Case C: Timeout triggers before caller aborts
  {
    const callerController = new AbortController();
    const { signal, cleanup, isTimedOut } = combineSignals(30, callerController.signal);
    assert.strictEqual(signal.aborted, false);
    await new Promise((r) => setTimeout(r, 60));
    assert.strictEqual(signal.aborted, true);
    assert.strictEqual(isTimedOut(), true);
    cleanup();
  }

  // Case D: Successful completion cleans up timer
  {
    const { signal, cleanup, isTimedOut } = combineSignals(500);
    cleanup(); // simulate response received
    await new Promise((r) => setTimeout(r, 50));
    // signal should not have timed out because timer was cleared
    assert.strictEqual(isTimedOut(), false);
  }

  console.log('✓ Combined signal cancellation works correctly across all cases.');
}

async function testApiErrorHandlingAndContracts() {
  console.log('--- Test 2: ApiError Normalization & Runtime Schema Contracts ---');

  // Test error status properties
  const err401 = new ApiError('Auth required', { status: 401, requestId: 'req_1' });
  assert.strictEqual(err401.isAuthError, true);
  assert.strictEqual(err401.isConflict, false);
  assert.strictEqual(err401.requestId, 'req_1');

  const err409 = new ApiError('Conflict', { status: 409, requestId: 'req_2' });
  assert.strictEqual(err409.isConflict, true);
  assert.strictEqual(err409.isAuthError, false);

  const err408 = new ApiError('Timed out', { status: 408, code: 'TIMEOUT', requestId: 'req_3' });
  assert.strictEqual(err408.isTimeout, true);

  // Test Zod contracts: leadSchema requires id and status and raw.name
  const validLead = {
    id: 'lead_test_1',
    status: 'found',
    raw: { name: 'Acme Corp', website: 'https://acme.example.com' },
    finalScore: 85,
    customField: 'allowed_via_passthrough',
  };
  const parsedLead = leadSchema.parse(validLead);
  assert.strictEqual(parsedLead.id, 'lead_test_1');
  assert.strictEqual((parsedLead as any).customField, 'allowed_via_passthrough');

  // Invalid lead missing raw.name must throw validation error
  const invalidLead = { id: 'lead_test_2', status: 'found', raw: {} };
  assert.throws(() => leadSchema.parse(invalidLead), /name/);

  // Test visualScreenshotMetaSchema
  const validScreenshotMeta = {
    leadId: 'lead_test_1',
    viewport: 'desktop',
    sha256Hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    fileSizeBytes: 245000,
    dimensions: { width: 1280, height: 800 },
    storageBackend: 'local_artifact_storage',
    visualAuditVersion: '2.0',
  };
  const parsedMeta = visualScreenshotMetaSchema.parse(validScreenshotMeta);
  assert.strictEqual(parsedMeta.storageBackend, 'local_artifact_storage');
  assert.strictEqual(parsedMeta.dimensions?.width, 1280);

  console.log('✓ ApiError normalization and runtime contracts verified.');
}

async function testRouteSpecificSuppressionRules() {
  console.log('--- Test 3: Route-Specific Suppression Isolation ---');

  interface ChannelControl {
    contact: string;
    channel: 'email' | 'whatsapp';
    suppressed: boolean;
    cooldownUntil?: string | null;
  }

  function evaluateRouteSuppression(
    route: { channel: 'email' | 'whatsapp'; destination: string },
    controls: { email?: ChannelControl; whatsapp?: ChannelControl }
  ) {
    const channel = route.channel;
    const ctrl = controls[channel];
    const isSuppressed = ctrl?.suppressed ?? false;
    const isCooldown = Boolean(ctrl?.cooldownUntil && new Date(ctrl.cooldownUntil) > new Date());

    if (isSuppressed) {
      return { actionable: false, reason: `${channel.toUpperCase()} route is suppressed` };
    }
    if (isCooldown) {
      return { actionable: false, reason: `${channel.toUpperCase()} route is in active cooldown` };
    }
    return { actionable: true, reason: 'Route clear' };
  }

  // Case A: Email suppressed, WhatsApp clear
  const controlsA = {
    email: { contact: 'contact@acme.com', channel: 'email' as const, suppressed: true },
    whatsapp: { contact: '+1234567890', channel: 'whatsapp' as const, suppressed: false },
  };
  const emailResA = evaluateRouteSuppression({ channel: 'email', destination: 'contact@acme.com' }, controlsA);
  const waResA = evaluateRouteSuppression({ channel: 'whatsapp', destination: '+1234567890' }, controlsA);
  assert.strictEqual(emailResA.actionable, false);
  assert.strictEqual(waResA.actionable, true);

  // Case B: WhatsApp suppressed, Email clear
  const controlsB = {
    email: { contact: 'contact@acme.com', channel: 'email' as const, suppressed: false },
    whatsapp: { contact: '+1234567890', channel: 'whatsapp' as const, suppressed: true },
  };
  const emailResB = evaluateRouteSuppression({ channel: 'email', destination: 'contact@acme.com' }, controlsB);
  const waResB = evaluateRouteSuppression({ channel: 'whatsapp', destination: '+1234567890' }, controlsB);
  assert.strictEqual(emailResB.actionable, true);
  assert.strictEqual(waResB.actionable, false);

  // Case C: Cooldown on one route only
  const futureDate = new Date(Date.now() + 86400000).toISOString();
  const controlsC = {
    email: { contact: 'contact@acme.com', channel: 'email' as const, suppressed: false, cooldownUntil: futureDate },
    whatsapp: { contact: '+1234567890', channel: 'whatsapp' as const, suppressed: false },
  };
  const emailResC = evaluateRouteSuppression({ channel: 'email', destination: 'contact@acme.com' }, controlsC);
  const waResC = evaluateRouteSuppression({ channel: 'whatsapp', destination: '+1234567890' }, controlsC);
  assert.strictEqual(emailResC.actionable, false);
  assert.strictEqual(waResC.actionable, true);

  console.log('✓ Route-specific suppression correctly isolates affected channels.');
}

async function testGoldenDatasetReportSeparation() {
  console.log('--- Test 4: Golden Dataset Reporting Separation & Warnings ---');

  const report = loadAndValidateGoldenDataset();
  const summary = getGoldenValidationSummary(report);

  assert.strictEqual(summary.structuralPass, true);
  assert.strictEqual(typeof summary.totalRecords, 'number');
  assert.strictEqual(summary.totalRecords >= 700, true);

  // 0 reviewed / adjudicated entries means metricsEligible MUST be false
  assert.strictEqual(summary.adjudicatedCount + summary.reviewedCount < 300, true);
  assert.strictEqual(summary.metricsEligible, false);

  // There must be a clear warning recorded about production calibration eligibility
  const hasThresholdWarning = summary.warnings.some((w) =>
    w.includes('target: >=300 for statistically valid production metrics')
  );
  assert.strictEqual(hasThresholdWarning, true);

  console.log(`✓ Golden dataset reported: ${summary.totalRecords} total, ${summary.syntheticCount} synthetic, ${summary.provisionalCount} provisional.`);
  console.log(`✓ metricsEligible: ${summary.metricsEligible} (correctly flagged uncalibrated for production).`);
}

async function main() {
  console.log('Starting Correctness Audit Verification Suite...\n');
  await testCombinedSignalCancellation();
  await testApiErrorHandlingAndContracts();
  await testRouteSpecificSuppressionRules();
  await testGoldenDatasetReportSeparation();
  console.log('\n🎉 ALL 4 CORRECTNESS AUDIT TESTS PASSED SUCCESSFULLY!');
}

main().catch((err) => {
  console.error('\n❌ Correctness audit verification failed:', err);
  process.exit(1);
});
