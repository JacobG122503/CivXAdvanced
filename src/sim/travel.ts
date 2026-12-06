/**
 * Getting there on a long move: by car; by train between towns 150-1,000 km apart where there are
 * railways; by plane from the nearest airport to the one nearest the new town (real airports with
 * scheduled flights, from OurAirports); or by sea, from a major port along the shipping lanes
 * (through Suez, Panama, Gibraltar, Malacca...) to the port nearest the new home. Each trip is a
 * chain of legs: driving, waiting at the airport, port or station, and the long haul itself.
 */
import AIRPORTS from '../data/airports.json';
import { alongGreatCircle, bearing, fastDist, haversine } from '../shared/geo';

/** How a leg is travelled: on the road, in the air, waiting (at an airport, port or station), at sea, by rail. */
export const HOW = { ROAD: 0, AIR: 1, WAIT: 2, SEA: 3, RAIL: 4 } as const;
export const MODE = { CAR: 1, TRAIN: 2, PLANE: 3, SHIP: 4 } as const;
export const MODE_NAMES = ['', 'car', 'train', 'plane', 'ship'];

type LL = [number, number];
export interface Leg {
  how: number;
  /** Way points (great-circle legs between them). */
  pts: LL[];
  /** Seconds. */
  t: number;
  /** Where they wait, for the panels. */
  at?: string;
  /** A drive off the road network we know: not drawn. */
  hidden?: boolean;
  /** A drive's two ends before it was laid on the roads. */
  raw?: LL[];
}
export interface Plan {
  mode: number;
  legs: Leg[];
  total: number;
  /** "Flying from Schiphol (AMS) to JFK (JFK)". */
  text: string;
  /** The road network version its drives were laid on. */
  icv?: number;
}

// ---- airports ----------------------------------------------------------------

type Airport = [string, string, number, number, number, string];
const AIR = AIRPORTS as Airport[];
export const airportList = AIR;

/** The airport to fly from or to: the nearest with flights, a big one for long hauls if one's near. */
function airportNear(lng: number, lat: number, long: boolean): Airport {
  let best = AIR[0], bd = Infinity, bigBest = AIR[0], bbd = Infinity;
  for (const a of AIR) {
    const d = fastDist(lng, lat, a[2], a[3]);
    if (d < bd) (bd = d), (best = a);
    if (a[4] && d < bbd) (bbd = d), (bigBest = a);
  }
  return long && bbd < Math.max(250000, bd * 2.5) ? bigBest : best;
}

// ---- the sea ------------------------------------------------------------------

