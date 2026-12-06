/**
 * Money, food, work and schooling.
 *
 * Everyone of working age has an education (none, high school, a bachelor's, a master's, a
 * doctorate), an occupation that follows from their workplace and their schooling, and a wage that
 * grows with experience. Each household pays rent (or a mortgage), food for everyone in it,
 * getting around, tuition and the rest from what its members earn, draw as pensions or get as
 * benefits; what's left is saved, and what's missing is borrowed. A household that can't pay the
 * rent for three months is evicted, and one that can't pay for food goes hungry (which shortens
 * lives). Savings pass to the family at death.
 *
 * Prices and wages are in US dollars at the purchasing power of the country they're in (so a
 * nurse in Manila earns far less than one in Oslo, and her rent is cheaper too). A town's food
 * costs more when few people there grow, sell or cook it (it has to come from further away), and
 * its people die sooner when few work in health care.
 */
import { CONFIG } from '../config';
import { SECTOR, N_SECTORS } from '../shared/types';
import { YEAR_DAYS } from './clock';
import type { Household } from './household';
import type { Person } from './person';
import { EV } from './registry';
import type { Region } from '../world/region';
import type { Sim } from './sim';
import { rulesFor, type Rules } from './rules';
import { has, TRAIT } from './traits';
import { homeValue, invest, layoffFactor, maybeBuyRental, priceLevel, rentIncome, sellRental, sharesValue } from './market';
import { AREA, govQ } from './gov';
import { healthFactor } from './health';
import { bizValue, succession } from './business';

export const EDU = { NONE: 0, HIGH: 1, BACHELOR: 2, MASTER: 3, DOCTORATE: 4 } as const;
export const EDU_NAMES = ['No diploma', 'High school', "Bachelor's", "Master's", 'Doctorate'];
/** Years each degree takes. */
const STUDY_YEARS = [0, 0, 4, 2, 4];

/**
 * Occupations: title, sector, rung (0: no diploma needed, 1: high school, 2: a degree, 3: a
 * higher degree or long experience) and the median yearly wage in the US. The index is the
 * occupation's id in saves: only ever append.
 */
export const JOBS: [string, number, number, number][] = [
  ['Farmhand', SECTOR.FARM, 0, 33000],
  ['Tractor driver', SECTOR.FARM, 1, 42000],
  ['Farmer', SECTOR.FARM, 1, 48000],
  ['Agronomist', SECTOR.FARM, 2, 72000],
  ['Farm manager', SECTOR.FARM, 3, 88000],
  ['Shelf stocker', SECTOR.GROCERY, 0, 32000],
  ['Cashier', SECTOR.GROCERY, 0, 30000],
  ['Butcher', SECTOR.GROCERY, 1, 39000],
  ['Baker', SECTOR.GROCERY, 1, 36000],
  ['Deli clerk', SECTOR.GROCERY, 1, 34000],
  ['Store manager', SECTOR.GROCERY, 2, 62000],
  ['District manager', SECTOR.GROCERY, 3, 95000],
  ['Dishwasher', SECTOR.FOOD, 0, 30000],
  ['Waiter', SECTOR.FOOD, 0, 32000],
  ['Line cook', SECTOR.FOOD, 1, 36000],
  ['Barista', SECTOR.FOOD, 1, 31000],
  ['Bartender', SECTOR.FOOD, 1, 34000],
  ['Chef', SECTOR.FOOD, 2, 60000],
  ['Restaurant manager', SECTOR.FOOD, 3, 70000],
  ['Stock clerk', SECTOR.RETAIL, 0, 33000],
  ['Sales assistant', SECTOR.RETAIL, 0, 33000],
  ['Shift supervisor', SECTOR.RETAIL, 1, 42000],
  ['Car mechanic', SECTOR.RETAIL, 1, 48000],
  ['Store manager', SECTOR.RETAIL, 2, 64000],
  ['Buyer', SECTOR.RETAIL, 2, 70000],
  ['Regional manager', SECTOR.RETAIL, 3, 110000],
  ['Cleaner', SECTOR.OFFICE, 0, 33000],
  ['Mail clerk', SECTOR.OFFICE, 0, 38000],
  ['Office clerk', SECTOR.OFFICE, 1, 42000],
  ['Receptionist', SECTOR.OFFICE, 1, 37000],
  ['Bookkeeper', SECTOR.OFFICE, 1, 47000],
  ['Bank teller', SECTOR.OFFICE, 1, 38000],
  ['Accountant', SECTOR.OFFICE, 2, 80000],
  ['Software developer', SECTOR.OFFICE, 2, 130000],
  ['Analyst', SECTOR.OFFICE, 2, 90000],
  ['Engineer', SECTOR.OFFICE, 2, 100000],
  ['Marketing specialist', SECTOR.OFFICE, 2, 75000],
  ['Architect', SECTOR.OFFICE, 2, 90000],
  ['Lawyer', SECTOR.OFFICE, 3, 145000],
  ['Manager', SECTOR.OFFICE, 3, 125000],
  ['Director', SECTOR.OFFICE, 3, 165000],
  ['Economist', SECTOR.OFFICE, 3, 115000],
  ['Laborer', SECTOR.INDUSTRY, 0, 38000],
  ['Warehouse worker', SECTOR.INDUSTRY, 0, 37000],
  ['Machinist', SECTOR.INDUSTRY, 1, 50000],
  ['Electrician', SECTOR.INDUSTRY, 1, 61000],
  ['Welder', SECTOR.INDUSTRY, 1, 50000],
  ['Truck driver', SECTOR.INDUSTRY, 1, 54000],
  ['Plumber', SECTOR.INDUSTRY, 1, 61000],
  ['Carpenter', SECTOR.INDUSTRY, 1, 54000],
  ['Engineer', SECTOR.INDUSTRY, 2, 100000],
  ['Production planner', SECTOR.INDUSTRY, 2, 75000],
  ['Plant manager', SECTOR.INDUSTRY, 3, 125000],
  ['Orderly', SECTOR.HEALTH, 0, 36000],
  ['Care worker', SECTOR.HEALTH, 0, 33000],
  ['Nursing assistant', SECTOR.HEALTH, 1, 39000],
  ['Pharmacy technician', SECTOR.HEALTH, 1, 40000],
  ['Paramedic', SECTOR.HEALTH, 1, 46000],
  ['Nurse', SECTOR.HEALTH, 2, 86000],
  ['Physiotherapist', SECTOR.HEALTH, 2, 99000],
  ['Pharmacist', SECTOR.HEALTH, 3, 135000],
  ['Doctor', SECTOR.HEALTH, 3, 230000],
  ['Surgeon', SECTOR.HEALTH, 3, 340000],
  ['Dentist', SECTOR.HEALTH, 3, 170000],
  ['Janitor', SECTOR.SCHOOL, 0, 36000],
  ['Cook', SECTOR.SCHOOL, 0, 32000],
  ['Teaching assistant', SECTOR.SCHOOL, 1, 33000],
  ['School bus driver', SECTOR.SCHOOL, 1, 45000],
  ['Teacher', SECTOR.SCHOOL, 2, 66000],
  ['Principal', SECTOR.SCHOOL, 3, 105000],
  ['Groundskeeper', SECTOR.UNIVERSITY, 0, 37000],
  ['Lab technician', SECTOR.UNIVERSITY, 1, 48000],
  ['Administrator', SECTOR.UNIVERSITY, 1, 45000],
  ['Lecturer', SECTOR.UNIVERSITY, 2, 75000],
  ['Researcher', SECTOR.UNIVERSITY, 2, 70000],
  ['Professor', SECTOR.UNIVERSITY, 3, 125000],
  ['Custodian', SECTOR.GOVERNMENT, 0, 36000],
  ['Clerk', SECTOR.GOVERNMENT, 1, 45000],
  ['Police officer', SECTOR.GOVERNMENT, 1, 72000],
  ['Firefighter', SECTOR.GOVERNMENT, 1, 57000],
  ['Postal worker', SECTOR.GOVERNMENT, 1, 55000],
  ['Civil servant', SECTOR.GOVERNMENT, 2, 75000],
  ['Social worker', SECTOR.GOVERNMENT, 2, 58000],
  ['Judge', SECTOR.GOVERNMENT, 3, 150000],
  ['Official', SECTOR.GOVERNMENT, 3, 115000],
  ['Housekeeper', SECTOR.HOTEL, 0, 31000],
  ['Receptionist', SECTOR.HOTEL, 1, 35000],
  ['Concierge', SECTOR.HOTEL, 1, 38000],
  ['Hotel manager', SECTOR.HOTEL, 2, 65000],
  ['General manager', SECTOR.HOTEL, 3, 100000],
  ['Porter', SECTOR.TRANSPORT, 0, 35000],
  ['Bus driver', SECTOR.TRANSPORT, 1, 50000],
  ['Train conductor', SECTOR.TRANSPORT, 1, 70000],
  ['Taxi driver', SECTOR.TRANSPORT, 1, 35000],
  ['Logistician', SECTOR.TRANSPORT, 2, 79000],
  ['Pilot', SECTOR.TRANSPORT, 2, 170000],
  ['Transport manager', SECTOR.TRANSPORT, 3, 105000],
  ['Attendant', SECTOR.CULTURE, 0, 30000],
  ['Usher', SECTOR.CULTURE, 0, 28000],
  ['Technician', SECTOR.CULTURE, 1, 45000],
  ['Fitness trainer', SECTOR.CULTURE, 1, 46000],
  ['Curator', SECTOR.CULTURE, 2, 60000],
  ['Librarian', SECTOR.CULTURE, 2, 64000],
  ['Musician', SECTOR.CULTURE, 2, 50000],
  ['Designer', SECTOR.CULTURE, 2, 60000],
  ['Director', SECTOR.CULTURE, 3, 95000],
  ['Priest', SECTOR.CULTURE, 2, 58000],
  // Owners of their own business (rung 4: nobody is promoted into them).
  ['Business owner', SECTOR.NONE, 4, 60000],
  ['Farm owner', SECTOR.FARM, 4, 58000],
  ['Shop owner', SECTOR.GROCERY, 4, 52000],
  ['Restaurant owner', SECTOR.FOOD, 4, 52000],
  ['Shop owner', SECTOR.RETAIL, 4, 55000],
  ['Company founder', SECTOR.OFFICE, 4, 80000],
  ['Contractor', SECTOR.INDUSTRY, 4, 66000],
  ['Clinic owner', SECTOR.HEALTH, 4, 110000],
  ['Hotelier', SECTOR.HOTEL, 4, 60000],
  ['Transport operator', SECTOR.TRANSPORT, 4, 58000],
  ['Studio owner', SECTOR.CULTURE, 4, 52000],
];
/** Each job's sector, flat (looked up for every worker in big loops). */
const JOB_SECTOR = Uint8Array.from(JOBS, (j) => j[1]);

