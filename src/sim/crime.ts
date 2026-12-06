/**
 * Crime, at the rates it really happens. Every offence the police record is here (murder to
 * public drunkenness), each at its US rate per 100,000 people a year (FBI UCR/NIBRS, 2022–23), with
 * the share of offenders who are men, the share of cases the police clear (FBI clearance rates),
 * and what a conviction usually brings (Bureau of Justice Statistics sentencing data).
 *
 * Who offends follows the age-crime curve (a peak in the late teens and early twenties, white-
 * collar crime in middle age) and sex. Those odds are calibrated against the world's own people,
 * so a town's crime adds up to the real per-capita figures; on top of that, being out of work,
 * homeless or hungry, a criminal record, a reckless (or kind) streak and a poorly funded police
 * force raise or lower it, so a struggling town has more crime than a thriving one. Countries scale
 * by their homicide rate (UNODC): violent crime most, property crime a little.
 *
 * Victims lose money, end up in hospital or, rarely, are killed. Some offenders are caught; of
 * those, some are fined, some go to jail or prison. A record makes the next job harder to get.
 */
import { econOf, EDU, working } from './economy';
import { AREA, govOf, govQ } from './gov';
import { die } from './lifecycle';
import { hiringFactor } from './market';
import type { Person } from './person';
import { EV } from './registry';
import { has, TRAIT } from './traits';
import type { Sim } from './sim';

/** Kinds of offence, for who commits them and how much each country has. */
const C = { HOMICIDE: 0, VIOLENT: 1, PROPERTY: 2, WHITE: 3, VICE: 4, DUI: 5 } as const;
const NC = 6;

interface Offence {
  name: string;
  cat: number;
  /** Offences a year per 100,000 people (US). */
  rate: number;
  /** Share of offenders who are men. */
  male: number;
  /** Share of offences cleared by an arrest. */
  clear: number;
  /** Share of arrests ending in a conviction. */
  convict: number;
  /** Share of convictions with time inside, and the sentence (months). */
  inside: number;
  min: number;
  max: number;
  /** Share of murder convictions that are for life. */
  life?: number;
  /** Fine (US$) when there's no time inside. */
  fine: number;
  /** Victim: loses this much (US$), is hurt (days in hospital, and how often), or is killed. */
  take?: number;
  /** Whether the offender keeps what the victim loses (not for arson or vandalism). */
  gain?: boolean;
  hurt?: [number, number, number];
  kill?: boolean;
  /** Who the victim is: share women, share a partner or family member; none = no victim. */
  victim?: { female: number; family: number; adult?: boolean };
}

