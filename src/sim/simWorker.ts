/**
 * The sim worker: owns the Sim and runs its fixed-timestep loop off the main thread.
 * Publishes positions ~30 times a second, stats twice a second, regions once a second.
 */
import { Sim } from './sim';
import type { AnyMsg } from '../shared/messages';
import { Gazetteer } from '../world/gazetteer';
import citiesUrl from '../data/cities.bin?url';
import statesUrl from '../data/us-states.json?url';
import { usStates } from '../world/usStates';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const sim = new Sim((msg, transfer) => ctx.postMessage(msg, transfer ?? []));
// Debug handle (devtools on the worker), like window.worldSim on the page.
(ctx as unknown as { sim: Sim }).sim = sim;

function run(m: AnyMsg) {
  try {
    sim.handle(m);
  } catch (err) {
    console.error(err);
    ctx.postMessage({ type: 'toast', kind: 'error', text: `Simulation error: ${(err as Error).message}` });
  }
}

// The world's cities come first: a save loaded before them would name its towns without them.
let queue: AnyMsg[] | null = [];
Promise.all([
  fetch(citiesUrl).then((r) => r.arrayBuffer()),
  fetch(statesUrl)
    .then((r) => r.json())
    .catch(() => null),
])
  .then(([b, states]) => {
    const g = new Gazetteer(b);
    if (states) g.setUsStates(usStates(states));
    sim.setGazetteer(g);
  })
  .catch((err) => console.error('cities', err))
  .finally(() => {
    const q = queue!;
    queue = null;
    for (const m of q) run(m);
  });

ctx.onmessage = (e: MessageEvent<AnyMsg>) => {
  if (queue) queue.push(e.data);
  else run(e.data);
};

let last = performance.now();
let lastSnap = 0, lastStats = 0, lastRegions = 0, lastManage = 0, lastClock = 0;

function loop() {
  const now = performance.now();
  const dt = Math.min(250, now - last);
  last = now;
  try {
    sim.tick(dt);
    if (now - lastManage > 1000) {
      lastManage = now;
      sim.regions.update(now);
    }
    if (now - lastSnap > 33 && !sim.isFast()) {
      lastSnap = now;
      sim.postSnapshot();
    }
    if (now - lastClock > 100) {
      lastClock = now;
      sim.postClock();
    }
    // While skipping, only the progress goes out: the skip screen covers the rest, and counting a
    // big world for the stats and the map takes time the skip can use.
    const skipping = sim.isFast();
    if (now - lastStats > 500 && !skipping) {
      lastStats = now;
      sim.postStats();
    }
    if (now - lastRegions > 1000 && !skipping) {
      lastRegions = now;
      sim.postRegions();
    }
  } catch (err) {
    console.error(err);
  }
  setTimeout(loop, 4);
}
loop();
