/** A simulated human: attributes + a small state machine. Only exists in ACTIVE regions (and in transit). */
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
  partnerId: number | null = null;
  parentIds: number[] = [];
  childIds: number[] = [];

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

export function stageFor(age: number): LifeStage {
  const l = CONFIG.life;
  if (age <= l.infantMax) return 'INFANT';
  if (age <= l.childMax) return 'CHILD';
  if (age <= l.studentMax) return 'STUDENT';
  if (age <= l.adultMax) return 'ADULT';
  return 'RETIRED';
}

/** Yearly probability of dying at a given age (Gompertz-Makeham, plus infant risk). */
export function annualMortality(age: number): number {
  const q = 0.0004 + 0.000028 * Math.exp(0.094 * age) + (age < 1 ? 0.004 : 0);
  return Math.min(0.6, q);
}

export interface DeadRecord {
  id: number;
  name: string;
  sex: 'M' | 'F';
  birthDay: number;
  deathDay: number;
  parentIds: number[];
  childIds: number[];
  partnerId: number | null;
}
