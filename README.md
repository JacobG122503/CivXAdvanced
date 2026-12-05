# World Sim

An agent-based life simulation on the real Earth. A satellite map loads the real buildings and
streets of a town from OpenStreetMap, labelled home / workplace / school / leisure. The world starts
empty: you spawn people, and they live on the real street network. They commute along routes found
by A\*, grow up, pair off, have children, age and die. When homes and jobs run short they move:
mostly to towns nearby, along the real roads, but anywhere on Earth if they want to. Everyone who
ever lived is remembered, with their family tree, life story and whereabouts.

There are two worlds, each with its own save: the **real world** above, and a world built **from
scratch**: the real land (hills, rivers, coasts) with nothing anyone made on it. Settlers found a
town, and from then on towns build for the people they have: houses and streets, farms, shops,
workshops, a school, a town hall; people who move on found new towns, named in their own language.

## Run

World Sim runs in its own window (Electron), like FlightX.

```sh
npm install
npm run dev          # opens the World Sim window with live reload (or ▶ in VS Code)
npm run build        # typecheck + UI build into dist/ + Electron main into dist-electron/
npm start            # run the built app without the dev server
```

Dev and built runs open the same saved world (both use `http://localhost:5183`).

If `npm install` leaves Electron without its binary (its installer needs Node ≥ 20), run
`/opt/homebrew/bin/node node_modules/electron/install.js` once.

A fresh launch shows the globe and asks for a start location (search or click the map). After
that the world saves itself continuously (every 15 s and on quit) and the next launch resumes it.
**New world** clears it and asks again. The picker's **Real world / From scratch** switch (and the
same button in the World section of the tools panel) moves between the two worlds: the one you
leave is saved, the other resumes where you left it, or asks where to begin.

The first time a region is viewed, its OpenStreetMap data downloads from the public Overpass API,
usually in a few seconds, and is cached in IndexedDB, so it reopens instantly after that. A slow
server gets a second one racing it after a few seconds; the first good answer wins.

## Using it

- **Time**: a new world starts at the real local date and time (shown in 12-hour time), and the clock
  runs at once while the map fills in. The speed field takes any multiplier (1 = real time):
  click it, type, Enter. `↑`/`↓` in the field, or `+`/`-` on the map, double or halve it; space pauses.
  **Skip** jumps any number of years ahead as fast as the machine allows: life (ageing, births, deaths,
  pairing, migration, school, work and money) runs on day steps with everyone at home: people off
  the map are looked at once a year and those on it twice, each look covering the whole stretch, and
  nothing is drawn or counted for the panels until it ends (a world of a million people skips a year
  in about 4 seconds). The bar shows the year reached and the time left. When it ends, a report shows
  population then and now, births, deaths, couples, weddings, divorces, moves between towns, median
  income and net worth, degrees, homelessness, graduations, promotions, lost jobs, homes bought,
  evictions, towns' growth, age groups, popular baby names, common family names and notable people,
  and what happened to each of
  your favourites (partners, weddings, break-ups, children and grandchildren born, moves, work,
  death). Every name and town in it opens its full view. `Esc` or ■ stops a skip early (the report
  covers the years run).
- **Money and work.** Every person has a talent (partly from their parents), schooling (none, high
  school, bachelor's, master's, doctorate), an occupation from about 110 real jobs by sector and
  rank, pay set by the job, schooling, experience, talent and the country's income level (GDP at
  purchasing power), savings and any student loan. Workplaces get their sector from OSM tags (farms,
  grocers, restaurants, shops, offices, industry, clinics, schools, universities, government, hotels,
  transport, culture). Each household runs a monthly budget: wages after tax, pensions or benefits
  in; rent or mortgage, food, transport, tuition, loan repayments and everything else out, in that
  order. Married couples pool their money. Short of food money, they eat less and go hungry; three
  months behind on rent, they're evicted (to family in town if there's room, else the street).
  Households with steady pay, a deposit and a cushion buy their home with a 30-year mortgage. When
  someone dies, their savings and home go to their partner, else their children.
