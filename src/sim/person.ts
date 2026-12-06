/**
 * A living person: what the simulation needs from day to day. Identity and family history are in
 * the Registry (sim.reg) under the same id, and outlive the person.
 * People in towns whose streets are loaded are "awake" (they move about); everyone else lives on
 * "dormant", keeping their home, job, family and life events, just without walking anywhere.
 */
import { CONFIG } from '../config';
import type { ActivityState, LifeStage } from '../shared/types';
import type { Path } from '../path/router';
import { YEAR_DAYS } from './clock';

export class Person {
  first = '';
  last = '';
  lifeStage: LifeStage = 'ADULT';

  regionId = -1;
  homeId: number | null = null;
  workId: number | null = null;
  schoolId: number | null = null;

  householdId: number | null = null;
  /** Current living partner (the registry also remembers a late one). */
  partnerId: number | null = null;
  /** Has a home: a building, or (in a town not loaded yet) an address still to be assigned. */
  housed = false;
  /** Employed / at school in a town not loaded yet; the exact building is assigned when it loads. */
  workPending = false;
  schoolPending = false;
  /** Off the loaded map right now (e.g. at work in a town that isn't loaded). */
  away = false;
  /** Off the map and still on the way there until this sim time. */
  awayUntil = 0;
  /** Seconds of a trip still to go once its drive on the map ends (the rest is off the map). */
  restT = 0;

  state: ActivityState = 'AT_HOME';
  /** Last drawn position (lng, lat). */
  x = 0;
  y = 0;
  /** Building the person is in right now, or null when outside one. */
  at: number | null = null;
  path: Path | null = null;
  departT = 0;
  pathIdx = 0;
  /** Building the current path leads to (null for a trip into the wider world). */
  pathTarget: number | null = null;
  routePending = false;
  pendingTarget: number | null = null;
  migrationTargetRegion: number | null = null;

  /** Index in Sim.alive. */
  slot = -1;
  /** Index in Sim.awake, or -1 while dormant. */
  aslot = -1;
  /** Personal shift of the daily routine, minutes (-45..45) so everyone doesn't leave at once. */
  schedOffset = 0;
  unemployedMonths = 0;
  homePressure = 0;
  /** No job/school/home search before this sim day. */
  searchCooldown = 0;
  planDay = -1;
  leisureId: number | null = null;
  leisureStart = 0;
  leisureEnd = 0;

  // ---- money, schooling, work (see economy.ts) ----
  /** Aptitude for school and work, 0-1. */
  talent = 0;
  /** Highest schooling finished (EDU). */
  edu = 0;
  /** Degree being studied for (EDU), 0 if none; when it ends; where (string id). */
  study = 0;
  studyEnd = 0;
  studyAt = 0;
  /** Occupation (index into JOBS) of the current or last job; -1 = never worked. */
  occ = -1;
  /** Yearly gross pay of the current (or last) job, and the best ever. */
  wage = 0;
  peak = 0;
  /** Savings (negative: debt) and student loans, US$. */
  cash = 0;
  loan = 0;
  /** Years of work experience. */
  exp = 0;
  /** Day of the last raise. */
  raiseDay = 0;
  /** Schooling decisions made: 1 = high school, 2 = college. */
  ebits = 0;
  /** Months going hungry. */
  hungry = 0;
  /** Yearly income (after tax) at the last budget. */
  lastIncome = 0;
  /** Has a past (education, savings) worked out. */
  econInit = false;

  // ---- character, friends, health, the law, property (see traits.ts, social.ts, health.ts, crime.ts, business.ts, market.ts) ----
  /** Personality traits (TRAIT bits); 0 until given. */
  traits = 0;
  /** Up to four friends (person ids, 0 = none) and how each was met (2 bits each, FRIEND kinds). */
  f0 = 0;
  f1 = 0;
  f2 = 0;
  f3 = 0;
  fk = 0;
  /** Long-term conditions (HEALTH bits). */
  health = 0;
  /** In hospital until this day. */
  sickUntil = 0;
  /** In prison until this day (0: free); convictions. */
  prisonUntil = 0;
  record = 0;
  /** The business they work for and the one they own (ids, 0 = none). */
  biz = 0;
  owns = 0;
  /** Units of the world stock index held. */
  shares = 0;
  /** Homes owned and let out (in the town `homesAt`). */
  homes = 0;
  homesAt = -1;
  /** How well off the family they grew up in was: 0 (poorest fifth) to 4 (richest), -1 unknown. */
  origin = -1;

  constructor(
    public id: number,
    public sex: 'M' | 'F',
    /** Sim day of birth (negative = born before the world began). */
    public birthDay: number,
  ) {
    this.schedOffset = ((id * 2654435761) >>> 0) % 91 - 45;
  }

  get name() {
    return `${this.first} ${this.last}`;
  }

  ageDays(today: number) {
    return today - this.birthDay;
  }
  ageYears(today: number) {
    return Math.floor((today - this.birthDay) / YEAR_DAYS);
  }
}

/** Life stage by age; people retire at their country's retirement age. */
export function stageFor(age: number, retire = CONFIG.life.adultMax + 1): LifeStage {
  const l = CONFIG.life;
  if (age <= l.infantMax) return 'INFANT';
  if (age <= l.childMax) return 'CHILD';
  if (age <= l.studentMax) return 'STUDENT';
  if (age < retire) return 'ADULT';
  return 'RETIRED';
}

/** Yearly probability of dying at a given age (Gompertz-Makeham, plus infant risk). */
export function annualMortality(age: number): number {
  const q = 0.0004 + 0.000028 * Math.exp(0.094 * age) + (age < 1 ? 0.004 : 0);
  // Nobody has lived much past 122.
  return age >= 125 ? 1 : Math.min(0.6, q);
}