/* eslint-disable no-multi-spaces */
const O: Offence[] = [
  { name: 'murder',                cat: C.HOMICIDE, rate: 5.7,  male: 0.88, clear: 0.52, convict: 0.75, inside: 0.95, min: 120, max: 420, life: 0.25, fine: 0, kill: true, victim: { female: 0.22, family: 0.2 } },
  { name: 'manslaughter',          cat: C.HOMICIDE, rate: 0.6,  male: 0.8,  clear: 0.7,  convict: 0.7,  inside: 0.8,  min: 24,  max: 120, fine: 0, kill: true, victim: { female: 0.3, family: 0.25 } },
  { name: 'sexual assault',        cat: C.VIOLENT,  rate: 40,   male: 0.97, clear: 0.27, convict: 0.6,  inside: 0.75, min: 48,  max: 240, fine: 0, victim: { female: 0.9, family: 0.3, adult: true } },
  { name: 'robbery',               cat: C.VIOLENT,  rate: 66,   male: 0.85, clear: 0.23, convict: 0.7,  inside: 0.7,  min: 24,  max: 96,  fine: 0, take: 1200, gain: true, hurt: [1, 4, 0.2], victim: { female: 0.35, family: 0 } },
  { name: 'aggravated assault',    cat: C.VIOLENT,  rate: 265,  male: 0.77, clear: 0.41, convict: 0.6,  inside: 0.5,  min: 6,   max: 60,  fine: 1500, hurt: [1, 10, 0.45], victim: { female: 0.4, family: 0.25 } },
  { name: 'assault',               cat: C.VIOLENT,  rate: 450,  male: 0.7,  clear: 0.45, convict: 0.6,  inside: 0.2,  min: 1,   max: 6,   fine: 800, victim: { female: 0.5, family: 0.3 } },
  { name: 'domestic violence',     cat: C.VIOLENT,  rate: 110,  male: 0.75, clear: 0.5,  convict: 0.55, inside: 0.3,  min: 1,   max: 12,  fine: 800, hurt: [1, 3, 0.15], victim: { female: 0.75, family: 1, adult: true } },
  { name: 'kidnapping',            cat: C.VIOLENT,  rate: 7,    male: 0.85, clear: 0.5,  convict: 0.6,  inside: 0.8,  min: 36,  max: 180, fine: 0, victim: { female: 0.6, family: 0.4, adult: true } },
  { name: 'human trafficking',     cat: C.VIOLENT,  rate: 0.5,  male: 0.8,  clear: 0.4,  convict: 0.7,  inside: 0.9,  min: 60,  max: 240, fine: 0, victim: { female: 0.8, family: 0, adult: true } },
  { name: 'stalking',              cat: C.VIOLENT,  rate: 140,  male: 0.8,  clear: 0.35, convict: 0.55, inside: 0.2,  min: 1,   max: 12,  fine: 600, victim: { female: 0.75, family: 0.3, adult: true } },
  { name: 'illegal weapon possession', cat: C.VICE, rate: 55,   male: 0.9,  clear: 1,    convict: 0.65, inside: 0.35, min: 12,  max: 48,  fine: 1000 },
  { name: 'burglary',              cat: C.PROPERTY, rate: 250,  male: 0.8,  clear: 0.12, convict: 0.7,  inside: 0.4,  min: 12,  max: 60,  fine: 1000, take: 2700, gain: true, victim: { female: 0.5, family: 0, adult: true } },
  { name: 'shoplifting',           cat: C.PROPERTY, rate: 400,  male: 0.55, clear: 0.2,  convict: 0.75, inside: 0.1,  min: 1,   max: 3,   fine: 300 },
  { name: 'theft from a car',      cat: C.PROPERTY, rate: 300,  male: 0.8,  clear: 0.06, convict: 0.7,  inside: 0.15, min: 1,   max: 6,   fine: 500, take: 800, gain: true, victim: { female: 0.5, family: 0, adult: true } },
  { name: 'theft',                 cat: C.PROPERTY, rate: 650,  male: 0.6,  clear: 0.13, convict: 0.7,  inside: 0.15, min: 1,   max: 9,   fine: 500, take: 1000, gain: true, victim: { female: 0.5, family: 0.05, adult: true } },
  { name: 'car theft',             cat: C.PROPERTY, rate: 320,  male: 0.77, clear: 0.09, convict: 0.65, inside: 0.35, min: 6,   max: 36,  fine: 1000, take: 9000, gain: true, victim: { female: 0.45, family: 0, adult: true } },
  { name: 'arson',                 cat: C.PROPERTY, rate: 12,   male: 0.8,  clear: 0.22, convict: 0.6,  inside: 0.5,  min: 12,  max: 96,  fine: 2000, take: 15000, victim: { female: 0.5, family: 0.1, adult: true } },
  { name: 'vandalism',             cat: C.PROPERTY, rate: 330,  male: 0.77, clear: 0.13, convict: 0.7,  inside: 0.05, min: 1,   max: 3,   fine: 400, take: 500, victim: { female: 0.5, family: 0, adult: true } },
  { name: 'trespassing',           cat: C.PROPERTY, rate: 70,   male: 0.8,  clear: 1,    convict: 0.7,  inside: 0.05, min: 1,   max: 1,   fine: 250 },
  { name: 'fraud',                 cat: C.WHITE,    rate: 130,  male: 0.6,  clear: 0.15, convict: 0.75, inside: 0.3,  min: 12,  max: 60,  fine: 3000, take: 3000, gain: true, victim: { female: 0.55, family: 0.1, adult: true } },
  { name: 'identity theft',        cat: C.WHITE,    rate: 80,   male: 0.6,  clear: 0.05, convict: 0.75, inside: 0.4,  min: 12,  max: 48,  fine: 2000, take: 1000, gain: true, victim: { female: 0.5, family: 0.05, adult: true } },
  { name: 'forgery',               cat: C.WHITE,    rate: 15,   male: 0.62, clear: 0.3,  convict: 0.7,  inside: 0.3,  min: 12,  max: 36,  fine: 2000, take: 2000, gain: true, victim: { female: 0.5, family: 0, adult: true } },
  { name: 'embezzlement',          cat: C.WHITE,    rate: 5,    male: 0.5,  clear: 0.5,  convict: 0.75, inside: 0.35, min: 12,  max: 48,  fine: 5000, take: 50000, gain: true, victim: { female: 0.4, family: 0, adult: true } },
  { name: 'tax evasion',           cat: C.WHITE,    rate: 1,    male: 0.75, clear: 0.5,  convict: 0.9,  inside: 0.6,  min: 12,  max: 48,  fine: 25000 },
  { name: 'bribery',               cat: C.WHITE,    rate: 0.3,  male: 0.8,  clear: 0.5,  convict: 0.8,  inside: 0.6,  min: 12,  max: 60,  fine: 10000 },
  { name: 'drug possession',       cat: C.VICE,     rate: 240,  male: 0.76, clear: 1,    convict: 0.6,  inside: 0.2,  min: 1,   max: 6,   fine: 500 },
  { name: 'drug dealing',          cat: C.VICE,     rate: 60,   male: 0.83, clear: 1,    convict: 0.7,  inside: 0.45, min: 24,  max: 96,  fine: 2000 },
  { name: 'prostitution',          cat: C.VICE,     rate: 8,    male: 0.4,  clear: 1,    convict: 0.6,  inside: 0.1,  min: 1,   max: 2,   fine: 500 },
  { name: 'illegal gambling',      cat: C.VICE,     rate: 1,    male: 0.85, clear: 1,    convict: 0.6,  inside: 0.05, min: 1,   max: 2,   fine: 1000 },
  { name: 'disorderly conduct',    cat: C.VICE,     rate: 90,   male: 0.72, clear: 1,    convict: 0.6,  inside: 0.03, min: 1,   max: 1,   fine: 300 },
  { name: 'public drunkenness',    cat: C.VICE,     rate: 80,   male: 0.8,  clear: 1,    convict: 0.6,  inside: 0.02, min: 1,   max: 1,   fine: 200 },
  { name: 'drunk driving',         cat: C.DUI,      rate: 300,  male: 0.74, clear: 1,    convict: 0.8,  inside: 0.1,  min: 1,   max: 6,   fine: 1500 },
];
/* eslint-enable no-multi-spaces */

