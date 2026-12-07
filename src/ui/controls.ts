/** Play/pause, the typed speed, the time skip and the live date line. */
import { CONFIG } from '../config';
import type { ClockMsg } from '../shared/messages';

export interface TimeActions {
  speed(value: number): void;
  pause(paused: boolean): void;
  skip(span: SkipSpan): void;
  cancelSkip(): void;
}

/** How far to skip: any mix of calendar years and months, weeks, days and hours. */
export interface SkipSpan {
  years: number;
  months: number;
  weeks: number;
  days: number;
  hours: number;
}

export function initControls(a: TimeActions) {
  const play = document.getElementById('play') as HTMLButtonElement;
  const speedIn = document.getElementById('speed') as HTMLInputElement;
  const date = document.getElementById('date')!;
  const mode = document.getElementById('mode')!;
  const skipBox = document.getElementById('skip')!;
  const pop = document.getElementById('skip-pop')!;
  const fields = { years: 'skip-y', months: 'skip-mo', weeks: 'skip-w', days: 'skip-d', hours: 'skip-h' } as const;
  const inputs = Object.fromEntries(Object.entries(fields).map(([k, id]) => [k, document.getElementById(id) as HTMLInputElement])) as Record<keyof SkipSpan, HTMLInputElement>;
  const skipScreen = document.getElementById('skipscreen')!;
  const skipBar = document.getElementById('skip-bar')!;
  const skipPct = document.getElementById('skip-pct')!;
  const skipTitle = document.getElementById('skip-title')!;
  const skipTo = document.getElementById('skip-to')!;
  let paused = false;
  let speed = CONFIG.speed.default;
  let skipping = false;
  /** Recent skip progress (time, fraction done), for the time-left estimate. */
  let skipSamples: [number, number][] = [];
  /** The time left shown: counts down by itself and drifts toward fresh estimates, so it's steady. */
  let shownLeft: number | null = null, shownAt = 0;
  const fmtLeft = (s: number) => {
    s = Math.max(1, Math.round(s));
    if (s < 60) return `${s} s left`;
    if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s left`;
    return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min left`;
  };
  /** When the buttons last changed here; the worker's echo can lag behind. */
  let touched = 0;

  const show = (v: number) => String(+v.toPrecision(6));
  const paint = () => {
    touched = performance.now();
    play.textContent = paused ? '▶' : '⏸';
    if (document.activeElement !== speedIn) speedIn.value = show(speed);
  };
  const setPaused = (p: boolean) => {
    paused = p;
    paint();
    a.pause(p);
  };
  const setSpeed = (v: number) => {
    if (!Number.isFinite(v) || v <= 0) return paint();
    speed = Math.max(CONFIG.speed.min, Math.min(CONFIG.speed.max, v));
    paint();
    a.speed(speed);
    if (paused) setPaused(false);
  };
  speedIn.onfocus = () => speedIn.select();
  speedIn.onkeydown = (e) => {
    if (e.key === 'Enter') speedIn.blur();
    else if (e.key === 'Escape') {
      speedIn.value = show(speed);
      speedIn.blur();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      speedIn.blur();
      setSpeed(e.key === 'ArrowUp' ? speed * 2 : speed / 2);
    }
  };
  speedIn.onblur = () => {
    const v = parseFloat(speedIn.value.replace(/[^\d.]/g, ''));
    if (v > 0 && v !== speed) setSpeed(v);
    else speedIn.value = show(speed);
  };
  const closePop = () => {
    pop.classList.add('hidden');
    for (const i of Object.values(inputs)) {
      i.value = '';
      i.blur();
    }
  };
  const skip = () => {
    const span = { years: 0, months: 0, weeks: 0, days: 0, hours: 0 } as SkipSpan;
    for (const k of Object.keys(inputs) as (keyof SkipSpan)[]) span[k] = Math.max(0, Math.round(Number(inputs[k].value) || 0));
    if (!(span.years + span.months + span.weeks + span.days + span.hours > 0)) return inputs.years.focus();
    a.skip(span);
    closePop();
  };
  play.onclick = () => setPaused(!paused);
  document.getElementById('skip-btn')!.onclick = () => {
    if (!pop.classList.contains('hidden')) return closePop();
    pop.classList.remove('hidden');
    inputs.years.focus();
  };
  document.getElementById('skip-go')!.onclick = skip;
  document.getElementById('skip-cancel')!.onclick = () => a.cancelSkip();
  for (const i of Object.values(inputs))
    i.onkeydown = (e) => {
      if (e.key === 'Enter') skip();
      else if (e.key === 'Escape') closePop();
    };
  document.addEventListener('pointerdown', (e) => {
    if (!pop.classList.contains('hidden') && !(e.target as HTMLElement).closest('#skip')) closePop();
  });

  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest('input, select, textarea')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      setPaused(!paused);
    } else if (e.key === '+' || e.key === '=' || e.key === ']') setSpeed(speed * 2);
    else if (e.key === '-' || e.key === '[') setSpeed(speed / 2);
    else if (e.key === 'Escape' && skipping) a.cancelSkip();
  });
  paint();

  return {
    update(c: ClockMsg) {
      date.textContent = c.date;
      skipping = !!c.skip;
      skipBox.classList.toggle('running', skipping);
      skipScreen.classList.toggle('hidden', !skipping);
      // Panels stop asking for updates while the skip screen covers them.
      document.body.classList.toggle('skipping', skipping);
      if (c.skip) {
        const pct = Math.floor(c.skip.done * 100);
        skipBar.style.width = `${(c.skip.done * 100).toFixed(1)}%`;
        skipPct.textContent = `${pct}%`;
        skipTitle.textContent = `Skipping ${c.skip.label}`;
        // Time left from the pace of the last half minute (a growing world slows as it goes),
        // smoothed: the shown figure counts down on its own and moves a little toward each estimate.
        const now = performance.now();
        if (!skipSamples.length || c.skip.done < skipSamples[skipSamples.length - 1][1]) {
          skipSamples = [];
          shownLeft = null;
        }
        skipSamples.push([now, c.skip.done]);
        while (skipSamples.length > 2 && now - skipSamples[0][0] > 30000) skipSamples.shift();
        const [t0, d0] = skipSamples[0];
        const rate = (c.skip.done - d0) / Math.max(1, now - t0);
        if (rate > 0 && now - t0 > 1500) {
          const est = (1 - c.skip.done) / rate / 1000;
          if (shownLeft == null) shownLeft = est;
          else {
            const dt = (now - shownAt) / 1000;
            shownLeft = Math.max(0, shownLeft - dt);
            shownLeft += (est - shownLeft) * Math.min(1, dt * 0.08);
          }
          shownAt = now;
        }
        skipTo.textContent = shownLeft != null ? `${c.year} · ${fmtLeft(shownLeft)}` : String(c.year);
      } else {
        skipSamples = [];
        shownLeft = null;
      }
      mode.textContent = c.skip
          ? `skipping ${c.skip.label} · ${Math.floor(c.skip.done * 100)}%`
          : c.loading
            ? 'loading'
            : c.paused
            ? 'paused'
            : c.lagging
              ? 'lagging'
              : '';
      mode.classList.toggle('lag', c.lagging && !c.paused);
      if ((c.paused !== paused || c.speed !== speed) && performance.now() - touched > 500) {
        paused = c.paused;
        speed = c.speed;
        paint();
      }
    },
    setPaused,
  };
}
