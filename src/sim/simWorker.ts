/**
 * The sim worker: owns the Sim and runs its fixed-timestep loop off the main thread.
 * Publishes positions ~30 times a second, stats twice a second, regions once a second.
 */
import { Sim } from './sim';
import type { AnyMsg } from '../shared/messages';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const sim = new Sim((msg, transfer) => ctx.postMessage(msg, transfer ?? []));

ctx.onmessage = (e: MessageEvent<AnyMsg>) => {
  try {
    sim.handle(e.data);
  } catch (err) {
    console.error(err);
    ctx.postMessage({ type: 'toast', kind: 'error', text: `Simulation error: ${(err as Error).message}` });
  }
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
    if (now - lastStats > 500) {
      lastStats = now;
      sim.postStats();
    }
    if (now - lastRegions > 1000) {
      lastRegions = now;
      sim.postRegions();
    }
  } catch (err) {
    console.error(err);
  }
  setTimeout(loop, 4);
}
loop();
