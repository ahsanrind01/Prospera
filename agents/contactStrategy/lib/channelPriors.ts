import { ContactStrategyChannel, RawLeadData } from '../../../src/types';

export interface ChannelPrior {
  preferred: ContactStrategyChannel[];
  confidence: number;
  reason: string;
}

const professionalPattern = /law|legal|attorney|solicitor|account|accounting|consult|consulting|insurance|software|saas|agency|architect|engineering|b2b/i;
const localServicePattern = /clinic|dental|dentist|salon|spa|gym|fitness|cafe|restaurant|hotel|repair|auto|car|real estate|property|wedding|boutique/i;

export function getChannelPrior(lead: RawLeadData): ChannelPrior {
  const text = `${lead.address || ''} ${lead.city || ''} ${lead.contactVerification?.phoneCountry || ''}`;
  const category = `${lead.category || ''} ${lead.name || ''}`;
  const southAsiaOrMena = /pakistan|lahore|karachi|islamabad|rawalpindi|faisalabad|multan|peshawar|india|delhi|mumbai|bangalore|uae|dubai|abu dhabi|qatar|saudi|\+92|\+91|\+971/i.test(text);
  if (professionalPattern.test(category)) return { preferred: ['email', 'linkedin', 'phone'], confidence: 82, reason: 'Professional-service category prioritizes accountable business communication.' };
  if (southAsiaOrMena && localServicePattern.test(category)) return { preferred: ['whatsapp', 'phone', 'instagram', 'facebook', 'email'], confidence: 68, reason: 'Regional and local-service prior favors conversational/manual routes; WhatsApp still requires confirmation.' };
  if (localServicePattern.test(category)) return { preferred: ['email', 'phone', 'instagram', 'facebook', 'whatsapp'], confidence: 58, reason: 'Local-service category favors direct or social routes when a verified email is unavailable.' };
  return { preferred: ['email', 'phone', 'linkedin', 'contact_form', 'whatsapp'], confidence: 50, reason: 'General fallback prioritizes the most accountable available route.' };
}