- **College.** High-school graduates go on to college by talent, family money and their parents'
  schooling (free tuition where the country has it, student loans elsewhere). They study at a
  university building on the map, in their town if it's big enough, in a city within 50 km, or move
  to one. Some drop out; graduates can go on to a master's or a doctorate. A degree opens the higher
  rungs of each trade: people are promoted with experience, and about 2.5% of jobs end each year.
- **Towns need food and workers.** Each town's food price and supply come from the farm, grocery and
  restaurant workers nearby and the country's farming; its health care from the health workers per
  head. Little food sold nearby makes food dearer; poor health care, hunger and life on the street
  raise the death rate. Job seekers lean towards the trades a town is short of, so towns staff their
  grocers, kitchens, clinics and schools over time. Homes cost more in bigger places, and people only
  take a place they can afford.
- **Cars and planes.** Anyone driving (faster than walking along their route) is drawn as a car,
  real size, turned to the road and tinted like their dot; click it for the driver. Households moving
  between towns off the map are drawn as cars on the road (zoomed out) or, for long moves, as planes
  flying the great circle between the towns after a few hours at the airport. Click one for who's
  aboard. Moves decided overnight set off during the next day.
- **Couples** get together, move in, and many marry within a few years; some split up (about a third
  of marriages end in divorce, unmarried couples part more often), and older couples rarely do. After
  a split one of them moves out (with children at home, usually him), and a partner living elsewhere
  doesn't stay a partner when the other moves away. Whether a wife takes her husband's family name
  follows the custom where they live (most do in the US, UK or Japan; almost none in Spain, Latin
  America, China, Korea, the Arab world or Quebec); some go back to their own name after a divorce.
- **Names** are local: each person's names come from the country they appear in (from bundled Natural
  Earth boundaries), with regional mixes where they differ (Quebec, Flanders/Wallonia, the Swiss
  language areas, US regions). A family keeps its naming tradition, so children are named in it, and
  languages with gendered family names use them (Kowalski / Kowalska, Jónsson / Jónsdóttir). A family
  name shared by several traditions (Garcia, García) names children in the one the town has.
- **Population panel** (bottom right): everyone in the world, this year's births and deaths, people
  moving town, employment, average age, households, everyone who ever lived, generations, countries,
  the age mix and population over time.