/**
 * Offending by age (relative): 12–14, 15–17, 18–24, 25–34, 35–44, 45–54, 55–64, 65+ (UCR arrests
 * per head by age). Homicide follows the violent curve.
 */
const AGE: number[][] = [
  [0.4, 1.6, 2.4, 2.0, 1.4, 0.8, 0.35, 0.1],
  [0.4, 1.6, 2.4, 2.0, 1.4, 0.8, 0.35, 0.1],
  [0.8, 2.2, 2.4, 1.7, 1.2, 0.8, 0.4, 0.12],
  [0, 0.2, 0.8, 1.4, 1.5, 1.3, 0.8, 0.3],
  [0.2, 1.5, 2.8, 2.0, 1.2, 0.8, 0.4, 0.1],
  [0, 0.3, 1.6, 1.8, 1.3, 1.1, 0.7, 0.2],
];
const band = (age: number) => (age < 12 ? -1 : age < 15 ? 0 : age < 18 ? 1 : age < 25 ? 2 : age < 35 ? 3 : age < 45 ? 4 : age < 55 ? 5 : age < 65 ? 6 : 7);

/**
 * Average of the social factors below over the US population, so they move a town's crime away
 * from the national rate only where it's better or worse off than the US is.
 */
const SOC_NORM = [1.3, 1.3, 1.35, 1.05, 1.3, 1.1];