/** Points at sea along the main shipping lanes. */
const SEA: Record<string, LL> = {
  WAPP: [-8, 48.5], CHANNEL: [-1.5, 50], NSEA: [3, 54], SKAG: [9.5, 57.8], BALTW: [12.7, 55.6], BALT: [19, 56.5], GFIN: [25, 59.8],
  IRISH: [-5.5, 52], BISCAY: [-6, 45], FINIS: [-10.5, 43], PORT: [-10.5, 38], GIB: [-5.6, 35.95], ALBORAN: [-3, 36.2],
  BALEW: [0.9, 38.4], MEDW: [5, 38.5], SARD: [9, 38], TYRR: [12, 39.5], SICILY: [12, 37], MEDC: [17, 35.5], OTRANTO: [18.9, 40.2],
  ADRI: [16.2, 42.3], ADRIN: [13.3, 44.6], KYTH: [23.2, 35.95], AEGS: [24.5, 36.8], AEGN: [25, 39.3], DARD: [26.3, 40.05],
  MARM: [28, 40.75], BOSP: [29.07, 41.15], BLACK: [31.5, 43], CRETE: [24, 34.3], MEDE: [28, 33.8], LEVANT: [34, 33.2],
  PSAID: [32.3, 31.5], SUEZ: [32.55, 29.9], REDN: [33.8, 27.8], REDC: [38.5, 20], BAB: [43.4, 12.6], ADEN: [48, 12.5],
  GUARD: [53, 12.5], SOMAL: [51, 4], EAFR: [42, -5], MOZ: [41, -18], DURB: [33, -30], ELON: [29, -34], AGUL: [21, -36.5],
  CAPE: [17.5, -34.5], NAMIB: [12, -22], ANGOLA: [10, -10], GUINEA: [3, 1.5], LIBERIA: [-12, 4.5], DAKAR: [-19, 14.7],
  CANARY: [-16.5, 27.5], MOROC: [-10, 34], ARAB: [62, 15], OMANE: [60.5, 22], GOMAN: [58, 24.8], HORMUZ: [56.6, 26.55],
  GULF: [53, 26.8], INDW: [71, 17], CEYW: [76, 7], CEYS: [80.5, 5.3], BENGAL: [88, 15], MALN: [97.5, 6], MALM: [100.5, 3.2],
  MALS: [103.8, 1.2], SCSS: [107, 6], SCSN: [114, 15], HKOFF: [114.5, 21.8], TAIW: [119.5, 24.2], ECHINA: [123.5, 30],
  YELLOW: [123.5, 35.5], BOHAI: [120.5, 38.5], KOREA: [129, 34.2], KYUSHU: [130, 30.5], JAPS: [135, 33], JAPE: [141, 34],
  JAPSEA: [134, 40], LUZON: [121, 20.8], GTHAI: [101, 10], SUNDA: [105.2, -6.5], JAVA: [108, -5.2], AUSW: [113, -31],
  LEEUW: [114.5, -35.8], SAUS: [132, -36.5], BASS: [146.5, -39.4], GABO: [150.5, -37.8], SYDOFF: [152, -34], AUSE: [155, -27],
  TASMAN: [165, -40], COOK: [174.2, -41.4], NZN: [176, -36], PACN: [180, 44], HAWAII: [-158, 21.5], JUAN: [-125, 48.45],
  MENDO: [-125, 40.5], SFOFF: [-123, 37.6], CONCEP: [-121.3, 34.3], LAOFF: [-118.6, 33.5], BAJAW: [-116, 27], BAJA: [-110, 22.5],
  MEXW: [-106, 18.5], CAMW: [-90, 12], PANS: [-79.5, 8.5], PANN: [-79.9, 9.6], GUAYA: [-81.5, -2.5], PERUN: [-82.2, -5.5],
  CALLAO: [-78, -12.3], VALPO: [-72.5, -33], CARIB: [-76, 15], WINDW: [-74.2, 20], BAHAMA: [-73.5, 23.5], FLSTR: [-79.75, 25.5],
  KEYS: [-81.5, 24.2], GMEX: [-89, 26], GTEX: [-94.5, 28.8], MISS: [-89.3, 28.8], GMEXS: [-95, 21], YUCA: [-86, 21.8],
  SEUS: [-78.5, 31.5], CHES: [-75.5, 36.8], NYAPP: [-72, 40], MAINE: [-68, 42.5], NSCOT: [-63, 43], NFLD: [-52, 46],
  CABOT: [-59.9, 47.3], STLAW: [-66, 49.5], MIDATL: [-40, 45], NATAL: [-34.5, -6], SALV: [-37.5, -13.2], RIOFF: [-41.8, -23.4],
  SANTOS: [-46, -24.6], RSOFF: [-48.5, -30.5], PLATA: [-55.5, -35.6], AMAZ: [-47, 1.5], GUYANA: [-55, 8.5], ANTIL: [-61.5, 14.2],
};
const LANES = (
  'WAPP-CHANNEL WAPP-IRISH WAPP-FINIS WAPP-MIDATL CHANNEL-NSEA NSEA-SKAG SKAG-BALTW BALTW-BALT BALT-GFIN FINIS-BISCAY ' +
  'FINIS-PORT PORT-GIB PORT-MOROC PORT-CANARY MOROC-CANARY CANARY-DAKAR GIB-ALBORAN ALBORAN-BALEW BALEW-MEDW MEDW-SARD SARD-TYRR ' +
  'SARD-SICILY SICILY-TYRR SICILY-MEDC MEDC-OTRANTO OTRANTO-ADRI ADRI-ADRIN MEDC-KYTH KYTH-AEGS KYTH-CRETE AEGS-AEGN AEGN-DARD ' +
  'DARD-MARM MARM-BOSP BOSP-BLACK CRETE-MEDE MEDE-PSAID MEDE-LEVANT LEVANT-PSAID PSAID-SUEZ SUEZ-REDN REDN-REDC REDC-BAB BAB-ADEN ' +
  'ADEN-GUARD GUARD-SOMAL SOMAL-EAFR EAFR-MOZ MOZ-DURB DURB-ELON ELON-AGUL AGUL-CAPE CAPE-NAMIB NAMIB-ANGOLA ANGOLA-GUINEA ' +
  'GUINEA-LIBERIA LIBERIA-DAKAR DAKAR-NATAL GUARD-ARAB ARAB-OMANE OMANE-GOMAN GOMAN-HORMUZ HORMUZ-GULF ARAB-INDW INDW-CEYW ' +
  'CEYW-CEYS CEYS-BENGAL CEYS-MALN MALN-MALM MALM-MALS MALS-SCSS CEYS-SUNDA SUNDA-JAVA JAVA-MALS SCSS-GTHAI SCSS-SCSN SCSN-HKOFF ' +
  'SCSN-LUZON HKOFF-TAIW TAIW-ECHINA ECHINA-YELLOW YELLOW-BOHAI ECHINA-KOREA ECHINA-KYUSHU KYUSHU-JAPS KOREA-KYUSHU KOREA-JAPSEA ' +
  'JAPS-JAPE LUZON-JAPE SUNDA-AUSW AUSW-LEEUW LEEUW-SAUS SAUS-BASS BASS-GABO GABO-SYDOFF SYDOFF-AUSE GABO-TASMAN TASMAN-COOK ' +
  'AUSE-NZN AUSE-HAWAII JAPE-PACN JAPE-HAWAII PACN-JUAN PACN-SFOFF HAWAII-SFOFF HAWAII-LAOFF JUAN-MENDO MENDO-SFOFF SFOFF-CONCEP ' +
  'CONCEP-LAOFF LAOFF-BAJAW BAJAW-BAJA BAJA-MEXW MEXW-CAMW CAMW-PANS PANS-PANN PANS-GUAYA GUAYA-PERUN PERUN-CALLAO CALLAO-VALPO ' +
  'PANN-CARIB CARIB-WINDW WINDW-BAHAMA BAHAMA-SEUS BAHAMA-CHES FLSTR-SEUS FLSTR-KEYS KEYS-GMEX GMEX-GTEX GMEX-MISS GMEX-GMEXS ' +
  'GMEX-YUCA YUCA-CARIB SEUS-CHES CHES-NYAPP NYAPP-MAINE MAINE-NSCOT NSCOT-NFLD NFLD-CABOT CABOT-STLAW NFLD-MIDATL MIDATL-NYAPP ' +
  'NATAL-SALV SALV-RIOFF RIOFF-SANTOS SANTOS-RSOFF RSOFF-PLATA CAPE-RIOFF NATAL-AMAZ AMAZ-GUYANA GUYANA-ANTIL ANTIL-CARIB ' +
  'ANTIL-MIDATL CANARY-MIDATL'
).split(' ').map((x) => x.split('-'));

