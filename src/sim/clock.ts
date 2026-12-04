/**
 * Sim time and calendar. Time is seconds since Jan 1 00:00 of CONFIG.startYear.
 * The calendar uses 365-day years (no leap days) so a sim year is always the same length.
 */
export const DAY = 86400;
export const YEAR_DAYS = 365;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export class Clock {
  /** Sim seconds. */
  t = 7 * 3600;
  speed = 300;
  paused = false;
  /** Sim seconds not yet consumed by a whole fixed step. */
  acc = 0;

  constructor(public startYear: number) {}

  get day() {
    return Math.floor(this.t / DAY);
  }
  get minuteOfDay() {
    return Math.floor((this.t % DAY) / 60);
  }
  get year() {
    return this.startYear + Math.floor(this.day / YEAR_DAYS);
  }
  get dayOfYear() {
    return this.day % YEAR_DAYS;
  }
  /** 0 = Monday. Jan 1 of day 0 is treated as a Thursday, like Jan 1 2026. */
  get weekday() {
    return (this.day + 3) % 7;
  }
  get weekend() {
    return this.weekday >= 5;
  }

  monthDay(): [number, number] {
    let d = this.dayOfYear;
    for (let m = 0; m < 12; m++) {
      if (d < MONTH_DAYS[m]) return [m, d + 1];
      d -= MONTH_DAYS[m];
    }
    return [11, 31];
  }

  format(): string {
    const [m, d] = this.monthDay();
    const mod = this.minuteOfDay;
    const hh = String(Math.floor(mod / 60)).padStart(2, '0');
    const mm = String(mod % 60).padStart(2, '0');
    return `${WEEKDAYS[this.weekday]} ${d} ${MONTHS[m]} ${this.year}, ${hh}:${mm}`;
  }

  /** Calendar date of an absolute sim day, e.g. "3 Mar 2031". */
  static dateOf(day: number, startYear: number): string {
    let d = ((day % YEAR_DAYS) + YEAR_DAYS) % YEAR_DAYS;
    const y = startYear + Math.floor(day / YEAR_DAYS);
    for (let m = 0; m < 12; m++) {
      if (d < MONTH_DAYS[m]) return `${d + 1} ${MONTHS[m]} ${y}`;
      d -= MONTH_DAYS[m];
    }
    return `${y}`;
  }
}