- **Inspect** is the default: click a person or a building; a town circle opens the town. Clicking
  empty map shows that area. A person's panel shows what they are doing right now and what they do next and when ("Heads
  home · 4:50 PM · in 2 h 8 min"), today's routine as a timeline, where they were born, their birthday,
  generation, town, home, work or school, partner (wife or husband once married), exes, the family name
  they were born with if it changed, counts (children, grandchildren, descendants,
  siblings, ancestors, spawned ancestors, towns lived in, moves, years in this town), since when they've
  lived in their town and why they came, their household and what they live on (wage, partner's wage,
  savings, pension), their job title, **Money & work** (schooling and any degree under way, status,
  job, pay a year, take-home pay a month, experience, aptitude, savings, student loan, hunger; their
  household's month as bars: income by source and tax, then housing, food, transport, tuition, loans
  and everything else, and what's left; their home: renting, or owned with its value and the
  mortgage left; family savings), their family as clickable names, and their life story (born, moved
  out, partnered, married, divorced or split up, name changes, jobs, college, degrees, promotions,
  lost jobs, homes bought, mortgages paid off, evictions, inheritances, children, moves with the
  reason for each, losses, death). **Kill** (click twice)
  ends a life on the spot. The
  dead keep a full panel too. ★ marks people you spawned. **Find** flies to them wherever they are and
  follows them (their town loads if it isn't loaded); **Follow** locks the camera on them. A region's
  panel shows its country, population, capacity, births and deaths, in/out migration, its biggest
  families, an age pyramid and growth; **Town details** opens the whole town. A building's panel lists
  its residents and workers.
- **Family tree** (from a person's panel): everyone they descend from, as far back as the world goes,
  above them (each person's parents right above them, however many ancestors there are); everyone
  descended from them below, branches packed as tightly as they fit; siblings and partners beside.
  Every person is linked: children hang from their parents' bar, partners who can't sit side by side
  are joined by a dashed pink arc, and where two lines of the family meet in one ancestor (cousins
  marrying), a dashed grey arc leads to where that ancestor is drawn. ★ = spawned, ♥ = favourite, border
  colour = sex, faded = died. Drag to pan, scroll to zoom (far out, spawned people
  show as gold blocks). Click anyone to see their full panel; double-click to put them at the centre
  of the tree (**Back** returns).
- **Favourites** (♡ in a person's panel; ♥ in the top bar or `F` opens the list): each favourite
  shows what they're doing and where; click to fly to them and follow. Their news (babies,
  grandchildren, partners, moves, deaths, 100th birthdays) pops up as it happens, with clickable names.
  The same list's search box finds anyone who ever lived by name.
- **World** (top bar or `W`): the big picture in tabs. *Overview*: living, ever lived, born, died,
  generations, countries, towns, households, couples, married, divorced, singles, living alone,
  average age, age at death, work, school, retirement, homelessness, people you spawned, favourites,
  population over time (hover for any year), life stages, people per generation, age pyramid. Every
  number, bar and slice opens the people behind it (see *Groups*). *Economy*: median pay and income,
  total savings, inequality (Gini), work, job seekers, college students, poverty, homelessness,
  hunger, homes owned outright, mortgaged and rented, student debt, the wage bill; net worth by
  percentile; schooling of everyone 25 and over; the commonest jobs with their median pay; workers by
  sector; the richest people and top earners. *Places*: every country and town by population; click one for its full
  view. *Favorites*: how many are alive and remembered, their average age, partners, children,
  descendants, the towns and countries they live in, their latest news, and all of them with what
  they're doing.
  *Records*: oldest living, longest life, most children, most descendants, most moves, farthest move,
  biggest household. *Names*: biggest families and this year's baby names (click one for everyone
  with that name). *Chronicle*: the world's
  history (first baby, first couple, first death, new generations, the first settlers of each
  country, population milestones, centenarians, record ages) and your favourites' lives.
- **A town or a country** (from *Places*, a favourite's town, a region's **Town details**, or any
  town or country named in these views): people, households, people per household, living alone,
  average age, work, school, retirement, couples, singles, born here, homes and jobs filled,
  homelessness, people you spawned; births, deaths and moves in and out this year and last; its whole
  population history; the same money and work figures as *Economy* (a town adds its food prices,
  food grown and sold nearby, health care and rent); life stages, generations, age pyramid; where newcomers came from and where
  leavers went; a country's towns; favourites living there; local records; family names; every
  household with its members; and everyone who lives there, searchable and sorted by age, name or
  newest arrival, top pay or wealth (all clickable). **Show on map** flies there; ← goes back.
- **Groups**: a generation, a life stage, an age band (men or women), couples, the married, the
  divorced, singles, people living alone, workers, job seekers, pupils, the retired, the homeless,
  a level of schooling, a job, a sector, college students, the hungry, home owners, renters, people
  with a mortgage or student loans, people in debt, the richest and poorest tenth, business owners,
  landlords, investors, prisoners, people with a record, the disabled, the ill, mayors, a character
  trait, a background (grew up poor … rich), a business's staff, your spawns, your favourites, a family name, a first name, the dead, everyone ever born. Each gets
  the same full view: notable people, life stages, generations, ages, where they live (or died) by
  town and country, family names, households, and every one of them searchable and sortable, each
  opening their panel (with **Find** to go to them). Clicking a number inside a town or a group narrows it
  further (Wilton → Gen 3 in Wilton → Gen 3 women aged 30–34 in Wilton).
- **Spawn** (`S`, `Esc` to leave; the fields clear after each placement, as the skip years do): opens first name / last name / count / sex / age options and
  switches to a target cursor. Names left empty are chosen locally. Each click puts that many people
  exactly where you clicked; a single person opens in the inspector. Each gets the nearest free home, a job
  or school, and starts their routine from there. A region where you place people is pinned (it
  stays ACTIVE wherever the camera goes); unpin it in the region panel. There is no limit on the count:
  whoever finds no free home within reach sets off at once, over the next hour, for nearby towns with
  room, by road (one route per destination town), and settles there. If everything nearby is full, the
  search widens to every known town at any distance; the set of known towns keeps growing outward as
  people spread.
- **Towns out of view** keep every person: the same names, families, homes and jobs, with births,
  deaths, pairing, ageing and moves still running. Zooming back in puts each of them where their
  routine has them at that moment (at work at 11 am on a weekday, asleep at night), in the same
  home as before. Anyone homeless later on (after a move-out, a breakup or a building change) looks
  for a home within the hour. Homeless people still go to work or school.
- **Moving.** Every move has a reason. Most often people move to be near family (the old to their
  grown children, young parents to the grandparents) or for work; also for a home, for city life,
  to retire, or for a fresh start. Someone who moved for work starts the job they came for; someone
  who just moved, or has parents or grown children in town, mostly stays put. Most moves are to a
  town nearby, some elsewhere in the region or country, and now and then abroad, anywhere on Earth
  (any of the world's ~120,000 towns of 1,000+ people). Work and city life draw people to bigger
  places, retirement to smaller ones; crossing a border is rarer than staying in the country.
  Children only move with their family. Nobody teleports: a move that starts on screen and stays
  within 250 km is driven along the roads; any other takes as long as the real trip. Up to about
  150 km people drive; in countries with real railways most longer trips under 1,000 km go by train;
  beyond 900 km they fly, from the nearest of 3,245 real airports with scheduled flights (a big hub
  for long hauls) to the one nearest the new home; and now and then (more often for the broke) they
  sail between two of ~110 major ports along the world's shipping lanes (through Suez, Panama, round
  the Cape). The fare comes out of their savings. On the map they show as a car, a train, a ship or
  a plane; airports and ports are marked from far out. The panel reads "Flying from Denver
  International Airport (DEN) to LaGuardia Airport (LGA)", "At the airport", "At sea", "On the
  train", with the time left, and the trip survives a restart.
- **Countries keep their own rules**: retirement age, pensions, minimum wage, free or paid college,
  health care for all or private insurance, how high taxes are, estate tax, and how open the
  borders are (the skilled, the rich, students and family get in more easily; a record makes it
  harder). A country's view lists its laws.
- **Society.** Everyone has a character (two or three of ambitious, lazy, kind, reckless, frugal,
  adventurous, sociable, homebody), partly inherited. Character shows everywhere: how hard they push
  for promotion, how they spend and save, whether they start a business, move away, commit a crime
  or run for mayor, and whom they get on with. People keep up to four friends (met in town, at
  work, at school, or through friends) and most couples now meet through people they know.
  - **Businesses** are real: each has an owner, staff, revenue, profit and money in the bank, in a
    real building (named from the map where it has a name). Owners take out what's left over; a
    business that keeps losing money cuts staff, then goes bust. People start their own (the able,
    the ambitious and the well off, from home or in an empty shop). When an owner retires or dies it
    passes to a child (generation 2, 3 …) or is sold.
  - **The economy** has booms, recessions and the odd shock; layoffs and hiring follow it. Prices
    inflate (now and then they run away), pay keeps up with a yearly raise, rents lag behind. A
    stock market rises over the decades with crashes along the way; most people put some savings
    into shares. When prices reach 100× a currency reform knocks two zeros off every amount.
  - **Housing market**: each town's home prices rise with demand and fall when it empties; full
    towns build new homes. The well off buy homes to let and become landlords to the renters.
  - **Town governments**: every town of 30+ elects a mayor every four years from up to three local
    candidates (talent, wealth, friends, character, and the economy for the incumbent). The mayor
    sets a local tax and splits the budget between schools, health care, police and roads, and each
    shows: more college places taken, longer lives, fewer crimes and more caught, cheaper commutes.
  - **Health**: illness and accidents (more with age, hunger, the street, recklessness) put people in
    hospital; some leave a long-term condition or a disability (no more work, a benefit instead).
    Without public health care the bill is theirs. The rich live about ten years longer than the poor.
  - **Crime and prison**: the out-of-work, the homeless, the hungry, the young and the reckless are
    likelier to steal, rob or deal; the victims are real people in town. The police catch some; a
    conviction means a fine or prison, a record makes work harder to find, and a partner may not wait.
  - **Inheritance**: savings, shares, rental homes and the business pass to the heirs, less estate
    tax; big estates sometimes end in a family feud.
- **Charts and records.** The world's **Economy** tab shows the cycle, inflation, prices, the stock
  index, businesses, landlords and prisoners, year-by-year charts (growth, inflation, stocks, median
  income and wealth, unemployment, home prices, crime), age at death by income, the biggest
  businesses and the richest families. A town's view charts its population, income, wealth,
  unemployment and home prices by year, shows its town hall (mayor, terms, next election, tax,
  budget, spending and what it buys, past mayors) and its businesses. Records add the richest
  person, rags to riches, the biggest and oldest family business and the longest-serving mayor. A
  person's panel adds their character, background, office, health, record, business, landlord,
  homes let, shares, net worth and friends; a building's panel, the business inside. A year skip's
  summary adds the economy and society over the skip.
- **Fixing the map**: a building's panel has a **Type** menu (Home, Workplace, School, Leisure, Park,
  Other, Remove). The change applies at once (anyone who no longer fits moves out) and is remembered
  for every later load of that place.
- **Layers** (people, building outlines, streets, inter-city roads, town circles, migration
  flows, place labels, colour-by) are remembered between launches. **Migration flows** draws an arc
  for each move between towns: orange end = where people left, green end = where they went, wider =
  more people. **Town circles** (zoomed out) mark every town where people live, one per town, with its
  name and population; bigger = more people.
- **World overview** zooms out to every populated region, with migration arcs (orange = origin,
  green = destination).
- **From scratch.** The map is the bare land, coloured by height and shaded: sea and lakes, green
  lowland, brown upland, snow. Spawning on dry, gentle ground founds a town there (spawning within
  2.5 km of one joins it instead): its name comes from the settlers' language (Cedar Crossing,
  Eikenhorst, Müllerhausen, Fuente de las Flores), the first settler is its founder, and it lays a
  main street and a road to the nearest town, then puts up homes and work for everyone who came.
  - Every month each town counts its people and builds what is missing, a few buildings at a time
    (more as it grows): homes with a few to spare, farms (with fields) and grocers to feed it, a
    school when there are children, a town hall from 200 people, a clinic, parks, a library and a
    theatre, a depot, hotels, later a hospital and a university, and jobs for the workers in shops,
    cafés, offices, workshops and factories. Small towns build houses; bigger ones terraces and flats;
    cities towers near the centre. Shops and offices go near the centre, farms and factories at the
    edge.
  - Buildings stand on plots along the streets. When a town runs out of plots it lays a new street,
    branching off an old one or carrying one on from its end, joining a street it runs into; streets
    stop short of water, steep slopes and buildings. Streets are dirt until a town has a couple of
    hundred people, then paved.
  - Buildings go up over weeks to years (a house in a couple of months, a tower in two years): on
    the map a site rises day by day; zoom in and tilt (right-drag) to see the town in 3D.
  - Now and then someone moving on (more often the adventurous, rarely the old) founds a town of
    their own 3 to 25 km away, at least 2.5 km from any other; their story reads "Founded X" and the
    chronicle records it. Otherwise people move between the towns that exist; nobody goes abroad.
  - Wages start low and grow with each town (a hamlet pays a third of what a city does), at the
    level of the country the world began in. There are no countries: the laws are the defaults.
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

