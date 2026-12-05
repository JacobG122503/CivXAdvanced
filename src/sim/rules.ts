/**
 * Countries' own rules: when people retire and what the pension pays, the minimum wage, free
 * college, health care for all, how much income and estates are taxed, and how open the borders
 * are to people moving in. Countries not listed get rules to match their income level.
 */

export interface Rules {
  /** Age people retire at. */
  retire: number;
  /** Share of best pay a pension replaces (on top of the basic state pension). */
  pension: number;
  /** Yearly minimum pay (US$ at purchasing power, today's money); 0 = none. */
  minWage: number;
  /** College costs (next to) nothing. */
  free: boolean;
  /** Health care for everyone: no hospital bills. */
  uhc: boolean;
  /** Income tax against the usual. */
  tax: number;
  /** Tax on large estates. */
  estate: number;
  /** Chance a newcomer from abroad is let in (0 = closed, 1 = open), before skills and money. */
  open: number;
}

/**
 * Overrides: retire / pension share / minimum wage (thousand US$ a year) / free college (1/0) /
 * health care for all (1/0) / tax factor / estate tax / openness. Empty fields keep the default.
 */
const TABLE: Record<string, string> = {
  US: '67/0.4/15/0/0/0.9/0.4/0.35',
  CA: '65/0.35/30/0/1/1/0/0.45',
  MX: '65/0.3/5/1/1/0.8/0/0.25',
  BR: '65/0.6/7/1/1/1/0.08/0.25',
  AR: '65/0.5/6/1/1/1/0/0.45',
  CL: '65/0.3/9/0/1/0.9/0.25/0.35',
  CU: '65/0.5/1/1/1/1/0/0.05',
  GB: '66/0.3/24/0/1/1/0.4/0.3',
  IE: '66/0.35/25/1/1/1/0.33/0.4',
  FR: '64/0.6/22/1/1/1.15/0.45/0.25',
  DE: '67/0.48/27/1/1/1.15/0.3/0.35',
  NL: '67/0.7/27/1/1/1.1/0.2/0.3',
  BE: '66/0.45/26/1/1/1.2/0.3/0.3',
  LU: '65/0.75/33/1/1/1/0.15/0.45',
  CH: '65/0.45/0/0/1/0.8/0.07/0.3',
  AT: '65/0.75/0/1/1/1.15/0/0.3',
  IT: '67/0.75/0/0/1/1.1/0.04/0.25',
  ES: '66/0.7/19/0/1/1/0.34/0.3',
  PT: '66/0.75/12/0/1/1/0.1/0.35',
  GR: '67/0.5/13/1/1/1/0.4/0.25',
  DK: '67/0.65/0/1/1/1.35/0.15/0.25',
  NO: '67/0.5/0/1/1/1.25/0/0.25',
  SE: '65/0.55/0/1/1/1.3/0/0.3',
  FI: '65/0.6/0/1/1/1.25/0.19/0.25',
  IS: '67/0.6/0/1/1/1.2/0.1/0.3',
  PL: '65/0.3/13/1/1/0.9/0.2/0.2',
  CZ: '65/0.45/12/1/1/0.9/0/0.2',
  RU: '63/0.3/4/0/1/0.7/0/0.15',
  UA: '60/0.3/3/0/1/0.7/0/0.1',
  TR: '60/0.5/10/1/1/0.9/0.1/0.12',
  IL: '67/0.4/24/0/1/1/0/0.2',
  SA: '60/0.4/0/1/1/0.1/0/0.35',
  AE: '60/0.6/0/0/1/0.05/0/0.6',
  QA: '60/0.6/0/1/1/0.05/0/0.6',
  KW: '55/0.6/0/1/1/0.05/0/0.45',
  BH: '60/0.6/0/1/1/0.05/0/0.5',
  OM: '60/0.5/0/1/1/0.1/0/0.45',
  SG: '63/0.3/0/0/1/0.6/0/0.45',
  HK: '65/0.15/15/0/1/0.5/0/0.4',
  JP: '65/0.35/18/0/1/1/0.55/0.08',
  KR: '65/0.3/20/0/1/0.95/0.5/0.08',
  TW: '65/0.4/17/0/1/0.8/0.2/0.1',
  CN: '62/0.4/5/0/1/0.8/0/0.03',
  KP: '60/0.1/0/1/1/1/0/0',
  IN: '60/0.15/2/0/0/0.7/0/0.08',
  PK: '60/0.15/2/0/0/0.6/0/0.08',
  BD: '59/0.1/1/0/0/0.6/0/0.06',
  ID: '58/0.15/3/0/1/0.7/0/0.08',
  PH: '60/0.2/3/0/1/0.7/0.06/0.1',
  VN: '61/0.4/2/0/1/0.7/0/0.08',
  TH: '60/0.15/4/0/1/0.7/0/0.12',
  MY: '60/0.25/6/0/1/0.8/0/0.2',
  AU: '67/0.3/28/0/1/1.05/0/0.35',
  NZ: '65/0.4/27/0/1/1.05/0/0.35',
  ZA: '60/0.2/5/0/0/1/0.2/0.15',
  NG: '60/0.1/1/0/0/0.6/0/0.08',
  EG: '60/0.3/2/1/0/0.7/0/0.08',
  KE: '60/0.1/2/0/0/0.7/0/0.1',
  ET: '60/0.1/0/1/0/0.6/0/0.05',
  MA: '63/0.3/4/1/0/0.8/0/0.1',
};

