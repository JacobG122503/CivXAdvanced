/** Message shapes between the main thread and the sim worker. */
import type { BBox } from './types';

export interface SnapshotMsg {
  type: 'snapshot';
  t: number;
  n: number;
  pos: Float64Array;
  /** stage index | state index << 3 | 64 when in a car */
  meta: Uint8Array;
  ids: Int32Array;
  /** Heading of those in a car: 0-255 for a full turn clockwise from north. */
  heading: Uint8Array;
  /** Households on the road or in the air off the map: lng, lat, heading (degrees), 1 = flying. */
  trips: Float64Array;
  tripN: number;
  /** The first person of each travelling household, and how many travel together. */
  tripIds: Int32Array;
  tripSize: Uint8Array;
}

/** Sent ~10 times a second: the date line and time controls. */
export interface ClockMsg {
  type: 'clock';
  date: string;
  year: number;
  /** Sim seconds per real second. */
  speed: number;
  paused: boolean;
  /** A year skip in progress. */
  skip: { done: number; years: number; label: string } | null;
  lagging: boolean;
  /** The camera jumped somewhere and the clock waits while it loads. */
  loading: boolean;
}

export interface StatsMsg {
  type: 'stats';
  year: number;
  activePop: number;
  worldPop: number;
  migrating: number;
  births: number;
  deaths: number;
  lastBirths: number;
  lastDeaths: number;
  employment: number;
  avgAge: number;
  households: number;
  everLived: number;
  generations: number;
  countries: number;
  towns: number;
  favorites: number;
  stages: number[];
  history: { year: number; pop: number }[];
}

export interface RegionsMsg {
  type: 'regions';
  n: number;
  ids: Int32Array;
  lng: Float64Array;
  lat: Float64Array;
  pop: Float32Array;
  state: Uint8Array;
  growth: Float32Array;
  labels: string[];
  active: { id: number; bbox: BBox; pinned: boolean; loading: boolean }[];
  flows: { from: [number, number]; to: [number, number]; count: number }[];
  /** One entry per town (all its grid cells together); id is the cell at its centre. */
  towns: { n: number; ids: Int32Array; lng: Float64Array; lat: Float64Array; pop: Float32Array; names: string[] };
}

export interface PersonRef {
  id: number;
  name: string;
  age?: number;
  alive: boolean;
  sex?: 'M' | 'F';
  /** Spawned by the player. */
  spawned?: boolean;
  fav?: boolean;
  note?: string;
}

/** A stretch of someone's day: minutes from midnight. */
export interface DaySegment {
  from: number;
  to: number;
  state: string;
  label?: string;
}

export interface StoryLine {
  date: string;
  text: string;
  refs?: PersonRef[];
}

export interface PersonInfo {
  type: 'personInfo';
  id: number;
  alive: boolean;
  name: string;
  sex: 'M' | 'F';
  age: number;
  ageDays: number;
  born: string;
  bornIn: string;
  died?: string;
  diedIn?: string;
  birthdayIn?: number;
  gen: number;
  spawned: boolean;
  custom: boolean;
  favorite: boolean;
  stage?: string;
  state?: string;
  /** What they're doing, in words. */
  doing?: string;
  /** What they do next, and when. */
  next?: { text: string; at: string; inMin: number } | null;
  /** Today's routine. */
  day?: DaySegment[];
  nowMin?: number;
  /** "Town, Country". */
  where?: string;
  region?: { id: number; label: string };
  home?: { id: number; label: string; pos?: [number, number] };
  homeless?: boolean;
  work?: { id: number; label: string; pos?: [number, number] };
  school?: { id: number; label: string; pos?: [number, number] };
  destination?: string;
  eta?: string;
  /** "Since 2031 · moved here for work". */
  settled?: (string | PersonRef)[];
  /** What they live on: "Wage", "Pension", "Partner's wage", ... */
  income?: string;
  /** Schooling, work and money. */
  money?: PersonMoney;
  /** Character, friends, health, the law, business, property, office. */
  life?: PersonLife;
  household: PersonRef[];
  partner: PersonRef | null;
  partnerSince?: string;
  married?: boolean;
  marriedSince?: string;
  /** Former partners and spouses (living or not). */
  exes?: PersonRef[];
  /** The family name they were born with, when it differs. */
  birthName?: string;
  latePartner?: PersonRef | null;
  parents: PersonRef[];
  children: PersonRef[];
  siblings: PersonRef[];
  grandparents: PersonRef[];
  counts: { kids: number; grandkids: number; desc: number; livingDesc: number; siblings: number; moves: number; towns: number; ancestors: number; founders: number; yearsHere: number };
  story: StoryLine[];
  path: Float64Array | null;
  /** Where they are (or, off the map, where their routine has them). */
  pos: [number, number] | null;
  /** Visible on the map right now. */
  awake: boolean;
}

