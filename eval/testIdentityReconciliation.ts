import { reconcileLeadIdentity } from '../lib/leadEngine/identityReconciliation';
import { isDuplicateLead } from '../lib/leadEngine/dedupe';
import { RawLeadData } from '../src/types';

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
  console.log(`[PASS] ${message}`);
}

const base: RawLeadData = {
  placeId: 'directory_abc_dental',
  name: 'ABC Dental Care',
  address: '10 Main Street, Austin, TX',
  city: 'Austin',
  phone: '+1 512-555-0100',
  website: 'https://abcdental.example',
  lat: 30.2672,
  lon: -97.7431,
};

const websiteVariant: RawLeadData = {
  ...base,
  name: 'ABC Dental',
  address: '10 Main St, Austin, TX',
  sourceObservations: [
    { sourceKind: 'website', provider: 'browser', sourceUrl: 'https://abcdental.example', observedAt: new Date().toISOString() },
  ],
};

const conflicting: RawLeadData = {
  ...base,
  phone: '+1 512-555-0199',
  address: '900 South Congress, Austin, TX',
  lat: undefined,
  lon: undefined,
  socialProfile: { platform: 'instagram', handle: 'abcdental', dataSource: 'instaloader_local' },
};

const separate: RawLeadData = { ...base, name: 'ABC Dental North', lat: 30.45, lon: -97.9 };

const matched = reconcileLeadIdentity(base, websiteVariant);
assert(matched.status === 'matched', 'website and directory observations reconcile a renamed listing');
assert(matched.supportingSignals.includes('same_website_host'), 'reconciliation records the shared website signal');
assert(isDuplicateLead(base, websiteVariant), 'high-confidence identity is deduplicated');

const review = reconcileLeadIdentity(base, conflicting);
assert(review.status === 'needs_review', 'conflicting phone and address require review despite a shared handle');
assert(review.conflicts.includes('different_phone'), 'phone conflict is retained as explicit evidence');
assert(!isDuplicateLead(base, conflicting), 'conflicting identity evidence is never auto-merged');

const distinct = reconcileLeadIdentity(base, separate);
assert(distinct.status === 'distinct', 'different physical locations remain separate');

console.log('Identity reconciliation tests passed.');
