/**
 * Personality: a few traits each, partly from the parents. They shape schooling and careers,
 * starting businesses, spending and saving, crime, who people fall for and whether it lasts,
 * and how readily they move.
 */
import type { Person } from './person';
import type { Sim } from './sim';

export const TRAIT = {
  AMBITIOUS: 1,
  LAZY: 2,
  KIND: 4,
  RECKLESS: 8,
  FRUGAL: 16,
  ADVENTUROUS: 32,
  SOCIABLE: 64,
  HOMEBODY: 128,
  /** Marks traits as given (someone can have none of the others). */
  SET: 256,
} as const;

export const TRAIT_NAMES: [number, string][] = [
  [TRAIT.AMBITIOUS, 'Ambitious'],
  [TRAIT.LAZY, 'Lazy'],
  [TRAIT.KIND, 'Kind'],
  [TRAIT.RECKLESS, 'Reckless'],
  [TRAIT.FRUGAL, 'Frugal'],
  [TRAIT.ADVENTUROUS, 'Adventurous'],
  [TRAIT.SOCIABLE, 'Sociable'],
  [TRAIT.HOMEBODY, 'Homebody'],
];

/** How common each trait is. */
const SHARE = [0.18, 0.12, 0.22, 0.1, 0.16, 0.14, 0.2, 0.15];
/** Traits that can't go together. */
const CLASH: [number, number][] = [
  [TRAIT.AMBITIOUS, TRAIT.LAZY],
  [TRAIT.ADVENTUROUS, TRAIT.HOMEBODY],
  [TRAIT.RECKLESS, TRAIT.FRUGAL],
  [TRAIT.SOCIABLE, TRAIT.HOMEBODY],
];

export const has = (p: Person, t: number) => (p.traits & t) !== 0;

/** Give someone their traits: each parent's with a fair chance, the rest by luck. */
export function rollTraits(sim: Sim, p: Person, mother?: Person, father?: Person) {
  const rng = sim.rng;
  let t = 0;
  for (let i = 0; i < TRAIT_NAMES.length; i++) {
    const bit = TRAIT_NAMES[i][0];
    let chance = SHARE[i];
    if (mother && mother.traits & bit) chance += 0.2;
    if (father && father.traits & bit) chance += 0.2;
    if (rng.chance(chance)) t |= bit;
  }
  for (const [a, b] of CLASH) if (t & a && t & b) t &= ~(rng.chance(0.5) ? a : b);
  p.traits = t | TRAIT.SET;
}

/** Traits in words. */
export function traitList(p: Person): string[] {
  const out: string[] = [];
  for (const [bit, name] of TRAIT_NAMES) if (p.traits & bit) out.push(name);
  return out;
}

/** How well two people's characters go together: negative is better (a pairing score bonus). */
export function chemistry(a: Person, b: Person): number {
  let s = 0;
  const both = a.traits & b.traits & ~TRAIT.SET;
  for (let x = both; x; x &= x - 1) s -= 1.2;
  for (const [x, y] of CLASH) if ((a.traits & x && b.traits & y) || (a.traits & y && b.traits & x)) s += 2.5;
  return s;
}

/** Strain on a couple from clashing characters (a factor on the odds of splitting). */
export function strain(a: Person, b: Person): number {
  let f = 1;
  for (const [x, y] of CLASH) if ((a.traits & x && b.traits & y) || (a.traits & y && b.traits & x)) f *= 1.5;
  if (has(a, TRAIT.RECKLESS) || has(b, TRAIT.RECKLESS)) f *= 1.35;
  if (has(a, TRAIT.KIND) && has(b, TRAIT.KIND)) f *= 0.6;
  return f;
}
