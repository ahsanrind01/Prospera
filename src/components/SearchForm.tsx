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
} from 'lucide-react';

interface SearchFormProps {
  onStartRun: (category: string, city: string, limit: number) => Promise<void>;
  isLoading: boolean;
  compact?: boolean;
}

// Research-backed high-converting B2B niches ranked by cold email reply rates & deal size
export const HIGH_CONVERTING_INDUSTRIES = [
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

export const COUNTRIES_AND_CITIES: Record<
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

export const SearchForm: React.FC<SearchFormProps> = ({ onStartRun, isLoading, compact }) => {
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

    onStartRun(categoryToSend, cityToSend, limit);
  };

  return (
    <div className={`bg-white border border-[#E6E0D4] ${compact ? 'rounded-2xl p-4 sm:p-5' : 'rounded-3xl p-7 sm:p-8'}`} id="search-form-card">
      <div className={`pb-4 mb-4 border-b border-[#F0EBE0] flex flex-col gap-2 ${compact ? '' : 'sm:flex-row sm:items-center sm:justify-between'}`}>
        <div>
          <h2 className={`${compact ? 'text-[16px]' : 'text-[19px]'} font-serif font-medium text-[#2C2924]`}>
            Find businesses worth reaching out
          </h2>
          {!compact && (
            <p className="text-[13px] text-[#8C8478] mt-1.5 leading-relaxed max-w-2xl">
              Target high-ticket local service niches with proven high email conversion rates. We audit their digital presence, evaluate true need, and draft personalized outreach.
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={pickRandomNiche}
          disabled={isLoading}
          className="self-start px-3 py-1 rounded-full border border-[#E6E0D4] bg-[#FAF8F4] hover:bg-[#F4F1EA] text-[11.5px] font-medium text-[#58524A] flex items-center gap-1.5 transition-colors shrink-0"
          title="Pick another top converting niche"
        >
          <Sparkles className="h-3.5 w-3.5 text-[#5B7F63]" />
          <span>Discover niche</span>
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className={compact ? 'flex flex-col gap-3.5' : 'grid grid-cols-1 md:grid-cols-12 gap-4'}>
          {/* 1. Industry / Category Dropdown */}
          <div className="md:col-span-5 space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-1.5 text-[13px] font-medium text-[#58524A]">
                <Building2 className="h-3.5 w-3.5 text-[#8C8478]" strokeWidth={1.75} />
                <span>High-Converting Industry</span>
              </label>
              <button
                type="button"
                onClick={() => setIsCustomIndustry(!isCustomIndustry)}
                className="text-[11px] text-[#5B7F63] hover:underline"
              >
                {isCustomIndustry ? 'Choose from list' : 'Custom industry'}
              </button>
            </div>

            {isCustomIndustry ? (
              <input
                id="search-custom-category-input"
                type="text"
                value={customIndustry}
                onChange={(e) => setCustomIndustry(e.target.value)}
                placeholder="Enter custom niche (e.g. Tree Care, Yacht Charters)…"
                className="w-full bg-[#FAF8F4] border border-[#E6E0D4] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-2xl px-4 py-3 text-[13.5px] text-[#2C2924] placeholder-[#B3AA9C] transition-all outline-none"
                disabled={isLoading}
                required
              />
            ) : (
              <select
                id="search-industry-select"
                value={selectedIndustry}
                onChange={(e) => setSelectedIndustry(e.target.value)}
                className="w-full bg-[#FAF8F4] border border-[#E6E0D4] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-2xl px-3.5 py-3 text-[13.5px] text-[#2C2924] transition-all outline-none cursor-pointer"
                disabled={isLoading}
              >
                {HIGH_CONVERTING_INDUSTRIES.map((group, gIdx) => (
                  <optgroup key={gIdx} label={group.group}>
                    {group.items.map((item, idx) => (
                      <option key={idx} value={item.name}>
                        {item.name} ({item.tag})
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            )}
          </div>

          {/* 2. Country Dropdown */}
          <div className="md:col-span-3 space-y-1.5">
            <label className="flex items-center gap-1.5 text-[13px] font-medium text-[#58524A]">
              <Globe2 className="h-3.5 w-3.5 text-[#8C8478]" strokeWidth={1.75} />
              <span>Country</span>
            </label>
            <select
              id="search-country-select"
              value={selectedCountry}
              onChange={(e) => handleCountryChange(e.target.value)}
              className="w-full bg-[#FAF8F4] border border-[#E6E0D4] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-2xl px-3.5 py-3 text-[13.5px] text-[#2C2924] transition-all outline-none cursor-pointer"
              disabled={isLoading}
            >
              {Object.entries(COUNTRIES_AND_CITIES).map(([countryName, data]) => (
                <option key={countryName} value={countryName}>
                  {data.flag} {countryName}
                </option>
              ))}
            </select>
          </div>

          {/* 3. City Dropdown */}
          <div className="md:col-span-2 space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-1.5 text-[13px] font-medium text-[#58524A]">
                <MapPin className="h-3.5 w-3.5 text-[#8C8478]" strokeWidth={1.75} />
                <span>City</span>
              </label>
              <button
                type="button"
                onClick={() => setIsCustomCity(!isCustomCity)}
                className="text-[11px] text-[#5B7F63] hover:underline"
              >
                {isCustomCity ? 'List' : 'Other'}
              </button>
            </div>

            {isCustomCity ? (
              <input
                id="search-custom-city-input"
                type="text"
                value={customCity}
                onChange={(e) => setCustomCity(e.target.value)}
                placeholder="Enter city…"
                className="w-full bg-[#FAF8F4] border border-[#E6E0D4] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-2xl px-3.5 py-3 text-[13.5px] text-[#2C2924] placeholder-[#B3AA9C] transition-all outline-none"
                disabled={isLoading}
                required
              />
            ) : (
              <select
                id="search-city-select"
                value={selectedCity}
                onChange={(e) => setSelectedCity(e.target.value)}
                className="w-full bg-[#FAF8F4] border border-[#E6E0D4] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-2xl px-3.5 py-3 text-[13.5px] text-[#2C2924] transition-all outline-none cursor-pointer"
                disabled={isLoading}
              >
                {COUNTRIES_AND_CITIES[selectedCountry]?.cities?.map((city, idx) => (
                  <option key={idx} value={city}>
                    {city}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* 4. Batch Limit Dropdown */}
          <div className="md:col-span-2 space-y-1.5">
            <label className="flex items-center justify-between text-[13px] font-medium text-[#58524A]">
              <span className="flex items-center gap-1.5">
                <Sliders className="h-3.5 w-3.5 text-[#8C8478]" strokeWidth={1.75} />
                <span>Count</span>
              </span>
              <span className="text-[#5B7F63] font-semibold">{limit}</span>
            </label>
            <select
              id="search-limit-select"
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="w-full bg-[#FAF8F4] border border-[#E6E0D4] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-2xl px-3 py-3 text-[13.5px] text-[#2C2924] transition-all outline-none cursor-pointer"
              disabled={isLoading}
            >
              <option value={2}>2 leads</option>
              <option value={4}>4 leads</option>
              <option value={6}>6 leads</option>
              <option value={8}>8 leads</option>
            </select>
          </div>
        </div>

        {/* Informative High-Converting Conversion Banner */}
        <div className="bg-[#FAF8F4] border border-[#F0EBE0] rounded-2xl p-3.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-[12px] text-[#58524A]">
          <div className="flex items-center gap-2">
            <TrendingUp className="h-4 w-4 text-[#5B7F63] shrink-0" />
            <span>
              Targeting <strong>{isCustomIndustry ? customIndustry || 'Custom' : selectedIndustry}</strong> in <strong>{isCustomCity ? customCity || 'Custom' : selectedCity}, {selectedCountry}</strong>
            </span>
          </div>
          <div className="text-[11.5px] text-[#8C8478] shrink-0 flex items-center gap-1.5">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-[#5B7F63]"></span>
            <span>Optimized for high B2B email response</span>
          </div>
        </div>

        {/* Action Row */}
        <div className="pt-2 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="text-[12.5px] text-[#8C8478] flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-[#5B7F63]" strokeWidth={1.75} />
            <span>Nothing is ever sent without your human approval</span>
          </div>

          <button
            type="submit"
            id="start-pipeline-btn"
            disabled={isLoading || (isCustomIndustry && !customIndustry.trim()) || (isCustomCity && !customCity.trim())}
            className="w-full sm:w-auto px-7 py-3 bg-[#5B7F63] hover:bg-[#4B6B53] disabled:opacity-50 disabled:cursor-not-allowed text-white text-[14px] font-medium rounded-full flex items-center justify-center gap-2 transition-colors"
          >
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Searching &amp; auditing…</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-white" />
                <span>Start search</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
};