import { ChannelPlatform } from '../../../../src/types';
import { ChannelAdapter } from './types';
import { whatsappAdapter } from './whatsappAdapter';
import { instagramAdapter } from './instagramAdapter';
import { messengerAdapter } from './messengerAdapter';
import { db } from '../../../db/database';

const adapters: Partial<Record<ChannelPlatform, ChannelAdapter>> = {
  whatsapp: whatsappAdapter,
  instagram: instagramAdapter,
  facebook: messengerAdapter,
};

/**
 * Retrieves the registered channel adapter instance for a given platform.
 */
export function getChannelAdapter(platform: ChannelPlatform): ChannelAdapter {
  const adapter = adapters[platform];
  if (!adapter) {
    throw new Error(`Unsupported channel platform: ${platform}`);
  }
  return adapter;
}

export const getAdapter = getChannelAdapter;

export async function resolveChannelByExternalId(platform: ChannelPlatform, externalId: string) {
  return db.resolveChannelByExternalId(platform, externalId);
}

export { whatsappAdapter, instagramAdapter, messengerAdapter };