**Trips** survive a reload: someone driving to another town when the world is saved finishes the
drive off the map after it reopens, arriving when they would have.

**Loading.** Nothing waits for downloads: there is no loading screen, the clock runs from the
first second, and a region that is still loading simply fills in when it arrives (a town is usually
in within 2–5 s, the road network between towns in 10–20 s). People living there carry on
meanwhile, and people spawned on a town that isn't in yet appear as soon as it is. A saved world
resumes at once. Two downloads run side by side, and each Overpass request is raced across mirrors
(a second one joins after a few seconds, or at once if the first fails). In the background, the
loader also downloads the regions around everything active, the cells under a mid-zoom view and
every town within 25 km into the cache, so zooming out or panning to a nearby town loads from disk.

Headless check (no browser):

```sh
npx tsx scripts/headless.ts region.json tile.json [years] [people]
npx tsx scripts/headless-scratch.ts [lng] [lat] [settlers] [years]   # a world built from scratch
```

`region.json` is an Overpass response for the start cell, using the query in `src/data/overpass.ts`.
`tile.json` covers the major roads and places around it. The script prints routing, a day of
commuting, decades of demographics and spread (towns and countries), the chronicle, a save/load
round trip, an unload/reload round trip (same people, same homes), one long-distance migration, a
person's story and family tree, and the world's records.