/** Occupations by sector and rung. */
const LADDER: number[][][] = Array.from({ length: N_SECTORS }, () => [[], [], [], []]);
JOBS.forEach(([, s, rung], i) => {
  if (rung < 4) LADDER[s][rung].push(i);
});
/** The owner's job, by sector. */
export const OWNER_JOB: number[] = [];
JOBS.forEach(([, s, rung], i) => {
  if (rung === 4) OWNER_JOB[s] = i;
});
for (let s = 0; s < N_SECTORS; s++) OWNER_JOB[s] ??= OWNER_JOB[SECTOR.NONE];
export const ownerTitle = (sector: number) => JOBS[OWNER_JOB[sector] ?? OWNER_JOB[0]][0];
// Unknown workplaces are offices.
LADDER[SECTOR.NONE] = LADDER[SECTOR.OFFICE];

/** Share of jobs in each sector, for people working in towns that aren't loaded. */
const SECTOR_MIX = [0, 1.5, 2.5, 7.5, 8, 28, 15, 13, 6, 2, 7, 2, 4.5, 3];
const SECTOR_MIX_RURAL = [0, 12, 3, 6, 7, 16, 18, 11, 7, 0.5, 7, 3, 4.5, 3];

/**
 * GDP per person at purchasing power, thousands of US$ (about 2024): sets wages and, less
 * steeply, prices. Countries not listed get 20.
 */
const GDP: Record<string, number> = Object.fromEntries(
  (
    'US85 CA62 MX25 GT14 HN7 SV12 NI7 CR27 PA40 CU12 DO25 HT3 JM12 TT30 BS40 BB20 BZ12 CO21 VE8 EC15 PE16 BO10 CL32 AR30 UY33 ' +
    'PY17 BR22 GY50 SR20 GB58 IE100 FR61 DE70 NL76 BE68 LU110 CH90 AT72 IT58 ES52 PT46 GR40 MT60 CY55 DK78 NO100 SE68 FI62 ' +
    'IS75 EE47 LV40 LT50 PL47 CZ52 SK43 HU45 SI52 HR44 RO45 BG35 RS27 BA21 ME30 MK23 AL21 XK15 MD17 UA15 BY23 RU40 TR42 ' +
    'GE23 AM21 AZ20 KZ37 UZ11 TM18 KG7 TJ6 MN18 CN26 JP52 KR57 TW75 HK72 MO80 SG110 MY37 TH23 VN15 KH6 LA9 MM6 PH12 ID16 ' +
    'BN80 TL5 IN10 PK6.5 BD9 LK15 NP5 BT14 AF2 IR18 IQ11 SY3 JO11 LB12 IL55 PS6 SA66 AE82 QA110 KW55 BH60 OM40 YE2 EG18 ' +
    'LY25 TN13 DZ15 MA10 SD4 SS1 ET3.5 ER2 DJ7 SO2 KE7 UG3 TZ3.5 RW3.5 BI1 CD1.5 CG7 CF1.2 CM5 GA21 GQ18 NG6 NE1.6 TD1.9 ' +
    'ML2.6 BF2.6 SN4.5 GM3 GN3.5 GW2.5 SL2.5 LR1.8 CI7 GH7 TG2.8 BJ4.2 MR7 AO8 ZM4 ZW3 MW1.7 MZ1.5 MG1.8 NA11 BW19 ZA16 ' +
    'LS3 SZ11 MU28 SC37 CV9 AU68 NZ54 PG4.5 FJ15 GL60 FO70 AD70 MC120 LI120 SM65 KP2 NC40 PF35 PR40'
  )
    .split(' ')
    .map((x) => [x.slice(0, 2), parseFloat(x.slice(2))]),
);

/** US costs, per month. */
const BASE = {
  /** Food for an adult (a child eats less). */
  food: 400,
  /** Rent per m² of home in a mid-sized city. */
  rentM2: 15,
  /** Getting to work and about: a car or a pass. */
  commute: 280,
  otherAdult: 260,
  otherChild: 140,
  /** A year of college (public, in state). */
  tuition: 14000,
  /** Support for adults with no other income (and per child). */
  assistance: 320,
  assistanceChild: 180,
  /** A basic state pension, a year. */
  pension: 14000,
  /** A day in hospital. */
  hospitalDay: 2800,
};
export const BASE_FOR = BASE;

export interface Econ {
  /** Wage level against the US (1 = US), in real terms. */
  wage: number;
  /** Pay in money: the wage level with the world's pay index (inflation) on top. */
  pay: number;
  /** Price level against the US, with inflation. */
  cost: number;
  /** Rent level of the town against a mid-sized city, with its housing market and last year's prices. */
  city: number;
  code: string;
  rules: Rules;
  /** The town's local income tax; what its schools and roads are like (1 = usual). */
  local: number;
  school: number;
  roads: number;
}

const rulesCache = new Map<string, Rules>();
export function rulesOf(code: string): Rules {
  let r = rulesCache.get(code);
  if (!r) rulesCache.set(code, (r = rulesFor(code, GDP[code] ?? 20)));
  return r;
}

/** A region's wage and price levels, from its country and the size of its town. */
const NO_ECON: Econ = { wage: 0.24, pay: 0.24, cost: 0.3, city: 1, code: '', rules: rulesFor('', 20), local: 0, school: 1, roads: 1 };
export function econOf(sim: Sim, r: Region | undefined): Econ {
  if (!r) {
    const m = sim.market;
    NO_ECON.pay = 0.24 * m.wageIdx;
    NO_ECON.cost = 0.3 * m.cpi;
    return NO_ECON;
  }
  if (r.econ) return r.econ;
  const ci = sim.countryOf(r);
  const code = ci >= 0 && sim.gaz ? sim.gaz.codes[ci].toUpperCase() : '';
  const g = Math.min(110, GDP[code] ?? 20) / 85;
  // The bigger the place, the dearer the homes (a village 0.6, a city of a million 1.2).
  const pop = Math.max(r.placePop, 1);
  const city = Math.max(0.6, Math.min(1.45, 0.6 + 0.2 * Math.log10(pop / 1000 + 1) * 1.5));
  const m = sim.market, gov = r.gov;
  r.econ = {
    wage: g, pay: g * m.wageIdx, cost: Math.pow(g, 0.85) * m.cpi, city: city * r.priceIndex * ((m.cpiLag || m.cpi) / m.cpi), code, rules: rulesOf(code),
    local: gov ? gov.tax : 0, school: gov ? gov.q[AREA.SCHOOLS] : 1, roads: gov ? gov.q[AREA.ROADS] : 1,
  };
  return r.econ;
}

