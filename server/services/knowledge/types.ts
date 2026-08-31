import { BusinessHours, KnowledgeKind } from '../../../src/types';

export interface ServiceKnowledgeStructured {
  serviceName: string;
  durationMinutes: number;
  price: number | null;
  currency: string;
  depositRequired?: number | null;
  category?: string;
  includedItems?: string[];
  prerequisites?: string[];
}

export interface FaqKnowledgeStructured {
  question: string;
  answer: string;
  category?: string;
  relatedServiceIds?: string[];
}

export interface PolicyKnowledgeStructured {
  policyType: 'cancellation' | 'rescheduling' | 'refund' | 'lateness' | 'deposit' | 'general';
  noticeHoursRequired?: number;
  feePercentage?: number;
  rules: string[];
}

export interface HoursKnowledgeStructured {
  timezone: string;
  businessHours: BusinessHours;
  holidayClosures?: Array<{ date: string; name: string }>;
}

export interface LocationKnowledgeStructured {
  address: string;
  city: string;
  country: string;
  postalCode?: string;
  landmarks?: string[];
  parkingInfo?: string;
  googleMapsUrl?: string;
}

export interface PricingKnowledgeStructured {
  serviceId?: string;
  serviceName: string;
  basePrice: number;
  currency: string;
  discounts?: Array<{ name: string; discountPercent?: number; discountAmount?: number; condition: string }>;
}

export interface PromoKnowledgeStructured {
  code: string;
  description: string;
  discountPercent?: number;
  discountAmount?: number;
  validFrom: string;
  validUntil: string;
  terms: string[];
}

export type StructuredKnowledgePayload =
  | ServiceKnowledgeStructured
  | FaqKnowledgeStructured
  | PolicyKnowledgeStructured
  | HoursKnowledgeStructured
  | LocationKnowledgeStructured
  | PricingKnowledgeStructured
  | PromoKnowledgeStructured;

export interface RetrievedKnowledgeSnippet {
  id: string;
  clientId: string;
  kind: KnowledgeKind;
  title: string | null;
  body: string;
  structured: Record<string, unknown> | null;
  score: number; // RRF or similarity score [0, 1]
  sourceType: 'operator' | 'website_crawl' | 'imported';
}
