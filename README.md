# World Sim

An agent-based life simulation on the real Earth. A satellite map loads the real buildings and
streets of a town from OpenStreetMap, labelled home / workplace / school / leisure. The world starts
empty: you spawn people, and they live on the real street network. They commute along routes found
by A\*, grow up, pair off, have children, age and die. When homes and jobs run short they move:
mostly to towns nearby, along the real roads, but anywhere on Earth if they want to. Everyone who
ever lived is remembered, with their family tree, life story and whereabouts.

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
**New world** clears it and asks again. **Quit** saves and closes the app.

The first time a region is viewed, its map downloads from Overture Maps' tile archives on a CDN
(about a second per town) and is cached in IndexedDB, so it reopens instantly after that. The public
Overpass API is the fallback if Overture can't be reached.

**Jumping somewhere pauses until it's loaded.** Following someone, Find, a search result or a town
link flies the camera there and holds the clock (the badge reads "loading") until every region in
view is in, so nothing happens on a blank map. It usually takes 2–3 s, mostly the flight itself.

## Using it

- **Time**: life events (births, deaths, jobs, couples, moves...) happen through the waking day,
  7 AM to 10 PM, not all at once. A new world starts at the real local date and time (shown in 12-hour time), and the clock
  runs at once while the map fills in. The speed field takes any multiplier (1 = real time):
  click it, type, Enter (a saved world always opens at 1×). `↑`/`↓` in the field, or `+`/`-` on the map, double or halve it; space pauses.
  **Skip** opens a box for how far to jump (any mix of years, months, weeks, days and hours; a
  month on from the 31st lands on the month's last day) and jumps there as fast as the machine allows: life (ageing, births, deaths,
  pairing, migration, school, work and money) runs on day steps with everyone at home: people off
  the map are looked at once a year and those on it twice, each look covering the whole stretch, and
  nothing is drawn or counted for the panels until it ends (a world of a million people skips a year
  in about 4 seconds). The bar shows the year reached and the time left. When it ends, a report shows
  population then and now, births, deaths, couples, weddings, divorces, moves between towns, median
  income and net worth, degrees, homelessness, graduations, promotions, lost jobs, homes bought,
  evictions, towns' growth, age groups, popular baby names, common family names and notable people,
  and what happened to each of
  your favourites (partners, weddings, break-ups, children and grandchildren born, moves, work,
  death). Every name and town in it opens its full view. Time stands still while the report is up
  and runs on at 1× once it's closed. `Esc` or ■ stops a skip early (the report covers the years run).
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
  flying the great circle between the towns after a few hours at the airport. Cars only ever drive
  on roads: off the map they follow the motorways, trunk and main roads loaded so far, and a drive
  those roads don't cover isn't drawn. Click one for who's
  aboard. Moves decided overnight set off during the next day.