/** Major ports: name, position, the lane point ships leave by. */
export const PORTS: [string, number, number, string][] = [
  ['Rotterdam', 4.05, 51.95, 'NSEA'], ['Antwerp', 4.4, 51.25, 'NSEA'], ['Hamburg', 9.95, 53.55, 'NSEA'], ['London', 0.5, 51.5, 'NSEA'],
  ['Southampton', -1.4, 50.9, 'CHANNEL'], ['Le Havre', 0.1, 49.48, 'CHANNEL'], ['Liverpool', -3, 53.45, 'IRISH'], ['Dublin', -6.2, 53.35, 'IRISH'],
  ['Gothenburg', 11.85, 57.7, 'SKAG'], ['Oslo', 10.7, 59.9, 'SKAG'], ['Copenhagen', 12.6, 55.7, 'BALTW'], ['Stockholm', 18.1, 59.3, 'BALT'],
  ['Gdańsk', 18.65, 54.4, 'BALT'], ['Helsinki', 24.95, 60.15, 'GFIN'], ['Saint Petersburg', 30.2, 59.9, 'GFIN'], ['Bilbao', -3, 43.3, 'BISCAY'],
  ['Lisbon', -9.15, 38.7, 'PORT'], ['Algeciras', -5.45, 36.13, 'GIB'], ['Barcelona', 2.17, 41.37, 'MEDW'], ['Valencia', -0.3, 39.45, 'BALEW'],
  ['Marseille', 5.35, 43.3, 'MEDW'], ['Genoa', 8.92, 44.4, 'MEDW'], ['Naples', 14.25, 40.83, 'TYRR'], ['Venice', 12.35, 45.43, 'ADRIN'],
  ['Trieste', 13.75, 45.65, 'ADRIN'], ['Piraeus', 23.6, 37.93, 'AEGS'], ['Istanbul', 28.98, 41, 'MARM'], ['Odesa', 30.75, 46.5, 'BLACK'],
  ['Constanța', 28.65, 44.17, 'BLACK'], ['Alexandria', 29.9, 31.2, 'MEDE'], ['Haifa', 35, 32.82, 'LEVANT'], ['Beirut', 35.5, 33.9, 'LEVANT'],
  ['Port Said', 32.3, 31.26, 'PSAID'], ['Jeddah', 39.15, 21.5, 'REDC'], ['Jebel Ali', 55.05, 25, 'GULF'], ['Dammam', 50.2, 26.5, 'GULF'],
  ['Karachi', 66.98, 24.8, 'ARAB'], ['Mumbai', 72.85, 18.95, 'INDW'], ['Colombo', 79.85, 6.95, 'CEYS'], ['Chennai', 80.3, 13.1, 'BENGAL'],
  ['Kolkata', 88.1, 22, 'BENGAL'], ['Chittagong', 91.8, 22.3, 'BENGAL'], ['Yangon', 96.2, 16.8, 'MALN'], ['Port Klang', 101.4, 3, 'MALM'],
  ['Singapore', 103.85, 1.27, 'MALS'], ['Jakarta', 106.88, -6.1, 'JAVA'], ['Bangkok', 100.6, 13.5, 'GTHAI'], ['Ho Chi Minh City', 106.75, 10.6, 'SCSS'],
  ['Manila', 120.95, 14.55, 'SCSN'], ['Hong Kong', 114.17, 22.3, 'HKOFF'], ['Kaohsiung', 120.28, 22.6, 'TAIW'], ['Shanghai', 121.8, 31, 'ECHINA'],
  ['Ningbo', 121.9, 29.9, 'ECHINA'], ['Qingdao', 120.35, 36.05, 'YELLOW'], ['Tianjin', 117.8, 38.98, 'BOHAI'], ['Incheon', 126.6, 37.45, 'YELLOW'],
  ['Busan', 129.05, 35.1, 'KOREA'], ['Yokohama', 139.65, 35.45, 'JAPE'], ['Kobe', 135.2, 34.65, 'JAPS'], ['Vladivostok', 131.9, 43.1, 'JAPSEA'],
  ['Sydney', 151.25, -33.85, 'SYDOFF'], ['Melbourne', 144.9, -37.85, 'BASS'], ['Brisbane', 153.15, -27.35, 'AUSE'], ['Fremantle', 115.74, -32.05, 'AUSW'],
  ['Adelaide', 138.5, -34.8, 'SAUS'], ['Auckland', 174.8, -36.85, 'NZN'], ['Wellington', 174.8, -41.3, 'COOK'], ['Durban', 31.05, -29.87, 'DURB'],
  ['Cape Town', 18.42, -33.9, 'CAPE'], ['Lagos', 3.4, 6.42, 'GUINEA'], ['Abidjan', -4, 5.25, 'GUINEA'], ['Dakar', -17.43, 14.68, 'DAKAR'],
  ['Casablanca', -7.6, 33.6, 'MOROC'], ['Mombasa', 39.67, -4.05, 'EAFR'], ['Dar es Salaam', 39.3, -6.8, 'EAFR'], ['New York', -74, 40.65, 'NYAPP'],
  ['Boston', -71, 42.35, 'MAINE'], ['Halifax', -63.55, 44.6, 'NSCOT'], ['Montreal', -73.55, 45.5, 'STLAW'], ['Baltimore', -76.5, 39.25, 'CHES'],
  ['Norfolk', -76.3, 36.95, 'CHES'], ['Charleston', -79.9, 32.75, 'SEUS'], ['Savannah', -81.1, 32.08, 'SEUS'], ['Miami', -80.15, 25.77, 'FLSTR'],
  ['Houston', -95, 29.6, 'GTEX'], ['New Orleans', -90.05, 29.95, 'MISS'], ['Veracruz', -96.13, 19.2, 'GMEXS'], ['Havana', -82.35, 23.15, 'KEYS'],
  ['Kingston', -76.8, 17.95, 'CARIB'], ['Colón', -79.9, 9.36, 'PANN'], ['Balboa', -79.57, 8.95, 'PANS'], ['Cartagena', -75.55, 10.4, 'CARIB'],
  ['Callao', -77.15, -12.05, 'CALLAO'], ['Valparaíso', -71.63, -33.03, 'VALPO'], ['Guayaquil', -79.9, -2.2, 'GUAYA'], ['Santos', -46.3, -23.97, 'SANTOS'],
  ['Rio de Janeiro', -43.17, -22.9, 'RIOFF'], ['Buenos Aires', -58.37, -34.6, 'PLATA'], ['Montevideo', -56.2, -34.9, 'PLATA'], ['Salvador', -38.5, -12.97, 'SALV'],
  ['Los Angeles', -118.25, 33.75, 'LAOFF'], ['San Francisco', -122.3, 37.8, 'SFOFF'], ['Seattle', -122.35, 47.6, 'JUAN'], ['Vancouver', -123.1, 49.3, 'JUAN'],
  ['Honolulu', -157.9, 21.3, 'HAWAII'], ['Manzanillo', -104.3, 19.05, 'MEXW'],
];

