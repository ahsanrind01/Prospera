/**
 * What we know about each trade. One table feeds the search form, the order in
 * which businesses are researched, the signals and the score.
 *
 * `jobValue` is a planning band for one normal job, used only to order leads:
 * low under $150, medium under $400, high under $1,500, very_high above. It is
 * never shown to a business and never used as a claim.
 */
export type JobValue = 'low' | 'medium' | 'high' | 'very_high';
/** When a customer needs an answer. A late answer loses urgent, appointment and evening work. */
export type Demand = 'urgent' | 'appointment' | 'evening' | 'planned';

export interface Trade {
  name: string;
  /** What to search for in the UK, when people there use another word. */
  ukName?: string;
  /** Whole words of the Google category that mean this trade. */
  match: RegExp;
  jobValue: JobValue;
  demand: Demand;
  /** Owners in these trades get sales emails every day, so they come last. Not a ban. */
  crowded?: boolean;
  /** The same people come back every week or month: members, students, patients of a course. */
  regulars?: boolean;
}

const words = (list: string) => new RegExp(`\\b(?:${list})\\b`, 'i');

/** The first match wins, so narrow trades stand before wide ones. */
export const TRADE_GROUPS: ReadonlyArray<[string, readonly Trade[]]> = [
  ['Homes: urgent jobs', [
    { name: 'Water damage restoration', ukName: 'Flood and fire damage restoration', match: words('(?:water|flood|fire|storm) (?:damage|restoration).*|damage restoration.*|mold (?:remediation|removal|inspector).*|mould removal.*'), jobValue: 'very_high', demand: 'urgent' },
    { name: 'Tree service', ukName: 'Tree surgeon', match: words('tree (?:service|surgeon|removal|care).*|arborist.*'), jobValue: 'high', demand: 'urgent' },
    { name: 'Garage doors', match: words('garage doors?.*'), jobValue: 'medium', demand: 'urgent' },
    { name: 'Septic service', ukName: 'Septic tank service', match: words('septic.*'), jobValue: 'high', demand: 'urgent' },
    { name: 'Drain cleaning', ukName: 'Drainage company', match: words('drain(?:age|s)?.*|sewer.*|sewage.*'), jobValue: 'medium', demand: 'urgent' },
    { name: 'Pest control', match: words('pest control.*|exterminators?|wildlife control.*|bee removal.*'), jobValue: 'medium', demand: 'urgent' },
    { name: 'Locksmith', match: words('locksmiths?.*'), jobValue: 'medium', demand: 'urgent' },
    { name: 'Appliance repair', match: words('appliance repair.*|appliance service.*|(?:washer|dryer|refrigerator|oven) repair.*'), jobValue: 'medium', demand: 'urgent' },
    { name: 'Chimney service', ukName: 'Chimney sweep', match: words('chimneys?.*'), jobValue: 'medium', demand: 'planned' },
    { name: 'Glass and window repair', ukName: 'Glazier', match: words('glaziers?|glass (?:repair|& mirror|and mirror).*|window repair.*'), jobValue: 'medium', demand: 'urgent' },
    { name: 'Electrician', match: words('electricians?|electrical (?:installation|repair|contractor|service).*'), jobValue: 'medium', demand: 'urgent' },
    { name: 'Plumber', match: words('plumb(?:er|ers|ing).*|water heater.*|hot water system.*|gas (?:installation|engineer).*|boiler.*'), jobValue: 'high', demand: 'urgent', crowded: true },
    { name: 'Heating and cooling', ukName: 'Heating engineer', match: words('hvac.*|heating.*|air condition(?:ing|er).*|furnace.*|ventilation.*'), jobValue: 'high', demand: 'urgent', crowded: true },
    { name: 'Roofer', match: words('roof(?:er|ers|ing)?.*'), jobValue: 'very_high', demand: 'urgent', crowded: true },
  ]],
  ['Homes: planned jobs', [
    { name: 'Solar installer', match: words('solar.*'), jobValue: 'very_high', demand: 'planned', crowded: true },
    { name: 'Foundation repair', ukName: 'Damp proofing', match: words('foundation (?:repair|contractor).*|waterproofing.*|basement.*|damp proof.*|underpinning.*'), jobValue: 'very_high', demand: 'planned' },
    { name: 'Fence contractor', ukName: 'Fencing contractor', match: words('fenc(?:e|es|ing).*'), jobValue: 'very_high', demand: 'planned' },
    { name: 'Pool service', ukName: 'Swimming pool service', match: words('(?:swimming )?pools? (?:cleaning|contractor|service|repair|maintenance|builder|supply).*|hot tub.*'), jobValue: 'high', demand: 'planned' },
    { name: 'Paving and concrete', ukName: 'Driveway company', match: words('pav(?:ing|er|ers).*|concrete.*|asphalt.*|driveways?.*|masonry.*|mason'), jobValue: 'very_high', demand: 'planned' },
    { name: 'Lawn care', match: words('lawn.*|sprinkler.*|irrigation.*'), jobValue: 'medium', demand: 'planned' },
    { name: 'Landscaper', match: words('landscap(?:er|ers|ing|e).*|gardeners?.*|garden (?:design|service|landscaping).*'), jobValue: 'high', demand: 'planned' },
    { name: 'Gutter service', match: words('gutters?.*'), jobValue: 'medium', demand: 'planned' },
    { name: 'Insulation contractor', match: words('insulation.*'), jobValue: 'very_high', demand: 'planned' },
    { name: 'Pressure washing', match: words('(?:pressure|power|jet) washing.*|window cleaning.*'), jobValue: 'medium', demand: 'planned' },
    { name: 'Cleaning service', match: words('(?:house|carpet|rug|upholstery|office|commercial|domestic) clean(?:er|ing).*|clean(?:ers|ing) (?:service|company).*|janitorial.*|maid service.*'), jobValue: 'medium', demand: 'planned' },
    { name: 'Junk removal', ukName: 'Waste removal', match: words('(?:junk|waste|rubbish|debris) removal.*|house clearance.*|dumpster.*|skip hire.*'), jobValue: 'medium', demand: 'planned' },
    { name: 'Painter', ukName: 'Painter and decorator', match: words('painters?.*|painting.*|decorators?'), jobValue: 'very_high', demand: 'planned' },
    { name: 'Flooring contractor', match: words('floor(?:ing|s)?.*|tile contractor.*|tilers?|carpet installer.*'), jobValue: 'very_high', demand: 'planned' },
    { name: 'Windows and doors', match: words('(?:window|door|double glazing|conservatory).*(?:install|supplier|contractor|service).*|windows? (?:and|&) doors?.*|double glazing.*'), jobValue: 'very_high', demand: 'planned' },
    { name: 'Movers', ukName: 'Removals company', match: words('mov(?:ers?|ing) .*|movers|removals?(?: compan.*| service.*)?|house removals.*'), jobValue: 'high', demand: 'planned' },
    { name: 'Handyman', match: words('handy(?:man|woman|person).*|property maintenance.*'), jobValue: 'medium', demand: 'planned' },
    { name: 'Remodeler', ukName: 'Builder', match: words('remodel(?:er|ing).*|renovation.*|(?:general|building|deck|kitchen|bathroom|siding|drywall|construction) (?:contractor|company|builder|fitter|renovator).*|builders?|home builder.*|cabinet maker.*|carpenters?|joiner|loft conversion.*|contractors?'), jobValue: 'very_high', demand: 'planned' },
  ]],
  ['Vehicles', [
    { name: 'Towing', ukName: 'Breakdown recovery', match: words('tow(?:ing)?.*|roadside assistance.*|vehicle recovery.*|breakdown.*'), jobValue: 'medium', demand: 'urgent' },
    { name: 'Auto glass', ukName: 'Windscreen repair', match: words('auto glass.*|wind(?:shield|screen).*'), jobValue: 'medium', demand: 'urgent' },
    { name: 'Auto body shop', ukName: 'Car body repair', match: words('(?:auto|car) (?:body|dent).*|body shop.*|dent removal.*'), jobValue: 'high', demand: 'planned' },
    { name: 'Car detailing', ukName: 'Car valeting', match: words('.*detailing.*|.*valeting.*|car wash.*'), jobValue: 'medium', demand: 'planned' },
    { name: 'Auto repair', ukName: 'Car garage', match: words('(?:auto|car|vehicle|truck|brake|transmission|tire|tyre) (?:repair|service|mechanic|shop|maintenance).*|mechanics?|garage|mot .*|car repair and maintenance.*'), jobValue: 'high', demand: 'appointment' },
    { name: 'Driving school', match: words('driving (?:school|instructor).*'), jobValue: 'medium', demand: 'appointment' },
  ]],
  ['Health and animals', [
    { name: 'Med spa', ukName: 'Aesthetic clinic', match: words('med(?:ical|i)?[- ]?spa.*|aesthetic.*|laser hair.*|skin care clinic.*|botox.*|cosmetic (?:clinic|surg).*|plastic surg.*'), jobValue: 'high', demand: 'appointment', crowded: true },
    { name: 'Dentist', match: words('dent(?:al|ist|ists|istry|ure).*|.*dentist.*|.*dental.*|orthodontist.*|periodontist.*|endodontist.*'), jobValue: 'high', demand: 'appointment', crowded: true },
    { name: 'Chiropractor', match: words('chiropract.*'), jobValue: 'medium', demand: 'appointment', crowded: true },
    { name: 'Physical therapist', ukName: 'Physiotherapist', match: words('physi(?:cal therap|otherap).*|osteopath.*|podiatrist.*|sports injury.*'), jobValue: 'medium', demand: 'appointment' },
    { name: 'Optician', match: words('optic(?:ian|al).*|optometrist.*|eye care.*'), jobValue: 'medium', demand: 'appointment' },
    { name: 'Hearing clinic', match: words('hearing (?:aid|clinic|centre|center).*|audiologist.*'), jobValue: 'very_high', demand: 'appointment' },
    { name: 'Pet grooming', ukName: 'Dog groomer', match: words('(?:pet|dog|cat) groom.*|mobile pet groom.*'), jobValue: 'low', demand: 'appointment' },
    { name: 'Pet boarding', ukName: 'Dog kennels', match: words('(?:pet|dog|cat) (?:boarding|day ?care|sitter|walker|trainer|hotel).*|kennels?.*|catter(?:y|ies)'), jobValue: 'medium', demand: 'appointment' },
    { name: 'Vet', match: words('vet(?:s|erinar.*)?|animal hospital.*'), jobValue: 'medium', demand: 'urgent' },
    { name: 'Counselor', ukName: 'Counsellor', match: words('counsell?ors?.*|psychotherap.*|psychologist.*|mental health.*'), jobValue: 'medium', demand: 'appointment' },
    { name: 'Clinic', match: words('.*clinic.*|doctors?|physician.*|urgent care.*'), jobValue: 'medium', demand: 'appointment' },
  ]],
  ['Beauty and fitness', [
    { name: 'Barber', match: words('barbers?.*'), jobValue: 'low', demand: 'appointment' },
    { name: 'Salon', ukName: 'Hairdresser', match: words('.*salon.*|hairdressers?|hair (?:stylist|extension|replacement).*|beauticians?|nail .*|eyelash.*|eyebrow.*|waxing.*|tanning.*'), jobValue: 'low', demand: 'appointment' },
    { name: 'Tattoo studio', match: words('tattoo.*|piercing.*'), jobValue: 'medium', demand: 'appointment' },
    { name: 'Spa or massage', match: words('(?:day |health |massage )?spas?(?: and.*)?|massage.*|sauna.*|wellness.*'), jobValue: 'low', demand: 'appointment' },
    { name: 'Gym or studio', match: words('gyms?.*|fitness.*|personal trainer.*|yoga.*|pilates.*|martial arts.*|boxing.*|dance (?:school|studio|class).*'), jobValue: 'medium', demand: 'evening', regulars: true },
  ]],
  ['Events', [
    { name: 'Event venue', match: words('.*venues?|banquet.*|wedding (?:hall|chapel|service).*|event (?:venue|hall|planner|management).*|function room.*'), jobValue: 'very_high', demand: 'evening' },
    { name: 'Caterer', match: words('cater(?:er|ers|ing).*'), jobValue: 'very_high', demand: 'evening' },
    { name: 'Photographer', match: words('.*photograph.*|videograph.*'), jobValue: 'high', demand: 'evening' },
    { name: 'Party rental', ukName: 'Marquee and party hire', match: words('party (?:equipment|rental|hire|planner).*|(?:tent|marquee|bouncy castle|bounce house|limousine|party bus).*|dj.*'), jobValue: 'high', demand: 'evening' },
  ]],
  ['Offices', [
    { name: 'Personal injury lawyer', match: words('personal injury.*|accident (?:lawyer|attorney|solicitor).*'), jobValue: 'very_high', demand: 'urgent', crowded: true },
    { name: 'Law firm', ukName: 'Solicitor', match: words('law firm.*|.*(?:lawyers?|attorneys?|solicitors?)(?: .*)?|legal services?.*|barrister.*|conveyanc.*|notary.*'), jobValue: 'very_high', demand: 'appointment' },
    { name: 'Accountant', match: words('accountants?.*|accounting.*|tax (?:preparation|consultant|advis).*|bookkeep.*|certified public.*'), jobValue: 'high', demand: 'planned' },
    { name: 'Property manager', ukName: 'Letting agent', match: words('property manag(?:er|ers|ement).*|letting agent.*|.*rental agency.*'), jobValue: 'high', demand: 'planned' },
    { name: 'Real estate agent', ukName: 'Estate agent', match: words('real estate.*|realtors?|estate agents?.*'), jobValue: 'very_high', demand: 'evening', crowded: true },
    { name: 'Insurance agency', ukName: 'Insurance broker', match: words('insurance.*'), jobValue: 'medium', demand: 'planned', crowded: true },
    { name: 'Funeral home', ukName: 'Funeral director', match: words('funeral.*|cremation.*'), jobValue: 'very_high', demand: 'urgent' },
    { name: 'Travel agency', match: words('travel agen.*|tour (?:operator|agency).*|visa .*'), jobValue: 'high', demand: 'evening' },
  ]],
  ['Children and learning', [
    { name: 'Childcare', ukName: 'Nursery', match: words('(?:child ?care|day ?care|pre-?school|nursery school|nursery|children.s nursery|kindergarten).*'), jobValue: 'high', demand: 'planned', regulars: true },
    { name: 'Language school', match: words('language school.*|(?:english|esl|spanish|french|arabic|chinese) (?:language )?(?:school|course|class|academy|instructor).*|language (?:cent(?:er|re)|course|class).*'), jobValue: 'high', demand: 'planned', regulars: true },
    { name: 'Training center', ukName: 'Training centre', match: words('(?:training|vocational|technical|computer|trade|beauty|driver training|test preparation|exam preparation|continuing education|adult education) (?:cent(?:er|re)|school|provider|institute|academy).*|test prep.*|educational (?:institution|consultant).*|.*academy|private (?:school|college).*'), jobValue: 'high', demand: 'planned', regulars: true },
    { name: 'Music or swimming school', match: words('music (?:school|instructor|lesson).*|(?:piano|guitar|violin|drum|singing) (?:school|instructor|lesson|teacher).*|swimming (?:school|instructor|lesson).*|art (?:school|class).*|drama school.*'), jobValue: 'medium', demand: 'evening', regulars: true },
    { name: 'Tutor', match: words('tutor(?:s|ing)?.*|tuition.*|learning cent(?:er|re).*'), jobValue: 'medium', demand: 'evening', regulars: true },
  ]],
  ['Food and stays', [
    { name: 'Restaurant or bar', match: words('.*restaurant.*|bars?(?: .*)?|pubs?|gastropub|bistro|diner|cafe|coffee.*|baker(?:y|ies)|pizz.*|take-?(?:away|out).*|grill|nightclub|lounge'), jobValue: 'low', demand: 'evening' },
    { name: 'Hotel', match: words('hotels?|motels?|inn|bed (?:&|and) breakfast|guest house|resort.*|holiday (?:home|apartment|park).*'), jobValue: 'medium', demand: 'evening' },
  ]],
];

export const TRADES: readonly Trade[] = TRADE_GROUPS.flatMap(([, trades]) => trades);

/** The trade behind a Google category or a search word. Null when we do not know it. */
export function findTrade(category?: string | null): Trade | null {
  const text = (category || '').trim();
  return text ? TRADES.find((trade) => trade.match.test(text)) || null : null;
}

/** Rough middle of each band in USD, for places that need one number. */
export const JOB_VALUE_USD: Record<JobValue, number> = { low: 75, medium: 250, high: 800, very_high: 3000 };
