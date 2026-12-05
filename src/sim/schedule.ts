/**
 * The daily routine: where a person wants to be right now, from life stage and time of day.
 * Deliberately small; richness comes from many people following it on real streets.
 */
import { CONFIG } from '../config';
import type { ActivityState } from '../shared/types';
import type { Person } from './person';
import { Rng } from './rng';
import type { Sim } from './sim';

export interface Goal {
  /** Building id, or null to stay where they are. */
  b: number | null;
  state: ActivityState;
}

const L = CONFIG.life;

export function goalFor(sim: Sim, p: Person, minute: number, day: number, weekend: boolean): Goal {
  // Without a home, people still go to work or school; the rest of the day they stay put.
  const home = p.homeId;
  const off = p.schedOffset;
  const wake = 6 * 60 + 30 + off;
  const bed = 22 * 60 + off;
  if (minute < wake || minute >= bed) return { b: home, state: 'SLEEPING' };
  const stage = p.lifeStage;
  if (stage === 'INFANT') return { b: home, state: 'AT_HOME' };

  if (!weekend) {
    if ((stage === 'CHILD' || stage === 'STUDENT') && (p.schoolId != null || p.schoolPending) && minute >= 8 * 60 + (off >> 2) - 25 && minute < 15 * 60 + (off >> 2)) {
      return { b: p.schoolId, state: 'AT_SCHOOL' };
    }
    if (stage === 'ADULT' && p.study && (p.schoolId != null || p.schoolPending) && minute >= 9 * 60 + (off >> 1) && minute < 15 * 60 + off) {
      return { b: p.schoolId, state: 'AT_SCHOOL' };
    }
    if (stage === 'ADULT' && (p.workId != null || p.workPending) && minute >= 9 * 60 + off - 30 && minute < 17 * 60 + off) {
      // A business with no premises is run from home.
      return { b: p.workId ?? (p.owns ? home : null), state: 'AT_WORK' };
    }
  }

  // Today's leisure plan, made the first time it's needed.
  if (home != null && p.planDay !== day) {
    p.planDay = day;
    p.leisureId = null;
    // Seeded per person and day, so plans don't depend on when (or how often) they are asked for.
    const rng = Rng.fromHash(sim.seed, p.id, day);
    const chance = (weekend ? L.leisureWeekend : L.leisureWeekday) * (stage === 'RETIRED' ? 1.2 : 1);
    if (rng.next() < chance) {
      const near = sim.leisureNear(home);
      if (near.length) {
        p.leisureId = near[rng.int(near.length)];
        const busy = !weekend && (p.workId != null || p.schoolId != null);
        const from = busy ? (stage === 'ADULT' ? 17.5 : 15.5) * 60 : 10 * 60;
        const to = busy ? 19.5 * 60 : 19 * 60;
        p.leisureStart = Math.round(rng.range(from, to));
        p.leisureEnd = p.leisureStart + Math.round(rng.range(50, 150));
      }
    }
  }
  if (p.leisureId != null && minute >= p.leisureStart && minute < p.leisureEnd && minute < bed - 30) {
    return { b: p.leisureId, state: 'AT_LEISURE' };
  }
  return { b: home, state: 'AT_HOME' };
}