const NODE_IDS = Object.keys(SEA);
const NODE_IX = new Map(NODE_IDS.map((k, i) => [k, i]));
const ADJ: { to: number; km: number }[][] = NODE_IDS.map(() => []);
for (const [a, b] of LANES) {
  const i = NODE_IX.get(a)!, j = NODE_IX.get(b)!;
  const km = haversine(SEA[a][0], SEA[a][1], SEA[b][0], SEA[b][1]) / 1000;
  ADJ[i].push({ to: j, km });
  ADJ[j].push({ to: i, km });
}

/** Shortest route between two lane points (Dijkstra on a small graph). */
function seaRoute(from: number, to: number): { pts: LL[]; km: number } | null {
  const n = NODE_IDS.length;
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  dist[from] = 0;
  for (;;) {
    let u = -1, best = Infinity;
    for (let i = 0; i < n; i++) if (!done[i] && dist[i] < best) (best = dist[i]), (u = i);
    if (u < 0) return null;
    if (u === to) break;
    done[u] = 1;
    for (const e of ADJ[u]) if (dist[u] + e.km < dist[e.to]) (dist[e.to] = dist[u] + e.km), (prev[e.to] = u);
  }
  const pts: LL[] = [];
  for (let u = to; u >= 0; u = prev[u]) pts.unshift(SEA[NODE_IDS[u]]);
  return { pts, km: dist[to] };
}

