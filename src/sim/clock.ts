/**
 * Sim time and calendar. Time is seconds since Jan 1 00:00 of `startYear`.
 * Dates shown (and weekdays) follow the real calendar, leap days included. Life-cycle bookkeeping
 * (ages, yearly steps) counts in fixed 365-day years, so a sim year always costs the same.
 */
export const DAY = 86400;
export const YEAR_DAYS = 365;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** The real calendar date of a sim instant (read with the getUTC* methods). */
function calendar(startYear: number, seconds: number): Date {
  return new Date(Date.UTC(startYear, 0, 1) + Math.floor(seconds) * 1000);
}

export class Clock {
  /** Sim seconds. */
  t = 0;
  speed = 1;
  paused = false;
  /** Sim seconds not yet consumed by a whole fixed step. */
  acc = 0;

  constructor(public startYear: number) {}

  /** A clock reading the given real local time. */
  static at(d: Date): Clock {
    const c = new Clock(d.getFullYear());
    c.t = (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()) - Date.UTC(d.getFullYear(), 0, 1)) / 1000;
    return c;
  }

  get day() {
    return Math.floor(this.t / DAY);
  }
  get minuteOfDay() {
    return Math.floor((this.t % DAY) / 60);
  }
  /** Calendar year. */
  get year() {
    return calendar(this.startYear, this.t).getUTCFullYear();
  }
  /** The calendar year of a sim day. */
  yearOfDay(day: number) {
    return calendar(this.startYear, day * DAY).getUTCFullYear();
  }
  /** The calendar year most of a 365-day sim year falls in (sim years drift off the calendar). */
  calYear(simYear: number) {
    return this.yearOfDay((simYear - this.startYear) * YEAR_DAYS + 182);
  }
  /** Year in 365-day sim years (what the yearly bookkeeping counts in). */
  get simYear() {
    return this.startYear + Math.floor(this.day / YEAR_DAYS);
  }
  /** 0 = Monday. */
  get weekday() {
    return (calendar(this.startYear, this.t).getUTCDay() + 6) % 7;
  }
  get weekend() {
    return this.weekday >= 5;
  }

  /**
   * Sim seconds from now to a calendar span later: years and months on the calendar (the 31st plus
   * a month is the last day of next month), then weeks, days and hours. NaN past the dates
   * JavaScript can represent.
   */
  spanAhead(s: { years?: number; months?: number; weeks?: number; days?: number; hours?: number }): number {
    const d = calendar(this.startYear, this.t);
    const mm = d.getUTCMonth() + (s.months ?? 0);
    const y = d.getUTCFullYear() + (s.years ?? 0) + Math.floor(mm / 12), m = ((mm % 12) + 12) % 12;
    // setUTCFullYear, not Date.UTC: years below 100 aren't taken for 19xx.
    const last = new Date(0);
    last.setUTCFullYear(y, m + 1, 0);
    const day = Math.min(d.getUTCDate(), last.getUTCDate());
    const to = new Date(0);
    to.setUTCFullYear(y, m, day);
    to.setUTCHours(d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), 0);
    const extra = ((s.weeks ?? 0) * 7 + (s.days ?? 0)) * 86400 + (s.hours ?? 0) * 3600;
    return (to.getTime() - d.getTime()) / 1000 + extra;
  }

  /** Sim seconds from now to the same date and time `years` calendar years later. */
  yearsAhead(years: number): number {
    const d = calendar(this.startYear, this.t);
    const to = Date.UTC(d.getUTCFullYear() + years, d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
    return (to - d.getTime()) / 1000;
  }

  /** Date and time, including the part of a step not yet run, so seconds tick at 1×. */
  format(): string {
    const d = calendar(this.startYear, this.t + this.acc);
    const p2 = (n: number) => String(n).padStart(2, '0');
    const h = d.getUTCHours();
    const time = `${h % 12 || 12}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())} ${h < 12 ? 'AM' : 'PM'}`;
    return `${WEEKDAYS[(d.getUTCDay() + 6) % 7]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${time}`;
  }

  /** Calendar date of an absolute sim day, e.g. "3 Mar 2031". */
  static dateOf(day: number, startYear: number): string {
    const d = calendar(startYear, day * DAY);
    return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  }
}
