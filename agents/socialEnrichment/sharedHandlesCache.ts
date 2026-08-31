import { SocialPlatform } from '../../src/types';

// In-memory cache for detecting multi-branch / franchise handles across leads
const seenSocialHandles = new Map<string, string[]>();

export function checkAndRegisterSharedSocialHandle(
  handleOrUrl: string,
  leadIdentifier: string,
  platform?: SocialPlatform
): { isShared: boolean; sharedWith: string[] } {
  if (!handleOrUrl || !leadIdentifier) return { isShared: false, sharedWith: [] };
  let value = handleOrUrl.toLowerCase().trim().replace(/^@/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
  try {
    const parsed = new URL(value.includes('://') ? value : `https://${value}`);
    const pathHandle = parsed.pathname.split('/').filter(Boolean).pop();
    if (pathHandle) value = pathHandle;
    if (!platform) {
      const host = parsed.hostname.replace(/^www\./, '');
      platform = host.includes('instagram') ? 'instagram' : host.includes('facebook') ? 'facebook' : undefined;
    }
  } catch {
    // Bare handles are already canonical enough for the caller-provided platform.
  }
  const canonical = `${platform || 'unknown'}:${value}`;
  const existing = seenSocialHandles.get(canonical) || [];
  if (!existing.includes(leadIdentifier)) {
    existing.push(leadIdentifier);
    seenSocialHandles.set(canonical, existing);
  }
  return {
    isShared: existing.length > 1,
    sharedWith: existing.filter((id) => id !== leadIdentifier),
  };
}

export function clearSharedSocialHandlesCache(): void {
  seenSocialHandles.clear();
}