// =====================================================================
// People: talent, schooling, work
// =====================================================================

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
function normal(sim: Sim) {
  const r = sim.rng;
  return Math.sqrt(-2 * Math.log(1 - r.next())) * Math.cos(2 * Math.PI * r.next());
}

/** Aptitude for school and work, 0-1: partly from the parents, partly luck. */
export function inheritTalent(sim: Sim, p: Person, mother?: Person, father?: Person) {
  const parents = [mother, father].filter(Boolean) as Person[];
  const mean = parents.length ? parents.reduce((a, q) => a + q.talent, 0) / parents.length : 0.5;
  p.talent = clamp(0.5 + (mean - 0.5) * 0.5 + normal(sim) * 0.16, 0.01, 0.99);
}

/** Someone who arrives in the world grown up (spawned, seeded, or from an old save): a past to match their age. */
/** Someone's yearly income after tax as things stand (before their household's first budget). */
export function estimateIncome(sim: Sim, p: Person) {
  const one = newBudget();
  personIncome(sim, p, econOf(sim, sim.regions.get(p.regionId)), one);
  p.lastIncome = (one.wages + one.pensions + one.benefits) * 12;
}

export function initPerson(sim: Sim, p: Person, age: number) {
  if (p.econInit) return;
  p.econInit = true;
  if (!p.talent) p.talent = clamp(0.5 + normal(sim) * 0.18, 0.01, 0.99);
  const r = sim.regions.get(p.regionId);
  const e = econOf(sim, r);
  if (age >= 18) {
    p.ebits |= 3;
    p.edu = rollEducation(sim, p, e);
    // Someone still of college age may be in the middle of a degree.
    if (age <= 22 && p.edu >= EDU.HIGH && sim.rng.chance(collegeChance(p, e, 0) * 0.8)) {
      p.edu = EDU.HIGH;
      p.study = EDU.BACHELOR;
      p.studyEnd = sim.clock.day + Math.round((22.5 - age) * YEAR_DAYS);
    } else if (age < 22 && p.edu >= EDU.BACHELOR) p.edu = EDU.HIGH;
  }
  const working = age - (p.edu >= EDU.BACHELOR ? 22 + (p.edu - 2) * 2 : 18);
  p.exp = clamp(working * 0.85, 0, 45);
  if (p.workId != null || p.workPending) startJob(sim, p, sectorOfJob(sim, p), true);
  else if (age >= 18) {
    // A last job (for benefits and the pension).
    const occ = pickOcc(sim, p, randomSector(sim, r), false);
    p.occ = occ;
    p.wage = wageFor(sim, p, occ, e);
  }
  p.peak = p.wage * (age >= 65 ? 1.1 : 1);
  // Savings, from a few months' pay when young to a few years' late in life.
  const yearly = p.wage * 0.8;
  const years = age < 18 ? 0 : age < 25 ? 0.15 : age < 35 ? 0.4 : age < 50 ? 1 : 1.8;
  p.cash = Math.round(yearly * years * (0.4 + sim.rng.next() * 1.2));
  // Grown-ups arrive with enough to get by for a few months.
  if (age >= 18) p.cash = Math.max(p.cash, Math.round(5 * (townRent(sim, r) + BASE.food * e.cost)));
  if (p.edu >= EDU.BACHELOR && age < 40 && !e.rules.free) p.loan = Math.round(BASE.tuition * e.cost * 4 * 0.6 * Math.max(0, (40 - age) / 18));
  // The established keep some of their savings in shares; the frugal more.
  if (age >= 30 && p.cash > 0) {
    const share = (has(p, TRAIT.FRUGAL) ? 0.5 : 0.3) * (age >= 50 ? 1.2 : 1);
    const put = p.cash * Math.min(0.7, share);
    p.cash -= put;
    p.shares += put / sim.market.stock;
  }
}

function rollEducation(sim: Sim, p: Person, e: Econ): number {
  const rng = sim.rng;
  if (!rng.chance(hsChance(p, e))) return EDU.NONE;
  if (!rng.chance(collegeChance(p, e, 0))) return EDU.HIGH;
  if (!rng.chance(0.85)) return EDU.HIGH;
  if (!rng.chance(0.3 + 0.25 * p.talent)) return EDU.BACHELOR;
  return rng.chance(0.12 + 0.15 * p.talent) ? EDU.DOCTORATE : EDU.MASTER;
}

/** Chance of finishing high school: nearly everyone in rich countries, fewer in poor ones. */
function hsChance(p: Person, e: Econ) {
  const dev = clamp(0.35 + 0.65 * Math.sqrt(e.wage), 0.3, 1);
  const will = has(p, TRAIT.LAZY) ? 0.85 : has(p, TRAIT.AMBITIOUS) ? 1.08 : 1;
  return clamp(dev * (0.72 + 0.4 * p.talent) * (0.88 + 0.12 * e.school) * will, 0.05, 0.98);
}

/** Chance a high-school graduate goes on to college: talent, family schooling, money. */
function collegeChance(p: Person, e: Econ, parentsEdu: number, poor = false) {
  const dev = clamp(0.25 + 0.75 * Math.sqrt(e.wage), 0.2, 1);
  const will = has(p, TRAIT.LAZY) ? 0.6 : has(p, TRAIT.AMBITIOUS) ? 1.4 : 1;
  return clamp(dev * (-0.05 + 0.75 * p.talent + 0.12 * Math.min(2, parentsEdu)) * (poor && !e.rules.free ? 0.7 : 1) * (0.85 + 0.15 * e.school) * will, 0.02, 0.92);
}

const mixOf = (r: Region | undefined) => (r && r.placePop > 0 && r.placePop < 5000 ? SECTOR_MIX_RURAL : SECTOR_MIX);

/** A sector for a job in a town that isn't loaded: like the real mix, leaning to what the town is short of. */
function randomSector(sim: Sim, r: Region | undefined): number {
  const mix = mixOf(r);
  const need = r?.need;
  let total = 0;
  for (let s = 0; s < mix.length; s++) total += mix[s] * (need ? need[s] : 1);
  let u = sim.rng.next() * total;
  for (let s = 0; s < mix.length; s++) if ((u -= mix[s] * (need ? need[s] : 1)) <= 0) return s;
  return SECTOR.OFFICE;
}

/**
 * How much a town wants workers in a sector, against its usual share (1 = as many as usual):
 * up to 4 where there are none, down to a third where there are plenty. Job seekers lean towards
 * the sectors in want (as they would to the better pay), so a town staffs its grocers, kitchens,
 * clinics and schools over time.
 */
export function sectorNeed(r: Region | undefined, s: number): number {
  return r?.need ? r.need[s] : 1;
}

/** The sector of the job someone holds: their workplace's, or (in a town not loaded) one drawn like the real mix. */
function sectorOfJob(sim: Sim, p: Person): number {
  if (p.workId != null) {
    const b = sim.buildings.get(p.workId);
    if (b) return b.sector;
  }
  if (p.occ >= 0) return JOBS[p.occ][1];
  return randomSector(sim, sim.regions.get(p.regionId));
}

/** Highest rung someone's schooling (and, for managers, long experience) opens. */
function maxRung(p: Person) {
  const e = p.edu;
  const base = e >= EDU.MASTER ? 3 : e;
  return Math.min(3, base + (p.exp >= 12 && base >= 1 && p.talent > 0.55 ? 1 : 0));
}

function pickOcc(sim: Sim, p: Person, sector: number, fresh: boolean): number {
  const top = maxRung(p);
  // Most work at their level; some below it, more so straight out of school.
  const u = sim.rng.next();
  let rung = u < (fresh ? 0.55 : 0.7) ? top : u < 0.93 ? top - 1 : top - 2;
  // Higher-degree jobs (doctors, lawyers) need the degree itself, not just experience.
  if (rung === 3 && p.edu < EDU.MASTER && sim.rng.chance(0.5)) rung = 2;
  const lad = LADDER[sector] ?? LADDER[SECTOR.OFFICE];
  for (let k = clamp(rung, 0, 3); k >= 0; k--) {
    if (lad[k].length) return lad[k][sim.rng.int(lad[k].length)];
  }
  return LADDER[SECTOR.OFFICE][0][0];
}

