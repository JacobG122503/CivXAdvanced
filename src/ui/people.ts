/** Small pieces shared by every view that shows people: name chips, story lines, the day bar. */
import type { DaySegment, PersonRef } from '../shared/messages';
import { STATE_COLORS } from '../render/layers';
import { STATES } from '../shared/types';

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A clickable person: ★ spawned, ♥ favourite, † dead. */
export function chip(r: PersonRef, extra = '') {
  const marks = `${r.spawned ? '<i class="star" title="Spawned">★</i>' : ''}${r.fav ? '<i class="heart">♥</i>' : ''}`;
  return `<span class="person-chip ${r.alive ? '' : 'gone'} ${r.sex === 'F' ? 'f' : r.sex === 'M' ? 'm' : ''}" data-person="${r.id}" title="${esc(r.note ?? '')}">${marks}${esc(r.name)}${r.age != null ? ` <small>${r.age}</small>` : ''}${r.alive ? '' : ' †'}${extra}</span>`;
}

/** Text with people woven in (the chronicle, notes). */
export function parts(ps: (string | PersonRef)[]) {
  return ps.map((x) => (typeof x === 'string' ? esc(x) : `<a class="link" data-person="${x.id}">${x.spawned ? '★ ' : ''}${esc(x.name)}</a>`)).join('');
}

export const STATE_NAMES: Record<string, string> = {
  AT_HOME: 'Home', COMMUTING: 'Travelling', AT_WORK: 'Work', AT_SCHOOL: 'School', AT_LEISURE: 'Out', SLEEPING: 'Asleep', MIGRATING: 'Moving',
};

const rgb = (state: string) => {
  const c = STATE_COLORS[Math.max(0, STATES.indexOf(state as never))];
  return `rgb(${c[0]},${c[1]},${c[2]})`;
};
export const stateColor = rgb;

const hhmm = (m: number) => {
  const h = Math.floor(m / 60) % 24;
  return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

/** Today's routine as a 24-hour bar with a marker at now. */
export function dayBar(segs: DaySegment[], now: number) {
  const bar = segs
    .map((s) => `<i style="left:${(s.from / 1440) * 100}%;width:${((s.to - s.from) / 1440) * 100}%;background:${rgb(s.state)}" title="${esc(`${hhmm(s.from)}–${hhmm(s.to)} ${STATE_NAMES[s.state] ?? s.state}${s.label ? ` · ${s.label}` : ''}`)}"></i>`)
    .join('');
  const used = [...new Set(segs.map((s) => s.state))];
  return `<div class="daybar">${bar}<b style="left:${(now / 1440) * 100}%"></b></div>
    <div class="dayticks"><span>12 AM</span><span>6 AM</span><span>12 PM</span><span>6 PM</span><span>12 AM</span></div>
    <div class="legend daylegend">${used.map((s) => `<span><i style="background:${rgb(s)}"></i>${STATE_NAMES[s] ?? s}</span>`).join('')}</div>`;
}

/** "2 h 14 min". */
export function inMinutes(m: number) {
  if (m < 60) return `${Math.max(1, Math.round(m))} min`;
  const h = Math.floor(m / 60), r = Math.round(m % 60);
  return r ? `${h} h ${r} min` : `${h} h`;
}