/** A person's schooling, work and money (US$ at local purchasing power; monthly unless yearly). */
export interface PersonMoney {
  edu: string;
  /** Degree under way: "Bachelor's · University of Iceland · 2 years left". */
  studying?: string;
  /** "Nurse", with where. */
  job?: string;
  where?: string;
  /** Yearly pay before tax (current job, else the last one). */
  wage: number;
  working: boolean;
  /** "Working", "Studying", "Looking for work · 4 mo", "Retired", ... */
  status: string;
  exp: number;
  aptitude: string;
  /** Own monthly income after tax. */
  income: number;
  peak: number;
  cash: number;
  loan: number;
  /** Household: size, income and spending by kind, home, food. */
  hh?: {
    size: number;
    income: number;
    wages: number;
    pensions: number;
    benefits: number;
    tax: number;
    housing: number;
    food: number;
    transport: number;
    tuition: number;
    other: number;
    loans: number;
    spend: number;
    savings: number;
    tenure: string;
    homeValue: number;
    mortgage: number;
    rent: number;
    fed: number;
    arrears: number;
  };
  hungry: boolean;
}

/** The rest of a life: character, friends, health, the law, business, property, office. */
export interface PersonLife {
  traits: string[];
  friends: { ref: PersonRef; how: string }[];
  /** "Long-term condition", "Disability", "In hospital". */
  health: string[];
  /** "In prison until 2045". */
  prison?: string;
  record: number;
  business?: BizInfo;
  /** Owner of the business they work for, or the public employer. */
  employer?: string;
  landlord?: PersonRef;
  homesLet?: { n: number; town: string; value: number };
  shares: number;
  worth: number;
  /** "Mayor of Ede since 2031". */
  mayor?: string;
  /** "Grew up poor". */
  origin?: string;
  /** How a long move is being made, and where they are on it. */
  travel?: string;
}

/** A business, for the panels. */
export interface BizInfo {
  id: number;
  name: string;
  sector: string;
  owner: PersonRef | null;
  founder: PersonRef | null;
  /** Year it opened; generations of the family running it. */
  founded: number;
  gen: number;
  staff: number;
  revenue: number;
  profit: number;
  /** What the owner took out last year; money in the bank. */
  drawn: number;
  cash: number;
  /** Building on the map, if any. */
  building: number | null;
  town: string;
}

/** A town's government, for the town view. */
export interface GovInfo {
  mayor: PersonRef | null;
  /** Year the mayor took office, terms served, year of the next election. */
  since: number;
  terms: number;
  next: number;
  tax: number;
  areas: string[];
  spend: number[];
  /** What the spending buys against the usual (1). */
  q: number[];
  treasury: number;
  revenue: number;
  crimes: number;
  past: PersonRef[];
}

/** Yearly figures for the charts. */
export interface Series {
  y: number[];
  [k: string]: number[];
}

export interface TreeNode {
  id: number;
  first: string;
  last: string;
  sex: 'M' | 'F';
  born: number;
  died: number | null;
  age: number;
  spawned: boolean;
  fav: boolean;
  gen: number;
  mother: number;
  father: number;
  partner: number;
  kids: number[];
}

export interface FamilyTreeMsg {
  type: 'familyTree';
  root: number;
  nodes: TreeNode[];
}

export interface FavoriteEntry extends PersonRef {
  doing: string;
  where: string;
  pos: [number, number] | null;
}

export interface FavoritesMsg {
  type: 'favorites';
  list: FavoriteEntry[];
}

export interface PeopleMsg {
  type: 'people';
  seq: number;
  q: string;
  total: number;
  list: FavoriteEntry[];
}

export interface ChronicleLine {
  date: string;
  parts: (string | PersonRef)[];
  fav: boolean;
  big: boolean;
}

