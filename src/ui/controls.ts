/** Play/pause, the speed buttons, the year skip and the live date line. */
import { CONFIG } from '../config';
import type { ClockMsg } from '../shared/messages';

export interface TimeActions {
  speed(index: number): void;
  pause(paused: boolean): void;
  skip(years: number): void;
  cancelSkip(): void;
}

export function initControls(a: TimeActions) {
  const play = document.getElementById('play') as HTMLButtonElement;
  const speeds = document.getElementById('speeds')!;
  const date = document.getElementById('date')!;
  const mode = document.getElementById('mode')!;
  const skipBox = document.getElementById('skip')!;
  const years = document.getElementById('skip-years') as HTMLInputElement;
  const progress = document.getElementById('skip-progress')!;
  const bar = progress.querySelector('.bar > div') as HTMLElement;
  let paused = false;
  let speedIndex = CONFIG.defaultSpeedIndex;
  let skipping = false;
  /** When the buttons last changed here; the worker's echo can lag behind. */
  let touched = 0;

  const buttons = CONFIG.speeds.map((s, i) => {
    const b = document.createElement('button');
    b.textContent = `${s}×`;
    b.onclick = () => setSpeed(i);
    speeds.appendChild(b);
    return b;
  });
  const paint = () => {
    touched = performance.now();
    play.textContent = paused ? '▶' : '⏸';
    buttons.forEach((b, i) => b.classList.toggle('on', i === speedIndex));
  };
  const setPaused = (p: boolean) => {
    paused = p;
    paint();
    a.pause(p);
  };
  const setSpeed = (i: number) => {
    speedIndex = Math.max(0, Math.min(CONFIG.speeds.length - 1, i));
    paint();
    a.speed(speedIndex);
    if (paused) setPaused(false);
  };
  const skip = () => {
    const n = Math.round(Number(years.value));
    if (n >= 1) a.skip(Math.min(CONFIG.maxSkipYears, n));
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
    } else if (e.key === '+' || e.key === '=' || e.key === ']') setSpeed(speedIndex + 1);
    else if (e.key === '-' || e.key === '[') setSpeed(speedIndex - 1);
    else if (e.key === 'Escape' && skipping) a.cancelSkip();
  });
  paint();

  return {
    update(c: ClockMsg) {
      date.textContent = c.date;
      skipping = !!c.skip;
      skipBox.classList.toggle('running', skipping);
      progress.classList.toggle('hidden', !skipping);
      if (c.skip) bar.style.width = `${(c.skip.done * 100).toFixed(1)}%`;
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
      if ((c.paused !== paused || c.speedIndex !== speedIndex) && performance.now() - touched > 500) {
        paused = c.paused;
        speedIndex = c.speedIndex;
        paint();
      }
    },
    setPaused,
  };
}