/** Homicides per 100,000 a year by country (UNODC, latest year); the US is the reference. */
const HOMICIDE: Record<string, number> = {
  US: 6.4, CA: 2.1, MX: 28, BR: 22, AR: 4.6, CL: 4.5, CO: 26, PE: 5.9, VE: 40, EC: 26, GT: 17, HN: 35, SV: 2.4,
  JM: 52, CU: 4.8, DO: 10, PR: 19, CR: 17, PA: 11, UY: 11, BO: 3.6, PY: 7, NI: 6, HT: 13, TT: 38, BZ: 30,
  GB: 1.1, IE: 0.9, NL: 0.6, BE: 1.1, LU: 0.6, FR: 1.1, DE: 0.8, AT: 0.7, CH: 0.5, IT: 0.5, ES: 0.6, PT: 0.8,
  DK: 1.0, NO: 0.5, SE: 1.1, FI: 1.6, IS: 0.5, PL: 0.7, CZ: 0.6, SK: 1.0, HU: 0.8, RO: 1.3, BG: 1.1, GR: 0.8,
  HR: 0.9, SI: 0.6, RS: 1.2, BA: 1.3, AL: 2.1, MK: 1.2, ME: 2.3, MD: 3.2, UA: 6.0, BY: 3.3, RU: 6.8, LT: 2.4,
  LV: 4.2, EE: 2.2, TR: 2.6, CY: 1.2, MT: 1.7, GE: 2.3, AM: 2.0, AZ: 2.2, KZ: 3.9,
  CN: 0.5, JP: 0.2, KR: 0.6, TW: 0.8, HK: 0.3, SG: 0.1, IN: 2.9, PK: 3.8, BD: 2.4, LK: 3.1, NP: 2.2, ID: 0.4,
  PH: 4.4, VN: 1.5, TH: 2.4, MY: 0.7, MM: 2.8, KH: 1.8, MN: 5.4, AU: 0.9, NZ: 1.3, IL: 1.7, SA: 1.3, AE: 0.7,
  IR: 2.5, IQ: 9.6, JO: 1.4, LB: 3.6, EG: 1.3, MA: 1.4, DZ: 1.3, TN: 3.0, ZA: 42, NG: 21, KE: 4.9, ET: 7.6,
  GH: 2.1, UG: 9.5, TZ: 6.5, ZW: 7.5, ZM: 5.4, NA: 12, BW: 11, SN: 0.3, CI: 11, CM: 1.4, AO: 4.9,
};
const US_HOMICIDE = 6.4;
const WORLD_HOMICIDE = 5.8;

/** How much of each kind of offence a country has, against the US. */
function countryFactors(code: string | undefined): number[] {
  const h = (code && HOMICIDE[code]) || WORLD_HOMICIDE;
  const r = h / US_HOMICIDE;
  const clamp = (v: number) => Math.max(0.3, Math.min(3, v));
  return [r, clamp(Math.pow(r, 0.5)), clamp(Math.pow(r, 0.2)), 1, clamp(Math.pow(r, 0.3)), clamp(Math.pow(r, 0.2))];
}
const byCountry = new Map<string, number[]>();

/**
 * Calibration: person-years seen, and the exposure by kind × sex × age band. Each offence's scale
 * makes its expected count its rate times the person-years.
 */
interface Calib {
  py: number;
  cells: Float64Array;
  scale: Float64Array;
  /** Sum over a kind's offences of rate × scale × sex factor, by kind × sex. */
  catRate: Float64Array;
  checks: number;
}
const cellIdx = (c: number, s: number, b: number) => (c * 2 + s) * 8 + b;
const sexF = (o: Offence, s: number) => 2 * (s === 0 ? o.male : 1 - o.male);
const calibs = new WeakMap<Sim, Calib>();

function calib(sim: Sim): Calib {
  let k = calibs.get(sim);
  if (!k) {
    k = { py: 0, cells: new Float64Array(NC * 2 * 8), scale: new Float64Array(O.length).fill(1), catRate: new Float64Array(NC * 2), checks: 0 };
    rescale(k, false);
    calibs.set(sim, k);
  }
  return k;
}

function rescale(k: Calib, fromData = true) {
  if (fromData && k.py > 0) {
    O.forEach((o, i) => {
      let e = 0;
      for (let s = 0; s < 2; s++) for (let b = 0; b < 8; b++) e += sexF(o, s) * AGE[o.cat][b] * k.cells[cellIdx(o.cat, s, b)];
      if (e > 0) k.scale[i] = k.py / e;
    });
  }
  k.catRate.fill(0);
  O.forEach((o, i) => {
    for (let s = 0; s < 2; s++) k.catRate[o.cat * 2 + s] += (o.rate / 1e5) * k.scale[i] * sexF(o, s);
  });
}

