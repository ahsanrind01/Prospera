import React, { useState, useEffect } from 'react';
import {
  Building2,
  Globe2,
  MapPin,
  Sliders,
  Play,
  Loader2,
  ShieldCheck,
  TrendingUp,
  Sparkles,
  ChevronDown,
  Square,
} from 'lucide-react';

interface SearchFormProps {
  onStartRun: (category: string, city: string, country: string, limit: number, minQualifyingScore?: number) => Promise<void>;
  onCancelRun?: () => void;
  isLoading: boolean;
  progressMessage?: string;
  compact?: boolean;
}

// Research-backed high-converting B2B niches ranked by cold email reply rates & deal size
const HIGH_CONVERTING_INDUSTRIES = [
  {
    group: 'Common local business searches',
    items: [
      { name: 'Clinics', tag: 'Healthcare', avgDeal: 'Local service' },
      { name: 'Dentists', tag: 'Healthcare', avgDeal: 'High LTV' },
      { name: 'Cafes & Restaurants', tag: 'Hospitality', avgDeal: 'Direct ordering' },
      { name: 'Gyms & Fitness Centers', tag: 'Wellness', avgDeal: 'Membership funnel' },
      { name: 'Photographers', tag: 'Creative services', avgDeal: 'Portfolio driven' },
      { name: 'Tutoring Centers', tag: 'Education', avgDeal: 'Local demand' },
      { name: 'Auto Repair Shops', tag: 'Automotive', avgDeal: 'Local service' },
      { name: 'Salons & Spas', tag: 'Beauty', avgDeal: 'Booking dependent' },
      { name: 'Real Estate Agencies', tag: 'Professional services', avgDeal: 'Lead capture' },
      { name: 'Plumbers', tag: 'Home services', avgDeal: 'High urgency' },
    ],
  },
  {
    group: 'High-Ticket Home & Commercial Services (Highest Reply Rates)',
    items: [
      { name: 'Roofing & Solar Contractors', tag: 'High Ticket · 18-24% Reply Rate', avgDeal: '$15k-$35k' },
      { name: 'HVAC & Climate Control Specialists', tag: 'High Urgency · 16-22% Reply Rate', avgDeal: '$8k-$20k' },
      { name: 'Plumbing & Emergency Rooter', tag: 'Mobile-Critical · 15-20% Reply Rate', avgDeal: '$3k-$12k' },
      { name: 'Interior Architecture & High-End Remodeling', tag: 'Visual Portfolio · 14-19% Reply Rate', avgDeal: '$25k-$80k' },
      { name: 'Commercial Landscaping & Tree Care', tag: 'B2B Contracts · 12-18% Reply Rate', avgDeal: '$5k-$25k' },
      { name: 'Water Damage Restoration & Remediation', tag: 'Emergency Need · 17-23% Reply Rate', avgDeal: '$10k-$30k' },
    ],
  },
  {
    group: 'Medical, Dental & Aesthetic Clinics (High Customer LTV)',
    items: [
      { name: 'Cosmetic Dentistry & Implant Clinics', tag: 'High LTV · 15-21% Reply Rate', avgDeal: '$5k-$40k' },
      { name: 'Medical Spas & Aesthetic Dermatology', tag: 'Booking-Dependent · 16-22% Reply Rate', avgDeal: '$3k-$15k' },
      { name: 'Physical Therapy & Sports Rehabilitation', tag: 'Patient Funnel · 13-18% Reply Rate', avgDeal: '$2k-$10k' },
      { name: 'Chiropractic & Wellness Centers', tag: 'Local SEO Need · 12-17% Reply Rate', avgDeal: '$2k-$8k' },
      { name: 'Veterinary Specialty & Emergency Hospitals', tag: '24/7 Demand · 14-19% Reply Rate', avgDeal: '$3k-$15k' },
    ],
  },
  {
    group: 'Professional B2B Advisory & Legal',
    items: [
      { name: 'Boutique Law Firms & Corporate Litigation', tag: 'High Retainer · 11-16% Reply Rate', avgDeal: '$10k-$50k' },
      { name: 'Chartered Accountants & CPA Tax Consultants', tag: 'Security-Sensitive · 14-19% Reply Rate', avgDeal: '$4k-$20k' },
      { name: 'Wealth Advisory & Private Wealth Management', tag: 'Credibility Gap · 10-15% Reply Rate', avgDeal: '$15k-$60k' },
    ],
  },
  {
    group: 'Hospitality, Luxury & Specialty Automotive',
    items: [
      { name: 'Boutique Hotels & Luxury Guest Houses', tag: 'Save 18% OTA Fees · 15-20% Reply Rate', avgDeal: '$20k-$100k' },
      { name: 'High-Ticket Wedding Catering & Event Planners', tag: 'Portfolio Driven · 14-18% Reply Rate', avgDeal: '$10k-$50k' },
      { name: 'Luxury Auto Detailing & Ceramic Coating', tag: 'Visual Showcase · 13-17% Reply Rate', avgDeal: '$2k-$8k' },
      { name: 'Specialty Artisan Cafes & Bakeries', tag: 'Direct Order Menu · 12-16% Reply Rate', avgDeal: '$2k-$10k' },
    ],
  },
];

