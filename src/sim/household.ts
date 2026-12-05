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
  /** Rents (0), owns with a mortgage (1) or owns outright (2); the price paid and what's owed. */
  tenure = 0;
  price = 0;
  mortgage = 0;
  /** Day the budget last ran; months behind on rent; share of food needs met last time. */
  lastBudget = 0;
  arrears = 0;
  fed = 1;
  /** Money left with nobody to take it (an empty household's sale). */
  estate = 0;
  /** Price level (town index × consumer prices) when the home was bought: its value moves with the market. */
  buyIdx = 1;
  /** The landlord renting them their home (a person id; 0 = a housing company). */
  landlord = 0;
  /** How a trip off the map is made (travel MODE; 0 = not decided), and its legs (worked out when needed). */
  mode = 0;
  plan: import('./travel').Plan | null = null;

  constructor(public id: number) {}
}
