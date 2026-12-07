/** Favourites, and a search of everyone who ever lived: click someone to go to them. */
import type { FavoriteEntry, PeopleMsg } from '../shared/messages';
import { esc } from './people';

export interface PeopleActions {
  go(e: FavoriteEntry): void;
  favorite(id: number, on: boolean): void;
  refresh(): void;
  search(q: string, seq: number): void;
}

export function initPeoplePanel(a: PeopleActions) {
  const panel = document.getElementById('people')!;
  const btn = document.getElementById('people-btn')!;
  const count = document.getElementById('fav-count')!;
  const q = document.getElementById('people-q') as HTMLInputElement;
  const favBox = document.getElementById('fav-list')!;
  const resBox = document.getElementById('people-results')!;
  let open = false;
  let favs: FavoriteEntry[] = [];
  let seq = 0;
  let timer = 0;
  let poll = 0;

  const row = (e: FavoriteEntry) => `<div class="prow ${e.alive ? '' : 'gone'} ${e.sex === 'F' ? 'f' : 'm'}" data-go="${e.id}">
      <div class="pname">${e.spawned ? '<i class="star" title="Spawned">★</i>' : ''}${esc(e.name)} <small>${e.age ?? ''}${e.alive ? '' : ' †'}</small></div>
      <div class="pdoing">${esc(e.doing)}</div>
      ${e.where ? `<div class="pwhere">${esc(e.where)}</div>` : ''}
      <button class="pfav ${e.fav ? 'on' : ''}" data-fav="${e.id}" data-on="${e.fav ? 1 : 0}" title="Favorite">${e.fav ? '♥' : '♡'}</button>
    </div>`;

  let lastResults: FavoriteEntry[] = [];
  const byId = (id: number) => favs.find((f) => f.id === id) ?? lastResults.find((f) => f.id === id);

  function renderFavs() {
    count.textContent = favs.length ? String(favs.length) : '';
    const living = favs.filter((f) => f.alive), gone = favs.filter((f) => !f.alive);
    favBox.innerHTML = favs.length
      ? `${living.map(row).join('')}${gone.length ? `<h3 class="sub-h">Remembered</h3>${gone.map(row).join('')}` : ''}`
      : '<div class="empty">♡</div>';
  }

  panel.addEventListener('click', (ev) => {
    const t = ev.target as HTMLElement;
    const fav = t.closest('[data-fav]') as HTMLElement | null;
    if (fav) {
      const on = fav.dataset.on !== '1';
      a.favorite(+fav.dataset.fav!, on);
      fav.dataset.on = on ? '1' : '0';
      fav.classList.toggle('on', on);
      fav.textContent = on ? '♥' : '♡';
      return;
    }
    const r = t.closest('[data-go]') as HTMLElement | null;
    if (r) {
      const e = byId(+r.dataset.go!);
      if (e) a.go(e);
    }
  });

  q.addEventListener('input', () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      const v = q.value.trim();
      if (!v) {
        resBox.innerHTML = '';
        lastResults = [];
        return;
      }
      a.search(v, ++seq);
    }, 220);
  });
  q.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (q.value) {
        q.value = '';
        resBox.innerHTML = '';
      } else set(false);
      e.stopPropagation();
    }
  });

  function set(v: boolean) {
    open = v;
    panel.classList.toggle('hidden', !v);
    btn.classList.toggle('on', v);
    clearInterval(poll);
    if (v) {
      const r = btn.getBoundingClientRect();
      panel.style.left = `${Math.max(10, Math.min(window.innerWidth - panel.offsetWidth - 10, r.left + r.width / 2 - panel.offsetWidth / 2))}px`;
      a.refresh();
      poll = window.setInterval(() => document.body.classList.contains('skipping') || a.refresh(), 1000);
      setTimeout(() => q.focus(), 30);
    }
  }
  btn.onclick = () => set(!open);
  // Any click elsewhere (another button, the map, a panel) closes it.
  document.addEventListener('pointerdown', (e) => {
    if (open && !(e.target as HTMLElement).closest('#people, #people-btn')) set(false);
  }, true);
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest('input, select, textarea') || e.metaKey || e.ctrlKey) return;
    if (e.key === 'f') set(!open);
    else if (e.key === 'Escape' && open) set(false);
  });

  return {
    favorites(list: FavoriteEntry[]) {
      favs = list;
      count.textContent = favs.length ? String(favs.length) : '';
      if (open) renderFavs();
    },
    results(m: PeopleMsg) {
      if (m.seq !== seq) return;
      lastResults = m.list;
      resBox.innerHTML = `<h3 class="sub-h">${m.total.toLocaleString('en-US')} found${m.total > m.list.length ? ` · first ${m.list.length.toLocaleString('en-US')}` : ''}</h3>${m.list.map(row).join('')}`;
    },
    /** Open with a search already typed in. */
    search(text: string) {
      set(true);
      q.value = text;
      a.search(text, ++seq);
    },
    setCount(n: number) {
      if (!open) count.textContent = n ? String(n) : '';
    },
    close: () => set(false),
  };
}