/** Yearly gross pay: the occupation's going rate, the country's wage level, experience and knack. */
export function wageFor(sim: Sim, p: Person, occ: number, e: Econ): number {
  const base = JOBS[occ][3];
  const expF = 1 + 0.022 * Math.min(p.exp, 25);
  const knack = 0.82 + 0.36 * p.talent;
  // Everyone's pay differs a little, for good.
  const own = 0.9 + (((p.id * 2654435761) >>> 0) % 1000) / 5000;
  const drive = has(p, TRAIT.AMBITIOUS) ? 1.06 : has(p, TRAIT.LAZY) ? 0.93 : 1;
  const record = p.record ? 0.9 : 1;
  const pay = base * e.pay * expF * knack * own * drive * record;
  // No less than the minimum wage, where there is one.
  const floor = e.rules.minWage * sim.market.wageIdx;
  const step = Math.max(1, Math.pow(10, Math.floor(Math.log10(Math.max(pay, floor, 1))) - 2));
  return Math.round(Math.max(pay, floor) / step) * step;
}

/** Someone starts a job (or, with `quiet`, already had it): their occupation and pay. */
export function startJob(sim: Sim, p: Person, sector: number, quiet = false) {
  const r = sim.regions.get(p.regionId);
  const e = econOf(sim, r);
  // -1: a job in a town that isn't loaded, in a sector drawn like the real mix.
  if (sector < 0) sector = randomSector(sim, r);
  const keep = quiet && p.occ >= 0 && JOBS[p.occ][1] === sector;
  const occ = keep ? p.occ : pickOcc(sim, p, sector, p.exp < 2);
  p.occ = occ;
  p.wage = wageFor(sim, p, occ, e);
  if (p.wage > p.peak) p.peak = p.wage;
  p.raiseDay = sim.clock.day;
}

/** One rung up the ladder of someone's trade (false at the top). */
export function promote(sim: Sim, p: Person): boolean {
  if (p.occ < 0) return false;
  const lad = LADDER[JOBS[p.occ][1]];
  const up = lad?.[JOBS[p.occ][2] + 1];
  if (!up?.length) return false;
  p.occ = up[sim.rng.int(up.length)];
  p.wage = Math.max(p.wage, wageFor(sim, p, p.occ, econOf(sim, sim.regions.get(p.regionId))));
  if (p.wage > p.peak) p.peak = p.wage;
  sim.reg.event(p.id, sim.clock.day, EV.PROMOTED, sim.reg.str(JOBS[p.occ][0]));
  return true;
}

export const jobTitle = (occ: number) => (occ >= 0 && occ < JOBS.length ? JOBS[occ][0] : '');
export const working = (p: Person) => p.workId != null || p.workPending;

/**
 * School and work over a few months of someone's life: finishing high school, starting, leaving
 * and finishing college, raises and promotions, losing a job.
 */
export function career(sim: Sim, p: Person, age: number, months: number) {
  const reg = sim.reg, rng = sim.rng, today = sim.clock.day;
  if (age < 18) return;
  const r = sim.regions.get(p.regionId);
  const e = econOf(sim, r);
  if (!(p.ebits & 1)) {
    p.ebits |= 1;
    if (rng.chance(hsChance(p, e))) {
      p.edu = Math.max(p.edu, EDU.HIGH);
      reg.event(p.id, today, EV.GRADUATED, EDU.HIGH);
    }
  }
  if (p.study) {
    if (today >= p.studyEnd) {
      p.edu = p.study;
      reg.event(p.id, today, EV.GRADUATED, p.study | (p.studyAt << 3));
      if (sim.tally) sim.tally.graduates++;
      const next = p.study + 1;
      const go = next <= EDU.DOCTORATE && rng.chance(next === EDU.MASTER ? 0.22 + 0.3 * p.talent : 0.05 + 0.22 * p.talent);
      if (go && age < 45) enroll(sim, p, next);
      else stopStudy(sim, p);
      sim.onGraduated(p);
    } else if (rng.chance(1 - Math.pow(1 - 0.07 * (1.2 - p.talent), months / 12))) {
      reg.event(p.id, today, EV.DROPPED_OUT, p.study | (p.studyAt << 3));
      stopStudy(sim, p);
    }
    return;
  }
  // College, straight from school or (now and then) later in life.
  if (p.edu === EDU.HIGH && p.lifeStage === 'ADULT') {
    const first = !(p.ebits & 2);
    p.ebits |= 2;
    let want = false;
    if (first && age <= 20) {
      const hh = p.householdId != null ? sim.households.get(p.householdId) : undefined;
      const parents = parentsEdu(sim, p);
      const poor = !!hh && householdCash(sim, hh) < BASE.tuition * e.cost;
      want = rng.chance(collegeChance(p, e, parents, poor));
    } else if (age >= 21 && age <= 40) want = rng.chance(1 - Math.pow(1 - 0.012 * p.talent * (p.workId == null && !p.workPending ? 3 : 1), months / 12));
    if (want) enroll(sim, p, EDU.BACHELOR);
    return;
  }
  if (!working(p)) return;
  // A year in the job: experience, a raise, maybe a step up; and some jobs end.
  if (today - p.raiseDay >= YEAR_DAYS) {
    const years = Math.floor((today - p.raiseDay) / YEAR_DAYS);
    p.raiseDay += years * YEAR_DAYS;
    p.exp += years;
    const occ = p.occ >= 0 ? p.occ : -1;
    const rung = occ >= 0 ? JOBS[occ][2] : 0;
    const drive = has(p, TRAIT.AMBITIOUS) ? 1.6 : has(p, TRAIT.LAZY) ? 0.45 : 1;
    if (occ >= 0 && rung < 4 && rung < maxRung(p) && rng.chance(1 - Math.pow(1 - 0.07 * (0.6 + p.talent) * drive, years))) {
      const lad = LADDER[JOBS[occ][1]];
      const up = lad[rung + 1];
      if (up?.length) {
        p.occ = up[rng.int(up.length)];
        reg.event(p.id, today, EV.PROMOTED, reg.str(JOBS[p.occ][0]));
        if (sim.tally) sim.tally.promotions++;
      }
    }
    // Pay keeps up with the times (it rarely goes down; in a recession it stalls). Owners pay
    // themselves a modest salary and take the profits.
    if (p.occ >= 0) {
      const w = wageFor(sim, p, p.occ, e) * (JOBS[p.occ][2] === 4 ? 0.7 : 1);
      p.wage = Math.max(sim.market.phase === 2 ? p.wage : p.wage * 0.98, w);
      if (p.wage > p.peak) p.peak = p.wage;
    }
  }
  // Owners don't fire themselves; their business may still fail.
  if (p.owns && p.biz === p.owns) return;
  // Jobs end now and then (a business in trouble also cuts staff: see business.ts).
  const fired = (p.biz ? 0.016 : 0.025) * layoffFactor(sim) * (has(p, TRAIT.LAZY) ? 1.6 : has(p, TRAIT.AMBITIOUS) ? 0.8 : 1);
  if (rng.chance(1 - Math.pow(1 - fired, months / 12))) {
    reg.event(p.id, today, EV.LAID_OFF, 0);
    sim.setJob(p, null);
    p.workPending = false;
    p.searchCooldown = today + 30;
    if (sim.tally) sim.tally.layoffs++;
  }
}

function parentsEdu(sim: Sim, p: Person): number {
  let best = 0;
  for (const id of [sim.reg.mother[p.id], sim.reg.father[p.id]]) {
    const q = id ? sim.persons.get(id) : undefined;
    if (q && q.edu > best) best = q.edu;
  }
  return best >= EDU.BACHELOR ? best - 1 : 0;
}

/** Start a degree: at a university near home if there is one, else a college town (moving there if young and free). */
export function enroll(sim: Sim, p: Person, level: number) {
  const today = sim.clock.day;
  p.study = level;
  p.studyEnd = today + Math.round(STUDY_YEARS[level] * YEAR_DAYS);
  if (p.workId != null) sim.setJob(p, null);
  p.workPending = false;
  const at = sim.collegeFor(p);
  p.studyAt = sim.reg.str(at.label);
  sim.reg.event(p.id, today, EV.COLLEGE, level | (p.studyAt << 3));
  if (sim.tally) sim.tally.freshmen++;
  if (at.building != null) {
    sim.setSchool(p, at.building);
    p.schoolPending = false;
  } else if (at.moveTo) sim.moveForCollege(p, at.moveTo);
  else p.schoolPending = true;
}