`WORLDSIM_HIDDEN=1` runs the app without ever showing a window or taking focus (with
`WORLDSIM_DEBUG_PORT` and `WORLDSIM_USER_DATA`, for automated checks).

## How it works

| Piece | Where |
|---|---|
| Tunables (region size, LOD caps, speeds, life and migration rates) | `src/config.ts` |
| Overpass queries, back-off, IndexedDB cache, OSM tag → role classification, parsing to typed arrays | `src/data/` |
| Overture buildings + addresses (PMTiles range reads), merging with OSM, address → building | `src/data/overture.ts`, `src/data/parse.ts` |
| Loader worker: cache → Overpass (raced across mirrors) → Overture, two at a time, regions before tiles | `src/data/loaderWorker.ts` |
| Street graph (CSR typed arrays, one-way aware, per-mode costs, largest component), stitched across regions by OSM way/node id | `src/world/roadGraph.ts` |
| Coarse inter-city graph (motorway/trunk/primary, compressed to junctions) | `src/world/interCity.ts` |
| Regions (UNLOADED / AGGREGATE / ACTIVE), promotion/demotion, place-based and city-based capacity estimates, migration candidates, tile frontier | `src/world/region.ts`, `src/world/regionManager.ts` |
| The world's cities (GeoNames, 1,000+ people), packed by `scripts/build-cities.mjs`: town and country names, worldwide destinations | `src/world/gazetteer.ts`, `src/data/cities.bin` |
| Everyone who ever lived: typed columns (names, birth, death, parents, partner, birthplace, generation, descendants, life events) | `src/sim/registry.ts` |
| A\* (admissible heuristic), route queue with a per-tick budget, LRU route cache | `src/path/` |
| Sim worker: fixed 1-minute step, analytic movement along timed polylines, day steps while skipping years | `src/sim/sim.ts`, `src/sim/simWorker.ts` |
| Daily routine, life cycle, migration, families for new or converted worlds | `src/sim/schedule.ts`, `lifecycle.ts`, `migration.ts`, `families.ts` |
| A world built from scratch: towns, streets, plots, planning, founding, terrain; town names | `src/sim/land.ts`, `src/sim/terrain.ts`, `src/sim/townNames.ts` |
| Economy: talent, schooling and college, jobs and pay, household budgets, homes and mortgages, inheritance, towns' food, health care and labour market, statistics | `src/sim/economy.ts` |
| Society: the market and housing market, businesses, town governments, health, crime, character, friends, the yearly round, travel by car, train, ship and plane, country rules | `src/sim/market.ts`, `business.ts`, `gov.ts`, `health.ts`, `crime.ts`, `traits.ts`, `social.ts`, `society.ts`, `travel.ts`, `rules.ts` |
| deck.gl layers from typed arrays, zoom LOD | `src/render/` |
| UI panels: inspector, family tree (canvas), favourites and search, world stats and chronicle | `src/ui/` |