function portNear(lng: number, lat: number): { p: (typeof PORTS)[number]; km: number } {
  let best = PORTS[0], bd = Infinity;
  for (const p of PORTS) {
    const d = fastDist(lng, lat, p[1], p[2]);
    if (d < bd) (bd = d), (best = p);
  }
  return { p: best, km: bd / 1000 };
}

// ---- railways -------------------------------------------------------------------

const RAIL = new Set(
  'GB IE FR DE NL BE LU CH AT IT ES PT DK NO SE FI PL CZ SK HU SI HR RO BG RS GR RU UA BY LT LV EE TR CN JP KR TW IN MA EG UZ KZ BA ME MK AL MD'.split(' '),
);
const EUROPE = new Set('GB FR DE NL BE LU CH AT IT ES PT DK NO SE FI PL CZ SK HU SI HR RO BG RS GR LT LV EE BA ME MK AL MD'.split(' '));
/** Train between two countries: within one, or across the European network. */
export const railBetween = (a: string, b: string) => RAIL.has(a) && RAIL.has(b) && (a === b || (EUROPE.has(a) && EUROPE.has(b)));

// ---- plans ------------------------------------------------------------------------

const H = 3600;
const drive = (a: LL, b: LL): Leg => {
  const km = haversine(a[0], a[1], b[0], b[1]) / 1000;
  return { how: HOW.ROAD, pts: [a, b], t: (0.3 + (km * 1.25) / 70) * H };
};