export function stopStudy(sim: Sim, p: Person) {
  p.study = 0;
  p.studyAt = 0;
  if (p.schoolId != null) sim.setSchool(p, null);
  p.schoolPending = false;
  p.searchCooldown = 0;
}

// =====================================================================
// Households: the monthly budget
// =====================================================================

export const TENURE = { RENT: 0, MORTGAGE: 1, OWNED: 2 } as const;
const MORTGAGE_RATE = 0.055 / 12;
const MORTGAGE_MONTHS = 360;
const ANNUITY = MORTGAGE_RATE / (1 - Math.pow(1 + MORTGAGE_RATE, -MORTGAGE_MONTHS));
/** Home price, in years of rent. */
const PRICE_YEARS = 17;

export interface Budget {
  /** Monthly, after tax. */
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
  income: number;
  spend: number;
  /** Market rent of the home (or of a typical one in town while homeless). */
  rent: number;
  foodPrice: number;
}

/** Floor area of a household's home, m². */
function homeSize(sim: Sim, hh: Household): number {
  const b = hh.homeId != null ? sim.buildings.get(hh.homeId) : undefined;
  if (!b) return 78;
  if (b.homeCap > 1) return clamp((b.area * 2.2) / b.homeCap, 35, 160);
  return clamp(b.area * 1.5, 45, 320);
}

/** Monthly market rent of a home. */
export function rentOf(sim: Sim, hh: Household, r?: Region): number {
  r ??= hh.regionId != null ? sim.regions.get(hh.regionId) : undefined;
  const e = econOf(sim, r);
  return BASE.rentM2 * homeSize(sim, hh) * e.city * e.cost;
}

/** Rent of a modest home in a town (for whether someone can afford to move or move out). */
export function townRent(sim: Sim, r: Region | undefined, people = 1): number {
  const e = econOf(sim, r);
  return BASE.rentM2 * (people > 2 ? 85 : 60) * e.city * e.cost;
}

function taxRate(gross: number, e: Econ) {
  return (0.1 + 0.24 * Math.pow(clamp(gross / (250000 * e.pay), 0, 1), 0.6)) * e.rules.tax + e.local;
}

/** How much a person brings in a month (after tax), and from what. */
function personIncome(sim: Sim, p: Person, e: Econ, out: Budget) {
  if (p.prisonUntil > sim.clock.day) return;
  if (p.lifeStage === 'ADULT') {
    if (p.study) return;
    if (p.health & 2 && !working(p)) {
      // Disability benefits: part of what they earned, at least the basic help.
      out.benefits += Math.max(BASE.assistance * 1.5 * e.cost, Math.min(p.peak * 0.5, 50000 * e.pay) / 12);
      return;
    }
    if (working(p)) {
      if (p.occ < 0) startJob(sim, p, sectorOfJob(sim, p), true);
      const gross = p.wage / 12;
      const tax = gross * taxRate(p.wage, e);
      out.wages += gross - tax;
      out.tax += tax;
    } else if (p.unemployedMonths <= 6 && p.wage > 0) out.benefits += Math.min(p.wage * 0.5, 60000 * e.pay) / 12;
    else out.benefits += BASE.assistance * e.cost;
  } else if (p.lifeStage === 'RETIRED') {
    out.pensions += (BASE.pension * e.pay * Math.min(1, e.rules.pension / 0.35) + e.rules.pension * p.peak) / 12;
  }
}

const FOOD_SHARE: Record<string, number> = { INFANT: 0.35, CHILD: 0.6, STUDENT: 0.9, ADULT: 1, RETIRED: 0.9 };

/** A household's month, worked out (not applied). */
const newBudget = (): Budget => ({ wages: 0, pensions: 0, benefits: 0, tax: 0, housing: 0, food: 0, transport: 0, tuition: 0, other: 0, loans: 0, income: 0, spend: 0, rent: 0, foodPrice: 0 });
function clearBudget(o: Budget) {
  o.wages = o.pensions = o.benefits = o.tax = o.housing = o.food = o.transport = o.tuition = o.other = o.loans = o.income = o.spend = o.rent = o.foodPrice = 0;
  return o;
}

export function budgetOf(sim: Sim, hh: Household, members?: Person[], into?: Budget): Budget {
  members ??= [...hh.members].map((id) => sim.persons.get(id)!).filter(Boolean);
  const r = hh.regionId != null ? sim.regions.get(hh.regionId) : sim.regions.get(members[0]?.regionId ?? -1);
  const e = econOf(sim, r);
  const out: Budget = into ? clearBudget(into) : newBudget();
  const foodPrice = BASE.food * e.cost * (r?.foodPrice ?? 1);
  out.foodPrice = foodPrice;
  let kids = 0, spendShare = 0.9, nGrown = 0;
  const today = sim.clock.day;
  for (const p of members) {
    personIncome(sim, p, e, out);
    // In prison, the state feeds them.
    if (p.prisonUntil > today) continue;
    out.food += foodPrice * (FOOD_SHARE[p.lifeStage] ?? 1);
    if (p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED') {
      nGrown++;
      if (nGrown === 1) spendShare = 0;
      spendShare += has(p, TRAIT.FRUGAL) ? 0.75 : has(p, TRAIT.RECKLESS) ? 0.99 : 0.9;
    }
    const adult = p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED';
    if (adult) out.other += BASE.otherAdult * e.cost;
    else {
      out.other += BASE.otherChild * e.cost;
      kids++;
    }
    const roads = 1.15 - 0.15 * e.roads;
    if (working(p)) out.transport += BASE.commute * e.cost * roads;
    else if (adult) out.transport += BASE.commute * 0.3 * e.cost * roads;
    if (p.study) out.tuition += (e.rules.free ? 0.04 : 1) * (BASE.tuition * e.cost) / 12;
    if (p.loan > 0 && !p.study && working(p)) out.loans += Math.min(p.loan, Math.max(100 * e.cost, p.loan * 0.011));
  }
  // Families with nothing coming in get help for the children too.
  if (out.wages + out.pensions <= 0 && kids) out.benefits += kids * BASE.assistanceChild * e.cost;
  const rent = hh.regionId != null ? rentOf(sim, hh, r) : townRent(sim, r, members.length);
  out.rent = rent;
  if (hh.regionId != null) {
    if (hh.tenure === TENURE.RENT) out.housing = rent;
    else {
      // Upkeep and property tax on a home they own, plus the mortgage while it lasts.
      out.housing = (hh.price * 0.018) / 12 + (hh.tenure === TENURE.MORTGAGE ? Math.min(hh.mortgage * (1 + MORTGAGE_RATE), hh.price * 0.8 * ANNUITY) : 0);
    }
  }
  out.income = out.wages + out.pensions + out.benefits;
  // Everything else (clothes, health, phones, holidays...): at least the basics, and households
  // that can spend most of what's left, saving about a tenth of what comes in.
  const fixed = out.housing + out.food + out.transport + out.tuition + out.loans;
  if (nGrown) spendShare /= nGrown;
  out.other = Math.max(out.other, out.income * spendShare - fixed);
  out.spend = fixed + out.other;
  return out;
}

/** Money someone can lay hands on: savings, and shares they could sell. */
export const liquid = (sim: Sim, p: Person) => p.cash + (p.shares > 0 ? p.shares * sim.market.stock * 0.97 : 0);

export function householdCash(sim: Sim, hh: Household): number {
  let c = 0;
  for (const id of hh.members) {
    const p = sim.persons.get(id);
    if (p && p.lifeStage !== 'INFANT' && p.lifeStage !== 'CHILD') c += liquid(sim, p);
  }
  return c;
}

/**
 * Run a household's budget for the months since it last ran: everyone's income in, the bills out
 * (shared by the adults in proportion to what they bring in), the rest saved. Short of money for
 * food, they eat less; short for rent three months running, they lose the home.
 */
/** Scratch space for runBudget (it runs for every household every month: no garbage). */
const RB_M: Person[] = [];
let RB_INC = new Float64Array(16);
const RB_B = newBudget(), RB_ONE = newBudget();
const isGrown = (p: Person) => p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED';