**Scale comes from level of detail.** Every person is kept, everywhere, but only up to
`maxActiveRegions` (4) regions have detail: the regions under a close camera, pinned regions, and
the region of a followed person and their migration destination. People there walk, drive and
follow their day minute by minute, and their life is checked monthly. Everyone else is dormant:
they keep their home, job and school (remembered by building id even while that building isn't
loaded) and their life is checked every three months (once a year while skipping), so a world of
a million costs little. When a region comes into focus its people wake up in their homes and
workplaces; when it leaves, they go dormant again. The registry of everyone who ever lived costs
about 70 bytes a person, and saves are columns of typed arrays.

**Why people spread.** Nothing scripts growth. Adults who are homeless, unemployed for 6+ months,
or still living with their parents past their mid-20s are pushed out. A few young adults also move
for no reason. Destinations pull by free homes, decaying with distance, and pull harder if the
inter-city network reaches them. A town fills, then overflows into its neighbours, and those
overflow in turn. Farther moves pick a city by population and distance (the young and the
childless go further; borders hold most people back). Capacity of regions nobody has loaded yet is
estimated from OSM place nodes or the city's population. A region's real building counts replace
the estimate once it is loaded.

**Determinism.** Every random choice goes through a seeded, serializable PRNG (or one derived from
the seed + person + day). The same seed and actions give the same world, however time is chunked.