const inPrison = (sim: Sim, p: Person) => p.prisonUntil > sim.clock.day;
export { inPrison };

/** Personality and schooling (calibrated: they shape who offends, not how much). */
function personal(p: Person, out: Float64Array) {
  out.fill(1);
  const reckless = has(p, TRAIT.RECKLESS), kind = has(p, TRAIT.KIND), lazy = has(p, TRAIT.LAZY), amb = has(p, TRAIT.AMBITIOUS);
  if (reckless) {
    out[C.HOMICIDE] *= 2.5;
    out[C.VIOLENT] *= 2.5;
    out[C.PROPERTY] *= 2;
    out[C.WHITE] *= 1.2;
    out[C.VICE] *= 2;
    out[C.DUI] *= 3;
  }
  if (kind) {
    out[C.HOMICIDE] *= 0.3;
    out[C.VIOLENT] *= 0.3;
    out[C.PROPERTY] *= 0.4;
    out[C.WHITE] *= 0.4;
    out[C.VICE] *= 0.6;
    out[C.DUI] *= 0.7;
  }
  if (lazy) {
    out[C.PROPERTY] *= 1.3;
    out[C.VICE] *= 1.3;
  }
  if (amb) out[C.WHITE] *= 1.5;
  if (p.edu >= EDU.BACHELOR) {
    out[C.HOMICIDE] *= 0.5;
    out[C.VIOLENT] *= 0.6;
    out[C.PROPERTY] *= 0.6;
    out[C.WHITE] *= 2;
    out[C.VICE] *= 0.7;
  }
}

/** Circumstances (not calibrated: a town worse off than the US average has more crime). */
function social(p: Person, age: number, out: Float64Array) {
  out.fill(1);
  const job = working(p) || p.study;
  if (!job && age >= 18 && age < 65 && p.lifeStage === 'ADULT') {
    out[C.HOMICIDE] *= 2;
    out[C.VIOLENT] *= 2;
    out[C.PROPERTY] *= 2.5;
    out[C.WHITE] *= 0.3;
    out[C.VICE] *= 2;
  }
  if (!p.housed) {
    out[C.HOMICIDE] *= 2;
    out[C.VIOLENT] *= 2.5;
    out[C.PROPERTY] *= 4;
    out[C.WHITE] *= 0.2;
    out[C.VICE] *= 3;
    out[C.DUI] *= 0.5;
  }
  if (p.hungry >= 3) out[C.PROPERTY] *= 1.5;
  if (p.record) {
    // Most of those released are arrested again within a few years.
    out[C.HOMICIDE] *= 3;
    out[C.VIOLENT] *= 3;
    out[C.PROPERTY] *= 3;
    out[C.WHITE] *= 1.5;
    out[C.VICE] *= 3;
    out[C.DUI] *= 2;
  }
  for (let c = 0; c < NC; c++) out[c] /= SOC_NORM[c];
}

const pers = new Float64Array(NC), soc = new Float64Array(NC), lam = new Float64Array(NC);

/**
 * A few months of someone's life on the wrong side of the law (or not). Called for everyone, so
 * the rates are per head of the whole population.
 */