export function runBudget(sim: Sim, hh: Household) {
  const today = sim.clock.day;
  if (hh.migrating) {
    hh.lastBudget = today;
    return;
  }
  const months = (today - hh.lastBudget) / 30.44;
  if (months < 0.9) return;
  hh.lastBudget = today;
  const M = RB_M;
  M.length = 0;
  let nAdults = 0;
  for (const id of hh.members) {
    const p = sim.persons.get(id);
    if (!p) continue;
    M.push(p);
    if (isGrown(p)) nAdults++;
  }
  const n = M.length;
  if (!n) return;
  if (RB_INC.length < n) RB_INC = new Float64Array(n * 2);
  const INC = RB_INC;
  const b = budgetOf(sim, hh, M, RB_B);
  // Who pays: the grown-ups (children on their own: all of them).
  const payer = (p: Person) => nAdults === 0 || isGrown(p);
  let nPayers = 0, nStudents = 0;
  const e = econOf(sim, sim.regions.get(hh.regionId ?? M[0].regionId));
  // Income lands with whoever earns it.
  let earned = 0;
  for (let k = 0; k < n; k++) {
    const p = M[k];
    INC[k] = 0;
    if (!payer(p)) continue;
    nPayers++;
    if (p.study) nStudents++;
    const one = clearBudget(RB_ONE);
    personIncome(sim, p, e, one);
    const monthly = one.wages + one.pensions + one.benefits;
    const v = monthly * months;
    INC[k] = v;
    p.cash += v;
    earned += v;
    p.lastIncome = monthly * 12;
  }
  if (!nAdults && b.benefits > 0) {
    // Children on their own: the help goes to the eldest.
    M[0].cash += b.benefits * months;
  }
  // What they can spend: savings, plus some credit if money comes in.
  let pool = 0;
  // Shares count: they're sold when the cash runs out.
  for (let k = 0; k < n; k++) if (payer(M[k])) pool += liquid(sim, M[k]);
  const credit = earned > 0 ? (earned / months) * 2 : 0;
  let can = pool + credit;
  // Students' living costs (and tuition) can always be met by a student loan.
  const loanable = nStudents ? (b.tuition + (b.food + b.housing + b.other) * (nStudents / nPayers)) * months : 0;
  can += loanable;
  const food = b.food * months;
  const fed = can >= food ? 1 : Math.max(0, can / food);
  hh.fed = fed;
  let paid = Math.min(food, Math.max(0, can));
  can -= paid;
  const housing = b.housing * months;
  if (hh.regionId != null) {
    if (can >= housing) {
      paid += housing;
      can -= housing;
      hh.arrears = 0;
    } else {
      hh.arrears += months;
      // Whatever part they could pay.
      paid += Math.max(0, can);
      can = Math.min(can, 0);
    }
  }
  const rest = (b.transport + b.tuition + b.other + b.loans) * months;
  // The flexible spending shrinks to what they can afford (but never below the bare minimum).
  const restPaid = Math.min(rest, Math.max(rest * 0.35, can));
  paid += restPaid;
  // Loan repayments come off the loans.
  const loanPaid = rest > 0 ? (b.loans * months * restPaid) / rest : 0;
  // Share the bill: by income, or by savings when nobody earns.
  let weightSum = 0;
  for (let k = 0; k < n; k++) if (payer(M[k])) weightSum += earned > 0 ? INC[k] : Math.max(1, M[k].cash);
  const weights: number[] | null = earned > 0 ? null : [];
  if (weights) for (let k = 0; k < n; k++) weights.push(Math.max(1, M[k].cash));
  const borrowed = Math.max(0, paid - pool - credit);
  for (let k = 0; k < n; k++) {
    const p = M[k];
    if (!payer(p)) continue;
    const w = weights ? weights[k] : INC[k];
    p.cash -= weightSum > 0 ? (paid * w) / weightSum : paid / nPayers;
  }
  // Overdrawn: shares are sold first.
  for (let k = 0; k < n; k++) {
    const p = M[k];
    if (p.cash < 0 && p.shares > 0) {
      const sell = Math.min(p.shares, -p.cash / sim.market.stock);
      p.shares -= sell;
      p.cash += sell * sim.market.stock * 0.97;
    }
  }
  // Students cover any shortfall with their loans (rather than overdraft).
  if (nStudents && borrowed > 0) {
    const take = borrowed / nStudents;
    for (let k = 0; k < n; k++) {
      const p = M[k];
      if (!payer(p) || !p.study) continue;
      p.loan += take;
      p.cash += take;
    }
  }
  if (loanPaid > 0) {
    let lsum = 0;
    for (let k = 0; k < n; k++) if (payer(M[k]) && M[k].loan > 0 && !M[k].study) lsum += M[k].loan;
    for (let k = 0; k < n; k++) {
      const p = M[k];
      if (payer(p) && p.loan > 0 && !p.study) p.loan = Math.max(0, p.loan - (loanPaid * p.loan) / lsum);
    }
  }
  // Landlords: rent from the homes they let.
  for (let k = 0; k < n; k++) {
    const p = M[k];
    if (!p.homes) continue;
    const lr = sim.regions.get(p.homesAt);
    const got = rentIncome(sim, p, townRent(sim, lr, 2), months);
    p.cash += got;
    p.lastIncome += (got / months) * 12;
  }
  // The well off spend some of their wealth (not just their income).
  const yrs = months / 12;
  for (let k = 0; k < n; k++) {
    const p = M[k];
    if (!payer(p)) continue;
    const worth = p.cash + p.shares * sim.market.stock;
    const keep = b.spend * 12 * 8;
    if (worth > keep) {
      const use = (worth - keep) * (has(p, TRAIT.FRUGAL) ? 0.02 : has(p, TRAIT.RECKLESS) ? 0.07 : 0.04) * yrs;
      p.cash -= use;
    }
  }
  // Interest: on savings, on debts, on student loans.
  let c0: Person | null = null, c1: Person | null = null;
  for (let k = 0; k < n; k++) {
    const p = M[k];
    if (!payer(p)) continue;
    if (p.cash > 0) p.cash *= 1 + 0.025 * yrs;
    else p.cash *= 1 + 0.12 * yrs;
    if (p.loan > 0) p.loan *= 1 + 0.045 * yrs;
    if (p.partnerId != null && hh.members.has(p.partnerId) && sim.reg.has(p.id, 16)) {
      if (!c0) c0 = p;
      else if (!c1) c1 = p;
    }
  }
  // Married couples share everything.
  if (c0 && c1) {
    const half = (c0.cash + c1.cash) / 2;
    c0.cash = c1.cash = half;
  }
  // Paying off the mortgage.
  if (hh.tenure === TENURE.MORTGAGE) {
    const pay = Math.min(hh.mortgage * (1 + MORTGAGE_RATE), hh.price * 0.8 * ANNUITY) * months;
    hh.mortgage = Math.max(0, hh.mortgage * Math.pow(1 + MORTGAGE_RATE, months) - pay);
    if (hh.mortgage < 1) {
      hh.mortgage = 0;
      hh.tenure = TENURE.OWNED;
      for (let k = 0; k < n; k++) if (isGrown(M[k])) sim.reg.event(M[k].id, today, EV.PAID_OFF, 0);
    }
  }
  for (let k = 0; k < n; k++) {
    const p = M[k];
    if (fed < 0.75 && p.prisonUntil <= today) p.hungry += months;
    else if (p.hungry) p.hungry = Math.max(0, p.hungry - months * 2);
  }
  // Savings into shares (or shares sold to cover a shortfall); the well off buy homes to let.
  const r = hh.regionId != null ? sim.regions.get(hh.regionId) : undefined;
  for (let k = 0; k < n; k++) {
    const p = M[k];
    if (!payer(p) || p.study) continue;
    if (p.cash < 0 && p.homes) sellRental(sim, p, townRent(sim, sim.regions.get(p.homesAt), 2) * 12 * PRICE_YEARS);
    invest(sim, p, b.spend / Math.max(1, nPayers), has(p, TRAIT.FRUGAL), has(p, TRAIT.RECKLESS));
    if (hh.tenure !== TENURE.RENT && r && earned > 0) maybeBuyRental(sim, p, r, townRent(sim, r, 2) * 12 * PRICE_YEARS, b.spend, months, has(p, TRAIT.FRUGAL) || has(p, TRAIT.AMBITIOUS));
  }
  // Three months behind on the rent (or the mortgage): out.
  if (hh.regionId != null && hh.arrears >= 3) {
    sim.evict(hh);
    return;
  }
  // Buying a home: a steady income, a deposit and a cushion.
  if (hh.regionId != null && hh.tenure === TENURE.RENT && earned > 0) {
    const price = b.rent * 12 * PRICE_YEARS;
    const cash = householdCash(sim, hh);
    const monthly = earned / months;
    let lead: Person | undefined;
    for (let k = 0; k < n && !lead; k++) if (isGrown(M[k])) lead = M[k];
    const age = lead ? lead.ageYears(today) : 0;
    if (age >= 24 && age <= 62 && cash >= price * 0.2 + b.spend * 4 && price * 0.8 * ANNUITY + (b.spend - b.housing) <= monthly * 0.95 && sim.rng.chance(0.25 * months)) {
      hh.tenure = TENURE.MORTGAGE;
      hh.price = price;
      hh.buyIdx = priceLevel(sim, r);
      hh.mortgage = price * 0.8;
      let left = price * 0.2;
      let first: Person | null = null;
      for (let k = 0; k < n; k++) {
        const p = M[k];
        if (!payer(p)) continue;
        first ??= p;
        const take = Math.min(left, Math.max(0, p.cash) * (price * 0.2) / Math.max(1, cash));
        p.cash -= take;
        left -= take;
      }
      if (left > 0 && first) first.cash -= left;
      for (let k = 0; k < n; k++) if (isGrown(M[k])) sim.reg.event(M[k].id, today, EV.BOUGHT_HOME, Math.round(price / 1000));
      if (sim.tally) sim.tally.homesBought++;
    }
  }
}

