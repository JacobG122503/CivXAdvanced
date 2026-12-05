/** Play/pause, the typed speed, the year skip and the live date line. */
import { CONFIG } from '../config';
import type { ClockMsg } from '../shared/messages';

export interface TimeActions {
  speed(value: number): void;
  pause(paused: boolean): void;
  skip(years: number): void;
  cancelSkip(): void;
}

export function initControls(a: TimeActions) {
  const play = document.getElementById('play') as HTMLButtonElement;
  const speedIn = document.getElementById('speed') as HTMLInputElement;
  const date = document.getElementById('date')!;
  const mode = document.getElementById('mode')!;
  const skipBox = document.getElementById('skip')!;
  const years = document.getElementById('skip-years') as HTMLInputElement;
  const skipScreen = document.getElementById('skipscreen')!;
  const skipBar = document.getElementById('skip-bar')!;
  const skipPct = document.getElementById('skip-pct')!;
  const skipTitle = document.getElementById('skip-title')!;
  const skipTo = document.getElementById('skip-to')!;
  let paused = false;
  let speed = CONFIG.speed.default;
  let skipping = false;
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
  const skip = () => {
    const n = Math.round(Number(years.value));
    if (n >= 1) a.skip(n);
  };
  play.onclick = () => setPaused(!paused);
  document.getElementById('skip-btn')!.onclick = skip;
  document.getElementById('skip-cancel')!.onclick = () => a.cancelSkip();
  years.onkeydown = (e) => {
    if (e.key === 'Enter') skip();
  };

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
      if (c.skip) {
        const pct = Math.floor(c.skip.done * 100);
        skipBar.style.width = `${(c.skip.done * 100).toFixed(1)}%`;
        skipPct.textContent = `${pct}%`;
        skipTitle.textContent = `Skipping ${c.skip.years.toLocaleString()} year${c.skip.years === 1 ? '' : 's'}`;
        skipTo.textContent = String(c.year);
      }
      mode.textContent = c.holding
        ? 'loading'
        : c.skip
          ? `skipping ${c.skip.years} yr · ${Math.floor(c.skip.done * 100)}%`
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