/** A stable number from a household id (the same trip is always made the same way). */
const hash = (id: number) => ((id * 2654435761) >>> 0) % 1000;

/**
 * How a household travels from one place to another: decided once from the distance, the
 * railways, the ports and (for the cheapest way to cross an ocean) the household.
 */
export function chooseMode(id: number, km: number, codeA: string, codeB: string, a: LL, b: LL, broke: boolean): number {
  if (km <= 150) return MODE.CAR;
  if (km <= 1000 && railBetween(codeA, codeB) && hash(id) < 550) return MODE.TRAIN;
  if (km <= 900) return MODE.CAR;
  // Overseas: a few go by sea (those short of money for flights, and a share of the rest).
  if (km > 1500 && (broke || hash(id) % 100 < 7)) {
    const pa = portNear(a[0], a[1]), pb = portNear(b[0], b[1]);
    if (pa.p !== pb.p && pa.km < 300 && pb.km < 300) return MODE.SHIP;
  }
  return MODE.PLANE;
}

export function makePlan(mode: number, a: LL, b: LL): Plan {
  const km = haversine(a[0], a[1], b[0], b[1]) / 1000;
  const legs: Leg[] = [];
  let text = '';
  if (mode === MODE.TRAIN) {
    legs.push({ how: HOW.ROAD, pts: [a, a], t: 0.4 * H });
    legs.push({ how: HOW.WAIT, pts: [a, a], t: 0.4 * H, at: 'the station' });
    legs.push({ how: HOW.RAIL, pts: [a, b], t: ((km * 1.15) / 130 + 0.3) * H });
    legs.push({ how: HOW.ROAD, pts: [b, b], t: 0.4 * H });
    text = 'By train';
  } else if (mode === MODE.PLANE) {
    const long = km > 2500;
    const A = airportNear(a[0], a[1], long), B = airportNear(b[0], b[1], long);
    if (A === B) return makePlan(MODE.CAR, a, b);
    const pa: LL = [A[2], A[3]], pb: LL = [B[2], B[3]];
    const air = haversine(pa[0], pa[1], pb[0], pb[1]) / 1000;
    legs.push(drive(a, pa));
    legs.push({ how: HOW.WAIT, pts: [pa, pa], t: 2.5 * H, at: `${A[1]} (${A[0]})` });
    legs.push({ how: HOW.AIR, pts: [pa, pb], t: (air / 820 + 0.5) * H });
    legs.push({ how: HOW.WAIT, pts: [pb, pb], t: 1.5 * H, at: `${B[1]} (${B[0]})` });
    legs.push(drive(pb, b));
    text = `Flying from ${A[1]} (${A[0]}) to ${B[1]} (${B[0]})`;
  } else if (mode === MODE.SHIP) {
    const A = portNear(a[0], a[1]).p, B = portNear(b[0], b[1]).p;
    const route = seaRoute(NODE_IX.get(A[3])!, NODE_IX.get(B[3])!);
    if (!route) return makePlan(MODE.PLANE, a, b);
    const pa: LL = [A[1], A[2]], pb: LL = [B[1], B[2]];
    const pts: LL[] = [pa, ...route.pts, pb];
    let sea = 0;
    for (let i = 1; i < pts.length; i++) sea += haversine(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) / 1000;
    legs.push(drive(a, pa));
    legs.push({ how: HOW.WAIT, pts: [pa, pa], t: 6 * H, at: `the port of ${A[0]}` });
    legs.push({ how: HOW.SEA, pts, t: (sea / 33) * H });
    legs.push({ how: HOW.WAIT, pts: [pb, pb], t: 4 * H, at: `the port of ${B[0]}` });
    legs.push(drive(pb, b));
    text = `Sailing from ${A[0]} to ${B[0]}`;
  } else {
    // The road: with a night's rest on long drives.
    legs.push({ how: HOW.ROAD, pts: [a, b], t: (0.5 + km / 75 + (km > 600 ? 9 : 0)) * H });
    text = 'Driving';
  }
  let total = 0;
  for (const l of legs) total += l.t;
  return { mode, legs, total, text };
}

