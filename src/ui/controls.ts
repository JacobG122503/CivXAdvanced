/** Play/pause, speed slider and the live date readout. */
import { CONFIG } from '../config';
import type { StatsMsg } from '../shared/messages';

export function speedLabel(s: number): string {
  if (s < 60) return `${s}×`;
  if (s < 3600) return `${s / 60} min / s`;
  if (s < 86400) return `${s / 3600} h / s`;
  if (s < 604800) return `${s / 86400} day / s`;
  if (s < 2592000) return `${s / 604800} week / s`;
  if (s < 31536000) return `${s / 2592000} month / s`;
  const y = s / 31536000;
  return `${y} year${y > 1 ? 's' : ''} / s`;
}

export function initControls(onSpeed: (i: number) => void, onPause: (p: boolean) => void) {
  const play = document.getElementById('play') as HTMLButtonElement;
  const speed = document.getElementById('speed') as HTMLInputElement;
  const label = document.getElementById('speed-label')!;
  const date = document.getElementById('date')!;
  const mode = document.getElementById('mode')!;
  speed.max = String(CONFIG.speeds.length - 1);
  speed.value = String(CONFIG.defaultSpeedIndex);
  label.textContent = speedLabel(CONFIG.speeds[CONFIG.defaultSpeedIndex]);
  let paused = false;
  let dragging = false;

  const setPaused = (p: boolean) => {
    paused = p;
    play.textContent = p ? '▶' : '⏸';
    onPause(p);
  };
  play.onclick = () => setPaused(!paused);
  speed.oninput = () => {
    dragging = true;
    label.textContent = speedLabel(CONFIG.speeds[+speed.value]);
    onSpeed(+speed.value);
  };
  speed.onchange = () => (dragging = false);

  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest('input, select, textarea')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      setPaused(!paused);
    } else if (e.key === '+' || e.key === '=' || e.key === ']') {
      speed.value = String(Math.min(+speed.max, +speed.value + 1));
      speed.oninput?.(new Event('input'));
      dragging = false;
    } else if (e.key === '-' || e.key === '[') {
      speed.value = String(Math.max(0, +speed.value - 1));
      speed.oninput?.(new Event('input'));
      dragging = false;
    }
  });

  return {
    update(s: StatsMsg) {
      date.textContent = s.date;
      mode.textContent = s.paused ? 'paused' : s.fast ? 'fast' : 'movement';
      mode.classList.toggle('lag', s.lagging);
      if (s.lagging && !s.paused) mode.textContent += ' · lagging';
      if (!dragging) {
        speed.value = String(s.speedIndex);
        label.textContent = speedLabel(s.speed);
      }
      if (s.paused !== paused) {
        paused = s.paused;
        play.textContent = paused ? '▶' : '⏸';
      }
    },
    setPaused,
  };
}
