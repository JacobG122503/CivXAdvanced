# World Sim

An agent-based life simulation on the real Earth. A satellite map loads the real buildings and
streets of a town from OpenStreetMap, labelled home / workplace / school / leisure. The world starts
empty: you spawn people, and they live on the real street network. They commute along routes found
by A\*, grow up, pair off, have children, age and die. When homes and jobs run short they
migrate along the real inter-city roads to other towns, and the world loads more map as they spread.

## Run

World Sim runs in its own window (Electron), like FlightX.

```sh
npm install
npm run dev          # opens the World Sim window with live reload (or ▶ in VS Code)
npm run build        # typecheck + UI build into dist/ + Electron main into dist-electron/
npm start            # run the built app without the dev server
```

If `npm install` leaves Electron without its binary (its installer needs Node ≥ 20), run
`/opt/homebrew/bin/node node_modules/electron/install.js` once.

A fresh launch shows the globe and asks for a start location (search or click the map).
**New world** clears everything and asks again.

The first time a region is viewed, its OpenStreetMap data downloads from the public Overpass API.
That takes 20–60 s for a town-sized cell and is cached in IndexedDB, so it reopens instantly
after that. If the public servers are busy, the loader backs off and rotates endpoints. The status
shows in the top bar.

## Using it

- **Spawn** tool (`S`): click a home to drop a person there, or anywhere to use the nearest free home.
  You can set age and sex, or leave them random. **Seed here** creates N people in families around the
  map centre. A region where you place people is pinned (it stays ACTIVE wherever the camera goes);
  unpin it in the region panel.
- **Inspect** tool (`I`): click a person, building or region marker. Clicking empty map shows that
  region. A person's panel shows their activity, home, job, school and a clickable family tree
  (grandparents, parents, partner, siblings, children). **Follow** locks the camera on them. A region's
  panel shows population, capacity, births and deaths, in/out migration, an age pyramid and growth.
- **Route** tool (`R`): click two points to see the fastest drive (cyan) and walk (green) on the
  real street graph.
- **Time**: space pauses, `+`/`-` (or the slider) change speed from real time to 5 years per second.
  Up to 1 h/s people physically travel the streets. Above that, life (ageing, births, deaths,
  migration) runs on day steps and people jump to wherever their routine puts them.
- **World overview** zooms out to every populated region, with migration arcs (orange = origin,
  green = destination).
- **Save** keeps the world in this browser (it also autosaves every 2 minutes). **Export file** /
  **Load file** use a plain JSON file. **Import OSM extract** loads a `.osm` (XML) or Overpass `.json`
  file and serves regions inside it from the file instead of Overpass.

Headless check (no browser):

```sh
npx tsx scripts/headless.ts region.json tile.json [years] [people]
```

`region.json` is an Overpass response for the start cell, using the query in `src/data/overpass.ts`.
`tile.json` covers the major roads and places around it. The script prints routing, a day of
commuting, decades of demographics and spread, a save/load round trip, a dehydrate/rehydrate round
trip, and one long-distance migration.

## How it works

| Piece | Where |
|---|---|
| Tunables (start place, region size, LOD caps, speeds, life and migration rates) | `src/config.ts` |
| Overpass queries, back-off, IndexedDB cache, OSM tag → role classification, parsing to typed arrays | `src/data/` |
| Loader worker: cache → extract → Overpass, one download at a time, regions before tiles | `src/data/loaderWorker.ts` |
| Street graph (CSR typed arrays, one-way aware, per-mode costs, largest component), stitched across regions by OSM way/node id | `src/world/roadGraph.ts` |
| Coarse inter-city graph (motorway/trunk/primary, compressed to junctions) | `src/world/interCity.ts` |
| Regions (UNLOADED / AGGREGATE / ACTIVE), promotion/demotion, place-based capacity estimates, migration candidates, tile frontier | `src/world/region.ts`, `src/world/regionManager.ts` |
| A\* (admissible heuristic), route queue with a per-tick budget, LRU route cache | `src/path/` |
| Sim worker: fixed 1-minute step, analytic movement along timed polylines, day steps in fast mode | `src/sim/sim.ts`, `src/sim/simWorker.ts` |
| Daily routine, life cycle, migration, aggregate cohorts + hydration/dehydration | `src/sim/schedule.ts`, `lifecycle.ts`, `migration.ts`, `aggregate.ts` |
| deck.gl layers from typed arrays, zoom LOD | `src/render/` |
| UI panels | `src/ui/` |

**Scale comes from level of detail.** At most `maxActiveRegions` (4) regions hold individual people:
the regions under a close camera, pinned regions, and the region of a followed person and their
migration destination. Every other populated region is a cohort of counts (sex × 5-year age bin)
advanced once a sim year with binomial births, deaths, ageing and migration. Each region's yearly
update falls on a different day, so the cost is spread evenly. When a region comes into focus,
its cohort is **hydrated** into families placed in real homes. When it leaves focus, its people are
**dehydrated** back to counts. Migration between aggregate regions is flows of numbers, so spread
across a continent costs almost nothing.

**Why people spread.** Nothing scripts growth. Adults who are homeless, unemployed for 6+ months,
or still living with their parents past their mid-20s are pushed out. A few young adults also move
for no reason. Destinations pull by free homes, decaying with distance, and pull harder if the
inter-city network reaches them. A town fills, then overflows into its neighbours, and those
overflow in turn. Capacity of regions nobody has loaded yet is estimated from OSM place nodes
(city/town/village population). A region's real building counts replace the estimate once it is
loaded.

**Determinism.** Every random choice goes through a seeded, serializable PRNG (or one derived from
the seed + person + day). The same seed and actions give the same world, however time is chunked.

## Known limits

- Multipolygon (relation) buildings are skipped; ordinary building ways are used.
- `.pbf` extracts aren't supported (use `.osm` XML or Overpass JSON).
- Infants stay home. The inter-city network ignores one-way tags.
- Agents are dots, not icons.
- Positions travel to the renderer as transferred typed arrays, not a `SharedArrayBuffer`. SAB needs
  cross-origin isolation headers, which would block the Esri tiles.
- Pathfinding runs as a budgeted module inside the sim worker rather than its own worker, so the
  graph is never copied.
- Starting from a few hundred people, filling a whole town takes a few sim centuries (minutes at
  1–5 years/s). Seed more people to see migration sooner.

## Attribution

Map data © OpenStreetMap contributors (ODbL). Imagery © Esri, Maxar, Earthstar Geographics, and the
GIS User Community. Both are shown in the map's attribution bar.
