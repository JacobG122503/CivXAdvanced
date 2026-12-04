/** A household: the people who share one home. */
export class Household {
  members = new Set<number>();
  homeId: number | null = null;
  /** Set while the household travels to a new region. */
  migrating = false;
  targetRegion: number | null = null;
  /** Home in an ACTIVE target region, held for the household while it travels. */
  reservedHome: number | null = null;

  constructor(public id: number) {}
}