- **Couples** get together, move in, and many marry within a few years; some split up (about a third
  of marriages end in divorce, unmarried couples part more often), and older couples rarely do. After
  a split one of them moves out (with children at home, usually him), and a partner living elsewhere
  doesn't stay a partner when the other moves away. Most people take months before someone new, and
  few couples ever get back together (about one break-up in thirty, far fewer divorces; never after
  a second split). Whether a wife takes her husband's family name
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
  reason for each, losses, death). The
  dead keep a full panel too. ★ marks people you spawned. **Find** flies to them wherever they are and
  follows them (their town loads if it isn't loaded); **Follow** locks the camera on them. A region's
  panel shows its state and country, population, capacity, births and deaths, in/out migration, its biggest
  families, an age pyramid and growth; **Town details** opens the whole town. A building's panel lists
  its residents and workers.
- **Debug** (a button on every person, building and town panel): a panel of everything the
  simulation can do, done now, each with its settings (a person is chosen by searching anyone, a
  building by clicking it on the map; dangerous actions ask twice). *Person*: kill; set age, sex,
  name, character, aptitude, health conditions; fall ill (any illness) or leave hospital; get together
  with, marry, split up or divorce, have a baby (18+), make or end friendships; move to a named town
  ("Springfield, Illinois"), move away, move into a building or in with someone, leave the family
  home, be evicted or put on the street, own or sell their home; find a job, work at a building,
  quit, be fired, be promoted, set job title, pay and experience; start a degree, graduate, drop out,
  set education; open or close a business; set savings, student loan and shares, or give money;
  commit any crime (with a chosen victim, 14+ or 18+ as in life, caught or not), go to prison, be
  released, set convictions; become mayor. *Building*: set type or remove, add homes, spawn people
  in it, move someone in, hire someone, evict everyone, fire everyone, send pupils away, open or
  close a business there, set its money. *Town*: move in families, spawn people, build homes, a crime
  wave, an outbreak of an illness, hold an election, set the mayor, local tax, budget and treasury;
  a world limit: keep everyone living in the town, its state or its country there for good (they
  still move, marry, study and find homes inside it, and people from outside can move in; only a
  move made from the debug panel crosses it; kept in the save); and the world economy: boom, steady
  or recession, a stock market crash, inflation.
- **Family tree** (from a person's panel): everyone they descend from, as far back as the world goes,
  above them (each person's parents right above them, however many ancestors there are); everyone
  descended from them below, branches packed as tightly as they fit; siblings and partners beside.
  Someone with several partners has one on their left and the rest on their right (the first two
  right beside them, any more joined by a line over the top); each couple's children hang from the
  couple (from the far partner for those joined over the top), every family on a line of its own. Where two lines of the family meet (relatives who had children together), the
  people drawn far apart get a tag naming the other ("♥ partner", "Father: …"); close by, a dashed
  arc. ★ = spawned, ♥ = favourite, border
  colour = sex, faded = died. Drag to pan, scroll to zoom (far out, spawned people
  show as gold blocks). Click anyone to see their full panel; double-click to put them at the centre
  of the tree (**Back** returns).
- **News** (top bar or `N`; stays open across launches if you leave it open): everything happening
  in the world as it happens, newest on top, with clickable names: births and deaths, moves (and
  why), couples, weddings, divorces and break-ups, name changes, school, degrees, jobs, promotions,
  lost jobs, homes bought, mortgages paid off, evictions, inheritances, businesses opened, taken over
  or gone bust, elections, illness, crimes, convictions, prison, and the big headlines (records,
  firsts, booms, recessions, crashes). Following someone, it's their whole life and that of the people
  around them instead: partner and exes, parents, grandparents, siblings, children, grandchildren,
  household and friends, each marked with how they're related. The other right-hand panels move
  over to make room.
- **Favourites** (♡ in a person's panel; ♥ in the top bar or `F` opens the list; a click anywhere else closes it): each favourite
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
- **Zoomed out, everyone is still there.** From about zoom 8 every town with people in view is
  loaded and lived in: people go about their day in all of them at once, and drive between them
  on the roads. Close in, every street under the view loads, people or not.
- **Nobody teleports.** Every trip is walked or driven: each town's own streets, the major roads
  between towns whose streets don't meet on the map, and out along those roads (and back in) for a
  workplace in a town that isn't loaded. With no way there at all, a person stays where they are.
  Following someone keeps their town and everywhere their day takes them loaded.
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
  within 250 km is driven along the roads (the streets to a main road, the main roads, then the new
  town's streets to the door, when they connect all the way); any other takes as long as the real
  trip. Up to about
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
  - **Crime and prison**: every offence the police record, at its real rate per head: 32 of them,
    from murder (about 6 a year per 100,000 people in the US) and manslaughter, sexual assault,
    robbery, assault, domestic violence, kidnapping, human trafficking and stalking, through burglary, theft, shoplifting, car theft, arson
    and vandalism, fraud, identity theft, forgery, embezzlement, tax evasion and bribery, to drug
    possession and dealing, weapons, drunk driving, prostitution, gambling, trespassing, disorderly
    conduct and public drunkenness (US rates from the FBI's UCR/NIBRS). Who offends follows the
    age-crime curve and the share of men for each offence, calibrated against the world's own
    people so the totals come out at the real rates; being out of work, homeless or hungry, a
    previous conviction, a reckless streak (or a kind one) and the town's police budget move it up or
    down from there, so a struggling town has more crime than a thriving one. Other countries scale
    by their homicide rate (UNODC): violent crime most, property crime a little. Victims are real
    people in town (in domestic cases, family): they lose money, may spend days in hospital, and,
    rarely, are killed ("Killed by" in their story). The police clear each offence at its real rate
    (about half of murders, one burglary in eight); a conviction brings a fine, jail or prison on
    the usual sentences (life for some murders), a record makes work harder to find and reoffending
    likelier, and a partner may not wait. In a US town that comes to about 4 offences per 100 people
    a year and about 1 in 170 people in prison, as in the real US.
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
- The side panels slide off the edge with their ‹ › handle and come back the same way.

**Where the map comes from.** Every region merges these sources, so towns that OpenStreetMap
barely maps still get every house:

1. **OpenStreetMap**, through Overture's tiles: streets (split at every junction; junctions keep
   their OSM node ids, so they join the major-road network), land use, school grounds, campuses
   and parks, and OSM's buildings with their OSM ids. Regions first downloaded from Overpass keep
   that data, and the two join at shared junctions.
2. **Overture Maps buildings**: footprints traced from satellite imagery (Microsoft and Google ML
   building datasets, Esri community buildings) for every building OSM lacks.
3. **Overture places**: shops, restaurants, offices, clinics, schools and the like (business
   listings), which give the building they sit in its jobs and its trade. Closed or doubtful
   listings are left out, and so are businesses that are only run from someone's home; a listing in
   a plain house leaves it a home with a few jobs.
4. **Official address registers** (Overture addresses: the US DOT National Address Database,
   OpenAddresses, national registries): an address inside or next to a building names it and sets its
   household count (one per unit). Addresses with no footprint anywhere (often new construction)
   become buildings of their own, one per cluster, a home per unit.

Wilton, Iowa goes from 45 buildings (OSM) to 1,801 buildings with 1,762 households. Overture data
comes from tile archives read with range requests (a few dozen tiles per town, shared between
neighbouring towns); the current release is found in Overture's STAC catalog at run time, and
everything is cached per region in IndexedDB.
`npx tsx scripts/footprints.ts <lon> <lat>` prints the coverage of any place, source by source.

**Trips** survive a reload: someone driving to another town when the world is saved finishes the
drive off the map after it reopens, arriving when they would have.

**Loading.** Outside a jump nothing waits for downloads: there is no loading screen, and a
region that is still loading fills in when it arrives (a town in about a second, the road network
between towns, still from Overpass, in 10–20 s). People living there carry on meanwhile, and people
spawned on a town that isn't in yet appear as soon as it is. A saved world resumes at once. Six
towns download side by side, and the roads between towns on a lane of their own (also along every
drive between towns that they don't reach yet). In the background, four at a time while nothing
else is loading, the loader also downloads every town where people live, the regions around
everything active, the cells under a mid-zoom view and every town within 25 km into the cache, so
going almost anywhere loads from disk.

Headless check (no browser):

```sh
npx tsx scripts/headless.ts region.json tile.json [years] [people]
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
| A region from Overture's tiles as OSM-style elements: streets cut to tiles and re-joined, places → shop/office tags, land use | `src/data/overtureMap.ts` |
| Loader worker: cache → Overture tiles → Overpass (fallback), regions before tiles, background prefetch | `src/data/loaderWorker.ts` |
| Street graph (CSR typed arrays, one-way aware, per-mode costs, largest component), stitched across regions by OSM way/node id | `src/world/roadGraph.ts` |
| Coarse inter-city graph (motorway/trunk/primary, compressed to junctions) | `src/world/interCity.ts` |
| Regions (UNLOADED / AGGREGATE / ACTIVE), promotion/demotion, place-based and city-based capacity estimates, migration candidates, tile frontier | `src/world/region.ts`, `src/world/regionManager.ts` |
| The world's cities (GeoNames, 1,000+ people, with their state or province from `scripts/admin1.tsv`), packed by `scripts/build-cities.mjs`: town, state and country names, worldwide destinations | `src/world/gazetteer.ts`, `src/data/cities.bin` |
| US state lines (us-atlas, from the Census Bureau), so towns on a border river are in the right state | `src/world/usStates.ts`, `src/data/us-states.json` |
| Everyone who ever lived: typed columns (names, birth, death, parents, partner, birthplace, generation, descendants, life events) | `src/sim/registry.ts` |
| A\* (admissible heuristic), route queue with a per-tick budget, LRU route cache | `src/path/` |
| Sim worker: fixed 1-minute step, analytic movement along timed polylines, day steps while skipping years | `src/sim/sim.ts`, `src/sim/simWorker.ts` |
| Daily routine, life cycle, migration, families for new or converted worlds | `src/sim/schedule.ts`, `lifecycle.ts`, `migration.ts`, `families.ts` |
| Economy: talent, schooling and college, jobs and pay, household budgets, homes and mortgages, inheritance, towns' food, health care and labour market, statistics | `src/sim/economy.ts` |
| Society: the market and housing market, businesses, town governments, health, crime, character, friends, the yearly round, travel by car, train, ship and plane, country rules | `src/sim/market.ts`, `business.ts`, `gov.ts`, `health.ts`, `crime.ts`, `traits.ts`, `social.ts`, `society.ts`, `travel.ts`, `rules.ts` |
| deck.gl layers from typed arrays, zoom LOD | `src/render/` |
| UI panels: inspector, family tree (canvas), favourites and search, world stats and chronicle | `src/ui/` |

**Scale comes from level of detail.** Every person is kept, everywhere, but only the regions in
sight have detail: every town with people under the view from zoom 8 (`peopleZoom`), every region
under a close camera, pinned regions, and the region of a followed person and their migration
destination, nearest the middle of the view first, up to about `activeBuildings` (700,000)
buildings. Towns that arrive together are taken in with one rebuild of the street network, a
building keeps its street corner across rebuilds, and only towns near the view are drawn. People there walk, drive and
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

Map data © OpenStreetMap contributors (ODbL). Streets, buildings, places and addresses © Overture
Maps Foundation and its sources (Meta, Microsoft, Google, Esri, TomTom, US DOT National Address
Database, OpenAddresses); see
https://docs.overturemaps.org/attribution/. Imagery © Esri, Maxar, Earthstar Geographics, and the
GIS User Community. City names, positions and
populations, and state and province names: GeoNames (geonames.org, CC BY 4.0), via the
`all-the-cities` package. US state lines: us-atlas (ISC), from the US Census Bureau. Airports:
OurAirports (ourairports.com, public domain).
