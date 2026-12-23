import { JsonLdBusinessData } from '../../../src/types';
import { normalizeE164Phone } from '../../../lib/leadEngine/dedupe';

const OWNER_TITLE = /\b(?:owner|founder|co-founder|proprietor|principal|managing director|president)\b/i;

function personName(value: unknown): string | null {
  const person = (Array.isArray(value) ? value[0] : value) as any;
  const name = (typeof person === 'string' ? person : person?.name)?.trim?.();
  return typeof name === 'string' && /^\p{L}[\p{L}.'’-]*(?: \p{L}[\p{L}.'’-]*){1,3}$/u.test(name) ? name : null;
}

/**
 * Extracts and parses JSON-LD structured data blocks from HTML.
 * Inspects LocalBusiness, Organization, Restaurant, Dentist, and related schemas.
 */
export function extractJsonLdData(html: string, locationOrCountry?: string): JsonLdBusinessData | null {
  if (!html || typeof html !== 'string') return null;

  const scriptRegex = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  const jsonBlocks: unknown[] = [];

  let match: RegExpExecArray | null;
  while ((match = scriptRegex.exec(html)) !== null) {
    const rawContent = match[1]?.trim();
    if (!rawContent) continue;
    try {
      // Clean HTML entities or CDATA wrapper if present
      const cleaned = rawContent
        .replace(/^\s*<!\[CDATA\[/, '')
        .replace(/\]\]>\s*$/, '')
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&');
      const parsed = JSON.parse(cleaned);
      if (parsed) jsonBlocks.push(parsed);
    } catch {
      // Some sites have slightly malformed JSON; try lenient trailing comma strip
      try {
        const relaxed = rawContent.replace(/,\s*([}\]])/g, '$1');
        const parsed = JSON.parse(relaxed);
        if (parsed) jsonBlocks.push(parsed);
      } catch {
        // Ignore unparseable blocks
      }
    }
  }

  if (jsonBlocks.length === 0) return null;

  const businessNodes: Record<string, any>[] = [];
  let ownerName: string | null = null;

  function collectNodes(item: unknown) {
    if (!item || typeof item !== 'object') return;
    if (Array.isArray(item)) {
      for (const el of item) collectNodes(el);
      return;
    }

    const obj = item as Record<string, any>;
    if (obj['@graph'] && Array.isArray(obj['@graph'])) {
      for (const el of obj['@graph']) collectNodes(el);
    }

    const rawType = obj['@type'] || obj['type'];
    const types = Array.isArray(rawType) ? rawType : typeof rawType === 'string' ? [rawType] : [];
    ownerName ||= personName(obj.founder || obj.founders || obj.owner);
    // A person is not a business: the author of a blog post also has a name and profiles.
    if (types.some((type: unknown) => String(type).toLowerCase() === 'person')) {
      if (OWNER_TITLE.test(String(obj.jobTitle || ''))) ownerName ||= personName(obj);
      return;
    }
    const isBusinessOrOrg = types.some((t: string) => {
      const lower = String(t).toLowerCase();
      return (
        lower.includes('business') ||
        lower.includes('organization') ||
        lower.includes('restaurant') ||
        lower.includes('store') ||
        lower.includes('clinic') ||
        lower.includes('dentist') ||
        lower.includes('doctor') ||
        lower.includes('hospital') ||
        lower.includes('salon') ||
        lower.includes('spa') ||
        lower.includes('contractor') ||
        lower.includes('plumber') ||
        lower.includes('electrician') ||
        lower.includes('hvac') ||
        lower.includes('automotive') ||
        lower.includes('service') ||
        lower.includes('place')
      );
    });

    if (isBusinessOrOrg || obj.telephone || obj.email || obj.address || obj.sameAs) {
      businessNodes.push(obj);
    }
  }

  for (const block of jsonBlocks) {
    collectNodes(block);
  }

  if (businessNodes.length === 0) return ownerName ? { ownerName } : null;

  // Merge attributes across discovered business nodes
  let name: string | null = null;
  let telephone: string | null = null;
  let email: string | null = null;
  let formattedAddress: string | null = null;
  let streetAddress: string | null = null;
  let addressLocality: string | null = null;
  let addressRegion: string | null = null;
  let postalCode: string | null = null;
  let addressCountry: string | null = null;
  let latitude: number | null = null;
  let longitude: number | null = null;
  let priceRange: string | null = null;
  let schemaType: string | null = null;
  const openingHours: string[] = [];
  const sameAs: string[] = [];
  const serviceOfferings: string[] = [];

  for (const node of businessNodes) {
    if (!name && typeof node.name === 'string') name = node.name.trim();
    if (!schemaType && (node['@type'] || node.type)) {
      schemaType = Array.isArray(node['@type'] || node.type) ? (node['@type'] || node.type)[0] : String(node['@type'] || node.type);
    }

    // Telephone
    const rawTel = node.telephone || node.phone;
    if (!telephone && typeof rawTel === 'string' && rawTel.trim()) {
      telephone = normalizeE164Phone(rawTel, locationOrCountry) || rawTel.trim();
    }

    // Email
    const rawEmail = node.email;
    if (!email && typeof rawEmail === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail.trim())) {
      email = rawEmail.trim().toLowerCase();
    }

    // Price Range
    if (!priceRange && typeof node.priceRange === 'string') {
      priceRange = node.priceRange.trim();
    }

    // Address
    if (node.address) {
      if (typeof node.address === 'string') {
        if (!formattedAddress) formattedAddress = node.address.trim();
      } else if (typeof node.address === 'object') {
        const addr = node.address;
        if (!streetAddress && typeof addr.streetAddress === 'string') streetAddress = addr.streetAddress.trim();
        if (!addressLocality && typeof addr.addressLocality === 'string') addressLocality = addr.addressLocality.trim();
        if (!addressRegion && typeof addr.addressRegion === 'string') addressRegion = addr.addressRegion.trim();
        if (!postalCode && typeof addr.postalCode === 'string') postalCode = addr.postalCode.trim();
        if (!addressCountry && typeof addr.addressCountry === 'string') addressCountry = addr.addressCountry.trim();
      }
    }

    // Geo Coordinates
    if (node.geo && typeof node.geo === 'object') {
      const lat = parseFloat(node.geo.latitude || node.geo.lat);
      const lng = parseFloat(node.geo.longitude || node.geo.lng || node.geo.lon);
      if (!Number.isNaN(lat) && !Number.isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
        if (latitude === null) latitude = lat;
        if (longitude === null) longitude = lng;
      }
    }

    // sameAs (Socials / Profiles)
    const rawSameAs = node.sameAs;
    if (Array.isArray(rawSameAs)) {
      for (const s of rawSameAs) {
        if (typeof s === 'string' && /^https?:\/\//i.test(s.trim())) {
          sameAs.push(s.trim());
        }
      }
    } else if (typeof rawSameAs === 'string' && /^https?:\/\//i.test(rawSameAs.trim())) {
      sameAs.push(rawSameAs.trim());
    }

    // Opening Hours
    if (Array.isArray(node.openingHours)) {
      for (const h of node.openingHours) {
        if (typeof h === 'string' && h.trim()) openingHours.push(h.trim());
      }
    } else if (typeof node.openingHours === 'string' && node.openingHours.trim()) {
      openingHours.push(node.openingHours.trim());
    }
    if (Array.isArray(node.openingHoursSpecification)) {
      for (const spec of node.openingHoursSpecification) {
        if (spec && typeof spec === 'object') {
          const day = spec.dayOfWeek ? (Array.isArray(spec.dayOfWeek) ? spec.dayOfWeek.join(', ') : String(spec.dayOfWeek)) : '';
          const opens = spec.opens || '';
          const closes = spec.closes || '';
          if (day && (opens || closes)) {
            openingHours.push(`${day}: ${opens} - ${closes}`.trim());
          }
        }
      }
    }

    // Services / Offers
    if (Array.isArray(node.hasOfferCatalog?.itemListElement)) {
      for (const offer of node.hasOfferCatalog.itemListElement) {
        if (typeof offer?.name === 'string') serviceOfferings.push(offer.name.trim());
        else if (typeof offer?.itemOffered?.name === 'string') serviceOfferings.push(offer.itemOffered.name.trim());
      }
    }
    if (Array.isArray(node.makesOffer)) {
      for (const offer of node.makesOffer) {
        if (typeof offer?.name === 'string') serviceOfferings.push(offer.name.trim());
        else if (typeof offer?.itemOffered?.name === 'string') serviceOfferings.push(offer.itemOffered.name.trim());
      }
    }
    if (typeof node.serviceType === 'string') {
      serviceOfferings.push(node.serviceType.trim());
    } else if (Array.isArray(node.serviceType)) {
      for (const st of node.serviceType) if (typeof st === 'string') serviceOfferings.push(st.trim());
    }
  }

  // Compose formatted address if component fields exist
  if (!formattedAddress && (streetAddress || addressLocality || addressRegion || postalCode)) {
    formattedAddress = [streetAddress, addressLocality, addressRegion, postalCode, addressCountry]
      .filter(Boolean)
      .join(', ');
  }

  return {
    name,
    schemaType,
    telephone,
    email,
    priceRange,
    address: formattedAddress || streetAddress || addressLocality
      ? {
          streetAddress,
          addressLocality,
          addressRegion,
          postalCode,
          addressCountry,
          formatted: formattedAddress,
        }
      : null,
    geo: latitude !== null && longitude !== null ? { latitude, longitude } : null,
    openingHours: openingHours.length > 0 ? Array.from(new Set(openingHours)) : null,
    sameAs: sameAs.length > 0 ? Array.from(new Set(sameAs)) : null,
    serviceOfferings: serviceOfferings.length > 0 ? Array.from(new Set(serviceOfferings)) : null,
    ownerName,
  };
}