export interface WorldStatsMsg {
  type: 'worldStats';
  date: string;
  years: number;
  living: number;
  ever: number;
  births: number;
  deaths: number;
  spawned: number;
  households: number;
  avgHousehold: number;
  couples: number;
  married: number;
  divorced: number;
  alone: number;
  favorites: number;
  singles: number;
  avgAge: number;
  lifeExp: number;
  employment: number;
  unemployed: number;
  students: number;
  retired: number;
  homeless: number;
  stages: number[];
  gens: { gen: number; count: number }[];
  maxGen: number;
  countries: { name: string; count: number; id: number }[];
  nCountries: number;
  towns: { name: string; country: string; count: number; id: number }[];
  nTowns: number;
  records: { label: string; ref?: PersonRef; value: string }[];
  surnames: { name: string; count: number }[];
  boys: { name: string; count: number }[];
  girls: { name: string; count: number }[];
  pyramid: number[];
  history: { year: number; pop: number }[];
  chronicle: ChronicleLine[];
  favs: FavSummary;
  econ: EconSummary;
  /** The world economy now, and year by year. */
  market: { phase: string; growth: number; inflation: number; cpi: number; stock: number; stockRet: number; reforms: number; phaseYears: number };
  econHist: Series;
  /** Life expectancy by income fifth (poorest first; 0 = not enough deaths yet). */
  lifeByIncome: number[];
  dynasties: { name: string; country: string; worth: number; n: number; top: PersonRef }[];
  businesses: number;
  bigBusinesses: BizInfo[];
  prisoners: number;
  landlords: number;
}

/** Everyone the player has favourited, at a glance. */
export interface FavSummary {
  alive: number;
  dead: number;
  kids: number;
  descendants: number;
  livingDescendants: number;
  avgAge: number;
  couples: number;
  towns: { name: string; country: string; count: number; id: number }[];
  countries: number;
  list: FavoriteEntry[];
  news: ChronicleLine[];
}

/** One row of a place's people list. */
export interface PlacePerson extends PersonRef {
  role: string;
  years: number;
  /** Job title and yearly pay, and net worth. */
  job?: string;
  wage?: number;
  worth?: number;
}

/** Money and schooling across a place or group (US$ at local purchasing power). */
export interface EconSummary {
  adults: number;
  working: number;
  unemployed: number;
  studying: number;
  retired: number;
  medianWage: number;
  meanWage: number;
  payroll: number;
  medianIncome: number;
  /** Net worth at the 10th, 25th, 50th, 75th, 90th, 99th percentile. */
  wealth: number[];
  totalWealth: number;
  gini: number;
  /** Schooling of people 25+, by level (none, high school, bachelor's, master's, doctorate). */
  edu: number[];
  homeless: number;
  hungry: number;
  poor: number;
  households: number;
  owners: number;
  mortgaged: number;
  renters: number;
  studentDebt: number;
  debtors: number;
  jobs: { occ: number; title: string; count: number; wage: number }[];
  /** Workers by sector, and the sectors' names. */
  sectors: number[];
  sectorNames: string[];
  richest: { ref: PersonRef; v: number }[];
  earners: { ref: PersonRef; v: number }[];
  /** For a town: food costs against normal, share of food needs met nearby, health care, rent of a typical home. */
  place?: { foodPrice: number; foodSupply: number; healthCare: number; rent: number; wageLevel: number; priceIndex: number };
}

/** A town (every region sharing its name in one country) or a whole country. */
export interface PlaceStatsMsg {
  type: 'placeStats';
  kind: 'town' | 'country' | 'group';
  id: number;
  /** For a group: its filter, e.g. "gen:3|town:812". */
  group?: string;
  /** registry: the group includes the dead (fewer stats, ages are at death). */
  mode: 'living' | 'registry';
  name: string;
  country: string;
  /** The town's state (province, ...), '' if unknown. */
  state?: string;
  countryId: number;
  date: string;
  regions: number;
  pos: [number, number] | null;
  living: number;
  alive?: number;
  dead?: number;
  households: number;
  avgHousehold: number;
  couples: number;
  singles: number;
  alone: number;
  avgAge: number;
  employment: number;
  unemployed: number;
  students: number;
  retired: number;
  homeless: number;
  spawned: number;
  bornHere: number;
  homes: { cap: number; used: number };
  jobs: { cap: number; used: number };
  year: { births: number; deaths: number; inMig: number; outMig: number };
  lastYear: { births: number; deaths: number; inMig: number; outMig: number };
  stages: number[];
  pyramid: number[];
  gens: { gen: number; count: number }[];
  history: { year: number; pop: number }[];
  surnames: { name: string; count: number }[];
  families: { lead: PersonRef; size: number; members: PersonRef[] }[];
  people: PlacePerson[];
  peopleTotal: number;
  cameFrom: { name: string; count: number; id: number }[];
  leftFor: { name: string; count: number; id: number }[];
  towns: { name: string; count: number; id: number; country?: string }[];
  countries?: { name: string; count: number; id: number }[];
  records: { label: string; ref?: PersonRef; value: string }[];
  favorites: PersonRef[];
  econ?: EconSummary;
  /** A town's government, businesses and yearly figures; a country's rules. */
  gov?: GovInfo;
  businesses?: BizInfo[];
  nBusinesses?: number;
  hist?: Series;
  rules?: string[];
}

