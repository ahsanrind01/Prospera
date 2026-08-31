import { db } from '../../db/database';
import { logger } from '../../../lib/core/logger';

let sweeperTimer: NodeJS.Timeout | null = null;

/**
 * Runs a single sweep to expire any temporary booking holds that have exceeded their holdExpiresAt timestamp.
 */
export async function sweepStaleHolds(): Promise<number> {
  try {
    const expiredCount = await db.expireStaleHolds();
    if (expiredCount > 0) {
      logger.info({ expiredCount }, 'Sweeper released expired booking holds');
    }
    return expiredCount;
  } catch (err: any) {
    logger.error({ err: err.message }, 'Error in booking hold sweeper');
    return 0;
  }
}

/**
 * Starts the background periodic hold sweeper.
 */
export function startBookingSweeper(intervalMs = 60_000): void {
  if (sweeperTimer) return;
  sweeperTimer = setInterval(() => {
    sweepStaleHolds().catch((err) => {
      logger.error({ err: err?.message }, 'Unhandled error in booking sweeper interval');
    });
  }, intervalMs);
  logger.info({ intervalMs }, 'Booking hold background sweeper started');
}

/**
 * Gracefully stops the booking sweeper interval.
 */
export function stopBookingSweeper(): void {
  if (sweeperTimer) {
    clearInterval(sweeperTimer);
    sweeperTimer = null;
    logger.info('Booking hold background sweeper stopped');
  }
}
