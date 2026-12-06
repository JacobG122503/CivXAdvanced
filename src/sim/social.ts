/**
 * Friends: up to four each, made at work, at school, in the neighbourhood or through other
 * friends, and lost to distance and time. Couples mostly meet through them.
 */
import { fastDist } from '../shared/geo';
import { YEAR_DAYS } from './clock';
import { JOBS } from './economy';
import type { Person } from './person';
import { has, TRAIT } from './traits';
import type { Sim } from './sim';

/** How two friends met (2 bits). */
export const MET = { TOWN: 0, WORK: 1, SCHOOL: 2, FRIENDS: 3 } as const;
export const MET_TEXT = ['in town', 'at work', 'at school', 'through friends'];

export function friendAt(p: Person, i: number): number {
  return i === 0 ? p.f0 : i === 1 ? p.f1 : i === 2 ? p.f2 : p.f3;
}
function setFriend(p: Person, i: number, id: number, kind: number) {
  if (i === 0) p.f0 = id;
  else if (i === 1) p.f1 = id;
  else if (i === 2) p.f2 = id;
  else p.f3 = id;
  p.fk = (p.fk & ~(3 << (i * 2))) | ((kind & 3) << (i * 2));
}
export const metHow = (p: Person, i: number) => (p.fk >> (i * 2)) & 3;

export function friendCount(p: Person) {
  return (p.f0 ? 1 : 0) + (p.f1 ? 1 : 0) + (p.f2 ? 1 : 0) + (p.f3 ? 1 : 0);
}
export function isFriend(p: Person, id: number) {
  return p.f0 === id || p.f1 === id || p.f2 === id || p.f3 === id;
}
/** Living friends, with how they met. */
export function friendsOf(sim: Sim, p: Person): { q: Person; how: number }[] {
  const out: { q: Person; how: number }[] = [];
  for (let i = 0; i < 4; i++) {
    const id = friendAt(p, i);
    if (!id) continue;
    const q = sim.persons.get(id);
    if (q) out.push({ q, how: metHow(p, i) });
  }
  return out;
}

function addTo(p: Person, id: number, kind: number): boolean {
  for (let i = 0; i < 4; i++) if (!friendAt(p, i)) {
    setFriend(p, i, id, kind);
    return true;
  }
  return false;
}
export function unfriend(p: Person, id: number) {
  for (let i = 0; i < 4; i++) if (friendAt(p, i) === id) setFriend(p, i, 0, 0);
}

export function befriend(a: Person, b: Person, kind: number) {
  if (a === b || isFriend(a, b.id) || friendCount(a) >= 4 || friendCount(b) >= 4) return;
  addTo(a, b.id, kind);
  addTo(b, a.id, kind);
}

/**
 * A few months of someone's social life: maybe a new friend (from work, school, the street, or a
 * friend's friend), and now and then a friendship fades (faster when they live far apart).
 */
export function socialLife(sim: Sim, p: Person, age: number, months: number) {
  const rng = sim.rng;
  // Fading: one friend looked at per check.
  const n = friendCount(p);
  if (n) {
    const i = rng.int(4);
    const id = friendAt(p, i);
    if (id) {
      const q = sim.persons.get(id);
      if (!q) setFriend(p, i, 0, 0);
      else {
        const far = q.regionId !== p.regionId && fastDist(p.x, p.y, q.x, q.y) > 60000;
        if (rng.chance(1 - Math.pow(1 - (far ? 0.3 : 0.05), months / 12))) {
          unfriend(p, id);
          unfriend(q, p.id);
        }
      }
    }
  }
  if (n >= 4) return;
  const yearly = (has(p, TRAIT.SOCIABLE) ? 0.9 : has(p, TRAIT.HOMEBODY) ? 0.2 : 0.45) * (n === 0 ? 1.5 : 1);
  if (!rng.chance(1 - Math.pow(1 - yearly, months / 12))) return;
  // A friend's friend.
  if (n && rng.chance(0.3)) {
    const f = sim.persons.get(friendAt(p, rng.int(4)) || p.f0 || p.f1 || p.f2 || p.f3);
    if (f) {
      const id = friendAt(f, rng.int(4));
      const q = id ? sim.persons.get(id) : undefined;
      if (q && q !== p && Math.abs(q.ageYears(sim.clock.day) - age) <= 15) {
        befriend(p, q, MET.FRIENDS);
        return;
      }
    }
  }
  const list = sim.localsIn(p.regionId);
  if (!list || list.length < 2) return;
  const today = sim.clock.day;
  const job = p.workId != null || p.workPending;
  const sector = p.occ;
  let best: Person | null = null, bestKind = 0, bestScore = Infinity;
  for (let k = 0; k < 10; k++) {
    const q = list[rng.int(list.length)];
    if (q === p || q.slot < 0 || q.state === 'MIGRATING' || isFriend(p, q.id) || friendCount(q) >= 4) continue;
    const gap = Math.abs((today - q.birthDay) / YEAR_DAYS - age);
    let kind: number = MET.TOWN, score = gap;
    if (p.workId != null && q.workId === p.workId) (kind = MET.WORK), (score -= 12);
    else if (job && !p.workId && q.workPending && q.occ >= 0 && sector >= 0 && sameTrade(q.occ, sector)) (kind = MET.WORK), (score -= 8);
    else if ((p.schoolId != null && q.schoolId === p.schoolId) || (p.study && q.study && p.studyAt === q.studyAt) || (age < 18 && gap <= 1.5)) (kind = MET.SCHOOL), (score -= 10);
    else if (gap > 15) continue;
    if (has(q, TRAIT.SOCIABLE)) score -= 2;
    if (score < bestScore) {
      bestScore = score;
      best = q;
      bestKind = kind;
    }
  }
  if (best) befriend(p, best, bestKind);
}

/** Same line of work (occupations in the same sector). */
function sameTrade(a: number, b: number) {
  return JOBS[a][1] === JOBS[b][1];
}

/**
 * Single people someone might meet through the people they know: friends themselves, and friends
 * of friends (with how).
 */
export function circle(sim: Sim, p: Person): { q: Person; how: number }[] {
  const out: { q: Person; how: number }[] = [];
  for (let i = 0; i < 4; i++) {
    const id = friendAt(p, i);
    const f = id ? sim.persons.get(id) : undefined;
    if (!f) continue;
    out.push({ q: f, how: metHow(p, i) });
    for (let j = 0; j < 4; j++) {
      const id2 = friendAt(f, j);
      const g = id2 && id2 !== p.id ? sim.persons.get(id2) : undefined;
      if (g) out.push({ q: g, how: MET.FRIENDS });
    }
  }
  return out;
}