/** GDP per person at purchasing power (thousands of US$) sets the rest. */
export function rulesFor(code: string, gdp: number): Rules {
  const rich = gdp >= 40, mid = gdp >= 15;
  const r: Rules = {
    retire: rich ? 65 : mid ? 62 : 60,
    pension: rich ? 0.45 : mid ? 0.3 : 0.12,
    minWage: rich ? Math.round(gdp * 0.3) * 1000 : Math.round(gdp * 0.25) * 1000,
    free: false,
    uhc: gdp >= 30,
    tax: rich ? 1 : mid ? 0.85 : 0.65,
    estate: rich ? 0.2 : 0.05,
    open: rich ? 0.3 : mid ? 0.4 : 0.5,
  };
  const o = TABLE[code];
  if (o) {
    const f = o.split('/');
    const num = (i: number, d: number) => (f[i] !== undefined && f[i] !== '' ? parseFloat(f[i]) : d);
    r.retire = num(0, r.retire);
    r.pension = num(1, r.pension);
    r.minWage = num(2, r.minWage / 1000) * 1000;
    r.free = num(3, r.free ? 1 : 0) === 1;
    r.uhc = num(4, r.uhc ? 1 : 0) === 1;
    r.tax = num(5, r.tax);
    r.estate = num(6, r.estate);
    r.open = num(7, r.open);
  }
  return r;
}

/** Words for a country's rules (the country view). */
export function rulesText(r: Rules, usd: (v: number) => string): string[] {
  const open = r.open >= 0.45 ? 'open borders' : r.open >= 0.2 ? 'limited immigration' : r.open > 0.02 ? 'strict immigration' : 'closed borders';
  return [
    `Retire at ${r.retire}`,
    `Pension ${Math.round(r.pension * 100)}% of pay`,
    r.minWage > 0 ? `Minimum wage ${usd(r.minWage)}/yr` : 'No minimum wage',
    r.free ? 'Free college' : 'College tuition',
    r.uhc ? 'Health care for all' : 'Private health care',
    r.tax < 0.85 ? 'Low taxes' : r.tax > 1.15 ? 'High taxes' : 'Average taxes',
    r.estate > 0 ? `Estate tax ${Math.round(r.estate * 100)}%` : 'No estate tax',
    open,
  ];
}