export interface RegionInfo {
  type: 'regionInfo';
  id: number;
  label: string;
  country: string;
  state: string;
  pinned: boolean;
  loading: boolean;
  bbox: BBox;
  pop: number;
  households: number;
  homeCap: number;
  jobCap: number;
  schoolCap: number;
  capKnown: boolean;
  occHomes: number;
  occJobs: number;
  stats: { births: number; deaths: number; inMig: number; outMig: number };
  lastYear: { births: number; deaths: number; inMig: number; outMig: number };
  pyramid: number[];
  history: number[];
  inflows: { label: string; count: number }[];
  outflows: { label: string; count: number }[];
  surnames: { name: string; count: number }[];
}

export interface BuildingInfo {
  type: 'buildingInfo';
  id: number;
  name?: string;
  kind: number;
  roles: string[];
  area: number;
  homeCap: number;
  households: number;
  reserved: number;
  residents: PersonRef[];
  workerRefs: PersonRef[];
  jobCap: number;
  workers: number;
  schoolCap: number;
  students: number;
  region: string;
  pos: [number, number];
  biz?: BizInfo;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
/** The report at the end of a year skip; pairs are [before, after]. */
export interface SkipSummaryMsg {
  type: 'skipSummary';
  from: string;
  to: string;
  years: number;
  /** What the skip covered ("2 years and 3 months"). */
  label?: string;
  world: [number, number];
  individuals: [number, number];
  households: [number, number];
  avgAge: [number, number];
  employment: [number, number];
  stages: [number[], number[]];
  births: number;
  deaths: number;
  couples: number;
  weddings: number;
  divorces: number;
  breakUps: number;
  moved: number;
  /** Money and schooling over the skip: [before, after] medians and counts. */
  money: {
    income: [number, number];
    wealth: [number, number];
    homeless: [number, number];
    degrees: [number, number];
    graduates: number;
    freshmen: number;
    promotions: number;
    layoffs: number;
    homesBought: number;
    evictions: number;
  };
  /** The economy and society over the skip: counts, and prices and shares now against then (×). */
  society: {
    recessions: number;
    crashes: number;
    founded: number;
    bankrupt: number;
    elections: number;
    hospital: number;
    crimes: number;
    murders: number;
    convictions: number;
    jailed: number;
    homesBuilt: number;
    rentalsBought: number;
    feuds: number;
    refused: number;
    inflation: number;
    stocks: number;
    reforms: number;
  };
  deathAge: number;
  oldestDeath: { id: number; name: string; age: number } | null;
  oldest: { id: number; name: string; age: number } | null;
  mostKids: { id: number; name: string; count: number } | null;
  biggest: { id: number; name: string; size: number } | null;
  boys: { name: string; count: number }[];
  girls: { name: string; count: number }[];
  surnames: { name: string; count: number }[];
  /** id: a region of the town (-1 when unknown). */
  towns: { name: string; id: number; before: number; after: number }[];
  flows: { from: string; to: string; fromId: number; toId: number; count: number }[];
  favs: SkipFavs | null;
}

/** A town name that opens the town's view. */
export interface TownRef {
  town: string;
  id: number;
}

/** What happened to the player's favourites during a skip. */
export interface SkipFavs {
  alive: [number, number];
  died: number;
  couples: number;
  weddings: number;
  splits: number;
  kids: number;
  grandkids: number;
  later: number;
  moved: number;
  towns: number;
  list: {
    who: PersonRef;
    /** Each fact is text with people and towns woven in. */
    facts: (string | PersonRef | TownRef)[][];
    where: TownRef | null;
    doing: string;
  }[];
}

/** One setting an action asks for. */
export interface DebugParam {
  key: string;
  label: string;
  type: 'num' | 'text' | 'select' | 'bool' | 'person' | 'building';
  value?: number | string | boolean;
  /** For a person already chosen: their name. */
  valueLabel?: string;
  options?: [number | string, string][];
  min?: number;
  max?: number;
  step?: number;
}
export interface DebugAction {
  id: string;
  label: string;
  params?: DebugParam[];
  danger?: boolean;
}
/** Everything that can be done to a person, building or town. */
export interface DebugMenuMsg {
  type: 'debugMenu';
  target: 'person' | 'building' | 'town';
  id: number;
  title: string;
  sub: string;
  groups: { name: string; actions: DebugAction[] }[];
}

/** A line of news: when, and what (names are people). */
export interface NewsItem {
  seq: number;
  date: string;
  parts: (string | PersonRef)[];
  /** How the person is related to the one followed. */
  rel?: string;
}

export type AnyMsg = { type: string; [k: string]: any };
