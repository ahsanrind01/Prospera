import { logger } from '../../../lib/core/logger';
import { normalizeName } from '../../../lib/leadEngine/dedupe';
import type { CompanyRecord } from '../../../src/types';

/**
 * Companies House is the free British company register. It answers two
 * questions that no other free source does: is the company behind a business
 * still alive, and who is its director. It needs a free key, and allows 600
 * questions in five minutes.
 */
const API = 'https://api.company-information.service.gov.uk';
const answers = new Map<string, CompanyRecord | null>();

export function companiesHouseKey(): string | null {
  const key = process.env.COMPANIES_HOUSE_API_KEY?.trim();
  return key && !/^(YOUR|MY)_/i.test(key) ? key : null;
}

async function ask(path: string): Promise<any | null> {
  const response = await fetch(`${API}${path}`, {
    headers: { Authorization: `Basic ${Buffer.from(`${companiesHouseKey()}:`).toString('base64')}` },
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`status ${response.status}`);
  return response.json();
}

const postcodeOf = (text: string | null | undefined) =>
  text?.toUpperCase().match(/\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/)?.slice(1).join('') || null;

/** "SMITH, Janet Rose" becomes "Janet Smith". */
function readableName(registered: string): string {
  const [surname, forenames = ''] = registered.split(',').map((part) => part.trim());
  const capital = (word: string) => word.toLowerCase().replace(/(^|[-'’ ])([a-z])/g, (_all, gap, letter) => gap + letter.toUpperCase());
  return [capital(forenames.split(/\s+/)[0]), capital(surname)].filter(Boolean).join(' ');
}

/**
 * The company behind a British business. The number that the business prints on
 * its own website is proof. Without it, the name must be the same and the
 * registered address must share the postcode, because many firms share a name.
 */
export async function lookUpCompany(business: { name: string; address?: string | null; companyNumber?: string | null }): Promise<CompanyRecord | null> {
  if (!companiesHouseKey()) return null;
  const key = [business.companyNumber || '', business.name, postcodeOf(business.address) || ''].join('|');
  if (answers.has(key)) return answers.get(key)!;
  try {
    let number = business.companyNumber || null;
    let company: any = number ? await ask(`/company/${number}`) : null;
    const matchedBy = company ? 'number_on_website' : 'name_and_postcode';
    const postcode = postcodeOf(business.address);
    if (!company && postcode) {
      const found = await ask(`/search/companies?q=${encodeURIComponent(business.name)}&items_per_page=20`);
      company = (found?.items || []).find((item: any) => normalizeName(item.title) === normalizeName(business.name) && postcodeOf(item.address?.postal_code) === postcode) || null;
      number = company?.company_number || null;
    }
    if (!company || !number) {
      answers.set(key, null);
      return null;
    }
    const officers = await ask(`/company/${number}/officers?items_per_page=35`).catch(() => null);
    const director = (officers?.items || [])
      .filter((officer: any) => officer.officer_role === 'director' && !officer.resigned_on && officer.name?.includes(','))
      .sort((a: any, b: any) => String(a.appointed_on || '9').localeCompare(String(b.appointed_on || '9')))[0];
    const record: CompanyRecord = {
      number,
      name: company.company_name || company.title,
      status: company.company_status || 'unknown',
      createdOn: company.date_of_creation || null,
      director: director ? readableName(director.name) : null,
      matchedBy,
      url: `https://find-and-update.company-information.service.gov.uk/company/${number}`,
    };
    answers.set(key, record);
    return record;
  } catch (error: any) {
    logger.warn({ err: error?.message || String(error) }, '[CompaniesHouse] No answer');
    return null;
  }
}