export function crimeCheck(sim: Sim, p: Person, age: number, months: number) {
  const k = calib(sim);
  const dt = months / 12;
  k.py += dt;
  const b = band(age);
  if (b < 0 || age > 90) return;
  const s = p.sex === 'M' ? 0 : 1;
  personal(p, pers);
  for (let c = 0; c < NC; c++) k.cells[cellIdx(c, s, b)] += pers[c] * dt;
  // Often at first (a loaded world starts from scratch), then every few thousand checks.
  if (++k.checks % 4000 === 0 || k.checks === 300 || k.checks === 1500) {
    rescale(k);
    // Forget old years slowly, so the calibration follows the people as they change.
    if (k.py > 3 * Math.max(1000, sim.alive.length)) {
      k.py /= 2;
      for (let i = 0; i < k.cells.length; i++) k.cells[i] /= 2;
    }
  }
  social(p, age, soc);
  const r = sim.regions.get(p.regionId);
  const code = r && sim.gaz ? sim.gaz.codes[sim.countryOf(r)] : undefined;
  let cf = byCountry.get(code ?? '');
  if (!cf) byCountry.set(code ?? '', (cf = countryFactors(code)));
  // Well-funded police deter; hard times push people to it.
  const police = 1.3 - 0.3 * govQ(r, AREA.POLICE);
  const hard = 1 + 0.3 * (1 - hiringFactor(sim));
  let total = 0;
  for (let c = 0; c < NC; c++) {
    lam[c] = k.catRate[c * 2 + s] * AGE[c][b] * pers[c] * soc[c] * cf[c] * police * (c === C.PROPERTY || c === C.VICE ? hard : 1) * dt;
    total += lam[c];
  }
  const rng = sim.rng;
  if (total <= 0 || rng.next() >= 1 - Math.exp(-total)) return;
  // Which offence.
  let x = rng.next() * total, c = 0;
  while (c < NC - 1 && x >= lam[c]) x -= lam[c++];
  let wsum = 0;
  for (let i = 0; i < O.length; i++) if (O[i].cat === c) wsum += O[i].rate * k.scale[i] * sexF(O[i], s);
  let y = rng.next() * wsum, oi = 0;
  for (let i = 0; i < O.length; i++) {
    if (O[i].cat !== c) continue;
    oi = i;
    y -= O[i].rate * k.scale[i] * sexF(O[i], s);
    if (y < 0) break;
  }
  commit(sim, p, O[oi]);
}

/** Someone for an offence to happen to. */
function victimFor(sim: Sim, p: Person, o: Offence): Person | undefined {
  const v = o.victim!;
  const rng = sim.rng;
  const today = sim.clock.day;
  const ok = (q: Person | undefined): q is Person =>
    !!q && q !== p && q.slot >= 0 && q.state !== 'MIGRATING' && q.state !== 'DEAD' && !inPrison(sim, q) && q.ageYears(today) >= (v.adult ? 18 : 14);
  if (v.family && rng.chance(v.family)) {
    const near: Person[] = [];
    if (p.partnerId != null) {
      const q = sim.persons.get(p.partnerId);
      if (ok(q)) near.push(q);
    }
    if (p.householdId != null) for (const id of sim.households.get(p.householdId)?.members ?? []) {
      const q = sim.persons.get(id);
      if (ok(q) && !near.includes(q)) near.push(q);
    }
    if (near.length) return near[rng.int(near.length)];
  }
  const list = sim.localsIn(p.regionId);
  if (!list?.length) return undefined;
  const female = rng.chance(v.female);
  let any: Person | undefined;
  for (let t = 0; t < 12; t++) {
    const q = list[rng.int(list.length)];
    if (!ok(q) || q.householdId === p.householdId) continue;
    if ((q.sex === 'F') === female) return q;
    any ??= q;
  }
  return any;
}

/** Offence names, in table order (for choosing one by hand). */
export const OFFENCES = O.map((o) => o.name);
/** Whether an offence needs a victim, and how old they must be. */
export const victimAge = (i: number) => (O[i]?.victim ? (O[i].victim!.adult ? 18 : 14) : 0);

/** Someone commits offence `i` now; a victim and whether they're caught can be chosen. Returns what happened. */
export function commitCrime(sim: Sim, p: Person, i: number, victim?: Person, caught?: boolean): string {
  const o = O[i];
  if (!o) return 'No such crime';
  const before = p.record, jail = p.prisonUntil;
  const v = o.victim ? victim ?? victimFor(sim, p, o) : undefined;
  if (o.victim && !v) return 'Nobody around to do it to';
  commit(sim, p, o, v, caught);
  if (p.prisonUntil > jail) return `${p.name}: ${o.name}, caught and sent to prison`;
  if (p.record > before) return `${p.name}: ${o.name}, caught and convicted`;
  return `${p.name}: ${o.name}, not caught`;
}

