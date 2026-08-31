/**
 * Sliding window rate limiter to proactively pace API requests below rate caps.
 */
export class SlidingWindowLimiter {
  private timestamps: number[] = [];

  constructor(
    private maxRequests: number,
    private windowMs: number = 60_000
  ) {}

  getMaxRequests(): number {
    return this.maxRequests;
  }

  getWindowMs(): number {
    return this.windowMs;
  }

  /**
   * Acquire a request token in the sliding window.
   * If at capacity, waits for the oldest request in the current window to expire before returning.
   */
  async acquire(onWait?: (waitTimeMs: number) => void): Promise<void> {
    while (true) {
      const now = Date.now();
      // Remove timestamps outside the rolling window
      this.timestamps = this.timestamps.filter((t) => now - t < this.windowMs);

      if (this.timestamps.length < this.maxRequests) {
        this.timestamps.push(now);
        return;
      }

      // Calculate time until the oldest request falls outside the window
      const oldestExpiresIn = this.windowMs - (now - this.timestamps[0]);
      const waitTime = Math.max(oldestExpiresIn + 50, 100);

      if (onWait) {
        onWait(waitTime);
      }

      await new Promise((resolve) => setTimeout(resolve, waitTime));
    }
  }
}

// Configurable via env, default set slightly below the 15 RPM cap
// (12, not 15) to leave margin for clock drift and any other
// traffic sharing the same API key.
export const geminiRateLimiter = new SlidingWindowLimiter(
  Number(process.env.GEMINI_RPM_LIMIT ?? 12),
  60_000
);
