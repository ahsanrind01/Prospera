import { logger } from '../../lib/core/logger';
import { resumeInterruptedRuns } from '../../orchestrator/pipeline';
import { db } from '../db/database';
import { dispatchPendingReviewRequests } from '../services/reviews/reviewRequestEngine';
import { startBookingSweeper, stopBookingSweeper } from '../services/booking/sweeper';
import { startInboundQueueWorker, stopInboundQueueWorker } from '../services/conversation/inboundQueueProcessor';
import { expireDemoAgents } from '../services/proof/demoAgentBuilder';
import { expireProofAssets } from '../services/proof/proofAssetRenderer';
import { queueUnansweredDemoFollowUps } from '../services/proof/demoEngagementSignals';
import { recomputeCalibration } from '../services/calibration/recomputeCalibration';
import { startRecheck } from './recheckLeads';

let timers: NodeJS.Timeout[] = [];

export function startBackgroundJobs(): void {
  void resumeInterruptedRuns().catch((err: any) => {
    logger.error({ err: err.message }, '[Orchestrator] Startup recovery check failed');
  });
  void db.pruneOperationalData().catch((err: any) => {
    logger.error({ err: err.message }, '[Database] Operational retention failed');
  });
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

  const recheckHours = Math.max(1, Number(process.env.TEMPORAL_MONITOR_INTERVAL_HOURS) || 6);
  const recheckLimit = Math.max(1, Number(process.env.TEMPORAL_MONITOR_BATCH_SIZE) || 25);
  // Also soon after the start: an app that runs for two hours a day would never reach the timer.
  const firstRecheck = setTimeout(() => { startRecheck(recheckLimit); }, 3 * 60 * 1000);
  const recheckTimer = setInterval(() => { startRecheck(recheckLimit); }, recheckHours * 60 * 60 * 1000);
  for (const timer of [firstRecheck, recheckTimer]) {
    timer.unref?.();
    timers.push(timer);
  }
}

export function stopBackgroundJobs(): void {
  stopBookingSweeper();
  stopInboundQueueWorker();
  timers.forEach((timer) => clearInterval(timer));
  timers = [];
}
