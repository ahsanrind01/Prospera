import { assessCommercialEligibility } from '../agents/finder';

function assert(condition: boolean, label: string, detail?: string) {
  if (!condition) throw new Error(`${label}${detail ? `: ${detail}` : ''}`);
  console.log(`[PASS] ${label}`);
}

const clinic = assessCommercialEligibility(
  'Lahore Smile Clinic',
  '12 Main Road, Lahore',
  'Dentist',
  ['healthcare.dentist'],
  'https://lahoresmile.example',
  { phone: '+92 300 1234567', businessStatus: 'OPERATIONAL', userRatingsTotal: 120, rating: 4.8 }
);
assert(clinic.entityType === 'commercial_business' && clinic.commercialEligibility === 'eligible', 'Commercial clinic is eligible');

const government = assessCommercialEligibility('Lahore Municipal Court', 'Lahore', 'Court', ['government'], null);
assert(government.entityType === 'government_entity' && government.commercialEligibility === 'excluded', 'Government court is excluded');

const nonprofit = assessCommercialEligibility('Community Foundation Lahore', 'Lahore', 'Foundation', ['nonprofit'], null);
assert(nonprofit.entityType === 'nonprofit' && nonprofit.commercialEligibility === 'excluded', 'Nonprofit foundation is excluded');

const directory = assessCommercialEligibility('Lahore Business Directory', 'Lahore', 'Business Directory', ['commercial'], 'https://directory.example');
assert(directory.entityType === 'directory' && directory.commercialEligibility === 'excluded', 'Directory is excluded');

const enterprise = assessCommercialEligibility('National Chain Corporate Group', 'Lahore', 'Retail', ['commercial'], 'https://example.com', { phone: '+92 300 1234567' });
assert(enterprise.commercialEligibility === 'needs_review', 'Enterprise procurement case requires review');

const ambiguous = assessCommercialEligibility('Bright Services', 'Lahore', 'Local Business', [], null);
assert(ambiguous.entityType === 'unknown' && ambiguous.commercialEligibility === 'needs_review', 'Weak evidence returns needs_review');

console.log('Eligibility regression tests passed.');
