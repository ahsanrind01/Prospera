import { logger } from '../../lib/core/logger';
import { resumeInterruptedRuns } from '../../orchestrator/runOrchestrator';
import { db } from '../db/database';
import { dispatchPendingReviewRequests } from '../services/reviews/reviewRequestEngine';
import { startBookingSweeper, stopBookingSweeper } from '../services/booking/sweeper';
import { startInboundQueueWorker, stopInboundQueueWorker } from '../services/conversation/inboundQueueProcessor';
import { expireDemoAgents } from '../services/proof/demoAgentBuilder';
import { expireProofAssets } from '../services/proof/proofAssetRenderer';
import { queueUnansweredDemoFollowUps } from '../services/proof/demoEngagementSignals';
import { recomputeCalibration } from '../services/calibration/recomputeCalibration';
import { runScheduledTemporalMonitor } from '../routes/system';
import { runScheduledReverification } from './reverification';
import { closeSharedScreenshotBrowser } from '../../agents/visualAudit/screenshotCapturer';

let timers: NodeJS.Timeout[] = [];

export function startBackgroundJobs(): void {
  void resumeInterruptedRuns().catch((err: any) => {
    logger.error({ err: err.message }, '[Orchestrator] Startup recovery check failed');
  });
  void db.pruneOperationalData().catch((err: any) => {
    logger.error({ err: err.message }, '[Database] Operational retention failed');
  });
  if (process.env.VERIFICATION_RECHECK_RUN_ON_STARTUP === 'true') {
    void runScheduledReverification().catch((err: any) => {
      logger.error({ err: err?.message || String(err) }, '[Reverification] Startup verification retry failed');
    });
  }

  startBookingSweeper();
  startInboundQueueWorker();

  const reviewDispatcherTimer = setInterval(() => {
    void dispatchPendingReviewRequests().catch((err: any) => {
      logger.error({ err: err.message }, '[ReviewsEngine] Scheduled review dispatch failed');
    });
  }, 15 * 60 * 1000);
  reviewDispatcherTimer.unref?.();
  timers.push(reviewDispatcherTimer);

  const proofAndDemoExpiryTimer = setInterval(() => {
    void Promise.all([expireDemoAgents(), expireProofAssets(), queueUnansweredDemoFollowUps()]).catch((err: any) => {
      logger.error({ err: err.message }, '[ProofEngine] Expiry sweep failed');
    });
  }, 15 * 60 * 1000);
  proofAndDemoExpiryTimer.unref?.();
  timers.push(proofAndDemoExpiryTimer);

  const nightlyCalibrationTimer = setInterval(() => {
    void recomputeCalibration({ windowDays: 60 }).catch((err: any) => {
      logger.error({ err: err.message }, '[Calibration] Nightly proposal generation failed');
    });
  }, 24 * 60 * 60 * 1000);
  nightlyCalibrationTimer.unref?.();
  timers.push(nightlyCalibrationTimer);

  const monitorIntervalHours = Math.max(1, Number(process.env.TEMPORAL_MONITOR_INTERVAL_HOURS || 6));
  const temporalMonitorTimer = setInterval(() => { void runScheduledTemporalMonitor(); }, monitorIntervalHours * 60 * 60 * 1000);
  temporalMonitorTimer.unref?.();
  timers.push(temporalMonitorTimer);

  const verificationIntervalHours = Math.max(1, Number(process.env.VERIFICATION_RECHECK_WORKER_INTERVAL_HOURS || 6));
  const reverificationTimer = setInterval(() => {
    void runScheduledReverification().catch((err: any) => {
      logger.error({ err: err?.message || String(err) }, '[Reverification] Scheduled verification retry failed');
    });
  }, verificationIntervalHours * 60 * 60 * 1000);
  reverificationTimer.unref?.();
  timers.push(reverificationTimer);
}

export function stopBackgroundJobs(): void {
  stopBookingSweeper();
  stopInboundQueueWorker();
  timers.forEach((timer) => clearInterval(timer));
  timers = [];
  void closeSharedScreenshotBrowser();
}
