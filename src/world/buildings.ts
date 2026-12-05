/** A building in an ACTIVE region, with its roles, capacities and who uses it. */
import { ROLE, type SimBuildings } from '../shared/types';

export class Building {
  /** Households living here (homes). */
  households = new Set<number>();
  /** Homes held for households on their way here. */
  reserved = 0;
  workers = new Set<number>();
  students = new Set<number>();
  /** Nearest road graph node (access point), -1 if none. */
  node = -1;
  /** Which vacancy indexes (1 home, 2 work, 4 school) currently list this building. */
  freeFlags = 0;
  /** Nearby leisure destinations, filled on first use. */
  leisureNear: number[] | null = null;

  constructor(
    public id: number,
    public regionId: number,
    public roles: number,
    public kind: number,
    public cx: number,
    public cy: number,
    public area: number,
    public homeCap: number,
    public jobCap: number,
    public schoolCap: number,
    public name: string | undefined,
  ) {}

  has(role: number) {
    return (this.roles & role) !== 0;
  }
  get homesFree() {
    return this.homeCap - this.households.size - this.reserved;
  }
  get jobsFree() {
    return this.jobCap - this.workers.size;
  }
  get seatsFree() {
    return this.schoolCap - this.students.size;
  }
  get pos(): [number, number] {
    return [this.cx, this.cy];
  }
}

export function buildingsFromPayload(regionId: number, b: SimBuildings): Building[] {
  const out: Building[] = [];
  for (let i = 0; i < b.count; i++) {
    out.push(
      new Building(
        b.ids[i], regionId, b.roles[i], b.kind[i], b.cx[i], b.cy[i], b.area[i],
        b.roles[i] & ROLE.HOME ? b.homeCap[i] : 0,
        b.roles[i] & ROLE.WORK ? b.jobCap[i] : 0,
        b.roles[i] & ROLE.SCHOOL ? b.schoolCap[i] : 0,
        b.names[i],
      ),
    );
  }
  return out;
}
