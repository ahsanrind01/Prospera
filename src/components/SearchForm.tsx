import React, { useState, useEffect } from 'react';
import { TRADES, TRADE_GROUPS, type Trade } from '../../lib/leadEngine/trades';
import {
  Building2,
  Globe2,
  MapPin,
  Sliders,
  Gauge,
  Play,
  Loader2,
  ShieldCheck,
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

/** Owners who get sales emails every day stand in a group of their own, at the end. */
const INDUSTRIES: Array<{ group: string; trades: readonly Trade[] }> = [
  ...TRADE_GROUPS.map(([group, trades]) => ({ group, trades: trades.filter((trade) => !trade.crowded) })),
  { group: 'Owners here get many sales emails', trades: TRADES.filter((trade) => trade.crowded) },
];

/** For "Surprise me": trades where one lost customer costs the owner real money. */
const GOOD_TRADES = TRADES.filter((trade) => !trade.crowded && ['high', 'very_high'].includes(trade.jobValue));

const COUNTRIES_AND_CITIES: Record<
  string,
  { flag: string; countryCode: string; cities: string[] }
> = {
  'United States': {
    flag: '🇺🇸',
    countryCode: 'US',
    cities: [
      'Miami, FL',
      'Austin, TX',
      'Raleigh, NC',
      'Washington, DC',
      'Denver, CO',
      'Atlanta, GA',
      'Huntsville, AL',
      'Oklahoma City, OK',
      'Colorado Springs, CO',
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
};

export const SearchForm: React.FC<SearchFormProps> = ({ onStartRun, onCancelRun, isLoading, progressMessage, compact }) => {
  const [selectedTrade, setSelectedTrade] = useState<Trade>(INDUSTRIES[0].trades[0]);
  const [customIndustry, setCustomIndustry] = useState('');
  const [isCustomIndustry, setIsCustomIndustry] = useState(false);

  const [selectedCountry, setSelectedCountry] = useState('United States');
  const [selectedCity, setSelectedCity] = useState(
    COUNTRIES_AND_CITIES['United States'].cities[0]
  );
  const [customCity, setCustomCity] = useState('');
  const [isCustomCity, setIsCustomCity] = useState(false);

  const [limit, setLimit] = useState(10);
  const [minQualifyingScore, setMinQualifyingScore] = useState(45);

  // When country changes, reset city dropdown to the first city of that country
  const handleCountryChange = (country: string) => {
    setSelectedCountry(country);
    setIsCustomCity(false);
    setCustomCity('');
    if (COUNTRIES_AND_CITIES[country]?.cities?.length > 0) {
      setSelectedCity(COUNTRIES_AND_CITIES[country].cities[0]);
    }
  };

  /** People in the UK search for a "tree surgeon", not for a "tree service". */
  const nameOf = (trade: Trade) => (selectedCountry === 'United Kingdom' && trade.ukName) || trade.name;

  const pickRandomTrade = () => {
    const others = GOOD_TRADES.filter((trade) => trade !== selectedTrade);
    setIsCustomIndustry(false);
    setSelectedTrade(others[Math.floor(Math.random() * others.length)]);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    const categoryToSend = isCustomIndustry ? customIndustry.trim() : nameOf(selectedTrade);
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
            <p className="text-[13px] text-[#736B60] dark:text-[#8b949e] mt-1.5 leading-relaxed max-w-2xl">
              Choose a business type, a place and how many leads you want. Prospera finds the businesses, reads their websites and their worst reviews, and writes a draft for you to review.
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={pickRandomTrade}
          disabled={isLoading}
          className="px-2.5 py-1 rounded-full border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] hover:bg-[#F4F1EA] dark:hover:bg-[#30363d] text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9] flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
          title="Pick a trade where one lost customer costs a lot"
        >
          <Sparkles className="h-3 w-3 text-[#5B7F63] dark:text-[#7ee787]" />
          <span>Surprise me</span>
        </button>
      </div>

      <form onSubmit={handleSubmit} className={compact ? 'space-y-3.5' : 'space-y-6'}>
        <div className={compact ? 'flex flex-col gap-3' : 'grid grid-cols-1 md:grid-cols-12 gap-4'}>
          {/* 1. Industry / Category Dropdown */}
          <div className={`${compact ? 'w-full' : 'md:col-span-6'} space-y-1`}>
            <div className="flex items-center justify-between">
              <label htmlFor={isCustomIndustry ? 'search-custom-category-input' : 'search-industry-select'} className="flex items-center gap-1.5 text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9] truncate">
                <Building2 className="h-3.5 w-3.5 text-[#736B60] dark:text-[#8b949e] shrink-0" strokeWidth={1.75} />
                <span>Industry</span>
              </label>
              <button
                type="button"
                onClick={() => setIsCustomIndustry(!isCustomIndustry)}
                disabled={isLoading}
                className="px-1 py-0.5 text-[12px] font-medium text-[#4B6B53] dark:text-[#7ee787] underline underline-offset-2 decoration-[#CDDCC9] hover:decoration-current disabled:opacity-50 cursor-pointer shrink-0"
              >
                {isCustomIndustry ? 'Choose from list' : 'Type my own'}
              </button>
            </div>

            {isCustomIndustry ? (
              <input
                id="search-custom-category-input"
                type="text"
                value={customIndustry}
                onChange={(e) => setCustomIndustry(e.target.value)}
                placeholder="For example: tree care"
                autoFocus
                className="w-full bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-xl px-3 py-2 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc] placeholder-[#857C70] dark:placeholder-[#6e7681] transition-all outline-none"
                disabled={isLoading}
                required
              />
            ) : (
              <div className="relative">
              <select
                id="search-industry-select"
                value={selectedTrade.name}
                onChange={(e) => setSelectedTrade(TRADES.find((trade) => trade.name === e.target.value)!)}
                className="w-full appearance-none bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-xl pl-3 pr-9 py-2 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc] transition-all outline-none cursor-pointer truncate"
                disabled={isLoading}
              >
                {INDUSTRIES.map(({ group, trades }) => (
                  <optgroup key={group} label={group}>
                    {trades.map((trade) => <option key={trade.name} value={trade.name}>{nameOf(trade)}</option>)}
                  </optgroup>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#736B60] dark:text-[#8b949e]" />
              </div>
            )}
          </div>

          {/* 2. Country Dropdown */}
          <div className={`${compact ? 'w-full' : 'md:col-span-3'} space-y-1`}>
            <label htmlFor="search-country-select" className="flex items-center gap-1.5 text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9]">
              <Globe2 className="h-3.5 w-3.5 text-[#736B60] dark:text-[#8b949e] shrink-0" strokeWidth={1.75} />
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
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#736B60] dark:text-[#8b949e]" />
            </div>
          </div>

          {/* 3. City Dropdown */}
          <div className={`${compact ? 'w-full' : 'md:col-span-3'} space-y-1`}>
            <div className="flex items-center justify-between">
              <label htmlFor={isCustomCity ? 'search-custom-city-input' : 'search-city-select'} className="flex items-center gap-1.5 text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9]">
                <MapPin className="h-3.5 w-3.5 text-[#736B60] dark:text-[#8b949e] shrink-0" strokeWidth={1.75} />
                <span>City</span>
              </label>
              <button
                type="button"
                onClick={() => setIsCustomCity(!isCustomCity)}
                disabled={isLoading}
                className="px-1 py-0.5 text-[12px] font-medium text-[#4B6B53] dark:text-[#7ee787] underline underline-offset-2 decoration-[#CDDCC9] hover:decoration-current disabled:opacity-50 cursor-pointer"
              >
                {isCustomCity ? 'Choose from list' : 'Type my own'}
              </button>
            </div>

            {isCustomCity ? (
              <input
                id="search-custom-city-input"
                type="text"
                value={customCity}
                onChange={(e) => setCustomCity(e.target.value)}
                placeholder={selectedCountry === 'United Kingdom' ? 'For example: Oxford' : 'For example: Portland, OR'}
                autoFocus
                className="w-full bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-xl px-3 py-2 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc] placeholder-[#857C70] dark:placeholder-[#6e7681] transition-all outline-none"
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
              <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#736B60] dark:text-[#8b949e]" />
              </div>
            )}
          </div>

          {/* 4. Batch Limit Dropdown */}
          <div className={`${compact ? 'w-full' : 'md:col-span-2'} space-y-1`}>
            <label htmlFor="search-limit-select" className="flex items-center gap-1.5 text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9]">
              <Sliders className="h-3.5 w-3.5 text-[#736B60] dark:text-[#8b949e] shrink-0" strokeWidth={1.75} />
              <span>How many leads</span>
            </label>
            <div className="relative">
              <select
                id="search-limit-select"
                value={limit}
                onChange={(e) => setLimit(Number(e.target.value))}
                className="w-full appearance-none bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-xl pl-3 pr-9 py-2 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc] transition-all outline-none cursor-pointer truncate"
                disabled={isLoading}
              >
                <option value={5}>5 leads</option>
                <option value={10}>10 leads</option>
                <option value={15}>15 leads</option>
                <option value={25}>25 leads</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#736B60] dark:text-[#8b949e]" />
            </div>
          </div>

          <div className={`${compact ? 'w-full' : 'md:col-span-2'} space-y-1`}>
            <label htmlFor="search-min-score-select" className="flex items-center gap-1.5 text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9]">
              <Gauge className="h-3.5 w-3.5 text-[#736B60] dark:text-[#8b949e] shrink-0" strokeWidth={1.75} />
              <span>Lowest score to accept</span>
            </label>
            <div className="relative">
              <select
                id="search-min-score-select"
                value={minQualifyingScore}
                onChange={(e) => setMinQualifyingScore(Number(e.target.value))}
                className="w-full appearance-none bg-[#FAF8F4] dark:bg-[#0d1117] border border-[#E6E0D4] dark:border-[#30363d] focus:border-[#5B7F63] focus:ring-2 focus:ring-[#5B7F63]/15 rounded-xl pl-3 pr-9 py-2 text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc] transition-all outline-none cursor-pointer truncate"
                disabled={isLoading}
              >
                <option value={0}>Any score</option>
                <option value={45}>45 or more (recommended)</option>
                <option value={60}>60 or more (strong)</option>
                <option value={75}>75 or more (only the best)</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#736B60] dark:text-[#8b949e]" />
            </div>
          </div>
        </div>

        {/* What will be searched */}
        <div className="bg-[#FAF8F4] dark:bg-[#21262d] border border-[#F0EBE0] dark:border-[#30363d] rounded-xl p-2.5 space-y-1.5 text-[12px] text-[#58524A] dark:text-[#c9d1d9] leading-normal">
          <p className="break-words">
            {isLoading ? 'Searching for' : 'Will search for'} <strong>{isCustomIndustry ? customIndustry.trim() || 'your industry' : nameOf(selectedTrade)}</strong> in <strong>{isCustomCity ? customCity.trim() || 'your city' : selectedCity}</strong>.
          </p>
          <p className="text-[#736B60] dark:text-[#8b949e]">
            Every business that is found is kept. The next search for the same trade and city starts with them and costs nothing.
          </p>
        </div>
        {isLoading && progressMessage && (
          <div className="flex items-start gap-2 rounded-xl border border-[#CAD8E2] dark:border-[#30363d] bg-[#F2F6F8] dark:bg-[#21262d] px-3 py-2 text-[12px] text-[#5C7690] dark:text-[#79c0ff]" role="status">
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
                <span>Searching…</span>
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

          <div className="text-[11px] text-[#736B60] dark:text-[#8b949e] flex items-center justify-center gap-1.5 text-center">
            <ShieldCheck className="h-3 w-3 text-[#5B7F63] dark:text-[#7ee787] shrink-0" strokeWidth={1.75} />
            <span>Nothing is sent without your approval</span>
          </div>
        </div>
      </form>
    </div>
  );
};
