/**
 * Names for towns founded in a world built from scratch, in the language of the people founding
 * them: after the founding family (Jansdorp, Müllerhausen, Smithfield), after the land (Eikenhorst,
 * Oakdale, Fontaine-la-Claire), or after the town they came from (Nieuw Jansdorp, New Oakdale).
 */
import type { Rng } from './rng';

interface Lang {
  /** Endings for a founder's name or a nature word. */
  suf: string[];
  /** Nature words (trees, water, hills, colours). */
  nat: string[];
  /** "New X". */
  neu: (x: string) => string;
  /** Join a stem and an ending (some languages hyphenate or space). */
  join?: (a: string, b: string) => string;
  /** Whole-name patterns using a person's name: "San Juan", "Saint-Pierre". */
  saint?: (first: string) => string;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const glue = (a: string, b: string) => (b.startsWith(' ') || b.startsWith('-') ? a + b : a + b.toLowerCase());

const EN: Lang = {
  suf: ['ton', 'ville', 'field', 'ford', 'wood', 'dale', 'stead', 'haven', 'bridge', 'brook', 'ham', 'bury', 'well', 'mont', ' Springs', ' Creek', ' Falls', ' Hill', ' Landing', ' Crossing', ' Grove', ' Valley'],
  nat: ['Oak', 'Elm', 'Ash', 'Willow', 'Pine', 'Maple', 'Cedar', 'Birch', 'Stone', 'Clear', 'Red', 'Green', 'Silver', 'Fair', 'Bright', 'Wolf', 'Bear', 'Eagle', 'Deer', 'Fox', 'Spring', 'Mill', 'Rock', 'Sand', 'High', 'Long', 'Glen', 'Brook', 'Meadow', 'Cold', 'Black', 'White'],
  neu: (x) => `New ${x}`,
};
const NL: Lang = {
  suf: ['dorp', 'dam', 'dijk', 'veen', 'hoven', 'wijk', 'horst', 'broek', 'loo', 'rade', 'kerk', 'berg', 'beek', 'meer', 'zand', 'woude', 'burg'],
  nat: ['Eiken', 'Linden', 'Wilgen', 'Berken', 'Elzen', 'Hoog', 'Laag', 'Zand', 'Groen', 'Wit', 'Zwart', 'Rood', 'Vos', 'Beer', 'Hert', 'Molen', 'Water', 'Heide', 'Klaver', 'Riet'],
  neu: (x) => `Nieuw-${x}`,
};
const DE: Lang = {
  suf: ['dorf', 'hausen', 'heim', 'berg', 'feld', 'bach', 'au', 'stadt', 'burg', 'hofen', 'brunn', 'wald', 'tal', 'see', 'rode', 'ingen'],
  nat: ['Eichen', 'Linden', 'Birken', 'Tannen', 'Buchen', 'Weiden', 'Stein', 'Grün', 'Rot', 'Weiß', 'Schwarz', 'Wolf', 'Bären', 'Hirsch', 'Fuchs', 'Mühl', 'Quell', 'Sonnen', 'Hoch', 'Rosen'],
  neu: (x) => `Neu-${x}`,
};
const FR: Lang = {
  suf: ['ville', 'court', 'mont', 'val', '-sur-Mer', '-les-Bois', '-la-Fontaine', '-le-Clair', 'bourg', 'fort', 'champ'],
  nat: ['Chêne', 'Bois', 'Clair', 'Beau', 'Belle', 'Roche', 'Mont', 'Val', 'Fontaine', 'Pré', 'Blanc', 'Rouge', 'Vert', 'Loup', 'Cerf', 'Moulin', 'Saule', 'Pin'],
  neu: (x) => `Nouveau-${x}`,
  join: (a, b) => (b.startsWith('-') ? a + b : a + b),
  saint: (f) => `Saint-${f}`,
};
const ES: Lang = {
  suf: [' del Río', ' del Monte', ' de la Vega', ' del Valle', ' de las Flores', 'illa', 'ejo', 'al', ' Nueva', ' Alta'],
  nat: ['Encina', 'Roble', 'Olivar', 'Pinar', 'Sauce', 'Piedra', 'Fuente', 'Río', 'Monte', 'Valle', 'Vega', 'Sierra', 'Lobo', 'Ciervo', 'Molino', 'Blanca', 'Colorado', 'Verde'],
  neu: (x) => `Nueva ${x}`,
  saint: (f) => `San ${f}`,
};
const PT: Lang = {
  suf: [' do Rio', ' do Monte', ' da Serra', ' do Vale', ' das Flores', 'inha', 'al', ' Nova', ' Alta'],
  nat: ['Carvalho', 'Pinheiro', 'Oliveira', 'Salgueiro', 'Pedra', 'Fonte', 'Rio', 'Monte', 'Vale', 'Serra', 'Lobo', 'Moinho', 'Branca', 'Verde', 'Areia', 'Palmeira'],
  neu: (x) => `Nova ${x}`,
  saint: (f) => `São ${f}`,
};
const IT: Lang = {
  suf: [' sul Lago', ' al Monte', ' di Sopra', ' di Sotto', 'ano', 'ello', 'ina', ' Nuova', ' Alta'],
  nat: ['Quercia', 'Olmo', 'Pino', 'Salice', 'Pietra', 'Fonte', 'Monte', 'Valle', 'Lupo', 'Cervo', 'Mulino', 'Bianco', 'Rosso', 'Verde', 'Castagno'],
  neu: (x) => `Nuova ${x}`,
  saint: (f) => `San ${f}`,
};
const NORD: Lang = {
  suf: ['by', 'sund', 'vik', 'dal', 'berg', 'holm', 'ås', 'stad', 'fjord', 'lund', 'hamn', 'torp', 'rud', 'vang'],
  nat: ['Ek', 'Björk', 'Gran', 'Tall', 'Sten', 'Sjö', 'Lind', 'Asp', 'Hav', 'Ulv', 'Björn', 'Hjort', 'Räv', 'Kvarn', 'Vit', 'Röd', 'Grön', 'Ny'],
  neu: (x) => `Ny ${x}`,
};
const SLAV: Lang = {
  suf: ['ovo', 'ice', 'ów', 'sk', 'ino', 'ovka', 'any', 'grad', 'pole', 'gora', 'lesie', 'brod'],
  nat: ['Dub', 'Brzez', 'Lip', 'Bor', 'Sosn', 'Kamien', 'Biel', 'Czerw', 'Zielon', 'Wilk', 'Niedźwiedź', 'Jelen', 'Młyn', 'Krasn', 'Wod'],
  neu: (x) => `Nowy ${x}`,
};
const TR: Lang = {
  suf: ['köy', 'kent', 'pınar', 'dere', 'tepe', 'ova', 'yurt', 'ören', 'bağ', 'çay'],
  nat: ['Meşe', 'Çam', 'Söğüt', 'Kaya', 'Su', 'Ak', 'Kara', 'Kızıl', 'Yeşil', 'Kurt', 'Ayı', 'Geyik', 'Değirmen', 'Gül', 'Yıldız'],
  neu: (x) => `Yeni ${x}`,
};
const IN: Lang = {
  suf: ['pur', 'abad', 'nagar', 'garh', 'gaon', 'ganj', 'pura', 'kot', 'wadi', 'palli'],
  nat: ['Ram', 'Shiv', 'Ganga', 'Chandra', 'Surya', 'Kamal', 'Neel', 'Hari', 'Lakshmi', 'Bargad', 'Pipal', 'Sona', 'Moti', 'Gulab'],
  neu: (x) => `Nava ${x}`,
};
const AR: Lang = {
  suf: [' al-Jadida', ' al-Ain', ' al-Wadi', ' al-Nahr', ' al-Jabal', 'iyya', 'abad'],
  nat: ['Ain', 'Wadi', 'Tell', 'Bir', 'Ras', 'Jabal', 'Nahr', 'Zeitoun', 'Nakhla', 'Rumman', 'Qamar', 'Shams'],
  neu: (x) => `${x} al-Jadida`,
};
const JP: Lang = {
  suf: ['mura', 'machi', 'kawa', 'yama', 'shima', 'hara', 'saki', 'ta', 'oka', 'zawa', 'mori', 'no'],
  nat: ['Matsu', 'Sakura', 'Take', 'Ishi', 'Kawa', 'Yama', 'Mizu', 'Taka', 'Naga', 'Shira', 'Kuro', 'Aka', 'Ao', 'Hana', 'Tsuru', 'Kita', 'Minami'],
  neu: (x) => `Shin-${x}`,
};
const CN: Lang = {
  suf: ['zhuang', 'cun', 'zhen', 'he', 'shan', 'qiao', 'ling', 'gou', 'tun', 'wan'],
  nat: ['Song', 'Liu', 'Shi', 'Qing', 'Bai', 'Hong', 'Huang', 'Jin', 'Long', 'Feng', 'Yun', 'Shui', 'Tao', 'Mei', 'Lian'],
  neu: (x) => `Xin ${x}`,
};
const AF: Lang = {
  suf: ['ville', ' Town', 'burg', 'dorp', 'kro', 'ni', 'pur'],
  nat: ['Baobab', 'Mango', 'Acacia', 'Palm', 'Simba', 'Tembo', 'Nyota', 'Mto', 'Mlima', 'Jua', 'Rift', 'Savanna'],
  neu: (x) => `New ${x}`,
};
const SEA: Lang = {
  suf: [' Baru', ' Indah', ' Jaya', ' Raya', 'pura', ' Utara', ' Selatan'],
  nat: ['Sungai', 'Bukit', 'Batu', 'Kampung', 'Tanjung', 'Pulau', 'Padang', 'Kelapa', 'Bunga', 'Mas', 'Putih', 'Hijau', 'Mawar'],
  neu: (x) => `${x} Baru`,
};
const KO: Lang = {
  suf: ['ri', 'dong', 'chon', 'san', 'gang', 'gol', 'won', 'pyeong'],
  nat: ['Song', 'Cheong', 'Baek', 'Hwang', 'Geum', 'Dong', 'Seo', 'Nam', 'Buk', 'Han', 'Mi', 'Sin'],
  neu: (x) => `Sin${x.toLowerCase()}`,
};
const GR: Lang = {
  suf: ['polis', 'ia', 'ada', 'ochori', 'ani', 'itsa'],
  nat: ['Elia', 'Platano', 'Petra', 'Nero', 'Aspro', 'Kokkino', 'Prasino', 'Lykos', 'Elafos', 'Myli', 'Kastano', 'Ampelo'],
  neu: (x) => `Nea ${x}`,
  saint: (f) => `Agios ${f}`,
};
const HU: Lang = {
  suf: ['falva', 'háza', 'vár', 'hegy', 'patak', 'tó', 'mező', 'szeg', 'egyháza', 'telek'],
  nat: ['Tölgy', 'Nyír', 'Fenyő', 'Kő', 'Fehér', 'Fekete', 'Vörös', 'Zöld', 'Farkas', 'Szarvas', 'Malom', 'Rózsa'],
  neu: (x) => `Új${x.toLowerCase()}`,
};
const FI: Lang = {
  suf: ['la', 'lä', 'joki', 'järvi', 'mäki', 'niemi', 'koski', 'salo', 'harju', 'lahti'],
  nat: ['Tammi', 'Koivu', 'Mänty', 'Kuusi', 'Kivi', 'Valko', 'Musta', 'Puna', 'Vihreä', 'Susi', 'Karhu', 'Hirvi', 'Mylly'],
  neu: (x) => `Uusi-${x}`,
};

const BY_POOL: Record<string, Lang> = {
  us: EN, usmw: EN, usne: EN, uk: EN, ie: EN, nl: NL, de: DE, fr: FR, qc: FR, it: IT, es: ES, mx: ES, ar: ES, pt: PT, br: PT,
  se: NORD, no: NORD, dk: NORD, is: NORD, fi: FI, ee: FI, lv: SLAV, lt: SLAV, pl: SLAV, cz: SLAV, hu: HU, ro: IT, hr: SLAV, bg: SLAV,
  al: GR, gr: GR, ru: SLAV, ua: SLAV, ge: SLAV, am: SLAV, az: TR, kz: TR, tr: TR, ma: AR, fa: AR, he: AR, in: IN, pk: IN, bd: IN,
  cn: CN, jp: JP, kr: KO, vn: SEA, th: SEA, id: SEA, ph: SEA, ng: AF, gh: AF, sn: FR, cd: FR, ke: AF, et: AF, so: AR, zu: AF, af: NL,
};

/** A new town's name, in the language of the pool its founders' names come from. */
export function townName(rng: Rng, poolId: string, surname: string, first: string, parent: string | null, taken: (n: string) => boolean): string {
  const L = BY_POOL[poolId] ?? EN;
  const join = L.join ?? glue;
  const stem = surname.replace(/^(van |de |von |du |da |di |del |la |le |al-|el-|O'|Mc)/i, '').split(/[\s-]/)[0];
  for (let k = 0; k < 12; k++) {
    const u = rng.next();
    let n: string;
    if (parent && u < 0.08) n = L.neu(parent);
    else if (L.saint && u < 0.16 && first) n = L.saint(first);
    else if (u < 0.6 && stem) n = join(cap(stem), rng.pick(L.suf));
    else n = join(rng.pick(L.nat), rng.pick(L.suf));
    n = n.replace(/(.)\1\1/g, '$1$1');
    if (!taken(n)) return n;
  }
  return `${cap(stem || rng.pick(L.nat))} ${Math.floor(rng.next() * 90) + 10}`;
}