const COUNTRIES_AND_CITIES: Record<
  string,
  { flag: string; countryCode: string; cities: string[] }
> = {
  'United States': {
    flag: '🇺🇸',
    countryCode: 'US',
    cities: [
      'Austin, TX',
      'Seattle, WA',
      'Chicago, IL',
      'Houston, TX',
      'Miami, FL',
      'Dallas, TX',
      'Denver, CO',
      'Los Angeles, CA',
      'New York, NY',
      'Phoenix, AZ',
      'Atlanta, GA',
      'Boston, MA',
      'San Diego, CA',
      'Nashville, TN',
      'San Francisco, CA',
    ],
  },
  'United Kingdom': {
    flag: '🇬🇧',
    countryCode: 'GB',
    cities: [
      'London',
      'Manchester',
      'Birmingham',
      'Leeds',
      'Edinburgh',
      'Bristol',
      'Glasgow',
      'Liverpool',
      'Sheffield',
    ],
  },
  'Canada': {
    flag: '🇨🇦',
    countryCode: 'CA',
    cities: [
      'Toronto, ON',
      'Vancouver, BC',
      'Montreal, QC',
      'Calgary, AB',
      'Ottawa, ON',
      'Edmonton, AB',
    ],
  },
  'Pakistan': {
    flag: '🇵🇰',
    countryCode: 'PK',
    cities: [
      'Lahore',
      'Karachi',
      'Islamabad',
      'Rawalpindi',
      'Faisalabad',
      'Multan',
      'Peshawar',
      'Sialkot',
      'Gujranwala',
    ],
  },
  'United Arab Emirates': {
    flag: '🇦🇪',
    countryCode: 'AE',
    cities: ['Dubai', 'Abu Dhabi', 'Sharjah'],
  },
  'Australia': {
    flag: '🇦🇺',
    countryCode: 'AU',
    cities: ['Sydney, NSW', 'Melbourne, VIC', 'Brisbane, QLD', 'Perth, WA', 'Adelaide, SA'],
  },
  'Germany': {
    flag: '🇩🇪',
    countryCode: 'DE',
    cities: ['Berlin', 'Munich', 'Frankfurt', 'Hamburg', 'Cologne', 'Düsseldorf'],
  },
};

