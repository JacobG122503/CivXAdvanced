/**
 * Packs the world's cities (GeoNames via the all-the-cities package: every place of 1,000+ people)
 * into src/data/cities.bin, the gazetteer migrants choose destinations from.
 *
 * Layout, little-endian:
 *   u32 magic 'CITY', u32 count, u32 countries, u32 name bytes
 *   countries × 2 ASCII bytes (ISO 3166-1 alpha-2), padded to 4
 *   f32 lng[count], f32 lat[count], u32 pop[count], u16 country[count] (padded to 4)
 *   names: UTF-8, '\n'-separated, in the same order (biggest city first), padded to 4
 *   u16 state[count] (index into the state names, 0xffff = none), padded to 4
 *   u32 state name bytes, then the state (first-level division) names, UTF-8, '\n'-separated
 *
 * State names come from GeoNames' admin1CodesASCII.txt (scripts/admin1.tsv: "US.WI\tWisconsin").
 *
 * Run: node scripts/build-cities.mjs
 */
import { createRequire } from 'module';
import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const all = require('all-the-cities');

const cities = all
  .filter((c) => c.population > 0 && c.loc?.coordinates?.length === 2 && c.country)
  .sort((a, b) => b.population - a.population);

const codes = [...new Set(cities.map((c) => c.country))].sort();
const codeIdx = new Map(codes.map((c, i) => [c, i]));
const n = cities.length;
const names = Buffer.from(cities.map((c) => c.name.replace(/\n/g, ' ')).join('\n'), 'utf8');

const admin1 = new Map(
  readFileSync(new URL('./admin1.tsv', import.meta.url), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t')),
);
const stateNames = [];
const stateIdx = new Map();
const stateOf = cities.map((c) => {
  const name = admin1.get(`${c.country}.${c.adminCode}`);
  if (!name) return 0xffff;
  let k = stateIdx.get(name);
  if (k === undefined) stateIdx.set(name, (k = stateNames.push(name) - 1));
  return k;
});
const states = Buffer.from(stateNames.join('\n'), 'utf8');

const pad4 = (x) => (x + 3) & ~3;
const head = 16;
const cBytes = pad4(codes.length * 2);
const size = head + cBytes + n * 4 * 3 + pad4(n * 2) + pad4(names.length) + pad4(n * 2) + 4 + states.length;
const buf = Buffer.alloc(size);
let o = 0;
buf.write('CITY', 0, 'ascii');
buf.writeUInt32LE(n, 4);
buf.writeUInt32LE(codes.length, 8);
buf.writeUInt32LE(names.length, 12);
o = head;
codes.forEach((c, i) => buf.write(c.padEnd(2, ' ').slice(0, 2), o + i * 2, 'ascii'));
o += cBytes;
for (let i = 0; i < n; i++) buf.writeFloatLE(cities[i].loc.coordinates[0], o + i * 4);
o += n * 4;
for (let i = 0; i < n; i++) buf.writeFloatLE(cities[i].loc.coordinates[1], o + i * 4);
o += n * 4;
for (let i = 0; i < n; i++) buf.writeUInt32LE(Math.min(0xffffffff, cities[i].population), o + i * 4);
o += n * 4;
for (let i = 0; i < n; i++) buf.writeUInt16LE(codeIdx.get(cities[i].country), o + i * 2);
o += pad4(n * 2);
names.copy(buf, o);
o += pad4(names.length);
for (let i = 0; i < n; i++) buf.writeUInt16LE(stateOf[i], o + i * 2);
o += pad4(n * 2);
buf.writeUInt32LE(states.length, o);
states.copy(buf, o + 4);

const out = fileURLToPath(new URL('../src/data/cities.bin', import.meta.url));
writeFileSync(out, buf);
console.log(`${n} cities in ${codes.length} countries, ${stateNames.length} states (${stateOf.filter((s) => s === 0xffff).length} cities without) -> ${out} (${(size / 1e6).toFixed(1)} MB)`);
