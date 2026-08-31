import { CommercialEligibility, EntityType } from '../../src/types';
export { canPursueLead } from './lib/eligibilityPolicy';

export const VALID_ENTITY_TYPES: EntityType[] = [
  'commercial_business',
  'private_education',
  'government_entity',
  'public_institution',
  'nonprofit',
  'directory',
  'unknown',
];

export const VALID_ELIGIBILITY: CommercialEligibility[] = ['eligible', 'excluded', 'needs_review'];
