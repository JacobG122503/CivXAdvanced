/** A household: the people who share one home. */
export class Household {
  members = new Set<number>();
  /** The building lived in (null while homeless, or until a town not loaded yet assigns one). */
  homeId: number | null = null;
  /** The town (region) the household lives in; null = homeless. */
  regionId: number | null = null;
  /** Set while the household travels to a new region. */
  migrating = false;
  targetRegion: number | null = null;
  /** Home in an ACTIVE target region, held for the household while it travels. */
  reservedHome: number | null = null;
  /** A trip off the map: when it set out and arrives (sim seconds), from where, and why they moved. */
  departAt = 0;
  arriveAt: number | null = null;
  fromLng = 0;
  fromLat = 0;
  why = 0;

  constructor(public id: number) {}
}
