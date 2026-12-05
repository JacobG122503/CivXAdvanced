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

A fresh launch shows the globe and asks for a start location (search or click the map). After
that the world saves itself continuously (every 15 s and on quit) and the next launch resumes it.
**New world** clears it and asks again.

The first time a region is viewed, its OpenStreetMap data downloads from the public Overpass API.
That takes 20–60 s for a town-sized cell and is cached in IndexedDB, so it reopens instantly
after that. If the public servers are busy, the loader backs off and rotates endpoints. The status
shows in the top bar.

## Using it

- **Time**: a new world starts at the real local date and time (shown in 12-hour time), and the clock
  stays still until the start region has loaded. The speed field takes any multiplier (1 = real time):
  click it, type, Enter. `↑`/`↓` in the field, or `+`/`-` on the map, double or halve it; space pauses.
  **Skip** jumps any number of years ahead as fast as the machine allows: life (ageing, births, deaths,
  pairing, migration) runs on day steps with everyone at home. When it ends, a report shows population
  then and now, births, deaths, couples, moves between towns, towns' growth, age groups, popular baby
  names, common family names and notable people. `Esc` or ■ stops a skip early (the report covers the
  years run).
- **Names** are local: each person's names come from the country they appear in (from bundled Natural
  Earth boundaries), with regional mixes where they differ (Quebec, Flanders/Wallonia, the Swiss
  language areas, US regions). A family keeps its naming tradition, so children are named in it, and
  languages with gendered family names use them (Kowalski / Kowalska, Jónsson / Jónsdóttir).
- **Population panel** (bottom right): everyone in the world, this year's births and deaths,
  households, employment, average age, people moving town, the age mix and population over time.
- **Inspect** is the default: click a person, building or region marker. Clicking empty map shows that
  region. A person's panel shows their activity, home, job, school and a clickable family tree
  (grandparents, parents, partner, siblings, children). **Follow** locks the camera on them. A region's
  panel shows population, capacity, births and deaths, in/out migration, an age pyramid and growth.
- **Spawn** (`S`, `Esc` to leave): opens count / sex / age options and switches to a target cursor.
  Each click puts that many people exactly where you clicked. Each gets the nearest free home, a job
  or school, and starts their routine from there. A region where you place people is pinned (it
  stays ACTIVE wherever the camera goes); unpin it in the region panel. There is no limit on the count:
  whoever finds no free home within reach sets off at once, over the next hour, for nearby towns with
  room, by road (one route per destination town), and settles there. If everything nearby is full, the
  search widens to every known town at any distance; the set of known towns keeps growing outward as
  people spread.
- **Towns out of view** keep their population as counts by age and sex, with births, deaths, ageing
  and moves still running. Zooming in turns them back into individuals with homes, jobs and schools,
  each placed where the routine has them at that moment (at work at 11 am on a weekday, asleep at
  night). Names and family ties are created at that point. Anyone homeless later on (after a
  move-out, a breakup or a building change) does the same within the hour. Homeless people still go
  to work or school.
- **Fixing the map**: a building's panel has a **Type** menu (Home, Workplace, School, Leisure, Park,
  Other, Remove). The change applies at once (anyone who no longer fits moves out) and is remembered
  for every later load of that place.
- **Layers** (people, building outlines, streets, inter-city roads, region populations, migration
  flows, place labels, colour-by) are remembered between launches. **Migration flows** draws an arc
  for each move between towns: orange end = where people left, green end = where they went, wider =
  more people.
- **World overview** zooms out to every populated region, with migration arcs (orange = origin,
  green = destination).
- The side panels slide off the edge with their ‹ › handle and come back the same way.

**Where buildings come from.** Every region merges three sources, so towns that OpenStreetMap
barely maps still get every house:

1. **OpenStreetMap** (Overpass): roads, shops, schools, parks and buildings with their tags.
2. **Overture Maps buildings**: footprints traced from satellite imagery (Microsoft and Google ML
   building datasets, Esri community buildings) for every building OSM lacks. A footprint that
   overlaps an OSM building is dropped.
3. **Official address registers** (Overture addresses: the US DOT National Address Database,
   OpenAddresses, national registries): an address inside or next to a building names it and sets its
   household count (one per unit). Addresses with no footprint anywhere (often new construction)
   become buildings of their own, one per cluster, a home per unit.

Wilton, Iowa goes from 45 buildings (OSM) to 1,801 buildings with 1,762 households. Overture data
comes from tile archives read with range requests (a few hundred kB per town); the current release
is found in Overture's STAC catalog at run time, and everything is cached per region in IndexedDB.
`npx tsx scripts/footprints.ts <lon> <lat>` prints the coverage of any place, source by source.

**Loading.** While streets, places or buildings for the regions in view are loading, a progress bar
with a time estimate covers the map and the clock stands still. The estimate learns from earlier loads.
In the background, the loader also downloads the regions around everything active, the cells under a
mid-zoom view and every town within 25 km into the cache, so zooming out or panning to a nearby town
loads from disk without the loading screen.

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
| Tunables (region size, LOD caps, speeds, life and migration rates) | `src/config.ts` |
| Overpass queries, back-off, IndexedDB cache, OSM tag → role classification, parsing to typed arrays | `src/data/` |
| Overture buildings + addresses (PMTiles range reads), merging with OSM, address → building | `src/data/overture.ts`, `src/data/parse.ts` |
| Loader worker: cache → Overpass → Overture, one region at a time, regions before tiles | `src/data/loaderWorker.ts` |
| Street graph (CSR typed arrays, one-way aware, per-mode costs, largest component), stitched across regions by OSM way/node id | `src/world/roadGraph.ts` |
| Coarse inter-city graph (motorway/trunk/primary, compressed to junctions) | `src/world/interCity.ts` |
| Regions (UNLOADED / AGGREGATE / ACTIVE), promotion/demotion, place-based capacity estimates, migration candidates, tile frontier | `src/world/region.ts`, `src/world/regionManager.ts` |
| A\* (admissible heuristic), route queue with a per-tick budget, LRU route cache | `src/path/` |
| Sim worker: fixed 1-minute step, analytic movement along timed polylines, day steps while skipping years | `src/sim/sim.ts`, `src/sim/simWorker.ts` |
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
- Infants stay home. The inter-city network ignores one-way tags.
- Agents are dots, not icons.
- Positions travel to the renderer as transferred typed arrays, not a `SharedArrayBuffer`. SAB needs
  cross-origin isolation headers, which would block the Esri tiles.
- Pathfinding runs as a budgeted module inside the sim worker rather than its own worker, so the
  graph is never copied.
- Starting from a few people, filling a whole town takes generations of sim time. Spawn bigger
  groups and skip decades to see migration sooner.

## Attribution

Map data © OpenStreetMap contributors (ODbL). Buildings and addresses © Overture Maps Foundation and
its sources (Microsoft, Google, Esri, US DOT National Address Database, OpenAddresses); see
https://docs.overturemaps.org/attribution/. Imagery © Esri, Maxar, Earthstar Geographics, and the
GIS User Community. All are shown in the map's attribution bar.