export const SearchForm: React.FC<SearchFormProps> = ({ onStartRun, onCancelRun, isLoading, progressMessage, compact }) => {
  const [selectedIndustry, setSelectedIndustry] = useState(
    HIGH_CONVERTING_INDUSTRIES[0].items[0].name
  );
  const [customIndustry, setCustomIndustry] = useState('');
  const [isCustomIndustry, setIsCustomIndustry] = useState(false);

  const [selectedCountry, setSelectedCountry] = useState('United States');
  const [selectedCity, setSelectedCity] = useState(
    COUNTRIES_AND_CITIES['United States'].cities[0]
  );
  const [customCity, setCustomCity] = useState('');
  const [isCustomCity, setIsCustomCity] = useState(false);

  const [limit, setLimit] = useState(4);
  const [minQualifyingScore, setMinQualifyingScore] = useState(60);

  // When country changes, reset city dropdown to the first city of that country
  const handleCountryChange = (country: string) => {
    setSelectedCountry(country);
    setIsCustomCity(false);
    setCustomCity('');
    if (COUNTRIES_AND_CITIES[country]?.cities?.length > 0) {
      setSelectedCity(COUNTRIES_AND_CITIES[country].cities[0]);
    }
  };

  // Quick feature to rotate / discover high-converting niches
  const pickRandomNiche = () => {
    const allItems = HIGH_CONVERTING_INDUSTRIES.flatMap((g) => g.items);
    const available = allItems.filter((i) => i.name !== selectedIndustry);
    const random = available[Math.floor(Math.random() * available.length)];
    if (random) {
      setIsCustomIndustry(false);
      setSelectedIndustry(random.name);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    const categoryToSend = isCustomIndustry ? customIndustry.trim() : selectedIndustry;
    let cityToSend = isCustomCity ? customCity.trim() : selectedCity;

    if (!cityToSend.toLowerCase().includes(selectedCountry.toLowerCase())) {
      cityToSend = `${cityToSend}, ${selectedCountry}`;
    }

    if (!categoryToSend || !cityToSend || isLoading) return;

    onStartRun(categoryToSend, cityToSend, selectedCountry, limit, minQualifyingScore);
  };

  return (
    <div className={`bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] ${compact ? 'rounded-2xl p-4 shadow-xs' : 'rounded-3xl p-7 sm:p-8'}`} id="search-form-card">
      {/* Header */}
      <div className={`pb-3.5 mb-3.5 border-b border-[#F0EBE0] dark:border-[#30363d] flex items-center justify-between gap-2`}>
        <div className="min-w-0">
          <h2 className={`${compact ? 'text-[15px]' : 'text-[19px]'} font-serif font-semibold text-[#2C2924] dark:text-[#f0f6fc] truncate`}>
            {compact ? 'Find leads' : 'Find good leads'}
          </h2>
          {!compact && (
            <p className="text-[13px] text-[#8C8478] dark:text-[#8b949e] mt-1.5 leading-relaxed max-w-2xl">
              Choose a business type, location, and lead count. Prospera will find businesses, check their digital presence, and prepare a reviewable draft.
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={pickRandomNiche}
          disabled={isLoading}
          className="px-2.5 py-1 rounded-full border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] hover:bg-[#F4F1EA] dark:hover:bg-[#30363d] text-[11px] font-medium text-[#58524A] dark:text-[#c9d1d9] flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
          title="Pick another top converting niche"
        >
          <Sparkles className="h-3 w-3 text-[#5B7F63] dark:text-[#7ee787]" />
          <span>Discover</span>
        </button>
      </div>

      <form onSubmit={handleSubmit} className={compact ? 'space-y-3.5' : 'space-y-6'}>
        <div className={compact ? 'flex flex-col gap-3' : 'grid grid-cols-1 md:grid-cols-12 gap-4'}>
          {/* 1. Industry / Category Dropdown */}
          <div className={`${compact ? 'w-full' : 'md:col-span-6'} space-y-1`}>
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-1.5 text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9] truncate">
                <Building2 className="h-3.5 w-3.5 text-[#8C8478] dark:text-[#8b949e] shrink-0" strokeWidth={1.75} />
                <span>Industry</span>
              </label>
              <button
                type="button"
                onClick={() => setIsCustomIndustry(!isCustomIndustry)}
                className="text-[10.5px] text-[#5B7F63] dark:text-[#7ee787] hover:underline shrink-0"
              >
                {isCustomIndustry ? 'List' : 'Custom'}
              </button>
            </div>

            {isCustomIndustry ? (
              <input
                id="search-custom-category-input"
                type="text"
                value={customIndustry}
                onChange={(e) => setCustomIndustry(e.target.value)}
                placeholder="Custom niche (e.g. Tree Care)…"
                className="w-full bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-xl px-3 py-2 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc] placeholder-[#B3AA9C] dark:placeholder-[#6e7681] transition-all outline-none"
                disabled={isLoading}
                required
              />
            ) : (
              <div className="relative">
              <select
                id="search-industry-select"
                value={selectedIndustry}
                onChange={(e) => setSelectedIndustry(e.target.value)}
                className="w-full appearance-none bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-xl pl-3 pr-9 py-2 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc] transition-all outline-none cursor-pointer truncate"
                disabled={isLoading}
              >
                {HIGH_CONVERTING_INDUSTRIES.map((group, gIdx) => (
                  <optgroup key={gIdx} label={group.group}>
                    {group.items.map((item, idx) => (
                      <option key={idx} value={item.name}>
                        {item.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#8C8478] dark:text-[#8b949e]" />
              </div>
            )}
          </div>

          {/* 2. Country Dropdown */}
          <div className={`${compact ? 'w-full' : 'md:col-span-3'} space-y-1`}>
            <label className="flex items-center gap-1.5 text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9]">
              <Globe2 className="h-3.5 w-3.5 text-[#8C8478] dark:text-[#8b949e] shrink-0" strokeWidth={1.75} />
              <span>Country</span>
            </label>
            <div className="relative">
            <select
              id="search-country-select"
              value={selectedCountry}
              onChange={(e) => handleCountryChange(e.target.value)}
              className="w-full appearance-none bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-xl pl-3 pr-9 py-2 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc] transition-all outline-none cursor-pointer truncate"
              disabled={isLoading}
            >
              {Object.entries(COUNTRIES_AND_CITIES).map(([countryName, data]) => (
                <option key={countryName} value={countryName}>
                  {data.flag} {countryName}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#8C8478] dark:text-[#8b949e]" />
            </div>
          </div>

          {/* 3. City Dropdown */}
          <div className={`${compact ? 'w-full' : 'md:col-span-3'} space-y-1`}>
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-1.5 text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9]">
                <MapPin className="h-3.5 w-3.5 text-[#8C8478] dark:text-[#8b949e] shrink-0" strokeWidth={1.75} />
                <span>City</span>
              </label>
              <button
                type="button"
                onClick={() => setIsCustomCity(!isCustomCity)}
                className="text-[10.5px] text-[#5B7F63] dark:text-[#7ee787] hover:underline"
              >
                {isCustomCity ? 'List' : 'Custom'}
              </button>
            </div>

            {isCustomCity ? (
              <input
                id="search-custom-city-input"
                type="text"
                value={customCity}
                onChange={(e) => setCustomCity(e.target.value)}
                placeholder="Enter city…"
                className="w-full bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-xl px-3 py-2 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc] placeholder-[#B3AA9C] dark:placeholder-[#6e7681] transition-all outline-none"
                disabled={isLoading}
                required
              />
            ) : (
              <div className="relative">
              <select
                id="search-city-select"
                value={selectedCity}
                onChange={(e) => setSelectedCity(e.target.value)}
                className="w-full appearance-none bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-xl pl-3 pr-9 py-2 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc] transition-all outline-none cursor-pointer truncate"
                disabled={isLoading}
              >
                {COUNTRIES_AND_CITIES[selectedCountry]?.cities?.map((city, idx) => (
                  <option key={idx} value={city}>
                    {city}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#8C8478] dark:text-[#8b949e]" />
              </div>
            )}
          </div>

          {/* 4. Batch Limit Dropdown */}
          <div className={`${compact ? 'w-full' : 'md:col-span-2'} space-y-1`}>
            <label className="flex items-center justify-between text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9]">
              <span className="flex items-center gap-1.5">
                <Sliders className="h-3.5 w-3.5 text-[#8C8478] dark:text-[#8b949e] shrink-0" strokeWidth={1.75} />
                <span>Target leads</span>
              </span>
              <span className="text-[#5B7F63] dark:text-[#7ee787] font-bold">{limit >= 10 ? 'MAX' : limit}</span>
            </label>
            <select
              id="search-limit-select"
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="w-full bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-xl px-3 py-2 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc] transition-all outline-none cursor-pointer"
              disabled={isLoading}
            >
              <option value={2}>2 leads</option>
              <option value={4}>4 leads</option>
              <option value={6}>6 leads</option>
              <option value={8}>8 leads</option>
              <option value={10}>MAX · all usable leads</option>
            </select>
          </div>

          <div className={`${compact ? 'w-full' : 'md:col-span-2'} space-y-1`}>
            <label className="flex items-center justify-between text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9]">
              <span>Minimum score</span><span className="text-[#5B7F63] dark:text-[#7ee787] font-bold">{minQualifyingScore}</span>
            </label>
            <select value={minQualifyingScore} onChange={(e) => setMinQualifyingScore(Number(e.target.value))} className="w-full bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl px-3 py-2 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc] outline-none cursor-pointer" disabled={isLoading}>
              <option value={0}>Any score</option><option value={45}>45+ · broad</option><option value={60}>60+ · qualified</option><option value={75}>75+ · strong</option>
            </select>
          </div>
        </div>

        {/* Informative High-Converting Target Banner */}
        <div className="bg-[#FAF8F4] dark:bg-[#21262d] border border-[#F0EBE0] dark:border-[#30363d] rounded-xl p-2.5 flex items-start gap-2 text-[11.5px] text-[#58524A] dark:text-[#c9d1d9] leading-normal">
          <TrendingUp className="h-3.5 w-3.5 text-[#5B7F63] dark:text-[#7ee787] shrink-0 mt-0.5" />
          <span className="break-words">
            Searching for <strong>{isCustomIndustry ? customIndustry || 'a custom category' : selectedIndustry}</strong> in <strong>{isCustomCity ? customCity || 'a custom city' : selectedCity}</strong>
          </span>
        </div>
        {isLoading && progressMessage && (
          <div className="flex items-start gap-2 rounded-xl border border-[#CAD8E2] dark:border-[#30363d] bg-[#F2F6F8] dark:bg-[#21262d] px-3 py-2 text-[11.5px] text-[#5C7690] dark:text-[#79c0ff]" aria-live="polite">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin mt-0.5" />
            <span>{progressMessage}</span>
          </div>
        )}

        {/* Action Button & Approval Note */}
        <div className="space-y-2 pt-1">
          {isLoading ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled
                className="flex-1 py-2.5 bg-[#5B7F63]/80 text-white text-[13px] font-medium rounded-xl flex items-center justify-center gap-2 shadow-xs cursor-wait"
              >
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Searching &amp; auditing…</span>
              </button>
              {onCancelRun && (
                <button
                  type="button"
                  onClick={onCancelRun}
                  className="py-2.5 px-4 bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.18)] border border-[#E7B8B0] dark:border-[rgba(248,81,73,0.35)] text-[#9A493D] dark:text-[#ff7b72] hover:bg-[#F9DDD8] text-[13px] font-medium rounded-xl flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-xs shrink-0"
                  title="Stop the current search"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  <span>Stop</span>
                </button>
              )}
            </div>
          ) : (
            <button
              type="submit"
              id="start-pipeline-btn"
              disabled={isLoading || (isCustomIndustry && !customIndustry.trim()) || (isCustomCity && !customCity.trim())}
              className="w-full py-2.5 bg-[#5B7F63] hover:bg-[#4B6B53] disabled:opacity-50 disabled:cursor-not-allowed text-white text-[13px] font-medium rounded-xl flex items-center justify-center gap-2 transition-colors cursor-pointer shadow-xs"
            >
              <Play className="h-3.5 w-3.5 fill-white" />
              <span>Find leads</span>
            </button>
          )}

          <div className="text-[10.5px] text-[#8C8478] dark:text-[#8b949e] flex items-center justify-center gap-1.5 text-center">
            <ShieldCheck className="h-3 w-3 text-[#5B7F63] dark:text-[#7ee787] shrink-0" strokeWidth={1.75} />
            <span>You approve every message before it can be sent</span>
          </div>
        </div>
      </form>
    </div>
  );
};