/** A household gives up its home (moving, evicted, or gone): an owned one is sold, the mortgage paid off. */
export function sellHome(sim: Sim, hh: Household, forced = false) {
  if (hh.tenure === TENURE.RENT) return;
  const equity = homeValue(sim, hh) * (forced ? 0.85 : 0.97) - hh.mortgage;
  hh.tenure = TENURE.RENT;
  hh.price = 0;
  hh.mortgage = 0;
  const adults = [...hh.members].map((id) => sim.persons.get(id)!).filter((p) => p && (p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED'));
  const to = adults.length ? adults : [...hh.members].map((id) => sim.persons.get(id)!).filter(Boolean);
  if (!to.length) {
    hh.estate += equity;
    return;
  }
  for (const p of to) p.cash += equity / to.length;
}

/** What someone leaves: to their partner, else their children, else whoever they lived with. */
export function bequeath(sim: Sim, p: Person, estate: number) {
  // A business is handed down (or sold, the money going with the rest).
  estate += succession(sim, p);
  estate += sharesValue(sim, p);
  p.shares = 0;
  const reg = sim.reg;
  const partner = p.partnerId != null ? sim.persons.get(p.partnerId) : undefined;
  let heirs: Person[] = partner ? [partner] : [];
  const kids = !heirs.length;
  if (!heirs.length) heirs = reg.kids(p.id).map((k) => sim.persons.get(k)!).filter(Boolean);
  if (!heirs.length && p.householdId != null) heirs = [...(sim.households.get(p.householdId)?.members ?? [])].map((k) => sim.persons.get(k)!).filter((q) => q && q !== p);
  // Let homes go to one heir (the eldest), or are sold.
  if (p.homes) {
    const lr = sim.regions.get(p.homesAt);
    const heir = heirs.slice().sort((a, b) => a.birthDay - b.birthDay)[0];
    if (heir && (!heir.homes || heir.homesAt === p.homesAt)) {
      heir.homes += p.homes;
      heir.homesAt = p.homesAt;
    } else estate += p.homes * townRent(sim, lr, 2) * 12 * PRICE_YEARS * 0.95;
    p.homes = 0;
  }
  if (!(estate > 0) || !heirs.length) return;
  const today = sim.clock.day;
  const e = econOf(sim, sim.regions.get(p.regionId));
  // Estate tax on large fortunes.
  const free = 1e6 * e.cost;
  if (estate > free && e.rules.estate > 0) estate -= (estate - free) * e.rules.estate;
  // Children dividing a fortune sometimes fall out over it (and the lawyers take their share).
  if (kids && heirs.length >= 2 && estate > 300000 * e.cost && sim.rng.chance(0.2 + 0.05 * heirs.length)) {
    estate *= 0.85 - sim.rng.next() * 0.1;
    for (const h of heirs) reg.event(h.id, today, EV.FEUD, p.id);
    if (sim.tally) sim.tally.feuds++;
    if (heirs.some((h) => sim.isFav(h.id)) || sim.isFav(p.id)) sim.chron([`The heirs of `, p.id, ` fight over the estate`], true);
  }
  const each = estate / heirs.length;
  for (const h of heirs) {
    h.cash += each;
    if (each >= 1000) reg.event(h.id, today, EV.INHERITED, p.id);
  }
}

/** What someone owns, less what they owe: savings, shares, let homes, their share of their home, their business. */
export function netWorth(sim: Sim, p: Person, hh?: Household): number {
  let w = p.cash + p.shares * sim.market.stock - p.loan;
  if (p.homes) w += p.homes * townRent(sim, sim.regions.get(p.homesAt), 2) * 12 * PRICE_YEARS;
  if (p.owns) {
    const b = sim.businesses.get(p.owns);
    if (b) w += bizValue(b);
  }
  hh ??= p.householdId != null ? sim.households.get(p.householdId) : undefined;
  if (hh && hh.tenure !== TENURE.RENT && (p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED')) {
    let adults = 0;
    for (const id of hh.members) {
      const q = sim.persons.get(id);
      if (q && (q.lifeStage === 'ADULT' || q.lifeStage === 'RETIRED')) adults++;
    }
    w += (homeValue(sim, hh) - hh.mortgage) / Math.max(1, adults);
  }
  return w;
}

/**
 * Whether a group of people can take on a home of their own in a town: a deposit, and either pay
 * that covers the rent and food or savings to live on while looking (`deposit`: just the deposit,
 * for newcomers to a town; if they can't keep it up, the rent arrears catch up with them).
 */
export function canAfford(sim: Sim, unit: Person[], r: Region | undefined, deposit = false): boolean {
  if (unit.some((p) => p.study)) return true;
  const e = econOf(sim, r);
  let cash = 0, income = 0, adults = 0;
  const one = { wages: 0, pensions: 0, benefits: 0, tax: 0 } as Budget;
  for (const p of unit) {
    if (p.lifeStage === 'ADULT' || p.lifeStage === 'RETIRED') {
      adults++;
      cash += liquid(sim, p);
    }
    one.wages = one.pensions = one.benefits = 0;
    personIncome(sim, p, e, one);
    income += one.wages + one.pensions;
  }
  const rent = townRent(sim, r, unit.length);
  const food = BASE.food * e.cost * (r?.foodPrice ?? 1) * unit.length;
  if (adults === 0 || cash < rent) return false;
  return deposit || income >= (rent + food) * 0.9 || cash >= (rent + food) * 3;
}

/** Extra yearly risk of dying from going hungry, living rough, and too few doctors and nurses. */
export function healthRisk(sim: Sim, p: Person, r: Region | undefined): number {
  let f = (r ? r.healthRisk : 1) * healthFactor(sim, p, r);
  if (p.hungry >= 3) f *= 1 + Math.min(2.5, p.hungry / 8);
  if (!p.housed && p.state !== 'MIGRATING' && p.lifeStage !== 'INFANT') f *= 1.8;
  return f;
}

// =====================================================================
// Towns: food, health care, the labour market
// =====================================================================

/** A town's economy, refreshed monthly. */
export interface TownEcon {
  workers: Float32Array;
  residents: number;
  employed: number;
  adults: number;
  wageSum: number;
  homeless: number;
  hungry: number;
}

/**
 * The food a town can get and the care it has: farms, grocers and kitchens, doctors and nurses,
 * counted over the town and everywhere within about 15 km (people shop and see doctors nearby).
 * Farming is counted country-wide (food travels), with imports filling any gap at a price.
 */
export function townEconomy(sim: Sim) {
  const per = new Map<number, Float32Array>();
  const country = new Map<number, { farm: number; people: number }>();
  let lastId = NaN, a: Float32Array | undefined;
  for (const p of sim.alive) {
    if (p.state === 'MIGRATING') continue;
    if (p.regionId !== lastId) {
      lastId = p.regionId;
      a = per.get(lastId);
      if (!a) per.set(lastId, (a = new Float32Array(N_SECTORS + 1)));
    }
    a![N_SECTORS]++;
    if (p.occ >= 0 && p.lifeStage === 'ADULT' && working(p)) a![JOB_SECTOR[p.occ]]++;
  }
  const grid = sim.regions.grid;
  const cells = Math.round(360 / CONFIG.regionSizeDeg);
  for (const [rid, a] of per) {
    const r = sim.regions.get(rid);
    if (!r) continue;
    const ci = sim.countryOf(r);
    let c = country.get(ci);
    if (!c) country.set(ci, (c = { farm: 0, people: 0 }));
    c.farm += a[SECTOR.FARM];
    c.people += a[N_SECTORS];
  }
  for (const [rid, a] of per) {
    const r = sim.regions.get(rid);
    if (!r) continue;
    let people = 0, shops = 0, care = 0;
    for (let dy = -3; dy <= 3; dy++)
      for (let dx = -3; dx <= 3; dx++) {
        const n = per.get(rid + dy * cells + dx);
        if (!n) continue;
        people += n[N_SECTORS];
        shops += n[SECTOR.GROCERY] * 110 + n[SECTOR.FOOD] * 35 + n[SECTOR.FARM] * 20;
        care += n[SECTOR.HEALTH];
      }
    const c = country.get(sim.countryOf(r))!;
    const grow = c.people ? Math.min(1, (c.farm * 90) / c.people) : 0;
    const sell = people ? Math.min(1, shops / people) : 0;
    // Little food sold nearby: people drive further and pay more; little grown: it's imported.
    r.foodPrice = (1 + 0.2 * (1 - grow)) * (1 + 0.6 * (1 - sell));
    r.foodSupply = sell;
    // About 40 health workers per 1,000 people is full care.
    const h = people ? Math.min(1.15, ((care * 1000) / people / 40) * (0.7 + 0.3 * govQ(r, AREA.HEALTH))) : 0;
    r.healthCare = h;
    r.healthRisk = 1.3 - 0.35 * h;
    r.healthCare = Math.min(1, h);
    r.sectorWorkers = a;
    // Workers wanted, by sector, from the town's own mix against the usual one.
    let workers = 0;
    for (let s = 1; s < N_SECTORS; s++) workers += a[s];
    const mix = mixOf(r);
    const mixSum = mix.reduce((x, y) => x + y, 0);
    const need = (r.need ??= new Float32Array(N_SECTORS).fill(1));
    for (let s = 0; s < N_SECTORS; s++) {
      const want = mix[s] / mixSum;
      const have = workers ? a[s] / workers : 0;
      need[s] = want > 0 ? Math.max(0.33, Math.min(4, want / Math.max(have, want / 4))) : 0.33;
    }
  }
  void grid;
}

// =====================================================================
// Statistics
// =====================================================================

export interface EconStats {
  adults: number;
  working: number;
  unemployed: number;
  studying: number;
  retired: number;
  /** Yearly, before tax: median and mean pay of those working; all pay together. */
  medianWage: number;
  meanWage: number;
  payroll: number;
  /** Median yearly income after tax of adults with any. */
  medianIncome: number;
  /** Net worth of adults (savings less debts) at the 10th, 25th, 50th, 75th, 90th and 99th percentile. */
  wealth: number[];
  totalWealth: number;
  /** Income inequality, 0 (equal) to 1. */
  gini: number;
  /** Highest schooling of people 25 and over, by EDU. */
  edu: number[];
  homeless: number;
  hungry: number;
  /** People in households living on less than half the median income per person. */
  poor: number;
  households: number;
  owners: number;
  mortgaged: number;
  renters: number;
  studentDebt: number;
  debtors: number;
  /** Most common occupations, with median pay. */
  jobs: { occ: number; title: string; count: number; wage: number }[];
  /** Workers by sector. */
  sectors: number[];
  /** Richest and best paid. */
  richest: { id: number; v: number }[];
  earners: { id: number; v: number }[];
}

function top5(list: { id: number; v: number }[], id: number, v: number) {
  if (list.length < 5 || v > list[list.length - 1].v) {
    list.push({ id, v });
    list.sort((a, b) => b.v - a.v);
    if (list.length > 5) list.length = 5;
  }
}

/** Money and schooling across a set of people (and the households they live in). */
export function econStats(sim: Sim, people: Iterable<Person>): EconStats {
  const today = sim.clock.day;
  const wages: number[] = [], incomes: number[] = [], worth: number[] = [];
  const edu = [0, 0, 0, 0, 0];
  const sectors = new Array(N_SECTORS).fill(0);
  const byOcc = new Map<number, number[]>();
  const hhs = new Set<Household>();
  const richest: { id: number; v: number }[] = [], earners: { id: number; v: number }[] = [];
  let adults = 0, work = 0, unemployed = 0, studying = 0, retired = 0, homeless = 0, hungry = 0, payroll = 0;
  let studentDebt = 0, debtors = 0, totalWealth = 0;
  for (const p of people) {
    if (p.state !== 'MIGRATING' && !p.housed) homeless++;
    if (p.hungry >= 3) hungry++;
    if (p.householdId != null) {
      const hh = sim.households.get(p.householdId);
      if (hh) hhs.add(hh);
    }
    const st = p.lifeStage;
    if (st !== 'ADULT' && st !== 'RETIRED') continue;
    adults++;
    if (today - p.birthDay >= 25 * YEAR_DAYS) edu[p.edu]++;
    const w = netWorth(sim, p);
    worth.push(w);
    totalWealth += w;
    top5(richest, p.id, w);
    if (p.loan > 0) {
      studentDebt += p.loan;
      debtors++;
    }
    incomes.push(p.lastIncome);
    if (st === 'RETIRED') retired++;
    else if (p.study) studying++;
    else if (working(p)) {
      work++;
      wages.push(p.wage);
      payroll += p.wage;
      top5(earners, p.id, p.wage);
      if (p.occ >= 0) {
        sectors[JOBS[p.occ][1]]++;
        let l = byOcc.get(p.occ);
        if (!l) byOcc.set(p.occ, (l = []));
        l.push(p.wage);
      }
    } else unemployed++;
  }
  const sortF = (a: number[]) => Float64Array.from(a).sort();
  const ws = sortF(wages), is = sortF(incomes.filter((v) => v > 0)), nw = sortF(worth);
  const q = (a: Float64Array, f: number) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * f))] : 0);
  // Gini of income (everyone grown, those with none too).
  const all = sortF(incomes);
  let cum = 0, weighted = 0;
  for (let i = 0; i < all.length; i++) {
    cum += all[i];
    weighted += (i + 1) * all[i];
  }
  const gini = cum > 0 ? (2 * weighted) / (all.length * cum) - (all.length + 1) / all.length : 0;
  // Households: homes owned, and those living on little.
  let owners = 0, mortgaged = 0, renters = 0, poor = 0;
  const perHead: number[] = [];
  for (const hh of hhs) {
    if (hh.regionId != null) {
      if (hh.tenure === TENURE.RENT) renters++;
      else if (hh.tenure === TENURE.MORTGAGE) mortgaged++;
      else owners++;
    }
    let inc = 0;
    for (const id of hh.members) inc += sim.persons.get(id)?.lastIncome ?? 0;
    perHead.push(inc / Math.max(1, hh.members.size));
  }
  const ph = sortF(perHead);
  const line = q(ph, 0.5) * 0.5;
  for (const hh of hhs) {
    let inc = 0;
    for (const id of hh.members) inc += sim.persons.get(id)?.lastIncome ?? 0;
    if (inc / Math.max(1, hh.members.size) < line) poor += hh.members.size;
  }
  const jobs = [...byOcc]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 16)
    .map(([occ, l]) => ({ occ, title: JOBS[occ][0], count: l.length, wage: q(sortF(l), 0.5) }));
  return {
    adults, working: work, unemployed, studying, retired,
    medianWage: q(ws, 0.5), meanWage: wages.length ? payroll / wages.length : 0, payroll,
    medianIncome: q(is, 0.5),
    wealth: [0.1, 0.25, 0.5, 0.75, 0.9, 0.99].map((f) => q(nw, f)),
    totalWealth,
    gini: Math.max(0, gini),
    edu, homeless, hungry, poor,
    households: hhs.size, owners, mortgaged, renters,
    studentDebt, debtors, jobs, sectors, richest, earners,
  };
}