## Known limits

- Multipolygon (relation) buildings are skipped; ordinary building ways are used.
- Infants stay home. The inter-city network ignores one-way tags.
- People on foot are dots; only drivers and travelling households are drawn as vehicles. Cars don't
  queue at junctions or slow each other down.
- Worlds saved before society get it on load: everyone gets a character and some shares; prices,
  businesses, mayors and charts start from the day it loads.
- Worlds saved before the economy get one on load: schooling, jobs, pay and savings to match each
  person's age, and home ownership by the household's age.
- Positions travel to the renderer as transferred typed arrays, not a `SharedArrayBuffer`. SAB needs
  cross-origin isolation headers, which would block the Esri tiles.
- Pathfinding runs as a budgeted module inside the sim worker rather than its own worker, so the
  graph is never copied.
- Starting from a few people, filling a whole town takes generations of sim time. Spawn bigger
  groups and skip decades to see migration sooner.
- Worlds saved before persistent people (format 1) are converted on load: people who were
  individuals keep their names and families; people who were only counts become new families.

## Attribution

Map data © OpenStreetMap contributors (ODbL). Buildings and addresses © Overture Maps Foundation and
its sources (Microsoft, Google, Esri, US DOT National Address Database, OpenAddresses); see
https://docs.overturemaps.org/attribution/. Imagery © Esri, Maxar, Earthstar Geographics, and the
GIS User Community. City names, positions and
populations: GeoNames (geonames.org, CC BY 4.0), via the `all-the-cities` package. Airports:
OurAirports (ourairports.com, public domain). Terrain (worlds built from scratch): Mapzen Terrain
Tiles on AWS (SRTM, ETOPO1, GMTED and others; see
https://github.com/tilezen/joerd/blob/master/docs/attribution.md).
