export { startInboundQueueWorker, stopInboundQueueWorker, processInboundEvent, pollInboundQueue } from './inboundQueueProcessor';

import { db } from '../../db/database';
import { ChannelPlatform } from '../../../src/types';
import { wakeInboundQueueWorker } from './inboundQueueProcessor';
export async function enqueueInbound(input: { platform: ChannelPlatform; externalEventId: string; signatureVerified: boolean; channelExternalId?: string | null; payload: unknown }) {
  const event = await db.createInboundEvent({ platform: input.platform, externalEventId: input.externalEventId, signatureVerified: input.signatureVerified, channelExternalId: input.channelExternalId || null, payload: input.payload, lastError: null });
  wakeInboundQueueWorker();
  return event;
}