/** Length of a multi-point leg's parts (km), cached on the leg. */
function partsKm(l: Leg & { km?: number[] }): number[] {
  if (l.km) return l.km;
  const km: number[] = [];
  for (let i = 1; i < l.pts.length; i++) km.push(haversine(l.pts[i - 1][0], l.pts[i - 1][1], l.pts[i][0], l.pts[i][1]) / 1000);
  return (l.km = km);
}

/** Where a trip is `f` (0-1) of the way through its time: position, heading, how, and where they wait. */
export function planPos(plan: Plan, f: number): { pos: LL; heading: number; how: number; at?: string; hidden?: boolean } {
  let t = Math.max(0, Math.min(1, f)) * plan.total;
  for (const l of plan.legs) {
    if (t > l.t && l !== plan.legs[plan.legs.length - 1]) {
      t -= l.t;
      continue;
    }
    const g = l.t > 0 ? Math.min(1, t / l.t) : 1;
    if (l.how === HOW.WAIT) return { pos: l.pts[0], heading: 0, how: HOW.WAIT, at: l.at };
    // Along the leg's parts, by distance.
    const km = partsKm(l);
    let total = 0;
    for (const k of km) total += k;
    let d = g * total, i = 0;
    while (i < km.length - 1 && d > km[i]) d -= km[i++];
    const a = l.pts[i], b = l.pts[i + 1] ?? a;
    const h = km[i] > 0 ? d / km[i] : 0;
    const pos = l.how === HOW.ROAD ? ([a[0] + (b[0] - a[0]) * h, a[1] + (b[1] - a[1]) * h] as LL) : alongGreatCircle(a[0], a[1], b[0], b[1], h);
    return { pos, heading: bearing(pos[0], pos[1], b[0], b[1]), how: l.how, hidden: l.hidden };
  }
  const last = plan.legs[plan.legs.length - 1];
  return { pos: last.pts[last.pts.length - 1], heading: 0, how: HOW.ROAD };
}