function commit(sim: Sim, p: Person, o: Offence, chosen?: Person, caught?: boolean) {
  const rng = sim.rng;
  const today = sim.clock.day;
  const r = sim.regions.get(p.regionId);
  const e = econOf(sim, r);
  const victim = o.victim ? chosen ?? victimFor(sim, p, o) : undefined;
  // A crime that needs someone to happen to doesn't happen without one.
  if (o.victim && !victim) return;
  const what = sim.reg.str(o.name);
  if (r) govOf(sim, r).crimes++;
  if (sim.tally) sim.tally.crimes++;
  if (victim && o.take) {
    const amount = o.take * e.cost * (0.3 + rng.next() * 1.4);
    const lost = Math.min(amount, Math.max(amount * 0.3, victim.cash));
    victim.cash -= lost;
    if (o.gain) p.cash += lost;
  }
  if (victim && o.hurt && rng.chance(o.hurt[2])) {
    const days = o.hurt[0] + rng.int(o.hurt[1] - o.hurt[0] + 1);
    victim.sickUntil = Math.max(victim.sickUntil, today + days);
    sim.reg.event(victim.id, today, EV.VICTIM, sim.reg.str(`${o.name}, ${days} day${days === 1 ? '' : 's'} in hospital`));
    sim.refreshAwake(victim);
  } else if (victim && !o.kill) sim.reg.event(victim.id, today, EV.VICTIM, what);
  if (victim && o.kill) {
    sim.reg.event(p.id, today, EV.KILLED, victim.id);
    sim.reg.event(victim.id, today, EV.MURDERED, p.id);
    if (sim.tally) sim.tally.murders++;
    if (sim.isFav(victim.id)) sim.chron([victim.id, ' is killed by ', p.id], true);
    else if (sim.isFav(p.id)) sim.chron([p.id, ' kills ', victim.id], true);
    die(sim, victim);
  } else sim.reg.event(p.id, today, EV.CRIME, what);

  // Caught? Better-funded police clear more.
  if (caught === false) return;
  if (caught == null && !rng.chance(Math.min(1, o.clear * (0.8 + 0.2 * govQ(r, AREA.POLICE))))) return;
  if (caught == null && !rng.chance(o.convict)) return;
  p.record++;
  if (sim.tally) sim.tally.convictions++;
  // Repeat offenders get time more often, and longer.
  const again = p.record > 1;
  if (!rng.chance(Math.min(1, o.inside * (again ? 1.3 : 1)))) {
    const fine = Math.round(o.fine * e.cost * (0.5 + rng.next()));
    p.cash -= fine;
    sim.reg.event(p.id, today, EV.CONVICTED, fine > 0 ? sim.reg.str(`${o.name} ($${fine.toLocaleString('en-US')} fine)`) : what);
    return;
  }
  if (o.life && rng.chance(o.life)) {
    imprison(sim, p, 12 * 70, `life for ${o.name}`, o.name);
    return;
  }
  const m = Math.max(1, Math.round((o.min + rng.next() * (o.max - o.min)) * (again ? 1.5 : 1)));
  imprison(sim, p, m, `${sentence(m)} for ${o.name}`, o.name);
}

export const sentence = (m: number) => (m >= 24 ? `${Math.round(m / 12)} years` : `${m} month${m === 1 ? '' : 's'}`);

/** Off to prison for `months`: the job goes. */
export function imprison(sim: Sim, p: Person, months: number, text: string, what: string) {
  const today = sim.clock.day;
  p.prisonUntil = today + Math.round(months * 30.44);
  sim.reg.event(p.id, today, EV.PRISON, sim.reg.str(text));
  if (sim.tally) sim.tally.jailed++;
  if (p.workId != null) sim.setJob(p, null);
  if (p.schoolId != null) sim.setSchool(p, null);
  p.workPending = p.schoolPending = false;
  p.biz = 0;
  if (p.study) {
    p.study = 0;
    p.studyAt = 0;
  }
  if (sim.isFav(p.id)) sim.chron([p.id, ` goes to prison for ${what} (${text.replace(/ for .*$/, '')})`], true);
  sim.refreshAwake(p);
}

/** Out of prison when the time is served. */
export function prisonCheck(sim: Sim, p: Person): boolean {
  if (!p.prisonUntil) return false;
  if (sim.clock.day < p.prisonUntil) return true;
  p.prisonUntil = 0;
  sim.reg.event(p.id, sim.clock.day, EV.RELEASED, 0);
  p.searchCooldown = 0;
  sim.refreshAwake(p);
  return false;
}

/** A record makes hiring less likely (a factor on the odds of finding work). */
export const hireOdds = (p: Person) => (p.record ? 0.5 : 1);
